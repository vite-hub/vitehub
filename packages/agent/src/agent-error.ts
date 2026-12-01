import {
  formatRuntimeDiagnosticError,
  getViteHubErrorShape,
} from "@vite-hub/runtime"

import { isRuntimeObject } from "./internal/runtime-type.ts"
import { findGatewayAuthenticationError } from "./run-errors.ts"

interface NormalizedAgentError {
  message: string
  name?: string
}

export function readAgentErrorProperty(error: unknown, key: PropertyKey): unknown {
  if (typeof error !== "object" || error === null) return
  try {
    return Reflect.get(error, key)
  }
  catch {
    return undefined
  }
}

export function isError(error: unknown): error is Error {
  if (typeof error !== "object" || error === null) return false
  try {
    return error instanceof Error
  }
  catch {
    return false
  }
}

function stringifyErrorValue(value: unknown): string | undefined {
  const seen = new WeakSet<object>()
  try {
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === "bigint") return `${item}n`
      if (typeof item === "function") return `[Function${item.name ? `: ${item.name}` : ""}]`
      if (typeof item === "symbol") return String(item)
      if (isRuntimeObject(item)) {
        if (seen.has(item)) return "[Circular]"
        seen.add(item)
      }
      return item
    })
  }
  catch {
    return undefined
  }
}

export function formatAgentError(error: unknown, fallback = "Unknown error."): string {
  if (typeof readAgentErrorProperty(error, "code") === "string"
    || typeof readAgentErrorProperty(error, "why") === "string") {
    return formatRuntimeDiagnosticError(error)
  }
  if (error instanceof Error) return error.stack || error.message || error.name || fallback
  if (typeof error === "string") return error || fallback
  const text = stringifyErrorValue(error)
  if (text) return text
  if (error === undefined) return fallback
  try {
    const fallbackText = String(error)
    return fallbackText && fallbackText !== "[object Object]" ? fallbackText : fallback
  }
  catch {
    return fallback
  }
}

export function agentErrorDetails(error: unknown, fallback = "Unknown error."): NormalizedAgentError {
  if (typeof error === "string") return { message: error || fallback }
  if (typeof error === "object" && error !== null) {
    const message = readAgentErrorProperty(error, "message")
    const name = readAgentErrorProperty(error, "name")
    if (typeof message === "string" && message) {
      return {
        message,
        ...(typeof name === "string" && name ? { name } : {}),
      }
    }
    if (isError(error) && typeof name === "string" && name) {
      return {
        message: name,
        name,
      }
    }
    return {
      message: fallback,
    }
  }
  if (error === undefined || error === null) return { message: fallback }
  try {
    return { message: String(error) || fallback }
  }
  catch {
    return { message: fallback }
  }
}

export function agentErrorMessage(error: unknown, fallback?: string): string {
  return agentErrorDetails(error, fallback).message
}

export type AgentPublicErrorCode =
  | AgentEmulationErrorCode
  | "AGENT_BUDGET_EXCEEDED"
  | "APPROVAL_REQUIRED"
  | "AUTHENTICATION_REQUIRED"
  | "CAPABILITY_DENIED"
  | "CAPABILITY_NOT_FOUND"
  | "HOST_RESTARTED"
  | "INTERNAL"
  | "PROVIDER_AUTHENTICATION_FAILED"
  | "PROVIDER_QUOTA_EXHAUSTED"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "RATE_LIMIT_REJECTED"
  | "RATE_LIMIT_UNAVAILABLE"
  | "TIMEOUT"
  | "TRANSCRIPTION_AUTHENTICATION_FAILED"
  | "TRANSCRIPTION_INVALID_PAYLOAD"
  | "TRANSCRIPTION_INVALID_REQUEST"
  | "TRANSCRIPTION_NETWORK_FAILED"
  | "TRANSCRIPTION_PROVIDER_FAILED"
  | "TRANSCRIPTION_QUOTA_EXCEEDED"
  | "TRANSCRIPTION_RATE_LIMITED"

export interface AgentPublicErrorBudgetLimits {
  tokens?: { input?: number, output?: number, total?: number }
  usd?: number | string
}

export interface AgentPublicErrorBudgetExceeded {
  actual: number | string
  limit: number | string
  metric: "inputTokens" | "outputTokens" | "totalTokens" | "usd"
}

