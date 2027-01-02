import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { setAgentProjectAliases } from "@vite-hub/internal/build/colocated-agent-files"
import { normalizeCapabilities } from "../src/capability-runtime.ts"
import { otlp } from "../src/capabilities/otlp.ts"
import { agentsMayDeclareWebhookPaths, discoverAgentDefinitions, runnerAgentOptions } from "../src/discovery.ts"
import { defineAgent, runAgent } from "../src/index.ts"
import { setHostRunnerExport } from "../src/internal/observability-host.ts"
import { installRunnerExport } from "../src/observability/host.ts"
import { createRunnerAgentImportCheck, discoverAgentDefinitionEntries, hubAgent, prepareRunnerAgentSources } from "../src/vite.ts"
import { discoverStandaloneChannels } from "../src/vite/standalone-channels.ts"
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
  return Object.assign(() => discoverAgentDefinitions({ mode: "server-agents", scanDirs: [join(root, "server")] }), { root })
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

  it("uses project aliases and selects each named export of a shared module", async () => {
    const code = 'export const home = defineAgent({ runner: "home" }); export const office = defineAgent({ runner: "office" })'
    const discover = await project({
      "server/agents/home.ts": 'export { home as default } from "@/shared"',
      "server/agents/office.ts": 'export { office as default } from "@/shared"',
      "lib/shared.ts": code,
    })
    const { root } = discover
    setAgentProjectAliases(root, { "@": join(root, "lib") })
    expect(discover().map(item => item.runner)).toEqual(["home", "office"])
    const transform = hubAgent().vitehub!.agent!.transformAgentDefinition
    const file = join(root, "lib/shared.ts")
    const app = await transform(code, file, { root })
    expect(app?.code).toContain('as "home"')
    expect(app?.code).toContain('as "office"')
    const retained = join(root, "retained.ts")
    await writeFile(retained, code)
    await prepareRunnerAgentSources({ resolve: path => path === file.replaceAll("\\", "/") ? retained : path }, root)
    expect(await readFile(retained, "utf8")).toBe(app?.code)
    vi.stubEnv("VITEHUB_RUNNER", "home")
    const selected = await transform(code, file, { root })
    expect(selected?.code).toContain('defineAgent({ runner: "home" })')
    expect(selected?.code).not.toContain('runner: "office"')
  })

  it("finds the named runner through multiple star exports and a cycle", async () => {
    const discover = await project({
      "server/agents/learner.ts": 'export { learner as default } from "../../barrel"',
      "server/agents/support.ts": 'export { support as default } from "../../barrel"',
      "barrel.ts": 'export * from "./support"; export * from "./learner"; export * from "./helpers"',
      "helpers.ts": "export const helper = 1",
      "support.ts": 'export * from "./barrel"; export const support = defineAgent({})',
      "learner.ts": learner.replace("export default", "export const learner ="),
    })
    expect(discover()[0]?.runner).toBe("home")
    const file = join(discover.root, "barrel.ts")
    const transform = hubAgent().vitehub!.agent!.transformAgentDefinition
    const app = await transform(await readFile(file, "utf8"), file, { root: discover.root })
    expect(app?.code).toContain('from "./support"')
    expect(app?.code).toContain('from "./helpers"')
    expect(app?.code).toContain('"driver":"external"')
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(discover().map(item => item.name)).toEqual(["learner"])
  })

  it("preserves independent helpers beside a runner re-export", async () => {
    const code = 'export { default as remote } from "./learner"; export const helper = 1'
    const { root } = await project({
      "server/agents/learner.ts": 'export { remote as default } from "../../barrel"',
      "barrel.ts": code,
      "learner.ts": learner,
    })
    const app = await hubAgent().vitehub!.agent!.transformAgentDefinition(code, join(root, "barrel.ts"), { root })
    expect(app?.code).toContain("export const helper = 1")
    expect(app?.code).toContain('"driver":"external"')
    expect(app?.code).not.toContain('from "./learner"')
  })

  it("retains Deno runner stubs without named Channels", async () => {
    const { root } = await project({ "server/agents/learner.ts": learner })
    const plugin = hubAgent({ runtime: "deno" })
    if (typeof plugin.configResolved !== "function") throw new Error("Expected configResolved hook")
    await plugin.configResolved.call({} as never, { root } as never)
    const folder = join(root, ".vitehub", "agent")
    const server = await readFile(join(folder, "deno-server.ts"), "utf8")
    const path = server.match(/import \* as agent0 from "([^"]+)"/)?.[1]
    if (!path) throw new Error("Expected a retained Agent import")
    const stub = await readFile(join(folder, path), "utf8")
    expect(stub).toContain('"driver":"external"')
    expect(stub).not.toContain("node:os")
  })

  it.each(["default", "remote"])("keeps a %s runner stub beside a local Agent", async (binding) => {
    const code = `export const local = defineAgent({ driver }); export ${binding === "default" ? "default" : "const remote ="} defineAgent({ runner: "home", driver: machineDriver })`
    const { root } = await project({
      "server/agents/local.ts": 'export { local as default } from "../../shared"',
      "server/agents/remote.ts": `export { ${binding} as default } from "../../shared"`,
      "shared.ts": code,
    })
    const file = join(root, "shared.ts")
    const app = await hubAgent().vitehub!.agent!.transformAgentDefinition(code, file, { root })
    expect(app?.code).toContain("export const local")
    expect(app?.code).toContain(binding === "default" ? "export default" : 'as "remote"')
    expect(app?.code).toContain('"driver":"external"')
    expect(app?.code).not.toContain("machineDriver")
    const retained = join(root, "retained.ts")
    await writeFile(retained, code)
    await prepareRunnerAgentSources({ resolve: path => path === file.replaceAll("\\", "/") ? retained : path }, root)
    expect(await readFile(retained, "utf8")).toBe(app?.code)
  })

  it("removes the remote export without the Agent plugin and rejects shared dependencies", async () => {
    const code = 'export const local = defineAgent({ driver }); export const remote = defineAgent({ runner: "home" })'
    const { root } = await project({
      "server/agents/local.ts": 'export { local as default } from "../../shared"',
      "server/agents/remote.ts": 'export { remote as default } from "../../shared"',
      "shared.ts": code,
    })
    const file = join(root, "shared.ts").replaceAll("\\", "/")
    const check = createRunnerAgentImportCheck(root)
    expect(check(file)).toContain("export const local")
    expect(check(file)).not.toContain("remote")
    await writeFile(file, code.replace("{ driver }", "{ driver: () => remote }"))
    expect(() => check(file)).toThrow("cannot separate Agents")
    await writeFile(file, 'import "node:os"; ' + code)
    expect(() => check(file)).toThrow("cannot separate Agents")
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(() => check(file)).toThrow("cannot separate Agents")
  })

  it.each(['{ runner: "home" }', '{ runner: "office" }', "unknownOptions", "{}"])("checks conditional options with %s", async (other) => {
    const discover = await project({
      "server/agents/learner.ts": `const options = flag ? { runner: "home" } : ${other}; export default defineAgent(options)`,
    })
    if (other !== '{ runner: "home" }') expect(discover).toThrow("one literal runner")
    else {
      expect(discover()[0]?.runner).toBe("home")
      vi.stubEnv("VITEHUB_RUNNER", "home")
      expect(discover()).toHaveLength(1)
    }
  })

  it("keeps helpers from an excluded Agent through a runner barrel", async () => {
    const barrel = 'export * from "./local"; export * from "./remote"'
    const local = 'export const local = defineAgent({ driver }); export const helper = 1'
    const { root } = await project({
      "server/agents/local.ts": 'export { local as default } from "../../barrel"',
      "server/agents/remote.ts": 'export { remote as default } from "../../barrel"',
      "barrel.ts": barrel,
      "local.ts": local,
      "remote.ts": 'export const remote = defineAgent({ runner: "home" })',
    })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    const check = createRunnerAgentImportCheck(root)
    const source = check(join(root, "local.ts").replaceAll("\\", "/"))
    expect(source).toContain("export const helper")
    expect(source).not.toContain("defineAgent")
    expect(check(join(root, "barrel.ts").replaceAll("\\", "/"))).toContain('from "./local"')
  })

  it("keeps unresolved named branches in placement checks", async () => {
    const discover = await project({
      "server/agents/learner.ts": 'import first from "../../first"; import { second } from "../../barrel"; export default flag ? first : second',
      "first.ts": learner,
      "barrel.ts": 'export * from "./other"',
      "other.ts": "export const unrelated = 1",
    })
    expect(discover).toThrow("one literal runner")
  })

  it.each(["home", "office", undefined])("checks imported conditional branches with %s", async (other) => {
    const discover = await project({
      "server/agents/learner.ts": 'import first from "../../first"; import second from "../../second"; export default flag ? first : second',
      "first.ts": learner,
      "second.ts": other ? learner.replace('"home"', JSON.stringify(other)) : support,
    })
    if (other === "home") expect(discover()[0]?.runner).toBe("home")
    else expect(discover).toThrow("one literal runner")
  })

  it.each([
    'export { default } from "../../lib/learner"',
    'import learner from "../../lib/learner"; export { learner as default }',
    'import learner from "../../lib/learner"; const selected = learner; export default selected',
    'import learner from "../../lib/learner"; const first = learner; const second = first; export { second as default }',
    'import { default as learner } from "../../lib/learner"; export default learner',
  ])("uses the placement and metadata of %s", async (entry) => {
    const discover = await project({
      "server/agents/learner.ts": entry,
      "lib/learner.ts": learner,
    })
    expect(discover()[0]).toMatchObject({ name: "learner", runner: "home" })
    expect(runnerAgentOptions(discover()[0]!)).toMatchObject({ description: "Learns from the sessions.", driver: "external" })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(discover()).toEqual([expect.objectContaining({ name: "learner" })])
  })

  it.each([
    'import * as agents from "../../lib/learner"; export default agents.learner',
    'import * as agents from "../../lib/learner"; export default agents["learner"]',
    'export { learner as default } from "../../lib/learner"',
    'import { learner as selected } from "../../lib/learner"; export default selected',
  ])("selects only the named Agent in %s", async (entry) => {
    const discover = await project({
      "server/agents/learner.ts": entry,
      "lib/learner.ts": learner.replace("export default", "export const learner =") + '\nexport default defineAgent({ runner: "office" })',
    })
    expect(discover()[0]).toMatchObject({ name: "learner", runner: "home" })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(discover()).toHaveLength(1)
  })

  it("keeps only the Agents of the runner in its build", async () => {
    const discover = await project({ ...files, "server/agents/other.ts": learner.replace("\"home\"", "\"office\"") })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(discover()).toEqual([expect.objectContaining({ name: "learner" })])
    expect(discover()[0]).not.toHaveProperty("runner")
  })

  it("does not read what the Driver and the Channels of a runner Agent need", async () => {
    const webhook = learner.replace("driver:", "channels: { inbox: { adapter: { webhookPath: '/inbox' } } }, driver:")
    const discover = await project({ "server/agents/learner.ts": webhook })
    expect(agentsMayDeclareWebhookPaths(discover())).toBe(false)
    expect(discoverAgentDefinitionEntries(discover.root)).toEqual([expect.objectContaining({ name: "learner", runner: "home" })])
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(agentsMayDeclareWebhookPaths(discover())).toBe(true)
  })

  it("leaves the Channels of the app out of a runner", async () => {
    const { root } = await project({ ...files, "server/channels/support.ts": `import { defineChannel } from "vite-hub/channels"
import { webhook } from "vite-hub/channels/adapters"
export default defineChannel({ adapter: webhook({ path: "/support", secret: false }) })
` })
    expect(discoverStandaloneChannels(root)).toHaveLength(1)
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(discoverStandaloneChannels(root)).toEqual([])
  })

  it("rejects a runner with an unresolved conditional alternative", async () => {
    const discover = await project({ "server/agents/learner.ts": `import { defineAgent } from "vite-hub/agent"
import importedAgent from "./other"
export default process.env.MODE ? defineAgent({ runner: "home" }) : importedAgent` })
    expect(discover).toThrow(expect.objectContaining({ code: "AGENT_RUNNER_INVALID" }))
  })

  it.each(['runner: "office"', ""])("rejects conditional placement with %s", async (other) => {
    const discover = await project({ "server/agents/learner.ts": `import { defineAgent } from "vite-hub/agent"
export default process.env.MODE ? defineAgent({ runner: "home" }) : defineAgent({ ${other} })` })
    expect(discover).toThrow(expect.objectContaining({ code: "AGENT_RUNNER_INVALID" }))
  })

  it.each(["process.env.RUNNER", "\"Home Server\"", "\"\""])("rejects runner: %s", async (runner) => {
    const discover = await project({ "server/agents/learner.ts": learner.replace("\"home\"", runner) })
    expect(discover).toThrow(expect.objectContaining({ code: "AGENT_RUNNER_INVALID" }))
  })
})

it("fails runAgent() in the app with the name of the runner", async () => {
  const standIn = { driver: "external", name: "learner", runner: "home" } as const
  const agent = defineAgent(standIn)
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
