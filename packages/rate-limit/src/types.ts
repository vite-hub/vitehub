import type { Duration, Result, ViteHubContext } from "@vite-hub/runtime"

type MaybePromise<T> = Promise<T> | T

export type RateLimitEnforcement = "best-effort" | "strict"
export type RateLimitFailurePolicy = "allow" | "deny"
export type RateLimitCounterScope = "global" | "location" | "process"
export type RateLimitRejectedAttemptBehavior = "counted" | "not-counted" | "unknown"

export interface RateLimitPolicy {
  enforcement?: RateLimitEnforcement
  failure?: RateLimitFailurePolicy
  limit: number
  /** The length of the window, such as `"10s"`, `"1m"`, or `"1 hour"`. */
  window: Duration
}

export interface CheckRateLimitOptions extends RateLimitPolicy {
  key?: string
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
  readonly enforcement: RateLimitEnforcement
  readonly failure: RateLimitFailurePolicy
  readonly limit: number
  readonly window: Duration
  readonly windowMs: number
}

export interface RateLimitConsumeInput {
  key: string
}

export interface RateLimitDriverInput extends RateLimitConsumeInput {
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

interface RateLimitDecisionBase extends Omit<RateLimitDriverResult, "refundToken"> {
  limit: number
  refund: () => Promise<RateLimitRefundResult>
  windowMs: number
}

interface RateLimitAllowedDecision extends RateLimitDecisionBase {
  allowed: true
  cause?: never
  reason?: never
}

interface RateLimitLimitedDecision extends RateLimitDecisionBase {
  allowed: false
  cause?: never
  reason: "limited"
}

interface RateLimitUnavailableDecision extends RateLimitDecisionBase {
  cause: unknown
  reason: "unavailable"
}

export type RateLimitDecision = RateLimitAllowedDecision | RateLimitLimitedDecision | RateLimitUnavailableDecision

/**
 * The errors that `checkRateLimit()` returns. `RATE_LIMIT_R0013`: the request has no client address and the call has
 * no `key`. `RATE_LIMIT_R0009`: the Cloudflare binding that counts the policy, the `VITEHUB_RATE_LIMIT` Durable Object
 * or a Rate Limiting binding, is not on the request.
 */
export type CheckRateLimitErrorCode = "RATE_LIMIT_R0009" | "RATE_LIMIT_R0013"

export interface RateLimitDriverCapabilities {
  readonly enforcement: RateLimitEnforcement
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
  consume: (input: RateLimitDriverInput) => MaybePromise<RateLimitDriverOutcome>
  name: string
  /**
   * Reads the counter of a key without consuming a token. Omit it when the provider cannot read a counter. The
   * Rate Limiter then reports `unsupported`.
   */
  peek?: (input: RateLimitDriverInput) => MaybePromise<RateLimitDriverPeekOutcome>
  /**
   * Gives back one request to the counter that `token` names. It does nothing when that counter ended or was reset.
   * Omit it when the provider cannot give back a request. The Rate Limiter then reports `unsupported`.
   */
  refund?: (input: RateLimitDriverRefundInput) => MaybePromise<RateLimitDriverRefundOutcome>
  /** Deletes the counter of a key. Omit it when the provider cannot reset a counter. */
  reset?: (input: RateLimitDriverInput) => MaybePromise<RateLimitDriverResetOutcome>
}

interface RateLimitPeekBase {
  limit: number
  windowMs: number
}

/** Counter state of one key. `peek()` does not consume a token. */
export type RateLimitPeekResult =
  | (RateLimitPeekBase & { remaining: number, resetAt?: number, status: "known", used: number })
  | (RateLimitPeekBase & { reason: string, status: "unsupported" })
  | (RateLimitPeekBase & { cause: unknown, status: "unavailable" })

export type RateLimitResetResult =
  | { status: "reset" }
  | { reason: string, status: "unsupported" }
  | { cause: unknown, status: "unavailable" }

export type RateLimitRefundResult =
  | { status: "refunded" }
  | { reason: string, status: "unsupported" }
  | { cause: unknown, status: "unavailable" }

export interface RateLimiter {
  readonly capabilities: RateLimitDriverCapabilities
  consume: (input: RateLimitConsumeInput) => Promise<RateLimitDecision>
  /** Reads the counter of a key without consuming a token. */
  peek: (input: RateLimitConsumeInput) => Promise<RateLimitPeekResult>
  policy: ResolvedRateLimitPolicy
  /** Deletes the counter of a key, so the next request starts a new window. */
  reset: (input: RateLimitConsumeInput) => Promise<RateLimitResetResult>
}

export interface RateLimitDeclaration {
  /** The guard call that declares the Rate Limit. */
  guard: "checkRateLimit" | "requireRateLimit"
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
  /** The prefix of KV counter keys and Durable Object names. The build sets it from `rateLimit.namespace` on the Cloudflare host only. */
  namespace?: string
  /**
   * With the `kv` driver: count in the memory of this process, with a warning, when the KV store cannot share counts.
   * Without it, such a store fails with `RATE_LIMIT_KV_RUNTIME_STORE_UNSUPPORTED`. ViteHub sets it in `vite dev` and when it selects `kv` itself.
   */
  memoryFallback?: boolean
}
