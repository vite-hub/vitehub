import type { AsyncLocalStorage } from "node:async_hooks"

import { isWorkspaceConflict, workspaceError, workspaceSourceReadOnlyError } from "../core/errors.ts"
import { defaultWorkspaceHistoryRef, historyConflict, normalizeHistoryRef, rejectHistoryHead } from "../core/history.ts"
import { assertPublicFileMetadata } from "../core/file-metadata.ts"
import { createWorkspaceGlobMatcher } from "../core/glob.ts"
import { contentToBytes, decodeFile, createWorkspaceExclusionMatcher, normalizeWorkspacePath, sha256 } from "../core/path.ts"
import { createWorkspaceWritePolicy } from "../core/rules.ts"
import { searchText } from "../core/search.ts"
import { appendCondition, type AppendWriteOptions } from "../fs-ops.ts"
import { createSourceContext, normalizeWorkspaceSources, sourceMountContainsPath, sourceMountIntersectsPath, workspaceSourceRequestDescriptorPath } from "./config.ts"
import { readWorkspaceFileOwner } from "./file-ownership.ts"
import { prepareWorkspaceSource } from "./preparation.ts"
import {
  hasCurrentSourceSnapshot,
  hasFreshSourceSnapshot,
  materializesCompleteSource,
  materializeWorkspaceSources,
  readCurrentSourceSnapshot,
  readSourceSnapshotPaths,
  reconcileRemovedStartupSources,
  readResolvedSourceFile,
  searchMaterializedStore,
  statVirtualSourcePath,
} from "./materialization.ts"
import { resolveWorkspacePath } from "./resolver.ts"
import { readSourceItemContent } from "./source-items.ts"
import type { SourceSnapshotScope } from "./snapshot-scope.ts"
import { readWorkspaceSourceSyncState, sourceSyncMetaKey } from "./sync-state.ts"
import { withWorkspaceStoreMutation } from "../storage/mutation.ts"
import { createMemoryWorkspaceStore } from "../storage/memory.ts"
import { prepareWorkspaceReplacement, replaceStorePath, type ReplaceWorkspacePath } from "../storage/replacement.ts"

import type {
  GlobOptions,
  ListOptions,
  MkdirOptions,
  ReadFileOptions,
  ReadFileResult,
  RmOptions,
  WorkspaceContent,
  WorkspaceDefinition,
  WorkspaceEntry,
  WorkspaceFile,
  WorkspaceSearchHit,
  WorkspaceSearchQuery,
  WorkspaceMaterializeSourcesProgressEvent,
  WorkspaceMaterializeSourcesResult,
  WorkspaceSourceMaterializationStatus,
  WorkspaceRebaseOptions,
  WorkspaceStat,
  WorkspaceStore,
  WorkspaceStoreHistory,
  WriteFileOptions,
} from "../core/types.ts"

/**
 * Proof that one Source view checked one normalized Workspace path for writes.
 * Only `assertWritable` creates a grant. A grant is request-scoped. Do not persist it.
 */
class WorkspaceSourceWriteGrant {
  readonly #path: string

  constructor(path: string) {
    this.#path = path
    Object.freeze(this)
  }

  get path(): string {
    return this.#path
  }
}

export type { WorkspaceSourceWriteGrant }

export interface WorkspaceSourceView {
  replacePath: ReplaceWorkspacePath
  requireHistoryGrants(history: WorkspaceStoreHistory, apply?: WorkspaceStoreHistory["commit"]): (grants: readonly WorkspaceSourceWriteGrant[], options: Parameters<WorkspaceStoreHistory["commit"]>[0]) => ReturnType<WorkspaceStoreHistory["commit"]>
  readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: string, options?: TOptions): Promise<ReadFileResult<TOptions>>
  writeFile(path: string, content: WorkspaceContent, options?: WriteFileOptions): Promise<string>
  /** Rejects Source-backed paths. Returns a write grant bound to the normalized path. */
  assertWritable(path: string): Promise<WorkspaceSourceWriteGrant>
  /** Internal check for callers already holding the Store mutation queue. */
  assertWritableCurrentPath(path: string): Promise<void>
  /**
   * Wraps a write so that it runs only with a grant from this view for its exact path.
   * The wrapped write receives the normalized path from the grant.
   */
  requireWriteGrant<Args extends unknown[], Result>(write: (path: string, ...args: Args) => Promise<Result>): (grant: WorkspaceSourceWriteGrant, path: string, ...args: Args) => Promise<Result>
  /**
   * Wraps a history rebase. Each `takeRemote` path replaces local content, so it needs a grant from this view.
   * Pass the grants in the order of `takeRemote`. The wrapped rebase receives the normalized paths from the grants.
   */
  requireRebaseGrants(rebase: (options?: WorkspaceRebaseOptions) => Promise<void>): (grants: readonly WorkspaceSourceWriteGrant[], options?: WorkspaceRebaseOptions) => Promise<void>
  list(path?: string, options?: ListOptions): Promise<WorkspaceEntry[]>
  glob(pattern: string | string[], options?: GlobOptions): Promise<WorkspaceEntry[]>
  search(query: WorkspaceSearchQuery): Promise<WorkspaceSearchHit[]>
  stat(path: string): Promise<WorkspaceStat>
  exists(path: string): Promise<boolean>
  materializeSources(options?: import("../core/types.ts").WorkspaceMaterializeSourcesOptions): Promise<import("../core/types.ts").WorkspaceMaterializeSourcesResult>
  mkdir(path: string, options?: MkdirOptions): Promise<void>
  rm(path: string, options?: RmOptions): Promise<void>
}

interface PendingMaterialization {
  fullSource: boolean
  promise: Promise<WorkspaceMaterializeSourcesResult>
  tail: Promise<void>
}

interface MaterializationState {
  completedSources: Set<string>
  generationBySource: Map<string, number>
  materializedSources: Set<string>
  pendingBySource: Map<string, PendingMaterialization>
}

interface MaterializationProgressScope {
  materialize(sourceKey: string): Promise<WorkspaceSourceMaterializationStatus | undefined>
  state: MaterializationState
  selected: ReadonlySet<string>
  events: ReadonlyMap<string, WorkspaceMaterializeSourcesProgressEvent>
  active: boolean
  preview?: WorkspaceStore
}

