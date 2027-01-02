import { gatewayDiagnostics } from "./diagnostics.ts"
import { aiGatewayKeyLabel, selectAiGatewayKey } from "./key-pool.ts"

import type { AiGatewayApiKey, AiGatewayContext, AiGatewayDefinition, AiGatewayRoute, AiGatewaySecret, AiGatewayValue } from "./types.ts"
import { isRecord } from "@vite-hub/internal/object"

const gatewayKeys = new Set(["apiKey", "apiKeyEnv", "auth", "baseURL", "headers", "name"])
const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const environmentName = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Marks an AI gateway that answers Jev questions. A symbol key, so key checks and copies skip it. Such a gateway may
 * have no model API base URL.
 */
export const aiGatewayAsks: unique symbol = Symbol.for("vitehub.aiGateway.ask")

/**
 * Credentials that the model requests of a gateway may leave out, such as the provider key of a Cloudflare AI Gateway
 * that stores provider keys. A symbol key, so key checks and copies skip it. Driver routes still need every value.
 */
export const aiGatewayOptionalCredentials: unique symbol = Symbol.for("vitehub.aiGateway.optionalCredentials")

/**
 * Marks a gateway whose `openai-compatible` URL is the OpenAI API itself, such as `openai()`. Its `chat` model API then
 * uses `@ai-sdk/openai`, the package that serves OpenAI, so the app needs no `@ai-sdk/openai-compatible`.
 */
export const aiGatewayOpenAIChat: unique symbol = Symbol.for("vitehub.aiGateway.openaiChat")

export const aiGatewayResponsesRoute: unique symbol = Symbol.for("vitehub.aiGateway.responsesRoute")

export const aiGatewaySdkOnly: unique symbol = Symbol.for("vitehub.aiGateway.sdkOnly")

/** The name of the Cloudflare `federated_credentials` binding that sends the model requests of a gateway. */
export const aiGatewayBinding: unique symbol = Symbol.for("vitehub.aiGateway.binding")

/**
 * Marks a gateway whose Chat Completions endpoint accepts a JSON schema in `response_format`. A symbol key, so key
 * checks and copies skip it. `languageModel()` then sends the output schema on `api: "chat"`, not plain `json_object`.
 */
export const aiGatewayStructuredOutputs: unique symbol = Symbol.for("vitehub.aiGateway.structuredOutputs")

/**
 * The route of a model that `languageModel()` returns: its gateway name, model API, and model ID. A symbol key, so key
 * checks and copies skip it. ViteHub Agents read it to send the same model to the AI emulator.
 */
export const aiGatewayLanguageModel: unique symbol = Symbol.for("vitehub.aiGateway.languageModel")

/** The value of `aiGatewayLanguageModel`. */
export interface AiGatewayLanguageModelRoute {
  api: "chat" | "messages" | "responses"
  gateway: string
  modelId: string
}

/** Resolves model credentials together with headers that depend on their source. */
export const aiGatewayModelCredentials: unique symbol = Symbol.for("vitehub.aiGateway.modelCredentials")

export type AiGatewayModelCredentialsResolver = (context: AiGatewayContext, options?: KeySelectionOptions) => Promise<{
  apiKey?: string
  headers: [string, string][]
}>

/** The value of `aiGatewayOptionalCredentials`. `missing` is the message when no credential resolves. */
export interface AiGatewayOptionalCredentials {
  apiKey: boolean
  headers: readonly string[]
  missing: string
}

const routes: readonly AiGatewayRoute[] = ["codex", "claude-code", "gemini", "openai-compatible"]

function isResolver(value: unknown): boolean {
  return typeof value === "function" || (isRecord(value) && typeof value.resolve === "function")
}

function invalid(message: string): never {
  throw gatewayDiagnostics.GATEWAYS_R0001({ message: `[vitehub] ${message}` })
}

function validBaseURL(name: string, route: string, url: unknown, fail: (message: string) => never): string {
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
    fail(`Gateway "${name}" baseURL["${route}"] must be an http or https URL.`)
  }
  return url.replace(/\/+$/, "")
}

function isSecretInput(value: unknown): boolean {
  return typeof value === "string" || isResolver(value) || (isRecord(value) && typeof value.unseal === "function")
}

const missingSecret = () => undefined

