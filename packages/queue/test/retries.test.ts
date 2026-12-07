import { describe, expect, it } from "vitest"

import { queueRetryPolicy } from "../src/internal/retries.ts"

describe("queueRetryPolicy", () => {
  it("defaults to 3 retries after 10, 20, and 40 seconds, like Workflow steps", () => {
    const policy = queueRetryPolicy(undefined)
    expect(policy.limit).toBe(3)
    expect([1, 2, 3].map(policy.delayMs)).toEqual([10_000, 20_000, 40_000])
  })

  it("keeps a constant delay and caps every delay at 12 hours", () => {
    expect([1, 5].map(queueRetryPolicy({ backoff: "constant", delay: "1m" }).delayMs)).toEqual([60_000, 60_000])
    expect(queueRetryPolicy({ delay: "1h", limit: 100 }).delayMs(20)).toBe(12 * 60 * 60 * 1000)
  })

  it("grows a linear delay by the first delay after each retry", () => {
    expect([1, 2, 3].map(queueRetryPolicy({ backoff: "linear", delay: "10s" }).delayMs)).toEqual([10_000, 20_000, 30_000])
  })

  it("stops the backoff at maxDelay, and still at 12 hours", () => {
    expect([1, 2, 3, 4, 5].map(queueRetryPolicy({ delay: "10s", maxDelay: "30s" }).delayMs)).toEqual([10_000, 20_000, 30_000, 30_000, 30_000])
    expect([1, 2].map(queueRetryPolicy({ backoff: "constant", delay: "1m", maxDelay: "20s" }).delayMs)).toEqual([20_000, 20_000])
    expect(queueRetryPolicy({ delay: "1h", maxDelay: "1d" }).delayMs(20)).toBe(12 * 60 * 60 * 1000)
  })
})
