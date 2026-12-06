import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareCapabilities, inlineWorkflowCapabilities, openWorkflowCapabilities, vercelCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/workflows/hosts.md", import.meta.url), {
    Cloudflare: cloudflareCapabilities,
    Inline: inlineWorkflowCapabilities,
    OpenWorkflow: openWorkflowCapabilities,
    Vercel: vercelCapabilities,
  })
})