/** Validate a gateway definition and return a frozen copy with its model API routes. */
export function normalizeAiGateway(value: unknown): AiGatewayDefinition {
  if (!isRecord(value)) invalid("A gateway must be an object.")
  const unknown = Object.keys(value).filter(key => !gatewayKeys.has(key))
  if (unknown.length) invalid(`A gateway does not support: ${unknown.join(", ")}.`)
  if (typeof value.name !== "string" || !value.name.trim()) invalid("A gateway name must be a non-empty string.")
  const name = value.name.trim()
  if (!isRecord(value.baseURL)) invalid(`Gateway "${name}" baseURL must be an object keyed by model API.`)
  const baseURL: AiGatewayDefinition["baseURL"] = {}
  for (const [key, url] of Object.entries(value.baseURL)) {
    const route = routes.find(item => item === key)
    if (!route) invalid(`Gateway "${name}" baseURL has an unknown model API "${key}". Use ${routes.map(item => `"${item}"`).join(", ")}.`)
    if (url === undefined) continue
    if (isResolver(url)) {
      // SAFETY: The resolver shape is checked above; its URL is validated when it resolves.
      baseURL[route] = url as AiGatewayValue<string>
      continue
    }
    baseURL[route] = validBaseURL(name, route, url, invalid)
  }
  if (!Object.keys(baseURL).length && Reflect.get(value, aiGatewayAsks) !== true) invalid(`Gateway "${name}" must set a baseURL for ${routes.map(item => `"${item}"`).join(", ")}.`)
  if (value.auth !== undefined && value.auth !== "bearer" && value.auth !== "x-api-key") invalid(`Gateway "${name}" auth must be "bearer" or "x-api-key".`)
  if (value.apiKey !== undefined && !(Array.isArray(value.apiKey)
    ? value.apiKey.every(item => item === undefined || isSecretInput(item))
    : isSecretInput(value.apiKey))) {
    invalid(`Gateway "${name}" apiKey must be a string, sealed secret, resolver, or list of these values.`)
  }
  if (value.apiKeyEnv !== undefined && (!Array.isArray(value.apiKeyEnv) || !value.apiKeyEnv.every(item => typeof item === "string" && environmentName.test(item)))) {
    invalid(`Gateway "${name}" apiKeyEnv must be a list of environment variable names.`)
  }
  const configuredKey = Object.hasOwn(value, "apiKey") && value.apiKey === undefined ? missingSecret : value.apiKey
  const apiKey = Array.isArray(configuredKey) ? Object.isFrozen(configuredKey) ? configuredKey : Object.freeze(configuredKey.map(item => item ?? missingSecret)) : configuredKey
  const apiKeyEnv = Array.isArray(value.apiKeyEnv) ? value.apiKeyEnv.filter((item): item is string => typeof item === "string") : undefined
  if (apiKey === undefined && !apiKeyEnv?.length) invalid(`Gateway "${name}" needs apiKey or apiKeyEnv.`)
  let headers: AiGatewayDefinition["headers"]
  if (value.headers !== undefined) {
    if (!isRecord(value.headers)) invalid(`Gateway "${name}" headers must be an object.`)
    headers = {}
    for (const [header, item] of Object.entries(value.headers)) {
      if (!headerName.test(header)) invalid(`Gateway "${name}" header name "${header}" is not a valid HTTP header name.`)
      if (/^(?:authorization|x-api-key)$/i.test(header)) invalid(`Gateway "${name}" sets the API key with apiKey, not with the "${header}" header.`)
      if (item === undefined) {
        headers[header] = missingSecret
        continue
      }
      if (!isSecretInput(item)) invalid(`Gateway "${name}" header "${header}" must be a string, sealed secret, or resolver.`)
      // SAFETY: isSecretInput validated the secret input shape above.
      headers[header] = item as AiGatewaySecret
    }
  }
  const normalized: AiGatewayDefinition = {
    name,
    baseURL: Object.freeze(baseURL),
    // SAFETY: isSecretInput validated the apiKey shape before freezing the route definition.
    ...(apiKey === undefined ? {} : { apiKey: apiKey as AiGatewayApiKey }),
    ...(apiKeyEnv === undefined ? {} : { apiKeyEnv: Object.freeze(apiKeyEnv) }),
    ...(value.auth === undefined ? {} : { auth: value.auth }),
    ...(headers === undefined ? {} : { headers: Object.freeze(headers) }),
  }
  if (Reflect.get(value, aiGatewaySdkOnly) === true) Object.defineProperty(normalized, aiGatewaySdkOnly, { value: true })
  return Object.freeze(normalized)
}

