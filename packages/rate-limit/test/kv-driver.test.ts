import { defineErrors, parseDuration } from "@vite-hub/runtime"
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { mockEvent } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

import { checkRateLimit, createRateLimiter, peekRateLimit, resetRateLimit } from "../src/index.ts"
import { kvRateLimitDriver } from "../src/drivers/kv.ts"
import { resolveRateLimitDriver, setRateLimitRuntimeConfig } from "../src/runtime.ts"

import type { Result } from "@vite-hub/runtime"
import type { RateLimitKVStorage } from "../src/drivers/kv.ts"

afterEach(() => {
  setRateLimitRuntimeConfig({ driver: "memory" })
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

interface FakeKV extends RateLimitKVStorage {
  ttls: Map<string, number>
  values: Map<string, number>
}

function fakeKV(): FakeKV {
  const values = new Map<string, number>()
  const ttls = new Map<string, number>()
  return {
    async delete(key) {
      values.delete(key)
      return [undefined, undefined]
    },
    async get(key) {
      return [undefined, values.get(key) ?? null]
    },
    async increment(key, { ttl }) {
      const value = (values.get(key) ?? 0) + 1
      if (value === 1) ttls.set(key, parseDuration(ttl) / 1_000)
      values.set(key, value)
      return [undefined, value]
    },
    ttls,
    values,
  }
}

const windowStart = Date.UTC(2026, 10, 9, 12, 0, 0)

const kvErrors = defineErrors({ codes: { KV_OPERATION_FAILED: { why: "The KV operation failed.", fix: "Check the KV store." } }, docs: "https://vitehub.dev/docs/kv/diagnostics" })

describe("kvRateLimitDriver", () => {
  it("counts a fixed window with one increment for each request, with the window as TTL", async () => {
    const kv = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart + 15_000, storage: kv }), limit: 2, name: "uploads", window: "1m" })

    await expect(limiter.consume({ key: "user" })).resolves.toEqual([undefined, { limit: 2, remaining: 1, resetAt: new Date(windowStart + 60_000), refund: expect.any(Function), used: 1, windowMs: 60_000 }])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 0, used: 2 }])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { remaining: 0, resetAt: new Date(windowStart + 60_000), retryAfter: 45, used: 3 } }, undefined])
    expect(limiter.capabilities).toMatchObject({ enforcement: "strict", rejectedAttempts: "counted", scope: "global" })
    expect([...kv.ttls]).toEqual([[`rate-limit:uploads:60000:user:${windowStart}`, 60], [`rate-limit:uploads:60000:user:${windowStart}:rejected`, 60]])
  })

  it("keeps keys with separators apart", async () => {
    const kv = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 1, name: "a:b", window: "1m" })
    const other = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 1, name: "a", window: "1m" })

    await expect(limiter.consume({ key: "::1" })).resolves.toMatchObject([undefined, {}])
    await expect(other.consume({ key: "b:::1" })).resolves.toMatchObject([undefined, {}])
    expect([...kv.values.keys()]).toEqual([`rate-limit:a%3Ab:60000:%3A%3A1:${windowStart}`, `rate-limit:a:60000:b%3A%3A%3A1:${windowStart}`])
  })

  it("encodes dots, because KV rejects a `.` or `..` key segment", async () => {
    const kv = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 1, name: "api.upload", window: "1m" })
    await limiter.consume({ key: ".." })
    expect([...kv.values.keys()]).toEqual([`rate-limit:api%2Eupload:60000:%2E%2E:${windowStart}`])
  })

  it.each([["deny", false], ["allow", true]] as const)("follows failure: %s when KV fails", async (failure, allowed) => {
    const cause = kvErrors.KV_OPERATION_FAILED()
    const kv: RateLimitKVStorage = { ...fakeKV(), increment: async () => [cause, undefined] }
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ storage: kv }), failure, limit: 1, window: "1m" })

    const [error, decision] = await limiter.consume({ key: "user" })
    if (allowed) expect(decision).toMatchObject({ cause })
    else expect(error).toMatchObject({ cause, code: "RATE_LIMIT_UNAVAILABLE" })
  })

  it.each([["deny", false], ["allow", true]] as const)("follows failure: %s after one second when KV stalls", async (failure, allowed) => {
    vi.useFakeTimers()
    const kv: RateLimitKVStorage = { ...fakeKV(), increment: () => new Promise(() => {}) }
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ storage: kv }), failure, limit: 1, window: "1m" })
    const result = vi.fn()
    void limiter.consume({ key: "user" }).then(result)

    await vi.advanceTimersByTimeAsync(999)
    expect(result).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    const [[[error, decision]]] = result.mock.calls
    if (allowed) expect(decision).toMatchObject({ cause: expect.any(Error) })
    else expect(error).toMatchObject({ cause: expect.any(Error), code: "RATE_LIMIT_UNAVAILABLE" })
    expect(vi.getTimerCount()).toBe(0)
  })

  it("gives back one request with a second counter", async () => {
    const kv = fakeKV()
    const get = vi.spyOn(kv, "get")
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 2, name: "tutor", window: "1d" })
    const key = `rate-limit:tutor:86400000:user:${windowStart - windowStart % 86_400_000}`

    await limiter.consume({ key: "user" })
    const [, decision] = await limiter.consume({ key: "user" })
    expect(get.mock.calls).toEqual([[`${key}:generation`], [`${key}:refunds`], [`${key}:rejected`], [`${key}:generation`], [`${key}:refunds`], [`${key}:rejected`]])
    await expect(decision!.refund()).resolves.toEqual([undefined, undefined])
    expect(get).toHaveBeenCalledTimes(6)
    expect(kv.values.get(`${key}:refunds`)).toBe(1)
    expect(kv.ttls.get(`${key}:refunds`)).toBe(86_400)
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 0, used: 2 }])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { used: 3 } }, undefined])
    await expect(limiter.reset({ key: "user" })).resolves.toEqual([undefined, undefined])
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { used: 0 }])
  })

  it("gives back a request once", async () => {
    const kv = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 1, window: "1m" })

    const [, decision] = await limiter.consume({ key: "user" })
    await expect(decision!.refund()).resolves.toEqual([undefined, undefined])
    await expect(decision!.refund()).resolves.toMatchObject([{ code: "RATE_LIMIT_OPERATION_UNSUPPORTED" }, undefined])
    expect(kv.values.get(`rate-limit:default:60000:user:${windowStart}:refunds`)).toBe(1)
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
  })

  it.each(["peek", "refund", "reset"] as const)("bounds a stalled KV %s operation", async (operation) => {
    vi.useFakeTimers()
    const kv: RateLimitKVStorage = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ storage: kv }), limit: 1, window: "1m" })
    const [, decision] = await limiter.consume({ key: "user" })
    Object.assign(kv, { get: () => new Promise(() => {}), increment: () => new Promise(() => {}) })
    const result = vi.fn()
    void (operation === "refund" ? decision!.refund() : limiter[operation]({ key: "user" })).then(result)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(result).toHaveBeenCalledWith([expect.objectContaining({ cause: expect.any(Error), code: "RATE_LIMIT_UNAVAILABLE" }), undefined])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("clears deadlines after successful operations and preserves thrown errors", async () => {
    vi.useFakeTimers()
    const kv = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ storage: kv }), limit: 1, window: "1m" })
    await limiter.consume({ key: "user" })
    await limiter.peek({ key: "user" })
    await limiter.reset({ key: "user" })
    expect(vi.getTimerCount()).toBe(0)

    const cause = new Error("invalid KV configuration")
    kv.increment = async () => { throw cause }
    await expect(limiter.consume({ key: "user" })).rejects.toBe(cause)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("handles a KV rejection after the deadline", async () => {
    vi.useFakeTimers()
    const cause = new Error("connection timed out")
    const kv: RateLimitKVStorage = { ...fakeKV(), increment: () => new Promise((_, reject) => setTimeout(() => reject(cause), 2_000)) }
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ storage: kv }), limit: 1, window: "1m" })
    const result = vi.fn()
    void limiter.consume({ key: "user" }).then(result)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(result).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ code: "RATE_LIMIT_UNAVAILABLE" }), undefined])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(result).toHaveBeenCalledTimes(1)
  })

  it("requires a KV store with increment and get", () => {
    expect(() => kvRateLimitDriver({ storage: { increment: async () => [undefined, 1] } as never })).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0046" }))
  })

  it("speculatively reads generation and gen-0 fields in one wave and falls back after reset", async () => {
    const values = new Map<string, number>()
    let waves = 0
    let scheduled = false
    let callbacks: Array<() => void> = []
    const flush = <T>(fn: () => T) => new Promise<T>((resolve) => {
      callbacks.push(() => resolve(fn()))
      if (scheduled) return
      scheduled = true
      waves += 1
      queueMicrotask(() => {
        scheduled = false
        const batch = callbacks
        callbacks = []
        for (const cb of batch) cb()
      })
    })
    const storage: RateLimitKVStorage = {
      async get(key) {
        return await flush(() => [undefined, values.get(key) ?? null] as const)
      },
      async increment(key, { by = 1 }) {
        return await flush(() => {
          const next = (values.get(key) ?? 0) + by
          values.set(key, next)
          return [undefined, next] as const
        })
      },
    }
    const driver = kvRateLimitDriver({ now: () => windowStart, storage })
    const input = { algorithm: "fixed-window" as const, cost: 1, key: "user", limit: 3, name: "api", windowMs: 60_000 }

    waves = 0
    await expect(driver.consume(input)).resolves.toMatchObject([undefined, { allowed: true, remaining: 2, used: 1 }])
    expect(waves).toBe(2)

    waves = 0
    await expect(driver.peek(input)).resolves.toMatchObject([undefined, { remaining: 2, used: 1 }])
    expect(waves).toBe(1)

    await driver.reset(input)
    waves = 0
    const [, afterReset] = await driver.consume(input)
    expect(afterReset).toMatchObject({ allowed: true, remaining: 2, used: 1 })
    expect(waves).toBe(3)

    waves = 0
    await expect(driver.peek(input)).resolves.toMatchObject([undefined, { remaining: 2, used: 1 }])
    expect(waves).toBe(2)

    await expect(driver.refund({ ...input, token: afterReset!.refundToken! })).resolves.toEqual([undefined, undefined])
    await expect(driver.peek(input)).resolves.toMatchObject([undefined, { remaining: 3, used: 0 }])
  })

  it("returns the KV error when reading generation fails without incrementing", async () => {
    const cause = kvErrors.KV_OPERATION_FAILED()
    const base = fakeKV()
    const increment = vi.spyOn(base, "increment")
    const storage: RateLimitKVStorage = {
      ...base,
      async get(key) {
        if (key.endsWith(":generation")) return [cause, undefined]
        return await base.get(key)
      },
    }
    const driver = kvRateLimitDriver({ now: () => windowStart, storage })
    const input = { algorithm: "fixed-window" as const, cost: 1, key: "user", limit: 2, name: "api", windowMs: 60_000 }

    await expect(driver.consume(input)).resolves.toEqual([cause, undefined])
    await expect(driver.peek(input)).resolves.toEqual([cause, undefined])
    expect(increment).not.toHaveBeenCalled()
  })

  it("batches optimistic generation-0 reads into one getMany call for fixed and sliding windows", async () => {
    const kv = fakeKV()
    const getMany = vi.fn(async (keys: readonly string[]): Promise<Result<unknown[]>> => [undefined, keys.map(key => kv.values.get(key) ?? null)])
    const get = vi.spyOn(kv, "get")
    const storage: RateLimitKVStorage = { ...kv, getMany }

    const fixed = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage }), limit: 2, name: "uploads", window: "1m" })
    const fixedKey = `rate-limit:uploads:60000:user:${windowStart}`
    await expect(fixed.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])
    expect(get).not.toHaveBeenCalled()
    expect(getMany.mock.calls).toEqual([[[`${fixedKey}:generation`, `${fixedKey}:refunds`, `${fixedKey}:rejected`]]])

    getMany.mockClear()
    await expect(fixed.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])
    expect(getMany.mock.calls).toEqual([[[`${fixedKey}:generation`, fixedKey, `${fixedKey}:refunds`, `${fixedKey}:rejected`]]])

    getMany.mockClear()
    const sliding = createRateLimiter({ algorithm: "sliding-window", driver: kvRateLimitDriver({ now: () => windowStart + 15_000, storage }), limit: 2, name: "uploads", window: "1m" })
    const currKey = `rate-limit:uploads:60000:user:sliding:${windowStart}`
    const prevKey = `rate-limit:uploads:60000:user:sliding:${windowStart - 60_000}`
    await expect(sliding.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])
    expect(get).not.toHaveBeenCalled()
    expect(getMany.mock.calls).toEqual([[
      [`${currKey}:generation`, `${currKey}:refunds`, `${currKey}:rejected`, `${prevKey}:generation`, prevKey, `${prevKey}:refunds`, `${prevKey}:rejected`],
    ]])

    getMany.mockClear()
    await expect(sliding.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])
    expect(getMany.mock.calls).toEqual([[
      [`${currKey}:generation`, currKey, `${currKey}:refunds`, `${currKey}:rejected`, `${prevKey}:generation`, prevKey, `${prevKey}:refunds`, `${prevKey}:rejected`],
    ]])
  })

  it("retries only generation > 0 windows in a single second getMany batch after reset", async () => {
    let clock = windowStart + 15_000
    const kv = fakeKV()
    const getMany = vi.fn(async (keys: readonly string[]): Promise<Result<unknown[]>> => [undefined, keys.map(key => kv.values.get(key) ?? null)])
    const storage: RateLimitKVStorage = {
      ...kv,
      getMany,
      async increment(key, { by = 1, ttl }) {
        const value = (kv.values.get(key) ?? 0) + by
        if (value === by) kv.ttls.set(key, parseDuration(ttl) / 1_000)
        kv.values.set(key, value)
        return [undefined, value]
      },
    }

    const fixed = createRateLimiter({ driver: kvRateLimitDriver({ now: () => clock, storage }), limit: 2, name: "reset-fixed", window: "1m" })
    const fixedKey = `rate-limit:reset-fixed:60000:user:${windowStart}`
    await fixed.consume({ key: "user" })
    await fixed.consume({ key: "user" })
    await expect(fixed.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    await fixed.reset({ key: "user" })

    getMany.mockClear()
    const [, afterReset] = await fixed.consume({ key: "user" })
    expect(afterReset).toMatchObject({ remaining: 1, used: 1 })
    expect(getMany.mock.calls).toEqual([
      [[`${fixedKey}:generation`, `${fixedKey}:refunds`, `${fixedKey}:rejected`]],
      [[`${fixedKey}:g:1:refunds`, `${fixedKey}:g:1:rejected`]],
    ])
    await expect(afterReset!.refund()).resolves.toEqual([undefined, undefined])
    await expect(fixed.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 2, used: 0 }])

    await fixed.reset({ key: "user" })
    getMany.mockClear()
    await expect(fixed.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])
    expect(getMany.mock.calls[1]).toEqual([[`${fixedKey}:g:2:refunds`, `${fixedKey}:g:2:rejected`]])

    const sliding = createRateLimiter({ algorithm: "sliding-window", driver: kvRateLimitDriver({ now: () => clock, storage }), limit: 2, name: "reset-slide", window: "1m" })
    const currKey = `rate-limit:reset-slide:60000:user:sliding:${windowStart}`
    const prevKey = `rate-limit:reset-slide:60000:user:sliding:${windowStart - 60_000}`
    await sliding.consume({ key: "user" })
    await sliding.reset({ key: "user" })

    getMany.mockClear()
    await expect(sliding.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])
    expect(getMany.mock.calls).toEqual([
      [[`${currKey}:generation`, `${currKey}:refunds`, `${currKey}:rejected`, `${prevKey}:generation`, prevKey, `${prevKey}:refunds`, `${prevKey}:rejected`]],
      [[`${currKey}:g:1:refunds`, `${currKey}:g:1:rejected`, `${prevKey}:g:1`, `${prevKey}:g:1:refunds`, `${prevKey}:g:1:rejected`]],
    ])

    clock = windowStart + 75_000
    const nextKey = `rate-limit:reset-slide:60000:user:sliding:${windowStart + 60_000}`
    getMany.mockClear()
    await expect(sliding.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 0, used: 2 }])
    expect(getMany.mock.calls).toEqual([
      [[`${nextKey}:generation`, `${nextKey}:refunds`, `${nextKey}:rejected`, `${currKey}:generation`, currKey, `${currKey}:refunds`, `${currKey}:rejected`]],
      [[`${currKey}:g:1`, `${currKey}:g:1:refunds`, `${currKey}:g:1:rejected`]],
    ])

    kv.values.set(`${nextKey}:generation`, 1)
    kv.values.delete(`${currKey}:generation`)
    kv.values.set(currKey, 1)
    getMany.mockClear()
    await expect(sliding.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 0, used: 2 }])
    expect(getMany.mock.calls).toEqual([
      [[`${nextKey}:generation`, `${nextKey}:refunds`, `${nextKey}:rejected`, `${currKey}:generation`, currKey, `${currKey}:refunds`, `${currKey}:rejected`]],
      [[`${nextKey}:g:1:refunds`, `${nextKey}:g:1:rejected`]],
    ])
  })

  it("handles sliding-window boundaries, exhaustion, refunds, and TTL expiry with getMany", async () => {
    let clock = windowStart + 50_000
    const store = new Map<string, { expiresAt: number, value: number }>()
    const live = (key: string) => {
      const entry = store.get(key)
      return entry && entry.expiresAt > clock ? entry.value : null
    }
    const storage: RateLimitKVStorage = {
      async get(key) { return [undefined, live(key)] },
      async getMany(keys) { return [undefined, keys.map(live)] },
      async increment(key, { by = 1, ttl }) {
        const existing = store.get(key)
        const current = existing && existing.expiresAt > clock ? existing : undefined
        const next = current ? { ...current, value: current.value + by } : { expiresAt: clock + parseDuration(ttl), value: by }
        store.set(key, next)
        return [undefined, next.value]
      },
    }

    const limiter = createRateLimiter({ algorithm: "sliding-window", driver: kvRateLimitDriver({ now: () => clock, storage }), limit: 2, name: "slide-ttl", window: "1m" })
    const [, first] = await limiter.consume({ key: "user" })
    await limiter.consume({ key: "user" })
    expect(first).toMatchObject({ remaining: 1, used: 1 })

    clock = windowStart + 60_000 + 15_000
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { remaining: 0, used: 3 } }, undefined])
    await expect(first!.refund()).resolves.toEqual([undefined, undefined])
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 2 }])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 0, used: 3 }])

    clock = windowStart + 60_000 + 45_000
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 2 }])

    clock = windowStart + 180_000
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 2, used: 0 }])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])
  })

  it("parallelizes fallback get calls when getMany is absent and parallelizes sliding-window reset", async () => {
    const getResolvers: Array<() => void> = []
    const incResolvers: Array<() => void> = []
    const storage: RateLimitKVStorage = {
      get: () => new Promise((resolve) => { getResolvers.push(() => resolve([undefined, null])) }),
      increment: () => new Promise((resolve) => { incResolvers.push(() => resolve([undefined, 1])) }),
    }
    const limiter = createRateLimiter({ algorithm: "sliding-window", driver: kvRateLimitDriver({ now: () => windowStart, storage }), limit: 2, name: "parallel", window: "1m" })

    const consumePromise = limiter.consume({ key: "user" })
    await vi.waitFor(() => expect(getResolvers).toHaveLength(7))
    for (const resolve of getResolvers) resolve()
    await vi.waitFor(() => expect(incResolvers).toHaveLength(1))
    incResolvers.pop()!()
    await expect(consumePromise).resolves.toMatchObject([undefined, { remaining: 1, used: 1 }])

    const resetPromise = limiter.reset({ key: "user" })
    await vi.waitFor(() => expect(incResolvers).toHaveLength(2))
    for (const resolve of incResolvers) resolve()
    await expect(resetPromise).resolves.toEqual([undefined, undefined])
  })

  it("propagates getMany errors and bounds stalled getMany calls", async () => {
    const cause = kvErrors.KV_OPERATION_FAILED()
    const failing: RateLimitKVStorage = { ...fakeKV(), getMany: async () => [cause, undefined] }
    const failingLimiter = createRateLimiter({ driver: kvRateLimitDriver({ storage: failing }), failure: "deny", limit: 1, window: "1m" })
    await expect(failingLimiter.consume({ key: "user" })).resolves.toMatchObject([{ cause, code: "RATE_LIMIT_UNAVAILABLE" }, undefined])

    const kv = fakeKV()
    const retryKey = `rate-limit:retry-fail:60000:user:${windowStart}`
    kv.values.set(`${retryKey}:generation`, 1)
    const failOnRetry: RateLimitKVStorage = {
      ...kv,
      getMany: vi.fn()
        .mockResolvedValueOnce([undefined, [1, null, null]])
        .mockResolvedValueOnce([cause, undefined]),
    }
    const retryLimiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: failOnRetry }), failure: "deny", limit: 1, name: "retry-fail", window: "1m" })
    await expect(retryLimiter.consume({ key: "user" })).resolves.toMatchObject([{ cause, code: "RATE_LIMIT_UNAVAILABLE" }, undefined])

    vi.useFakeTimers()
    const stalled: RateLimitKVStorage = { ...fakeKV(), getMany: () => new Promise(() => {}) }
    const stalledLimiter = createRateLimiter({ driver: kvRateLimitDriver({ storage: stalled }), failure: "deny", limit: 1, window: "1m" })
    const result = vi.fn()
    void stalledLimiter.consume({ key: "user" }).then(result)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(result).toHaveBeenCalledWith([expect.objectContaining({ code: "RATE_LIMIT_UNAVAILABLE" }), undefined])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("kv provider at runtime", () => {
  const event = () => mockEvent("https://example.com/upload")

  it("counts in KV when the store uses a shared driver", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    const kv = fakeKV()
    setRateLimitRuntimeConfig({ driver: "kv" }, { driver: async () => "redis", storage: kv, store: "default" })

    await expect(resolveRateLimitDriver()).resolves.toBe("kv")
    expect(info).toHaveBeenCalledWith(expect.stringContaining("KV store \"default\" (redis)"))
    await expect(checkRateLimit(event(), "uploads", { key: "user", limit: 1, window: "1m" })).resolves.toMatchObject([undefined, {}])
    await expect(checkRateLimit(event(), "uploads", { key: "user", limit: 1, window: "1m" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    expect([...kv.values.values()]).toEqual([2, 1])
    await expect(peekRateLimit("uploads", "user")).resolves.toMatchObject({ counters: [{ used: 2 }], driver: "kv", scope: "global", status: "known" })
    await expect(resetRateLimit("uploads", "user")).resolves.toMatchObject({ scope: "global", status: "reset" })
    expect(info).toHaveBeenCalledTimes(1)
  })

  it("counts a strict 1m limit of a Worker request by cf-connecting-ip, under the deployment namespace", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    vi.spyOn(console, "info").mockImplementation(() => {})
    const kv = fakeKV()
    const request = () => new Request("https://example.com/login", { headers: { "cf-connecting-ip": "203.0.113.5" } })
    const policy = { enforcement: "strict", limit: 1, window: "1m" } as const
    setRateLimitRuntimeConfig({ driver: "kv", namespace: "formula" }, { driver: async () => "upstash", storage: kv, store: "default" })

    await runWithActiveCloudflareEnv({ VITEHUB: {} }, async () => {
      await expect(checkRateLimit(request(), "login", policy)).resolves.toMatchObject([undefined, {}])
      await expect(checkRateLimit(request(), "login", policy)).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    })
    expect([...kv.values.keys()].every(key => key.startsWith("rate-limit-deployment:formula:login:60000:203%2E0%2E113%2E5:"))).toBe(true)
  })

  it("does not trust cf-connecting-ip on Node with a Cloudflare env shim", async () => {
    const request = new Request("https://example.com/login", { headers: { "cf-connecting-ip": "203.0.113.5" } })
    await runWithActiveCloudflareEnv({ VITEHUB: {} }, async () => {
      await expect(checkRateLimit(request, "login", { limit: 1, window: "1m" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE" }, undefined])
    })
  })

  it("keeps the keys of a kv counter without a namespace, and ignores cf-connecting-ip off a Worker", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const kv = fakeKV()
    setRateLimitRuntimeConfig({ driver: "kv" }, { driver: async () => "redis", storage: kv, store: "default" })

    await expect(checkRateLimit(event(), "uploads", { key: "user", limit: 1, window: "1m" })).resolves.toMatchObject([undefined, {}])
    expect([...kv.values.keys()]).toEqual([expect.stringMatching(/^rate-limit:uploads:60000:user:\d+$/)])
    const spoofed = new Request("https://example.com/upload", { headers: { "cf-connecting-ip": "203.0.113.5" } })
    await expect(checkRateLimit(spoofed, "uploads", { limit: 1, window: "1m" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE" }, undefined])
  })

  it("counts in memory with a warning when the KV store cannot share counts", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const kv = fakeKV()
    setRateLimitRuntimeConfig({ memoryFallback: true, driver: "kv" }, { driver: async () => "fs-lite", storage: kv, store: "default" })

    await expect(checkRateLimit(event(), "uploads", { key: "user", limit: 1, window: "1m" })).resolves.toMatchObject([undefined, {}])
    await expect(checkRateLimit(event(), "uploads", { key: "user", limit: 1, window: "1m" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    expect(kv.values.size).toBe(0)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("uses fs-lite, which has no shared atomic increment"))
    await expect(peekRateLimit("uploads", "user")).resolves.toMatchObject({ driver: "memory", scope: "process" })
  })

  it("fails on a KV store that cannot share counts without memoryFallback", async () => {
    const kv = fakeKV()
    setRateLimitRuntimeConfig({ driver: "kv" }, { driver: async () => "fs-lite", storage: kv, store: "default" })

    await expect(checkRateLimit(event(), "uploads", { key: "user", limit: 1, window: "1m" })).rejects.toMatchObject({
      code: "RATE_LIMIT_KV_RUNTIME_STORE_UNSUPPORTED",
      message: expect.stringContaining('the KV store "default" uses fs-lite'),
    })
    expect(kv.values.size).toBe(0)
  })

  it("fails without a KV store, and tries the KV driver again after a failure", async () => {
    setRateLimitRuntimeConfig({ driver: "kv" })
    await expect(checkRateLimit(event(), "uploads", { key: "user", limit: 1, window: "1m" })).rejects.toMatchObject({ code: "RATE_LIMIT_R0047" })

    vi.spyOn(console, "info").mockImplementation(() => {})
    const driver = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("unknown store")).mockResolvedValue("database")
    setRateLimitRuntimeConfig({ driver: "kv" }, { driver, storage: fakeKV(), store: "default" })
    await expect(resolveRateLimitDriver()).rejects.toThrow("unknown store")
    await expect(resolveRateLimitDriver()).resolves.toBe("kv")
    expect(driver).toHaveBeenCalledTimes(2)
  })

  it("does not know the window of a kv counter that this process never used", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    setRateLimitRuntimeConfig({ driver: "kv" }, { driver: async () => "redis", storage: fakeKV(), store: "default" })

    await expect(peekRateLimit("uploads", "user")).resolves.toMatchObject({ status: "unused" })
    await expect(resetRateLimit("uploads", "user")).resolves.toMatchObject({ status: "unsupported" })
  })
})
