import { describe, expect, it } from "vitest"

import { createWorkspaceHandle } from "../src/core/handle.ts"
import type { WorkspaceRevisionView } from "../src/core/types.ts"
import type { ReadonlyWorkspaceFacade } from "../src/core/use.ts"

function facade(view: WorkspaceRevisionView | Error): ReadonlyWorkspaceFacade {
  const history = {
    head: async () => null,
    list: async () => ({ items: [], cursor: null }),
    refs: async () => [],
    open: async () => {
      if (view instanceof Error) throw view
      return view
    },
    usage: async () => ({ bytes: 0, objects: 0 }),
    diff: async () => ({ entries: [] }),
  }
  return { fs: {}, history, tools: {} } as unknown as ReadonlyWorkspaceFacade
}

describe("history.open() of useWorkspace()", () => {
  const revision = { id: "r1", createdAt: new Date("2026-12-08T00:00:00.000Z"), parentId: null }
  const view: WorkspaceRevisionView = {
    revision: revision as WorkspaceRevisionView["revision"],
    list: async () => [{ path: "a.txt", type: "file" }] as Awaited<ReturnType<WorkspaceRevisionView["list"]>>,
    stat: async () => { throw new Error("[vitehub] Workspace path does not exist: missing.txt") },
    readFile: (async (path: string) => {
      if (path === "a.txt") return "text"
      throw new Error("[vitehub] Workspace path does not exist: missing.txt")
    }) as WorkspaceRevisionView["readFile"],
  }

  it("returns a view whose methods return [error, data]", async () => {
    const handle = createWorkspaceHandle(facade(view))
    const [openError, opened] = await handle.history.open("r1")
    expect(openError).toBeUndefined()
    expect(opened!.revision).toBe(revision)
    expect(await opened!.readFile("a.txt")).toEqual([undefined, "text"])
    expect(await opened!.list()).toEqual([undefined, [{ path: "a.txt", type: "file" }]])
    const [readError, data] = await opened!.readFile("missing.txt")
    expect(data).toBeUndefined()
    expect(readError?.code).toMatch(/^WORKSPACE_/)
    const [statError] = await opened!.stat("missing.txt")
    expect(statError?.code).toMatch(/^WORKSPACE_/)
  })

  it("returns an error when the revision does not open", async () => {
    const handle = createWorkspaceHandle(facade(new Error("store is down")))
    const [error, opened] = await handle.history.open("r1")
    expect(opened).toBeUndefined()
    expect(error?.code).toBe("WORKSPACE_FAILED")
  })
})
