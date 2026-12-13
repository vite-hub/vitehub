import { Buffer } from "node:buffer"

import { H3Event } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createDriver as createR2Driver, getOptionalBucket } from "../src/drivers/cloudflare-native.ts"
import { createDriver as createVercelDriver } from "../src/drivers/vercel-bundled.ts"
import { createBlobStorage } from "../src/storage.ts"

import type { Result } from "@vite-hub/runtime"

import type { BlobErrorCode, BlobMultipartHandlerOptions } from "../src/types.ts"

const vercel = vi.hoisted(() => ({
  completeMultipartUpload: vi.fn(async (pathname: string) => ({ pathname, url: `https://store.public.blob.vercel-storage.com/${pathname}` })),
  createMultipartUpload: vi.fn(async () => ({ key: "object-key", uploadId: "vercel-upload" })),
  del: vi.fn(),
  head: vi.fn(async (url: string) => ({
    contentType: "video/mp4",
    etag: "\"final\"",
    pathname: new URL(url).pathname.slice(1),
    size: 12,
    uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
    url,
  })),
  uploadPart: vi.fn(async (_pathname: string, _body: unknown, options: { partNumber: number }) => ({ etag: `"part-${options.partNumber}"`, partNumber: options.partNumber })),
}))

vi.mock("@vercel/blob", () => ({ ...vercel, get: vi.fn(), list: vi.fn(), put: vi.fn() }))

function ok<T>(result: Result<T, BlobErrorCode>): T {
  const [error, value] = result
  if (error) throw error
  return value
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "TEST_R2")
  vi.clearAllMocks()
})

describe("Cloudflare R2 multipart uploads", () => {
  it("does not treat inherited globals as R2 bindings", () => {
    expect(getOptionalBucket({ binding: "constructor", driver: "cloudflare" })).toBeUndefined()
  })

  it("uses the binding's multipart API", async () => {
    const parts: Array<{ body: unknown, partNumber: number }> = []
    const upload = {
      abort: vi.fn(async () => {}),
      complete: vi.fn(async () => ({ httpEtag: "\"final\"", httpMetadata: { contentType: "text/plain" }, key: "notes/a.txt", size: 4 })),
      key: "notes/a.txt",
      uploadId: "r2-upload",
      uploadPart: vi.fn(async (partNumber: number, body: unknown) => {
        parts.push({ body, partNumber })
        return { etag: `"r2-${partNumber}"`, partNumber }
      }),
    }
    const bucket = {
      createMultipartUpload: vi.fn(async () => upload),
      resumeMultipartUpload: vi.fn(() => upload),
    }
    Reflect.set(globalThis, "TEST_R2", bucket)
    const storage = createBlobStorage(createR2Driver({ binding: "TEST_R2", driver: "cloudflare" }), "default")

    const created = ok(await storage.createMultipartUpload("notes/a.txt", { metadata: { owner: "u1" } }))
    expect(bucket.createMultipartUpload).toHaveBeenCalledWith("notes/a.txt", { customMetadata: { owner: "u1" }, httpMetadata: { contentType: "text/plain; charset=utf-8" } })
    const resumed = ok(await storage.resumeMultipartUpload("notes/a.txt", created.uploadId))
    expect(bucket.resumeMultipartUpload).toHaveBeenCalledWith("notes/a.txt", "r2-upload")

    const part = ok(await resumed.uploadPart(1, "data"))
    expect(part).toEqual({ etag: "\"r2-1\"", partNumber: 1 })
    expect(ok(await resumed.complete([part]))).toMatchObject({ contentType: "text/plain", etag: "\"final\"", pathname: "notes/a.txt", size: 4 })
    ok(await resumed.abort())
    expect(upload.abort).toHaveBeenCalled()
  })

  it.each([
    { cursor: undefined },
    { cursor: undefined, truncated: true },
    { cursor: "next", truncated: false },
  ])("rejects an invalid list pagination page %#", async (page) => {
    const bucket = {
      list: vi.fn(async () => ({ objects: [], ...page })),
    }
    Reflect.set(globalThis, "TEST_R2", bucket)
    const driver = createR2Driver({ binding: "TEST_R2", driver: "cloudflare" })

    await expect(driver.list()).rejects.toMatchObject({
      code: "BLOB_R2_LIST_PAGE_INVALID",
    })
  })
})

