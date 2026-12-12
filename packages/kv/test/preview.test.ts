import vm from "node:vm"

import { expect, it } from "vitest"

import { previewKVValue } from "../src/runtime/preview.ts"

it.each([9007199254740993n, { nested: [42n] }, new Date("2026-01-01"), new Map([["role", "admin"]]), new Set([1]), new Uint8Array([1, 2]), { nested: undefined }, [undefined], Number.NaN, Number.POSITIVE_INFINITY, -0])("keeps a lossy native preview read-only: %s", value => {
  expect(previewKVValue(value)).toMatchObject({ editable: false })
})

it.each(["hello", 42, false, null, { nested: [1, "hello", null] }])("allows editing JSON values without changing their type or value: %j", value => {
  const preview = previewKVValue(value)
  expect(preview.editable).toBe(true)
  expect(preview.type === "string" ? preview.value : JSON.parse(preview.value)).toEqual(value)
})

it.each(["object", "array"])("keeps shared references in an %s read-only", shape => {
  const shared = { enabled: true }
  const value = shape === "array" ? [shared, shared] : { first: shared, second: shared }
  expect(previewKVValue(value)).toMatchObject({ editable: false, format: "json", value: JSON.stringify(value, null, 2) })
})

it("keeps circular references read-only", () => {
  const value: { self?: unknown } = {}
  value.self = value
  expect(previewKVValue(value)).toMatchObject({ editable: false, format: "text" })
})

it("keeps truncated previews read-only", () => {
  expect(previewKVValue("a".repeat(256 * 1024 + 1))).toMatchObject({ editable: false, truncated: true })
})

it("keeps JSON values from another JavaScript realm editable, but not array subclasses", () => {
  expect(previewKVValue(vm.runInNewContext("({ tags: [\"a\"], count: 1 })"))).toEqual(previewKVValue({ tags: ["a"], count: 1 }))
  expect(previewKVValue(vm.runInNewContext("({ tags: new (class List extends Array {})() })"))).toMatchObject({ editable: false })
})

it("previews byte arrays from another JavaScript realm as bytes", () => {
  const value = vm.runInNewContext("new Uint8Array([0, 127, 255])")
  expect(value).not.toBeInstanceOf(Uint8Array)
  expect(previewKVValue(value)).toEqual({ editable: false, format: "text", type: "bytes", value: "007fff" })
})
