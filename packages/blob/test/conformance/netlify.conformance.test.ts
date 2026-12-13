import { createServer } from "node:http"

import { afterAll, beforeAll, expect, it } from "vitest"

import { netlifyBlobsCapabilities } from "../../src/capabilities.ts"
import { uploadFiles } from "../../src/client.ts"
import { createDriver } from "../../src/drivers/netlify-blobs.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { defineBlobConformance } from "./spec.ts"

import type { AddressInfo } from "node:net"
import type { BlobStorage } from "../../src/types.ts"

const server = createServer((request, response) => {
  request.resume()
  request.on("end", () => {
    response.setHeader("etag", "\"conformance\"")
    response.setHeader("netlify-blobs-metadata", Buffer.from("{}").toString("base64"))
    response.end()
  })
})
let storage: BlobStorage

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  globalThis.netlifyBlobsContext = Buffer.from(JSON.stringify({ apiURL: url, edgeURL: url, siteID: "site", token: "token", uncachedEdgeURL: url })).toString("base64")
  storage = createBlobStorage(createDriver({ driver: "netlify-blobs", name: "conformance" }), "default", { images: false })
})

afterAll(async () => {
  globalThis.netlifyBlobsContext = undefined
  await new Promise(resolve => server.close(resolve))
})

defineBlobConformance(netlifyBlobsCapabilities, () => storage)

it("runs the upload hooks once per file when direct uploads fall back to a form", async () => {
  const before: string[] = []
  const completed: string[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const [error, result] = await storage.handleUpload(new Request(input, init), {
      direct: true,
      onBeforeUpload({ pathname }) {
        before.push(pathname)
        return { pathname: `notes/${pathname}` }
      },
      onCompleted({ pathname }) { completed.push(pathname) },
    })
    if (error) throw error
    return Response.json(result)
  }
  const files = [new File(["one"], "one.txt"), new File(["two"], "two.txt")]
  const objects = await uploadFiles("https://example.test/files", files, { direct: true, fetch })
  expect(before).toEqual(["one.txt", "two.txt"])
  expect(completed).toEqual(["notes/one.txt", "notes/two.txt"])
  expect(objects.map(object => object.pathname)).toEqual(completed)
})
