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
  vercel.get.mockResolvedValueOnce({
    blob: { contentType: "text/plain", size: 0 },
    stream: new ReadableStream({ cancel, pull: controller => controller.enqueue(new Uint8Array(4)) }),
  })
  const storage = createBlobStorage(createDriver(options), "default", { images: false })

  expect((await storage.get("object.txt", { maxBytes: 2 }))[0]).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
  expect(cancel).toHaveBeenCalledOnce()
})

describe("Vercel Blob missing errors", () => {
  beforeEach(() => {
    vercel.head.mockReset()
    vercel.get.mockReset()
  })

  it.each(["head", "get", "getArrayBuffer", "getStream"] as const)("treats the SDK BlobNotFoundError as a missing object in %s", async operation => {
    expect(new BlobNotFoundError().name).toBe("Error")
    vercel.head.mockRejectedValue(new BlobNotFoundError())
    vercel.get.mockRejectedValue(new BlobNotFoundError())
    const driver = createDriver(options)

    await expect(driver[operation]!("missing.txt")).resolves.toBeNull()
    if (operation !== "head") expect(vercel.head).not.toHaveBeenCalled()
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
    vi.unstubAllEnvs()
  })

  it("streams a 200 response directly in 1 HTTP call without head() or buffering", async () => {
    const bytes = encoder.encode("0123456789abcdefghij")
    const meta = makeHead("asset.txt", bytes)
    let pulls = 0
    vercel.get.mockResolvedValueOnce({ blob: meta, statusCode: 200, stream: chunkedStream(bytes, 4, { pull: () => { pulls++ } }) })

    const storage = createBlobStorage(createDriver(options), "default", { images: false })
    const response = await storage.serve(new Request("https://example.test/asset.txt"), "asset.txt")

    expect(response.status).toBe(200)
    expect(response.headers.get("content-length")).toBe("20")
    expect(response.headers.get("content-type")).toBe("text/plain")
    expect(vercel.head).not.toHaveBeenCalled()
    expect(vercel.get).toHaveBeenCalledTimes(1)
    expect(vercel.get).toHaveBeenCalledWith("asset.txt", expect.objectContaining({ access: "private", useCache: false }))
    expect(pulls).toBe(0)
    expect(await response.text()).toBe("0123456789abcdefghij")
    expect(pulls).toBeGreaterThan(1)
  })

  it("slices a 206 byte range lazily in 1 HTTP call and cancels the upstream stream once satisfied", async () => {
    const bytes = encoder.encode("0123456789abcdefghij")
    const meta = makeHead("video.mp4", bytes, '"v1"', "video/mp4")
    const cancel = vi.fn()
    let pulls = 0
    vercel.get.mockResolvedValueOnce({ blob: meta, statusCode: 200, stream: chunkedStream(bytes, 2, { cancel, pull: () => { pulls++ } }) })

    const storage = createBlobStorage(createDriver(options), "default", { images: false })
    const response = await storage.serve(new Request("https://example.test/video.mp4", { headers: { range: "bytes=2-5" } }), "video.mp4")

    expect(response.status).toBe(206)
    expect(response.headers.get("content-range")).toBe("bytes 2-5/20")
    expect(response.headers.get("content-length")).toBe("4")
    expect(vercel.head).not.toHaveBeenCalled()
    expect(vercel.get).toHaveBeenCalledTimes(1)
    expect(await response.text()).toBe("2345")
    expect(cancel).toHaveBeenCalledOnce()
    expect(pulls).toBeLessThan(5)
  })

  it("serves 416 for unsatisfiable ranges and 200 for empty objects in 1 HTTP call and cancels the stream", async () => {
    const bytes = encoder.encode("0123456789")
    const cancelInvalid = vi.fn()
    vercel.get.mockResolvedValueOnce({ blob: makeHead("a.txt", bytes), statusCode: 200, stream: chunkedStream(bytes, 4, { cancel: cancelInvalid }) })
    const storage = createBlobStorage(createDriver(options), "default", { images: false })

    const invalid = await storage.serve(new Request("https://example.test/a.txt", { headers: { range: "bytes=20-" } }), "a.txt")
    expect(invalid.status).toBe(416)
    expect(invalid.headers.get("content-range")).toBe("bytes */10")
    expect(vercel.head).not.toHaveBeenCalled()
    expect(cancelInvalid).toHaveBeenCalledOnce()

    const cancelEmpty = vi.fn()
    vercel.get.mockResolvedValueOnce({ blob: makeHead("empty.txt", new Uint8Array(0)), headers: new Headers({ "content-length": "0" }), statusCode: 200, stream: chunkedStream(new Uint8Array(0), 1, { cancel: cancelEmpty }) })
    const empty = await storage.serve(new Request("https://example.test/empty.txt"), "empty.txt")
    expect(empty.status).toBe(200)
    expect(empty.headers.get("content-length")).toBe("0")
    expect(await empty.text()).toBe("")
    expect(vercel.head).not.toHaveBeenCalled()
    expect(cancelEmpty).toHaveBeenCalledOnce()
  })

  it("returns 404 when get throws BlobNotFoundError or returns null without calling head()", async () => {
    const storage = createBlobStorage(createDriver(options), "default", { images: false })

    vercel.get.mockRejectedValueOnce(new BlobNotFoundError())
    const missingThrow = await storage.serve(new Request("https://example.test/missing.txt"), "missing.txt")
    expect(missingThrow.status).toBe(404)

    vercel.get.mockResolvedValueOnce(null)
    const missingNull = await storage.serve(new Request("https://example.test/vanished.txt"), "vanished.txt")
    expect(missingNull.status).toBe(404)
    expect(vercel.head).not.toHaveBeenCalled()
  })

  it("bypasses stale public CDN bytes after a version mismatch", async () => {
    const bytes = encoder.encode("new")
    const current = makeHead("public.txt", bytes, '"v2"')
    current.url = current.url.replace(".private.", ".public.")
    vercel.head.mockResolvedValue(current)
    vercel.get
      .mockResolvedValueOnce({ blob: { ...current, etag: '"v1"' }, stream: new Blob(["old"]).stream() })
      .mockResolvedValueOnce({ blob: current, stream: new Blob(["new"]).stream() })

    const stream = await createDriver({ ...options, access: "public" }).getStream!("public.txt")
    expect(stream && await new Response(stream.body).text()).toBe("new")
    expect(vercel.get).toHaveBeenLastCalledWith(expect.stringContaining("?vitehubCacheBust="), expect.objectContaining({ useCache: false }))
  })

  it("bypasses stale private CDN bytes on conditional reads", async () => {
    const current = makeHead("a.txt", encoder.encode("new"), '"v2"')
    vercel.get.mockResolvedValueOnce({ blob: current, stream: new Blob(["new"]).stream() })
    await expect(createDriver(options).getStream!("a.txt", { etag: '"v1"' })).resolves.toBe(false)
    expect(vercel.get).toHaveBeenCalledWith("a.txt", expect.objectContaining({ useCache: false }))
  })

  it("uses storage metadata when a cached response still matches an old validator", async () => {
    const bytes = encoder.encode("old")
    const stale = makeHead("changing.txt", bytes)
    vercel.head.mockResolvedValueOnce(makeHead("changing.txt", encoder.encode("new"), '"v2"'))
    vercel.get.mockResolvedValueOnce({ blob: stale, stream: new Blob([bytes]).stream() })

    await expect(createDriver({ ...options, access: "public" }).getStream!("changing.txt", { etag: stale.etag })).resolves.toBe(false)
    expect(vercel.get).not.toHaveBeenCalled()
  })

  it("serves a range when the download has no content length", async () => {
    const bytes = encoder.encode("abcdef")
    const metadata = makeHead("a.txt", bytes)
    vercel.head.mockResolvedValueOnce(metadata)
    vercel.get.mockImplementation(async () => ({
      blob: { ...metadata, size: 0 },
      headers: new Headers(),
      statusCode: 200,
      stream: new Blob([bytes]).stream(),
    }))
    const storage = createBlobStorage(createDriver(options), "default", { images: false })
    const response = await storage.serve(new Request("https://example.test/a.txt", { headers: { range: "bytes=1-3" } }), "a.txt")
    expect(response.status).toBe(206)
    expect(response.headers.get("content-range")).toBe("bytes 1-3/6")
    expect(await response.text()).toBe("bcd")
    expect(vercel.get).toHaveBeenLastCalledWith(metadata.url, expect.objectContaining({ useCache: false }))
  })

  it("falls back to head() when VERCEL_BLOB_API_URL is set and retries when the object changes between head() and get()", async () => {
    vi.stubEnv("VERCEL_BLOB_API_URL", "http://127.0.0.1:4567")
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
