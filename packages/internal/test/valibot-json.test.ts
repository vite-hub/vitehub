import * as v from "valibot"
import { describe, expect, it } from "vitest"

import { standardJsonSchema } from "../src/standard-schema.ts"
import { jsonRecord, openJsonObject, withValibotJsonSchema } from "../src/valibot.ts"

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

  it("memoizes JSON Schema conversion per schema, target, and direction", () => {
    const base = v.object({ count: v.pipe(v.string(), v.transform(Number)) })
    const wrapped = withValibotJsonSchema(base)
    const first = standardJsonSchema(wrapped, "input", "draft-2020-12")
    const second = standardJsonSchema(wrapped, "input", "draft-2020-12")
    const draft07 = standardJsonSchema(wrapped, "input", "draft-07")
    const output = standardJsonSchema(wrapped, "output", "draft-2020-12")
    expect(first).toBe(second)
    expect(draft07).not.toBe(first)
    expect(draft07?.$schema).toBe("http://json-schema.org/draft-07/schema#")
    expect(output).not.toBe(first)
    expect(standardJsonSchema(withValibotJsonSchema(base), "input", "draft-2020-12")).toBe(first)
  })
})