export interface AgentPublicErrorDetails {
  limits?: AgentPublicErrorBudgetLimits
  exceeded?: readonly AgentPublicErrorBudgetExceeded[]
  capability?: string
  /** Provider quota reset time as an ISO 8601 timestamp, for a validated reset time. */
  resetAt?: string
  /** Validated provider quota reset time as the provider wrote it, for example `Sep 15th, 2026 1:23 AM`. */
  resetText?: string
  retryAfter?: number
}

export interface AgentPublicError {
  code: AgentPublicErrorCode
  details?: AgentPublicErrorDetails
  error: string
  requestId?: string
}

export type AgentPublicErrorContext = "http" | "invocation" | "serialization"

function identifier(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 128) return
  return /^[A-Za-z0-9@][A-Za-z0-9@._:/-]*$/.test(value) ? value : undefined
}

function publicDetails(error: unknown, extra: AgentPublicErrorDetails = {}): AgentPublicErrorDetails | undefined {
  const owned = readAgentErrorProperty(error, "details")
  const capability = identifier(readAgentErrorProperty(error, "capabilityId"))
    ?? identifier(readAgentErrorProperty(owned, "capabilityId"))
    ?? identifier(readAgentErrorProperty(owned, "capability"))
  const details = { ...(capability ? { capability } : {}), ...extra }
  return Object.keys(details).length ? details : undefined
}

function publicError(
  code: Exclude<AgentPublicErrorCode, "INTERNAL">,
  error: string,
  details?: AgentPublicErrorDetails,
): AgentPublicError {
  return { code, ...(details ? { details } : {}), error }
}

