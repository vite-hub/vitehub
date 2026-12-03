import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { exportNames, scanModuleText } from "../src/build/scan-module.ts"
import { deriveFromSource, listSourceTreeFiles, readSourceText } from "../src/source-files.ts"

const dirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "vitehub-source-files-"))
  dirs.push(dir)
  return dir
}

const isTs = (name: string) => name.endsWith(".ts")

describe("source files", () => {
  it("lists added and removed files on the next walk", async () => {
    const root = await createTempDir()
    await mkdir(join(root, "jobs"), { recursive: true })
    await writeFile(join(root, "jobs/a.ts"), "export default 1\n")
    expect(listSourceTreeFiles(root, isTs)).toEqual([join(root, "jobs/a.ts")])

    await writeFile(join(root, "jobs/b.ts"), "export default 2\n")
    expect(listSourceTreeFiles(root, isTs)).toEqual([join(root, "jobs/a.ts"), join(root, "jobs/b.ts")])

    await unlink(join(root, "jobs/a.ts"))
    expect(listSourceTreeFiles(root, isTs)).toEqual([join(root, "jobs/b.ts")])
  })

  it("skips build output, hidden folders, and nested Git repositories", async () => {
    const root = await createTempDir()
    for (const folder of ["node_modules/pkg", "dist", ".vitehub", ".cache", "vendor/.git"]) await mkdir(join(root, folder), { recursive: true })
    for (const file of ["node_modules/pkg/a.ts", "dist/a.ts", ".vitehub/a.ts", ".cache/a.ts", "vendor/a.ts", "keep.ts", ".hidden.ts"]) await writeFile(join(root, file), "")

    expect(listSourceTreeFiles(root, isTs)).toEqual([join(root, "keep.ts")])
    expect(listSourceTreeFiles(root, isTs, { includeHidden: true })).toEqual([join(root, ".hidden.ts"), join(root, "keep.ts")])
  })

  it("walks a cached nested repository after its Git marker is removed", async () => {
    const root = await createTempDir()
    const marker = join(root, "vendor/.git")
    const file = join(root, "vendor/a.ts")
    await mkdir(marker, { recursive: true })
    await writeFile(file, "")
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_000)

    expect(listSourceTreeFiles(root, isTs)).toEqual([])
    await rm(marker, { recursive: true })
    expect(listSourceTreeFiles(root, isTs)).toEqual([file])
  })

  it("reads the new text after a file changes", async () => {
    const root = await createTempDir()
    const file = join(root, "a.ts")
    await writeFile(file, "export const a = 1\n")
    expect(readSourceText(file)).toBe("export const a = 1\n")

    await writeFile(file, "export const b = 2\n")
    expect(readSourceText(file)).toBe("export const b = 2\n")
    expect(exportNames(readSourceText(file), file)).toEqual(["b"])
  })

  it("derives a value once for each source text", () => {
    let computed = 0
    const compute = () => ++computed
    expect(deriveFromSource("test-count", "/virtual/a.ts", "one", compute)).toBe(1)
    expect(deriveFromSource("test-count", "/virtual/a.ts", "one", compute)).toBe(1)
    expect(deriveFromSource("test-count", "/virtual/a.ts", "two", compute)).toBe(2)
    expect(deriveFromSource("test-other", "/virtual/a.ts", "two", compute)).toBe(3)
  })

  it("keeps the last two texts of a file", () => {
    let computed = 0
    const compute = () => ++computed
    expect(deriveFromSource("test-pair", "/virtual/a.ts", "source", compute)).toBe(1)
    expect(deriveFromSource("test-pair", "/virtual/a.ts", "code", compute)).toBe(2)
    expect(deriveFromSource("test-pair", "/virtual/a.ts", "source", compute)).toBe(1)
    expect(deriveFromSource("test-pair", "/virtual/a.ts", "code", compute)).toBe(2)
    expect(deriveFromSource("test-pair", "/virtual/a.ts", "third", compute)).toBe(3)
    expect(deriveFromSource("test-pair", "/virtual/a.ts", "source", compute)).toBe(4)
  })

  it("shares one syntax tree for the same text and gives callers their own export list", () => {
    const source = "export const a = 1\nexport default a\n"
    expect(scanModuleText(source, "/virtual/b.ts")).toBe(scanModuleText(source, "/virtual/b.ts"))
    const names = exportNames(source, "/virtual/b.ts")
    names.push("changed")
    expect(exportNames(source, "/virtual/b.ts")).toEqual(["a", "default"])
  })
})
