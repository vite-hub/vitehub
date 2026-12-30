import { afterEach, describe, expect, it, vi } from "vitest"

import { createDriver as createCloudflareDriver } from "../src/drivers/cloudflare-native.ts"
import { createBlobStorage } from "../src/storage.ts"
import { createGate, fsStorage as createFsStorage, sha256 } from "./support/storage.ts"

import type { BlobStorage } from "../src/types.ts"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const fsStorage = () => createFsStorage("vitehub-blob-delete-prefix-", {})

async function pathnames(storage: BlobStorage) {
  const [, page] = await storage.list()
  return page!.items.map(object => object.pathname).sort()
}

describe("blob.delete({ prefix }) on fs", () => {
  it("deletes every object under the prefix and returns the count", async () => {
    const { storage } = await fsStorage()
    for (const pathname of ["runs/1/a.json", "runs/1/b.json", "runs/1/deep/c.json", "runs/10/a.json", "keep.txt"]) {
      await storage.put(pathname, "x")
    }

    const [error, result] = await storage.delete({ prefix: "runs/1/" })
    expect(error).toBeUndefined()
    expect(result).toEqual({ deleted: 3 })
    expect(await pathnames(storage)).toEqual(["keep.txt", "runs/10/a.json"])
  })

  it("matches a prefix that is not a whole folder, as list() does", async () => {
    const { storage } = await fsStorage()
    for (const pathname of ["runs/1/a.json", "runs/10/a.json", "rundown.txt"]) await storage.put(pathname, "x")

    const [, result] = await storage.delete({ prefix: "runs/1" })
    expect(result).toEqual({ deleted: 2 })
    expect(await pathnames(storage)).toEqual(["rundown.txt"])
  })

  it("returns zero for a prefix without objects", async () => {
    const { storage } = await fsStorage()
    await storage.put("a.txt", "x")
    expect(await storage.delete({ prefix: "missing/" })).toEqual([undefined, { deleted: 0 }])
  })

  it("clears the cached image variants of each deleted object", async () => {
    const { driver, storage } = await fsStorage()
    await storage.put("photos/a.txt", "x")
    await driver.put(`_vitehub/derived/${sha256(JSON.stringify("photos/a.txt"))}/variant`, "cached")

    const [, result] = await storage.delete({ prefix: "photos/" })
    expect(result).toEqual({ deleted: 1 })
    const [, after] = await storage.list({ prefix: "_vitehub/derived/" })
    expect(after!.items).toEqual([])
  })

  it.each(["array", "prefix"])("clears variants when the cache check fails during %s deletion", async (kind) => {
    const { driver, storage } = await fsStorage()
    const paths = ["photos/a.png", "photos/b.png"]
    const variant = (path: string) => `_vitehub/derived/${sha256(JSON.stringify(path))}/small`
    for (const path of paths) {
      await driver.put(path, "original")
      await driver.put(variant(path), "cached")
    }
    await driver.put(variant("other.png"), "keep")
    const list = driver.list.bind(driver)
    const failure = new Error("Cache check failed")
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(driver, "list").mockImplementation(async (options) => {
      if (options?.prefix === "_vitehub/derived/") throw failure
      return list(options)
    })

    const [error] = kind === "array" ? await storage.delete(paths) : await storage.delete({ prefix: "photos/" })

    expect(error).toBeUndefined()
    expect(log).toHaveBeenCalledWith("[vitehub/blob] Derived cache cleanup failed", failure)
    expect(await pathnames(storage)).toEqual([variant("other.png")])
  })

  it("keeps reserved ViteHub objects unless the prefix names them", async () => {
    const { driver, storage } = await fsStorage()
    await storage.put("_vitehub-notes.txt", "x")
    await driver.put("_vitehub/media/records/a.json", "{}")

    const [, result] = await storage.delete({ prefix: "_vitehub" })
    expect(result).toEqual({ deleted: 1 })
    expect(await pathnames(storage)).toEqual(["_vitehub/media/records/a.json"])

    expect(await storage.delete({ prefix: "_vitehub/media/" })).toEqual([undefined, { deleted: 1 }])
    expect(await pathnames(storage)).toEqual([])
  })

  it("rejects an empty or unsafe prefix before it lists anything", async () => {
    const { storage } = await fsStorage()
    await storage.put("a.txt", "x")
    expect((await storage.delete({ prefix: "" }))[0]).toMatchObject({ code: "BLOB_DELETE_PREFIX_EMPTY", status: 400 })
    expect((await storage.delete({} as { prefix: string }))[0]).toMatchObject({ code: "BLOB_DELETE_PREFIX_EMPTY" })
    expect((await storage.delete({ prefix: "../a" }))[0]).toMatchObject({ code: "BLOB_PATHNAME_INVALID" })
    for (const prefix of ["/", "///", "%2F"]) {
      expect((await storage.delete({ prefix }))[0]).toMatchObject({ code: "BLOB_DELETE_PREFIX_EMPTY", status: 400 })
    }
    expect(await pathnames(storage)).toEqual(["a.txt"])
  })
})

