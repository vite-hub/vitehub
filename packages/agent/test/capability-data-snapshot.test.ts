import { describe, expect, it } from "vitest"
import { capabilityDataEqual, snapshotCapabilityData } from "../src/internal/capability-data-snapshot.ts"

describe("capability data snapshots", () => {
  it("tracks cyclic collections containing functions and URLs", () => {
    const url = new URL("https://example.test/initial")
    const map = new Map<unknown, unknown>()
    const set = new Set([map])
    const value = { map, set, callback: () => 1 }
    map.set(url, value)
    map.set(value.callback, set)

    const snapshot = snapshotCapabilityData(value)
    expect(capabilityDataEqual(value, snapshot)).toBe(true)
    url.pathname = "/changed"
    expect(capabilityDataEqual(value, snapshot)).toBe(false)
    url.pathname = "/initial"
    map.delete(value.callback)
    expect(capabilityDataEqual(value, snapshot)).toBe(false)
    map.set(value.callback, set)
    set.clear()
    expect(capabilityDataEqual(value, snapshot)).toBe(false)
  })

  it("tracks array length and symbol and non-enumerable fields", () => {
    const key = Symbol("field")
    const list = [1]
    const record = { [key]: 1 }
    Object.defineProperty(list, "extra", { value: 1, writable: true })
    const value = { list, record }
    const snapshot = snapshotCapabilityData(value)
    expect(capabilityDataEqual(value, snapshot)).toBe(true)
    list.length = 5
    expect(capabilityDataEqual(value, snapshot)).toBe(false)
    list.length = 1
    Reflect.set(list, "extra", 2)
    expect(capabilityDataEqual(value, snapshot)).toBe(false)
    Reflect.set(list, "extra", 1)
    record[key] = 2
    expect(capabilityDataEqual(value, snapshot)).toBe(false)
  })

  it.each([
    [{}, new Date(0)],
    [Object(1), Object(2)],
    [new ArrayBuffer(4), new Uint8Array(4)],
    [new Uint8Array(4), new ArrayBuffer(4)],
    [new Uint8Array(4), new Uint16Array(2)],
  ])("detects replacement of nested %s with %s", (before, after) => {
    const value = { nested: before }
    const snapshot = snapshotCapabilityData(value)
    expect(capabilityDataEqual(value, snapshot)).toBe(true)
    value.nested = after
    expect(capabilityDataEqual(value, snapshot)).toBe(false)
  })

  it.each([
    ["raw buffer", (buffer: SharedArrayBuffer) => buffer],
    ["typed array", (buffer: SharedArrayBuffer) => new Uint8Array(buffer, 1, 1)],
    ["DataView", (buffer: SharedArrayBuffer) => new DataView(buffer, 1, 1)],
  ])("tracks changes to shared bytes in a %s", (_kind, makeValue) => {
    const buffer = new SharedArrayBuffer(3)
    const value = { nested: makeValue(buffer) }
    const snapshot = snapshotCapabilityData(value)
    expect(capabilityDataEqual(value, snapshot)).toBe(true)
    new Uint8Array(buffer)[1] = 9
    expect(capabilityDataEqual(value, snapshot)).toBe(false)
  })

  it.each([
    { name: "Uint8Array", makeView: (buffer: ArrayBuffer) => new Uint8Array(buffer) },
    { name: "DataView", makeView: (buffer: ArrayBuffer) => new DataView(buffer) },
  ])("tracks detachment of a $name even with no visible bytes", ({ makeView }) => {
    const buffer = new ArrayBuffer(0)
    const view = makeView(buffer)
    const snapshot = snapshotCapabilityData(view)

    structuredClone(buffer, { transfer: [buffer] })

    expect(capabilityDataEqual(view, snapshot)).toBe(false)
    expect(capabilityDataEqual(view, snapshotCapabilityData(view))).toBe(true)
  })
})
