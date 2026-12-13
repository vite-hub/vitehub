import { Miniflare } from "miniflare"
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest"

import { cloudflareCapabilities } from "../../src/capabilities.ts"
import { normalizeBlobOptions } from "../../src/config.ts"
import { createDriver } from "../../src/drivers/cloudflare.ts"
import { clearActiveCloudflareEnv, setActiveCloudflareEnv, setBlobRuntimeConfig } from "../../src/runtime/state.ts"
import { blob } from "../../src/runtime/storage.ts"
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

it("copies bytes and metadata through the Node dev runner's R2 binding", async () => {
  setBlobRuntimeConfig(normalizeBlobOptions(undefined, { dev: true, env: {}, hosting: "cloudflare" }))
  onTestFinished(() => setBlobRuntimeConfig(false))
  const bytes = new Uint8Array([0, 128, 255])
  const options = { cacheControl: "max-age=60", contentType: "application/octet-stream", metadata: { owner: "ada" } }
  const [putError] = await blob.put("source.bin", bytes, options)
  expect(putError).toBeUndefined()

  const [error, copy] = await blob.copy("source.bin", "target.bin")

  expect(error).toBeUndefined()
  expect(copy).toMatchObject({ ...options, pathname: "target.bin", size: bytes.length })
  const [readError, file] = await storage.get("target.bin")
  expect(readError).toBeUndefined()
  expect(await file?.arrayBuffer()).toEqual(bytes.buffer)
})
