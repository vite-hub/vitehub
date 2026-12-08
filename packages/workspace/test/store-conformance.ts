import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { capabilityCases } from "../../internal/test-utils/conformance.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspace } from "../src/core/use-tools.ts"

import type { WorkspaceCapabilities, WorkspaceStore } from "../src/core/types.ts"

export interface StoreConformanceOptions {
  title: string
  capabilities: WorkspaceCapabilities
  create: () => Promise<WorkspaceStore> | WorkspaceStore
  skip?: boolean
}

export function defineStoreConformance({ capabilities, create, skip = false, title }: StoreConformanceOptions): void {
  describe.skipIf(skip)(title, () => {
    let workspace: ReturnType<typeof open>

    function open(store: WorkspaceStore) {
      registerWorkspace("conformance", { store })
      return useWorkspace("conformance", { mode: "write" })
    }

    beforeEach(async () => {
      workspace = open(await create())
    })

    afterEach(() => {
      resetWorkspaceRegistry()
    })

    it("returns the capabilities that the Store declares", async () => {
      const [error, actual] = await workspace.capabilities()
      expect(error).toBeUndefined()
      expect(actual).toEqual(capabilities)
    })

    for (const { name, run } of capabilityCases({
      primitive: "WORKSPACE",
      capabilities,
      facts: ["persistent", "conditionalWrites", "gitAuthor"],
      operations: {
        retainedHistory: async () => await workspace.history.head(),
        deleteRef: async () => await workspace.history.deleteRef({ ref: "draft" }),
        revisionStats: async () => await workspace.history.usage(),
      },
    })) it(`capabilities ${name}`, run)

    it("writes, reads, appends and stats a file", async () => {
      expect(await workspace.fs.writeFile("notes/a.md", "a")).toEqual([undefined, expect.any(String)])
      expect(await workspace.fs.appendFile("notes/a.md", "b")).toEqual([undefined, undefined])
      expect(await workspace.fs.readFile("notes/a.md")).toEqual([undefined, "ab"])
      expect(await workspace.fs.exists("notes/a.md")).toEqual([undefined, true])
      expect(await workspace.fs.stat("notes/a.md")).toEqual([undefined, expect.objectContaining({ type: "file", size: 2 })])
      expect(await workspace.fs.list("notes")).toEqual([undefined, [expect.objectContaining({ path: "notes/a.md" })]])
    })

    it("makes and removes paths", async () => {
      await workspace.fs.mkdir("docs/guides", { recursive: true })
      await workspace.fs.writeFile("docs/guides/a.md", "a")
      expect(await workspace.fs.rm("docs", { recursive: true })).toEqual([undefined, undefined])
      expect(await workspace.fs.exists("docs/guides/a.md")).toEqual([undefined, false])
    })

    it("has the node:fs names rename and copyFile, and not the old names", async () => {
      expect(typeof workspace.fs.rename).toBe("function")
      expect(typeof workspace.fs.copyFile).toBe("function")
      expect(Reflect.has(workspace.fs, "movePath")).toBe(false)
      expect(Reflect.has(workspace.fs, "copyPath")).toBe(false)
    })

    it("rename moves a file and keeps nothing at the source", async () => {
      await workspace.fs.writeFile("from/a.md", "a")
      expect(await workspace.fs.rename("from/a.md", "to/a.md")).toEqual([undefined, undefined])
      expect(await workspace.fs.readFile("to/a.md")).toEqual([undefined, "a"])
      expect(await workspace.fs.exists("from/a.md")).toEqual([undefined, false])
    })

    it("rename refuses an existing destination unless overwrite is set", async () => {
      await workspace.fs.writeFile("a.md", "new")
      await workspace.fs.writeFile("b.md", "old")
      const [error] = await workspace.fs.rename("a.md", "b.md")
      expect(error).toMatchObject({ code: expect.stringMatching(/^WORKSPACE_/) })
      expect(await workspace.fs.readFile("b.md")).toEqual([undefined, "old"])
      expect(await workspace.fs.rename("a.md", "b.md", { overwrite: true })).toEqual([undefined, undefined])
      expect(await workspace.fs.readFile("b.md")).toEqual([undefined, "new"])
      expect(await workspace.fs.exists("a.md")).toEqual([undefined, false])
    })

    it("copyFile keeps the source", async () => {
      await workspace.fs.writeFile("a.md", "a")
      expect(await workspace.fs.copyFile("a.md", "copy/a.md")).toEqual([undefined, undefined])
      expect(await workspace.fs.readFile("copy/a.md")).toEqual([undefined, "a"])
      expect(await workspace.fs.readFile("a.md")).toEqual([undefined, "a"])
    })

    it("copyFile refuses an existing destination unless overwrite is set", async () => {
      await workspace.fs.writeFile("a.md", "new")
      await workspace.fs.writeFile("b.md", "old")
      const [error] = await workspace.fs.copyFile("a.md", "b.md")
      expect(error).toMatchObject({ code: expect.stringMatching(/^WORKSPACE_/) })
      expect(await workspace.fs.readFile("b.md")).toEqual([undefined, "old"])
      expect(await workspace.fs.copyFile("a.md", "b.md", { overwrite: true })).toEqual([undefined, undefined])
      expect(await workspace.fs.readFile("b.md")).toEqual([undefined, "new"])
    })
  })
}
