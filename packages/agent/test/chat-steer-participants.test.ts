import { afterEach, describe, expect, it, vi } from "vitest"

import { defineAgent } from "../src/index.ts"
import { inputCommands } from "../src/capabilities/input-commands.ts"
import { telegram } from "@vite-hub/channels/adapters"
import { registerAgentInvocationInputHandler } from "../src/internal/agent-invocation-control.ts"
import { createChannelWebhookRouteHandler } from "../src/server/internal.ts"

const originalFetch = globalThis.fetch
const maxi = { first_name: "Maxi", id: 123, is_bot: false }
const ana = { first_name: "Ana", id: 124, is_bot: false }
const bot = { first_name: "ViteHub", id: 7, is_bot: true }
const telegramDate = Math.floor(Date.now() / 1000)

afterEach(() => {
  globalThis.fetch = originalFetch
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function mockTelegramApi() {
  let nextMessageId = 9_000
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes("/getMe")) return Response.json({ ok: true, result: { ...bot, username: "vitehub_test_bot" } })
    if (url.includes("/getFile")) return Response.json({ ok: true, result: { file_path: "documents/notes.txt" } })
    if (url.includes("/file/bot")) return new Response("/new Rebuild", { headers: { "content-type": "text/plain" } })
    if (url.includes("/sendChatAction")) return Response.json({ ok: true, result: true })
    if (url.includes("/sendMessage") || url.includes("/sendRichMessage")) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return Response.json({ ok: true, result: { chat: { id: body.chat_id, type: "group" }, date: telegramDate, from: bot, message_id: nextMessageId++, text: body.text } })
    }
    return new Response(`Unexpected Telegram request: ${url}`, { status: 500 })
  }) as typeof fetch
}

function mention(handler: ReturnType<typeof createChannelWebhookRouteHandler>, chatId: number, from: typeof maxi, messageId: number, text: string, replyTo?: { from: typeof maxi, messageId: number, text: string }) {
  return post(handler, chatId, from, messageId, `@vitehub_test_bot ${text}`, replyTo)
}

function post(handler: ReturnType<typeof createChannelWebhookRouteHandler>, chatId: number, from: typeof maxi, messageId: number, content: string | { caption: string, document: Record<string, unknown> }, replyTo?: { from: typeof maxi, messageId: number, text: string }) {
  const chat = { id: chatId, title: "Support", type: "group" }
  const tasks: Array<Promise<unknown>> = []
  const reply = replyTo ? { reply_to_message: { chat, date: telegramDate, from: replyTo.from, message_id: replyTo.messageId, text: replyTo.text } } : {}
  const response = handler(new Request("https://example.com/_vitehub/agents/support/webhooks/telegram", {
    body: JSON.stringify({ message: { chat, date: telegramDate, from, message_id: messageId, ...(typeof content === "string" ? { text: content } : content), ...reply }, update_id: messageId }),
    method: "POST",
  }), "telegram", {
    agentName: "support",
    waitUntil: task => tasks.push(Promise.resolve(task)),
  })
  return response.then(async (result) => {
    expect(result.status).toBe(200)
    await Promise.all(tasks)
  })
}

function steerAgent(steerFromParticipants: boolean, triggerHistory?: { maxMessages: number, source: "thread" }, capabilities?: ReturnType<typeof inputCommands>[]) {
  const started = deferred<void>()
  const released = deferred<void>()
  const sendInput = vi.fn(() => "accepted" as const)
  const invokers: string[] = []
  const run = vi.fn(async ({ invoker, run }: { invoker: { id: string }, run?: { runId?: string } }) => {
    invokers.push(invoker.id)
    const runId = run?.runId
    if (!runId) throw new Error("Expected an invocation run ID")
    const unregister = registerAgentInvocationInputHandler(runId, { sendInput, support: { steer: true } })
    try {
      started.resolve()
      await released.promise
      return "Reply"
    } finally {
      unregister()
    }
  })
  const handler = createChannelWebhookRouteHandler(defineAgent({
    ...(capabilities ? { capabilities } : {}),
    channels: {
      telegram: telegram({
        allowedUserIds: [maxi.id, ana.id],
        botToken: "test-token",
        messages: { concurrency: "steer", delivery: "manual", durable: false, steerFromParticipants, ...(triggerHistory ? { triggerHistory } : {}) },
        mode: "webhook",
        webhookSecret: false,
      }),
    },
    driver: { run },
    runtime: false,
  }))
  return { handler, invokers, released, run, sendInput, started }
}

