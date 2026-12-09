import { describe, expect, it } from "vitest"

import { isNonRetryableQueueError } from "../src/internal/delivery-error.ts"

describe("isNonRetryableQueueError", () => {
  it("fails a job at once when its error says `isRetryable: false`", () => {
    expect(isNonRetryableQueueError(Object.assign(new Error("package missing"), { isRetryable: false }))).toBe(true)
  })

  it.each([new Error("handler failed"), Object.assign(new Error("handler failed"), { isRetryable: true }), "text", undefined])("retries %s", (error) => {
    expect(isNonRetryableQueueError(error)).toBe(false)
  })
})
