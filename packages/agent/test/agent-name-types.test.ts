import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { renderAgentNameTypes } from "../src/internal/agent-name-types.ts"
import { writeAgentNameTypes } from "../src/vite.ts"

describe("renderAgentNameTypes", () => {
  it("declares each discovered Agent name once, sorted", () => {
    expect(renderAgentNameTypes([{ name: "support" }, { name: "assistant" }, { name: "support" }])).toBe([
      "declare global {",
      "  interface ViteHubAgentRegistry {",
      '    "assistant": true',
      '    "support": true',
      "  }",
      "}",
      "",
      "export {}",
      "",
    ].join("\n"))
  })

  it("declares an empty registry without Agents, so any name type checks", () => {
    expect(renderAgentNameTypes([])).toContain("interface ViteHubAgentRegistry {\n  }")
  })

  it("declares inline Agent Channels as Channel names with Chat SDK send options", () => {
    expect(renderAgentNameTypes([{ name: "support" }], ["slack", "discord", "slack"])).toContain([
      "  interface ViteHubChannelDefinitionModules {",
      '    "discord": { default: { adapter: import("@vite-hub/channels/adapters").ChatConnector } }',
      '    "slack": { default: { adapter: import("@vite-hub/channels/adapters").ChatConnector } }',
      "  }",
    ].join("\n"))
  })
})

describe("writeAgentNameTypes", () => {
  it("reads inline Channel keys without running the Agent and skips Channels that a file defines", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-channel-names-"))
    try {
      await mkdir(join(root, "server/agents"), { recursive: true })
      await mkdir(join(root, "server/channels"), { recursive: true })
      await writeFile(join(root, "server/agents/support.ts"), [
        'import { defineAgent } from "@vite-hub/agent"',
        'import { createSlackAdapter } from "@chat-adapter/slack"',
        "export default defineAgent({",
        '  model: "openai/gpt-5-mini",',
        "  channels: { slack: createSlackAdapter(), \"team-chat\": createSlackAdapter(), telegram: createSlackAdapter() },",
        "})",
      ].join("\n"))
      await writeFile(join(root, "server/channels/telegram.ts"), [
        'import { defineChannel } from "@vite-hub/channels"',
        "export default defineChannel({ adapter: { send: async () => ({}) } })",
      ].join("\n"))
      await writeAgentNameTypes({ projectRoot: root, rootDir: root })
      const types = await readFile(join(root, ".vitehub/types/agents.d.ts"), "utf8")
      expect(types).toContain('"slack": { default: { adapter:')
      expect(types).toContain('"team-chat": { default: { adapter:')
      expect(types).not.toContain('"telegram"')
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})
