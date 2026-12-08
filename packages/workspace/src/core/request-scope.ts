import type { AsyncLocalStorage } from "node:async_hooks"

import { registerRunScope } from "@vite-hub/runtime/internal/run-scope"

import { workspaceStoreDiscard } from "../storage/discard.ts"
import { replaceStorePath } from "../storage/replacement.ts"
import type { WorkspaceStoreDiscardCarrier } from "../storage/discard.ts"
import type { WorkspaceStore } from "./types.ts"

interface WorkspaceRequest {
  staged: Set<WorkspaceStore>
}

type DiscardableStore = WorkspaceStore & Required<WorkspaceStoreDiscardCarrier>

const runtimeGlobal = globalThis as typeof globalThis & Record<symbol, unknown>
const storageKey = Symbol.for("vitehub.workspace.request")
const operationKey = Symbol.for("vitehub.workspace.operation")
const writersKey = Symbol.for("vitehub.workspace.writers")
const outsideRequest: WorkspaceRequest = { staged: new Set() }

function requestStorage(): AsyncLocalStorage<WorkspaceRequest> | undefined {
  const existing: unknown = runtimeGlobal[storageKey]
  // SAFETY: Only this module sets the key, to an AsyncLocalStorage of Workspace requests.
  if (existing) return existing as AsyncLocalStorage<WorkspaceRequest>
  const Storage = globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncLocalStorage
  if (!Storage) return
  const storage = new Storage<WorkspaceRequest>()
  runtimeGlobal[storageKey] = storage
  return storage
}

function operationStorage(): AsyncLocalStorage<Set<WorkspaceStore>> | undefined {
  const existing: unknown = runtimeGlobal[operationKey]
  // SAFETY: Only this module sets the key, to an AsyncLocalStorage of the Stores that one operation staged.
  if (existing) return existing as AsyncLocalStorage<Set<WorkspaceStore>>
  const Storage = globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncLocalStorage
  if (!Storage) return
  const storage = new Storage<Set<WorkspaceStore>>()
  runtimeGlobal[operationKey] = storage
  return storage
}

function writers(): WeakMap<WorkspaceStore, Set<WorkspaceRequest>> {
  // SAFETY: Only this module sets the key, to this WeakMap.
  return (runtimeGlobal[writersKey] ??= new WeakMap()) as WeakMap<WorkspaceStore, Set<WorkspaceRequest>>
}

function isDiscardable(store: WorkspaceStore): store is DiscardableStore {
  return typeof (store as WorkspaceStoreDiscardCarrier)[workspaceStoreDiscard] === "function"
}

const stagingMethods = ["mkdir", "rebase", "removeEmptyDirectory", "rm", "setMeta", "writeFile", "writeFileConditional", "writeFileStream", "writeFiles", replaceStorePath] as const

/**
 * Records which request stages writes in a Store that keeps them until `snapshot()`, for every caller of the Store:
 * Workspace methods, Source materialization, and sync. Other Stores write through and are returned as they are.
 */
export function trackStagedWrites(store: WorkspaceStore): WorkspaceStore {
  if (!isDiscardable(store)) return store
  for (const name of stagingMethods) {
    const method: unknown = store[name]
    if (typeof method !== "function") continue
    Reflect.set(store, name, (...args: unknown[]) => {
      const request = requestStorage()?.getStore() ?? outsideRequest
      operationStorage()?.getStore()?.add(store)
      if (request !== outsideRequest) request.staged.add(store)
      const staged = writers().get(store)
      if (staged) staged.add(request)
      else writers().set(store, new Set([request]))
      return Reflect.apply(method, store, args)
    })
  }
  const snapshot = store.snapshot
  store.snapshot = async (options) => {
    const result = await Reflect.apply(snapshot, store, [options])
    writers().delete(store)
    return result
  }
  return store
}

async function discardRequestWrites(request: WorkspaceRequest, stores: Set<WorkspaceStore>): Promise<void> {
  for (const store of stores) {
    const staged = writers().get(store)
    if (staged?.size !== 1 || !staged.has(request) || !isDiscardable(store)) continue
    writers().delete(store)
    await store[workspaceStoreDiscard]()
  }
}

export async function runWorkspaceResultOperation<T>(run: () => Promise<T>): Promise<T> {
  const request = requestStorage()?.getStore()
  if (!request) return await run()
  const storage = operationStorage()
  if (!storage) return await run()
  const operation = new Set<WorkspaceStore>()
  try {
    return await storage.run(operation, run)
  }
  catch (error) {
    try {
      await discardRequestWrites(request, operation)
    }
    catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Workspace operation and staged-write cleanup failed.")
    }
    throw error
  }
}

/**
 * Runs one request. When it throws, each Store that only this request staged writes in since its last snapshot drops
 * them, so a later snapshot cannot commit them. Facades that hold the Store see the same branch as a new request.
 */
export async function runWorkspaceRequest<T>(next: () => T): Promise<Awaited<T>> {
  const storage = requestStorage()
  if (!storage) return await next()
  const request: WorkspaceRequest = { staged: new Set() }
  try {
    return await storage.run(request, next)
  }
  catch (error) {
    await discardRequestWrites(request, request.staged)
    throw error
  }
}

registerRunScope(runWorkspaceRequest)
