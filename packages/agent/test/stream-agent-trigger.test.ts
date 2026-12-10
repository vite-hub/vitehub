import { describe, expect, it, vi } from "vitest"
import { readUIMessageStream } from "ai"
import type { UIMessage, UIMessageChunk, UIMessageStreamOnEndCallback } from "ai"
import { channelAdapter, defineChannelTrigger } from "../src/channels.ts"
import { defineAgent, streamAgentTrigger } from "../src/index.ts"
import { createAgentRuntimeContext } from "../src/runtime/context.ts"
import { isUIMessageStreamResponse, uiMessageStreamFromResponse } from "../src/stream-output.ts"

function setup(run: () => string | Response | { toUIMessageStream: () => ReadableStream<UIMessageChunk> }, abortSignal?: AbortSignal) {
  const agent = defineAgent({
    channels: { test: channelAdapter("test", { messages: false, triggers: { chat: defineChannelTrigger({ invoke: () => ({ input: { prompt: "Continue", abortSignal } }) }) } }) },
    driver: { run },
    runtime: false,
  })
  const context = createAgentRuntimeContext({ runtime: "unknown", waitUntil: vi.fn() })
  return (options: { onFinish: UIMessageStreamOnEndCallback<UIMessage>, originalMessages?: UIMessage[] }) =>
    streamAgentTrigger(agent, context, "test.chat", {}, options)
}

