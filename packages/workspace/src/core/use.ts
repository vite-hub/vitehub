import type {
  ShellEnabled,
  WorkspaceMaterializeSourcesResult,
  WorkspaceReadOperations,
  WorkspaceShellResult,
  WorkspaceWriteOperations,
  WorkspaceWriteToolMap,
} from "../ai.ts"
import { useWorkspaceAssets } from "../asset-registry.ts"
import { getViteHubErrorShape } from "@vite-hub/runtime"
import type { ExecutionBudget } from "@vite-hub/runtime"

import { workspaceError } from "./errors.ts"
import { deleteWorkspaceHistoryRef, historyConflict, normalizeHistoryRef, rejectHistoryHead, requireWorkspaceHistory, validateHistoryMessage } from "./history.ts"
import { appendWorkspaceFile, copyWorkspacePath } from "../fs-ops.ts"
import { normalizeSafeWorkspacePath, normalizeSafeWorkspacePattern, sha256 } from "./path.ts"
import { peekWorkspaceStoreDefinition, useRegisteredWorkspace } from "./registry.ts"
import { createWorkspace } from "./workspace.ts"
import { pendingStoreCapabilities } from "./capabilities.ts"
import { workspaceDefinitionStoreCapabilities } from "../storage/provider.ts"
import { attachWorkspaceSourceRequestExecution, getWorkspaceSourceRequestExecution } from "../sources/request-execution.ts"
import { forwardWorkspaceStoreTarget, provideWorkspaceStoreTarget, resolveWorkspaceStoreTarget } from "../storage/target.ts"
import { attachWorkspaceReplacement, requireWorkspaceReplacement } from "../storage/replacement.ts"
import { assertPublicWorkspaceMetaKey } from "../storage/metadata-keys.ts"
import { forwardWorkspaceMetadataTarget, resolveWorkspaceMetadataTarget, workspaceInternalMetadataCapability, attachWorkspaceMetadataTarget } from "../storage/metadata-target.ts"
import { createHostedWorkspaceSession } from "../session/host.ts"

import type { Tool, ToolSet } from "ai"
import type {
  DiffOptions,
  GlobOptions,
  ListOptions,
  MkdirOptions,
  ReadFileOptions,
  ReadFileResult,
  RmOptions,
  Workspace,
  WorkspaceDefinition,
  WorkspaceAssetPath,
  WorkspaceAssets,
  WorkspaceContent,
  WorkspaceCapabilities,
  WorkspaceHistoryReader,
  WorkspaceRetainedHistory,
  WorkspaceEntry,
  WorkspaceSessionOptions,
  WorkspaceLookupName,
  WorkspaceName,
  WorkspaceSearchHit,
  WorkspaceSearchQuery,
  WorkspaceSession,
  WorkspaceStat,
  WorkspaceDiff,
  WorkspaceMaterializeSourcesOptions,
  WorkspaceRebaseOptions,
  WorkspaceHistoryDeleteRefOptions,
  WorkspaceSnapshot,
  WorkspaceSourceSyncResult,
  WorkspaceSyncOptions,
  WriteFileOptions,
  SnapshotOptions,
  WorkspaceAuthor,
  WorkspaceListPartitionsOptions,
} from "./types.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"

type WorkspaceWritablePath<Name extends WorkspaceLookupName> = WorkspaceAssetPath<Name> | (string & {})

type WorkspaceWithDefinitionSync = Workspace & {
  __workspaceDefinitionSyncKey?: object
  __syncWorkspaceDefinition?: (abortSignal?: AbortSignal) => Promise<void>
}

interface WorkspaceDefinitionSyncState {
  abortSignal?: AbortSignal
  explicitPromise?: Promise<void>
  promise?: Promise<void>
}

const workspaceDefinitionSyncStates = new WeakMap<object, WeakMap<object, WorkspaceDefinitionSyncState>>()

async function workspaceDefinitionSyncState(workspace: Workspace): Promise<WorkspaceDefinitionSyncState> {
  const target = await resolveWorkspaceMetadataTarget(workspace)
  const owner = target ?? workspace
  // SAFETY: Workspace creation owns the private synchronization key attached to Workspace facades.
  const key = (workspace as WorkspaceWithDefinitionSync).__workspaceDefinitionSyncKey ?? workspace
  let states = workspaceDefinitionSyncStates.get(owner)
  if (!states) {
    states = new WeakMap()
    workspaceDefinitionSyncStates.set(owner, states)
  }
  let state = states.get(key)
  if (!state) {
    state = {}
    states.set(key, state)
  }
  return state
}

