import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { blobDatabaseStoreCapabilities, cloudflareStoreCapabilities, githubStoreCapabilities, localStoreCapabilities, memoryStoreCapabilities, vercelStoreCapabilities } from "../src/core/capabilities.ts"

it("matches the Store table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/workspace/hosts.md", import.meta.url), {
    "Blob + Database": blobDatabaseStoreCapabilities,
    "Cloudflare Artifacts": cloudflareStoreCapabilities,
    GitHub: githubStoreCapabilities,
    Local: localStoreCapabilities,
    Memory: memoryStoreCapabilities,
    "Vercel Blob": vercelStoreCapabilities,
  })
})
