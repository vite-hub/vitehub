import { describe, expectTypeOf, it } from "vitest"

import { alibaba, anthropic, ask, chatgpt, cliproxy, cloudflare, deepseek, defineAiGateway, google, litellm, minimax, moonshot, ollama, openai, openrouter, typesafe, vercel, zai } from "../src/index.ts"

import { languageModel } from "../src/ai-sdk.ts"

import type { LanguageModelV4 } from "@ai-sdk/provider"
import type { AiGateway, AiGatewayAsk, AiGatewayAskError, AiGatewayHarnessRoute, AskChoiceAnswer } from "../src/index.ts"

describe("AI gateway capabilities", () => {
  it("keeps ChatGPT credentials and model calls behind the Agent runtime", () => {
    const gateway = chatgpt({ connection: "personal" })
    expectTypeOf(gateway.kind).toEqualTypeOf<"chatgpt">()
    // @ts-expect-error A descriptor cannot resolve tokens in application code.
    void gateway.apiKey
    // @ts-expect-error Model calls on this grant require a future model Driver integration.
    void gateway.ask
  })
  it("gives ask() only to gateways that answer Jev questions", () => {
    expectTypeOf(typesafe().ask).toEqualTypeOf<AiGatewayAsk>()
    expectTypeOf(vercel().ask).toEqualTypeOf<AiGatewayAsk>()
    expectTypeOf(cloudflare().ask).toEqualTypeOf<AiGatewayAsk>()
    for (const gateway of [cliproxy(), litellm(), ollama(), openrouter(), openai(), anthropic(), defineAiGateway({ apiKey: "k", baseURL: { codex: "https://proxy.example/v1" }, name: "internal" })]) {
      // @ts-expect-error A model-only gateway has no ask().
      void gateway.ask("state", { spam: ask.if("Is it spam?") })
    }
  })

  it("types the answers from the questions", async () => {
    const [error, answers] = await typesafe().ask("Invoice 42", { label: ask.choice("Which label?", ["invoice", "none"]), spam: ask.if("Is it spam?") })

    expectTypeOf(error).toEqualTypeOf<AiGatewayAskError | undefined>()
    if (error?.code === "GATEWAYS_R0008") {
      expectTypeOf(error.status).toEqualTypeOf<503>()
      expectTypeOf(error.providerStatus).toEqualTypeOf<401 | 403>()
      expectTypeOf(error.requestId).toEqualTypeOf<string | undefined>()
    }
    if (error?.code === "GATEWAYS_R0009") {
      expectTypeOf(error.status).toEqualTypeOf<502>()
      expectTypeOf(error.providerStatus).toEqualTypeOf<number | undefined>()
      expectTypeOf(error.requestId).toEqualTypeOf<string | undefined>()
    }
    if (!error) {
      expectTypeOf(answers).toEqualTypeOf<{
        readonly label: AskChoiceAnswer<{ invoice: null, none: null }>
        readonly spam: boolean
      }>()
    }
  })

  it("accepts every gateway as AiGateway", () => {
    expectTypeOf(vercel()).toExtend<AiGateway>()
    expectTypeOf(cliproxy()).toExtend<AiGateway>()
    expectTypeOf(typesafe()).toExtend<AiGateway<{ ask: true }>>()
  })

  it("types the model APIs that each gateway serves", () => {
    languageModel(cloudflare(), "openai/gpt-5", { api: "chat" })
    // @ts-expect-error Cloudflare /compat does not implement Responses.
    languageModel(cloudflare(), "openai/gpt-5", { api: "responses" })

    const codexGateway = (gateway: AiGateway<{ routes: "codex" }>) => gateway
    const claudeGateway = (gateway: AiGateway<{ routes: "claude-code" }>) => gateway
    codexGateway(openrouter())
    codexGateway(vercel())
    codexGateway(defineAiGateway({ apiKey: "k", baseURL: { codex: "https://proxy.example/v1" }, name: "internal" }))
    claudeGateway(anthropic())
    // @ts-expect-error anthropic() does not serve Codex.
    codexGateway(anthropic())
    // @ts-expect-error openai() does not serve Claude Code.
    claudeGateway(openai())
    // @ts-expect-error cloudflare() serves AI SDK models and ask(), not Drivers.
    codexGateway(cloudflare())
    // @ts-expect-error typesafe() serves no model API.
    codexGateway(typesafe())
    for (const gateway of [moonshot(), minimax({ region: "china" }), zai(), alibaba({ workspaceId: "ws" })]) {
      codexGateway(gateway)
      claudeGateway(gateway)
    }
    claudeGateway(deepseek())
    codexGateway(deepseek())
    // @ts-expect-error alibaba() serves Codex only on a workspace domain.
    codexGateway(alibaba())
    // @ts-expect-error google() serves the Gemini CLI and AI SDK models, not Claude Code.
    claudeGateway(google())
  })

  it("requires the route key for the selected harness configuration", () => {
    const geminiGateway = (gateway: AiGateway<{ routes: AiGatewayHarnessRoute<"gemini"> }>) => gateway
    const opencodeGateway = (gateway: AiGateway<{ routes: AiGatewayHarnessRoute<"opencode"> }>) => gateway
    geminiGateway(google())
    geminiGateway(cliproxy())
    geminiGateway(litellm())
    // @ts-expect-error ollama() has no Gemini API.
    geminiGateway(ollama())
    opencodeGateway(deepseek())
    // @ts-expect-error The Chat Completions configuration needs an openai-compatible URL.
    opencodeGateway(anthropic())
  })

  it("accepts only gateways and model APIs that serve AI SDK models", () => {
    expectTypeOf(languageModel(openrouter(), "google/gemini-3-flash")).toEqualTypeOf<LanguageModelV4>()
    languageModel(openrouter(), "m", { api: "messages" })
    languageModel(openai(), "m", { api: "responses" })
    languageModel(openai({ binding: "OPENAI" }), "m", { api: "responses" })
    // @ts-expect-error A binding supplies the credential.
    anthropic({ apiKey: "k", binding: "CLAUDE" })
    // @ts-expect-error Cloudflare has no OpenRouter provider.
    openrouter({ binding: "ROUTER" })
    languageModel(anthropic({ federation: { federationRuleId: "fdrl_1", identityToken: async () => "jwt", organizationId: "org_1" } }), "m")
    languageModel(openai({ federation: { identityProviderId: "idp_1", serviceAccountId: "sa_1" } }), "m", { api: "responses" })
    // @ts-expect-error OpenAI federation needs serviceAccountId.
    openai({ federation: { identityProviderId: "idp_1" } })
    // @ts-expect-error Anthropic federation takes Anthropic IDs.
    anthropic({ federation: { identityProviderId: "idp_1", serviceAccountId: "sa_1" } })
    // @ts-expect-error A binding and federation both supply the credential.
    openai({ binding: "OPENAI", federation: { identityProviderId: "idp_1", serviceAccountId: "sa_1" } })
    // @ts-expect-error A federation gateway takes no API key.
    anthropic({ apiKey: "k", federation: { federationRuleId: "fdrl_1", organizationId: "org_1" } })
    languageModel(cloudflare(), "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast")
    languageModel(defineAiGateway({ apiKey: "k", baseURL: { codex: "https://proxy.example/v1" }, name: "internal" }), "m", { api: "responses" })
    // @ts-expect-error A codex-only gateway has no Chat Completions URL.
    languageModel(defineAiGateway({ apiKey: "k", baseURL: { codex: "https://proxy.example/v1" }, name: "internal" }), "m", { api: "chat" })
    // @ts-expect-error anthropic() serves Anthropic Messages only.
    languageModel(anthropic(), "m", { api: "chat" })
    languageModel(google(), "gemini-3-flash-preview", { api: "chat" })
    languageModel(deepseek(), "deepseek-chat", { api: "messages" })
    languageModel(moonshot(), "kimi-k2.6", { api: "responses" })
    // @ts-expect-error google() has no Responses API at its OpenAI-compatible endpoint.
    languageModel(google(), "gemini-3-flash-preview", { api: "responses" })
    languageModel(deepseek(), "deepseek-v4-pro", { api: "responses" })
    languageModel(zai(), "glm-5", { api: "responses" })
    // @ts-expect-error The DashScope domain has no Responses API.
    languageModel(alibaba(), "qwen3-max", { api: "responses" })
    languageModel(alibaba({ workspaceId: "ws" }), "qwen3-max", { api: "responses" })
    // @ts-expect-error typesafe() serves no model API.
    languageModel(typesafe(), "m")
    // @ts-expect-error cloudflare() takes typesafeApiKey or providerApiKey, not apiKey.
    cloudflare({ apiKey: "k" })
  })
})
