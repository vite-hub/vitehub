import { toResultError } from "@vite-hub/runtime"
import { defineDriverCapabilities, unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { Diagnostic } from "nostics"

import type { ResultError } from "@vite-hub/runtime"
import type { RateLimitLimitedData, RateLimitLimitedError, RateLimitUnavailableData, RateLimitUnavailableError } from "./types.ts"

const docs = "https://vitehub.dev/docs/rate-limit/limits-and-errors"

function withStatus<T extends ResultError>(error: T, status: number): T {
  Object.defineProperty(error, "status", { configurable: true, enumerable: false, value: status })
  return error
}

export function rateLimitLimited(data: RateLimitLimitedData): RateLimitLimitedError {
  return withStatus(toResultError(new Diagnostic<RateLimitLimitedData, "RATE_LIMIT_LIMITED">({
    code: "RATE_LIMIT_LIMITED",
    data,
    docs,
    fix: data.retryAfter === undefined
      ? "Refuse the request, or answer with a cheaper fallback. `error.data` has the counts that the driver knows."
      : `Refuse the request, or answer with a cheaper fallback. The next request can pass in ${data.retryAfter} seconds.`,
    why: `The request used all ${data.limit} requests of the window.`,
  })), 429)
}

export function rateLimitUnavailable(data: RateLimitUnavailableData, why: string, fix: string, cause?: unknown): RateLimitUnavailableError {
  return withStatus(toResultError(new Diagnostic<RateLimitUnavailableData, "RATE_LIMIT_UNAVAILABLE">({
    cause,
    code: "RATE_LIMIT_UNAVAILABLE",
    data,
    docs,
    fix,
    why,
  })), 503)
}

export const driverFailedFix = "Read `error.cause` for the driver error. Check that the store of the Rate Limit is reachable, or set `failure: \"allow\"` to let requests pass during an outage."

export type RateLimitOperation = "peek" | "refund" | "reset"

export function operationCapabilities(driver: string, flags: Record<RateLimitOperation, boolean>): Readonly<Record<RateLimitOperation, boolean>> {
  return defineDriverCapabilities(driver, { peek: flags.peek, refund: flags.refund, reset: flags.reset }, {
    peek: `The "${driver}" Rate Limit driver cannot read a counter without consuming a token.`,
    refund: `The "${driver}" Rate Limit driver cannot give back a request.`,
    reset: `The "${driver}" Rate Limit driver cannot reset a counter.`,
  })
}

export function rateLimitUnsupported(capabilities: Readonly<Record<RateLimitOperation, boolean>>, operation: RateLimitOperation, reason?: string): ResultError<"RATE_LIMIT_OPERATION_UNSUPPORTED"> {
  return unsupportedOperation("RATE_LIMIT", capabilities, operation, reason)
}