/** A value or the result of its resolver. */
export async function resolveAiGatewayValue<T>(value: AiGatewayValue<T>, context: AiGatewayContext): Promise<T> {
  if (typeof value === "function") return await (value as (context: AiGatewayContext) => T | Promise<T>)(context)
  if (isRecord(value) && typeof value.resolve === "function") return await (value as { resolve: (context: AiGatewayContext) => T | Promise<T> }).resolve(context)
  return value as T
}

async function resolveSingleSecret(value: AiGatewaySecret, context: AiGatewayContext): Promise<string | undefined> {
  const resolved: unknown = await resolveAiGatewayValue(value, context)
  const secret = isRecord(resolved) && typeof resolved.unseal === "function" ? Reflect.apply(resolved.unseal, resolved, []) : resolved
  return typeof secret === "string" && secret.trim() ? secret.trim() : undefined
}

interface KeySelectionOptions {
  peek?: boolean
  avoidApiKey?: string
}

async function resolveKeyFromList(name: string, keys: readonly AiGatewaySecret[], context: AiGatewayContext, options: KeySelectionOptions = {}): Promise<{ label?: string, value?: string }> {
  const values = await Promise.all(keys.map(async key => await resolveSingleSecret(key, context)))
  const index = selectAiGatewayKey(keys, values, { advance: !options.peek, avoidApiKey: options.avoidApiKey })
  return index === undefined ? {} : { label: aiGatewayKeyLabel(name, index), value: values[index] }
}

/** A secret as a trimmed string, or undefined when it is missing or empty. A list of keys selects its next usable key. */
export async function resolveAiGatewaySecret(value: AiGatewayApiKey, context: AiGatewayContext): Promise<string | undefined> {
  if (Array.isArray(value)) return (await resolveKeyFromList("key", value, context)).value
  return await resolveSingleSecret(value as AiGatewaySecret, context)
}

/** One model API route of a gateway, with its key and headers resolved. */
export interface AiGatewayResolvedRoute {
  apiKey: string
  /** The label of the selected key when `apiKey` is a list, such as `anthropic#2`. It never holds the secret. */
  keyLabel?: string
  auth: "bearer" | "x-api-key" | "x-goog-api-key"
  baseURL: string
  headers: [string, string][]
}

/** A model route whose gateway may send requests without a key. See `aiGatewayOptionalCredentials`. */
export interface AiGatewayModelRoute extends Omit<AiGatewayResolvedRoute, "apiKey"> {
  apiKey?: string
}

function routeAuth(gateway: AiGatewayDefinition, route: AiGatewayRoute): AiGatewayResolvedRoute["auth"] {
  return route === "gemini" ? "x-goog-api-key" : gateway.auth ?? "bearer"
}

/** Whether a gateway has a base URL for the model API. */
export function aiGatewaySupports(gateway: AiGatewayDefinition, route: AiGatewayRoute): boolean {
  return Boolean(gateway.baseURL[route])
}

async function resolveApiKey(gateway: AiGatewayDefinition, context: AiGatewayContext, optional = false, options: KeySelectionOptions = {}): Promise<{ label?: string, value?: string }> {
  if (gateway.apiKey !== undefined) {
    const { label, value } = Array.isArray(gateway.apiKey)
      ? await resolveKeyFromList(gateway.name, gateway.apiKey, context, options)
      : { value: await resolveSingleSecret(gateway.apiKey as AiGatewaySecret, context) }
    if (value || optional) return { ...(label ? { label } : {}), value }
    throw gatewayDiagnostics.GATEWAYS_R0002({ message: `[vitehub] Gateway "${gateway.name}" apiKey resolved to an empty value.` })
  }
  for (const name of gateway.apiKeyEnv || []) {
    const value = globalThis.process?.env?.[name]?.trim()
    if (value) return { value }
  }
  throw gatewayDiagnostics.GATEWAYS_R0002({ message: `[vitehub] Gateway "${gateway.name}" needs an API key. Set ${(gateway.apiKeyEnv || []).join(" or ")}, or pass apiKey.` })
}

