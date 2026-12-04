import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { crossRealmError, crossRealmValue, propertyRuns } from "../../internal/test-utils/property.ts"
import { runtimeErrorDiagnostics } from "../src/error-diagnostics.ts"
import { ViteHubError } from "../src/errors.ts"
import { toResponse } from "../src/response.ts"

const hidden = runtimeErrorDiagnostics.RUNTIME_HIDDEN_ERROR()
const hiddenBody = { code: hidden.code, why: hidden.why, fix: hidden.fix }

const plainError = fc.oneof(
  crossRealmError,
  fc.tuple(fc.string({ unit: "binary" }), fc.constantFrom(Error, TypeError, RangeError)).map(([message, Kind]) => new Kind(message)),
  fc.tuple(fc.string(), fc.integer({ min: 400, max: 599 })).map(([message, status]) => Object.assign(new Error(message), { code: "FOREIGN_CODE", status })),
)

function isForeignError(value: unknown): boolean {
  return typeof value === "object" && value !== null && Object.prototype.toString.call(value) === "[object Error]"
}

describe("toResponse() properties", () => {
  it("answers any other Error with 500 and only the public hidden-error body (#4964)", async () => {
    await fc.assert(fc.asyncProperty(plainError, async (error) => {
      const response = toResponse(error)
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual(hiddenBody)
    }), propertyRuns())
  })

  it("never throws on a value from another realm, and hides a foreign Error (#4964)", async () => {
    await fc.assert(fc.asyncProperty(crossRealmValue, async (value) => {
      const response = toResponse(value)
      if (!isForeignError(value)) return
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual(hiddenBody)
    }), propertyRuns())
  })

  it("answers the status of a ViteHubError from 400 to 599, and 500 for any other status (#6045)", async () => {
    const status = fc.oneof(fc.integer({ min: 400, max: 599 }), fc.integer({ min: -1_000, max: 2_000 }), fc.double(), fc.string())
    await fc.assert(fc.asyncProperty(status, fc.string({ minLength: 1, maxLength: 64 }), async (value, message) => {
      const error = Object.defineProperty(new ViteHubError("EXAMPLE_CONFLICT", message), "status", { value })
      const response = toResponse(error)
      const valid = typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599
      expect(response.status).toBe(valid ? value : 500)
      expect(await response.json()).toEqual({ code: "EXAMPLE_CONFLICT", why: message })
    }), propertyRuns())
  })
})
