import { link, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { createBlobStorage } from "../src/storage.ts"
import { fsDriver, ok, sha256, stubDriver } from "./support/storage.ts"
import { tempRoot } from "./support/temp-root.ts"

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 2))

describe("fs list symlink safety across calls", () => {
  it("still rejects symlinks and hard links on subsequent list() calls without cross-call stale cache", async () => {
    const { base, driver } = await fsDriver("vitehub-blob-fs-symlink-list-")
    const outside = await tempRoot("vitehub-blob-fs-outside-")
    await writeFile(join(outside, "secret.txt"), "secret")
    await driver.put("nested/deep/one.txt", "one")
    await driver.put("nested/deep/two.txt", "two")

    expect((await driver.list()).items.map(item => item.pathname)).toEqual([
      "nested/deep/one.txt",
      "nested/deep/two.txt",
    ])

    await rm(join(base, "nested/deep/two.txt"))
    await link(join(outside, "secret.txt"), join(base, "nested/deep/two.txt"))
    await expect(driver.list()).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })

    await rm(join(base, "nested/deep/two.txt"))
    await driver.put("nested/deep/two.txt", "two")
    const prefix = sha256("nested/deep/one.txt").slice(0, 2)
    const sidecarPrefixDir = join(base, ".vitehub", "blob-meta", prefix)
    await rm(sidecarPrefixDir, { force: true, recursive: true })
    await symlink(outside, sidecarPrefixDir, "dir")
    await expect(driver.list()).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
  })
})

describe("bounded fan-out in media.list and deleteObjects", () => {
  it("bounds concurrent record reads in media.list() to at most 16", async () => {
    const count = 64
    const objects = Array.from({ length: count }, (_, index) => ({
      contentType: "image/jpeg",
      etag: `"etag-${index}"`,
      metadata: {},
      pathname: `gallery/photo-${String(index).padStart(3, "0")}.jpg`,
      size: 100 + index,
      uploadedAt: new Date(0),
    }))

    let active = 0
    let peak = 0
    const driver = stubDriver({
      async get(pathname) {
        active++
        if (active > peak) peak = active
        await tick()
        active--
        const match = pathname.match(/^_vitehub\/media\/records\/(.+)\.json$/)
        if (!match) return null
        const object = objects.find(item => item.pathname === match[1])
        if (!object) return null
        return new Blob([JSON.stringify({
          contentType: object.contentType,
          createdAt: new Date(0).toISOString(),
          etag: object.etag,
          hash: "hash",
          pathname: object.pathname,
          size: object.size,
          updatedAt: new Date(0).toISOString(),
        })], { type: "application/json" })
      },
      async list() {
        return { cursor: null, folders: [], items: objects }
      },
    })

    const storage = createBlobStorage(driver, "media-bound", { images: false })
    const result = ok(await storage.media.list({ folded: false, limit: count }))
    expect(result.items).toHaveLength(count)
    expect(result.items.map(item => item.pathname)).toEqual(objects.map(object => object.pathname))
    expect(peak).toBe(16)
  })

  it("bounds concurrent clearDerived calls in deleteObjects and deletePrefix to at most 16", async () => {
    const count = 64
    const keys = Array.from({ length: count }, (_, index) => `docs/file-${String(index).padStart(3, "0")}.txt`)

    let active = 0
    let peak = 0
    const driver = stubDriver({
      async list(options) {
        if (options?.prefix === "_vitehub/derived/" && options?.limit === 1) {
          return {
            cursor: null,
            folders: [],
            items: [{ contentType: "application/octet-stream", etag: '"derived"', metadata: {}, pathname: "_vitehub/derived/sample/v1", size: 1, uploadedAt: new Date(0) }],
          }
        }
        if (options?.prefix === "docs/") {
          return {
            cursor: null,
            folders: [],
            items: keys.map(pathname => ({ contentType: "text/plain", etag: `"${pathname}"`, metadata: {}, pathname, size: 1, uploadedAt: new Date(0) })),
          }
        }
        active++
        if (active > peak) peak = active
        await tick()
        active--
        return { cursor: null, folders: [], items: [] }
      },
    })

    const storage = createBlobStorage(driver, "delete-bound", { images: false })
    ok(await storage.delete(keys))
    expect(peak).toBe(16)

    peak = 0
    const prefixResult = ok(await storage.delete({ prefix: "docs/" }))
    expect(prefixResult).toEqual({ deleted: count })
    expect(peak).toBe(16)
  })
})
