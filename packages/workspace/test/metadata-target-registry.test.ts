import { afterEach, describe, expect, it } from "vitest"

import { custom, defineWorkspace, type ReadonlyWorkspaceFacade, type WritableWorkspaceFacade } from "../src/index.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { resetWorkspaceRegistry } from "../src/core/registry.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { forwardWorkspaceMetadataView } from "../src/runtime.ts"
import { listMaterializedWorkspaceEntries, listMaterializedWorkspaceSourceEntries, normalizeWorkspaceSourceMetadata, readWorkspaceSourceMaterializationStatus } from "../src/source-metadata.ts"
import { resolveWorkspaceMetadataTarget } from "../src/storage/metadata-target.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import { resolveWorkspaceStoreTarget } from "../src/storage/target.ts"
import { registerWorkspace } from "../src/test.ts"

afterEach(() => {
  resetWorkspaceRegistry()
})

const globalKey = Symbol.for("vitehub.workspace.metadataTarget")

const docs = custom({
  materialize: "lazy",
  mount: "docs",
  async getKeys() {
    return ["guide.md"]
  },
  async getItem(key) {
    return { key, path: key, content: "# Guide\n" }
  },
})

describe("Workspace metadata target", () => {
  it("lets Workspace internals find the target and keeps the Source mount read-only", async () => {
    const store = createMemoryWorkspaceStore()
    registerWorkspace("support", defineWorkspace({ store, sources: { docs } }))
    const core = createWorkspace({ name: "support", sources: { docs }, store })
    const writable = useWorkspaceFacade("support", { mode: "write" })
    const readonly = useWorkspaceFacade("support")

    await expect(resolveWorkspaceMetadataTarget(core)).resolves.toMatchObject({ workspaceName: "support" })
    await expect(resolveWorkspaceMetadataTarget(writable)).resolves.toMatchObject({ workspaceName: "support" })
    await expect(listMaterializedWorkspaceEntries(readonly)).resolves.toEqual([])
    await expect(writable.fs.writeFile("docs/guide.md", "forged")).rejects.toThrow("read-only")
    await expect(store.stat("docs/guide.md")).resolves.toBeUndefined()
  })

  it("lists only the files and parent directories of a Source mounted at the root", async () => {
    const source = custom({
      materialize: "startup",
      mount: "",
      files: [
        { path: "guides/install/a.md", content: "Install" },
        { path: "guides/install/b.md", content: "Configure" },
        { path: "index.md", content: "Home" },
      ],
    })
    const workspace = createWorkspace({ name: "support", sources: { docs: source }, store: createMemoryWorkspaceStore() })
    await workspace.materializeSources!()
    await workspace.writeFile("guide/extra.md", "Outside")
    await workspace.writeFile("guides/install/sibling.md", "Outside")

    const entries = await listMaterializedWorkspaceSourceEntries(workspace, normalizeWorkspaceSourceMetadata("docs", source))
    expect(entries?.map(entry => entry.path)).toEqual(["guides", "guides/install", "guides/install/a.md", "guides/install/b.md", "index.md"])
  })

  it("ignores a global symbol that a caller plants on an object", async () => {
    const store = createMemoryWorkspaceStore()
    await store.writeFile("notes/private.md", { path: "notes/private.md", content: "private" })
    const planted = {
      [globalKey]: () => ({
        workspaceName: "support",
        getMeta: store.getMeta!.bind(store),
        list: store.list.bind(store),
      }),
    }

    await expect(resolveWorkspaceMetadataTarget(planted)).resolves.toBeUndefined()
    await expect(listMaterializedWorkspaceEntries(planted)).resolves.toBeUndefined()
    await expect(readWorkspaceSourceMaterializationStatus(planted, normalizeWorkspaceSourceMetadata("docs", docs))).resolves.toBeUndefined()
  })

  it("forwards only a read-only metadata view", async () => {
    const store = createMemoryWorkspaceStore()
    await store.writeFile("docs/a.md", { path: "docs/a.md", content: "a" })
    await store.writeFile("notes/b.md", { path: "notes/b.md", content: "b" })
    await store.setMeta!("app:state", { ok: true })
    registerWorkspace("support", defineWorkspace({ store }))
    const writable: WritableWorkspaceFacade = useWorkspaceFacade("support", { mode: "write" })
    const readonly = useWorkspaceFacade("support")
    const target: ReadonlyWorkspaceFacade = { fs: readonly.fs, tools: readonly.tools, history: readonly.history }
    forwardWorkspaceMetadataView(writable, target, entries => entries.filter(entry => entry.path.startsWith("docs")))

    const view = await resolveWorkspaceMetadataTarget(target)
    expect(view && Object.keys(view).sort()).toEqual(["getMeta", "list", "workspaceName"])
    await expect(view?.getMeta?.("app:state")).resolves.toEqual({ ok: true })
    await expect(view?.list?.("", { recursive: true })).resolves.toEqual([
      expect.objectContaining({ path: "docs" }),
      expect.objectContaining({ path: "docs/a.md" }),
    ])
    await expect(resolveWorkspaceStoreTarget(view)).resolves.toEqual({ provider: "memory" })

    const empty: ReadonlyWorkspaceFacade = { fs: { ...readonly.fs }, tools: readonly.tools, history: readonly.history }
    forwardWorkspaceMetadataView({}, empty)
    await expect(resolveWorkspaceMetadataTarget(empty)).resolves.toBeUndefined()
  })
})
