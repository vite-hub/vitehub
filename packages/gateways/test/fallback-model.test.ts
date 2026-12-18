import { generateText, streamText } from "ai"
import { describe, expect, it, vi } from "vitest"

import { fallbackModel, languageModel } from "../src/ai-sdk.ts"
import { anthropic, openrouter } from "../src/index.ts"

const chatCompletion = () => Response.json({
  choices: [{ finish_reason: "stop", index: 0, message: { content: "From chat", role: "assistant" } }],
  created: 1,
  id: "chatcmpl-1",
  model: "model",
  object: "chat.completion",
  usage: { completion_tokens: 1, prompt_tokens: 2, total_tokens: 3 },
})

const anthropicMessage = () => Response.json({
  content: [{ text: "From messages", type: "text" }],
  id: "msg_1",
  model: "claude",
  role: "assistant",
  stop_reason: "end_turn",
  stop_sequence: null,
  type: "message",
  usage: { input_tokens: 2, output_tokens: 1 },
})

const failure = (status: number) => Response.json({ error: { message: "No.", type: "error" } }, { status })

const start = { message: { content: [], id: "msg_1", model: "claude", role: "assistant", stop_reason: null, stop_sequence: null, type: "message", usage: { input_tokens: 2, output_tokens: 0 } }, type: "message_start" }
const text = [
  { content_block: { text: "", type: "text" }, index: 0, type: "content_block_start" },
  { delta: { text: "Streamed", type: "text_delta" }, index: 0, type: "content_block_delta" },
  { index: 0, type: "content_block_stop" },
]
const end = [{ delta: { stop_reason: "end_turn", stop_sequence: null }, type: "message_delta", usage: { output_tokens: 1 } }, { type: "message_stop" }]
const overloaded = { error: { message: "Overloaded", type: "overloaded_error" }, type: "error" }

const sse = (events: { type: string }[]) => new Response(
  events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
  { headers: { "content-type": "text/event-stream" } },
)

function models(first: () => Response, second: () => Response) {
  const firstFetch = vi.fn<typeof globalThis.fetch>(async () => first())
  const secondFetch = vi.fn<typeof globalThis.fetch>(async () => second())
  const list = [
    languageModel(openrouter({ apiKey: "or-key" }), "google/gemini-3-flash", { fetch: firstFetch }),
    languageModel(anthropic({ apiKey: "ant-key" }), "claude", { fetch: secondFetch }),
  ]
  return { firstFetch, list, secondFetch }
}

describe("fallbackModel()", () => {
  it("answers from the first model and does not call the next one", async () => {
    const { list, secondFetch } = models(chatCompletion, anthropicMessage)
    const model = fallbackModel(list)
    expect(model).toMatchObject({ modelId: "google/gemini-3-flash", provider: "openrouter.chat", specificationVersion: "v4" })
    await expect(generateText({ maxRetries: 0, model, prompt: "Hello" })).resolves.toMatchObject({ text: "From chat" })
    expect(secondFetch).not.toHaveBeenCalled()
  })

  it("asks the next model when the first one fails, and reports the failure", async () => {
    const { firstFetch, list, secondFetch } = models(() => failure(500), anthropicMessage)
    const onFallback = vi.fn()
    await expect(generateText({ maxRetries: 0, model: fallbackModel(list, { onFallback }), prompt: "Hello" })).resolves.toMatchObject({ text: "From messages" })
    expect(firstFetch).toHaveBeenCalledTimes(1)
    expect(secondFetch).toHaveBeenCalledTimes(1)
    expect(onFallback).toHaveBeenCalledExactlyOnceWith({ error: expect.objectContaining({ statusCode: 500 }), from: list[0], to: list[1] })
  })

  it("surfaces the error of the last model when every model fails", async () => {
    const { list } = models(() => failure(500), () => failure(529))
    await expect(generateText({ maxRetries: 0, model: fallbackModel(list), prompt: "Hello" })).rejects.toMatchObject({ statusCode: 529 })
  })

  it("moves a stream to the next model when the first one fails before any output", async () => {
    const [, messages] = models(chatCompletion, () => sse([start, ...text, ...end])).list
    const failing = languageModel(anthropic({ apiKey: "ant-key" }), "claude", { fetch: async () => sse([start, overloaded]) })
    const refused = languageModel(anthropic({ apiKey: "ant-key" }), "claude", { fetch: async () => failure(500) })
    const result = streamText({ maxRetries: 0, model: fallbackModel([refused, failing, messages!]), prompt: "Hello" })
    expect(await result.text).toBe("Streamed")
  })

  it("keeps the stream of a model that fails after it produced output", async () => {
    const { list, secondFetch } = models(chatCompletion, anthropicMessage)
    const failing = languageModel(anthropic({ apiKey: "ant-key" }), "claude", { fetch: async () => sse([start, ...text, overloaded]) })
    const errors: unknown[] = []
    const result = streamText({ maxRetries: 0, model: fallbackModel([failing, list[1]!]), onError: ({ error }) => void errors.push(error), prompt: "Hello" })
    let streamed = ""
    for await (const delta of result.textStream) streamed += delta
    expect(streamed).toBe("Streamed")
    expect(errors).toHaveLength(1)
    expect(secondFetch).not.toHaveBeenCalled()
  })

  it("does not send an aborted request to the next model", async () => {
    const controller = new AbortController()
    const { list, secondFetch } = models(() => {
      controller.abort()
      return failure(500)
    }, anthropicMessage)
    await expect(generateText({ abortSignal: controller.signal, maxRetries: 0, model: fallbackModel(list), prompt: "Hello" })).rejects.toThrow()
    expect(secondFetch).not.toHaveBeenCalled()
  })

  it("rejects an empty list", () => {
    expect(() => fallbackModel([])).toThrow("needs a list with one model or more")
  })
})
