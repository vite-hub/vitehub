import { ownSourceOption } from "./runtime-options.ts"
import { createWorkspaceTools } from "../ai.ts"
import { workspaceError } from "../core/errors.ts"
import { normalizeWorkspacePath, readStoredFile } from "../core/path.ts"
import { createWorkspaceHistory, createWorkspaceHistoryReader, forwardWorkspaceHistoryFiles, forwardWorkspaceHistoryMerge } from "../core/history.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"
import { createWorkspaceWritePolicy } from "../core/rules.ts"
import { appendWorkspaceFile, copyWorkspacePath, isReplacedWorkspacePath, workspaceReplacementWrites, type WorkspaceReplacementWrites } from "../fs-ops.ts"
import { createBasicWorkspaceSession } from "../session/basic.ts"
import { createMemoryWorkspaceStore } from "../storage/memory.ts"
import { registerWorkspaceStoreAlias } from "../storage/identity.ts"
import { forwardWorkspaceStoreTarget, provideWorkspaceStoreTarget, resolveWorkspaceStoreTarget } from "../storage/target.ts"
import { createWorkspaceMetadataTarget, forwardWorkspaceMetadataTarget, resolveWorkspaceMetadataMutationTarget, resolveWorkspaceMetadataTarget, setWorkspaceMetadata, attachWorkspaceMetadataTarget, type WorkspaceMetadataTarget } from "../storage/metadata-target.ts"
import { copyWorkspaceSourceMetadata, normalizeWorkspaceSource, normalizeWorkspaceSources, workspaceSourceRequestDescriptorPath } from "./config.ts"
import { isInternalWorkspaceMetaKey } from "../storage/metadata-keys.ts"
import { prepareWorkspaceSource } from "./preparation.ts"
import { markLiveWorkspaceSource } from "./live.ts"
import { attachWorkspaceSourceRequestExecution, createWorkspaceSourceRequestExecution, getWorkspaceSourceRequestExecution } from "./request-execution.ts"
import { resolveWorkspacePath } from "./resolver.ts"
import { createWorkspaceSourceView, type WorkspaceSourceWriteGrant } from "./view.ts"
import { isWorkspaceSourceSyncMetaKey } from "./sync-state.ts"
import { isRecord as isPlainRecord } from "@vite-hub/internal/object"

import type {
  ReadonlyWorkspaceFacade,
  WorkspaceFacadeToolOptions,
  WorkspaceReadToolSet,
  WorkspaceWriteToolSet,
  WritableWorkspaceFacade,
  WritableWorkspaceFacadeToolOptions,
} from "../core/use.ts"
import type {
  GlobOptions,
  ListOptions,
  MkdirOptions,
  RmOptions,
  Workspace,
  WorkspaceContent,
  WorkspaceDefinition,
  WorkspaceEntry,
  WorkspaceFile,
  WorkspaceName,
  WorkspaceRebaseOptions,
  WorkspaceSearchHit,
  WorkspaceSearchQuery,
  WorkspaceStore,
  WorkspaceHistoryCommitOptions,
  WorkspaceMergeOptions,
  WorkspaceOpenPullRequestOptions,
  WorkspaceHistoryDeleteRefOptions,
  WorkspaceSession,
  WorkspaceSessionOptions,
  WorkspaceSessionWriteFileOptions,
  WorkspaceWriteInput,
  WorkspaceSelectedScope,
  WorkspaceSource,
  WorkspaceSourceInput,
  WorkspaceSourceResolutionContext,
  WorkspaceSourceResolutionInvocation,
  WorkspaceSourceResolver,
  WriteFileOptions,
} from "../core/types.ts"

export interface WorkspaceSourceResolutionOptions {
  invocation: WorkspaceSourceResolutionInvocation<object>
  overlay?: boolean
  selectedWorkspaceScope?: WorkspaceSelectedScope<string>
}

export interface WorkspaceSourceResolutionFacade<Name extends WorkspaceName = WorkspaceName> {
  definition: WorkspaceDefinition
  workspace: ReadonlyWorkspaceFacade<Name>
}

export function hasWorkspaceSourceResolvers(definition: Pick<WorkspaceDefinition, "sources"> | undefined): boolean {
  return normalizeWorkspaceSources(definition?.sources).some(source => typeof source.source.resolve === "function")
}

function isWritableWorkspaceFacade<Name extends WorkspaceName>(workspace: ReadonlyWorkspaceFacade<Name>): workspace is WritableWorkspaceFacade<Name> {
  return typeof (workspace as WritableWorkspaceFacade<Name>).fs.writeFile === "function"
}

// Resolution lineage is private: copying a public fingerprint cannot grant
// a replacement Source authority over an enclosing Source's files.
const sourceBindingLineage = new WeakMap<object, WorkspaceSourceInput>()

function sameWorkspaceSourceBinding(key: string, left: WorkspaceSourceInput | undefined, right: WorkspaceSourceInput | undefined): boolean {
  if (left === right) return true
  if (!left || !right) return false
  if (typeof left !== "object" || typeof right !== "object") return false
  if ((sourceBindingLineage.get(left) ?? left) !== (sourceBindingLineage.get(right) ?? right)) return false
  const leftBinding = normalizeWorkspaceSource(key, left)
  const rightBinding = normalizeWorkspaceSource(key, right)
  if (leftBinding.source.fingerprint === undefined || rightBinding.source.fingerprint === undefined) return false
  return sameWorkspaceSourceValue({
    cache: leftBinding.cache,
    materialize: leftBinding.materialize,
    mountPath: leftBinding.mountPath,
    source: leftBinding.source.fingerprint,
    sync: leftBinding.sync,
  }, {
    cache: rightBinding.cache,
    materialize: rightBinding.materialize,
    mountPath: rightBinding.mountPath,
    source: rightBinding.source.fingerprint,
    sync: rightBinding.sync,
  })
}

