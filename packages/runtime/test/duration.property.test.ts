import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { duration, propertyRuns } from "../../internal/test-utils/property.ts"
import { parseDelay, parseDuration } from "../src/index.ts"

function durationError(run: () => unknown): { fix: unknown, code: unknown } {
  try {
    run()
  }
  catch (error) {
    return { code: Reflect.get(Object(error), "code"), fix: Reflect.get(Object(error), "fix") }
  }
  throw new Error("parseDuration() did not throw.")
}

describe("parseDuration() properties", () => {
  it("reads every duration string as its milliseconds", () => {
    fc.assert(fc.property(duration, fc.constantFrom("", " ", "\t"), ({ milliseconds, text }, pad) => {
      expect(parseDuration(`${pad}${text}${pad}` as never)).toBe(milliseconds)
    }), propertyRuns())
  })

  it("suggests a duration string that means the same time as a bare number in its legacy unit (#4962)", () => {
    const sizes = { ms: 1, s: 1_000 } as const
    fc.assert(fc.property(fc.nat({ max: 10_000_000 }), fc.constantFrom("ms", "s"), (amount, legacyUnit: "ms" | "s") => {
      const error = durationError(() => parseDuration(amount as never, "delay", undefined, legacyUnit))
      expect(error.code).toBe("RUNTIME_DURATION_INVALID")
      const unitName = legacyUnit === "s" ? "seconds" : "milliseconds"
      expect(error.fix).toEqual(expect.stringContaining(`${amount} ${unitName} is "`))
      const suggestion = /is "([^"]+)"\.$/.exec(String(error.fix))?.[1]
      expect(parseDuration(suggestion as never)).toBe(amount * sizes[legacyUnit])
    }), propertyRuns())
  })
})

describe("parseDelay() properties", () => {
  it("reads every duration string as the same milliseconds as parseDuration()", () => {
    fc.assert(fc.property(duration, ({ milliseconds, text }) => {
      expect(parseDelay(text as never, { now: 0 })).toBe(milliseconds)
    }), propertyRuns())
  })

  it("reads a Date as the wait from now, and a Date in the past as 0", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 4e15 }), fc.integer({ min: -1e12, max: 1e12 }), (now, offset) => {
      expect(parseDelay(new Date(now + offset), { now })).toBe(Math.max(0, offset))
    }), propertyRuns())
  })

  it("gives the fix of a bare number in its legacy unit", () => {
    fc.assert(fc.property(fc.nat({ max: 10_000_000 }), fc.constantFrom("ms", "s"), (amount, legacyUnit: "ms" | "s") => {
      const error = durationError(() => parseDelay(amount as never, { legacyUnit, option: "delay" }))
      expect(error.code).toBe("RUNTIME_DURATION_INVALID")
      const suggestion = /is "([^"]+)"\.$/.exec(String(error.fix))?.[1]
      expect(parseDelay(suggestion as never, { now: 0 })).toBe(amount * (legacyUnit === "s" ? 1_000 : 1))
    }), propertyRuns())
  })
})
