/**
 * The persisted cursor envelope and legacy thread lookup share one SQLite
 * format. Process hosts can remove a thread without loading a provider.
 */
import { existsSync } from "node:fs"
import { isRuntimeRecord } from "./runtime-type.ts"

/** Marks a provider session cursor that ViteHub stored, so an invalidated cursor is not resumed. */
export const providerSessionCursorRecordKey = "__vitehubProviderSessionCursor"

export interface ProviderSessionCursorRecord {
  [providerSessionCursorRecordKey]: "invalidated" | "ready"
  /** Digest of the Codex developer instructions that started the provider session. */
  instructions?: string
  /** The Driver provider that started the session. A record without it resumes under any provider. */
  provider?: string
  value?: unknown
}

export function isProviderSessionCursorRecord(value: unknown): value is ProviderSessionCursorRecord {
  return isRuntimeRecord(value)
    && (value[providerSessionCursorRecordKey] === "invalidated" || value[providerSessionCursorRecordKey] === "ready")
}

/** Returns the native thread ID in a provider runtime resume cursor, or undefined for an opaque cursor. */
export function providerNativeThreadId(cursor: unknown): string | undefined {
  const value = isProviderSessionCursorRecord(cursor) ? cursor.value : cursor
  if (!isRuntimeRecord(value) || !isRuntimeRecord(value.providerThread)) return undefined
  const ref = value.providerThread.nativeThreadRef
  return isRuntimeRecord(ref) && typeof ref.nativeId === "string" ? ref.nativeId : undefined
}

export async function deleteStoredProviderSession(path: string, threadId: string): Promise<void> {
  if (!existsSync(path)) return
  const { DatabaseSync } = await import("node:sqlite")
  const database = new DatabaseSync(path)
  try {
    database.exec("PRAGMA busy_timeout = 5000")
    const table = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 't3_provider_runtime_sessions'").get()
    if (!table) return
    database.prepare("DELETE FROM t3_provider_runtime_sessions WHERE json_valid(thread_id) AND json_extract(thread_id, '$[3]') = ?").run(threadId)
  }
  finally {
    database.close()
  }
}
