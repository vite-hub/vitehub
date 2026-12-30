import type { CapabilityFlags } from "@vite-hub/runtime/capabilities"
import type { RateLimitCapabilities } from "./capabilities.ts"
import type { Duration, Result, ResultError, ViteHubContext } from "@vite-hub/runtime"

type MaybePromise<T> = Promise<T> | T

export type RateLimitEnforcement = "best-effort" | "strict"
export type RateLimitFailurePolicy = "allow" | "deny"
export type RateLimitCounterScope = "global" | "location" | "process"
export type RateLimitRejectedAttemptBehavior = "counted" | "not-counted" | "unknown"

/**
 * How a Rate Limit counts. `fixed-window` counts requests in windows that start at fixed times. `sliding-window` counts
 * the requests of the last `window`, so a burst at the end of one window does not pass again at the start of the next.
 * `token-bucket` refills `limit` tokens over each `window`, one at a time, so a client can burst up to `limit` and then
 * continues at the refill rate.
 */
export type RateLimitAlgorithm = "fixed-window" | "sliding-window" | "token-bucket"

export interface RateLimitPolicy {
  /** How the Rate Limit counts. Defaults to `fixed-window`. A driver that cannot count this way fails when the Rate Limit starts. */
  algorithm?: RateLimitAlgorithm
  enforcement?: RateLimitEnforcement
  failure?: RateLimitFailurePolicy
  limit: number
  /** The length of the window, such as `"10s"`, `"1m"`, or `"1 hour"`. */
  window: Duration
}

export interface CheckRateLimitOptions extends RateLimitPolicy {
  /** How many requests this call uses, a positive integer. Defaults to `1`. A call with a cost above `limit` is always refused. */
  cost?: number
  key?: string
  /**
   * The limit of this key for this call, a positive integer, such as a quota that each tenant sets. Defaults to the
   * static `limit`. Calls with another limit share the counter of the key. A driver whose provider config holds
   * the limit, such as the Cloudflare Rate Limiting binding, throws `RATE_LIMIT_KEY_LIMIT_UNSUPPORTED`.
   */
  keyLimit?: number
}

export interface RequireRateLimitOptions extends CheckRateLimitOptions {
  /** `data.code` of the `429` error, such as a translation key that the client reads. */
  code?: string
  /** Message of the `429` error, which the client can show. Defaults to `"Rate limit exceeded."`. */
  message?: string
}

/** A Web `Request`. The guard reads only its headers. */
export type RateLimitRequest = Pick<Request, "headers">

/**
 * The request that a guard limits: a request event with Standard Context properties, such as an H3 2 event in a
 * ViteHub app, or a Web `Request`. From an event, the guard reads the client address, the request headers, and
 * the Cloudflare bindings from `event["~standard"]`. A `Request` has no client address, so pass `key`. On Cloudflare,
 * the guard reads `cf-connecting-ip` from its headers and the bindings of the request that runs.
 */
export type RateLimitRequestEvent = RateLimitRequest | ViteHubContext

export interface ResolvedRateLimitPolicy {
  readonly algorithm: RateLimitAlgorithm
  readonly enforcement: RateLimitEnforcement
  readonly failure: RateLimitFailurePolicy
  readonly limit: number
  readonly window: Duration
  readonly windowMs: number
}

export interface RateLimitConsumeInput {
  /** How many requests this call uses, a positive integer. Defaults to `1`. */
  cost?: number
  key: string
  /**
   * The limit of this key for this call, a positive integer, such as a quota that each tenant sets. Defaults to the
   * `limit` of the policy. Calls with another limit share the counter of the key. A driver whose provider config holds
   * the limit, such as the Cloudflare Rate Limiting binding, throws `RATE_LIMIT_KEY_LIMIT_UNSUPPORTED`.
   */
  limit?: number
}

export interface RateLimitDriverInput {
  algorithm: RateLimitAlgorithm
  /** How many requests the call uses. A driver counts it as one request of this size, and does nothing when it would pass `limit`. */
  cost: number
  key: string
  limit: number
  name?: string
  windowMs: number
}

export interface RateLimitDriverResult {
  allowed: boolean
  /**
   * Names the counter that counted this request, such as the KV key of its window. Set it on an allowed result when
   * the driver can give back the request. The Rate Limiter passes it to `refund()` and does not read it.
   */
  refundToken?: string
  remaining?: number
  /** Positive Unix timestamp in milliseconds, at most `8.64e15`. */
  resetAt?: number
  retryAfter?: number
  used?: number
}

/** `[undefined, result]` after the driver consumed the counter, or `[error, undefined]` for an outage. */
export type RateLimitDriverOutcome = Result<RateLimitDriverResult>

/** The code of the error that `checkRateLimit()` and `limiter.consume()` return. */
export type RateLimitErrorCode = "RATE_LIMIT_LIMITED" | "RATE_LIMIT_UNAVAILABLE"

