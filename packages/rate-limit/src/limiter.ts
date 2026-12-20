import * as v from "valibot"
import { Diagnostic } from "nostics"
import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { normalizeRateLimitPolicy, rateLimitAlgorithms } from "./policy.ts"

import type {
  CreateRateLimiterOptions,
  RateLimitAlgorithm,
  RateLimitConsumeInput,
  RateLimitCounter,
  RateLimitDecision,
  RateLimitDriverCapabilities,
  RateLimitDriverInput,
  RateLimitDriverResult,
  RateLimiter,
  RateLimitOperationErrorCode,
  RateLimitResult,
  ResolvedRateLimitPolicy,
} from "./types.ts"
import type { Result } from "@vite-hub/runtime"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"
import { driverFailedFix, operationCapabilities, rateLimitLimited, rateLimitUnavailable, rateLimitUnsupported } from "./errors.ts"

function isDriverError(value: unknown): value is Error {
  if (typeof value !== "object" || value === null) return false
  const nativeError = "isError" in Error && typeof Error.isError === "function"
    ? Error.isError(value) === true
    : value instanceof Error || (
        Object.getPrototypeOf(value) !== Object.prototype
        && Object.getPrototypeOf(value) !== null
        && Object.prototype.toString.call(value) === "[object Error]"
      )
  return nativeError && typeof (value as { message?: unknown }).message === "string" && typeof (value as { name?: unknown }).name === "string"
}

function isDriverOutcome(value: unknown): value is [undefined, RateLimitDriverResult] | [Error, undefined] {
  if (!Array.isArray(value) || value.length !== 2) return false
  return value[0] === undefined || (value[1] === undefined && isDriverError(value[0]))
}

function isDriverVoidOutcome(value: unknown): value is [Error | undefined, undefined] {
  if (!Array.isArray(value) || value.length !== 2 || value[1] !== undefined) return false
  return value[0] === undefined || isDriverError(value[0])
}

type ResolvedDriverCapabilities = RateLimitDriverCapabilities & { readonly algorithms: readonly RateLimitAlgorithm[] }

function resolveDriverCapabilities(options: CreateRateLimiterOptions, capabilities: RateLimitDriverCapabilities = options.driver.capabilities, driverName = options.driver.name): ResolvedDriverCapabilities {
  if (!capabilities || typeof capabilities !== "object") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0019({ message: `[vitehub] Rate Limit driver "${driverName}" must declare capabilities.` })
  }
  if (capabilities.enforcement !== "best-effort" && capabilities.enforcement !== "strict") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0020({ message: `[vitehub] Rate Limit driver "${driverName}" must declare valid enforcement.` })
  }
  if (capabilities.scope !== "process" && capabilities.scope !== "location" && capabilities.scope !== "global") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0021({ message: `[vitehub] Rate Limit driver "${driverName}" must declare counter scope.` })
  }
  if (capabilities.rejectedAttempts !== "counted" && capabilities.rejectedAttempts !== "not-counted" && capabilities.rejectedAttempts !== "unknown") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0022({ message: `[vitehub] Rate Limit driver "${driverName}" must declare rejected-attempt behavior.` })
  }
  if (capabilities.windows !== undefined && hasInvalidSupportedWindows(capabilities.windows)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0023({ message: `[vitehub] Rate Limit driver "${driverName}" windows must contain positive integer milliseconds.` })
  }
  const algorithms = capabilities.algorithms ?? ["fixed-window"]
  if (!Array.isArray(algorithms) || algorithms.length === 0 || algorithms.some(algorithm => !rateLimitAlgorithms.includes(algorithm))) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_ALGORITHM_INVALID({ message: `[vitehub] Rate Limit driver "${driverName}" algorithms must list "fixed-window", "sliding-window", or "token-bucket".` })
  }
  return {
    algorithms: [...algorithms],
    enforcement: capabilities.enforcement,
    rejectedAttempts: capabilities.rejectedAttempts,
    scope: capabilities.scope,
    ...(capabilities.keyLimit === false ? { keyLimit: false } : {}),
    ...(capabilities.windows ? { windows: [...capabilities.windows] } : {}),
  }
}

