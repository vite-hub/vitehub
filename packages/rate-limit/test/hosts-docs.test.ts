import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareRateLimitCapabilities, durableObjectRateLimitCapabilities, kvRateLimitCapabilities, memoryRateLimitCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/rate-limit/hosts.md", import.meta.url), {
    "Cloudflare binding": cloudflareRateLimitCapabilities,
    "Durable Object": durableObjectRateLimitCapabilities,
    KV: kvRateLimitCapabilities,
    Memory: memoryRateLimitCapabilities,
  })
})
