import fc from "fast-check"
import { expect, it } from "vitest"

import { hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { custom } from "../src/sources/custom.ts"
import { url } from "../src/sources/fetch.ts"
import { markLiveWorkspaceSource } from "../src/sources/live.ts"

it("searches the same subtree with cwd and paths without reading sibling Sources (#6975)", async () => {
  await fc.assert(fc.asyncProperty(hostilePath, fc.boolean(), async (name, useCwd) => {
    const directory = `docs${name.replace(/[^a-z0-9]/gi, "-")}`
    const reads: string[] = []
    const workspace = createWorkspace({
      name: "source-search",
      store: { driver: "memory" },
      sources: {
        guides: custom({ mount: `${directory}/guides`, materialize: "lazy", files: [{ path: "intro.md", content: "needle" }] }),
        sibling: custom({
          mount: `${directory}-old`,
          materialize: "lazy",
          async getKeys() {
            reads.push("sibling")
            return ["old.md"]
          },
          async getItem(key) { return { key, content: "needle" } },
        }),
      },
    })
    await workspace.writeFile(`${directory}/index.md`, "needle")

    const scope = useCwd ? { cwd: directory } : { paths: [directory] }
    const hits = await workspace.search({ ...scope, pattern: "needle" })
    expect(hits.map(hit => hit.path).sort()).toEqual([`${directory}/guides/intro.md`, `${directory}/index.md`])
    expect(reads).toEqual([])
  }), propertyRuns())
})

it("filters live files and request descriptors by cwd while keeping root search complete (#6975)", async () => {
  const reads: string[] = []
  const live = markLiveWorkspaceSource(custom({
    mount: "",
    materialize: "lazy",
    async getKeys() { return ["docs/a.md", "notes/b.md"] },
    async getItem(key) {
      reads.push(key)
      return { key, content: "needle" }
    },
  }), { "docs/a.md": "docs/a.md", "notes/b.md": "notes/b.md" })
  const workspace = createWorkspace({
    name: "live-search",
    store: { driver: "memory" },
    sources: { live, status: url({ url: "https://example.invalid/needle" }) },
  })
  const scoped = await workspace.search({ pattern: "needle", cwd: "docs" })
  expect(scoped.map(hit => hit.path)).toEqual(["docs/a.md"])
  expect(reads).toEqual(["docs/a.md"])

  const root = await workspace.search({ pattern: "needle" })
  expect(root.map(hit => hit.path).sort()).toEqual([".vitehub/sources/status.json", "docs/a.md", "notes/b.md"])
})

it("searches a cold lazy Source mount as a literal directory (#6975)", async () => {
  const workspace = createWorkspace({
    name: "literal-source-search",
    store: { driver: "memory" },
    sources: {
      draft: custom({ mount: "docs/[draft]", materialize: "lazy", files: [{ path: "start.md", content: "needle" }] }),
    },
  })
  await expect(workspace.search({ cwd: "docs", pattern: "needle" })).resolves.toEqual([
    expect.objectContaining({ path: "docs/[draft]/start.md" }),
  ])
})
