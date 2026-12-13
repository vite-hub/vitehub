import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { byteRangeBounds } from "../src/internal/byte-range.ts"

it("requests inclusive bounds only when a byte slice is nonempty (#6948)", () => {
  fc.assert(fc.property(
    fc.uint8Array(),
    fc.nat({ max: 100 }),
    fc.oneof(fc.constant(0), fc.nat({ max: 100 })),
    (bytes, offset, length) => {
      const expected = bytes.slice(offset, offset + length)
      const bounds = byteRangeBounds({ offset, length }, bytes.length)
      if (!expected.length) expect(bounds).toBeUndefined()
      else expect(bounds).toEqual({ start: offset, end: offset + expected.length - 1 })
    },
  ), propertyRuns())
})
