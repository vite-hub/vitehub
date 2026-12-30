import { memoryStoreCapabilities } from "../core/capabilities.ts"
import { assertWorkspaceDigest, workspaceConflictError, workspaceError } from "../core/errors.ts"
import { copyJsonFileMetadata } from "../core/file-metadata.ts"
import { createWorkspaceGlobMatcher } from "../core/glob.ts"
import { compareWorkspacePaths, createWorkspaceExclusionMatcher, isWorkspaceBytes, normalizeWorkspacePath, sha256 } from "../core/path.ts"
import { provideWorkspaceStoreTarget } from "./target.ts"
import { replaceStorePath, type WorkspaceReplacement } from "./replacement.ts"
import { diffSnapshots } from "./utils.ts"

import type {
  DiffOptions,
  GlobOptions,
  ListOptions,
  MkdirOptions,
  RmOptions,
  SnapshotOptions,
  WorkspaceEntry,
  WorkspaceFile,
  WorkspaceSnapshot,
  WorkspaceStat,
  WorkspaceStore,
} from "../core/types.ts"

type MemoryNode = {
  type: "file" | "directory"
  content?: string | Uint8Array
  mediaType?: string
  metadata?: Record<string, unknown>
  mtime: number
  revision?: string
  digest?: string
  size?: number
}

function now() {
  return Date.now()
}

class MemoryWorkspaceStore implements WorkspaceStore {
  readonly capabilities = memoryStoreCapabilities
  constructor() {
    provideWorkspaceStoreTarget(this, () => ({ provider: "memory" }))
  }

  #nodes = new Map<string, MemoryNode>([["", { type: "directory", mtime: now() }]])
  #meta = new Map<string, unknown>()
  #baseline: WorkspaceSnapshot | undefined
  #mutationQueue: Promise<void> = Promise.resolve()

  fork(): MemoryWorkspaceStore {
    const fork = new MemoryWorkspaceStore()
    fork.#nodes = new Map(this.#nodes)
    fork.#meta = new Map(this.#meta)
    fork.#baseline = this.#baseline
    return fork
  }

  async readFile(path: string): Promise<WorkspaceFile | undefined> {
    const normalized = normalizeWorkspacePath(path)
    const node = this.#nodes.get(normalized)
    if (!node || node.type !== "file") return undefined
    return {
      path: normalized,
      content: isWorkspaceBytes(node.content) ? new Uint8Array(node.content) : node.content || "",
      mediaType: node.mediaType,
      metadata: structuredClone(node.metadata),
    }
  }

  async writeFile(path: string, file: WorkspaceFile): Promise<void> {
    await this.#mutate(() => this.#writeFile(path, file))
  }

  async writeFileConditional(path: string, file: WorkspaceFile, ifDigest: string | null): Promise<void> {
    await this.#mutate(async () => {
      const normalized = normalizeWorkspacePath(path)
      const current = this.#nodes.get(normalized)
      assertWorkspaceDigest(normalized, ifDigest, current?.type === "file" ? (await this.#entry(normalized, current)).digest : undefined)
      this.#writeFile(normalized, file)
    })
  }

