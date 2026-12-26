import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { generateText, streamText } from "ai"
import { describe, expect, it, vi } from "vitest"

import { languageModel } from "../src/ai-sdk.ts"
import { aiGatewayHarnessRoute, anthropic, openai } from "../src/index.ts"

class Binding {
  calls: { init?: RequestInit, url: string }[] = []
  respond: () => Response
  constructor(respond: () => Response) {
    this.respond = respond
  }

  async fetch(input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit): Promise<Response> {
    this.calls.push({ init, url: String(input) })
    return this.respond()
  }
}

const message = (text: string) => () => Response.json({
  content: [{ text, type: "text" }], id: "msg_1", model: "claude", role: "assistant", stop_reason: "end_turn", stop_sequence: null, type: "message", usage: { input_tokens: 2, output_tokens: 1 },
})

const events = (items: { type: string }[]) => new Response(items.map(item => `event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })

describe("Cloudflare federated_credentials binding", () => {
  it("sends each request through the binding of its own Worker env", async () => {
    const globalFetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("global fetch"))
    const model = languageModel(anthropic({ binding: "CLAUDE" }), "claude-opus-5-5")
    const [first, second] = [new Binding(message("one")), new Binding(message("two"))]
    const ask = (binding: Binding) => runWithActiveCloudflareEnv({ CLAUDE: binding }, async () => (await generateText({ model, prompt: "Hello" })).text)

    expect(await Promise.all([ask(first), ask(second)])).toEqual(["one", "two"])
    expect(first.calls).toHaveLength(1)
    expect(second.calls).toHaveLength(1)
    expect(first.calls[0]!.url).toBe("https://api.anthropic.com/v1/messages")
    expect(JSON.parse(String(first.calls[0]!.init?.body))).toMatchObject({ model: "claude-opus-5-5" })
    for (const call of [first.calls[0]!, second.calls[0]!]) {
      const headers = new Headers(call.init?.headers)
      expect(headers.has("authorization")).toBe(false)
      expect(headers.has("x-api-key")).toBe(false)
    }
    expect(globalFetch).not.toHaveBeenCalled()
    globalFetch.mockRestore()
  })

  it("streams and passes the abort signal", async () => {
    const binding = new Binding(() => events([
      { type: "message_start", message: { content: [], id: "msg_1", model: "claude", role: "assistant", stop_reason: null, stop_sequence: null, type: "message", usage: { input_tokens: 2, output_tokens: 0 } } },
      { type: "content_block_start", content_block: { text: "", type: "text" }, index: 0 },
      { type: "content_block_delta", delta: { text: "Hi", type: "text_delta" }, index: 0 },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ] as { type: string }[]))
    const text = await runWithActiveCloudflareEnv({ CLAUDE: binding }, async () =>
      await streamText({ abortSignal: new AbortController().signal, model: languageModel(anthropic({ binding: "CLAUDE" }), "claude-opus-5-5"), prompt: "Hello" }).text)

    expect(text).toBe("Hi")
    expect(binding.calls[0]!.init?.signal).toBeInstanceOf(AbortSignal)
  })

  it("serves both OpenAI model APIs", async () => {
    const binding = new Binding(() => new Response("no", { status: 400 }))
    for (const api of ["chat", "responses"] as const) {
      const model = languageModel(openai({ binding: "OPENAI" }), "gpt-5", { api })
      await expect(runWithActiveCloudflareEnv({ OPENAI: binding }, async () => await generateText({ maxRetries: 0, model, prompt: "Hello" }))).rejects.toThrow()
    }
    expect(binding.calls.map(call => call.url)).toEqual(["https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/responses"])
    for (const call of binding.calls) {
      const headers = new Headers(call.init?.headers)
      expect(headers.has("authorization")).toBe(false)
      expect(headers.has("x-api-key")).toBe(false)
    }
  })

  it("keeps the error code of the binding", async () => {
    const binding = new Binding(() => {
      throw new Error("anthropic_exchange_denied: The provider rejected the exchange")
    })
    const model = languageModel(anthropic({ binding: "CLAUDE" }), "claude-opus-5-5")
    await expect(runWithActiveCloudflareEnv({ CLAUDE: binding }, async () => await generateText({ model, prompt: "Hello" }))).rejects.toThrow("anthropic_exchange_denied")
  })

  it("fails without the binding, even when an API key variable is set", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "a-key")
    const model = languageModel(anthropic({ binding: "CLAUDE" }), "claude-opus-5-5")
    await expect(generateText({ model, prompt: "Hello" })).rejects.toMatchObject({ code: "GATEWAYS_BINDING_MISSING", message: expect.stringContaining("CLAUDE") })
    await expect(runWithActiveCloudflareEnv({ CLAUDE: "text" }, async () => await generateText({ model, prompt: "Hello" }))).rejects.toMatchObject({ code: "GATEWAYS_BINDING_MISSING" })
    vi.unstubAllEnvs()
  })

  it("rejects Drivers and other credentials", () => {
    expect(aiGatewayHarnessRoute(anthropic({ binding: "CLAUDE" }), "claude-code")).toBeUndefined()
    expect(aiGatewayHarnessRoute(openai({ binding: "OPENAI" }), "codex")).toBeUndefined()
    // @ts-expect-error A binding supplies the credential.
    expect(() => anthropic({ apiKey: "k", binding: "CLAUDE" })).toThrow(expect.objectContaining({ code: "GATEWAYS_R0001" }))
    expect(() => openai({ binding: "" })).toThrow(expect.objectContaining({ code: "GATEWAYS_R0001" }))
    expect(() => languageModel(openai({ binding: "OPENAI" }), "gpt-5", { fetch: globalThis.fetch })).toThrow(expect.objectContaining({ code: "GATEWAYS_R0001" }))
  })
})
