import { emulate } from "@vite-hub/gateways"
import { aiGatewayLanguageModel } from "@vite-hub/gateways/internal"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { readHostEnv } from "@vite-hub/channels/server/internal"

import type { AiGatewayLanguageModelRoute } from "@vite-hub/gateways/internal"
import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider"
import type { BuiltInEnvContext } from "@vite-hub/channels/server/internal"

declare global {
  interface ImportMeta {
    dev?: boolean
  }
}

/** The Server Env variable that sends every Agent model request to the AI emulator when it is `emulate`. */
export const modelEmulationEnv = "VITEHUB_MODELS"

/** The host variable with the origin of the AI emulator. */
export const emulatorUrlEnv = "VITEHUB_EMULATE_URL"

export const devModelFallbackUrlEnv = "VITEHUB_DEV_MODEL_FALLBACK_URL"

/** The gateway name that Invocation and inspection metadata show for an emulated model. */
export const emulatedGateway = "emulate"

type ModelApi = AiGatewayLanguageModelRoute["api"]

function hostContext(context: BuiltInEnvContext): BuiltInEnvContext {
  const env = context.cloudflare?.env ?? getActiveCloudflareEnv()
  return env ? { ...context, cloudflare: { env } } : context
}

/**
 * The AI emulator origin when `VITEHUB_MODELS=emulate` is set, else undefined. It reads `emulatorUrl()` and
 * falls back to `http://localhost:4014`, as `emulate()` does. It reads no credentials, so inspection can call it.
 */
export function modelEmulatorUrl(context: BuiltInEnvContext = {}): string | undefined {
  if (!isModelEmulationRequested(context)) return
  return emulatorUrl(context) ?? "http://localhost:4014"
}

/** Whether `VITEHUB_MODELS=emulate` is set. It never throws, so inspection can show the switch in every environment. */
export function isModelEmulationRequested(context: BuiltInEnvContext = {}): boolean {
  return readHostEnv([modelEmulationEnv], hostContext(context)) === "emulate"
}

// SAFETY: Vite sets env.PROD. Node and Nitro can leave env undefined.
const viteProduction = (import.meta as { env?: { PROD?: boolean } }).env?.PROD === true

function isProduction(host: BuiltInEnvContext): boolean {
  if (import.meta.dev === false || viteProduction) return true
  return readHostEnv(["NODE_ENV"], host) === "production"
}

/**
 * Whether Agent models run on the AI emulator. A run calls it before it reads a credential or builds a model.
 * The switch fails in production, and an unknown value fails, so a typo never reaches a real provider.
 */
export function resolveModelEmulation(context: BuiltInEnvContext = {}): boolean {
  const host = hostContext(context)
  const value = readHostEnv([modelEmulationEnv], host)
  if (value === undefined) return false
  if (value !== "emulate") throw agentDiagnostics.AGENT_MODELS_INVALID({ value: String(value) })
  if (isProduction(host)) throw agentDiagnostics.AGENT_MODELS_EMULATE_IN_PRODUCTION()
  return true
}

/**
 * The origin of the AI emulator from the `VITEHUB_EMULATE_URL` host variable, or undefined. Like `VITEHUB_MODELS`, it
 * reads no other Server Env value, so an unset required key of a real provider cannot stop an emulated run.
 */
export function emulatorUrl(context: BuiltInEnvContext = {}): string | undefined {
  const url = readHostEnv([emulatorUrlEnv], hostContext(context))
  return typeof url === "string" ? url : undefined
}

export function devModelFallbackUrl(context: BuiltInEnvContext = {}): string | undefined {
  const host = hostContext(context)
  if (isProduction(host)) return
  const url = readHostEnv([devModelFallbackUrlEnv], host)
  return typeof url === "string" ? url : undefined
}

export function missingKeyEmulatorUrl(context: BuiltInEnvContext = {}): string | undefined {
  const host = hostContext(context)
  if (readHostEnv(["VERCEL_OIDC_TOKEN"], host)) return
  return devModelFallbackUrl(host)
}

