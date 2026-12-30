import { toResultError } from "@vite-hub/runtime"

import type { Duration, Result } from "@vite-hub/runtime"
import type { RateLimitDriver, RateLimitDriverInput, RateLimitDriverPeekResult } from "../types.ts"
import { kvRateLimitCapabilities } from "../capabilities.ts"
import { assertWindowTimestamp, rateLimitAlgorithmsOf, retryAfterSeconds } from "../internal/algorithms.ts"
import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"

/**
 * The KV operations that the driver uses. `kv` and `kv.store(name)` from `@vite-hub/kv` match it. `increment` must be
 * atomic, add `by`, and set the TTL with the first increment, as the `redis`, `database`, and `upstash` drivers do.
 */
export interface RateLimitKVStorage {
  delete?: (key: string) => Promise<Result<void>>
  get: (key: string) => Promise<Result<unknown>>
  getMany?: (keys: readonly string[]) => Promise<Result<readonly unknown[]>>
  increment: (key: string, options: { by?: number, ttl: Duration }) => Promise<Result<number>>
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

async function withKVDeadline<T>(operation: Promise<Result<T>>): Promise<Result<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<Result<T>>((resolve) => {
    timer = setTimeout(() => resolve([toResultError(rateLimitErrorDiagnostics.RATE_LIMIT_KV_TIMEOUT()), undefined]), 1_000)
  })
  try {
    return await Promise.race([operation, deadline])
  }
  finally {
    clearTimeout(timer)
  }
}

interface CounterWindow {
  key: string
  resetAt: number
  start: number
}

function keySegment(value: string): string {
  return encodeURIComponent(value).replaceAll(".", "%2E")
}

function counterWindow(input: RateLimitDriverInput, timestamp: number, prefix: string, offset = 0): CounterWindow {
  const start = Math.floor(timestamp / input.windowMs) * input.windowMs - offset * input.windowMs
  const resetAt = assertWindowTimestamp(start + input.windowMs, "KV")
  const kind = input.algorithm === "sliding-window" ? ":sliding" : ""
  const key = `${prefix}:${keySegment(input.name ?? "default")}:${input.windowMs}:${keySegment(input.key)}${kind}:${start}`
  return { key, resetAt, start }
}

function counterTtl(input: RateLimitDriverInput): Duration {
  return `${input.algorithm === "sliding-window" ? input.windowMs * 2 : input.windowMs}ms`
}

function storedCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0
}

interface Counter {
  count: number
  key: string
  refunds: number
  rejected: number
}

type CounterField = keyof Omit<Counter, "key">

const consumeCounterFields: readonly CounterField[] = ["refunds", "rejected"]
const allCounterFields: readonly CounterField[] = ["count", "refunds", "rejected"]

function fieldKey(base: string, field: CounterField): string {
  return field === "count" ? base : `${base}:${field}`
}

function counterFor(window: CounterWindow, generation: number): Counter {
  return {
    count: 0,
    key: generation === 0 ? window.key : `${window.key}:g:${generation}`,
    refunds: 0,
    rejected: 0,
  }
}

function applyFields(counter: Counter, fields: readonly CounterField[], values: readonly unknown[], offset: number): void {
  for (const [index, field] of fields.entries()) {
    counter[field] = storedCount(values[offset + index])
  }
}

/**
 * Counts in a KV store with one atomic `increment` for each request. Every server process that uses the same store
 * shares the counters. The `fixed-window` algorithm counts windows that start at fixed times. The `sliding-window`
 * algorithm counts the current window plus the share of the previous window that still overlaps the last `window`,
 * so the count is an estimate, as in Upstash Ratelimit. A token bucket needs an atomic read and write of one value,
 * which KV does not have, so this driver does not count it.
 *
 * Rejected requests also increment the counter. KV has no atomic decrement, so `refund()` increments a `:refunds`
 * counter and a rejected request increments a `:rejected` counter. `consume()` reads both before its own increment and
 * admits a request only when `count - refunds - rejected` stays within the limit, so a rejection does not hold a slot.
 * Credits that land later belong to later requests and must not admit this one. The refund token is the key of the
 * counter that allowed the request, so a refund after a reset or the end of the window credits a counter that no
 * request reads. `cost` is the `by` of the increment.
 */
