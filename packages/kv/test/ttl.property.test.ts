import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { kvWriteOptions } from "../src/errors.ts"
import { requireTtlMilliseconds } from "../src/runtime/ttl.ts"

it("preserves whole milliseconds through the driver write options", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 86_400_000 }), (ms) => {
    const { ttl } = kvWriteOptions("set", { ttl: `${ms}ms` })
    expect(requireTtlMilliseconds(ttl)).toBe(ms)
  }), propertyRuns())
})
