import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ViteHubError } from "@vite-hub/runtime"
import { afterEach, describe, expect, it } from "vitest"

import { createWorkspaceTools } from "../src/ai.ts"
import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { appendWorkspaceFile } from "../src/fs-ops.ts"
import { custom } from "../src/index.ts"
import { createWorkspaceSourceResolutionFacade } from "../src/runtime.ts"

import type { Workspace, WorkspaceDefinition } from "../src/core/types.ts"
import type { WritableWorkspaceFacade } from "../src/index.ts"

const roots: string[] = []
const invocation = { context: { entries: () => new Map<string, unknown>().entries(), get: () => undefined, has: () => false, toJSON: () => ({}) } }

afterEach(async () => {
  resetWorkspaceRegistry()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function definition_(driver: "memory" | "local") {
  const root = await mkdtemp(join(tmpdir(), "vitehub-append-"))
  roots.push(root)
  return defineWorkspace({ store: driver === "local" ? { driver, root, locks: "process" } : { driver } })
}

const lines = (count: number) => Array.from({ length: count }, (_, index) => `entry ${index}\n`)

describe.each(["memory", "local"] as const)("%s Store appendFile", (driver) => {
  it("keeps every write of 20 parallel calls", async () => {
    registerWorkspace("append", await definition_(driver))
    const { fs } = useWorkspaceFacade("append", { mode: "write" })
    await fs.writeFile("log.txt", "start\n")

    await Promise.all(lines(20).map(async line => await fs.appendFile("log.txt", line)))

    const saved = (await fs.readFile("log.txt")).split("\n").filter(Boolean)
    expect(saved[0]).toBe("start")
    expect(saved.slice(1).sort()).toEqual(lines(20).map(line => line.trim()).sort())
  })

  it("keeps every write of parallel tool calls on a new file", async () => {
    const workspace = createWorkspace(registerWorkspace("append-tool", await definition_(driver)))
    const tools = createWorkspaceTools(workspace, { operations: { write: true } })

    await Promise.all(lines(3).map(async content => await tools.appendFile.execute!({ content, path: "log.txt" }, { toolCallId: "test", messages: [] } as never)))

    expect((await workspace.readFile("log.txt")).split("\n").filter(Boolean).sort()).toEqual(lines(3).map(line => line.trim()))
  })

  it("keeps every write when two Workspace objects share the Store", async () => {
    const shared = registerWorkspace("append-shared", await definition_(driver))
    const first = createWorkspace(shared)
    const second = createWorkspace(shared)
    await first.writeFile("log.txt", "")

    await Promise.all(lines(10).map(async (line, index) => await appendWorkspaceFile(index % 2 ? first : second, "log.txt", line)))

    expect((await first.readFile("log.txt")).split("\n").filter(Boolean).sort()).toEqual(lines(10).map(line => line.trim()).sort())
  })

  it("keeps every write through a Source resolution facade", async () => {
    const definition: WorkspaceDefinition = registerWorkspace("append-resolved", await definition_(driver))
    const base = useWorkspaceFacade("append-resolved", { mode: "write" })
    const resolved = (await createWorkspaceSourceResolutionFacade(base, definition, { invocation, overlay: true })).workspace as WritableWorkspaceFacade

    await Promise.all(lines(10).map(async (line, index) => await (index % 2 ? base : resolved).fs.appendFile("log.txt", line)))

    expect((await base.fs.readFile("log.txt")).split("\n").filter(Boolean).sort()).toEqual(lines(10).map(line => line.trim()).sort())
  })
})

describe("appendFile reads", () => {
  it("rejects appending to a backing file hidden after Source rematerialization", async () => {
    let keys = ["log.txt"]
    const definition = registerWorkspace("append-hidden", defineWorkspace({
      store: { driver: "memory" },
      sources: { root: custom({
        materialize: "lazy",
        mount: "",
        getKeys: async () => keys,
        getItem: async key => ({ key, content: "keep me\n" }),
      }) },
    }))
    const base = useWorkspaceFacade("append-hidden", { mode: "write" })
    await base.materializeSources({ sources: ["root"] })
    const resolved = (await createWorkspaceSourceResolutionFacade(base, definition, { invocation, overlay: true })).workspace as WritableWorkspaceFacade
    await resolved.materializeSources({ sources: ["root"] })
    keys = []
    await resolved.materializeSources({ sources: ["root"] })

    await expect(resolved.fs.exists("log.txt")).resolves.toBe(false)
    await expect(resolved.fs.appendFile("log.txt", "new\n")).rejects.toThrow("hides the backing file")
    await expect(base.fs.readFile("log.txt")).resolves.toBe("keep me\n")
  })

  it("retries when the bytes read differ from the current file, even if an earlier stat still matches", async () => {
    const workspace = createWorkspace(registerWorkspace("append-aba", await definition_("memory")))
    await workspace.writeFile("log.txt", "A")
    const readFile = workspace.readFile.bind(workspace)
    let firstRead = true
    workspace.readFile = async (path, options) => {
      if (!firstRead) return await readFile(path, options)
      firstRead = false
      await workspace.writeFile(path, "B")
      const content = await readFile(path, options)
      await workspace.writeFile(path, "A")
      return content
    }

    await appendWorkspaceFile(workspace, "log.txt", "+")

    await expect(workspace.readFile("log.txt")).resolves.toBe("A+")
  })

  it("fails, and writes nothing, when the read fails for a reason other than a missing file", async () => {
    const workspace = createWorkspace(registerWorkspace("append-read-error", await definition_("memory")))
    await workspace.writeFile("log.txt", "keep me\n")
    const failing: Workspace = {
      ...workspace,
      readFile: async () => { throw new ViteHubError("WORKSPACE_FAILED", "[vitehub] Store read failed.") },
    }

    await expect(appendWorkspaceFile(failing, "log.txt", "new\n")).rejects.toThrow("Store read failed")

    await expect(workspace.readFile("log.txt")).resolves.toBe("keep me\n")
  })
})

describe("appendFile write policy", () => {
  it("rejects recursive appends to the same file without blocking later appends", async () => {
    let nested: (() => Promise<void>) | undefined
    const definition = registerWorkspace("append-reentrant", defineWorkspace({
      store: { driver: "memory" },
      plugins: [{ id: "append", hooks: { "write:after": async () => {
        const append = nested
        nested = undefined
        await append?.()
      } } }],
    }))
    const workspace = createWorkspace(definition)
    nested = async () => await appendWorkspaceFile(workspace, "log.txt", "nested\n")

    await expect(appendWorkspaceFile(workspace, "log.txt", "first\n")).rejects.toThrow("reenter")
    await appendWorkspaceFile(workspace, "log.txt", "later\n")

    await expect(workspace.readFile("log.txt")).resolves.toBe("first\nlater\n")
  }, 1000)

  it("does not repeat a successful mutation after a write hook conflict", async () => {
    const conflict = new ViteHubError("WORKSPACE_CONFLICT", "Another file changed")
    let afterCalls = 0
    const workspace = createWorkspace(registerWorkspace("append-hook-conflict", defineWorkspace({
      store: { driver: "memory" },
      plugins: [{ id: "conflict", hooks: { "write:after": () => {
        if (++afterCalls === 1) throw conflict
      } } }],
    })))

    await expect(appendWorkspaceFile(workspace, "log.txt", "once\n")).rejects.toBe(conflict)
    await expect(workspace.readFile("log.txt")).resolves.toBe("once\n")
    expect(afterCalls).toBe(1)
  })

  it("rejects redirects before writing to an unchecked destination", async () => {
    const workspace = createWorkspace(registerWorkspace("append-redirect", defineWorkspace({
      store: { driver: "memory" },
      rules: { "draft.txt": { write: true, validate: input => ({ ...input, path: "log.txt" }) } },
    })))
    await workspace.writeFile("log.txt", "keep me\n")

    await expect(appendWorkspaceFile(workspace, "draft.txt", "new\n")).rejects.toThrow("cannot rewrite preserved path")
    await expect(workspace.readFile("log.txt")).resolves.toBe("keep me\n")
  })
})
