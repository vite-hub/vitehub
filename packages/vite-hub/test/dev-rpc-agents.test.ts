import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { describe, expect, it, onTestFinished } from "vitest"
import { createServer, type PluginOption } from "vite"
import { callOperation } from "@vite-hub/internal/operations"
import { vitehub } from "vite-hub"
import { tempDir } from "./support/temp-dir.ts"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const execFileAsync = promisify(execFile)

const probe = `
const { resolveConfig } = await import(process.argv[3])
const { vitehub } = await import(process.argv[2])
await resolveConfig({
  configFile: false,
  logLevel: "silent",
  root: process.cwd(),
  plugins: [vitehub({ host: "node", agent: true })],
}, "serve")
process.exit(0)
`

describe("dev RPC without the Console", () => {
  it("serves project operations when Agents use separate journals", async () => {
    const definition = 'import { defineAgent } from "vite-hub/agent"\n'
    const root = await tempDir(".dev-rpc-separate-journals-", {
      "package.json": JSON.stringify({ name: "journal-test", type: "module" }),
      "server/agents/shared.ts": `${definition}export default defineAgent({ driver: { run: () => "done" } })\n`,
      "server/agents/separate.ts": `${definition}export default defineAgent({ driver: { run: () => "done" }, invocations: "memory" })\n`,
    }, { nodeModules: true, parent: import.meta.dirname })
    const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => PluginOption }
    const server = await createServer({
      configFile: false,
      logLevel: "silent",
      plugins: [vitehub({ host: "node", agent: { invocations: "memory" } }), nitro()],
      root,
      server: { hmr: false, host: "127.0.0.1", port: 0 },
    })
    onTestFinished(() => server.close())
    await server.listen()
    const target = { env: {}, roots: [root], url: server.resolvedUrls!.local[0]! }
    await expect(callOperation(target, "project.get", {})).resolves.toMatchObject({ ok: true, output: { name: "journal-test" } })
    await expect(callOperation(target, "invocations.list", {})).resolves.toMatchObject({ failure: { code: "VITE_HUB_R0047" }, ok: false })
    await expect(callOperation(target, "env.get", {})).resolves.toMatchObject({
      ok: true,
      output: {
        entries: expect.arrayContaining([
          expect.objectContaining({ path: "env.server.vitehub.trustProxy", names: ["VITEHUB_TRUST_PROXY"], required: false }),
          expect.objectContaining({ path: "env.server.github.token", names: ["VITEHUB_GITHUB_TOKEN", "FORGES_GITHUB_TOKEN"], required: false, secret: true }),
        ]),
      },
    })
  }, 90_000)

  it("installs the Agent Definitions and their journal, so `vitehub agent` commands work", async () => {
    const root = await tempDir("vitehub-dev-rpc-agents-", {
      "probe.mjs": probe,
      "package.json": '{"type":"module"}\n',
      "server/agents/greeter.ts": "export default {}\n",
    })
    const entry = pathToFileURL(join(packageRoot, "dist/index.js")).href
    await execFileAsync(process.execPath, [join(root, "probe.mjs"), entry, import.meta.resolve("vite")], { cwd: root, timeout: 60_000 })
    const appModule = await readFile(join(root, ".vitehub/nitro/console/app-dev.mjs"), "utf8")
    expect(appModule).toContain("installConsoleAgentDefinitions([")
    expect(appModule).toContain("allowSeparateJournals: true")
    expect(appModule).toContain("server/agents/greeter.ts")
    expect(appModule).toMatch(/installConsoleSections\([^)]*"agents"/)
  }, 90_000)
})
