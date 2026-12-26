import { runInNewContext } from "node:vm"

import { BlobNotFoundError, BlobStoreNotFoundError } from "@vercel/blob"
import { beforeEach, describe, expect, it, vi } from "vitest"

const vercel = vi.hoisted(() => ({
  del: vi.fn(),
  get: vi.fn(),
  head: vi.fn(),
  list: vi.fn(),
  put: vi.fn(),
  completeMultipartUpload: vi.fn(),
  createMultipartUpload: vi.fn(),
  uploadPart: vi.fn(),
}))

vi.mock("@vercel/blob", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/blob")>()
  return { ...vercel, BlobNotFoundError: actual.BlobNotFoundError, BlobStoreNotFoundError: actual.BlobStoreNotFoundError }
})

import { createDriver } from "../src/drivers/vercel-bundled.ts"
import { createBlobStorage } from "../src/storage.ts"

const options = { access: "private", driver: "vercel", token: "token" } as const

it("cancels a Vercel read when the body exceeds a stale size", async () => {
  const cancel = vi.fn()
  vercel.head.mockResolvedValueOnce({ size: 1, url: "https://example.private.blob.vercel-storage.com/object.txt" })
  vercel.get.mockResolvedValueOnce({
    blob: { contentType: "text/plain", size: 0 },
    stream: new ReadableStream({ cancel, pull: controller => controller.enqueue(new Uint8Array(4)) }),
  })
  const storage = createBlobStorage(createDriver(options), "default", { images: false })

  expect((await storage.get("object.txt", { maxBytes: 2 }))[0]).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
  expect(cancel).toHaveBeenCalledOnce()
})

describe("Vercel Blob missing errors", () => {
  it.each(["head", "get", "getArrayBuffer", "getStream"] as const)("treats the SDK BlobNotFoundError as a missing object in %s", async operation => {
    expect(new BlobNotFoundError().name).toBe("Error")
    vercel.head.mockRejectedValue(new BlobNotFoundError())
    const driver = createDriver(options)

    await expect(driver[operation]!("missing.txt")).resolves.toBeNull()
  })

  it("does not treat a plain Error with the SDK message as a missing object", async () => {
    const error = new Error("Vercel Blob: The requested blob does not exist")
    vercel.head.mockRejectedValue(error)
    const driver = createDriver(options)

    await expect(driver.head("missing.txt")).rejects.toBe(error)
  })

  it("does not treat a missing store as a missing object", async () => {
    const error = new BlobStoreNotFoundError()
    vercel.head.mockRejectedValue(error)
    const driver = createDriver(options)

    await expect(driver.head("missing.txt")).rejects.toBe(error)
  })

  it("does not treat a forged error from another realm as a missing object", async () => {
    const error = runInNewContext("Object.assign(new Error('Vercel Blob: The requested blob does not exist'), { name: 'BlobNotFoundError' })")
    vercel.head.mockRejectedValue(error)
    const driver = createDriver(options)

    await expect(driver.head("missing.txt")).rejects.toBe(error)
  })
})

const encoder = new TextEncoder()

function makeHead(pathname: string, body: Uint8Array, etag = '"v1"', contentType = "text/plain") {
  return {
    cacheControl: "public, max-age=0",
    contentDisposition: "inline",
    contentType,
    downloadUrl: `https://store.private.blob.vercel-storage.com/${pathname}?download=1`,
    etag,
    pathname,
    size: body.byteLength,
    uploadedAt: new Date(0),
    url: `https://store.private.blob.vercel-storage.com/${pathname}`,
  }
}

function chunkedStream(bytes: Uint8Array, chunkSize: number, hooks?: { cancel?: () => void, pull?: () => void }) {
  let offset = 0
  return new ReadableStream<Uint8Array>({
    cancel() {
      hooks?.cancel?.()
    },
    pull(controller) {
      hooks?.pull?.()
      if (offset >= bytes.byteLength) {
        controller.close()
        return
      }
      const next = Math.min(offset + chunkSize, bytes.byteLength)
      controller.enqueue(bytes.subarray(offset, next))
      offset = next
    },
  }, { highWaterMark: 0 })
}

