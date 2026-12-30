import { workspaceStoreCapabilities } from "./capabilities.ts"
import { createBasicWorkspaceSession } from "../session/basic.ts"
import { attachWorkspaceSourceRequestExecution, createWorkspaceSourceRequestExecution } from "../sources/request-execution.ts"
import { normalizeWorkspaceSources } from "../sources/config.ts"
import { createWorkspaceSourceView } from "../sources/view.ts"
import { createWorkspaceStoreFromProvider } from "../storage/provider.ts"
import { forwardWorkspaceRevisionMaterializer } from "../storage/materialization.ts"
import { forwardWorkspaceStoreTarget } from "../storage/target.ts"
import { attachWorkspaceReplacement } from "../storage/replacement.ts"
import { createWorkspaceMetadataTarget, workspaceInternalMetadataCapability, attachWorkspaceMetadataTarget } from "../storage/metadata-target.ts"
import { assertPublicWorkspaceMetaKey } from "../storage/metadata-keys.ts"
import { dropCachedPartitionStore, getCachedPartitionStore, getCachedWorkspaceStore, peekCachedPartitionStore } from "./workspace-cache.ts"
import { trackStagedWrites } from "./request-scope.ts"
import { createWorkspaceHistory } from "./history.ts"
import { assertWorkspacePartition, workspaceStorePartitions } from "./partitions.ts"
import type {
  Workspace,
  WorkspaceDefinition,
  WorkspaceSession,
  WorkspaceStore,
} from "./types.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"

type WorkspaceWithDefinitionSync = Workspace & {
  __workspaceDefinitionSyncKey?: object
  __syncWorkspaceDefinition?: (abortSignal?: AbortSignal) => Promise<void>
}

function getStore(definition: WorkspaceDefinition, partition?: string): WorkspaceStore {
  if (partition === undefined) return getCachedWorkspaceStore(definition, () => trackStagedWrites(createWorkspaceStoreFromProvider(definition)))
  const partitions = workspaceStorePartitions(getStore(definition), definition.name)
  return getCachedPartitionStore(definition, partition, () => {
    const store = partitions.open(assertWorkspacePartition(partition))
    trackStagedWrites(store)
    return store
  })
}

/** With `partition`, the Workspace reads and writes only that partition, and mounts, materializes, and syncs no Definition Sources. */
export function createWorkspace(definition: WorkspaceDefinition, options: { reuseStartupSnapshots?: boolean, partition?: string } = {}): Workspace {
  const store = getStore(definition, options.partition)
  const sourceDefinition = options.partition === undefined ? definition : { ...definition, sources: {} }
  const files = createWorkspaceSourceView(sourceDefinition, store, options)

  const metadata = createWorkspaceMetadataTarget(store, definition.name)
  const rebaseStore = files.requireRebaseGrants(async options => await store.rebase?.(options))
  const workspace: Workspace = {
    name: definition.name,
    history: createWorkspaceHistory(definition, store, files, options.partition),
    storeCapabilities: workspaceStoreCapabilities(store),
    async capabilities() {
      return workspaceStoreCapabilities(store)
    },
    async sync(options) {
      const { syncWorkspaceSources } = await import("../sources/sync.ts")
      return await syncWorkspaceSources(sourceDefinition, store, options)
    },
    async materializeSources(options) {
      return await files.materializeSources(options)
    },
    async getMeta(key) {
      return await store.getMeta?.(key)
    },
    async setMeta(key, value, capability?: typeof workspaceInternalMetadataCapability) {
      const metadataKey = capability === workspaceInternalMetadataCapability ? key : assertPublicWorkspaceMetaKey(key)
      await store.setMeta?.(metadataKey, value)
    },
    async readFile(path, options) {
      return await files.readFile(path, options)
    },
    async writeFile(path, content, options) {
      return await files.writeFile(path, content, options)
    },
    async list(path, options) {
      return await files.list(path, options)
    },
    async glob(pattern, options) {
      return await files.glob(pattern, options)
    },
    async search(query) {
      return await files.search(query)
    },
    async stat(path) {
      return await files.stat(path)
    },
    async exists(path) {
      return await files.exists(path)
    },
    async mkdir(path, options) {
      await files.mkdir(path, options)
    },
    async rm(path, options) {
      await files.rm(path, options)
    },
    async snapshot(options) {
      return await store.snapshot(options)
    },
    async rebase(options) {
      if (!store.rebase) throw workspaceErrorDiagnostics.WORKSPACE_R0026({ message: "[vitehub] Workspace Store does not support rebasing." })
      const grants = []
      for (const path of options?.takeRemote ?? []) grants.push(await files.assertWritable(path))
      await rebaseStore(grants, options)
    },
    async diff(options) {
      return await store.diff(options)
    },
    async startSession(options): Promise<WorkspaceSession> {
      const host = options?.host
      if (host) {
        const { createHostedWorkspaceSession } = await import("../session/host.ts")
        return await createHostedWorkspaceSession(workspace, { ...options, host })
      }

      return await createBasicWorkspaceSession(workspace, options)
    },
    async listPartitions(options) {
      return await workspaceStorePartitions(getStore(definition), definition.name).list(options)
    },
    async deletePartition(partition) {
      const partitions = workspaceStorePartitions(getStore(definition), definition.name)
      assertWorkspacePartition(partition)
      await (peekCachedPartitionStore(definition, partition) ?? partitions.open(partition)).delete()
      dropCachedPartitionStore(definition, partition)
    },
  }

  attachWorkspaceMetadataTarget(workspace, () => metadata)
  attachWorkspaceReplacement(workspace, files.replacePath)
  forwardWorkspaceStoreTarget(store, workspace)
  if (!normalizeWorkspaceSources(sourceDefinition.sources).some(source => source.requestDescriptor || source.livePaths)) {
    forwardWorkspaceRevisionMaterializer(store, workspace)
  }

  // SAFETY: This module owns the private synchronization member attached to its Workspace facade.
  const synchronizedWorkspace = workspace as WorkspaceWithDefinitionSync
  synchronizedWorkspace.__workspaceDefinitionSyncKey = definition
  if (options.partition === undefined) {
    synchronizedWorkspace.__syncWorkspaceDefinition = async (abortSignal) => {
      const { syncWorkspaceDefinition } = await import("../lifecycle.ts")
      await syncWorkspaceDefinition(definition, store, abortSignal)
    }
  }

  return attachWorkspaceSourceRequestExecution(workspace, createWorkspaceSourceRequestExecution(sourceDefinition))
}
