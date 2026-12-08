import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { azureCapabilities, cloudflareCapabilities, fsCapabilities, gcsCapabilities, minioCapabilities, netlifyBlobsCapabilities, s3Capabilities, vercelCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the hosts page to the drivers", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/blob/hosts.md", import.meta.url), {
    Azure: azureCapabilities,
    Cloudflare: cloudflareCapabilities,
    fs: fsCapabilities,
    GCS: gcsCapabilities,
    MinIO: minioCapabilities,
    Netlify: netlifyBlobsCapabilities,
    S3: s3Capabilities,
    Vercel: vercelCapabilities,
  })
})
