import { describe, expect, it } from "vitest"

import { durableObjectRateLimitDriver } from "../src/drivers/durable-object.ts"
import { kvRateLimitDriver } from "../src/drivers/kv.ts"
import { memoryRateLimitDriver } from "../src/drivers/memory.ts"

import { memoryDurableObjects } from "./fixtures/memory-durable-object.ts"

import type { RateLimitKVStorage } from "../src/drivers/kv.ts"
import type { RateLimitDriverInput } from "../src/types.ts"

function input(overrides: Partial<RateLimitDriverInput>): RateLimitDriverInput {
  return { algorithm: "fixed-window", cost: 1, key: "user", limit: 10, name: "api", windowMs: 60_000, ...overrides }
}

function fakeKV(): RateLimitKVStorage {
  const values = new Map<string, number>()
  return {
    async get(key) {
      return [undefined, values.get(key) ?? null]
    },
    async increment(key, { by = 1 }) {
      const value = (values.get(key) ?? 0) + by
      values.set(key, value)
      return [undefined, value]
    },
  }
}

describe("driver edges", () => {
  it("peeks an empty sliding window after the last refund", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1_000 })
    const request = input({ algorithm: "sliding-window" })
    const [, result] = await driver.consume(request)
    await driver.refund({ ...request, token: result!.refundToken! })
    expect(await driver.peek(request)).toEqual([undefined, { used: 0 }])
  })

  it("counts only live sliding costs after a refund, a refusal and a partial expiry", async () => {
    let clock = 1_000
    const driver = memoryRateLimitDriver({ now: () => clock })
    const request = input({ algorithm: "sliding-window", cost: 4 })
    await driver.consume(request)
    clock = 2_000
    const [, second] = await driver.consume({ ...request, cost: 2 })
    clock = 3_000
    await driver.consume(request)
    await driver.refund({ ...request, cost: 2, token: second!.refundToken! })
    expect(await driver.consume({ ...request, cost: 7 })).toMatchObject([undefined, { allowed: false, retryAfter: 60, used: 8 }])
    clock = 61_000
    expect(await driver.peek(request)).toEqual([undefined, { remaining: 6, resetAt: 63_000, used: 4 }])
    expect(await driver.consume({ ...request, cost: 7 })).toMatchObject([undefined, { allowed: false, resetAt: 63_000, retryAfter: 2, used: 4 }])
    expect(await driver.consume(request)).toMatchObject([undefined, { allowed: true, remaining: 2, used: 8 }])
    clock = 63_000
    expect(await driver.consume(request)).toMatchObject([undefined, { allowed: true, resetAt: 121_000, used: 8 }])
  })

  it("expires a hit recorded after the clock moved back even when the first hit is still live", async () => {
    let clock = 2_000
    const driver = memoryRateLimitDriver({ now: () => clock })
    const request = input({ algorithm: "sliding-window" })
    await driver.consume(request)
    clock = 1_000
    await driver.consume({ ...request, cost: 5 })
    clock = 3_000
    await driver.consume(request)
    clock = 61_000
    expect(await driver.peek(request)).toEqual([undefined, { remaining: 8, resetAt: 62_000, used: 2 }])
  })

  it("never reports negative remaining in a refusal", async () => {
    const driver = memoryRateLimitDriver({ now: () => 1_000 })
    await driver.consume(input({ cost: 8, limit: 10 }))
    const [, result] = await driver.consume(input({ cost: 1, limit: 5 }))
    expect(result).toMatchObject({ allowed: false, remaining: 0 })
  })

  it("gives a retry time that admits the next call in the kv sliding window", async () => {
    let clock = 120_000
    const driver = kvRateLimitDriver({ now: () => clock, storage: fakeKV() })
    const request = input({ algorithm: "sliding-window" })
    await driver.consume(input({ algorithm: "sliding-window", cost: 10 }))
    clock = 180_000 + 1_000
    const [, refused] = await driver.consume(request)
    expect(refused).toMatchObject({ allowed: false })
    clock += refused!.retryAfter! * 1_000
    expect(await driver.consume(request)).toMatchObject([undefined, { allowed: true }])
  })

  it.each([[1, 1], [999, 1], [1_000, 1], [1_001, 2], [2_500, 3]])("rounds a refusal %i ms before reset to %i seconds", async (wait, expected) => {
    const now = () => 120_000 - wait
    const request = input({ limit: 1 })
    for (const driver of [
      kvRateLimitDriver({ now, storage: fakeKV() }),
      memoryRateLimitDriver({ now }),
      durableObjectRateLimitDriver({ binding: memoryDurableObjects(now) }),
    ]) {
      await driver.consume(request)
      expect(await driver.consume(request)).toMatchObject([undefined, { allowed: false, retryAfter: expected }])
    }
  })

  it("reads remaining from admitted cost in the kv peek", async () => {
    const driver = kvRateLimitDriver({ now: () => 120_000, storage: fakeKV() })
    const request = input({ limit: 5 })
    await driver.consume({ ...request, cost: 4 })
    await driver.consume({ ...request, cost: 2 })
    expect(await driver.peek(request)).toMatchObject([undefined, { remaining: 1 }])
  })

  it("keeps sliding-window counts exact across compaction and distinct name/key splits", async () => {
    let clock = 10_000
    const driver = memoryRateLimitDriver({ now: () => clock })
    const request = input({ algorithm: "sliding-window", limit: 100, windowMs: 1_000 })
    for (let i = 0; i < 200; i++) {
      clock += 10
      const [, result] = await driver.consume(request)
      expect(result?.allowed).toBe(true)
    }
    expect(await driver.peek(request)).toMatchObject([undefined, { used: 100, remaining: 0 }])
    await driver.consume(input({ name: "a:b", key: "c", limit: 1 }))
    const [, distinct] = await driver.consume(input({ name: "a", key: "b:c", limit: 1 }))
    expect(distinct?.allowed).toBe(true)
  })
})
