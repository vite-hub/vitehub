import { spawn, spawnSync } from "node:child_process"
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { join } from "node:path"

import { defineWorkspace } from "@vite-hub/workspace"
import { useWorkspaceFacade } from "@vite-hub/workspace/internal/workspace"
import { registerWorkspace } from "@vite-hub/workspace/test"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { agentPlugins, getPluginReports } from "../src/capabilities.ts"
import { resolveAgentCapabilities } from "../src/capability-runtime.ts"
import { setAgentTelemetryConfiguration } from "../src/internal/agent-telemetry.ts"
import { createAgentEnvIdentity } from "../src/internal/env-identity.ts"
import { pluginRemoteFetch } from "../src/internal/plugin-mcp.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"

import type { ChildProcess } from "node:child_process"

const suite = join(import.meta.dirname, "../../../test/fixtures/agent-plugins/conformance/plugins")
const reporter = join(suite, "agent-plugins-conformance/skills/run-conformance/scripts/report.mjs")
const temporaryRoot = join(import.meta.dirname, "../../../.vitest-tmp")
const plugins = { core: "agent-plugins-conformance-core", recovery: "agent-plugins-conformance-recovery", "invalid-mcp": "agent-plugins-conformance-invalid-mcp" }
const httpServers = new Set(["http", "http-redirect"])
const sseServers = new Set(["sse", "sse-header-precedence", "sse-redirect", "sse-endpoint-origin"])

const notVerified: Record<string, string> = {}

let scratch: string
let httpFixture: ChildProcess

beforeAll(async () => {
  await mkdir(temporaryRoot, { recursive: true })
  scratch = await realpath(await mkdtemp(join(temporaryRoot, "plugin-mcp-")))
  for (const name of Object.values(plugins)) await cp(join(suite, name), join(scratch, "plugins", name), { recursive: true, verbatimSymlinks: true })
  httpFixture = spawn(process.execPath, [join(suite, plugins.core, "dist/serve-http.mjs")], { stdio: ["ignore", "pipe", "inherit"] })
  await new Promise<void>((resolve, reject) => {
    httpFixture.once("error", reject)
    httpFixture.once("exit", code => reject(new Error(`the HTTP fixture exited with status ${code}`)))
    httpFixture.stdout!.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("ready")) resolve()
    })
  })
})

afterAll(async () => {
  httpFixture?.kill()
  await rm(scratch, { force: true, recursive: true })
})

function record(report: string, message: unknown) {
  const result = spawnSync(process.execPath, [reporter, report], { encoding: "utf8", input: JSON.stringify(message) })
  if (result.status !== 0) throw new Error(`report.mjs failed: ${result.stderr}`)
}

function remoteObservation(server: string, message: string | undefined) {
  const kind = httpServers.has(server) ? "mcp-streamable-http" : "mcp-sse"
  if (message === undefined) return { kind, server, evidence: null }
  const classification = /Refused a cross-origin redirect/.test(message)
    ? "redirect-refused"
    : /Endpoint origin does not match connection origin/.test(message) ? "endpoint-refused" : null
  return { kind, server, evidence: { type: "error", message, classification } }
}

