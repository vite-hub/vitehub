import { workspaceConflict, workspaceError } from "../../core/errors.ts"
import { contentToBytes, isExcludedWorkspacePath, normalizeSafeWorkspacePath, normalizeSafeWorkspacePattern, normalizeWorkspacePath, sha256 } from "../../core/path.ts"
import { createWorkspaceGlobMatcher } from "../../core/glob.ts"
import { ownedBlobPrefix } from "../../storage/owned-blob-prefix.ts"
import { resolveRuntimeVercelBlobWorkspaceStore } from "../../storage/provider.ts"
import { createCurrentSnapshotFromStore, diffSnapshots } from "../../storage/utils.ts"

import type { VercelBlobSdk } from "@vite-hub/blob/internal/vercel-blob"
import { provideWorkspaceStoreTarget } from "../../storage/target.ts"
import { replaceStorePath, replacementRecoveryError, type WorkspaceReplacement } from "../../storage/replacement.ts"
import type {
  DiffOptions,
  GlobOptions,
  ListOptions,
  MkdirOptions,
  RmOptions,
  SnapshotOptions,
  VercelBlobWorkspaceStoreOptions,
  WorkspaceDiff,
  WorkspaceEntry,
  WorkspaceFile,
  WorkspaceSnapshot,
  WorkspaceStat,
  WorkspaceStore,
} from "../../core/types.ts"
import { workspaceErrorDiagnostics } from "../../error-diagnostics.ts"
import { isRecord } from "@vite-hub/internal/object"

type BlobListItem = {
  key: string
  size?: number
  lastModified?: number
  type?: string
}

type BlobListResult = {
  items: BlobListItem[]
  cursor?: string
  hasMore?: boolean
}

// Shared across Store instances: keep byte/attribute publication and recovery together.
// This is process-local; callers sharing a Blob store across hosts must coordinate writes.
const fileMutations = new Map<string, Promise<void>>()

async function serializeFileMutation(key: string, mutate: () => Promise<void>): Promise<void> {
  const previous = fileMutations.get(key) || Promise.resolve()
  const pending = previous.catch(() => {}).then(mutate)
  fileMutations.set(key, pending)
  try {
    await pending
  }
  finally {
    if (fileMutations.get(key) === pending) fileMutations.delete(key)
  }
}

function invalidBlobListResponse(): never {
  throw workspaceErrorDiagnostics.WORKSPACE_R0033({ message: "Unexpected Vercel Blob list response." })
}

function parseBlobListResponse(value: unknown): BlobListResult {
  if (!isRecord(value) || !Array.isArray(value.blobs)) invalidBlobListResponse()
  const items = value.blobs.map((item: unknown): BlobListItem => {
    if (!isRecord(item)) invalidBlobListResponse()
    const pathname = item.pathname
    const size = item.size
    const uploadedAt = item.uploadedAt
    if (typeof pathname !== "string" || !pathname) invalidBlobListResponse()
    if (size !== undefined && (typeof size !== "number" || !Number.isFinite(size) || size < 0)) invalidBlobListResponse()
    if (uploadedAt !== undefined && (!(uploadedAt instanceof Date) || Number.isNaN(uploadedAt.getTime()))) invalidBlobListResponse()
    return {
      key: pathname,
      lastModified: uploadedAt instanceof Date ? uploadedAt.getTime() : undefined,
      size: typeof size === "number" ? size : undefined,
    }
  })
  const cursor = value.cursor
  const hasMore = value.hasMore
  if (cursor !== undefined && typeof cursor !== "string") invalidBlobListResponse()
  if (hasMore !== undefined && typeof hasMore !== "boolean") invalidBlobListResponse()
  if (hasMore === true && !cursor) invalidBlobListResponse()
  return {
    cursor: cursor === undefined ? undefined : cursor,
    hasMore: hasMore === undefined ? undefined : hasMore,
    items,
  }
}

function joinBlobPath(...parts: string[]) {
  return parts.map(part => normalizeWorkspacePath(part)).filter(Boolean).join("/")
}

