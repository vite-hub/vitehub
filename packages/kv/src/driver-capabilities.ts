import { cloudflareCapabilities, databaseCapabilities, denoKVCapabilities, fsLiteCapabilities, redisCapabilities, upstashCapabilities } from "./capabilities.ts"

import type { KVCapabilities } from "./capabilities.ts"
import type { KVDriver } from "./types.ts"

const capabilitiesByDriver: Record<KVDriver, KVCapabilities> = {
  "cloudflare": cloudflareCapabilities,
  "database": databaseCapabilities,
  "deno-kv": denoKVCapabilities,
  "fs-lite": fsLiteCapabilities,
  "redis": redisCapabilities,
  "upstash": upstashCapabilities,
}

export function kvDriverCapabilities(driver: KVDriver): KVCapabilities {
  return capabilitiesByDriver[driver]
}
