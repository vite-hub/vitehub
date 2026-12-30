import { createSSRApp, h } from "vue"
import { renderToString } from "vue/server-renderer"
import { describe, expect, it, vi } from "vitest"
import History from "../src/console/runtime/components/console-workspace-history.vue"
import { readWorkspaceRevision, type WorkspaceHistoryReader } from "../src/console/runtime/server/workspace-history.ts"

import type { App } from "vue"

function stubs(app: App): void {
  app.component("UIcon", { props: { name: String }, template: "<span />" })
  app.component("UButton", { props: { label: String, to: String }, render(this: { label: string, to?: string }) {
    return this.to ? h("a", { href: this.to }, this.label) : h("button", this.label)
  } })
}

const revision = {
  bytes: 24,
  createdAt: "2026-10-15T10:00:00.000Z",
  files: 2,
  id: "rev-2abcdef",
  message: "Update docs",
  metadata: { url: "https://github.com/org/repo/commit/rev-2abcdef" },
  parentId: "rev-1",
  ref: "main",
}

describe("Console Workspace history navigator", () => {
  it("renders refs, revision metadata, and pagination controls", async () => {
    const app = createSSRApp({
      render: () => h(History, {
        refs: [{ name: "main", head: revision }],
        revisions: [revision],
        selectedRef: "main",
        selectedRevision: revision.id,
        cursor: "main:2",
      }),
    })
    stubs(app)
    const html = await renderToString(app)
    expect(html).toContain("Workspace history ref")
    expect(html).toContain("rev-2ab · Update docs")
    expect(html).toContain("Update docs")
    expect(html).toContain("Open revision on GitHub")
    expect(html).toContain("Load older")
  })

  it("does not render unsafe revision URLs", async () => {
    const app = createSSRApp({
      render: () => h(History, {
        refs: [{ name: "main", head: revision }],
        revisions: [{ ...revision, metadata: { url: "javascript:alert(1)" } }],
        selectedRef: "main",
        selectedRevision: revision.id,
      }),
    })
    stubs(app)
    const html = await renderToString(app)
    expect(html).not.toContain("Open revision on GitHub")
    expect(html).not.toContain("javascript:")
  })

  it("lists the selected revision once when computing changes against a base ref", async () => {
    const baseRevision = { ...revision, id: "rev-1", parentId: null, ref: "main" }
    const featureRevision = { ...revision, id: "rev-2", parentId: "rev-1", ref: "feat" }
    const featureList = vi.fn(async () => [
      { digest: "h1", path: "docs/a.md", type: "file" },
      { digest: "h2-new", path: "docs/b.md", type: "file" },
    ])
    const baseList = vi.fn(async () => [
      { digest: "h1", path: "docs/a.md", type: "file" },
      { digest: "h2-old", path: "docs/b.md", type: "file" },
    ])
    const history: WorkspaceHistoryReader = {
      list: async () => ({ revisions: [featureRevision] }),
      open: async (id) => ({
        list: id === "rev-2" ? featureList : baseList,
        readFile: async () => "",
        revision: id === "rev-2" ? featureRevision : baseRevision,
        stat: async () => ({}),
      }),
      refs: async () => [
        { head: baseRevision, name: "main" },
        { head: featureRevision, name: "feat" },
      ],
    }

    const result = await readWorkspaceRevision(history, {
      base: "main",
      path: null,
      ref: "feat",
      repository: "docs",
      revision: "rev-2",
    })

    expect(featureList).toHaveBeenCalledTimes(1)
    expect(baseList).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      base: { ref: "main", revision: "rev-1" },
      changes: [{ path: "docs/b.md", status: "modified" }],
      paths: ["docs/a.md", "docs/b.md"],
    })
  })
})
