import { cloudflareRateLimitCapabilities } from "../../src/capabilities.ts"
import { cloudflareRateLimitDriver } from "../../src/drivers/cloudflare.ts"
import { createRateLimiter } from "../../src/index.ts"
import { defineRateLimitConformanceSuite } from "./spec.ts"

import type { CloudflareRateLimitBinding } from "../../src/drivers/cloudflare.ts"

function fakeBinding(limit: number): CloudflareRateLimitBinding {
  const counts = new Map<string, number>()
  return {
    async limit({ delta = 1, key }) {
      const count = counts.get(key) ?? 0
      if (count >= limit) return { success: false }
      counts.set(key, count + delta)
      return { success: true }
    },
  }
}

defineRateLimitConformanceSuite({
  advance: () => {},
  capabilities: cloudflareRateLimitCapabilities,
  counts: false,
  create: options => createRateLimiter({ ...options, driver: cloudflareRateLimitDriver({ binding: fakeBinding(options.limit) }), name: "conformance" }),
  exactCost: false,
  name: "cloudflare",
  slidingExact: false,
  windowReset: false,
})
