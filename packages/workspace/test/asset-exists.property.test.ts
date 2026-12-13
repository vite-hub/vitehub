import fc from "fast-check"
import { afterEach, expect, it, vi } from "vitest"

import { hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { resetWorkspaceAssetsRegistry, setWorkspaceAssetsRegistry } from "../src/asset-registry.ts"
import { resetWorkspaceRegistry, setWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { defineWorkspace, file } from "../src/index.ts"
import { createWorkspaceAssets } from "../src/runtime/assets.ts"

afterEach(() => {
  resetWorkspaceAssetsRegistry()
  resetWorkspaceRegistry()
})

it("finds bundled files and directories alongside a lazy Source without loading their contents (#6984)", async () => {
  setWorkspaceRegistry({
    mixed: async () => ({ default: defineWorkspace({
      store: { driver: "memory" },
      sources: {
        repo: file({ content: "runtime", materialize: "lazy", mount: "repo", workspacePath: "README.md" }),
      },
    }) }),
  })

  await fc.assert(fc.asyncProperty(hostilePath, async (name) => {
    const directory = `docs-${encodeURIComponent(name)}-files`
    const path = `${directory}/guide.md`
    const load = vi.fn(async () => "bundled")
    setWorkspaceAssetsRegistry({ mixed: createWorkspaceAssets({ [path]: { load } }) })
    const { fs } = useWorkspaceFacade("mixed")

    expect(await fs.exists(path)).toBe(true)
    expect(await fs.exists(directory)).toBe(true)
    expect(await fs.exists(`${directory}/missing.md`)).toBe(false)
    expect(await fs.exists("repo/README.md")).toBe(true)
    expect(load).not.toHaveBeenCalled()
    expect(await fs.stat(directory)).toMatchObject({ type: "directory" })
    expect(await fs.readFile(path)).toBe("bundled")
  }), propertyRuns())
})
