import fc from "fast-check"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createDriver } from "../src/drivers/cloudflare-native.ts"
import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "../src/runtime/state.ts"
import { createBlobStorage } from "../src/storage.ts"

const storage = createBlobStorage(createDriver({ binding: "BLOB", driver: "cloudflare" }), "default", { images: false })
let miniflare: Miniflare

beforeAll(async () => {
  miniflare = new Miniflare({ modules: true, r2Buckets: ["BLOB"], script: "export default { fetch: () => new Response(null) }" })
  setActiveCloudflareEnv({ BLOB: await miniflare.getR2Bucket("BLOB") })
}, 60_000)

afterAll(async () => {
  clearActiveCloudflareEnv()
  await miniflare.dispose()
})

it("writes a stream through the Node R2 binding only at the declared length (#6945)", async () => {
  let index = 0
  await fc.assert(fc.asyncProperty(
    fc.array(fc.uint8Array({ maxLength: 64 }), { maxLength: 6 }),
    fc.constantFrom(0, -1, 1),
    fc.boolean(),
    async (chunks, delta, overwrite) => {
      const pathname = `streams/${index++}.bin`
      const bytes = Buffer.concat(chunks)
      const declared = Math.max(0, bytes.length + delta)
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
          controller.close()
        },
      })
      const [error, object] = await storage.put(pathname, stream, { contentLength: String(declared), overwrite })
      const [readError, file] = await storage.get(pathname)
      expect(readError).toBeUndefined()
      if (declared === bytes.length) {
        expect(error).toBeUndefined()
        expect(object?.size).toBe(bytes.length)
        expect(await file?.arrayBuffer()).toEqual(Uint8Array.from(bytes).buffer)
      }
      else {
        expect(error).toMatchObject({ code: "BLOB_OPERATION_FAILED", cause: { code: "BLOB_PUT_STREAM_INVALID" } })
        expect(file).toBeNull()
      }
    },
  ), propertyRuns())
}, 60_000)

it.each([true, false])("preserves bytes from a reused stream chunk (overwrite: %s)", async (overwrite) => {
  const chunk = new Uint8Array(2)
  let pulls = 0
  const stream = new ReadableStream({
    pull(controller) {
      chunk.fill(++pulls)
      controller.enqueue(chunk)
      if (pulls === 3) controller.close()
    },
  }, { highWaterMark: 0 })
  const pathname = `reused-${overwrite}.bin`

  const [putError] = await storage.put(pathname, stream, { contentLength: "6", overwrite })
  expect(putError).toBeUndefined()
  const [readError, file] = await storage.get(pathname)
  expect(readError).toBeUndefined()
  expect(await file?.arrayBuffer()).toEqual(Uint8Array.of(1, 1, 2, 2, 3, 3).buffer)
})

it("keeps the previous R2 object on an invalid stream or a failed condition", async () => {
  const path = "replace.txt"
  const [putError, original] = await storage.put(path, "old")
  expect(putError).toBeUndefined()
  expect(original?.etag).toBeTruthy()
  const options = { contentLength: "3", ifMatch: original?.etag }

  const [short] = await storage.put(path, new Blob(["ab"]).stream(), options)
  expect(short?.cause).toMatchObject({ code: "BLOB_PUT_STREAM_INVALID" })
  const [conflict] = await storage.put(path, new Blob(["abc"]).stream(), { contentLength: "3", overwrite: false })
  expect(conflict?.code).toBe("BLOB_CONFLICT")
  expect(await (await storage.get(path))[1]?.text()).toBe("old")

  const [replaceError] = await storage.put(path, new Blob(["abc"]).stream(), options)
  expect(replaceError).toBeUndefined()
  expect(await (await storage.get(path))[1]?.text()).toBe("abc")
})
