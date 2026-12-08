import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareCapabilities, memoryCapabilities, postgresCapabilities, redisCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/realtime/hosts.md", import.meta.url), {
    Cloudflare: cloudflareCapabilities,
    Memory: memoryCapabilities,
    Postgres: postgresCapabilities,
    Redis: redisCapabilities,
  })
})