function createMaterializationPreview(base: WorkspaceStore): WorkspaceStore {
  const memory = createMemoryWorkspaceStore()
  const removed = new Set<string>()
  const metadataKeys = new Set<string>()
  const isRemoved = (path: string) => [...removed].some(parent => path === parent || path.startsWith(`${parent}/`))
  function merge(baseEntries: WorkspaceEntry[], previewEntries: WorkspaceEntry[]) {
    const entries = new Map(baseEntries.filter(entry => !isRemoved(entry.path)).map(entry => [entry.path, entry]))
    for (const entry of previewEntries) entries.set(entry.path, entry)
    return [...entries.values()].sort((left, right) => left.path.localeCompare(right.path))
  }

  return {
    async readFile(path) {
      return await memory.readFile(path) ?? (isRemoved(path) ? undefined : await base.readFile(path))
    },
    writeFile: memory.writeFile.bind(memory),
    async list(path, options) {
      return merge(await base.list(path, options), await memory.list(path, options))
    },
    async glob(pattern, options) {
      return merge(await base.glob(pattern, options), await memory.glob(pattern, options))
    },
    async stat(path) {
      return await memory.stat(path) ?? (isRemoved(path) ? undefined : await base.stat(path))
    },
    mkdir: memory.mkdir.bind(memory),
    async rm(path, options) {
      await memory.rm(path, options)
      removed.add(path)
    },
    snapshot: memory.snapshot.bind(memory),
    diff: memory.diff.bind(memory),
    async getMeta(key) {
      return await (metadataKeys.has(key) ? memory.getMeta?.(key) : base.getMeta?.(key))
    },
    async setMeta(key, value, capability) {
      await memory.setMeta?.(key, value, capability)
      metadataKeys.add(key)
    },
  }
}

const materializationByStore = new WeakMap<WorkspaceStore, WeakMap<WorkspaceDefinition, MaterializationState>>()
let materializationProgressScopes: AsyncLocalStorage<MaterializationProgressScope> | undefined

function materializationProgressStorage() {
  if (materializationProgressScopes) return materializationProgressScopes
  const Storage = globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncLocalStorage
  if (!Storage) return
  materializationProgressScopes = new Storage<MaterializationProgressScope>()
  return materializationProgressScopes
}

export async function invalidateWorkspaceSourceMaterialization(definition: WorkspaceDefinition, store: WorkspaceStore, sourceKeys: Iterable<string>): Promise<void> {
  const state = materializationByStore.get(store)?.get(definition)
  if (!state) return
  const pending = new Set<Promise<void>>()
  for (const sourceKey of sourceKeys) {
    state.completedSources.delete(sourceKey)
    state.materializedSources.delete(sourceKey)
    state.generationBySource.set(sourceKey, (state.generationBySource.get(sourceKey) ?? 0) + 1)
    const operation = state.pendingBySource.get(sourceKey)
    if (operation) pending.add(operation.tail)
  }
  await Promise.all(pending)
}

async function waitForMaterialization<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await pending
  if (signal.aborted) {
    pending.catch(() => {})
    throw signal.reason
  }
  let removeAbortListener = () => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener("abort", onAbort, { once: true })
    removeAbortListener = () => signal.removeEventListener("abort", onAbort)
    if (signal.aborted) onAbort()
  })
  try {
    return await Promise.race([pending, aborted])
  }
  finally {
    removeAbortListener()
  }
}

