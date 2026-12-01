import { getActiveCloudflareBinding } from "@vite-hub/internal/runtime/cloudflare-env"
import { boolean, check, object, optional, parse, pipe, record, string, unknown } from "valibot"

import { assertWorkspaceDigest, workspaceConflict, workspaceError } from "../../core/errors.ts"
import { copyJsonFileMetadata } from "../../core/file-metadata.ts"
import { contentToBytes, isExcludedWorkspacePath, normalizeSafeWorkspacePath, normalizeSafeWorkspacePattern, normalizeWorkspacePath, sha256 } from "../../core/path.ts"
import { createWorkspaceGlobMatcher } from "../../core/glob.ts"
import { workspaceStoreDiscard } from "../../storage/discard.ts"
import { MemoryFS } from "../../storage/memory-fs.ts"
import { replaceStorePath, type WorkspaceReplacement } from "../../storage/replacement.ts"
import { createSnapshotFromEntries, diffSnapshots } from "../../storage/utils.ts"

import type {
  CloudflareArtifactsWorkspaceStoreOptions,
  DiffOptions,
  GlobOptions,
  ListOptions,
  MkdirOptions,
  RmOptions,
  SnapshotOptions,
  WorkspaceDiff,
  WorkspaceEntry,
  WorkspaceFile,
  WorkspaceRebaseOptions,
  WorkspaceSnapshot,
  WorkspaceStat,
  WorkspaceStore,
} from "../../core/types.ts"

interface DisposableRpcValue {
  [Symbol.dispose]?: () => void
}

interface ArtifactsCreateTokenResult extends DisposableRpcValue {
  expiresAt: string
  plaintext: string
}

interface ArtifactsRepoInfo extends DisposableRpcValue {
  defaultBranch: string
  remote: string
}

interface ArtifactsCreateRepoResult extends ArtifactsRepoInfo {
  name: string
  token: string
}

interface ArtifactsRepo extends DisposableRpcValue {
  createToken(scope?: "read" | "write", ttl?: number): Promise<ArtifactsCreateTokenResult>
  info(): Promise<ArtifactsRepoInfo>
}

interface ArtifactsBinding {
  create(name: string, options?: { description?: string, readOnly?: boolean, setDefaultBranch?: string }): Promise<ArtifactsCreateRepoResult>
  get(name: string): Promise<ArtifactsRepo>
}

const dir = "/workspace"
const fileMetadataPath = ".vitehub/files.json"
const fileMetadataJournalPath = ".vitehub/files.pending.json"
const tokenRefreshWindow = 60_000
/** How long a Store without staged writes trusts the branch head that it loaded, in milliseconds. */
const remoteHeadCacheMs = 5_000

type FileMetadata = Pick<WorkspaceFile, "mediaType" | "metadata">

const fileMetadataSchema = object({
  mediaType: optional(string()),
  metadata: optional(pipe(record(string(), unknown()), check(value => value.source === undefined || typeof value.source === "string", "metadata.source must be a string when provided"))),
})
const fileMetadataFilesSchema = record(string(), fileMetadataSchema)
const fileMetadataJournalSchema = object({
  path: string(),
  existed: boolean(),
  digest: string(),
  metadata: fileMetadataSchema,
})

function parseJson(content: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(content))
}

function sameSnapshotEntry(
  left: WorkspaceSnapshot["entries"][string] | undefined,
  right: WorkspaceSnapshot["entries"][string] | undefined,
) {
  return (
    left?.digest === right?.digest &&
    left?.type === right?.type &&
    left?.size === right?.size &&
    JSON.stringify(left?.metadata) === JSON.stringify(right?.metadata)
  )
}

function tokenSecret(token: string) {
  return token.split("?expires=")[0] || token
}

function tokenExpiresAt(token: string) {
  const expires = token.match(/[?&]expires=(\d+)(?:&|$)/)?.[1]
  return expires ? Number(expires) * 1000 : 0
}