/** The route of a model from `languageModel()` or the ChatGPT plan, or undefined for any other model object. */
export function languageModelRoute(model: unknown): AiGatewayLanguageModelRoute | undefined {
  if (typeof model !== "object" || model === null) return
  const route: unknown = Reflect.get(model, aiGatewayLanguageModel)
  if (typeof route !== "object" || route === null) return
  // SAFETY: Only languageModel() and the ChatGPT plan model set this symbol, with a frozen route.
  return route as AiGatewayLanguageModelRoute
}

/**
 * The model API of an AI Gateway model ID on the emulator: `openai/*` uses OpenAI Responses, `anthropic/*` uses
 * Anthropic Messages, and every other ID uses Chat Completions.
 */
export function emulatedModelApi(id: string): ModelApi {
  if (id.startsWith("openai/")) return "responses"
  if (id.startsWith("anthropic/")) return "messages"
  return "chat"
}

function wholeWordIndex(text: string, name: string): number {
  const word = /[\w-]/
  for (let index = text.indexOf(name); index !== -1; index = text.indexOf(name, index + 1)) {
    if (!word.test(text[index - 1] ?? "") && !word.test(text[index + name.length] ?? "")) return index
  }
  return -1
}

/**
 * The call options with the tool that the latest user message names forced, so the emulator calls it with arguments
 * from its input schema. It acts only when the prompt ends with a user message, the call sets no tool choice of its
 * own, and a function tool name stands in the text as a whole word. The tool named first wins.
 */
export function withNamedToolChoice(options: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  if (options.toolChoice && options.toolChoice.type !== "auto") return options
  const last = options.prompt.at(-1)
  if (last?.role !== "user") return options
  const text = last.content.map(part => part.type === "text" ? part.text : "").join("\n")
  let named: { name: string, index: number } | undefined
  for (const tool of options.tools ?? []) {
    if (tool.type !== "function") continue
    const index = wholeWordIndex(text, tool.name)
    if (index !== -1 && (!named || index < named.index)) named = { name: tool.name, index }
  }
  return named ? { ...options, toolChoice: { type: "tool", toolName: named.name } } : options
}

/**
 * A model that sends its requests to the AI emulator at `emulatorUrl()`. When the latest user message names a tool,
 * the emulator calls that tool, unless a rule matches first.
 */
export async function emulatedLanguageModel(modelId: string, api: ModelApi, context: BuiltInEnvContext, url = emulatorUrl(context)): Promise<LanguageModelV4> {
  if (import.meta.dev === false) throw agentDiagnostics.AGENT_MODELS_EMULATE_IN_PRODUCTION()
  if (viteProduction) throw agentDiagnostics.AGENT_MODELS_EMULATE_IN_PRODUCTION()
  const { languageModel } = await import("@vite-hub/gateways/ai-sdk")
  const model = languageModel(emulate(url ? { url } : {}), modelId, { api })
  const emulated: LanguageModelV4 = {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    get supportedUrls() {
      return model.supportedUrls
    },
    doGenerate: options => model.doGenerate(withNamedToolChoice(options)),
    doStream: options => model.doStream(withNamedToolChoice(options)),
  }
  return Object.defineProperty(emulated, aiGatewayLanguageModel, { value: languageModelRoute(model) })
}

/**
 * The emulated form of a model object. A model from `languageModel()` or the ChatGPT plan keeps its model API and ID.
 * Any other model object calls its own provider, so it fails instead.
 */
export async function emulatedModelObject(model: unknown, context: BuiltInEnvContext): Promise<LanguageModelV4> {
  const route = languageModelRoute(model)
  if (route) return await emulatedLanguageModel(route.modelId, route.api, context)
  const provider: unknown = typeof model === "object" && model !== null ? Reflect.get(model, "provider") : undefined
  throw agentDiagnostics.AGENT_MODELS_EMULATE_MODEL_UNSUPPORTED({ provider: typeof provider === "string" && provider ? provider : "unknown" })
}
