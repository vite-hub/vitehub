import { isRecord } from "@vite-hub/internal/object"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env-lookup"
import { aiGatewayBinding, aiGatewayLanguageModel, aiGatewayOpenAIChat, aiGatewayResponsesRoute, aiGatewayStructuredOutputs, aiGatewaySupports, resolveAiGatewayModelRoute } from "./definition.ts"
import { gatewayDiagnostics } from "./diagnostics.ts"

import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider"
import type { AiGatewayLanguageModelRoute, AiGatewayModelRoute } from "./definition.ts"
import type { AiGateway, AiGatewayCapabilities, AiGatewayRoute } from "./types.ts"

/**
 * The model APIs that `languageModel()` can call, for the routes of a gateway:
 * - `chat`: OpenAI Chat Completions at the `openai-compatible` URL, with `@ai-sdk/openai-compatible`. The `openai()`
 *   preset uses `@ai-sdk/openai`.
 * - `responses`: OpenAI Responses with `@ai-sdk/openai`. Uses the `openai-compatible` URL, else the `codex` URL,
 *   unless the preset specifies a separate Responses endpoint.
 * - `messages`: Anthropic Messages at the `claude-code` URL, with `@ai-sdk/anthropic`.
 */
export type AiGatewayModelApi<TRoutes extends AiGatewayRoute = AiGatewayRoute> =
  | ("openai-compatible" extends TRoutes ? "chat" | "responses" : never)
  | ("codex" extends TRoutes ? "responses" : never)
  | ("claude-code" extends TRoutes ? "messages" : never)

export interface AiGatewayLanguageModelOptions<TApi extends AiGatewayModelApi = AiGatewayModelApi> {
  /** The model API to call. Default: `chat` when the gateway has an `openai-compatible` URL, else `messages`, else `responses`. */
  api?: TApi
  /** Custom fetch implementation for model requests. Default: `globalThis.fetch`. A gateway with `binding` rejects it. */
  fetch?: typeof globalThis.fetch
}

type ServesModels<TRoutes extends AiGatewayRoute> = [AiGatewayModelApi<TRoutes>] extends [never]
  ? { readonly "This gateway serves no model API. Use a gateway with an openai-compatible, claude-code, or codex baseURL.": never }
  : unknown

const packages = {
  "chat": "@ai-sdk/openai-compatible",
  "messages": "@ai-sdk/anthropic",
  "responses": "@ai-sdk/openai",
} as const

type ModelPackage = typeof packages[AiGatewayModelApi]

function packageOf(gateway: AiGateway, api: AiGatewayModelApi): ModelPackage {
  return api === "chat" && Reflect.get(gateway, aiGatewayOpenAIChat) === true ? "@ai-sdk/openai" : packages[api]
}

function defaultApi(gateway: AiGateway): AiGatewayModelApi {
  if (aiGatewaySupports(gateway, "openai-compatible")) return "chat"
  if (aiGatewaySupports(gateway, "claude-code")) return "messages"
  return "responses"
}

function routeOf(gateway: AiGateway, api: AiGatewayModelApi): AiGatewayRoute {
  if (api === "messages") return "claude-code"
  if (api === "responses" && (Reflect.get(gateway, aiGatewayResponsesRoute) === "codex" || !aiGatewaySupports(gateway, "openai-compatible"))) return "codex"
  return "openai-compatible"
}

function missingProvider(api: AiGatewayModelApi, name: ModelPackage): (error: unknown) => never {
  return (error) => {
    throw gatewayDiagnostics.GATEWAYS_R0010({
      message: `[vitehub] The "${api}" model API needs the ${name} package. Install it with: pnpm add ${name}`,
      cause: error,
    })
  }
}

function headerRecord(route: AiGatewayModelRoute): Record<string, string> {
  return Object.fromEntries([...route.headers, ...(route.auth === "x-api-key" && route.apiKey ? [["x-api-key", route.apiKey]] : [])])
}

const sdkChatFields = new Set(["messages", "tools", "tool_choice", "stream", "stream_options"])

function openAIChatFetch(providerOptions: LanguageModelV4CallOptions["providerOptions"], fetch = globalThis.fetch): typeof fetch {
  const overrides = Object.entries(providerOptions?.openai ?? {}).filter(([key, value]) =>
    /^[a-z][a-z0-9_]*$/.test(key) && !sdkChatFields.has(key) && !(key === "logprobs" && typeof value === "number"),
  )
  if (!overrides.length) return fetch
  return async (input, init) => {
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined
    return await fetch(input, isRecord(body) ? { ...init, body: JSON.stringify({ ...body, ...Object.fromEntries(overrides) }) } : init)
  }
}

