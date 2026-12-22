import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createDriver as createFsDriver } from "../src/drivers/fs.ts"
import { createBlobStorage } from "../src/storage.ts"

import type { BlobDriverAdapter } from "../src/types.ts"

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { force: true, recursive: true })))
})

async function fsStorage(prepare?: (base: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), "blob-max-bytes-"))
  directories.push(base)
  await prepare?.(base)
  return createBlobStorage(createFsDriver({ base, driver: "fs" }), "default", { images: false })
}

describe("blob.get with maxBytes", () => {
  it("returns an object that fits", async () => {
    const storage = await fsStorage()
    await storage.put("a.txt", "12345")
    const [error, file] = await storage.get("a.txt", { maxBytes: 5 })
    expect(error).toBeUndefined()
    expect(await file?.text()).toBe("12345")
  })

  it.each([0, 512 * 1024 + 1])("returns all %i bytes at the exact filesystem limit", async (size) => {
    const storage = await fsStorage()
    const bytes = Buffer.alloc(size, 17)
    if (size) bytes[size - 1] = 42
    await storage.put("data.bin", bytes, { contentType: "application/octet-stream" })
    const [error, file] = await storage.get("data.bin", { maxBytes: size })
    expect(error).toBeUndefined()
    expect(file?.type).toBe("application/octet-stream")
    expect(bytes.equals(new Uint8Array(await file!.arrayBuffer()))).toBe(true)
  })

  it("refuses an object over the limit on the fs driver", async () => {
    const storage = await fsStorage()
    await storage.put("a.txt", "123456")
    const [error, file] = await storage.get("a.txt", { maxBytes: 5 })
    expect(file).toBeUndefined()
    expect(error).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
  })

  it("refuses a cold filesystem object without generating a hash cache", async () => {
    let root = ""
    const storage = await fsStorage(async (base) => {
      root = base
      await writeFile(join(base, "cold.bin"), "123456")
    })
    const [error] = await storage.get("cold.bin", { maxBytes: 5 })
    expect(error).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
    expect(await readdir(root, { recursive: true })).not.toEqual(expect.arrayContaining([expect.stringMatching(/hash\.json$/)]))
  })

  it("returns null for a missing object", async () => {
    const storage = await fsStorage()
    expect(await storage.get("missing.txt", { maxBytes: 5 })).toEqual([undefined, null])
  })

  it("stops pulling a stream at the limit when the driver can stream", async () => {
    const pulled = vi.fn()
    let sent = 0
    const driver: BlobDriverAdapter<object> = {
      name: "fake",
      options: {},
      delete: async () => {},
      get: async () => { throw new Error("get() must not read the whole object") },
      getArrayBuffer: async () => { throw new Error("getArrayBuffer() must not read the whole object") },
      getStream: async () => ({
        body: new ReadableStream({
          pull(controller) {
            pulled()
            sent += 1024
            controller.enqueue(new Uint8Array(1024))
          },
        }),
        object: { contentType: "text/plain", etag: undefined, metadata: {}, pathname: "big.bin", size: 0, uploadedAt: new Date(0) },
      }),
      head: async () => null,
      list: async () => ({ cursor: null, folders: [], items: [] }),
      put: async () => { throw new Error("unused") },
    }
    const storage = createBlobStorage(driver, "default", { images: false })
    const [error] = await storage.get("big.bin", { maxBytes: 2048 })
    expect(error).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
    expect(sent).toBeLessThan(16 * 1024)
  })

  it("refuses by the size that the stream reports before it reads a byte", async () => {
    const pulled = vi.fn()
    const driver: BlobDriverAdapter<object> = {
      name: "fake",
      options: {},
      delete: async () => {},
      get: async () => { throw new Error("unused") },
      getArrayBuffer: async () => { throw new Error("unused") },
      getStream: async () => ({
        body: new ReadableStream({ pull: pulled }, { highWaterMark: 0 }),
        object: { contentType: undefined, etag: undefined, metadata: {}, pathname: "big.bin", size: 10_000_000, uploadedAt: new Date(0) },
      }),
      head: async () => null,
      list: async () => ({ cursor: null, folders: [], items: [] }),
      put: async () => { throw new Error("unused") },
    }
    const [error] = await createBlobStorage(driver, "default", { images: false }).get("big.bin", { maxBytes: 1024 })
    expect(error).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
    expect(pulled).not.toHaveBeenCalled()
  })

  it("rejects a limit that is not a whole number of bytes", async () => {
    const storage = await fsStorage()
    const [error] = await storage.get("a.txt", { maxBytes: -1 })
    expect(error).toMatchObject({ code: "BLOB_READ_LIMIT_INVALID" })
  })
})

describe("netlify head size", () => {
  it("leaves size out for an object that ViteHub did not write", async () => {
    vi.resetModules()
    vi.doMock("@vite-hub/netlify-blobs-runtime", () => ({
      getDeployStore: () => ({ getMetadata: async () => ({ etag: "e", metadata: {} }) }),
      getStore: () => ({ getMetadata: async () => ({ etag: "e", metadata: {} }) }),
    }))
    const { createDriver } = await import("../src/drivers/netlify-blobs.ts")
    const object = await createDriver({ driver: "netlify-blobs", name: "t", siteID: "s", token: "t" } as Parameters<typeof createDriver>[0]).head("foreign.bin")
    expect(object).not.toBeNull()
    expect(object?.size).toBeUndefined()
  })
})