function disposeRpc(value: DisposableRpcValue | undefined) {
  value?.[Symbol.dispose]?.()
}

function encodeWorkspaceRepoName(workspaceName: string) {
  let encoded = ""
  for (const byte of new TextEncoder().encode(workspaceName)) {
    const character = String.fromCharCode(byte)
    if (/[a-zA-Z0-9.-]/.test(character)) encoded += character
    else if (character === "_") encoded += "__"
    else encoded += `_${byte.toString(16).padStart(2, "0")}`
  }
  return encoded
}

function repoName(options: CloudflareArtifactsWorkspaceStoreOptions, workspaceName: string) {
  return options.repo || `${options.repoPrefix || "vitehub-workspace-"}${encodeWorkspaceRepoName(workspaceName)}`
}

function hasArtifactsErrorCode(error: unknown, code: string, numericCode: number) {
  if (typeof error !== "object" || !error) return false
  const value = error as { code?: number | string, numericCode?: number }
  return value.code === code || value.numericCode === numericCode || value.code === numericCode
}

function isNonFastForward(error: unknown) {
  if (typeof error !== "object" || !error) return false
  const value = error as {
    code?: string
    data?: { prettyDetails?: string, reason?: string, result?: unknown }
    message?: string
  }
  if (value.code === "PushRejectedError" && value.data?.reason === "not-fast-forward") return true
  if (value.code !== "GitPushError") return false
  // provider-message-match: an isomorphic-git GitPushError keeps the server reason only as text.
  return /non-fast-forward|fetch first|stale info/i.test([
    value.message,
    value.data?.prettyDetails,
    JSON.stringify(value.data?.result),
  ].filter(Boolean).join(" "))
}

class CloudflareArtifactsWorkspaceStore implements WorkspaceStore {
  #baseline: WorkspaceSnapshot | undefined
  #branch = "main"
  #digests = new WeakMap<Uint8Array, string>()
  #files = new Map<string, FileMetadata>()
  #fs: MemoryFS | undefined
  #head: string | undefined
  #loadedAt = 0
  #pendingCommit: string | undefined
  /** Whether files or metadata changed since the last load or push. */
  #staged = false
  /** Metadata written since the last load or push, by absolute path. A rebase writes it again on the new head. */
  #stagedMeta = new Map<string, Uint8Array>()
  #remote: string | undefined
  #ready: Promise<void> | undefined
  #mutationQueue: Promise<void> = Promise.resolve()
  #token: { expiresAt: number, value: string } | undefined

  constructor(private options: CloudflareArtifactsWorkspaceStoreOptions, private workspaceName: string) {}

