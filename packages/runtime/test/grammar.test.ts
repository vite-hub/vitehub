import { describe, expect, it } from "vitest"

import { idPattern, isFinalRunStatus, isValidId, normalizeRetries, retryDelayMs, runStatuses } from "../src/grammar.ts"

describe("normalizeRetries()", () => {
  it("fills in the defaults", () => {
    expect(normalizeRetries(undefined)).toEqual({ backoff: "exponential", delayMs: 10_000, limit: 3 })
    expect(normalizeRetries({ limit: 0 })).toEqual({ backoff: "exponential", delayMs: 10_000, limit: 0 })
  })

  it("reads every option", () => {
    expect(normalizeRetries({ backoff: "linear", delay: "30s", limit: 5, maxDelay: "5m" })).toEqual({ backoff: "linear", delayMs: 30_000, limit: 5, maxDelayMs: 300_000 })
  })

  it.each([
    [{ limit: -1 }, "retries.limit"],
    [{ limit: 1.5 }, "retries.limit"],
    [{ backoff: "fibonacci" }, "retries.backoff"],
    [{ attempts: 3 }, "retries.attempts"],
    [[], "retries"],
  ])("rejects %j with RUNTIME_RETRIES_INVALID and names %s", (retries, option) => {
    expect(() => normalizeRetries(retries as never)).toThrow(expect.objectContaining({
      code: "RUNTIME_RETRIES_INVALID",
      why: expect.stringContaining(`\`${option}\``),
    }))
  })

  it("rejects a number duration with the fix and names the option", () => {
    expect(() => normalizeRetries({ delay: 5_000 } as never, "step.retries")).toThrow(expect.objectContaining({
      code: "RUNTIME_DURATION_INVALID",
      fix: expect.stringContaining("\"5s\""),
      why: expect.stringContaining("`step.retries.delay`"),
    }))
  })
})

describe("retryDelayMs()", () => {
  it("grows the wait as the backoff says, and caps it at maxDelay", () => {
    const wait = (backoff: "constant" | "linear" | "exponential", maxDelayMs?: number) =>
      [1, 2, 3, 4].map(retry => retryDelayMs({ backoff, delayMs: 1_000, limit: 4, ...(maxDelayMs === undefined ? {} : { maxDelayMs }) }, retry))
    expect(wait("constant")).toEqual([1_000, 1_000, 1_000, 1_000])
    expect(wait("linear")).toEqual([1_000, 2_000, 3_000, 4_000])
    expect(wait("exponential")).toEqual([1_000, 2_000, 4_000, 8_000])
    expect(wait("exponential", 3_000)).toEqual([1_000, 2_000, 3_000, 3_000])
  })
})

describe("the id rule", () => {
  it.each(["a", "run_1", "_x", "A-b-C", "1".repeat(100)])("accepts %j", (id) => {
    expect(isValidId(id)).toBe(true)
  })

  it.each(["", "-a", "a b", "a/b", "é", "1".repeat(101), 1, null])("rejects %j", (id) => {
    expect(isValidId(id)).toBe(false)
  })

  it("is the Workflow run id rule", () => {
    expect(idPattern.source).toBe("^\\w[\\w-]{0,99}$")
  })
})

describe("run statuses", () => {
  it("names the final statuses", () => {
    expect(runStatuses.filter(isFinalRunStatus)).toEqual(["completed", "failed", "cancelled"])
    expect(isFinalRunStatus("unknown")).toBe(false)
  })
})
