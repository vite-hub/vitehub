import { toResultError } from "@vite-hub/runtime"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { requestLog } from "@vite-hub/internal/runtime/request-log"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { createError } from "nitro/h3"

import { cloudflareRateLimitDriver } from "./drivers/cloudflare.ts"
import { durableObjectRateLimitDriver, isRateLimitDurableObjectNamespace, rateLimitDurableObjectBinding } from "./drivers/durable-object.ts"
import { getCloudflareRateLimitBindingName, isCloudflareRateLimitWindow } from "./integrations/cloudflare.ts"
import { createRateLimiter } from "./limiter.ts"
import { declaredRateLimitPolicy, normalizeRateLimitPolicy, rateLimitPolicyKeys } from "./policy.ts"
import { getRateLimitRuntimeConfig, getRuntimeRateLimiter, isRateLimitPrerender, resolveRateLimitDriver } from "./runtime/state.ts"

import type { Result, ResultError, ViteHubContext } from "@vite-hub/runtime"
import type { Diagnostic } from "nostics"
import type { CloudflareRateLimitBinding } from "./drivers/cloudflare.ts"
import type { CheckRateLimitErrorCode, CheckRateLimitOptions, RateLimitDecision, RateLimiter, RateLimitPolicy, RateLimitRequest, RateLimitRequestEvent, RateLimitRuntimeConfig, RequireRateLimitOptions } from "./types.ts"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"
import { isObject } from "@vite-hub/internal/object"

const guardOptionKeys = {
  checkRateLimit: new Set([...rateLimitPolicyKeys, "key"]),
  requireRateLimit: new Set([...rateLimitPolicyKeys, "code", "key", "message"]),
}

function isCloudflareBinding(value: unknown): value is CloudflareRateLimitBinding {
  return Boolean(value) && typeof value === "object" && typeof (value as CloudflareRateLimitBinding).limit === "function"
}

interface RateLimitRequestScope {
  clientAddress?: string
  cloudflare: boolean
  cloudflareEnv?: Record<string, unknown>
  headers: RateLimitRequest["headers"]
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
    return {
      cloudflare: globalThis.navigator?.userAgent === "Cloudflare-Workers",
      cloudflareEnv: getActiveCloudflareEnv(),
      headers: input.headers,
    }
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

function checkError<TCode extends CheckRateLimitErrorCode>(code: TCode, message: string): ResultError<TCode> {
  const diagnostic = code === "RATE_LIMIT_R0009"
    ? rateLimitErrorDiagnostics.RATE_LIMIT_R0009({ message })
    : rateLimitErrorDiagnostics.RATE_LIMIT_R0013({ message })
  // SAFETY: Nostics sets `code` to the catalog key, which is `code`.
  return toResultError(diagnostic as Diagnostic<undefined, TCode>)
}

function cloudflareBinding(scope: RateLimitRequestScope, bindingName: string): unknown {
  const env = scope.cloudflareEnv
  return env && Object.hasOwn(env, bindingName) ? env[bindingName] : undefined
}

function missingBinding(bindingName: string): Result<never, "RATE_LIMIT_R0009"> {
  return [checkError("RATE_LIMIT_R0009", `[vitehub] Cloudflare Rate Limit binding "${bindingName}" was not found on the request event.`), undefined]
}

function getCloudflareRateLimiter(scope: RateLimitRequestScope, counter: "cloudflare-binding" | "durable-object", name: string, policy: RateLimitPolicy): Result<RateLimiter, "RATE_LIMIT_R0009"> {
  if (counter === "durable-object") {
    const binding = cloudflareBinding(scope, rateLimitDurableObjectBinding)
    if (!isRateLimitDurableObjectNamespace(binding)) return missingBinding(rateLimitDurableObjectBinding)
    return [undefined, createRateLimiter({ ...policy, driver: durableObjectRateLimitDriver({ binding, namespace: getRateLimitRuntimeConfig().namespace }), name })]
  }
  const bindingName = getCloudflareRateLimitBindingName(name)
  const binding = cloudflareBinding(scope, bindingName)
  if (!isCloudflareBinding(binding)) return missingBinding(bindingName)
  return [undefined, createRateLimiter({ ...policy, driver: cloudflareRateLimitDriver({ binding }), name })]
}

interface RateLimitCall {
  counter: RateLimitRuntimeConfig["driver"]
  id: string
  key: string
  policy: RateLimitPolicy
  scope: RateLimitRequestScope
}

function validateRateLimitCall(
  name: string,
  options: CheckRateLimitOptions,
  guard: keyof typeof guardOptionKeys,
) {
  const id = typeof name === "string" ? name.trim() : ""
  if (!id) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0010({ message: `\`${guard}()\` requires a non-empty stable ID.` })
  }
  const unknownKey = options && typeof options === "object" && !Array.isArray(options)
    ? Object.keys(options).find(key => !guardOptionKeys[guard].has(key))
    : undefined
  if (unknownKey) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0011({ message: `\`${guard}()\` does not support the "${unknownKey}" option.` })
  }
  if (options?.key !== undefined && (typeof options.key !== "string" || options.key.length === 0)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0012({ message: `\`${guard}()\` key must be a non-empty string.` })
  }

  return { id, policy: normalizeRateLimitPolicy(options) }
}