// Within the same private lineage, only plain data can confirm unchanged options.
// Custom serializers, accessors, cycles, and exotic objects retain the outer guard.
function sameWorkspaceSourceValue(left: unknown, right: unknown, ancestors = new Set<object>()): boolean {
  try {
    // SAFETY: Fingerprints accept unknown values; only plain data is compared below.
    if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
      return Object.is(left, right)
    }
    // Node exposes a non-observable proxy brand check. Use it before any
    // reflection so proxy traps cannot run during source authority checks.
    // An unavailable detector cannot establish that either value is safe to
    // reflect. Fail closed so proxy traps cannot run in non-Node runtimes.
    const leftProxy = isWorkspaceSourceProxy(left)
    const rightProxy = isWorkspaceSourceProxy(right)
    if (leftProxy !== false || rightProxy !== false) return false
    const prototype = Object.getPrototypeOf(left)
    if (Array.isArray(left) !== Array.isArray(right)
      || prototype !== Object.getPrototypeOf(right)
      || (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null)
      || "toJSON" in left || "toJSON" in right
      || ancestors.has(left) || ancestors.has(right)) return false
    const leftKeys = Reflect.ownKeys(left)
    const rightKeys = Reflect.ownKeys(right)
    if (leftKeys.length !== rightKeys.length) return false
    const leftProperties = leftKeys.map(key => Object.getOwnPropertyDescriptor(left, key))
    const rightProperties = rightKeys.map(key => Object.getOwnPropertyDescriptor(right, key))
    // Inspect descriptors before structuredClone: cloning an accessor reads it.
    if (leftProperties.some(property => !property || !("value" in property))
      || rightProperties.some(property => !property || !("value" in property))) return false
    ancestors.add(left)
    ancestors.add(right)
    try {
      // Preserve property order, array length, and holes. Source Sync uses JSON order.
      return leftKeys.every((key, index) => {
        if (key !== rightKeys[index]) return false
        const leftProperty = leftProperties[index]
        const rightProperty = rightProperties[index]
        return !!leftProperty && !!rightProperty
          && "value" in leftProperty && "value" in rightProperty
          && leftProperty.enumerable === rightProperty.enumerable
          && sameWorkspaceSourceValue(leftProperty.value, rightProperty.value, ancestors)
      })
    } finally {
      ancestors.delete(left)
      ancestors.delete(right)
    }
  } catch {
    // Unknown fingerprints may contain proxies or other values that cannot be inspected.
    return false
  }
}

const isWorkspaceSourceProxy: (value: object) => boolean | undefined = (() => {
  try {
    // doctor-disable-next-line typescript/strict/require-safety-comment-for-type-assertion -- Node's optional process bridge is inspected at runtime to avoid importing Node-only modules in provider bundles.
    const process = (globalThis as typeof globalThis & {
      process?: { getBuiltinModule?: (name: string) => unknown }
    }).process
    const getBuiltinModule = process?.getBuiltinModule
    if (typeof getBuiltinModule !== "function") return (_value: object) => undefined
    // doctor-disable-next-line typescript/strict/require-safety-comment-for-type-assertion -- getBuiltinModule returns an unknown namespace that is narrowed by the guarded predicate below.
    const util = getBuiltinModule.call(process, "util") as {
      types?: { isProxy?: (value: object) => boolean }
    } | undefined
    return typeof util?.types?.isProxy === "function" ? util.types.isProxy : (_value: object) => undefined
  }
  catch {
    return (_value: object) => undefined
  }
})()

function workspaceSessionStarter<Name extends WorkspaceName>(workspace: ReadonlyWorkspaceFacade<Name>): Pick<Workspace, "startSession"> | undefined {
  return typeof (workspace as ReadonlyWorkspaceFacade<Name> & Partial<Pick<Workspace, "startSession">>).startSession === "function"
    ? workspace as ReadonlyWorkspaceFacade<Name> & Pick<Workspace, "startSession">
    : undefined
}

function writeOperations(options: WritableWorkspaceFacadeToolOptions | undefined) {
  return {
    appendFile: options?.appendFile !== false,
    copyPath: options?.copyPath !== false,
    deletePath: options?.deletePath !== false,
    makeDir: options?.makeDir !== false,
    movePath: options?.movePath !== false,
    writeFile: options?.writeFile !== false,
  }
}

function createOverlaySourceStore<Name extends WorkspaceName>(
  workspace: ReadonlyWorkspaceFacade<Name>,
  fallback: (path: string) => boolean,
  backingMetadataTarget?: WorkspaceMetadataTarget,
): WorkspaceStore & { isTombstoned(path: string): boolean } {
  const memory = createMemoryWorkspaceStore()
  const tombstones = new Set<string>()

  function isTombstoned(path: string) {
    return [...tombstones].some(tombstone => path === tombstone || path.startsWith(`${tombstone}/`))
  }

  function restorePath(path: string) {
    for (const tombstone of tombstones) {
      if (path === tombstone || path.startsWith(`${tombstone}/`)) tombstones.delete(tombstone)
    }
  }

  async function readBaseFile(path: string): Promise<WorkspaceFile | undefined> {
    if (!fallback(path) || isTombstoned(path)) return
    if (!await workspace.fs.exists(path as never)) return
    const stat = await workspace.fs.stat(path as never).catch(() => undefined)
    if (stat?.type === "directory") return
    return {
      content: await readStoredFile(workspace.fs, path as never),
      mediaType: stat?.mediaType,
      metadata: stat?.metadata,
      path,
    }
  }

  async function baseEntries(path = "", options?: ListOptions) {
    try {
      return (await workspace.fs.list(path as never, options)).filter(entry => fallback(entry.path) && !isTombstoned(entry.path))
    }
    catch {
      return []
    }
  }

  async function baseGlob(pattern: string | string[], options?: GlobOptions) {
    try {
      return (await workspace.fs.glob(pattern as never, options)).filter(entry => fallback(entry.path) && !isTombstoned(entry.path))
    }
    catch {
      return []
    }
  }

  async function baseStat(path: string) {
    if (!fallback(path) || isTombstoned(path)) return
    try {
      return await workspace.fs.stat(path as never)
    }
    catch {
      return undefined
    }
  }

  const store: WorkspaceStore & { isTombstoned(path: string): boolean } = {
    isTombstoned,
    async readFile(path) {
      return await memory.readFile(path) || await readBaseFile(path)
    },
    async writeFile(path, file) {
      restorePath(path)
      await memory.writeFile(path, file)
    },
    async list(path, options) {
      return mergeEntries(await baseEntries(path, options), await memory.list(path, options))
    },
    async glob(pattern, options) {
      return mergeEntries(await baseGlob(pattern, options), await memory.glob(pattern, options))
    },
    async stat(path) {
      return await memory.stat(path) || await baseStat(path)
    },
    async mkdir(path, options) {
      restorePath(path)
      await memory.mkdir(path, options)
    },
    async rm(path, options) {
      const removedBaseEntries = options?.recursive ? await baseEntries(path, { recursive: true }) : []
      await memory.rm(path, options)
      tombstones.add(path)
      for (const entry of removedBaseEntries) tombstones.add(entry.path)
    },
    async snapshot(options) {
      return await memory.snapshot(options)
    },
    async diff(options) {
      return await memory.diff(options)
    },
    async getMeta(key) {
      const internalMetadata = await resolveWorkspaceMetadataTarget(workspace)
      return await memory.getMeta?.(key)
        ?? await internalMetadata?.getMeta?.(key)
        ?? await workspace.getMeta?.(key)
    },
    async setMeta(key, value) {
      // Source Sync state must survive overlay recreation. Keep other internal
      // metadata local to this overlay because it describes materialized files.
      if (isInternalWorkspaceMetaKey(key) && isWorkspaceSourceSyncMetaKey(key)) {
        const mutationTarget = backingMetadataTarget
          ? resolveWorkspaceMetadataMutationTarget(backingMetadataTarget)
          : undefined
        if (mutationTarget && await setWorkspaceMetadata(mutationTarget, key, value)) return
      }
      await memory.setMeta?.(key, value)
    },
  }
  // Snapshot metadata falls back to this Store, so its format must match too.
  provideWorkspaceStoreTarget(store, async () => await resolveWorkspaceStoreTarget(workspace) ?? { provider: "memory" })
  return store
}

