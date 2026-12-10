import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { cdpBrowserCapabilities, cdpSidecarBrowserCapabilities, cloudflareBrowserCapabilities, localBrowserCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/browser/hosts.md", import.meta.url), {
    "CDP": cdpBrowserCapabilities,
    "CDP sidecar": cdpSidecarBrowserCapabilities,
    "Cloudflare": cloudflareBrowserCapabilities,
    "Local": localBrowserCapabilities,
  })
})
