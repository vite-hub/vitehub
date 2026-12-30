import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { build, type Plugin } from "vite"
import { expect, it } from "vitest"

import type { AgentOptions } from "../src/types.ts"
import { hubAgent } from "../src/vite.ts"
import { tempDir } from "./support/temp.ts"

const dist = resolve(import.meta.dirname, "../dist")

const chatgptAgent = [
  `import { defineAgent } from ${JSON.stringify(pathToFileURL(join(dist, "index.js")).href)}`,
  `import { chatgpt } from "@vite-hub/gateways"`,
  `export default defineAgent({ driver: { model: "gpt-6.1-sol", gateway: chatgpt() } })`,
]

const providers = ["openai", "anthropic", "openai-compatible"] as const
const providerPackages = new Set(providers.map(name => `@ai-sdk/${name}`))

async function bundle(source: string[], plugins: Plugin[] = [], agentOptions?: AgentOptions): Promise<string> {
  const cache = resolve(import.meta.dirname, "../node_modules/.cache")
  await mkdir(cache, { recursive: true })
  const root = await tempDir("chatgpt-model-bundle-", cache)
  const entry = join(root, "agent.js")
  await writeFile(entry, source.join("\n"))
  const outDir = join(root, "dist")
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    plugins: [hubAgent(agentOptions), ...plugins],
    ssr: { noExternal: true },
    build: {
      minify: false,
      outDir,
      ssr: entry,
      rolldownOptions: { external: id => !providerPackages.has(id) && !id.startsWith(".") && !isAbsolute(id) && !id.startsWith("file:") && !id.startsWith("\0") },
    },
  })
  const files = await readdir(outDir, { recursive: true })
  const chunks = await Promise.all(files.filter(file => /\.m?js$/.test(file)).map(file => readFile(join(outDir, file), "utf8")))
  return chunks.join("\n")
}

it("bundles @ai-sdk/openai for the ChatGPT model only when the application enables Connections", async () => {
  const withoutConnections = await bundle(chatgptAgent)
  expect(withoutConnections).not.toContain("ai-sdk-openai/")
  expect(withoutConnections).toContain("The ChatGPT model needs Connections")

  const withConnections = await bundle(chatgptAgent, [{ name: "@vite-hub/connections/vite" }], { models: { providers: [] } })
  expect(withConnections).toContain("ai-sdk-openai/")

  const disabledConnections = await bundle(chatgptAgent, [], { runtimeCapabilityImports: { connections: false } } as AgentOptions)
  expect(disabledConnections).not.toContain("ai-sdk-openai/")
}, 120_000)

it("keeps @ai-sdk/openai for AI gateway models without Connections", async () => {
  const gatewayModel = await bundle([
    `import { openai } from ${JSON.stringify(import.meta.resolve("@vite-hub/gateways"))}`,
    `import { languageModel } from ${JSON.stringify(import.meta.resolve("@vite-hub/gateways/ai-sdk"))}`,
    `export const model = () => languageModel(openai({ apiKey: "key" }), "gpt-5", { api: "responses" })`,
  ])
  expect(gatewayModel).toContain("ai-sdk-openai/")
  expect(gatewayModel).toContain("ai-sdk-anthropic/")
  expect(gatewayModel).toContain("ai-sdk-openai-compatible/")
}, 120_000)

it.each(providers)("bundles only %s when selected for Gateways", async (provider) => {
  const output = await bundle([
    `export { languageModel } from ${JSON.stringify(import.meta.resolve("@vite-hub/gateways/ai-sdk"))}`,
  ], [], { models: { providers: [provider] } })
  expect(output.includes(`ai-sdk-${provider}/`)).toBe(true)
  for (const other of providers) {
    if (provider === other) continue
    expect(output.includes(`ai-sdk-${other}/`)).toBe(false)
    expect(output.includes(`This build excludes @ai-sdk/${other} from Gateways`)).toBe(true)
  }
}, 120_000)

it("keeps a direct provider import even when Gateways excludes it", async () => {
  const output = await bundle([`export { createOpenAI } from "@ai-sdk/openai"`], [{ name: "@vite-hub/connections/vite" }], { models: { providers: [] } })
  expect(output).toContain("ai-sdk-openai/")
}, 120_000)
