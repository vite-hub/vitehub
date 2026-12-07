import * as v from "valibot"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { isRateLimitDurableObjectNamespace, rateLimitDurableObject, rateLimitDurableObjectBinding } from "./drivers/durable-object.ts"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"
import { getRateLimitRuntimeConfig, listRuntimeRateLimiters, resolveRateLimitDriver } from "./runtime/state.ts"

import type { RateLimitDurableObjectStub } from "./drivers/durable-object.ts"
import type { RateLimitCounterScope, RateLimitRuntimeConfig } from "./types.ts"
import type { Duration } from "@vite-hub/runtime"

type RateLimitRuntimeDriver = RateLimitRuntimeConfig["driver"]

/** Counter of one key for one policy. `peekRateLimit()` reads it without consuming a token. */
export interface RateLimitCounterSnapshot {
  limit: number
  remaining: number
  /** End of the current window in epoch milliseconds. Absent when the key has no active counter. */
  resetAt?: number
  used: number
  window: Duration
  windowMs: number
}

interface RateLimitCounterTarget {
  key: string
  name: string
  provider: RateLimitRuntimeDriver
}

export type RateLimitPeekInspection =
  | (RateLimitCounterTarget & {
    /** One entry for each policy that requests used with this name. Usually one. */
    counters: RateLimitCounterSnapshot[]
    /** Where the counter lives. A `process` counter exists only in the current server process. */
    scope: RateLimitCounterScope
    status: "known"
  })
  | (RateLimitCounterTarget & { reason: string, status: "unavailable" | "unsupported" | "unused" })

export type RateLimitResetInspection =
  | (RateLimitCounterTarget & { scope: RateLimitCounterScope, status: "reset" })
  | (RateLimitCounterTarget & { reason: string, status: "unavailable" | "unsupported" })

const cloudflareRateLimitCounterUnsupportedReason = "The Cloudflare Rate Limiting binding of the cloudflare-binding driver exposes only limit(), which consumes a token. It cannot read or reset a counter. It checks a local cached count and shares updates asynchronously within each location, so calls can pass the limit. Remove rateLimit.driver to count in the durable-object driver, which can."

const unusedReason = "No request used this Rate Limit in this process since it started, so no counter exists."
const unusedKVReason = "No request used this Rate Limit in this process since it started, so this process does not know its window. Other processes can still have a counter."

function unavailableReason(cause: unknown): string {
  return `The Rate Limit driver failed: ${cause instanceof Error ? cause.message : String(cause)}`
}

function assertTarget(name: string, key: string): void {
  if (!v.is(v.string(), name) || !name.trim()) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0039({ message: "[vitehub] Rate Limit name must be a non-empty string." })
  }
  if (!v.is(v.string(), key) || !key) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0039({ message: "[vitehub] Rate Limit key must be a non-empty string." })
  }
}

const missingDurableObjectReason = `The Worker has no ${rateLimitDurableObjectBinding} Durable Object binding. Build the app for the Cloudflare host and deploy it with the generated Wrangler config.`

async function counterTarget(name: string, key: string): Promise<RateLimitCounterTarget> {
  assertTarget(name, key)
  name = name.trim()
  const driver = await resolveRateLimitDriver()
  const provider = driver === "cloudflare-binding" && getRateLimitRuntimeConfig().durableObjectPolicies?.includes(name) ? "durable-object" : driver
  return { key, name, provider }
}

function durableObjectFor(target: RateLimitCounterTarget): RateLimitDurableObjectStub | undefined {
  const binding = getActiveCloudflareEnv()?.[rateLimitDurableObjectBinding]
  if (!isRateLimitDurableObjectNamespace(binding)) return
  return rateLimitDurableObject(binding, getRateLimitRuntimeConfig().namespace, target.name, target.key)
}