const sourceSyncStores = new WeakMap<object, (definition: WorkspaceDefinition) => WorkspaceStore>()

/** Preserve internal Source Sync routing when wrapping a writable facade. */
export function forwardWorkspaceFacade(source: WritableWorkspaceFacade, target: WritableWorkspaceFacade): void {
  forwardWorkspaceMetadataTarget(source, target)
  const syncStore = sourceSyncStores.get(source.fs)
  if (syncStore) sourceSyncStores.set(target.fs, syncStore)
}

function createWritableFacadeStore(workspace: WritableWorkspaceFacade, sourceSync?: WorkspaceDefinition): WorkspaceStore {
  // Nested resolution must keep syncing to the backing Store, not a prior overlay.
  const backingSyncStore = sourceSync ? sourceSyncStores.get(workspace.fs)?.(sourceSync) : undefined
  if (backingSyncStore) return backingSyncStore
  const meta = new Map<string, unknown>()
  const metadata = workspace as WritableWorkspaceFacade & WorkspaceMetadataTarget
  const store: WorkspaceStore = {
    async readFile(path) {
      const target = sourceSync ? resolveWorkspaceMetadataMutationTarget(await resolveWorkspaceMetadataTarget(workspace) ?? {}) : undefined
      if (target?.readFile) return await target.readFile(path)
      try {
        const stat = await workspace.fs.stat(path as never)
        if (stat.type === "directory") return
        return {
          content: await readStoredFile(workspace.fs, path as never),
          mediaType: stat.mediaType,
          metadata: stat.metadata,
          path,
        }
      }
      catch {
        return undefined
      }
    },
    async writeFile(path, file) {
      // Source Sync owns its provenance; public writes must still enforce write policy.
      const target = sourceSync ? resolveWorkspaceMetadataMutationTarget(await resolveWorkspaceMetadataTarget(workspace) ?? {}) : undefined
      if (target?.writeFile) return await target.writeFile(path, file)
      // SAFETY: Store paths are checked by the facade at runtime; the generic facade has no statically known named Workspace paths.
      await workspace.fs.writeFile(path as never, file.content, { mediaType: file.mediaType, metadata: file.metadata })
    },
    async list(path, options) {
      return await workspace.fs.list(path as never, options)
    },
    async glob(pattern, options) {
      return await workspace.fs.glob(pattern as never, options)
    },
    async stat(path) {
      try {
        return await workspace.fs.stat(path as never)
      }
      catch {
        return undefined
      }
    },
    async mkdir(path, options) {
      const target = sourceSync ? resolveWorkspaceMetadataMutationTarget(await resolveWorkspaceMetadataTarget(workspace) ?? {}) : undefined
      if (target?.mkdir) return await target.mkdir(path, options)
      await workspace.fs.mkdir(path as never, options)
    },
    async rm(path, options) {
      const target = sourceSync ? resolveWorkspaceMetadataMutationTarget(await resolveWorkspaceMetadataTarget(workspace) ?? {}) : undefined
      if (target?.rm) return await target.rm(path, options)
      await workspace.fs.rm(path as never, options)
    },
    async snapshot(options) {
      return await workspace.snapshot(options)
    },
    async rebase(options) {
      await workspace.history.rebase(options)
    },
    async diff(options) {
      return await workspace.diff(options)
    },
    async getMeta(key) {
      if (metadata.getMeta) return await metadata.getMeta(key)
      return meta.get(key)
    },
    async setMeta(key, value) {
      // Source Sync state uses internal keys, which public setMeta rejects.
      const target = sourceSync ? resolveWorkspaceMetadataMutationTarget(await resolveWorkspaceMetadataTarget(workspace) ?? {}) : undefined
      if (target) {
        if (await setWorkspaceMetadata(target, key, value)) return
      }
      if (metadata.setMeta) {
        if (isInternalWorkspaceMetaKey(key)) {
          throw workspaceError("[vitehub] Source Sync cannot write internal metadata without a private metadata target.")
        }
        await metadata.setMeta(key, value)
        return
      }
      meta.set(key, value)
    },
  }
  forwardWorkspaceStoreTarget(workspace, store)
  return store
}

async function startOverlayWorkspaceSession(_definition: WorkspaceDefinition, workspace: Workspace, options?: WorkspaceSessionOptions) {
  const host = options?.host
  if (host) {
    const { createHostedWorkspaceSession } = await import("../session/host.ts")
    return await createHostedWorkspaceSession(workspace, { ...options, host })
  }
  return await createBasicWorkspaceSession(workspace, options)
}

export async function resolveWorkspaceSources(
  definition: WorkspaceDefinition,
  options: WorkspaceSourceResolutionOptions,
): Promise<WorkspaceDefinition> {
  if (!hasWorkspaceSourceResolvers(definition) && !options.selectedWorkspaceScope) return definition

  const sources: Record<string, WorkspaceSourceInput> = Object.create(null)
  for (const [key, source] of Object.entries(definition.sources || {})) {
    const resolved = await resolveWorkspaceSource(definition, key, source, options)
    if (resolved) sources[key] = resolved
  }

  return {
    ...definition,
    sources,
  }
}

