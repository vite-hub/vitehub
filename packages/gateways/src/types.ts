import type { Diagnostic } from "nostics"
import type { AskAnswers, AskQuestions } from "./ask.ts"

/** What a gateway value resolver receives. */
export interface AiGatewayContext {
  /** Aborts a resolver that reads remote storage. */
  abortSignal?: AbortSignal
  /**
   * Reads one value that a preset did not receive, such as `typesafe` `apiKey`. ViteHub Agents read Server Env here.
   * Without it, presets read `process.env`: the `VITEHUB_<PRESET>_<FIELD>` name, then the vendor names.
   */
  env?: (preset: string, field: string) => unknown
}

/** A value, or a resolver that runs each time the gateway is used. */
export type AiGatewayValue<T> = T | ((context: AiGatewayContext) => T | Promise<T>) | { resolve: (context: AiGatewayContext) => T | Promise<T> }

/** A secret that hides its value until `unseal()`, such as a ViteHub Server Env secret. */
export interface AiGatewaySealedSecret {
  unseal: () => string | undefined
}

/**
 * A gateway API key or header value: a string, a sealed secret, or a resolver. `undefined` or an empty string fails the
 * request, so optional Server Env values can be passed directly.
 */
export type AiGatewaySecret = AiGatewayValue<string | AiGatewaySealedSecret | undefined>

/**
 * One API key, or a list of keys. With a list, an Agent Invocation uses the next usable key in round-robin order. A key
 * that resolves to `undefined` or an empty string is skipped. A key whose provider rejects it or reports an exhausted quota
 * rests until the provider's reset time, or one hour, and the Invocation then runs once on the next key.
 */
export type AiGatewayApiKey = AiGatewaySecret | readonly AiGatewaySecret[]

/** The provider Drivers that a gateway can serve. */
export type AiGatewayDriver = "claude-code" | "codex"

/**
 * The model APIs that a gateway can serve, keyed in `baseURL`:
 * - `codex`: OpenAI Responses for the Codex Driver, at `<url>/responses`.
 * - `claude-code`: Anthropic Messages for the Claude Code Driver and AI SDK models, at `<url>/v1/messages`.
 * - `gemini`: the Gemini API for the Gemini CLI, at `<url>/v1beta/models/<model>:generateContent`, with the key in `x-goog-api-key`.
 * - `openai-compatible`: OpenAI Chat Completions and Responses for AI SDK models, at `<url>/chat/completions` and `<url>/responses`.
 */
export type AiGatewayRoute = AiGatewayDriver | "gemini" | "openai-compatible"

/** What an AI gateway can do. A preset sets its capabilities, so the type rejects a Driver or a model API that it does not serve. */
export interface AiGatewayCapabilities {
  /** AI SDK APIs supported by the preset, in addition to its URL routes. */
  apis: "chat" | "responses" | "messages"
  /** The gateway answers TypeSafe Jev questions with `gateway.ask()`. */
  ask: boolean
  /** The model APIs in `baseURL`. */
  routes: AiGatewayRoute
}

/** A record of one request's model, provider, and token counts. */
export interface AiGatewayUsage {
  model?: string
  provider: string
  usage: { inputTokens?: number, outputTokens?: number, totalTokens?: number }
}

export interface AiGatewayAskOptions {
  /** Receives the model, provider, and token counts of each Jev request. */
  onUsage?: (usage: AiGatewayUsage) => void
  /** Cancels the pending Jev requests. */
  signal?: AbortSignal
}

/**
 * Why `gateway.ask()` or `askWithModel().ask()` returned no answers. `GATEWAYS_R0008`: the provider rejected the key.
 * `GATEWAYS_R0009`: Jev kept failing after retries. `GATEWAYS_ASK_MODEL_FAILED`: the model request of `askWithModel()` failed.
 */
export type AiGatewayAskError =
  | Diagnostic<unknown, "GATEWAYS_ASK_MODEL_FAILED">
  | (Diagnostic<unknown, "GATEWAYS_R0008"> & { status: 503, providerStatus: 401 | 403, requestId?: string | undefined })
  | (Diagnostic<unknown, "GATEWAYS_R0009"> & { status: 502, providerStatus?: number | undefined, requestId?: string | undefined })

/** `[error, answers]`. Check `error` first. When `error` is `undefined`, `answers` has one answer per question key. */
export type AiGatewayAskResult<Q extends AskQuestions> = [error: AiGatewayAskError, answers: undefined] | [error: undefined, answers: AskAnswers<Q>]

/**
 * Answers TypeSafe Jev questions about `state` as `[error, answers]`. Build the questions with `ask`. Large question
 * sets are sent in sequential bounded requests, and transient provider failures are retried. A provider failure
 * returns an `AiGatewayAskError`. A question that the `ask` builders did not make throws.
 */
export type AiGatewayAsk = <const Q extends AskQuestions>(
  state: unknown,
  questions: Q,
  options?: AiGatewayAskOptions,
) => Promise<AiGatewayAskResult<Q>>

/** How a provider Driver or an AI SDK model reaches an AI gateway: a base URL per model API, the key, and extra headers. */
export interface AiGatewayDefinition {
  /** Name shown in inspection and diagnostics. */
  name: string
  /**
   * Base URL for each model API. Codex sends OpenAI Responses requests to `<url>/responses`.
   * Claude Code sends Anthropic Messages requests to `<url>/v1/messages`.
   * The Gemini CLI sends Gemini API requests to `<url>/v1beta/models/<model>:generateContent`.
   * AI SDK models send OpenAI Chat Completions requests to `<openai-compatible url>/chat/completions`.
   * A Driver or model API without an entry cannot use this gateway.
   */
  baseURL: Partial<Record<AiGatewayRoute, AiGatewayValue<string>>>
  /** API key. When it is not set, the first non-empty variable in `apiKeyEnv` is read. */
  apiKey?: AiGatewayApiKey
  /** Process environment variables that supply the API key, in lookup order. */
  apiKeyEnv?: readonly string[]
  /**
   * How the gateway receives the API key. `"bearer"` (default) sends `Authorization: Bearer`. `"x-api-key"` sends
   * `x-api-key`. The `gemini` route always sends `x-goog-api-key`, because the Gemini CLI sends the key only there.
   */
  auth?: "bearer" | "x-api-key"
  /** Extra request headers, such as Cloudflare Access service-token headers. Values are treated as secrets. */
  headers?: Record<string, AiGatewaySecret>
}

/**
 * An AI gateway: where the model requests of provider Drivers and AI SDK models go and, when `TCapabilities` has
 * `ask: true`, where TypeSafe Jev questions go (`gateway.ask()`). `TCapabilities["routes"]` lists the model APIs in
 * `baseURL`, so `AiGateway<{ routes: "codex" }>` accepts only gateways that serve Codex. Build one with a preset or with
 * `defineAiGateway()`.
 */
export type AiGateway<TCapabilities extends Partial<AiGatewayCapabilities> = Partial<AiGatewayCapabilities>> = AiGatewayDefinition & {
  /** Optional API restriction for presets whose endpoint implements only some APIs. */
  readonly modelApis?: readonly (TCapabilities["apis"] & AiGatewayCapabilities["apis"])[]
  readonly baseURL: Readonly<Record<TCapabilities["routes"] extends AiGatewayRoute ? TCapabilities["routes"] : never, AiGatewayValue<string>>>
} & (
  TCapabilities["ask"] extends true ? { ask: AiGatewayAsk }
    : TCapabilities["ask"] extends false ? { ask?: never }
      : { ask?: AiGatewayAsk }
)
