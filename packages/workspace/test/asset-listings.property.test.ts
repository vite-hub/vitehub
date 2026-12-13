import fc from "fast-check"
import { afterEach, expect, it } from "vitest"

import { hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { resetWorkspaceAssetsRegistry, setWorkspaceAssetsRegistry } from "../src/asset-registry.ts"
import { createReadonlyFs } from "../src/core/use.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { createWorkspaceAssets } from "../src/runtime/assets.ts"
import { listMaterializedWorkspaceEntries } from "../src/source-metadata.ts"
import { url } from "../src/sources/fetch.ts"

afterEach(() => resetWorkspaceAssetsRegistry())

it("lists bundled and runtime siblings together at every depth (#6985)", async () => {
  await fc.assert(fc.asyncProperty(hostilePath, async (name) => {
    const directory = `docs-${encodeURIComponent(name)}-files`
    const nested = `${directory}/nested`
    const bundled = `${nested}/a.md`
    const runtime = `${nested}/b.md`
    setWorkspaceAssetsRegistry({ mixed: createWorkspaceAssets({ [bundled]: { load: async () => "asset" } }) })
    const workspace = createWorkspace({ name: "mixed", store: { driver: "memory" } })
    await workspace.writeFile(runtime, "runtime")
    const fs = createReadonlyFs("mixed", workspace)

    expect((await fs.list(nested)).map(entry => entry.path)).toEqual([bundled, runtime])
    expect((await fs.list(directory)).map(entry => entry.path)).toEqual([nested])
    expect((await fs.list("", { recursive: true })).map(entry => entry.path)).toEqual([directory, nested, bundled, runtime])
    const filtered = await fs.list(directory, { recursive: true, exclude: [runtime] })
    expect(filtered.map(entry => entry.path)).toEqual([nested, bundled])
  }), propertyRuns())
})

it("uses the same file metadata as stat when a runtime file replaces a bundled file (#6985)", async () => {
  const path = "docs/guide.md"
  setWorkspaceAssetsRegistry({ mixed: createWorkspaceAssets({ [path]: { load: async () => "old" } }) })
  const workspace = createWorkspace({ name: "mixed", store: { driver: "memory" } })
  await workspace.writeFile(path, "updated", { metadata: { version: 2 } })
  const fs = createReadonlyFs("mixed", workspace)
  const { size, digest, metadata } = await fs.stat(path)

  expect(await fs.readFile(path)).toBe("updated")
  for (const entries of [await fs.glob("**/*.md"), await fs.list("docs"), await listMaterializedWorkspaceEntries(fs)]) {
    expect(entries?.filter(entry => entry.type === "file")).toMatchObject([{ path, size, digest, metadata }])
  }
})

it("lists runtime Source descriptors without asking the bundle for a reserved directory (#6985)", async () => {
  setWorkspaceAssetsRegistry({ mixed: createWorkspaceAssets({ "guide.md": { load: async () => "guide" } }) })
  const workspace = createWorkspace({
    name: "mixed",
    store: { driver: "memory" },
    sources: { status: url({ url: "https://example.invalid/status" }) },
  })
  const fs = createReadonlyFs("mixed", workspace)
  const cwd = ".vitehub/sources"
  const expected = [{ path: ".vitehub/sources/status.json", type: "file" }]

  await expect(fs.list(cwd)).resolves.toEqual(expected)
  await expect(fs.glob("*.json", { cwd })).resolves.toEqual(expected)
})