describe("Vercel Blob multipart uploads", () => {
  const options = { access: "public", driver: "vercel", token: "token" } as const

  it.each([false, true])("rejects edited completion types (route override: %s)", async (override) => {
    const storage = createBlobStorage(createVercelDriver(options), "default")
    const policy: BlobMultipartHandlerOptions = {
      create: override ? { contentType: "video/mp4" } : undefined,
      ensure: { types: ["video"] },
    }
    function event(action: string, body: unknown, uploadId?: string) {
      const url = new URL("http://localhost/multipart")
      if (uploadId) url.searchParams.set("uploadId", uploadId)
      const request = new H3Event(new Request(url, { body: JSON.stringify(body), method: "POST" }))
      request.context.params = { action, pathname: "media/clip.mp4" }
      return request
    }
    const created = ok(await storage.handleMultipartUpload(event("create", { contentType: override ? "text/html" : "video/mp4" }), policy))
    if (created.action !== "create") throw new Error("Expected create")
    const state = JSON.parse(Buffer.from(created.uploadId.slice(3), "base64url").toString())
    state.contentType = "text/html"
    const edited = `v1.${Buffer.from(JSON.stringify(state)).toString("base64url")}`
    vercel.head.mockResolvedValueOnce({
      contentType: "text/html", etag: "final", pathname: "media/clip.mp4", size: 12,
      uploadedAt: new Date(), url: "https://store.public.blob.vercel-storage.com/media/clip.mp4",
    })
    await expect(storage.handleMultipartUpload(event("complete", { parts: [{ etag: "part", partNumber: 1 }] }, edited), policy))
      .rejects.toMatchObject({ statusCode: 400, message: "File type is invalid, must be: video" })
    expect(vercel.completeMultipartUpload).toHaveBeenCalledWith("media/clip.mp4", expect.any(Array), expect.objectContaining({ contentType: "text/html" }))
    expect(vercel.del).toHaveBeenCalledWith(["media/clip.mp4"], expect.objectContaining({ token: "token" }))
  })

  it("carries the key and upload ID in an opaque upload ID", async () => {
    const storage = createBlobStorage(createVercelDriver(options), "default")

    const created = ok(await storage.createMultipartUpload("media/clip.mp4"))
    expect(vercel.createMultipartUpload).toHaveBeenCalledWith("media/clip.mp4", expect.objectContaining({ access: "public", addRandomSuffix: false, contentType: "video/mp4", token: "token" }))
    expect(created.uploadId).not.toContain("=")

    const resumed = ok(await storage.resumeMultipartUpload("media/clip.mp4", created.uploadId))
    const third = ok(await resumed.uploadPart(3, "chunk"))
    expect(vercel.uploadPart).toHaveBeenCalledWith("media/clip.mp4", "chunk", expect.objectContaining({ access: "public", key: "object-key", partNumber: 3, uploadId: "vercel-upload" }))

    const first = ok(await resumed.uploadPart(1, "first"))
    const second = ok(await resumed.uploadPart(2, "second"))
    expect(ok(await resumed.complete([third, first, second]))).toMatchObject({ contentType: "video/mp4", pathname: "media/clip.mp4", size: 12 })
    expect(vercel.completeMultipartUpload).toHaveBeenCalledWith("media/clip.mp4", [first, second, third], expect.objectContaining({ key: "object-key", uploadId: "vercel-upload" }))
  })

  it("round-trips Unicode pathnames through the upload ID", async () => {
    const storage = createBlobStorage(createVercelDriver(options), "default")
    vercel.createMultipartUpload.mockResolvedValueOnce({ key: "ключ", uploadId: "идентификатор" })

    const created = ok(await storage.createMultipartUpload("文件/é.txt"))
    const resumed = ok(await storage.resumeMultipartUpload("文件/é.txt", created.uploadId))
    const part = ok(await resumed.uploadPart(1, "chunk"))

    expect(part).toEqual({ etag: '"part-1"', partNumber: 1 })
    expect(vercel.uploadPart).toHaveBeenCalledWith("文件/é.txt", "chunk", expect.objectContaining({ key: "ключ", uploadId: "идентификатор", partNumber: 1 }))
  })

  it("round-trips replacement characters through the upload ID", async () => {
    const storage = createBlobStorage(createVercelDriver(options), "default")
    vercel.createMultipartUpload.mockResolvedValueOnce({ key: "literal �", uploadId: "upload �" })

    const created = ok(await storage.createMultipartUpload("media/clip.mp4"))
    const resumed = ok(await storage.resumeMultipartUpload("media/clip.mp4", created.uploadId))
    ok(await resumed.uploadPart(1, "chunk"))

    expect(vercel.uploadPart).toHaveBeenCalledWith("media/clip.mp4", "chunk", expect.objectContaining({ key: "literal �", uploadId: "upload �" }))
  })

  it("resumes multipart uploads created with legacy Latin-1 IDs", async () => {
    const storage = createBlobStorage(createVercelDriver(options), "default")
    const legacyId = btoa(JSON.stringify({ key: "café", uploadId: "uploadé" }))

    const resumed = ok(await storage.resumeMultipartUpload("media/clip.mp4", legacyId))
    ok(await resumed.uploadPart(1, "chunk"))

    expect(vercel.uploadPart).toHaveBeenCalledWith("media/clip.mp4", "chunk", expect.objectContaining({ key: "café", uploadId: "uploadé" }))
  })

  it("preserves legacy IDs whose bytes form valid UTF-8", async () => {
    const storage = createBlobStorage(createVercelDriver(options), "default")
    const legacyId = btoa(JSON.stringify({ key: "Ã©", uploadId: "uploadÃ©" }))

    const resumed = ok(await storage.resumeMultipartUpload("media/clip.mp4", legacyId))
    ok(await resumed.uploadPart(1, "chunk"))

    expect(vercel.uploadPart).toHaveBeenCalledWith("media/clip.mp4", "chunk", expect.objectContaining({ key: "Ã©", uploadId: "uploadÃ©" }))
  })

  it("takes access from the store config, not from the upload ID", async () => {
    const storage = createBlobStorage(createVercelDriver({ ...options, access: "private" }), "default")
    const forged = btoa(JSON.stringify({ access: "public", key: "object-key", uploadId: "vercel-upload" }))

    const resumed = ok(await storage.resumeMultipartUpload("media/clip.mp4", forged))
    ok(await resumed.uploadPart(1, "chunk"))

    expect(vercel.uploadPart).toHaveBeenCalledWith("media/clip.mp4", "chunk", expect.objectContaining({ access: "private" }))
    expect((await storage.resumeMultipartUpload("media/clip.mp4", "not-base64!"))[0]?.cause).toMatchObject({ message: "Unknown Vercel Blob multipart upload." })
  })
})
