import { parseDuration } from "@vite-hub/runtime"

import type { Duration } from "@vite-hub/runtime"
import type { RateLimitAlgorithm, RateLimitPolicy, ResolvedRateLimitPolicy } from "./types.ts"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"

export const rateLimitAlgorithms: readonly RateLimitAlgorithm[] = ["fixed-window", "sliding-window", "token-bucket"]

export const rateLimitPolicyKeys: ReadonlySet<string> = new Set(["algorithm", "enforcement", "failure", "limit", "window"])

const maxParsedWindowCache = 256
const parsedWindowCache = new Map<string, number>()

export function parseRateLimitWindow(value: Duration): number {
  if (typeof value === "string") {
    const cached = parsedWindowCache.get(value)
    if (cached !== undefined) return cached
  }
  const windowMs = parseDuration(value, "window", "ceil")
  if (windowMs <= 0 || windowMs > 8.64e15) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0032({ message: "[vitehub] Rate Limit window must resolve to milliseconds greater than zero and at most 8640000000000000." })
  }
  if (typeof value === "string") {
    if (parsedWindowCache.size >= maxParsedWindowCache) {
      const oldest = parsedWindowCache.keys().next().value
      if (oldest !== undefined) parsedWindowCache.delete(oldest)
    }
    parsedWindowCache.set(value, windowMs)
  }
  return windowMs
}

export function normalizeRateLimitPolicy(policy: RateLimitPolicy): ResolvedRateLimitPolicy {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0033({ message: "[vitehub] Rate Limit policy must be an object." })
  }
  const limit = Object.hasOwn(policy, "limit") ? policy.limit : undefined
  const duration = Object.hasOwn(policy, "window") ? policy.window : undefined
  const algorithm = Object.hasOwn(policy, "algorithm") ? policy.algorithm : undefined
  const enforcement = Object.hasOwn(policy, "enforcement") ? policy.enforcement : undefined
  const failure = Object.hasOwn(policy, "failure") ? policy.failure : undefined
  if (limit === undefined || !Number.isInteger(limit) || limit <= 0) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0034({ message: "[vitehub] Rate Limit limit must be a positive integer." })
  }
  if (typeof duration !== "string") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0031({ message: `[vitehub] Rate Limit window must be a duration string such as "10s", "1m", "1h", or "1d", not ${typeof duration === "number" ? `the number ${duration}` : `a ${typeof duration}`}.` })
  }
  if (algorithm !== undefined && !rateLimitAlgorithms.includes(algorithm)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_ALGORITHM_INVALID({ message: `[vitehub] Rate Limit algorithm must be ${rateLimitAlgorithms.map(name => `"${name}"`).join(", ")}.` })
  }
  if (enforcement !== undefined && enforcement !== "best-effort" && enforcement !== "strict") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0035({ message: "[vitehub] Rate Limit enforcement must be \"best-effort\" or \"strict\"." })
  }
  if (failure !== undefined && failure !== "allow" && failure !== "deny") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0036({ message: "[vitehub] Rate Limit failure must be \"allow\" or \"deny\"." })
  }

  return {
    algorithm: algorithm ?? "fixed-window",
    enforcement: enforcement ?? "best-effort",
    failure: failure ?? "deny",
    limit,
    window: duration,
    windowMs: parseRateLimitWindow(duration),
  }
}

export function resolvedRateLimitPolicyKey(policy: ResolvedRateLimitPolicy): string {
  return JSON.stringify([policy.algorithm, policy.enforcement, policy.failure, policy.limit, policy.windowMs])
}

export function rateLimitPolicyKey(policy: RateLimitPolicy): string {
  return resolvedRateLimitPolicyKey(normalizeRateLimitPolicy(policy))
}

export function declaredRateLimitPolicy(policy: ResolvedRateLimitPolicy): RateLimitPolicy {
  return {
    ...(policy.algorithm === "fixed-window" ? {} : { algorithm: policy.algorithm }),
    enforcement: policy.enforcement,
    failure: policy.failure,
    limit: policy.limit,
    window: policy.window,
  }
}