function contentType(path: string, fallback?: string) {
  if (fallback) return fallback
  if (path.endsWith(".json")) return "application/json; charset=utf-8"
  if (path.endsWith(".md") || path.endsWith(".txt")) return "text/plain; charset=utf-8"
}

function auth(options: VercelBlobWorkspaceStoreOptions) {
  return options.token ? { token: options.token } : {}
}

function isNotFoundError(error: unknown): boolean {
  return Object(error).code === "NotFound"
}

async function createVercelBlobClient(options: VercelBlobWorkspaceStoreOptions) {
  const blob = await importVercelBlobPeer()
  const access = options.access || "private"
  return {
    isMissing(error: unknown): boolean {
      return error instanceof blob.BlobNotFoundError
    },
    async delete(key: string): Promise<void> {
      await blob.del(key, auth(options))
    },
    async download(key: string): Promise<Blob | undefined> {
      try {
        const readKey = access === "public"
          ? `${key}?vitehubCacheBust=${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
          : key
        const result = await blob.get(readKey, {
          access,
          headers: { "cache-control": "no-cache, no-store" },
          useCache: false,
          ...auth(options),
        })
        if (!result) return undefined
        if (result.statusCode !== 200) throw workspaceErrorDiagnostics.WORKSPACE_R0033({ message: `Unexpected Vercel Blob response: ${result.statusCode}.` })
        return await new Response(result.stream, {
          headers: result.blob.contentType ? { "content-type": result.blob.contentType } : undefined,
        }).blob()
      }
      catch (error) {
        if (isNotFoundError(error)) return undefined
        throw error
      }
    },
    async head(key: string): Promise<BlobListItem | undefined> {
      const result = await blob.head(key, auth(options)).catch((error: unknown) => {
        if (error instanceof blob.BlobNotFoundError) return undefined
        throw error
      })
      if (!result) return undefined
      return {
        key: result.pathname,
        lastModified: result.uploadedAt.getTime(),
        size: result.size,
        type: result.contentType,
      }
    },
    async list(optionsInput: { cursor?: string, limit?: number, prefix: string }): Promise<BlobListResult> {
      const result: unknown = await blob.list({ ...optionsInput, ...auth(options) })
      const parsed = parseBlobListResponse(result)
      return {
        ...parsed,
      }
    },
    async upload(key: string, body: Blob | Uint8Array | string, uploadOptions: { contentType?: string } = {}): Promise<void> {
      await blob.put(key, body, {
        access,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: uploadOptions.contentType,
        ...auth(options),
      })
    },
  }
}

async function importVercelBlobPeer(): Promise<VercelBlobSdk> {
  const testImport = (globalThis as { __vitehubWorkspaceImportVercelBlobPeer?: () => Promise<unknown> }).__vitehubWorkspaceImportVercelBlobPeer
  // @vercel/blob is about 480 KB. Load it with the first Blob call, not with every server start.
  return testImport ? await testImport() as VercelBlobSdk : (await import("@vite-hub/blob/internal/vercel-blob")).vercelBlob
}

class VercelBlobWorkspaceStore implements WorkspaceStore {
  #baseline: WorkspaceSnapshot | undefined
  #options: VercelBlobWorkspaceStoreOptions
  #files: ReturnType<typeof createVercelBlobClient> | undefined

  #root: string
  #legacyRoot: string

  constructor(options: VercelBlobWorkspaceStoreOptions, workspaceName: string) {
    this.#options = resolveRuntimeVercelBlobWorkspaceStore(options, typeof process !== "undefined" ? process.env : {})
    this.#root = joinBlobPath(ownedBlobPrefix("workspaces", this.#options.prefix, "Workspace"), workspaceName)
    const legacyPrefix = this.#options.prefix ?? ".vitehub/workspaces"
    this.#legacyRoot = joinBlobPath(legacyPrefix, workspaceName)
    provideWorkspaceStoreTarget(this, () => ({
      provider: "vercel",
      hasFileDescendants: async path => {
        const normalized = normalizeSafeWorkspacePath(path)
        const targets = await this.#removalTargets(normalized, true)
        return [...targets.keys()].some(key => key !== this.#fileKey(normalized) && key !== this.#legacyFileKey(normalized))
      },
    }))
  }

  #fileKey(path: string, options: { allowEmpty?: boolean } = {}) {
    return joinBlobPath(this.#root, "files", normalizeSafeWorkspacePath(path, { allowEmpty: options.allowEmpty }))
  }

  #legacyFileKey(path: string, options: { allowEmpty?: boolean } = {}) {
    return joinBlobPath(this.#legacyRoot, "files", normalizeSafeWorkspacePath(path, { allowEmpty: options.allowEmpty }))
  }

  async #client() {
    // A failed load lets the next call try again.
    this.#files ||= createVercelBlobClient(this.#options).catch((error: unknown) => {
      this.#files = undefined
      throw error
    })
    return await this.#files
  }

  #metaKey(key: string) {
    return joinBlobPath(this.#root, ".vitehub/meta", normalizeSafeWorkspacePath(key.endsWith(".json") ? key : `${key}.json`))
  }

  #fileAttributesKey(path: string) {
    return joinBlobPath(this.#root, ".vitehub/file-attributes", `${normalizeSafeWorkspacePath(path)}.json`)
  }

  #legacyFileAttributesKey(path: string) {
    return joinBlobPath(this.#legacyRoot, ".vitehub/file-attributes", `${normalizeSafeWorkspacePath(path)}.json`)
  }

  #snapshotKey(id: string) {
    return joinBlobPath(this.#root, ".vitehub/snapshots", `${id}.json`)
  }

  #legacyMetaKey(key: string) {
    return joinBlobPath(this.#legacyRoot, ".vitehub/meta", normalizeSafeWorkspacePath(key.endsWith(".json") ? key : `${key}.json`))
  }

  async readFile(path: string): Promise<WorkspaceFile | undefined> {
    const normalized = normalizeSafeWorkspacePath(path)
    const pathname = this.#fileKey(normalized)
    let attributesPath = this.#fileAttributesKey(normalized)
    let file = await (await this.#client()).download(pathname)
    if (!file && this.#legacyRoot !== this.#root) {
      attributesPath = this.#legacyFileAttributesKey(normalized)
      file = await (await this.#client()).download(this.#legacyFileKey(normalized))
    }
    if (!file) return undefined
    const bytes = await file.arrayBuffer()
    const attributes = await this.#readJson(attributesPath) as { mediaType?: unknown, metadata?: unknown } | undefined
    return {
      content: new Uint8Array(bytes),
      ...(typeof attributes?.mediaType === "string" ? { mediaType: attributes.mediaType } : {}),
      ...(attributes?.metadata && typeof attributes.metadata === "object" && !Array.isArray(attributes.metadata) ? { metadata: attributes.metadata as Record<string, unknown> } : {}),
      path: normalized,
    }
  }

  async writeFile(path: string, file: WorkspaceFile): Promise<void> {
    const normalized = normalizeSafeWorkspacePath(path)
    await serializeFileMutation(this.#fileKey(normalized), async () => {
      const attributes = {
        ...(file.mediaType ? { mediaType: file.mediaType } : {}),
        ...(file.metadata ? { metadata: file.metadata } : {}),
      }
      const serializedAttributes = Object.keys(attributes).length > 0 ? JSON.stringify(attributes) : undefined
      const client = await this.#client()
      const fileKey = this.#fileKey(normalized)
      const attributesKey = this.#fileAttributesKey(normalized)
      // Preserve the current root exactly; removing a failed new write exposes any legacy file again.
      const [previousFile, previousAttributes] = await Promise.all([client.download(fileKey), client.download(attributesKey)])
      await client.upload(fileKey, new Blob([contentToBytes(file.content) as any]), {
        contentType: contentType(normalized, file.mediaType),
      })
      try {
        if (serializedAttributes !== undefined) {
          await client.upload(attributesKey, serializedAttributes, { contentType: "application/json; charset=utf-8" })
        }
        else {
          await client.delete(attributesKey).catch((error: unknown) => {
            if (!client.isMissing(error)) throw error
          })
        }
      }
      catch (error) {
        const restore = async (key: string, previous: Blob | undefined) => {
          if (previous) await client.upload(key, previous, { contentType: previous.type })
          else await client.delete(key)
        }
        const restored = await Promise.allSettled([restore(fileKey, previousFile), restore(attributesKey, previousAttributes)])
        const failures = restored.filter(result => result.status === "rejected").map(result => result.reason)
        if (failures.length) throw new AggregateError([error, ...failures], "Vercel Blob write failed and rollback could not complete.")
        throw error
      }
    })
  }

  async list(prefix = "", options: ListOptions = {}): Promise<WorkspaceEntry[]> {
    const normalizedPrefix = normalizeSafeWorkspacePath(prefix, { allowEmpty: true })
    const filePrefix = this.#fileKey(normalizedPrefix, { allowEmpty: true })
    const currentBase = `${this.#fileKey("", { allowEmpty: true })}/`
    const legacyBase = `${this.#legacyFileKey("", { allowEmpty: true })}/`
    const files = await this.#listBlobs(normalizedPrefix ? `${filePrefix}/` : currentBase)
    const legacyFiles = this.#legacyRoot === this.#root ? [] : await this.#listBlobs(normalizedPrefix ? `${this.#legacyFileKey(normalizedPrefix, { allowEmpty: true })}/` : legacyBase)
    const attributeKeys = new Set<string>()
    if (files.length || legacyFiles.length) {
      for (const blob of await this.#listBlobs(`${joinBlobPath(this.#root, ".vitehub/file-attributes", normalizedPrefix)}/`)) attributeKeys.add(blob.key)
      if (this.#legacyRoot !== this.#root) {
        for (const blob of await this.#listBlobs(`${joinBlobPath(this.#legacyRoot, ".vitehub/file-attributes", normalizedPrefix)}/`)) attributeKeys.add(blob.key)
      }
    }
    const entries = new Map<string, WorkspaceEntry>()
    const entryAttributes = new Map<string, string>()

    // Process legacy entries first so entries under the current root always win
    // when both roots contain the same workspace path during migration.
    for (const blob of [...legacyFiles, ...files]) {
      // Check the current root first because an accepted custom prefix can
      // make the legacy root a prefix of the current root.
      const base = blob.key.startsWith(currentBase) ? currentBase : legacyBase
      const path = normalizeWorkspacePath(blob.key.slice(base.length))
      if (!path) continue
      if (isExcludedWorkspacePath(path, options.exclude)) continue
      if (normalizedPrefix && !path.startsWith(`${normalizedPrefix}/`)) continue
      const relative = normalizedPrefix ? path.slice(normalizedPrefix.length + 1) : path
      if (!options.recursive && relative.includes("/")) {
        const child = relative.split("/")[0]!
        const directory = normalizedPrefix ? `${normalizedPrefix}/${child}` : child
        entries.set(directory, { path: directory, type: "directory" })
        continue
      }

      const attributesPath = base === currentBase ? this.#fileAttributesKey(path) : this.#legacyFileAttributesKey(path)
      entryAttributes.set(path, attributesPath)
      entries.set(path, {
        mtime: blob.lastModified,
        path,
        size: blob.size,
        type: "file",
      })

      if (options.recursive) {
        const parts = path.split("/")
        for (let index = 1; index < parts.length; index++) {
          const dir = parts.slice(0, index).join("/")
          if (isExcludedWorkspacePath(dir, options.exclude)) continue
          entries.set(dir, { path: dir, type: "directory" })
        }
      }
    }

    // Hydrate only winning file entries, in bounded batches of downloads.
    const pendingAttributes = [...entryAttributes].filter(([path, key]) => entries.get(path)?.type === "file" && attributeKeys.has(key))
    for (let index = 0; index < pendingAttributes.length; index += 8) {
      await Promise.all(pendingAttributes.slice(index, index + 8).map(async ([path, key]) => {
        const attributes = await this.#readJson(key) as { mediaType?: unknown, metadata?: unknown } | undefined
        const entry = entries.get(path)!
        if (typeof attributes?.mediaType === "string") entry.mediaType = attributes.mediaType
        if (attributes?.metadata && typeof attributes.metadata === "object" && !Array.isArray(attributes.metadata)) {
          entry.metadata = attributes.metadata as Record<string, unknown>
        }
      }))
    }

    return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path))
  }

  async glob(pattern: string | string[], options: GlobOptions = {}): Promise<WorkspaceEntry[]> {
    const patterns = Array.isArray(pattern) ? pattern.map(normalizeSafeWorkspacePattern) : normalizeSafeWorkspacePattern(pattern)
    const { cwd, matches } = createWorkspaceGlobMatcher(patterns, options)
    const entries = await this.list(cwd, { recursive: true })
    return entries.filter(entry => entry.type === "file" && matches(entry.path))
  }

  async stat(path: string): Promise<WorkspaceStat | undefined> {
    const normalized = normalizeSafeWorkspacePath(path)
    const file = await this.readFile(normalized)
    if (file) {
      const bytes = contentToBytes(file.content)
      return {
        digest: await sha256(bytes),
        ...(file.mediaType ? { mediaType: file.mediaType } : {}),
        ...(file.metadata ? { metadata: file.metadata } : {}),
        path: normalized,
        size: bytes.byteLength,
        type: "file",
      }
    }
    const children = await this.list(normalized, { recursive: false })
    return children.length ? { path: normalized, type: "directory" } : undefined
  }

  async mkdir(path: string, _options: MkdirOptions = {}): Promise<void> {
    normalizeSafeWorkspacePath(path)
  }

  async rm(path: string, options: RmOptions = {}): Promise<void> {
    const normalized = normalizeSafeWorkspacePath(path)
    if (options.ifDigest !== undefined) {
      throw workspaceConflict(`[vitehub] Vercel Blob does not support atomic conditional removal for: ${path}.`, { conditionalRemovalUnsupported: true })
    }
    const targets = await this.#removalTargets(normalized, options.recursive ?? false)
    if (!targets.size) {
      if (options.force) return
      throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
    }
    const client = await this.#client()
    await Promise.all([...targets].map(([fileKey, attributesKey]) => serializeFileMutation(fileKey, async () => {
      await client.delete(fileKey)
      await client.delete(attributesKey)
    })))
  }

  async [replaceStorePath]({ path, files, removeTree }: WorkspaceReplacement): Promise<void> {
    if (!removeTree) return await this.writeFile(path, files[0]!)
    const client = await this.#client()
    const targets = await this.#removalTargets(normalizeSafeWorkspacePath(path), true)
    const incoming = new Set(files.map(file => this.#fileKey(file.path)))
    for (const file of files) targets.set(this.#fileKey(file.path), this.#fileAttributesKey(file.path))
    const previous = new Map<string, Blob | undefined>()
    for (const [fileKey, attributesKey] of targets) {
      previous.set(fileKey, await client.download(fileKey))
      previous.set(attributesKey, await client.download(attributesKey))
    }
    const touched = new Set<string>()
    try {
      for (const file of files) {
        touched.add(this.#fileKey(file.path))
        touched.add(this.#fileAttributesKey(file.path))
        await this.writeFile(file.path, file)
      }
      for (const [fileKey, attributesKey] of targets) {
        if (incoming.has(fileKey)) continue
        await serializeFileMutation(fileKey, async () => {
          touched.add(fileKey)
          await client.delete(fileKey)
          touched.add(attributesKey)
          await client.delete(attributesKey)
        })
      }
    }
    catch (error) {
      const failures: unknown[] = []
      for (const key of touched) {
        const blob = previous.get(key)
        try {
          if (blob) await client.upload(key, blob, { contentType: blob.type })
          else await client.delete(key)
        }
        catch (failure) { failures.push(failure) }
      }
      if (failures.length) throw replacementRecoveryError(path, error, failures)
      throw error
    }
  }

  async #removalTargets(normalized: string, recursive: boolean): Promise<Map<string, string>> {
    const client = await this.#client()
    const targets = new Map<string, string>()
    const fileKeys = [this.#fileKey(normalized)]
    if (this.#legacyRoot !== this.#root) fileKeys.push(this.#legacyFileKey(normalized))
    for (const key of fileKeys) {
      const attributesKey = key === this.#fileKey(normalized) ? this.#fileAttributesKey(normalized) : this.#legacyFileAttributesKey(normalized)
      if (await client.head(key) || await client.head(attributesKey)) targets.set(key, attributesKey)
    }
    if (recursive) {
      const prefixes = [`${this.#fileKey(normalized)}/`]
      if (this.#legacyRoot !== this.#root) prefixes.push(`${this.#legacyFileKey(normalized)}/`)
      for (const prefix of prefixes) {
        for (const blob of await this.#listBlobs(prefix)) {
          if (!targets.has(blob.key)) {
            const path = normalizeWorkspacePath(blob.key.slice(prefix.length))
            const attributesKey = prefix.startsWith(this.#fileKey("", { allowEmpty: true }))
              ? this.#fileAttributesKey(joinBlobPath(normalized, path))
              : this.#legacyFileAttributesKey(joinBlobPath(normalized, path))
            targets.set(blob.key, attributesKey)
          }
        }
      }
    }

    if (recursive) {
      for (const root of new Set([this.#root, this.#legacyRoot])) {
        const prefix = `${joinBlobPath(root, ".vitehub/file-attributes", normalized)}/`
        for (const blob of await this.#listBlobs(prefix)) {
          if (!blob.key.endsWith(".json")) continue
          const relative = blob.key.slice(prefix.length, -".json".length)
          targets.set(joinBlobPath(root, "files", normalized, relative), blob.key)
        }
      }
    }

    return targets
  }

  async snapshot(options: SnapshotOptions = {}): Promise<WorkspaceSnapshot> {
    const snapshot = await createCurrentSnapshotFromStore(this, options.name)
    await (await this.#client()).upload(this.#snapshotKey(snapshot.id), JSON.stringify(snapshot), {
      contentType: "application/json; charset=utf-8",
    })
    this.#baseline = snapshot
    return snapshot
  }

  async diff(options: DiffOptions = {}): Promise<WorkspaceDiff> {
    const from = options.from || this.#baseline
    const to = await createCurrentSnapshotFromStore(this)
    return diffSnapshots(from, to)
  }

  async getMeta(key: string): Promise<unknown> {
    const file = await this.#readJson(this.#metaKey(key), this.#legacyMetaKey(key))
    return file
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    // `undefined` removes the key, as JSON has no value for it.
    if (value === undefined) {
      const client = await this.#client()
      await Promise.all([this.#metaKey(key), this.#legacyMetaKey(key)].map(pathname => client.delete(pathname).catch((error: unknown) => {
        if (!client.isMissing(error)) throw error
      })))
      return
    }
    await (await this.#client()).upload(this.#metaKey(key), JSON.stringify(value), {
      contentType: "application/json; charset=utf-8",
    })
  }

  async #listBlobs(prefix: string): Promise<BlobListItem[]> {
    const blobs: BlobListItem[] = []
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let hasMore = true
    do {
      if (cursor && seenCursors.has(cursor)) {
        throw workspaceError("[vitehub] Vercel Blob pagination returned a repeated cursor.")
      }
      if (cursor) seenCursors.add(cursor)
      const result = await (await this.#client()).list({
        cursor,
        limit: 1000,
        prefix,
      }) as BlobListResult
      blobs.push(...result.items)
      cursor = result.cursor
      hasMore = result.hasMore ?? Boolean(cursor)
    } while (cursor && hasMore)
    return blobs
  }

  async #readJson(pathname: string, fallback?: string): Promise<unknown> {
    let file = await (await this.#client()).download(pathname)
    if (!file && fallback) file = await (await this.#client()).download(fallback)
    return file ? JSON.parse(await file.text()) : undefined
  }
}

export function createVercelBlobWorkspaceStore(options: VercelBlobWorkspaceStoreOptions, workspaceName: string): WorkspaceStore {
  return new VercelBlobWorkspaceStore(options, workspaceName)
}
