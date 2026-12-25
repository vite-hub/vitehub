import { aiGatewayKeyCoolDownMs, coolDownAiGatewayKey, isChatGPTGateway } from "@vite-hub/gateways/internal"
import { readAgentErrorProperty, toAgentPublicError } from "../agent-error.ts"
import type { AiGatewayDefinition, ChatGPTGateway } from "@vite-hub/gateways"
import type { StreamEvent } from "../messages.ts"
import type { ResolvedAgentDriverGateway } from "./agent-gateway.ts"

/** What one attempt tells its caller about the gateway key it used. */
export interface GatewayKeyAttempt {
  gateway?: ResolvedAgentDriverGateway
  /** The resolved key that just failed. An attempt that selects it again must stop. */
  avoid?: string
  /** The error of the failed attempt, which an attempt on the same key rethrows. */
  previous?: unknown
}

/** The events that show the provider started to answer. An Invocation that produced one does not run again. */
export const progressEvents: ReadonlySet<StreamEvent["type"]> = new Set(["text-delta", "reasoning-delta", "tool-call", "tool-input-start", "tool-result", "approval-request"])

const authenticationMessage = /invalid (?:x-)?api[\s_-]?key|authentication_error|\b401\b/i
const rateLimitMessage = /rate_limit_error|rate[\s_-]?limit|\b429\b/i
const sessionKeyFailureMessage = /\binvalid (?:x-)?api[\s_-]?key\b|\b(?:authentication_error|ProviderAuthError|rate_limit_error)\b|\brate limit(?:ed| exceeded| reached| was reached)\b|\b401\s+unauthorized\b|\b429\s+too many requests\b|\b(?:HTTP|status(?:Code| code)?)\s*[:=]?\s*(?:401|429)\b|^(?:(?:401|429)(?=[:\s]|$)|unauthorized\.?$)/i

function failureResetsAt(error: unknown): number | undefined {
  const resetAt = toAgentPublicError(error, "invocation").details?.resetAt
  const time = resetAt === undefined ? Number.NaN : Date.parse(resetAt)
  return Number.isFinite(time) && time > Date.now() ? time : undefined
}

function isKeyFailure(error: unknown): boolean {
  const code = toAgentPublicError(error, "invocation").code
  if (code === "PROVIDER_QUOTA_EXHAUSTED" || code === "PROVIDER_AUTHENTICATION_FAILED" || code === "PROVIDER_RATE_LIMITED") return true
  const message = readAgentErrorProperty(error, "message")
  return readAgentErrorProperty(error, "code") === "AGENT_R0726" && typeof message === "string"
    && (authenticationMessage.test(message) || rateLimitMessage.test(message))
}

function keyFailure(error: unknown): unknown {
  if (readAgentErrorProperty(error, "code") !== "AGENT_R0721") return isKeyFailure(error) ? error : undefined
  const cause = readAgentErrorProperty(error, "cause")
  if (readAgentErrorProperty(cause, "code") !== "AGENT_R0726") return
  if (toAgentPublicError(cause, "invocation").code === "PROVIDER_QUOTA_EXHAUSTED") return cause
  const message = readAgentErrorProperty(cause, "message")
  if (typeof message === "string" && sessionKeyFailureMessage.test(message)) return cause
}

export function hasGatewayKeyList(gateway: AiGatewayDefinition | ChatGPTGateway | undefined): gateway is AiGatewayDefinition {
  return gateway !== undefined && !isChatGPTGateway(gateway) && Array.isArray(gateway.apiKey)
}

/**
 * Run an attempt on the gateway's next key. When the attempt fails because the provider rejected the key, ran out of
 * quota, or rate limited it, before any output or tool call, rest that key and run once more on the next key.
 */
export async function* failOverGatewayKey(
  gateway: AiGatewayDefinition | ChatGPTGateway | undefined,
  run: (attempt: GatewayKeyAttempt) => AsyncIterable<StreamEvent>,
): AsyncGenerator<StreamEvent> {
  const attempt: GatewayKeyAttempt = {}
  const pooled = hasGatewayKeyList(gateway)
  let previousEvent: StreamEvent | undefined
  for (;;) {
    let progressed = false
    let withheld: StreamEvent | undefined
    try {
      for await (const event of run(attempt)) {
        if (progressEvents.has(event.type)) progressed = true
        if (event.type === "error" && !event.recoverable && !progressed && pooled && attempt.gateway?.keyLabel) {
          withheld = event
          continue
        }
        yield event
      }
      if (withheld) yield withheld
      return
    }
    catch (error) {
      const key = attempt.gateway?.pooledApiKey
      const failure = pooled && !progressed && key && key !== attempt.avoid ? keyFailure(error) : undefined
      if (pooled && key && failure) coolDownAiGatewayKey(gateway, key, failureResetsAt(failure) ?? Date.now() + aiGatewayKeyCoolDownMs)
      if (!failure || !key || attempt.avoid) {
        const terminal = error === attempt.previous ? previousEvent : withheld
        if (terminal) yield terminal
        throw error
      }
      attempt.avoid = key
      attempt.previous = error
      attempt.gateway = undefined
      previousEvent = withheld
    }
  }
}