export async function createWorkspaceSourceResolutionFacade<Name extends WorkspaceName = WorkspaceName>(
  workspace: ReadonlyWorkspaceFacade<Name>,
  definition: WorkspaceDefinition,
  options: WorkspaceSourceResolutionOptions,
): Promise<WorkspaceSourceResolutionFacade<Name>> {
  const resolvedDefinition = await resolveWorkspaceSources(definition, options)
  const sourceRequestExecution = createWorkspaceSourceRequestExecution(resolvedDefinition, {
    selectedWorkspaceScope: options.selectedWorkspaceScope,
  }) ?? getWorkspaceSourceRequestExecution(workspace.fs)
  if (!options.overlay && resolvedDefinition === definition && !sourceRequestExecution && (!options.selectedWorkspaceScope || options.selectedWorkspaceScope.all)) return { definition, workspace }

  const selectedWorkspaceScope = options.selectedWorkspaceScope
  const sourceViewDefinition = createScopedSourceViewDefinition(resolvedDefinition, selectedWorkspaceScope)
  // Capture the backing target before creating the overlay. Source Sync uses a
  // private setter, so its internal state must bypass the overlay's volatile
  // metadata map and reach the Workspace Store even after the facade is rebuilt.
  const backingMetadataTarget = await resolveWorkspaceMetadataTarget(workspace)
  const overlayStore = createOverlaySourceStore(workspace, path =>
    !isLazySourcePath(resolvedDefinition, path)
    || selectedScopeCanSee(selectedWorkspaceScope, path) && isUnchangedStartupSourcePath(definition, resolvedDefinition, path),
    backingMetadataTarget,
  )
  const sourceView = createWorkspaceSourceView(sourceViewDefinition, overlayStore, { reuseStartupSnapshots: true })
  function requireCompleteHistory() {
    if (selectedWorkspaceScope && !selectedWorkspaceScope.all) {
      throw workspaceErrorDiagnostics.WORKSPACE_R0069({ message: "[vitehub] Retained folder history requires access to the complete Workspace. A selected path or Source scope cannot inspect or replace its full history." })
    }
    return workspace.history
  }
  const history = createWorkspaceHistoryReader(workspace.history, !selectedWorkspaceScope || selectedWorkspaceScope.all)
  const materializeSources = async (options = {}) => await sourceView.materializeSources(options)
  const canUseBase = (path: string) => !overlayStore.isTombstoned(normalizeWorkspacePath(path))
  let readWorkspace!: Workspace
  const fs = attachWorkspaceSourceRequestExecution({
    async readFile(path, options) {
      if (isSourcePath(resolvedDefinition, path)) {
        return await sourceView.readFile(path, options as never)
      }
      if (selectedScopeCanRead(selectedWorkspaceScope, path) && await sourceViewHasPath(resolvedDefinition, sourceView, path)) return await sourceView.readFile(path, options as never)
      if (selectedScopeCanRead(selectedWorkspaceScope, path) && canUseBase(path)) return await workspace.fs.readFile(path, options as never)
      return await sourceView.readFile(path, options as never)
    },
    async stat(path) {
      if (isSourcePath(resolvedDefinition, path)) {
        return await sourceView.stat(path)
      }
      if (selectedScopeCanSee(selectedWorkspaceScope, path) && await sourceViewHasPath(resolvedDefinition, sourceView, path)) return await sourceView.stat(path)
      if (selectedScopeCanSee(selectedWorkspaceScope, path) && canUseBase(path)) return await workspace.fs.stat(path)
      return await sourceView.stat(path)
    },
    async exists(path) {
      if (isSourcePath(resolvedDefinition, path)) return await sourceView.exists(path)
      return selectedScopeCanSee(selectedWorkspaceScope, path)
        && (await sourceViewHasPath(resolvedDefinition, sourceView, path) || canUseBase(path) && await workspace.fs.exists(path))
    },
    async list(path = "", options = {}) {
      const normalized = normalizeWorkspacePath(path)
      if (normalized && isSourcePath(resolvedDefinition, normalized)) {
        return filterScopedEntries(selectedWorkspaceScope, await sourceView.list(normalized, options))
      }
      const [baseEntries, sourceEntries] = await Promise.all([
        workspace.fs.list(path as never, options as ListOptions),
        selectedScopeCanSee(selectedWorkspaceScope, normalized) && sourcePathIntersects(resolvedDefinition, normalized) ? sourceView.list(normalized, options) : Promise.resolve([]),
      ])
      return mergeEntries(filterScopedEntries(selectedWorkspaceScope, filterBaseEntries(resolvedDefinition, baseEntries).filter(entry => canUseBase(entry.path))), filterScopedEntries(selectedWorkspaceScope, sourceEntries))
    },
    async glob(pattern, options) {
      const [baseEntries, sourceEntries] = await Promise.all([
        workspace.fs.glob(pattern as never, options),
        sourceView.glob(pattern as never, options),
      ])
      return mergeEntries(filterScopedEntries(selectedWorkspaceScope, filterBaseEntries(resolvedDefinition, baseEntries).filter(entry => canUseBase(entry.path))), filterScopedEntries(selectedWorkspaceScope, sourceEntries))
    },
    async search(query) {
      const scopedToSource = searchQueryTargetsSource(resolvedDefinition, query)
      const [baseHits, sourceHits] = await Promise.all([
        scopedToSource ? Promise.resolve([]) : workspace.fs.search(query),
        sourceView.search(query),
      ])
      return mergeHits(filterScopedHits(selectedWorkspaceScope, filterBaseHits(resolvedDefinition, baseHits).filter(hit => canUseBase(hit.path))), filterScopedHits(selectedWorkspaceScope, sourceHits)).slice(0, query.limit ?? 100)
    },
    materializeSources,
    startSession: async (options) => {
      const paths = options?.paths?.length ? options.paths : [""]
      if (options?.materializeSources !== false) await Promise.all(paths.map(path => materializeSources({ path })))
      return await startOverlayWorkspaceSession(resolvedDefinition, readWorkspace, options)
    },
  } as ReadonlyWorkspaceFacade<Name>["fs"] & Pick<Workspace, "startSession">, sourceRequestExecution)
  readWorkspace = attachWorkspaceSourceRequestExecution({
    name: resolvedDefinition.name,
    exists: fs.exists,
    glob: fs.glob,
    list: fs.list,
    materializeSources,
    readFile: fs.readFile,
    search: fs.search,
    startSession: fs.startSession,
    stat: fs.stat,
  } as Workspace, sourceRequestExecution)

  const createTools = (options?: WorkspaceFacadeToolOptions) => createWorkspaceTools(fs, {
    broadSearchPaths: options?.broadSearchPaths,
    cwd: options?.cwd,
    maxShellCalls: options?.maxShellCalls,
    maxOutputLength: options?.maxOutputLength,
    operations: {
      list: options?.list,
      materialize: options?.materialize ?? true,
      read: options?.read,
      search: options?.search,
    },
    sourceRequests: options?.sourceRequests,
    timeout: options?.timeout,
  })
  const tools = createTools() as WorkspaceReadToolSet
  tools.inspect = createTools as WorkspaceReadToolSet["inspect"]
  tools.none = (() => ({})) as WorkspaceReadToolSet["none"]

  if (isWritableWorkspaceFacade(workspace)) {
    const writePolicy = createWorkspaceWritePolicy(resolvedDefinition)
    const syncStore = createWritableFacadeStore(workspace, resolvedDefinition)
    // Source Sync must share the overlay's mutation queue with guarded writes
    // and materialization, even though it uses a facade Store wrapper.
    if (!sourceSyncStores.has(workspace.fs)) registerWorkspaceStoreAlias(syncStore, overlayStore)
    let writeWorkspace!: Workspace

    async function previousStat(path: string) {
      try {
        return await workspace.fs.stat(path as never)
      }
      catch {
        return undefined
      }
    }

    // Every base write needs both the outer facade's policy and this view's
    // Source grant. Always compose through the facade so nested resolutions
    // retain guards established by their parent view.
    const writes = {
      // SAFETY: Source grant validation checks these runtime paths before forwarding to the typed facade.
      writeFile: async (path: string, content: WorkspaceContent, options?: WriteFileOptions) =>
        await workspace.fs.writeFile(path as never, content, options),
      // SAFETY: The enclosing write guard validates this directory path at runtime.
      mkdir: async (path: string, options?: MkdirOptions) =>
        await workspace.fs.mkdir(path as never, options),
      // SAFETY: The enclosing write guard validates this removal path at runtime.
      rm: async (path: string, options?: RmOptions) =>
        await workspace.fs.rm(path as never, options),
    }
    const baseWrites = {
      mkdir: sourceView.requireWriteGrant(async (path, options?: MkdirOptions) => await writes.mkdir(path, options)),
      rm: sourceView.requireWriteGrant(async (path, options?: RmOptions) => await writes.rm(path, options)),
      writeFile: sourceView.requireWriteGrant(async (path, content: WorkspaceContent, options?: WriteFileOptions) => await writes.writeFile(path, content, options)),
    }
    const baseRebase = sourceView.requireRebaseGrants(async options => await workspace.history.rebase(options))
    const resolvedHistory = createWorkspaceHistory(resolvedDefinition, {
      ...overlayStore,
      history: {
        ...createWorkspaceHistoryReader(workspace.history, true),
        commit: async options => await workspace.history.commit(forwardWorkspaceHistoryFiles(options)),
      },
    }, sourceView)

    async function commitHistory(options: WorkspaceHistoryCommitOptions) {
      requireCompleteHistory()
      return await resolvedHistory.commit(options)
    }

    // A takeRemote path replaces local content, so Source-backed paths are rejected.
    async function rebase(options?: WorkspaceRebaseOptions) {
      const grants = []
      for (const path of options?.takeRemote ?? []) grants.push(await sourceView.assertWritable(path))
      await baseRebase(grants, options)
    }

    async function prepareWithPolicy<Result>(
      input: Omit<WorkspaceWriteInput, "previous" | "rule" | "workspace">,
      prepare: (input: WorkspaceWriteInput, grant: WorkspaceSourceWriteGrant) => Promise<() => Promise<Result>>,
      preservePath = false,
      replacing?: string,
    ) {
      await sourceView.assertWritable(input.path)
      const path = normalizeWorkspacePath(input.path)
      const next = await writePolicy.before({
        ...input,
        path,
        previous: isReplacedWorkspacePath(path, replacing) ? undefined : await previousStat(input.path),
        workspace: resolvedDefinition.name,
      })
      try {
        if (preservePath && next.path !== path) {
          throw workspaceError(`[vitehub] Workspace validator cannot rewrite preserved path: ${path} -> ${next.path}.`)
        }
        // Recheck after the async policy hook. Source ownership may change while it runs,
        // even when the policy keeps the path unchanged.
        const grant = await sourceView.assertWritable(next.path)
        const write = await prepare(next, grant)
        return async () => {
          try {
            const result = await write()
            await writePolicy.after(next)
            return { input: next, result }
          }
          catch (error) {
            await writePolicy.error(next, error)
            throw error
          }
        }
      }
      catch (error) {
        await writePolicy.error(next, error)
        throw error
      }
    }

    async function writeWithPolicy<Result>(
      input: Omit<WorkspaceWriteInput, "previous" | "rule" | "workspace">,
      write: (input: WorkspaceWriteInput, grant: WorkspaceSourceWriteGrant) => Promise<Result>,
    ) {
      return await (await prepareWithPolicy(input, async (next, grant) => async () => await write(next, grant)))()
    }

    function applyPrepared<Result>(grant: WorkspaceSourceWriteGrant, path: string, apply: () => Promise<Result>) {
      return sourceView.requireWriteGrant(async () => await apply())(grant, path)
    }
    const replacementWrites: WorkspaceReplacementWrites = {
      async prepareMkdir(path, options, replacing) {
        const write = await prepareWithPolicy({ operation: "mkdir", path }, async (next, grant) => {
          const prepared = replacing === undefined ? undefined : await workspaceReplacementWrites.get(workspace.fs)?.prepareMkdir(next.path, options, replacing)
          return async () => {
            if (prepared) await applyPrepared(grant, next.path, prepared)
            else await baseWrites.mkdir(grant, next.path, options)
          }
        }, false, replacing)
        return async () => { await write() }
      },
      async prepareFileWrite(path, content, options, replacing) {
        const write = await prepareWithPolicy({
          content,
          mediaType: options?.mediaType,
          metadata: options?.metadata,
          operation: "writeFile",
          path,
        }, async (next, grant) => {
          const writeOptions = options === undefined && next.mediaType === undefined && next.metadata === undefined
            ? undefined
            : { ...options, mediaType: next.mediaType, metadata: next.metadata }
          const prepared = replacing === undefined ? undefined : await workspaceReplacementWrites.get(workspace.fs)?.prepareFileWrite(next.path, next.content ?? content, writeOptions, replacing)
          return async () => prepared
            ? await applyPrepared(grant, next.path, prepared)
            : await baseWrites.writeFile(grant, next.path, next.content ?? content, writeOptions)
        }, options?.preservePath, replacing)
        return async () => {
          const { input, result } = await write()
          return result || input.path
        }
      },
    }

    function withSessionSourceGuards(session: WorkspaceSession): WorkspaceSession {
      const sessionWrites = {
        mkdir: sourceView.requireWriteGrant(async (path, options?: MkdirOptions) => await session.mkdir(path, options)),
        rm: sourceView.requireWriteGrant(async (path, options?: RmOptions) => await session.rm(path, options)),
        writeFile: sourceView.requireWriteGrant(async (path, content: WorkspaceContent, options?: WorkspaceSessionWriteFileOptions) => await session.writeFile(path, content, options)),
      }
      return {
        ...session,
        async mkdir(path, options) {
          await sessionWrites.mkdir(await sourceView.assertWritable(path), path, options)
        },
        async rm(path, options) {
          await sessionWrites.rm(await sourceView.assertWritable(path), path, options)
        },
        async writeFile(path, content, options) {
          await sessionWrites.writeFile(await sourceView.assertWritable(path), path, content, options)
        },
      }
    }

    // appendFile, copyPath, and movePath write through writeWorkspace, so each write gets its own grant.
    // The early checks below reject Source paths before any partial copy.
    const writeFs: WritableWorkspaceFacade<Name>["fs"] = attachWorkspaceSourceRequestExecution({
      appendFile: async (path, content) => {
        await sourceView.assertWritable(path)
        await appendWorkspaceFile(writeWorkspace, path, content)
      },
      copyPath: async (from, to, options) => {
        await sourceView.assertWritable(to)
        await copyWorkspacePath(writeWorkspace, from, to, options?.overwrite)
      },
      exists: fs.exists,
      glob: fs.glob,
      list: fs.list,
      mkdir: async (path, options) => {
        await (await replacementWrites.prepareMkdir(path, options))()
      },
      movePath: async (from, to, options) => {
        await sourceView.assertWritable(from)
        await sourceView.assertWritable(to)
        await copyWorkspacePath(writeWorkspace, from, to, options?.overwrite)
        await writeWorkspace.rm(from, { recursive: true, force: true })
      },
      readFile: fs.readFile,
      rm: async (path, options) => {
        await writeWithPolicy({
          operation: "rm",
          path,
        }, async (input, grant) => await baseWrites.rm(grant, input.path, options))
      },
      search: fs.search,
      stat: fs.stat,
      writeFile: async (path, content, options) => {
        return await (await replacementWrites.prepareFileWrite(path, content, options))()
      },
    }, sourceRequestExecution)
    writeWorkspace = attachWorkspaceSourceRequestExecution({
      name: resolvedDefinition.name,
      history: { ...workspace.history, ...history, commit: commitHistory },
      diff: workspace.diff,
      exists: writeFs.exists,
      glob: writeFs.glob,
      list: writeFs.list,
      materializeSources,
      mkdir: writeFs.mkdir,
      rebase,
      readFile: writeFs.readFile,
      rm: writeFs.rm,
      search: writeFs.search,
      snapshot: workspace.snapshot,
      startSession: async (options) => {
        const paths = options?.paths?.length ? options.paths : [""]
        if (options?.materializeSources !== false) await Promise.all(paths.map(path => materializeSources({ path })))
        const startSandboxSession: unknown = Reflect.get(workspace, Symbol.for("vitehub.workspace.start-sandbox-session"))
        const session = options?.host
          ? await startOverlayWorkspaceSession(resolvedDefinition, writeWorkspace, options)
          : typeof startSandboxSession === "function"
          ? await (startSandboxSession as (target: Workspace, options?: WorkspaceSessionOptions) => Promise<WorkspaceSession>)(writeWorkspace, options)
          : await startOverlayWorkspaceSession(resolvedDefinition, writeWorkspace, options)
        return withSessionSourceGuards(session)
      },
      stat: writeFs.stat,
      sync: async (options) => {
        const { syncWorkspaceSources } = await import("./sync.ts")
        return await syncWorkspaceSources(resolvedDefinition, syncStore, options)
      },
      writeFile: writeFs.writeFile,
    }, sourceRequestExecution)
    workspaceReplacementWrites.set(writeWorkspace, replacementWrites)
    workspaceReplacementWrites.set(writeFs, replacementWrites)
    const createWriteTools = (options?: WritableWorkspaceFacadeToolOptions) => createWorkspaceTools(writeWorkspace as never, {
      broadSearchPaths: options?.broadSearchPaths,
      cwd: options?.cwd,
      maxShellCalls: options?.maxShellCalls,
      maxOutputLength: options?.maxOutputLength,
      operations: {
        list: options?.list,
        materialize: options?.materialize ?? true,
        read: options?.read,
        search: options?.search,
        write: writeOperations(options),
      },
      sourceRequests: options?.sourceRequests,
      timeout: options?.timeout,
    })
    const writeTools = createWriteTools() as WorkspaceWriteToolSet
    writeTools.inspect = createTools as WorkspaceWriteToolSet["inspect"]
    writeTools.none = (() => ({})) as WorkspaceWriteToolSet["none"]
    writeTools.write = createWriteTools as WorkspaceWriteToolSet["write"]
    // Bind delegated methods to their original receiver, including custom class instances.
    const baseHistory = workspace.history
    const writableHistory: WritableWorkspaceFacade["history"] = {
      ...history,
      // Writes that only some Stores have. They need the complete Workspace, as a commit does.
      ...(baseHistory.merge ? { merge: async (options: WorkspaceMergeOptions) => {
        requireCompleteHistory()
        return await baseHistory.merge!(forwardWorkspaceHistoryMerge(options, async (commitOptions, apply) => {
          const validator = createWorkspaceHistory(resolvedDefinition, {
            ...overlayStore,
            history: { ...createWorkspaceHistoryReader(workspace.history, true), commit: apply },
          }, sourceView)
          return await validator.commit(commitOptions)
        }))
      } } : {}),
      ...(baseHistory.openPullRequest ? { openPullRequest: async (options: WorkspaceOpenPullRequestOptions) => { requireCompleteHistory(); return await baseHistory.openPullRequest!(options) } } : {}),
      deleteRef: async (options: WorkspaceHistoryDeleteRefOptions) => {
        requireCompleteHistory()
        return await baseHistory.deleteRef(options)
      },
      commit: commitHistory,
      checkpoint: baseHistory.checkpoint.bind(baseHistory),
      rebase,
    }
    const writableWorkspace: WritableWorkspaceFacade<Name> = {
      ...workspace,
      async capabilities() {
        const capabilities = await workspace.capabilities()
        return { ...capabilities, retainedHistory: capabilities.retainedHistory === true && (!selectedWorkspaceScope || selectedWorkspaceScope.all) }
      },
      diff: writeWorkspace.diff,
      fs: writeFs,
      history: writableHistory,
      materializeSources,
      snapshot: writeWorkspace.snapshot,
      startSession: writeWorkspace.startSession,
      sync: writeWorkspace.sync,
      tools: writeTools,
    }
    sourceSyncStores.set(writableWorkspace.fs, (childDefinition) => {
      // Only the same Source binding retains its sync authority through a
      // parent view. Renamed or replaced bindings must pass the parent's guard.
      const guardDefinition = {
        ...sourceViewDefinition,
        sources: Object.fromEntries(Object.entries(sourceViewDefinition.sources ?? {}).filter(([key, source]) => {
          const resolvedSource = resolvedDefinition.sources?.[key]
          return childDefinition.name !== resolvedDefinition.name
            || !sameWorkspaceSourceBinding(key, resolvedSource, childDefinition.sources?.[key])
            || !normalizeWorkspaceSource(key, resolvedSource ?? source).sync
        })),
      }
      const guard = createWorkspaceSourceView(guardDefinition, overlayStore, { reuseStartupSnapshots: true })
      const backing = createWritableFacadeStore(workspace, childDefinition)
      // The child's sync holds the backing queue. Check every enclosing view
      // without entering that queue again or stripping file provenance.
      const guarded: WorkspaceStore = {
        ...backing,
        async readFile(path) {
          await guard.assertWritableCurrentPath(normalizeWorkspacePath(path))
          return await backing.readFile(path)
        },
        async writeFile(path, file) {
          await guard.assertWritableCurrentPath(normalizeWorkspacePath(path))
          await backing.writeFile(path, file)
        },
        async mkdir(path, options) {
          await guard.assertWritableCurrentPath(normalizeWorkspacePath(path))
          await backing.mkdir(path, options)
        },
        async rm(path, options) {
          await guard.assertWritableCurrentPath(normalizeWorkspacePath(path))
          await backing.rm(path, options)
        },
      }
      registerWorkspaceStoreAlias(guarded, syncStore)
      return guarded
    })
    attachWorkspaceMetadataTarget(writableWorkspace, () => createWorkspaceMetadataTarget(overlayStore, resolvedDefinition.name))
    forwardWorkspaceStoreTarget(workspace, writableWorkspace)

    return {
      definition: resolvedDefinition,
      workspace: writableWorkspace,
    }
  }

  const readonlyWorkspace: ReadonlyWorkspaceFacade<Name> & Partial<Pick<Workspace, "startSession">> = {
    fs,
    history,
    tools,
  }
  attachWorkspaceMetadataTarget(readonlyWorkspace, () => createWorkspaceMetadataTarget(overlayStore, resolvedDefinition.name))
  forwardWorkspaceStoreTarget(workspace, readonlyWorkspace)
  const starter = workspaceSessionStarter(workspace)
  if (starter) {
    readonlyWorkspace.startSession = async options => await starter.startSession(options)
  }

  return {
    definition: resolvedDefinition,
    workspace: readonlyWorkspace,
  }
}