/** The code of the error that `peek()`, `reset()`, and `refund()` return. */
export type RateLimitOperationErrorCode = "RATE_LIMIT_OPERATION_UNSUPPORTED" | "RATE_LIMIT_UNAVAILABLE"

/** The counts of a decision. `remaining`, `resetAt`, `retryAfter`, and `used` are absent when the driver cannot tell them. */
export interface RateLimitCounts {
  limit: number
  remaining?: number
  /** End of the window. */
  resetAt?: Date
  /** Seconds until the next request can pass. */
  retryAfter?: number
  used?: number
  windowMs: number
}

/** The data of a `RATE_LIMIT_LIMITED` error: the counts of the refused request. */
export type RateLimitLimitedData = RateLimitCounts

/** The data of a `RATE_LIMIT_UNAVAILABLE` error. `error.cause` keeps the driver error. */
export interface RateLimitUnavailableData {
  limit: number
  windowMs: number
}

export type RateLimitLimitedError = ResultError<"RATE_LIMIT_LIMITED", RateLimitLimitedData>
export type RateLimitUnavailableError = ResultError<"RATE_LIMIT_UNAVAILABLE", RateLimitUnavailableData>
export type RateLimitError = RateLimitLimitedError | RateLimitUnavailableError

/** An allowed request. */
export interface RateLimitDecision extends RateLimitCounts {
  /**
   * The driver error when the counter failed and the policy has `failure: "allow"`. The request passed without a count.
   */
  cause?: unknown
  /** Gives the request back, for example when its work failed. */
  refund: () => Promise<Result<void, RateLimitOperationErrorCode>>
}

/**
 * `[undefined, decision]` when the request is allowed. `[error, undefined]` when it is not: `RATE_LIMIT_LIMITED` with
 * the counts in `error.data`, or `RATE_LIMIT_UNAVAILABLE` when the check cannot run.
 */
export type RateLimitResult =
  | [error: RateLimitError, decision: undefined]
  | [error: undefined, decision: RateLimitDecision]

export interface RateLimitDriverCapabilities {
  /** The algorithms that the driver counts with. Defaults to `["fixed-window"]`. */
  readonly algorithms?: readonly RateLimitAlgorithm[]
  readonly enforcement: RateLimitEnforcement
  /** Whether a call can set its own `limit`. Defaults to `true`. Set it to `false` when the provider config holds the limit. */
  readonly keyLimit?: boolean
  readonly rejectedAttempts: RateLimitRejectedAttemptBehavior
  readonly scope: RateLimitCounterScope
  readonly windows?: readonly number[]
}

/** Counter state that a driver reads without consuming a token. */
export interface RateLimitDriverPeekResult {
  /** Available slots when rejected attempts contribute to `used` but do not hold a slot. */
  remaining?: number
  /** Positive window-end timestamp in milliseconds, at most `8.64e15`. Omit it when no counter is active. */
  resetAt?: number
  /** Tokens consumed in the current window. `0` when the key has no active counter. */
  used: number
}

/** `[undefined, result]` with the counter state, or `[error, undefined]` for an outage. */
export type RateLimitDriverPeekOutcome = Result<RateLimitDriverPeekResult>

/** `[undefined, undefined]` after the driver deleted the counter, or `[error, undefined]` for an outage. */
export type RateLimitDriverResetOutcome = Result<void>

/** `[undefined, undefined]` after the driver gave back one request, or `[error, undefined]` for an outage. */
export type RateLimitDriverRefundOutcome = Result<void>

export interface RateLimitDriverRefundInput extends RateLimitDriverInput {
  /** The `refundToken` of the allowed `consume()` result. */
  token: string
}

export interface RateLimitDriver {
  capabilities: RateLimitDriverCapabilities
  /**
   * What the driver can do, from `defineDriverCapabilities()`. The Rate Limiter reads the reason of an algorithm that
   * the driver does not count with, and shows it in the `RATE_LIMIT_ALGORITHM_UNSUPPORTED` error. Optional for a custom driver.
   */
  flags?: CapabilityFlags
  consume: (input: RateLimitDriverInput) => MaybePromise<RateLimitDriverOutcome>
  name: string
  /**
   * Reads the counter of a key without consuming a token. Omit it when the provider cannot read a counter. The
   * Rate Limiter then returns `RATE_LIMIT_OPERATION_UNSUPPORTED`.
   */
  peek?: (input: RateLimitDriverInput) => MaybePromise<RateLimitDriverPeekOutcome>
  /**
   * Gives back one request to the counter that `token` names. It does nothing when that counter ended or was reset.
   * Omit it when the provider cannot give back a request. The Rate Limiter then returns `RATE_LIMIT_OPERATION_UNSUPPORTED`.
   */
  refund?: (input: RateLimitDriverRefundInput) => MaybePromise<RateLimitDriverRefundOutcome>
  /** Deletes the counter of a key. Omit it when the provider cannot reset a counter. The Rate Limiter then returns `RATE_LIMIT_OPERATION_UNSUPPORTED`. */
  reset?: (input: RateLimitDriverInput) => MaybePromise<RateLimitDriverResetOutcome>
}

