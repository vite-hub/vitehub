import { blobDatabaseStoreCapabilities } from "../core/capabilities.ts"
import { is } from "drizzle-orm"
import { PgAsyncDatabase } from "drizzle-orm/pg-core/async/db"
import { ViteHubError } from "@vite-hub/runtime"
import { vitehubOwnedPrefix } from "@vite-hub/internal/owned-paths"

import { workspaceConflict, workspaceError } from "../core/errors.ts"
import { copyJsonFileMetadata, copyJsonWorkspaceMetadata } from "../core/file-metadata.ts"
import { defaultWorkspaceHistoryRef, historyConflict, normalizeHistoryPath, normalizeHistoryRef, readHistoryDeleteRef, rejectHistoryHead, validateHistoryMessage } from "../core/history.ts"
import { contentToBytes, decodeFile, createWorkspaceExclusionMatcher, isWorkspaceBytes, normalizeSafeWorkspacePath, sha256 } from "../core/path.ts"
import { createMemoryWorkspaceStore, forkMemoryWorkspaceStore, seedMemoryWorkspaceFile } from "./memory.ts"
import { provideWorkspaceStoreTarget } from "./target.ts"
import { createSnapshotFromEntries, diffSnapshots } from "./utils.ts"
import { blobDatabaseSources } from "./blob-database-sources.ts"
import { postgresHistoryIndex } from "./history-index-postgres.ts"
import { sqliteHistoryIndex } from "./history-index-sqlite.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"
import { assertWorkspacePartition } from "../core/partitions.ts"

import type { BlobStorage } from "@vite-hub/blob"
import type { HistoryManifestFile } from "./history-schema.ts"
import type { HistoryIndex, HistoryRevisionRow, HistoryRevisionSummary } from "./history-index.ts"
import type { PostgresHistoryDatabase } from "./history-index-postgres.ts"
import type { SqliteHistoryDatabase } from "./history-index-sqlite.ts"
import type { BlobDatabaseSources } from "./blob-database-sources.ts"
import type { DiffOptions, GlobOptions, ListOptions, MkdirOptions, RmOptions, SnapshotOptions, WorkspaceFile, WorkspaceHistoryDeleteRefOptions, WorkspaceHistoryListOptions, WorkspaceHistoryListResult, WorkspaceHistoryRef, WorkspaceRevision, WorkspaceRevisionView, WorkspaceSnapshot, WorkspaceStat, WorkspaceStore, WorkspaceStoreHistory, WorkspaceStoreHistoryCommitOptions, WorkspaceStorePartitions } from "../core/types.ts"

type HistoryDatabase = SqliteHistoryDatabase | PostgresHistoryDatabase

export interface BlobDatabaseWorkspaceStoreOptions {
  /**
   * The Blob store name, such as `"default"`, or a Blob store. With a name, ViteHub can report whether every instance
   * reads the same files.
   */
  blob: string | BlobStorage
  /**
   * The Database name, such as `"history"`, or its Drizzle database, or a function that returns it. The Store opens the
   * Database on first use. SQLite, libSQL, D1, and Postgres work. Add `workspaceHistorySchema` from
   * `@vite-hub/workspace/blob-database` (SQLite) or `@vite-hub/workspace/blob-database/postgres` to the Database.
   */
  database: string | HistoryDatabase | (() => HistoryDatabase)
  /** Stable workspace identity. Deleted identities cannot be reused. */
  workspace: string
  /**
   * A dedicated namespace under `_vitehub/workspace-history/`. For example, `handbook`
   * stores objects under `_vitehub/workspace-history/handbook/`.
   */
  prefix?: string
  /**
   * Open one partition of the workspace, such as a tenant id. The workspace and the partition together make the identity, with
   * its own history rows and Blob objects. Reading a partition with no content creates nothing. A deleted partition cannot be
   * used again.
   */
  partition?: string
}

/**
 * Where a Blob + Database Store keeps history. `database` lets owners that keep their own tables next to the history,
 * such as Content edit sessions, use the same Database without a second setting.
 */
export type BlobDatabaseWorkspaceStoreTarget =
  | { provider: "blob-database", workspace: string, dialect: "sqlite", database: SqliteHistoryDatabase }
  | { provider: "blob-database", workspace: string, dialect: "postgresql", database: PostgresHistoryDatabase }

interface Backend {
  blob: BlobStorage
  index: HistoryIndex
  target: BlobDatabaseWorkspaceStoreTarget
}

export interface BlobDatabaseWorkspaceStore extends WorkspaceStore {
  history: WorkspaceStoreHistory
  /** Present when the Store has no `partition`. */
  partitions?: WorkspaceStorePartitions
  /** Tombstone the identity and remove all file objects, including failed uploads. Safe to retry. */
  delete(): Promise<void>
}

