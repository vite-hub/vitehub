import { afterEach, expect, it, vi } from "vitest"

import { resetWorkspaceAssetsRegistry } from "../src/asset-registry.ts"
import { resetWorkspaceRegistry, setWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { defineWorkspace } from "../src/index.ts"
import { createWorkspaceAssets } from "../src/runtime/assets.ts"
import { setWorkspaceRuntimeAssetsRegistry } from "../src/runtime/state.ts"

afterEach(() => {
  resetWorkspaceAssetsRegistry()
  resetWorkspaceRegistry()
})

it.each([0, 1, 2, 3])("only reads a lazy Source when stored hits leave room at limit %i", async (limit) => {
  const getKeys = vi.fn(async () => ["extra.md"])
  const workspace = createWorkspace({
    name: "notes",
    store: { driver: "memory" },
    sources: {
      docs: {
        materialize: "lazy",
        getKeys,
        async getItem(key: string) { return { key, content: "needle" } },
      },
    },
  })
  await workspace.writeFile("a.md", "needle needle")

  const hits = await workspace.search({ pattern: "needle", limit })

  expect(hits.map(hit => [hit.path, hit.column])).toEqual([["a.md", 1], ["a.md", 8], ["docs/extra.md", 1]].slice(0, limit))
  expect(getKeys).toHaveBeenCalledTimes(limit > 2 ? 1 : 0)
})

it("refreshes an expired lazy Source before counting its stored hit toward the limit", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  try {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
    let content = "old needle"
    const getKeys = vi.fn(async () => ["page.md"])
    const unrelated = vi.fn(async () => ["extra.md"])
    const workspace = createWorkspace({
      name: "notes",
      store: { driver: "memory" },
      sources: {
        unrelated: {
          materialize: "lazy",
          getKeys: unrelated,
          async getItem(key: string) { return { key, content: "needle" } },
        },
        docs: {
          cache: { maxAge: 60 },
          materialize: "lazy",
          getKeys,
          async getItem(key: string) { return { key, content } },
        },
      },
    })
    await workspace.writeFile("a.md", "ordinary match")
    const query = { pattern: "needle", limit: 1 }
    await expect(workspace.search({ ...query, paths: ["docs"] })).resolves.toMatchObject([{ path: "docs/page.md", text: "old needle" }])
    content = "new needle"
    await expect(workspace.search(query)).resolves.toMatchObject([{ path: "docs/page.md", text: "old needle" }])
    expect(getKeys).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date("2026-01-01T00:01:01Z"))
    await expect(workspace.search({ pattern: "ordinary", limit: 1 })).resolves.toMatchObject([{ path: "a.md" }])
    expect(getKeys).toHaveBeenCalledTimes(1)
    await expect(workspace.search(query)).resolves.toMatchObject([{ path: "docs/page.md", text: "new needle" }])
    await expect(workspace.search(query)).resolves.toMatchObject([{ path: "docs/page.md", text: "new needle" }])
    expect(getKeys).toHaveBeenCalledTimes(2)
    expect(unrelated).not.toHaveBeenCalled()
  }
  finally {
    vi.useRealTimers()
  }
})

it("skips unneeded layers and counts a hit shared by assets and the store once", async () => {
  const load = vi.fn(async () => "needle")
  setWorkspaceRuntimeAssetsRegistry({ notes: createWorkspaceAssets({ "a.md": { load } }) })
  const definition = vi.fn(async () => ({ default: defineWorkspace({ store: { driver: "memory" } }) }))
  setWorkspaceRegistry({ notes: definition })
  const { fs } = useWorkspaceFacade("notes")

  await expect(fs.search({ pattern: "needle", limit: 0 })).resolves.toEqual([])
  expect(load).not.toHaveBeenCalled()
  const first = await fs.search({ pattern: "needle", limit: 1 })
  expect(first.map(hit => hit.path)).toEqual(["a.md"])
  expect(definition).not.toHaveBeenCalled()

  const writable = useWorkspaceFacade("notes", { mode: "write" })
  await writable.fs.writeFile("a.md", "needle")
  await writable.fs.writeFile("b.md", "needle")
  const both = await fs.search({ pattern: "needle", limit: 2 })
  expect(both.map(hit => hit.path)).toEqual(["a.md", "b.md"])
})