/** Counter state of one key. `peek()` does not consume a token. */
export interface RateLimitCounter {
  limit: number
  remaining: number
  resetAt?: Date
  used: number
  windowMs: number
}

/** What a Rate Limiter can do. `peek`, `reset`, and `refund` are `false` when the driver cannot run them. */
export interface RateLimiterCapabilities extends RateLimitDriverCapabilities {
  readonly algorithms: readonly RateLimitAlgorithm[]
  /** Whether the driver guarantees that a call with a cost never passes the limit. */
  readonly exactCost: boolean
  /** Whether `consume({ limit })` can set the limit of a call. */
  readonly keyLimit: boolean
  readonly peek: boolean
  readonly refund: boolean
  readonly reset: boolean
}

export interface RateLimiter {
  readonly capabilities: RateLimiterCapabilities
  consume: (input: RateLimitConsumeInput) => Promise<RateLimitResult>
  /** Reads the counter of a key without consuming a token. */
  peek: (input: RateLimitConsumeInput) => Promise<Result<RateLimitCounter, RateLimitOperationErrorCode>>
  policy: ResolvedRateLimitPolicy
  /** Deletes the counter of a key, so the next request starts a new window. */
  reset: (input: RateLimitConsumeInput) => Promise<Result<void, RateLimitOperationErrorCode>>
}

export interface RateLimitCheckOptions {
  /** How many requests this call uses, a positive integer. Defaults to `1`. A call with a cost above `limit` is always refused. */
  cost?: number
  /**
   * The limit of this key for this call, a positive integer, such as a quota that each tenant sets. Defaults to the
   * `limit` of the policy. Calls with another limit share the counter of the key. A driver whose provider config holds
   * the limit, such as the Cloudflare Rate Limiting binding, throws `RATE_LIMIT_KEY_LIMIT_UNSUPPORTED`.
   */
  limit?: number
}

/**
 * The handle that `useRateLimit()` returns. `check()` consumes from the Rate Limit, `peek()` reads a counter without
 * consuming a token, and `reset()` deletes it. Every call takes the key of the client.
 */
export interface RateLimitHandle {
  /** What the driver of this Rate Limit can do. It never throws. A driver that is not known yet reports every flag as `false` with a reason. */
  readonly capabilities: RateLimitCapabilities
  /** The stable ID of the Rate Limit. */
  readonly name: string
  check: (key: string, options?: RateLimitCheckOptions) => Promise<RateLimitResult>
  peek: (key: string) => Promise<Result<RateLimitCounter, RateLimitOperationErrorCode>>
  reset: (key: string) => Promise<Result<void, RateLimitOperationErrorCode>>
}

export interface RateLimitDeclaration {
  /** The guard call that declares the Rate Limit. */
  guard: "checkRateLimit" | "requireRateLimit" | "useRateLimit"
  name: string
  policy: RateLimitPolicy
  source: {
    column: number
    file: string
    line: number
  }
}

export interface CreateRateLimiterOptions extends RateLimitPolicy {
  driver: RateLimitDriver
  name?: string
}

/**
 * `durable-object` counts in one Cloudflare Durable Object for each Rate Limit name and key, exact and shared by every
 * Worker isolate. It is the default on Cloudflare. `cloudflare-binding` counts 10s and 1m windows in the Workers Rate
 * Limiting binding, which checks local cached counts for each location, and other windows in the Durable Object. `kv` counts in the default KV store, shared
 * by every server process when KV uses `redis`, `database`, or `upstash`. With another KV driver, it counts in process
 * memory and prints a warning at boot.
 */
export type RateLimitDriverName = "auto" | "cloudflare-binding" | "durable-object" | "kv" | "memory"

export interface RateLimitOptions {
  /** The driver of the counters. Defaults to `auto`. */
  driver?: RateLimitDriverName
  namespace?: string
  projectRoot?: string
  scanDirs?: string[]
}

export interface RateLimitRuntimeConfig {
  driver: Exclude<RateLimitDriverName, "auto">
  /** Rate Limit IDs that use the Durable Object with the `cloudflare-binding` driver. */
  durableObjectPolicies?: readonly string[]
  /** The policy of each Rate Limit ID that the build found. `useRateLimit(name)` reads its policy here. */
  policies?: Readonly<Record<string, RateLimitPolicy>>
  /** The prefix of KV counter keys and Durable Object names. The build sets it from `rateLimit.namespace` on the Cloudflare host only. */
  namespace?: string
  /**
   * With the `kv` driver: count in the memory of this process, with a warning, when the KV store cannot share counts.
   * Without it, such a store fails with `RATE_LIMIT_KV_RUNTIME_STORE_UNSUPPORTED`. ViteHub sets it in `vite dev` and when it selects `kv` itself.
   */
  memoryFallback?: boolean
}
