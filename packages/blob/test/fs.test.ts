import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { generationSidecars, sidecarFiles } from "./fs-sidecars.ts"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

describe("fs blob driver", () => {
  it.each([
    `${"a".repeat(190)}.txt`,
    `${"a".repeat(100)}/${"b".repeat(100)}/file.txt`,
    `${"é".repeat(100)}.txt`,
  ])("keeps sidecar names bounded for pathname %s", async (pathname) => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)
    await mkdir(dirname(join(base, pathname)), { recursive: true })
    await writeFile(join(base, pathname), "external")
    const driver = createDriver({ base, driver: "fs" })
    const metadata = { contentType: "text/plain", metadata: { owner: "docs" } }

    await expect(driver.put(pathname, "stored", metadata)).resolves.toMatchObject({ pathname, size: 6, ...metadata })
    const reopened = createDriver({ base, driver: "fs" })
    await expect(reopened.head(pathname)).resolves.toMatchObject({ pathname, size: 6, ...metadata })
    expect(await (await reopened.get(pathname))?.text()).toBe("stored")
    await expect(reopened.list()).resolves.toMatchObject({ items: [{ pathname, ...metadata }] })

    await reopened.delete(pathname)
    await expect(reopened.head(pathname)).resolves.toBeNull()
    await expect(reopened.list()).resolves.toMatchObject({ cursor: null, folders: [], items: [] })
    expect((await sidecarFiles(base)).filter(path => path.endsWith("hash.json"))).toEqual([])
  })

  it("rechecks containment after consuming a streamed body", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    const outside = await mkdtemp(join(tmpdir(), "vitehub-blob-outside-"))
    tempDirs.push(base, outside)
    await mkdir(join(base, "uploads"))
    const driver = createDriver({ base, driver: "fs" })
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await rename(join(base, "uploads"), join(base, "original"))
        await symlink(outside, join(base, "uploads"))
        controller.enqueue(new TextEncoder().encode("attacker"))
        controller.close()
      },
    }, { highWaterMark: 0 })

    await expect(driver.put("uploads/created.txt", body)).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(readFile(join(outside, "created.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects a symlinked configured base", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    const outside = await mkdtemp(join(tmpdir(), "vitehub-blob-outside-"))
    tempDirs.push(base, outside)
    await writeFile(join(outside, "secret.txt"), "secret")
    const link = join(base, "root")
    await symlink(outside, link)
    const driver = createDriver({ base: link, driver: "fs" })

    await expect(driver.put("created.txt", "attacker")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.get("secret.txt")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.head("secret.txt")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.list()).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.delete("secret.txt")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.createMultipartUpload!("video.mp4", {})).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(readFile(join(outside, "secret.txt"), "utf8")).resolves.toBe("secret")
    await expect(readFile(join(outside, "created.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each([
    { contentType: 42 },
    { customMetadata: { author: 42 } },
  ])("rejects invalid metadata sidecars %j", async (metadata) => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)
    const driver = createDriver({ base, driver: "fs" })
    await driver.put("safe.txt", "safe")
    const [sidecar] = await generationSidecars(base)
    await writeFile(sidecar!, JSON.stringify(metadata))

    await expect(driver.head("safe.txt")).rejects.toThrow()
    await expect(driver.get("safe.txt")).rejects.toThrow()
  })

  it.each([
    ["", ["docs/"]],
    ["doc", ["docs/"]],
    ["docs", ["docs/"]],
    ["docs/", ["docs/reports/"]],
    ["docs/re", ["docs/reports/"]],
  ])("returns exact folded folder keys for prefix %j", async (prefix, folders) => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)
    const driver = createDriver({ base, driver: "fs" })
    await driver.put("docs/reports/one.txt", "one")

    await expect(driver.list({ folded: true, prefix })).resolves.toMatchObject({
      items: [],
      folders,
      })
  })

  it("rejects listings when the base points at a file", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)

    const fileBase = join(base, "not-a-directory")
    await writeFile(fileBase, "contents")

    const driver = createDriver({ base: fileBase, driver: "fs" })

    await expect(driver.list()).rejects.toMatchObject({ code: "ENOTDIR" })
  })

  it.each([
    ["empty cursor", ""],
    ["invalid alphabet", "!!!"],
    ["unknown payload", Buffer.from("foo").toString("base64url")],
    ["old index payload", Buffer.from("0").toString("base64url")],
    ["padded payload", `${Buffer.from("after:a").toString("base64url")}=`],
    ["noncanonical pad bits", "MB"],
    ["invalid UTF-8 key", Buffer.concat([Buffer.from("after:"), Buffer.from([0xFF])]).toString("base64url")],
  ])("rejects malformed list cursors (%s)", async (_, cursor) => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)
    const driver = createDriver({ base, driver: "fs" })
    await driver.put("notes/one.txt", "one")

    await expect(driver.list({ cursor })).rejects.toMatchObject({ code: "BLOB_INVALID_CURSOR" })
    await expect(driver.list({ cursor, folded: true })).rejects.toMatchObject({ code: "BLOB_INVALID_CURSOR" })
  })

  it.each([false, true])("rejects malformed cursors before traversing a missing base (folded: %s)", async (folded) => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)
    const driver = createDriver({ base: join(base, "missing"), driver: "fs" })

    await expect(driver.list({ cursor: "MB", folded })).rejects.toMatchObject({ code: "BLOB_INVALID_CURSOR" })
    await expect(driver.list({ cursor: "", folded })).rejects.toMatchObject({ code: "BLOB_INVALID_CURSOR" })
    await expect(driver.list({ folded })).resolves.toEqual({ cursor: null, folders: [], items: [] })
  })

  it("returns a cursor for folded listings that stop before the end", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)

    const driver = createDriver({ base, driver: "fs" })
    await driver.put("a/root.txt", "root")
    await driver.put("a/nested/one.txt", "one")
    await driver.put("a/nested/two.txt", "two")
    await driver.put("a/z-last.txt", "last")

    const firstPage = await driver.list({ folded: true, limit: 1, prefix: "a/" })

    expect(firstPage).toMatchObject({
      items: [{ pathname: "a/root.txt" }],
      folders: ["a/nested/"],
      })
    expect(firstPage.cursor).toBeDefined()

    const secondPage = await driver.list({
      cursor: firstPage.cursor,
      folded: true,
      limit: 1,
      prefix: "a/",
    })

    expect(secondPage).toMatchObject({
      items: [{ pathname: "a/z-last.txt" }],
      folders: [],
      })

    await expect(driver.list({
      cursor: firstPage.cursor,
      folded: true,
      limit: 0,
      prefix: "a/",
    })).resolves.toMatchObject({
      items: [],
      folders: [],
      })
    const resumedEmptyPage = await driver.list({
      cursor: firstPage.cursor,
      folded: true,
      limit: 0,
      prefix: "a/",
    })
    expect(resumedEmptyPage.cursor).toBe(firstPage.cursor)
  })

  it("returns no blobs for a zero folded-list limit", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)

    const driver = createDriver({ base, driver: "fs" })
    await driver.put("root.txt", "root")
    await driver.put("nested/file.txt", "nested")

    await expect(driver.list({ folded: true, limit: 0 })).resolves.toMatchObject({
      items: [],
      folders: ["nested/"],
      })
    const emptyPage = await driver.list({ folded: true, limit: 0 })
    expect(emptyPage.cursor).toBeDefined()
  })

  it("rejects paths reserved for internal metadata", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)
    const driver = createDriver({ base, driver: "fs" })

    await expect(driver.put(".vitehub/blob-meta/poison.json", "{}"))
      .rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.put("nested/../.vitehub/blob-meta/poison.json", "{}"))
      .rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.put(".VITEHUB/blob-meta/poison.json", "{}"))
      .rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
  })

  it("rejects symlink traversal for blob operations", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    const outside = await mkdtemp(join(tmpdir(), "vitehub-blob-outside-"))
    tempDirs.push(base, outside)
    await writeFile(join(outside, "secret.txt"), "secret")
    await symlink(outside, join(base, "link"))

    const driver = createDriver({ base, driver: "fs" })

    await expect(driver.get("link/secret.txt")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.getStream!("link/secret.txt")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.head("link/secret.txt")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.put("link/created.txt", "attacker")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.delete("link/secret.txt")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })

    await expect(readFile(join(outside, "secret.txt"), "utf8")).resolves.toBe("secret")
    await expect(readFile(join(outside, "created.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects hard-linked blob targets", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    const outside = await mkdtemp(join(tmpdir(), "vitehub-blob-outside-"))
    tempDirs.push(base, outside)
    await writeFile(join(outside, "shared.txt"), "outside")
    await mkdir(join(base, "uploads"))
    await link(join(outside, "shared.txt"), join(base, "uploads", "shared.txt"))

    const driver = createDriver({ base, driver: "fs" })
    await expect(driver.getStream!("uploads/shared.txt")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.put("uploads/shared.txt", "attacker")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(readFile(join(outside, "shared.txt"), "utf8")).resolves.toBe("outside")
  })

  it("streams nested paths with exact bytes, ranges, and etag checks", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    tempDirs.push(base)
    const driver = createDriver({ base, driver: "fs" })
    const key = "screenshots/example.com/uuid.jpg"
    const written = await driver.put(key, "0123456789", { contentType: "image/jpeg" })

    const full = await driver.getStream!(key)
    expect(full).toBeTruthy()
    expect(full && full.object).toMatchObject({ contentType: "image/jpeg", etag: written.etag, pathname: key, size: 10 })
    expect(full && await new Response(full.body).text()).toBe("0123456789")

    const partial = await driver.getStream!(key, { range: { length: 3, offset: 4 } })
    expect(partial && await new Response(partial.body).text()).toBe("456")

    await expect(driver.getStream!(key, { etag: '"mismatch"' })).resolves.toBe(false)
    await expect(driver.getStream!("screenshots/example.com/missing.jpg")).resolves.toBeNull()
  })

  it("rejects symlinked internal state paths", async () => {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-fs-"))
    const outside = await mkdtemp(join(tmpdir(), "vitehub-blob-outside-"))
    tempDirs.push(base, outside)
    await symlink(outside, join(base, ".vitehub"))

    const driver = createDriver({ base, driver: "fs" })

    await expect(driver.put("safe.txt", "safe")).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(driver.createMultipartUpload!("video.mp4", {})).rejects.toMatchObject({ code: "BLOB_FS_PATH_UNSAFE" })
    await expect(readFile(join(outside, "blob-meta", "safe.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })
})
