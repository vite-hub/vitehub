import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { sidecarFiles, sidecarFolder } from "./fs-sidecars.ts"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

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
  it("moves old sidecars into one folder per pathname and keeps their metadata", async () => {
    const { base, long } = await storeInFlatSidecarLayout(3)
    const driver = createDriver({ base, driver: "fs" })

    await expect(driver.head("docs/1.txt")).resolves.toMatchObject({ contentType: "text/plain", customMetadata: { index: "1" }, size: 6 })
    expect((await driver.get("legacy.md"))?.type).toBe("text/markdown")
    await expect(driver.head(long)).resolves.toMatchObject({ contentType: "text/x-long" })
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
})