function windowDuration(windowMs: number): Duration {
  if (windowMs % 86_400_000 === 0) return `${windowMs / 86_400_000}d`
  if (windowMs % 3_600_000 === 0) return `${windowMs / 3_600_000}h`
  if (windowMs % 60_000 === 0) return `${windowMs / 60_000}m`
  return windowMs % 1_000 === 0 ? `${windowMs / 1_000}s` : `${windowMs}ms`
}

async function peekDurableObject(target: RateLimitCounterTarget): Promise<RateLimitPeekInspection> {
  const counter = durableObjectFor(target)
  if (!counter) return { ...target, reason: missingDurableObjectReason, status: "unavailable" }
  try {
    const windows = await counter.windows()
    const counters = windows.map(window => ({
      limit: window.limit,
      remaining: Math.max(0, window.limit - window.admitted),
      resetAt: window.resetAt,
      used: window.admitted + window.rejected,
      window: windowDuration(window.windowMs),
      windowMs: window.windowMs,
    }))
    return { ...target, counters, scope: "global", status: "known" }
  }
  catch (error) {
    return { ...target, reason: unavailableReason(error), status: "unavailable" }
  }
}

async function resetDurableObject(target: RateLimitCounterTarget): Promise<RateLimitResetInspection> {
  const counter = durableObjectFor(target)
  if (!counter) return { ...target, reason: missingDurableObjectReason, status: "unavailable" }
  try {
    await counter.reset()
    return { ...target, scope: "global", status: "reset" }
  }
  catch (error) {
    return { ...target, reason: unavailableReason(error), status: "unavailable" }
  }
}

/**
 * Reads the counter of one key without consuming a token. The result reports `unsupported` when the configured
 * provider cannot read counters, and `unused` when no request used the Rate Limit in this process.
 */
export async function peekRateLimit(name: string, key: string): Promise<RateLimitPeekInspection> {
  const target = await counterTarget(name, key)
  if (target.provider === "durable-object") return await peekDurableObject(target)
  if (target.provider === "cloudflare-binding") return { ...target, reason: cloudflareRateLimitCounterUnsupportedReason, status: "unsupported" }
  const limiters = listRuntimeRateLimiters(target.name)
  if (limiters.length === 0) return { ...target, reason: target.provider === "kv" ? unusedKVReason : unusedReason, status: "unused" }
  const counters: RateLimitCounterSnapshot[] = []
  for (const limiter of limiters) {
    const result = await limiter.peek({ key })
    if (result.status === "unsupported") return { ...target, reason: result.reason, status: "unsupported" }
    if (result.status === "unavailable") return { ...target, reason: unavailableReason(result.cause), status: "unavailable" }
    counters.push({
      limit: result.limit,
      remaining: result.remaining,
      ...(result.resetAt === undefined ? {} : { resetAt: result.resetAt }),
      used: result.used,
      window: limiter.policy.window,
      windowMs: result.windowMs,
    })
  }
  return { ...target, counters, scope: limiters[0]!.capabilities.scope, status: "known" }
}

/**
 * Deletes the counter of one key, so the next request starts a new window. A key without a counter also returns
 * `reset`. The result reports `unsupported` when the configured provider cannot reset counters.
 */
export async function resetRateLimit(name: string, key: string): Promise<RateLimitResetInspection> {
  const target = await counterTarget(name, key)
  if (target.provider === "durable-object") return await resetDurableObject(target)
  if (target.provider === "cloudflare-binding") return { ...target, reason: cloudflareRateLimitCounterUnsupportedReason, status: "unsupported" }
  const limiters = listRuntimeRateLimiters(target.name)
  if (limiters.length === 0 && target.provider === "kv") return { ...target, reason: unusedKVReason, status: "unsupported" }
  for (const limiter of limiters) {
    const result = await limiter.reset({ key })
    if (result.status === "unsupported") return { ...target, reason: result.reason, status: "unsupported" }
    if (result.status === "unavailable") return { ...target, reason: unavailableReason(result.cause), status: "unavailable" }
  }
  return { ...target, scope: limiters[0]?.capabilities.scope ?? "process", status: "reset" }
}
