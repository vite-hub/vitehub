import { BlobError } from "@vercel/blob"
import { afterEach, describe, expect, it, vi } from "vitest"

import { blobDocument } from "../../realtime/src/blob-document.ts"
import { normalizeBlobOptions } from "../src/config.ts"
import { blob } from "../src/runtime/storage.ts"
import { setBlobRuntimeConfig } from "../src/runtime/state.ts"

import type { BlobOptions } from "../src/types.ts"

const vercel = vi.hoisted(() => ({
  createMultipartUpload: vi.fn(),
  head: vi.fn(),
  put: vi.fn(async (pathname: string, _body: unknown, _options: { access?: string }) => ({ contentType: "text/plain", pathname, url: `https://store.blob.vercel-storage.com/${pathname}` })),
}))

vi.mock("@vercel/blob", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/blob")>()
  return { ...actual, createMultipartUpload: vercel.createMultipartUpload, head: vercel.head, put: vercel.put }
})

const env = { BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_test" }

afterEach(() => {
  setBlobRuntimeConfig(undefined)
  vi.unstubAllEnvs()
  vercel.put.mockClear()
})

async function accessSent(options: BlobOptions): Promise<unknown> {
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", env.BLOB_READ_WRITE_TOKEN)
  setBlobRuntimeConfig(normalizeBlobOptions(options, { env }))
  const [error] = await blob.put("drafts/a.md", "# Draft", { contentType: "text/markdown" })
  expect(error).toBeUndefined()
  return vercel.put.mock.lastCall?.[2]?.access
}

describe("Vercel Blob store access", () => {
  it("writes private objects when the serve route requires authorization", async () => {
    expect(await accessSent({ driver: "vercel", serve: { authorize: true } })).toBe("private")
  })

  it("writes private objects when no route serves the store", async () => {
    expect(await accessSent({ driver: "vercel" })).toBe("private")
    expect(await accessSent({ stores: { default: { driver: "fs" }, drafts: { driver: "vercel" } }, serve: { access: "public" } })).toBe("private")
  })

  it("writes public objects only when the store or its route says public", async () => {
    expect(await accessSent({ driver: "vercel", serve: { access: "public" } })).toBe("public")
    expect(await accessSent({ access: "public", driver: "vercel" })).toBe("public")
    expect(await accessSent({ access: "public", driver: "vercel", serve: { access: "public" } })).toBe("public")
    expect(await accessSent({ access: "private", driver: "vercel", serve: { access: "public" } })).toBe("private")
  })

  it("names the access when a private store refuses a public write", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", env.BLOB_READ_WRITE_TOKEN)
    setBlobRuntimeConfig(normalizeBlobOptions({ driver: "vercel", serve: { access: "public" } }, { env }))
    vercel.put.mockRejectedValueOnce(new BlobError("Cannot use public access on a private store"))
    const [error] = await blob.put("a.txt", "a")
    expect(error).toMatchObject({ code: "BLOB_STORE_ACCESS_MISMATCH" })
    expect(error?.message).toContain("private store")
    expect(error?.fix).toContain("access: \"private\"")
  })

  it("names the access when a public store refuses private multipart creation", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", env.BLOB_READ_WRITE_TOKEN)
    setBlobRuntimeConfig(normalizeBlobOptions({ access: "private", driver: "vercel" }, { env }))
    const cause = new BlobError("Cannot use private access on a public store")
    vercel.createMultipartUpload.mockRejectedValueOnce(cause)
    const [error] = await blob.createMultipartUpload("a.txt")
    expect(error).toMatchObject({ cause, code: "BLOB_STORE_ACCESS_MISMATCH" })
    expect(error?.why).toContain('`access: "private"`: Cannot use private access on a public store')
  })

  it("rejects a public provider store behind an authorized route", () => {
    expect(() => normalizeBlobOptions({ access: "public", driver: "vercel", serve: { authorize: true } }, { env }))
      .toThrow(expect.objectContaining({ code: "BLOB_C0022" }))
    expect(() => normalizeBlobOptions({ serve: { authorize: true, store: "files" }, stores: { default: { driver: "fs" }, files: { access: "public", driver: "vercel" } } }, { env }))
      .toThrow(expect.objectContaining({ code: "BLOB_C0022" }))
  })

  it("saves a Realtime blobDocument draft as a private object", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", env.BLOB_READ_WRITE_TOKEN)
    setBlobRuntimeConfig(normalizeBlobOptions({ driver: "vercel", serve: { authorize: true } }, { env }))
    vercel.head.mockRejectedValue(new (await import("@vercel/blob")).BlobNotFoundError())
    const adapter = blobDocument(blob, { prefix: "drafts/" })

    await adapter.save({ authority: "memory", definition: "drafts", documentId: "a.md" }, { body: "# Draft" }, { editors: [], ifDigest: null, reason: "idle" })
    expect(vercel.put).toHaveBeenCalledWith("drafts/a.md", "# Draft", expect.objectContaining({ access: "private" }))
  })
})
