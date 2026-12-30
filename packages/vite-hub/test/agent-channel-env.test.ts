import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { resolveConfig } from "vite"
import { beforeEach, expect, it, onTestFinished, vi } from "vitest"

import { env, hubEnv } from "@vite-hub/env/vite"
import { agentChannelEnvPlugin } from "../src/agent-channel-env.ts"
import { assertFeaturePackages } from "../src/internal/optional-owners.ts"
import { tempDir } from "./support/temp-dir.ts"

import type { Plugin } from "vite"

vi.mock("../src/internal/optional-owners.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/internal/optional-owners.ts")>()
  return { ...original, assertFeaturePackages: vi.fn() }
})

beforeEach(() => vi.mocked(assertFeaturePackages).mockClear())

function postHubEnv(options?: Parameters<typeof hubEnv>[0]): Plugin {
  const envPlugin = hubEnv(options)
  const configHook = envPlugin.config
  if (!configHook) throw new Error("Expected the Server Env config hook")
  envPlugin.config = { order: "post", handler: "handler" in configHook ? configHook.handler : configHook }
  return envPlugin as Plugin
}

it("adds canonical sources for discovered gateway and Channel fields", async () => {
  const root = await tempDir("vitehub-gateway-canonical-", {
    "server/agents/support.ts": [
      'import { codexDriver, defineAgent } from "vite-hub/agent"',
      'import { cliproxy, cloudflareAccess } from "vite-hub/gateways"',
      'import { telegram } from "vite-hub/channels/adapters"',
      'export default defineAgent({ driver: codexDriver({ gateway: cliproxy({ headers: cloudflareAccess() }) }), channels: { telegram: telegram() } })',
    ].join("\n"),
  })
  await resolveConfig({ root, configFile: false, plugins: [agentChannelEnvPlugin(), postHubEnv()] }, "build")
  const description = await readFile(join(root, ".vitehub", "env", "description.mjs"), "utf8")
  expect(description).toContain("VITEHUB_CLIPROXY_API_KEY")
  expect(description).toContain("VITEHUB_CLOUDFLARE_ACCESS_CLIENT_SECRET")
  expect(description).toContain("VITEHUB_TELEGRAM_BOT_TOKEN")
  const { describeServerEnv } = await import(join(root, ".vitehub", "env", "description.mjs")) as { describeServerEnv: () => { entries: { path?: string, description?: string }[] } }
  const entries = describeServerEnv().entries
  expect(entries.length).toBeGreaterThan(0)
  expect(entries.filter(entry => !entry.description).map(entry => entry.path)).toEqual([])
  const server = await readFile(join(root, ".vitehub", "env", "server.mjs"), "utf8")
  expect(server).toContain("VITEHUB_CLIPROXY_API_KEY")
  expect(server).toContain("CLIPROXY_API_KEY")
  expect(assertFeaturePackages).not.toHaveBeenCalled()
})

it("declares only the Slack names that the adapter reads, beside a flat app declaration", async () => {
  const root = await tempDir("vitehub-slack-env-", {
    "server/agents/support.ts": [
      'import { createSlackAdapter } from "@chat-adapter/slack"',
      'import { defineAgent } from "vite-hub/agent"',
      'import { slack } from "vite-hub/channels/adapters"',
      'export default defineAgent({ channels: { slack: slack({ adapter: createSlackAdapter() }) } })',
    ].join("\n"),
  })
  await resolveConfig({ root, configFile: false, plugins: [agentChannelEnvPlugin(), postHubEnv({ server: { slackBotToken: env({ secret: true }) } })] }, "build")
  const description = await readFile(join(root, ".vitehub", "env", "description.mjs"), "utf8")
  expect(description).toContain("SLACK_SIGNING_SECRET")
  expect(description).not.toContain("VITEHUB_SLACK_SIGNING_SECRET")
})

it.each([
  ["a github() Channel", 'import { github } from "vite-hub/channels/adapters"', "channels: { github: github() }"],
  ["the forge() Capability", 'import { forge } from "vite-hub/agent/capabilities"', 'capabilities: [forge({ repositories: ["acme/web"] })]'],
])("asks for @vite-hub/forge when an Agent uses %s", async (_name, importLine, option) => {
  const root = await tempDir("vitehub-forge-feature-", {
    "server/agents/reviewer.ts": [
      'import { defineAgent } from "vite-hub/agent"',
      importLine,
      `export default defineAgent({ driver: { model: "openai/gpt-5.1-mini" }, ${option} })`,
    ].join("\n"),
  })
  await resolveConfig({ root, configFile: false, plugins: [agentChannelEnvPlugin()] }, "build")
  expect(assertFeaturePackages).toHaveBeenCalledWith(["forge"])
})

it.each([
  ["agent.channels.simulate", { simulate: true }, undefined],
  ["VITEHUB_CHANNELS=simulate", {}, "simulate"],
])("lets a dev server with %s run a Telegram Channel without its bot token", async (_name, options, variable) => {
  const root = await tempDir("vitehub-simulated-channel-env-", {
    "server/agents/chat.ts": [
      'import { defineAgent } from "vite-hub/agent"',
      'import { telegram } from "vite-hub/channels/adapters"',
      'export default defineAgent({ driver: { model: "openai/gpt-5.1-mini" }, channels: { telegram: telegram({ mode: "webhook" }) } })',
    ].join("\n"),
  })
  if (variable) vi.stubEnv("VITEHUB_CHANNELS", variable)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const botToken = async (command: "build" | "serve") => {
    await resolveConfig({ root, configFile: false, plugins: [agentChannelEnvPlugin(options), postHubEnv()] }, command)
    const { describeServerEnv } = await import(`${join(root, ".vitehub", "env", "description.mjs")}?${command}`) as { describeServerEnv: () => { entries: { path?: string, required: boolean }[] } }
    return describeServerEnv().entries.find(entry => entry.path?.endsWith("telegram.botToken"))
  }
  expect(await botToken("serve")).toMatchObject({ required: false })
  expect(await botToken("build")).toMatchObject({ required: true })
})
