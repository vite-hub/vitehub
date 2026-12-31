import { lstat, mkdir, open, opendir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { afterEach, expect, it, vi } from "vitest"

import { clearFolderWitnessCache } from "../src/internal/fs-folder-index.ts"
import { fsDriver, fsStorage, sha256 } from "./support/storage.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>()
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open), opendir: vi.fn(fs.opendir), readdir: vi.fn(fs.readdir), readFile: vi.fn(fs.readFile), stat: vi.fn(fs.stat) }
})

const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")

afterEach(() => {
  vi.mocked(opendir).mockReset().mockImplementation(fs.opendir)
  vi.mocked(lstat).mockReset().mockImplementation(fs.lstat)
  vi.mocked(readdir).mockClear()
  vi.mocked(readFile).mockClear()
  vi.mocked(open).mockReset().mockImplementation(fs.open)
  vi.mocked(stat).mockReset().mockImplementation(fs.stat)
})

it("hashes only the files in each requested page", async () => {
  const { base, driver } = await fsDriver("vitehub-blob-fs-list-")
  const names = Array.from({ length: 16 }, (_, index) => `${String(index).padStart(2, "0")}.txt`)
  const bytes = Buffer.alloc(128 * 1024 + 1, "x")
  await Promise.all(names.map(name => writeFile(join(base, name), bytes)))
  const paths = new Set(names.map(name => join(base, name)))
  let cursor: string | null | undefined

  for (let offset = 0; offset < names.length; offset += 2) {
    vi.mocked(open).mockClear()
    vi.mocked(readFile).mockClear()
    const page = await driver.list({ cursor, limit: 2 })
    expect(page.items.map(blob => blob.pathname)).toEqual(names.slice(offset, offset + 2))
    expect(page.items).toEqual(names.slice(offset, offset + 2).map(pathname => expect.objectContaining({
      etag: `"${sha256(bytes)}"`,
      pathname,
      size: bytes.length,
    })))
    const payloadReads = vi.mocked(open).mock.calls.filter(([path]) => paths.has(String(path)))
    expect(vi.mocked(readFile).mock.calls.filter(([path]) => paths.has(String(path)))).toHaveLength(0)
    expect(payloadReads).toHaveLength(2)
    expect(page.cursor !== null).toBe(offset + 2 < names.length)
    cursor = page.cursor
  }
  expect(cursor).toBeNull()
})