// Codex and similar providers report "... try again at Sep 15th, 2026 1:23 AM." in the failure text.
// A date without a zone is read in the server's local time zone, the same clock the provider process used.
function quotaResetDetails(message: unknown): AgentPublicErrorDetails | undefined {
  if (typeof message !== "string") return
  const afterPrompt = message.match(/try again at\s+(.+)/i)?.[1]
  if (!afterPrompt) return

  // Match timestamps first to keep periods in abbreviations and explicit zones.
  const timestamp = afterPrompt.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,\s*|\s+)\d{4}\s+\d{1,2}:\d{2}\s+[ap]\.?m\.?(?:\s+(?:UTC|GMT|UT|[ECMP][DS]T|CET|CEST|EET|EEST|BST|IST|JST|AEST|AEDT|[+-]\d{2}:?\d{2}))?)(?=\.(?!\d)|\s*$)/i)?.[1]
  const resetText = timestamp?.replace(/\.$/, "")
  if (!resetText || resetText.length > 64) return
  const isoDate = resetText.match(/^(\d{4})-(\d{2})-(\d{2})T/i)
  const namedDate = resetText.match(/^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s*|\s+)(\d{4})/i)
  const year = Number(isoDate?.[1] ?? namedDate?.[3])
  const month = isoDate
    ? Number(isoDate[2]) - 1
    : ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(namedDate?.[1]?.slice(0, 3).toLowerCase() ?? "")
  const day = Number(isoDate?.[3] ?? namedDate?.[2])
  // Date.parse applies legacy 1900-based conversion to named years below 100.
  // Reject them rather than publishing an instant for a different calendar year.
  if (namedDate && year < 100) return
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month]
  // Date.parse normalizes overflow days, so validate the provider's calendar date first.
  if (daysInMonth === undefined || day < 1 || day > daysInMonth) return
  const namedTime = namedDate && resetText.match(/\s(\d{1,2}):(\d{2})\s+([ap])\.?m\.?(?:\s+(.+))?$/i)
  // Date.parse can normalize invalid clock fields in named dates too.
  if (namedTime && (Number(namedTime[1]) < 1 || Number(namedTime[1]) > 12 || Number(namedTime[2]) > 59)) return
  const isoTime = isoDate && resetText.match(/T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?/i)
  // Date.parse can normalize invalid ISO clock fields too.
  if (isoTime && (Number(isoTime[1]) > 23 || Number(isoTime[2]) > 59 || Number(isoTime[3] ?? 0) > 59)) return
  // `resetAt` is serialized with millisecond precision. Reject finer input so
  // the public text and instant cannot describe different times.
  if (isoTime?.[4] && isoTime[4].length > 3) return
  const offset = resetText.match(/[+-](\d{2}):?(\d{2})$/)
  if (offset && (Number(offset[1]) > 14 || Number(offset[2]) > 59 || Number(offset[1]) === 14 && Number(offset[2]) !== 0)) return
  const namedZone = resetText.match(/\s(UTC|GMT|UT|[ECMP][DS]T|CET|CEST|EET|EEST|BST|IST|JST|AEST|AEDT)$/i)?.[1]
  // These abbreviations identify different offsets in different regions.
  // Without provider locale context, no single reset instant is safe to publish.
  if (namedZone && /^(?:BST|IST|CST|CDT|EST|EDT|MST|PST)$/i.test(namedZone)) return
  const namedZoneOffsets: Record<string, string> = {
    aest: "+10:00",
    aedt: "+11:00",
    cest: "+02:00",
    cet: "+01:00",
    eest: "+03:00",
    eet: "+02:00",
    gmt: "+00:00",
    jst: "+09:00",
    mdt: "-06:00",
    pdt: "-07:00",
    utc: "+00:00",
    ut: "+00:00",
  }
  const parseText = namedZone
    ? resetText.replace(new RegExp(`\\s${namedZone}$`, "i"), ` ${namedZoneOffsets[namedZone.toLowerCase()]}`)
    : resetText
  const time = Date.parse(parseText
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/gi, "$1")
    .replace(/\b([ap])\.m\.?/gi, "$1m"))
  if (!Number.isFinite(time)) return
  // Date.parse normalizes nonexistent local wall times during DST transitions.
  // Do not publish a reset instant that differs from the provider's unzoned clock.
  if (namedTime && !namedTime[4] && !namedZone || isoTime && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(resetText)) {
    const parsed = new Date(time)
    const hour = namedTime
      ? Number(namedTime[1]) % 12 + (namedTime[3]?.toLowerCase() === "p" ? 12 : 0)
      : Number(isoTime?.[1])
    const minute = Number(namedTime?.[2] ?? isoTime?.[2])
    const second = Number(isoTime?.[3] ?? 0)
    const millisecond = Number((isoTime?.[4] ?? "").slice(0, 3).padEnd(3, "0"))
    if (parsed.getFullYear() !== year
      || parsed.getMonth() !== month
      || parsed.getDate() !== day
      || parsed.getHours() !== hour
      || parsed.getMinutes() !== minute
      || parsed.getSeconds() !== second
      || parsed.getMilliseconds() !== millisecond) return
    // During a DST fall-back transition, the same local wall time occurs twice.
    // Date.parse chooses one occurrence, but an unzoned provider timestamp does
    // not identify which instant it means, so omit the reset details.
    const localPartsMatch = (candidate: Date) => candidate.getFullYear() === year
      && candidate.getMonth() === month
      && candidate.getDate() === day
      && candidate.getHours() === hour
      && candidate.getMinutes() === minute
      && candidate.getSeconds() === second
      && candidate.getMilliseconds() === millisecond
    const offset = parsed.getTimezoneOffset()
    for (const sampleDays of [-2, -1, 1, 2]) {
      const sampledOffset = new Date(time + sampleDays * 24 * 60 * 60 * 1000).getTimezoneOffset()
      const alternateDelta = (sampledOffset - offset) * 60 * 1000
      if (alternateDelta !== 0 && localPartsMatch(new Date(time + alternateDelta))) return
    }
  }
  return { resetText, resetAt: new Date(time).toISOString() }
}

function budgetDetails(details: unknown): Pick<AgentPublicErrorDetails, "limits" | "exceeded"> | undefined {
  if (!isRuntimeObject(details)) return
  const limitsValue = readAgentErrorProperty(details, "limits")
  const exceededValue = readAgentErrorProperty(details, "exceeded")
  if (!isRuntimeObject(limitsValue) || !Array.isArray(exceededValue)) return
  const tokensValue = readAgentErrorProperty(limitsValue, "tokens")
  const tokens = isRuntimeObject(tokensValue)
    ? Object.fromEntries((["input", "output", "total"] as const).flatMap(key => {
        const value = readAgentErrorProperty(tokensValue, key)
        return typeof value === "number" && Number.isFinite(value) && value >= 0 ? [[key, value]] : []
      }))
    : undefined
  const usd = readAgentErrorProperty(limitsValue, "usd")
  const limits: AgentPublicErrorBudgetLimits = {
    ...(tokens && Object.keys(tokens).length ? { tokens } : {}),
    ...(typeof usd === "number" && Number.isFinite(usd) && usd >= 0 || typeof usd === "string" ? { usd } : {}),
  }
  const exceeded = exceededValue.flatMap(item => {
    if (!isRuntimeObject(item)) return []
    const actual = readAgentErrorProperty(item, "actual")
    const limit = readAgentErrorProperty(item, "limit")
    const metric = readAgentErrorProperty(item, "metric")
    return (typeof actual === "number" || typeof actual === "string")
      && (typeof limit === "number" || typeof limit === "string")
      && ["inputTokens", "outputTokens", "totalTokens", "usd"].includes(metric as string)
      ? [{ actual, limit, metric: metric as AgentPublicErrorBudgetExceeded["metric"] }]
      : []
  })
  return exceeded.length && Object.keys(limits).length ? { limits, exceeded } : undefined
}

