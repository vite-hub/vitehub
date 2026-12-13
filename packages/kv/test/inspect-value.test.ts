import vm from "node:vm"

import { describe, expect, it, vi } from "vitest"

import { inspectKVValue } from "../src/runtime/inspect-value.ts"

describe("KV inspection values", () => {
  it("returns JSON data independently from the stored value", () => {
    const shared = { count: 9007199254740993n }
    const value = { first: shared, second: shared }
    const inspected = inspectKVValue(value)
    expect(inspected).toEqual({ type: "object", value: { first: { count: "9007199254740993" }, second: { count: "9007199254740993" } } })
    expect(inspected?.value).not.toBe(value)
    expect(inspectKVValue(null)).toEqual({ type: "null", value: null })
    expect(inspectKVValue(new Uint8Array([0, 127, 255]))).toEqual({ encoding: "base64", type: "bytes", value: "AH//" })
  })

  it("preserves nested JSON primitives and null-prototype records", () => {
    const value = {
      values: [null, true, false, "", "text", 0, -1, 1.5, Number.MAX_VALUE],
    }
    Object.setPrototypeOf(value, null)
    expect(inspectKVValue(value)).toEqual({ type: "object", value: { values: value.values } })
  })

  it.each([NaN, -Infinity, Symbol("value"), () => {}, Object(1), Object("text"), Object(false)])("rejects unsupported nested primitives and boxed values: %s", (value) => {
    expect(inspectKVValue({ value })).toBeUndefined()
  })

  it.each([0, 1, 2, 3, 65_535, 65_536, 65_537])("encodes a %i-byte subarray with standard Base64 padding", (length) => {
    const source = Uint8Array.from({ length: length + 17 }, (_, index) => index % 256)
    const value = source.subarray(7, 7 + length)
    expect(inspectKVValue(value)).toEqual({
      encoding: "base64",
      type: "bytes",
      value: Buffer.from(value).toString("base64"),
    })
  })

  it("recognizes byte arrays from another JavaScript realm", () => {
    const value = vm.runInNewContext("new Uint8Array([0, 127, 255])")
    expect(value).not.toBeInstanceOf(Uint8Array)
    expect(inspectKVValue(value)).toEqual({ encoding: "base64", type: "bytes", value: "AH//" })
  })

  it("inspects JSON objects and arrays from another JavaScript realm", () => {
    expect(inspectKVValue(vm.runInNewContext("({ tags: [\"a\"], count: 1 })"))).toEqual({ type: "object", value: { tags: ["a"], count: 1 } })
  })

  it("encodes bytes without running a custom iterator", () => {
    const value = new Uint8Array([0, 127, 255])
    const iterator = vi.fn(() => { throw new Error("hostile iterator") })
    Object.defineProperty(value, Symbol.iterator, { get: iterator })

    expect(inspectKVValue(value)).toEqual({ encoding: "base64", type: "bytes", value: "AH//" })
    expect(iterator).not.toHaveBeenCalled()
  })

  it("rejects sparse arrays even when an extra property masks the hole", () => {
    const sparse = ["first", "second", "third"]
    Reflect.deleteProperty(sparse, "1")
    const stored = structuredClone(Object.assign(sparse, { label: "retained" }))
    expect(inspectKVValue(stored)).toBeUndefined()
  })

  it("rejects values JSON would lose while allowing shared references", () => {
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    const sparse = ["first", "second", "third"]
    Reflect.deleteProperty(sparse, "1")
    for (const value of [cyclic, undefined, -0, Number.POSITIVE_INFINITY, sparse, { nested: new Uint8Array([1]) }]) {
      expect(inspectKVValue(value)).toBeUndefined()
    }
    const shared = { entry: "kept" }
    expect(inspectKVValue([shared, shared])).toEqual({ type: "array", value: [{ entry: "kept" }, { entry: "kept" }] })
  })
})