function hasInvalidSupportedWindows(value: unknown): boolean {
  if (!Array.isArray(value)) return true
  for (let index = 0; index < value.length; index++) {
    const windowMs: unknown = value[index]
    if (typeof windowMs !== "number" || !Number.isInteger(windowMs) || windowMs <= 0 || windowMs > 8.64e15) return true
  }
  return false
}

function normalizeOptionalInteger(value: number | undefined, label: string): number | undefined {
  if (value === undefined) return
  if (!Number.isInteger(value) || value < 0) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0024({ message: `[vitehub] Rate Limit driver result ${label} must be a non-negative integer.` })
  }
  return value
}

function normalizeDriverResult(
  result: RateLimitDriverResult,
  limit: number,
  windowMs: number,
  refund: RateLimitDecision["refund"],
): RateLimitResult {
  if (!result || typeof result !== "object" || typeof result.allowed !== "boolean") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0025({ message: "[vitehub] Rate Limit driver consume() must return an object with an allowed boolean." })
  }
  const resetAt = result.resetAt
  if (resetAt !== undefined && (typeof resetAt !== "number" || !Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0026({ message: "[vitehub] Rate Limit driver result resetAt must be a positive timestamp at most 8640000000000000 milliseconds." })
  }

  const remaining = normalizeOptionalInteger(result.remaining, "remaining")
  const retryAfter = normalizeOptionalInteger(result.retryAfter, "retryAfter")
  const used = normalizeOptionalInteger(result.used, "used")
  const counts = {
    limit,
    ...(remaining === undefined ? {} : { remaining }),
    ...(resetAt === undefined ? {} : { resetAt: new Date(resetAt) }),
    ...(retryAfter === undefined ? {} : { retryAfter }),
    ...(used === undefined ? {} : { used }),
    windowMs,
  }
  return result.allowed
    ? [undefined, { ...counts, refund }]
    : [rateLimitLimited(counts), undefined]
}

function assertDriverSupportsPolicy(options: CreateRateLimiterOptions, capabilities: ResolvedDriverCapabilities, policy: ResolvedRateLimitPolicy, driverName = options.driver.name): void {
  const { windowMs } = policy
  if (!capabilities.algorithms.includes(policy.algorithm)) {
    const reason = inspectCapabilities(options.driver.flags)?.reasons[policy.algorithm]
    throw rateLimitErrorDiagnostics.RATE_LIMIT_ALGORITHM_UNSUPPORTED({ message: `[vitehub] Rate Limit driver "${driverName}" cannot count with the ${policy.algorithm} algorithm. It counts with: ${capabilities.algorithms.join(", ")}.${reason ? ` ${reason}` : ""}` })
  }
  const requestedEnforcement = options.enforcement ?? "best-effort"
  if (requestedEnforcement === "strict" && capabilities.enforcement !== "strict") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0027({ message: `[vitehub] Rate Limit driver "${driverName}" provides best-effort enforcement, but this policy requires strict enforcement.` })
  }
  const windows = capabilities.windows
  if (windows?.length && !windows.includes(windowMs)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0028({ message: `[vitehub] Rate Limit driver "${driverName}" does not support a ${windowMs}ms window. Supported windows: ${windows.join(", ")}ms.` })
  }
}

const driverPeekResultSchema = v.object({
  remaining: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
  resetAt: v.optional(v.unknown()),
  used: v.pipe(v.number(), v.integer(), v.minValue(0)),
})