  /** Drops the staged writes. The next call clones the branch again, as the first call does. */
  async [workspaceStoreDiscard](): Promise<void> {
    await this.#mutate(async () => {
      // A read that already waited for the checkout keeps it. The next load replaces it.
      this.#files = new Map()
      this.#head = undefined
      this.#pendingCommit = undefined
      this.#ready = undefined
      this.#staged = false
      this.#stagedMeta = new Map()
    })
  }

  async readFile(path: string): Promise<WorkspaceFile | undefined> {
    const normalized = normalizeSafeWorkspacePath(path)
    await this.#ensure()
    return await this.#mutate(() => this.#readFile(normalized))
  }

  async #readFile(normalized: string): Promise<WorkspaceFile | undefined> {
    const filepath = this.#absolute(normalized)
    const content = await this.#fs!.promises.readFile(filepath).catch(() => undefined)
    if (!content) return undefined
    const fileMetadata = this.#files.get(normalized)
    return {
      path: normalized,
      content: content as Uint8Array,
      mediaType: fileMetadata?.mediaType,
      metadata: structuredClone(fileMetadata?.metadata),
    }
  }

  async writeFile(path: string, file: WorkspaceFile): Promise<void> {
    const normalized = normalizeSafeWorkspacePath(path)
    await this.#ensure()
    await this.#mutate(() => this.#writeFile(normalized, file))
  }

  async writeFileConditional(path: string, file: WorkspaceFile, ifDigest: string | null): Promise<void> {
    const normalized = normalizeSafeWorkspacePath(path)
    await this.#ensure()
    await this.#mutate(async () => {
      const current = await this.#stat(normalized).catch(() => undefined)
      assertWorkspaceDigest(normalized, ifDigest, current?.type === "file" ? current.digest : undefined)
      await this.#writeFile(normalized, file)
    })
  }

  async list(prefix = "", options: ListOptions = {}): Promise<WorkspaceEntry[]> {
    await this.#ensure()
    return await this.#mutate(() => this.#listEntries(prefix, options))
  }

  async #listEntries(prefix = "", options: ListOptions = {}): Promise<WorkspaceEntry[]> {
    const normalizedPrefix = normalizeSafeWorkspacePath(prefix, { allowEmpty: true })
    const entries: WorkspaceEntry[] = []

    for (const [absolute, entry] of this.#fs!.entries) {
      if (absolute === dir || !absolute.startsWith(`${dir}/`)) continue
      const path = normalizeWorkspacePath(absolute.slice(`${dir}/`.length))
      const root = path.split("/")[0]?.toLowerCase()
      if (!path || root === ".git" || root === ".vitehub") continue
      if (isExcludedWorkspacePath(path, options.exclude)) continue
      if (normalizedPrefix) {
        if (path === normalizedPrefix) continue
        if (!path.startsWith(`${normalizedPrefix}/`)) continue
      }
      if (!options.recursive && path.slice(normalizedPrefix ? normalizedPrefix.length + 1 : 0).includes("/")) continue
      if (entry.kind === "file") {
        const fileMetadata = this.#files.get(path)
        entries.push({
          digest: await this.#digest(entry.data),
          mediaType: fileMetadata?.mediaType,
          metadata: structuredClone(fileMetadata?.metadata),
          mtime: entry.mtimeMs,
          path,
          size: entry.data.byteLength,
          type: "file",
        })
      }
      else {
        entries.push({ mtime: entry.mtimeMs, path, type: "directory" })
      }
    }

    return entries.sort((a, b) => a.path.localeCompare(b.path))
  }

  async #digest(data: Uint8Array): Promise<string> {
    let digest = this.#digests.get(data)
    if (digest === undefined) {
      digest = await sha256(data)
      this.#digests.set(data, digest)
    }
    return digest
  }

  async glob(pattern: string | string[], options: GlobOptions = {}): Promise<WorkspaceEntry[]> {
    const patterns = Array.isArray(pattern) ? pattern.map(normalizeSafeWorkspacePattern) : normalizeSafeWorkspacePattern(pattern)
    const { cwd, matches } = createWorkspaceGlobMatcher(patterns, options)
    const entries = await this.list(cwd, { recursive: true })
    return entries.filter(entry => entry.type === "file" && matches(entry.path))
  }

  async stat(path: string): Promise<WorkspaceStat | undefined> {
    const normalized = normalizeSafeWorkspacePath(path)
    await this.#ensure()
    return await this.#mutate(() => this.#stat(normalized))
  }

  async #stat(normalized: string): Promise<WorkspaceStat | undefined> {
    const stat = await this.#fs!.promises.stat(this.#absolute(normalized)).catch(() => undefined) as { isFile(): boolean, isDirectory(): boolean, mtimeMs?: number, size?: number } | undefined
    if (!stat) return undefined
    const entry = this.#fs!.entries.get(this.#fs!.normalize(this.#absolute(normalized)))
    const fileMetadata = stat.isFile() ? this.#files.get(normalized) : undefined
    return {
      digest: entry?.kind === "file" ? await this.#digest(entry.data) : undefined,
      mediaType: fileMetadata?.mediaType,
      metadata: structuredClone(fileMetadata?.metadata),
      mtime: stat.mtimeMs,
      path: normalized,
      size: stat.isFile() ? stat.size : undefined,
      type: stat.isDirectory() ? "directory" : "file",
    }
  }

  async mkdir(path: string, options: MkdirOptions = {}): Promise<void> {
    const normalized = normalizeSafeWorkspacePath(path)
    await this.#ensure()
    await this.#mutate(() => this.#fs!.promises.mkdir(this.#absolute(normalized), { recursive: options.recursive ?? true }))
  }

  async [replaceStorePath]({ path, directories, files, removeTree }: WorkspaceReplacement): Promise<void> {
    await this.#ensure()
    await this.#mutate(async () => {
      const previous = this.#fs!
      const metadata = this.#files
      const staged = this.#staged
      this.#fs = previous.fork()
      this.#files = new Map(metadata)
      try {
        if (removeTree) {
          this.#fs.deleteTree(this.#absolute(path))
          for (const key of this.#files.keys()) {
            if (key === path || key.startsWith(`${path}/`)) this.#files.delete(key)
          }
          for (const directory of directories) await this.#fs.promises.mkdir(this.#absolute(directory), { recursive: true })
          this.#staged = true
        }
        for (const file of files) await this.#writeFile(file.path, file)
        if (!files.length) await this.#writeFileMetadata()
      }
      catch (error) {
        this.#fs = previous
        this.#files = metadata
        this.#staged = staged
        throw error
      }
    })
  }

  async removeEmptyDirectory(path: string): Promise<void> {
    const normalized = normalizeSafeWorkspacePath(path, { allowEmpty: true })
    if (!normalized) return
    await this.#ensure()
    await this.#mutate(async () => {
      await this.#fs!.promises.rmdir(this.#absolute(normalized)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error
      })
    })
  }

  async rm(path: string, options: RmOptions = {}): Promise<void> {
    const normalized = normalizeSafeWorkspacePath(path)
    await this.#ensure()
    await this.#mutate(async () => {
      if (options.ifDigest !== undefined) assertWorkspaceDigest(path, options.ifDigest, (await this.#stat(normalized))?.digest)
      const absolute = this.#absolute(normalized)
      const stat = await this.#fs!.promises.stat(absolute).catch(() => undefined) as { isDirectory(): boolean } | undefined
      if (!stat) {
        if (options.force) return
        throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
      }
      if (stat.isDirectory() && !options.recursive) {
        const children = await this.#fs!.promises.readdir(absolute)
        if (children.length) throw workspaceError(`[vitehub] Workspace directory is not empty: ${path}.`)
      }
      const removed = this.#fs!.deleteTree(absolute)
      if (!removed && !options.force) throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
      if (removed) this.#staged = true
      for (const key of this.#files.keys()) {
        if (key === normalized || key.startsWith(`${normalized}/`)) this.#files.delete(key)
      }
      await this.#writeFileMetadata()
    })
  }

  async snapshot(options: SnapshotOptions = {}): Promise<WorkspaceSnapshot> {
    await this.#ensure()
    return this.#mutate(() => this.#createSnapshot(options))
  }

  async rebase(options: WorkspaceRebaseOptions = {}): Promise<void> {
    await this.#ensure()
    await this.#mutate(async () => await this.#rebase(options))
  }

  /** Load the current branch head and write the staged changes on it again. A path that changed on both sides fails with its name in `details.paths`. */
  async #rebase(options: WorkspaceRebaseOptions): Promise<void> {
    const baseline = this.#baseline
    const current = await createSnapshotFromEntries(
      await this.#listEntries("", { recursive: true }),
    )
    const changes = diffSnapshots(baseline, current).entries.filter(
      change => change.before?.type === "file" || change.after?.type === "file",
    )

    const local = new Map<string, WorkspaceFile | undefined>()
    for (const change of changes)
      local.set(change.path, change.after ? await this.#readFile(change.path) : undefined)
    const previous = {
      baseline: this.#baseline,
      branch: this.#branch,
      files: this.#files,
      fs: this.#fs,
      head: this.#head,
      pendingCommit: this.#pendingCommit,
      remote: this.#remote,
      staged: this.#staged,
      stagedMeta: this.#stagedMeta,
    }
    const restore = () => {
      this.#baseline = previous.baseline
      this.#branch = previous.branch
      this.#files = previous.files
      this.#fs = previous.fs
      this.#head = previous.head
      this.#pendingCommit = previous.pendingCommit
      this.#remote = previous.remote
      this.#staged = previous.staged
      this.#stagedMeta = previous.stagedMeta
    }

    try {
      this.#files = new Map()
      this.#pendingCommit = undefined
      await this.#load()
      const remoteChanges = new Map(
        diffSnapshots(baseline, this.#baseline!).entries.map(change => [change.path, change]),
      )
      const takeRemote = new Set(options.takeRemote || [])
      const conflicts = changes
        .filter(change =>
          remoteChanges.has(change.path) &&
          !takeRemote.has(change.path) &&
          !sameSnapshotEntry(current.entries[change.path], this.#baseline?.entries[change.path]))
        .map(change => change.path)
        .sort()
      if (conflicts.length) {
        throw workspaceConflict(
          `[vitehub] Cloudflare Artifacts Workspace Store rebase conflict: ${conflicts.join(", ")} changed locally and remotely.`,
          { details: { branch: this.#branch, paths: conflicts } },
        )
      }
      let replayed = 0
      for (const change of changes) {
        if (remoteChanges.has(change.path) && takeRemote.has(change.path)) continue
        replayed++
        const file = local.get(change.path)
        if (file) await this.#writeFile(change.path, file)
        else {
          this.#fs!.deleteTree(this.#absolute(change.path))
          this.#files.delete(change.path)
          await this.#writeFileMetadata()
        }
      }
      for (const [path, bytes] of previous.stagedMeta) {
        if (bytes.byteLength) await this.#fs!.promises.writeFile(path, bytes)
        else this.#fs!.deleteTree(path)
      }
      this.#stagedMeta = new Map(previous.stagedMeta)
      this.#staged = replayed > 0 || previous.stagedMeta.size > 0
    }
    catch (error) {
      restore()
      throw error
    }
  }

  /**
   * Commit and push the staged changes. When the branch moved since the Store loaded, for example because another
   * isolate pushed, the Store loads the new head, writes the staged changes on it again, and pushes once more. A path
   * that changed on both sides, or a second move, fails with `WORKSPACE_CONFLICT`.
   */
  async #createSnapshot(options: SnapshotOptions, retry = true): Promise<WorkspaceSnapshot> {
    const git = await import("isomorphic-git")
    const http = await import("isomorphic-git/http/web")
    const matrix = await git.statusMatrix({ dir, fs: this.#fs! as never, ignored: true })
    const removed: string[] = []
    const added: string[] = []
    for (const [filepath, head, workdir, stage] of matrix) {
      if (filepath.startsWith(".git/")) continue
      if (workdir === 0 && (head !== 0 || stage !== 0)) removed.push(filepath)
      else if (workdir !== stage) added.push(filepath)
    }
    // Each call rewrites the Git index once, so stage the whole snapshot in two calls.
    if (removed.length) await git.remove({ dir, filepath: removed, fs: this.#fs! as never })
    if (added.length) await git.add({ dir, filepath: added, force: true, fs: this.#fs! as never })
    const changed = removed.length > 0 || added.length > 0

    if (changed || (!this.#head && !this.#pendingCommit)) {
      this.#pendingCommit = await git.commit({
        author: options.author ?? { email: "workspace@vitehub.dev", name: "ViteHub Workspace" },
        committer: { email: "workspace@vitehub.dev", name: "ViteHub Workspace" },
        dir,
        fs: this.#fs! as never,
        message: options.name || "Update workspace",
      })
    }

    const id = this.#pendingCommit
    if (id) {
      const token = await this.#writeToken()
      try {
        await git.push({
          dir,
          fs: this.#fs! as never,
          http,
          onAuth: () => ({ password: token, username: "x" }),
          ref: this.#branch,
          url: this.#remote!,
        })
      }
      catch (error) {
        if (isNonFastForward(error)) {
          if (retry) {
            await this.#rebase({})
            return await this.#createSnapshot(options, false)
          }
          throw workspaceConflict(
            `[vitehub] Workspace "${this.workspaceName}" changed remotely while snapshotting branch "${this.#branch}". Reload the Workspace before retrying.`,
            { cause: error },
          )
        }
        throw error
      }
      this.#head = id
      this.#pendingCommit = undefined
    }
    this.#staged = false
    this.#stagedMeta = new Map()
    this.#loadedAt = Date.now()

    const snapshot = await createSnapshotFromEntries(await this.#listEntries("", { recursive: true }), options.name)
    this.#baseline = { ...snapshot, id: id || this.#head || snapshot.id }
    return this.#baseline
  }

  async diff(options: DiffOptions = {}): Promise<WorkspaceDiff> {
    await this.#ensure()
    return await this.#mutate(async () => {
      const from = options.from || this.#baseline
      const to = await createSnapshotFromEntries(await this.#listEntries("", { recursive: true }))
      return diffSnapshots(from, to)
    })
  }

  async getMeta(key: string): Promise<unknown> {
    const path = this.#metaAbsolute(key)
    await this.#ensure()
    return await this.#mutate(async () => {
      const content = await this.#fs!.promises.readFile(path).catch(() => undefined)
      const bytes = content === undefined ? undefined : contentToBytes(content as Uint8Array)
      // Earlier versions wrote `undefined` as an empty file.
      if (!bytes?.byteLength) return undefined
      return JSON.parse(new TextDecoder().decode(bytes))
    })
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    const path = this.#metaAbsolute(key)
    await this.#ensure()
    await this.#mutate(async () => {
      // `undefined` removes the key, as JSON has no value for it. The staged empty bytes replay the removal.
      const bytes = value === undefined ? new Uint8Array() : contentToBytes(JSON.stringify(value))
      if (bytes.byteLength) await this.#fs!.promises.writeFile(path, bytes)
      else this.#fs!.deleteTree(path)
      this.#stagedMeta.set(path, bytes)
      this.#staged = true
    })
  }

  async #writeFile(path: string, file: WorkspaceFile): Promise<void> {
    file = { ...file, metadata: copyJsonFileMetadata(path, file.metadata) }
    const existed = await this.#fs!.promises.stat(this.#absolute(path)).then(stat => stat.isFile()).catch(() => false)
    const content = contentToBytes(file.content)
    const digest = await sha256(content)
    await this.#fs!.promises.writeFile(this.#internalAbsolute(fileMetadataJournalPath), JSON.stringify({ path, existed, digest, metadata: { mediaType: file.mediaType, metadata: file.metadata } }))
    await this.#fs!.promises.writeFile(this.#absolute(path), content)
    this.#staged = true
    if (file.mediaType !== undefined || file.metadata !== undefined) {
      this.#files.set(path, { mediaType: file.mediaType, metadata: file.metadata })
    }
    else this.#files.delete(path)
    await this.#writeFileMetadata()
    this.#fs!.deleteTree(this.#internalAbsolute(fileMetadataJournalPath))
  }

  #absolute(path: string) {
    return `${dir}/${path}`
  }

  #internalAbsolute(path: string) {
    return `${dir}/${normalizeWorkspacePath(path)}`
  }

  #metaAbsolute(key: string) {
    const normalized = normalizeSafeWorkspacePath(key.endsWith(".json") ? key : `${key}.json`)
    return this.#internalAbsolute(`.vitehub/meta/${normalized}`)
  }

  async #loadFileMetadata(): Promise<void> {
    const content = await this.#fs!.promises.readFile(this.#internalAbsolute(fileMetadataPath)).catch(() => undefined)
    if (content) {
      const files = parse(fileMetadataFilesSchema, parseJson(contentToBytes(content)))
      this.#files = new Map(Object.entries(files).map(([path, file]) => [path, { ...file, metadata: copyJsonFileMetadata(path, file.metadata) }]))
    }
    const pending = await this.#fs!.promises.readFile(this.#internalAbsolute(fileMetadataJournalPath)).catch(() => undefined)
    if (!pending) return
    let journal
    try {
      journal = parse(fileMetadataJournalSchema, parseJson(contentToBytes(pending)))
      journal.metadata.metadata = copyJsonFileMetadata(journal.path, journal.metadata.metadata)
    }
    catch {
      // Interrupted journal writes cannot safely supply recovery metadata.
      this.#fs!.deleteTree(this.#internalAbsolute(fileMetadataJournalPath))
      return
    }
    try {
      if (journal.path && await this.#fs!.promises.stat(this.#absolute(journal.path)).then(stat => stat.isFile()).catch(() => false)) {
        const content = await this.#fs!.promises.readFile(this.#absolute(journal.path))
        if (await sha256(contentToBytes(content)) !== journal.digest) return
        if (journal.metadata && (journal.metadata.mediaType !== undefined || journal.metadata.metadata !== undefined)) this.#files.set(journal.path, journal.metadata)
        else this.#files.delete(journal.path)
        await this.#writeFileMetadata()
      }
    }
    finally { this.#fs!.deleteTree(this.#internalAbsolute(fileMetadataJournalPath)) }
  }

  async #writeFileMetadata(): Promise<void> {
    const path = this.#internalAbsolute(fileMetadataPath)
    if (!this.#files.size) {
      this.#fs!.deleteTree(path)
      return
    }
    const files = Object.fromEntries([...this.#files.entries()].sort(([a], [b]) => a.localeCompare(b)))
    await this.#fs!.promises.writeFile(path, JSON.stringify(files))
  }

  #rememberToken(value: string, expiresAt?: string) {
    this.#token = {
      expiresAt: (expiresAt ? Date.parse(expiresAt) : 0) || tokenExpiresAt(value),
      value: tokenSecret(value),
    }
  }

  async #writeToken(repo?: ArtifactsRepo): Promise<string> {
    if (this.#token && this.#token.expiresAt > Date.now() + tokenRefreshWindow) return this.#token.value
    const tokenRepo = repo || await this.#getBinding().get(repoName(this.options, this.workspaceName))
    let token: ArtifactsCreateTokenResult | undefined
    try {
      token = await tokenRepo.createToken("write", 3600)
      this.#rememberToken(token.plaintext, token.expiresAt)
      return this.#token!.value
    }
    finally {
      disposeRpc(token)
      if (!repo) disposeRpc(tokenRepo)
    }
  }

  #getBinding(): ArtifactsBinding {
    const bindingName = this.options.binding || "WORKSPACE_ARTIFACTS"
    const binding = getActiveCloudflareBinding<ArtifactsBinding>(bindingName)
      || (globalThis as Record<string, unknown>)[bindingName] as ArtifactsBinding | undefined
    if (!binding) throw workspaceError(`[vitehub] Cloudflare Artifacts binding "${bindingName}" not found.`)
    return binding
  }

  /**
   * Load the branch once. A Store without staged changes that loaded more than `remoteHeadCacheMs` ago asks for the
   * branch head again and loads it when it moved, so a Store that one isolate keeps for many requests sees pushes from
   * other writers before it stages new changes.
   */
  async #ensure(): Promise<void> {
    const wasReady = !!this.#ready
    // A failed load, such as a network error, lets the next call try again.
    this.#ready ||= this.#load().catch((error: unknown) => {
      this.#ready = undefined
      throw error
    })
    await this.#ready
    if (!wasReady) return
    await this.#mutate(async () => {
      if (this.#staged || this.#pendingCommit || Date.now() - this.#loadedAt < remoteHeadCacheMs) return
      const head = await this.#remoteHead()
      if (head === this.#head) {
        this.#loadedAt = Date.now()
        return
      }
      const previous = {
        baseline: this.#baseline,
        branch: this.#branch,
        files: this.#files,
        fs: this.#fs,
        head: this.#head,
        remote: this.#remote,
      }
      try {
        this.#files = new Map()
        this.#head = undefined
        await this.#load()
      }
      catch (error) {
        // Keep the last complete tree and retry the refresh before another read or write.
        this.#baseline = previous.baseline
        this.#branch = previous.branch
        this.#files = previous.files
        this.#fs = previous.fs
        this.#head = previous.head
        this.#remote = previous.remote
        throw error
      }
    })
  }

  async #remoteHead(): Promise<string | undefined> {
    const git = await import("isomorphic-git")
    const http = await import("isomorphic-git/http/web")
    const token = await this.#writeToken()
    const branchRef = `refs/heads/${this.#branch}`
    const refs = await git.listServerRefs({
      http,
      onAuth: () => ({ password: token, username: "x" }),
      prefix: branchRef,
      url: this.#remote!,
    })
    return refs.find(ref => ref.ref === branchRef)?.oid
  }

  #mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation)
    this.#mutationQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  async #load(): Promise<void> {
    const git = await import("isomorphic-git")
    const http = await import("isomorphic-git/http/web")
    const binding = this.#getBinding()
    const name = repoName(this.options, this.workspaceName)
    let created: ArtifactsCreateRepoResult | undefined
    let repo: ArtifactsRepo | undefined
    let repoInfo: ArtifactsCreateRepoResult | ArtifactsRepoInfo | undefined
    try {
      try {
        repo = await binding.get(name)
      }
      catch (error) {
        if (!hasArtifactsErrorCode(error, "NOT_FOUND", 10200)) throw error
        try {
          created = await binding.create(name, {
            description: `ViteHub workspace ${this.workspaceName}`,
            readOnly: false,
            setDefaultBranch: this.options.branch || "main",
          })
        }
        catch (createError) {
          if (!hasArtifactsErrorCode(createError, "ALREADY_EXISTS", 10201)) throw createError
        }
        repo = await binding.get(name)
      }

      repoInfo = created || await repo.info()
      this.#remote = repoInfo.remote
      this.#branch = this.options.branch || repoInfo.defaultBranch || "main"
      if (created) this.#rememberToken(created.token)
      this.#fs = new MemoryFS()
      await this.#fs.promises.mkdir(dir, { recursive: true })
      const token = await this.#writeToken(repo)
      const branchRef = `refs/heads/${this.#branch}`
      const hasBranch = (
        await git.listServerRefs({
          http,
          onAuth: () => ({ password: token, username: "x" }),
          prefix: branchRef,
          url: this.#remote,
        })
      ).some(ref => ref.ref === branchRef)
      if (!hasBranch) {
        await git.init({ defaultBranch: this.#branch, dir, fs: this.#fs as never })
      }
      else {
        await git.clone({
          depth: 1,
          dir,
          fs: this.#fs as never,
          http,
          onAuth: () => ({ password: token, username: "x" }),
          ref: this.#branch,
          singleBranch: true,
          url: this.#remote,
        })
        this.#head = await git.resolveRef({ dir, fs: this.#fs as never, ref: this.#branch })
      }
    }
    finally {
      try {
        disposeRpc(repoInfo)
        if (created !== repoInfo) disposeRpc(created)
      }
      finally {
        disposeRpc(repo)
      }
    }
    await this.#loadFileMetadata()
    const baseline = await createSnapshotFromEntries(await this.#listEntries("", { recursive: true }))
    this.#baseline = this.#head ? { ...baseline, id: this.#head } : baseline
    this.#loadedAt = Date.now()
    this.#staged = false
    this.#stagedMeta = new Map()
  }
}

export function createCloudflareArtifactsWorkspaceStore(options: CloudflareArtifactsWorkspaceStoreOptions, workspaceName: string): WorkspaceStore {
  return new CloudflareArtifactsWorkspaceStore(options, workspaceName)
}