function publicRevision(row: HistoryRevisionSummary): WorkspaceRevision {
  const revision: WorkspaceRevision = {
    id: row.id,
    ref: row.ref,
    parentId: row.parentId,
    createdAt: new Date(row.createdAt),
    files: row.files,
    bytes: row.bytes,
  }
  if (row.message !== null) revision.message = row.message
  if (row.metadata !== null) revision.metadata = structuredClone(row.metadata)
  return revision
}

function cloneWorkspaceStat(entry: WorkspaceStat): WorkspaceStat {
  return entry.metadata === undefined ? { ...entry } : { ...entry, metadata: structuredClone(entry.metadata) }
}

function metadataEquals(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    for (let i = 0; i < left.length; i++) {
      if (!metadataEquals(left[i], right[i])) return false
    }
    return true
  }
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !metadataEquals(Reflect.get(left, key), Reflect.get(right, key))) return false
  }
  return true
}

const maxPreloadedRevisionBytes = 32 * 1024 * 1024
const preloadBatchSize = 500
const preloadConcurrency = 16

class ContentAddressedWorkspaceStore implements BlobDatabaseWorkspaceStore {
  readonly capabilities = blobDatabaseStoreCapabilities
  #namespace: Promise<string[]>
  #parent: Promise<string[]>
  readonly partitions?: WorkspaceStorePartitions
  #ready?: Promise<string>
  #draft?: Promise<{ store: WorkspaceStore, head: WorkspaceRevision | null }>
  #loaded?: WorkspaceStore
  #dirty = false
  #activeCheck?: Promise<void>
  #baseline?: WorkspaceSnapshot
  #queue: Promise<void> = Promise.resolve()
  #backend?: Promise<Backend>
  #revisionReaders = new WeakMap<WorkspaceRevisionView, (path: string) => Promise<Uint8Array>>()