function normalizePeekResult(result: unknown, limit: number, windowMs: number): RateLimitCounter {
  if (!v.is(driverPeekResultSchema, result)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0037({ message: "[vitehub] Rate Limit driver peek() must return an object with a non-negative integer used count." })
  }
  const resetAt = result.resetAt
  if (resetAt !== undefined && (!v.is(v.number(), resetAt) || !Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0037({ message: "[vitehub] Rate Limit driver peek() resetAt must be a positive timestamp at most 8640000000000000 milliseconds." })
  }
  return {
    limit,
    remaining: normalizeOptionalInteger(result.remaining, "remaining") ?? Math.max(0, limit - result.used),
    ...(resetAt === undefined ? {} : { resetAt: new Date(resetAt) }),
    used: result.used,
    windowMs,
  }
}

function assertKey(input: RateLimitConsumeInput, operation: "peek" | "reset"): void {
  if (!input || typeof input.key !== "string" || input.key.length === 0) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0038({ message: `[vitehub] Rate Limiter ${operation}() requires a non-empty key.` })
  }
}

function isRateLimiterOptions(value: unknown): value is CreateRateLimiterOptions {
  if (!value || typeof value !== "object") return false
  try {
    return !Array.isArray(value)
  }
  catch {
    return false
  }
}

function ownOption(options: CreateRateLimiterOptions, key: "algorithm" | "enforcement" | "failure" | "limit" | "window"): unknown {
  return Object.hasOwn(options, key) ? Reflect.get(options, key) : undefined
}

function inspectRateLimiterOptions(options: CreateRateLimiterOptions): {
  policy: CreateRateLimiterOptions
  capabilities: RateLimitDriverCapabilities
  driverName: string
  consume: CreateRateLimiterOptions["driver"]["consume"]
  peek: CreateRateLimiterOptions["driver"]["peek"]
  refund: CreateRateLimiterOptions["driver"]["refund"]
  reset: CreateRateLimiterOptions["driver"]["reset"]
} {
  const driver = Reflect.get(options, "driver") as CreateRateLimiterOptions["driver"]
  const consume = Reflect.get(driver, "consume") as CreateRateLimiterOptions["driver"]["consume"]
  if (typeof consume !== "function") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0029({ message: "[vitehub] createRateLimiter() requires a Rate Limit driver with a consume() function." })
  }
  const peek = Reflect.get(driver, "peek") as CreateRateLimiterOptions["driver"]["peek"]
  const refund = Reflect.get(driver, "refund") as CreateRateLimiterOptions["driver"]["refund"]
  const reset = Reflect.get(driver, "reset") as CreateRateLimiterOptions["driver"]["reset"]
  // SAFETY: normalizeRateLimitPolicy() validates every policy field of this snapshot.
  const policy = {
    driver,
    limit: ownOption(options, "limit"),
    window: ownOption(options, "window"),
    algorithm: ownOption(options, "algorithm"),
    enforcement: ownOption(options, "enforcement"),
    failure: ownOption(options, "failure"),
    name: Reflect.get(options, "name"),
  } as CreateRateLimiterOptions
  const capabilities = Reflect.get(driver, "capabilities") as RateLimitDriverCapabilities
  if (!capabilities || typeof capabilities !== "object") {
    return {
      policy,
      capabilities,
      driverName: Reflect.get(driver, "name"),
      consume,
      peek,
      refund,
      reset,
    }
  }
  const windows = Reflect.get(capabilities, "windows")
  const algorithms = Reflect.get(capabilities, "algorithms")
  const keyLimit = Reflect.get(capabilities, "keyLimit")
  const inspectedCapabilities: RateLimitDriverCapabilities = {
    enforcement: Reflect.get(capabilities, "enforcement"),
    rejectedAttempts: Reflect.get(capabilities, "rejectedAttempts"),
    scope: Reflect.get(capabilities, "scope"),
  }
  if (windows !== undefined) Object.assign(inspectedCapabilities, { windows })
  if (algorithms !== undefined) Object.assign(inspectedCapabilities, { algorithms })
  if (keyLimit !== undefined) Object.assign(inspectedCapabilities, { keyLimit })
  return {
    policy,
    capabilities: inspectedCapabilities,
    driverName: Reflect.get(driver, "name"),
    consume,
    peek,
    refund,
    reset,
  }
}

