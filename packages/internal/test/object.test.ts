import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"

import { isObject, isPlainArray, isPlainObject, isPlainRecord, isRecord, isRecordOrFunction } from "../src/object.ts"

class Point {
  x = 1
}

const cases: [name: string, value: unknown, record: boolean, recordOrFunction: boolean, plainRecord: boolean][] = [
  ["object literal", { a: 1 }, true, true, true],
  ["null prototype", Object.create(null), true, true, true],
  ["class instance", new Point(), true, true, false],
  ["date", new Date(0), true, true, false],
  ["array", [], false, false, false],
  ["function", () => {}, false, true, false],
  ["null", null, false, false, false],
  ["undefined", undefined, false, false, false],
  ["string", "a", false, false, false],
  ["number", 1, false, false, false],
]

describe("object guards", () => {
  it.each(cases)("%s", (_name, value, record, recordOrFunction, plainRecord) => {
    expect(isRecord(value)).toBe(record)
    expect(isPlainObject(value)).toBe(record)
    expect(isRecordOrFunction(value)).toBe(recordOrFunction)
    expect(isPlainRecord(value)).toBe(plainRecord)
  })
})

describe("isObject", () => {
  it.each([[{}, true], [[], true], [new Date(0), true], [() => {}, false], [null, false], ["a", false]])("%s", (value, expected) => {
    expect(isObject(value)).toBe(expected)
  })
})

describe("plain values from another realm", () => {
  it("accepts object literals, null-prototype objects and arrays", () => {
    expect(isPlainRecord(runInNewContext("({ a: [1] })"))).toBe(true)
    expect(isPlainRecord(runInNewContext("Object.create(null)"))).toBe(true)
    expect(isPlainArray(runInNewContext("[1, { a: 2 }]"))).toBe(true)
  })

  it("rejects class instances, built-ins and array subclasses", () => {
    for (const expression of ["new (class Point {})()", "Object.create({})", "new Date(0)", "new Map()", "new (class List extends Array {})()"]) {
      const value = runInNewContext(expression)
      expect(isPlainRecord(value)).toBe(false)
      expect(isPlainArray(value)).toBe(false)
    }
  })

  it("rejects an instance whose constructor is named Object", () => {
    const value = runInNewContext(`
      const User = class Object {}
      Object.setPrototypeOf(User.prototype, null)
      new User()
    `)
    expect(isPlainRecord(value)).toBe(false)
  })

  it("rejects an array with a custom prototype and a constructor named Array", () => {
    const value = runInNewContext(`
      const List = function Array() {}
      List.prototype = []
      List.prototype.constructor = List
      Object.setPrototypeOf([], List.prototype)
    `)
    expect(isPlainArray(value)).toBe(false)
  })
})

describe("plain records", () => {
  it("does not run a constructor getter on the prototype", () => {
    let reads = 0
    const prototype = Object.create(null, { constructor: { get: () => { reads += 1; return Object } } })
    expect(isPlainRecord(Object.create(prototype))).toBe(false)
    expect(reads).toBe(0)
  })
})