async function waitForWorkspaceSync(pending: Promise<void>, signal?: AbortSignal) {
  if (!signal) return await pending
  signal.throwIfAborted()
  let onAbort!: () => void
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener("abort", onAbort, { once: true })
  })
  try {
    return await Promise.race([pending, aborted])
  }
  finally {
    signal.removeEventListener("abort", onAbort)
  }
}

export interface UseWorkspaceOptions {
  definition?: WorkspaceDefinition
  mode?: "read" | "write"
  refresh?: boolean
  /**
   * Open one partition of the Workspace, such as a tenant id. A partition has its own files, history, and metadata, and starts
   * empty. Only Stores with the `partitions` capability have partitions.
   */
  partition?: string
}

export interface WorkspaceFacadeToolOptions extends WorkspaceReadOperations {
  broadSearchPaths?: string[]
  cwd?: string
  executionBudget?: ExecutionBudget
  maxShellCalls?: number
  maxOutputLength?: number
  sourceRequests?: boolean
  timeout?: number
}

export interface WritableWorkspaceFacadeToolOptions extends WorkspaceFacadeToolOptions, WorkspaceWriteOperations {
  /** @deprecated Use copyFile instead. */
  copyPath?: boolean
  /** @deprecated Use rename instead. */
  movePath?: boolean
}

export function resolveWorkspaceWriteToolOperations(options?: WritableWorkspaceFacadeToolOptions) {
  return {
    appendFile: options?.appendFile !== false,
    copyFile: options?.copyFile !== false && options?.copyPath !== false,
    deletePath: options?.deletePath !== false,
    makeDir: options?.makeDir !== false,
    rename: options?.rename !== false && options?.movePath !== false,
    writeFile: options?.writeFile !== false,
  }
}

type WriteToolOptOut<Key extends keyof WorkspaceWriteOperations> = Record<Key, false>
  | (Key extends "copyFile" ? { copyPath: false } : Key extends "rename" ? { movePath: false } : never)

type EnabledWriteCapability<Options, Key extends keyof WorkspaceWriteOperations> = Options extends WriteToolOptOut<Key> ? false : true

export type WorkspaceReadTools<Options = undefined> = ((ShellEnabled<Options, Options extends { sourceRequests: true } ? true : false> extends true
  ? { shell: Tool<{ command: string }, WorkspaceShellResult> }
  : {}) & (Options extends { materialize: true }
    ? { materialize_sources: Tool<{ path?: string, sources?: string[] }, WorkspaceMaterializeSourcesResult> }
    : {}) & ToolSet)

export type WorkspaceWriteTools<Options = undefined> = WorkspaceReadTools<Options> & {
  [Key in keyof WorkspaceWriteToolMap as EnabledWriteCapability<Options, Key> extends true ? Key : never]: WorkspaceWriteToolMap[Key]
} & ToolSet

export type WorkspaceReadToolSet = WorkspaceReadTools & {
  inspect: <Options extends WorkspaceFacadeToolOptions | undefined = undefined>(options?: Options) => WorkspaceReadTools<Options>
  none: () => ToolSet
}

export type WorkspaceWriteToolSet = WorkspaceWriteTools & {
  inspect: <Options extends WorkspaceFacadeToolOptions | undefined = undefined>(options?: Options) => WorkspaceReadTools<Options>
  none: () => ToolSet
  write: <Options extends WritableWorkspaceFacadeToolOptions | undefined = undefined>(options?: Options) => WorkspaceWriteTools<Options>
}

export type ReadonlyWorkspaceFs<Name extends WorkspaceLookupName = WorkspaceName> = WorkspaceAssets<WorkspaceAssetPath<Name>>

export interface HistoryCheckpoint {
  createdAt: Date
  id: string
  name?: string
}

export interface HistoryCheckpointOptions {
  message?: string
  /** Who made the change. See `SnapshotOptions.author`. */
  author?: WorkspaceAuthor
}

export interface History<TCheckpoint extends HistoryCheckpoint = HistoryCheckpoint> {
  checkpoint(options?: HistoryCheckpointOptions): Promise<TCheckpoint>
}