async function resolveRateLimitCall(
  event: RateLimitRequestEvent,
  { id, policy }: ReturnType<typeof validateRateLimitCall>,
  options: CheckRateLimitOptions,
  guard: keyof typeof guardOptionKeys,
): Promise<Result<RateLimitCall, "RATE_LIMIT_R0013">> {
  const driver = await resolveRateLimitDriver()
  const scope = getRequestScope(event)
  const key = options.key ?? getRequestKey(scope) ?? (getViteHubTestMode() ? "test-client" : undefined)
  if (!key) {
    return [checkError("RATE_LIMIT_R0013", `[vitehub] \`${guard}()\` could not determine a request key. Pass key when limiting by user or tenant or when the request has no client address.`), undefined]
  }
  const counter = driver === "cloudflare-binding" && !isCloudflareRateLimitWindow(policy.windowMs) ? "durable-object" : driver
  return [undefined, { counter, id, key, policy: declaredRateLimitPolicy(policy), scope }]
}

async function consumeRateLimit(
  event: RateLimitRequestEvent,
  name: string,
  options: CheckRateLimitOptions,
  guard: "checkRateLimit" | "requireRateLimit",
): Promise<Result<RateLimitDecision, CheckRateLimitErrorCode>> {
  const validated = validateRateLimitCall(name, options, guard)
  if (isRateLimitPrerender()) {
    const { limit, windowMs } = validated.policy
    return [undefined, { allowed: true, limit, refund: async () => ({ reason: "Prerendering does not consume Rate Limit quota.", status: "unsupported" }), remaining: limit, windowMs }]
  }
  const [callError, call] = await resolveRateLimitCall(event, validated, options, guard)
  if (callError) return [callError, undefined]
  const [error, limiter] = call.counter === "cloudflare-binding" || call.counter === "durable-object"
    ? getCloudflareRateLimiter(call.scope, call.counter, call.id, call.policy)
    : [undefined, getRuntimeRateLimiter(call.counter, call.id, call.policy)] as const
  if (error) return [error, undefined]
  const decision = await limiter.consume({ key: call.key })
  if (decision.reason) {
    requestLog(event)?.set({ rateLimit: [{
      name: call.id,
      limit: call.policy.limit,
      window: call.policy.window,
      driver: call.counter,
      keySource: options.key === undefined ? "client-address" : "option",
      allowed: decision.allowed,
      reason: decision.reason,
      ...(decision.retryAfter === undefined ? {} : { retryAfter: decision.retryAfter }),
    }] })
  }
  return [undefined, decision]
}

/**
 * Consumes one request from a managed Rate Limit and returns `[error, decision]`. Use it when a limited request still
 * gets an answer, such as a cheaper fallback. `decision.reason` is `limited` or `unavailable` when not allowed.
 * `error` is set when the check cannot run: `RATE_LIMIT_R0013` for a request without a key, `RATE_LIMIT_R0009` for a
 * missing Cloudflare binding. Shares counters, discovery, and Provider Output with `requireRateLimit()`. Invalid
 * options throw.
 */
export async function checkRateLimit(event: RateLimitRequestEvent, name: string, options: CheckRateLimitOptions): Promise<Result<RateLimitDecision, CheckRateLimitErrorCode>> {
  return await consumeRateLimit(event, name, options, "checkRateLimit")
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
 * `decision.refund()` can give the request back when its work fails. Otherwise it throws an HTTP error: `429` with `Retry-After` when the limit is reached, `503` when the limiter is unavailable.
 * `message` and `code` set the message and `data.code` of the `429` error. It also throws the errors that
 * `checkRateLimit()` returns.
 */
export async function requireRateLimit(event: RateLimitRequestEvent, name: string, options: RequireRateLimitOptions): Promise<RateLimitDecision> {
  const message = refusalText(options, "message")
  const code = refusalText(options, "code")
  const [error, decision] = await consumeRateLimit(event, name, options, "requireRateLimit")
  if (error) throw error
  if (decision.allowed) return decision

  if (decision.reason === "unavailable") {
    throw createError({
      cause: decision.cause,
      message: "Rate limiting is unavailable.",
      status: 503,
      statusText: "Service Unavailable",
    })
  }

  throw createError({
    ...(code === undefined ? {} : { data: { code } }),
    headers: decision.retryAfter === undefined
      ? undefined
      : { "Retry-After": String(decision.retryAfter) },
    message: message ?? "Rate limit exceeded.",
    status: 429,
    statusText: "Too Many Requests",
  })
}
