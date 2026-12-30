/*
 * Route support: small helpers that the Agent routes and the route modules share.
 *
 * This module owns:
 * - the HTTP errors, JSON error responses, and bad-request responses of a route.
 * - the conversion of a trigger result into a UI message stream.
 * - the bounded serialization of an error for a log line.
 * - the copy of a request with a new body, and the parsed payload and headers of a webhook request.
 * - the resolution of a value, a function, or a `{ resolve }` object against a runtime context.
 * - Agent invocation naming, invoker run annotations, Channel retention metadata, and random tokens.
 *
 * Callers rely on these invariants:
 * - An error log value has at most 5 levels, 100 objects, 20 properties for each object, 2,048 characters for each
 *   string, and 12,000 string characters in total. A data URL becomes its length, and a cycle becomes `[Circular]`.
 * - A webhook body that is empty or that is not JSON gives an `undefined` payload. It does not throw.
 * - A copied request keeps the URL, method, headers, and standard context of the original request.
 * - Transcripts are kept only with a durable State or an explicit `transcripts` config. `false` turns them off.
 *
 * This module does not read Chat SDK adapters, Channel history, or the webhook queue, and it has no runtime `chat` import.
 */
import { isReadableStreamLike, isResponseLike, isRuntimeRecord } from "../internal/runtime-type.ts"
import { isDurableAgentState } from "../internal/state-lock.ts"
import { agentHttpError } from "../http-error.ts"
import { agentInvokerLabel } from "../invoker.ts"
import { keepStandardContext } from "@vite-hub/channels/server/internal/inbound"
import type { StateAdapter, TranscriptsConfig } from "chat"
import type { AgentChatMessageTriggerInput } from "../chat-trigger.ts"
import type { AgentChatOptions, AgentHostIdentity, AgentInput, AgentInvoker, AgentRuntimeContext, MaybeResolvable } from "../types.ts"
import type { ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import type { AgentChannelRetention } from "./channel-history.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"

export function createJsonErrorResponse(status: number, message: string): Response {
  return Response.json(
    {
      error: true,
      status,
      statusText: message,
      message,
    },
    { status },
  )
}

export function createBadRequest(message: string): Response {
  return createJsonErrorResponse(400, message)
}

/** The name that identifies this Agent's Invocations. It matches the name of the Invocation journal. */
export function routeAgentInvocationName(agent: AgentInput<ViteAgentRouteRuntimeContext>, identity: AgentHostIdentity | undefined): string | undefined {
  return (isRuntimeRecord(agent) && typeof agent.name === "string" && agent.name) || identity?.name
}

export function withAgentInvokerRunAnnotation(
  input: AgentChatMessageTriggerInput,
  invoker: AgentInvoker,
): AgentChatMessageTriggerInput {
  if (!input.run) return input
  const annotations = { ...input.run.annotations }
  delete annotations.triggeredBy
  const triggeredBy = agentInvokerLabel(invoker)
  return {
    ...input,
    run: {
      ...input.run,
      annotations: {
        ...(triggeredBy ? { triggeredBy } : {}),
        ...annotations,
      },
    },
  }
}

export function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0)
}

/**
 * The transcripts of a chat Channel. ViteHub keeps every inbound and outbound message in Chat SDK's transcript store
 * when the State is durable, `false` turns it off, and a config sets the limits. Without a durable State and without a
 * config, nothing is kept.
 */
export function effectiveTranscripts(options: AgentChatOptions | undefined, state: StateAdapter): TranscriptsConfig | undefined {
  const configured = options?.transcripts
  if (configured === false) return undefined
  if (configured) return configured
  return isDurableAgentState(state) ? {} : undefined
}

export function channelRetention(chatOptions: AgentChatOptions | undefined, state: StateAdapter): AgentChannelRetention {
  const configuredHistory = isRuntimeRecord(chatOptions?.threadHistory) ? chatOptions.threadHistory : {}
  const transcripts = effectiveTranscripts(chatOptions, state) !== undefined
  return {
    durable: transcripts && isDurableAgentState(state),
    maxMessages: typeof configuredHistory.maxMessages === "number" ? configuredHistory.maxMessages : 100,
    transcripts,
    ttlMs: typeof configuredHistory.ttlMs === "number" ? configuredHistory.ttlMs : 7 * 24 * 60 * 60 * 1000,
  }
}

export function createRouteError(statusCode: number, message: string): Error & { status: number; statusCode: number } {
  return agentHttpError(statusCode, message)
}

export function createRouteBodyError(message: string): Error & { status?: number; statusCode?: number } {
  return createRouteError(400, message)
}

export function readableStreamFromResult(value: unknown): ReadableStream<unknown> {
  if (value instanceof ReadableStream || isReadableStreamLike(value)) return value
  if (value instanceof Response && value.body) return value.body
  if (isResponseLike(value)) return value.body
  throw agentDiagnostics.AGENT_R0769({ message: "[vitehub] Agent chat trigger expected a UI message stream." })
}

interface ErrorLogSerializationState {
  nodes: number
  remainingStringCharacters: number
  seen: WeakSet<object>
}

const errorLogMaxDepth = 5

const errorLogMaxNodes = 100