async function resolveWorkspaceSource(
  definition: WorkspaceDefinition,
  key: string,
  input: WorkspaceSourceInput,
  options: WorkspaceSourceResolutionOptions,
): Promise<WorkspaceSourceInput | undefined> {
  const declared = normalizeWorkspaceSource(key, input)
  const source = declared.source
  if (!source.resolve) return selectedScopeIntersectsSource(options.selectedWorkspaceScope, declared) ? input : undefined

  const context: WorkspaceSourceResolutionContext<object, string> = {
    ...Object.fromEntries(options.invocation.context.entries()),
    invocation: options.invocation,
    selectedWorkspaceScope: options.selectedWorkspaceScope,
    source: {
      key,
      mountPath: declared.mountPath,
    },
    workspace: {
      name: definition.name,
      rootDir: definition.rootDir,
      sourceRootDir: definition.sourceRootDir,
    },
  }
  const resolve = source.resolve as WorkspaceSourceResolver<object, string>
  const resolved = await resolve(context)
  if (!resolved) return undefined

  const resolvedSource = withResolvedSourceRuntimeDefaults(applyResolvedWorkspaceSourceBinding(input, resolved))
  // Normalization carries policy from every enclosing binding.
  if (source.skills === false) resolvedSource.skills = false
  const normalized = normalizeWorkspaceSource(key, resolvedSource)
  if (!selectedScopeIntersectsSource(options.selectedWorkspaceScope, normalized)) return undefined

  const result = copyWorkspaceSourceMetadata(resolvedSource, {
    ...resolvedSource,
    fingerprint: {
      source: resolvedSource.fingerprint,
      sourceResolution: {
        selectedWorkspaceScope: options.selectedWorkspaceScope
          ? {
              all: options.selectedWorkspaceScope.all,
              name: options.selectedWorkspaceScope.name,
              paths: options.selectedWorkspaceScope.paths,
              role: options.selectedWorkspaceScope.role,
              sources: options.selectedWorkspaceScope.sources,
            }
          : undefined,
      },
    },
  })
  sourceBindingLineage.set(result, typeof input === "object" ? sourceBindingLineage.get(input) ?? input : input)
  return result
}

