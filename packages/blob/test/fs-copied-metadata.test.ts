import { execFile } from "node:child_process"
import { cp, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { promisify } from "node:util"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { generationSidecars, sidecarFolder } from "./fs-sidecars.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>()
  return { ...fs, readdir: vi.fn(fs.readdir), rename: vi.fn(fs.rename) }
})

const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")

const run = promisify(execFile)
const tempDirs: string[] = []

afterEach(async () => {
  vi.mocked(readdir).mockReset().mockImplementation(fs.readdir)
  vi.mocked(rename).mockReset().mockImplementation(fs.rename)
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), "vitehub-blob-copy-"))
  tempDirs.push(dir)
  return dir
}

async function copyPreserved(from: string, to: string) {
  await run("cp", ["-a", from, to])
}

async function copyPlain(from: string, to: string) {
  await cp(from, to, { recursive: true })
}

const avatar = { contentType: "image/png", customMetadata: { owner: "maxi" } }
const notes = { contentType: "text/markdown", customMetadata: { lang: "en" } }

describe("fs Blob metadata after copying the data root", () => {
  it.each([["cp -a", copyPreserved], ["plain copy", copyPlain]] as const)("keeps metadata after %s", async (_name, copy) => {
    const original = await tempDir()
    await createDriver({ base: original, driver: "fs" }).put("users/avatar", new Uint8Array([137, 80, 78, 71]), avatar)
    await createDriver({ base: original, driver: "fs" }).put("notes.md", "# hello", notes)

    const copied = join(await tempDir(), "data")
    await copy(original, copied)
    expect((await stat(join(copied, "users/avatar"))).ino).not.toBe((await stat(join(original, "users/avatar"))).ino)
    const driver = createDriver({ base: copied, driver: "fs" })

    await expect(driver.head("users/avatar")).resolves.toMatchObject({ ...avatar, httpMetadata: { contentType: "image/png" } })
    expect((await driver.get("users/avatar"))?.type).toBe("image/png")
    await expect(driver.list()).resolves.toMatchObject({
      blobs: [
        { pathname: "notes.md", ...notes },
        { pathname: "users/avatar", ...avatar },
      ],
    })

    expect(await generationSidecars(copied)).toHaveLength(4)
    const previous = await generationSidecars(original)
    await Promise.all(previous.map(path => rm(path.replace(original, copied))))
    await expect(driver.head("users/avatar")).resolves.toMatchObject(avatar)
    await expect(driver.head("notes.md")).resolves.toMatchObject(notes)
  })

  it("does not apply copied metadata to replaced bytes", async () => {
    const original = await tempDir()
    await createDriver({ base: original, driver: "fs" }).put("users/avatar", "hello", avatar)

    const copied = join(await tempDir(), "data")
    await copyPreserved(original, copied)
    await writeFile(join(copied, "users/avatar"), "world")
    const driver = createDriver({ base: copied, driver: "fs" })

    await expect(driver.head("users/avatar")).resolves.toMatchObject({ contentType: undefined, customMetadata: {}, httpMetadata: {}, size: 5 })
    expect((await driver.get("users/avatar"))?.type).toBe("")
    await expect(driver.list()).resolves.toMatchObject({ blobs: [{ pathname: "users/avatar", customMetadata: {}, httpMetadata: {} }] })
    expect(await generationSidecars(copied)).toHaveLength(1)
  })

  it("uses the modification time when the same bytes had different metadata", async () => {
    const original = await tempDir()
    const writer = createDriver({ base: original, driver: "fs" })
    await writer.put("users/avatar", "same", { contentType: "image/gif" })
    await new Promise(resolve => setTimeout(resolve, 50))
    await writer.put("users/avatar", "same", avatar)

    const preserved = join(await tempDir(), "data")
    await copyPreserved(original, preserved)
    await expect(createDriver({ base: preserved, driver: "fs" }).head("users/avatar")).resolves.toMatchObject(avatar)

    const plain = join(await tempDir(), "data")
    await copyPlain(original, plain)
    await expect(createDriver({ base: plain, driver: "fs" }).head("users/avatar")).resolves.toMatchObject({ contentType: undefined, customMetadata: {} })
  })

  it("ignores sidecars without a content hash before and after a copy", async () => {
    const original = await tempDir()
    await createDriver({ base: original, driver: "fs" }).put("users/avatar", "hello", avatar)
    const [sidecar] = await generationSidecars(original)
    await writeFile(sidecar!, JSON.stringify(avatar))
    await expect(createDriver({ base: original, driver: "fs" }).head("users/avatar")).resolves.toMatchObject({ contentType: undefined, customMetadata: {} })

    const copied = join(await tempDir(), "data")
    await copyPreserved(original, copied)
    await expect(createDriver({ base: copied, driver: "fs" }).head("users/avatar")).resolves.toMatchObject({ contentType: undefined, customMetadata: {} })
    expect(JSON.parse(await readFile(sidecar!.replace(original, copied), "utf8"))).toEqual(avatar)
  })

  it("does not trust a re-keyed sidecar after an in-place write lands before it is published", async () => {
    const original = await tempDir()
    await createDriver({ base: original, driver: "fs" }).put("users/avatar", "hello", avatar)
    const copied = join(await tempDir(), "data")
    await copyPreserved(original, copied)
    const metaDir = join(copied, ".vitehub", "blob-meta")
    let rewritten = false
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (!rewritten && String(to).startsWith(metaDir) && basename(String(to)).startsWith("generation-")) {
        rewritten = true
        await fs.writeFile(join(copied, "users/avatar"), "world")
      }
      await fs.rename(from, to)
    })

    const driver = createDriver({ base: copied, driver: "fs" })
    await expect(driver.head("users/avatar")).resolves.toMatchObject({ contentType: undefined, customMetadata: {}, size: 5 })
    expect(await generationSidecars(copied)).toHaveLength(2)
    await expect(driver.head("users/avatar")).resolves.toMatchObject({ contentType: undefined, customMetadata: {} })
    expect((await driver.get("users/avatar"))?.type).toBe("")
  })

  it("reads one sidecar folder per copied blob in a list, once, not the whole metadata folder", async () => {
    const original = await tempDir()
    const writer = createDriver({ base: original, driver: "fs" })
    await Promise.all(Array.from({ length: 20 }, (_, index) => writer.put(`files/${index}`, `body ${index}`, avatar)))
    const copied = join(await tempDir(), "data")
    await copyPreserved(original, copied)
    const metaDir = join(copied, ".vitehub", "blob-meta")
    const driver = createDriver({ base: copied, driver: "fs" })
    await driver.head("files/0")
    vi.mocked(readdir).mockClear()

    const { blobs } = await driver.list({ prefix: "files/" })
    expect(blobs).toHaveLength(20)
    expect(blobs.every(blob => blob.contentType === avatar.contentType)).toBe(true)
    const reads = vi.mocked(readdir).mock.calls.map(([path]) => String(path))
    expect(reads.filter(path => path === metaDir)).toEqual([])
    expect(reads.filter(path => path.startsWith(`${metaDir}/`))).toHaveLength(19)

    vi.mocked(readdir).mockClear()
    await driver.list({ prefix: "files/" })
    expect(vi.mocked(readdir).mock.calls.map(([path]) => String(path)).filter(path => path.startsWith(`${metaDir}/`))).toEqual([])
  })

  it("reads the current generation without listing the sidecar folder, whatever the number of generations", async () => {
    const base = await tempDir()
    const driver = createDriver({ base, driver: "fs" })
    for (let index = 0; index < 50; index++) await driver.put("hot.txt", `body ${index}`, { contentType: "text/plain", customMetadata: { index: String(index) } })
    const folder = sidecarFolder(base, "hot.txt")
    await Promise.all(Array.from({ length: 2000 }, (_, index) => writeFile(join(folder, `generation-1-${index}-1.json`), "{}")))
    expect(await generationSidecars(base)).toHaveLength(2050)
    vi.mocked(readdir).mockClear()

    await expect(driver.head("hot.txt")).resolves.toMatchObject({ customMetadata: { index: "49" } })
    expect((await driver.get("hot.txt"))?.type).toBe("text/plain")
    await expect(driver.list({ prefix: "hot" })).resolves.toMatchObject({ blobs: [{ customMetadata: { index: "49" } }] })
    expect(vi.mocked(readdir).mock.calls.map(([path]) => String(path)).filter(path => path.startsWith(folder))).toEqual([])
  })
})
