import { defineErrors, parseDuration } from "@vite-hub/runtime"
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { mockEvent } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

import { checkRateLimit, createRateLimiter, peekRateLimit, resetRateLimit } from "../src/index.ts"
import { kvRateLimitDriver } from "../src/drivers/kv.ts"
import { resolveRateLimitDriver, setRateLimitRuntimeConfig } from "../src/runtime.ts"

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

  it("starts a new counter in the next window", async () => {
    const kv = fakeKV()
    let now = windowStart + 59_000
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => now, storage: kv }), limit: 1, name: "uploads", window: "1m" })

    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { retryAfter: 1 } }, undefined])
    now = windowStart + 60_000
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { resetAt: new Date(windowStart + 120_000) }])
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

  it("keeps windows of different lengths apart, each with its own TTL", async () => {
    const kv = fakeKV()
    const minute = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 1, window: "1m" })
    const hour = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 1, window: "1h" })

    await expect(minute.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
    await expect(hour.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
    expect([...kv.ttls]).toEqual([[`rate-limit:default:60000:user:${windowStart}`, 60], [`rate-limit:default:3600000:user:${windowStart}`, 3600]])
    await hour.reset({ key: "user" })
    await expect(minute.peek({ key: "user" })).resolves.toMatchObject([undefined, { used: 1 }])
  })

  it("reads and resets the counter of the current window", async () => {
    const kv = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 5, name: "uploads", window: "1m" })

    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 5, used: 0 }])
    await limiter.consume({ key: "user" })
    await limiter.consume({ key: "user" })
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 3, resetAt: new Date(windowStart + 60_000), used: 2 }])
    await expect(limiter.reset({ key: "user" })).resolves.toEqual([undefined, undefined])
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { used: 0 }])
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

  it("does not credit a refund that finishes after another instance resets the window", async () => {
    const kv = fakeKV()
    let notifyEntered!: () => void
    const entered = new Promise<void>(resolve => { notifyEntered = resolve })
    let resumeRefund!: () => void
    const resume = new Promise<void>(resolve => { resumeRefund = resolve })
    const pendingStore: RateLimitKVStorage = {
      ...kv,
      async increment(key, options) {
        if (key.endsWith(":refunds")) {
          notifyEntered()
          await resume
        }
        return kv.increment(key, options)
      },
    }
    const limiter = (storage: RateLimitKVStorage) => createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage }), limit: 1, window: "1m" })
    const input = { key: "user" }
    const first = limiter(pendingStore)
    const second = limiter(kv)
    const [, decision] = await first.consume(input)
    const pending = decision!.refund()
    await entered
    await expect(second.reset(input)).resolves.toEqual([undefined, undefined])
    resumeRefund()
    await expect(pending).resolves.toEqual([undefined, undefined])
    await expect(second.consume(input)).resolves.toMatchObject([undefined, {}])
    await expect(second.consume(input)).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
  })

  it("frees the slot of a refunded request after rejected requests in the same window", async () => {
    const kv = fakeKV()
    const servers = [0, 1].map(() => createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 1, name: "tutor", window: "1d" }))
    const input = { key: "user" }

    const [refused, decision] = await servers[0]!.consume(input)
    expect(refused).toBeUndefined()
    await expect(servers[1]!.consume(input)).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    await expect(servers[0]!.consume(input)).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    await expect(decision!.refund()).resolves.toEqual([undefined, undefined])
    await expect(servers[1]!.peek(input)).resolves.toMatchObject([undefined, { used: 2 }])
    await expect(servers[1]!.consume(input)).resolves.toMatchObject([undefined, { remaining: 0 }])
    await expect(servers[0]!.consume(input)).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
  })

  it("gives back only allowed requests, not rejected ones", async () => {
    const kv = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 1, window: "1m" })
    const input = { key: "user" }

    const decisions = [await limiter.consume(input), await limiter.consume(input), await limiter.consume(input)]
    await Promise.all(decisions.map(([, decision]) => decision?.refund()))
    expect(kv.values.get(`rate-limit:default:60000:user:${windowStart}:refunds`)).toBe(1)
    await expect(limiter.consume(input)).resolves.toMatchObject([undefined, {}])
    await expect(limiter.consume(input)).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
  })

  it("keeps the limit when rejected requests run at the same time", async () => {
    const kv = fakeKV()
    const limiter = createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage: kv }), limit: 2, window: "1m" })
    const input = { key: "user" }

    const first = await Promise.all(Array.from({ length: 10 }, () => limiter.consume(input)))
    expect(first.filter(([error]) => !error)).toHaveLength(2)
    await first.find(([error]) => !error)![1]!.refund()
    const second = await Promise.all(Array.from({ length: 10 }, () => limiter.consume(input)))
    expect(second.filter(([error]) => !error)).toHaveLength(1)
  })

  it("does not admit a request with the credit of a later rejected request", async () => {
    const kv = fakeKV()
    let notifyCounted!: () => void
    const counted = new Promise<void>(resolve => { notifyCounted = resolve })
    let resumeFirst!: () => void
    const resume = new Promise<void>(resolve => { resumeFirst = resolve })
    let held = false
    const slowStore: RateLimitKVStorage = {
      ...kv,
      async increment(key, ttl) {
        const result = await kv.increment(key, ttl)
        if (!held && !key.endsWith(":rejected") && result[1] === 2) {
          held = true
          notifyCounted()
          await resume
        }
        return result
      },
    }
    const limiter = (storage: RateLimitKVStorage) => createRateLimiter({ driver: kvRateLimitDriver({ now: () => windowStart, storage }), limit: 1, window: "1m" })
    const input = { key: "user" }

    await expect(limiter(kv).consume(input)).resolves.toMatchObject([undefined, {}])
    const first = limiter(slowStore).consume(input)
    await counted
    await expect(limiter(kv).consume(input)).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    resumeFirst()
    await expect(first).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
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
