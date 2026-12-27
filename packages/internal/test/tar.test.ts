import { gzipSync } from "node:zlib"

import { expect, it } from "vitest"

import { readTarGzip, tar, tarEntry, unwrapTarFiles } from "../src/tar.ts"

it.each(["-1000", "invalid", "7777777"])("rejects a tar entry with size %s", async (size) => {
  const bytes = tar([tarEntry("plugin.json", new Uint8Array())!])
  bytes.set(new TextEncoder().encode(size.padEnd(12, "\0")), 124)
  await expect(readTarGzip(new Uint8Array(gzipSync(bytes)))).rejects.toMatchObject({ code: "INTERNAL_TAR_INVALID", message: expect.stringContaining("Invalid tar entry size.") })
})

it.each(["L", "x"])("reads a %s path for only the next file", async (type) => {
  const path = "skills/" + "a".repeat(120) + "/SKILL.md"
  const header = type === "L" ? path + "\0" : `${path.length + 10} path=${path}\n`
  const bytes = tar(["header", "short", "plugin.json"].map(name => tarEntry(name, new TextEncoder().encode(name === "header" ? header : ""))!))
  bytes[156] = type.charCodeAt(0)
  const files = await readTarGzip(new Uint8Array(gzipSync(bytes)))
  expect(files.map(file => file.path)).toEqual([path, "plugin.json"])
})

it.each(["L", "x"])("rejects a %s header without a following entry", async (type) => {
  const header = type === "L" ? "file\0" : "13 path=file\n"
  const bytes = tar([tarEntry("header", new TextEncoder().encode(header))!])
  bytes[156] = type.charCodeAt(0)
  for (const archive of [bytes.slice(0, 1024), bytes]) {
    await expect(readTarGzip(new Uint8Array(gzipSync(archive)))).rejects.toThrow("Invalid tar extended header.")
  }
})

it("normalizes dot segments before and after stripping the shared archive wrapper", () => {
  const files = ["./package/./plugin.json", "./package/skills/a/SKILL.md"].map(path => ({ path, bytes: new Uint8Array(), mode: 0o644 }))
  expect(unwrapTarFiles(files).map(file => file.path)).toEqual(["plugin.json", "skills/a/SKILL.md"])
})

it.each([513, 1025])("rejects a tar truncated at byte %i", async (length) => {
  const bytes = tar([tarEntry("plugin.json", new Uint8Array([1]))!, tarEntry("next", new Uint8Array())!])
  await expect(readTarGzip(new Uint8Array(gzipSync(bytes.slice(0, length))))).rejects.toThrow("Invalid tar")
})

it("keeps empty component directories inside a wrapper when requested", async () => {
  const bytes = tar(["package", "package/mcp.json", "package/plugin.json"].map(path => tarEntry(path, new Uint8Array())!))
  bytes[156] = bytes[512 + 156] = 53
  const files = await readTarGzip(new Uint8Array(gzipSync(bytes)), true)
  expect(unwrapTarFiles(files)).toContainEqual(expect.objectContaining({ directory: true, path: "mcp.json" }))
})

it("rejects a nonempty header with a missing name after the manifest", async () => {
  const bytes = tar([tarEntry("plugin.json", new TextEncoder().encode('{"name":"example"}'))!, tarEntry("next", new Uint8Array())!])
  bytes[1024] = 0
  await expect(readTarGzip(new Uint8Array(gzipSync(bytes)))).rejects.toThrow("Invalid tar entry header.")
})