describe("Vercel Blob getStream and serve()", () => {
  beforeEach(() => {
    vercel.head.mockReset()
    vercel.get.mockReset()
  })

  it("streams a 200 response directly in 2 HTTP calls without buffering", async () => {
    const bytes = encoder.encode("0123456789abcdefghij")
    const meta = makeHead("asset.txt", bytes)
    let pulls = 0
    vercel.head.mockResolvedValueOnce(meta)
    vercel.get.mockResolvedValueOnce({ blob: meta, statusCode: 200, stream: chunkedStream(bytes, 4, { pull: () => { pulls++ } }) })

    const storage = createBlobStorage(createDriver(options), "default", { images: false })
    const response = await storage.serve(new Request("https://example.test/asset.txt"), "asset.txt")

    expect(response.status).toBe(200)
    expect(response.headers.get("content-length")).toBe("20")
    expect(response.headers.get("content-type")).toBe("text/plain")
    expect(vercel.head).toHaveBeenCalledTimes(1)
    expect(vercel.get).toHaveBeenCalledTimes(1)
    expect(pulls).toBe(0)
    expect(await response.text()).toBe("0123456789abcdefghij")
    expect(pulls).toBeGreaterThan(1)
  })

  it("slices a 206 byte range lazily and cancels the upstream stream once satisfied", async () => {
    const bytes = encoder.encode("0123456789abcdefghij")
    const meta = makeHead("video.mp4", bytes, '"v1"', "video/mp4")
    const cancel = vi.fn()
    let pulls = 0
    vercel.head.mockResolvedValueOnce(meta)
    vercel.get.mockResolvedValueOnce({ blob: meta, statusCode: 200, stream: chunkedStream(bytes, 2, { cancel, pull: () => { pulls++ } }) })

    const storage = createBlobStorage(createDriver(options), "default", { images: false })
    const response = await storage.serve(new Request("https://example.test/video.mp4", { headers: { range: "bytes=2-5" } }), "video.mp4")

    expect(response.status).toBe(206)
    expect(response.headers.get("content-range")).toBe("bytes 2-5/20")
    expect(response.headers.get("content-length")).toBe("4")
    expect(await response.text()).toBe("2345")
    expect(cancel).toHaveBeenCalledOnce()
    expect(pulls).toBeLessThan(5)
  })

  it("serves 416 for unsatisfiable ranges and 200 for empty objects without calling get()", async () => {
    const bytes = encoder.encode("0123456789")
    vercel.head.mockResolvedValueOnce(makeHead("a.txt", bytes))
    const storage = createBlobStorage(createDriver(options), "default", { images: false })

    const invalid = await storage.serve(new Request("https://example.test/a.txt", { headers: { range: "bytes=20-" } }), "a.txt")
    expect(invalid.status).toBe(416)
    expect(invalid.headers.get("content-range")).toBe("bytes */10")
    expect(vercel.get).not.toHaveBeenCalled()

    vercel.head.mockResolvedValueOnce(makeHead("empty.txt", new Uint8Array(0)))
    const empty = await storage.serve(new Request("https://example.test/empty.txt"), "empty.txt")
    expect(empty.status).toBe(200)
    expect(empty.headers.get("content-length")).toBe("0")
    expect(await empty.text()).toBe("")
    expect(vercel.get).not.toHaveBeenCalled()
  })

  it("returns 404 when head throws BlobNotFoundError or get returns null", async () => {
    const storage = createBlobStorage(createDriver(options), "default", { images: false })

    vercel.head.mockRejectedValueOnce(new BlobNotFoundError())
    const missingHead = await storage.serve(new Request("https://example.test/missing.txt"), "missing.txt")
    expect(missingHead.status).toBe(404)

    const bytes = encoder.encode("abc")
    vercel.head.mockResolvedValueOnce(makeHead("vanished.txt", bytes))
    vercel.get.mockResolvedValueOnce(null)
    const missingGet = await storage.serve(new Request("https://example.test/vanished.txt"), "vanished.txt")
    expect(missingGet.status).toBe(404)
  })

  it("bypasses stale public CDN bytes on a conditional retry", async () => {
    const bytes = encoder.encode("new")
    const current = makeHead("public.txt", bytes, '"v2"')
    current.url = current.url.replace(".private.", ".public.")
    vercel.head.mockResolvedValueOnce(current).mockResolvedValueOnce(current)
    vercel.get
      .mockResolvedValueOnce({ blob: { ...current, etag: '"v1"' }, stream: new Blob(["old"]).stream() })
      .mockResolvedValueOnce({ blob: current, stream: new Blob(["new"]).stream() })

    const stream = await createDriver(options).getStream!("public.txt", { etag: current.etag })
    expect(stream && await new Response(stream.body).text()).toBe("new")
    expect(vercel.get).toHaveBeenLastCalledWith(expect.stringContaining("?vitehubCacheBust="), expect.objectContaining({ useCache: false }))
  })

  it("retries when the object changes between head() and get() and honors etag checks", async () => {
    const v1 = encoder.encode("first")
    const v2 = encoder.encode("second!")
    const meta1 = makeHead("changing.txt", v1, '"v1"')
    const meta2 = makeHead("changing.txt", v2, '"v2"')
    const cancelStale = vi.fn()

    vercel.head.mockResolvedValueOnce(meta1).mockResolvedValueOnce(meta2)
    vercel.get
      .mockResolvedValueOnce({ blob: meta2, statusCode: 200, stream: chunkedStream(v2, 4, { cancel: cancelStale }) })
      .mockResolvedValueOnce({ blob: meta2, statusCode: 200, stream: chunkedStream(v2, 4) })

    const driver = createDriver(options)
    const stream = await driver.getStream!("changing.txt")
    expect(stream).toBeTruthy()
    expect(cancelStale).toHaveBeenCalledOnce()
    expect(vercel.get).toHaveBeenLastCalledWith(meta2.url, expect.objectContaining({ useCache: false }))
    expect(stream && stream.object.etag).toBe('"v2"')
    expect(stream && await new Response(stream.body).text()).toBe("second!")

    vercel.head.mockResolvedValueOnce(meta2)
    await expect(driver.getStream!("changing.txt", { etag: '"v1"' })).resolves.toBe(false)
    expect(vercel.get).toHaveBeenCalledTimes(2)
  })
})
