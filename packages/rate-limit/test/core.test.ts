import { runInNewContext } from "node:vm"
import { toResultError } from "@vite-hub/runtime"
import { describe, expect, it, vi } from "vitest"

import { createRateLimiter } from "../src/index.ts"
import { memoryRateLimitDriver } from "../src/drivers/memory.ts"
import { rateLimitErrorDiagnostics } from "../src/error-diagnostics.ts"

import type { CreateRateLimiterOptions, RateLimitDriver, RateLimitDriverCapabilities } from "../src/index.ts"

const strictCapabilities = {
  enforcement: "strict",
  rejectedAttempts: "not-counted",
  scope: "global",
} satisfies RateLimitDriverCapabilities

describe("Rate Limit core", () => {
  it("preserves Rate Limit diagnostics thrown during option inspection", () => {
    const diagnostic = rateLimitErrorDiagnostics.RATE_LIMIT_R0031({ message: "provider failure" })
    const driver = memoryRateLimitDriver()
    Object.defineProperty(driver, "capabilities", { get: () => { throw diagnostic } })

    expect(() => createRateLimiter({ driver, limit: 1, window: "1m" })).toThrow(diagnostic)
  })

  it("preserves Rate Limit diagnostics thrown while reading options", () => {
    const diagnostic = rateLimitErrorDiagnostics.RATE_LIMIT_R0031({ message: "options failure" })
    const driver = memoryRateLimitDriver()
    const options: CreateRateLimiterOptions = { driver, limit: 1, window: "1m" }
    Object.defineProperty(options, "driver", { get: () => { throw diagnostic } })

    expect(() => createRateLimiter(options)).toThrow(diagnostic)
  })

  it("accepts callable driver objects", async () => {
    const memory = memoryRateLimitDriver()
    const driver = Object.assign(() => undefined, { capabilities: memory.capabilities, consume: memory.consume })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })

    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
  })

  it("accepts consume functions from another JavaScript realm", async () => {
    const driver = memoryRateLimitDriver()
    const consume = runInNewContext("(input) => [undefined, { allowed: true }]") as typeof driver.consume
    Object.assign(driver, { consume })

    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })

    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
  })

  it.each([undefined, "not callable"]) ("rejects a driver without callable consume: %j", consume => {
    const driver = Object.assign(memoryRateLimitDriver(), { consume })

    expect(() => createRateLimiter({ driver, limit: 1, window: "1m" } as never)).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0029" }))
  })

  it("classifies diagnostics from another JavaScript realm as uninspectable", () => {
    const foreign: unknown = runInNewContext(`(() => {
      class Diagnostic extends Error {
        constructor() {
          super("foreign")
          this.name = this.code = "RATE_LIMIT_R0031"
          this.cause = this.data = this.docs = this.fix = this.sources = undefined
        }
        get why() { return this.message }
        toJSON() { return { name: this.name, why: this.why } }
      }
      return new Diagnostic()
    })()`)
    const driver = memoryRateLimitDriver()
    Object.defineProperty(driver, "capabilities", { get: () => { throw foreign } })

    expect(() => createRateLimiter({ driver, limit: 1, window: "1m" })).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0029" }))
  })

  it("preserves the receiver of a driver consume getter", async () => {
    const driver = memoryRateLimitDriver()
    const consume = driver.consume
    const getter = vi.fn(() => consume)
    Object.defineProperty(driver, "consume", { get: getter })

    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })

    expect(getter.mock.contexts).toEqual([driver])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
    expect(getter.mock.contexts).toEqual([driver])
  })

  it("captures a stateful driver getter once", async () => {
    const first = memoryRateLimitDriver()
    const second = memoryRateLimitDriver()
    let reads = 0
    const options = {
      get driver() {
        return reads++ === 0 ? first : second
      },
      limit: 1,
      window: "1m" as const,
    }

    const limiter = createRateLimiter(options)

    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
    expect(reads).toBe(1)
  })

  it("keeps a shared budget when a name getter changes", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1 })
    const options: CreateRateLimiterOptions = { driver, limit: 1, window: "1m" }
    let nameReads = 0
    Object.defineProperty(options, "name", {
      get: () => nameReads++ === 0 ? "inspected" : "changed",
    })
    const limiter = createRateLimiter(options)
    const sameBudget = createRateLimiter({ driver, limit: 1, name: "inspected", window: "1m" })

    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { used: 1 }])
    await expect(sameBudget.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { used: 1 } }, undefined])
  })

  it("keeps windows of different lengths apart in one memory driver", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1 })
    const minute = createRateLimiter({ driver, limit: 1, window: "1m" })
    const hour = createRateLimiter({ driver, limit: 1, window: "1h" })

    await expect(minute.consume({ key: "user" })).resolves.toMatchObject([undefined, { resetAt: new Date(60_000) }])
    await expect(hour.consume({ key: "user" })).resolves.toMatchObject([undefined, { resetAt: new Date(3_600_000), used: 1 }])
    await hour.reset({ key: "user" })
    await expect(minute.peek({ key: "user" })).resolves.toMatchObject([undefined, { used: 1 }])
  })

  it("keeps counter state usable after the driver methods change", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1 })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })

    Object.assign(driver, {
      consume: () => { throw new Error("changed consume") },
      peek: () => { throw new Error("changed peek") },
      reset: () => { throw new Error("changed reset") },
    })

    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { used: 1 }])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 0, used: 1 }])
    await expect(limiter.reset({ key: "user" })).resolves.toEqual([undefined, undefined])
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { remaining: 1, used: 0 }])
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { used: 1 }])
  })

  it.each(["allow", "deny"] as const)("rejects malformed consume tuples before applying failure %s", async (failure) => {
    const invalid = [
      ["malformed-error", undefined],
      [],
      [null, { allowed: true }],
      [false, { allowed: true }],
      [undefined, { allowed: true }, "extra"],
      [new Error("offline"), { allowed: true }],
      [new Error("offline")],
      [{ name: "Error", message: "spoofed", [Symbol.toStringTag]: "Error" }, undefined],
    ]
    for (const outcome of invalid) {
      const driver = memoryRateLimitDriver()
      Object.assign(driver, { consume: () => outcome })
      const limiter = createRateLimiter({ driver, failure, limit: 1, window: "1m" })
      await expect(limiter.consume({ key: "user" })).rejects.toThrow("must return [undefined, value] or [error, undefined]")
    }
  })

  it("accepts consume errors from another JavaScript realm", async () => {
    const cause: unknown = runInNewContext("new Error('cross-realm offline')")
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { consume: () => [cause, undefined] })
    const limiter = createRateLimiter({ driver, failure: "allow", limit: 1, window: "1m" })
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { cause }])
  })

  it.each([[], [new Error("offline")], [null, { used: 1 }], [undefined, { used: 1 }, "extra"], [new Error("offline"), { used: 1 }]].map(outcome => ({ outcome })))("rejects malformed custom peek outcomes: %j", async ({ outcome }) => {
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { peek: () => outcome })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(limiter.peek({ key: "user" })).rejects.toThrow("must return [undefined, value] or [error, undefined]")
  })

  it.each([[], [null], [undefined], [undefined, undefined, "extra"], ["error", undefined]].map(outcome => ({ outcome })))("rejects malformed custom reset outcomes: %j", async ({ outcome }) => {
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { reset: () => outcome })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(limiter.reset({ key: "user" })).rejects.toThrow("must return [undefined, undefined] or [error, undefined]")
  })

  it("rejects spoofed Error brands for peek and reset", async () => {
    const cause = { name: "Error", message: "spoofed", [Symbol.toStringTag]: "Error" }
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { peek: () => [cause, undefined], reset: () => [cause, undefined] })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(limiter.peek({ key: "user" })).rejects.toThrow("must return [undefined, value] or [error, undefined]")
    await expect(limiter.reset({ key: "user" })).rejects.toThrow("must return [undefined, undefined] or [error, undefined]")
  })

  it("validates tagged and foreign Errors without native Error.isError", async () => {
    const tagged = Object.assign(new Error("offline"), { [Symbol.toStringTag]: "ProviderError" })
    const foreign: unknown = runInNewContext("new Error('cross-realm offline')")
    const spoof = { name: "Error", message: "spoofed", [Symbol.toStringTag]: "Error" }
    const descriptor = Object.getOwnPropertyDescriptor(Error, "isError")
    Object.defineProperty(Error, "isError", { configurable: true, value: undefined })
    try {
      const driver = memoryRateLimitDriver()
      for (const cause of [tagged, foreign]) {
        Object.assign(driver, { peek: () => [cause, undefined], reset: () => [cause, undefined] })
        const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
        await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
        await expect(limiter.reset({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
      }
      Object.assign(driver, { peek: () => [spoof, undefined], reset: () => [spoof, undefined] })
      const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
      await expect(limiter.peek({ key: "user" })).rejects.toThrow("must return [undefined, value] or [error, undefined]")
      await expect(limiter.reset({ key: "user" })).rejects.toThrow("must return [undefined, undefined] or [error, undefined]")
    }
    finally {
      if (descriptor) Object.defineProperty(Error, "isError", descriptor)
      else Reflect.deleteProperty(Error, "isError")
    }
  })

  it("accepts genuine Errors with a custom display tag", async () => {
    const cause = Object.assign(new Error("offline"), { [Symbol.toStringTag]: "ProviderError" })
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { peek: () => [cause, undefined], reset: () => [cause, undefined] })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
    await expect(limiter.reset({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
  })

  it("accepts driver peek errors from another JavaScript realm", async () => {
    const cause: unknown = runInNewContext("new Error('cross-realm offline')")
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { peek: () => [cause, undefined] })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
  })

  it("accepts driver reset errors from another JavaScript realm", async () => {
    const cause: unknown = runInNewContext("new Error('cross-realm offline')")
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { reset: () => [cause, undefined] })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(limiter.reset({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
  })

  it("accepts reset success and driver errors", async () => {
    const driver = memoryRateLimitDriver()
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(limiter.reset({ key: "user" })).resolves.toEqual([undefined, undefined])
    const cause = new Error("offline")
    Object.assign(driver, { reset: () => [cause, undefined] })
    const errorLimiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(errorLimiter.reset({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
  })

  it("validates and normalizes policies", () => {
    const limiter = createRateLimiter({ driver: memoryRateLimitDriver(), limit: 10, window: "1m" })
    expect(limiter.policy).toEqual({
      algorithm: "fixed-window",
      enforcement: "best-effort",
      failure: "deny",
      limit: 10,
      window: "1m",
      windowMs: 60_000,
    })
    expect(() => createRateLimiter({ driver: memoryRateLimitDriver(), limit: 0, window: "1m" })).toThrow("positive integer")
    expect(() => createRateLimiter({ driver: memoryRateLimitDriver(), limit: 1, window: "soon" as never })).toThrow("is not a duration")
  })

  it("classifies revoked limiter options", () => {
    const revoked = Proxy.revocable({ driver: memoryRateLimitDriver(), limit: 1, window: "1m" }, {})
    revoked.revoke()

    expect(() => createRateLimiter(revoked.proxy as never)).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0029" }))
  })

  it("classifies options whose driver fails during capability inspection", () => {
    const driver = new Proxy(memoryRateLimitDriver(), {
      get(target, property, receiver) {
        if (property === "capabilities") throw new Error("capabilities unavailable")
        return Reflect.get(target, property, receiver)
      },
    })

    expect(() => createRateLimiter({ driver, limit: 1, window: "1m" })).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0029" }))
  })

  it("rejects a window that is not a string without converting it", () => {
    const toPrimitive = vi.fn(() => {
      throw new Error("window unavailable")
    })
    const window = { [Symbol.toPrimitive]: toPrimitive }

    expect(() => createRateLimiter({ driver: memoryRateLimitDriver(), limit: 1, window: window as never })).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0031" }))
    expect(toPrimitive).not.toHaveBeenCalled()
  })

  it("classifies spoofed diagnostics thrown during option inspection", () => {
    const driver = new Proxy(memoryRateLimitDriver(), {
      get(target, property, receiver) {
        if (property === "capabilities") {
          throw { code: "RATE_LIMIT_FAKE" }
        }
        return Reflect.get(target, property, receiver)
      },
    })

    expect(() => createRateLimiter({ driver, limit: 1, window: "1m" })).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0029" }))
  })

  it("does not read rate limit policy fields from prototypes", () => {
    const requiredFields = Object.assign(Object.create({ limit: 1, window: "1m" }), {
      driver: memoryRateLimitDriver(),
    })
    expect(() => createRateLimiter(requiredFields as never)).toThrow("positive integer")

    const policy = Object.assign(Object.create({ enforcement: "strict", failure: "allow" }), {
      driver: memoryRateLimitDriver(),
      limit: 1,
      window: "1m",
    })
    expect(createRateLimiter(policy).policy).toMatchObject({
      enforcement: "best-effort",
      failure: "deny",
    })

    const bestEffortDriver = {
      ...memoryRateLimitDriver(),
      capabilities: {
        enforcement: "best-effort",
        rejectedAttempts: "not-counted",
        scope: "process",
      },
    } satisfies RateLimitDriver
    const inheritedEnforcement = Object.assign(Object.create({ enforcement: "strict" }), {
      driver: bestEffortDriver,
      limit: 1,
      window: "1m",
    })
    expect(createRateLimiter(inheritedEnforcement as never).policy.enforcement).toBe("best-effort")
  })

  it.each(["s", "m", "d"])("rejects %s windows that overflow during conversion", (unit) => {
    const options = { driver: memoryRateLimitDriver(), limit: 1, window: "1m" as const }
    Object.assign(options, { window: `${"1" + "0".repeat(307)}${unit}` })

    expect(() => createRateLimiter(options)).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
  })

  it.each(["8640000000000000.1ms", "8640000000000001ms", "8640000000001s", "144000000001m", "2400000001h", "100000000.000000001d", "100000001d"] as const)("rejects %s windows outside the timestamp range", (window) => {
    expect(() => createRateLimiter({ driver: memoryRateLimitDriver(), limit: 1, window })).toThrow("8640000000000000")
  })

  it.each(["8640000000000000ms", "100000000d", "8640000000000000.000ms", "100000000.000000000d"] as const)("keeps %s counter reset timestamps inspectable", async (window) => {
    const limiter = createRateLimiter({ driver: memoryRateLimitDriver({ now: () => 60_001 }), limit: 1, window })
    const [, consumed] = await limiter.consume({ key: "user" })
    expect(consumed?.resetAt).toEqual(new Date(8.64e15))
    const counter = await limiter.peek({ key: "user" })
    expect(counter).toMatchObject([undefined, { resetAt: new Date(8.64e15), used: 1 }])
    expect(consumed!.resetAt!.toISOString()).toBe("+275760-09-13T00:00:00.000Z")
  })

  it.each([
    { timestamp: 6e15, window: "5000000000000000ms" },
    { timestamp: 8.64e15, window: "1ms" },
  ] as const)("rejects an unrepresentable fixed-window end at $timestamp without storing a counter", async ({ timestamp, window }) => {
    const driver = memoryRateLimitDriver({ now: () => timestamp })
    const limiter = createRateLimiter({ driver, failure: "allow", limit: 1, window })

    await expect(limiter.consume({ key: "user" })).rejects.toMatchObject({ code: "RATE_LIMIT_R0045" })
    expect(driver.size()).toBe(0)
    const [, counter] = await limiter.peek({ key: "user" })
    expect(counter).toMatchObject({ used: 0 })
    expect(counter).not.toHaveProperty("resetAt")
  })

  it.each(["consume", "peek"] as const)("rejects custom %s timestamps outside the supported range", async (operation) => {
    for (const resetAt of [8.64e15 + 1, 1e16]) {
      const driver: RateLimitDriver = {
        capabilities: strictCapabilities,
        consume: () => [undefined, { allowed: true, resetAt }],
        name: "custom",
        peek: () => [undefined, { resetAt, used: 1 }],
      }
      const limiter = createRateLimiter({ driver, failure: "allow", limit: 2, window: "1m" })
      await expect(limiter[operation]({ key: "user" })).rejects.toThrow("8640000000000000")
    }
  })

  it("accepts the exact custom reset timestamp boundary for consume and peek", async () => {
    const driver: RateLimitDriver = {
      capabilities: strictCapabilities,
      consume: () => [undefined, { allowed: true, resetAt: 8.64e15 }],
      name: "custom",
      peek: () => [undefined, { resetAt: 8.64e15, used: 1 }],
    }
    const limiter = createRateLimiter({ driver, limit: 2, window: "1m" })

    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { resetAt: new Date(8.64e15) }])
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { resetAt: new Date(8.64e15) }])
  })

  it("gives back the request of an allowed decision in memory", async () => {
    let now = 60_001
    const limiter = createRateLimiter({ driver: memoryRateLimitDriver({ now: () => now }), limit: 2, window: "1m" })

    const [, first] = await limiter.consume({ key: "user" })
    await limiter.consume({ key: "user" })
    const [rejected, refused] = await limiter.consume({ key: "user" })
    expect(rejected).toMatchObject({ code: "RATE_LIMIT_LIMITED" })
    expect(refused).toBeUndefined()
    await expect(first!.refund()).resolves.toEqual([undefined, undefined])
    await expect(first!.refund()).resolves.toMatchObject([{ code: "RATE_LIMIT_OPERATION_UNSUPPORTED", data: { reason: "This request was already given back." } }, undefined])
    const [, last] = await limiter.consume({ key: "user" })
    expect(last).toMatchObject({ remaining: 0, used: 2 })
    now = 120_001
    await expect(last!.refund()).resolves.toEqual([undefined, undefined])
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { used: 0 }])
  })

  it("refunds the original key when the caller reuses the consume input", async () => {
    const limiter = createRateLimiter({ driver: memoryRateLimitDriver({ now: () => 1 }), limit: 1, window: "1m" })
    const input = { key: "first" }
    const [, first] = await limiter.consume(input)
    input.key = "second"
    await expect(limiter.consume(input)).resolves.toMatchObject([undefined, {}])

    await expect(first!.refund()).resolves.toEqual([undefined, undefined])
    await expect(limiter.consume({ key: "first" })).resolves.toMatchObject([undefined, {}])
    await expect(limiter.consume(input)).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
  })

  it("reports refund as unsupported for a driver without refund()", async () => {
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { name: "custom", refund: undefined })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    const [, decision] = await limiter.consume({ key: "user" })
    await expect(decision!.refund()).resolves.toMatchObject([{ code: "RATE_LIMIT_OPERATION_UNSUPPORTED", data: { reason: "The \"custom\" Rate Limit driver cannot give back a request." } }, undefined])
  })

  it("gives the driver the token of the allowed result", async () => {
    const refund = vi.fn((): [undefined, undefined] => [undefined, undefined])
    const driver: RateLimitDriver = {
      capabilities: strictCapabilities,
      consume: () => [undefined, { allowed: true, refundToken: "window-1" }],
      name: "custom",
      refund,
    }
    const [, decision] = await createRateLimiter({ driver, limit: 2, name: "api", window: "1m" }).consume({ key: "user" })
    await expect(decision!.refund()).resolves.toEqual([undefined, undefined])
    expect(refund).toHaveBeenCalledWith({ algorithm: "fixed-window", cost: 1, key: "user", limit: 2, name: "api", token: "window-1", windowMs: 60_000 })
  })

  it("rejects malformed custom refund outcomes and returns driver errors", async () => {
    const driver = memoryRateLimitDriver()
    Object.assign(driver, { refund: () => [undefined, 1] })
    await expect((await createRateLimiter({ driver, limit: 1, window: "1m" }).consume({ key: "user" }))[1]!.refund()).rejects.toMatchObject({ code: "RATE_LIMIT_REFUND_RESULT_INVALID" })
    const cause = new Error("offline")
    Object.assign(driver, { refund: () => [cause, undefined] })
    await expect((await createRateLimiter({ driver, limit: 1, window: "1m" }).consume({ key: "other" }))[1]!.refund()).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
  })

  it.each([undefined, null, [], Symbol("options")])("classifies malformed limiter options (%s)", (options) => {
    expect(() => createRateLimiter(options as never)).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0029" }))
  })

  it("consumes a fixed window atomically in memory", async () => {
    let now = 60_001
    const driver = memoryRateLimitDriver({ now: () => now })
    const limiter = createRateLimiter({ driver, enforcement: "strict", limit: 2, window: "1m" })

    await expect(Promise.all([
      limiter.consume({ key: "user-1" }),
      limiter.consume({ key: "user-1" }),
      limiter.consume({ key: "user-1" }),
    ])).resolves.toEqual([
      [undefined, expect.objectContaining({ remaining: 1, used: 1 })],
      [undefined, expect.objectContaining({ remaining: 0, used: 2 })],
      [expect.objectContaining({ code: "RATE_LIMIT_LIMITED", data: expect.objectContaining({ remaining: 0, used: 2 }) }), undefined],
    ])

    now = 120_001
    await expect(limiter.consume({ key: "user-1" })).resolves.toMatchObject([undefined, { used: 1 }])
  })

  it("isolates named limiters that share a memory driver", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1 })
    const first = createRateLimiter({ driver, limit: 1, name: "first", window: "1m" })
    const second = createRateLimiter({ driver, limit: 1, name: "second", window: "1m" })

    await expect(first.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
    await expect(first.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    await expect(second.consume({ key: "user" })).resolves.toMatchObject([undefined, {}])
  })

  it("isolates consumption when names and keys contain null characters", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1 })
    const first = createRateLimiter({ driver, limit: 1, name: "tenant", window: "1m" })
    const second = createRateLimiter({ driver, limit: 1, name: "tenant\0admin", window: "1m" })

    await expect(first.consume({ key: "admin\0user" })).resolves.toMatchObject([undefined, { used: 1 }])
    await expect(second.consume({ key: "user" })).resolves.toMatchObject([undefined, { used: 1 }])
    await expect(first.consume({ key: "admin\0user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { used: 1 } }, undefined])
    await expect(second.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { used: 1 } }, undefined])
    expect(driver.size()).toBe(2)
  })

  it("isolates peek results when names and keys contain null characters", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1 })
    const first = createRateLimiter({ driver, limit: 1, name: "tenant", window: "1m" })
    const second = createRateLimiter({ driver, limit: 1, name: "tenant\0admin", window: "1m" })

    await first.consume({ key: "admin\0user" })
    await expect(first.peek({ key: "admin\0user" })).resolves.toMatchObject([undefined, { used: 1 }])
    await expect(second.peek({ key: "user" })).resolves.toMatchObject([undefined, { used: 0 }])
  })

  it("isolates resets when names and keys contain null characters", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1 })
    const first = createRateLimiter({ driver, limit: 1, name: "tenant", window: "1m" })
    const second = createRateLimiter({ driver, limit: 1, name: "tenant\0admin", window: "1m" })

    await second.consume({ key: "user" })
    await expect(first.reset({ key: "admin\0user" })).resolves.toEqual([undefined, undefined])
    await expect(second.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { used: 1 } }, undefined])
    await second.reset({ key: "user" })
    await expect(second.consume({ key: "user" })).resolves.toMatchObject([undefined, { used: 1 }])
  })

  it("fails closed at capacity without evicting live counters", async () => {
    const driver = memoryRateLimitDriver({ maxEntries: 1, now: () => 1 })
    const limiter = createRateLimiter({ driver, limit: 1, window: "1m" })
    await expect(limiter.consume({ key: "A" })).resolves.toMatchObject([undefined, { used: 1 }])
    await expect(limiter.consume({ key: "B" })).rejects.toThrow("reached maxEntries")
    await expect(limiter.consume({ key: "A" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { used: 1 } }, undefined])
    expect(driver.size()).toBe(1)
  })

  it("reclaims expired counters across different windows without resetting live limits", async () => {
    let now = 1
    const driver = memoryRateLimitDriver({ maxEntries: 2, now: () => now })
    const minute = createRateLimiter({ driver, limit: 1, name: "minute", window: "1m" })
    const second = createRateLimiter({ driver, limit: 1, name: "second", window: "1s" })
    await minute.consume({ key: "user" })
    await second.consume({ key: "old" })

    now = 1_000
    await expect(second.consume({ key: "new" })).resolves.toMatchObject([undefined, { used: 1 }])
    await expect(minute.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { used: 1 } }, undefined])
    expect(driver.size()).toBe(2)

    now = 60_000
    await expect(minute.consume({ key: "user" })).resolves.toMatchObject([undefined, { used: 1 }])
    expect(driver.size()).toBe(1)

    driver.clear()
    await second.consume({ key: "after-clear" })
    now = 61_000
    await expect(second.consume({ key: "after-clear" })).resolves.toMatchObject([undefined, { used: 1 }])
  })

  it("validates driver guarantees before consumption", () => {
    expect(() => createRateLimiter({
      driver: { capabilities: { ...strictCapabilities, enforcement: "best-effort" }, consume: () => [undefined, { allowed: true }], name: "edge" },
      enforcement: "strict",
      limit: 1,
      window: "1m",
    })).toThrow("requires strict enforcement")

    expect(() => createRateLimiter({
      driver: { capabilities: { ...strictCapabilities, windows: [10_000] }, consume: () => [undefined, { allowed: true }], name: "narrow" },
      limit: 1,
      window: "1m",
    })).toThrow("does not support")

    expect(() => createRateLimiter({
      driver: { capabilities: {} as never, consume: () => [undefined, { allowed: true }], name: "opaque" },
      limit: 1,
      window: "1m",
    })).toThrow("valid enforcement")
  })

  it.each([null, "60s", {}, [0], [1.5], [Number.NaN], new Array(1), Object.assign(new Array(3), { 0: 1, 2: 60_000 }), [8.64e15 + 1], [Number.MAX_VALUE]])("rejects malformed supported windows: %j", windows => {

    expect(() => createRateLimiter({
      driver: {
        capabilities: { ...strictCapabilities, windows } as never,
        consume: () => [undefined, { allowed: true }],
        name: "malformed-windows",
      },
      limit: 1,
      window: "1m",
    })).toThrow("windows must contain positive integer milliseconds")
  })

  it("exposes resolved driver capabilities", () => {
    const limiter = createRateLimiter({ driver: memoryRateLimitDriver(), limit: 1, window: "1m" })
    expect(limiter.capabilities).toEqual({
      algorithms: ["fixed-window", "sliding-window", "token-bucket"],
      enforcement: "strict",
      exactCost: true,
      keyLimit: true,
      peek: true,
      refund: true,
      rejectedAttempts: "not-counted",
      reset: true,
      scope: "process",
    })
  })

  it("passes the limit of the call to the driver and reads the counter with it", async () => {
    const driver = memoryRateLimitDriver()
    const consume = vi.spyOn(driver, "consume")
    const limiter = createRateLimiter({ driver, limit: 1, name: "hooks", window: "1h" })

    await expect(limiter.consume({ key: "hook", limit: 5 })).resolves.toMatchObject([undefined, { limit: 5, remaining: 4 }])
    expect(consume).toHaveBeenCalledWith(expect.objectContaining({ key: "hook", limit: 5 }))
    await expect(limiter.peek({ key: "hook", limit: 5 })).resolves.toEqual([undefined, expect.objectContaining({ limit: 5, remaining: 4, used: 1 })])
    await expect(limiter.consume({ cost: 6, key: "hook", limit: 5 })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { limit: 5 } }, undefined])
  })

  it("applies explicit failure policy", async () => {
    const cause = toResultError(rateLimitErrorDiagnostics.RATE_LIMIT_R0005({ message: "offline" }))
    const consume = vi.fn((): import("../src/index.ts").RateLimitDriverOutcome => [cause, undefined])
    const driver = { capabilities: strictCapabilities, consume, name: "offline" }
    const allow = createRateLimiter({ driver, failure: "allow", limit: 1, window: "1m" })
    const deny = createRateLimiter({ driver, failure: "deny", limit: 1, window: "1m" })

    await expect(allow.consume({ key: "user" })).resolves.toMatchObject([undefined, { cause }])
    await expect(deny.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE", cause }, undefined])
  })

  it("does not classify arbitrary driver defects as unavailability", async () => {
    const defect = new Error("driver defect")
    const driver = { capabilities: strictCapabilities, consume: () => { throw defect }, name: "defect" }
    const allow = createRateLimiter({ driver, failure: "allow", limit: 1, window: "1m" })
    const deny = createRateLimiter({ driver, failure: "deny", limit: 1, window: "1m" })

    await expect(allow.consume({ key: "user" })).rejects.toBe(defect)
    await expect(deny.consume({ key: "user" })).rejects.toBe(defect)
  })
})
