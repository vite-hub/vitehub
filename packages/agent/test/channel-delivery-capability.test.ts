import { MockLanguageModelV3 } from "ai/test"
import { describe, expect, it, vi } from "vitest"
import * as v from "valibot"

import { defineCollection } from "../../source/src/index.ts"
import { runAgentInline, runAgentWithContext, streamAgentInline } from "../src/internal/agent-run.ts"
import { channelAdapter, defineChannelTrigger } from "../src/channels.ts"
import { replayChannel } from "../src/channel-replay.ts"
import { channelDelivery, inputCommands } from "../src/capabilities.ts"
import { defineAgent, defineCapability, runAgent } from "../src/index.ts"
import { resolveAgentInspectionMetadata } from "../src/workspace-agent.ts"
import { createAgentInspectionMetadata } from "../src/workspace-agent.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/invocations.ts"
import { createMessage, getMessageText } from "../src/messages.ts"

import type { AgentCapabilityRuntimeContext, AgentToolSet } from "../src/index.ts"
import type { Message } from "../src/messages.ts"

const schedule = {
  id: "friday-2026-09-25",
  runId: "friday-run",
  scheduledAt: new Date("2026-09-25T15:00:00.000Z"),
}

function createChannel(error?: Error) {
  return {
    name: "teams",
    send: vi.fn(async (_text: string, _options: { recipient: string }) => error
      ? [error, undefined] as [Error, undefined]
      : [undefined, { deliveryId: "delivery-1" }] as [undefined, { deliveryId: string }]),
  }
}

function agentCalling(calls: (tools: AgentToolSet) => Promise<unknown>) {
  return defineAgent({
    name: "bot",
    runtime: false,
    driver: { async run({ tools }) {
      await calls(tools!)
      return "done"
    } },
  })
}

