import { afterEach, describe, expect, it } from "vitest"
import { runInNewContext } from "node:vm"

import { defineWorkspace } from "../src/index.ts"
import { useWorkspace, useWorkspaceFacade } from "../src/core/use-tools.ts"
import { resetWorkspaceRegistry } from "../src/core/registry.ts"
import { registerWorkspace } from "../src/test.ts"

afterEach(() => {
  resetWorkspaceRegistry()
})

describe("workspace file responses", () => {
  it("serves files from public handles and callbacks", async () => {
    registerWorkspace("file-response", defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspace("file-response", { mode: "write" })
    expect((await workspace.fs.writeFile("guide.txt", "Guide"))[0]).toBeUndefined()

    const { defineWorkspaceFileHandler, readWorkspaceFileResponse } = await import("../src/server.ts")
    const response = await readWorkspaceFileResponse({ path: "guide.txt", workspace })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("Guide")
    const handler = defineWorkspaceFileHandler({ base: "/files", workspace: async () => useWorkspace("file-response") })
    expect(await (await handler.fetch(new Request("http://app.test/files/guide.txt"))).text()).toBe("Guide")
    expect((await handler.fetch(new Request("http://app.test/files/missing.txt"))).status).toBe(404)
  })

  it("returns not found for a directory path", async () => {
    registerWorkspace("directory-response", defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspaceFacade("directory-response", { mode: "write" })
    await workspace.fs.mkdir("docs")

    const { readWorkspaceFileResponse } = await import("../src/server.ts")
    const response = await readWorkspaceFileResponse({
      path: "docs",
      workspace: "directory-response",
    })
    expect(response.status).toBe(404)
  })

  it("maps a cross-realm missing-file error to not found", async () => {
    const missing = runInNewContext("new Error('Workspace file does not exist: docs/missing.txt')") as Error
    const workspace = {
      fs: {
        readFile: async () => { throw missing },
        stat: async () => ({ path: "docs/missing.txt", type: "file" as const }),
      },
    }

    const { readWorkspaceFileResponse } = await import("../src/server.ts")
    const response = await readWorkspaceFileResponse({
      path: "docs/missing.txt",
      workspace: workspace as never,
    })
    expect(response.status).toBe(404)
  })
})
