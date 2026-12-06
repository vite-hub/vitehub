import type { Durability, DurabilityContext } from "@vite-hub/runtime/durability"

/** What the build passes to `rateLimitDurability()`. */
export interface RateLimitDurabilityInput {
  driver: string
}

const memory: Durability = {
  primitive: "rate-limit",
  store: "memory",
  scope: "process",
  reason: "Counters live in the memory of this process. Each instance counts on its own.",
  fix: "Use a shared default KV store, such as Redis or a Postgres Default Database, with the `kv` driver.",
}

/**
 * The durability of Rate Limit counters, from the driver. The `kv` driver counts in the default KV store when that
 * store is a database, Redis, or Upstash store, and falls back to memory otherwise.
 */
export function rateLimitDurability(input: RateLimitDurabilityInput, context: DurabilityContext): Durability[] {
  if (input.driver === "durable-object") {
    return [{
      primitive: "rate-limit",
      store: "cloudflare-durable-object",
      scope: "shared",
      reason: "One Durable Object for each Rate Limit name and key counts every request, so every Worker isolate and location shares one exact counter.",
    }]
  }
  if (input.driver === "cloudflare-binding") {
    return [{
      primitive: "rate-limit",
      store: "cloudflare",
      scope: "process",
      reason: "The Workers Rate Limiting binding counts 10s and 1m windows in each Worker isolate, so calls can pass the limit (https://github.com/cloudflare/developer-platform/issues/123). Other windows count in the Durable Object.",
      fix: "Remove `rateLimit.driver` to count every window in the default `durable-object` driver, one exact counter that every Worker isolate shares.",
    }]
  }
  if (input.driver !== "kv") return [memory]
  const kv = context.find("kv")
  if (!kv || !/^(?:database|redis|upstash)\b/.test(kv.store)) {
    return [{ ...memory, reason: `The default KV store is ${kv ? kv.store : "off"}, so counters live in the memory of this process.` }]
  }
  return [{
    primitive: "rate-limit",
    store: `kv (${kv.store})`,
    scope: kv.scope,
    reason: `Counters in the default KV store. ${kv.reason}`,
    ...(kv.fix ? { fix: kv.fix } : {}),
  }]
}
