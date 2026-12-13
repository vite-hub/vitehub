/**
 * The Agent consumes a cursor before a run and commits it after success.
 * Keep the existing SQLite format so a Driver can switch back to T3.
 * A failed delete leaves a tombstone that survives a process restart.
 */
import { resolve } from "node:path"
import { createSqliteProviderRuntimeSessionStore, type ProviderRuntimeSessionStore, type ThreadId } from "@t3tools/provider-runtime"
import type { PartitionedProviderSessionStore, ProviderResumeState } from "./provider-run-cleanup.ts"
import { isProviderSessionCursorRecord, providerSessionCursorRecordKey, type ProviderSessionCursorRecord } from "./provider-session-cursor.ts"

const providerSessionStores = new Map<string, Promise<ProviderRuntimeSessionStore>>()
const invalidatedProviderSessions = new WeakMap<ProviderRuntimeSessionStore, Set<ThreadId>>()

function providerSessionCursorRecord(state: ProviderResumeState, provider: string): ProviderSessionCursorRecord {
  return { [providerSessionCursorRecordKey]: "ready", provider, ...(state.instructions === undefined ? {} : { instructions: state.instructions }), value: state.cursor }
}

function providerSessionStore(path: string): Promise<ProviderRuntimeSessionStore> {
  const resolvedPath = resolve(path)
  let store = providerSessionStores.get(resolvedPath)
  if (!store) {
    store = createSqliteProviderRuntimeSessionStore(resolvedPath).catch((error) => {
      providerSessionStores.delete(resolvedPath)
      throw error
    })
    providerSessionStores.set(resolvedPath, store)
  }
  return store
}

export async function openProviderSessionStore(
  path: string,
  sessionKey: string,
  provider: string,
): Promise<PartitionedProviderSessionStore> {
  const store = await providerSessionStore(path)
  // SAFETY: The provider runtime treats thread IDs as opaque non-empty storage keys.
  const persistedThreadId = sessionKey as ThreadId
  let invalidatedSessions = invalidatedProviderSessions.get(store)
  if (!invalidatedSessions) {
    invalidatedSessions = new Set()
    invalidatedProviderSessions.set(store, invalidatedSessions)
  }
  const invalidate = async () => {
    invalidatedSessions.add(persistedThreadId)
    await store.set(persistedThreadId, { [providerSessionCursorRecordKey]: "invalidated" })
    await store.delete(persistedThreadId)
    invalidatedSessions.delete(persistedThreadId)
  }
  const consume = async (): Promise<ProviderResumeState | undefined> => {
    if (invalidatedSessions.has(persistedThreadId)) {
      await invalidate()
      return undefined
    }
    const storedCursor = await store.get(persistedThreadId)
    if (isProviderSessionCursorRecord(storedCursor) && storedCursor[providerSessionCursorRecordKey] === "invalidated") {
      await invalidate()
      return undefined
    }
    const resumeCursor = isProviderSessionCursorRecord(storedCursor) ? storedCursor.value : storedCursor
    if (resumeCursor === undefined) return undefined
    await invalidate()
    if (isProviderSessionCursorRecord(storedCursor) && storedCursor.provider !== undefined && storedCursor.provider !== provider) return undefined
    const instructions = isProviderSessionCursorRecord(storedCursor) && typeof storedCursor.instructions === "string" ? storedCursor.instructions : undefined
    return { cursor: resumeCursor, ...(instructions === undefined ? {} : { instructions }) }
  }
  return {
    async commit(state) {
      await store.set(persistedThreadId, providerSessionCursorRecord(state, provider))
      invalidatedSessions.delete(persistedThreadId)
    },
    consume,
    invalidate,
  }
}
