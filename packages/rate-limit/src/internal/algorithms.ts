import type { RateLimitCapabilities } from "../capabilities.ts"
import type { RateLimitAlgorithm } from "../types.ts"

const algorithmNames: readonly RateLimitAlgorithm[] = ["fixed-window", "sliding-window", "token-bucket"]

export function rateLimitAlgorithmsOf(capabilities: Pick<RateLimitCapabilities, RateLimitAlgorithm>): readonly RateLimitAlgorithm[] {
  return algorithmNames.filter(name => capabilities[name])
}
