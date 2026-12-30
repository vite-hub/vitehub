import { afterEach, describe, expect, it, vi } from "vitest"
import { Buffer as NodeBuffer } from "node:buffer"
import { Readable } from "node:stream"
import { runInNewContext } from "node:vm"
import { Diagnostic } from "nostics"
import { ViteHubError } from "../src/errors.ts"
import { deserializeResponse, isSerializedResponse, serializeResponse, toResponse } from "../src/response.ts"
import { defineErrors, toResultError } from "../src/result.ts"
import { serializedResponseRecord } from "./support/runtime.ts"

afterEach(() => vi.unstubAllGlobals())

describe("durable Response representation", () => {
  it.each([false, true])("preserves binary bodies and padding with Buffer disabled: %s", async (disableBuffer) => {
    for (const length of [0, 1, 2, 3, 32_767, 32_768, 32_769, 65_537]) {
      const source = Uint8Array.from({ length: length + 13 }, (_, index) => index % 256)
      const bytes = source.subarray(7, 7 + length)
      const response = new Response(bytes)
      if (disableBuffer) {
        const read = response.arrayBuffer.bind(response)
        vi.spyOn(response, "arrayBuffer").mockImplementation(async () => {
          const body = await read()
          vi.stubGlobal("Buffer", undefined)
          return body
        })
      }
      const serialized = await serializeResponse(response)
      vi.unstubAllGlobals()
      expect(serialized.body.data).toBe(NodeBuffer.from(bytes).toString("base64"))
      expect(new Uint8Array(await deserializeResponse(serialized).arrayBuffer())).toEqual(bytes)
    }
  })

  it("accepts ArrayBuffer values created in another realm", async () => {
    const value = runInNewContext("new ArrayBuffer(3)")
    new Uint8Array(value)[0] = 0x41
    const response = toResponse(value)

    expect(response.headers.get("content-type")).toBeNull()
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(0x41, 0, 0))
  })

  it("preserves native Blob bodies", async () => {
    const blob = new Blob(["test"], { type: "text/plain" })

    const response = toResponse(blob)
    expect(response.headers.get("content-type")).toBe("text/plain")
    expect(await response.text()).toBe("test")
  })

  it("does not execute spoofed Blob methods", async () => {
    const spoof = { slice: () => spoof, stream: () => { throw new Error("spoof") }, type: "text/plain" }
    expect(await toResponse(spoof).json()).toEqual({ type: "text/plain" })

    const distinctPrototype = {
      slice(this: object) { return Object.create(Object.getPrototypeOf(this), { type: { value: "text/plain" } }) },
      stream() { throw new Error("distinct spoof") },
      get size() { return 0 },
    }
    const distinct = Object.create(distinctPrototype, { type: { value: "text/plain", enumerable: true } })
    expect(await toResponse(distinct).json()).toEqual({ type: "text/plain" })
  })

  it("does not add a content type for an untyped Blob", async () => {
    const blob = new Blob(["test"])
    const response = toResponse(blob)

    expect(response.headers.has("content-type")).toBe(false)
    expect(await response.text()).toBe("test")
  })

  it.each([204, 205, 304])("round trips a bodyless response with status %s", async (status) => {
    const restored = deserializeResponse(await serializeResponse(new Response(null, { status })))
    expect(restored.status).toBe(status)
    expect(restored.body).toBeNull()
  })

  it("round trips status, duplicate headers, and binary body", async () => {
    const original = new Response(new Uint8Array([0, 127, 255]), {
      headers: [["set-cookie", "a=1, b=2"], ["content-type", "application/octet-stream"]],
      status: 201,
      statusText: "Created",
    })
    const serialized = await serializeResponse(original)
    expect(serialized).toEqual({
      body: { isNull: false, data: "AH//", encoding: "base64", mediaType: "application/octet-stream" },
      headers: [["content-type", "application/octet-stream"], ["set-cookie", "a=1, b=2"]],
      status: 201,
      statusText: "Created",
    })
    expect(isSerializedResponse(serialized)).toBe(true)
    const restored = deserializeResponse(serialized)
    expect(restored.status).toBe(201)
    expect(restored.statusText).toBe("Created")
    expect(new Uint8Array(await restored.arrayBuffer())).toEqual(new Uint8Array([0, 127, 255]))
  })

  it("round trips a multi-megabyte body without overflowing Base64 validation", async () => {
    const body = new Uint8Array(4 * 1024 * 1024).fill(255)
    const serialized = await serializeResponse(new Response(body))

    expect(isSerializedResponse(serialized)).toBe(true)
    const restored = new Uint8Array(await deserializeResponse(serialized).arrayBuffer())
    expect(restored.byteLength).toBe(body.byteLength)
    expect(restored.every(byte => byte === 255)).toBe(true)
    expect(isSerializedResponse({ ...serialized, body: { ...serialized.body, data: `${serialized.body.data}!` } })).toBe(false)
  })

  it.each(["", "YQ", "YQ==", "YWI", "YWI=", "YWJj", " Y\tQ\n=\r=\f"])("accepts native Base64 representation %j", async (data) => {
    const serialized = await serializeResponse(new Response(""))
    const record = { ...serialized, body: { ...serialized.body, data } }

    expect(isSerializedResponse(record)).toBe(true)
    expect(await deserializeResponse(record).text()).toBe(atob(data))
  })

  it.each(["Y", "YQ=", "YWI==", "YWJj=", "=YQ=", "YQ===", "====", "YQ-_", "YQ\u00a0=="])("rejects malformed Base64 representation %j", async (data) => {
    const serialized = await serializeResponse(new Response(""))
    const record = { ...serialized, body: { ...serialized.body, data } }

    expect(isSerializedResponse(record)).toBe(false)
    expect(() => deserializeResponse(record)).toThrowError(expect.objectContaining({ code: "RUNTIME_SERIALIZED_RESPONSE_INVALID" }))
  })

  it.each([null, new Uint8Array()])("preserves body presence for %s", async (body) => {
    const restored = deserializeResponse(await serializeResponse(new Response(body)))
    expect(restored.body === null).toBe(body === null)
    expect(await restored.text()).toBe("")
  })

  it.each(["error", "opaque", "opaqueredirect"] as const)("preserves %s responses and rejects malformed status-zero records", async (type) => {
    const original = Response.error()
    const url = type === "opaqueredirect" ? "https://example.com/manual-redirect" : ""
    Object.defineProperties(original, { type: { value: type }, url: { value: url } })
    const serialized = await serializeResponse(original)
    const restored = deserializeResponse(serialized)
    expect(restored.type).toBe(type)
    expect(restored.url).toBe(url)
    expect(restored.clone().url).toBe(url)
    expect(restored).toBeInstanceOf(Response)
    expect(restored.ok).toBe(false)
    expect(restored.clone().type).toBe(type)
    expect(await serializeResponse(restored.clone())).toEqual(serialized)
    expect(() => restored.headers.set("x-test", "value")).toThrow(TypeError)
    expect(restored.status).toBe(0)
    expect(restored.body).toBeNull()
    expect(isSerializedResponse({ ...serialized, type: undefined })).toBe(false)
    expect(isSerializedResponse({ ...serialized, type: "basic" })).toBe(false)
    expect(isSerializedResponse({ ...serialized, url: 42 })).toBe(false)
    expect(isSerializedResponse({ ...serialized, statusText: "OK" })).toBe(false)
    expect(isSerializedResponse({ ...serialized, body: { ...serialized.body, isNull: false } })).toBe(false)
    expect(isSerializedResponse({ ...serialized, status: 200 })).toBe(false)
    expect(isSerializedResponse({ ...serialized, headers: [["x-test", "value"]] })).toBe(false)
    expect(isSerializedResponse({ ...serialized, body: { ...serialized.body, data: "YQ==" } })).toBe(false)
    if (type !== "opaqueredirect") {
      expect(isSerializedResponse({ ...serialized, url: "https://unexpected.example" })).toBe(false)
    }
  })

  it("rejects malformed records", () => {
    expect(isSerializedResponse({})).toBe(false)
    expect(() => deserializeResponse({} as never)).toThrowError(expect.objectContaining({ code: "RUNTIME_SERIALIZED_RESPONSE_INVALID" }))
  })

  it("rejects URLs on ordinary response records", async () => {
    const serialized = await serializeResponse(new Response("ok"))
    expect(isSerializedResponse({ ...serialized, url: "https://unexpected.example" })).toBe(false)
  })

  it("rejects sparse header arrays", () => {
    const serialized = serializedResponseRecord("", { headers: new Array(1) })

    expect(isSerializedResponse(serialized)).toBe(false)
    expect(() => deserializeResponse(serialized as never)).toThrowError(expect.objectContaining({ code: "RUNTIME_SERIALIZED_RESPONSE_INVALID" }))
  })

  it("validates the headers while constructing the restored response", async () => {
    const record = await serializeResponse(new Response("saved"))
    using response = vi.spyOn(globalThis, "Response")
    expect(await deserializeResponse(record).text()).toBe("saved")
    expect(response).toHaveBeenCalledOnce()
  })

  it("rejects response fields that the native Response constructor cannot read", async () => {
    const serialized = await serializeResponse(new Response("ok", {
      headers: { "x-test": "value" },
      statusText: "OK",
    }))

    for (const data of ["!", "YQ="]) {
      expect(isSerializedResponse({ ...serialized, body: { ...serialized.body, data } })).toBe(false)
    }
    expect(isSerializedResponse({ ...serialized, statusText: "\u0000" })).toBe(false)
    const invalid = { ...serialized, headers: [["invalid name", "value"]] } as const
    expect(isSerializedResponse(invalid)).toBe(false)
    expect(() => deserializeResponse(invalid)).toThrowError(expect.objectContaining({ code: "RUNTIME_SERIALIZED_RESPONSE_INVALID" }))
    expect(isSerializedResponse({ ...serialized, headers: [["x-test", "\u0000"]] })).toBe(false)
  })

  it.each([204, 205, 304])("rejects a non-empty body for status %s", (status) => {
    const serialized = serializedResponseRecord("YQ==", { status })
    expect(isSerializedResponse(serialized)).toBe(false)
    expect(() => deserializeResponse(serialized)).toThrowError(expect.objectContaining({ code: "RUNTIME_SERIALIZED_RESPONSE_INVALID" }))
  })

  it.each([204, 205, 304])("rejects an explicitly present empty body for status %s", (status) => {
    const serialized = serializedResponseRecord("", { isNull: false, status })
    expect(isSerializedResponse(serialized)).toBe(false)
    expect(() => deserializeResponse(serialized)).toThrowError(expect.objectContaining({ code: "RUNTIME_SERIALIZED_RESPONSE_INVALID" }))
  })

  it.each([204, 205, 304])("preserves zero-byte legacy Base64 representations for status %s", (status) => {
    for (const data of ["", " ", "\n", "\t\n\f\r "]) {
      const serialized = serializedResponseRecord(data, { status })
      expect(isSerializedResponse(serialized)).toBe(true)
      expect(deserializeResponse(serialized).body).toBeNull()
      expect(isSerializedResponse({ ...serialized, body: { ...serialized.body, isNull: false } })).toBe(false)
    }
  })
})

