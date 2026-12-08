import { createServer } from "node:http"

import { afterAll, beforeAll, vi } from "vitest"

import { vercelCapabilities } from "../../src/capabilities.ts"
import { createDriver } from "../../src/drivers/vercel-bundled.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { defineBlobConformance } from "./spec.ts"

import type { AddressInfo } from "node:net"
import type { BlobStorage } from "../../src/types.ts"

const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").searchParams.get("pathname") ?? "conformance/a.txt"
  request.resume()
  request.on("end", () => {
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify({
      contentDisposition: "inline",
      contentType: "text/plain",
      downloadUrl: `https://store.private.blob.vercel-storage.com/${pathname}?download=1`,
      etag: "\"conformance\"",
      key: "conformance-key",
      pathname,
      uploadId: "conformance-upload",
      url: `https://store.private.blob.vercel-storage.com/${pathname}`,
    }))
  })
})
let storage: BlobStorage

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  vi.stubEnv("VERCEL_BLOB_API_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  storage = createBlobStorage(createDriver({ access: "private", driver: "vercel", token: "vercel_blob_rw_store123_conformance" }), "default", { images: false })
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await new Promise(resolve => server.close(resolve))
})

defineBlobConformance(vercelCapabilities, () => storage)