export interface WritableWorkspaceFs<Name extends WorkspaceLookupName = WorkspaceName> {
  readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: WorkspaceWritablePath<Name>, options?: TOptions): Promise<ReadFileResult<TOptions>>
  writeFile(path: WorkspaceWritablePath<Name>, content: WorkspaceContent, options?: WriteFileOptions): Promise<string>
  appendFile(path: WorkspaceWritablePath<Name>, content: string): Promise<void>
  stat(path: WorkspaceWritablePath<Name>): Promise<WorkspaceStat>
  exists(path: WorkspaceWritablePath<Name>): Promise<boolean>
  list(path?: WorkspaceWritablePath<Name> | "", options?: ListOptions): Promise<WorkspaceEntry[]>
  glob(pattern: WorkspaceWritablePath<Name> | Array<WorkspaceWritablePath<Name>>, options?: GlobOptions): Promise<WorkspaceEntry[]>
  search(query: WorkspaceSearchQuery): Promise<WorkspaceSearchHit[]>
  mkdir(path: WorkspaceWritablePath<Name>, options?: MkdirOptions): Promise<void>
  rm(path: WorkspaceWritablePath<Name>, options?: RmOptions): Promise<void>
  rename(from: WorkspaceWritablePath<Name>, to: WorkspaceWritablePath<Name>, options?: { overwrite?: boolean }): Promise<void>
  copyFile(from: WorkspaceWritablePath<Name>, to: WorkspaceWritablePath<Name>, options?: { overwrite?: boolean }): Promise<void>
}

export interface ReadonlyWorkspaceFiles<Name extends WorkspaceLookupName = WorkspaceName> {
  fs: ReadonlyWorkspaceFs<Name>
  history: WorkspaceHistoryReader & Pick<WorkspaceRetainedHistory, "diff">
  getMeta?(key: string): Promise<unknown>
}

export interface ReadonlyWorkspaceFacade<Name extends WorkspaceLookupName = WorkspaceName> extends ReadonlyWorkspaceFiles<Name> {
  tools: WorkspaceReadToolSet
}

export interface WorkspaceHistory extends History<WorkspaceSnapshot>, WorkspaceRetainedHistory {
  /** Returns `WORKSPACE_OPERATION_UNSUPPORTED` when the Store cannot delete refs. */
  deleteRef(options: WorkspaceHistoryDeleteRefOptions): Promise<boolean>
  rebase(options?: WorkspaceRebaseOptions): Promise<void>
}

export interface WritableWorkspaceFiles<Name extends WorkspaceLookupName = WorkspaceName> {
  capabilities(): Promise<WorkspaceCapabilities>
  readonly storeCapabilities?: WorkspaceCapabilities
  diff(options?: DiffOptions): Promise<WorkspaceDiff>
  fs: WritableWorkspaceFs<Name>
  history: WorkspaceHistory
  getMeta?(key: string): Promise<unknown>
  materializeSources(options?: WorkspaceMaterializeSourcesOptions): Promise<WorkspaceMaterializeSourcesResult>
  setMeta?(key: string, value: unknown, capability?: symbol): Promise<void>
  snapshot(options?: SnapshotOptions): Promise<WorkspaceSnapshot>
  startSession(options?: WorkspaceSessionOptions): Promise<WorkspaceSession>
  sync(options: WorkspaceSyncOptions): Promise<WorkspaceSourceSyncResult>
  /** The partitions of the Workspace that are not deleted, sorted. With `ref`, only partitions where that ref has a head. */
  listPartitions(options?: WorkspaceListPartitionsOptions): Promise<string[]>
  /** Delete a partition with its files, history, and metadata. A deleted partition cannot be used again. */
  deletePartition(partition: string): Promise<void>
}

export interface WritableWorkspaceFacade<Name extends WorkspaceLookupName = WorkspaceName> extends WritableWorkspaceFiles<Name> {
  tools: WorkspaceWriteToolSet
}

export type WorkspaceFacade<Name extends WorkspaceLookupName = WorkspaceName, Mode extends UseWorkspaceOptions["mode"] = "read"> =
  Mode extends "write" ? WritableWorkspaceFacade<Name> : ReadonlyWorkspaceFacade<Name>

function normalizePath(path: string, allowEmpty = false) {
  const reserved = normalizeSafeWorkspacePath(path, { allowEmpty, allowReserved: true })
  if (isGeneratedSourceDescriptorPath(reserved)) return reserved
  return normalizeSafeWorkspacePath(path, { allowEmpty })
}

function normalizeListPath(path = "") {
  return normalizePath(path, true)
}

