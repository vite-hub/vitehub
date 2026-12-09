import { expect, it } from "vitest"

import { custom } from "../src/index.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { createWorkspaceSourceResolutionFacade } from "../src/sources/resolution.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"

import type { ReadonlyWorkspaceFacade, WorkspaceDefinition, WorkspaceEntry } from "../src/index.ts"

const invocation = {
  context: {
    entries: () => new Map<string, unknown>().entries(),
    get: () => undefined,
    has: () => false,
    toJSON: () => ({}),
  },
}

const files = Array.from({ length: 40 }, (_, directory) => Array.from({ length: 5 }, (_, file) => ({
  content: `file ${directory}/${file}`,
  path: `group-${directory % 4}/dir-${directory}/file-${file}.md`,
}))).flat()

function countingStore() {
  const store = createMemoryWorkspaceStore()
  const counts = { list: 0, readFile: 0, recursiveList: 0 }
  const list = store.list.bind(store)
  const readFile = store.readFile.bind(store)
  store.list = async (path, options) => {
    counts.list++
    if (options?.recursive) counts.recursiveList++
    return await list(path, options)
  }
  store.readFile = async (path) => {
    counts.readFile++
    return await readFile(path)
  }
  return { counts, store }
}

function facade(workspace: ReturnType<typeof createWorkspace>): ReadonlyWorkspaceFacade {
  return {
    fs: {
      exists: async path => await workspace.exists(path),
      glob: async (pattern, options) => await workspace.glob(pattern as never, options),
      list: async (path, options) => await workspace.list(path, options),
      materializeSources: async options => await workspace.materializeSources?.(options) ?? { bytes: 0, directories: 0, durationMs: 0, files: 0, path: "", sources: [] },
      readFile: async (path, options) => await workspace.readFile(path, options as never),
      search: async query => await workspace.search(query),
      stat: async path => await workspace.stat(path),
    },
    getMeta: async key => await workspace.getMeta?.(key),
    history: workspace.history!,
    tools: { inspect: () => ({}), none: () => ({}) } as never,
  }
}

async function walk(list: (path: string) => Promise<WorkspaceEntry[]>) {
  const entries: WorkspaceEntry[] = []
  const directories = [""]
  for (const directory of directories) {
    for (const entry of await list(directory)) {
      entries.push(entry)
      if (entry.type === "directory") directories.push(entry.path)
    }
  }
  return entries
}

async function overlayWorkspace(definition: WorkspaceDefinition, base: ReturnType<typeof createWorkspace>) {
  const { workspace } = await createWorkspaceSourceResolutionFacade(facade(base), definition, { invocation, overlay: true })
  return workspace
}

it("lists an Invocation overlay without rechecking every startup Source item per directory", async () => {
  const { counts, store } = countingStore()
  const definition: WorkspaceDefinition = {
    name: "support",
    sources: { docs: custom({ files, materialize: "startup", mount: "docs" }) },
    store,
  }
  const base = createWorkspace(definition)
  await base.materializeSources?.()
  const workspace = await overlayWorkspace(definition, base)
  counts.list = counts.readFile = counts.recursiveList = 0

  const entries = await walk(async path => await workspace.fs.list(path as never))

  expect(entries.filter(entry => entry.type === "file")).toHaveLength(files.length)
  expect(counts.recursiveList).toBe(0)
  expect(counts.readFile).toBeLessThanOrEqual(files.length)
})

it("lists the store once per overlay directory listing", async () => {
  const { counts, store } = countingStore()
  const definition: WorkspaceDefinition = {
    name: "support",
    sources: { docs: custom({ files, materialize: "startup", mount: "docs" }) },
    store,
  }
  const base = createWorkspace(definition)
  await base.materializeSources?.()
  const workspace = await overlayWorkspace(definition, base)
  counts.list = 0

  const entries = await walk(async path => await workspace.fs.list(path as never))
  const directories = entries.filter(entry => entry.type === "directory").length + 1

  expect(entries.filter(entry => entry.type === "file")).toHaveLength(files.length)
  expect(counts.list).toBeLessThanOrEqual(directories + 1)
})

it("still rematerializes an overlay listing when another Workspace took over a listed file", async () => {
  const store = createMemoryWorkspaceStore()
  const definition: WorkspaceDefinition = {
    name: "support",
    sources: { docs: custom({ files, materialize: "startup", mount: "docs" }) },
    store,
  }
  const base = createWorkspace(definition)
  await base.materializeSources?.()
  const other = createWorkspace({
    name: "other",
    sources: { docs: custom({ files: [{ content: "other", path: files[0]!.path }], materialize: "startup", mount: "docs" }) },
    store,
  })
  await other.materializeSources?.()
  await expect(store.readFile(`docs/${files[0]!.path}`)).resolves.toMatchObject({ content: "other" })
  const workspace = await overlayWorkspace(definition, base)

  const path = `docs/${files[0]!.path}`
  const entries = await workspace.fs.list(path.slice(0, path.lastIndexOf("/")) as never)

  expect(entries.find(entry => entry.path === path)).toMatchObject({ metadata: { workspaceSourceOwner: "support" } })
  await expect(workspace.fs.readFile(path as never)).resolves.toBe(files[0]!.content)
})
