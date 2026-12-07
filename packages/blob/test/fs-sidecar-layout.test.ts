import { createHash } from "node:crypto"
import { chmod, link, mkdir, mkdtemp, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { sidecarFiles, sidecarFolder } from "./fs-sidecars.ts"

const tempDirs: string[] = []
const readOnlyDirs: string[] = []
const canTestReadOnly = process.platform !== "win32" && process.getuid?.() !== 0

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(readOnlyDirs.splice(0).map(dir => chmod(dir, 0o755)))
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function makeReadOnly(dir: string) {
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) readOnlyDirs.push(join(entry.parentPath, entry.name))
  }
  readOnlyDirs.push(dir)
  await Promise.all(readOnlyDirs.map(path => chmod(path, 0o555)))
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

async function storeInFlatSidecarLayout(blobs: number) {
  const base = await mkdtemp(join(tmpdir(), "vitehub-blob-layout-"))
  tempDirs.push(base)
  const meta = join(base, ".vitehub", "blob-meta")
  const hashes = join(base, ".vitehub", "blob-hashes")
  await mkdir(meta, { recursive: true })
  await mkdir(hashes, { recursive: true })
  for (let index = 0; index < blobs; index++) {
    const pathname = `docs/${index}.txt`
    const body = `body ${index}`
    await mkdir(dirname(join(base, pathname)), { recursive: true })
    await writeFile(join(base, pathname), body)
    const stats = await stat(join(base, pathname), { bigint: true })
    const metadata = { contentType: "text/plain", customMetadata: { index: String(index) }, contentHash: sha256(body), mtimeNs: String(stats.mtimeNs), size: Number(stats.size) }
    await writeFile(join(meta, `generation-${sha256(pathname)}-${stats.dev}-${stats.ino}-${stats.birthtimeNs}.json`), JSON.stringify(metadata))
    await writeFile(join(hashes, `${Buffer.from(pathname).toString("base64url")}.json`), JSON.stringify({ contentHash: sha256(body), fileVersion: "stale" }))
  }
  await writeFile(join(base, "legacy.md"), "# legacy")
  await writeFile(join(meta, `${Buffer.from("legacy.md").toString("base64url")}.json`), JSON.stringify({ contentType: "text/markdown" }))
  const long = `long/${"a".repeat(240)}.txt`
  await mkdir(join(base, "long"), { recursive: true })
  await writeFile(join(base, long), "long")
  await writeFile(join(meta, `sha256.${sha256(long)}.json`), JSON.stringify({ contentType: "text/x-long" }))
  return { base, long }
}