describe("streamAgentTrigger finish tracking", () => {
  it("keeps the streamed ID and history of a continued assistant message", async () => {
    const send = setup(() => "new reply")
    const user: UIMessage = { id: "user", role: "user", parts: [{ type: "text", text: "Continue" }] }
    const assistant: UIMessage = { id: "continued", role: "assistant", parts: [{ type: "text", text: "old reply" }] }
    const onFinish = vi.fn<UIMessageStreamOnEndCallback<UIMessage>>()
    const response = await send({ originalMessages: [user, assistant], onFinish })
    expect(await response.text()).toContain('"type":"start","messageId":"continued"')
    expect(onFinish).toHaveBeenCalledOnce()
    expect(onFinish.mock.calls[0]![0]).toMatchObject({
      isContinuation: true,
      outcome: { status: "completed" },
      messages: [user, { id: "continued", parts: [{ text: "old reply" }, { text: "new reply" }] }],
    })
    expect(assistant.parts).toHaveLength(1)
  })

  it("keeps persistence failures in server diagnostics", async () => {
    const failure = new Error("test-only persistence detail")
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const response = await setup(() => "answer")({ onFinish: async () => { throw failure } })
      const body = await response.text()
      expect(body).toContain("answer")
      expect(body).toContain("[DONE]")
      expect(body).not.toContain(failure.message)
      expect(log).toHaveBeenCalledWith(expect.any(String), failure)
    }
    finally {
      log.mockRestore()
    }
  })

  it("keeps reasoning parts identical in the finish callback and the client response", async () => {
    const id = "provider-part"
    const send = setup(() => ({ toUIMessageStream: () => ReadableStream.from<UIMessageChunk>([
      { type: "start", messageId: "assistant" },
      { type: "reasoning-start", id },
      { type: "reasoning-delta", id, delta: "Plan " },
      { type: "reasoning-delta", id, delta: "step " },
      { type: "reasoning-delta", id, delta: "one." },
      { type: "reasoning-end", id },
      { type: "finish", finishReason: "stop" },
    ]) }))
    const onFinish = vi.fn<UIMessageStreamOnEndCallback<UIMessage>>()
    const response = await send({ onFinish })
    expect.assert(isUIMessageStreamResponse(response))
    let clientMessage: UIMessage | undefined
    for await (const message of readUIMessageStream({
      stream: uiMessageStreamFromResponse(response) as ReadableStream<UIMessageChunk>,
      terminateOnError: true,
    })) {
      clientMessage = message
    }
    expect(onFinish).toHaveBeenCalledOnce()
    expect(clientMessage?.parts).toEqual(onFinish.mock.calls[0]![0].responseMessage.parts)
    expect(clientMessage?.parts).toMatchObject([{ type: "reasoning", id, text: "Plan step one.", state: "done" }])
  })

  it("passes through a handled UI stream Response without reading it", async () => {
    const body = 'data: {"type":"start"}\n\ndata: [DONE]\n\n'
    const handled = new Response(body, { status: 400, headers: { "x-vercel-ai-ui-message-stream": "v1", "content-length": String(body.length) } })
    const run = vi.fn(() => "unexpected")
    const agent = defineAgent({
      channels: { test: channelAdapter("test", { messages: false, triggers: { chat: defineChannelTrigger({ invoke: () => handled }) } }) },
      driver: { run },
      runtime: false,
    })
    const onFinish = vi.fn()
    const response = await streamAgentTrigger(agent, createAgentRuntimeContext({ runtime: "unknown", waitUntil: vi.fn() }), "test.chat", {}, { onFinish })
    expect(response).toBe(handled)
    expect(await response.text()).toBe(body)
    expect(run).not.toHaveBeenCalled()
    expect(onFinish).not.toHaveBeenCalled()
  })

  it("limits read-ahead and cancels the Driver when the client disconnects", async () => {
    const cancel = vi.fn()
    const pull = vi.fn((controller: ReadableStreamDefaultController<UIMessageChunk>) => {
      const count = pull.mock.calls.length
      if (count === 1) controller.enqueue({ type: "start", messageId: "assistant" })
      else if (count === 2) controller.enqueue({ type: "text-start", id: "text" })
      else if (count < 100) controller.enqueue({ type: "text-delta", id: "text", delta: "word" })
      else controller.close()
    })
    const send = setup(() => ({ toUIMessageStream: () => new ReadableStream({ pull, cancel }) }))
    const onFinish = vi.fn()
    const response = await send({ onFinish })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(pull.mock.calls.length).toBeLessThan(20)
    await response.body!.cancel()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(onFinish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ isCancelled: true, isAborted: false, outcome: { status: "unknown" } })))
  })

  it.each(["completed", "failed", "aborted"] as const)("reports a %s Driver outcome after partial output", async (status) => {
    const abort = new AbortController()
    const cancel = vi.fn()
    const send = setup(() => ({ toUIMessageStream: () => new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "start", messageId: "assistant" })
        controller.enqueue({ type: "text-start", id: "text" })
        controller.enqueue({ type: "text-delta", id: "text", delta: "partial" })
        if (status === "aborted") return
        if (status === "failed") controller.enqueue({ type: "error", errorText: "Driver failed" })
        else {
          controller.enqueue({ type: "text-end", id: "text" })
          controller.enqueue({ type: "tool-input-available", toolName: "search", toolCallId: "call", input: {} })
          controller.enqueue({ type: "tool-output-error", toolCallId: "call", errorText: "try again" })
          controller.enqueue({ type: "finish", finishReason: "stop" })
        }
        controller.close()
      },
      cancel,
    }) }), abort.signal)
    const onFinish = vi.fn()
    const response = await send({ onFinish })
    let body = ""
    for await (const bytes of response.body!) {
      body += new TextDecoder().decode(bytes)
      if (status === "aborted" && body.includes("partial")) abort.abort()
    }
    expect(body).toContain("partial")
    expect(onFinish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      isAborted: status === "aborted",
      outcome: expect.objectContaining({ status }),
      responseMessage: expect.objectContaining({ parts: expect.arrayContaining([expect.objectContaining({ text: "partial" })]) }),
    }))
    expect(onFinish.mock.calls[0]![0]).not.toHaveProperty("isCancelled")
    if (status === "aborted") expect(cancel).toHaveBeenCalledOnce()
  })
})
