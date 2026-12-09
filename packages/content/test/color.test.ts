import { describe, expect, it } from "vitest"

import { color } from "../src/index.ts"
import { color as collectionsColor, optional } from "../src/collections.ts"

describe("color()", () => {
  it("accepts a #rrggbb hex color in any case", () => {
    const field = color()
    expect(field["~standard"].validate("#1e90ff")).toEqual({ value: "#1e90ff" })
    expect(field["~standard"].validate("#1E90FF")).toEqual({ value: "#1E90FF" })
  })

  it("rejects other values with one plain issue", () => {
    const field = color()
    for (const value of ["1e90ff", "#1e90f", "#1e90ffaa", "#fff", "blue", "", 0, undefined]) {
      expect(field["~standard"].validate(value)).toEqual({ issues: [{ message: "Expected a hex color, such as #1e90ff." }] })
    }
  })

  it("describes a hex string with the x-vitehub-color keyword", () => {
    const schema = color()["~standard"].jsonSchema.input({ target: "draft-2020-12" })
    expect(schema).toEqual({ type: "string", pattern: "^#[0-9a-fA-F]{6}$", description: "A hex color, such as #1e90ff.", "x-vitehub-color": true })
    expect(new RegExp(String(schema.pattern)).test("#1E90ff")).toBe(true)
  })

  it("is a collections field helper that optional() can wrap", () => {
    const field = optional(collectionsColor())
    expect(field["~standard"].validate(undefined)).toEqual({ value: undefined })
    expect(field["~standard"].jsonSchema.output({ target: "draft-2020-12" })["x-vitehub-color"]).toBe(true)
  })
})
