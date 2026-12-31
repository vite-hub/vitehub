import { runInNewContext } from "node:vm"
import { describe, expect, it, vi } from "vitest"

import { normalizedTracePayload } from "../src/internal/trace-payload.ts"

function slowPathReference(value: unknown) {
  const wrapped = normalizedTracePayload({ value: new Map([["entry", value]]), visibility: "public" })
  if (!wrapped || wrapped.visibility !== "public") return wrapped
  const clonedMap = wrapped.value as Map<string, unknown>
  return { value: clonedMap.get("entry"), visibility: "public" as const }
}

function makeDeepObject(depth: number): Record<string, unknown> {
  let current: Record<string, unknown> = { leaf: "ok", depth }
  for (let index = 0; index < depth; index += 1) {
    current = { index, next: current }
  }
  return current
}

describe("normalizedTracePayload fast path", () => {
  it("clones primitives, plain objects, dense arrays, and bare Dates without calling structuredClone", () => {
    const cloneSpy = vi.spyOn(globalThis, "structuredClone")
    try {
      const input = {
        bigint: 42n,
        bool: true,
        created: new Date("2026-01-01T00:00:00.000Z"),
        emptyArr: [],
        emptyObj: {},
        invalidDate: new Date(Number.NaN),
        list: [1, "two", null, undefined, -0, Number.NaN, { nested: [true, false] }],
        negZero: -0,
        nil: null,
        nullProto: Object.assign(Object.create(null) as Record<string, unknown>, { id: "abc" }),
        undef: undefined,
      }
      const result = normalizedTracePayload({ value: input, visibility: "public" })
      expect(cloneSpy).not.toHaveBeenCalled()
      expect(result?.visibility).toBe("public")
      if (!result || result.visibility !== "public") throw new Error("Expected public payload.")
      const cloned = result.value as typeof input
      expect(cloned).not.toBe(input)
      expect(cloned.list).not.toBe(input.list)
      expect(cloned.created).not.toBe(input.created)
      expect(cloned.created.getTime()).toBe(input.created.getTime())
      expect(Number.isNaN(cloned.invalidDate.getTime())).toBe(true)
      expect(Object.is(cloned.negZero, -0)).toBe(true)
      expect(Object.is(cloned.list[4], -0)).toBe(true)
      expect(Number.isNaN(cloned.list[5] as number)).toBe(true)
      expect(Object.getPrototypeOf(cloned.nullProto)).toBe(Object.prototype)
      expect(cloned.nullProto).toEqual({ id: "abc" })

      input.list.push("mutated")
      expect(cloned.list).toHaveLength(7)

      for (const primitive of [undefined, null, true, false, 0, -0, Number.NaN, "text", 10n]) {
        const primitiveResult = normalizedTracePayload({ value: primitive, visibility: "public" })
        expect(primitiveResult?.visibility).toBe("public")
        if (!primitiveResult || primitiveResult.visibility !== "public") throw new Error("Expected public primitive.")
        expect(Object.is(primitiveResult.value, primitive)).toBe(true)
      }
      expect(cloneSpy).not.toHaveBeenCalled()
    }
    finally {
      cloneSpy.mockRestore()
    }
  })

  it("matches the slow-path oracle across tricky, built-in, cross-realm, and adversarial inputs", () => {
    const getter = vi.fn(() => {
      throw new Error("getter must not be invoked")
    })
    const fastProxyTrap = vi.fn(() => {
      throw new Error("proxy trap must not be invoked")
    })
    const slowProxyTrap = vi.fn(() => {
      throw new Error("slow proxy trap")
    })

    const sharedObj = { count: 1 }
    const sharedArr = [1, 2]
    const sharedDate = new Date("2026-06-01T00:00:00.000Z")
    const cyclicObj: Record<string, unknown> = { ok: true }
    cyclicObj.self = cyclicObj
    const cyclicArr: unknown[] = []
    cyclicArr.push(cyclicArr)

    const sparseWithProp = Object.assign(Array<number>(2), { unit: "ms" })
    sparseWithProp[1] = 5
    const denseWithProp = Object.assign([1, 2], { extra: "kept" })
    const denseWithSym = Object.assign([1, 2], { [Symbol("arrSym")]: 1 })
    const arrayWithNonEnumElement = [1, 2]
    Object.defineProperty(arrayWithNonEnumElement, 0, { enumerable: false, value: 1 })
    const arrayWithEnumGetter = [1]
    Object.defineProperty(arrayWithEnumGetter, 0, { enumerable: true, get: getter })
    const arrayWithNonEnumGetter = [1]
    Object.defineProperty(arrayWithNonEnumGetter, 0, { enumerable: false, get: getter })
    const arrayWithNonEnumCause = Object.defineProperty([1], "cause", { enumerable: false, value: "c" })
    const arrayWithNonEnumErrors = Object.defineProperty([1], "errors", { enumerable: false, value: [1] })
    const arrayWithObjectProto = Object.setPrototypeOf([1, 2], Object.prototype)
    class SubArray extends Array<number> {}
    const subArray = new SubArray(1, 2)
    class CustomBox {
      value = 1
    }

    const dirtyRegExp = /trace/gu
    dirtyRegExp.lastIndex = 2
    const revokedProxy = Proxy.revocable({}, {})
    revokedProxy.revoke()

    const cases: Array<[string, () => unknown]> = [
      ["undefined", () => undefined],
      ["null", () => null],
      ["boolean true", () => true],
      ["boolean false", () => false],
      ["zero", () => 0],
      ["negative zero", () => -0],
      ["NaN", () => Number.NaN],
      ["Infinity", () => Number.POSITIVE_INFINITY],
      ["string", () => "hello"],
      ["bigint", () => 12345678901234567890n],
      ["symbol", () => Symbol("s")],
      ["function", () => () => "secret"],
      ["empty object", () => ({})],
      ["empty array", () => []],
      ["flat plain object", () => ({ a: 1, b: "x", c: true, d: null, e: undefined })],
      ["null prototype object", () => Object.assign(Object.create(null) as Record<string, unknown>, { a: 1, nested: { b: 2 } })],
      ["__proto__ own data property", () => JSON.parse('{"__proto__":{"polluted":1},"ok":true}')],
      ["nested __proto__ own data property", () => JSON.parse('{"nested":{"__proto__":{"polluted":2},"ok":true}}')],
      ["null prototype with __proto__ data property", () => Object.assign(Object.create(null) as Record<string, unknown>, { ["__proto__"]: { polluted: 3 }, ok: true })],
      ["non-enumerable data property", () => Object.defineProperty({ ok: true }, "hidden", { enumerable: false, value: 123 })],
      ["non-enumerable function property", () => Object.defineProperty({ ok: true }, "fn", { enumerable: false, value: () => {} })],
      ["non-enumerable symbol property", () => Object.defineProperty({ ok: true }, Symbol("hidden"), { enumerable: false, value: 1 })],
      ["non-enumerable getter", () => Object.defineProperty({ ok: true }, "secret", { enumerable: false, get: getter })],
      ["non-enumerable cause data", () => Object.defineProperty({ ok: true }, "cause", { enumerable: false, value: "reason" })],
      ["non-enumerable cause getter", () => Object.defineProperty({ ok: true }, "cause", { enumerable: false, get: getter })],
      ["non-enumerable cause nested getter", () => Object.defineProperty({ ok: true }, "cause", { enumerable: false, value: Object.defineProperty({}, "secret", { enumerable: true, get: getter }) })],
      ["non-enumerable errors data", () => Object.defineProperty({ ok: true }, "errors", { enumerable: false, value: [1] })],
      ["non-enumerable errors getter", () => Object.defineProperty({ ok: true }, "errors", { enumerable: false, get: getter })],
      ["enumerable getter", () => Object.defineProperty({ ok: true }, "secret", { enumerable: true, get: getter })],
      ["enumerable setter only", () => Object.defineProperty({ ok: true }, "secret", { enumerable: true, set() {} })],
      ["nested enumerable getter", () => ({ nested: Object.defineProperty({}, "secret", { enumerable: true, get: getter }) })],
      ["enumerable symbol key", () => ({ [Symbol("visible")]: "x", ok: true })],
      ["nested enumerable symbol key", () => ({ nested: { [Symbol("visible")]: "x" } })],
      ["nested function value", () => ({ nested: { fn: () => {} } })],
      ["nested symbol value", () => ({ nested: { sym: Symbol("v") } })],
      ["sparse array", () => {
        const a: unknown[] = []
        a[2] = "x"
        return a
      }],
      ["sparse array with expando", () => sparseWithProp],
      ["dense array with expando", () => denseWithProp],
      ["dense array with symbol", () => denseWithSym],
      ["array with non-enumerable element", () => arrayWithNonEnumElement],
      ["array with enumerable getter element", () => arrayWithEnumGetter],
      ["array with non-enumerable getter element", () => arrayWithNonEnumGetter],
      ["array with non-enumerable cause", () => arrayWithNonEnumCause],
      ["array with non-enumerable errors", () => arrayWithNonEnumErrors],
      ["Object.create(Array.prototype)", () => Object.create(Array.prototype)],
      ["array with Object.prototype", () => arrayWithObjectProto],
      ["Array subclass", () => subArray],
      ["shared plain object reference", () => ({ left: sharedObj, right: sharedObj })],
      ["shared nested leaf reference", () => ({ left: { leaf: sharedObj }, right: { leaf: sharedObj } })],
      ["shared array reference", () => [sharedArr, sharedArr]],
      ["shared Date reference", () => ({ a: sharedDate, b: sharedDate })],
      ["circular object", () => cyclicObj],
      ["circular array", () => cyclicArr],
      ["deep object (depth 40)", () => makeDeepObject(40)],
      ["bare valid Date", () => new Date("2026-01-01T00:00:00.000Z")],
      ["bare invalid Date", () => new Date(Number.NaN)],
      ["Date with custom own field", () => Object.assign(new Date(0), { extra: 1 })],
      ["Object.create(Date.prototype)", () => Object.create(Date.prototype)],
      ["clean RegExp", () => /trace/gu],
      ["dirty RegExp", () => dirtyRegExp],
      ["Error", () => new Error("boom")],
      ["AggregateError", () => new AggregateError([new Error("nested")], "failed")],
      ["Node Buffer", () => Buffer.from([1, 2, 3])],
      ["Uint8Array", () => new Uint8Array([1, 2, 3])],
      ["SharedArrayBuffer", () => new SharedArrayBuffer(4)],
      ["nested Uint8Array on SharedArrayBuffer", () => ({ bytes: new Uint8Array(new SharedArrayBuffer(4)) })],
      ["Map", () => new Map([["k", "v"]])],
      ["Set", () => new Set([1, 2])],
      ["boxed Number", () => new Number(1)],
      ["boxed String", () => new String("a")],
      ["boxed Boolean", () => new Boolean(true)],
      ["custom class instance", () => new CustomBox()],
      ["cross-realm plain object", () => runInNewContext('({ a: 1, nested: [2, 3] })')],
      ["cross-realm array", () => runInNewContext('[1, { a: "x" }]')],
      ["cross-realm Date", () => runInNewContext('new Date("2026-01-01T00:00:00.000Z")')],
      ["plain Proxy object", () => new Proxy({}, {})],
      ["plain Proxy array", () => new Proxy([], {})],
      ["nested Proxy object", () => ({ nested: new Proxy({}, {}) })],
      ["Proxy in array", () => [new Proxy({}, {})]],
      ["hostile Proxy (getPrototypeOf)", () => new Proxy({}, { getPrototypeOf: slowProxyTrap })],
      ["hostile Proxy (ownKeys)", () => new Proxy({}, { ownKeys: slowProxyTrap })],
      ["hostile Proxy (getOwnPropertyDescriptor)", () => new Proxy({}, { getOwnPropertyDescriptor: slowProxyTrap })],
      ["revoked Proxy", () => revokedProxy.proxy],
    ]

    for (const [label, makeValue] of cases) {
      const fast = normalizedTracePayload({ value: makeValue(), visibility: "public" })
      const slow = slowPathReference(makeValue())
      expect(fast?.visibility, label).toBe(slow?.visibility)
      if (fast?.visibility === "public" && slow?.visibility === "public") {
        expect(fast.value, label).toStrictEqual(slow.value)
        if (typeof fast.value === "number" || Object.is(fast.value, -0)) {
          expect(Object.is(fast.value, slow.value), label).toBe(true)
        }
      }
    }

    for (const hostile of [
      new Proxy({}, { getPrototypeOf: fastProxyTrap }),
      new Proxy({}, { ownKeys: fastProxyTrap }),
      new Proxy({}, { getOwnPropertyDescriptor: fastProxyTrap }),
    ]) {
      expect(normalizedTracePayload({ value: hostile, visibility: "public" })).toEqual({ visibility: "private" })
    }

    expect(getter).not.toHaveBeenCalled()
    expect(fastProxyTrap).not.toHaveBeenCalled()
  })

  it("preserves shared reference identity and __proto__ own data properties on normalized payloads", () => {
    const shared = { count: 1 }
    const sharedResult = normalizedTracePayload({ value: { a: { leaf: shared }, b: { leaf: shared } }, visibility: "public" })
    expect(sharedResult?.visibility).toBe("public")
    if (!sharedResult || sharedResult.visibility !== "public") throw new Error("Expected public shared result.")
    const sharedCopy = sharedResult.value as { a: { leaf: { count: number } }, b: { leaf: { count: number } } }
    expect(sharedCopy.a.leaf).toBe(sharedCopy.b.leaf)
    expect(sharedCopy.a.leaf).not.toBe(shared)

    const protoInput = JSON.parse('{"__proto__":{"polluted":1},"nested":{"__proto__":{"polluted":2}}}') as Record<string, unknown>
    const protoResult = normalizedTracePayload({ value: protoInput, visibility: "public" })
    expect(protoResult?.visibility).toBe("public")
    if (!protoResult || protoResult.visibility !== "public") throw new Error("Expected public __proto__ result.")
    const protoCopy = protoResult.value as Record<string, unknown>
    expect(Object.getPrototypeOf(protoCopy)).toBe(Object.prototype)
    expect(Object.hasOwn(protoCopy, "__proto__")).toBe(true)
    expect(Object.getOwnPropertyDescriptor(protoCopy, "__proto__")?.value).toEqual({ polluted: 1 })
    expect("polluted" in protoCopy).toBe(false)
    const nested = protoCopy.nested as Record<string, unknown>
    expect(Object.getPrototypeOf(nested)).toBe(Object.prototype)
    expect(Object.hasOwn(nested, "__proto__")).toBe(true)
    expect(Object.getOwnPropertyDescriptor(nested, "__proto__")?.value).toEqual({ polluted: 2 })
    expect("polluted" in nested).toBe(false)
  })
})
