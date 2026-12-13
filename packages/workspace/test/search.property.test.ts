import fc from "fast-check"
import { expect, it } from "vitest"

import { hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { createWorkspace } from "../src/core/workspace.ts"

it("searches literal paths and cwd even when a sibling matches the glob (#6974)", async () => {
  await fc.assert(fc.asyncProperty(hostilePath, fc.integer({ min: 0, max: 9 }), async (name, digit) => {
    const workspace = createWorkspace({ name: "literal-search", store: { driver: "memory" } })
    const prefix = `docs${encodeURIComponent(name)}`
    const directory = `${prefix}[${digit}]`
    const file = `${directory}/guide.md`
    const nested = `${directory}/nested/page.md`
    for (const path of [file, nested, `${prefix}${digit}/other.md`]) await workspace.writeFile(path, "needle")

    for (const scope of [{ paths: [directory] }, { cwd: directory }, { paths: [directory, file] }]) {
      const hits = await workspace.search({ pattern: "needle", ...scope })
      expect(hits.map(hit => hit.path).sort()).toEqual([file, nested])
    }
    const exact = await workspace.search({ pattern: "needle", paths: [file] })
    expect(exact.map(hit => hit.path)).toEqual([file])
  }), propertyRuns())
})
