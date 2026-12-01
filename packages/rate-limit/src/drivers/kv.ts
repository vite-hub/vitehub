import { toResultError } from "@vite-hub/runtime"

import type { Result } from "@vite-hub/runtime"
import type { RateLimitDriver, RateLimitDriverInput } from "../types.ts"
import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"

type KVOperationResult<T> = Result<T>

/**
 * The KV operations that the driver uses. `kv` and `kv.store(name)` from `@vite-hub/kv` match it. `increment` must be
 * atomic and set the TTL with the first increment, as the `redis`, `database`, and `upstash` drivers do.
 */
export interface RateLimitKVStorage {
  delete?: (key: string) => Promise<KVOperationResult<void>>
  get: (key: string) => Promise<KVOperationResult<unknown>>
  increment: (key: string, ttl: number) => Promise<KVOperationResult<number>>
}

export interface KVRateLimitDriverOptions {
  namespace?: string
  now?: () => number
  storage: RateLimitKVStorage
}

export interface KVRateLimitDriver extends RateLimitDriver {
  peek: NonNullable<RateLimitDriver["peek"]>
  refund: NonNullable<RateLimitDriver["refund"]>
  reset: NonNullable<RateLimitDriver["reset"]>
}

function isStorage(value: unknown): value is RateLimitKVStorage {
  if (!value || typeof value !== "object") return false
  return typeof Reflect.get(value, "increment") === "function"
    && typeof Reflect.get(value, "get") === "function"
}

async function withKVDeadline<T>(operation: Promise<KVOperationResult<T>>): Promise<KVOperationResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<KVOperationResult<T>>((resolve) => {
    timer = setTimeout(() => resolve([toResultError(rateLimitErrorDiagnostics.RATE_LIMIT_KV_TIMEOUT()), undefined]), 1_000)
  })
  try {
    return await Promise.race([operation, deadline])
  }
  finally {
    clearTimeout(timer)
  }
}

interface FixedWindow {
  key: string
  resetAt: number
}

function keySegment(value: string): string {
  return encodeURIComponent(value).replaceAll(".", "%2E")
}

function fixedWindow(input: RateLimitDriverInput, timestamp: number, prefix: string): FixedWindow {
  const start = Math.floor(timestamp / input.windowMs) * input.windowMs
  const resetAt = start + input.windowMs
  if (!Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0045({ message: "[vitehub] KV Rate Limit fixed-window end must be a positive timestamp at most 8640000000000000 milliseconds." })
  }
  const key = `${prefix}:${keySegment(input.name ?? "default")}:${input.windowMs}:${keySegment(input.key)}:${start}`
  return { key, resetAt }
}

function storedCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0
}

/**
 * Counts fixed windows in a KV store with one atomic `increment` for each request. Every server process that uses the
 * same store shares the counters. Rejected requests also increment the counter. KV has no atomic decrement, so
 * `refund()` increments a `:refunds` counter and a rejected request increments a `:rejected` counter. `consume()` reads
 * both before its own increment and admits a request only when `count - refunds - rejected` stays within the limit, so a
 * rejection does not hold a slot. Credits that land later belong to later requests and must not admit this one.
 */
export function kvRateLimitDriver(options: KVRateLimitDriverOptions): KVRateLimitDriver {
  if (!isStorage(options?.storage)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0046({ message: "[vitehub] kvRateLimitDriver() requires a KV store with increment() and get()." })
  }
  const storage = options.storage
  const now = options.now ?? Date.now
  const prefix = options.namespace ? `rate-limit-deployment:${keySegment(options.namespace)}` : "rate-limit"

  async function counterKeyAndCredits(window: FixedWindow): Promise<KVOperationResult<{ key: string, refunds: number, rejected: number }>> {
    const [error, key] = await counterKey(window)
    if (error) return [error, undefined]
    const [[refundsError, refunds], [rejectedError, rejected]] = await Promise.all([
      withKVDeadline(storage.get(`${key}:refunds`)),
      withKVDeadline(storage.get(`${key}:rejected`)),
    ])
    const readError = refundsError ?? rejectedError
    if (readError) return [readError, undefined]
    return [undefined, { key, refunds: storedCount(refunds), rejected: storedCount(rejected) }]
  }

  async function counterKey(window: FixedWindow): Promise<KVOperationResult<string>> {
    const [error, value] = await withKVDeadline(storage.get(`${window.key}:generation`))
    if (error) return [error, undefined]
    const generation = storedCount(value)
    return [undefined, generation === 0 ? window.key : `${window.key}:g:${generation}`]
  }

  async function readCounts(key: string): Promise<KVOperationResult<{ count: number, refunds: number, rejected: number }>> {
    const [[countError, count], [refundsError, refunds], [rejectedError, rejected]] = await Promise.all([
      withKVDeadline(storage.get(key)),
      withKVDeadline(storage.get(`${key}:refunds`)),
      withKVDeadline(storage.get(`${key}:rejected`)),
    ])
    const error = countError ?? refundsError ?? rejectedError
    if (error) return [error, undefined]
    return [undefined, { count: storedCount(count), refunds: storedCount(refunds), rejected: storedCount(rejected) }]
  }

  return {
    capabilities: {
      enforcement: "strict",
      rejectedAttempts: "counted",
      scope: "global",
    },
    async consume(input) {
      const timestamp = now()
      const window = fixedWindow(input, timestamp, prefix)
      const [keyError, counter] = await counterKeyAndCredits(window)
      if (keyError) return [keyError, undefined]
      const [error, count] = await withKVDeadline(storage.increment(counter.key, input.windowMs / 1_000))
      if (error) return [error, undefined]
      const used = Math.max(0, count - counter.refunds)
      const admitted = Math.max(0, used - counter.rejected)
      if (admitted > input.limit) {
        await withKVDeadline(storage.increment(`${counter.key}:rejected`, input.windowMs / 1_000))
        return [undefined, {
          allowed: false,
          remaining: 0,
          resetAt: window.resetAt,
          retryAfter: Math.max(1, Math.ceil((window.resetAt - timestamp) / 1_000)),
          used,
        }]
      }
      return [undefined, { allowed: true, remaining: input.limit - admitted, resetAt: window.resetAt, used }]
    },
    name: "kv",
    async peek(input) {
      const window = fixedWindow(input, now(), prefix)
      const [keyError, key] = await counterKey(window)
      if (keyError) return [keyError, undefined]
      const [error, counts] = await readCounts(key)
      if (error) return [error, undefined]
      const used = Math.max(0, counts.count - counts.refunds)
      return [undefined, { resetAt: counts.count ? window.resetAt : undefined, used }]
    },
    async refund(input) {
      const window = fixedWindow(input, now(), prefix)
      const [keyError, key] = await counterKey(window)
      if (keyError) return [keyError, undefined]
      const [error, counts] = await readCounts(key)
      if (error) return [error, undefined]
      if (counts.count - counts.refunds - counts.rejected <= 0) return [undefined, undefined]
      const [refundError] = await withKVDeadline(storage.increment(`${key}:refunds`, input.windowMs / 1_000))
      return refundError ? [refundError, undefined] : [undefined, undefined]
    },
    async reset(input) {
      const window = fixedWindow(input, now(), prefix)
      const [error] = await withKVDeadline(storage.increment(`${window.key}:generation`, input.windowMs / 1_000))
      return error ? [error, undefined] : [undefined, undefined]
    },
  }
}