it.each([false, true])("does not read file contents for a zero limit (folded: %s)", async (folded) => {
  const { base, driver } = await fsDriver("vitehub-blob-fs-list-")
  await writeFile(join(base, "one.txt"), "one")
  const page = await driver.list({ folded, limit: 0 })

  expect(page).toMatchObject({ items: [], cursor: expect.any(String) })
  expect(readFile).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it.each([false, true])("does not skip the next key when a selected file disappears (folded: %s)", async (folded) => {
  const { base, driver } = await fsDriver("vitehub-blob-fs-list-")
  await writeFile(join(base, "a.txt"), "a")
  await writeFile(join(base, "b.txt"), "b")
  vi.mocked(stat).mockImplementationOnce(async path => {
    await rm(path)
    return fs.stat(path, { bigint: true })
  })

  const first = await driver.list({ folded, limit: 1 })
  const second = await driver.list({ folded, limit: 1, cursor: first.cursor })

  expect([...first.items, ...second.items].map(blob => blob.pathname)).toContain("b.txt")
  expect(second.cursor).toBeNull()
})

it("reads only the direct blobs selected for each folded page", async () => {
  const { base, driver } = await fsDriver("vitehub-blob-fs-folded-")
  await mkdir(join(base, "a-folder"))
  const nested = Array.from({ length: 16 }, (_, index) => `a-folder/${index}.txt`)
  const direct = ["b.txt", "c.txt"]
  const names = [...nested, ...direct]
  const bytes = Buffer.alloc(64 * 1024, "x")
  await Promise.all(names.map(name => writeFile(join(base, name), bytes)))
  const paths = new Set(names.map(name => join(base, name)))
  let cursor: string | null | undefined

  for (let index = 0; index < direct.length; index++) {
    vi.mocked(open).mockClear()
    vi.mocked(readFile).mockClear()
    const page = await driver.list({ cursor, folded: true, limit: 1 })
    expect(page.items).toEqual([expect.objectContaining({
      etag: `"${sha256(bytes)}"`,
      pathname: direct[index],
      size: bytes.length,
    })])
    expect(page.folders).toEqual(index === 0 ? ["a-folder/"] : [])
    expect(page.cursor !== null).toBe(index === 0)
    const payloadReads = vi.mocked(open).mock.calls.filter(([path]) => paths.has(String(path)))
    expect(vi.mocked(readFile).mock.calls.filter(([path]) => paths.has(String(path)))).toHaveLength(0)
    expect(payloadReads).toHaveLength(1)
    cursor = page.cursor
  }
  expect(cursor).toBeNull()
})

async function folderFixture(folders: number, files: number) {
  const { base, driver } = await fsDriver("vitehub-blob-fs-list-")
  for (let folder = 0; folder < folders; folder++) {
    await mkdir(join(base, `f${folder}`))
    await Promise.all(Array.from({ length: files }, (_, file) => writeFile(join(base, `f${folder}`, `${file}.txt`), "x")))
  }
  return { base, driver }
}

function blobDirectoryReads(base: string) {
  const internal = join(base, ".vitehub")
  return vi.mocked(readdir).mock.calls.map(([path]) => String(path)).filter(path => path !== internal && !path.startsWith(`${internal}/`))
}

it("reads only the directories on the prefix path", async () => {
  const { base, driver } = await folderFixture(5, 3)
  vi.mocked(readdir).mockClear()

  const page = await driver.list({ prefix: "f3/" })

  expect(page.items.map(blob => blob.pathname)).toEqual(["f3/0.txt", "f3/1.txt", "f3/2.txt"])
  expect(blobDirectoryReads(base)).toEqual([base, join(base, "f3")])
})

it("skips the root scan when deleting a blob without a derived cache", async () => {
  const { base, storage } = await fsStorage()
  await writeFile(join(base, "photo.jpg"), "photo")
  vi.mocked(readdir).mockClear()

  expect(await storage.delete("photo.jpg")).toEqual([undefined, undefined])
  expect(blobDirectoryReads(base)).not.toContain(base)
  await expect(stat(join(base, "photo.jpg"))).rejects.toMatchObject({ code: "ENOENT" })
})

it("checks read permission on the parent even when the prefix is missing", async () => {
  const { base, driver } = await folderFixture(1, 1)
  const failure = Object.assign(new Error("Permission denied"), { code: "EACCES" })
  vi.mocked(opendir).mockRejectedValueOnce(failure)

  await expect(driver.list({ prefix: "f0/missing/" })).rejects.toBe(failure)
  expect(opendir).toHaveBeenCalledWith(join(base, "f0"))
})

it("matches complete folder names exactly and keeps partial prefixes", async () => {
  const { driver } = await folderFixture(2, 2)
  expect((await driver.list({ prefix: "F0/" })).items).toEqual([])
  const first = await driver.list({ prefix: "f0/", limit: 1 })
  const next = await driver.list({ prefix: "f0/", cursor: first.cursor })
  expect(next.items.map(item => item.pathname)).toEqual(["f0/1.txt"])
  expect((await driver.list({ prefix: "f", folded: true })).folders).toEqual(["f0/", "f1/"])
})

it("reads only the directories a page reaches", async () => {
  const { base, driver } = await folderFixture(5, 3)
  const first = await driver.list({ limit: 4 })
  vi.mocked(readdir).mockClear()

  const second = await driver.list({ cursor: first.cursor, limit: 4 })

  expect(second.items.map(blob => blob.pathname)).toEqual(["f1/1.txt", "f1/2.txt", "f2/0.txt", "f2/1.txt"])
  expect(blobDirectoryReads(base)).toEqual([base, join(base, "f1"), join(base, "f2")])
})

it.each([false, true])("does not repeat or skip keys when a key is added between pages (folded: %s)", async (folded) => {
  const { base, driver } = await fsDriver("vitehub-blob-fs-list-")
  await Promise.all(["b.txt", "d.txt", "f.txt"].map(name => writeFile(join(base, name), name)))

  const first = await driver.list({ folded, limit: 2 })
  await writeFile(join(base, "a.txt"), "a")
  await writeFile(join(base, "e.txt"), "e")
  const second = await driver.list({ cursor: first.cursor, folded, limit: 2 })

  expect(first.items.map(blob => blob.pathname)).toEqual(["b.txt", "d.txt"])
  expect(second.items.map(blob => blob.pathname)).toEqual(["e.txt", "f.txt"])
  expect(second.cursor).toBeNull()
})

it("sorts keys by code unit so a folder stays next to its keys", async () => {
  const { driver } = await fsDriver("vitehub-blob-fs-list-")
  for (const pathname of ["a/b.txt", "a.txt", "B.txt", "a-c.txt", "a0.txt"]) await driver.put(pathname, pathname)

  const keys: string[] = []
  let cursor: string | null | undefined
  do {
    const page = await driver.list({ cursor, limit: 1 })
    keys.push(...page.items.map(blob => blob.pathname))
    cursor = page.cursor
  } while (cursor)

  expect(keys).toEqual(["B.txt", "a-c.txt", "a.txt", "a/b.txt", "a0.txt"])
})

it("checks folded folders without reading child directories once indexed", async () => {
  const { base, driver } = await fsDriver("vitehub-blob-fs-folded-index-")
  for (let folder = 0; folder < 10; folder++) {
    for (let file = 0; file < 5; file++) {
      await driver.put(`f${folder}/${file}.txt`, "x")
    }
  }
  const expected = Array.from({ length: 10 }, (_, folder) => `f${folder}/`)

  vi.mocked(readdir).mockClear()
  await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: expected, items: [] })
  expect(blobDirectoryReads(base)).toEqual([base])

  clearFolderWitnessCache(base)
  vi.mocked(readdir).mockClear()
  await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: expected, items: [] })
  expect(blobDirectoryReads(base)).toEqual([base])
})