  async list(prefix = "", options: ListOptions = {}): Promise<WorkspaceEntry[]> {
    const normalizedPrefix = normalizeWorkspacePath(prefix)
    const isExcluded = createWorkspaceExclusionMatcher(options.exclude)
    return await this.#entries((path) => {
      if (path === normalizedPrefix || isExcluded(path)) return false
      if (normalizedPrefix && !path.startsWith(`${normalizedPrefix}/`)) return false
      return options.recursive || !normalizeWorkspacePath(path.slice(normalizedPrefix.length)).includes("/")
    })
  }

  async glob(pattern: string | string[], options: GlobOptions = {}): Promise<WorkspaceEntry[]> {
    const { matches } = createWorkspaceGlobMatcher(pattern, options)
    return await this.#entries((path, node) => node.type === "file" && matches(path))
  }

  async #entries(matches: (path: string, node: MemoryNode) => boolean): Promise<WorkspaceEntry[]> {
    const result: WorkspaceEntry[] = []
    for (const [path, node] of this.#nodes) {
      if (path && matches(path, node)) result.push(await this.#entry(path, node))
    }
    return result.sort((a, b) => compareWorkspacePaths(a.path, b.path))
  }

  async stat(path: string): Promise<WorkspaceStat | undefined> {
    const normalized = normalizeWorkspacePath(path)
    const node = this.#nodes.get(normalized)
    return node ? { ...await this.#entry(normalized, node), revision: node.revision } : undefined
  }

  async mkdir(path: string, _options: MkdirOptions = {}): Promise<void> {
    await this.#mutate(() => {
      const normalized = normalizeWorkspacePath(path)
      const existing = this.#nodes.get(normalized)
      const recursive = _options.recursive ?? true
      if (existing) {
        if (!recursive || existing.type === "file") {
          throw workspaceError(`[vitehub] Workspace path already exists: ${path}.`)
        }
        return
      }
      if (recursive) this.#ensureParents(normalized)
      else {
        const separator = normalized.lastIndexOf("/")
        const parent = separator === -1 ? "" : normalized.slice(0, separator)
        if (parent && this.#nodes.get(parent)?.type !== "directory") {
          throw workspaceError(`[vitehub] Workspace parent does not exist: ${path}.`)
        }
      }
      this.#nodes.set(normalized, { type: "directory", mtime: now() })
    })
  }

  async [replaceStorePath]({ path, directories, files, removeTree }: WorkspaceReplacement): Promise<void> {
    await this.#mutate(() => {
      if (!removeTree) return this.#writeFile(path, files[0]!)
      const previous = this.#nodes
      this.#nodes = new Map(previous)
      try {
        for (const key of previous.keys()) {
          if (key === path || key.startsWith(`${path}/`)) this.#nodes.delete(key)
        }
        for (const directory of directories) {
          this.#ensureParents(directory)
          this.#nodes.set(directory, { type: "directory", mtime: now() })
        }
        for (const file of files) this.#writeFile(file.path, file)
      }
      catch (error) {
        this.#nodes = previous
        throw error
      }
    })
  }

  async rm(path: string, options: RmOptions = {}): Promise<void> {
    await this.#mutate(async () => {
      const normalized = normalizeWorkspacePath(path)
      const node = this.#nodes.get(normalized)
      if (options.ifDigest !== undefined) {
        const actual = node?.type === "file" ? (await this.#entry(normalized, node)).digest : undefined
        if (options.ifDigest === null ? node !== undefined : actual !== options.ifDigest) {
          throw workspaceConflictError(path, options.ifDigest, actual)
        }
      }
      if (!node) {
        if (options.force) return
        throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
      }
      if (node.type === "file" && !normalized.includes("//")) {
        this.#nodes.delete(normalized)
        return
      }
      if (node.type === "directory" && !options.recursive) {
        for (const key of this.#nodes.keys()) {
          if (key.startsWith(`${normalized}/`)) {
            throw workspaceError(`[vitehub] Workspace directory is not empty: ${path}.`)
          }
        }
      }
      for (const key of this.#nodes.keys()) {
        if (key === normalized || key.startsWith(`${normalized}/`)) this.#nodes.delete(key)
      }
    })
  }

  async removeEmptyDirectory(path: string): Promise<void> {
    await this.#mutate(() => {
      const normalized = normalizeWorkspacePath(path)
      if (!normalized) return
      if (this.#nodes.get(normalized)?.type !== "directory") return
      for (const key of this.#nodes.keys()) {
        if (key.startsWith(`${normalized}/`)) throw workspaceError(`[vitehub] Workspace directory is not empty: ${path}.`)
      }
      this.#nodes.delete(normalized)
    })
  }

  async snapshot(options: SnapshotOptions = {}): Promise<WorkspaceSnapshot> {
    const snapshot = await this.#createSnapshot(options.name)
    this.#baseline = snapshot
    return snapshot
  }

  async diff(options: DiffOptions = {}) {
    return diffSnapshots(options.from || this.#baseline, await this.#createSnapshot(), { compareMissingDigests: true })
  }

  async getMeta(key: string): Promise<unknown> {
    return structuredClone(this.#meta.get(key))
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    if (value === undefined) {
      this.#meta.delete(key)
      return
    }
    try {
      this.#meta.set(key, structuredClone(value))
    }
    catch (error) {
      if (!(error instanceof DOMException && error.name === "DataCloneError")) throw error
      const json = JSON.stringify(value)
      if (json === undefined) this.#meta.delete(key)
      else this.#meta.set(key, JSON.parse(json))
    }
  }

  seedFile(path: string, file: WorkspaceFile, verified: { digest: string, size: number }): void {
    const metadata = copyJsonFileMetadata(path, file.metadata)
    const normalized = normalizeWorkspacePath(path)
    if (this.#nodes.get(normalized)?.type === "directory") {
      throw workspaceError(`[vitehub] Cannot write a file over directory: ${normalized}.`)
    }
    this.#ensureParents(normalized)
    this.#nodes.set(normalized, {
      type: "file",
      content: isWorkspaceBytes(file.content) ? new Uint8Array(file.content) : file.content,
      digest: verified.digest,
      size: verified.size,
      revision: crypto.randomUUID(),
      mediaType: file.mediaType,
      metadata: structuredClone(metadata),
      mtime: now(),
    })
  }

  #writeFile(path: string, file: WorkspaceFile): void {
    file = { ...file, metadata: copyJsonFileMetadata(path, file.metadata) }
    const normalized = normalizeWorkspacePath(path)
    if (this.#nodes.get(normalized)?.type === "directory") {
      throw workspaceError(`[vitehub] Cannot write a file over directory: ${normalized}.`)
    }
    this.#ensureParents(normalized)
    this.#nodes.set(normalized, {
      type: "file",
      content: isWorkspaceBytes(file.content) ? new Uint8Array(file.content) : file.content,
      revision: crypto.randomUUID(),
      mediaType: file.mediaType,
      metadata: structuredClone(file.metadata),
      mtime: now(),
    })
  }

  #mutate<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation)
    this.#mutationQueue = result.then(() => undefined, () => undefined)
    return result
  }

  #ensureParents(path: string) {
    const parts = normalizeWorkspacePath(path).split("/").filter(Boolean)
    for (let index = 1; index < parts.length; index++) {
      const dir = parts.slice(0, index).join("/")
      const node = this.#nodes.get(dir)
      if (node?.type === "file") throw workspaceError(`[vitehub] Workspace parent is not a directory: ${path}.`)
      if (!node) this.#nodes.set(dir, { type: "directory", mtime: now() })
    }
  }

  async #entry(path: string, node: MemoryNode): Promise<WorkspaceEntry> {
    const content = node.content || ""
    const size = node.type === "file" ? (node.size ??= typeof content === "string" ? new TextEncoder().encode(content).byteLength : content.byteLength) : undefined
    return {
      path,
      type: node.type,
      size,
      mtime: node.mtime,
      mediaType: node.mediaType,
      metadata: structuredClone(node.metadata),
      digest: node.type === "file" ? (node.digest ??= await sha256(content)) : undefined,
    }
  }

  async #createSnapshot(name?: string): Promise<WorkspaceSnapshot> {
    const entries: WorkspaceSnapshot["entries"] = Object.create(null)
    for (const [path, node] of this.#nodes) {
      if (!path) continue
      const entry = await this.#entry(path, node)
      entries[path] = {
        type: entry.type,
        digest: entry.digest,
        metadata: entry.metadata,
        size: entry.size,
      }
    }
    return {
      id: await sha256({ name, entries, createdAt: Date.now() }),
      name,
      createdAt: new Date(),
      entries,
    }
  }
}

export function createMemoryWorkspaceStore(): WorkspaceStore {
  return new MemoryWorkspaceStore()
}

/**
 * Internal copy for Store adapters that publish draft mutations only after validation. Both Stores share file contents
 * and metadata: a write replaces a node, and never changes one in place.
 */
export function forkMemoryWorkspaceStore(store: WorkspaceStore): WorkspaceStore {
  if (!(store instanceof MemoryWorkspaceStore)) throw workspaceError("[vitehub] Only memory Workspace Stores can be forked.")
  return store.fork()
}

export function seedMemoryWorkspaceFile(
  store: WorkspaceStore,
  path: string,
  file: WorkspaceFile,
  verified: { digest: string, size: number },
): void {
  if (!(store instanceof MemoryWorkspaceStore)) throw workspaceError("[vitehub] Only memory Workspace Stores can be seeded.")
  store.seedFile(path, file, verified)
}