function normalizePattern(pattern: string | string[]) {
  return Array.isArray(pattern) ? pattern.map(normalizeWorkspacePattern) : normalizeWorkspacePattern(pattern)
}

function normalizeWorkspacePattern(pattern: string) {
  const reserved = normalizeSafeWorkspacePath(pattern, { allowEmpty: true, allowReserved: true, pattern: true })
  if (isGeneratedSourceDescriptorPath(reserved)) return reserved
  return normalizeSafeWorkspacePattern(pattern)
}

function isGeneratedSourceDescriptorPath(path: string): boolean {
  return path === ".vitehub/sources" || path.startsWith(".vitehub/sources/")
}

async function materializeWorkspaceSources(workspace: Workspace, options?: WorkspaceMaterializeSourcesOptions) {
  if (!workspace.materializeSources)
    throw workspaceError("[vitehub] Workspace source materialization is unavailable.")

  return await workspace.materializeSources(options)
}

function createLazyWorkspace(name: WorkspaceLookupName, definition?: WorkspaceDefinition, options: { reuseStartupSnapshots?: boolean, partition?: string } = {}): Workspace {
  let workspacePromise: Promise<Workspace> | undefined
  let resolved: Workspace | undefined

  async function resolveWorkspace() {
    workspacePromise ||= (definition ? Promise.resolve(createWorkspace(definition, options)) : useRegisteredWorkspace(name, options)).then((workspace) => {
      resolved = workspace
      return workspace
    }).catch((error: unknown) => {
      workspacePromise = undefined
      throw error
    })
    return await workspacePromise
  }

  function peekStoreCapabilities() {
    if (resolved?.storeCapabilities) return resolved.storeCapabilities
    const known = definition ?? peekWorkspaceStoreDefinition(name)
    return known ? workspaceDefinitionStoreCapabilities(known) : pendingStoreCapabilities
  }

  async function resolveSyncedWorkspace(abortSignal?: AbortSignal) {
    const workspace = await resolveWorkspace()
    const sync = await workspaceDefinitionSyncState(workspace)
    while (true) {
      if (sync.explicitPromise) {
        const explicit = sync.explicitPromise
        await waitForWorkspaceSync(explicit, abortSignal)
        if (sync.explicitPromise === explicit) sync.explicitPromise = undefined
        continue
      }
      if (!sync.promise) {
        const next = (workspace as WorkspaceWithDefinitionSync).__syncWorkspaceDefinition?.(abortSignal) ?? Promise.resolve()
        sync.promise = next
        sync.abortSignal = abortSignal
        next.catch(() => {
          if (sync.promise === next) {
            sync.promise = undefined
            sync.abortSignal = undefined
          }
        })
      }
      const current = sync.promise
      const currentAbortSignal = sync.abortSignal
      try {
        await waitForWorkspaceSync(current, abortSignal)
        return workspace
      }
      catch (error) {
        if (abortSignal?.aborted) {
          if (abortSignal === currentAbortSignal) await current.catch(() => {})
          throw error
        }
        if (!currentAbortSignal?.aborted) throw error
        if (sync.promise === current) {
          sync.promise = undefined
          sync.abortSignal = undefined
        }
      }
    }
  }

  const workspace = {
    name,
    history: {
      digest: async bytes => {
        const history = (await resolveWorkspace()).history
        return history?.digest ? await history.digest(bytes) : await sha256(bytes)
      },
      forksFrom: async ref => await (await resolveWorkspace()).history?.forksFrom?.(ref),
      pullRequests: async options => await (await resolveWorkspace()).history?.pullRequests?.(options) ?? [],
      merge: async options => {
        const history = (await resolveWorkspace()).history
        if (!history?.merge) throw workspaceError("[vitehub] This Workspace Store cannot merge refs.")
        return await history.merge(options)
      },
      openPullRequest: async options => {
        const history = (await resolveWorkspace()).history
        if (!history?.openPullRequest) throw workspaceError("[vitehub] This Workspace Store cannot open pull requests.")
        return await history.openPullRequest(options)
      },
      deleteRef: async options => await deleteWorkspaceHistoryRef(await resolveWorkspace(), options),
      head: async options => await requireWorkspaceHistory(await resolveWorkspace()).head(options),
      list: async options => await requireWorkspaceHistory(await resolveWorkspace()).list(options),
      refs: async () => await requireWorkspaceHistory(await resolveWorkspace()).refs(),
      open: async id => await requireWorkspaceHistory(await resolveWorkspace()).open(id),
      usage: async () => await requireWorkspaceHistory(await resolveWorkspace()).usage(),
      diff: async options => await requireWorkspaceHistory(await resolveWorkspace()).diff(options),
      commit: async options => {
        const history = requireWorkspaceHistory(await resolveWorkspace())
        validateHistoryMessage(options.message)
        const ref = normalizeHistoryRef(options.ref)
        const head = await history.head({ ref })
        if ((head?.id ?? null) !== options.ifHead) rejectHistoryHead(options, historyConflict(ref, options.ifHead, head?.id ?? null))
        return await requireWorkspaceHistory(await resolveSyncedWorkspace()).commit(options)
      },
    },
    get storeCapabilities() {
      return peekStoreCapabilities()
    },
    async capabilities() {
      return await (await resolveWorkspace()).capabilities()
    },
    async sync(options) {
      const resolved = await resolveWorkspace()
      const sync = await workspaceDefinitionSyncState(resolved)
      const next = resolved.sync(options)
      const pending = next.then(() => undefined)
      sync.explicitPromise = pending
      void pending.finally(() => {
        if (sync.explicitPromise === pending) sync.explicitPromise = undefined
      }).catch(() => undefined)
      return await next
    },
    async readFile(path, options) {
      // SAFETY: The facade preserves the readFile overload selected by its caller.
      return await (await resolveSyncedWorkspace()).readFile(normalizePath(path), options as never)
    },
    async writeFile(path, content, options) {
      return await (await resolveSyncedWorkspace()).writeFile(normalizePath(path), content, options)
    },
    async list(path, options) {
      return await (await resolveSyncedWorkspace()).list(path ? normalizeListPath(path) : "", options)
    },
    async glob(pattern, options) {
      return await (await resolveSyncedWorkspace()).glob(normalizePattern(pattern), options)
    },
    async search(query) {
      return await (await resolveSyncedWorkspace()).search({
        ...query,
        cwd: query.cwd ? normalizeListPath(query.cwd) : query.cwd,
        paths: query.paths?.map(path => normalizeListPath(path)),
      })
    },
    async stat(path) {
      return await (await resolveSyncedWorkspace()).stat(normalizePath(path))
    },
    async exists(path) {
      return await (await resolveSyncedWorkspace()).exists(normalizePath(path))
    },
    async mkdir(path, options) {
      await (await resolveSyncedWorkspace()).mkdir(normalizePath(path), options)
    },
    async rm(path, options) {
      await (await resolveSyncedWorkspace()).rm(normalizePath(path), options)
    },
    async materializeSources(options) {
      return await materializeWorkspaceSources(await resolveSyncedWorkspace(options?.signal), options)
    },
    async snapshot(options) {
      return await (await resolveSyncedWorkspace()).snapshot(options)
    },
    async rebase(options) {
      await (await resolveSyncedWorkspace()).rebase({
        ...options,
        takeRemote: options?.takeRemote?.map(path => normalizePath(path)),
      })
    },
    async diff(options) {
      return await (await resolveSyncedWorkspace()).diff(options)
    },
    async getMeta(key) {
      return await (await resolveWorkspace()).getMeta?.(key)
    },
    async setMeta(key, value, capability?: typeof workspaceInternalMetadataCapability) {
      await (await resolveWorkspace()).setMeta?.(capability === workspaceInternalMetadataCapability ? key : assertPublicWorkspaceMetaKey(key), value, capability)
    },
    async startSession(options) {
      return await (await resolveSyncedWorkspace()).startSession(options)
    },
    async listPartitions(options) {
      return await (await resolveWorkspace()).listPartitions(options)
    },
    async deletePartition(partition) {
      await (await resolveWorkspace()).deletePartition(partition)
    },
  } as Workspace
  attachWorkspaceReplacement(workspace, async (replacement, check) =>
    await requireWorkspaceReplacement(await resolveSyncedWorkspace())(replacement, check))
  provideWorkspaceStoreTarget(workspace, async () => await resolveWorkspaceStoreTarget(await resolveWorkspace()))
  attachWorkspaceMetadataTarget(workspace, async () => await resolveWorkspaceMetadataTarget(await resolveWorkspace()))

  return attachWorkspaceSourceRequestExecution(workspace, {
    async executeSourceRequest(input) {
      const resolved = await resolveSyncedWorkspace()
      const executor = getWorkspaceSourceRequestExecution(resolved)
      if (!executor) throw workspaceErrorDiagnostics.WORKSPACE_R0025({ message: "[vitehub] No API-backed Source request executor is available for this workspace." })
      return await executor.executeSourceRequest(input)
    },
  })
}

