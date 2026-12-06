import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { duration, propertyRuns } from "../../internal/test-utils/property.ts"
import { parseDuration } from "../src/index.ts"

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

  it("suggests a duration string that means the same time as a bare number of milliseconds (#4962)", () => {
    fc.assert(fc.property(fc.nat({ max: 10_000_000 }), (amount) => {
      const error = durationError(() => parseDuration(amount as never, "delay"))
      expect(error.code).toBe("RUNTIME_DURATION_INVALID")
      expect(error.fix).toEqual(expect.stringContaining(`${amount} milliseconds is "`))
      const suggestion = /is "([^"]+)"\.$/.exec(String(error.fix))?.[1]
      expect(parseDuration(suggestion as never)).toBe(amount)
    }), propertyRuns())
  })
})