function quotaExhausted(...messages: unknown[]): AgentPublicError {
  const details = messages.map(quotaResetDetails).find(Boolean)
  return publicError("PROVIDER_QUOTA_EXHAUSTED", "AI provider quota is exhausted.", details)
}

function providerAuthenticationFailed(): AgentPublicError {
  return publicError("PROVIDER_AUTHENTICATION_FAILED", "AI provider credentials were rejected.")
}

function aiSdkProviderPublicError(error: unknown): AgentPublicError | undefined {
  const retry = readAgentErrorProperty(error, "name") === "AI_RetryError"
    ? readAgentErrorProperty(error, "lastError")
    : error
  const name = readAgentErrorProperty(retry, "name")
  if (name === "AI_LoadAPIKeyError" || findGatewayAuthenticationError(retry)) {
    return providerAuthenticationFailed()
  }
  if (name !== "AI_APICallError") return

  const status = readAgentErrorProperty(retry, "statusCode")
  const data = readAgentErrorProperty(retry, "data")
  const nested = readAgentErrorProperty(data, "error")
  const code = [
    readAgentErrorProperty(nested, "code"),
    readAgentErrorProperty(nested, "type"),
    readAgentErrorProperty(data, "code"),
  ].find(value => typeof value === "string")
  const quota = typeof code === "string" && [
    "credit_balance_exhausted",
    "insufficient_quota",
    "organization_spend_limit_exceeded",
    "organization_usage_limit_exceeded",
    "project_spend_limit_exceeded",
  ].includes(code)

  if (status === 401 || status === 403 && !quota) {
    return providerAuthenticationFailed()
  }
  if (status === 402 || quota) {
    return quotaExhausted(readAgentErrorProperty(nested, "message"), readAgentErrorProperty(retry, "message"))
  }
  if (status === 429) {
    return publicError("PROVIDER_RATE_LIMITED", "AI provider is temporarily rate limited. Try again later.")
  }
  if (typeof status === "number" && status >= 500) {
    return publicError("PROVIDER_UNAVAILABLE", "AI provider is temporarily unavailable. Try again later.")
  }
}

// A spending limit or cap counts only when the same sentence says it was reached.
// Messages that only mention one, such as probe notes, are not quota failures.
const providerQuotaMessage = /usage limit|quota (?:is )?(?:exhausted|exceeded)|insufficient (?:quota|credits)|credit balance.*(?:low|exhausted)|spend(?:ing)?[\s_-]?(?:limit|cap)s?\b[^.]*\b(?:reached|exceeded|hit)\b|\b(?:reached|exceeded|hit)\b[^.]*\bspend(?:ing)?[\s_-]?(?:limit|cap)|(?:billing|spending) budget (?:is )?exceeded/i

/**
 * The ChatGPT gateway diagnostics. Their fix is for the site owner, such as a sign-in or a Codex install, and they
 * carry no secrets, so a chat client can show them. A chat stream shows them in the same `CODE: message` form.
 */
const chatgptGatewayDiagnosticCodes = new Set([
  "AGENT_R1015", "AGENT_R1016", "AGENT_R1017", "AGENT_R1018", "AGENT_R1019", "AGENT_R1020",
  "AGENT_R1021", "AGENT_R1022", "AGENT_R1023", "AGENT_R1024", "AGENT_R1026",
])

/** A diagnostic message that starts with its code, so a client can find the documented fix. */
export function diagnosticErrorText(code: string, message: string): string {
  return message.startsWith(code) ? message : `${code}: ${message}`
}

export function aiGatewayAuthenticationDiagnostic(error: unknown): string | undefined {
  if (!findGatewayAuthenticationError(error)) return
  const failure = providerAuthenticationFailed()
  return diagnosticErrorText(failure.code, failure.error)
}