export function createWorkspaceSourceView(definition: WorkspaceDefinition, store: WorkspaceStore, options: { reuseStartupSnapshots?: boolean, partition?: string } = {}): WorkspaceSourceView {
  const sourceContext = createSourceContext(definition, undefined, store)
  const allSources = normalizeWorkspaceSources(definition.sources)
  const mountSources = allSources.filter(source => source.materialize === "lazy" || source.materialize === "startup")
  const sources = mountSources.filter(source => !source.requestOnly)
  const syncSources = allSources.filter(source => source.sync)
  const descriptorSources = allSources.filter(source => source.requestDescriptor)
  const writePolicy = createWorkspaceWritePolicy(definition, options.partition)
  const prepareBySource = new Map<string, Promise<void>>()
  const priorPathsBySource = new Map<string, Promise<string[]>>()
  let removedSourceReconciliation: Promise<void> | undefined
  const sourceContexts = new Map<string, ReturnType<typeof createSourceContext>>()
  let materializationByDefinition = materializationByStore.get(store)
  if (!materializationByDefinition) {
    materializationByDefinition = new WeakMap()
    materializationByStore.set(store, materializationByDefinition)
  }
  const materializationState = materializationByDefinition.get(definition) ?? {
    completedSources: new Set<string>(),
    generationBySource: new Map<string, number>(),
    materializedSources: new Set<string>(),
    pendingBySource: new Map<string, PendingMaterialization>(),
  }
  if (!materializationByDefinition.has(definition)) materializationByDefinition.set(definition, materializationState)
  const { completedSources, generationBySource, materializedSources, pendingBySource } = materializationState
  const reusedStartupSources = new Set<string>()
  const uncachedMaterializedSources = new Set<string>()

  function activeProgressScope() {
    const scope = materializationProgressStorage()?.getStore()
    if (scope?.active && scope.state === materializationState) return scope
  }

  function readStore() {
    return activeProgressScope()?.preview ?? store
  }

  function getSourceContext(source: { key: string, mountPath: string }) {
    let context = sourceContexts.get(source.key)
    if (!context) {
      context = createSourceContext(definition, source, store)
      sourceContexts.set(source.key, context)
    }
    return context
  }

  function descriptorSourceForPath(path: string) {
    return descriptorSources.find(source => workspaceSourceRequestDescriptorPath(source.key) === path)
  }

  function descriptorPathEntries(path = "", options: ListOptions = {}): WorkspaceEntry[] {
    if (!descriptorSources.length) return []
    const normalized = normalizeWorkspacePath(path)
    const descriptors = descriptorSources.map(source => workspaceSourceRequestDescriptorPath(source.key))
    if (!normalized) {
      return options.recursive
        ? [
            { path: ".vitehub", type: "directory" },
            { path: ".vitehub/sources", type: "directory" },
            ...descriptors.map(descriptor => ({ path: descriptor, type: "file" as const })),
          ]
        : [{ path: ".vitehub", type: "directory" }]
    }
    if (normalized === ".vitehub") {
      return options.recursive
        ? [
            { path: ".vitehub/sources", type: "directory" },
            ...descriptors.map(descriptor => ({ path: descriptor, type: "file" as const })),
          ]
        : [{ path: ".vitehub/sources", type: "directory" }]
    }
    if (normalized === ".vitehub/sources") {
      return descriptors.map(descriptor => ({ path: descriptor, type: "file" as const }))
    }
    if (descriptors.includes(normalized)) return [{ path: normalized, type: "file" }]
    return []
  }

  function descriptorStat(path: string): WorkspaceStat | undefined {
    if (descriptorSourceForPath(path)) return { path, type: "file" }
    if (descriptorSources.length && (path === ".vitehub" || path === ".vitehub/sources")) return { path, type: "directory" }
  }

  function isDescriptorPath(path: string): boolean {
    return descriptorSources.length > 0 && (path === ".vitehub" || path === ".vitehub/sources" || path.startsWith(".vitehub/sources/"))
  }

  function descriptorContent(source: (typeof descriptorSources)[number]) {
    return JSON.stringify({
      ...source.requestDescriptor,
      sourceKey: source.key,
    }, null, 2)
  }

  function isLiveSource(sourceKey: string) {
    const source = sources.find(item => item.key === sourceKey)
    return Boolean(source?.livePaths && source.materialize !== "startup")
  }

  function usesLiveProvider(source: (typeof sources)[number]) {
    return Boolean(source.livePaths && source.materialize !== "startup")
  }

  async function getLazySourcesForPath(path: string) {
    if (!removedSourceReconciliation && sources.some(source => !source.mountPath && source.materialize === "startup" && source.source.name === "file" && source.probeKeys?.length)) {
      removedSourceReconciliation = reconcileRemovedStartupSources(definition.name, store, allSources.filter(source => source.materialize === "startup")).catch(error => {
        removedSourceReconciliation = undefined
        throw error
      })
    }
    await removedSourceReconciliation
    const normalized = normalizeWorkspacePath(path)
    const intersects = (filePath: string) => !normalized || normalized === filePath || filePath.startsWith(`${normalized}/`)
    const matched = []
    for (const source of sources) {
      if (source.mountPath || source.materialize !== "startup" || source.source.name !== "file" || !source.probeKeys?.length) {
        if (sourceMountIntersectsPath(source, normalized)) matched.push(source)
        continue
      }
      if (source.probeKeys.some(key => intersects(normalizeWorkspacePath(key)))) {
        matched.push(source)
        continue
      }
      let priorPaths = priorPathsBySource.get(source.key)
      if (!priorPaths) {
        priorPaths = readSourceSnapshotPaths(store, definition.name, source.key).catch(error => {
          priorPathsBySource.delete(source.key)
          throw error
        })
        priorPathsBySource.set(source.key, priorPaths)
      }
      if ((await priorPaths).some(intersects)) matched.push(source)
    }
    return matched
  }

  async function ensurePrepared(sourceKey: string, path?: SourceSnapshotScope) {
    const source = sources.find(item => item.key === sourceKey)
    if (!source) return
    if (source.materialize === "startup" && completedSources.has(sourceKey)) {
      if (await hasCurrentSourceSnapshot(store, definition.name, source, options.reuseStartupSnapshots, options.reuseStartupSnapshots ? sources : undefined, path)) return !!options.reuseStartupSnapshots
      completedSources.delete(sourceKey)
    }
    if (source.materialize === "startup" && options.reuseStartupSnapshots && await hasCurrentSourceSnapshot(store, definition.name, source, true, sources, path)) {
      reusedStartupSources.add(sourceKey)
      return true
    }
    let pending = prepareBySource.get(sourceKey)
    if (!pending) {
      pending = prepareWorkspaceSource(source.source, getSourceContext(source)).then(() => undefined, (error) => {
        prepareBySource.delete(sourceKey)
        throw error
      })
      prepareBySource.set(sourceKey, pending)
    }
    return await pending
  }

  async function ensurePreparedSources(items = sources) {
    await Promise.all(items.map(async source => await ensurePrepared(source.key)))
  }

  async function materializeSerialized(options: import("../core/types.ts").WorkspaceMaterializeSourcesOptions = {}) {
    const requestedPath = normalizeWorkspacePath(options.path || "")
    const selectedSources = allSources
      .filter(source => source.materialize === "lazy" || source.materialize === "startup" || source.materialize === "build" && Boolean(requestedPath))
      .filter(source => (options.sources === undefined || options.sources.includes(source.key)) && sourceMountIntersectsPath(source, requestedPath))
    const predecessors = selectedSources.flatMap((source) => {
      const pending = pendingBySource.get(source.key)
      return pending ? [pending.tail] : []
    })
    const previous = waitForMaterialization(Promise.all(predecessors), options.signal)
    const current = (async () => {
      await previous
      const generations = new Map(selectedSources.map((source) => {
        const generation = (generationBySource.get(source.key) ?? 0) + 1
        generationBySource.set(source.key, generation)
        return [source.key, generation] as const
      }))
      const mutations = new Set<Promise<unknown>>()
      const isCurrent = () => selectedSources.every(source => generationBySource.get(source.key) === generations.get(source.key))
      async function trackMutation<T>(operation: () => Promise<T>) {
        if (!isCurrent()) throw options.signal?.reason ?? workspaceError("[vitehub] Workspace source materialization was superseded.")
        const mutation = operation()
        mutations.add(mutation)
        try {
          return await mutation
        }
        finally {
          mutations.delete(mutation)
        }
      }
      for (const source of selectedSources) {
        if (!materializesCompleteSource(source, options)) continue
        materializedSources.delete(source.key)
        if (source.materialize === "startup") {
          completedSources.delete(source.key)
          reusedStartupSources.delete(source.key)
        }
      }
      const control = {
        isCurrent,
        async mutate<T>(mutation: () => Promise<T>) {
          options.signal?.throwIfAborted()
          return await trackMutation(mutation)
        },
        async checkpoint<T>(mutation: () => Promise<T>) {
          return await trackMutation(mutation)
        },
      }
      const onProgress = options.onProgress
      const progressStorage = onProgress ? materializationProgressStorage() : undefined
      const events = new Map<string, WorkspaceMaterializeSourcesProgressEvent>()
      const selectedKeys = new Set(selectedSources.map(source => source.key))
      const operationOptions = onProgress && progressStorage
        ? {
            ...options,
            async onProgress(event: WorkspaceMaterializeSourcesProgressEvent) {
              events.set(event.source, event)
              const nestedBySource = new Map<string, Promise<WorkspaceMaterializeSourcesResult>>()
              const progressScope: MaterializationProgressScope = {
                active: true,
                state: materializationState,
                selected: selectedKeys,
                events,
                async materialize(sourceKey) {
                  const preview = progressScope.preview ??= createMaterializationPreview(store)
                  let nested = nestedBySource.get(sourceKey)
                  if (!nested) {
                    nested = materializeWorkspaceSources(definition, preview, { signal: options.signal, sources: [sourceKey] })
                    nestedBySource.set(sourceKey, nested)
                  }
                  try {
                    const snapshot = (await nested).sources.find(entry => entry.source === sourceKey)
                    if (snapshot?.status !== "ready") nestedBySource.delete(sourceKey)
                    return snapshot
                  }
                  catch (error) {
                    nestedBySource.delete(sourceKey)
                    throw error
                  }
                },
              }
              try {
                await progressStorage.run(progressScope, async () => await onProgress(event))
              }
              finally {
                progressScope.active = false
              }
            },
          }
        : options
      let result: WorkspaceMaterializeSourcesResult
      try {
        result = await waitForMaterialization(materializeWorkspaceSources(definition, store, operationOptions, control), options.signal)
      }
      catch (error) {
        if (options.signal?.aborted && mutations.size) await Promise.allSettled(mutations)
        throw error
      }
      for (const sourceResult of result.sources) {
        const source = sources.find(item => item.key === sourceResult.source)
        if (sourceResult.status === "ready" && source && materializesCompleteSource(source, options)) {
          materializedSources.add(source.key)
          if (source.materialize === "lazy" && source.cache === false) {
            uncachedMaterializedSources.add(source.key)
          }
          if (source.materialize === "startup") {
            completedSources.add(source.key)
          }
        }
      }
      return result
    })()
    const tail = current.then(
      () => undefined,
      async () => { await Promise.allSettled(predecessors) },
    )
    const entries = new Map(selectedSources.map(source => [source.key, {
      fullSource: materializesCompleteSource(source, options),
      promise: current,
      tail,
    }]))
    for (const [sourceKey, entry] of entries) pendingBySource.set(sourceKey, entry)
    void tail.then(() => {
      for (const [sourceKey, entry] of entries) {
        if (pendingBySource.get(sourceKey) === entry) pendingBySource.delete(sourceKey)
      }
    })
    return await current
  }

  function checkStartupRevision(snapshot: WorkspaceMaterializeSourcesProgressEvent | WorkspaceSourceMaterializationStatus | undefined) {
    if ((snapshot?.status === "error" || snapshot?.status === "failed") && snapshot.revision?.immutable) {
      throw workspaceError(`[vitehub] Failed to load ${snapshot.source} at revision ${snapshot.revision.id}: ${snapshot.error}`)
    }
  }

  async function ensureMaterialized(sourceKey: string, verifyRootOwnership = true, path?: SourceSnapshotScope): Promise<boolean> {
    const source = sources.find(item => item.key === sourceKey)
    if (!source) return true
    const verifyOwnership = options.reuseStartupSnapshots ? true
      : verifyRootOwnership || source.mountPath || !sources.some(item => !item.mountPath && item.materialize === "lazy") ? "workspace" : false
    const isUncachedLazySource = source.materialize === "lazy" && source.cache === false
    const pending = pendingBySource.get(sourceKey)
    const progress = activeProgressScope()
    if (progress && (progress.selected.has(sourceKey) || pending)) {
      const snapshot = progress.events.get(sourceKey) ?? await progress.materialize(sourceKey)
      if (source.materialize === "startup") checkStartupRevision(snapshot)
      return false
    }
    if (pending?.fullSource) {
      try {
        await pending.promise
      }
      catch {
        // A lazy consumer owns its fallback independently from a preparation
      }
      if (materializedSources.has(sourceKey) || completedSources.has(sourceKey)) {
        if (isUncachedLazySource) uncachedMaterializedSources.add(sourceKey)
        return false
      }
    }
    if (isUncachedLazySource ? uncachedMaterializedSources.has(sourceKey) : materializedSources.has(sourceKey)) {
      const maxAge = source.cache && source.cache.maxAge
      if (source.materialize === "startup"
        ? await hasCurrentSourceSnapshot(store, definition.name, source, verifyOwnership, options.reuseStartupSnapshots ? sources : undefined, path)
        : !Number.isFinite(maxAge) || await hasFreshSourceSnapshot(store, definition.name, source)) return true
      materializedSources.delete(sourceKey)
    }
    if (completedSources.has(sourceKey) || reusedStartupSources.has(sourceKey)) {
      if (await hasCurrentSourceSnapshot(store, definition.name, source, verifyOwnership, options.reuseStartupSnapshots ? sources : undefined, path)) return true
      completedSources.delete(sourceKey)
      reusedStartupSources.delete(sourceKey)
    }
    const recovery = pendingBySource.get(sourceKey)
    if (recovery && recovery !== pending) return await ensureMaterialized(sourceKey, verifyRootOwnership, path)
    const result = await materializeSerialized({ sources: [sourceKey] })
    if (source.materialize === "startup") checkStartupRevision(result.sources.find(entry => entry.source === sourceKey))
    return false
  }

  async function ensureMaterializedSources(items = sources) {
    await Promise.all(items.map(async source => await ensureMaterialized(source.key)))
  }

  async function listSourceAware(path = "", options: ListOptions = {}) {
    const normalized = normalizeWorkspacePath(path)
    const isExcluded = createWorkspaceExclusionMatcher(options.exclude)
    let listing: Promise<WorkspaceEntry[]> | undefined
    const scope = { directory: normalized, recursive: options.recursive, listing: readStore() === store && !options.exclude?.length ? () => listing ??= store.list(path, options) : undefined }
    if (!isDescriptorPath(normalized)) {
      for (const source of await getLazySourcesForPath(normalized)) {
        if (source.materialize !== "startup" || isExcluded(source.mountPath)) continue
        if (!await ensurePrepared(source.key, scope)) listing = undefined
        else if (usesLiveProvider(source) || !pendingBySource.has(source.key)) continue
        if (!usesLiveProvider(source) && !await ensureMaterialized(source.key, true, scope)) listing = undefined
      }
    }
    const storeEntries = isDescriptorPath(normalized) ? [] : await (listing ?? readStore().list(path, options))
    const result = new Map<string, WorkspaceEntry>(storeEntries.map(entry => [entry.path, entry]))
    for (const entry of descriptorPathEntries(path, options)) {
      if (!isExcluded(entry.path)) result.set(entry.path, entry)
    }
    if (isDescriptorPath(normalized)) return [...result.values()].sort((left, right) => left.path.localeCompare(right.path))
    for (const source of await getLazySourcesForPath(path)) {
      if (isExcluded(source.mountPath)) continue
      if (source.materialize !== "startup") await ensurePrepared(source.key)
      if (usesLiveProvider(source)) {
        await pruneLiveSourceStoreEntries(result, source)
        continue
      }
      if (!normalized && options.recursive && source.materialize !== "startup" && !await hasCurrentSourceSnapshot(store, definition.name, source)) {
        if ([...result.keys()].some(key => sourceMountContainsPath(source, key))) {
          const allowed = await currentSourceTreePaths(source, getSourceContext(source))
          for (const key of result.keys()) {
            if (sourceMountContainsPath(source, key) && !allowed.has(key)) result.delete(key)
          }
          result.set(source.mountPath, { path: source.mountPath, type: "directory" })
          continue
        }
        for (const key of result.keys()) {
          if (sourceMountContainsPath(source, key)) result.delete(key)
        }
        result.set(source.mountPath, { path: source.mountPath, type: "directory" })
        continue
      }
      if (source.materialize === "startup") continue
      if (sourceMountContainsPath(source, path) || !source.mountPath && normalized) {
        await ensureMaterialized(source.key)
        for (const entry of await readStore().list(path, options)) result.set(entry.path, entry)
      }
      else if (!normalized && !result.has(source.mountPath)) {
        result.set(source.mountPath, { path: source.mountPath, type: "directory" })
      }
    }

    addLiveSourceEntries(result, path, options, sources, isExcluded)

    return [...result.values()].sort((left, right) => left.path.localeCompare(right.path))
  }

  async function searchWorkspace(query: WorkspaceSearchQuery): Promise<WorkspaceSearchHit[]> {
    const limit = query.limit ?? 100
    const seenHits = new Set<string>()
    const requested = query.paths?.length ? query.paths : [query.cwd || ""]
    const resolved = requested.map(path => resolveWorkspacePath(definition, normalizeWorkspacePath(path)))
    const paths = resolved.map(entry => entry.workspacePath)
    const includesRoot = paths.includes("")
    const inScope = (path: string) => includesRoot || paths.some(mountPath => sourceMountContainsPath({ mountPath }, path))
    const storePaths = resolved.filter(entry => entry.type === "store").map(entry => entry.workspacePath)
    const selected = sources.map(source => ({
      source,
      paths: usesLiveProvider(source)
        ? Object.keys(source.livePaths!).filter(inScope)
        : inScope(source.mountPath) ? [source.mountPath] : paths.filter(path => sourceMountIntersectsPath(source, path)),
    })).filter(entry => entry.paths.length)

    for (const { source } of selected) {
      if (source.materialize !== "startup") continue
      await ensurePrepared(source.key)
      await ensureMaterialized(source.key)
    }
    if (limit <= 0) return []

    const expiringSources = sources.filter(source => source.materialize === "lazy" && source.cache
      && Number.isFinite(source.cache.maxAge) && !usesLiveProvider(source))
    const checkedSources = new Set<string>()
    async function refreshMatchingFile(file: WorkspaceFile) {
      const { source: inlineSource, workspaceSourceOwner } = file.metadata ?? {}
      if (workspaceSourceOwner !== undefined && workspaceSourceOwner !== definition.name) return false
      const candidates = expiringSources.filter(source => !checkedSources.has(source.key)
        && (!source.mountPath || sourceMountContainsPath(source, file.path))
        && (inlineSource === undefined || inlineSource === source.key))
      if (!candidates.length) return false
      let sourceKey = inlineSource
      if (workspaceSourceOwner === undefined || typeof sourceKey !== "string") {
        const owner = await readWorkspaceFileOwner(readStore(), file.path)
        if (owner?.workspace !== definition.name || !owner.digest || await sha256(file.content) !== owner.digest) return false
        sourceKey = owner.source
      }
      if (typeof sourceKey !== "string" || !candidates.some(source => source.key === sourceKey)) return false
      checkedSources.add(sourceKey)
      return !await ensureMaterialized(sourceKey)
    }

    async function searchStore(storeQuery: WorkspaceSearchQuery) {
      while (true) {
        const scanHits = expiringSources.length ? new Set(seenHits) : seenHits
        const hits = await searchMaterializedStore(readStore(), storeQuery, scanHits, expiringSources.length ? refreshMatchingFile : undefined)
        if (!hits) continue
        if (scanHits !== seenHits) for (const hit of scanHits) seenHits.add(hit)
        return hits
      }
    }

    const results: WorkspaceSearchHit[] = includesRoot || storePaths.length
      ? await searchStore({
          ...query,
          paths: includesRoot ? undefined : storePaths,
          limit,
        })
      : []
    if (results.length >= limit) return results

    for (const source of descriptorSources) {
      const entryPath = workspaceSourceRequestDescriptorPath(source.key)
      if (!inScope(entryPath)) continue
      results.push(...searchText(entryPath, descriptorContent(source), { ...query, limit: limit - results.length }, seenHits))
      if (results.length >= limit) return results.slice(0, limit)
    }

    for (const { source, paths: sourcePaths } of selected) {
      if (usesLiveProvider(source)) {
        await ensurePrepared(source.key)
        for (const path of sourcePaths) {
          const sourcePath = source.livePaths![path]
          if (typeof sourcePath !== "string") continue
          const item = await source.source.getItem(sourcePath, getSourceContext(source))
          const content = await readSourceItemContent(item)
          const text = typeof content === "string" ? content : new TextDecoder().decode(content)
          results.push(...searchText(path, text, { ...query, limit: limit - results.length }, seenHits))
          if (results.length >= limit) break
        }
        if (results.length >= limit) break
        continue
      }
      if (!checkedSources.has(source.key)) {
        checkedSources.add(source.key)
        await ensureMaterialized(source.key)
      }
      results.push(...await searchStore({
        ...query,
        paths: includesRoot ? undefined : sourcePaths,
        limit: limit - results.length,
      }))
      if (results.length >= limit) break
    }

    return results.slice(0, limit)
  }

  async function previousStat(path: string) {
    return await store.stat(path)
  }

  async function materializeRootStartupSources(verifyRootOwnership = true) {
    for (const source of sources.filter(source => !source.mountPath && source.materialize === "startup")) {
      await ensurePrepared(source.key)
      await ensureMaterialized(source.key, verifyRootOwnership)
    }
  }

  async function readOwnedRootStartupFile(path: string, sourceKey?: string) {
    if (!sources.some(source => !source.mountPath && source.materialize === "startup")) return
    const sourceStore = readStore()
    const owner = await readWorkspaceFileOwner(sourceStore, path)
    if (owner?.workspace !== definition.name || !owner.digest) return
    if (sourceKey !== undefined && owner.source !== sourceKey) return
    const source = sources.find(source => !source.mountPath && source.materialize === "startup" && source.key === owner.source)
    if (!source) return
    if ((await sourceStore.stat(path))?.type !== "file") return
    const file = await sourceStore.readFile(path)
    if (!file) return
    if (typeof file.metadata?.source === "string" && (file.metadata.workspaceSourceOwner !== definition.name || file.metadata.source !== owner.source)) return
    const snapshot = await readCurrentSourceSnapshot(sourceStore, definition.name, source)
    if (snapshot?.status !== "ready" || !Object.hasOwn(snapshot.items || {}, path)) return
    if (await sha256(file.content) === owner.digest) return file
  }

  async function materializeRootSourceForPath(path: string, verifyRootOwnership = true) {
    for (const source of sources.filter(source => !source.mountPath)) {
      await ensurePrepared(source.key)
      await ensureMaterialized(source.key, verifyRootOwnership)
      if (source.materialize === "startup") {
        if (await readOwnedRootStartupFile(path, source.key)) return source
      }
      else {
        const file = await readStore().stat(path)
        if (file?.metadata?.source === source.key) return source
      }
    }
  }

  async function assertNoSourceClaims(path: string, workspacePath: string, claims: Set<string>) {
    if (!allSources.length) return
    const metadataOwner = (metadata: Record<string, unknown> | undefined) => allSources.find(source => source.key === metadata?.source)
    const current = await store.stat(workspacePath)
    const owner = current?.type === "file"
      ? metadataOwner(current.metadata !== undefined ? current.metadata : (await store.readFile(workspacePath))?.metadata)
      : undefined
    if (owner) throw workspaceSourceReadOnlyError(path, owner.key)
    if (claims.size > 1) throw workspaceSourceReadOnlyError(path)

    const matches = (item: string) => !workspacePath || item === workspacePath || item.startsWith(`${workspacePath}/`)
    for (const source of allSources) {
      if (claims.has(source.key)) continue
      const snapshot = await readCurrentSourceSnapshot(store, definition.name, source)
      if (Object.keys(snapshot?.items ?? {}).some(matches)) claims.add(source.key)
      else if (source.sync && store.getMeta) {
        const state = readWorkspaceSourceSyncState(await store.getMeta(sourceSyncMetaKey(source.key, definition.name)))
        if (Object.keys(state?.paths ?? {}).some(matches)) claims.add(source.key)
      }
      if (claims.size > 1) throw workspaceSourceReadOnlyError(path)
    }

    if (current?.type === "directory") {
      const fallbackPaths: string[] = []
      for (const entry of await store.list(workspacePath, { recursive: true })) {
        if (entry.type !== "file") continue
        if (entry.metadata !== undefined) {
          const childOwner = metadataOwner(entry.metadata)
          if (childOwner) claims.add(childOwner.key)
          if (claims.size > 1) break
        }
        else {
          fallbackPaths.push(entry.path)
        }
      }
      if (claims.size <= 1 && fallbackPaths.length) {
        let next = 0
        let firstFailure: { error: unknown } | undefined
        await Promise.all(Array.from({ length: Math.min(16, fallbackPaths.length) }, async () => {
          try {
            while (claims.size <= 1 && !firstFailure && next < fallbackPaths.length) {
              const childOwner = metadataOwner((await store.readFile(fallbackPaths[next++]!))?.metadata)
              if (childOwner) claims.add(childOwner.key)
            }
          }
          catch (error) {
            firstFailure ??= { error }
          }
        }))
        if (firstFailure) throw firstFailure.error
      }
    }
    if (claims.size) throw workspaceSourceReadOnlyError(path, claims.size === 1 ? [...claims][0] : undefined)
  }

  function assertWritableDescriptorPath(path: string, workspacePath: string) {
    if (isDescriptorPath(workspacePath)) throw workspaceSourceReadOnlyError(path, descriptorSourceForPath(workspacePath)?.key)
  }

  function sourceMountClaims(workspacePath: string, includeRequestOnly: boolean) {
    const claims = new Set((includeRequestOnly ? mountSources : sources)
      .filter(source => sourceMountContainsPath(source, workspacePath) || !source.requestOnly && typeof source.livePaths?.[workspacePath] === "string")
      .map(source => source.key))
    for (const source of syncSources) {
      if (source.mountPath && sourceMountContainsPath(source, workspacePath)) claims.add(source.key)
    }
    return claims
  }

  async function assertWritableCurrentPath(path: string) {
    assertWritableDescriptorPath(path, path)
    const { workspacePath } = resolveWorkspacePath(definition, path)
    await assertNoSourceClaims(path, workspacePath, sourceMountClaims(workspacePath, false))
  }

  async function assertWritablePath(path: string) {
    assertWritableDescriptorPath(path, normalizeWorkspacePath(path))
    const resolution = resolveWorkspacePath(definition, path)
    assertWritableDescriptorPath(path, resolution.workspacePath)
    const claims = sourceMountClaims(resolution.workspacePath, true)
    if (!claims.size) await materializeRootSourceForPath(resolution.workspacePath)
    await assertNoSourceClaims(path, resolution.workspacePath, claims)
    return resolution
  }

  const writeGrants = new WeakMap<WorkspaceSourceWriteGrant, string>()

  async function grantWritablePath(path: string) {
    const { workspacePath } = await assertWritablePath(path)
    const grant = new WorkspaceSourceWriteGrant(workspacePath)
    writeGrants.set(grant, workspacePath)
    return grant
  }

  async function grantPolicyPath(path: string) {
    return await grantWritablePath(path)
  }

  function requireWriteGrant<Args extends unknown[], Result>(write: (path: string, ...args: Args) => Promise<Result>) {
    return async (grant: WorkspaceSourceWriteGrant, path: string, ...args: Args): Promise<Result> => {
      const workspacePath = normalizeWorkspacePath(path)
      if (writeGrants.get(grant) !== workspacePath) {
        throw workspaceError(`[vitehub] Workspace write to ${path} requires a Source write grant for that path.`)
      }
      return await withWorkspaceStoreMutation(store, async () => {
        await assertWritableCurrentPath(workspacePath)
        return await write(workspacePath, ...args)
      })
    }
  }

  function requireRebaseGrants(rebase: (options?: WorkspaceRebaseOptions) => Promise<void>) {
    return async (grants: readonly WorkspaceSourceWriteGrant[], options?: WorkspaceRebaseOptions): Promise<void> => {
      const takeRemote = options?.takeRemote ?? []
      if (!Array.isArray(grants) || grants.length !== takeRemote.length) {
        throw workspaceError("[vitehub] Workspace rebase requires one Source write grant for each takeRemote path.")
      }
      for (const [index, path] of takeRemote.entries()) {
        const grant = grants[index]
        const normalizedPath = normalizeWorkspacePath(path)
        if (!grant || writeGrants.get(grant) !== normalizedPath) {
          throw workspaceError(`[vitehub] Workspace rebase to take remote ${path} requires a Source write grant for that path.`)
        }
        const claims = new Set(mountSources.filter(source => sourceMountIntersectsPath(source, normalizedPath)).map(source => source.key))
        if (claims.size) await assertNoSourceClaims(path, normalizedPath, claims)
      }
      await withWorkspaceStoreMutation(store, async () => {
        for (const grant of grants) await assertWritableCurrentPath(grant.path)
        await rebase(options?.takeRemote ? { ...options, takeRemote: grants.map(grant => grant.path) } : options)
      })
    }
  }

  const grantedStore = {
    mkdir: requireWriteGrant(async (path, options?: MkdirOptions) => await store.mkdir(path, options)),
    rm: requireWriteGrant(async (path, options?: RmOptions) => await store.rm(path, options)),
    writeFile: requireWriteGrant(async (path, file: Omit<WorkspaceFile, "path">, options?: AppendWriteOptions) => {
      const append = options?.[appendCondition]
      if (append && store.writeFileConditional) {
        const base = append.base
        const digest = base === undefined ? null : await (store.history?.digest?.(contentToBytes(base)) ?? sha256(base))
        try {
          return await store.writeFileConditional(path, { ...file, path }, digest)
        }
        catch (error) {
          if (isWorkspaceConflict(error)) append.onConflict(error)
          throw error
        }
      }
      const ifDigest = options?.ifDigest
      if (ifDigest === undefined) return await store.writeFile(path, { ...file, path })
      if (!store.writeFileConditional) throw workspaceError("[vitehub] This Workspace Store does not support conditional writes.")
      await store.writeFileConditional(path, { ...file, path }, ifDigest)
    }),
  }

  return {
    replacePath: prepareWorkspaceReplacement({
      name: definition.name,
      policy: writePolicy,
      stat: previousStat,
      grant: grantWritablePath,
      check: assertWritableCurrentPath,
    }, async (replacement, check) => {
      const replace = store[replaceStorePath]
      if (!replace && replacement.removeTree) throw workspaceError("[vitehub] This Workspace Store does not support safe tree replacement.")
      await withWorkspaceStoreMutation(store, async () => {
        await check?.()
        if (replace) await replace.call(store, replacement)
        else await store.writeFile(replacement.path, replacement.files[0]!)
      })
    }),
    requireHistoryGrants(history, apply = options => history.commit(options)) {
      return async (grants, options) => {
        return await withWorkspaceStoreMutation(store, async () => {
          const ref = normalizeHistoryRef(options.ref)
          const head = await history.head({ ref })
          if ((head?.id ?? null) !== options.ifHead) rejectHistoryHead(options, historyConflict(ref, options.ifHead, head?.id ?? null))
          const forkRef = head || options.startFrom ? undefined : await history.forksFrom?.(ref)
          const startId = head?.id ?? options.startFrom ?? (forkRef ? (await history.head({ ref: forkRef }))?.id : undefined)
          const previous = startId ? await history.open(startId) : undefined
          const entries = new Map<string, WorkspaceEntry>()
          for (const entry of previous ? await previous.list("", { recursive: true }) : []) {
            if (entry.type === "file") entries.set(entry.path, entry)
          }
          const historyDigest = async (content: string | Uint8Array) => history.digest ? await history.digest(contentToBytes(content)) : await sha256(content)
          const digestOf = async (path: string, entry: WorkspaceEntry) => entry.digest ?? await historyDigest(await previous!.readFile(path, { encoding: "binary" }))
          const sameFile = async (file: WorkspaceFile, digest: string, entry: Pick<WorkspaceEntry, "mediaType" | "metadata">, compute: (content: string | Uint8Array) => Promise<string> = historyDigest) =>
            digest === await compute(file.content) &&
            (file.mediaType === undefined || entry.mediaType === file.mediaType) &&
            (file.metadata === undefined || JSON.stringify(entry.metadata) === JSON.stringify(file.metadata))
          const next = (path: string): WorkspaceFile | WorkspaceEntry | undefined => {
            if (options.files) return options.files[path]
            if (options.changes.put && Object.hasOwn(options.changes.put, path)) return options.changes.put[path]
            return options.changes.delete?.includes(path) ? undefined : entries.get(path)
          }
          const candidates = options.files
            ? new Set([...Object.keys(options.files), ...entries.keys()])
            : new Set([...Object.keys(options.changes.put ?? {}), ...options.changes.delete ?? []])
          const paths: string[] = []
          for (const path of candidates) {
            const file = next(path)
            const before = entries.get(path)
            if (!file || !before || !("content" in file) || !await sameFile(file, await digestOf(path, before), before)) paths.push(path)
          }
          const authorized = new Set(grants.map(grant => writeGrants.get(grant)))
          if (authorized.has(undefined) || paths.some(path => !authorized.has(path))) {
            throw workspaceError("[vitehub] History publication requires a Source write grant for every affected path.")
          }
          for (const path of paths) await assertWritableCurrentPath(path)
          if (history === store.history && ref === defaultWorkspaceHistoryRef && allSources.length) {
            for (const entry of await store.list("", { recursive: true })) {
              if (entry.type !== "file" || !allSources.some(source => source.key === entry.metadata?.source)) continue
              const file = next(entry.path)
              const digest = entry.digest ?? await sha256((await store.readFile(entry.path))!.content)
              const unchanged = file && ("content" in file
                ? await sameFile(file, digest, entry, sha256)
                : await digestOf(entry.path, file) === digest && file.mediaType === entry.mediaType && JSON.stringify(file.metadata) === JSON.stringify(entry.metadata))
              if (!unchanged) await assertWritableCurrentPath(entry.path)
            }
          }
          return await apply({ ...options, ref, startFrom: head ? options.startFrom : startId })
        })
      }
    },
    async assertWritable(path) {
      return await grantWritablePath(path)
    },
    assertWritableCurrentPath,
    requireWriteGrant,
    requireRebaseGrants,
    async readFile(path, options) {
      const descriptorSource = descriptorSourceForPath(normalizeWorkspacePath(path))
      if (descriptorSource) return decodeFile(descriptorContent(descriptorSource), options)
      const resolution = resolveWorkspacePath(definition, path)
      if (resolution.type === "source") {
        await ensurePrepared(resolution.sourceKey, resolution.workspacePath)
        if (isLiveSource(resolution.sourceKey)) {
          const item = await resolution.source.source.getItem(resolution.sourcePath, getSourceContext(resolution.source))
          return decodeFile(await readSourceItemContent(item), options)
        }
        if (resolution.source.materialize === "startup") {
          await ensureMaterialized(resolution.sourceKey, true, resolution.workspacePath)
        }
        const cacheMaxAge = resolution.source.cache && resolution.source.cache.maxAge
        let shouldRefreshCachedLazy = false
        if (resolution.source.materialize === "lazy" && Number.isFinite(cacheMaxAge)) {
          shouldRefreshCachedLazy = materializedSources.has(resolution.sourceKey)
            || Boolean(await readCurrentSourceSnapshot(store, definition.name, resolution.source))
        }
        if (shouldRefreshCachedLazy) {
          await ensureMaterialized(resolution.sourceKey)
        }
        const file = await readStore().readFile(resolution.workspacePath)
        if (file) return decodeFile(file.content, options)
        await ensureMaterialized(resolution.sourceKey, true, resolution.workspacePath)
        return await readResolvedSourceFile(resolution, readStore(), sourceContext, options)
      }
      await materializeRootStartupSources(false)
      const startupFile = await readOwnedRootStartupFile(resolution.workspacePath)
      if (startupFile) return decodeFile(startupFile.content, options)
      const rootSource = await materializeRootSourceForPath(resolution.workspacePath, false)
      if (!rootSource) {
        for (const source of sources.filter(source => !source.mountPath && source.materialize === "startup")) {
          await ensureMaterialized(source.key, true)
        }
      }
      const file = await readStore().readFile(resolution.workspacePath)
      if (!file) throw workspaceError(`[vitehub] Workspace file does not exist: ${path}.`)
      return decodeFile(file.content, options)
    },
    async writeFile(path, content, options) {
      const metadata = assertPublicFileMetadata(path, options?.metadata)
      const requested = await grantWritablePath(path)
      const input = await writePolicy.before({
        content,
        mediaType: options?.mediaType,
        metadata,
        operation: "writeFile",
        path: requested.path,
        previous: await previousStat(requested.path),
        workspace: definition.name,
      })
      try {
        if (options?.preservePath && input.path !== requested.path) {
          throw workspaceError(`[vitehub] Workspace validator cannot rewrite preserved path: ${requested.path} -> ${input.path}.`)
        }
        const grant = await grantPolicyPath(input.path)
        await grantedStore.writeFile(grant, input.path, {
          content: input.content ?? content,
          mediaType: input.mediaType,
          metadata: assertPublicFileMetadata(input.path, input.metadata),
        }, options)
        await writePolicy.after(input)
        return grant.path
      }
      catch (error) {
        await writePolicy.error(input, error)
        throw error
      }
    },
    async list(path, options) {
      return await listSourceAware(path || "", options || {})
    },
    async glob(pattern, options) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern]
      const { cwd, matches } = createWorkspaceGlobMatcher(patterns, options)
      await ensurePreparedSources()
      await ensureMaterializedSources(sources.filter(source => !usesLiveProvider(source)))

      const result = new Map<string, WorkspaceEntry>()
      if (cwd !== ".vitehub/sources") {
        for (const entry of await readStore().glob(patterns, options)) {
          if (matches(entry.path)) result.set(entry.path, entry)
        }
      }
      for (const entry of descriptorPathEntries(cwd, { recursive: true })) {
        if (entry.type === "file" && matches(entry.path)) result.set(entry.path, entry)
      }
      for (const source of sources.filter(usesLiveProvider)) {
        await pruneLiveSourceStoreEntries(result, source)
        for (const entry of liveSourceEntries(source)) {
          if (entry.type === "file" && matches(entry.path)) result.set(entry.path, entry)
        }
      }

      return [...result.values()].sort((left, right) => left.path.localeCompare(right.path))
    },
    async search(query) {
      return await searchWorkspace(query)
    },
    async stat(path) {
      const descriptor = descriptorStat(normalizeWorkspacePath(path))
      if (descriptor) return descriptor
      const resolution = resolveWorkspacePath(definition, path)
      if (resolution.type === "source") {
        await ensurePrepared(resolution.sourceKey)
        if (isLiveSource(resolution.sourceKey)) {
          if (!resolution.workspacePath) return { path: "", type: "directory" }
          const result = liveSourceStat(resolution.source, resolution.workspacePath)
          if (!result) throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
          return result
        }
        if (resolution.source.materialize === "startup") await ensureMaterialized(resolution.sourceKey)
        const stored = await readStore().stat(resolution.workspacePath)
        if (stored) return stored
        if (resolution.source.materialize === "startup" && (completedSources.has(resolution.sourceKey) || reusedStartupSources.has(resolution.sourceKey))) {
          throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
        }
        await ensureMaterialized(resolution.sourceKey)
        const result = await statVirtualSourcePath(resolution.source, resolution.workspacePath, readStore(), getSourceContext(resolution.source))
        if (!result) throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
        return result
      }
      await materializeRootStartupSources()
      let result = await readStore().stat(resolution.workspacePath)
      if (!result) {
        if (!resolution.workspacePath && sources.some(source => !source.mountPath && usesLiveProvider(source))) {
          return { path: "", type: "directory" }
        }
        await materializeRootSourceForPath(resolution.workspacePath)
        result = await readStore().stat(resolution.workspacePath)
      }
      if (!result) throw workspaceError(`[vitehub] Workspace path does not exist: ${path}.`)
      return result
    },
    async materializeSources(options) {
      return await materializeSerialized(options)
    },
    async exists(path) {
      if (descriptorStat(normalizeWorkspacePath(path))) return true
      const resolution = resolveWorkspacePath(definition, path)
      if (resolution.type === "source") {
        await ensurePrepared(resolution.sourceKey)
        if (isLiveSource(resolution.sourceKey)) {
          if (!resolution.workspacePath) return true
          return Boolean(liveSourceStat(resolution.source, resolution.workspacePath))
        }
        if (resolution.source.materialize === "startup") await ensureMaterialized(resolution.sourceKey)
        if (await readStore().stat(resolution.workspacePath)) return true
        if (resolution.source.materialize === "startup" && (completedSources.has(resolution.sourceKey) || reusedStartupSources.has(resolution.sourceKey))) return false
        await ensureMaterialized(resolution.sourceKey)
        return Boolean(await statVirtualSourcePath(resolution.source, resolution.workspacePath, readStore(), getSourceContext(resolution.source)))
      }
      await materializeRootStartupSources()
      if (await readStore().stat(resolution.workspacePath)) return true
      if (!resolution.workspacePath && sources.some(source => !source.mountPath && usesLiveProvider(source))) return true
      await materializeRootSourceForPath(resolution.workspacePath)
      return Boolean(await readStore().stat(resolution.workspacePath))
    },
    async mkdir(path, options) {
      const requested = await grantWritablePath(path)
      const input = await writePolicy.before({
        operation: "mkdir",
        path: requested.path,
        previous: await previousStat(requested.path),
        workspace: definition.name,
      })
      try {
        await grantedStore.mkdir(await grantPolicyPath(input.path), input.path, options)
        await writePolicy.after(input)
      }
      catch (error) {
        await writePolicy.error(input, error)
        throw error
      }
    },
    async rm(path, options) {
      const requested = await grantWritablePath(path)
      const input = await writePolicy.before({
        operation: "rm",
        path: requested.path,
        previous: await previousStat(requested.path),
        workspace: definition.name,
      })
      try {
        await grantedStore.rm(await grantPolicyPath(input.path), input.path, options)
        await writePolicy.after(input)
      }
      catch (error) {
        await writePolicy.error(input, error)
        throw error
      }
    },
  }

  async function pruneLiveSourceStoreEntries(result: Map<string, WorkspaceEntry>, source: ReturnType<typeof normalizeWorkspaceSources>[number]) {
    const allowed = new Set(liveSourceEntries(source).map(entry => entry.path))
    for (const [path, entry] of result) {
      if (!isWithinLiveSourceMount(source, path) || allowed.has(path)) continue
      if (entry.type === "file") {
        const file = await readStore().readFile(path)
        if (file?.metadata?.source === source.key) result.delete(path)
        continue
      }
      if (!source.mountPath) continue
      if (![...allowed].some(allowedPath => allowedPath.startsWith(`${path}/`))) {
        result.delete(path)
      }
    }
  }
}

