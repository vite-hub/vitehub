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
