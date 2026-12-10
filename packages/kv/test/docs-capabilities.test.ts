import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareCapabilities, databaseCapabilities, denoKVCapabilities, fsLiteCapabilities, redisCapabilities, upstashCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/kv/hosts.md", import.meta.url), {
    Cloudflare: cloudflareCapabilities,
    Database: databaseCapabilities,
    "Deno KV": denoKVCapabilities,
    "fs-lite": fsLiteCapabilities,
    Redis: redisCapabilities,
    Upstash: upstashCapabilities,
  })
})