function isWithinLiveSourceMount(source: ReturnType<typeof normalizeWorkspaceSources>[number], path: string) {
  return source.mountPath ? sourceMountContainsPath(source, path) : Boolean(path)
}

function liveSourceEntries(source: ReturnType<typeof normalizeWorkspaceSources>[number]): WorkspaceEntry[] {
  const paths = Object.keys(source.livePaths || {})
  const entries = new Map<string, WorkspaceEntry>()
  for (const path of paths) {
    const parts = path.split("/").filter(Boolean)
    for (let index = 1; index < parts.length; index++) {
      const directory = parts.slice(0, index).join("/")
      entries.set(directory, { path: directory, type: "directory" })
    }
    entries.set(path, { path, type: "file" })
  }
  return [...entries.values()]
}

function addLiveSourceEntries(
  result: Map<string, WorkspaceEntry>,
  path: string,
  options: ListOptions,
  sources: ReturnType<typeof normalizeWorkspaceSources>,
  isExcluded: (path: string) => boolean,
) {
  const normalized = normalizeWorkspacePath(path)
  for (const source of sources.filter(source => source.livePaths)) {
    for (const entry of liveSourceEntries(source)) {
      if (!isListedLiveEntry(entry, normalized, options)) continue
      if (isExcluded(entry.path)) continue
      result.set(entry.path, entry)
    }
  }
}

