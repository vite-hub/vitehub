import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cloudflareCapabilities, logCapabilities, resendCapabilities, smtpCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/email/hosts.md", import.meta.url), {
    Cloudflare: cloudflareCapabilities,
    Log: logCapabilities,
    Resend: resendCapabilities,
    SMTP: smtpCapabilities,
  })
})
