import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { afterEach, expect, it, vi } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { generationSidecars, sidecarFiles } from "./fs-sidecars.ts"
import { createGate, fsDriver } from "./support/storage.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return { ...actual, copyFile: vi.fn(actual.copyFile), rm: vi.fn(actual.rm), readFile: vi.fn(actual.readFile), rename: vi.fn(actual.rename), writeFile: vi.fn(actual.writeFile) }
})

const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")

async function externalDriver(root: string) {
  vi.resetModules()
  const { createDriver } = await import("../src/drivers/fs.ts")
  return createDriver({ driver: "fs", base: root })
}

async function expectFile(
  driver: ReturnType<typeof createDriver>,
  text: string,
  contentType: string,
  version: string,
) {
  const blob = await driver.get("file.txt")
  expect(await blob?.text()).toBe(text)
  expect(blob?.type).toBe(contentType)
  const expected = { size: text.length, contentType, metadata: { version } }
  expect(await driver.head("file.txt")).toMatchObject(expected)
  expect((await driver.list()).items).toEqual([expect.objectContaining(expected)])
}

afterEach(() => {
  vi.mocked(copyFile).mockReset().mockImplementation(actual.copyFile)
  vi.mocked(rm).mockReset().mockImplementation(actual.rm)
  vi.mocked(readFile).mockReset().mockImplementation(actual.readFile)
  vi.mocked(rename).mockReset().mockImplementation(actual.rename)
  vi.mocked(writeFile).mockReset().mockImplementation(actual.writeFile)
})

it.each(["bytes", "metadata", "publication"] as const)("keeps partial %s hidden during a concurrent replacement", async (kind) => {
  const { base: root, driver } = await fsDriver("blob-atomic-")
  await driver.put("file.txt", "old", { contentType: "text/plain", metadata: { version: "old" } })
  const gate = createGate()
  let intercepted = false
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (kind === "publication" && to === join(root, "file.txt")) {
      gate.reached()
      await gate.paused
    }
    await actual.rename(from, to)
  })
  vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
    if (kind === "publication") return await actual.writeFile(path, data, options)
    const selected = kind === "bytes" ? data instanceof Uint8Array : typeof data === "string"
    if (intercepted || !selected) return await actual.writeFile(path, data, options)
    intercepted = true
    if (data instanceof Uint8Array || typeof data === "string") await actual.writeFile(path, data.slice(0, 1), options)
    gate.reached()
    await gate.paused
    await actual.writeFile(path, data)
  })
  const publication = driver.put("file.txt", "complete", { contentType: "application/custom", metadata: { version: "new" } })
  await gate.started
  try {
    expect((await driver.list()).items.map(blob => blob.pathname)).toEqual(["file.txt"])
    const reader = createDriver({ driver: "fs", base: root })
    await expectFile(reader, "old", "text/plain", "old")
  }
  finally {
    gate.release()
    await publication
  }
  await expectFile(driver, "complete", "application/custom", "new")
})

it("copies the replacement's bytes and metadata when the source changes once", async () => {
  const { driver } = await fsDriver()
  await driver.put("source", "old", { contentType: "text/plain", metadata: { version: "old" } })
  vi.mocked(copyFile).mockImplementationOnce(async (...args) => {
    await driver.put("source", "new", { contentType: "text/html", metadata: { version: "new" } })
    await actual.copyFile(...args)
  })

  await driver.copy!("source", "destination")
  expect(await (await driver.get("destination"))?.text()).toBe("new")
  await expect(driver.head("destination")).resolves.toMatchObject({ contentType: "text/html", metadata: { version: "new" } })
})

it("keeps the previous destination when the source changes on all three copy attempts", async () => {
  const { base, driver } = await fsDriver()
  await driver.put("source", "old")
  await driver.put("destination", "keep", { metadata: { version: "original" } })
  let attempts = 0
  vi.mocked(copyFile).mockImplementation(async (...args) => {
    expect(await readdir(join(base, ".vitehub", "blob-writes"))).toEqual([])
    await driver.put("source", String(++attempts))
    await actual.copyFile(...args)
  })

  await expect(driver.copy!("source", "destination")).rejects.toMatchObject({ code: "BLOB_OBJECT_CHANGED_DURING_READ" })
  expect(attempts).toBe(3)
  expect(await readdir(join(base, ".vitehub", "blob-writes"))).toEqual([])
  expect(await (await driver.get("destination"))?.text()).toBe("keep")
  await expect(driver.head("destination")).resolves.toMatchObject({ metadata: { version: "original" } })
})

