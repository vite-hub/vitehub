import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { H3Event } from "h3"
import sharp from "sharp"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { mediaPicture } from "../src/media/responsive.ts"
import { createSharpImageTransformer } from "../src/media/transformers.ts"
import { createBlobStorage } from "../src/storage.ts"
import { createGate, fsDriver, fsStorage, ok } from "./support/storage.ts"
import { tempRoot } from "./support/temp-root.ts"
import type { BlobImageOperation, BlobImageTransformer } from "../src/media/types.ts"

import type { BlobMediaListResult, BlobStorage } from "../src/types.ts"

function photo(width: number, height: number, color = { b: 40, g: 120, r: 200 }) {
  return sharp({ create: { background: { ...color, alpha: 1 }, channels: 3, height, width } }).jpeg().toBuffer()
}

function request(url = "https://example.test/photo", headers?: Record<string, string>) {
  return new Request(url, { headers })
}

function recordingTransformer(): BlobImageTransformer & { operations: BlobImageOperation[] } {
  const operations: BlobImageOperation[] = []
  const sharpTransformer = createSharpImageTransformer(sharp as never)
  return {
    name: "recording",
    operations,
    transform(input, operation) {
      operations.push(operation)
      return sharpTransformer.transform(input, operation)
    },
  }
}

