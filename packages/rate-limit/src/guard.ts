import { installedAnalyticsKey, recordPrimitiveEvent } from "@vite-hub/internal/runtime/primitive-analytics"
import { requestLog } from "@vite-hub/internal/runtime/request-log"
import { isObject } from "@vite-hub/internal/object"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { createError } from "nitro/h3"

import { ambientRateLimitScope, checkRateLimitWithPolicy, createRateLimitHandle, declaredRateLimitPolicyOf, resolveRateLimitCounter, setupError } from "./handle.ts"
import { normalizeRateLimitPolicy, rateLimitPolicyKeys } from "./policy.ts"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"
import { isRateLimitPrerender } from "./runtime/state.ts"

import type { ViteHubContext } from "@vite-hub/runtime"
import type { RateLimitRequestScope } from "./handle.ts"
import type { CheckRateLimitOptions, RateLimitDecision, RateLimitHandle, RateLimitLimitedData, RateLimitPolicy, RateLimitRequestEvent, RateLimitResult, RequireRateLimitOptions } from "./types.ts"

const guardOptionKeys = {
  useRateLimit: new Set(rateLimitPolicyKeys),
  checkRateLimit: new Set([...rateLimitPolicyKeys, "cost", "key", "keyLimit"]),
  requireRateLimit: new Set([...rateLimitPolicyKeys, "code", "cost", "key", "keyLimit", "message"]),
}

function isWebRequest(value: unknown): value is Request {
  if (value instanceof Request) return true
  if (!isObject(value)) return false
  const headers: unknown = Reflect.get(value, "headers")
  return typeof Reflect.get(value, "url") === "string"
    && typeof Reflect.get(value, "method") === "string"
    && isObject(headers)
    && typeof Reflect.get(headers, "get") === "function"
}

function isRequestEvent(input: RateLimitRequestEvent): input is ViteHubContext {
  if ("~standard" in input) {
    const standard: unknown = input["~standard"]
    return isObject(standard)
      && typeof Reflect.get(standard, "vendor") === "string"
      && isWebRequest(Reflect.get(standard, "req"))
      && isObject(Reflect.get(standard, "res"))
  }
  return Object.hasOwn(input, "req") && isWebRequest(Reflect.get(input, "req")) && isObject(Reflect.get(input, "res"))
}

function getRequestScope(input: RateLimitRequestEvent): RateLimitRequestScope {
  if (!isRequestEvent(input)) {
    return { ...ambientRateLimitScope(), headers: input.headers }
  }
  const standard = getStandardContext(input)
  return {
    clientAddress: standard.runtime?.clientAddress,
    cloudflare: standard.runtime?.cloudflare !== undefined,
    cloudflareEnv: standard.runtime?.cloudflare?.env,
    headers: standard.req.headers,
  }
}

function getRequestKey(scope: RateLimitRequestScope): string | undefined {
  return scope.cloudflare
    ? scope.headers.get("cf-connecting-ip") || scope.clientAddress
    : scope.clientAddress
}

function validateRateLimitId(name: string, guard: keyof typeof guardOptionKeys): string {
  const id = typeof name === "string" ? name.trim() : ""
  if (!id) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0010({ message: `\`${guard}()\` requires a non-empty stable ID.` })
  }
  return id
}

function validateRateLimitCall(
  name: string,
  options: CheckRateLimitOptions | RateLimitPolicy,
  guard: keyof typeof guardOptionKeys,
) {
  const id = validateRateLimitId(name, guard)
  if (options && typeof options === "object" && !Array.isArray(options)) {
    const allowed = guardOptionKeys[guard]
    for (const key in options) {
      if (Object.hasOwn(options, key) && !allowed.has(key)) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0011({ message: `\`${guard}()\` does not support the "${key}" option.` })
      }
    }
  }
  if ("key" in options && options.key !== undefined && (typeof options.key !== "string" || options.key.length === 0)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0012({ message: `\`${guard}()\` key must be a non-empty string.` })
  }

  return { id, policy: normalizeRateLimitPolicy(options) }
}

const maxReportsPerMinute = 120
const maxReportedClients = 10_000
const reportedUntil = new Map<string, number>()
let reports = { minute: 0, count: 0 }

function reportLimited(event: RateLimitRequestEvent, name: string, key: string, counts: RateLimitLimitedData): void {
  if (!Reflect.has(globalThis, installedAnalyticsKey)) return
  const now = Date.now()
  const minute = Math.floor(now / 60_000)
  if (reports.minute !== minute) reports = { minute, count: 0 }
  const client = JSON.stringify([name, key])
  if ((reportedUntil.get(client) ?? 0) > now || reports.count >= maxReportsPerMinute) return
  reports.count++
  reportedUntil.delete(client)
  reportedUntil.set(client, counts.resetAt?.getTime() ?? now + counts.windowMs)
  if (reportedUntil.size > maxReportedClients) reportedUntil.delete(reportedUntil.keys().next().value ?? client)
  if (isRequestEvent(event)) {
    const standard = getStandardContext(event)
    const context = !standard.waitUntil && Reflect.get(event, "req") === standard.req
      ? event
      : { req: standard.req, waitUntil: standard.waitUntil?.bind(standard) }
    recordPrimitiveEvent("rate_limited", { name }, context)
  } else {
    recordPrimitiveEvent("rate_limited", { name }, isWebRequest(event) ? event : undefined)
  }
}