describe("fs Blob sidecar layout", () => {
  it("moves sidecars into one folder per pathname and reads only hashed generations", async () => {
    const { base, long } = await storeInFlatSidecarLayout(3)
    const driver = createDriver({ base, driver: "fs" })

    await expect(driver.head("docs/1.txt")).resolves.toMatchObject({ contentType: "text/plain", customMetadata: { index: "1" }, size: 6 })
    await expect(driver.head("legacy.md")).resolves.toMatchObject({ contentType: undefined, customMetadata: {} })
    await expect(driver.head(long)).resolves.toMatchObject({ contentType: undefined, customMetadata: {} })
    await expect(driver.list({ prefix: "docs/" })).resolves.toMatchObject({
      blobs: [0, 1, 2].map(index => ({ pathname: `docs/${index}.txt`, contentType: "text/plain", customMetadata: { index: String(index) } })),
    })

    expect((await readdir(join(base, ".vitehub", "blob-meta"))).filter(name => name.endsWith(".json"))).toEqual([])
    expect(await readdir(join(base, ".vitehub"))).not.toContain("blob-hashes")
    expect(await readdir(sidecarFolder(base, "legacy.md"))).toEqual(expect.arrayContaining(["meta.json"]))
    expect(await readdir(sidecarFolder(base, long))).toEqual(expect.arrayContaining(["meta.json"]))
  })

  it("migrates once when two processes open the same store", async () => {
    const { base } = await storeInFlatSidecarLayout(50)
    vi.resetModules()
    const other = await import("../src/drivers/fs.ts")
    const drivers = [createDriver({ base, driver: "fs" }), other.createDriver({ base, driver: "fs" })]

    const heads = await Promise.all(drivers.flatMap(driver => Array.from({ length: 50 }, (_, index) => driver.head(`docs/${index}.txt`))))

    expect(heads.map(head => head?.customMetadata.index)).toEqual([...Array.from({ length: 50 }, (_, index) => String(index)), ...Array.from({ length: 50 }, (_, index) => String(index))])
    const files = await sidecarFiles(base)
    expect(files.filter(path => path.includes("generation-"))).toHaveLength(50)
    expect(files.filter(path => !/blob-meta\/[\da-f]{2}\/[\da-f]{64}\/[^/]+$/.test(path))).toEqual([])
  })

  it.skipIf(process.platform === "win32")("rejects a symbolic link in the migration destination", async () => {
    const { base } = await storeInFlatSidecarLayout(1)
    const folder = sidecarFolder(base, "docs/0.txt")
    await mkdir(dirname(folder), { recursive: true })
    await symlink(join(base, "missing-directory"), folder, "dir")

    const driver = createDriver({ base, driver: "fs" })
    await expect(driver.head("docs/0.txt")).rejects.toMatchObject({ code: "BLOB_R0005" })
  })

  it("rejects a hard-linked generation sidecar", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-layout-"))
    tempDirs.push(base)
    const driver = createDriver({ base, driver: "fs" })
    await driver.put("docs/a.txt", "a")
    const [generation] = (await sidecarFiles(base)).filter(path => path.includes("generation-"))
    await link(generation!, join(base, ".vitehub", "generation-backup"))

    await expect(driver.get("docs/a.txt")).rejects.toMatchObject({ code: "BLOB_R0005" })
  })

  it.skipIf(!canTestReadOnly)("reads an old layout store, partly moved, that the process cannot write", async () => {
    const { base, long } = await storeInFlatSidecarLayout(3)
    const meta = join(base, ".vitehub", "blob-meta")
    const [moved] = (await readdir(meta)).filter(name => name.startsWith(`generation-${sha256("docs/0.txt")}-`))
    await mkdir(sidecarFolder(base, "docs/0.txt"), { recursive: true })
    await rename(join(meta, moved!), join(sidecarFolder(base, "docs/0.txt"), moved!.replace(`${sha256("docs/0.txt")}-`, "")))
    await makeReadOnly(join(base, ".vitehub"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const driver = createDriver({ base, driver: "fs" })

    await expect(driver.head("docs/0.txt")).resolves.toMatchObject({ contentType: "text/plain", customMetadata: { index: "0" } })
    await expect(driver.head("docs/1.txt")).resolves.toMatchObject({ contentType: "text/plain", customMetadata: { index: "1" } })
    await expect(driver.head("legacy.md")).resolves.toMatchObject({ contentType: undefined, customMetadata: {} })
    await expect(driver.head(long)).resolves.toMatchObject({ contentType: undefined, customMetadata: {} })
    await expect(driver.list({ prefix: "docs/" })).resolves.toMatchObject({
      blobs: [0, 1, 2].map(index => ({ pathname: `docs/${index}.txt`, customMetadata: { index: String(index) } })),
    })
    expect((await readdir(meta)).filter(name => name.endsWith(".json"))).toHaveLength(4)
  })

  it.skipIf(!canTestReadOnly)("reads a new layout store that the process cannot write", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-layout-"))
    tempDirs.push(base)
    await createDriver({ base, driver: "fs" }).put("docs/a.txt", "a", { contentType: "text/plain", customMetadata: { name: "a" } })
    await makeReadOnly(base)
    vi.resetModules()
    const reader = (await import("../src/drivers/fs.ts")).createDriver({ base, driver: "fs" })

    await expect(reader.head("docs/a.txt")).resolves.toMatchObject({ contentType: "text/plain", customMetadata: { name: "a" } })
    expect((await reader.get("docs/a.txt"))?.type).toBe("text/plain")
    await expect(reader.list()).resolves.toMatchObject({ blobs: [{ pathname: "docs/a.txt" }] })
  })
})