describe("media records on the fs driver", () => {
  let directory: string
  let driver: ReturnType<typeof createDriver>
  let storage: BlobStorage

  beforeEach(async () => {
    ;({ base: directory, driver, storage } = await fsStorage("vitehub-blob-media-", {
      images: createSharpImageTransformer(sharp as never),
      url: pathname => `/_vitehub/blob/${pathname}`,
    }))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("serves manual screen replacements without an image engine or derived files", async () => {
    const manual = createBlobStorage(driver, "default", { images: false, url: path => `/uploads/${path}` })
    const original = await photo(1600, 900)
    const portrait = await photo(400, 500)
    ok(await manual.media.put("lake.jpg", original))
    await expect(manual.media.update("lake.jpg", { quality: 75 })).rejects.toThrow("onUpload")
    const record = ok(await manual.media.replaceCrop("lake.jpg", "mobile", portrait))
    expect(mediaPicture(record)).toMatchObject({
      img: { src: "/uploads/lake.jpg" },
      sources: [{ media: "(max-width: 640px)", srcset: "/uploads/lake.jpg?crop=mobile" }],
    })
    const response = await manual.serve(request(), "lake.jpg", { variant: { crop: "mobile" } })
    expect(Buffer.from(await response.arrayBuffer())).toEqual(portrait)
    expect(ok(await manual.media.variants("lake.jpg"))).toEqual([])
    expect(Buffer.from(await (await manual.serve(request(), "lake.jpg")).arrayBuffer())).toEqual(original)
  })

  it("prepares only opted-in screen sizes and keeps the original", async () => {
    const optimized = createBlobStorage(driver, "default", { images: { onUpload: true, transformer: "sharp", quality: 81 }, url: path => `/uploads/${path}` })
    const original = await photo(2400, 1200)
    const record = ok(await optimized.media.put("mountain.jpg", original))
    expect(ok(await optimized.media.variants(record.pathname))).toHaveLength(3)
    expect(mediaPicture(record).img.src).toBe("/uploads/mountain.jpg?w=1920&q=81")
    const screens = { small: 320, large: 1200 }
    ok(await optimized.media.update(record.pathname, { screens, quality: 64 }))
    const edited = ok(await optimized.media.get(record.pathname))!
    expect(mediaPicture(edited)).toMatchObject({
      sources: [{ media: "(max-width: 320px)", srcset: "/uploads/mountain.jpg?w=320&q=64" }],
      img: { src: "/uploads/mountain.jpg?w=1200&q=64" },
    })
    expect(ok(await optimized.media.variants(record.pathname))).toHaveLength(2)
    await expect(optimized.media.update(record.pathname, { screens: { small: 50, large: 50 } })).rejects.toThrow("distinct widths")
    await expect(optimized.media.update(record.pathname, { quality: 101 })).rejects.toThrow("quality")
    expect(Buffer.from(await (await optimized.serve(request(), record.pathname)).arrayBuffer())).toEqual(original)
  })

  it("stores a probed, hashed record as a JSON sidecar in the same store", async () => {
    const bytes = await photo(1200, 800)
    const record = ok(await storage.media.put("posts/cover.jpg", bytes, { alt: "A red field", focal: { x: 0.25, y: 0.5 } }))
    expect(record).toMatchObject({
      alt: "A red field",
      color: expect.stringMatching(/^#[0-9a-f]{6}$/),
      contentType: "image/jpeg",
      focal: { x: 0.25, y: 0.5 },
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      height: 800,
      pathname: "posts/cover.jpg",
      size: bytes.byteLength,
      url: "/_vitehub/blob/posts/cover.jpg",
      width: 1200,
    })
    const sidecar = JSON.parse(await readFile(join(directory, "_vitehub/media/records/posts/cover.jpg.json"), "utf8"))
    expect(sidecar).toMatchObject({ alt: "A red field", hash: record.hash, pathname: "posts/cover.jpg", width: 1200 })
    expect(sidecar).not.toHaveProperty("url")
    expect(ok(await storage.media.get({ pathname: "posts/cover.jpg" }))).toEqual(record)
  })

  it("keeps ViteHub's media namespace out of public writes, serving, and reference pathnames", async () => {
    await storage.media.put("cover.jpg", await photo(10, 10))
    expect((await storage.put("_vitehub/media/records/cover.jpg.json", "{}"))[0]).toMatchObject({ code: "BLOB_RESERVED_PATH" })
    expect((await storage.media.put("_vitehub/media/x.jpg", "x"))[0]).toMatchObject({ code: "BLOB_RESERVED_PATH" })
    expect((await storage.serve(request(), "_vitehub/media/records/cover.jpg.json")).status).toBe(404)
  })

  it("deduplicates uploads by content hash when asked", async () => {
    const bytes = await photo(64, 64)
    const first = ok(await storage.media.put("a/one.jpg", bytes))
    const duplicate = ok(await storage.media.put("b/two.jpg", bytes, { dedupe: true }))
    expect(duplicate.pathname).toBe("a/one.jpg")
    expect(ok(await storage.head("b/two.jpg"))).toBeNull()
    const copy = ok(await storage.media.put("b/two.jpg", bytes))
    expect(copy).toMatchObject({ hash: first.hash, pathname: "b/two.jpg" })
  })

  it("stores uploads from a host Standard Context request", async () => {
    const form = new FormData()
    form.append("files", new File([await photo(16, 16)], "photo.jpg", { type: "image/jpeg" }))
    const event = { "~standard": { vendor: "test", req: new Request("https://example.test/upload", { body: form, method: "POST" }), res: {} } }

    const [record] = ok(await storage.media.handleUpload(event, { folder: "uploads" }))

    expect(record).toMatchObject({ height: 16, pathname: "uploads/photo.jpg", width: 16 })
  })

  it("dedupes multipart uploads into a folder by default", async () => {
    const bytes = await photo(32, 32)
    const upload = async () => {
      const form = new FormData()
      form.append("files", new File([bytes], "../photo.jpg", { type: "image/jpeg" }))
      return ok(await storage.media.handleUpload(new H3Event(new Request("https://example.test/upload", { body: form, method: "POST" })), { folder: "uploads/2026" }))
    }
    const [first] = await upload()
    const [second] = await upload()
    expect(first).toMatchObject({ height: 32, pathname: "uploads/2026/photo.jpg", width: 32 })
    expect(second!.pathname).toBe("uploads/2026/photo.jpg")
  })

  it("rebuilds a stale record after a plain write and keeps editorial fields", async () => {
    await storage.media.put("hero.jpg", await photo(400, 200), { alt: "Hero", caption: "Caption" })
    await storage.put("hero.jpg", await photo(100, 300))
    const [listed] = ok(await storage.media.list()).items
    expect(listed).toMatchObject({ alt: "Hero", pathname: "hero.jpg" })
    expect(listed).not.toHaveProperty("width")
    expect(ok(await storage.media.get("hero.jpg"))).toMatchObject({ alt: "Hero", caption: "Caption", height: 300, width: 100 })
  })

  it("builds records for objects written without media", async () => {
    await storage.put("plain/notes.txt", "hello")
    expect(ok(await storage.media.get("plain/notes.txt"))).toMatchObject({ contentType: "text/plain; charset=utf-8", hash: expect.any(String), pathname: "plain/notes.txt", size: 5 })
    expect(ok(await storage.media.get("plain/missing.txt"))).toBeNull()
  })

  it("updates alt text, focal point, and crops, and validates input", async () => {
    await storage.media.put("hero.jpg", await photo(400, 200))
    const updated = ok(await storage.media.update("hero.jpg", {
      alt: "Mountains",
      crops: { mobile: { aspect: "4:5", focal: { x: 0.8, y: 0.5 } }, square: { aspect: "1:1" } },
      focal: { x: 0.3, y: 0.3 },
    }))
    expect(updated).toMatchObject({ alt: "Mountains", crops: { mobile: { aspect: "4:5", focal: { x: 0.8, y: 0.5 } }, square: { aspect: "1:1" } }, focal: { x: 0.3, y: 0.3 } })
    const cleared = ok(await storage.media.update("hero.jpg", { alt: null, crops: { square: null }, focal: null }))
    expect(cleared).not.toHaveProperty("alt")
    expect(cleared).not.toHaveProperty("focal")
    expect(Object.keys(cleared.crops!)).toEqual(["mobile"])
    await expect(storage.media.update("hero.jpg", { focal: { x: 2, y: 0 } })).rejects.toThrow("from 0 to 1")
    await expect(storage.media.update("hero.jpg", { crops: { "bad name": { aspect: "1:1" } } })).rejects.toThrow("Crop name")
    await expect(storage.media.update("hero.jpg", { crops: { wide: { aspect: "wide" } } })).rejects.toThrow("aspect")
    const [error] = await storage.media.update("missing.jpg", { alt: "x" })
    expect(error?.code).toBe("BLOB_NOT_FOUND")
  })

  it("moves an object with its record and crop replacements, and invalidates variants", async () => {
    await storage.media.put("old/hero.jpg", await photo(400, 200), { alt: "Hero" })
    ok(await storage.media.replaceCrop("old/hero.jpg", "mobile", await photo(80, 100)))
    await (await storage.serve(request(), "old/hero.jpg", { variant: { width: 64 } })).body?.cancel()
    expect(ok(await storage.media.variants("old/hero.jpg"))).toHaveLength(1)
    const before = ok(await storage.media.get("old/hero.jpg"))!

    const moved = ok(await storage.media.move("old/hero.jpg", "new/hero.jpg"))
    expect(moved).toMatchObject({ alt: "Hero", hash: before.hash, pathname: "new/hero.jpg", url: "/_vitehub/blob/new/hero.jpg" })
    expect(moved.crops!.mobile!.replacement!.pathname).not.toBe(before.crops!.mobile!.replacement!.pathname)
    expect(ok(await storage.get(moved.crops!.mobile!.replacement!.pathname))).not.toBeNull()
    expect(ok(await storage.get(before.crops!.mobile!.replacement!.pathname))).toBeNull()
    expect(ok(await storage.head("old/hero.jpg"))).toBeNull()
    expect(ok(await storage.media.get("old/hero.jpg"))).toBeNull()
    const derived = ok(await storage.list({ prefix: "_vitehub/derived/" }))
    expect(derived.items).toHaveLength(0)
    expect(ok(await storage.list({ prefix: "_vitehub/media/records/" })).items.map(object => object.pathname)).toEqual(["_vitehub/media/records/new/hero.jpg.json"])

    await storage.media.put("other.jpg", await photo(10, 10))
    const [conflict] = await storage.media.move("other.jpg", "new/hero.jpg")
    expect(conflict?.code).toBe("BLOB_CONFLICT")
    expect(ok(await storage.media.move("other.jpg", "new/hero.jpg", { overwrite: true })).pathname).toBe("new/hero.jpg")
  })

  it("removes an object with its record, crops, hash entry, and variants", async () => {
    const record = ok(await storage.media.put("gone.jpg", await photo(100, 100)))
    ok(await storage.media.replaceCrop("gone.jpg", "wide", await photo(160, 90)))
    await (await storage.serve(request(), "gone.jpg", { variant: { crop: "wide", width: 64 } })).body?.cancel()
    ok(await storage.media.remove("gone.jpg"))
    expect(ok(await storage.list({ prefix: "_vitehub/" })).items.map(item => item.pathname)).toEqual(["_vitehub/media/hashes/initialized.json"])
    expect(ok(await storage.media.put("again.jpg", await photo(100, 100), { dedupe: true })).pathname).toBe("again.jpg")
    expect(record.hash).toBeDefined()
  })

  function countSingleItemPages(prefix: string) {
    const list = driver.list.bind(driver)
    let pages = 0
    vi.spyOn(driver, "list").mockImplementation((options) => {
      if (options?.prefix !== prefix) return list(options)
      pages++
      return list({ ...options, limit: 1 })
    })
    return () => pages
  }

  it("repairs the hash index without scanning records when references are tracked", async () => {
    ok(await storage.media.put("original.txt", "same"))
    ok(await storage.media.put("a.txt", "other"))
    ok(await storage.media.put("b.txt", "same"))
    ok(await storage.media.put("c.txt", "same"))
    const pages = countSingleItemPages("_vitehub/media/records/")

    ok(await storage.media.remove("c.txt"))
    ok(await storage.media.remove("original.txt"))

    expect(ok(await storage.media.put("again.txt", "same", { dedupe: true })).pathname).toBe("b.txt")
    expect(pages()).toBe(0)
  })

  it("shares legacy discovery across distinct deduplicated uploads", async () => {
    const pages = countSingleItemPages("_vitehub/media/records/")
    for (const name of ["first", "second", "third"]) {
      ok(await storage.media.put(`${name}.txt`, name, { dedupe: true }))
    }
    expect(pages()).toBe(1)
  })

  it("recovers an unindexed pre-upgrade record after removing a newer owner", async () => {
    ok(await storage.put("older.txt", "same"))
    const older = ok(await storage.media.get("older.txt"))!
    await driver.delete([`_vitehub/media/hashes/${older.hash}.json`, "_vitehub/media/hashes/initialized.json"])
    const upgraded = createBlobStorage(driver, "default", { images: false })
    ok(await upgraded.media.put("newer.txt", "same"))
    ok(await upgraded.media.remove("newer.txt"))
    expect(ok(await upgraded.media.put("again.txt", "same", { dedupe: true })).pathname).toBe("older.txt")
  })

  it("indexes a plain upload when media analysis saves its record", async () => {
    ok(await storage.media.put("a.txt", "same"))
    ok(await storage.put("b.txt", "same"))
    ok(await storage.media.get("b.txt"))
    ok(await storage.media.remove("a.txt"))
    expect(ok(await storage.media.put("again.txt", "same", { dedupe: true })).pathname).toBe("b.txt")
  })

  it.each(["move", "add", "overwrite", "replace"])("keeps legacy duplicates discoverable after %s and removal", async (operation) => {
    const original = ok(await storage.media.put("a.txt", "same"))
    ok(await storage.media.put("b.txt", "same"))
    await driver.put(`_vitehub/media/hashes/${original.hash}.json`, JSON.stringify({ pathname: "a.txt" }), { contentType: "application/json" })

    if (operation === "move") ok(await storage.media.move("a.txt", "c.txt"))
    else if (operation === "overwrite") {
      ok(await storage.media.put("other.txt", "other"))
      ok(await storage.media.move("other.txt", "a.txt", { overwrite: true }))
    }
    else if (operation === "replace") ok(await storage.media.put("a.txt", "other"))
    else {
      ok(await storage.media.put("c.txt", "same"))
      ok(await storage.media.remove("a.txt"))
    }
    if (operation === "move" || operation === "add") ok(await storage.media.remove("c.txt"))

    expect(ok(await storage.media.put("again.txt", "same", { dedupe: true })).pathname).toBe("b.txt")
  })

  it("rebuilds all owners from record pages for legacy hash entries", async () => {
    const original = ok(await storage.media.put("original.txt", "same"))
    ok(await storage.media.put("a.txt", "other"))
    ok(await storage.media.put("b.txt", "same"))
    ok(await storage.media.put("c.txt", "same"))
    await driver.put(`_vitehub/media/hashes/${original.hash}.json`, JSON.stringify({ pathname: "original.txt" }), { contentType: "application/json" })
    const pages = countSingleItemPages("_vitehub/media/records/")

    ok(await storage.media.remove("original.txt"))

    expect(ok(await storage.media.put("again.txt", "same", { dedupe: true })).pathname).toBe("b.txt")
    expect(pages()).toBe(3)
  })

  it("removes owner-scoped crop replacements without scanning other records", async () => {
    ok(await storage.media.put("hero.jpg", await photo(100, 100)))
    const withCrop = ok(await storage.media.replaceCrop("hero.jpg", "mobile", await photo(80, 100)))
    ok(await storage.media.put("other.jpg", await photo(50, 50)))
    const pages = countSingleItemPages("_vitehub/media/records/")

    ok(await storage.media.remove("hero.jpg"))

    expect(pages()).toBe(0)
    expect(ok(await storage.head(withCrop.crops!.mobile!.replacement!.pathname))).toBeNull()
  })

  it("removes a folder containing shared-hash duplicates cleanly with bounded concurrency", async () => {
    for (let index = 0; index < 16; index++) {
      ok(await storage.media.put(`batch/file-${index}.txt`, index % 2 === 0 ? "shared-content" : `unique-${index}`))
    }
    ok(await storage.media.put("keep.txt", "shared-content"))

    expect(ok(await storage.media.removeFolder("batch", { force: true }))).toEqual({ removed: 16 })
    expect(ok(await storage.list({ prefix: "batch/" })).items).toEqual([])
    expect(ok(await storage.list({ prefix: "_vitehub/media/records/batch/" })).items).toEqual([])
    expect(ok(await storage.media.put("deduped.txt", "shared-content", { dedupe: true })).pathname).toBe("keep.txt")

    ok(await storage.media.remove("keep.txt"))
    expect(ok(await storage.list({ prefix: "_vitehub/media/hashes/" })).items.map(item => item.pathname)).toEqual(["_vitehub/media/hashes/initialized.json"])
  })

  it("stops at the first non-marker page in an occupied move destination", async () => {
    ok(await storage.media.put("drafts/file.txt", "draft"))
    ok(await storage.media.createFolder("archive"))
    ok(await storage.media.put("archive/a.txt", "one"))
    ok(await storage.media.put("archive/b.txt", "two"))
    const pages = countSingleItemPages("archive/")

    const [error] = await storage.media.moveFolder("drafts", "archive")

    expect(error?.code).toBe("BLOB_CONFLICT")
    expect(ok(await storage.head("drafts/file.txt"))).not.toBeNull()
    expect(pages()).toBe(2)
  })

  it.each(["move", "remove"])("leaves the source intact if the next page fails during a folder %s", async (operation) => {
    ok(await storage.media.put("drafts/a.txt", "one"))
    ok(await storage.media.put("drafts/b.txt", "two"))
    const list = driver.list.bind(driver)
    vi.spyOn(driver, "list").mockImplementation(async (options) => {
      if (options?.prefix !== "drafts/") return list(options)
      if (options.cursor) throw new Error("Cannot list the next page")
      return list({ ...options, limit: 1 })
    })

    const [error] = operation === "move"
      ? await storage.media.moveFolder("drafts", "archive")
      : await storage.media.removeFolder("drafts", { force: true })

    expect(error?.code).toBe("BLOB_OPERATION_FAILED")
    expect(ok(await storage.head("drafts/a.txt"))).not.toBeNull()
    expect(ok(await storage.head("drafts/b.txt"))).not.toBeNull()
    expect(ok(await storage.head("archive/a.txt"))).toBeNull()
  })

  it("creates, lists, moves, and removes folders", async () => {
    ok(await storage.media.createFolder("albums/empty/"))
    await storage.media.put("albums/summer/a.jpg", await photo(10, 10))
    await storage.media.put("albums/summer/nested/b.jpg", await photo(10, 10))
    await storage.media.put("albums/cover.jpg", await photo(10, 10))

    const root = ok(await storage.media.list())
    expect(root.folders).toEqual(["albums/"])
    const albums = ok(await storage.media.list({ prefix: "albums/" }))
    expect(albums.folders).toEqual(["albums/empty/", "albums/summer/"])
    expect(albums.items.map(item => item.pathname)).toEqual(["albums/cover.jpg"])
    expect(ok(await storage.media.list({ prefix: "albums/empty/" })).items).toEqual([])

    const [notEmpty] = await storage.media.removeFolder("albums/summer")
    expect(notEmpty?.code).toBe("BLOB_CONFLICT")
    const [into] = await storage.media.moveFolder("albums", "albums/summer/x").catch(error => [error] as const)
    expect(String(into)).toContain("into itself")
    const [occupied] = await storage.media.moveFolder("albums/summer", "albums")
    expect(occupied?.code).toBe("BLOB_CONFLICT")

    expect(ok(await storage.media.moveFolder("albums/summer", "archive/2026"))).toEqual({ moved: 2 })
    expect(ok(await storage.media.get("archive/2026/nested/b.jpg"))).toMatchObject({ width: 10 })
    expect(ok(await storage.media.list({ prefix: "albums/" })).folders).toEqual(["albums/empty/"])

    expect(ok(await storage.media.removeFolder("albums/empty"))).toEqual({ removed: 0 })
    expect(ok(await storage.media.removeFolder("archive", { force: true }))).toEqual({ removed: 2 })
    expect(ok(await storage.list({ prefix: "archive/" })).items).toEqual([])
    expect(ok(await storage.list({ prefix: "_vitehub/media/records/archive/" })).items).toEqual([])
  })

  it("hides .vitehub entries from media.list() and rejects .vitehub targets", async () => {
    await storage.media.put("photo.jpg", await photo(10, 10))
    const realList = driver.list.bind(driver)
    vi.spyOn(driver, "list").mockImplementation(async (options) => {
      const page = await realList(options)
      const internalObject = {
        contentType: "application/json",
        etag: "internal-etag",
        metadata: {},
        pathname: ".vitehub/internal.json",
        size: 2,
        uploadedAt: new Date(0),
      }
      if (options?.folded) {
        return {
          ...page,
          folders: [".vitehub/", ...page.folders],
        }
      }
      return {
        ...page,
        items: [internalObject, ...page.items],
      }
    })

    const folded = ok(await storage.media.list())
    expect(folded.folders).toEqual([])
    expect(folded.items.map(item => item.pathname)).toEqual(["photo.jpg"])

    const flat = ok(await storage.media.list({ folded: false }))
    expect(flat.items.map(item => item.pathname)).toEqual(["photo.jpg"])

    const [putError] = await storage.media.put(".vitehub/a.jpg", await photo(10, 10))
    expect(putError?.code).toBe("BLOB_RESERVED_PATH")
    const [getError] = await storage.media.get(".vitehub/internal.json")
    expect(getError?.code).toBe("BLOB_RESERVED_PATH")
    const [folderError] = await storage.media.createFolder(".vitehub/sub")
    expect(folderError?.code).toBe("BLOB_RESERVED_PATH")
  })

  it("skips empty filtered pages in media.list() when leading objects are reserved paths or folder markers", async () => {
    ok(await storage.media.createFolder("01-empty"))
    ok(await storage.media.createFolder("02-empty"))
    await storage.media.put("z-1.jpg", await photo(10, 10))
    await storage.media.put("z-2.jpg", await photo(10, 10))
    await storage.media.put("z-3.jpg", await photo(10, 10))

    const first = ok(await storage.media.list({ folded: false, limit: 2 }))
    expect(first.items.length).toBeGreaterThan(0)
    expect(first.items.length).toBeLessThanOrEqual(2)

    const collected = first.items.map(item => item.pathname)
    let cursor = first.cursor
    while (cursor) {
      const page: BlobMediaListResult = ok(await storage.media.list({ cursor, folded: false, limit: 2 }))
      collected.push(...page.items.map(item => item.pathname))
      cursor = page.cursor
    }

    expect(collected).toEqual(["z-1.jpg", "z-2.jpg", "z-3.jpg"])
  })

  it("paginates across mixed reserved and media objects without skipping or duplicating items", async () => {
    ok(await storage.media.createFolder("m-empty"))
    for (const name of ["a.jpg", "b.jpg", "m.jpg", "y.jpg", "z.jpg"]) {
      await storage.media.put(name, await photo(10, 10))
    }

    const collected: string[] = []
    let cursor: string | null = null
    do {
      const page: BlobMediaListResult = ok(await storage.media.list({ folded: false, limit: 2, ...(cursor ? { cursor } : {}) }))
      if (page.cursor !== null) expect(page.items.length).toBeGreaterThan(0)
      collected.push(...page.items.map(item => item.pathname))
      cursor = page.cursor
    } while (cursor)

    expect(collected).toEqual(["a.jpg", "b.jpg", "m.jpg", "y.jpg", "z.jpg"])
  })

  it("skips reserved-only folded pages and stops on a non-advancing cursor", async () => {
    const pages = [
      { cursor: "p2", folders: [".vitehub/", "_vitehub/"], items: [] },
      { cursor: "p3", folders: ["albums/"], items: [] },
    ]
    let calls = 0
    vi.spyOn(driver, "list").mockImplementation(async () => pages[calls++] ?? { cursor: null, folders: [], items: [] })

    const page = ok(await storage.media.list({ folded: true, limit: 2 }))
    expect(calls).toBe(2)
    expect(page.folders).toEqual(["albums/"])
    expect(page.items).toEqual([])
    expect(page.cursor).toBe("p3")

    let stuckCalls = 0
    vi.spyOn(driver, "list").mockImplementation(async () => {
      stuckCalls++
      return { cursor: "stuck", folders: [], items: [] }
    })

    const stuck = ok(await storage.media.list({ cursor: "stuck", folded: false, limit: 1 }))
    expect(stuckCalls).toBe(1)
    expect(stuck.items).toEqual([])
    expect(stuck.cursor).toBeNull()
  })

  it("caps empty page scans per media.list() call and returns a continuation cursor", async () => {
    const visibleBytes = await photo(10, 10)
    await storage.media.put("visible.jpg", visibleBytes)
    const visibleObject = {
      contentType: "image/jpeg",
      etag: "visible-etag",
      metadata: {},
      pathname: "visible.jpg",
      size: visibleBytes.byteLength,
      uploadedAt: new Date(0),
    }
    const hiddenObject = (index: number) => ({
      contentType: "application/json",
      etag: `hidden-etag-${index}`,
      metadata: {},
      pathname: `_vitehub/media/records/hidden-${index}.json`,
      size: 2,
      uploadedAt: new Date(0),
    })

    const requestedCursors: Array<string | null | undefined> = []
    vi.spyOn(driver, "list").mockImplementation(async (options) => {
      requestedCursors.push(options?.cursor)
      const index = options?.cursor ? Number(options.cursor.slice(1)) : 0
      if (index < 12) {
        return {
          cursor: `p${index + 1}`,
          folders: [],
          items: [hiddenObject(index)],
        }
      }
      return {
        cursor: null,
        folders: [],
        items: [visibleObject],
      }
    })

    const first = ok(await storage.media.list({ folded: false, limit: 1 }))
    expect(requestedCursors).toHaveLength(10)
    expect(first.items).toEqual([])
    expect(first.folders).toEqual([])
    expect(first.cursor).toBe("p10")

    const resumed = ok(await storage.media.list({ cursor: first.cursor!, folded: false, limit: 1 }))
    expect(requestedCursors).toHaveLength(13)
    expect(requestedCursors[10]).toBe("p10")
    expect(resumed.items.map(item => item.pathname)).toEqual(["visible.jpg"])
    expect(resumed.cursor).toBeNull()
  })
})

describe("image variants on the fs driver", () => {
  let driver: ReturnType<typeof createDriver>
  let storage: BlobStorage
  let transformer: ReturnType<typeof recordingTransformer>

  beforeEach(async () => {
    transformer = recordingTransformer()
    ;({ driver, storage } = await fsStorage("vitehub-blob-variants-", { images: transformer }))
    await storage.media.put("photo.jpg", await photo(2000, 1000), { focal: { x: 0.9, y: 0.5 } })
    transformer.operations.length = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("serves a resized WebP, caches it, and answers revalidation without transforming", async () => {
    const first = await storage.serve(request(), "photo.jpg", { variant: { width: 640 } })
    expect(first.status).toBe(200)
    const bytes = new Uint8Array(await first.arrayBuffer())
    expect(first.headers.get("content-type")).toBe("image/webp")
    expect(await sharp(bytes).metadata()).toMatchObject({ format: "webp", height: 320, width: 640 })
    await (await storage.serve(request(), "photo.jpg", { variant: { width: 640 } })).body?.cancel()
    expect(transformer.operations).toHaveLength(1)
    const conditional = request(undefined, { "if-none-match": first.headers.get("etag")! })
    const notModified = await storage.serve(conditional, "photo.jpg", { variant: { width: 640 } })
    expect(notModified.status).toBe(304)
    expect(notModified.body).toBeNull()
    const [variant] = ok(await storage.media.variants("photo.jpg"))
    expect(variant).toMatchObject({ contentType: "image/webp", key: "image:v1;src=original;out=640x320;fmt=webp;q=75;engine=recording", size: bytes.byteLength, source: "photo.jpg" })
  })

  describe("store reads", () => {
    const record = "_vitehub/media/records/photo.jpg.json"
    const derived = expect.stringMatching(/^_vitehub\/derived\//)
    let reads: string[][]
    let pending: number

    function track<T, TArgs extends unknown[]>(read: (pathname: string, ...args: TArgs) => Promise<T>) {
      return async (pathname: string, ...args: TArgs) => {
        if (pending++ === 0) reads.push([])
        reads.at(-1)!.push(pathname)
        try {
          await new Promise(resolve => setTimeout(resolve, 5))
          return await read(pathname, ...args)
        }
        finally {
          pending--
        }
      }
    }

    beforeEach(async () => {
      await (await storage.serve(request(), "photo.jpg", { variant: { width: 640 } })).body?.cancel()
      reads = []
      pending = 0
      const { get, getStream, head } = driver
      vi.spyOn(driver, "get").mockImplementation(track(pathname => get.call(driver, pathname)))
      if (getStream) vi.spyOn(driver, "getStream").mockImplementation(track((pathname, options) => getStream.call(driver, pathname, options)))
      vi.spyOn(driver, "head").mockImplementation(track(pathname => head.call(driver, pathname)))
    })

    it("serves a stored variant from two rounds of reads, with one metadata read of the source", async () => {
      const response = await storage.serve(request(), "photo.jpg", { variant: { width: 640 } })
      await response.body?.cancel()
      expect(response.status).toBe(200)
      expect(reads).toEqual([["photo.jpg", record], [derived]])
    })

    it("answers a matching If-None-Match from one round of reads", async () => {
      const { headers } = await storage.serve(request(), "photo.jpg", { variant: { width: 640 } })
      reads = []
      const response = await storage.serve(request(undefined, { "if-none-match": headers.get("etag")! }), "photo.jpg", { variant: { width: 640 } })
      expect(response.status).toBe(304)
      expect(reads).toEqual([["photo.jpg", record]])
    })

    it("stops serving a stored variant after the source is deleted", async () => {
      ok(await storage.delete("photo.jpg"))
      const response = await storage.serve(request(), "photo.jpg", { variant: { width: 640 } })
      expect(response.status).toBe(404)
    })
  })

  it("serves a cold variant of a plain put() with one record read, one source download, one decode, and backfills color on media.get()", async () => {
    ok(await storage.put("cold.jpg", await photo(1280, 800, { b: 40, g: 120, r: 200 })))
    transformer.operations.length = 0
    const get = vi.spyOn(driver, "get")
    const getArrayBuffer = vi.spyOn(driver, "getArrayBuffer")

    const cold = await storage.serve(request(), "cold.jpg", { variant: { width: 380 } })
    expect(cold.status).toBe(200)
    expect(await sharp(new Uint8Array(await cold.arrayBuffer())).metadata()).toMatchObject({ format: "webp", height: 240, width: 384 })
    expect(get.mock.calls.filter(([pathname]) => pathname === "_vitehub/media/records/cold.jpg.json")).toHaveLength(1)
    expect(get.mock.calls.filter(([pathname]) => pathname === "cold.jpg")).toHaveLength(0)
    expect(getArrayBuffer.mock.calls.filter(([pathname]) => pathname === "cold.jpg")).toHaveLength(1)
    expect(transformer.operations).toEqual([{ format: "webp", height: 240, quality: 75, width: 384 }])

    get.mockClear()
    getArrayBuffer.mockClear()
    transformer.operations.length = 0
    const warm = await storage.serve(request(), "cold.jpg", { variant: { width: 380 } })
    await warm.body?.cancel()
    expect(warm.status).toBe(200)
    expect(getArrayBuffer).not.toHaveBeenCalled()
    expect(transformer.operations).toEqual([])

    const record = ok(await storage.media.get("cold.jpg"))!
    expect(record).toMatchObject({
      color: expect.stringMatching(/^#[0-9a-f]{6}$/),
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      height: 800,
      pathname: "cold.jpg",
      width: 1280,
    })
    expect(transformer.operations).toEqual([{ format: "png", height: 1, width: 1 }])

    getArrayBuffer.mockClear()
    transformer.operations.length = 0
    expect(ok(await storage.media.get("cold.jpg"))).toEqual(record)
    expect(getArrayBuffer).not.toHaveBeenCalled()
    expect(transformer.operations).toEqual([])
  })

  it("deduplicates concurrent cold variants of a plain put() into one transform", async () => {
    ok(await storage.put("concurrent.jpg", await photo(1280, 800)))
    transformer.operations.length = 0
    const get = vi.spyOn(driver, "get")

    const [first, second] = await Promise.all([
      storage.serve(request(), "concurrent.jpg", { variant: { width: 380 } }),
      storage.serve(request(), "concurrent.jpg", { variant: { width: 380 } }),
    ])
    const [firstBytes, secondBytes] = await Promise.all([first.arrayBuffer(), second.arrayBuffer()])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(Buffer.from(firstBytes)).toEqual(Buffer.from(secondBytes))
    expect(get.mock.calls.filter(([pathname]) => pathname === "concurrent.jpg")).toHaveLength(0)
    expect(transformer.operations).toEqual([{ format: "webp", height: 240, quality: 75, width: 384 }])
  })

  it("replans a cold variant when the source changes after the initial metadata read", async () => {
    ok(await storage.put("raced.jpg", await photo(2000, 1000, { b: 20, g: 20, r: 200 })))
    const replacement = await photo(1000, 2000, { b: 200, g: 20, r: 20 })
    const { getArrayBuffer } = driver
    let replaced = false
    vi.spyOn(driver, "getArrayBuffer").mockImplementation(async (pathname, options) => {
      if (pathname === "raced.jpg" && !replaced) {
        replaced = true
        await driver.put("raced.jpg", replacement, { contentType: "image/jpeg" })
      }
      return getArrayBuffer.call(driver, pathname, options)
    })

    const response = await storage.serve(request(), "raced.jpg", { variant: { width: 640 } })
    const image = sharp(new Uint8Array(await response.arrayBuffer()))
    expect(response.status).toBe(200)
    expect(await image.metadata()).toMatchObject({ height: 1280, width: 640 })
    const { channels } = await image.stats()
    expect(channels[2]!.mean).toBeGreaterThan(channels[0]!.mean)
    const again = await storage.serve(request(), "raced.jpg", { variant: { width: 640 } })
    await again.body?.cancel()
    expect(again.headers.get("etag")).toBe(response.headers.get("etag"))
  })

  it("preserves edits published while analyzing a missing record without conditional creation", async () => {
    const { putIf: _putIf, ...plain } = driver
    const store = createBlobStorage(plain, "default", { images: transformer })
    ok(await store.put("editing.jpg", await photo(400, 200)))
    vi.spyOn(plain, "getArrayBuffer").mockImplementationOnce(async (path, options) => {
      ok(await storage.media.update(path, { alt: "Edited" }))
      return driver.getArrayBuffer(path, options)
    })
    await (await store.serve(request(), "editing.jpg", { variant: { width: 380 } })).body?.cancel()
    expect(ok(await storage.media.get("editing.jpg"))).toMatchObject({ alt: "Edited" })
  })

  it.each([true, false])("checks a cached variant without source ETags before responding, conditional: %s", async (conditional) => {
    const { head, getArrayBuffer } = driver
    vi.spyOn(driver, "head").mockImplementation(async (path) => {
      const object = await head.call(driver, path)
      return object && { ...object, etag: undefined }
    })
    const options = { variant: { width: 640 } }
    const first = await storage.serve(request(), "photo.jpg", options)
    await first.body?.cancel()
    const replacement = await photo(1000, 2000)
    vi.spyOn(driver, "getArrayBuffer").mockImplementationOnce(async (path, readOptions) => {
      const bytes = await getArrayBuffer.call(driver, path, readOptions)
      await driver.put(path, replacement, { contentType: "image/jpeg" })
      return bytes
    })
    const headers = conditional ? { "if-none-match": first.headers.get("etag")! } : undefined
    const response = await storage.serve(request(undefined, headers), "photo.jpg", options)
    expect(response.status).toBe(200)
    expect(response.headers.get("etag")).not.toBe(first.headers.get("etag"))
    expect(await sharp(new Uint8Array(await response.arrayBuffer())).metadata()).toMatchObject({ height: 1280, width: 640 })
  })

  it("stores color on the first write without conditional replacement", async () => {
    const { putIf: _putIf, ...plain } = driver
    const store = createBlobStorage(plain, "default", { images: transformer })
    ok(await store.put("plain.jpg", await photo(400, 200)))
    await (await store.serve(request(), "plain.jpg", { variant: { width: 380 } })).body?.cancel()
    const download = vi.spyOn(plain, "getArrayBuffer")
    expect(ok(await store.media.get("plain.jpg"))?.color).toBeDefined()
    expect(download).not.toHaveBeenCalled()
  })

  it("reloads the source if it changes during color backfill", async () => {
    ok(await storage.put("changed.jpg", await photo(400, 200)))
    await (await storage.serve(request(), "changed.jpg", { variant: { width: 380 } })).body?.cancel()
    const { getArrayBuffer } = driver
    vi.spyOn(driver, "getArrayBuffer").mockImplementationOnce(async (path, options) => {
      ok(await storage.put(path, await photo(100, 300)))
      return getArrayBuffer.call(driver, path, options)
    })
    expect(ok(await storage.media.get("changed.jpg"))).toMatchObject({ width: 100, height: 300 })
  })

  it.each([true, false])("keeps edits during a stale rebuild with conditional replacement: %s", async (conditional) => {
    const { putIf: _putIf, ...plain } = driver
    const adapter = conditional ? driver : plain
    const store = createBlobStorage(adapter, "default", { images: transformer })
    ok(await storage.put("photo.jpg", await photo(400, 200)))
    const { getArrayBuffer } = driver
    vi.spyOn(adapter, "getArrayBuffer").mockImplementationOnce(async (path, options) => {
      ok(await storage.media.update("photo.jpg", { alt: "Edited" }))
      return getArrayBuffer.call(driver, path, options)
    })
    await (await store.serve(request(), "photo.jpg", { variant: { width: 380 } })).body?.cancel()
    expect(ok(await storage.media.get("photo.jpg"))).toMatchObject({ alt: "Edited" })
  })

  it("keeps a record published after the parallel read missed it", async () => {
    vi.spyOn(driver, "get").mockResolvedValueOnce(null)
    const response = await storage.serve(request(), "photo.jpg", { variant: { width: 380 } })
    await response.body?.cancel()
    expect(ok(await storage.media.get("photo.jpg"))).toMatchObject({ focal: { x: 0.9, y: 0.5 } })
  })

  it.each(["success", "color failure", "head failure"])("reloads a concurrent upload before editing during color backfill: %s", async (result) => {
    ok(await storage.put("edit.jpg", await photo(400, 200)))
    await (await storage.serve(request(), "edit.jpg", { variant: { width: 380 } })).body?.cancel()
    const { getArrayBuffer } = driver
    vi.spyOn(driver, "getArrayBuffer").mockImplementationOnce(async (path, options) => {
      const bytes = await getArrayBuffer.call(driver, path, options)
      ok(await storage.media.put(path, await photo(100, 300), { alt: "Portrait" }))
      if (result === "head failure") vi.spyOn(driver, "head").mockRejectedValueOnce(new Error("Head unavailable"))
      if (result === "color failure") vi.spyOn(transformer, "transform").mockRejectedValueOnce(new Error("Color unavailable"))
      return bytes
    })
    ok(await storage.media.update("edit.jpg", { caption: "Edited" }))
    expect(ok(await storage.media.get("edit.jpg"))).toMatchObject({ alt: "Portrait", caption: "Edited", width: 100, height: 300 })
  })

  it.each([true, false])("does not serve a cold variant deleted during transformation with ETags enabled: %s", async (etag) => {
    ok(await storage.put("deleted.jpg", await photo(400, 200)))
    if (!etag) {
      const { head } = driver
      vi.spyOn(driver, "head").mockImplementation(async (path) => {
        const object = await head.call(driver, path)
        return object && { ...object, etag: undefined }
      })
    }
    const { transform } = transformer
    vi.spyOn(transformer, "transform").mockImplementationOnce(async (input, operation) => {
      await driver.delete(["deleted.jpg"])
      return transform(input, operation)
    })
    const response = await storage.serve(request(), "deleted.jpg", { variant: { width: 380 } })
    expect(response.status).toBe(404)
  })

  it("repairs malformed sidecars so warm variants skip source analysis", async () => {
    await driver.put("_vitehub/media/records/photo.jpg.json", "{", { contentType: "application/json" })
    const serve = () => storage.serve(request(), "photo.jpg", { variant: { width: 380 } })
    await (await serve()).body?.cancel()
    const download = vi.spyOn(driver, "getArrayBuffer")
    await (await serve()).body?.cancel()
    expect(download).not.toHaveBeenCalled()
  })

  it("keeps newer edits when a cached record needs color", async () => {
    const record = ok(await storage.media.get("photo.jpg"))!
    const cached = new Blob([JSON.stringify({ ...record, color: undefined })])
    ok(await storage.media.update("photo.jpg", { alt: "New caption" }))
    vi.spyOn(driver, "get").mockResolvedValueOnce(cached)
    expect(ok(await storage.media.get("photo.jpg"))).toMatchObject({ alt: "New caption" })
    expect(ok(await storage.media.get("photo.jpg"))).toMatchObject({ alt: "New caption" })
  })

  it.each(["netlify-blobs", "vercel"])("checks a cached record miss on %s before rebuilding a variant", async (name) => {
    const cached = { ...driver, name }
    const mediaStore = createBlobStorage(cached, "default", { images: transformer })
    const get = vi.spyOn(cached, "get").mockResolvedValueOnce(null)
    const response = await mediaStore.serve(request(), "photo.jpg", { variant: { width: 380 } })
    await response.body?.cancel()
    expect(response.status).toBe(200)
    expect(ok(await storage.media.get("photo.jpg"))).toMatchObject({ focal: { x: 0.9, y: 0.5 } })
    expect(get).toHaveBeenCalledWith("_vitehub/media/records/photo.jpg.json", { fresh: true })
  })

  it("keeps the new upload metadata when the parallel record read sees the previous image", async () => {
    const previous = await driver.get("_vitehub/media/records/photo.jpg.json")
    ok(await storage.media.put("photo.jpg", await photo(1000, 2000), { alt: "Portrait" }))
    vi.spyOn(driver, "get").mockResolvedValueOnce(previous)
    expect(ok(await storage.media.get("photo.jpg"))).toMatchObject({ alt: "Portrait", height: 2000 })
    expect(ok(await storage.media.get("photo.jpg"))).toMatchObject({ alt: "Portrait", height: 2000 })
  })

  it.each([true, false])("replans a changed image with driver ETags enabled: %s", async (etag) => {
    const replacement = await photo(1000, 2000, { b: 200, g: 20, r: 20 })
    const { get, getStream, head } = driver
    if (!etag) {
      vi.spyOn(driver, "head").mockImplementation(async (pathname) => {
        const object = await head.call(driver, pathname)
        return object && { ...object, etag: undefined }
      })
    }
    let replaced = false
    if (etag && getStream) {
      vi.spyOn(driver, "getStream").mockImplementation(async (pathname, streamOptions) => {
        if (pathname === "photo.jpg" && !replaced) {
          replaced = true
          await driver.put("photo.jpg", replacement, { contentType: "image/jpeg" })
        }
        return getStream.call(driver, pathname, streamOptions)
      })
    }
    else {
      vi.spyOn(driver, "get").mockImplementation(async (pathname) => {
        if (pathname === "photo.jpg" && !replaced) {
          replaced = true
          await driver.put("photo.jpg", replacement, { contentType: "image/jpeg" })
        }
        return get.call(driver, pathname)
      })
    }
    const response = await storage.serve(request(), "photo.jpg", { variant: { width: 640 } })
    const image = sharp(new Uint8Array(await response.arrayBuffer()))
    expect(await image.metadata()).toMatchObject({ height: 1280, width: 640 })
    const { channels } = await image.stats()
    expect(response.status).toBe(200)
    expect(channels[2]!.mean).toBeGreaterThan(channels[0]!.mean)
    const again = await storage.serve(request(), "photo.jpg", { variant: { width: 640 } })
    await again.body?.cancel()
    expect(again.headers.get("etag")).toBe(response.headers.get("etag"))
  })

  it("snaps and caps sizes, so arbitrary widths share one cache entry", async () => {
    await storage.serve(request(), "photo.jpg", { variant: { width: 641 } })
    await storage.serve(request(), "photo.jpg", { variant: { width: 700 } })
    await storage.serve(request(), "photo.jpg", { variant: { width: 9000 } })
    await storage.serve(request(), "photo.jpg", { variant: { width: 3000 } })
    expect(transformer.operations.map(operation => [operation.width, operation.height])).toEqual([[750, 375], [2000, 1000]])
    expect(ok(await storage.media.variants("photo.jpg"))).toHaveLength(2)
  })

  it("crops cover variants around the focal point and changes the ETag when the focal point moves", async () => {
    const first = await storage.serve(request(), "photo.jpg", { variant: { height: 256, width: 256 } })
    await first.body?.cancel()
    expect(transformer.operations[0]).toEqual({ extract: { height: 1000, left: 1000, top: 0, width: 1000 }, format: "webp", height: 256, quality: 75, width: 256 })
    await storage.media.update("photo.jpg", { focal: { x: 0, y: 0.5 } })
    expect(ok(await storage.media.variants("photo.jpg"))).toEqual([])
    const second = await storage.serve(request(), "photo.jpg", { variant: { height: 256, width: 256 } })
    await second.body?.cancel()
    expect(transformer.operations[1]!.extract).toEqual({ height: 1000, left: 0, top: 0, width: 1000 })
    expect(second.headers.get("etag")).not.toBe(first.headers.get("etag"))
  })

  it("serves named crops from the focal point, then from an uploaded replacement", async () => {
    await storage.media.update("photo.jpg", { crops: { mobile: { aspect: "4:5" } } })
    await storage.serve(request(), "photo.jpg", { variant: { crop: "mobile", width: 640 } })
    expect(transformer.operations.at(-1)).toMatchObject({ extract: { height: 1000, left: 1200, top: 0, width: 800 }, height: 800, width: 640 })

    const record = ok(await storage.media.replaceCrop("photo.jpg", "mobile", await photo(400, 500, { b: 200, g: 0, r: 0 })))
    expect(record.crops!.mobile).toMatchObject({ aspect: "4:5", replacement: { contentType: "image/jpeg", height: 500, width: 400 } })
    const served = await storage.serve(request(), "photo.jpg", { variant: { crop: "mobile", width: 640 } })
    expect(transformer.operations.at(-1)).toEqual({ format: "webp", height: 500, quality: 75, width: 400 })
    const { data } = await sharp(new Uint8Array(await served.arrayBuffer())).raw().toBuffer({ resolveWithObject: true })
    expect(data[2]).toBeGreaterThan(150)

    const created = ok(await storage.media.replaceCrop("photo.jpg", "story", await photo(90, 160)))
    expect(created.crops!.story!.aspect).toBe("9:16")
    await expect(storage.media.replaceCrop("photo.jpg", "story", "not an image")).rejects.toThrow("JPEG, PNG, WebP, or AVIF")
    const reverted = ok(await storage.media.replaceCrop("photo.jpg", "mobile", null))
    expect(reverted.crops!.mobile).toEqual({ aspect: "4:5" })
    expect(ok(await storage.get(record.crops!.mobile!.replacement!.pathname))).toBeNull()
  })

  it("serves the uncropped image for an unknown crop name", async () => {
    await storage.serve(request(), "photo.jpg", { variant: { crop: "missing", width: 640 } })
    expect(transformer.operations.at(-1)).toEqual({ format: "webp", height: 320, quality: 75, width: 640 })
  })

  it("ignores record read failures for missing and non-image sources", async () => {
    await storage.put("notes.txt", "hello")
    const { get } = driver
    vi.spyOn(driver, "get").mockImplementation(async (pathname) => {
      if (pathname.startsWith("_vitehub/media/records/")) throw new Error("Record unavailable")
      return get.call(driver, pathname)
    })
    const response = await storage.serve(request(), "notes.txt", { variant: { width: 64 } })
    expect(await response.text()).toBe("hello")
    expect(ok(await storage.media.get("missing.jpg"))).toBeNull()
  })

  it("serves originals for SVG, GIF, and non-image objects", async () => {
    await storage.put("icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"10\" height=\"10\"></svg>")
    await storage.put("notes.txt", "hello")
    for (const pathname of ["icon.svg", "notes.txt"]) {
      const response = await storage.serve(request(), pathname, { variant: { width: 64 } })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).not.toBe("image/webp")
      await response.arrayBuffer()
    }
    expect(transformer.operations).toEqual([])
  })
})

describe("image transformer selection", () => {
  it("serves the original with passthrough and when images are off", async () => {
    const directory = await tempRoot("vitehub-blob-transformer-")
    for (const images of [{ transformer: "passthrough" as const }, false as const]) {
      const storage = createBlobStorage(createDriver({ base: directory, driver: "fs" }), "default", { images })
      const bytes = await photo(300, 200)
      const record = ok(await storage.media.put("p.jpg", bytes))
      expect(record).toMatchObject({ height: 200, width: 300 })
      expect(record).not.toHaveProperty("color")
      const response = await storage.serve(request(), "p.jpg", { variant: { format: "webp", width: 64 } })
      expect(response.headers.get("content-type")).toBe("image/jpeg")
      expect((await response.arrayBuffer()).byteLength).toBe(bytes.byteLength)
    }
  })

  it("reads variant headers via 4 KB range reads and falls back to full reads when a header exceeds 4 KB", async () => {
    const { driver } = await fsDriver("vitehub-blob-variant-range-")
    const storage = createBlobStorage(driver, "default")
    ok(await storage.media.put("photo.jpg", await photo(20, 20)))
    const seed = await storage.serve(request(), "photo.jpg", { variant: { width: 16 } })
    await seed.arrayBuffer()
    const [existing] = ok(await storage.media.variants("photo.jpg"))
    const prefix = existing!.cachePathname.slice(0, existing!.cachePathname.lastIndexOf("/") + 1)
    const smallHeader = `${JSON.stringify({ key: "w=100", type: "image/webp" })}\n`
    const largeKey = `w=200&pad=${"x".repeat(5000)}`
    const largeHeader = `${JSON.stringify({ key: largeKey, type: "image/avif" })}\n`
    const payload = new Uint8Array(12_000)
    await driver.put(`${prefix}small`, new Blob([smallHeader, payload]))
    await driver.put(`${prefix}large`, new Blob([largeHeader, payload]))

    const getSpy = vi.spyOn(driver, "get")
    const streamSpy = vi.spyOn(driver, "getStream")

    const listed = ok(await storage.media.variants("photo.jpg"))
    const byKey = new Map(listed.map(entry => [entry.key, entry]))
    expect(byKey.get("w=100")).toMatchObject({ contentType: "image/webp", size: payload.byteLength })
    expect(byKey.get(largeKey)).toMatchObject({ contentType: "image/avif", size: payload.byteLength })
    expect(streamSpy).toHaveBeenCalledWith(`${prefix}small`, { range: { length: 4096, offset: 0 } })
    expect(streamSpy).toHaveBeenCalledWith(`${prefix}large`, { range: { length: 4096, offset: 0 } })
    expect(getSpy).not.toHaveBeenCalledWith(`${prefix}small`)
    expect(getSpy).toHaveBeenCalledWith(`${prefix}large`)
  })

  it("prepares onUpload screens concurrently without re-downloading the source on put and with one read on update", async () => {
    const { driver } = await fsDriver("vitehub-blob-prepare-screens-")
    const realPut = driver.put.bind(driver)
    let active = 0
    let maxActive = 0
    let overlap = createGate()
    vi.spyOn(driver, "put").mockImplementation(async (pathname, body, putOptions) => {
      if (pathname.startsWith("_vitehub/derived/")) {
        active++
        maxActive = Math.max(maxActive, active)
        // Keep the first write pending until another screen finishes transforming.
        if (active > 1) overlap.release()
        await overlap.paused
        try {
          return await realPut(pathname, body, putOptions)
        }
        finally {
          active--
        }
      }
      return realPut(pathname, body, putOptions)
    })
    const screens = { s1: 320, s2: 480, s3: 640, s4: 800, s5: 1024, s6: 1280, s7: 1600, s8: 1920 }
    const storage = createBlobStorage(driver, "default", { images: { onUpload: true, quality: 80, screens, transformer: "sharp" } })
    const bytes = await photo(2400, 1200)

    const getSpy = vi.spyOn(driver, "get")
    const getArrayBufferSpy = vi.spyOn(driver, "getArrayBuffer")
    const streamSpy = vi.spyOn(driver, "getStream")

    const uploaded = ok(await storage.media.put("hero.jpg", bytes))
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(4)
    expect(getSpy.mock.calls.filter(([pathname]) => pathname === "hero.jpg")).toHaveLength(0)
    expect(getArrayBufferSpy.mock.calls.filter(([pathname]) => pathname === "hero.jpg")).toHaveLength(0)
    expect(streamSpy.mock.calls.filter(([pathname]) => pathname === "hero.jpg")).toHaveLength(0)
    expect(ok(await storage.media.variants(uploaded.pathname))).toHaveLength(5)

    const putSpy = vi.mocked(driver.put)
    putSpy.mockClear()
    const served = await storage.serve(request(), "hero.jpg", { variant: { quality: 80, width: 640 } })
    expect(served.status).toBe(200)
    expect(await sharp(new Uint8Array(await served.arrayBuffer())).metadata()).toMatchObject({ format: "webp", height: 320, width: 640 })
    expect(putSpy).not.toHaveBeenCalled()

    getSpy.mockClear()
    getArrayBufferSpy.mockClear()
    streamSpy.mockClear()
    maxActive = 0
    overlap = createGate()
    ok(await storage.media.update("hero.jpg", { focal: { x: 0.25, y: 0.75 } }))
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(4)
    const sourceReads = getSpy.mock.calls.filter(([pathname]) => pathname === "hero.jpg").length
      + streamSpy.mock.calls.filter(([pathname]) => pathname === "hero.jpg").length
    expect(sourceReads).toBe(1)
    expect(ok(await storage.media.variants("hero.jpg"))).toHaveLength(5)
  })

  it("defers cold plain-put derived cache writes to waitUntil while keeping deletion checks synchronous", async () => {
    const { driver } = await fsDriver("vitehub-blob-cold-waituntil-")
    const mock: BlobImageTransformer = {
      name: "mock",
      async transform(_input, operation) {
        return new Blob([`${operation.width}x${operation.height}:${operation.format}`], { type: `image/${operation.format}` })
      },
    }
    const storage = createBlobStorage(driver, "default", { images: mock })
    ok(await storage.put("cold-wu.jpg", await photo(800, 400), { contentType: "image/jpeg" }))

    const pending: Promise<unknown>[] = []
    const waitReq = Object.assign(request(), { waitUntil: (promise: Promise<unknown>) => void pending.push(promise) })
    const headSpy = vi.spyOn(driver, "head")
    const response = await storage.serve(waitReq, "cold-wu.jpg", { variant: { width: 384 } })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("384x192:webp")
    expect(pending).toHaveLength(1)
    await Promise.all(pending)
    expect(headSpy.mock.calls.filter(([pathname]) => pathname === "cold-wu.jpg")).toHaveLength(3)
    expect(ok(await storage.media.variants("cold-wu.jpg"))).toHaveLength(1)

    ok(await storage.put("deleted-wu.jpg", await photo(400, 200), { contentType: "image/jpeg" }))
    const { transform } = mock
    vi.spyOn(mock, "transform").mockImplementationOnce(async (input, operation) => {
      await driver.delete(["deleted-wu.jpg"])
      return transform(input, operation)
    })
    const deletedPending: Promise<unknown>[] = []
    const deletedReq = Object.assign(request(), { waitUntil: (promise: Promise<unknown>) => void deletedPending.push(promise) })
    const deletedRes = await storage.serve(deletedReq, "deleted-wu.jpg", { variant: { width: 384 } })
    expect(deletedRes.status).toBe(404)
    await Promise.all(deletedPending)
    expect(ok(await storage.media.variants("deleted-wu.jpg"))).toEqual([])
  })

  it("auto-selects installed sharp on Node and produces a resized WebP", async () => {
    const { driver } = await fsDriver("vitehub-blob-transformer-")
    const storage = createBlobStorage(driver, "default")
    ok(await storage.media.put("auto.jpg", await photo(1600, 900)))
    const response = await storage.serve(request(), "auto.jpg", { variant: { quality: 60, width: 828 } })
    expect(await sharp(new Uint8Array(await response.arrayBuffer())).metadata()).toMatchObject({ format: "webp", height: 466, width: 828 })
    expect(ok(await storage.media.variants("auto.jpg"))[0]!.key).toContain("engine=sharp")
  })
})
