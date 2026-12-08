import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareScheduleCapabilities, denoScheduleCapabilities, netlifyScheduleCapabilities, processScheduleCapabilities, vercelScheduleCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/schedule/hosts.md", import.meta.url), {
    Cloudflare: cloudflareScheduleCapabilities,
    Deno: denoScheduleCapabilities,
    Netlify: netlifyScheduleCapabilities,
    Process: processScheduleCapabilities,
    Vercel: vercelScheduleCapabilities,
  })
})
