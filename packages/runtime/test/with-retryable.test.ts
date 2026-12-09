import { describe, expect, expectTypeOf, it } from "vitest"

import { defineErrors, withRetryable } from "../src/index.ts"

const errors = defineErrors({
  codes: { DEMO_FAILED: { fix: "Run it again.", why: "The demo failed." } },
  docs: "https://vitehub.dev/docs/demo/diagnostics",
})

describe("withRetryable", () => {
  it("sets an own, enumerable retryable field", () => {
    const error = withRetryable(errors.DEMO_FAILED(), true)
    expect(error.retryable).toBe(true)
    expect(Object.keys(error)).toContain("retryable")
    expect({ ...error }.retryable).toBe(true)
  })

  it("keeps retryable in the JSON form", () => {
    const error = withRetryable(errors.DEMO_FAILED(), false)
    expectTypeOf(error.toJSON().retryable).toEqualTypeOf<boolean>()
    expectTypeOf(error.toJSON().code).toEqualTypeOf<"DEMO_FAILED">()
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: "DEMO_FAILED",
      docs: "https://vitehub.dev/docs/demo/diagnostics/demo_failed",
      fix: "Run it again.",
      name: "DEMO_FAILED",
      retryable: false,
      why: "The demo failed.",
    })
  })

  it("keeps the code and the message", () => {
    const error = withRetryable(errors.DEMO_FAILED(), true)
    expect(errors.DEMO_FAILED.is(error)).toBe(true)
    expect(error.why).toBe("The demo failed.")
  })
})