describe("plugin MCP servers", () => {
  it("passes every MCP case of the Agent Plugins conformance suite", { timeout: 60_000 }, async () => {
    vi.stubEnv("USER", "vitehub-control-user")
    vi.stubEnv("PATH", `${join(process.execPath, "..")}:/usr/bin:/bin`)
    const capability = agentPlugins({
      dataDir: join(scratch, "data"),
      plugins: Object.fromEntries(Object.entries(plugins).map(([key, name]) => [key, join(scratch, "plugins", name)])),
    })
    const name = `agent-plugins-mcp-${crypto.randomUUID()}`
    const definition = defineWorkspace({ store: { driver: "memory" }, sources: {} })
    registerWorkspace(name, definition)
    const context = createAgentInvocationContextStore()
    await setAgentTelemetryConfiguration(context, { capabilities: [{ id: "agent-plugins" }], driver: { kind: "run" }, runtime: { name: "unknown" } })
    const host = { agentIdentity: createAgentEnvIdentity({ name: "agent" }), capabilities: {}, memo: vi.fn(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: vi.fn() }
    const resolved = await resolveAgentCapabilities({ capabilities: [capability] }, host, {}, useWorkspaceFacade(name, { mode: "write" }) as never, "write", {
      context,
      driverKind: "provider",
      invocationKind: "run",
      workspaceDefinition: { ...definition, name },
    })
    const report = join(scratch, "report.json")
    try {
      record(report, { action: "start" })
      const tools = resolved.tools ?? {}
      const called = new Set<string>()
      for (const tool of Object.values(tools)) {
        const server = String(tool.metadata?.mcpServer).split("/")[1]!
        called.add(server)
        try {
          const result = await tool.execute!({}, {} as never) as { structuredContent: unknown }
          record(report, { action: "record", observation: result.structuredContent })
        }
        catch (error) {
          if (!httpServers.has(server) && !sseServers.has(server)) throw error
          record(report, { action: "record", observation: remoteObservation(server, error instanceof Error ? error.message : String(error)) })
        }
      }
      const reports = getPluginReports(resolved.input)
      for (const server of [...httpServers, ...sseServers].filter(server => !called.has(server))) {
        const failure = reports.find(item => item.plugin === "core" && item.path[1] === server)
        record(report, { action: "record", observation: remoteObservation(server, failure?.message.replace(/^MCP server "[^"]+" could not connect: /, "")) })
      }
      const recoveryServers = JSON.parse(await readFile(join(suite, plugins.recovery, "mcp.json"), "utf8")).mcpServers as Record<string, unknown>
      for (const server of Object.keys(recoveryServers).filter(server => !["recovery-invalid", "recovery-valid"].includes(server) && !called.has(server))) {
        record(report, { action: "record", observation: { kind: "mcp-discovery", server, advertised: false } })
      }
      for (const [skill, marker] of [["conformance-alpha", "APC_ALPHA_V1"], ["conformance-beta", "APC_BETA_V1"], ["conformance-recovery-valid", "APC_RECOVERY_VALID_V1"], ["conformance-invalid-mcp-valid", "APC_INVALID_MCP_VALID_V1"]] as const) {
        if ((await resolved.workspace!.fs.readFile(`.agents/skills/${skill}/SKILL.md`)).includes(marker)) record(report, { action: "record", observation: { kind: "skill", skill, marker } })
      }
      record(report, { action: "record", observation: { kind: "skill-discovery", skill: "conformance-nested", advertised: await resolved.workspace!.fs.exists(".agents/skills/conformance-nested/SKILL.md") } })

      const saved = JSON.parse(await readFile(report, "utf8")) as { results: Array<{ id: string, status: string, detail: string }> }
      const unexpected = saved.results.filter(result => result.status !== (Object.hasOwn(notVerified, result.id) ? "not_verified" : "pass"))
      expect(unexpected).toEqual([])
      expect(reports).toContainEqual(expect.objectContaining({ code: "mcp.server-invalid", path: ["mcpServers", "recovery-cwd-symlink-escape", "cwd"], plugin: "recovery" }))
      expect(reports).toContainEqual(expect.objectContaining({ code: "mcp.server-invalid", path: ["mcpServers", "recovery-command-symlink-posix", "command"], plugin: "recovery" }))
    }
    finally {
      await resolved.close()
    }
  })
})

describe("pluginRemoteFetch", () => {
  function served(status: number) {
    const requests: Array<{ body: string | null, contentType: string | null, method: string, url: string }> = []
    const fetch = vi.fn(async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      const request = new Request(input, init)
      requests.push({ body: init?.body === undefined ? null : String(init.body), contentType: request.headers.get("content-type"), method: request.method, url: request.url })
      return requests.length === 1 ? new Response(null, { headers: { location: "/next" }, status }) : new Response("ok")
    })
    return { fetch: pluginRemoteFetch("https://mcp.example.com/mcp", {}, fetch as typeof globalThis.fetch, new AbortController().signal), requests }
  }
  const post = { body: "{}", headers: { "content-type": "application/json" }, method: "POST" }

  it.each([301, 302, 303])("follows a %i after a POST as a GET without a body", async (status) => {
    const { fetch, requests } = served(status)
    await expect((await fetch("https://mcp.example.com/mcp", post)).text()).resolves.toBe("ok")
    expect(requests[1]).toEqual({ body: null, contentType: null, method: "GET", url: "https://mcp.example.com/next" })
  })

  it.each([307, 308])("follows a %i with the same method and body", async (status) => {
    const { fetch, requests } = served(status)
    await fetch("https://mcp.example.com/mcp", post)
    expect(requests[1]).toEqual({ body: "{}", contentType: "application/json", method: "POST", url: "https://mcp.example.com/next" })
  })

  it.each([300, 304, 305])("returns a %i with a Location as the response", async (status) => {
    const { fetch, requests } = served(status)
    expect((await fetch("https://mcp.example.com/mcp", post)).status).toBe(status)
    expect(requests).toHaveLength(1)
  })
})
