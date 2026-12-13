import { Miniflare } from "miniflare"
import { afterAll, beforeAll } from "vitest"

import { cloudflareCapabilities } from "../../src/capabilities.ts"
import { createDriver } from "../../src/drivers/cloudflare.ts"
import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "../../src/runtime/state.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { defineBlobConformance, defineBlobRoundTrips } from "./spec.ts"

import type { BlobStorage } from "../../src/types.ts"

let miniflare: Miniflare
let storage: BlobStorage

beforeAll(async () => {
  miniflare = new Miniflare({ modules: true, r2Buckets: ["BLOB"], script: "export default { fetch: () => new Response(null) }" })
  setActiveCloudflareEnv({ BLOB: await miniflare.getR2Bucket("BLOB") })
  storage = createBlobStorage(createDriver({
    accessKeyId: "access-key",
    accountId: "account",
    binding: "BLOB",
    bucketName: "conformance",
    driver: "cloudflare",
    secretAccessKey: "secret-key",
  }), "default", { images: false })
}, 60_000)

afterAll(async () => {
  clearActiveCloudflareEnv()
  await miniflare?.dispose()
})

defineBlobRoundTrips(cloudflareCapabilities, () => storage, { signedLinksReachable: false })
defineBlobConformance(cloudflareCapabilities, () => storage)