describe("channelDelivery()", () => {
  it.each([
    ["before", "static"], ["after", "static"],
    ["before", "resolved"], ["after", "resolved"],
    ["before", "dynamic"], ["after", "dynamic"],
  ] as const)("rejects a collision when delivery is %s a %s Capability tool", async (order, registration) => {
    const channel = createChannel()
    const execute = vi.fn()
    const run = vi.fn()
    const delivery = channelDelivery({ channel, name: "email_send", options: { recipient: "user:1" }, required: true })
    const tools = { email_send: { name: "email_send", execute } }
    const other = defineCapability(registration === "dynamic"
      ? { id: "other", resolve: context => context.tools.add(tools) }
      : { id: "other", tools: registration === "resolved" ? () => tools : tools })
    const agent = defineAgent({
      runtime: false,
      driver: { run },
      capabilities: order === "before" ? [delivery, other] : [other, delivery],
    })

    const [error, result] = await runAgent(agent, { prompt: "Write" })
    expect(error?.cause).toMatchObject({ code: "CHANNEL_DELIVERY_TOOL_CONFLICT" })
    expect(result).toBeUndefined()
    expect(run).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(channel.send).not.toHaveBeenCalled()
  })

  it.each(["before", "after"] as const)("enforces required delivery %s a handled input command", async (order) => {
    const channel = createChannel()
    const run = vi.fn()
    const delivery = channelDelivery({ channel, options: { recipient: "user:1" }, required: true })
    const commands = inputCommands({ commands: { debug: { call: ({ context }) => context.reply("Handled") } } })
    const agent = defineAgent({
      runtime: false,
      driver: { run },
      capabilities: order === "before" ? [delivery, commands] : [commands, delivery],
    })

    const [error, result] = await runAgent(agent, { prompt: "/debug" })
    expect(error?.cause).toMatchObject({ code: "CHANNEL_DELIVERY_REQUIRED", details: { attempts: 0, tool: "send_message" } })
    expect(result).toBeUndefined()
    expect(run).not.toHaveBeenCalled()
    expect(channel.send).not.toHaveBeenCalled()
  })

  it("allows a handled input command when delivery is optional", async () => {
    const channel = createChannel()
    const run = vi.fn()
    const agent = defineAgent({
      runtime: false,
      driver: { run },
      capabilities: [
        inputCommands({ commands: { debug: { call: ({ context }) => context.reply("Handled") } } }),
        channelDelivery({ channel, options: { recipient: "user:1" } }),
      ],
    })

    const [error, result] = await runAgent(agent, { prompt: "/debug" })
    expect(error).toBeUndefined()
    expect(result?.raw).toBeInstanceOf(Response)
    expect(result?.raw).toMatchObject({ status: 204 })
    expect(run).not.toHaveBeenCalled()
    expect(channel.send).not.toHaveBeenCalled()
  })

  it.each([
    ["before", "toString"], ["after", "toString"],
    ["before", "constructor"], ["after", "constructor"],
  ] as const)("allows delivery %s an ordinary tool with the name %s", async (order, name) => {
    const channel = createChannel()
    const delivery = channelDelivery({ channel, name, options: { recipient: "user:1" }, required: true })
    const other = defineCapability({ id: "other", resolve: context => context.tools.add({ ordinary: { name: "ordinary", execute: () => "done" } }) })
    const agent = defineAgent({
      extends: agentCalling(async tools => {
        await tools[name]!.execute!({ message: "Hello" })
      }),
      capabilities: order === "before" ? [delivery, other] : [other, delivery],
    })

    await expect(runAgent(agent, { prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(channel.send).toHaveBeenCalledWith("Hello", { recipient: "user:1" })
  })

  it("sends through the Channel to the configured recipient once", async () => {
    const channel = createChannel()
    const base = agentCalling(async (tools) => {
      await expect(tools.send_message!.execute!({ message: "  Roast  " })).resolves.toEqual({ deliveryId: "delivery-1", sent: true })
      await expect(tools.send_message!.execute!({ message: "Again" })).rejects.toMatchObject({ code: "CHANNEL_DELIVERY_LIMIT" })
    })
    const agent = defineAgent({
      extends: base,
      name: "friday",
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true })],
    })

    await expect(runAgent(agent, { prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(channel.send).toHaveBeenCalledTimes(1)
    expect(channel.send).toHaveBeenCalledWith("Roast", { recipient: "user:1" })
  })

  it.each(["run", "replay"])("records a dry-run write through %s without sending through the Channel", async (mode) => {
    const channel = createChannel()
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      extends: agentCalling(async tools => {
        await expect(tools.send_message!.execute!({ message: "Draft reply" })).resolves.toMatchObject({ sent: true })
      }),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" } })],
      channels: { mailbox: channelAdapter("mailbox", {
        history: { collection: defineCollection(async () => [{ id: "m1" }], { route: false, cursor: item => item.id, cursorSchema: v.string() }), key: item => item.id },
        triggers: { received: defineChannelTrigger({ invoke: () => ({ input: { prompt: "Write" } }) }) },
      }) },
      invocations,
    })

    if (mode === "replay") await expect(replayChannel(agent, "mailbox", { dryRun: true })).resolves.toMatchObject({ processed: 1, failed: 0 })
    else await expect(runAgent(agent, { dryRun: true, prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(channel.send).not.toHaveBeenCalled()
    const page = await invocations.list()
    const record = page.invocations[0] && await invocations.get(page.invocations[0].id)
    expect(record?.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "agent.channel.delivery.effect", attributes: expect.objectContaining({
        "channel.effect.channel": "teams",
        "channel.effect.content": "Draft reply",
        "channel.effect.skipped": "dry-run",
      }) }),
    ]))
  })

  it.each([false, true])("retains raw drafts separately from formatted deliveries, dryRun=%s", async dryRun => {
    const channel = createChannel()
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      extends: agentCalling(async tools => { await tools.send_message!.execute!({ message: "Raw draft" }) }),
      invocations,
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, format: message => `Formatted: ${message}` })],
    })
    await expect(runAgent(agent, { dryRun, prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    if (dryRun) expect(channel.send).not.toHaveBeenCalled()
    else expect(channel.send).toHaveBeenCalledWith("Formatted: Raw draft", { recipient: "user:1" })
    const page = await invocations.list()
    const record = await invocations.get(page.invocations[0]!.id)
    const effect = record?.observations?.find(observation => observation.name === "agent.channel.delivery.effect")
    expect(effect?.attributes).toMatchObject({ "channel.effect.channel": "teams", "channel.effect.content": "Raw draft" })
    expect(effect?.attributes?.["channel.effect.skipped"]).toBe(dryRun ? "dry-run" : undefined)
  })

  it("fails a required delivery that the Agent never sent", async () => {
    const channel = createChannel()
    const agent = defineAgent({
      extends: agentCalling(async () => {}),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true })],
    })

    const [error, result] = await runAgent(agent, { prompt: "Write" })
    expect(result).toBeUndefined()
    expect(error?.cause).toMatchObject({ code: "CHANNEL_DELIVERY_REQUIRED", message: "[vitehub] The Agent finished without a successful send_message call." })
    expect(channel.send).not.toHaveBeenCalled()
  })

  it("reminds the Agent with its previous answer when a required delivery is skipped", async () => {
    const channel = createChannel()
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const turns: Array<{ messages: Message[], prompt: unknown }> = []
    const agent = defineAgent({
      name: "reminder-bot",
      runtime: false,
      driver: { async run({ input, messages, prompt, tools }) {
        turns.push({ messages, prompt: input.prompt ?? prompt })
        if (turns.length === 1) return { text: "Morning brief", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
        await tools?.send_message?.execute?.({ message: "Morning brief" })
        return { text: "sent", usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } }
      } },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: { instruction: "Send the brief now." } })],
      invocations,
    })

    const usage = { inputTokens: 12, outputTokens: 6, totalTokens: 18 }
    await expect(runAgent(agent, { prompt: "Write the brief" })).resolves.toMatchObject([undefined, { text: "sent", usage, usageRecord: { usage } }])
    expect(turns).toHaveLength(2)
    expect(turns[1]!.messages.map(message => [message.role, getMessageText(message)])).toEqual([
      ["user", "Write the brief"],
      ["assistant", "Morning brief"],
      ["user", "Send the brief now."],
    ])
    expect(turns[1]!.prompt).toBe(turns[1]!.messages)
    expect(channel.send).toHaveBeenCalledExactlyOnceWith("Morning brief", { recipient: "user:1" })
    const page = await invocations.list()
    const record = await invocations.get(page.invocations[0]!.id)
    expect(record?.observations?.filter(observation => observation.name === "agent.channel.delivery.reminder")).toEqual([
      expect.objectContaining({ attributes: expect.objectContaining({
        "capability.id": "channel-delivery.send_message",
        "channel.delivery.reminder.previous.textLength": 13,
        "channel.delivery.reminder.previous.usage.totalTokens": 15,
        "channel.delivery.reminder.tool": "send_message",
        "channel.delivery.reminder.turn": 1,
        "channel.delivery.reminder.turns": 1,
      }) }),
    ])
  })

  it("keeps the full transcript across reminder turns and stops at the turn limit", async () => {
    const channel = createChannel()
    const turns: Message[][] = []
    const agent = defineAgent({
      runtime: false,
      driver: { async run({ messages }) {
        turns.push(messages)
        return `answer ${turns.length}`
      } },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: { turns: 2 } })],
    })

    const [error] = await runAgent(agent, { messages: [createMessage({ role: "user", text: "Write" })] })
    expect(error?.cause).toMatchObject({ code: "CHANNEL_DELIVERY_REQUIRED", details: { attempts: 0, reminders: 2, tool: "send_message" } })
    expect(turns).toHaveLength(3)
    expect(turns[2]!.map(message => [message.role, getMessageText(message)])).toEqual([
      ["user", "Write"],
      ["assistant", "answer 1"],
      ["user", expect.stringContaining("Call send_message now")],
      ["assistant", "answer 2"],
      ["user", expect.stringContaining("Call send_message now")],
    ])
    expect(channel.send).not.toHaveBeenCalled()
  })

  it("reminds a model Driver with the previous final text in the follow-up prompt", async () => {
    const channel = createChannel()
    const response = {
      finishReason: { raw: "stop", unified: "stop" as const },
      usage: { inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 }, outputTokens: { reasoning: 0, text: 1, total: 1 } },
      warnings: [],
    }
    const model = new MockLanguageModelV3({ doGenerate: [
      { ...response, content: [{ type: "text", text: "Morning brief" }] },
      { ...response, content: [{ type: "tool-call", toolCallId: "send-1", toolName: "send_message", input: JSON.stringify({ message: "Morning brief" }) }], finishReason: { raw: "tool_calls", unified: "tool-calls" as const } },
      { ...response, content: [{ type: "text", text: "Sent" }] },
    ] })
    const agent = defineAgent({
      cli: { capabilities: false },
      driver: { model },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: true })],
    })

    await runAgentWithContext(agent, { memo: vi.fn(), runtime: "unknown", waitUntil: vi.fn() }, { prompt: "Write the brief" })
    expect(channel.send).toHaveBeenCalledExactlyOnceWith("Morning brief", { recipient: "user:1" })
    const reminderPrompt = model.doGenerateCalls[1]!.prompt.filter(message => message.role !== "system")
    expect(reminderPrompt).toEqual([
      expect.objectContaining({ role: "user", content: [expect.objectContaining({ text: "Write the brief" })] }),
      expect.objectContaining({ role: "assistant", content: [expect.objectContaining({ text: "Morning brief" })] }),
      expect.objectContaining({ role: "user", content: [expect.objectContaining({ text: expect.stringContaining("Call send_message now") })] }),
    ])
  })

  it("does not remind after a failed send attempt", async () => {
    const channel = createChannel(new Error("Teams is down"))
    let runs = 0
    const agent = defineAgent({
      runtime: false,
      driver: { async run({ tools }) {
        runs++
        await expect(tools?.send_message?.execute?.({ message: "Attempt" })).rejects.toThrow("Teams is down")
        return "done"
      } },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: { turns: 3 } })],
    })

    await expect(runAgent(agent, { prompt: "Write" })).resolves.toEqual([expect.objectContaining({ code: "AGENT_RUN_FAILED", cause: expect.objectContaining({ code: "CHANNEL_DELIVERY_REQUIRED", details: expect.objectContaining({ attempts: 1, reminders: 0 }) }) }), undefined])
    expect(runs).toBe(1)
    expect(channel.send).toHaveBeenCalledOnce()
  })

  it.each([
    ["async iterable", () => (async function* () { yield { text: "partial", type: "text-delta" } })()],
    ["Response", () => new Response("done")],
    ["traceable stream", () => ({ textStream: (async function* () { yield "done" })() })],
    ["UI message stream", () => ({ text: "done", toUIMessageStream: () => new ReadableStream() })],
  ] as const)("does not remind before a %s result settles", async (_kind, output) => {
    const channel = createChannel()
    const run = vi.fn(output)
    const agent = defineAgent({
      runtime: false,
      driver: { run },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: true })],
    })

    await runAgent(agent, { prompt: "Write" })
    expect(run).toHaveBeenCalledOnce()
  })

  it("reminds a streamed invocation when the Driver returns a settled result", async () => {
    const channel = createChannel()
    const run = vi.fn(async ({ tools }: { tools?: AgentToolSet }) => {
      if (run.mock.calls.length === 1) return "Morning brief"
      await tools?.send_message?.execute?.({ message: "Morning brief" })
      return "sent"
    })
    const agent = defineAgent({
      runtime: false,
      driver: { run },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: true })],
    })

    const stream = await streamAgentInline(agent, { memo: vi.fn(), runtime: "unknown", waitUntil: vi.fn() } as never, { prompt: "Write" })
    for await (const _event of stream as AsyncIterable<unknown>) {  }
    expect(run).toHaveBeenCalledTimes(2)
    expect(channel.send).toHaveBeenCalledExactlyOnceWith("Morning brief", { recipient: "user:1" })
  })

  it("does not run a reminder after the caller aborts", async () => {
    const channel = createChannel()
    const controller = new AbortController()
    const run = vi.fn(async () => {
      controller.abort(new Error("caller aborted"))
      return "done"
    })
    const agent = defineAgent({
      runtime: false,
      driver: { run },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: true })],
    })

    const [error] = await runAgent(agent, { abortSignal: controller.signal, prompt: "Write" })
    expect(error).toBeTruthy()
    expect(run).toHaveBeenCalledOnce()
  })

  it("keeps rejected messages retryable and fails a required delivery after a send error", async () => {
    const channel = createChannel(new Error("Teams is down"))
    const validate = vi.fn((message: string) => {
      if (message.split(/\s+/u).length > 3) throw new Error("At most 3 words")
    })
    const agent = defineAgent({
      extends: agentCalling(async (tools) => {
        await expect(tools.send_message!.execute!({ message: "one two three four" })).rejects.toThrow("At most 3 words")
        await expect(tools.send_message!.execute!({ message: "one two three" })).rejects.toThrow("Teams is down")
        await expect(tools.send_message!.execute!({ message: "Retry" })).rejects.toMatchObject({ code: "CHANNEL_DELIVERY_LIMIT" })
      }),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, validate })],
    })

    const [error] = await runAgent(agent, { prompt: "Write" })
    expect(error?.cause).toMatchObject({ code: "CHANNEL_DELIVERY_REQUIRED" })
    expect(validate).toHaveBeenCalledTimes(2)
    expect(channel.send).toHaveBeenCalledTimes(1)
  })

  it("keeps formatter failures retryable", async () => {
    const channel = createChannel()
    const format = vi.fn().mockRejectedValueOnce(new Error("Format failed")).mockResolvedValueOnce("Formatted")
    const agent = defineAgent({
      extends: agentCalling(async (tools) => {
        await expect(tools.send_message!.execute!({ message: "First" })).rejects.toThrow("Format failed")
        expect(channel.send).not.toHaveBeenCalled()
        await expect(tools.send_message!.execute!({ message: "Retry" })).resolves.toEqual({ deliveryId: "delivery-1", sent: true })
      }),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, format })],
    })

    await expect(runAgent(agent, { prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(channel.send).toHaveBeenCalledExactlyOnceWith("Formatted", { recipient: "user:1" })
  })

  it("does not consume an attempt when formatting produces empty text", async () => {
    const channel = createChannel()
    const format = vi.fn().mockReturnValueOnce("   ").mockReturnValueOnce("Formatted")
    const agent = defineAgent({
      extends: agentCalling(async (tools) => {
        await expect(tools.send_message!.execute!({ message: "First" })).rejects.toThrow("formatted text to be non-empty")
        await expect(tools.send_message!.execute!({ message: "Retry" })).resolves.toEqual({ deliveryId: "delivery-1", sent: true })
      }),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, format })],
    })

    await expect(runAgent(agent, { prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(channel.send).toHaveBeenCalledExactlyOnceWith("Formatted", { recipient: "user:1" })
  })

  it("exposes the delivery tool in workspace inspection metadata", () => {
    const agent = defineAgent({
      workspace: { sources: {} },
      driver: { model: {} as never },
      capabilities: [channelDelivery({ channel: createChannel(), options: { recipient: "user:1" } })],
    })

    expect(createAgentInspectionMetadata(agent).tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "send_message", category: "capability" }),
    ]))
  })

  it("exposes a custom delivery tool in resolved inspection without executing callbacks", async () => {
    const channel = createChannel()
    const format = vi.fn()
    const validate = vi.fn()
    const agent = defineAgent({
      extends: agentCalling(async () => {}),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, name: "send_report", format, validate })],
    })

    expect((await resolveAgentInspectionMetadata(agent)).tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "send_report", category: "capability" }),
    ]))
    expect(channel.send).not.toHaveBeenCalled()
    expect(format).not.toHaveBeenCalled()
    expect(validate).not.toHaveBeenCalled()
  })

  it.each([false, true])("skips callbacks after exhausting attempts when the send fails %s", async (fails) => {
    const channel = createChannel(fails ? new Error("Send failed") : undefined)
    const validate = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error("Validation must not run"))
    const format = vi.fn().mockResolvedValueOnce("Formatted").mockRejectedValue(new Error("Formatting must not run"))
    const agent = defineAgent({
      extends: agentCalling(async (tools) => {
        const first = tools.send_message!.execute!({ message: "First" })
        if (fails) await expect(first).rejects.toThrow("Send failed")
        else await expect(first).resolves.toMatchObject({ sent: true })
        await expect(tools.send_message!.execute!({ message: "Retry" })).rejects.toMatchObject({ code: "CHANNEL_DELIVERY_LIMIT" })
      }),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, validate, format })],
    })

    await expect(runAgent(agent, { prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(validate).toHaveBeenCalledTimes(1)
    expect(format).toHaveBeenCalledTimes(1)
    expect(channel.send).toHaveBeenCalledTimes(1)
  })

  it("limits concurrent calls after asynchronous formatting", async () => {
    const channel = createChannel()
    const agent = defineAgent({
      extends: agentCalling(async (tools) => {
        const results = await Promise.allSettled([
          tools.send_message!.execute!({ message: "First" }),
          tools.send_message!.execute!({ message: "Second" }),
        ])
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1)
        expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "CHANNEL_DELIVERY_LIMIT" } })
      }),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true, format: async message => message })],
    })

    await expect(runAgent(agent, { prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(channel.send).toHaveBeenCalledTimes(1)
  })

  it("preserves the original invocation error when delivery is required", async () => {
    const channel = createChannel()
    const agent = defineAgent({
      extends: agentCalling(async () => { throw new Error("Driver failed") }),
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true })],
    })

    const [error] = await runAgent(agent, { prompt: "Write" })
    expect(error?.cause).toMatchObject({ message: "Driver failed" })
    expect(channel.send).not.toHaveBeenCalled()
  })

  it.each([true, false])("checks required delivery when a Response completes and the Agent sends %s", async (sends) => {
    const channel = createChannel()
    const agent = defineAgent({
      runtime: false,
      driver: { run: ({ tools }) => new Response(new ReadableStream({
        async start(controller) {
          if (sends) await tools?.send_message?.execute?.({ message: "Roast" })
          controller.enqueue(new TextEncoder().encode("done"))
          controller.close()
        },
      })) },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true })],
    })

    const [error, result] = await runAgent(agent, { prompt: "Write" })
    if (sends) expect(result?.text).toBe("done")
    else expect(error).toMatchObject({ code: "AGENT_RUN_FAILED", cause: expect.objectContaining({ code: "CHANNEL_DELIVERY_REQUIRED" }) })
  })

  it.each(["response", "stream"] as const)("does not require delivery after cancelling a %s", async (output) => {
    const channel = createChannel()
    const finish = vi.fn()
    const agent = defineAgent({
      runtime: false,
      driver: { run: () => output === "response"
        ? new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("partial")) } }))
        : (async function* () { yield { text: "partial", type: "text-delta" } })() },
      hooks: { "agent:finish": finish },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true })],
    })

    const result = await runAgentInline(agent, { runtime: "unknown", waitUntil: () => {} }, { prompt: "Write" })
    if (result instanceof Response) {
      await expect(result.body!.cancel()).resolves.toBeUndefined()
    }
    else {
      if (!result || typeof result !== "object" || !(Symbol.asyncIterator in result)) throw new Error("Expected stream")
      const iterator = (result as AsyncIterable<unknown>)[Symbol.asyncIterator]()
      await iterator.next()
      await expect(iterator.return?.()).resolves.toMatchObject({ done: true })
    }
    expect(finish).toHaveBeenCalledOnce()
    expect(finish.mock.calls[0]![0]).toMatchObject({ invocation: { cancelled: true } })
    expect(channel.send).not.toHaveBeenCalled()
  })

  it("formats the message with the invocation context", async () => {
    const channel = createChannel()
    const agent = defineAgent({
      extends: agentCalling(async tools => await tools.review!.execute!({ message: "Suggested reply" })),
      capabilities: [channelDelivery({
        channel,
        options: { recipient: "user:1" },
        name: "review",
        maxCalls: 2,
        format: (message, context) => `${String(context.invocation.input.get().context?.thread)}: ${message}`,
      })],
    })

    await expect(runAgent(agent, { prompt: "Write", context: { thread: "thread-1" } })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(channel.send).toHaveBeenCalledWith("thread-1: Suggested reply", { recipient: "user:1" })
  })

  it("runs inline next to invocation tools and counts calls per invocation", async () => {
    const channel = createChannel()
    const agent = defineAgent({
      extends: defineAgent({
        name: "bot",
        driver: { async run({ tools }) {
          expect(await tools?.github_api_get?.execute?.({ path: "/repos" })).toEqual({ data: [] })
          await tools?.send_message?.execute?.({ message: "Roast" })
          return "done"
        } },
      }),
      name: "friday-progress-roast",
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true })],
    })
    const options = {
      schedule,
      tools: { github_api_get: { name: "github_api_get", execute: vi.fn(async () => ({ data: [] })) } },
    }

    await expect(runAgent(agent, { prompt: "Write" }, options)).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    await expect(runAgent(agent, { prompt: "Write" }, options)).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(channel.send).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])("checks a required delivery after a drained stream when the Agent sends %s", async (sends) => {
    const channel = createChannel()
    const agent = defineAgent({
      runtime: false,
      driver: { run: ({ tools }) => (async function* () {
        if (sends) await tools?.send_message?.execute?.({ message: "Roast" })
        yield { text: "done", type: "text-delta" }
        yield { type: "finish" }
      })() },
      capabilities: [channelDelivery({ channel, options: { recipient: "user:1" }, required: true })],
    })

    const [error, result] = await runAgent(agent, { prompt: "Write" })
    if (sends) {
      expect(error).toBeUndefined()
      expect(result?.text).toBe("done")
    }
    else {
      expect(error?.cause).toMatchObject({ code: "CHANNEL_DELIVERY_REQUIRED" })
    }
  })

  it("resolves options once per invocation from the invocation context", async () => {
    const channel = createChannel()
    const resolveOptions = vi.fn(async (context: AgentCapabilityRuntimeContext) => {
      const value = context.invocation.input.get().context as { recipient: string }
      return { recipient: value.recipient }
    })
    const delivery = channelDelivery({ channel, maxCalls: 2, options: resolveOptions })
    const agent = defineAgent({
      extends: agentCalling(async (tools) => {
        await tools.send_message!.execute!({ message: "One" })
        await tools.send_message!.execute!({ message: "Two" })
      }),
      capabilities: [delivery],
    })

    await expect(runAgent(agent, { context: { recipient: "user:a" }, prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    await expect(runAgent(agent, { context: { recipient: "user:b" }, prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(resolveOptions).toHaveBeenCalledTimes(2)
    expect(channel.send.mock.calls).toEqual([
      ["One", { recipient: "user:a" }],
      ["Two", { recipient: "user:a" }],
      ["One", { recipient: "user:b" }],
      ["Two", { recipient: "user:b" }],
    ])
  })

  it.each([
    ["throw", false], ["throw", true],
    ["rejection", false], ["rejection", true],
  ] as const)("fails the invocation before the Driver runs when options %s, dryRun=%s", async (failure, dryRun) => {
    const channel = createChannel()
    const run = vi.fn()
    const cause = new Error("Missing thread ID")
    const agent = defineAgent({
      runtime: false,
      driver: { run },
      capabilities: [channelDelivery({
        channel,
        options: failure === "throw" ? () => { throw cause } : () => Promise.reject(cause),
        required: true,
      })],
    })

    const [error, result] = await runAgent(agent, { dryRun, prompt: "Write" })
    expect(result).toBeUndefined()
    expect(error?.cause).toMatchObject({ code: "CHANNEL_DELIVERY_OPTIONS", details: { tool: "send_message" }, message: "[vitehub] send_message could not resolve its send options." })
    expect((error?.cause as Error | undefined)?.cause).toBe(cause)
    expect(run).not.toHaveBeenCalled()
    expect(channel.send).not.toHaveBeenCalled()
  })

  it.each([false, true])("reports each delivery to onDelivered, dryRun=%s", async (dryRun) => {
    const channel = createChannel()
    const onDelivered = vi.fn()
    const agent = defineAgent({
      extends: agentCalling(async (tools) => {
        await tools.send_message!.execute!({ message: " Draft " })
      }),
      capabilities: [channelDelivery({ channel, format: message => `Formatted: ${message}`, onDelivered, options: { recipient: "user:1" } })],
    })

    await expect(runAgent(agent, { dryRun, prompt: "Write" })).resolves.toEqual([undefined, expect.objectContaining({ text: "done" })])
    expect(onDelivered).toHaveBeenCalledTimes(1)
    const [message, receipt, context] = onDelivered.mock.calls[0]!
    expect(message).toBe("Draft")
    expect(receipt).toEqual({ deliveryId: dryRun ? expect.stringMatching(/^dry-run:/) : "delivery-1", dryRun, text: "Formatted: Draft" })
    expect(context.invocation.input.get().dryRun).toBe(dryRun)
    expect(channel.send).toHaveBeenCalledTimes(dryRun ? 0 : 1)
  })

  it.each([false, true])("does not ask the model to resend when onDelivered fails, dryRun=%s", async (dryRun) => {
    const channel = createChannel()
    const cause = new Error("Could not record the delivery")
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      extends: agentCalling(async (tools) => {
        await expect(tools.send_message!.execute!({ message: "Draft" })).resolves.toEqual({ deliveryId: dryRun ? expect.stringMatching(/^dry-run:/) : "delivery-1", sent: true })
      }),
      capabilities: [channelDelivery({ channel, onDelivered: () => { throw cause }, options: { recipient: "user:1" }, required: true })],
      invocations,
    })

    const [error, result] = await runAgent(agent, { dryRun, prompt: "Write" })
    expect(result).toBeUndefined()
    expect(error?.cause).toMatchObject({ code: "CHANNEL_DELIVERY_HOOK_FAILED", details: { deliveryId: dryRun ? expect.stringMatching(/^dry-run:/) : "delivery-1", dryRun, tool: "send_message" } })
    expect((error?.cause as Error | undefined)?.cause).toBe(cause)
    expect(channel.send).toHaveBeenCalledTimes(dryRun ? 0 : 1)
    const page = await invocations.list()
    const record = await invocations.get(page.invocations[0]!.id)
    expect(record?.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "agent.channel.delivery.effect", attributes: expect.objectContaining({ "channel.effect.content": "Draft" }) }),
    ]))
  })

  it("rejects invalid options", () => {
    const channel = createChannel()
    expect(() => channelDelivery({ channel, options: { recipient: "user:1" }, maxCalls: 0 })).toThrow(/maxCalls/)
    expect(() => channelDelivery({ channel, options: { recipient: "user:1" }, reminder: true })).toThrow(/required: true/)
    expect(() => channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: { turns: 0 } })).toThrow(/turns/)
    expect(() => channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: { instruction: " " } })).toThrow(/instruction/)
    expect(() => channelDelivery({ channel, options: { recipient: "user:1" }, required: true, reminder: false })).not.toThrow()
    expect(() => channelDelivery({ channel: {} as never, options: {} })).toThrow(/Channel client/)
  })
})