function applyResolvedWorkspaceSourceBinding(input: WorkspaceSourceInput, source: WorkspaceSource): WorkspaceSource {
  if (!isPlainRecord(input)) return source
  const next: WorkspaceSource = { ...source }
  copyWorkspaceSourceMetadata(source, next)
  if (!("source" in input)) {
    return next
  }
  copyDefinedWorkspaceBindingOption(next, input, "cache")
  copyDefinedWorkspaceBindingOption(next, input, "materialize")
  copyDefinedWorkspaceBindingOption(next, input, "mount")
  copyDefinedWorkspaceBindingOption(next, input, "sync")
  copyDefinedWorkspaceBindingOption(next, input, "validate")
  return next
}

function copyDefinedWorkspaceBindingOption<TKey extends "cache" | "materialize" | "mount" | "sync" | "validate">(
  target: WorkspaceSource,
  input: Record<string, unknown>,
  key: TKey,
) {
  if (Object.hasOwn(input, key) && input[key] !== undefined) {
    target[key] = input[key] as never
  }
}

function withResolvedSourceRuntimeDefaults(source: WorkspaceSource): WorkspaceSource {
  const mount = ownSourceOption(source, "mount")
  if (ownSourceOption(source, "materialize") || mount && typeof mount === "object" && ownSourceOption(mount, "materialize")) {
    return source
  }
  if (ownSourceOption(source, "sync")) return source
  return copyWorkspaceSourceMetadata(source, { ...source, materialize: "lazy" })
}

