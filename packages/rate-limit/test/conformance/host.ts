import type { RateLimitCapabilities } from "../../src/capabilities.ts"
import type { RateLimitAlgorithm, RateLimiter } from "../../src/types.ts"

export interface RateLimitConformanceOptions {
  algorithm?: RateLimitAlgorithm
  limit: number
  window: "1m"
}

export interface RateLimitConformanceHost {
  capabilities: RateLimitCapabilities
  counts: boolean
  exactCost: boolean
  create: (options: RateLimitConformanceOptions) => RateLimiter
  advance: (milliseconds: number) => void
  name: string
  slidingExact: boolean
  windowReset: boolean
}