it("retries a read spanning publication and deletes only the observed generation", async () => {
  const { base: root, driver } = await fsDriver("blob-atomic-")
  const writer = createDriver({ driver: "fs", base: root })
  await driver.put("file.txt", "old", { contentType: "text/plain" })
  const oldMetadata = await generationSidecars(root)
  let replaced = false
  vi.mocked(readFile).mockImplementation(async (...args) => {
    const bytes = await actual.readFile(...args)
    if (!replaced && args[0] === join(root, "file.txt")) {
      replaced = true
      await writer.put("file.txt", "new bytes", { contentType: "text/html", metadata: { version: "new" } })
    }
    return bytes
  })
  const blob = await driver.get("file.txt")
  expect(await blob?.text()).toBe("new bytes")
  expect(blob?.type).toBe("text/html")
  expect(await driver.head("file.txt")).toMatchObject({ size: 9, metadata: { version: "new" } })
  await driver.delete("file.txt")
  expect(await generationSidecars(root)).toEqual(oldMetadata)
  expect(await driver.get("file.txt")).toBeNull()
})

it("ignores legacy metadata and reads metadata for a new payload generation", async () => {
  const { base: root, driver } = await fsDriver("blob-atomic-")
  await mkdir(join(root, ".vitehub", "blob-meta"), { recursive: true })
  await writeFile(join(root, "file.txt"), "legacy")
  await writeFile(join(root, ".vitehub", "blob-meta", `${Buffer.from("file.txt").toString("base64url")}.json`), JSON.stringify({ contentType: "text/plain" }))
  expect((await driver.get("file.txt"))?.type).toBe("")
  await driver.put("file.txt", "new", { contentType: "text/html" })
  expect((await driver.get("file.txt"))?.type).toBe("text/html")
  await driver.delete("file.txt")
  expect(await sidecarFiles(root)).toEqual([])
})

it("preserves a replacement prepared before concurrent deletion", async () => {
  const { base: root, driver } = await fsDriver("blob-atomic-")
  const writer = await externalDriver(root)
  await driver.put("file.txt", "old", { contentType: "text/plain" })
  const gate = createGate()
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (to === join(root, "file.txt")) {
      gate.reached()
      await gate.paused
    }
    await actual.rename(from, to)
  })
  const publication = writer.put("file.txt", "new bytes", { contentType: "text/html", metadata: { version: "new" } })
  await gate.started
  try {
    await driver.delete("file.txt")
    expect(await driver.get("file.txt")).toBeNull()
    expect(await driver.head("file.txt")).toBeNull()
    expect((await driver.list()).items).toEqual([])
  }
  finally {
    gate.release()
    await publication
  }
  await expectFile(driver, "new bytes", "text/html", "new")
  await driver.delete("file.txt")
  expect(await driver.get("file.txt")).toBeNull()
  expect(await sidecarFiles(root)).toEqual([])
})

it.each(["_vitehub", "_vitehub/derived"])("treats descendants of legacy file %s as missing", async (pathname) => {
  const { driver } = await fsDriver("blob-atomic-")
  await driver.put(pathname, "legacy data")
  expect(await driver.get(`${pathname}/missing`)).toBeNull()
  expect(await driver.head(`${pathname}/missing`)).toBeNull()
  expect(await (await driver.get(pathname))?.text()).toBe("legacy data")
})

it("moves the deleted payload aside before a post-removal writer publishes", async () => {
  const { base: root, driver } = await fsDriver("blob-atomic-")
  const writer = await externalDriver(root)
  await driver.put("file.txt", "old", { contentType: "text/plain" })
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (path === join(root, "file.txt")) {
      const error = new Error("delete-on-close") as NodeJS.ErrnoException
      error.code = "EACCES"
      throw error
    }
    return actual.rm(path, options)
  })
  let published = false
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await actual.rename(from, to)
    if (String(to).includes(".vitehub/blob-deletes/") && !published) {
      published = true
      expect(await driver.get("file.txt")).toBeNull()
      await writer.put("file.txt", "new bytes", { contentType: "text/html", metadata: { version: "new" } })
    }
  })
  await driver.delete("file.txt")
  expect(published).toBe(true)
  await expectFile(driver, "new bytes", "text/html", "new")
})

it.each([false, true])("keeps concurrent deletion idempotent with replacement=%s", async (replace) => {
  const { base: root, driver } = await fsDriver("blob-atomic-")
  const other = await externalDriver(root)
  await driver.put("file.txt", "old", { contentType: "text/plain" })
  const gate = createGate()
  let first = true
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (from !== join(root, "file.txt")) return actual.rename(from, to)
    if (first) {
      first = false
      gate.reached()
      await gate.paused
    }
    try {
      await actual.rename(from, to)
    }
    catch (error) {
      if (replace) await other.put("file.txt", "new bytes", { contentType: "text/html", metadata: { version: "new" } })
      throw error
    }
  })
  const losing = driver.delete("file.txt")
  const result = Promise.allSettled([losing])
  await gate.started
  try {
    await other.delete("file.txt")
  }
  finally {
    gate.release()
  }
  expect(await result).toEqual([{ status: "fulfilled", value: undefined }])
  expect(await readdir(join(root, ".vitehub", "blob-deletes"))).toEqual([])
  if (replace) {
    await expectFile(driver, "new bytes", "text/html", "new")
  }
  else {
    expect(await driver.get("file.txt")).toBeNull()
    expect(await sidecarFiles(root)).toEqual([])
  }
})
