import { parseDelay, parseDuration, toResultError } from "@vite-hub/runtime"
import { runtimeErrorDiagnostics } from "@vite-hub/runtime/internal/error-diagnostics"

import type { DelayInput, Duration, Result } from "@vite-hub/runtime"

/** `delay`, `retention` and `dedupeFor` in seconds, as the providers take them. */
export interface QueueTimes {
  dedupeSeconds?: number
  delaySeconds?: number
  retentionSeconds?: number
}

/**
 * Reads `delay` and `retention` of a send. `delay` is a duration such as `"1m"` or a `Date`. `retention` is a
 * duration. A number returns `RUNTIME_DURATION_INVALID` with the fix for seconds, the unit of the old API. An invalid
 * `Date` returns `RUNTIME_DELAY_INVALID`. Pass `"ceil"` for a provider that takes whole seconds, so a job never runs
 * earlier than the caller asked.
 */
export function readQueueTimes(options: { dedupeFor?: Duration, delay?: DelayInput, retention?: Duration }, round?: "ceil"): Result<QueueTimes, "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"> {
  const seconds = (milliseconds: number) => round === "ceil" ? Math.ceil(milliseconds / 1000) : milliseconds / 1000
  try {
    const delaySeconds = options.delay === undefined ? undefined : seconds(parseDelay(options.delay, { legacyUnit: "s", option: "delay" }))
    const retentionSeconds = options.retention === undefined ? undefined : seconds(parseDuration(options.retention, "retention", undefined, "s"))
    const dedupeSeconds = options.dedupeFor === undefined ? undefined : seconds(parseDuration(options.dedupeFor, "dedupeFor", undefined, "s"))
    return [undefined, {
      ...(dedupeSeconds === undefined ? {} : { dedupeSeconds }),
      ...(delaySeconds === undefined ? {} : { delaySeconds }),
      ...(retentionSeconds === undefined ? {} : { retentionSeconds }),
    }]
  }
  catch (error) {
    if (runtimeErrorDiagnostics.RUNTIME_DURATION_INVALID.is(error) || runtimeErrorDiagnostics.RUNTIME_DELAY_INVALID.is(error)) return [toResultError(error), undefined]
    throw error
  }
}
