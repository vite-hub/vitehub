import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { decodeFile } from "../src/core/path.ts"
import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { createWorkspace } from "../src/core/workspace.ts"

const roots: string[] = []

afterEach(async () => {
  resetWorkspaceRegistry()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

describe.each(["memory", "local"] as const)("%s Store binary reads", (driver) => {
  it("returns bytes for a file written as text", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-binary-read-"))
    roots.push(root)
    const workspace = createWorkspace(registerWorkspace("binary-read", defineWorkspace({
      store: driver === "local" ? { driver, root, locks: "process" } : { driver },
    })))
    await workspace.writeFile("hello.txt", "héllo")

    const bytes = await workspace.readFile("hello.txt", { encoding: "binary" })

    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(bytes.byteLength).toBe(6)
    await expect(crypto.subtle.digest("SHA-256", bytes)).resolves.toBeInstanceOf(ArrayBuffer)
    await expect(workspace.readFile("hello.txt")).resolves.toBe("héllo")
  })
})

describe("decodeFile", () => {
  it("encodes text content for binary reads", () => {
    expect(decodeFile("héllo", { encoding: "binary" })).toEqual(new TextEncoder().encode("héllo"))
  })
})
