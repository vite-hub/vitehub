import type { RateLimitCapabilities } from "../capabilities.ts"
import type { RateLimitAlgorithm } from "../types.ts"

const algorithmNames: readonly RateLimitAlgorithm[] = ["fixed-window", "sliding-window", "token-bucket"]

export function rateLimitAlgorithmsOf(capabilities: Pick<RateLimitCapabilities, RateLimitAlgorithm>): readonly RateLimitAlgorithm[] {
  return algorithmNames.filter(name => capabilities[name])
}

/** Whole seconds until a counter allows the next request. A call that is limited always waits at least 1 second. */
export function retryAfterSeconds(milliseconds: number): number {
  return Math.max(1, Math.ceil(milliseconds / 1_000))
}
