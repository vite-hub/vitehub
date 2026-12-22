import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { cloudflareRateLimitDriver } from "./drivers/cloudflare.ts"
import { durableObjectRateLimitDriver, isRateLimitDurableObjectNamespace, rateLimitDurableObjectBinding } from "./drivers/durable-object.ts"
import { operationCapabilities, rateLimitUnavailable, rateLimitUnsupported } from "./errors.ts"
import { rateLimitHandleCapabilities, unresolvedRateLimitCapabilities } from "./internal/handle-capabilities.ts"
import { getCloudflareRateLimitBindingName, isCloudflareRateLimitWindow } from "./integrations/cloudflare.ts"
import { createRateLimiter } from "./limiter.ts"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"
import { declaredRateLimitPolicy, normalizeRateLimitPolicy } from "./policy.ts"
import { getRateLimitRuntimeConfig, getRuntimeRateLimiter, isRateLimitPrerender, resolveRateLimitDriver } from "./runtime/state.ts"

import type { CloudflareRateLimitBinding } from "./drivers/cloudflare.ts"
import type { RateLimitDecision, RateLimitHandle, RateLimiter, RateLimitRequest, RateLimitResult, RateLimitRuntimeConfig, RateLimitUnavailableError, ResolvedRateLimitPolicy } from "./types.ts"

export interface RateLimitRequestScope {
  clientAddress?: string
  cloudflare: boolean
  cloudflareEnv?: Record<string, unknown>
  headers: RateLimitRequest["headers"]
}

export function ambientRateLimitScope(): RateLimitRequestScope {
  return {
    cloudflare: globalThis.navigator?.userAgent === "Cloudflare-Workers",
    cloudflareEnv: getActiveCloudflareEnv(),
    headers: new Headers(),
  }
}

function isCloudflareBinding(value: unknown): value is CloudflareRateLimitBinding {
  return typeof value === "object" && value !== null && "limit" in value && typeof value.limit === "function"
}

export function setupError(policy: ResolvedRateLimitPolicy, why: string, fix: string): RateLimitUnavailableError {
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

export async function resolveRateLimitCounter(policy: ResolvedRateLimitPolicy): Promise<RateLimitRuntimeConfig["driver"]> {
  const driver = await resolveRateLimitDriver()
  return driver === "cloudflare-binding" && !isCloudflareRateLimitWindow(policy.windowMs) ? "durable-object" : driver
}

async function resolveLimiter(scope: RateLimitRequestScope, name: string, policy: ResolvedRateLimitPolicy): Promise<[RateLimitUnavailableError, undefined] | [undefined, RateLimiter]> {
  const counter = await resolveRateLimitCounter(policy)
  if (counter === "cloudflare-binding" || counter === "durable-object") return getCloudflareRateLimiter(scope, counter, name, policy)
  return [undefined, getRuntimeRateLimiter(counter, name, declaredRateLimitPolicy(policy))]
}

const prerenderOperations = operationCapabilities("prerender", { peek: false, refund: false, reset: false })
const prerenderReason = "Prerendering does not consume Rate Limit quota."

function prerenderResult(policy: ResolvedRateLimitPolicy): RateLimitResult {
  const { limit, windowMs } = policy
  const refund: RateLimitDecision["refund"] = async () => [rateLimitUnsupported(prerenderOperations, "refund", prerenderReason), undefined]
  return [undefined, { limit, refund, remaining: limit, windowMs }]
}

export function declaredRateLimitPolicyOf(name: string): ResolvedRateLimitPolicy | undefined {
  const declared = getRateLimitRuntimeConfig().policies?.[name]
  return declared && normalizeRateLimitPolicy(declared)
}

export function createRateLimitHandle(name: string, policyOf: () => ResolvedRateLimitPolicy | undefined, scope: () => RateLimitRequestScope): RateLimitHandle {
  const policyOrThrow = (): ResolvedRateLimitPolicy => {
    const policy = policyOf()
    if (policy) return policy
    throw rateLimitErrorDiagnostics.RATE_LIMIT_POLICY_MISSING({ message: `[vitehub] \`useRateLimit("${name}")\` has no policy at run time. The build writes the policy of each Rate Limit ID that it finds. Run the app from a ViteHub build, or pass \`{ limit, window }\` as the second argument.` })
  }
  return {
    get capabilities() {
      const policy = policyOf()
      return policy ? rateLimitHandleCapabilities(policy) : unresolvedRateLimitCapabilities
    },
    name,
    async check(key, options) {
      const policy = policyOrThrow()
      if (isRateLimitPrerender()) return prerenderResult(policy)
      const [error, limiter] = await resolveLimiter(scope(), name, policy)
      if (error) return [error, undefined]
      return await limiter.consume({ cost: options?.cost, key, limit: options?.limit })
    },
    async peek(key) {
      const policy = policyOrThrow()
      if (isRateLimitPrerender()) return [rateLimitUnsupported(prerenderOperations, "peek", prerenderReason), undefined]
      const [error, limiter] = await resolveLimiter(scope(), name, policy)
      if (error) return [error, undefined]
      return await limiter.peek({ key })
    },
    async reset(key) {
      const policy = policyOrThrow()
      if (isRateLimitPrerender()) return [rateLimitUnsupported(prerenderOperations, "reset", prerenderReason), undefined]
      const [error, limiter] = await resolveLimiter(scope(), name, policy)
      if (error) return [error, undefined]
      return await limiter.reset({ key })
    },
  }
}