function isRateLimitDiagnostic(value: unknown): boolean {
  try {
    return value instanceof Diagnostic && rateLimitDiagnosticCodes.has(value.code)
  }
  catch {
    return false
  }
}

const rateLimitDiagnosticCodes = new Set([
  ...Array.from({ length: 47 }, (_, index) => `RATE_LIMIT_R${String(index + 1).padStart(4, "0")}`),
  "RATE_LIMIT_B0001",
  "RATE_LIMIT_B0002",
  "RATE_LIMIT_B0003",
  "RATE_LIMIT_B0004",
  "RATE_LIMIT_ALGORITHM_INVALID",
  "RATE_LIMIT_ALGORITHM_UNSUPPORTED",
  "RUNTIME_DURATION_INVALID",
])

export function createRateLimiter(options: CreateRateLimiterOptions): RateLimiter {
  if (!isRateLimiterOptions(options)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0029({ message: "[vitehub] createRateLimiter() requires a Rate Limit driver." })
  }
  let inspected: ReturnType<typeof inspectRateLimiterOptions>
  try {
    inspected = inspectRateLimiterOptions(options)
  }
  catch (error) {
    if (isRateLimitDiagnostic(error)) throw error
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0029({ message: "[vitehub] createRateLimiter() requires inspectable Rate Limit options." })
  }
  let policy: ResolvedRateLimitPolicy
  let capabilities: ResolvedDriverCapabilities
  let exactCost: boolean
  try {
    policy = normalizeRateLimitPolicy(inspected.policy)
    capabilities = resolveDriverCapabilities(inspected.policy, inspected.capabilities, inspected.driverName)
    assertDriverSupportsPolicy(inspected.policy, capabilities, policy, inspected.driverName)
    exactCost = inspectCapabilities(inspected.policy.driver.flags)?.flags.exactCost === true
  }
  catch (error) {
    if (isRateLimitDiagnostic(error)) throw error
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0029({ message: "[vitehub] createRateLimiter() requires inspectable Rate Limit options." })
  }

  const limitOf = (input: RateLimitConsumeInput, operation: "consume" | "peek"): number => {
    const limit = input.limit ?? policy.limit
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      throw rateLimitErrorDiagnostics.RATE_LIMIT_KEY_LIMIT_INVALID({ message: `[vitehub] Rate Limiter ${operation}() limit must be a positive whole number.` })
    }
    if (limit !== policy.limit && capabilities.keyLimit === false) {
      throw rateLimitErrorDiagnostics.RATE_LIMIT_KEY_LIMIT_UNSUPPORTED({ message: `[vitehub] Rate Limit driver "${inspected.driverName}" counts with the limit of its provider config, so a call cannot set its own limit.` })
    }
    return limit
  }
  const driverInput = (input: RateLimitConsumeInput, limit: number, cost = 1): RateLimitDriverInput => ({
    algorithm: policy.algorithm,
    cost,
    key: input.key,
    limit,
    name: inspected.policy.name,
    windowMs: policy.windowMs,
  })
  const driver = inspected.policy.driver
  const consume = inspected.consume
  const peek = inspected.peek
  const refund = inspected.refund
  const reset = inspected.reset

  const operations = operationCapabilities(inspected.driverName, {
    peek: typeof peek === "function",
    refund: typeof refund === "function",
    reset: typeof reset === "function",
  })
  const unavailable = (cause: unknown, operation: string): Result<never, RateLimitOperationErrorCode> => [
    rateLimitUnavailable({ limit: policy.limit, windowMs: policy.windowMs }, `The "${inspected.driverName}" Rate Limit driver failed to ${operation}.`, driverFailedFix, cause),
    undefined,
  ]

  const refundFor = (input: RateLimitDriverInput, token: string | undefined): RateLimitDecision["refund"] => {
    let spent = false
    return async () => {
      if (typeof refund !== "function") return [rateLimitUnsupported(operations, "refund"), undefined]
      if (token === undefined) return [rateLimitUnsupported(operations, "refund", "Only a request that the Rate Limiter allowed and counted can be given back."), undefined]
      if (spent) return [rateLimitUnsupported(operations, "refund", "This request was already given back."), undefined]
      spent = true
      const outcome: unknown = await refund.call(driver, { ...input, token })
      if (!isDriverVoidOutcome(outcome)) throw rateLimitErrorDiagnostics.RATE_LIMIT_REFUND_RESULT_INVALID()
      const [error] = outcome
      return error ? unavailable(error.cause ?? error, "give back the request") : [undefined, undefined]
    }
  }

  return {
    capabilities: { ...capabilities, ...operations, exactCost, keyLimit: capabilities.keyLimit !== false },
    async consume(input) {
      if (!input || typeof input.key !== "string" || input.key.length === 0) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0030({ message: "[vitehub] Rate Limiter consume() requires a non-empty key." })
      }
      const cost = input.cost ?? 1
      if (!Number.isSafeInteger(cost) || cost <= 0) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_COST_INVALID({ message: "[vitehub] Rate Limiter consume() cost must be a positive whole number." })
      }
      const limit = limitOf(input, "consume")
      if (cost > limit) {
        return [rateLimitLimited({ limit, remaining: 0, retryAfter: Math.ceil(policy.windowMs / 1_000), windowMs: policy.windowMs }), undefined]
      }
      const consumedInput = driverInput(input, limit, cost)
      const outcome: unknown = await consume.call(driver, { ...consumedInput })
      if (!isDriverOutcome(outcome)) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0044({ message: "[vitehub] Rate Limit driver consume() must return [undefined, value] or [error, undefined]." })
      }
      const [error, result] = outcome
      if (error) {
        const cause = error.cause ?? error
        if (policy.failure === "allow") {
          return [undefined, { cause, limit, refund: refundFor(consumedInput, undefined), windowMs: policy.windowMs }]
        }
        return [rateLimitUnavailable({ limit, windowMs: policy.windowMs }, `The "${inspected.driverName}" Rate Limit driver failed to count the request.`, driverFailedFix, cause), undefined]
      }
      const token = result?.allowed === true && typeof result.refundToken === "string" ? result.refundToken : undefined
      return normalizeDriverResult(result, limit, policy.windowMs, refundFor(consumedInput, token))
    },
    async peek(input) {
      assertKey(input, "peek")
      if (typeof peek !== "function") return [rateLimitUnsupported(operations, "peek"), undefined]
      const limit = limitOf(input, "peek")
      const outcome: unknown = await peek.call(driver, driverInput(input, limit))
      if (!isDriverOutcome(outcome)) throw rateLimitErrorDiagnostics.RATE_LIMIT_R0043({ message: "[vitehub] Rate Limit driver peek() must return [undefined, value] or [error, undefined]." })
      const [error, result] = outcome
      if (error) return unavailable(error.cause ?? error, "read the counter")
      return [undefined, normalizePeekResult(result, limit, policy.windowMs)]
    },
    policy,
    async reset(input) {
      assertKey(input, "reset")
      if (typeof reset !== "function") return [rateLimitUnsupported(operations, "reset"), undefined]
      const outcome: unknown = await reset.call(driver, driverInput(input, policy.limit))
      if (!isDriverVoidOutcome(outcome)) throw rateLimitErrorDiagnostics.RATE_LIMIT_R0042({ message: "[vitehub] Rate Limit driver reset() must return [undefined, undefined] or [error, undefined]." })
      const [error] = outcome
      return error ? unavailable(error.cause ?? error, "reset the counter") : [undefined, undefined]
    },
  }
}
