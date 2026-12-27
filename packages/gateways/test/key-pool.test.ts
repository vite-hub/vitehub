import { generateText, streamText } from "ai"
import { describe, expect, it, vi } from "vitest"

import { languageModel } from "../src/ai-sdk.ts"
import { anthropic, cliproxy, vercel } from "../src/index.ts"
import { coolDownAiGatewayKey, resolveAiGatewayRoute, resolveAiGatewaySecret } from "../src/internal.ts"

const keys = (...values: (string | undefined)[]) => values.map(value => () => value)

describe("AI gateway key pool", () => {
  it("selects the next key for each resolution and labels it by position", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", "key-b", "key-c") })
    const routes = []
    for (let index = 0; index < 4; index++) routes.push(await resolveAiGatewayRoute(gateway, "claude-code", {}))
    expect(routes.map(route => route.apiKey)).toEqual(["key-a", "key-b", "key-c", "key-a"])
    expect(routes.map(route => route.keyLabel)).toEqual(["anthropic#1", "anthropic#2", "anthropic#3", "anthropic#1"])
  })

  it("skips keys that resolve to nothing and keeps their position in the label", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", undefined, "key-c", "  ") })
    const routes = []
    for (let index = 0; index < 3; index++) routes.push(await resolveAiGatewayRoute(gateway, "claude-code", {}))
    expect(routes.map(route => route.keyLabel)).toEqual(["anthropic#1", "anthropic#3", "anthropic#1"])
  })

  it("fails like a missing key when no key resolves", async () => {
    await expect(resolveAiGatewayRoute(anthropic({ apiKey: keys(undefined, undefined) }), "claude-code", {})).rejects.toMatchObject({ code: "GATEWAYS_R0002" })
    await expect(resolveAiGatewayRoute(anthropic({ apiKey: [] }), "claude-code", {})).rejects.toMatchObject({ code: "GATEWAYS_R0002" })
  })

  it("rests a key until its reset time and uses it again afterwards", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", "key-b") })
    coolDownAiGatewayKey(gateway, "key-a", Date.now() + 60_000)
    const resting = []
    for (let index = 0; index < 3; index++) resting.push((await resolveAiGatewayRoute(gateway, "claude-code", {})).keyLabel)
    expect(resting).toEqual(["anthropic#2", "anthropic#2", "anthropic#2"])
    coolDownAiGatewayKey(gateway, "key-a", Date.now() - 1)
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {})).keyLabel).toBe("anthropic#1")
  })

  it("uses the key that rests the shortest when every key rests", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", "key-b") })
    coolDownAiGatewayKey(gateway, "key-a", Date.now() + 120_000)
    coolDownAiGatewayKey(gateway, "key-b", Date.now() + 60_000)
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {})).keyLabel).toBe("anthropic#2")
  })

  it("does not rotate when a caller only inspects", async () => {
    const gateway = anthropic({ apiKey: keys("key-a", "key-b") })
    await resolveAiGatewayRoute(gateway, "claude-code", {}, { peek: true })
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {})).keyLabel).toBe("anthropic#1")
  })

  it("does not rest a different credential resolved at the same position", async () => {
    let primary = "key-a"
    const gateway = anthropic({ apiKey: [() => primary, "key-b"] })
    const rejected = await resolveAiGatewayRoute(gateway, "claude-code", {}, { peek: true })
    coolDownAiGatewayKey(gateway, rejected.apiKey, Date.now() + 60_000)
    primary = "key-c"
    expect(await resolveAiGatewayRoute(gateway, "claude-code", {})).toMatchObject({ apiKey: "key-c", keyLabel: "anthropic#1" })
    primary = "key-a"
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {}, { peek: true })).apiKey).toBe("key-b")
  })

  it("accepts sealed secrets and plain strings in one list, on any preset", async () => {
    const gateway = cliproxy({ url: "https://proxy.example", apiKey: ["key-a", { unseal: () => "key-b" }] })
    expect((await resolveAiGatewayRoute(gateway, "codex", {})).keyLabel).toBe("cliproxy#1")
    expect(await resolveAiGatewayRoute(gateway, "codex", {})).toMatchObject({ apiKey: "key-b", keyLabel: "cliproxy#2" })
  })

  it("keeps a single key without a label", async () => {
    const route = await resolveAiGatewayRoute(anthropic({ apiKey: "key-a" }), "claude-code", {})
    expect(route.apiKey).toBe("key-a")
    expect(route).not.toHaveProperty("keyLabel")
    expect(await resolveAiGatewaySecret(["key-x", "key-y"], {})).toBe("key-x")
  })

  it("rejects a list entry that is not a secret", () => {
    // @ts-expect-error A number is not a secret.
    expect(() => anthropic({ apiKey: [1] })).toThrow("apiKey must be")
  })

  it("rejects key lists in headers", () => {
    expect(() => anthropic({ headers: { "x-tenant": ["a", "b"] as never } })).toThrow('header "x-tenant" must be')
  })

  describe("languageModel()", () => {
    const message = () => Response.json({
      content: [{ text: "Hi", type: "text" }],
      id: "msg_1",
      model: "claude",
      role: "assistant",
      stop_reason: "end_turn",
      stop_sequence: null,
      type: "message",
      usage: { input_tokens: 2, output_tokens: 1 },
    })
    const rejected = (status: number, headers?: Record<string, string>) => Response.json({ error: { message: "No.", type: "error" }, type: "error" }, { headers, status })
    const sentKeys = (fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>) => fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("x-api-key"))

    it("rests a rate-limited key and runs the request once more on the next key", async () => {
      const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => new Headers(init?.headers).get("x-api-key") === "key-a" ? rejected(429, { "retry-after": "120" }) : message())
      const gateway = anthropic({ apiKey: keys("key-a", "key-b", "key-c") })
      const model = languageModel(gateway, "claude", { fetch })
      await expect(generateText({ maxRetries: 0, model, prompt: "Hello" })).resolves.toMatchObject({ text: "Hi" })
      await expect(generateText({ maxRetries: 0, model, prompt: "Hello" })).resolves.toMatchObject({ text: "Hi" })
      await expect(generateText({ maxRetries: 0, model, prompt: "Hello" })).resolves.toMatchObject({ text: "Hi" })
      expect(sentKeys(fetch)).toEqual(["key-a", "key-b", "key-c", "key-b"])
    })

    it("moves a streamed request to the next key when the provider rejects the key", async () => {
      const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => new Headers(init?.headers).get("x-api-key") === "key-a"
        ? rejected(401)
        : new Response([
            { message: { content: [], id: "msg_1", model: "claude", role: "assistant", stop_reason: null, stop_sequence: null, type: "message", usage: { input_tokens: 2, output_tokens: 0 } }, type: "message_start" },
            { content_block: { text: "", type: "text" }, index: 0, type: "content_block_start" },
            { delta: { text: "Hi", type: "text_delta" }, index: 0, type: "content_block_delta" },
            { index: 0, type: "content_block_stop" },
            { delta: { stop_reason: "end_turn", stop_sequence: null }, type: "message_delta", usage: { output_tokens: 1 } },
            { type: "message_stop" },
          ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } }))
      const result = streamText({ maxRetries: 0, model: languageModel(anthropic({ apiKey: keys("key-a", "key-b") }), "claude", { fetch }), prompt: "Hello" })
      expect(await result.text).toBe("Hi")
      expect(sentKeys(fetch)).toEqual(["key-a", "key-b"])
    })

    it("stops after the second key and rests both", async () => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () => rejected(429))
      const gateway = anthropic({ apiKey: keys("key-a", "key-b", "key-c") })
      await expect(generateText({ maxRetries: 0, model: languageModel(gateway, "claude", { fetch }), prompt: "Hello" })).rejects.toMatchObject({ statusCode: 429 })
      expect(sentKeys(fetch)).toEqual(["key-a", "key-b"])
      expect((await resolveAiGatewayRoute(gateway, "claude-code", {}, { peek: true })).keyLabel).toBe("anthropic#3")
    })

    it("sends one request when the error is not about the key, or no other key resolves", async () => {
      const failing = vi.fn<typeof globalThis.fetch>(async () => rejected(500))
      await expect(generateText({ maxRetries: 0, model: languageModel(anthropic({ apiKey: keys("key-a", "key-b") }), "claude", { fetch: failing }), prompt: "Hello" })).rejects.toMatchObject({ statusCode: 500 })
      expect(failing).toHaveBeenCalledTimes(1)

      const limited = vi.fn<typeof globalThis.fetch>(async () => rejected(429))
      await expect(generateText({ maxRetries: 0, model: languageModel(anthropic({ apiKey: keys("key-a", undefined) }), "claude", { fetch: limited }), prompt: "Hello" })).rejects.toMatchObject({ statusCode: 429 })
      await expect(generateText({ maxRetries: 0, model: languageModel(anthropic({ apiKey: "key-a" }), "claude", { fetch: limited }), prompt: "Hello" })).rejects.toMatchObject({ statusCode: 429 })
      expect(limited).toHaveBeenCalledTimes(2)
    })

    it("rotates away from a rate-limited vercel() pool key using avoidApiKey and cools it down", async () => {
      const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
        const headers = new Headers(init?.headers)
        if (headers.get("authorization") === "Bearer key-a") return rejected(429, { "retry-after": "120" })
        return Response.json({
          choices: [{ finish_reason: "stop", index: 0, message: { content: "Hi", role: "assistant" } }],
          created: 1,
          id: "chatcmpl_1",
          model: "openai/gpt-5-mini",
          object: "chat.completion",
          usage: { completion_tokens: 1, prompt_tokens: 2, total_tokens: 3 },
        })
      })
      const gateway = vercel({ apiKey: keys("key-a", "key-b", "key-c") })
      const model = languageModel(gateway, "openai/gpt-5-mini", { api: "chat", fetch })
      await expect(generateText({ maxRetries: 0, model, prompt: "Hello" })).resolves.toMatchObject({ text: "Hi" })
      await expect(generateText({ maxRetries: 0, model, prompt: "Hello" })).resolves.toMatchObject({ text: "Hi" })
      await expect(generateText({ maxRetries: 0, model, prompt: "Hello" })).resolves.toMatchObject({ text: "Hi" })
      const authHeaders = fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization"))
      const authMethods = fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("ai-gateway-auth-method"))
      expect(authHeaders).toEqual(["Bearer key-a", "Bearer key-b", "Bearer key-c", "Bearer key-b"])
      expect(authMethods).toEqual(["api-key", "api-key", "api-key", "api-key"])
    })
  })
})