async function resolveHeaders(gateway: AiGatewayDefinition, context: AiGatewayContext, optional: readonly string[] = []): Promise<[string, string][]> {
  const headers: [string, string][] = []
  for (const [name, input] of Object.entries(gateway.headers || {})) {
    const value = await resolveAiGatewaySecret(input, context)
    if (!value && optional.includes(name)) continue
    if (!value) throw gatewayDiagnostics.GATEWAYS_R0003({ message: `[vitehub] Gateway "${gateway.name}" header "${name}" resolved to an empty value.` })
    if (/[\r\n]/.test(value)) throw gatewayDiagnostics.GATEWAYS_R0003({ message: `[vitehub] Gateway "${gateway.name}" header "${name}" must not contain line breaks.` })
    headers.push([name, value])
  }
  return headers
}

async function resolveBaseURL(gateway: AiGatewayDefinition, route: AiGatewayRoute, context: AiGatewayContext): Promise<string> {
  const input = gateway.baseURL[route]
  if (input === undefined) throw gatewayDiagnostics.GATEWAYS_R0004({ message: `[vitehub] Gateway "${gateway.name}" does not serve the "${route}" model API.` })
  return validBaseURL(gateway.name, route, await resolveAiGatewayValue(input, context), (message) => {
    throw gatewayDiagnostics.GATEWAYS_R0004({ message: `[vitehub] ${message}` })
  })
}

/** Resolve the base URL, key, and headers of one model API route. The caller checks `aiGatewaySupports()` first. */
export async function resolveAiGatewayRoute(gateway: AiGatewayDefinition, route: AiGatewayRoute, context: AiGatewayContext, options: KeySelectionOptions = {}): Promise<AiGatewayResolvedRoute> {
  const [baseURL, key, headers] = await Promise.all([resolveBaseURL(gateway, route, context), resolveApiKey(gateway, context, false, options), resolveHeaders(gateway, context)])
  // SAFETY: resolveApiKey throws instead of returning undefined when the key is required.
  return { apiKey: key.value as string, ...(key.label ? { keyLabel: key.label } : {}), auth: routeAuth(gateway, route), baseURL, headers }
}

/**
 * Resolve a route for an AI SDK model. A gateway with `aiGatewayOptionalCredentials` may resolve without its key or
 * its optional headers, but not without all of them. `avoidApiKey` selects another key of a list when one resolves.
 */
export async function resolveAiGatewayModelRoute(gateway: AiGatewayDefinition, route: AiGatewayRoute, context: AiGatewayContext, options: KeySelectionOptions = {}): Promise<AiGatewayModelRoute> {
  const credentials: unknown = Reflect.get(gateway, aiGatewayModelCredentials)
  if (typeof credentials === "function") {
    // SAFETY: Only createAiGateway sets this symbol, with an AiGatewayModelCredentialsResolver.
    const result = await (credentials as AiGatewayModelCredentialsResolver)(context, options)
    const resolved = await resolveAiGatewayRoute(
      Object.hasOwn(result, "apiKey") ? { ...gateway, apiKey: result.apiKey } : gateway,
      route,
      context,
      options,
    )
    const credentialHeaderNames = new Set(result.headers.map(([name]) => name.toLowerCase()))
    return { ...resolved, headers: [...resolved.headers.filter(([name]) => !credentialHeaderNames.has(name.toLowerCase())), ...result.headers] }
  }
  const optional: unknown = Reflect.get(gateway, aiGatewayOptionalCredentials)
  if (!isRecord(optional)) return await resolveAiGatewayRoute(gateway, route, context, options)
  // SAFETY: Only presets set this symbol, with an AiGatewayOptionalCredentials value.
  const { apiKey: keyOptional, headers: optionalHeaders, missing } = optional as unknown as AiGatewayOptionalCredentials
  const [baseURL, { label, value: apiKey }, headers] = await Promise.all([
    resolveBaseURL(gateway, route, context),
    resolveApiKey(gateway, context, keyOptional, options),
    resolveHeaders(gateway, context, optionalHeaders),
  ])
  if (!apiKey && !headers.some(([name]) => optionalHeaders.includes(name))) throw gatewayDiagnostics.GATEWAYS_R0002({ message: `[vitehub] ${missing}` })
  return { ...(apiKey ? { apiKey } : {}), ...(label ? { keyLabel: label } : {}), auth: routeAuth(gateway, route), baseURL, headers }
}