const payload = Buffer.from("0123456789abcdefghij")

it("serves a range without reading the whole file", async () => {
  const { storage } = await fsStorage()
  await storage.put("video.bin", payload, { contentType: "application/octet-stream" })
  const response = await storage.serve(new Request("https://example.test/video", { headers: { range: "bytes=2-5" } }), "video.bin")
  expect(response.status).toBe(206)
  expect(response.headers.get("content-range")).toBe("bytes 2-5/20")
  expect(response.headers.get("content-length")).toBe("4")
  expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("2345")
  expect(vi.mocked(readFile).mock.calls.some(([path]) => String(path).endsWith("video.bin"))).toBe(false)
})

it("serves a range of a file that has no hash sidecar without reading the whole file", async () => {
  const { base, storage } = await fsStorage()
  await writeFile(join(base, "video.bin"), payload)
  const response = await storage.serve(new Request("https://example.test/video", { headers: { range: "bytes=-4" } }), "video.bin")
  expect(response.status).toBe(206)
  expect(response.headers.get("content-range")).toBe("bytes 16-19/20")
  expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("ghij")
  expect(vi.mocked(readFile).mock.calls.some(([path]) => String(path).endsWith("video.bin"))).toBe(false)
})

it("serves the whole file and an unsatisfiable range", async () => {
  const { storage } = await fsStorage()
  await storage.put("video.bin", payload)
  const whole = await storage.serve(new Request("https://example.test/video"), "video.bin")
  expect(whole.status).toBe(200)
  expect(whole.headers.get("content-length")).toBe("20")
  expect(Buffer.from(await whole.arrayBuffer())).toEqual(payload)
  const past = await storage.serve(new Request("https://example.test/video", { headers: { range: "bytes=40-50" } }), "video.bin")
  expect(past.status).toBe(416)
  expect(past.headers.get("content-range")).toBe("bytes */20")
})

