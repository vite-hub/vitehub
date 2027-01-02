import { readdir, readFile } from "node:fs/promises"
import { resolve } from "node:path"

import { expect, it } from "vitest"

import * as capabilities from "../src/capabilities.ts"
import { capabilitiesWithoutDeclaredWebhookPaths } from "../src/discovery.ts"

const otherExports = [
  "agentChatContextKey", "audioBytes", "chat", "createPapercutDelivery", "createPapercutIndex", "createPapercutReporter", "createTranscription",
  "elevenLabsScribe", "getAgentChatContext", "getMcpWarnings", "getPluginReports", "getTranscriptionResults", "modelsDevPricing", "nodeRuntimeResources",
  "operationToolName", "pluginArchive", "posthogPapercuts", "streamTranscription", "workspaceJsonlMemoryStore",
]
const requiredOptions: Record<string, object> = {
  access: { workspace: { resolve: { all: true, role: "admin", scope: "all" } } },
  agentPlugins: { plugins: {} },
  budget: { tokens: 1 },
  channelDelivery: { channel: { send: () => [] }, options: {} },
  email: { from: "agent@example.com" },
  fetch: { tools: { status: { request: { url: "https://example.com" } } } },
  forms: { expense: { "~standard": { validate: () => ({ value: {} }), vendor: "test", version: 1 } } },
  inputCommands: { commands: {} },
  mcp: { servers: {} },
  memory: { stores: {} },
  openapi: { operations: ["status"], spec: {} },
  operations: { include: ["*"] },
  otlp: { endpoint: "https://example.com" },
  papercuts: { report: () => {} },
  quotas: { runs: "runs" },
  rateLimit: { limiter: { limit: () => ({ allowed: true }) } },
  sandbox: { commands: ["node"] },
  transcribe: { execute: () => "text" },
  webSearch: { mode: "tool", provider: "exa" },
}

it("puts every Capabilities export on the list without webhooks or outside it", () => {
  expect([...capabilitiesWithoutDeclaredWebhookPaths, ...otherExports].sort()).toEqual(Object.keys(capabilities).sort())
})

it.each([...capabilitiesWithoutDeclaredWebhookPaths])("%s() declares no trigger, and no option adds one", (name) => {
  const create: unknown = Reflect.get(capabilities, name)
  if (typeof create !== "function") throw new Error(`${name} is not a function`)
  const withOptions = (extra: object): unknown => Reflect.apply(create, undefined, [{ ...requiredOptions[name], ...extra }])
  const withWebhookOptions = () => {
    const webhooks = [{ path: "/api/hook" }]
    try {
      return withOptions({ capabilities: [capabilities.chat()], triggers: { webhook: { invoke: () => {}, webhooks } }, webhooks })
    }
    catch {
      return {}
    }
  }
  for (const capability of [withOptions({}), withWebhookOptions()]) {
    expect(capability).toBeTypeOf("object")
    expect(capability).not.toHaveProperty("triggers")
    expect(capability).not.toHaveProperty("capabilities")
  }
})

it("keeps triggers out of the source of every listed Capability", async () => {
  const root = resolve(import.meta.dirname, "../src/capabilities")
  const files = (await readdir(root, { recursive: true })).filter(path => path.endsWith(".ts"))
  expect(files).toContain("usage.ts")
  for (const file of files) expect(await readFile(resolve(root, file), "utf8"), file).not.toMatch(/\btriggers\b/)
})
