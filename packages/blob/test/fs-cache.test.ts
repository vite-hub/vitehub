import { rename, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { sidecarFolder } from "./fs-sidecars.ts"
import { fsDriver, sha256 } from "./support/storage.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>()
  return { ...fs, rename: vi.fn(fs.rename), stat: vi.fn(fs.stat), writeFile: vi.fn(fs.writeFile) }
})

const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")

afterEach(() => {
  vi.mocked(rename).mockReset().mockImplementation(fs.rename)
  vi.mocked(stat).mockReset().mockImplementation(fs.stat)
  vi.mocked(writeFile).mockReset().mockImplementation(fs.writeFile)
})

describe("filesystem content hash snapshots", () => {
  it.each(["metadata folder", "sidecar folder"])("preserves errors when the internal %s is a file", async (folder) => {
    const { base, driver } = await fsDriver("vitehub-blob-fs-cache-")
    await driver.put("photo", "original")
    const path = folder === "metadata folder" ? join(base, ".vitehub", "blob-meta") : sidecarFolder(base, "photo")
    await fs.rm(path, { recursive: true })
    await fs.writeFile(path, "corrupt")

    await expect(driver.head("photo")).rejects.toMatchObject({ code: "ENOTDIR" })
    await expect(driver.get("photo")).rejects.toMatchObject({ code: "ENOTDIR" })
  })

  it("keeps hash backfill separate from a concurrent put's content metadata", async () => {
    const { base, driver } = await fsDriver("vitehub-blob-fs-cache-")
    await driver.put("photo", "first", { contentType: "text/plain", metadata: { version: "first" } })
    await fs.rm(join(sidecarFolder(base, "photo"), "hash.json"))
    vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
      await driver.put("photo", "later", { contentType: "text/html", metadata: { version: "later" } })
      await fs.writeFile(...args)
    })

    await driver.head("photo")
    expect(await driver.head("photo")).toMatchObject({
      contentType: "text/html",
      metadata: { version: "later" },
      etag: `"${sha256("later")}"`,
    })
  })

  it("hashes the stored bytes when another writer replaces a put before its metadata", async () => {
    const { base, driver } = await fsDriver("vitehub-blob-fs-cache-")
    vi.mocked(rename).mockImplementation(async (...args) => {
      await fs.rename(...args)
      if (args[1] === join(base, "photo")) await fs.writeFile(join(base, "photo"), "later")
    })

    const object = await driver.put("photo", "first")
    const expected = `"${sha256("later")}"`
    expect(object.etag).toBe(expected)
    expect((await driver.head("photo"))?.etag).toBe(expected)
  })

  it("retries when a file changes between stat and hashing", async () => {
    const { base, driver } = await fsDriver("vitehub-blob-fs-cache-")
    await fs.writeFile(join(base, "photo"), "first")
    let changed = false
    vi.mocked(stat).mockImplementation(async (path, options) => {
      if (changed || path !== join(base, "photo")) return await fs.stat(path, options)
      changed = true
      const before = await fs.stat(path, { bigint: true })
      await fs.writeFile(join(base, "photo"), "later")
      return before
    })

    const expected = `"${sha256("later")}"`
    expect((await driver.head("photo"))?.etag).toBe(expected)
    expect((await driver.head("photo"))?.etag).toBe(expected)
  })
})
