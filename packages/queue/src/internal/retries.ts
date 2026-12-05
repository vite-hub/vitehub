import { parseDuration } from "@vite-hub/runtime"

import type { QueueRetries } from "../types.ts"

export const defaultQueueRetries = {
  backoff: "exponential",
  delay: "10 seconds",
  limit: 3,
} as const satisfies Required<Omit<QueueRetries, "maxDelay">>

const cloudflareMaxRetryDelayMs = 12 * 60 * 60 * 1000

export interface QueueRetryPolicy {
  /** Milliseconds before the next delivery after `attempts` failed deliveries, from 1. */
  delayMs: (attempts: number) => number
  /** Whole seconds before the next delivery, rounded up without exceeding the cap. */
  delaySeconds: (attempts: number) => number
  /** Retries after the first attempt. A job fails for good after `limit + 1` attempts. */
  limit: number
}

export function queueRetryPolicy(retries: QueueRetries | undefined): QueueRetryPolicy {
  const backoff = retries?.backoff ?? defaultQueueRetries.backoff
  const first = parseDuration(retries?.delay ?? defaultQueueRetries.delay, "retries.delay")
  const max = Math.min(retries?.maxDelay === undefined ? cloudflareMaxRetryDelayMs : parseDuration(retries.maxDelay, "retries.maxDelay"), cloudflareMaxRetryDelayMs)
  const maxSeconds = Math.floor(max / 1000)
  const delayMs = (attempts: number) => Math.min(backoff === "exponential" ? first * 2 ** Math.max(0, attempts - 1) : first, max)
  return {
    delayMs,
    delaySeconds: attempts => Math.min(Math.ceil(delayMs(attempts) / 1000), maxSeconds),
    limit: retries?.limit ?? defaultQueueRetries.limit,
  }
}

/** Returns why `retries` is invalid, or `undefined`. */
export function invalidQueueRetries(retries: unknown): string | undefined {
  if (typeof retries !== "object" || retries === null || Array.isArray(retries)) return "`retries` must be an object such as `{ limit: 5, delay: \"30s\" }`."
  const unknownKey = Object.keys(retries).find(key => key !== "backoff" && key !== "delay" && key !== "limit" && key !== "maxDelay")
  if (unknownKey) return `\`retries\` does not support the "${unknownKey}" option.`
  // SAFETY: `retries` is an object with no other keys, and each value is checked below.
  const { backoff, delay, limit, maxDelay } = retries as QueueRetries
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 0 && limit <= 100)) return "`retries.limit` must be a whole number from 0 to 100."
  if (backoff !== undefined && backoff !== "constant" && backoff !== "exponential") return "`retries.backoff` must be \"constant\" or \"exponential\"."
  if (delay !== undefined) parseDuration(delay, "retries.delay")
  if (maxDelay !== undefined) parseDuration(maxDelay, "retries.maxDelay")
  return undefined
}
