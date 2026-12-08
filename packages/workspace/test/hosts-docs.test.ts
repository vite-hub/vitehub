import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { blobDatabaseStoreCapabilities, cloudflareStoreCapabilities, githubStoreCapabilities, localStoreCapabilities, memoryStoreCapabilities, vercelStoreCapabilities } from "../src/capabilities.ts"

it("matches the hosts page to the Workspace Store capabilities", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/workspace/hosts.md", import.meta.url), {
    Local: localStoreCapabilities,
    Memory: memoryStoreCapabilities,
    Database: blobDatabaseStoreCapabilities,
    GitHub: githubStoreCapabilities,
    Cloudflare: cloudflareStoreCapabilities,
    Vercel: vercelStoreCapabilities,
  })
})
