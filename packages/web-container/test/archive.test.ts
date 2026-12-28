import { packTar } from "modern-tar"
import type { TarEntry } from "modern-tar"
import { describe, expect, it } from "vitest"

import { toFileSystemTree, unpackArchive } from "../src/index.ts"

const text = (value: string) => new TextEncoder().encode(value)

async function gzip(bytes: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer())
}

const entries: TarEntry[] = [
  { header: { name: "./", type: "directory", size: 0 } },
  { header: { name: "./server/index.mjs", size: 2, type: "file" }, body: "ok" },
  { header: { name: "node_modules/pkg/bin.js", size: 3, type: "file" }, body: text("bin") },
  { header: { name: "node_modules/.bin/pkg", type: "symlink", size: 0, linkname: "../pkg/bin.js" } },
  { header: { name: "server/copy.mjs", type: "link", size: 0, linkname: "server/index.mjs" } },
]

function archive(...extra: TarEntry[]) {
  return packTar([...entries, ...extra])
}

describe("unpackArchive", () => {
  it("reads a plain tar, keeps symlinks, and leaves directories out", async () => {
    const files = await unpackArchive(await archive())
    expect(Object.keys(files).sort()).toEqual(["node_modules/.bin/pkg", "node_modules/pkg/bin.js", "server/copy.mjs", "server/index.mjs"])
    expect(files["node_modules/.bin/pkg"]).toEqual({ symlink: "../pkg/bin.js" })
    expect(files["server/index.mjs"]).toEqual(text("ok"))
    expect(files["server/copy.mjs"]).toEqual(text("ok"))
  })

  it("reads only the selected bytes and keeps the files when the caller reuses the buffer", async () => {
    const tar = await archive()
    const buffer = new Uint8Array(tar.length + 2)
    buffer.set(tar, 1)
    const files = await unpackArchive(buffer.subarray(1, -1))
    buffer.fill(0)
    expect(files["server/index.mjs"]).toEqual(text("ok"))
    expect(files["server/copy.mjs"]).toEqual(text("ok"))
  })

  it("reads a tar.gz from a Response, an ArrayBuffer, and a Uint8Array", async () => {
    const zipped = await gzip(await archive())
    const expected = Object.keys(await unpackArchive(await archive())).sort()
    for (const input of [new Response(zipped), zipped.buffer, zipped]) expect(Object.keys(await unpackArchive(input)).sort()).toEqual(expected)
  })

  it("becomes a tree that mounts the link as a symlink", async () => {
    const tree = toFileSystemTree(await unpackArchive(await archive()))
    expect(tree.node_modules).toMatchObject({ directory: { ".bin": { directory: { pkg: { file: { symlink: "../pkg/bin.js" } } } } } })
  })

  it.each([
    ["a directory outside the root", { header: { name: "../outside/", size: 0, type: "directory" } }],
    ["an absolute path", { header: { name: "/etc/passwd", size: 1, type: "file" }, body: "x" }],
    ["a path with ..", { header: { name: "a/../../x", size: 1, type: "file" }, body: "x" }],
    ["an absolute link", { header: { name: "link", type: "symlink", size: 0, linkname: "/etc" } }],
    ["a link out of the root", { header: { name: "a/link", type: "symlink", size: 0, linkname: "../../etc" } }],
    ["a hard link to a missing file", { header: { name: "hard", type: "link", size: 0, linkname: "../outside" } }],
  ] as [string, TarEntry][])("refuses %s", async (_name, entry) => {
    await expect(unpackArchive(await archive(entry))).rejects.toMatchObject({ code: "WEB_CONTAINER_FILE_PATH_INVALID" })
  })

  it("names the status of a failed download", async () => {
    await expect(unpackArchive(new Response("Not found", { status: 404 }))).rejects.toMatchObject({ code: "WEB_CONTAINER_ARCHIVE_FAILED" })
  })

  it("checks parent steps after resolving aliases declared later", async () => {
    const bytes = await archive(
      { header: { name: "entry", type: "symlink", size: 0, linkname: "alias/../outside" } },
      { header: { name: "alias", type: "symlink", size: 0, linkname: "." } },
    )
    await expect(unpackArchive(bytes)).rejects.toMatchObject({ code: "WEB_CONTAINER_FILE_PATH_INVALID" })
  })

  it("keeps a file named __proto__ as an own entry", async () => {
    const files = await unpackArchive(await archive({ header: { name: "__proto__", type: "file", size: 2 }, body: "ok" }))
    expect(Object.hasOwn(files, "__proto__")).toBe(true)
  })

  it("refuses data that is not a tar archive", async () => {
    await expect(unpackArchive(text("not a tar archive".repeat(100)))).rejects.toThrow()
  })
})
