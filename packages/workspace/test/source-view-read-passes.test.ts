import { expect, it, vi } from "vitest"

import { custom } from "../src/index.ts"
import { normalizeWorkspaceSources } from "../src/sources/config.ts"
import { hasCurrentSourceSnapshot, materializeWorkspaceSources } from "../src/sources/materialization.ts"
import { createWorkspaceSourceView } from "../src/sources/view.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"

import type { WorkspaceStore } from "../src/core/types.ts"

function countingStore() {
  const store: WorkspaceStore = createMemoryWorkspaceStore()
  const calls: { method: "getMeta" | "readFile" | "stat", path: string }[] = []
  const readFile = store.readFile.bind(store)
  const stat = store.stat.bind(store)
  const getMeta = store.getMeta!.bind(store)
  store.readFile = async (path) => {
    calls.push({ method: "readFile", path })
    return await readFile(path)
  }
  store.stat = async (path) => {
    calls.push({ method: "stat", path })
    return await stat(path)
  }
  store.getMeta = async (key) => {
    calls.push({ method: "getMeta", path: key })
    return await getMeta(key)
  }
  return {
    calls: (path: string) => calls.filter(call => call.path === path || call.path.includes(path)).map(call => call.method),
    reset: () => calls.splice(0),
    store,
  }
}

it("reads a Workspace file once when no Source can own it", async () => {
  const { calls, reset, store } = countingStore()
  await store.writeFile("README.md", { path: "README.md", content: "# Docs" })
  const view = createWorkspaceSourceView({ name: "docs" }, store)
  reset()

  await expect(view.readFile("README.md")).resolves.toBe("# Docs")

  expect(calls("README.md")).toEqual(["readFile"])
})

it("checks root startup ownership before it reads file content", async () => {
  const { calls, reset, store } = countingStore()
  const view = createWorkspaceSourceView({
    name: "docs",
    sources: { instructions: custom({ files: [{ content: "# Instructions", path: "AGENTS.md" }], materialize: "startup", mount: "" }) },
  }, store)
  await expect(view.readFile("AGENTS.md")).resolves.toBe("# Instructions")
  await store.writeFile("notes.md", { path: "notes.md", content: "notes" })
  reset()

  await expect(view.readFile("notes.md")).resolves.toBe("notes")
  expect(calls("notes.md").filter(method => method !== "getMeta")).toEqual(["readFile"])

  reset()
  await expect(view.readFile("AGENTS.md")).resolves.toBe("# Instructions")
  expect(calls("AGENTS.md")).toEqual(expect.arrayContaining(["getMeta", "stat", "readFile"]))
})

it("keeps another Workspace's root startup file outside this Workspace's ownership", async () => {
  const store = createMemoryWorkspaceStore()
  const source = (content: string) => custom({ files: [{ content, path: "shared.md" }], materialize: "startup", mount: "" })
  const first = createWorkspaceSourceView({ name: "first", sources: { shared: source("first") } }, store)
  const second = createWorkspaceSourceView({ name: "second", sources: { shared: source("second") } }, store)

  await expect(first.readFile("shared.md")).resolves.toBe("first")
  await expect(second.readFile("shared.md")).resolves.toBe("second")
  await expect(first.readFile("shared.md")).resolves.toBe("first")
})

it.each([false, true])("reads a mounted startup file without inspecting sibling files with snapshot reuse=%s", async (reuseStartupSnapshots) => {
  const store = createMemoryWorkspaceStore()
  const view = createWorkspaceSourceView({
    name: "docs",
    sources: {
      docs: custom({
        materialize: "startup",
        mount: "docs",
        files: [
          { content: "first", path: "first.md" },
          { content: "second", path: "second.md" },
        ],
      }),
    },
  }, store, { reuseStartupSnapshots })
  await expect(view.readFile("docs/first.md")).resolves.toBe("first")
  const readFile = vi.spyOn(store, "readFile")
  const list = vi.spyOn(store, "list")

  await expect(view.readFile("docs/first.md")).resolves.toBe("first")

  expect(readFile.mock.calls.map(([path]) => path)).not.toContain("docs/second.md")
  expect(list).not.toHaveBeenCalled()

  readFile.mockClear()
  list.mockClear()
  await expect(view.readFile("docs/absent.md")).rejects.toThrow()
  expect(readFile.mock.calls.map(([path]) => path)).not.toContain("docs/first.md")
  expect(readFile.mock.calls.map(([path]) => path)).not.toContain("docs/second.md")
  expect(list).not.toHaveBeenCalled()

  const other = createWorkspaceSourceView({
    name: "other",
    sources: { docs: custom({ files: [{ content: "other", path: "second.md" }], materialize: "startup", mount: "docs" }) },
  }, store)
  await expect(other.readFile("docs/second.md")).resolves.toBe("other")
  await expect(view.readFile("docs/first.md")).resolves.toBe("first")
  await expect(store.readFile("docs/second.md")).resolves.toMatchObject({ content: "other" })
  await expect(view.readFile("docs/second.md")).resolves.toBe("second")

  await other.materializeSources()
  await view.list("docs")
  await expect(store.readFile("docs/second.md")).resolves.toMatchObject({ content: "second" })
})

