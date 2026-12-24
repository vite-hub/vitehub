import type { RateLimitCapabilities } from "../capabilities.ts"
import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"
import type { RateLimitAlgorithm } from "../types.ts"

const algorithmNames: readonly RateLimitAlgorithm[] = ["fixed-window", "sliding-window", "token-bucket"]

export function rateLimitAlgorithmsOf(capabilities: Pick<RateLimitCapabilities, RateLimitAlgorithm>): readonly RateLimitAlgorithm[] {
  return algorithmNames.filter(name => capabilities[name])
}

/** Whole seconds until a counter allows the next request. A call that is limited always waits at least 1 second. */
export function retryAfterSeconds(milliseconds: number): number {
  return Math.max(1, Math.ceil(milliseconds / 1_000))
}

export function assertWindowTimestamp(resetAt: number, driver: string): number {
  if (!Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0045({ message: `[vitehub] ${driver} Rate Limit window end must be a positive timestamp at most 8640000000000000 milliseconds.` })
  }
  return resetAt
}

export function slidingWindowRetryAt(
  hits: readonly { at: number, cost: number }[],
  admitted: number,
  cost: number,
  limit: number,
  windowMs: number,
  fallback: number,
  head = 0,
): number {
  let freed = 0
  for (let i = head; i < hits.length; i++) {
    const hit = hits[i]!
    freed += hit.cost
    if (admitted - freed + cost <= limit) return hit.at + windowMs
  }
  return fallback
}
