import { resolve } from "node:path"

import { build } from "vite"
import { expect, it } from "vitest"

import type { Plugin } from "vite"

const viteOptionalPeerStub = "export default {}"

async function bundleMcp(plugins: Plugin[] = []) {
  const bundle = await build({
    configFile: false,
    logLevel: "silent",
    plugins,
    ssr: { noExternal: true },
    build: { ssr: resolve(import.meta.dirname, "../../dist/mcp.js"), write: false },
  })
  const chunks = [bundle].flat().flatMap(result => "output" in result ? result.output : [])
  return chunks.flatMap(chunk => chunk.type === "chunk" ? chunk.moduleIds : [])
}

it("bundles MCP resources without the tool output validator", async () => {
  const modules = await bundleMcp()
  expect(modules).toContainEqual(expect.stringContaining("/@modelcontextprotocol/sdk/"))
  expect(modules).not.toContainEqual(expect.stringMatching(/\/node_modules\/ajv(?:-formats)?\//))
})

it("builds an app that does not install the optional MCP SDK", async () => {
  const uninstalled = "\0uninstalled:"
  const modules = await bundleMcp([{
    name: "missing-mcp-sdk",
    enforce: "pre",
    resolveId: id => id.startsWith("@modelcontextprotocol/sdk/") ? uninstalled + id : undefined,
    load: id => id.startsWith(uninstalled) ? viteOptionalPeerStub : undefined,
  }])
  expect(modules).toContainEqual(expect.stringContaining("uninstalled:@modelcontextprotocol/sdk/"))
})
