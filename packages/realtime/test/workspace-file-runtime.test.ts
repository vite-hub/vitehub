import { expect, it } from "vitest"
import { readBuiltWorkspaceImports } from "../../internal/test-utils/built-workspace-imports.js"

it.each([
  ["server.js", ["@vite-hub/workspace/internal/files"]],
  ["internal/server.js", ["@vite-hub/workspace/internal/files", "@vite-hub/workspace/internal/path"]],
])("keeps the built %s off the Workspace Agent tool graph", async (file, imports) => {
  const graph = await readBuiltWorkspaceImports(new URL(`../dist/${file}`, import.meta.url))
  expect(graph.imports).toEqual(imports)
  expect(graph.code).not.toContain("maxShellCalls")
  expect(graph.code).not.toContain("@vite-hub/shell/workspace")
})
