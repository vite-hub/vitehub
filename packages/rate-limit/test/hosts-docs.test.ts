import { expect, it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareRateLimitCapabilities, durableObjectRateLimitCapabilities, kvRateLimitCapabilities, memoryRateLimitCapabilities, rateLimitAlgorithmsOf } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/rate-limit/hosts.md", import.meta.url), {
    "Cloudflare binding": cloudflareRateLimitCapabilities,
    "Durable Object": durableObjectRateLimitCapabilities,
    KV: kvRateLimitCapabilities,
    Memory: memoryRateLimitCapabilities,
  })
})

it("keeps algorithm lookup available from the capabilities entry", () => {
  expect(rateLimitAlgorithmsOf(memoryRateLimitCapabilities)).toEqual(["fixed-window", "sliding-window", "token-bucket"])
})