function isListedLiveEntry(entry: WorkspaceEntry, path: string, options: ListOptions) {
  if (!path) {
    if (options.recursive) return true
    return !entry.path.includes("/")
  }
  if (entry.path === path) return false
  if (!entry.path.startsWith(`${path}/`)) return false
  if (options.recursive) return true
  return !entry.path.slice(path.length + 1).includes("/")
}

function liveSourceStat(source: ReturnType<typeof normalizeWorkspaceSources>[number], workspacePath: string): WorkspaceStat | undefined {
  const paths = source.livePaths
  if (!paths) return
  if (Object.hasOwn(paths, workspacePath)) return { path: workspacePath, type: "file" }
  if (Object.keys(paths).some(path => path.startsWith(`${workspacePath}/`))) {
    return { path: workspacePath, type: "directory" }
  }
}

async function currentSourceTreePaths(source: ReturnType<typeof normalizeWorkspaceSources>[number], sourceContext: ReturnType<typeof createSourceContext>) {
  const allowed = new Set<string>([source.mountPath])
  const keys = await source.source.getKeys(sourceContext)
  for (const key of keys) {
    const path = `${source.mountPath}/${key}`.replace(/\/+/g, "/")
    const parts = path.split("/")
    for (let index = 1; index <= parts.length; index++) {
      allowed.add(parts.slice(0, index).join("/"))
    }
  }
  return allowed
}