type JsonFormat = Extract<NonNullable<LanguageModelV4CallOptions["responseFormat"]>, { type: "json" }>

function withSchema(prompt: LanguageModelV4CallOptions["prompt"], schema: NonNullable<JsonFormat["schema"]>): LanguageModelV4CallOptions["prompt"] {
  const instruction = `Answer with a JSON object that matches this JSON schema:\n${JSON.stringify(schema)}`
  const [first, ...rest] = prompt
  if (first?.role === "system") return [{ ...first, content: `${first.content}\n\n${instruction}` }, ...rest]
  const lastUser = prompt.findLastIndex(message => message.role === "user")
  return prompt.map((message, index) => {
    if (index !== lastUser || message.role !== "user") return message
    const lastPart = message.content.at(-1)
    const content = lastPart?.type === "text"
      ? [...message.content.slice(0, -1), { ...lastPart, text: `${lastPart.text}\n\n${instruction}` }]
      : [...message.content, { text: instruction, type: "text" as const }]
    return { ...message, content }
  })
}

function bindingFetch(gateway: string, binding: string): typeof globalThis.fetch {
  const target = getActiveCloudflareEnv()?.[binding]
  const fetch: unknown = isRecord(target) ? target.fetch : undefined
  if (typeof fetch !== "function") throw gatewayDiagnostics.GATEWAYS_BINDING_MISSING({ binding, gateway })
  return async (input, init) => await Reflect.apply(fetch, target, [input, init])
}

async function createModel(name: string, modelId: string, api: AiGatewayModelApi, provider: ModelPackage, route: AiGatewayModelRoute, fetch?: typeof globalThis.fetch, structuredOutputs = false): Promise<LanguageModelV4> {
  const headers = headerRecord(route)
  const shared = { headers, name, ...(fetch ? { fetch } : {}) }
  if (api === "chat" && provider === "@ai-sdk/openai-compatible") {
    const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible").catch(missingProvider(api, provider))
    return createOpenAICompatible({
      ...shared,
      baseURL: route.baseURL,
      includeUsage: true,
      ...(structuredOutputs ? { supportsStructuredOutputs: true } : {}),
      ...(route.apiKey && route.auth === "bearer" ? { apiKey: route.apiKey } : {}),
    }).chatModel(modelId)
  }
  const apiKey = route.apiKey
  if (!apiKey) {
    throw gatewayDiagnostics.GATEWAYS_R0002({ message: `[vitehub] Gateway "${name}" needs an API key for the "${api}" model API. Pass apiKey${api === "chat" ? "" : `, or use api: "chat"`}.` })
  }
  if (api === "chat" || api === "responses") {
    const { createOpenAI } = await import("@ai-sdk/openai").catch(missingProvider(api, "@ai-sdk/openai"))
    const openai = createOpenAI({
      ...shared,
      apiKey,
      baseURL: route.baseURL,
      fetch: route.auth === "x-api-key" ? async (input, init) => {
        const headers = new Headers(init?.headers)
        headers.delete("authorization")
        headers.set("x-api-key", apiKey)
        return await (fetch ?? globalThis.fetch)(input, { ...init, headers })
      } : fetch,
    })
    return api === "chat" ? openai.chat(modelId) : openai.responses(modelId)
  }
  const { createAnthropic } = await import("@ai-sdk/anthropic").catch(missingProvider(api, "@ai-sdk/anthropic"))
  return createAnthropic({
    ...shared,
    baseURL: `${route.baseURL}/v1`,
    ...(route.auth === "x-api-key" ? { apiKey } : { authToken: apiKey }),
  }).languageModel(modelId)
}

/**
 * An AI SDK language model that sends its requests through the gateway. The gateway resolves its URL, key, and headers
 * for each request, from the values that you passed to the preset or from `process.env`.
 *
 * @example
 * import { generateText } from 'ai'
 * import { openrouter } from '@vite-hub/gateways'
 * import { languageModel } from '@vite-hub/gateways/ai-sdk'
 *
 * await generateText({ model: languageModel(openrouter(), 'google/gemini-3-flash'), prompt: 'Hello' })
 */