export function chatgptGatewayDiagnostic(error: unknown): string | undefined {
  const code = readAgentErrorProperty(error, "code")
  const message = readAgentErrorProperty(error, "message")
  if (typeof code !== "string" || !chatgptGatewayDiagnosticCodes.has(code) || typeof message !== "string") return
  return diagnosticErrorText(code, message)
}

/**
 * The AI emulator diagnostics. They stop a run before any provider call, their fix is a dev or test setting, and they
 * carry no secrets, so every public error surface shows them with their own code, in the `CODE: message` form.
 * A value replaces the message of a diagnostic that quotes a host value.
 */
const emulationDiagnostics: Readonly<Record<AgentEmulationErrorCode, string | undefined>> = {
  AGENT_MODELS_EMULATE_ASK_UNSUPPORTED: undefined,
  AGENT_MODELS_EMULATE_CLAUDE_CODE_UNSUPPORTED: undefined,
  AGENT_MODELS_EMULATE_CODEX_TOOLS_UNSUPPORTED: undefined,
  AGENT_MODELS_EMULATE_IN_PRODUCTION: undefined,
  AGENT_MODELS_EMULATE_MODEL_UNSUPPORTED: undefined,
  AGENT_MODELS_EMULATE_SANDBOX_UNSUPPORTED: undefined,
  AGENT_MODELS_INVALID: "[vitehub] VITEHUB_MODELS must be \"emulate\" or unset.",
}

export type AgentEmulationErrorCode =
  | "AGENT_MODELS_EMULATE_ASK_UNSUPPORTED"
  | "AGENT_MODELS_EMULATE_CLAUDE_CODE_UNSUPPORTED"
  | "AGENT_MODELS_EMULATE_CODEX_TOOLS_UNSUPPORTED"
  | "AGENT_MODELS_EMULATE_IN_PRODUCTION"
  | "AGENT_MODELS_EMULATE_MODEL_UNSUPPORTED"
  | "AGENT_MODELS_EMULATE_SANDBOX_UNSUPPORTED"
  | "AGENT_MODELS_INVALID"

function emulationPublicError(error: unknown): AgentPublicError | undefined {
  const code = readAgentErrorProperty(error, "code")
  if (typeof code !== "string" || !Object.hasOwn(emulationDiagnostics, code)) return
  // SAFETY: Object.hasOwn() checked that the code is a key of emulationDiagnostics.
  const emulationCode = code as AgentEmulationErrorCode
  const message = emulationDiagnostics[emulationCode] ?? readAgentErrorProperty(error, "message")
  if (typeof message !== "string") return
  return publicError(emulationCode, diagnosticErrorText(emulationCode, message))
}

/** The failure inside a `runAgent()` error. Its own code only says that the run failed or stopped. */
function runFailureCause(error: unknown): unknown {
  const code = readAgentErrorProperty(error, "code")
  return code === "AGENT_RUN_FAILED" || code === "AGENT_RUN_CANCELLED" || code === "AGENT_MODEL_GATEWAY_UNAUTHENTICATED"
    ? readAgentErrorProperty(error, "cause")
    : error
}