describe("blob.delete on Cloudflare R2", () => {
  it("reads every list page before it deletes, in batches of at most 100 keys", async () => {
    const keys = new Set(Array.from({ length: 250 }, (_, index) => `logs/${String(index).padStart(3, "0")}.txt`))
    keys.add("other.txt")
    const deletedWhileListing: string[] = []
    let listing = false
    const bucket = {
      delete: vi.fn(async (keyOrKeys: string | string[]) => {
        for (const key of Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys]) {
          if (listing) deletedWhileListing.push(key)
          keys.delete(key)
        }
      }),
      list: vi.fn(async ({ cursor, limit = 1000, prefix = "" }: { cursor?: string, limit?: number, prefix?: string }) => {
        listing = true
        const matching = [...keys].filter(key => key.startsWith(prefix)).sort()
        const start = cursor ? Number(cursor) : 0
        const page = matching.slice(start, start + Math.min(limit, 100))
        const truncated = start + page.length < matching.length
        if (!truncated) listing = false
        return {
          cursor: truncated ? String(start + page.length) : undefined,
          objects: page.map(key => ({ metadata: {}, key, size: 1, uploaded: new Date(0) })),
          truncated,
        }
      }),
    }
    vi.stubGlobal("BUCKET", bucket)
    const driver = createCloudflareDriver({ binding: "BUCKET", driver: "cloudflare" })
    const deleteBatch = vi.spyOn(driver, "delete")
    const storage = createBlobStorage(driver, "default", { images: false })

    const [error, result] = await storage.delete({ prefix: "logs/" })
    expect(error).toBeUndefined()
    expect(result).toEqual({ deleted: 250 })
    expect([...keys]).toEqual(["other.txt"])
    expect(deletedWhileListing).toEqual([])
    const userBatches = deleteBatch.mock.calls.map(([batch]) => batch).filter(batch => Array.isArray(batch) && batch[0]?.startsWith("logs/"))
    expect(userBatches.map(batch => batch.length)).toEqual([100, 100, 50])
    expect(bucket.delete).toHaveBeenCalledTimes(3)
    expect(bucket.list.mock.calls.filter(([options]) => options?.prefix?.startsWith("_vitehub/derived/"))).toEqual([[expect.objectContaining({ limit: 1, prefix: "_vitehub/derived/" })]])
  })

  it.each([1000, 1001])("dispatches all batches of %i keys before the first response", async (count) => {
    const paths = Array.from({ length: count }, (_, index) => `bulk/${index}.txt`)
    const keys = new Set(paths)
    const gate = createGate()
    const bucket = {
      delete: vi.fn(async (batch: string[]) => {
        for (const key of batch) keys.delete(key)
        if (batch[0] === paths[0]) await gate.paused
      }),
    }
    vi.stubGlobal("BUCKET", bucket)
    const driver = createCloudflareDriver({ binding: "BUCKET", driver: "cloudflare" })

    const pending = driver.delete(paths)
    const last = paths[count - 1]!
    expect(keys.size).toBe(0)
    keys.add(last)
    gate.release()
    await pending

    expect(bucket.delete.mock.calls.map(([batch]) => batch.length)).toEqual(count === 1000 ? [1000] : [1000, 1])
    expect([...keys]).toEqual([last])
  })

  it.each(["rejected", "response lost"])("reports a failed R2 batch without retrying when the first request is %s", async (failure) => {
    const paths = Array.from({ length: 1001 }, (_, index) => `bulk/${index}.txt`)
    const keys = new Set(paths)
    const bucket = {
      delete: vi.fn(async (batch: string[]) => {
        const first = batch[0] === paths[0]
        if (first && failure === "rejected") throw new Error(failure)
        for (const key of batch) keys.delete(key)
        if (first) throw new Error(failure)
      }),
    }
    vi.stubGlobal("BUCKET", bucket)
    const storage = createBlobStorage(createCloudflareDriver({ binding: "BUCKET", driver: "cloudflare" }))

    const [error] = await storage.delete(paths)

    expect(error?.code).toBe("BLOB_OPERATION_FAILED")
    expect(bucket.delete).toHaveBeenCalledTimes(2)
    expect(keys.size).toBe(failure === "rejected" ? 1000 : 0)
  })

  it("clears derived entries when present", async () => {
    const keys = new Set(["item/a.txt", "item/b.txt"])
    const bucket = {
      delete: vi.fn(async (keyOrKeys: string | string[]) => {
        for (const key of Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys]) keys.delete(key)
      }),
      list: vi.fn(async ({ limit = 1000, prefix = "" }: { limit?: number, prefix?: string }) => {
        const page = [...keys].filter(key => key.startsWith(prefix)).sort().slice(0, limit)
        return {
          objects: page.map(key => ({ metadata: {}, key, size: 1, uploaded: new Date(0) })),
          truncated: false,
        }
      }),
    }
    vi.stubGlobal("BUCKET", bucket)
    const driver = createCloudflareDriver({ binding: "BUCKET", driver: "cloudflare" })
    const derivedA = `_vitehub/derived/${sha256(JSON.stringify("item/a.txt"))}/v1`
    const unrelated = `_vitehub/derived/${sha256(JSON.stringify("other.txt"))}/v1`
    keys.add(unrelated)
    keys.add(derivedA)
    const storage = createBlobStorage(driver, "default", { images: false })
    expect(await storage.delete(["item/a.txt", "item/b.txt"])).toEqual([undefined, undefined])
    expect([...keys]).toEqual([unrelated])
  })

  it("returns BLOB_OPERATION_FAILED when the provider fails", async () => {
    vi.stubGlobal("BUCKET", { list: vi.fn(async () => { throw new Error("R2 down") }) })
    const storage = createBlobStorage(createCloudflareDriver({ binding: "BUCKET", driver: "cloudflare" }), "default", { images: false })
    const [error, result] = await storage.delete({ prefix: "logs/" })
    expect(result).toBeUndefined()
    expect(error?.code).toBe("BLOB_OPERATION_FAILED")
  })
})