const errorLogMaxProperties = 20

const errorLogMaxStringLength = 2_048

const errorLogStringBudget = 12_000

function serializeLogString(value: string, state: ErrorLogSerializationState): string {
  if (value.startsWith("data:")) return `[Data URL ${value.length} characters]`
  if (state.remainingStringCharacters <= 0) return "[Truncated]"
  const available = Math.min(errorLogMaxStringLength, state.remainingStringCharacters)
  if (value.length <= available) {
    state.remainingStringCharacters -= value.length
    return value
  }
  const suffix = `… [${value.length - available} chars omitted]`
  const result = available > suffix.length ? `${value.slice(0, available - suffix.length)}${suffix}` : "[Truncated]"
  state.remainingStringCharacters -= result.length
  return result
}

export function serializeErrorForLog(
  value: unknown,
  state: ErrorLogSerializationState = {
    nodes: 0,
    remainingStringCharacters: errorLogStringBudget,
    seen: new WeakSet<object>(),
  },
  depth = 0,
): unknown {
  if (typeof value === "string") return serializeLogString(value, state)
  if (value === null || typeof value === "number" || typeof value === "boolean" || value === undefined) return value
  if (typeof value === "bigint" || typeof value === "symbol" || typeof value === "function") {
    return serializeLogString(String(value), state)
  }
  if (typeof value !== "object" || value === null) return serializeLogString(String(value), state)
  if (value instanceof ArrayBuffer) return `[ArrayBuffer ${value.byteLength} bytes]`
  if (ArrayBuffer.isView(value)) return `[${value.constructor.name} ${value.byteLength} bytes]`
  if (value instanceof Blob) return `[Blob ${value.size} bytes, ${value.type || "unknown type"}]`
  if (value instanceof Date) return value.toISOString()
  if (state.seen.has(value)) return "[Circular]"
  if (depth >= errorLogMaxDepth || state.nodes >= errorLogMaxNodes) return "[Truncated]"
  state.seen.add(value)
  state.nodes++

  if (Array.isArray(value)) {
    const output = value.slice(0, errorLogMaxProperties).map((item) => serializeErrorForLog(item, state, depth + 1))
    if (value.length > output.length) output.push(`[${value.length - output.length} items omitted]`)
    return output
  }

  const output: Record<string, unknown> = {}
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const source = value as Record<string, unknown>
  if (value instanceof Error) {
    output.message = serializeErrorForLog(value.message, state, depth + 1)
    output.name = serializeErrorForLog(value.name, state, depth + 1)
    if (value.stack) output.stack = serializeErrorForLog(value.stack, state, depth + 1)
  }
  const keys = Object.keys(value)
    .filter((key) => !(value instanceof Error && (key === "message" || key === "name" || key === "stack" || key === "cause")))
    .slice(0, errorLogMaxProperties)
  for (const key of keys) {
    const outputKey = key.length > 128 ? `${key.slice(0, 112)}… [key truncated]` : key
    try {
      output[outputKey] = serializeErrorForLog(source[key], state, depth + 1)
    } catch {
      output[outputKey] = "[Unserializable property]"
    }
  }
  if (Object.keys(value).length > keys.length) {
    output["[truncated]"] = `${Object.keys(value).length - keys.length} properties omitted`
  }
  if (value instanceof Error && "cause" in value && value.cause !== undefined) {
    output.cause = serializeErrorForLog(value.cause, state, depth + 1)
  }
  return output
}

export function createRuntimeRequest(request: Request, body?: string | Uint8Array): Request {
  return keepStandardContext(request, new Request(request.url, {
    ...(body ? { body } : {}),
    headers: request.headers,
    method: request.method,
  }))
}

function isResolvableObject<T, TContext extends AgentRuntimeContext>(
  value: MaybeResolvable<T, TContext>,
): value is { resolve: (context: TContext) => T | Promise<T> } {
  if (!isRuntimeRecord(value)) return false
  if (Object.hasOwn(value, "resolve")) return typeof value.resolve === "function"
  let prototype = Object.getPrototypeOf(value)
  while (prototype && prototype !== Object.prototype) {
    if (Object.getOwnPropertyDescriptor(prototype, "resolve")) return typeof value.resolve === "function"
    prototype = Object.getPrototypeOf(prototype)
  }
  return false
}

export async function resolveMaybe<T, TContext extends AgentRuntimeContext>(
  value: MaybeResolvable<T, TContext> | undefined,
  context: TContext,
): Promise<T | undefined> {
  if (value === undefined) return undefined
  if (typeof value === "function") {
    // SAFETY: This value retains the generic type recorded when the owning runtime entry was created.
    return await (value as (context: TContext) => T | Promise<T>)(context)
  }
  if (isResolvableObject<T, TContext>(value)) {
    return await value.resolve(context)
  }
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return value as T
}

export function parseWebhookPayload(body: string): unknown {
  if (!body) return undefined
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

export function requestHeaders(request: Request): Record<string, string> {
  return Object.fromEntries(request.headers.entries())
}

export function randomToken(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function isExpired(expiresAt: number | null | undefined): boolean {
  return typeof expiresAt === "number" && expiresAt <= Date.now()
}
