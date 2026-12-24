import { createServer } from "node:http"
import { effectScope } from "vue"
import { jsonSchema, tool } from "ai"
import { MockLanguageModelV3 } from "ai/test"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineChatCapability } from "../src/chat-trigger.ts"
import { defineAgent, defineCapability } from "../src/index.ts"
import { createChannelChatRouteHandler } from "../src/server/internal.ts"
import { useAgent, useChat } from "../src/vue.ts"

import type { AddressInfo } from "node:net"
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"

const usage = { inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 }, outputTokens: { reasoning: 0, text: 1, total: 1 } }
const stepLimit = 12
const toolMs = 50

const servers: ReturnType<typeof createServer>[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
})

function streamOf(parts: LanguageModelV3StreamPart[]): ReadableStream<LanguageModelV3StreamPart> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  })
}

function emailLoopModel() {
  let calls = 0
  return new MockLanguageModelV3({
    doGenerate: async () => ({ content: [{ text: "Sent.", type: "text" as const }], finishReason: { raw: "stop", unified: "stop" as const }, usage, warnings: [] }),
    doStream: async () => {
      calls += 1
      return {
        stream: streamOf([
          { type: "stream-start", warnings: [] },
          { input: "{}", toolCallId: `email-${calls}`, toolName: "send_email", type: "tool-call" },
          { finishReason: { raw: "tool_calls", unified: "tool-calls" }, type: "finish", usage },
        ]),
      }
    },
  })
}

function emailAgent({ pauseSecond = false } = {}) {
  const sent: number[] = []
  const signals: AbortSignal[] = []
  const model = emailLoopModel()
  const agent = defineAgent({
    capabilities: [
      defineChatCapability(),
      defineCapability({
        id: "email",
        tools: () => ({
          send_email: tool({
            description: "Sends an email.",
            async execute(_input, { abortSignal }) {
              if (abortSignal) signals.push(abortSignal)
              if (pauseSecond && sent.length === 1 && abortSignal) {
                if (!abortSignal.aborted) await new Promise<void>(resolve => abortSignal.addEventListener("abort", () => resolve(), { once: true }))
              }
              else {
                await new Promise(resolve => setTimeout(resolve, toolMs))
              }
              sent.push(Date.now())
              return { sent: true }
            },
            inputSchema: jsonSchema<Record<string, never>>({ properties: {}, type: "object" }),
          }),
        }),
      }),
    ],
    driver: { execution: { stepLimit }, model },
  })
  return { agent, model, sent, signals }
}

async function serveLikeSrvx(handler: ReturnType<typeof createChannelChatRouteHandler>): Promise<string> {
  const server = createServer(async (incoming, outgoing) => {
    const abort = new AbortController()
    outgoing.once("close", () => {
      if (!outgoing.writableFinished) abort.abort(new DOMException("The client closed the connection.", "AbortError"))
    })
    const chunks: Buffer[] = []
    for await (const chunk of incoming) chunks.push(chunk as Buffer)
    const request = new Request(new URL(incoming.url!, "http://127.0.0.1"), {
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
      headers: incoming.headers as Record<string, string>,
      method: incoming.method,
      signal: abort.signal,
    })
    const response = await handler(request, { agentName: "support" } as never)
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    if (!response.body) return outgoing.end()
    const reader = response.body.getReader()
    abort.signal.addEventListener("abort", () => void reader.cancel(abort.signal.reason).catch(() => undefined), { once: true })
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        outgoing.write(value)
      }
      outgoing.end()
    }
    catch {
      outgoing.destroy()
    }
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/chat`
}

async function settle(ms = 600): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe("Agent chat route Stop", () => {
  it.each([
    ["resumable off", undefined],
    ["process resumable", "process"],
  ] as const)("stops the model and its tools when useChat() stops (%s)", async (_name, scope) => {
    vi.stubGlobal("window", {})
    const { agent, model, sent, signals } = emailAgent({ pauseSecond: true })
    const api = await serveLikeSrvx(createChannelChatRouteHandler(
      agent as never,
      scope ? { resumable: { owner: () => "user-1", scope } } : {},
    ))
    const effect = effectScope()
    const chat = effect.run(() => useChat(useAgent("support"), { api, id: "chat-1", ...(scope ? { resume: true } : {}) }))!

    const sending = chat.sendMessage({ text: "Email everyone." })
    await vi.waitFor(() => expect(signals).toHaveLength(2), { timeout: 5000 })
    await chat.stop()
    await sending
    await vi.waitFor(() => expect(signals[1]?.aborted).toBe(true), { timeout: 5000 })
    await settle()
    const sentAfterStop = sent.length
    await settle()

    expect(sent).toHaveLength(2)
    expect(sentAfterStop).toBeLessThan(stepLimit)
    expect(sent).toHaveLength(sentAfterStop)
    expect(signals.at(-1)?.aborted).toBe(true)
    expect(model.doGenerateCalls).toHaveLength(0)
    effect.stop()
  })

  it("keeps a process run resumable when the Vue chat scope is disposed", async () => {
    vi.stubGlobal("window", {})
    const { agent, sent } = emailAgent()
    const handler = createChannelChatRouteHandler(
      agent as never,
      { resumable: { owner: () => "user-1", scope: "process" } },
    )
    const api = "https://example.com/chat"
    const requests: Request[] = []
    vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request = new Request(input, init)
      requests.push(request)
      return await handler(request, { agentName: "support" })
    })
    const effect = effectScope()
    const chat = effect.run(() => useChat(useAgent("support"), { api, id: "chat-1", resume: true }))!
    const sending = chat.sendMessage({ text: "Email everyone." })
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(1), { interval: 5, timeout: 5000 })
    effect.stop()
    await sending
    expect(requests.find(request => request.method === "POST")?.signal.aborted).toBe(true)
    expect(requests.some(request => request.method === "DELETE")).toBe(false)

    const replay = await fetch(`${api}?id=chat-1`)
    expect(replay.status).toBe(200)
    expect(replay.headers.get("x-vitehub-message-id")).toBe(chat.messages.value[0]?.id)
    expect(replay.headers.get("x-vitehub-submission-id")).toBe(requests.find(request => request.method === "POST")?.headers.get("x-vitehub-submission-id"))
    await replay.text()

    expect(sent).toHaveLength(stepLimit)
  })

  it("stops a run without resumable when the client disconnects", async () => {
    const { agent, sent, signals } = emailAgent({ pauseSecond: true })
    const api = await serveLikeSrvx(createChannelChatRouteHandler(
      agent as never,
    ))
    const disconnect = new AbortController()
    const response = await fetch(api, {
      body: JSON.stringify({ id: "chat-1", messages: [{ id: "message-1", parts: [{ text: "Email everyone.", type: "text" }], role: "user" }] }),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: disconnect.signal,
    })
    await response.body!.getReader().read()
    await vi.waitFor(() => expect(signals).toHaveLength(2), { timeout: 5000 })
    disconnect.abort()
    await vi.waitFor(() => expect(signals[1]?.aborted).toBe(true), { timeout: 5000 })
    await settle()
    const sentAfterStop = sent.length
    await settle()

    expect(sent).toHaveLength(2)
    expect(sentAfterStop).toBeLessThan(stepLimit)
    expect(sent).toHaveLength(sentAfterStop)
    expect(signals.at(-1)?.aborted).toBe(true)
  })
})
