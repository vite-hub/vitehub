import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { cloudflareRateLimitCapabilities, durableObjectRateLimitCapabilities, kvRateLimitCapabilities, memoryRateLimitCapabilities } from "../capabilities.ts"
import { isCloudflareRateLimitWindow } from "../integrations/cloudflare.ts"
import { getResolvedRateLimitDriver } from "../runtime/state.ts"

import type { RateLimitCapabilities } from "../capabilities.ts"
import type { ResolvedRateLimitPolicy } from "../types.ts"

const pending = "The Rate Limit driver is not known yet. A `kv` Rate Limit learns its driver at the first check."

export const unresolvedRateLimitCapabilities: RateLimitCapabilities = defineDriverCapabilities("custom", {
  cost: false,
  exactCost: false,
  "fixed-window": false,
  peek: false,
  refund: false,
  reset: false,
  "sliding-window": false,
  "token-bucket": false,
}, {
  cost: pending,
  exactCost: pending,
  "fixed-window": pending,
  peek: pending,
  refund: pending,
  reset: pending,
  "sliding-window": pending,
  "token-bucket": pending,
})

export function rateLimitHandleCapabilities(policy: ResolvedRateLimitPolicy): RateLimitCapabilities {
  const driver = getResolvedRateLimitDriver()
  if (driver === undefined) return unresolvedRateLimitCapabilities
  if (driver === "cloudflare-binding") return isCloudflareRateLimitWindow(policy.windowMs) ? cloudflareRateLimitCapabilities : durableObjectRateLimitCapabilities
  if (driver === "durable-object") return durableObjectRateLimitCapabilities
  return driver === "kv" ? kvRateLimitCapabilities : memoryRateLimitCapabilities
}