function isSourcePath(definition: WorkspaceDefinition, path: string): boolean {
  if (isWorkspaceMetadataPath(path)) return false
  return resolveWorkspacePath(definition, path).type === "source"
}

async function sourceViewHasPath(definition: WorkspaceDefinition, sourceView: ReturnType<typeof createWorkspaceSourceView>, path: string): Promise<boolean> {
  if (!sourcePathIntersects(definition, normalizeWorkspacePath(path))) return false
  try {
    return await sourceView.exists(path)
  }
  catch {
    return false
  }
}

function sourcePathIntersects(definition: WorkspaceDefinition, path: string): boolean {
  if (isWorkspaceMetadataPath(path)) return sourceDescriptorPathIntersects(definition, path)
  return normalizeWorkspaceSources(definition.sources)
    .filter(source => source.materialize !== "none")
    .some(source => pathIntersects(source.mountPath, path))
}

function isWorkspaceMetadataPath(path: string): boolean {
  const normalized = normalizeWorkspacePath(path)
  return normalized === ".vitehub" || normalized.startsWith(".vitehub/")
}

function sourceDescriptorPathIntersects(definition: WorkspaceDefinition, path: string): boolean {
  const normalized = normalizeWorkspacePath(path)
  return normalizeWorkspaceSources(definition.sources)
    .some(source => source.requestDescriptor && pathIntersects(workspaceSourceRequestDescriptorPath(source.key), normalized))
}

function isLazySourcePath(definition: WorkspaceDefinition, path: string): boolean {
  const normalized = normalizeWorkspacePath(path)
  return normalizeWorkspaceSources(definition.sources)
    .filter(source => source.materialize === "lazy" || source.materialize === "startup")
    .some(source => pathIntersects(source.mountPath, normalized))
}

