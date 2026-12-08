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

import type { ViteHubContext } from "@vite-hub/runtime"
import type { CloudflareRateLimitBinding } from "./drivers/cloudflare.ts"
import type { ResolvedRateLimitPolicy, CheckRateLimitOptions, RateLimitDecision, RateLimiter, RateLimitRequest, RateLimitRequestEvent, RateLimitResult, RateLimitRuntimeConfig, RateLimitUnavailableError, RequireRateLimitOptions } from "./types.ts"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"
import { operationCapabilities, rateLimitUnavailable, rateLimitUnsupported } from "./errors.ts"
import { isObject } from "@vite-hub/internal/object"

const guardOptionKeys = {
  checkRateLimit: new Set([...rateLimitPolicyKeys, "cost", "key"]),
  requireRateLimit: new Set([...rateLimitPolicyKeys, "code", "cost", "key", "message"]),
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

function setupError(policy: ResolvedRateLimitPolicy, why: string, fix: string): RateLimitUnavailableError {
  return rateLimitUnavailable({ limit: policy.limit, windowMs: policy.windowMs }, why, fix)
}

function cloudflareBinding(scope: RateLimitRequestScope, bindingName: string): unknown {
  const env = scope.cloudflareEnv
  return env && Object.hasOwn(env, bindingName) ? env[bindingName] : undefined
}

function missingBinding(bindingName: string, policy: ResolvedRateLimitPolicy): [RateLimitUnavailableError, undefined] {
  return [setupError(policy, `The Cloudflare Rate Limit binding "${bindingName}" is not on the request.`, "Build the app for the Cloudflare host, so that the build adds the `VITEHUB_RATE_LIMIT` Durable Object binding, or the Rate Limiting bindings of the `cloudflare-binding` driver, to the Wrangler config. Then deploy the Worker with that config."), undefined]
}

function getCloudflareRateLimiter(scope: RateLimitRequestScope, counter: "cloudflare-binding" | "durable-object", name: string, policy: ResolvedRateLimitPolicy): [RateLimitUnavailableError, undefined] | [undefined, RateLimiter] {
  if (counter === "durable-object") {
    const binding = cloudflareBinding(scope, rateLimitDurableObjectBinding)
    if (!isRateLimitDurableObjectNamespace(binding)) return missingBinding(rateLimitDurableObjectBinding, policy)
    return [undefined, createRateLimiter({ ...declaredRateLimitPolicy(policy), driver: durableObjectRateLimitDriver({ binding, namespace: getRateLimitRuntimeConfig().namespace }), name })]
  }
  const bindingName = getCloudflareRateLimitBindingName(name)
  const binding = cloudflareBinding(scope, bindingName)
  if (!isCloudflareBinding(binding)) return missingBinding(bindingName, policy)
  return [undefined, createRateLimiter({ ...declaredRateLimitPolicy(policy), driver: cloudflareRateLimitDriver({ binding }), name })]
}

interface RateLimitCall {
  counter: RateLimitRuntimeConfig["driver"]
  id: string
  key: string
  policy: ResolvedRateLimitPolicy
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
): Promise<[RateLimitUnavailableError, undefined] | [undefined, RateLimitCall]> {
  const driver = await resolveRateLimitDriver()
  const scope = getRequestScope(event)
  const key = options.key ?? getRequestKey(scope) ?? (getViteHubTestMode() ? "test-client" : undefined)
  if (!key) {
    return [setupError(policy, `\`${guard}()\` could not determine a request key, because the request has no client address.`, "Pass `key`, such as the user or tenant ID, to `requireRateLimit()` or `checkRateLimit()` when the request has no client address."), undefined]
  }
  const counter = driver === "cloudflare-binding" && !isCloudflareRateLimitWindow(policy.windowMs) ? "durable-object" : driver
  return [undefined, { counter, id, key, policy, scope }]
}

const prerenderOperations = operationCapabilities("prerender", { peek: false, refund: false, reset: false })

type ConsumeOutcome =
  | { result: RateLimitResult, setup?: undefined }
  | { result?: undefined, setup: RateLimitUnavailableError }

async function consumeRateLimit(
  event: RateLimitRequestEvent,
  name: string,
  options: CheckRateLimitOptions,
  guard: "checkRateLimit" | "requireRateLimit",
): Promise<ConsumeOutcome> {
  const validated = validateRateLimitCall(name, options, guard)
  if (isRateLimitPrerender()) {
    const { limit, windowMs } = validated.policy
    const refund: RateLimitDecision["refund"] = async () => [rateLimitUnsupported(prerenderOperations, "refund", "Prerendering does not consume Rate Limit quota."), undefined]
    return { result: [undefined, { limit, refund, remaining: limit, windowMs }] }
  }
  const [callError, call] = await resolveRateLimitCall(event, validated, options, guard)
  if (callError) return { setup: callError }
  const [error, limiter] = call.counter === "cloudflare-binding" || call.counter === "durable-object"
    ? getCloudflareRateLimiter(call.scope, call.counter, call.id, call.policy)
    : [undefined, getRuntimeRateLimiter(call.counter, call.id, declaredRateLimitPolicy(call.policy))] as const
  if (error) return { setup: error }
  const result = await limiter.consume({ cost: options.cost, key: call.key })
  const [refused, decision] = result
  if (refused || decision.cause !== undefined) {
    const retryAfter = refused?.code === "RATE_LIMIT_LIMITED" ? refused.data.retryAfter : undefined
    requestLog(event)?.set({ rateLimit: [{
      name: call.id,
      limit: call.policy.limit,
      window: call.policy.window,
      driver: call.counter,
      keySource: options.key === undefined ? "client-address" : "option",
      allowed: !refused,
      reason: refused?.code === "RATE_LIMIT_LIMITED" ? "limited" : "unavailable",
      ...(retryAfter === undefined ? {} : { retryAfter }),
    }] })
  }
  return { result }
}

/**
 * Consumes one request from a managed Rate Limit and returns `[error, decision]`. Use it when a limited request still
 * gets an answer, such as a cheaper fallback. `error.code` is `RATE_LIMIT_LIMITED` when the request used the limit,
 * with the counts in `error.data`, and `RATE_LIMIT_UNAVAILABLE` when the check cannot run: the driver failed, the
 * request has no key, or a Cloudflare binding is missing. Invalid options throw.
 */
export async function checkRateLimit(event: RateLimitRequestEvent, name: string, options: CheckRateLimitOptions): Promise<RateLimitResult> {
  const outcome = await consumeRateLimit(event, name, options, "checkRateLimit")
  return outcome.setup ? [outcome.setup, undefined] : outcome.result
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
  const outcome = await consumeRateLimit(event, name, options, "requireRateLimit")
  if (outcome.setup) {
    throw createError({
      cause: outcome.setup,
      data: { code: outcome.setup.code },
      message: outcome.setup.message,
      status: 503,
      statusText: "Service Unavailable",
    })
  }
  const [error, decision] = outcome.result
  if (!error) return decision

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