function createWritableFs<Name extends WorkspaceLookupName>(name: Name, workspace: Workspace): WritableWorkspaceFs<Name> {
  const fs = attachWorkspaceSourceRequestExecution<WritableWorkspaceFs<Name>>({
    readFile: async (path, options) => await workspace.readFile(normalizePath(path), options as never),
    writeFile: async (path, content, options) => await workspace.writeFile(normalizePath(path), content, options),
    appendFile: async (path, content) => await appendWorkspaceFile(workspace, normalizePath(path), content),
    stat: async path => await workspace.stat(normalizePath(path)),
    exists: async path => await workspace.exists(normalizePath(path)),
    list: async (path, options) => await workspace.list(path ? normalizeListPath(path) : "", options),
    glob: async (pattern, options) => await workspace.glob(normalizePattern(pattern as string | string[]), options),
    search: async query => await workspace.search({
      ...query,
      cwd: query.cwd ? normalizeListPath(query.cwd) : query.cwd,
      paths: query.paths?.map(path => normalizeListPath(path)),
    }),
    mkdir: async (path, options) => await workspace.mkdir(normalizePath(path), options),
    rm: async (path, options) => await workspace.rm(normalizePath(path), options),
    rename: async (from, to, options) => {
      const source = normalizePath(from)
      await copyWorkspacePath(workspace, source, normalizePath(to), options?.overwrite)
      await workspace.rm(source, { recursive: true, force: true })
    },
    copyFile: async (from, to, options) => await copyWorkspacePath(workspace, normalizePath(from), normalizePath(to), options?.overwrite),
  }, getWorkspaceSourceRequestExecution(workspace))
  attachWorkspaceReplacement(fs, requireWorkspaceReplacement(workspace))
  return fs
}

