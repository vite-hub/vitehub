import { describe, expect, it } from "vitest"
import { z } from "zod"

import { claudeCodeDriver, codexDriver, defineAgent, runAgentTrigger } from "../src/index.ts"
import { channelAdapter, teams, telegram } from "../src/channels.ts"
import { resolveAgentHealth } from "../src/health.ts"
import { channelDriverAgents } from "../src/internal/channel-driver.ts"
import { createAgentInspectionMetadata } from "../src/workspace-agent.ts"

import type { AgentRuntimeContext } from "../src/index.ts"

const runtime: AgentRuntimeContext = {
  memo: (_key, create) => create(),
  runtime: "unknown",
  waitUntil: () => undefined,
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function chatMessage(channelId: string) {
  return {
    messages: [{ id: "1", parts: [{ text: "hello", type: "text" as const }], role: "user" as const }],
    run: { channelId, origin: channelId, runId: `${channelId}:1`, threadId: `${channelId}:1` },
  }
}

async function textOf(result: unknown): Promise<unknown> {
  return typeof result === "object" && result !== null && "text" in result ? result.text : result
}

describe("Channel Driver", () => {
  it("runs the Invocations of its Channel with the Channel Driver and the others with the Agent Driver", async () => {
    const agent = defineAgent({
      channels: {
        support: telegram({ driver: { run: () => "channel" } }),
        web: telegram(),
      },
      driver: { run: () => "agent" },
    })

    expect(await textOf(await runAgentTrigger(agent, runtime, "chat.message", chatMessage("support")))).toBe("channel")
    expect(await textOf(await runAgentTrigger(agent, runtime, "chat.message", chatMessage("web")))).toBe("agent")
  })

  it("does not start the Agent provider for a Channel with another Driver", async () => {
    const agent = defineAgent({
      channels: { support: telegram({ driver: { run: () => "channel" } }) },
      driver: codexDriver({ launch: { command: "codex-that-does-not-exist" } }),
    })

    expect(await textOf(await runAgentTrigger(agent, runtime, "chat.message", chatMessage("support")))).toBe("channel")
  })

  it("rejects a Channel schema that would change the Agent output contract", () => {
    expect(() => defineAgent({
      channels: { support: telegram({ driver: { output: { schema: z.number() }, run: () => 42 } }) },
      driver: { output: { schema: z.object({ answer: z.string() }) }, run: () => ({ answer: "agent" }) },
    })).toThrow(expect.objectContaining({ code: "AGENT_CHANNEL_DRIVER_OUTPUT" }))
  })

  it("uses the Agent output schema and finish hook when the Channel switches Driver kinds", async () => {
    const answers: string[] = []
    const agent = defineAgent({
      channels: { support: telegram({ driver: { run: () => ({ answer: "channel" }) } }) },
      driver: { model: "openai/gpt-5.4", output: { schema: z.object({ answer: z.string() }) } },
      hooks: { "agent:finish": ({ result }) => { if (result) answers.push(result.answer) } },
    })

    await runAgentTrigger(agent, runtime, "chat.message", chatMessage("support"))
    expect(answers).toEqual(["channel"])
  })

  it("passes `driver` through a built-in adapter and through channelAdapter", () => {
    const driver = claudeCodeDriver({ model: "claude-opus-5-5" })
    const agent = defineAgent({
      channels: {
        teams: teams({ driver }),
        hook: channelAdapter("hook", { driver, kind: "webhook" } as never),
      },
      driver: codexDriver(),
    })

    expect(agent.channels?.teams?.driver).toBe(driver)
  })

  it("keeps the Channel Driver of an inherited Channel under extends", async () => {
    const base = defineAgent({
      channels: { support: telegram({ driver: { run: () => "channel" } }) },
      driver: { run: () => "agent" },
    })
    const child = defineAgent({ extends: base, name: "child" })

    expect(await textOf(await runAgentTrigger(child, runtime, "chat.message", chatMessage("support")))).toBe("channel")
  })

  it("replaces the Agent Driver when the kind differs and inherits its instructions", () => {
    const agent = defineAgent({
      channels: { support: telegram({ driver: claudeCodeDriver({ model: "claude-opus-5-5" }) }) },
      driver: codexDriver({ instructions: "Answer in one line." }),
    })

    const [{ agent: channelAgent }] = channelDriverAgents(agent)
    // SAFETY: Agent Definitions hold their settings in this private field.
    const settings = (channelAgent as { __vitehubAgentSettings: { driver: Record<string, unknown> } }).__vitehubAgentSettings
    expect(settings.driver).toMatchObject({ instructions: "Answer in one line.", kind: "claude-code", model: "claude-opus-5-5" })
    expect(createAgentInspectionMetadata(agent).config).toMatchObject({
      channelDrivers: { support: { kind: "provider", provider: { model: "claude-opus-5-5", provider: "claude-code" } } },
      driver: { kind: "provider", provider: { provider: "codex" } },
    })
  })

  it("merges a Channel Driver of the same kind into the Agent Driver", () => {
    const agent = defineAgent({
      channels: { support: telegram({ driver: codexDriver({ capacity: { concurrency: 3 } }) }) },
      driver: codexDriver({ capacity: { concurrency: 1, queue: { maxPending: 5 } } }),
    })

    expect(createAgentInspectionMetadata(agent).config?.channelDrivers?.support?.capacity).toMatchObject({ concurrency: 3, queue: { maxPending: 5 } })
  })

  it("replaces a provider with a Channel model Driver and inherits instructions", () => {
    const agent = defineAgent({
      channels: { support: telegram({ driver: { model: "openai/gpt-5.4" } }) },
      driver: codexDriver({ instructions: "Be brief.", model: "gpt-5.4" }),
    })

    const [{ agent: channelAgent }] = channelDriverAgents(agent)
    expect(channelAgent).toHaveProperty("__vitehubAgentSettings.driver", { instructions: "Be brief.", model: "openai/gpt-5.4" })
  })

  it("merges capacity options for custom run Drivers", () => {
    const agent = defineAgent({
      channels: { support: telegram({ driver: { capacity: { concurrency: 3 }, run: () => "channel" } }) },
      driver: { capacity: { concurrency: 1, queue: { maxPending: 5 } }, run: () => "agent" },
    })

    expect(createAgentInspectionMetadata(agent).config?.channelDrivers?.support?.capacity).toMatchObject({ concurrency: 3, queue: { maxPending: 5 } })
  })

  it("composes every Channel Driver with the Agent Driver, not with a sibling", () => {
    const agent = defineAgent({
      channels: {
        codex: telegram({ driver: codexDriver({ reasoningEffort: "medium" }) }),
        claude: telegram({ driver: claudeCodeDriver() }),
      },
      driver: codexDriver({ model: "gpt-5.4" }),
    })

    expect(createAgentInspectionMetadata(agent).config?.channelDrivers).toMatchObject({
      claude: { provider: { provider: "claude-code" } },
      codex: { provider: { model: "gpt-5.4", provider: "codex", reasoningEffort: "medium" } },
    })
  })

  it("rejects an external Channel Driver", () => {
    expect(() => defineAgent({
      channels: { support: telegram({ driver: "external" as never }) },
      driver: { run: () => "agent" },
    })).toThrow(/external/)
  })

  it("admits Invocations per Driver", async () => {
    const agentHold = deferred()
    const channelHold = deferred()
    const agent = defineAgent({
      channels: { support: telegram({ driver: { capacity: { concurrency: 1 }, run: async () => { await channelHold.promise; return "channel" } } }) },
      driver: { capacity: { concurrency: 1 }, run: async () => { await agentHold.promise; return "agent" } },
    })

    const agentRun = runAgentTrigger(agent, runtime, "chat.message", chatMessage("other"))
    const channelRun = runAgentTrigger(agent, runtime, "chat.message", chatMessage("support"))
    await new Promise(resolve => setTimeout(resolve, 20))
    const config = createAgentInspectionMetadata(agent).config
    expect(config?.driver.capacity).toMatchObject({ active: 1, pending: 0 })
    expect(config?.channelDrivers?.support?.capacity).toMatchObject({ active: 1, pending: 0 })
    agentHold.resolve()
    channelHold.resolve()
    await Promise.all([agentRun, channelRun])
  })

  it("shares one capacity pool between Channels that pass the same Driver object", async () => {
    const hold = deferred()
    const driver = { capacity: { concurrency: 1, queue: { maxPending: 1 } }, run: async () => { await hold.promise; return "channel" } }
    const agent = defineAgent({
      channels: { one: telegram({ driver }), two: telegram({ driver }) },
      driver: { run: () => "agent" },
    })

    const first = runAgentTrigger(agent, runtime, "chat.message", chatMessage("one"))
    const second = runAgentTrigger(agent, runtime, "chat.message", chatMessage("two"))
    await new Promise(resolve => setTimeout(resolve, 20))
    const channelDrivers = createAgentInspectionMetadata(agent).config?.channelDrivers
    expect(channelDrivers?.one?.capacity).toMatchObject({ active: 1, pending: 1 })
    expect(channelDrivers?.two?.capacity).toMatchObject({ active: 1, pending: 1 })
    hold.resolve()
    await Promise.all([first, second])
  })

  it("reports each Channel Driver in health", async () => {
    const agent = defineAgent({
      channels: { support: telegram({ driver: claudeCodeDriver({ model: "claude-opus-5-5" }) }) },
      driver: codexDriver(),
    })

    const report = await resolveAgentHealth(agent)
    expect(report.driver).toMatchObject({ kind: "provider", provider: "codex" })
    expect(report.channels?.support?.driver).toMatchObject({ kind: "provider", provider: "claude-code" })
  })
})
