import { afterEach, describe, expect, it } from "vitest"

import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspace, resetWorkspaceRegistry, setWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspace } from "../src/core/use-tools.ts"
import { normalizeWorkspaceOptions } from "../src/config.ts"
import { getWorkspaceRuntimeConfig, setWorkspaceRuntimeConfig } from "../src/runtime/config.ts"
import { createWorkspaceStoreFromProvider } from "../src/storage/provider.ts"
import { readBlobDatabaseSources } from "../src/storage/blob-database-sources.ts"

afterEach(() => resetWorkspaceRegistry())

describe("useWorkspace() results", () => {
  it("loads Store capabilities from a lazy registry before any file operation", async () => {
    let loads = 0
    setWorkspaceRegistry({
      results: async () => {
        loads++
        return { default: defineWorkspace({ store: { driver: "memory" } }) }
      },
    })
    const workspace = useWorkspace("results", { mode: "write" })
    expect(loads).toBe(0)
    expect(await workspace.loadCapabilities()).toEqual([undefined, expect.objectContaining({ persistent: false })])
    expect(workspace.capabilities.retainedHistory).toBe(false)
    expect(loads).toBe(1)
  })

  it("selects the host Store on first use, not at handle construction", async () => {
    const previous = getWorkspaceRuntimeConfig()
    try {
      setWorkspaceRuntimeConfig(false)
      registerWorkspace("results", defineWorkspace({}))
      const workspace = useWorkspace("results", { mode: "write" })
      setWorkspaceRuntimeConfig(normalizeWorkspaceOptions({ store: { driver: "memory" } }))
      expect(await workspace.fs.exists("unwritten.txt")).toEqual([undefined, false])
      expect(workspace.capabilities.persistent).toBe(false)
    }
    finally {
      setWorkspaceRuntimeConfig(previous)
    }
  })

  it("uses the Blob + Database Store for the database driver", () => {
    const store = createWorkspaceStoreFromProvider({ name: "results", store: { driver: "database", database: "history" } })
    expect(store.capabilities).toMatchObject({ persistent: true, retainedHistory: true })
    expect(readBlobDatabaseSources(store)).toEqual({ blob: "default", database: "history" })
  })

  it("keeps renamed write tools disabled when old options opt out", () => {
    registerWorkspace("results", defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspace("results", { mode: "write" })

    const tools = workspace.tools.write({ writeFile: true, copyPath: false, movePath: false })
    expect(tools).toHaveProperty("writeFile")
    expect(tools).not.toHaveProperty("copyFile")
    expect(tools).not.toHaveProperty("rename")
    expect(workspace.tools.write()).toHaveProperty("copyFile")
    expect(workspace.tools.write()).toHaveProperty("rename")
  })

  it("returns [error, data] from every async method instead of throwing", async () => {
    registerWorkspace("results", defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspace("results", { mode: "write" })

    expect(await workspace.fs.writeFile("notes/a.md", "a")).toEqual([undefined, expect.any(String)])
    expect(await workspace.fs.readFile("notes/a.md")).toEqual([undefined, "a"])
    expect(await workspace.fs.list("notes")).toEqual([undefined, [expect.objectContaining({ path: "notes/a.md" })]])

    const [missing, content] = await workspace.fs.readFile("notes/missing.md")
    expect(content).toBeUndefined()
    expect(missing).toMatchObject({ code: "WORKSPACE_NOT_FOUND", name: "WORKSPACE_NOT_FOUND" })

    const [invalid] = await workspace.fs.readFile("../outside.md")
    expect(invalid).toMatchObject({ code: "WORKSPACE_PATH_INVALID", fix: expect.any(String) })

    const [snapshotError, snapshot] = await workspace.snapshot({ name: "first" })
    expect(snapshotError).toBeUndefined()
    expect(snapshot?.id).toEqual(expect.any(String))

    const [diffError, diff] = await workspace.diff()
    expect(diffError).toBeUndefined()
    expect(diff?.entries).toEqual([])

    const readonly = useWorkspace("results")
    expect(await readonly.fs.exists("notes/a.md")).toEqual([undefined, true])
  })
})