function useOptionalWorkspaceAssets<Name extends WorkspaceLookupName>(name: Name): WorkspaceAssets<WorkspaceAssetPath<Name>> | undefined {
  try {
    return useWorkspaceAssets(name)
  }
  catch (error) {
    if (getViteHubErrorShape(error)?.code === "WORKSPACE_NOT_FOUND") return undefined
    throw error
  }
}

async function ignoreMissingWorkspace<T>(operation: () => Promise<T>): Promise<T | undefined> {
  try {
    return await operation()
  }
  catch (error) {
    if (isMissingWorkspaceRead(error)) return undefined
    throw error
  }
}

function isMissingWorkspaceRead(error: unknown) {
  return getViteHubErrorShape(error)?.code === "WORKSPACE_NOT_FOUND"
    || (error instanceof Error && error.message.includes("Workspace file does not exist:"))
    || (error instanceof Error && error.message.includes("Workspace path does not exist:"))
}

export function mergeEntries(base: WorkspaceEntry[], overlay: WorkspaceEntry[]): WorkspaceEntry[] {
  const entries = new Map<string, WorkspaceEntry>()
  for (const entry of base) entries.set(entry.path, entry)
  for (const entry of overlay) entries.set(entry.path, entry)
  return [...entries.values()].sort((left, right) => left.path.localeCompare(right.path))
}

async function mergeAssetListings(workspace: Workspace, assets: WorkspaceEntry[], runtime: WorkspaceEntry[], filesOnly = false) {
  const runtimeTypes = new Map<string, WorkspaceEntry["type"] | undefined>(runtime.map(entry => [entry.path, entry.type]))
  const underFile = new Map<string, boolean>()

  async function runtimeType(path: string) {
    if (!runtimeTypes.has(path)) {
      runtimeTypes.set(path, (await ignoreMissingWorkspace(() => workspace.stat(path)))?.type)
    }
    return runtimeTypes.get(path)
  }

  async function blocksDescendants(path: string): Promise<boolean> {
    if (!path) return false
    const cached = underFile.get(path)
    if (cached !== undefined) return cached
    const blocked = await blocksDescendants(parentPath(path)) || await runtimeType(path) === "file"
    underFile.set(path, blocked)
    return blocked
  }

  const visibleAssets: WorkspaceEntry[] = []
  for (const entry of assets) {
    if (await blocksDescendants(parentPath(entry.path))) continue
    if (filesOnly && await runtimeType(entry.path) === "directory") continue
    visibleAssets.push(entry)
  }
  return mergeEntries(visibleAssets, runtime)
}

