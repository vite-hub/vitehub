import { afterEach, expect, it, vi } from "vitest"

import { createWorkspaceVirtualRegistryContents } from "../src/build/discovery.ts"
import { localStoreCapabilities, memoryStoreCapabilities, pendingStoreCapabilities } from "../src/core/capabilities.ts"
import { resetWorkspaceRegistry, setWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspace } from "../src/core/use-tools.ts"

afterEach(() => {
  resetWorkspaceRegistry()
})

it("reads the Store flags that the build saw before any other call, without a load", () => {
  const load = vi.fn(async () => ({ default: { store: { driver: "memory" as const } } }))
  setWorkspaceRegistry({ notes: Object.assign(load, { store: { driver: "memory" as const } }) })

  expect(useWorkspace("notes", { mode: "write" }).capabilities).toBe(memoryStoreCapabilities)
  expect(load).not.toHaveBeenCalled()
})

it("reads the app Store flags when the Definition sets no Store", () => {
  setWorkspaceRegistry({ notes: Object.assign(async () => ({ default: {} }), { store: null }) })

  expect(useWorkspace("notes", { mode: "write" }).capabilities).toBe(localStoreCapabilities)
})

it("never throws when the build could not read the Store, and narrows after the first call", async () => {
  setWorkspaceRegistry({ notes: async () => ({ default: { store: { driver: "memory" as const } } }) })
  const ws = useWorkspace("notes", { mode: "write" })

  expect(ws.capabilities).toBe(pendingStoreCapabilities)
  expect(ws.capabilities.retainedHistory).toBe(false)
  await ws.fs.writeFile("a.md", "a")
  expect(ws.capabilities).toBe(memoryStoreCapabilities)
})

it("loads the Store flags with loadCapabilities() when the build could not read the Store", async () => {
  setWorkspaceRegistry({ notes: async () => ({ default: { store: { driver: "memory" as const } } }) })
  const ws = useWorkspace("notes", { mode: "write" })

  await expect(ws.loadCapabilities()).resolves.toEqual([undefined, memoryStoreCapabilities])
  expect(ws.capabilities).toBe(memoryStoreCapabilities)
})

it("returns the load failure from loadCapabilities() as a result", async () => {
  setWorkspaceRegistry({ notes: async () => { throw new Error("broken Definition") } })
  const [error, capabilities] = await useWorkspace("notes", { mode: "write" }).loadCapabilities()

  expect(capabilities).toBeUndefined()
  expect(error?.code).toMatch(/^WORKSPACE_/)
})

it("writes the static Store of each Definition into the generated registry", () => {
  const contents = createWorkspaceVirtualRegistryContents(
    [{ handler: "/app/server/workspaces/docs.ts", name: "docs", path: "/app/server/workspaces/docs.ts" }, { handler: "/app/server/workspaces/notes.ts", name: "notes", path: "/app/server/workspaces/notes.ts" }],
    new Map([["docs", { driver: "github" }]]),
  )

  expect(contents).toContain(`["docs"]: Object.assign(async () => {`)
  expect(contents).toContain(`}, { store: {"driver":"github"} }),`)
  expect(contents).toContain(`["notes"]: async () => {`)
})
