import { memory } from "files-sdk/memory"
import sharp from "sharp"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createFilesSdkDriver } from "../src/drivers/files-sdk.ts"
import { blobErrors } from "../src/error-diagnostics.ts"
import { mediaCropRefsPrefix, mediaHashesPrefix, mediaRecordsPrefix } from "../src/media/records.ts"
import { createBlobStorage } from "../src/storage.ts"
import { ok } from "./support/storage.ts"

import type { BlobDriverAdapter, BlobStorage } from "../src/types.ts"

function photo(width: number, height: number, color = { b: 40, g: 120, r: 200 }) {
  return sharp({ create: { background: { ...color, alpha: 1 }, channels: 3, height, width } }).jpeg().toBuffer()
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

function createTestStore(): { driver: BlobDriverAdapter<unknown>, storage: BlobStorage } {
  const driver = createFilesSdkDriver({ bucket: "media-index-test", driver: "s3" }, () => memory())
  const storage = createBlobStorage(driver, "default", { images: false })
  return { driver, storage }
}

function spyRecordScans(driver: BlobDriverAdapter<unknown>) {
  const listSpy = vi.spyOn(driver, "list")
  const getSpy = vi.spyOn(driver, "get")
  return {
    recordGets: () => getSpy.mock.calls.map(([pathname]) => pathname).filter(pathname => pathname.startsWith(mediaRecordsPrefix)),
    recordLists: () => listSpy.mock.calls.filter(([options]) => options?.prefix?.startsWith(mediaRecordsPrefix)),
    reset() {
      listSpy.mockClear()
      getSpy.mockClear()
    },
  }
}

describe("media O(1) hash and crop-replacement indexes", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("promotes a duplicate discovered by lazy analysis", async () => {
    const { putIf: _putIf, ...plain } = createTestStore().driver
    const storage = createBlobStorage(plain, "default", { images: false })
    ok(await storage.media.put("a.txt", "same"))
    ok(await storage.put("b.txt", "same"))
    ok(await storage.media.get("b.txt"))
    ok(await storage.media.remove("a.txt"))
    expect(ok(await storage.media.put("probe.txt", "same", { dedupe: true })).pathname).toBe("b.txt")
  })

  it("follows a repaired legacy pointer after a raw overwrite", async () => {
    const { putIf: _putIf, ...driver } = createTestStore().driver
    const storage = createBlobStorage(driver, "default", { images: false })
    const first = ok(await storage.media.put("first.txt", "same"))
    ok(await storage.media.put("other.txt", "same"))
    await driver.put(`${mediaHashesPrefix}${first.hash}.json`, JSON.stringify({ pathname: first.pathname }), {})
    ok(await storage.put("first.txt", "changed"))
    expect(ok(await storage.media.put("probe.txt", "same", { dedupe: true })).pathname).toBe("other.txt")
  })

  it("skips backfill on a hit and resumes one page at a time on misses", async () => {
    const { driver, storage } = createTestStore()
    for (let i = 0; i < 18; i++) ok(await storage.media.put(`item-${i}.txt`, `value-${i}`))
    const marker = `${mediaHashesPrefix}initialized.json`
    await driver.delete([marker])
    const upgraded = createBlobStorage(driver, "default", { images: false })
    const scans = spyRecordScans(driver)
    expect(ok(await upgraded.media.put("probe.txt", "value-0", { dedupe: true })).pathname).toBe("item-0.txt")
    expect(scans.recordLists()).toHaveLength(0)
    scans.reset()
    ok(await upgraded.media.put("x.txt", "new"))
    expect(scans.recordGets().length).toBeLessThanOrEqual(17)
    const { cursor } = JSON.parse(await (await driver.get(marker))!.text()) as { cursor: string }
    expect(cursor).toBeTruthy()
    scans.reset()
    ok(await upgraded.media.put("y.txt", "another"))
    expect(scans.recordLists()[0]?.[0]?.cursor).toBe(cursor)
    expect(JSON.parse(await (await driver.get(marker))!.text())).toEqual({ initialized: true })
  })

  it("finds later owners and resumes from the last batch on the next miss", async () => {
    const { driver, storage } = createTestStore()
    const marker = `${mediaHashesPrefix}initialized.json`
    for (let i = 0; i < 36; i++) {
      const record = ok(await storage.media.put(`item-${String(i).padStart(2, "0")}.txt`, `value-${i}`))
      await driver.delete([`${mediaHashesPrefix}${record.hash}.json`])
    }
    await driver.delete([marker])
    const upgraded = createBlobStorage(driver, "default", { images: false })
    expect(ok(await upgraded.media.put("probe.txt", "value-17", { dedupe: true })).pathname).toBe("item-17.txt")
    expect(await driver.head("probe.txt")).toBeNull()
    expect(await driver.head(marker)).not.toBeNull()
    const scans = spyRecordScans(driver)
    ok(await upgraded.media.put("x.txt", "unknown", { dedupe: true }))
    expect(scans.recordGets().length).toBeLessThanOrEqual(5)
    scans.reset()
    ok(await upgraded.media.put("y.txt", "another", { dedupe: true }))
    expect(scans.recordLists()).toHaveLength(0)
  })

  it("resets incomplete progress when deletion shifts page offsets", async () => {
    const { driver, storage } = createTestStore()
    ok(await storage.media.put("item-00.txt", "value"))
    const marker = `${mediaHashesPrefix}initialized.json`
    await driver.put(marker, JSON.stringify({ cursor: "offset" }), {})
    const upgraded = createBlobStorage(driver, "default", { images: false })
    ok(await upgraded.media.remove("item-00.txt"))
    expect(await driver.head(marker)).toBeNull()
  })

  it("restarts backfill if a provider rejects the saved offset", async () => {
    const { driver, storage } = createTestStore()
    const marker = `${mediaHashesPrefix}initialized.json`
    await driver.put(marker, JSON.stringify({ cursor: "expired" }), {})
    const list = driver.list.bind(driver)
    vi.spyOn(driver, "list").mockImplementation(async (options) => {
      if (options?.cursor === "expired") throw blobErrors.BLOB_INVALID_CURSOR()
      return list(options)
    })
    ok(await storage.media.put("a.txt", "new"))
    expect(JSON.parse(await (await driver.get(marker))!.text())).toEqual({ initialized: true })
  })

  it("uses fresh ownership records for overwrites, moves and deletes", async () => {
    const { driver, storage } = createTestStore()
    const first = ok(await storage.media.put("a.txt", "old"))
    const get = driver.get.bind(driver)
    vi.spyOn(driver, "get").mockImplementation(async (pathname, options) => {
      if (pathname.startsWith(mediaRecordsPrefix) && !options?.fresh) return null
      return get(pathname, options)
    })
    const second = ok(await storage.media.put("a.txt", "new"))
    expect(await driver.head(`${mediaHashesPrefix}${first.hash}.json`)).toBeNull()
    const target = ok(await storage.media.put("b.txt", "target"))
    ok(await storage.media.move("a.txt", "b.txt", { overwrite: true }))
    expect(await driver.head(`${mediaHashesPrefix}${target.hash}.json`)).toBeNull()
    ok(await storage.media.remove("b.txt"))
    expect(await driver.head(`${mediaHashesPrefix}${second.hash}.json`)).toBeNull()
  })

  it("backfills legacy analysis without a hash pointer", async () => {
    const { driver, storage } = createTestStore()
    ok(await storage.put("legacy.txt", "same"))
    const legacy = { ...ok(await storage.head("legacy.txt")), hash: await sha256Hex("same"), contentType: "text/plain", updatedAt: new Date().toISOString() }
    await driver.put(`${mediaRecordsPrefix}legacy.txt.json`, JSON.stringify(legacy), {})
    const get = driver.get.bind(driver)
    vi.spyOn(driver, "get").mockImplementation(async (pathname, options) => {
      if (pathname === `${mediaRecordsPrefix}legacy.txt.json` && !options?.fresh) return null
      return get(pathname, options)
    })
    expect(ok(await storage.media.put("first.txt", "same", { dedupe: true })).pathname).toBe("legacy.txt")
    expect(await driver.head("first.txt")).toBeNull()
    ok(await storage.media.put("new.txt", "same"))
    ok(await storage.media.remove("new.txt"))
    expect(ok(await storage.media.put("probe.txt", "same", { dedupe: true })).pathname).toBe("legacy.txt")
  })

  it("removes a unique media object in O(1) without scanning bucket records", async () => {
    const { driver, storage } = createTestStore()
    for (let i = 0; i < 20; i++) {
      ok(await storage.media.put(`item-${i}.txt`, `payload-${i}`))
    }
    const target = ok(await storage.media.put("target.txt", "unique-payload"))
    const scans = spyRecordScans(driver)

    ok(await storage.media.remove("target.txt"))

    expect(scans.recordLists()).toHaveLength(0)
    expect(scans.recordGets()).toEqual([`${mediaRecordsPrefix}target.txt.json`])
    expect(await driver.head(`${mediaHashesPrefix}${target.hash}.json`)).toBeNull()
  })

  it("maintains duplicate hash references across primary, non-primary, and final deletes in O(1)", async () => {
    const { driver, storage } = createTestStore()
    const first = ok(await storage.media.put("first.txt", "same"))
    ok(await storage.media.put("second.txt", "same"))
    ok(await storage.media.put("third.txt", "same"))
    ok(await storage.media.put("other.txt", "different"))
    const hashFile = `${mediaHashesPrefix}${first.hash}.json`
    const scans = spyRecordScans(driver)

    ok(await storage.media.remove("first.txt"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(scans.recordGets()).toEqual([`${mediaRecordsPrefix}first.txt.json`])
    expect(JSON.parse(await (await driver.get(hashFile))!.text())).toEqual({
      pathname: "second.txt",
      pathnames: ["second.txt", "third.txt"],
    })
    expect(ok(await storage.media.put("probe.txt", "same", { dedupe: true })).pathname).toBe("second.txt")

    scans.reset()
    ok(await storage.media.remove("third.txt"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(JSON.parse(await (await driver.get(hashFile))!.text())).toEqual({
      pathname: "second.txt",
      pathnames: ["second.txt"],
    })

    scans.reset()
    ok(await storage.media.remove("second.txt"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(hashFile)).toBeNull()
    expect(ok(await storage.media.put("fresh.txt", "same", { dedupe: true })).pathname).toBe("fresh.txt")
  })

  it("drops exhausted hash owners before a new upload", async () => {
    const { driver, storage } = createTestStore()
    const first = ok(await storage.media.put("first.txt", "same"))
    ok(await storage.delete("first.txt"))
    ok(await storage.media.put("second.txt", "same", { dedupe: true }))
    ok(await storage.media.remove("second.txt"))
    expect(await driver.head(`${mediaHashesPrefix}${first.hash}.json`)).toBeNull()
  })

  it("heals stale primary hash references during dedupe when another copy still exists", async () => {
    const { driver, storage } = createTestStore()
    const first = ok(await storage.media.put("first.txt", "shared"))
    ok(await storage.media.put("second.txt", "shared"))
    ok(await storage.delete("first.txt"))

    const deduped = ok(await storage.media.put("third.txt", "shared", { dedupe: true }))
    expect(deduped.pathname).toBe("second.txt")
    expect(ok(await storage.head("third.txt"))).toBeNull()
    expect(JSON.parse(await (await driver.get(`${mediaHashesPrefix}${first.hash}.json`))!.text())).toEqual({
      pathname: "second.txt",
      pathnames: ["second.txt"],
    })
  })

  it("swaps, reverts, and updates crop replacements in O(1) without scanning bucket records", async () => {
    const { driver, storage } = createTestStore()
    for (let i = 0; i < 10; i++) ok(await storage.media.put(`bg-${i}.txt`, `bg-${i}`))
    ok(await storage.media.put("hero.jpg", await photo(200, 100)))
    const firstImg = await photo(80, 100, { b: 10, g: 20, r: 200 })
    const secondImg = await photo(80, 100, { b: 200, g: 20, r: 10 })

    const withFirst = ok(await storage.media.replaceCrop("hero.jpg", "mobile", firstImg))
    const firstPath = withFirst.crops!.mobile!.replacement!.pathname
    const firstRefPath = `${mediaCropRefsPrefix}${await sha256Hex(firstPath)}.json`
    expect(await driver.head(firstPath)).not.toBeNull()
    expect(await driver.head(firstRefPath)).not.toBeNull()

    const scans = spyRecordScans(driver)
    const withSecond = ok(await storage.media.replaceCrop("hero.jpg", "mobile", secondImg))
    const secondPath = withSecond.crops!.mobile!.replacement!.pathname
    const secondRefPath = `${mediaCropRefsPrefix}${await sha256Hex(secondPath)}.json`
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(firstPath)).toBeNull()
    expect(await driver.head(firstRefPath)).toBeNull()
    expect(await driver.head(secondPath)).not.toBeNull()
    expect(await driver.head(secondRefPath)).not.toBeNull()

    scans.reset()
    ok(await storage.media.replaceCrop("hero.jpg", "mobile", null))
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(secondPath)).toBeNull()
    expect(await driver.head(secondRefPath)).toBeNull()

    const withThird = ok(await storage.media.replaceCrop("hero.jpg", "mobile", firstImg))
    const thirdPath = withThird.crops!.mobile!.replacement!.pathname
    scans.reset()
    ok(await storage.media.update("hero.jpg", { crops: { mobile: null } }))
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(thirdPath)).toBeNull()
  })

  it("keeps a shared crop replacement until its last reference is removed, in O(1)", async () => {
    const { driver, storage } = createTestStore()
    ok(await storage.media.put("a.jpg", await photo(100, 100, { b: 10, g: 10, r: 200 })))
    ok(await storage.media.put("b.jpg", await photo(100, 100, { b: 200, g: 10, r: 10 })))
    const aWithCrop = ok(await storage.media.replaceCrop("a.jpg", "mobile", await photo(50, 60)))
    const sharedReplacement = aWithCrop.crops!.mobile!.replacement!
    const refPath = `${mediaCropRefsPrefix}${await sha256Hex(sharedReplacement.pathname)}.json`

    const bRecordPath = `${mediaRecordsPrefix}b.jpg.json`
    const bRecord = JSON.parse(await (await driver.get(bRecordPath))!.text()) as Record<string, unknown>
    bRecord.crops = { mobile: { aspect: "5:6", replacement: sharedReplacement } }
    await driver.put(bRecordPath, JSON.stringify(bRecord), { contentType: "application/json" })
    await driver.put(refPath, JSON.stringify({ pathnames: ["a.jpg", "b.jpg"] }), { contentType: "application/json" })

    const scans = spyRecordScans(driver)
    ok(await storage.media.remove("a.jpg"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(sharedReplacement.pathname)).not.toBeNull()
    expect(JSON.parse(await (await driver.get(refPath))!.text())).toEqual({ pathnames: ["b.jpg"] })

    scans.reset()
    ok(await storage.media.remove("b.jpg"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(sharedReplacement.pathname)).toBeNull()
    expect(await driver.head(refPath)).toBeNull()
  })

  it("updates hash and crop-replacement references cleanly across moveMedia and overwrites", async () => {
    const { driver, storage } = createTestStore()
    const src = ok(await storage.media.put("src.jpg", await photo(100, 100, { b: 10, g: 200, r: 10 })))
    ok(await storage.media.put("src-dup.jpg", await photo(100, 100, { b: 10, g: 200, r: 10 })))
    const dst = ok(await storage.media.put("dst.jpg", await photo(100, 100, { b: 200, g: 10, r: 200 })))
    ok(await storage.media.put("dst-dup.jpg", await photo(100, 100, { b: 200, g: 10, r: 200 })))
    const srcWithCrop = ok(await storage.media.replaceCrop("src.jpg", "mobile", await photo(40, 50, { b: 10, g: 10, r: 250 })))
    const dstWithCrop = ok(await storage.media.replaceCrop("dst.jpg", "mobile", await photo(40, 50, { b: 250, g: 10, r: 10 })))

    const scans = spyRecordScans(driver)
    const moved = ok(await storage.media.move("src.jpg", "dst.jpg", { overwrite: true }))
    expect(scans.recordLists()).toHaveLength(0)

    expect(JSON.parse(await (await driver.get(`${mediaHashesPrefix}${src.hash}.json`))!.text())).toEqual({
      pathname: "dst.jpg",
      pathnames: ["dst.jpg", "src-dup.jpg"],
    })
    expect(JSON.parse(await (await driver.get(`${mediaHashesPrefix}${dst.hash}.json`))!.text())).toEqual({
      pathname: "dst-dup.jpg",
      pathnames: ["dst-dup.jpg"],
    })
    expect(await driver.head(srcWithCrop.crops!.mobile!.replacement!.pathname)).toBeNull()
    expect(await driver.head(dstWithCrop.crops!.mobile!.replacement!.pathname)).toBeNull()
    expect(await driver.head(moved.crops!.mobile!.replacement!.pathname)).not.toBeNull()

    scans.reset()
    ok(await storage.media.remove("dst.jpg"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(ok(await storage.media.put("check.jpg", await photo(100, 100, { b: 10, g: 200, r: 10 }), { dedupe: true })).pathname).toBe("src-dup.jpg")
    expect(await driver.head(moved.crops!.mobile!.replacement!.pathname)).toBeNull()

    const oldCopy = ok(await storage.media.put("reused-a.txt", "old-body"))
    ok(await storage.media.put("reused-b.txt", "old-body"))
    scans.reset()
    ok(await storage.media.put("reused-a.txt", "new-body"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(JSON.parse(await (await driver.get(`${mediaHashesPrefix}${oldCopy.hash}.json`))!.text())).toEqual({
      pathname: "reused-b.txt",
      pathnames: ["reused-b.txt"],
    })
  })

  it("repairs and heals legacy hash indexes lacking pathnames using bounded concurrency", async () => {
    const { driver, storage } = createTestStore()
    const first = ok(await storage.media.put("legacy-1.txt", "legacy-dup"))
    ok(await storage.media.put("legacy-2.txt", "legacy-dup"))
    ok(await storage.media.put("legacy-3.txt", "legacy-dup"))
    for (let i = 0; i < 6; i++) ok(await storage.media.put(`other-${i}.txt`, `other-${i}`))

    const hashFile = `${mediaHashesPrefix}${first.hash}.json`
    await driver.put(hashFile, JSON.stringify({ pathname: "legacy-1.txt" }), { contentType: "application/json" })

    const realGet = driver.get.bind(driver)
    let active = 0
    let maxActive = 0
    const getSpy = vi.spyOn(driver, "get").mockImplementation(async (pathname, options) => {
      if (pathname.startsWith(mediaRecordsPrefix)) {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(resolve => setTimeout(resolve, 10))
        try {
          return await realGet(pathname, options)
        }
        finally {
          active--
        }
      }
      return realGet(pathname, options)
    })

    ok(await storage.media.remove("legacy-1.txt"))
    expect(maxActive).toBeGreaterThan(1)
    expect(JSON.parse(await (await realGet(hashFile))!.text())).toEqual({
      pathname: "legacy-2.txt",
      pathnames: ["legacy-2.txt", "legacy-3.txt"],
    })
    expect(ok(await storage.media.put("probe.txt", "legacy-dup", { dedupe: true })).pathname).toBe("legacy-2.txt")

    getSpy.mockRestore()
    const scans = spyRecordScans(driver)
    ok(await storage.media.remove("legacy-2.txt"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(JSON.parse(await (await driver.get(hashFile))!.text())).toEqual({
      pathname: "legacy-3.txt",
      pathnames: ["legacy-3.txt"],
    })

    scans.reset()
    ok(await storage.media.remove("legacy-3.txt"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(hashFile)).toBeNull()
  })

  it("falls back to bounded-concurrency scan and heals legacy crop replacements lacking a ref index", async () => {
    const { driver, storage } = createTestStore()
    ok(await storage.media.put("a.jpg", await photo(100, 100, { b: 10, g: 10, r: 200 })))
    ok(await storage.media.put("b.jpg", await photo(100, 100, { b: 200, g: 10, r: 10 })))
    const withCrop = ok(await storage.media.replaceCrop("a.jpg", "mobile", await photo(50, 60)))
    const sharedReplacement = withCrop.crops!.mobile!.replacement!
    const refPath = `${mediaCropRefsPrefix}${await sha256Hex(sharedReplacement.pathname)}.json`

    const bRecordPath = `${mediaRecordsPrefix}b.jpg.json`
    const bRecord = JSON.parse(await (await driver.get(bRecordPath))!.text()) as Record<string, unknown>
    bRecord.crops = { mobile: { aspect: "5:6", replacement: sharedReplacement } }
    await driver.put(bRecordPath, JSON.stringify(bRecord), { contentType: "application/json" })
    await driver.delete([refPath])

    ok(await storage.media.put("c.jpg", await photo(100, 100)))
    ok(await storage.media.replaceCrop("c.jpg", "mobile", await photo(50, 60)))
    ok(await storage.media.move("c.jpg", "a.jpg", { overwrite: true }))
    ok(await storage.media.replaceCrop("a.jpg", "mobile", null))
    expect(await driver.head(sharedReplacement.pathname)).not.toBeNull()
    expect(JSON.parse(await (await driver.get(refPath))!.text())).toEqual({ pathnames: ["b.jpg"] })

    const scans = spyRecordScans(driver)
    ok(await storage.media.remove("b.jpg"))
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(sharedReplacement.pathname)).toBeNull()
    expect(await driver.head(refPath)).toBeNull()
  })

  it("deduplicates when a peer completes backfill after the initial hash miss", async () => {
    const { driver, storage } = createTestStore()
    const owner = ok(await storage.media.put("owner.txt", "same"))
    const index = `${mediaHashesPrefix}${owner.hash}.json`
    await driver.delete([index, `${mediaHashesPrefix}initialized.json`])
    const peer = createBlobStorage(driver, "default", { images: false })
    const reader = createBlobStorage({
      ...driver,
      async get(pathname, options) {
        const result = await driver.get(pathname, options)
        if (pathname === index && !result) {
          ok(await peer.media.put("peer.txt", "same", { dedupe: true }))
        }
        return result
      },
    }, "default", { images: false })

    expect(ok(await reader.media.put("probe.txt", "same", { dedupe: true })).pathname).toBe(owner.pathname)
    expect(await driver.head("probe.txt")).toBeFalsy()
  })

  it("skips the second hash-index GET after local initialization", async () => {
    const { driver, storage } = createTestStore()
    ok(await storage.media.put("seed.txt", "seed"))

    const initializedGetSpy = vi.spyOn(driver, "get")
    const fresh = ok(await storage.media.put("fresh.txt", "unique-1"))
    expect(initializedGetSpy.mock.calls.filter(([pathname]) => pathname === `${mediaHashesPrefix}${fresh.hash}.json`)).toHaveLength(1)
  })

  it("finds an owner published after listing the last backfill page", async () => {
    const { driver, storage } = createTestStore()
    const reader = createBlobStorage({
      ...driver,
      async list(options) {
        const page = await driver.list(options)
        if (options?.prefix?.startsWith(mediaRecordsPrefix)) {
          ok(await storage.media.put("owner.txt", "same"))
        }
        return page
      },
    }, "default", { images: false })

    expect(ok(await reader.media.put("probe.txt", "same", { dedupe: true })).pathname).toBe("owner.txt")
    expect(await driver.head("probe.txt")).toBeFalsy()
  })

  it.each([false, true])("avoids record scans for a cold variant with legacy overwrite=%s", async (overwrite) => {
    const base = createTestStore().driver
    const driver: BlobDriverAdapter<unknown> = {
      ...base,
      async putIf(pathname, body, options, condition) {
        const existing = await base.head(pathname)
        if (condition.type === "create" && existing) return null
        if (condition.type === "replace" && (!existing || existing.etag !== condition.etag)) return null
        return base.put(pathname, body, options)
      },
    }
    const setup = createBlobStorage(driver, "default", { images: false })
    for (let i = 0; i < 4; i++) {
      const record = ok(await setup.media.put(`legacy-${i}.txt`, `value-${i}`))
      await driver.delete([`${mediaHashesPrefix}${record.hash}.json`])
    }
    await driver.delete([`${mediaHashesPrefix}initialized.json`])
    if (overwrite) {
      const owner = ok(await setup.media.put("cold.jpg", "old"))
      ok(await setup.media.put("remaining.txt", "old"))
      await driver.put(`${mediaHashesPrefix}${owner.hash}.json`, JSON.stringify({ pathname: owner.pathname }), {})
      await driver.delete([`${mediaHashesPrefix}initialized.json`])
    }
    const imageBytes = await photo(200, 100)
    ok(await setup.put("cold.jpg", imageBytes, { contentType: "image/jpeg" }))

    const cold = createBlobStorage(driver, "default", {
      images: {
        name: "mock",
        async transform(_input, operation) {
          return new Blob([`${operation.width}x${operation.height}`], { type: `image/${operation.format}` })
        },
      },
    })
    const scans = spyRecordScans(driver)
    const response = await cold.serve(new Request("https://example.test/cold.jpg"), "cold.jpg", { variant: { width: 64 } })
    expect(response.status).toBe(200)
    await response.arrayBuffer()
    expect(scans.recordLists()).toHaveLength(0)
    expect(await driver.head(`${mediaHashesPrefix}initialized.json`)).toBeNull()

    if (overwrite) expect(ok(await cold.media.put("old.txt", "old", { dedupe: true })).pathname).toBe("remaining.txt")
    expect(ok(await cold.media.put("dup.jpg", imageBytes, { dedupe: true })).pathname).toBe("cold.jpg")
    expect(ok(await cold.media.put("legacy-probe.txt", "value-0", { dedupe: true })).pathname).toBe("legacy-0.txt")
  })
})