function isUnchangedStartupSourcePath(
  definition: WorkspaceDefinition,
  resolvedDefinition: WorkspaceDefinition,
  path: string,
): boolean {
  const resolved = resolveWorkspacePath(resolvedDefinition, path)
  if (resolved.type === "source") {
    return resolved.materialize === "startup"
      && resolvedDefinition.sources?.[resolved.sourceKey] === definition.sources?.[resolved.sourceKey]
  }
  return normalizeWorkspaceSources(resolvedDefinition.sources).some(source =>
    !source.mountPath
    && source.materialize === "startup"
    && resolvedDefinition.sources?.[source.key] === definition.sources?.[source.key],
  )
}

function searchQueryTargetsSource(definition: WorkspaceDefinition, query: WorkspaceSearchQuery): boolean {
  const paths = query.paths?.length ? query.paths : [query.cwd || ""]
  return paths.every(path => isSourcePath(definition, path))
}

function filterBaseEntries(definition: WorkspaceDefinition, entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return entries.filter(entry => !isSourcePath(definition, entry.path))
}

function filterBaseHits(definition: WorkspaceDefinition, hits: WorkspaceSearchHit[]): WorkspaceSearchHit[] {
  return hits.filter(hit => !isSourcePath(definition, hit.path))
}

function createScopedSourceViewDefinition(
  definition: WorkspaceDefinition,
  scope: WorkspaceSelectedScope | undefined,
): WorkspaceDefinition {
  if (!scope || scope.all) return definition
  const sources: Record<string, WorkspaceSourceInput> = {}
  for (const source of normalizeWorkspaceSources(definition.sources)) {
    sources[source.key] = scopedWorkspaceSource(source, scope)
  }
  return { ...definition, sources }
}

function scopedWorkspaceSource(
  source: ReturnType<typeof normalizeWorkspaceSources>[number],
  scope: WorkspaceSelectedScope,
): WorkspaceSource {
  const scopedLivePaths: Record<string, string> | undefined = source.livePaths ? {} : undefined
  syncScopedLivePaths(scopedLivePaths, source.livePaths, scope)
  const scoped: WorkspaceSource = {
    ...source.source,
    ...(scopedLivePaths
      ? {
          async prepare(ctx) {
            await prepareWorkspaceSource(source.source, ctx)
            syncScopedLivePaths(scopedLivePaths, source.livePaths, scope)
          },
        }
      : {}),
    ...(source.source.getItems
      ? {
          getItems: async ctx => (await source.source.getItems!(ctx))
            .filter(item => selectedScopeCanRead(scope, sourceItemWorkspacePath(source, item.path || item.key))),
        }
      : {}),
    getKeys: async ctx => (await source.source.getKeys(ctx))
      .filter(key => selectedScopeCanRead(scope, sourceItemWorkspacePath(source, key))),
    getItem: async (key, ctx) => {
      const path = sourceItemWorkspacePath(source, key)
      if (!selectedScopeCanRead(scope, path)) {
        throw workspaceError(`[vitehub] Workspace file does not exist: ${path}.`)
      }
      return await source.source.getItem(key, ctx)
    },
    ...(source.source.getMeta
      ? {
          getMeta: async (key, ctx) => {
            if (!selectedScopeCanRead(scope, sourceItemWorkspacePath(source, key))) return undefined
            return await source.source.getMeta!(key, ctx)
          },
        }
      : {}),
  }
  if (!source.requestDescriptor || selectedScopeCanRead(scope, workspaceSourceRequestDescriptorPath(source.key))) {
    copyWorkspaceSourceMetadata(source.source, scoped)
  }
  if (scopedLivePaths) markLiveWorkspaceSource(scoped, scopedLivePaths)
  return scoped
}

function syncScopedLivePaths(target: Record<string, string> | undefined, source: Record<string, string> | undefined, scope: WorkspaceSelectedScope) {
  if (!target || !source) return
  for (const path of Object.keys(target)) delete target[path]
  for (const [path, value] of Object.entries(source)) {
    if (selectedScopeCanRead(scope, path)) target[path] = value
  }
}

function sourceItemWorkspacePath(
  source: ReturnType<typeof normalizeWorkspaceSources>[number],
  sourcePath: string,
): string {
  const normalized = normalizeWorkspacePath(sourcePath)
  return normalizeWorkspacePath(source.mountPath ? `${source.mountPath}/${normalized}` : normalized)
}

function selectedScopeCanRead(scope: WorkspaceSelectedScope | undefined, path: string): boolean {
  if (!scope || scope.all) return true
  const normalized = normalizeWorkspacePath(path)
  return Boolean(scope.paths?.some(prefix => pathContains(normalizeWorkspacePath(prefix), normalized)))
}

function selectedScopeCanSee(scope: WorkspaceSelectedScope | undefined, path: string): boolean {
  if (!scope || scope.all) return true
  const normalized = normalizeWorkspacePath(path)
  return Boolean(scope.paths?.some(prefix => pathIntersects(normalizeWorkspacePath(prefix), normalized)))
}

function filterScopedEntries(scope: WorkspaceSelectedScope | undefined, entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return entries.filter(entry => selectedScopeCanSee(scope, entry.path))
}

function filterScopedHits(scope: WorkspaceSelectedScope | undefined, hits: WorkspaceSearchHit[]): WorkspaceSearchHit[] {
  return hits.filter(hit => selectedScopeCanRead(scope, hit.path))
}

function mergeEntries(base: WorkspaceEntry[], source: WorkspaceEntry[]): WorkspaceEntry[] {
  const entries = new Map<string, WorkspaceEntry>()
  for (const entry of base) entries.set(entry.path, entry)
  for (const entry of source) entries.set(entry.path, entry)
  return [...entries.values()].sort((left, right) => left.path.localeCompare(right.path))
}

function mergeHits(base: WorkspaceSearchHit[], source: WorkspaceSearchHit[]): WorkspaceSearchHit[] {
  const seen = new Set<string>()
  return [...base, ...source].filter((hit) => {
    const key = `${hit.path}:${hit.line}:${hit.column}:${hit.text}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function selectedScopeIntersectsSource(
  scope: WorkspaceSelectedScope | undefined,
  source: ReturnType<typeof normalizeWorkspaceSources>[number],
): boolean {
  if (!scope || scope.all) return true
  if (scope.sources?.includes(source.key)) return true
  const sourcePaths = source.requestOnly
    ? [workspaceSourceRequestDescriptorPath(source.key)]
    : source.probeKeys?.length
      ? source.probeKeys.map(key => [source.mountPath, key].filter(Boolean).join("/"))
      : [source.mountPath]
  return Boolean(scope.paths?.some(path => sourcePaths.some(sourcePath => pathIntersects(path, sourcePath))))
}

function pathContains(container: string, path: string): boolean {
  return !container || path === container || path.startsWith(`${container}/`)
}

function pathIntersects(left: string, right: string): boolean {
  return pathContains(left, right) || pathContains(right, left)
}
