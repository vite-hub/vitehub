import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { env } from "@vite-hub/env"
import { resolveConfig } from "vite"
import { describe, expect, it, vi } from "vitest"

import { normalizeAgentOptions } from "../src/config.ts"
import { agentDeploymentEnv } from "../src/deployment-env.ts"
import { hubAgent } from "../src/vite.ts"

const owners = ["agent"]
const names = (entries: ReturnType<typeof agentDeploymentEnv>) => entries.map(entry => entry.names[0])

describe("agentDeploymentEnv", () => {
  it.each([
    {
      kind: "an inline Agent",
      path: "server/agents/greeting.ts",
      source: `import { defineAgent } from "vite-hub/agent"
export default defineAgent({ runtime: false, driver: { run: () => ({ text: "Hello" }) } })`,
      required: false,
    },
    {
      kind: "an inbound Channel",
      path: "server/channels/builds.ts",
      source: `import { defineChannel } from "@vite-hub/channels"
import { webhook } from "@vite-hub/channels/adapters"
import { defineChannelTrigger } from "@vite-hub/agent/channels"
export default defineChannel({
  adapter: webhook({ signature: "bearer", secret: "HOOKS_SECRET" }),
  on: { webhook: defineChannelTrigger({ invoke: () => Response.json({ received: true }) }) },
})`,
      required: true,
    },
  ])("sets required=$required for the State URL on Vercel with $kind", async ({ path, source, required }) => {
    vi.stubEnv("VITEHUB_HOST", "vercel")
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-deployment-env-"))
    try {
      const file = join(root, path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, source)
      const plugin = hubAgent()
      await resolveConfig({ root, configFile: false, plugins: [plugin] }, "build")
      expect(plugin.api.deploymentEnv({ host: "vercel" })[0]).toEqual({ names: ["VITEHUB_AGENT_STATE_URL"], required, secret: true, hasDefault: false, owners })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("names VITEHUB_AGENT_STATE_URL as optional on a Node server without a state URL", () => {
    const entries = agentDeploymentEnv(normalizeAgentOptions({ routes: { discordGateway: true } }), { host: "node" }, { processDiscordGateway: true })
    expect(entries[0]).toEqual({ names: ["VITEHUB_AGENT_STATE_URL"], required: false, secret: true, hasDefault: false, owners })
    expect(names(entries)).toEqual([
      "VITEHUB_AGENT_STATE_URL",
      "VITEHUB_AGENT_STATE_AUTH_TOKEN",
      "VITEHUB_AGENT_INVOCATIONS_DATABASE_URL",
      "VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN",
      "AI_GATEWAY_API_KEY",
      "VITEHUB_DISCORD_GATEWAY_DURATION_MS",
    ])
    expect(entries.filter(entry => entry.required)).toHaveLength(0)
  })

  it("lets a stateless Agent deploy to Vercel or Netlify without a state URL", () => {
    for (const host of ["vercel", "netlify"] as const) {
      const entries = agentDeploymentEnv(normalizeAgentOptions({}), { host })
      expect(entries[0]).toEqual({ names: ["VITEHUB_AGENT_STATE_URL"], required: false, secret: true, hasDefault: false, owners })
      expect(entries.filter(entry => entry.required)).toEqual([])
    }
  })

  it("keeps VITEHUB_AGENT_STATE_URL optional when the State uses a Postgres Database", () => {
    const entries = agentDeploymentEnv(normalizeAgentOptions({}), { host: "node" }, { requiresState: true, stateDatabase: true })
    expect(entries[0]).toEqual({ names: ["VITEHUB_AGENT_STATE_URL"], required: false, secret: true, hasDefault: true, owners })
    expect(entries.filter(entry => entry.required)).toHaveLength(0)
  })

  it("keeps Agent state in Durable Objects on Cloudflare and names the Discord Gateway route secret", () => {
    const entries = agentDeploymentEnv(normalizeAgentOptions({ routes: { discordGateway: true } }), { host: "cloudflare" }, { requiresState: true })
    expect(names(entries)).toEqual([
      "VITEHUB_AGENT_INVOCATIONS_DATABASE_URL",
      "VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN",
      "AI_GATEWAY_API_KEY",
      "VITEHUB_DISCORD_GATEWAY_SECRET",
      "VITEHUB_DISCORD_GATEWAY_WEBHOOK_URL",
      "VITEHUB_DISCORD_GATEWAY_DURATION_MS",
    ])
    expect(entries.find(entry => entry.names[0] === "VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN")).toEqual({
      names: ["VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN"], required: false, secret: true, hasDefault: false, owners,
    })
    expect(entries.every(entry => !entry.required)).toBe(true)
    // The Discord Gateway route is off by default.
    expect(names(agentDeploymentEnv(normalizeAgentOptions({}), { host: "cloudflare" }))).toEqual(["VITEHUB_AGENT_INVOCATIONS_DATABASE_URL", "VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN", "AI_GATEWAY_API_KEY"])
  })

  it("keeps the state URL optional when the config sets one, and names its token variable, never its value", () => {
    const canary = "canary-token-91fd"
    vi.stubEnv("TURSO_AUTH_TOKEN", canary)
    const options = normalizeAgentOptions({ providers: { state: { driver: "libsql", url: "libsql://agents.example.com", authToken: env({ secret: true, source: env.source(["TURSO_AUTH_TOKEN", "TURSO_FALLBACK_TOKEN"]) }) } }, routes: { discordGateway: false } })
    const entries = agentDeploymentEnv(options, { host: "vercel" }, { requiresState: true })
    expect(entries.slice(0, 3)).toEqual([
      { names: ["VITEHUB_AGENT_STATE_URL"], required: false, secret: true, hasDefault: true, owners },
      { names: ["TURSO_AUTH_TOKEN", "TURSO_FALLBACK_TOKEN"], required: false, secret: true, hasDefault: false, owners },
      { names: ["VITEHUB_AGENT_STATE_AUTH_TOKEN"], required: false, secret: true, hasDefault: false, owners },
    ])
    expect(names(entries)).not.toContain("VITEHUB_DISCORD_GATEWAY_SECRET")
    expect(JSON.stringify(entries)).not.toContain(canary)
    expect(JSON.stringify(entries)).not.toContain("agents.example.com")
  })

  it("names nothing when Agents are off", () => {
    expect(agentDeploymentEnv(normalizeAgentOptions(false), { host: "node" })).toEqual([])
  })
})