it("streams a range through blob.stream", async () => {
  const { storage } = await fsStorage()
  await storage.put("video.bin", payload)
  const [error, result] = await storage.stream("video.bin", { range: { offset: 18, length: 10 } })
  expect(error).toBeUndefined()
  expect(result?.body).toBeInstanceOf(ReadableStream)
  expect(result?.object.size).toBe(20)
  expect(Buffer.from(await new Response(result?.body).arrayBuffer()).toString()).toBe("ij")
  expect(vi.mocked(readFile).mock.calls.some(([path]) => String(path).endsWith("video.bin"))).toBe(false)
})

it("deduplicates intermediate directory lstat checks and skips regular-file stat for folder objects", async () => {
  const { base, driver } = await fsDriver("vitehub-blob-fs-dedupe-")
  const totalFiles = 60
  for (let i = 0; i < totalFiles; i++) {
    await driver.put(`a/b/c/file-${String(i).padStart(2, "0")}.txt`, `body-${i}`, {
      contentType: "text/plain",
      metadata: { index: String(i) },
    })
  }
  await driver.put("a/b/c", "folder-object-body", { contentType: "text/plain", metadata: { kind: "folder" } })

  vi.mocked(lstat).mockClear()
  vi.mocked(stat).mockClear()

  const page = await driver.list({ limit: 100 })

  expect(page.items).toHaveLength(totalFiles + 1)
  expect(page.items[0]).toMatchObject({
    contentType: "text/plain",
    metadata: { kind: "folder" },
    pathname: "a/b/c",
    size: "folder-object-body".length,
  })
  expect(page.items[1]).toMatchObject({
    contentType: "text/plain",
    metadata: { index: "0" },
    pathname: "a/b/c/file-00.txt",
  })

  const lstatCounts = new Map<string, number>()
  for (const [target] of vi.mocked(lstat).mock.calls) {
    const key = String(target)
    lstatCounts.set(key, (lstatCounts.get(key) ?? 0) + 1)
  }

  expect(lstatCounts.get(join(base, "a")) ?? 0).toBeLessThanOrEqual(3)
  expect(lstatCounts.get(join(base, "a", "b")) ?? 0).toBeLessThanOrEqual(3)
  expect(lstatCounts.get(join(base, ".vitehub")) ?? 0).toBeLessThanOrEqual(2)
  expect(lstatCounts.get(join(base, ".vitehub", "blob-meta")) ?? 0).toBeLessThanOrEqual(2)

  const statCalls = vi.mocked(stat).mock.calls.map(([target]) => String(target))
  expect(statCalls).not.toContain(join(base, "a", "b", "c"))
})

it("bounds concurrent entry reads in fs list() to at most 32", async () => {
  const { driver } = await fsDriver("vitehub-blob-fs-bound-")
  const total = 80
  for (let i = 0; i < total; i++) {
    await driver.put(`batch/item-${String(i).padStart(3, "0")}.txt`, `payload-${i}`)
  }

  let activeHashOpens = 0
  let peakHashOpens = 0
  vi.mocked(open).mockImplementation(async (path, ...rest) => {
    const isHash = String(path).endsWith("/hash.json")
    if (isHash) {
      activeHashOpens++
      if (activeHashOpens > peakHashOpens) peakHashOpens = activeHashOpens
      await new Promise<void>(resolve => setTimeout(resolve, 2))
    }
    try {
      return await fs.open(path, ...rest)
    }
    finally {
      if (isHash) activeHashOpens--
    }
  })

  const page = await driver.list({ limit: total })
  expect(page.items).toHaveLength(total)
  expect(peakHashOpens).toBe(32)
})
