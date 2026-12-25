import { describe, expect, it } from "vitest"

import { checkSkillFrontmatter, skillFrontmatterBlock } from "../src/agent-plugins/index.ts"
import { isSafeRelativePath, unwrapTarFiles, readTarGzip, tar, tarEntry } from "../src/tar.ts"

const encoder = new TextEncoder()

async function gzip(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Response(bytes).body!.pipeThrough(new CompressionStream("gzip"))).arrayBuffer())
}

async function archiveWithHeaderField(offset: number, value: string): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = tar([tarEntry("plugin.json", encoder.encode("{}"))!])
  bytes.fill(0, offset, offset + (offset === 124 ? 12 : 8))
  bytes.set(encoder.encode(value), offset)
  return await gzip(bytes)
}

describe("readTarGzip", () => {
  it.each(["-1", "NaN", "1e3", "77777777777", " 9"])("rejects the entry size %j instead of looping or truncating", async (size) => {
    await expect(readTarGzip(await archiveWithHeaderField(124, size))).rejects.toMatchObject({ code: "INTERNAL_TAR_INVALID" })
  })

  it("rejects an archive that decompresses past the limit", async () => {
    const archive = await gzip(tar([tarEntry("big", new Uint8Array(4096))!]))

    await expect(readTarGzip(archive, { maxBytes: 2048 })).rejects.toMatchObject({ code: "INTERNAL_TAR_INVALID" })
    await expect(readTarGzip(archive)).resolves.toHaveLength(1)
  })

  it("rejects bytes that are not gzip", async () => {
    await expect(readTarGzip(new Uint8Array([1, 2, 3]))).rejects.toMatchObject({ code: "INTERNAL_TAR_INVALID" })
  })

  it.each([["4755", 0o755], ["0000", 0o644], ["7777", 0o755], ["0644", 0o644], ["x", 0o644]])("normalizes the mode %s", async (mode, expected) => {
    const [file] = await readTarGzip(await archiveWithHeaderField(100, mode))

    expect(file).toMatchObject({ mode: expected, path: "plugin.json" })
  })
})

function archivePackagePaths(paths: string[]) {
  const entries = paths.map(path => ({ path, bytes: new Uint8Array(), mode: 0o644 as const }))
  return unwrapTarFiles(entries).map(({ path }) => isSafeRelativePath(path) ? path : undefined)
}

describe("archivePackagePaths", () => {
  it("removes `./` and one wrapper folder", () => {
    expect(archivePackagePaths(["./pkg/plugin.json", "pkg/skills/a/SKILL.md"])).toEqual(["plugin.json", "skills/a/SKILL.md"])
    expect(archivePackagePaths(["plugin.json", "hooks/check"])).toEqual(["plugin.json", "hooks/check"])
  })

  it.each([
    ["an absolute path", ["/etc/passwd"], [undefined]],
    ["a path below an absolute wrapper", ["/etc/passwd", "/etc/shadow"], [undefined, undefined]],
    ["a `..` wrapper", ["../escape/x", "../escape/.."], [undefined, undefined]],
    ["a path that leaves the wrapper", ["pkg/plugin.json", "pkg/../x"], ["plugin.json", undefined]],
    ["an empty path", ["", "plugin.json"], [undefined, "plugin.json"]],
    ["the wrapper itself", ["pkg/", "pkg/plugin.json"], [undefined, "plugin.json"]],
    ["a NUL", ["a\0b", "plugin.json"], [undefined, "plugin.json"]],
    ["a backslash", ["..\\x", "plugin.json"], [undefined, "plugin.json"]],
  ])("drops %s", (_name, paths, expected) => {
    expect(archivePackagePaths(paths)).toEqual(expected)
  })
})

describe("checkSkillFrontmatter", () => {
  it("returns the name and description of a valid Skill", () => {
    const block = skillFrontmatterBlock("﻿---\nname: release\ndescription: Ship.\n---\n")

    expect(block).toBe("name: release\ndescription: Ship.")
    expect(checkSkillFrontmatter({ description: "Ship.", name: "release" }, "release")).toEqual({ description: "Ship.", name: "release" })
  })

  it.each([
    ["no mapping", [], undefined],
    ["a name with capitals", { description: "d", name: "Release" }, undefined],
    ["a name of another folder", { description: "d", name: "release" }, "deploy"],
    ["a blank description", { description: " ", name: "release" }, undefined],
  ])("reports %s", (_name, frontmatter, folder) => {
    expect(checkSkillFrontmatter(frontmatter, folder)).toEqual({ problem: expect.any(String) })
  })
})
