import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { clearFolderWitnessCache, folderWitnessPath } from "../src/internal/fs-folder-index.ts"

const tempDirs: string[] = []
const readOnlyDirs: string[] = []
const canTestReadOnly = process.platform !== "win32" && process.getuid?.() !== 0

afterEach(async () => {
  await Promise.all(readOnlyDirs.splice(0).map(dir => chmod(dir, 0o755)))
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createStore() {
  const base = await mkdtemp(join(tmpdir(), "vitehub-blob-folder-index-"))
  tempDirs.push(base)
  return { base, driver: createDriver({ base, driver: "fs" }) }
}

describe("fs blob driver folded list folder index", () => {
  it("omits empty and nested empty directories while listing non-empty folders", async () => {
    const { base, driver } = await createStore()
    await mkdir(join(base, "empty"), { recursive: true })
    await mkdir(join(base, "nested-empty", "deep", "deeper"), { recursive: true })
    await driver.put("non-empty/sub/file.txt", "hello")

    await expect(driver.list({ folded: true })).resolves.toMatchObject({
      cursor: null,
      folders: ["non-empty/"],
      items: [],
    })
    await expect(driver.list({ folded: true, prefix: "non-empty/" })).resolves.toMatchObject({
      cursor: null,
      folders: ["non-empty/sub/"],
      items: [],
    })
  })

  it("updates nested folder listings when files and the last file in a folder are deleted", async () => {
    const { driver } = await createStore()
    await driver.put("a/b/c/file.txt", "1")
    await driver.put("a/d/other.txt", "2")

    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["a/"], items: [] })
    await expect(driver.list({ folded: true, prefix: "a/" })).resolves.toMatchObject({ folders: ["a/b/", "a/d/"], items: [] })
    await expect(driver.list({ folded: true, prefix: "a/b/" })).resolves.toMatchObject({ folders: ["a/b/c/"], items: [] })

    await driver.delete("a/b/c/file.txt")
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["a/"], items: [] })
    await expect(driver.list({ folded: true, prefix: "a/" })).resolves.toMatchObject({ folders: ["a/d/"], items: [] })
    await expect(driver.list({ folded: true, prefix: "a/b/" })).resolves.toMatchObject({ folders: [], items: [] })

    await driver.delete("a/d/other.txt")
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: [], items: [] })
  })

  it("refreshes the witness when the first file in a folder is deleted and removes the folder when the last file is deleted", async () => {
    const { base, driver } = await createStore()
    await driver.put("docs/a.txt", "a")
    await driver.put("docs/b.txt", "b")
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["docs/"] })

    await driver.delete("docs/a.txt")
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["docs/"] })

    clearFolderWitnessCache(base)
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["docs/"] })

    await driver.delete("docs/b.txt")
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: [] })
  })

  it("discovers externally added files, handles external deletions, and detects re-added files", async () => {
    const { base, driver } = await createStore()
    await mkdir(join(base, "external"), { recursive: true })
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: [] })

    await writeFile(join(base, "external", "first.txt"), "first")
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["external/"] })

    clearFolderWitnessCache(base)
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["external/"] })

    await rm(join(base, "external", "first.txt"))
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: [] })

    await writeFile(join(base, "external", "second.txt"), "second")
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["external/"] })
  })

  it("keeps folder presence accurate across folder objects, copy, and multipart uploads", async () => {
    const { driver } = await createStore()
    await driver.put("a/docs", "folder-object")
    await driver.put("a/docs/child.txt", "child")
    await driver.delete("a/docs/child.txt")

    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["a/"], items: [] })
    await expect(driver.list({ folded: true, prefix: "a/" })).resolves.toMatchObject({
      folders: [],
      items: [expect.objectContaining({ pathname: "a/docs" })],
    })

    await driver.copy!("a/docs", "copied/item.txt")
    const upload = await driver.createMultipartUpload!("multi/video.bin", { contentType: "application/octet-stream" })
    const part = await upload.uploadPart(1, new TextEncoder().encode("chunk"))
    await upload.complete([part])

    await expect(driver.list({ folded: true })).resolves.toMatchObject({
      folders: ["a/", "copied/", "multi/"],
      items: [],
    })

    await driver.delete("a/docs")
    await expect(driver.list({ folded: true })).resolves.toMatchObject({
      folders: ["copied/", "multi/"],
      items: [],
    })
  })

  it("stays consistent under concurrent puts and deletes", async () => {
    const { base, driver } = await createStore()
    const keys = Array.from({ length: 20 }, (_, index) => `race/${index}.txt`)
    await Promise.all(keys.map(key => driver.put(key, key)))
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["race/"] })

    await Promise.all([
      ...keys.filter((_, index) => index % 2 === 0).map(key => driver.delete(key)),
      ...Array.from({ length: 5 }, (_, index) => driver.put(`race/extra-${index}.txt`, "extra")),
    ])
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["race/"] })

    clearFolderWitnessCache(base)
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["race/"] })

    await Promise.all([
      ...keys.filter((_, index) => index % 2 === 1).map(key => driver.delete(key)),
      ...Array.from({ length: 5 }, (_, index) => driver.delete(`race/extra-${index}.txt`)),
    ])
    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: [] })
  })

  it.skipIf(!canTestReadOnly)("stops folded lookahead before an unreadable folder beyond the page boundary", async () => {
    const { base, driver } = await createStore()
    const unreadable = join(base, "c")
    await mkdir(join(base, "b"))
    await mkdir(unreadable)
    await writeFile(join(base, "a.txt"), "data")
    await writeFile(join(base, "b", "file.txt"), "data")
    readOnlyDirs.push(unreadable)
    await chmod(unreadable, 0o000)

    const page = await driver.list({ folded: true, limit: 1 })
    expect(page.items.map(item => item.pathname)).toEqual(["a.txt"])
    expect(page.folders).toEqual([])
    expect(page.cursor).toEqual(expect.any(String))
    await expect(driver.list({ folded: true, limit: 1, cursor: page.cursor })).rejects.toMatchObject({ code: "EACCES" })
  })

  it.skipIf(!canTestReadOnly).each(["witness", "shard"])("falls back when the index %s is unreadable", async (target) => {
    const { base, driver } = await createStore()
    await driver.put("docs/file.txt", "data")
    clearFolderWitnessCache(base)
    const witness = folderWitnessPath(base, "docs/")
    const unreadable = target === "witness" ? witness : dirname(witness)
    readOnlyDirs.push(unreadable)
    await chmod(unreadable, 0o000)

    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["docs/"], items: [] })
  })

  it.skipIf(!canTestReadOnly).each([false, true])("falls back when a witness descendant cannot be reached (cold: %s)", async (cold) => {
    const { base, driver } = await createStore()
    await driver.put("docs/private/witness.txt", "data")
    await driver.put("docs/readable.txt", "data")
    if (cold) clearFolderWitnessCache(base)

    const unreadable = join(base, "docs", "private")
    readOnlyDirs.push(unreadable)
    await chmod(unreadable, 0o000)

    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["docs/"], items: [] })
    await expect(driver.list({ folded: true, prefix: "docs/" })).rejects.toMatchObject({ code: "EACCES" })
  })

  it.skipIf(!canTestReadOnly)("lists unindexed pre-existing folders in a read-only store", async () => {
    const { base, driver } = await createStore()
    const folder = join(base, "readonly")
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, "file.txt"), "data")
    readOnlyDirs.push(folder, base)
    await chmod(folder, 0o555)
    await chmod(base, 0o555)

    await expect(driver.list({ folded: true })).resolves.toMatchObject({ folders: ["readonly/"], items: [] })
  })
})
