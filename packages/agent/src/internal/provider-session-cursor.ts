/**
 * ViteHub wraps opaque session IDs with the provider and instruction digest.
 * Read the nested native ID from snapshots saved before this format.
 */
import { isRuntimeRecord } from "./runtime-type.ts"

/** Marks a provider session cursor that ViteHub stored, so an invalidated cursor is not resumed. */
export const providerSessionCursorRecordKey = "__vitehubProviderSessionCursor"

export interface ProviderSessionCursorRecord {
  /** A `running` record belongs to a turn that did not end. After a host restart, only the retry of that turn resumes it. */
  [providerSessionCursorRecordKey]: "invalidated" | "ready" | "running"
  /** Digest of the Codex developer instructions that started the provider session. */
  instructions?: string
  retryMessageId?: string
  /** The Driver provider that started the session. A record without it resumes under any provider. */
  provider?: string
  value?: unknown
}

export function isProviderSessionCursorRecord(value: unknown): value is ProviderSessionCursorRecord {
  return isRuntimeRecord(value)
    && ["invalidated", "ready", "running"].some(status => value[providerSessionCursorRecordKey] === status)
}

/** Returns the native thread ID in a provider runtime resume cursor, or undefined for an opaque cursor. */
export function providerNativeThreadId(cursor: unknown): string | undefined {
  const value = isProviderSessionCursorRecord(cursor) ? cursor.value : cursor
  if (typeof value === "string") return value
  if (!isRuntimeRecord(value) || !isRuntimeRecord(value.providerThread)) return undefined
  const ref = value.providerThread.nativeThreadRef
  return isRuntimeRecord(ref) && typeof ref.nativeId === "string" ? ref.nativeId : undefined
}