describe("toResponse with a Response from another Fetch implementation", () => {
  it("preserves a buffered node-fetch style body without reading it eagerly", async () => {
    const body = NodeBuffer.from([0, 127, 255])
    const arrayBuffer = vi.fn(async () => Uint8Array.from(body).buffer)
    const foreign = { [Symbol.toStringTag]: "Response", status: 200, headers: new Headers(), body, arrayBuffer }
    const response = toResponse(foreign)
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.from(body))
    expect(arrayBuffer).toHaveBeenCalledOnce()
  })

  it("discards an unread buffered foreign body without reading it", async () => {
    const body = NodeBuffer.from("done")
    const arrayBuffer = vi.fn(async () => Uint8Array.from(body).buffer)
    const foreign = { [Symbol.toStringTag]: "Response", status: 200, headers: new Headers(), body, arrayBuffer }
    const stream = toResponse(foreign).body
    expect(stream).toBeInstanceOf(ReadableStream)
    await stream?.cancel()
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it("copies a node-fetch style Response with a Node stream body into a native Response", async () => {
    const nodeFetchStandIn = { [Symbol.toStringTag]: "Response", status: 201, statusText: "Created", headers: new Headers({ "x-job": "1" }), body: Readable.from([NodeBuffer.from("do"), "ne"]) }
    const response = toResponse(nodeFetchStandIn)
    expect(response).toBeInstanceOf(Response)
    expect(response.status).toBe(201)
    expect(response.statusText).toBe("Created")
    expect(response.headers.get("x-job")).toBe("1")
    await expect(response.text()).resolves.toBe("done")
  })
})

describe("toResponse with a ResultError", () => {
  it("never sends the stack, cause, or data of a plain Nostics diagnostic", async () => {
    const diagnostic = new Diagnostic({
      code: "EXAMPLE_DIAGNOSTIC",
      why: "An ordinary diagnostic.",
      fix: "Try again.",
      data: { token: "secret data" },
      cause: new Error("secret cause"),
    })
    const response = toResponse(diagnostic)
    const text = await response.text()

    expect(response.status).toBe(500)
    expect(JSON.parse(text)).toEqual({ code: "EXAMPLE_DIAGNOSTIC", why: "An ordinary diagnostic.", fix: "Try again." })
    expect(text).not.toMatch(/secret|stack|at /)

    const result = toResponse(toResultError(diagnostic))
    expect(result.status).toBe(500)
    expect(await result.json()).toEqual({ code: "EXAMPLE_DIAGNOSTIC", why: "An ordinary diagnostic.", fix: "Try again." })
  })

  it("answers the status of a plain Nostics diagnostic", () => {
    const diagnostic = Object.assign(new Diagnostic({ code: "EXAMPLE_DIAGNOSTIC", why: "Not found." }), { status: 404 })
    expect(toResponse(diagnostic).status).toBe(404)
  })

  it("sends the headers of a coded error, such as Retry-After", () => {
    const diagnostic = Object.assign(new Diagnostic({ code: "EXAMPLE_LIMITED", why: "Too many runs." }), { status: 429, headers: { "Retry-After": "60", "content-type": "text/plain" } })
    const response = toResponse(diagnostic)

    expect(response.headers.get("retry-after")).toBe("60")
    const foreignHeaders = runInNewContext('new Map([["Retry-After", "30"]])')
    expect(toResponse(Object.assign(diagnostic, { headers: foreignHeaders })).headers.get("retry-after")).toBe("30")
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(toResponse(Object.assign(new Error("secret"), { headers: { "x-secret": "1" } })).headers.get("x-secret")).toBeNull()
  })

  it("hides the message of an Error that is not a diagnostic", async () => {
    const error = Object.assign(new Error("postgres://user:secret@db/app refused"), { code: "ECONNREFUSED", status: 404 })
    const response = toResponse(error)
    const text = await response.text()

    expect(response.status).toBe(500)
    expect(JSON.parse(text)).toMatchObject({ code: "RUNTIME_HIDDEN_ERROR" })
    expect(text).not.toMatch(/secret|ECONNREFUSED/)
    expect(await toResponse(runInNewContext("new TypeError('secret')")).json()).toMatchObject({ code: "RUNTIME_HIDDEN_ERROR" })
  })

  it("keeps the public code and message of a ViteHubError", async () => {
    const response = toResponse(new ViteHubError("EXAMPLE_PUBLIC", "The example failed.", { cause: new Error("secret cause"), details: { token: "secret" } }))
    const text = await response.text()

    expect(response.status).toBe(500)
    expect(JSON.parse(text)).toEqual({ code: "EXAMPLE_PUBLIC", why: "The example failed." })
    expect(text).not.toMatch(/secret/)
  })

  it("answers the status of a ViteHubError", async () => {
    const error = Object.defineProperty(new ViteHubError("EXAMPLE_CONFLICT", "Someone else saved first."), "status", { value: 409 })
    const response = toResponse(error)

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: "EXAMPLE_CONFLICT", why: "Someone else saved first." })
    expect(toResponse(Object.assign(new ViteHubError("EXAMPLE_PUBLIC", "Failed."), { status: 200 })).status).toBe(500)
  })

  it("keeps the public error body when a status getter throws", async () => {
    class ProviderError extends ViteHubError {
      get status(): number {
        throw new Error("No provider response.")
      }
    }
    const response = toResponse(new ProviderError("EXAMPLE_PUBLIC", "The provider failed."))

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ code: "EXAMPLE_PUBLIC", why: "The provider failed." })
  })

  const errors = defineErrors({
    docs: "https://vitehub.dev/docs/example",
    codes: {
      EXAMPLE_CONFLICT: { why: "Someone else saved first.", fix: "Read the record again, then save.", status: 409 },
      EXAMPLE_FAILED: { why: "The provider failed.", fix: "Try again." },
    },
  })

  it("answers the status of the code with code, why, and fix", async () => {
    const response = toResponse(errors.EXAMPLE_CONFLICT({ cause: new Error("secret provider detail") }))

    expect(response.status).toBe(409)
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(await response.json()).toEqual({ code: "EXAMPLE_CONFLICT", why: "Someone else saved first.", fix: "Read the record again, then save." })
  })

  it("answers 500 when the code has no status", async () => {
    const response = toResponse(errors.EXAMPLE_FAILED())

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ code: "EXAMPLE_FAILED", why: "The provider failed.", fix: "Try again." })
  })

  it("keeps a status outside 400 to 599 from the response", () => {
    expect(toResponse(Object.assign(errors.EXAMPLE_FAILED(), { status: 200 })).status).toBe(500)
  })
})
