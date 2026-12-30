import { randomBytes } from "node:crypto"

import { afterEach, describe, expect, it, vi } from "vitest"

import { decodeBase64, encodeBase64 } from "../src/internal/base64.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("base64 helpers", () => {
  it.each([0, 1, 2, 3, 17, 1024, 200 * 1024, 1024 * 1024])("round-trips %i bytes into an unpooled Uint8Array", (size) => {
    const input = new Uint8Array(randomBytes(size))
    const encoded = encodeBase64(input)
    expect(encoded).toBe(Buffer.from(input).toString("base64"))

    const decoded = decodeBase64(encoded)
    expect(decoded).toBeInstanceOf(Uint8Array)
    expect(decoded.byteOffset).toBe(0)
    expect(decoded.buffer.byteLength).toBe(decoded.byteLength)
    expect(decoded).toEqual(input)
  })

  it("encodes only the slice of a subarray view", () => {
    const backing = new Uint8Array([0, 1, 2, 3, 4, 5])
    const view = backing.subarray(1, 4)
    expect(encodeBase64(view)).toBe("AQID")
  })

  it("accepts forgiving base64 whitespace and unpadded inputs like atob()", () => {
    expect(decodeBase64("AQ\nID")).toEqual(new Uint8Array([1, 2, 3]))
    expect(decodeBase64("AQ ID")).toEqual(new Uint8Array([1, 2, 3]))
    expect(decodeBase64("AA")).toEqual(new Uint8Array([0]))
    expect(decodeBase64("AAA")).toEqual(new Uint8Array([0, 0]))
  })

  it.each(["!", "A", "A!", "AA=", "A===", "====", "AAAA====", "A=AA", "AA=A", "A-AA", "A_AA", "AA\u0141A", "AAAA=", "AA==A"])(
    "rejects invalid base64 %j with InvalidCharacterError",
    (invalid) => {
      expect(() => decodeBase64(invalid)).toThrow(expect.objectContaining({ name: "InvalidCharacterError" }))
    },
  )

  it("works on bare Web runtimes without Buffer", () => {
    vi.stubGlobal("Buffer", undefined)
    const input = new Uint8Array(70_000)
    for (let index = 0; index < input.length; index++) input[index] = index & 0xff

    const encoded = encodeBase64(input)
    expect(decodeBase64(encoded)).toEqual(input)
    expect(() => decodeBase64("!")).toThrow(expect.objectContaining({ name: "InvalidCharacterError" }))
  })
})
