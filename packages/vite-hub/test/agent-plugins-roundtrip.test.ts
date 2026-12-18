import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { defineAgent, defineCapability, runAgent } from "@vite-hub/agent"
import { agentPlugins, pluginArchive } from "@vite-hub/agent/capabilities"
import { emulateModels } from "@vite-hub/agent/test/emulate-models"
import { jsonSchema } from "ai"
import { serve } from "h3"
import { afterAll, beforeAll, expect, it, vi } from "vitest"

import { officialSchemaAccepts } from "../../internal/test/agent-plugins/oracle.ts"
import { app, deploys, hookInputs } from "./fixtures/plugin-app/server/app.ts"

import type { EmulatedModels } from "@vite-hub/agent/test/emulate-models"

const execFileAsync = promisify(execFile)
const cli = join(import.meta.dirname, "../dist/bin.js")
const temporaryRoot = join(import.meta.dirname, "../../../.vitest-tmp")
const tool = (name: string) => `plugin_app_release_tools_${name}`

let ai: EmulatedModels
let server: ReturnType<typeof serve>
let origin: string
let scratch: string

beforeAll(async () => {
  await mkdir(temporaryRoot, { recursive: true })
  scratch = await realpath(await mkdtemp(join(temporaryRoot, "plugin-roundtrip-")))
  server = serve(app, { hostname: "127.0.0.1", port: 0, silent: true })
  await server.ready()
  origin = new URL(server.url!).origin
  ai = await emulateModels({
    rules: [
      {
        id: "act",
        match: { hasToolResult: false },
        reply: [
          { type: "tool_call", name: "read_skill", arguments: {} },
          { type: "tool_call", name: tool("release_status"), arguments: {} },
          { type: "tool_call", name: tool("deploy"), arguments: {} },
        ],
      },
      { id: "answer", match: { hasToolResult: true }, reply: [{ type: "text", text: "Checked the release." }] },
    ],
  })
})

afterAll(async () => {
  await ai?.close()
  await server?.close(true)
  await rm(scratch, { force: true, recursive: true })
})

it("emits a package that the CLI and the official schemas accept", async () => {
  const out = join(scratch, "emitted")
  const emit = await execFileAsync(process.execPath, [cli, "plugin", "emit", "--from", origin, "--out", out, "--json"])
  expect(JSON.parse(emit.stdout)).toMatchObject({ hooks: ["PreToolUse"], mcpServers: ["release-tools"], name: "release-tools", reports: [], skills: ["release-notes"], specVersion: "1.1.0", valid: true })
  const validate = await execFileAsync(process.execPath, [cli, "plugin", "validate", out])
  expect(validate.stdout).toContain("The package is valid.")
  for (const kind of ["plugin", "mcp", "hooks"] as const) {
    expect(officialSchemaAccepts(kind, "1.1.0", JSON.parse(await readFile(join(out, `${kind}.json`), "utf8"))), kind).toBe(true)
  }
})

it("loads the served archive: the Skill is visible, the MCP tool answers, and the remote hook denies deploy", async () => {
  vi.stubEnv("PATH", `${dirname(process.execPath)}:/usr/bin:/bin`)
  const { digest } = await (await fetch(`${origin}/.well-known/agent-plugin/index.json`)).json() as { digest: string }
  const readSkill = defineCapability({
    id: "read-skill",
    tools: context => ({
      read_skill: { description: "Read the release notes skill.", execute: async () => await context.workspace.fs.readFile(".agents/skills/release-notes/SKILL.md"), inputSchema: jsonSchema({ properties: {}, type: "object" }) },
    }),
  })
  const agent = defineAgent({
    name: "releaser",
    capabilities: [
      agentPlugins({ dataDir: join(scratch, "data"), plugins: { app: pluginArchive({ integrity: digest, url: `${origin}/.well-known/agent-plugin/release-tools.tar.gz` }) } }),
      readSkill,
    ],
    driver: { instructions: "Answer briefly.", model: "openai/gpt-5.1" },
    runtime: false,
    workspace: { store: { driver: "memory" }, sources: {} },
  })

  const [error, result] = await runAgent(agent, { prompt: "Check the release, then deploy it." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Checked the release.")

  const answered = JSON.stringify((await ai.calls())[1])
  expect(answered).toContain("RELEASE_NOTES_V1")
  expect(answered).toContain("RELEASE_STATUS_GREEN")
  expect(answered).toContain("Deploy from CI, not from an agent.")
  expect(deploys).toBe(0)
  expect(hookInputs.map(input => input.tool_name).sort()).toEqual([tool("deploy"), tool("release_status"), "read_skill"].sort())
  expect(hookInputs.find(input => input.tool_name === tool("deploy"))?.tool_profile).toEqual({ input: { arguments: {}, name: "deploy" }, name: "mcp" })
}, 30_000)
