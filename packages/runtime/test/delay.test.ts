import { runInNewContext } from "node:vm"

import { describe, expect, it } from "vitest"

import { parseDelay } from "../src/duration.ts"

describe("parseDelay()", () => {
  it("reads a duration as the wait in milliseconds", () => {
    expect(parseDelay("5m")).toBe(300_000)
    expect(parseDelay("0s")).toBe(0)
  })

  it("reads a Date as the wait from now, and a Date in the past as 0", () => {
    expect(parseDelay(new Date(10_500), { now: 10_000 })).toBe(500)
    expect(parseDelay(new Date(9_000), { now: 10_000 })).toBe(0)
  })

  it("reads a Date from another realm", () => {
    const date: Date = runInNewContext("new Date(2_000)")
    expect(parseDelay(date, { now: 1_000 })).toBe(1_000)
  })

  it("rejects a bare number with the fix in its old unit", () => {
    expect(() => parseDelay(60 as never, { option: "delay", legacyUnit: "s" })).toThrow(expect.objectContaining({
      code: "RUNTIME_DURATION_INVALID",
      fix: expect.stringContaining("60 seconds is \"1m\""),
      why: expect.stringContaining("`delay`"),
    }))
    expect(() => parseDelay(60 as never, { option: "delay" })).toThrow(expect.objectContaining({ fix: expect.stringContaining("60 milliseconds is \"60ms\"") }))
  })

  it("rejects an invalid Date and a time that a Date cannot hold with RUNTIME_DELAY_INVALID", () => {
    expect(() => parseDelay(new Date(Number.NaN), { option: "delay" })).toThrow(expect.objectContaining({
      code: "RUNTIME_DELAY_INVALID",
      why: expect.stringContaining("`delay` is an invalid Date"),
    }))
    expect(() => parseDelay("300000 weeks", { now: 8_640_000_000_000_000 - 1 })).toThrow(expect.objectContaining({ code: "RUNTIME_DELAY_INVALID" }))
  })
})
