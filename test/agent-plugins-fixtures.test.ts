import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs"
import { join } from "node:path"

import { expect, it } from "vitest"

const fixtures = join(import.meta.dirname, "fixtures/agent-plugins")
const ownFiles = new Set(["README.md", ".gitattributes"])
const windows = process.platform === "win32"

function sha256(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex")
}

function manifest(): Map<string, { digest: string, mode: string }> {
  const block = /## SHA-256 manifest[\s\S]*?```text\n([\s\S]*?)\n```/.exec(readFileSync(join(fixtures, "README.md"), "utf8"))?.[1] ?? ""
  return new Map(block.split("\n").map((line) => {
    const [, digest = "", mode = "", path = ""] = /^([0-9a-f]{64}) {2}(\d{6}) {2}(.+)$/.exec(line) ?? []
    return [path, { digest, mode }]
  }))
}

function vendoredPaths(directory = ""): string[] {
  return readdirSync(join(fixtures, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = directory ? `${directory}/${entry.name}` : entry.name
    if (entry.isDirectory()) return vendoredPaths(path)
    return ownFiles.has(path) ? [] : [path]
  })
}

function entryOnDisk(path: string): { digest: string, mode: string } {
  const absolute = join(fixtures, path)
  const stats = lstatSync(absolute)
  if (stats.isSymbolicLink()) return { digest: sha256(readlinkSync(absolute)), mode: "120000" }
  return { digest: sha256(readFileSync(absolute)), mode: stats.mode & 0o111 ? "100755" : "100644" }
}

it("lists every vendored Agent Plugins file in the manifest", () => {
  expect(vendoredPaths().sort()).toEqual([...manifest().keys()].sort())
})

it("keeps every vendored Agent Plugins file identical to its upstream copy", () => {
  const changed = [...manifest()].flatMap(([path, expected]) => {
    const actual = entryOnDisk(path)
    const sameMode = windows || actual.mode === expected.mode
    return actual.digest === expected.digest && sameMode ? [] : [{ path, expected, actual }]
  })
  expect(changed).toEqual([])
})