export function kvRateLimitDriver(options: KVRateLimitDriverOptions): KVRateLimitDriver {
  if (!isStorage(options?.storage)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0046({ message: "[vitehub] kvRateLimitDriver() requires a KV store with increment() and get()." })
  }
  const storage = options.storage
  const now = options.now ?? Date.now
  const prefix = options.namespace ? `rate-limit-deployment:${keySegment(options.namespace)}` : "rate-limit"

  async function readMany(keys: readonly string[]): Promise<Result<readonly unknown[]>> {
    if (typeof storage.getMany === "function") {
      return await withKVDeadline(storage.getMany(keys))
    }
    const results = await Promise.all(keys.map(key => withKVDeadline(storage.get(key))))
    const values: unknown[] = []
    for (const [error, value] of results) {
      if (error) return [error, undefined]
      values.push(value)
    }
    return [undefined, values]
  }

  function admitted(counter: Counter): number {
    return Math.max(0, counter.count - counter.refunds - counter.rejected)
  }

  function previousShare(previous: Counter | undefined, input: RateLimitDriverInput, window: CounterWindow, timestamp: number): number {
    if (!previous) return 0
    return Math.round(admitted(previous) * (input.windowMs - (timestamp - window.start)) / input.windowMs)
  }

  async function readWindowCounters(
    input: RateLimitDriverInput,
    timestamp: number,
    fields: readonly CounterField[],
  ): Promise<Result<{ counter: Counter, previous: Counter | undefined, window: CounterWindow }>> {
    const window = counterWindow(input, timestamp, prefix)
    const previousWindow = input.algorithm === "sliding-window" ? counterWindow(input, timestamp, prefix, 1) : undefined
    const optimisticKeys = [
      `${window.key}:generation`,
      ...fields.map(field => fieldKey(window.key, field)),
      ...(previousWindow
        ? [`${previousWindow.key}:generation`, ...allCounterFields.map(field => fieldKey(previousWindow.key, field))]
        : []),
    ]

    const [firstError, firstValues] = await readMany(optimisticKeys)
    if (firstError) return [firstError, undefined]

    const generation = storedCount(firstValues[0])
    const counter = counterFor(window, generation)
    const retryKeys: string[] = []
    if (generation === 0) {
      applyFields(counter, fields, firstValues, 1)
    }
    else {
      for (const field of fields) retryKeys.push(fieldKey(counter.key, field))
    }

    let previous: Counter | undefined
    let previousRetryOffset: number | undefined
    if (previousWindow) {
      const previousOffset = 1 + fields.length
      const previousGeneration = storedCount(firstValues[previousOffset])
      previous = counterFor(previousWindow, previousGeneration)
      if (previousGeneration === 0) {
        applyFields(previous, allCounterFields, firstValues, previousOffset + 1)
      }
      else {
        previousRetryOffset = retryKeys.length
        for (const field of allCounterFields) retryKeys.push(fieldKey(previous.key, field))
      }
    }

    if (retryKeys.length > 0) {
      const [retryError, retryValues] = await readMany(retryKeys)
      if (retryError) return [retryError, undefined]
      if (generation > 0) {
        applyFields(counter, fields, retryValues, 0)
      }
      if (previous && previousRetryOffset !== undefined) {
        applyFields(previous, allCounterFields, retryValues, previousRetryOffset)
      }
    }

    return [undefined, { counter, previous, window }]
  }

  function slideDelay(carried: number, room: number, windowMs: number, elapsed: number): number {
    if (carried === 0) return 0
    return Math.max(0, windowMs * (1 - (room + 0.5) / carried) - elapsed + 1)
  }

  function waitForSlide(input: RateLimitDriverInput, window: CounterWindow, timestamp: number, previous: Counter | undefined, before: number): number {
    const untilReset = window.resetAt - timestamp
    const room = input.limit - before - input.cost
    if (room >= 0) {
      const wait = slideDelay(previous ? admitted(previous) : 0, room, input.windowMs, timestamp - window.start)
      if (wait <= untilReset) return wait
    }
    return untilReset + slideDelay(before, input.limit - input.cost, input.windowMs, 0)
  }

  return {
    flags: kvRateLimitCapabilities,
    capabilities: {
      algorithms: rateLimitAlgorithmsOf(kvRateLimitCapabilities),
      enforcement: "strict",
      rejectedAttempts: "counted",
      scope: "global",
    },
    async consume(input) {
      const timestamp = now()
      const [readError, loaded] = await readWindowCounters(input, timestamp, consumeCounterFields)
      if (readError) return [readError, undefined]
      const { counter, previous, window } = loaded
      const [error, count] = await withKVDeadline(storage.increment(counter.key, { by: input.cost, ttl: counterTtl(input) }))
      if (error) return [error, undefined]
      const counted = Math.max(0, count - counter.refunds)
      const current = Math.max(0, counted - counter.rejected)
      const share = previousShare(previous, input, window, timestamp)
      const estimate = current + share
      if (estimate > input.limit) {
        await withKVDeadline(storage.increment(`${counter.key}:rejected`, { by: input.cost, ttl: counterTtl(input) }))
        const wait = input.algorithm === "sliding-window" ? waitForSlide(input, window, timestamp, previous, current - input.cost) : window.resetAt - timestamp
        return [undefined, {
          allowed: false,
          remaining: Math.max(0, input.limit - (estimate - input.cost)),
          resetAt: window.resetAt,
          retryAfter: retryAfterSeconds(wait),
          used: counted + share,
        }]
      }
      return [undefined, { allowed: true, refundToken: counter.key, remaining: input.limit - estimate, resetAt: window.resetAt, used: counted + share }]
    },
    name: "kv",
    async peek(input) {
      const timestamp = now()
      const [readError, loaded] = await readWindowCounters(input, timestamp, allCounterFields)
      if (readError) return [readError, undefined]
      const { counter, previous, window } = loaded
      const share = previousShare(previous, input, window, timestamp)
      const result: RateLimitDriverPeekResult = {
        remaining: Math.max(0, input.limit - admitted(counter) - share),
        resetAt: counter.count + share > 0 ? window.resetAt : undefined,
        used: Math.max(0, counter.count - counter.refunds) + share,
      }
      return [undefined, result]
    },
    async refund(input) {
      const [error] = await withKVDeadline(storage.increment(`${input.token}:refunds`, { by: input.cost, ttl: counterTtl(input) }))
      return error ? [error, undefined] : [undefined, undefined]
    },
    async reset(input) {
      const timestamp = now()
      const windows = input.algorithm === "sliding-window" ? [counterWindow(input, timestamp, prefix), counterWindow(input, timestamp, prefix, 1)] : [counterWindow(input, timestamp, prefix)]
      const results = await Promise.all(windows.map(window => withKVDeadline(storage.increment(`${window.key}:generation`, { ttl: counterTtl(input) }))))
      for (const [error] of results) {
        if (error) return [error, undefined]
      }
      return [undefined, undefined]
    },
  }
}
