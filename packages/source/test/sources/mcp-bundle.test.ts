import { resolve } from "node:path"

import { build } from "vite"
import { expect, it } from "vitest"

it("bundles MCP resources without the tool output validator", async () => {
  const bundle = await build({
    configFile: false,
    logLevel: "silent",
    ssr: { noExternal: true },
    build: { ssr: resolve(import.meta.dirname, "../../dist/mcp.js"), write: false },
  })
  const chunks = [bundle].flat().flatMap(result => "output" in result ? result.output : [])
  const modules = chunks.flatMap(chunk => chunk.type === "chunk" ? chunk.moduleIds : [])
  expect(modules).toContainEqual(expect.stringContaining("/@modelcontextprotocol/sdk/"))
  expect(modules).not.toContainEqual(expect.stringMatching(/\/node_modules\/ajv(?:-formats)?\//))
})