  constructor(private options: BlobDatabaseWorkspaceStoreOptions) {
    if (typeof options.workspace !== "string" || !options.workspace) throw workspaceError("[vitehub] Blob + Database Store requires a workspace identity.")
    if (options.prefix !== undefined && !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(options.prefix)) throw workspaceError("[vitehub] History Blob prefix must contain only letters, numbers, underscores, dashes, and single slashes.")
    const root = `${vitehubOwnedPrefix}workspace-history`
    const prefix = options.prefix === undefined ? root : `${root}/${options.prefix}`
    const legacyPrefix = options.prefix === undefined ? "vitehub/workspace-history" : options.prefix
    const { partition } = options
    this.#parent = sha256(options.workspace).then(digest => {
      const current = `${prefix}/${digest}`
      const legacy = `${legacyPrefix}/${digest}`
      return legacy === current ? [current] : [current, legacy]
    })
    if (partition === undefined) {
      this.#namespace = this.#parent
      this.partitions = {
        open: partition => new ContentAddressedWorkspaceStore({ ...options, partition }),
        list: async (listOptions) => {
          const ref = listOptions?.ref
          const [[parent], index] = await Promise.all([this.#parent, this.#index()])
          return (await index.partitions(parent!, { ref: ref === undefined ? undefined : normalizeHistoryRef(ref) })).sort()
        },
        delete: async partition => await new ContentAddressedWorkspaceStore({ ...options, partition }).delete(),
      }
    }
    else {
      assertWorkspacePartition(partition)
      this.#namespace = Promise.all([this.#parent, sha256(partition)]).then(([[parent], partitionDigest]) => [`${parent}/partitions/${partitionDigest}`])
    }
    provideWorkspaceStoreTarget(this, () => this.#storeTarget())
  }

  async #storeTarget(): Promise<BlobDatabaseWorkspaceStoreTarget> {
    return (await this.#backendReady()).target
  }

  [blobDatabaseSources](): BlobDatabaseSources {
    const { blob, database } = this.options
    return { blob: typeof blob === "string" ? blob : undefined, database: typeof database === "string" ? database : undefined }
  }

  #backendReady(): Promise<Backend> {
    this.#backend ??= this.#connect().catch((error: unknown) => {
      this.#backend = undefined
      throw error
    })
    return this.#backend
  }

  async #connect(): Promise<Backend> {
    const { blob, database, workspace } = this.options
    const storage = typeof blob === "string" ? await useBlobStore(blob) : blob
    const db: unknown = typeof database === "string"
      ? (await useNamedDatabase())(database).db
      : typeof database === "function" ? database() : database
    if (is(db, PgAsyncDatabase)) {
      return { blob: storage, index: postgresHistoryIndex(db), target: { provider: "blob-database", workspace, dialect: "postgresql", database: db } }
    }
    if (isSqliteDatabase(db)) {
      return { blob: storage, index: sqliteHistoryIndex(db), target: { provider: "blob-database", workspace, dialect: "sqlite", database: db } }
    }
    throw workspaceErrorDiagnostics.WORKSPACE_R0077({ message: `[vitehub] The \`database\` of the Blob + Database Store for workspace "${workspace}" is not a Drizzle database.` })
  }

  async #index() {
    return (await this.#backendReady()).index
  }

  async #blob() {
    return (await this.#backendReady()).blob
  }

  history: WorkspaceStoreHistory = {
    head: async options => await this.#head(normalizeHistoryRef(options?.ref)),
    list: async options => await this.#listHistory(options),
    refs: async () => await this.#refs(),
    open: async id => await this.#open(id),
    usage: async () => await (await this.#index()).usage(await this.#readKey()),
    commit: async options => await this.#mutate(async () => {
      const revision = await this.#commit(options)
      if (revision.ref === defaultWorkspaceHistoryRef) {
        this.#draft = undefined
        this.#dirty = false
        this.#baseline = undefined
      }
      return revision
    }),
    deleteRef: async options => await this.#mutate(async () => await this.#deleteRef(readHistoryDeleteRef(options))),
  }

  async #key() {
    this.#ready ??= this.#claim().catch((error: unknown) => {
      this.#ready = undefined
      throw error
    })
    return await this.#ready
  }

  async #claim() {
    const [candidates, index] = await Promise.all([this.#namespace, this.#index()])
    const { partition } = this.options
    if (partition === undefined) return await index.claim(candidates[0]!, candidates[1])
    if (await this.#parentDeleted(index)) this.#deleted()
    const [parent] = await this.#parent
    const workspace = await index.claimPartition(parent!, partition, candidates[0]!)
    if (await this.#parentDeleted(index)) {
      await index.tombstone(workspace)
      this.#deleted()
    }
    return workspace
  }

  async #parentDeleted(index: HistoryIndex) {
    const [current, legacy] = await this.#parent
    const deleted = await index.deleted(current!) ?? (legacy === undefined ? undefined : await index.deleted(legacy))
    return deleted === true
  }

  async #storedPartitions(index: HistoryIndex) {
    const [parent] = await this.#parent
    try {
      return await index.partitions(parent!, { deleted: true })
    }
    catch (error) {
      if (workspaceErrorDiagnostics.WORKSPACE_HISTORY_SCHEMA_MISSING.is(error)) return []
      throw error
    }
  }

  async #readKey() {
    return this.options.partition === undefined ? await this.#key() : (await this.#namespace)[0]!
  }

  async #isDeleted() {
    const deleted = await (await this.#index()).deleted(await this.#readKey())
    if (deleted === undefined && this.options.partition === undefined) throw workspaceError("[vitehub] Workspace history identity is missing.")
    return deleted === true
  }

  async #ref(workspace: string, ref: string) {
    return await (await this.#index()).ref(workspace, ref)
  }

  async #head(ref: string) {
    const workspace = await this.#readKey()
    const row = await (await this.#index()).head(workspace, ref)
    if (!row?.head) return null
    if (!row.revision) throw new ViteHubError("WORKSPACE_NOT_FOUND", `[vitehub] Workspace revision does not exist: ${row.head}.`)
    return publicRevision(row.revision)
  }

  async #refs(): Promise<WorkspaceHistoryRef[]> {
    const workspace = await this.#readKey()
    const heads = await (await this.#index()).heads(workspace)
    return heads.map(({ ref, revision }) => ({ name: ref, head: publicRevision(revision) })).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
  }

  #deleted(): never {
    throw new ViteHubError("WORKSPACE_NOT_FOUND", "[vitehub] This Workspace has been deleted. Use a new workspace identity.", { details: { workspace: this.options.workspace } })
  }

  async #assertActive() {
    if (!this.#activeCheck) {
      const check = (async () => {
        if (await this.#isDeleted()) this.#deleted()
      })().finally(() => {
        if (this.#activeCheck === check) this.#activeCheck = undefined
      })
      this.#activeCheck = check
    }
    await this.#activeCheck
  }

  async #revision(id: string): Promise<HistoryRevisionRow> {
    const workspace = await this.#readKey()
    const row = await (await this.#index()).revision(workspace, id)
    if (!row) throw new ViteHubError("WORKSPACE_NOT_FOUND", `[vitehub] Workspace revision does not exist: ${id}.`)
    return row
  }

  async #revisionSummary(id: string): Promise<HistoryRevisionSummary> {
    const workspace = await this.#readKey()
    const row = await (await this.#index()).revisionSummary(workspace, id)
    if (!row) throw new ViteHubError("WORKSPACE_NOT_FOUND", `[vitehub] Workspace revision does not exist: ${id}.`)
    return row
  }

  async #listHistory(options: WorkspaceHistoryListOptions = {}) {
    const limit = options.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw workspaceErrorDiagnostics.WORKSPACE_R0070({ message: "[vitehub] History list limit must be an integer from 1 to 100." })
    const ref = normalizeHistoryRef(options.ref)
    const path = options.path === undefined ? undefined : normalizeHistoryPath(options.path)
    const workspace = await this.#readKey()
    const cursor = options.cursor ? await this.#revisionSummary(options.cursor) : undefined
    if (cursor && cursor.ref !== ref) throw workspaceErrorDiagnostics.WORKSPACE_R0070({ message: `[vitehub] History cursor belongs to ref "${cursor.ref}". Pass it with the ref that returned it.` })
    const rows = await (await this.#index()).list(workspace, { ref, before: cursor?.sequence, path, limit: limit + 1 })
    const result: WorkspaceHistoryListResult = { revisions: rows.slice(0, limit).map(publicRevision) }
    if (rows.length > limit) result.cursor = rows[limit - 1]!.id
    return result
  }

  async #open(id: string): Promise<WorkspaceRevisionView> {
    const row = await this.#revision(id)
    const workspace = await this.#readKey()
    const entries = new Map<string, WorkspaceStat>()
    for (const [path, file] of Object.entries(row.entries)) {
      entries.set(path, {
        path,
        type: "file",
        digest: file.digest,
        size: file.size,
        mediaType: file.mediaType,
        metadata: file.metadata === undefined ? undefined : structuredClone(file.metadata),
        revision: id,
      })
      const parts = path.split("/")
      for (let index = 1; index < parts.length; index++) {
        const directory = parts.slice(0, index).join("/")
        entries.set(directory, { path: directory, type: "directory" })
      }
    }
    entries.set("", { path: "", type: "directory" })
    const resolvedKeys = new Map<string, string>()
    const preloadedBytes = new Map<string, { bytes: Uint8Array, remaining: number }>()
    let preloadedTotalBytes = 0
    const readVerifiedBytes = async (path: string, copyOnReuse: boolean): Promise<Uint8Array> => {
      const normalized = normalizeHistoryPath(path)
      const file = Object.hasOwn(row.entries, normalized) ? row.entries[normalized] : undefined
      if (!file) throw workspaceError(`[vitehub] Workspace file does not exist: ${path}.`)
      const cached = preloadedBytes.get(file.digest)
      if (cached) {
        cached.remaining--
        let bytes = cached.bytes
        if (cached.remaining <= 0) {
          preloadedBytes.delete(file.digest)
          preloadedTotalBytes = Math.max(0, preloadedTotalBytes - cached.bytes.byteLength)
        }
        else if (copyOnReuse) {
          bytes = cached.bytes.slice()
        }
        return bytes
      }
      let key = resolvedKeys.get(file.digest)
      if (!key) {
        key = await (await this.#index()).objectKey(workspace, file.digest)
        if (key) resolvedKeys.set(file.digest, key)
      }
      if (!key) {
        await this.#assertActive()
        throw workspaceError(`[vitehub] Retained history object is missing: ${file.digest}.`)
      }
      const [error, body] = await (await this.#blob()).get(`${workspace}/sha256/${key}`)
      if (error) throw error
      if (!body) {
        await this.#assertActive()
        throw workspaceError(`[vitehub] Retained history object is missing: ${file.digest}.`)
      }
      const bytes = new Uint8Array(await body.arrayBuffer())
      if (bytes.byteLength !== file.size || await sha256(bytes) !== file.digest) throw workspaceError(`[vitehub] Retained history object failed its content hash check: ${file.digest}.`)
      return bytes
    }
    const view: WorkspaceRevisionView = Object.freeze({
      revision: publicRevision(row),
      list: async (path = "", options?: ListOptions) => {
        await this.#assertActive()
        const normalized = normalizeSafeWorkspacePath(path, { allowEmpty: true }).split("/").filter(Boolean).join("/")
        const isExcluded = createWorkspaceExclusionMatcher(options?.exclude)
        return [...entries.values()].filter(entry => entry.path && entry.path !== normalized
          && (!normalized || entry.path.startsWith(`${normalized}/`))
          && !isExcluded(entry.path)
          && (options?.recursive || !entry.path.slice(normalized ? normalized.length + 1 : 0).includes("/")))
          .sort((left, right) => left.path.localeCompare(right.path)).map(cloneWorkspaceStat)
      },
      stat: async (path: string) => {
        await this.#assertActive()
        const normalized = path === "" ? "" : normalizeHistoryPath(path)
        const entry = entries.get(normalized)
        if (!entry) throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
        return cloneWorkspaceStat(entry)
      },
      preload: async (paths: readonly string[]) => {
        if (!paths.length) return
        await this.#assertActive()
        const uniquePaths = new Set<string>()
        const digestCounts = new Map<string, { size: number, count: number }>()
        for (const path of paths) {
          let normalized: string
          try {
            normalized = normalizeHistoryPath(path)
          }
          catch {
            continue
          }
          if (uniquePaths.has(normalized)) continue
          const file = Object.hasOwn(row.entries, normalized) ? row.entries[normalized] : undefined
          if (!file) continue
          uniquePaths.add(normalized)
          const existing = digestCounts.get(file.digest)
          if (existing) existing.count++
          else digestCounts.set(file.digest, { size: file.size, count: 1 })
        }
        if (!digestCounts.size) return
        const missingKeys: string[] = []
        for (const digest of digestCounts.keys()) {
          if (!resolvedKeys.has(digest)) missingKeys.push(digest)
        }
        if (missingKeys.length) {
          const index = await this.#index()
          for (let offset = 0; offset < missingKeys.length; offset += preloadBatchSize) {
            const pairs = await index.objectKeys(workspace, missingKeys.slice(offset, offset + preloadBatchSize))
            for (const [digest, key] of pairs) resolvedKeys.set(digest, key)
          }
        }
        const toFetch: Array<[digest: string, key: string, size: number, count: number]> = []
        let plannedBytes = preloadedTotalBytes
        for (const [digest, info] of digestCounts) {
          const cached = preloadedBytes.get(digest)
          if (cached) {
            cached.remaining = Math.max(cached.remaining, info.count)
            continue
          }
          const key = resolvedKeys.get(digest)
          if (!key) continue
          if (plannedBytes + info.size > maxPreloadedRevisionBytes) continue
          plannedBytes += info.size
          toFetch.push([digest, key, info.size, info.count])
        }
        if (!toFetch.length) return
        const blob = await this.#blob()
        for (let offset = 0; offset < toFetch.length; offset += preloadConcurrency) {
          const batch = toFetch.slice(offset, offset + preloadConcurrency)
          await Promise.all(batch.map(async ([digest, key, size, count]) => {
            if (preloadedBytes.has(digest)) return
            const [error, body] = await blob.get(`${workspace}/sha256/${key}`)
            if (error || !body) return
            const bytes = new Uint8Array(await body.arrayBuffer())
            if (bytes.byteLength !== size || await sha256(bytes) !== digest) return
            if (preloadedBytes.has(digest) || preloadedTotalBytes + bytes.byteLength > maxPreloadedRevisionBytes) return
            preloadedBytes.set(digest, { bytes, remaining: count })
            preloadedTotalBytes += bytes.byteLength
          }))
        }
      },
      readFile: async <TOptions extends import("../core/types.ts").ReadFileOptions | undefined = undefined>(path: string, options?: TOptions) => {
        await this.#assertActive()
        const bytes = await readVerifiedBytes(path, options?.encoding === "binary")
        return decodeFile(bytes, options)
      },
    })
    this.#revisionReaders.set(view, path => readVerifiedBytes(path, false))
    return view
  }

  async #commit(options: WorkspaceStoreHistoryCommitOptions): Promise<WorkspaceRevision> {
    validateHistoryMessage(options.message)
    const ref = normalizeHistoryRef(options.ref)
    if ((options.files === undefined) === (options.changes === undefined)) throw workspaceError("[vitehub] History commit requires exactly one of files or changes.")
    const expectedHeads = Object.entries(options.ifHeads ?? {}).map(([name, head]) => {
      if (head !== null && (typeof head !== "string" || !head)) throw workspaceError("[vitehub] History ifHeads values must be revision ids or null.")
      return [normalizeHistoryRef(name), head] as const
    })
    const workspace = await this.#key()
    const index = await this.#index()
    const blob = await this.#blob()
    await this.#assertActive()
    const current = await this.#ref(workspace, ref)
    if ((current?.head ?? null) !== options.ifHead) rejectHistoryHead(options, this.#conflict(ref, options.ifHead, current?.head ?? null))
    const entries: Record<string, HistoryManifestFile> = Object.create(null)
    const removed = new Set<string>()
    if (options.changes && current?.head) Object.assign(entries, (await this.#revision(current.head)).entries)
    for (const path of options.changes?.delete ?? []) {
      const normalized = normalizeHistoryPath(path)
      if (!Object.hasOwn(entries, normalized)) throw workspaceError(`[vitehub] Workspace file does not exist: ${path}.`)
      delete entries[normalized]
      removed.add(normalized)
    }
    const puts = new Set<string>()
    const contents = new Map<string, Uint8Array>()
    for (const [path, file] of Object.entries(options.files ?? options.changes?.put ?? {}).sort(([left], [right]) => left.localeCompare(right))) {
      const normalized = normalizeHistoryPath(path)
      if (puts.has(normalized) || removed.has(normalized)) throw workspaceError(`[vitehub] Duplicate history file path: ${normalized}.`)
      puts.add(normalized)
      if (typeof file.content !== "string" && !isWorkspaceBytes(file.content)) throw workspaceError(`[vitehub] Invalid history file content: ${normalized}.`)
      const bytes = new Uint8Array(contentToBytes(file.content))
      const digest = await sha256(bytes)
      const entry: HistoryManifestFile = { digest, size: bytes.byteLength, mediaType: file.mediaType || "application/octet-stream" }
      if (file.metadata !== undefined) entry.metadata = copyJsonFileMetadata(normalized, file.metadata)
      entries[normalized] = entry
      contents.set(digest, bytes)
    }
    for (const path of Object.keys(entries)) {
      const parts = path.split("/")
      for (let index = 1; index < parts.length; index++) {
        if (Object.hasOwn(entries, parts.slice(0, index).join("/"))) throw workspaceError(`[vitehub] History path is both a file and a directory: ${path}.`)
      }
    }
    const sorted: Record<string, HistoryManifestFile> = Object.create(null)
    for (const path of Object.keys(entries).sort((left, right) => left.localeCompare(right))) sorted[path] = entries[path]!
    const manifest = {
      ref,
      parentId: options.ifHead,
      createdAt: new Date().toISOString(),
      message: options.message ?? null,
      metadata: copyJsonWorkspaceMetadata("history revision", options.metadata) ?? null,
      entries: sorted,
    }
    const id = await sha256(manifest)
    const register = async () => {
      const minted = new Set<string>()
      if (!contents.size) {
        await this.#assertActive()
        const uploads: [string, string][] = []
        return { minted, uploads }
      }
      const proposed = [...contents].map(([digest, bytes]) => {
        const key = `${digest}-${crypto.randomUUID()}`
        minted.add(key)
        return { digest, key, size: bytes.byteLength }
      })
      await index.register(workspace, proposed)
      await this.#assertActive()
      return { minted, uploads: await index.objectKeys(workspace, [...contents.keys()]) }
    }
    const upload = async ([digest, generation]: [string, string], minted: ReadonlySet<string>) => {
      const key = `${workspace}/sha256/${generation}`
      let object: unknown
      if (!minted.has(generation)) {
        const [headError, existing] = await blob.head(key)
        if (headError && headError.code !== "BLOB_NOT_FOUND") throw headError
        object = existing
      }
      if (!object) {
        const [uploadError] = await blob.put(key, contents.get(digest)!, { addRandomSuffix: false, contentType: "application/octet-stream", events: false })
        if (!await index.hasObject(workspace, generation) || await this.#isDeleted()) {
          await this.#removeObject(key)
          await this.#assertActive()
          return
        }
        if (uploadError) {
          const [concurrentError, concurrentObject] = await blob.head(key)
          if (concurrentError || !concurrentObject) throw uploadError
        }
      }
    }
    const uploadAll = async (uploads: [string, string][], minted: ReadonlySet<string>) => {
      for (let offset = 0; offset < uploads.length; offset += 8) {
        const results = await Promise.allSettled(uploads.slice(offset, offset + 8).map(entry => upload(entry, minted)))
        for (const result of results) if (result.status === "rejected") throw result.reason
      }
    }
    const row = { ...manifest, entries: { ...sorted }, workspace, id, sequence: (current?.sequence ?? 0) + 1, files: Object.keys(sorted).length, bytes: Object.values(sorted).reduce((total, entry) => total + entry.size, 0) }
    for (let attempt = 0; ; attempt++) {
      const { minted, uploads } = await register()
      await uploadAll(uploads, minted)
      const published = await index.publish(workspace, {
        revision: { ...row, committed: false },
        ifHead: options.ifHead,
        ifHeads: expectedHeads,
        keys: uploads.map(([, key]) => key),
        complete: uploads.length === contents.size,
      })
      if (published) break
      if (await this.#isDeleted()) this.#deleted()
      for (const [name, expected] of expectedHeads) {
        const actual = (await this.#ref(workspace, name))?.head ?? null
        if (actual !== expected) throw this.#conflict(name, expected, actual)
      }
      const actual = (await this.#ref(workspace, ref))?.head ?? null
      if (actual !== options.ifHead) rejectHistoryHead(options, this.#conflict(ref, options.ifHead, actual))
      if (attempt === 4) throw workspaceConflict("[vitehub] History objects of this commit are being deleted by history.deleteRef(). Retry the commit.", { details: { workspace: this.options.workspace, ref } })
      await new Promise(resolve => setTimeout(resolve, 50 * 2 ** attempt))
    }
    return publicRevision(row)
  }

  async #deleteRef({ ref, ifHead }: WorkspaceHistoryDeleteRefOptions): Promise<boolean> {
    const workspace = await this.#readKey()
    await this.#assertActive()
    const current = await this.#ref(workspace, ref)
    const head = current?.head ?? null
    if (ifHead !== undefined && head !== ifHead) throw this.#conflict(ref, ifHead, head)
    if (!current) {
      await this.#removeUnusedObjects(workspace)
      return false
    }
    const removed = await (await this.#index()).deleteRef(workspace, ref, head)
    if (!removed) throw this.#conflict(ref, head, (await this.#ref(workspace, ref))?.head ?? null)
    await this.#removeUnusedObjects(workspace)
    return true
  }

  async #removeUnusedObjects(workspace: string) {
    const index = await this.#index()
    const marked = await index.markedObjects(workspace)
    if (!marked.length) return
    const blob = await this.#blob()
    const batchSize = 100
    for (let offset = 0; offset < marked.length; offset += batchSize) {
      const batch = marked.slice(offset, offset + batchSize)
      const [error] = await blob.delete(batch.map(key => `${workspace}/sha256/${key}`))
      if (error && error.code !== "BLOB_NOT_FOUND") throw error
      await index.dropMarkedObjects(workspace, batch)
    }
  }

  #conflict(ref: string, expected: string | null, actual: string | null) {
    return historyConflict(ref, expected, actual, { workspace: this.options.workspace })
  }

  async #removeObject(key: string) {
    const blob = await this.#blob()
    const [headError, object] = await blob.head(key)
    if (headError?.code === "BLOB_NOT_FOUND") return
    if (headError) throw headError
    if (!object) return
    const [error] = await blob.delete(key)
    if (error && error.code !== "BLOB_NOT_FOUND") throw error
  }

  async delete(): Promise<void> {
    await this.#mutate(() => this.#delete())
  }

  async #delete(): Promise<void> {
    const workspace = await this.#readKey()
    const index = await this.#index()
    if (await index.deleted(workspace) === undefined) return
    const blob = await this.#blob()
    await index.tombstone(workspace)
    this.#activeCheck = undefined
    if (this.partitions) {
      for (const partition of await this.#storedPartitions(index)) await this.partitions.open(partition).delete()
    }
    const batchSize = 100
    const objects = await index.objects(workspace)
    for (let offset = 0; offset < objects.length; offset += batchSize) {
      const [error] = await blob.delete(objects.slice(offset, offset + batchSize).map(key => `${workspace}/sha256/${key}`))
      if (error && error.code !== "BLOB_NOT_FOUND") throw error
    }
    let cursor: string | undefined
    const cursors = new Set<string>()
    const remaining: string[] = []
    do {
      const [error, page] = await blob.list({ prefix: `${workspace}/sha256/`, cursor, limit: 1000 })
      if (error) throw error
      remaining.push(...page.items.map(object => object.pathname))
      cursor = page.cursor ?? undefined
      if (cursor && cursors.has(cursor)) throw workspaceError("[vitehub] History cleanup received an invalid Blob cursor.")
      if (cursor) cursors.add(cursor)
    } while (cursor)
    for (let offset = 0; offset < remaining.length; offset += batchSize) {
      const [error] = await blob.delete(remaining.slice(offset, offset + batchSize))
      if (error) throw error
    }
    await index.purge(workspace)
    this.#draft = undefined
    this.#loaded = undefined
    this.#dirty = false
  }

  async #loadDraft() {
    await this.#assertActive()
    const head = await this.history.head()
    if (this.#draft && !this.#dirty && (await this.#draft).head?.id !== head?.id) this.#draft = undefined
    this.#draft ??= (async () => {
      const store = createMemoryWorkspaceStore()
      const previous = this.#loaded
      if (head) {
        const view = await this.history.open(head.id)
        const readBatchBytes = this.#revisionReaders.get(view)
        const files = (await view.list("", { recursive: true })).filter(entry => entry.type === "file")
        const batchSize = 64
        for (let offset = 0; offset < files.length; offset += batchSize) {
          const batch = files.slice(offset, offset + batchSize)
          const held = new Map<string, WorkspaceFile>()
          for (const { path, digest } of batch) {
            if (!previous || (await previous.stat(path))?.digest !== digest) continue
            const file = await previous.readFile(path)
            if (file) held.set(path, file)
          }
          const missing = batch.filter(file => !held.has(file.path)).map(file => file.path)
          if (missing.length && view.preload) await view.preload(missing)
          await this.#assertActive()
          for (const { path, digest, size, mediaType, metadata } of batch) {
            const file = held.get(path)
            const content = file
              ? contentToBytes(file.content)
              : readBatchBytes ? await readBatchBytes(path) : await view.readFile(path, { encoding: "binary" })
            if (digest !== undefined && size !== undefined && content.byteLength === size) {
              seedMemoryWorkspaceFile(store, path, { path, content, mediaType, metadata }, { digest, size })
            }
            else {
              await store.writeFile(path, { path, content, mediaType, metadata })
            }
          }
        }
      }
      await store.snapshot()
      this.#loaded = store
      return { store, head }
    })().catch(error => { this.#draft = undefined; throw error })
    return await this.#draft
  }

  #mutate<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.#queue.then(operation)
    this.#queue = pending.then(() => {}, () => {})
    return pending
  }

  async #write(operation: (store: WorkspaceStore) => Promise<void>) {
    await this.#mutate(async () => {
      const draft = await this.#loadDraft()
      const candidate = forkMemoryWorkspaceStore(draft.store)
      const dirty = this.#dirty
      this.#dirty = true
      try {
        await operation(candidate)
        await this.#assertActive()
        this.#draft = Promise.resolve({ store: candidate, head: draft.head })
      }
      catch (error) {
        this.#dirty = dirty
        throw error
      }
    })
  }

  async readFile(path: string) { return await (await this.#loadDraft()).store.readFile(normalizeSafeWorkspacePath(path, { allowEmpty: true })) }
  async list(path = "", options?: ListOptions) { return await (await this.#loadDraft()).store.list(path, options) }
  async glob(pattern: string | string[], options?: GlobOptions) { return await (await this.#loadDraft()).store.glob(pattern, options) }
  async stat(path: string) { return await (await this.#loadDraft()).store.stat(normalizeSafeWorkspacePath(path, { allowEmpty: true })) }
  async writeFile(path: string, file: WorkspaceFile) { await this.#write(store => store.writeFile(normalizeHistoryPath(path), file)) }
  async writeFileConditional(path: string, file: WorkspaceFile, ifDigest: string | null) { await this.#write(store => store.writeFileConditional!(normalizeHistoryPath(path), file, ifDigest)) }
  async mkdir(path: string, options?: MkdirOptions) { await this.#write(store => store.mkdir(normalizeHistoryPath(path), options)) }
  async rm(path: string, options?: RmOptions) { await this.#write(store => store.rm(normalizeHistoryPath(path), options)) }
  async removeEmptyDirectory(path: string) { await this.#write(store => store.removeEmptyDirectory!(normalizeHistoryPath(path))) }

  async snapshot(options: SnapshotOptions = {}): Promise<WorkspaceSnapshot> {
    return await this.#mutate(async () => {
      const draft = await this.#loadDraft()
      const commitMeta = { message: options.name, ...(options.author ? { metadata: { author: options.author } } : {}) }
      let revision: WorkspaceRevision
      if (draft.head) {
        const headRow = await (await this.#index()).revision(await this.#readKey(), draft.head.id)
        if (headRow) {
          const put: Record<string, WorkspaceFile> = Object.create(null)
          const draftPaths = new Set<string>()
          for (const entry of await draft.store.list("", { recursive: true })) {
            if (entry.type !== "file") continue
            draftPaths.add(entry.path)
            const headEntry = Object.hasOwn(headRow.entries, entry.path) ? headRow.entries[entry.path] : undefined
            const unchanged = headEntry !== undefined
              && entry.digest === headEntry.digest
              && entry.size === headEntry.size
              && (entry.mediaType || "application/octet-stream") === headEntry.mediaType
              && metadataEquals(entry.metadata, headEntry.metadata)
            if (!unchanged) put[entry.path] = (await draft.store.readFile(entry.path))!
          }
          const deletes = Object.keys(headRow.entries).filter(path => !draftPaths.has(path))
          revision = await this.#commit({ ifHead: draft.head.id, changes: { put, delete: deletes }, ...commitMeta })
        }
        else {
          revision = await this.#commit({ ifHead: draft.head.id, changes: { put: {}, delete: [] }, ...commitMeta })
        }
      }
      else {
        const files: Record<string, WorkspaceFile> = Object.create(null)
        for (const entry of await draft.store.list("", { recursive: true })) {
          if (entry.type === "file") files[entry.path] = (await draft.store.readFile(entry.path))!
        }
        revision = await this.#commit({ ifHead: null, files, ...commitMeta })
      }
      this.#dirty = false
      this.#draft = undefined
      this.#loaded = draft.store
      this.#baseline = undefined
      const view = await this.#open(revision.id)
      const snapshot = await createSnapshotFromEntries(await view.list("", { recursive: true }), options.name)
      this.#baseline = { ...snapshot, id: revision.id, createdAt: revision.createdAt }
      return this.#baseline
    })
  }

  async diff(options: DiffOptions = {}) {
    const draft = await this.#loadDraft()
    const baseline = options.from ?? this.#baseline ?? (draft.head ? { ...await createSnapshotFromEntries(await (await this.#open(draft.head.id)).list("", { recursive: true })), id: draft.head.id } : undefined)
    return diffSnapshots(baseline, await createSnapshotFromEntries(await draft.store.list("", { recursive: true })))
  }

  async getMeta(key: string) {
    return await (await this.#index()).getMeta(await this.#readKey(), key)
  }

  async setMeta(key: string, value: unknown) {
    await this.#assertActive()
    const workspace = await this.#key()
    const index = await this.#index()
    if (value === undefined) await index.deleteMeta(workspace, key)
    else await index.setMeta(workspace, key, value)
  }
}

function isSqliteDatabase(value: unknown): value is SqliteHistoryDatabase {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "batch") === "function"
}

async function useNamedDatabase(): Promise<(name: string) => { db: unknown }> {
  const { useDatabase } = await import("@vite-hub/database/runtime/registry")
  // SAFETY: The runtime accepts any configured name and throws DATABASE_NOT_FOUND for an unknown one. The generated registry types narrow the name.
  return useDatabase as (name: string) => { db: unknown }
}

async function useBlobStore(name: string): Promise<BlobStorage> {
  const { blob } = await import("@vite-hub/blob")
  return name === "default" ? blob : blob.store(name)
}

/** Blob stores bytes. The Database publishes immutable folder manifests and rejects a commit from a stale head. */
export function createBlobDatabaseWorkspaceStore(options: BlobDatabaseWorkspaceStoreOptions): BlobDatabaseWorkspaceStore {
  return new ContentAddressedWorkspaceStore(options)
}