async function consumeRateLimit(
  event: RateLimitRequestEvent,
  name: string,
  options: CheckRateLimitOptions,
  guard: "checkRateLimit" | "requireRateLimit",
): Promise<RateLimitResult> {
  const { id, policy } = validateRateLimitCall(name, options, guard)
  const scope = getRequestScope(event)
  const checkOptions = { cost: options.cost, limit: options.keyLimit }
  if (isRateLimitPrerender()) return await checkRateLimitWithPolicy(id, policy, scope, "prerender", checkOptions)
  const key = options.key ?? getRequestKey(scope) ?? (getViteHubTestMode() ? "test-client" : undefined)
  if (!key) {
    return [setupError(policy, `\`${guard}()\` could not determine a request key, because the request has no client address.`, "Pass `key`, such as the user or tenant ID, to `requireRateLimit()` or `checkRateLimit()` when the request has no client address."), undefined]
  }
  const result = await checkRateLimitWithPolicy(id, policy, scope, key, checkOptions)
  const [refused, decision] = result
  if (refused?.code === "RATE_LIMIT_LIMITED") reportLimited(event, id, key, refused.data)
  if (refused || decision.cause !== undefined) {
    const retryAfter = refused?.code === "RATE_LIMIT_LIMITED" ? refused.data.retryAfter : undefined
    requestLog(event)?.set({ rateLimit: [{
      name: id,
      limit: options.keyLimit ?? policy.limit,
      window: policy.window,
      driver: await resolveRateLimitCounter(policy),
      keySource: options.key === undefined ? "client-address" : "option",
      allowed: !refused,
      reason: refused?.code === "RATE_LIMIT_LIMITED" ? "limited" : "unavailable",
      ...(retryAfter === undefined ? {} : { retryAfter }),
    }] })
  }
  return result
}

/**
 * Consumes one request from a managed Rate Limit and returns `[error, decision]`. Use it when a limited request still
 * gets an answer, such as a cheaper fallback. `error.code` is `RATE_LIMIT_LIMITED` when the request used the limit,
 * with the counts in `error.data`, and `RATE_LIMIT_UNAVAILABLE` when the check cannot run: the driver failed, the
 * request has no key, or a Cloudflare binding is missing. Invalid options throw.
 */
export async function checkRateLimit(event: RateLimitRequestEvent, name: string, options: CheckRateLimitOptions): Promise<RateLimitResult> {
  return await consumeRateLimit(event, name, options, "checkRateLimit")
}

/**
 * Returns the handle of a Rate Limit, to check, peek, and reset the counter of a key outside an HTTP request, such as in
 * a job or a socket message. The build reads the policy of the ID from the `checkRateLimit()` or `requireRateLimit()`
 * call that declares it, so `useRateLimit(name)` needs no options. Pass `options`, a static policy like the one that
 * `checkRateLimit()` takes, to declare a Rate Limit that no guard declares. `handle.capabilities` tells what the driver
 * supports and never throws.
 */
export function useRateLimit(name: string, options?: RateLimitPolicy): RateLimitHandle {
  const { id, policy } = options === undefined ? { id: validateRateLimitId(name, "useRateLimit"), policy: undefined } : validateRateLimitCall(name, options, "useRateLimit")
  return createRateLimitHandle(id, () => policy ?? declaredRateLimitPolicyOf(id), ambientRateLimitScope)
}

function refusalText(options: RequireRateLimitOptions, option: "code" | "message"): string | undefined {
  const value: unknown = options?.[option]
  if (value === undefined) return
  if (typeof value !== "string" || !value.trim()) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_REFUSAL_OPTION_INVALID({ message: `\`requireRateLimit()\` ${option} must be a non-empty string.` })
  }
  return value
}

/**
 * Consumes one request from a managed Rate Limit inside a handler. Returns the decision when the request is allowed, so
 * `decision.refund()` can give the request back when its work fails. Otherwise it throws an HTTP error: `429` with
 * `Retry-After` when the limit is reached, `503` when the driver failed. `message` and `code` set the message and
 * `data.code` of the `429` error. A request without a key or a missing Cloudflare binding throws a `503` with
 * `RATE_LIMIT_UNAVAILABLE` in `data.code` and the diagnostic in its cause chain.
 */
export async function requireRateLimit(event: RateLimitRequestEvent, name: string, options: RequireRateLimitOptions): Promise<RateLimitDecision> {
  const message = refusalText(options, "message")
  const code = refusalText(options, "code")
  const [error, decision] = await consumeRateLimit(event, name, options, "requireRateLimit")
  if (!error) return decision

  if (error.code === "RATE_LIMIT_UNAVAILABLE" && error.cause === undefined) {
    throw createError({
      cause: error,
      data: { code: error.code },
      message: error.message,
      status: 503,
      statusText: "Service Unavailable",
    })
  }

  if (error.code === "RATE_LIMIT_UNAVAILABLE") {
    throw createError({
      cause: error.cause,
      message: "Rate limiting is unavailable.",
      status: 503,
      statusText: "Service Unavailable",
    })
  }

  throw createError({
    ...(code === undefined ? {} : { data: { code } }),
    headers: error.data.retryAfter === undefined
      ? undefined
      : { "Retry-After": String(error.data.retryAfter) },
    message: message ?? "Rate limit exceeded.",
    status: 429,
    statusText: "Too Many Requests",
  })
}
