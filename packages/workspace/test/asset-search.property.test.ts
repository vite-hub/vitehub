import fc from "fast-check"
import { expect, it } from "vitest"

import { hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { createWorkspaceAssets } from "../src/runtime/assets.ts"

it("scopes bundled hits to cwd before applying the limit unless paths select another root (#6983)", async () => {
  await fc.assert(fc.asyncProperty(hostilePath, fc.boolean(), async (name, emptyPaths) => {
    const directory = `docs${encodeURIComponent(name)}[1]`
    const file = `${directory}/nested/page.md`
    const sibling = `${directory}-old/page.md`
    const assets = createWorkspaceAssets({
      "a.md": { load: async () => "needle" },
      [file]: { load: async () => "needle" },
      [sibling]: { load: async () => "needle" },
    })
    const query = { pattern: "needle", cwd: directory, paths: emptyPaths ? [] : undefined }
    const scoped = await assets.search({ ...query, limit: 1 })
    expect(scoped.map(hit => hit.path)).toEqual([file])
    expect(await assets.search(query)).toEqual(await assets.search({ pattern: "needle", paths: [directory] }))

    const explicit = await assets.search({ ...query, paths: [sibling] })
    expect(explicit.map(hit => hit.path)).toEqual([sibling])
    const root = await assets.search({ ...query, paths: [""] })
    expect(root.map(hit => hit.path).sort()).toEqual(["a.md", file, sibling].sort())
  }), propertyRuns())
})

it("searches overlapping file and directory selections once and honors a mixed root", async () => {
  const assets = createWorkspaceAssets({
    "docs/a.md": { load: async () => "needle" },
    "docs-old/b.md": { load: async () => "needle" },
    "src/c.md": { load: async () => "needle" },
  })
  const paths = ["/docs/", "docs/a.md", "src\\c.md", "src/c.md"]
  const hits = await assets.search({ pattern: "needle", paths })
  expect(hits.map(hit => hit.path)).toEqual(["docs/a.md", "src/c.md"])
  expect(await assets.search({ pattern: "needle", paths: [...paths, "/"] })).toEqual(await assets.search({ pattern: "needle" }))
})
