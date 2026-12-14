/**
 * ViteHub wraps opaque session IDs with the provider and instruction digest.
 * Read the nested native ID from snapshots saved before this format.
 */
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
  if (typeof value === "string") return value
  if (!isRuntimeRecord(value) || !isRuntimeRecord(value.providerThread)) return undefined
  const ref = value.providerThread.nativeThreadRef
  return isRuntimeRecord(ref) && typeof ref.nativeId === "string" ? ref.nativeId : undefined
}
