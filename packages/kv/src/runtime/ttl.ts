import { parseDuration } from "@vite-hub/runtime"

import type { Duration } from "@vite-hub/runtime"

import { kvErrorDiagnostics } from "../error-diagnostics.ts"

/** The seconds of a KV duration such as `"1h"`. `undefined` when it is not a duration longer than 0, so the caller returns `KV_INVALID_TTL`. */
export function ttlSeconds(ttl: unknown): number | undefined {
  if (typeof ttl !== "string") return
  let seconds: number
  try {
    // SAFETY: parseDuration() checks the text at runtime.
    seconds = parseDuration(ttl as Duration) / 1000
  }
  catch {
    return
  }
  return seconds > 0 && Number.isSafeInteger(Math.ceil(seconds * 1000)) ? seconds : undefined
}

export function requireTtlSeconds(ttl: unknown): number {
  const seconds = ttlSeconds(ttl)
  if (seconds === undefined) throw kvErrorDiagnostics.KV_INVALID_TTL()
  return seconds
}

/** Round the decimal seconds up once, so 2.007 seconds expires after 2007 milliseconds. */
export function ttlMilliseconds(seconds: unknown): number | undefined {
  if (typeof seconds !== "number" || !(seconds > 0) || seconds > Number.MAX_SAFE_INTEGER / 1000) return
  const ms = parseDuration(`${seconds}s`, undefined, "ceil")
  return Number.isSafeInteger(ms) ? ms : undefined
}

export function requireTtlMilliseconds(seconds: unknown): number {
  const ms = ttlMilliseconds(seconds)
  if (ms === undefined) throw kvErrorDiagnostics.KV_INVALID_TTL()
  return ms
}
