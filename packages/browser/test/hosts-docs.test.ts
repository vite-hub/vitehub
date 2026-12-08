import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cdpBrowserCapabilities, cloudflareBrowserCapabilities, localBrowserCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/browser/hosts.md", import.meta.url), {
    CDP: cdpBrowserCapabilities,
    Cloudflare: cloudflareBrowserCapabilities,
    Local: localBrowserCapabilities,
  })
})
