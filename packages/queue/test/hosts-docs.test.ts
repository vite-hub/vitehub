import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareQueueCapabilities, localQueueCapabilities, netlifyQueueCapabilities, postgresQueueCapabilities, vercelQueueCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/queue/hosts.md", import.meta.url), {
    Cloudflare: cloudflareQueueCapabilities,
    Local: localQueueCapabilities,
    Netlify: netlifyQueueCapabilities,
    Postgres: postgresQueueCapabilities,
    Vercel: vercelQueueCapabilities,
  })
})