export function toAgentPublicError(failure: unknown, context: AgentPublicErrorContext): AgentPublicError {
  try {
    const error = runFailureCause(failure)
    const emulationError = emulationPublicError(error)
    if (emulationError) return emulationError
    const providerError = aiSdkProviderPublicError(error)
    if (providerError) return providerError
    const chatgptError = chatgptGatewayDiagnostic(error)
    // AGENT_R1017 is the plan usage limit. Like other exhausted quotas, a retry cannot succeed before the limit resets.
    if (chatgptError) return publicError(readAgentErrorProperty(error, "code") === "AGENT_R1017" ? "PROVIDER_QUOTA_EXHAUSTED" : "PROVIDER_UNAVAILABLE", chatgptError)
    // Only provider runtime diagnostics may opt into text-based quota classification.
    // Other internal failures can mention quotas without being provider failures.
    if (readAgentErrorProperty(error, "code") === "AGENT_R0726") {
      const message = readAgentErrorProperty(error, "message")
      if (typeof message === "string"
        && providerQuotaMessage.test(message)) {
        return quotaExhausted(message)
      }
    }
    // Chat and queued webhook timeouts. The same diagnostic also reports a lost inline turn, which is not a timeout.
    if (readAgentErrorProperty(error, "code") === "AGENT_R0820") {
      const message = readAgentErrorProperty(error, "message")
      if (typeof message === "string" && /\btimed out\b/.test(message)) {
        return publicError("TIMEOUT", "I ran out of time before I could finish this. Please try a narrower request.")
      }
    }
    const viteHubError = getViteHubErrorShape(error)
    if (viteHubError?.code === "AGENT_BUDGET_EXCEEDED") {
      const details = budgetDetails(viteHubError.details)
      return publicError("AGENT_BUDGET_EXCEEDED", "Agent budget exceeded.", details)
    }
    if (viteHubError?.code === "HOST_RESTARTED") {
      return publicError("HOST_RESTARTED", viteHubError.details?.retry === "exhausted"
        ? "The server restarted twice while I was working on this. Please send your message again."
        : "The server restarted while I was working on this. I'll retry it automatically.")
    }
    if (viteHubError?.code === "AUTHENTICATION_REQUIRED") {
      return publicError("AUTHENTICATION_REQUIRED", "Authentication required.")
    }
    if (viteHubError?.code === "RATE_LIMIT_REJECTED" || viteHubError?.code === "RATE_LIMIT_UNAVAILABLE") {
      const retryAfter = viteHubError.details?.retryAfter
      const details = publicDetails(error, typeof retryAfter === "number" && Number.isFinite(retryAfter) && retryAfter >= 0
        ? { retryAfter }
        : {})
      return viteHubError.code === "RATE_LIMIT_UNAVAILABLE"
        ? publicError("RATE_LIMIT_UNAVAILABLE", "Rate limiting is unavailable.", details)
        : publicError("RATE_LIMIT_REJECTED", "Rate limit exceeded. Try again later.", details)
    }
    if (viteHubError?.code === "CAPABILITY_NOT_FOUND") {
      return publicError("CAPABILITY_NOT_FOUND", "Capability was not found.", publicDetails(error))
    }
    if (viteHubError?.code === "CAPABILITY_DENIED") {
      return publicError("CAPABILITY_DENIED", "Capability access was denied.", publicDetails(error))
    }
    if (viteHubError?.code === "APPROVAL_REQUIRED") {
      const requestId = identifier(readAgentErrorProperty(error, "requestId"))
      return {
        ...publicError("APPROVAL_REQUIRED", "Capability approval is required.", publicDetails(error)),
        ...(requestId ? { requestId } : {}),
      }
    }
    if (viteHubError?.code === "PROVIDER_LAUNCH_FAILED") {
      const requestId = identifier(viteHubError.requestId)
      return {
        ...publicError("PROVIDER_UNAVAILABLE", "I couldn't start the agent runtime. Please try again."),
        ...(requestId ? { requestId } : {}),
      }
    }
    if (viteHubError?.code === "TRANSCRIPTION_AUTHENTICATION_FAILED") {
      return publicError(viteHubError.code, "Audio transcription is unavailable because its provider credentials were rejected.")
    }
    if (viteHubError?.code === "TRANSCRIPTION_QUOTA_EXCEEDED") {
      return publicError(viteHubError.code, "Audio transcription is unavailable because its provider quota is exhausted.")
    }
    if (viteHubError?.code === "TRANSCRIPTION_RATE_LIMITED") {
      return publicError(viteHubError.code, "Audio transcription is temporarily rate limited. Try again later.")
    }
    if (viteHubError?.code === "TRANSCRIPTION_INVALID_REQUEST") {
      return publicError(viteHubError.code, "The audio could not be transcribed because the provider rejected it.")
    }
    if (viteHubError?.code === "TRANSCRIPTION_INVALID_PAYLOAD") {
      return publicError(viteHubError.code, "Audio transcription failed because the provider returned an invalid response.")
    }
    if (viteHubError?.code === "TRANSCRIPTION_NETWORK_FAILED") {
      return publicError(viteHubError.code, "Audio transcription is temporarily unavailable because the provider could not be reached.")
    }
    if (viteHubError?.code === "TRANSCRIPTION_PROVIDER_FAILED") {
      return publicError(viteHubError.code, "Audio transcription is temporarily unavailable. Try again later.")
    }
  }
  catch {}
  const fallback = context === "http"
    ? "Agent request failed."
    : context === "invocation"
      ? "Agent Invocation Stream failed."
      : "Agent Invocation Stream event could not be serialized."
  return { code: "INTERNAL", error: fallback }
}
