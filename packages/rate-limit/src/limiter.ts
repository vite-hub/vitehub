import * as v from "valibot"
import { Diagnostic } from "nostics"
import { normalizeRateLimitPolicy } from "./policy.ts"

import type {
  CreateRateLimiterOptions,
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

const driverErrorSchema = v.custom<Error>((value) => {
  const nativeError = "isError" in Error && v.is(v.function(), Error.isError)
    ? Error.isError(value) === true
    : v.is(v.instance(Error), value) || (v.is(v.object({}), value)
        && Object.getPrototypeOf(value) !== Object.prototype
        && Object.getPrototypeOf(value) !== null
        && Object.prototype.toString.call(value) === "[object Error]")
  return nativeError && v.is(v.object({ message: v.string(), name: v.string() }), value)
})

const driverOutcomeSchema = v.pipe(
  v.array(v.unknown()),
  v.length(2),
  v.union([
    v.strictTuple([v.undefined(), v.unknown()]),
    v.strictTuple([driverErrorSchema, v.undefined()]),
  ]),
)

const driverVoidOutcomeSchema = v.pipe(
  v.array(v.unknown()),
  v.length(2),
  v.strictTuple([v.optional(driverErrorSchema), v.undefined()]),
)

function resolveDriverCapabilities(options: CreateRateLimiterOptions, capabilities: RateLimitDriverCapabilities = options.driver.capabilities, driverName = options.driver.name): RateLimitDriverCapabilities {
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
  return {
    enforcement: capabilities.enforcement,
    rejectedAttempts: capabilities.rejectedAttempts,
    scope: capabilities.scope,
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
  if (resetAt !== undefined && (!v.is(v.number(), resetAt) || !Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0026({ message: "[vitehub] Rate Limit driver result resetAt must be a positive timestamp at most 8640000000000000 milliseconds." })
  }

  const counts = {
    limit,
    ...definedCount("remaining", normalizeOptionalInteger(result.remaining, "remaining")),
    ...definedCount("resetAt", resetAt),
    ...definedCount("retryAfter", normalizeOptionalInteger(result.retryAfter, "retryAfter")),
    ...definedCount("used", normalizeOptionalInteger(result.used, "used")),
    windowMs,
  }
  return result.allowed
    ? [undefined, { ...counts, refund }]
    : [rateLimitLimited(counts), undefined]
}

function definedCount<TKey extends string>(key: TKey, value: number | undefined): Partial<Record<TKey, number>> {
  return value === undefined ? {} : { [key]: value } as Record<TKey, number>
}

function assertDriverSupportsPolicy(options: CreateRateLimiterOptions, capabilities: RateLimitDriverCapabilities, windowMs: number, driverName = options.driver.name): void {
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

function normalizePeekResult(result: unknown, policy: ResolvedRateLimitPolicy): RateLimitCounter {
  if (!v.is(driverPeekResultSchema, result)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0037({ message: "[vitehub] Rate Limit driver peek() must return an object with a non-negative integer used count." })
  }
  const resetAt = result.resetAt
  if (resetAt !== undefined && (!v.is(v.number(), resetAt) || !Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0037({ message: "[vitehub] Rate Limit driver peek() resetAt must be a positive timestamp at most 8640000000000000 milliseconds." })
  }
  return {
    limit: policy.limit,
    remaining: normalizeOptionalInteger(result.remaining, "remaining") ?? Math.max(0, policy.limit - result.used),
    ...(resetAt === undefined ? {} : { resetAt }),
    used: result.used,
    windowMs: policy.windowMs,
  }
}

function assertKey(input: RateLimitConsumeInput, operation: "peek" | "reset"): void {
  if (!input || !v.is(v.string(), input.key) || input.key.length === 0) {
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

function ownOption(options: CreateRateLimiterOptions, key: "enforcement" | "failure" | "limit" | "window"): unknown {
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
  const inspectedCapabilities: RateLimitDriverCapabilities = {
    enforcement: Reflect.get(capabilities, "enforcement"),
    rejectedAttempts: Reflect.get(capabilities, "rejectedAttempts"),
    scope: Reflect.get(capabilities, "scope"),
  }
  if (windows !== undefined) Object.assign(inspectedCapabilities, { windows })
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
  let capabilities: RateLimitDriverCapabilities
  try {
    policy = normalizeRateLimitPolicy(inspected.policy)
    capabilities = resolveDriverCapabilities(inspected.policy, inspected.capabilities, inspected.driverName)
    assertDriverSupportsPolicy(inspected.policy, capabilities, policy.windowMs, inspected.driverName)
  }
  catch (error) {
    if (isRateLimitDiagnostic(error)) throw error
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0029({ message: "[vitehub] createRateLimiter() requires inspectable Rate Limit options." })
  }

  const driverInput = (input: RateLimitConsumeInput): RateLimitDriverInput => ({
    key: input.key,
    limit: policy.limit,
    name: inspected.policy.name,
    windowMs: policy.windowMs,
  })
  const driver = inspected.policy.driver
  const consume = inspected.consume
  const peek = inspected.peek
  const refund = inspected.refund
  const reset = inspected.reset

  const operations = operationCapabilities(inspected.driverName, {
    peek: v.is(v.function(), peek),
    refund: v.is(v.function(), refund),
    reset: v.is(v.function(), reset),
  })
  const unavailable = (cause: unknown, operation: string): Result<never, RateLimitOperationErrorCode> => [
    rateLimitUnavailable({ limit: policy.limit, windowMs: policy.windowMs }, `The "${inspected.driverName}" Rate Limit driver failed to ${operation}.`, driverFailedFix, cause),
    undefined,
  ]

  const refundFor = (input: RateLimitDriverInput, token: string | undefined): RateLimitDecision["refund"] => {
    let spent = false
    return async () => {
      if (!v.is(v.function(), refund)) return [rateLimitUnsupported(operations, "refund"), undefined]
      if (token === undefined) return [rateLimitUnsupported(operations, "refund", "Only a request that the Rate Limiter allowed and counted can be given back."), undefined]
      if (spent) return [rateLimitUnsupported(operations, "refund", "This request was already given back."), undefined]
      spent = true
      const outcome: unknown = await refund.call(driver, { ...input, token })
      const parsed = v.safeParse(driverVoidOutcomeSchema, outcome)
      if (!parsed.success) throw rateLimitErrorDiagnostics.RATE_LIMIT_REFUND_RESULT_INVALID()
      const [error] = parsed.output
      return error ? unavailable(error.cause ?? error, "give back the request") : [undefined, undefined]
    }
  }

  return {
    capabilities: { ...capabilities, ...operations },
    async consume(input) {
      if (!input || !v.is(v.string(), input.key) || input.key.length === 0) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0030({ message: "[vitehub] Rate Limiter consume() requires a non-empty key." })
      }
      const consumedInput = driverInput(input)
      const outcome = await consume.call(driver, { ...consumedInput })
      if (!v.is(driverOutcomeSchema, outcome)) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0044({ message: "[vitehub] Rate Limit driver consume() must return [undefined, value] or [error, undefined]." })
      }
      const [error, result] = outcome
      if (error) {
        const cause = error.cause ?? error
        if (policy.failure === "allow") {
          return [undefined, { cause, limit: policy.limit, refund: refundFor(consumedInput, undefined), windowMs: policy.windowMs }]
        }
        return [rateLimitUnavailable({ limit: policy.limit, windowMs: policy.windowMs }, `The "${inspected.driverName}" Rate Limit driver failed to count the request.`, driverFailedFix, cause), undefined]
      }
      const token = result?.allowed === true && typeof result.refundToken === "string" ? result.refundToken : undefined
      return normalizeDriverResult(result, policy.limit, policy.windowMs, refundFor(consumedInput, token))
    },
    async peek(input) {
      assertKey(input, "peek")
      if (!v.is(v.function(), peek)) return [rateLimitUnsupported(operations, "peek"), undefined]
      const outcome: unknown = await peek.call(driver, driverInput(input))
      const parsed = v.safeParse(driverOutcomeSchema, outcome)
      if (!parsed.success) throw rateLimitErrorDiagnostics.RATE_LIMIT_R0043({ message: "[vitehub] Rate Limit driver peek() must return [undefined, value] or [error, undefined]." })
      const [error, result] = parsed.output
      if (error) return unavailable(error.cause ?? error, "read the counter")
      return [undefined, normalizePeekResult(result, policy)]
    },
    policy,
    async reset(input) {
      assertKey(input, "reset")
      if (!v.is(v.function(), reset)) return [rateLimitUnsupported(operations, "reset"), undefined]
      const outcome: unknown = await reset.call(driver, driverInput(input))
      const parsed = v.safeParse(driverVoidOutcomeSchema, outcome)
      if (!parsed.success) throw rateLimitErrorDiagnostics.RATE_LIMIT_R0042({ message: "[vitehub] Rate Limit driver reset() must return [undefined, undefined] or [error, undefined]." })
      const [error] = parsed.output
      return error ? unavailable(error.cause ?? error, "reset the counter") : [undefined, undefined]
    },
  }
}
