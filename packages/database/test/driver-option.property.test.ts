import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { assertDatabaseOptionsDriver } from "../src/config.ts"

const invalidDriver = fc.oneof(
  fc.constantFrom("libsql", "postgres", "Cloudflare", "cloudflare ", "", "sqlite"),
  fc.string({ maxLength: 8 }),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant({}),
  fc.constant([]),
)

describe("database.driver option (#4745)", () => {
  it("accepts cloudflare and tells d1 users how to rename it", () => {
    expect(() => assertDatabaseOptionsDriver({ driver: "cloudflare" })).not.toThrow()
    expect(() => assertDatabaseOptionsDriver({ driver: "d1" })).toThrow(expect.objectContaining({
      code: "DATABASE_UNKNOWN_DRIVER",
      why: expect.stringContaining("renamed this driver to \"cloudflare\""),
      fix: expect.stringContaining("npx @vite-hub/codemods driver-key"),
    }))
  })

  it("names other invalid driver values in a catalog error", () => {
    fc.assert(fc.property(invalidDriver.filter(value => value !== "d1"), (value) => {
      expect(() => assertDatabaseOptionsDriver({ driver: value })).toThrow(expect.objectContaining({
        code: "DATABASE_UNKNOWN_DRIVER",
        why: expect.stringContaining(`\`database.driver\` ${JSON.stringify(value)} is not a Database driver`),
      }))
    }), propertyRuns())
  })

  it("accepts a disabled or empty option, and an option without a driver", () => {
    fc.assert(fc.property(fc.oneof(fc.constant(false as const), fc.constant(undefined), fc.dictionary(fc.constantFrom("connection", "name"), fc.string())), (options) => {
      expect(() => assertDatabaseOptionsDriver(options)).not.toThrow()
    }), propertyRuns())
  })
})
