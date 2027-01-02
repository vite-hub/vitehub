import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { normalizeCapabilities } from "../src/capability-runtime.ts"
import { otlp } from "../src/capabilities/otlp.ts"
import { discoverAgentDefinitions, runnerAgentOptions } from "../src/discovery.ts"
import { defineAgent, runAgent } from "../src/index.ts"
import { setHostRunnerExport } from "../src/internal/observability-host.ts"
import { installRunnerExport } from "../src/observability/host.ts"
import { createAgentInspectionMetadata } from "../src/workspace-agent.ts"
import { tempDir } from "./support/temp-dir-g.ts"

const learner = `import { hostname } from "node:os"
import { defineAgent } from "vite-hub/agent"
export default defineAgent({ name: "learner", description: "Learns from the sessions.", runner: "home", driver: { run: () => hostname() } })
`
const support = `import { defineAgent } from "vite-hub/agent"
export default defineAgent({ driver: { run: () => "ok" } })
`

async function project(files: Record<string, string>) {
  const root = await tempDir("vitehub-agent-runner-")
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), source)
  }
  return () => discoverAgentDefinitions({ mode: "server-agents", scanDirs: [join(root, "server")] })
}

afterEach(() => {
  vi.unstubAllEnvs()
  setHostRunnerExport(undefined)
})

describe("Agent discovery with a runner", () => {
  const files = { "server/agents/learner.ts": learner, "server/agents/support.ts": support }

  it("keeps the Agent of a runner in the app, and stands in for it", async () => {
    const definitions = (await project(files))()
    expect(definitions.map(({ name, runner }) => ({ name, runner }))).toEqual([{ name: "learner", runner: "home" }, { name: "support", runner: undefined }])
    expect(runnerAgentOptions(definitions[0]!)).toEqual({ description: "Learns from the sessions.", driver: "external", name: "learner", runner: "home" })
  })

  it("keeps only the Agents of the runner in its build", async () => {
    const discover = await project({ ...files, "server/agents/other.ts": learner.replace("\"home\"", "\"office\"") })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(discover()).toEqual([expect.objectContaining({ name: "learner" })])
    expect(discover()[0]).not.toHaveProperty("runner")
  })

  it.each(["process.env.RUNNER", "\"Home Server\"", "\"\""])("rejects runner: %s", async (runner) => {
    const discover = await project({ "server/agents/learner.ts": learner.replace("\"home\"", runner) })
    expect(discover).toThrow(expect.objectContaining({ code: "AGENT_RUNNER_INVALID" }))
  })
})

it("fails runAgent() in the app with the name of the runner", async () => {
  const agent = defineAgent({ driver: "external", name: "learner", runner: "home" })
  expect(createAgentInspectionMetadata(agent).config?.driver).toMatchObject({ kind: "external", runner: "home" })
  const [error] = await runAgent(agent, { prompt: "Learn." })
  expect(error).toMatchObject({ code: "AGENT_RUN_FAILED", cause: { code: "AGENT_RUNNER_RUN", message: expect.stringContaining("\"home\"") } })
})

describe("the run export of a runner", () => {
  it("adds otlp() to each Agent and keeps the one that an Agent has", () => {
    vi.stubEnv("VITEHUB_OTLP_INGEST_TOKEN", "token")
    installRunnerExport({ endpoint: "https://app.example.com/_vitehub/otlp" })
    expect(normalizeCapabilities([]).map(capability => capability.id)).toEqual([otlp({ endpoint: "https://app.example.com" }).id])
    const own = otlp({ endpoint: "https://traces.example.com" })
    const capabilities = normalizeCapabilities([own])
    expect(capabilities).toHaveLength(1)
    expect(capabilities[0]?.id).toBe(own.id)
  })

  it("warns and exports nothing without the token of the app", () => {
    vi.stubEnv("VITEHUB_OTLP_INGEST_TOKEN", "")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    installRunnerExport({ endpoint: "https://app.example.com/_vitehub/otlp" })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("VITEHUB_OTLP_INGEST_TOKEN is not set"))
    expect(normalizeCapabilities([])).toEqual([])
    warn.mockRestore()
  })
})
