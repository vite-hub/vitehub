import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"
import { createWritableWorkspaceFs } from "@vite-hub/shell/workspace"

import { decodeFile } from "../src/core/path.ts"
import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { createWorkspaceSourceResolutionFacade } from "../src/sources/resolution.ts"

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

describe("Workspace transfers", () => {
  it.each([
    ["copyPath", false],
    ["movePath", false],
    ["copyPath", true],
    ["movePath", true],
  ] as const)("%s preserves validated text and a rejected replacement (resolved: %s)", async (operation, resolved) => {
    const definition = registerWorkspace("binary-read", defineWorkspace({
      store: { driver: "memory" },
      rules: { "**": { validate(input) {
        if (input.operation !== "writeFile") return true
        return typeof input.content === "string" && (input.content !== "reject" || input.path.startsWith("rejected-source"))
      } } },
    }))
    const workspace = useWorkspaceFacade("binary-read", { mode: "write" })
    const { fs } = resolved
      ? (await createWorkspaceSourceResolutionFacade(workspace, definition, {
          invocation: { context: { entries: () => new Map<string, unknown>().entries(), get: () => undefined, has: () => false, toJSON: () => ({}) } },
          overlay: true,
        })).workspace as typeof workspace
      : workspace
    await fs.writeFile("source.json", "\uFEFF{}")
    await fs.writeFile("existing.json", "[]")
    await fs[operation]("source.json", "existing.json", { overwrite: true })
    await expect(fs.readFile("existing.json")).resolves.toBe("\uFEFF{}")

    await fs.writeFile("rejected-source/good.json", "{}")
    await fs.writeFile("rejected-source/bad.json", "reject")
    await expect(fs[operation]("rejected-source/bad.json", "existing.json", { overwrite: true })).rejects.toThrow("validator rejected")
    await expect(fs.readFile("existing.json")).resolves.toBe("\uFEFF{}")
    await fs.writeFile("existing/old.json", "[]")
    await expect(fs[operation]("rejected-source", "existing", { overwrite: true })).rejects.toThrow("validator rejected")
    await expect(fs.readFile("existing/old.json")).resolves.toBe("[]")
    await expect(fs.exists("existing/good.json")).resolves.toBe(false)
    await expect(fs.readFile("rejected-source/bad.json")).resolves.toBe("reject")

    await fs.rm("rejected-source/bad.json")
    await fs[operation]("rejected-source", "existing", { overwrite: true })
    await expect(fs.readFile("existing/good.json")).resolves.toBe("{}")
    await expect(fs.exists("existing/old.json")).resolves.toBe(false)
  })

  it("preserves text and bytes in Shell copies and basic Sessions", async () => {
    registerWorkspace("binary-read", defineWorkspace({
      store: { driver: "memory" },
      rules: { "**/*.txt": { validate: input => input.operation !== "writeFile" || typeof input.content === "string" } },
    }))
    const workspace = useWorkspaceFacade("binary-read", { mode: "write" })
    const text = "\uFEFFhéllo"
    const bytes = new Uint8Array([0xff, 0x80, 0])
    await workspace.fs.writeFile("src/text.txt", text)
    await workspace.fs.writeFile("src/bytes.bin", bytes)

    const shell = createWritableWorkspaceFs(workspace.fs)
    await shell.cp("/workspace/src", "/workspace/copy", { recursive: true })
    await shell.mv("/workspace/copy/text.txt", "/workspace/copy/moved.txt")
    await expect(workspace.fs.readFile("copy/moved.txt")).resolves.toBe(text)
    await expect(workspace.fs.readFile("copy/bytes.bin", { encoding: "binary" })).resolves.toEqual(bytes)

    const session = await workspace.startSession()
    try {
      await expect(session.readFile("src/text.txt")).resolves.toBe(text)
      await expect(session.readFile("src/bytes.bin", { encoding: "binary" })).resolves.toEqual(bytes)
    }
    finally {
      await session.close()
    }
  })
})
