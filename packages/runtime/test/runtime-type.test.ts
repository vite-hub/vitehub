import vm from "node:vm"
import { afterEach, describe, expect, it, vi } from "vitest"

import { hasRuntimeType, isRuntimeArrayBuffer, isRuntimeBlob, isRuntimeResponse, isRuntimeUint8Array } from "../src/internal/runtime-type.ts"

describe("Runtime representation guards", () => {
  it("distinguishes callable and object representations", () => {
    expect(hasRuntimeType(null, "object")).toBe(true)
    expect(hasRuntimeType({}, "object")).toBe(true)
    expect(hasRuntimeType(() => undefined, "function")).toBe(true)
    const spoofed = { [Symbol.toStringTag]: "Function" }
    expect(hasRuntimeType(spoofed, "function")).toBe(false)
    expect(hasRuntimeType(spoofed, "object")).toBe(true)
    const hostile = new Proxy({}, { get() { throw new Error("blocked property") } })
    expect(hasRuntimeType(hostile, "object")).toBe(true)
    expect(hasRuntimeType(hostile, "function")).toBe(false)
  })

  it("accepts only Responses of this runtime", () => {
    expect(isRuntimeResponse(new Response(null, { status: 401 }))).toBe(true)
    expect(isRuntimeResponse(new Proxy(new Response(null, { status: 401 }), {}))).toBe(false)
    expect(isRuntimeResponse(Object.create(Response.prototype))).toBe(false)
    expect(isRuntimeResponse({ [Symbol.toStringTag]: "Response", status: 401 })).toBe(false)
    expect(isRuntimeResponse(null)).toBe(false)
    expect(isRuntimeResponse(Object.create(null))).toBe(false)
    expect(isRuntimeResponse([])).toBe(false)
  })

  it("fast-rejects plain objects and arrays without invoking the status brand getter when node:util is unavailable", async () => {
    const originalGetBuiltinModule = process.getBuiltinModule
    const statusDescriptor = Object.getOwnPropertyDescriptor(Response.prototype, "status")!
    const statusSpy = vi.fn(function (this: unknown) {
      return Reflect.apply(statusDescriptor.get!, this, [])
    })
    Object.defineProperty(process, "getBuiltinModule", { configurable: true, value: undefined, writable: true })
    Object.defineProperty(Response.prototype, "status", { ...statusDescriptor, get: statusSpy })
    try {
      vi.resetModules()
      const workersRuntimeType = await import("../src/internal/runtime-type.ts")
      const check = workersRuntimeType.isRuntimeResponse

      expect(check({ status: 200 })).toBe(false)
      expect(check(Object.create(null))).toBe(false)
      expect(check([1, 2, 3])).toBe(false)
      expect(statusSpy).not.toHaveBeenCalled()

      expect(check(new Response(null, { status: 201 }))).toBe(true)
      expect(check(Object.create(Response.prototype))).toBe(false)
      expect(check(new Proxy(new Response(null, { status: 201 }), {}))).toBe(false)
      expect(check(vm.runInNewContext("class Response { get status() { return 200 } }; new Response()"))).toBe(false)
    }
    finally {
      Object.defineProperty(Response.prototype, "status", statusDescriptor)
      Object.defineProperty(process, "getBuiltinModule", { configurable: true, value: originalGetBuiltinModule, writable: true })
      vi.resetModules()
    }
  })

  describe("with a server Response class", () => {
    const native = globalThis.Response
    afterEach(() => {
      globalThis.Response = native
    })

    it("accepts Responses of the class that the server installed as the global Response", () => {
      class ServerResponse {
        #status: number
        constructor(_body?: unknown, init?: { status?: number }) {
          this.#status = init?.status ?? 200
        }

        get status(): number {
          return this.#status
        }
      }
      globalThis.Response = ServerResponse as unknown as typeof Response
      expect(isRuntimeResponse(new ServerResponse(null, { status: 401 }))).toBe(true)
      expect(isRuntimeResponse(new native(null, { status: 401 }))).toBe(true)
      expect(isRuntimeResponse(Object.create(ServerResponse.prototype))).toBe(false)
      expect(isRuntimeResponse(new Proxy(new ServerResponse(), {}))).toBe(false)
      expect(isRuntimeResponse({ status: 401 })).toBe(false)
    })
  })
})

describe("Binary value recognizers", () => {
  it("recognize binary values from this realm and refuse look-alikes", () => {
    expect(isRuntimeBlob(new Blob(["a"]))).toBe(true)
    expect(isRuntimeArrayBuffer(new ArrayBuffer(1))).toBe(true)
    expect(isRuntimeUint8Array(new Uint8Array(1))).toBe(true)
    expect(isRuntimeUint8Array(new Uint16Array(1))).toBe(false)
    const lookalike = { [Symbol.toStringTag]: "Blob", size: 1 }
    expect([isRuntimeBlob(lookalike), isRuntimeArrayBuffer(lookalike), isRuntimeUint8Array({ [Symbol.toStringTag]: "Uint8Array" }), isRuntimeBlob(null)]).toEqual([false, false, false, false])
  })
})