describe("steerFromParticipants", () => {
  it("steers the active run with a mention from another participant and keeps the first invoker", async () => {
    mockTelegramApi()
    const agent = steerAgent(true)

    const first = mention(agent.handler, -301, maxi, 8_301, "Check the import")
    await agent.started.promise
    const second = mention(agent.handler, -301, ana, 8_302, "Use the March file")
    await vi.waitFor(() => expect(agent.sendInput).toHaveBeenCalledTimes(1))
    agent.released.resolve()
    await Promise.all([first, second])

    expect(agent.run).toHaveBeenCalledTimes(1)
    expect(agent.invokers).toHaveLength(1)
    expect(agent.invokers[0]).toContain(String(maxi.id))
    expect(agent.sendInput.mock.calls[0]).toEqual([
      expect.objectContaining({ message: expect.objectContaining({ parts: expect.arrayContaining([expect.objectContaining({ text: "@vitehub_test_bot Use the March file", type: "text" })]) }) }),
      { mode: "steer" },
    ])
  })

  it("quotes the message that a steering reply answers, because the active run has not seen it", async () => {
    mockTelegramApi()
    const agent = steerAgent(true, { maxMessages: 2, source: "thread" })

    const first = mention(agent.handler, -501, maxi, 8_501, "Check the import")
    await agent.started.promise
    const middle = post(agent.handler, -501, ana, 8_502, "The value is 73")
    const second = mention(agent.handler, -501, ana, 8_503, "Use this value", { from: ana, messageId: 8_502, text: "The value is 73" })
    await vi.waitFor(() => expect(agent.sendInput).toHaveBeenCalledTimes(1))
    agent.released.resolve()
    await Promise.all([first, middle, second])

    const [input] = agent.sendInput.mock.calls[0] as unknown as [{ message: { parts: Array<{ data?: { modelText?: string }, type: string }> } }]
    const replyLine = input.message.parts.find(part => part.type === "data-chat-reply-context")?.data?.modelText
    expect(replyLine).toContain("\"The value is 73\"")
    expect(replyLine).not.toContain("(shown above)")
  })

  it("starts a separate run for another participant when the option is off", async () => {
    mockTelegramApi()
    const info = vi.spyOn(console, "info")
    const agent = steerAgent(false)

    const first = mention(agent.handler, -401, maxi, 8_401, "Check the import")
    await agent.started.promise
    const second = mention(agent.handler, -401, ana, 8_402, "Use the March file")
    await vi.waitFor(() => expect(info.mock.calls.some(([line]) => typeof line === "string" && line.includes("\"steer.deferred\""))).toBe(true))
    expect(agent.sendInput).not.toHaveBeenCalled()
    agent.released.resolve()
    await Promise.all([first, second])

    expect(agent.sendInput).not.toHaveBeenCalled()
    expect(agent.run).toHaveBeenCalledTimes(2)
    expect(agent.invokers[0]).toContain(String(maxi.id))
    expect(agent.invokers[1]).toContain(String(ana.id))
    const deferred = info.mock.calls.flatMap(([line]) => typeof line === "string" && line.includes("\"steer.deferred\"") ? [JSON.parse(line)] : [])
    expect(deferred).toEqual([expect.objectContaining({ reason: "not-invoker", runId: expect.any(String), scope: "vitehub.channel.delivery", sourceId: "8402" })])
    info.mockRestore()
  })

  it.each([
    { chatId: -601, from: ana, id: 8_601, source: "another participant", content: "@vitehub_test_bot /new Rebuild" },
    {
      chatId: -701, from: maxi, id: 8_701, source: "the invoker's text attachment",
      content: {
        caption: "@vitehub_test_bot See notes",
        document: { file_id: "notes", file_name: "notes.txt", file_size: 12, file_unique_id: "notes-1", mime_type: "text/plain" },
      },
    },
  ])("runs a command from $source as its own turn", async ({ chatId, content, from, id }) => {
    mockTelegramApi()
    const info = vi.spyOn(console, "info")
    const call = vi.fn(async ({ context }: { context: { reply: (body: string) => Promise<Response> } }) => await context.reply("Started"))
    const agent = steerAgent(true, undefined, [inputCommands({ commands: { new: { call } } })])

    const first = mention(agent.handler, chatId, maxi, id, "Check the import")
    await agent.started.promise
    const second = post(agent.handler, chatId, from, id + 1, content)
    try {
      await vi.waitFor(() => expect(info.mock.calls.some(([line]) =>
        typeof line === "string" && line.includes('"steer.deferred"') && line.includes('"input-command"'),
      )).toBe(true))
      expect(call).not.toHaveBeenCalled()
    } finally {
      info.mockRestore()
      agent.released.resolve()
      await Promise.all([first, second])
    }

    expect(agent.sendInput).not.toHaveBeenCalled()
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ args: "Rebuild", name: "new" }))
    expect(agent.run).toHaveBeenCalledTimes(1)
  })
})