it("checks assertNoSourceClaims from entry.metadata without calling readFile, and bounds concurrency on metadata-less fallback", async () => {
  const store = createMemoryWorkspaceStore()
  for (let index = 0; index < 40; index++) {
    await store.writeFile(`notes/file-${index}.md`, {
      path: `notes/file-${index}.md`,
      content: `body-${index}`,
      metadata: { custom: index },
    })
  }
  const readFileSpy = vi.spyOn(store, "readFile")
  const view = createWorkspaceSourceView({
    name: "claims-meta",
    sources: { docs: custom({ files: [{ content: "doc", path: "a.md" }], materialize: "lazy", mount: "docs" }) },
  }, store)

  await expect(view.assertWritable("notes")).resolves.toBeDefined()
  expect(readFileSpy).not.toHaveBeenCalled()

  await store.writeFile("notes/claimed.md", {
    path: "notes/claimed.md",
    content: "owned",
    metadata: { source: "docs" },
  })
  readFileSpy.mockClear()
  await expect(view.assertWritable("notes")).rejects.toMatchObject({ code: "WORKSPACE_SOURCE_READ_ONLY" })
  expect(readFileSpy).not.toHaveBeenCalled()

  const fallbackStore = createMemoryWorkspaceStore()
  for (let index = 0; index < 32; index++) {
    await fallbackStore.writeFile(`plain/file-${index}.md`, { path: `plain/file-${index}.md`, content: `plain-${index}` })
  }
  const originalRead = fallbackStore.readFile.bind(fallbackStore)
  let active = 0
  let maxActive = 0
  fallbackStore.readFile = async (path) => {
    active++
    maxActive = Math.max(maxActive, active)
    try {
      await new Promise(resolve => setTimeout(resolve, 2))
      return await originalRead(path)
    }
    finally {
      active--
    }
  }
  const fallbackView = createWorkspaceSourceView({
    name: "claims-fallback",
    sources: { docs: custom({ files: [{ content: "doc", path: "a.md" }], materialize: "lazy", mount: "docs" }) },
  }, fallbackStore)

  await expect(fallbackView.assertWritable("plain")).resolves.toBeDefined()
  expect(maxActive).toBeGreaterThan(1)
  expect(maxActive).toBeLessThanOrEqual(16)
})

it("verifies snapshot ownership with bounded concurrency and exits early on mismatch", async () => {
  const store = createMemoryWorkspaceStore()
  const files = Array.from({ length: 48 }, (_, index) => ({
    path: `page-${String(index).padStart(2, "0")}.md`,
    content: `content-${index}`,
  }))
  const definition = {
    name: "snap-concurrency",
    sources: { docs: custom({ files, materialize: "startup", mount: "docs" }) },
  }
  await materializeWorkspaceSources(definition, store)
  const [source] = normalizeWorkspaceSources(definition.sources)

  const originalGetMeta = store.getMeta!.bind(store)
  let active = 0
  let maxActive = 0
  let ownerMetaCalls = 0
  store.getMeta = async (key) => {
    if (key.startsWith("workspace-file-owner:")) {
      ownerMetaCalls++
      active++
      maxActive = Math.max(maxActive, active)
      try {
        await new Promise(resolve => setTimeout(resolve, 2))
        return await originalGetMeta(key)
      }
      finally {
        active--
      }
    }
    return await originalGetMeta(key)
  }

  await expect(hasCurrentSourceSnapshot(store, definition.name, source!, "workspace")).resolves.toBe(true)
  expect(ownerMetaCalls).toBe(48)
  expect(maxActive).toBeGreaterThan(1)
  expect(maxActive).toBeLessThanOrEqual(16)

  await store.rm("docs/page-00.md")
  ownerMetaCalls = 0
  await expect(hasCurrentSourceSnapshot(store, definition.name, source!, "workspace")).resolves.toBe(false)
  expect(ownerMetaCalls).toBeLessThan(30)
})
