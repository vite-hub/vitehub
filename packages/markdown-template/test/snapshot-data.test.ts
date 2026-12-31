import { describe, expect, it } from "vitest"

import { snapshotTemplateData } from "../src/bindings.ts"
import { renderMarkdownTemplate } from "../src/index.ts"

describe("snapshotTemplateData", () => {
  it("preserves circular references and shared object identity", () => {
    const shared = { label: "shared" }
    const obj: Record<string, unknown> = { a: shared, b: shared }
    obj.self = obj
    const arr: unknown[] = [shared]
    arr.push(arr)
    obj.arr = arr

    const snap = snapshotTemplateData(obj)
    expect(snap.self).toBe(snap)
    expect(snap.a).toBe(snap.b)
    expect((snap.a as Record<string, unknown>).label).toBe("shared")
    const snapArr = snap.arr as unknown[]
    expect(Array.isArray(snapArr)).toBe(true)
    expect(snapArr[0]).toBe(snap.a)
    expect(snapArr[1]).toBe(snapArr)
  })

  it("preserves circular identity returned from a getter", () => {
    const node: Record<string, unknown> = { name: "root" }
    Object.defineProperty(node, "self", {
      enumerable: true,
      get() {
        return node
      },
    })
    const snap = snapshotTemplateData(node)
    expect(snap.self).toBe(snap)
    expect(snap.name).toBe("root")
  })

  it("never invokes throwing getters on untouched properties or metadata checks", () => {
    const obj = {
      ok: "yes",
      get boom() {
        throw new Error("object getter should not run")
      },
    }
    const snapObj = snapshotTemplateData(obj)
    expect(snapObj.ok).toBe("yes")
    expect(Object.hasOwn(snapObj, "boom")).toBe(true)
    expect("boom" in snapObj).toBe(true)
    expect(Object.keys(snapObj)).toEqual(["ok", "boom"])
    expect(() => snapObj.boom).toThrow("object getter should not run")

    const arr: unknown[] = ["first"]
    Object.defineProperty(arr, 1, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error("array getter should not run")
      },
    })
    const snapArr = snapshotTemplateData(arr)
    expect(Array.isArray(snapArr)).toBe(true)
    expect(snapArr.length).toBe(2)
    expect(snapArr[0]).toBe("first")
    expect(Object.hasOwn(snapArr, "1")).toBe(true)
    expect("1" in snapArr).toBe(true)
    expect(Object.keys(snapArr)).toEqual(["0", "1"])
    expect(() => snapArr[1]).toThrow("array getter should not run")
  })

  it("evaluates each getter at most once, including undefined and descriptor reads", () => {
    let objReads = 0
    let undefReads = 0
    let arrReads = 0

    const input = {
      get nested() {
        objReads++
        return { count: objReads }
      },
      get empty() {
        undefReads++
        return undefined
      },
    }
    const snap = snapshotTemplateData(input)
    expect(objReads).toBe(0)
    expect(undefReads).toBe(0)

    const desc = Object.getOwnPropertyDescriptor(snap, "nested")
    const first = desc?.get ? desc.get() : desc?.value
    const second = desc?.get ? desc.get() : desc?.value
    expect(first).toBe(second)
    expect(snap.nested).toBe(first)
    expect(objReads).toBe(1)

    expect(snap.empty).toBeUndefined()
    expect(snap.empty).toBeUndefined()
    expect(undefReads).toBe(1)

    const arr: unknown[] = []
    Object.defineProperty(arr, 0, {
      enumerable: true,
      configurable: true,
      get() {
        arrReads++
        return { id: arrReads }
      },
    })
    const snapArr = snapshotTemplateData(arr)
    expect(arrReads).toBe(0)
    expect(snapArr[0]).toBe(snapArr[0])
    expect(arrReads).toBe(1)
  })

  it("isolates snapshots from post-snapshot mutations of source objects and arrays", () => {
    const nested = { label: "original" }
    const obj: Record<string, unknown> = { a: 1, nested }
    const snapObj = snapshotTemplateData(obj)

    obj.a = 999
    obj.nested = { label: "replaced" }
    obj.added = "extra"
    delete obj.a

    expect(snapObj.a).toBe(1)
    expect((snapObj.nested as Record<string, unknown>).label).toBe("original")
    expect(snapObj.added).toBeUndefined()
    expect(Object.hasOwn(snapObj, "added")).toBe(false)

    const row0 = { name: "zero" }
    const row1 = { name: "one" }
    const arr = [row0, row1]
    const snapArr = snapshotTemplateData(arr)

    arr[0] = { name: "mutated" }
    arr.push({ name: "pushed" })
    arr.length = 0

    expect(snapArr.length).toBe(2)
    expect(snapArr[0]!.name).toBe("zero")
    expect(snapArr[1]!.name).toBe("one")
    expect(snapArr[2]).toBeUndefined()
    expect(Object.keys(snapArr)).toEqual(["0", "1"])
  })

  it("hides prototypes on objects and arrays while allowing own __proto__ data", () => {
    const proto = { secret: "inherited" }
    const obj = Object.assign(Object.create(proto), { visible: "ok" }) as Record<string, unknown>
    const snapObj = snapshotTemplateData(obj)

    expect(Object.getPrototypeOf(snapObj)).toBeNull()
    expect(snapObj.visible).toBe("ok")
    expect(snapObj.secret).toBeUndefined()
    expect(snapObj.constructor).toBeUndefined()
    expect(snapObj.toString).toBeUndefined()
    expect(snapObj.__proto__).toBeUndefined()
    expect("toString" in snapObj).toBe(false)
    expect(Object.hasOwn(snapObj, "constructor")).toBe(false)

    const snapArr = snapshotTemplateData([{ x: 1 }, "two"])
    expect(Array.isArray(snapArr)).toBe(true)
    expect(Object.getPrototypeOf(snapArr)).toBeNull()
    expect(snapArr.length).toBe(2)
    expect((snapArr as unknown as Record<string, unknown>).constructor).toBeUndefined()
    expect((snapArr as unknown as Record<string, unknown>).toString).toBeUndefined()
    expect((snapArr as unknown as Record<string, unknown>).map).toBeUndefined()
    expect((snapArr as unknown as Record<string, unknown>).push).toBeUndefined()
    expect("map" in snapArr).toBe(false)
    expect(Object.hasOwn(snapArr, "length")).toBe(true)
    expect(JSON.stringify(snapArr)).toBe('[{"x":1},"two"]')

    const ownProto = JSON.parse('{"__proto__":{"role":"user"},"ok":true}') as Record<string, unknown>
    const snapOwnProto = snapshotTemplateData(ownProto)
    expect(Object.getPrototypeOf(snapOwnProto)).toBeNull()
    expect(Object.hasOwn(snapOwnProto, "__proto__")).toBe(true)
    expect((snapOwnProto.__proto__ as Record<string, unknown>).role).toBe("user")
    expect(snapOwnProto.ok).toBe(true)
  })

  it("preserves holes in sparse arrays and extra named own properties on arrays", () => {
    // eslint-disable-next-line unicorn/no-new-array -- Regression requires sparse array holes.
    const sparse = new Array<unknown>(1_000_000)
    sparse[999_999] = { tail: true }
    const snapSparse = snapshotTemplateData(sparse)

    expect(Array.isArray(snapSparse)).toBe(true)
    expect(snapSparse.length).toBe(1_000_000)
    expect(Object.hasOwn(snapSparse, "0")).toBe(false)
    expect("0" in snapSparse).toBe(false)
    expect(Object.hasOwn(snapSparse, "999999")).toBe(true)
    expect((snapSparse[999_999] as Record<string, unknown>).tail).toBe(true)
    expect(Object.keys(snapSparse)).toEqual(["999999"])

    let extraReads = 0
    const withNamed = [{ id: 1 }, "two"] as unknown[] & Record<string, unknown>
    withNamed.extra = "named"
    withNamed.nested = { k: 2 }
    Object.defineProperty(withNamed, "computed", {
      enumerable: true,
      get() {
        extraReads++
        return "lazy"
      },
    })
    const snapNamed = snapshotTemplateData(withNamed)
    expect(Array.isArray(snapNamed)).toBe(true)
    expect(snapNamed.length).toBe(2)
    expect((snapNamed[0] as Record<string, unknown>).id).toBe(1)
    expect(snapNamed[1]).toBe("two")
    expect(snapNamed.extra).toBe("named")
    expect((snapNamed.nested as Record<string, unknown>).k).toBe(2)
    expect(extraReads).toBe(0)
    expect(snapNamed.computed).toBe("lazy")
    expect(snapNamed.computed).toBe("lazy")
    expect(extraReads).toBe(1)
    expect(Object.keys(snapNamed)).toEqual(["0", "1", "extra", "nested", "computed"])
  })

  it("handles hostile Proxy inputs without invoking unread traps or trusting ownKeys order", () => {
    const hostileObj = new Proxy({ safe: "ok", trap: "secret" }, {
      get(target, prop, receiver) {
        if (prop === "trap") throw new Error("hostile get trap")
        return Reflect.get(target, prop, receiver)
      },
    })
    const snapObj = snapshotTemplateData(hostileObj)
    expect(snapObj.safe).toBe("ok")

    const backing = Object.assign(["a", "b"], { extra: "named" })
    const hostileArr = new Proxy(backing, {
      ownKeys() {
        return ["extra", "1", "length"]
      },
    })
    const snapArr = snapshotTemplateData(hostileArr)
    expect(Array.isArray(snapArr)).toBe(true)
    expect(snapArr.length).toBe(2)
    expect(snapArr.extra).toBe("named")
    expect(snapArr[1]).toBe("b")
    expect(Object.hasOwn(snapArr, "0")).toBe(false)
    expect(Object.keys(snapArr)).toEqual(["1", "extra"])
  })

  it("keeps unread item getters and nested branches lazy inside ::each and ::if", async () => {
    let unreadReads = 0
    let guardedReads = 0
    const rows = [
      {
        name: "first",
        ok: false,
        get unused() {
          unreadReads++
          throw new Error("unused item getter should not run")
        },
        get secret() {
          guardedReads++
          return "hidden"
        },
      },
      {
        name: "second",
        ok: true,
        get unused() {
          unreadReads++
          throw new Error("unused item getter should not run")
        },
        get secret() {
          guardedReads++
          return "shown"
        },
      },
    ]

    const template = [
      '::if{:condition="data.rows"}',
      '::each{:items="data.rows" as="row"}',
      '::if{:condition="row.ok" :value="row.secret" eq="shown"}',
      "- {{ row.name }}: {{ row.secret }}",
      "::else",
      "- {{ row.name }}: skipped",
      "::",
      "::",
      "::",
      "::",
    ].join("\n")

    await expect(renderMarkdownTemplate(template, { data: { rows } }))
      .resolves.toBe("- first: skipped\n- second: shown")
    expect(unreadReads).toBe(0)
    expect(guardedReads).toBe(1)
  })
})
