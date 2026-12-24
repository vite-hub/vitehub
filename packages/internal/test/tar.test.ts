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

it("normalizes dot segments before stripping the shared archive wrapper", () => {
  const files = ["./package/plugin.json", "./package/skills/a/SKILL.md"].map(path => ({ path, bytes: new Uint8Array(), mode: 0o644 }))
  expect(unwrapTarFiles(files).map(file => file.path)).toEqual(["plugin.json", "skills/a/SKILL.md"])
})
