import type { WorkspaceDefinition, WorkspacePartitionStore, WorkspaceStore } from "./types.ts"

const workspaceStoreCacheKey = Symbol.for("vitehub.workspace.storeCache")
const maxPartitionStores = 64

interface DefinitionStores {
  store?: WorkspaceStore
  partitions: Map<string, WorkspacePartitionStore>
}
type WorkspaceStoreCacheGlobal = typeof globalThis & Record<symbol, WeakMap<WorkspaceDefinition, DefinitionStores> | undefined>

function cacheGlobal(): WorkspaceStoreCacheGlobal {
  // SAFETY: only this module writes this registered symbol on globalThis, always a WeakMap of Definition Stores.
  return globalThis as WorkspaceStoreCacheGlobal
}

function storesByDefinition(): WeakMap<WorkspaceDefinition, DefinitionStores> {
  return cacheGlobal()[workspaceStoreCacheKey] ??= new WeakMap<WorkspaceDefinition, DefinitionStores>()
}

function definitionStores(definition: WorkspaceDefinition): DefinitionStores {
  const cache = storesByDefinition()
  let stores = cache.get(definition)
  if (!stores) {
    stores = { partitions: new Map() }
    cache.set(definition, stores)
  }
  return stores
}

export function getCachedWorkspaceStore(definition: WorkspaceDefinition, create: () => WorkspaceStore): WorkspaceStore {
  const stores = definitionStores(definition)
  return stores.store ??= create()
}

/**
 * Keeps the 64 most recently used partition Stores of a Definition, because each Store holds the files at its head in
 * memory. A handle that holds an evicted Store keeps working, like a second server: the Database is the source of truth.
 */
export function getCachedPartitionStore(definition: WorkspaceDefinition, partition: string, create: () => WorkspacePartitionStore): WorkspacePartitionStore {
  const { partitions } = definitionStores(definition)
  const store = partitions.get(partition) ?? create()
  partitions.delete(partition)
  partitions.set(partition, store)
  if (partitions.size > maxPartitionStores) partitions.delete(partitions.keys().next().value!)
  return store
}

export function peekCachedPartitionStore(definition: WorkspaceDefinition, partition: string): WorkspacePartitionStore | undefined {
  return storesByDefinition().get(definition)?.partitions.get(partition)
}

export function dropCachedPartitionStore(definition: WorkspaceDefinition, partition: string): void {
  storesByDefinition().get(definition)?.partitions.delete(partition)
}

export function invalidateCachedWorkspaceStore(definition: WorkspaceDefinition): void {
  storesByDefinition().delete(definition)
}

export function resetWorkspaceStoreCache(): void {
  cacheGlobal()[workspaceStoreCacheKey] = new WeakMap<WorkspaceDefinition, DefinitionStores>()
}
