import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareCapabilities } from "../src/runtime/cloudflare-capabilities.ts"
import { openWorkflowCapabilities } from "../src/runtime/drivers.ts"
import { inlineWorkflowCapabilities } from "../src/runtime/inline.ts"
import { vercelCapabilities } from "../src/runtime/vercel.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/workflows/hosts.md", import.meta.url), {
    Cloudflare: cloudflareCapabilities,
    Inline: inlineWorkflowCapabilities,
    OpenWorkflow: openWorkflowCapabilities,
    Vercel: vercelCapabilities,
  })
})
