import { isRecord } from "@vite-hub/internal/object"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env-lookup"
import { aiGatewayBinding, aiGatewayLanguageModel, aiGatewayOpenAIChat, aiGatewayResponsesRoute, aiGatewayStructuredOutputs, aiGatewaySupports, resolveAiGatewayModelRoute } from "./definition.ts"
import { gatewayDiagnostics } from "./diagnostics.ts"
import { aiGatewayKeyCoolDownMs, coolDownAiGatewayKey } from "./key-pool.ts"

import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamResult } from "@ai-sdk/provider"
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
  return async (input, init) => {
    // The AI SDK signs each request with the placeholder key. Cloudflare supplies the credential, so it must not leave the Worker.
    const headers = new Headers(init?.headers)
    headers.delete("authorization")
    headers.delete("x-api-key")
    return await Reflect.apply(fetch, target, [input, { ...init, headers }])
  }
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

function keyRestsUntil(error: unknown): number | undefined {
  if (!isRecord(error) || (error.statusCode !== 401 && error.statusCode !== 403 && error.statusCode !== 429)) return
  const retryAfter = isRecord(error.responseHeaders) ? error.responseHeaders["retry-after"] : undefined
  const seconds = typeof retryAfter === "string" && retryAfter.trim() ? Number(retryAfter) : Number.NaN
  const time = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : typeof retryAfter === "string" ? Date.parse(retryAfter) : Number.NaN
  return Number.isFinite(time) && time > Date.now() ? time : Date.now() + aiGatewayKeyCoolDownMs
}

/**
 * An AI SDK language model that sends its requests through the gateway. The gateway resolves its URL, key, and headers
 * for each request, from the values that you passed to the preset or from `process.env`.
 *
 * With a list of keys, each request uses the next key. When the provider rejects the key or rate limits it, the key
 * rests and the request runs once more on the next key.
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
  async function call<T>({ abortSignal, providerOptions }: LanguageModelV4CallOptions, run: (model: LanguageModelV4) => PromiseLike<T>): Promise<T> {
    const transport = typeof binding === "string" ? bindingFetch(gateway.name, binding) : options.fetch
    const fetch = nativeChat ? openAIChatFetch(providerOptions, transport) : transport
    let rested: { error: unknown, key: string } | undefined
    for (;;) {
      const resolved = await resolveAiGatewayModelRoute(gateway, route, abortSignal ? { abortSignal } : {}, rested ? { avoidApiKey: rested.key } : {})
      const key = resolved.keyLabel ? resolved.apiKey : undefined
      if (rested && key === rested.key) throw rested.error
      try {
        return await run(await createModel(gateway.name, id, api, provider, resolved, fetch, structuredOutputs))
      }
      catch (error) {
        const until = key ? keyRestsUntil(error) : undefined
        if (!key || until === undefined) throw error
        coolDownAiGatewayKey(gateway, key, until)
        if (rested) throw error
        rested = { error, key }
      }
    }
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
    doGenerate: async callOptions => await call(callOptions, model => model.doGenerate(request(callOptions))),
    doStream: async callOptions => await call(callOptions, model => model.doStream(request(callOptions))),
  }
  const modelRoute: AiGatewayLanguageModelRoute = Object.freeze({ api, gateway: gateway.name, modelId: id })
  return Object.defineProperty(languageModel, aiGatewayLanguageModel, { value: modelRoute })
}

export interface FallbackModelOptions {
  /** Called each time a model fails and the request moves to the next one, for example to log the error. */
  onFallback?: (event: { error: unknown, from: LanguageModelV4, to: LanguageModelV4 }) => void
}

const streamPreamble = new Set(["custom", "raw", "response-metadata", "stream-start"])

async function startedStream(result: LanguageModelV4StreamResult): Promise<LanguageModelV4StreamResult> {
  const reader = result.stream.getReader()
  const held: Awaited<ReturnType<typeof reader.read>>[] = []
  for (;;) {
    const next = await reader.read()
    held.push(next)
    if (next.done || !streamPreamble.has(next.value.type)) break
  }
  const last = held.at(-1)
  if (last && !last.done && last.value.type === "error") {
    await reader.cancel()
    throw last.value.error
  }
  return {
    ...result,
    stream: new ReadableStream({
      cancel: async reason => await reader.cancel(reason),
      async pull(controller) {
        const next = held.shift() ?? await reader.read()
        if (next.done) controller.close()
        else controller.enqueue(next.value)
      },
    }),
  }
}

/**
 * An AI SDK language model that sends each request to the first model and, when that model fails before it produced
 * any output, to the next one. The error of the last model surfaces. A request that the caller aborted is not sent
 * again. The models can use different gateways, and each one reads only its own `providerOptions`.
 *
 * @example
 * import { generateText } from 'ai'
 * import { anthropic, openai } from '@vite-hub/gateways'
 * import { fallbackModel, languageModel } from '@vite-hub/gateways/ai-sdk'
 *
 * const model = fallbackModel([languageModel(openai(), 'gpt-6.3'), languageModel(anthropic(), 'claude-opus-5-5')])
 * await generateText({ model, prompt: 'Hello' })
 */
export function fallbackModel(models: readonly LanguageModelV4[], options: FallbackModelOptions = {}): LanguageModelV4 {
  const [first] = models
  if (!first) throw gatewayDiagnostics.GATEWAYS_R0001({ message: "[vitehub] fallbackModel(models) needs a list with one model or more." })
  async function call<T>(callOptions: LanguageModelV4CallOptions, run: (model: LanguageModelV4) => PromiseLike<T>): Promise<T> {
    let model = first
    for (let index = 1; ; index++) {
      try {
        return await run(model)
      }
      catch (error) {
        const next = models[index]
        if (!next || callOptions.abortSignal?.aborted) throw error
        options.onFallback?.({ error, from: model, to: next })
        model = next
      }
    }
  }
  return {
    specificationVersion: "v4",
    provider: first.provider,
    modelId: first.modelId,
    get supportedUrls() {
      return first.supportedUrls
    },
    doGenerate: async callOptions => await call(callOptions, model => model.doGenerate(callOptions)),
    doStream: async callOptions => await call(callOptions, async model => await startedStream(await model.doStream(callOptions))),
  }
}
