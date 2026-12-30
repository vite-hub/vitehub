/**
 * The Agent consumes a cursor before a run and commits it after success.
 * While a turn runs, the store keeps its cursor as `running`. If the host stops, only the retry of that turn resumes it.
 * A failed delete leaves a tombstone that survives a process restart.
 */
import { resolve } from "node:path"
import { interruptedChatRetrySuffix } from "./chat-reply.ts"
import { openProviderSessionDatabase } from "./provider-session-database.ts"
import type { PartitionedProviderSessionStore, ProviderResumeState } from "./provider-run-cleanup.ts"
import { isProviderSessionCursorRecord, providerNativeThreadId, providerSessionCursorRecordKey, type ProviderSessionCursorRecord } from "./provider-session-cursor.ts"

type SessionDatabase = Awaited<ReturnType<typeof openProviderSessionDatabase>>

const providerSessionStores = new Map<string, Promise<SessionDatabase>>()
const invalidatedProviderSessions = new WeakMap<SessionDatabase, Set<string>>()

function providerSessionCursorRecord(status: "ready" | "running", state: ProviderResumeState, provider: string): ProviderSessionCursorRecord {
  return { [providerSessionCursorRecordKey]: status, provider, ...(state.instructions === undefined ? {} : { instructions: state.instructions }), value: state.cursor }
}

function providerSessionStore(path: string): Promise<SessionDatabase> {
  const resolvedPath = resolve(path)
  let store = providerSessionStores.get(resolvedPath)
  if (!store) {
    store = openProviderSessionDatabase(resolvedPath).catch((error) => {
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
  let invalidatedSessions = invalidatedProviderSessions.get(store)
  if (!invalidatedSessions) {
    invalidatedSessions = new Set()
    invalidatedProviderSessions.set(store, invalidatedSessions)
  }
  const invalidate = async () => {
    invalidatedSessions.add(sessionKey)
    await store.set(sessionKey, { [providerSessionCursorRecordKey]: "invalidated" })
    await store.delete(sessionKey)
    invalidatedSessions.delete(sessionKey)
  }
  const running = (state: ProviderResumeState, messageId: string) => ({
    ...providerSessionCursorRecord("running", state, provider),
    retryMessageId: `${messageId}${interruptedChatRetrySuffix}`,
  })
  let consumed: { previous: unknown, replacement: unknown } | undefined
  const consume = async (messageId?: string): Promise<ProviderResumeState | undefined> => {
    consumed = undefined
    if (invalidatedSessions.has(sessionKey)) {
      await invalidate()
      return undefined
    }
    let state: ProviderResumeState | undefined
    await store.take(sessionKey, storedCursor => {
      const record = isProviderSessionCursorRecord(storedCursor) ? storedCursor : undefined
      if (record?.[providerSessionCursorRecordKey] === "invalidated") return undefined
      if (record?.provider !== undefined && record.provider !== provider) {
        consumed = { previous: storedCursor, replacement: undefined }
        return undefined
      }
      if (record?.[providerSessionCursorRecordKey] === "running" && (!messageId || record.retryMessageId !== messageId)) return record
      const cursor = providerNativeThreadId(storedCursor)
      if (cursor === undefined) return undefined
      state = { cursor, ...(typeof record?.instructions === "string" ? { instructions: record.instructions } : {}) }
      consumed = { previous: storedCursor, replacement: messageId ? running(state, messageId) : undefined }
      return consumed.replacement
    })
    return state
  }
  return {
    async begin(state, messageId) {
      await store.set(sessionKey, running(state, messageId))
    },
    async commit(state) {
      await store.set(sessionKey, providerSessionCursorRecord("ready", state, provider))
      invalidatedSessions.delete(sessionKey)
    },
    consume,
    async restore() {
      if (!consumed) return
      const { previous, replacement } = consumed
      await store.take(sessionKey, current => JSON.stringify(current) === JSON.stringify(replacement) ? previous : current)
      consumed = undefined
    },
    invalidate,
  }
}
