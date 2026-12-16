import { describe, expect, it } from "vitest"

import { detachString } from "../src/strings.ts"

describe("detachString", () => {
  it("returns an equal string for empty, ASCII, Unicode, and sliced values", () => {
    expect(detachString("")).toBe("")
    expect(detachString("/docs/kv")).toBe("/docs/kv")
    expect(detachString("café 🚀")).toBe("café 🚀")

    const parent = `${"a".repeat(200_000)}/docs/getting-started/installation`
    const sliced = parent.slice(200_000)
    expect(detachString(sliced)).toBe("/docs/getting-started/installation")
  })
})