export function languageModel<const TRoutes extends AiGatewayRoute, const TApis extends AiGatewayCapabilities["apis"] = AiGatewayCapabilities["apis"]>(
  gateway: AiGateway<{ apis: TApis, routes: TRoutes }> & ServesModels<TRoutes>,
  modelId: string,
  options: AiGatewayLanguageModelOptions<Extract<AiGatewayModelApi<TRoutes>, NoInfer<TApis>>> = {},
): LanguageModelV4 {
  if (typeof gateway !== "object" || gateway === null || typeof gateway.baseURL !== "object" || gateway.baseURL === null) {
    throw gatewayDiagnostics.GATEWAYS_R0001({ message: "[vitehub] languageModel(gateway, modelId) needs a gateway from a preset or defineAiGateway(). For chatgpt(), set driver: { model, gateway: chatgpt() } on an Agent." })
  }
  if (typeof modelId !== "string" || !modelId.trim()) throw gatewayDiagnostics.GATEWAYS_R0001({ message: "[vitehub] languageModel(gateway, modelId) needs a non-empty model ID." })
  const api: AiGatewayModelApi = options.api ?? defaultApi(gateway)
  if (!packages[api]) throw gatewayDiagnostics.GATEWAYS_R0001({ message: `[vitehub] languageModel() api must be "chat", "responses", or "messages".` })
  const route = routeOf(gateway, api)
  if (gateway.modelApis && !gateway.modelApis.some(supported => supported === api)) {
    throw gatewayDiagnostics.GATEWAYS_R0004({ message: `[vitehub] Gateway "${gateway.name}" does not serve the "${api}" model API. Choose api: ${gateway.modelApis.map(supported => `"${supported}"`).join(" or ")}.` })
  }
  if (!aiGatewaySupports(gateway, route)) {
    throw gatewayDiagnostics.GATEWAYS_R0004({ message: `[vitehub] Gateway "${gateway.name}" does not serve the "${api}" model API. Set baseURL["${route}"] or choose another api.` })
  }
  const binding: unknown = Reflect.get(gateway, aiGatewayBinding)
  if (binding !== undefined && options.fetch) throw gatewayDiagnostics.GATEWAYS_R0001({ message: `[vitehub] Gateway "${gateway.name}" sends requests through its Cloudflare binding. Remove fetch from languageModel().` })
  const id = modelId.trim()
  const provider = packageOf(gateway, api)
  const structuredOutputs = Reflect.get(gateway, aiGatewayStructuredOutputs) === true
  const nativeChat = api === "chat" && provider === "@ai-sdk/openai"
  const model = async ({ abortSignal, providerOptions }: LanguageModelV4CallOptions) => {
    const resolved = await resolveAiGatewayModelRoute(gateway, route, abortSignal ? { abortSignal } : {})
    const transport = typeof binding === "string" ? bindingFetch(gateway.name, binding) : options.fetch
    const fetch = nativeChat ? openAIChatFetch(providerOptions, transport) : transport
    return await createModel(gateway.name, id, api, provider, resolved, fetch, structuredOutputs)
  }
  function request(callOptions: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
    const format = callOptions.responseFormat
    if (api !== "chat" || format?.type !== "json" || (structuredOutputs && !nativeChat)) return callOptions
    return {
      ...callOptions,
      prompt: format.schema === undefined ? callOptions.prompt : withSchema(callOptions.prompt, format.schema),
      responseFormat: { type: "json" },
    }
  }
  const languageModel: LanguageModelV4 = {
    specificationVersion: "v4",
    provider: `${gateway.name}.${api}`,
    modelId: id,
    get supportedUrls() {
      return createModel(gateway.name, id, api, provider, { apiKey: "unused", auth: "bearer", baseURL: "https://gateway.invalid", headers: [] }, undefined, structuredOutputs).then(resolved => resolved.supportedUrls)
    },
    doGenerate: async callOptions => await (await model(callOptions)).doGenerate(request(callOptions)),
    doStream: async callOptions => await (await model(callOptions)).doStream(request(callOptions)),
  }
  const modelRoute: AiGatewayLanguageModelRoute = Object.freeze({ api, gateway: gateway.name, modelId: id })
  return Object.defineProperty(languageModel, aiGatewayLanguageModel, { value: modelRoute })
}
