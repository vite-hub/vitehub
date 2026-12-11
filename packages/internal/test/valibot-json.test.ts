import * as v from "valibot"
import { describe, expect, it } from "vitest"

import { jsonRecord, openJsonObject } from "../src/valibot.ts"

describe("JSON boundary schemas", () => {
  it("keeps valid dictionary keys and validates their values", () => {
    const schema = jsonRecord(v.string())
    const input: unknown = JSON.parse('{"prototype":"first","constructor":"second","__proto__":{"ignored":true}}')
    const parsed = v.parse(schema, input)
    expect(Object.entries(parsed)).toEqual([["prototype", "first"], ["constructor", "second"]])
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype)
    expect(v.safeParse(schema, { constructor: 42 }).success).toBe(false)
    expect(v.safeParse(schema, []).success).toBe(false)
  })

  it("merges validated fields with other own fields", () => {
    const schema = openJsonObject({ count: v.pipe(v.string(), v.transform(Number)) })
    const input: unknown = JSON.parse('{"prototype":true,"constructor":false,"count":"2","__proto__":{"ignored":true}}')
    expect(Object.entries(v.parse(schema, input))).toEqual([["prototype", true], ["constructor", false], ["count", 2]])
    expect(v.safeParse(schema, { count: 2 }).success).toBe(false)
  })
})
