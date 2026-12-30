import { kvRateLimitDriver } from "../drivers/kv.ts"
import { memoryRateLimitDriver } from "../drivers/memory.ts"
import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"
import { createRateLimiter } from "../limiter.ts"
import { resolveKVRateLimitDriver } from "../internal/kv-provider.ts"
import { declaredRateLimitPolicy, resolvedRateLimitPolicyKey } from "../policy.ts"

import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import type { RateLimitKVStorage } from "../drivers/kv.ts"
import type { RateLimiter, RateLimitRuntimeConfig, ResolvedRateLimitPolicy } from "../types.ts"

/** The KV store of the `kv` driver. The generated Nitro plugin passes it from `@vite-hub/kv`. */
export interface RateLimitKVRuntime {
  /** The KV driver that the store uses in this process, for example `getKVStoreDriver()` of `@vite-hub/kv`. */
  driver: () => Promise<string>
  storage: RateLimitKVStorage
  /** The KV store name, for the boot log. */
  store: string
}

let runtimeConfig: RateLimitRuntimeConfig = { driver: "memory" }
let prerendering = false
let kvRuntime: RateLimitKVRuntime | undefined
let activeDriver: Promise<RateLimitRuntimeConfig["driver"]> | undefined
let resolvedKVDriver: RateLimitRuntimeConfig["driver"] | undefined
const runtimeLimiters = new Map<string, Map<string, RateLimiter>>()
const maxCloudflareLimitersPerBinding = 256
let cloudflareLimiters = new WeakMap<object, Map<string, RateLimiter>>()

function limiters(): Map<string, Map<string, RateLimiter>> {
  const test = getViteHubTestMode()
  return test ? test.backend("rate-limit", () => new Map<string, Map<string, RateLimiter>>()) : runtimeLimiters
}

/** `kv` needs the KV store of the app in `kv`. Other drivers ignore it. */
export function setRateLimitRuntimeConfig(config: RateLimitRuntimeConfig, kv?: RateLimitKVRuntime, prerender = false): void {
  runtimeConfig = config
  prerendering = prerender
  kvRuntime = kv
  activeDriver = undefined
  resolvedKVDriver = undefined
  runtimeLimiters.clear()
  cloudflareLimiters = new WeakMap()
}

export function isRateLimitPrerender(): boolean {
  return prerendering
}

/** In app tests, Rate Limit counts in memory for the current test, whatever the host. */
export function getRateLimitRuntimeConfig(): RateLimitRuntimeConfig {
  return getViteHubTestMode() ? { driver: "memory", policies: runtimeConfig.policies } : runtimeConfig
}

function requireKVRuntime(): RateLimitKVRuntime {
  if (kvRuntime) return kvRuntime
  throw rateLimitErrorDiagnostics.RATE_LIMIT_R0047({ message: "[vitehub] The kv Rate Limit driver needs KV. Enable KV in the app, or pass a KV store to setRateLimitRuntimeConfig()." })
}

async function resolveKVDriver(kv: RateLimitKVRuntime, memoryFallback: boolean): Promise<RateLimitRuntimeConfig["driver"]> {
  const driver = await kv.driver()
  if (resolveKVRateLimitDriver(driver) === "kv") {
    console.info(`[vitehub] Rate Limit counts in the KV store "${kv.store}" (${driver}). Every server process that uses this store shares the counts.`)
    return "kv"
  }
  if (!memoryFallback) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_KV_RUNTIME_STORE_UNSUPPORTED({ message: `[vitehub] The kv Rate Limit driver needs a KV store that every server process shares, but the KV store "${kv.store}" uses ${driver}, which has no shared atomic increment.` })
  }
  console.warn(`[vitehub] Rate Limit counts in the memory of this process, because the KV store "${kv.store}" uses ${driver}, which has no shared atomic increment. Each server process allows the full limit. Configure a Redis KV store or use a Postgres Database to share the counts.`)
  return "memory"
}

/**
 * The driver that counts in this process. For `kv`, the first call asks KV for its configured driver
 * and prints the choice: `kv` with a shared driver. Another driver fails, or counts in `memory` with `memoryFallback`.
 * The generated Nitro plugin calls it at boot.
 */
export async function resolveRateLimitDriver(): Promise<RateLimitRuntimeConfig["driver"]> {
  const { driver, memoryFallback = false } = getRateLimitRuntimeConfig()
  if (driver !== "kv") return driver
  if (activeDriver) return await activeDriver
  const pending = resolveKVDriver(requireKVRuntime(), memoryFallback)
  activeDriver = pending
  void pending.then((resolved) => {
    if (activeDriver === pending) resolvedKVDriver = resolved
  }, () => undefined)
  void pending.catch(() => {
    if (activeDriver === pending) activeDriver = undefined
  })
  return await pending
}

/** The driver that counts in this process, or `undefined` while `kv` has not asked its store yet. It never throws. */
export function getResolvedRateLimitDriver(): RateLimitRuntimeConfig["driver"] | undefined {
  const { driver } = getRateLimitRuntimeConfig()
  return driver === "kv" ? resolvedKVDriver : driver
}

/** The Rate Limiter of one name and policy in this process. `kv` limiters share their counters through KV. */
export function getRuntimeRateLimiter(driver: "kv" | "memory", name: string, policy: ResolvedRateLimitPolicy): RateLimiter {
  const all = limiters()
  let policies = all.get(name)
  const key = resolvedRateLimitPolicyKey(policy)
  const existing = policies?.get(key)
  if (existing) return existing

  const config = getRateLimitRuntimeConfig()
  const limiter = createRateLimiter({ ...declaredRateLimitPolicy(policy), driver: driver === "kv" ? kvRateLimitDriver({ namespace: config.namespace, storage: requireKVRuntime().storage }) : memoryRateLimitDriver(), name })
  if (!policies) {
    policies = new Map()
    all.set(name, policies)
  }
  policies.set(key, limiter)
  return limiter
}

/** Caches Cloudflare Rate Limiters per binding object with a bounded map per binding. */
export function getCachedCloudflareRateLimiter(binding: object, key: string, create: () => RateLimiter): RateLimiter {
  let entries = cloudflareLimiters.get(binding)
  const existing = entries?.get(key)
  if (existing) {
    if (entries!.size >= maxCloudflareLimitersPerBinding) {
      entries!.delete(key)
      entries!.set(key, existing)
    }
    return existing
  }
  const limiter = create()
  if (!entries) {
    entries = new Map()
    cloudflareLimiters.set(binding, entries)
  }
  else if (entries.size >= maxCloudflareLimitersPerBinding) {
    const oldest = entries.keys().next().value
    if (oldest !== undefined) entries.delete(oldest)
  }
  entries.set(key, limiter)
  return limiter
}

/** Lists each policy used by this name in this process. */
export function listRuntimeRateLimiters(name: string): RateLimiter[] {
  return [...limiters().get(name)?.values() ?? []]
}