function parentPath(path: string) {
  const separator = path.lastIndexOf("/")
  return separator === -1 ? "" : path.slice(0, separator)
}

function uniqueSearchHits(hits: WorkspaceSearchHit[], seen: Set<string>) {
  return hits.filter((hit) => {
    const key = `${hit.path}:${hit.line}:${hit.column}:${hit.text}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function createReadonlyFs<Name extends WorkspaceLookupName>(
  name: Name,
  workspace: Workspace,
  partition?: string,
): ReadonlyWorkspaceFs<Name> {
  const assets = partition === undefined ? useOptionalWorkspaceAssets(name) : undefined
  let readonlyFs: ReadonlyWorkspaceFs<Name>
  readonlyFs = attachWorkspaceSourceRequestExecution({
    readFile: async (path, options) => {
      const normalized = normalizePath(path)
      try {
        return await workspace.readFile(normalized, options as never)
      }
      catch (error) {
        if (assets && isMissingWorkspaceRead(error)) {
          return await assets.readFile(normalized as WorkspaceAssetPath<Name>, options as never)
        }
        throw error
      }
    },
    stat: async (path) => {
      const normalized = normalizePath(path)
      try {
        return await workspace.stat(normalized)
      }
      catch (error) {
        if (assets && isMissingWorkspaceRead(error)) {
          return await assets.stat(normalized as WorkspaceAssetPath<Name>)
        }
        throw error
      }
    },
    exists: async (path) => {
      const normalized = normalizePath(path)
      return await ignoreMissingWorkspace(() => workspace.exists(normalized))
        || (assets ? await assets.exists(normalized as WorkspaceAssetPath<Name>) : false)
    },
    list: async (path, options) => {
      const normalized = path ? normalizeListPath(path) : ""
      const workspaceEntries = await ignoreMissingWorkspace(() => workspace.list(normalized, options)) ?? []
      if (!assets || isGeneratedSourceDescriptorPath(normalized)) return workspaceEntries
      const assetEntries = await assets.list(normalized as WorkspaceAssetPath<Name>, options)
      return await mergeAssetListings(workspace, assetEntries, workspaceEntries)
    },
    glob: async (pattern, options) => {
      const normalized = normalizePattern(pattern as string | string[])
      const cwd = options?.cwd === "." ? "" : normalizeListPath(options?.cwd)
      const workspaceEntries = await ignoreMissingWorkspace(() => workspace.glob(normalized, options)) ?? []
      if (!assets || isGeneratedSourceDescriptorPath(cwd)) return workspaceEntries
      const assetEntries = await assets.glob(normalized as WorkspaceAssetPath<Name>, options)
      return await mergeAssetListings(workspace, assetEntries, workspaceEntries, true)
    },
    search: async (query) => {
      const normalized = {
        ...query,
        cwd: query.cwd ? normalizeListPath(query.cwd) : query.cwd,
        paths: query.paths?.map(path => normalizeListPath(path)),
      }
      const limit = normalized.limit ?? 100
      if (limit <= 0) return []
      const seen = new Set<string>()
      const assetHits = assets ? uniqueSearchHits(await assets.search(normalized), seen) : []
      if (assetHits.length >= limit) return assetHits.slice(0, limit)
      const workspaceHits = await ignoreMissingWorkspace(() => workspace.search(normalized)) ?? []
      return assetHits.concat(uniqueSearchHits(workspaceHits, seen)).slice(0, limit)
    },
    materializeSources: async options => await workspace.materializeSources?.(options) ?? {
      bytes: 0,
      directories: 0,
      durationMs: 0,
      files: 0,
      path: options?.path || "",
      sources: [],
    },
    startSession: async (options?: WorkspaceSessionOptions) => {
      if (!assets || !options?.host) return await workspace.startSession(options)
      const overlay = Object.assign(Object.create(workspace) as Workspace, {
        exists: readonlyFs.exists,
        glob: readonlyFs.glob,
        list: readonlyFs.list,
        readFile: readonlyFs.readFile,
        search: readonlyFs.search,
        stat: readonlyFs.stat,
      })
      return await createHostedWorkspaceSession(overlay, { ...options, host: options.host })
    },
  }, getWorkspaceSourceRequestExecution(workspace))
  attachWorkspaceMetadataTarget(readonlyFs, async () => {
    const metadata = await ignoreMissingWorkspace(async () => await resolveWorkspaceMetadataTarget(workspace))
    if (!metadata && !assets) return
    const target = {
      workspaceName: metadata?.workspaceName,
      getMeta: metadata?.getMeta?.bind(metadata),
      list: async (path: string, options?: ListOptions) => {
        // SAFETY: The read-only facade's path belongs to this named Workspace's asset path contract.
        const assetPath = path as WorkspaceAssetPath<Name>
        return mergeEntries(
          assets ? await assets.list(assetPath, options) : [],
          await metadata?.list?.(path, options) ?? [],
        )
      },
    }
    if (metadata) forwardWorkspaceStoreTarget(metadata, target)
    return target
  })
  return readonlyFs
}

export function createWorkspaceFileRuntime<Name extends WorkspaceLookupName>(name: Name, options?: UseWorkspaceOptions) {
  if (options?.mode === "write") {
    const workspace = createLazyWorkspace(name, options.definition, { partition: options.partition })
    const facade: WritableWorkspaceFiles<Name> = {
      capabilities: async () => await workspace.capabilities!(),
      get storeCapabilities() {
        return workspace.storeCapabilities
      },
      diff: async options => await workspace.diff(options),
      fs: createWritableFs(name, workspace),
      history: {
        ...workspace.history,
        deleteRef: async options => await deleteWorkspaceHistoryRef(workspace, options),
        checkpoint: async options => await workspace.snapshot({ name: options?.message, ...(options?.author ? { author: options.author } : {}) }),
        rebase: async options => await workspace.rebase(options),
      },
      getMeta: async key => await workspace.getMeta?.(key),
      materializeSources: async options => await materializeWorkspaceSources(workspace, options),
      setMeta: async (key, value, capability?: typeof workspaceInternalMetadataCapability) => await workspace.setMeta?.(key, value, capability),
      snapshot: async options => await workspace.snapshot(options),
      startSession: async options => await workspace.startSession(options),
      sync: async options => await workspace.sync(options),
      listPartitions: async options => await workspace.listPartitions(options),
      deletePartition: async partition => await workspace.deletePartition(partition),
    }
    forwardWorkspaceMetadataTarget(workspace, facade)
    forwardWorkspaceStoreTarget(workspace, facade)
    return { mode: "write" as const, workspace, facade }
  }

  const workspace = createLazyWorkspace(name, options?.definition, { reuseStartupSnapshots: options?.refresh === false, partition: options?.partition })
  const fs = createReadonlyFs(name, workspace, options?.partition)
  const facade = {
    fs,
    history: {
      head: (options?: import("./types.ts").WorkspaceHistoryRefOptions) => requireWorkspaceHistory(workspace).head(options),
      list: (options?: import("./types.ts").WorkspaceHistoryListOptions) => requireWorkspaceHistory(workspace).list(options),
      refs: () => requireWorkspaceHistory(workspace).refs(),
      open: (id: string) => requireWorkspaceHistory(workspace).open(id),
      usage: () => requireWorkspaceHistory(workspace).usage(),
      diff: (options: import("./types.ts").WorkspaceHistoryDiffOptions) => requireWorkspaceHistory(workspace).diff(options),
    },
    getMeta: async (key: string) => await workspace.getMeta?.(key),
  }
  forwardWorkspaceMetadataTarget(fs, facade)
  forwardWorkspaceStoreTarget(workspace, facade)
  return { mode: "read" as const, workspace, facade }
}

export function openWorkspaceFiles<Name extends WorkspaceLookupName>(name: Name): ReadonlyWorkspaceFiles<Name>
export function openWorkspaceFiles<Name extends WorkspaceLookupName>(name: Name, options: UseWorkspaceOptions & { mode?: "read" }): ReadonlyWorkspaceFiles<Name>
export function openWorkspaceFiles<Name extends WorkspaceLookupName>(name: Name, options: UseWorkspaceOptions & { mode: "write" }): WritableWorkspaceFiles<Name>
export function openWorkspaceFiles<Name extends WorkspaceLookupName>(name: Name, options?: UseWorkspaceOptions): ReadonlyWorkspaceFiles<Name> | WritableWorkspaceFiles<Name> {
  return createWorkspaceFileRuntime(name, options).facade
}
