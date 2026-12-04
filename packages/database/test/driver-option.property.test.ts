import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { assertDatabaseOptionsDriver } from "../src/config.ts"

const driver = fc.oneof(
  fc.constantFrom("d1", "libsql", "postgres", "Cloudflare", "cloudflare ", "", "sqlite"),
  fc.string({ maxLength: 8 }),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant({}),
  fc.constant([]),
)

function codeOf(call: () => unknown) {
  try {
    call()
  }
  catch (error) {
    return error instanceof Error && "code" in error ? String(error.code) : "RAW"
  }
}

describe("database.driver option (#4745)", () => {
  it("accepts only an absent driver or \"cloudflare\", and names any other value in a catalog error", () => {
    fc.assert(fc.property(driver, (value) => {
      const accepted = value === "cloudflare"
      expect(codeOf(() => assertDatabaseOptionsDriver({ driver: value }))).toBe(accepted ? undefined : "DATABASE_UNKNOWN_DRIVER")
    }), propertyRuns())
  })

  it("accepts a disabled or empty option, and an option without a driver", () => {
    fc.assert(fc.property(fc.oneof(fc.constant(false as const), fc.constant(undefined), fc.dictionary(fc.constantFrom("connection", "name"), fc.string())), (options) => {
      expect(codeOf(() => assertDatabaseOptionsDriver(options))).toBeUndefined()
    }), propertyRuns())
  })
})
