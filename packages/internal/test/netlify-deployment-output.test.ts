import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { describe, expect, it } from "vitest"

import { tempDir, writePackage, writeText } from "./support/temp.ts"

describe("Netlify provider deployment output", () => {
  it.each([
    { conditions: undefined, expected: "netlify" },
    { conditions: ["node"], expected: "node" },
  ])("resolves provider exports and preserves explicit conditions: $expected", async ({ conditions, expected }) => {
    const rootDir = await tempDir("vitehub-netlify-output-")
    await writePackage(join(rootDir, "node_modules", "provider-client"), {
      name: "provider-client",
      type: "module",
      exports: { netlify: "./netlify.mjs", node: "./node.mjs" },
    }, {
      "netlify.mjs": 'export default "netlify"',
      "node.mjs": 'export default "node"',
    })
    const entry = await writeText(join(rootDir, "entry.mjs"), 'export { default } from "provider-client"')
    const { writeProviderDeploymentOutputs } = await import("../src/build/deployment-output.ts")
    await writeProviderDeploymentOutputs({
      clientOutDir: "dist/client",
      netlify: { functions: [{
        bundleEntry: entry,
        bundleOptions: { conditions, format: "esm", platform: "node" },
        functionName: "provider-exports",
      }] },
      rootDir,
    })
    const outfile = join(rootDir, ".netlify", "v1", "functions", "provider-exports.mjs")
    const loaded: { default: string } = await import(pathToFileURL(outfile).href)
    expect(loaded.default).toBe(expected)
  })

  it("preserves literal static config when bundled code declares config", async () => {
    const rootDir = await tempDir("vitehub-netlify-output-")
    const entry = await writeText(join(rootDir, "entry.mjs"), [
      "function config(newConfig) {",
      "  return newConfig",
      "}",
      "function vitehubNetlifyFunctionConfig() {",
      "  return 'ok'",
      "}",
      "export default async function handler() {",
      "  return new Response(config(vitehubNetlifyFunctionConfig()))",
      "}",
      "",
    ].join("\n"))

    const { writeProviderDeploymentOutputs } = await import("../src/build/deployment-output.ts")
    await writeProviderDeploymentOutputs({
      clientOutDir: "dist/client",
      netlify: {
        functions: [{
          bundleEntry: entry,
          bundleOptions: { format: "esm", platform: "node" },
          config: {
            name: "vitehub-agent",
            nodeBundler: "esbuild",
            path: "/api/test",
          },
          functionName: "vitehub-agent",
        }],
      },
      rootDir,
    })

    const outfile = join(rootDir, ".netlify", "v1", "functions", "vitehub-agent.mjs")
    const generated = await readFile(outfile, "utf8")
    expect(generated).toContain("const vitehubNetlifyFunctionConfig2 = {")
    expect(generated).toContain("export { vitehubNetlifyFunctionConfig2 as config }")

    const loaded = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`) as {
      config: { name: string, nodeBundler: string, path: string }
      default: () => Promise<Response>
    }
    expect(loaded.config).toEqual({
      name: "vitehub-agent",
      nodeBundler: "esbuild",
      path: "/api/test",
    })
    expect(typeof loaded.default).toBe("function")
    expect(loaded.default.name).toBe("handler")
    await expect((await loaded.default()).text()).resolves.toBe("ok")
  })
})
