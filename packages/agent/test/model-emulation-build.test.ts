import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "vite"
import { afterAll, afterEach, expect, it, vi } from "vitest"

import { hubAgent } from "../src/vite.ts"

const dist = resolve(import.meta.dirname, "../dist")
const roots: string[] = []

afterAll(async () => {
  await Promise.all(roots.map(root => rm(root, { force: true, recursive: true })))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

it.each(["Vite", "Nitro"])("keeps the AI emulator and its model providers out of a production %s build with agent.models.emulate", async (host) => {
  vi.stubEnv("NODE_ENV", host === "Vite" ? "production" : "test")
  const cache = resolve(import.meta.dirname, "../node_modules/.cache")
  await mkdir(cache, { recursive: true })
  const root = await mkdtemp(join(cache, "model-emulation-build-"))
  roots.push(root)
  const entry = join(root, "agent.js")
  await writeFile(entry, [
    `import { defineAgent, runAgent } from ${JSON.stringify(pathToFileURL(join(dist, "index.js")).href)}`,
    `const agent = defineAgent({ driver: { model: "openai/gpt-5.1" } })`,
    `export default agent`,
    `export const answer = () => runAgent(agent, { prompt: "hello" })`,
  ].join("\n"))
  const outDir = join(root, "dist")
  await build({
    configFile: false,
    define: host === "Nitro" ? { "import.meta.dev": "false" } : {},
    logLevel: "silent",
    root,
    plugins: [hubAgent({ models: { emulate: { rules: [{ id: "hello", match: { textContains: "hello" }, reply: [{ type: "text", text: "Hi." }] }] } } })],
    ssr: { noExternal: true },
    build: {
      minify: false,
      outDir,
      ssr: entry,
      rolldownOptions: { external: id => id !== "ai" && id !== "@vite-hub/gateways" && !id.startsWith(".") && !isAbsolute(id) && !id.startsWith("file:") && !id.startsWith("\0") },
    },
  })
  const files = await readdir(outDir, { recursive: true })
  const output = (await Promise.all(files.filter(file => /\.m?js$/.test(file)).map(file => readFile(join(outDir, file), "utf8")))).join("\n")
  expect(output).toContain("defineAgent")
  expect(output).toContain("ai.generateText")
  expect(output).not.toContain("ai.embedMany")
  expect(output).not.toContain("AI_NoImageGeneratedError")
  expect(output).not.toMatch(/(?:from|import)\s*\(?\s*["'](?:emulate|@emulators\/[^"']+)["']/)
  expect(output).not.toContain("model-emulation-dev")
  expect(output).not.toContain("@vite-hub/gateways/ai-sdk")
  expect(process.env.VITEHUB_MODELS).toBeUndefined()
  expect(process.env.VITEHUB_EMULATE_URL).toBeUndefined()
}, 120_000)
