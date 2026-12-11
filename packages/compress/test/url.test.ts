import { deflateRawSync } from "node:zlib"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"

import { decodeUrlState, encodeUrlState } from "../src/url.ts"

const BASE64URL_PATTERN = /^1[A-Za-z0-9_-]+$/

function base64UrlToBytes(payload: string): Uint8Array<ArrayBuffer> {
  const padded = payload.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (payload.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
}

async function nativeDecompressRaw(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))
  return await new Response(stream).text()
}

describe("URL state codec", () => {
  it("round-trips arbitrary JSON values via fast-check", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const encoded = encodeUrlState(value)
        expect(encoded).toMatch(BASE64URL_PATTERN)
        const decoded = decodeUrlState(encoded)
        expect(decoded).toEqual(JSON.parse(JSON.stringify(value)))
      }),
      { numRuns: 200 },
    )
  })

  it("produces URL-safe strings that survive URLSearchParams unchanged", () => {
    const sample = {
      query: "café & 日本語 = 100% + / ? #",
      filters: ["a", "b", "c"],
      nested: { active: true, count: 42, empty: null },
    }
    const encoded = encodeUrlState(sample)
    expect(encoded).toMatch(BASE64URL_PATTERN)

    const params = new URLSearchParams()
    params.set("state", encoded)
    expect(params.toString()).toBe(`state=${encoded}`)

    const reparsed = new URLSearchParams(params.toString())
    expect(decodeUrlState(reparsed.get("state"))).toEqual(sample)
  })

  it("interoperates with native DecompressionStream deflate-raw", async () => {
    const sample = { page: 3, tags: ["vue", "nitro", "vite"], active: true }
    const encoded = encodeUrlState(sample)
    const rawBytes = base64UrlToBytes(encoded.slice(1))
    const json = await nativeDecompressRaw(rawBytes)
    expect(JSON.parse(json)).toEqual(sample)
  })

  it("throws COMPRESS_URL_STATE_UNSERIALIZABLE for non-JSON-serializable values and circular references", () => {
    const expected = expect.objectContaining({ code: "COMPRESS_URL_STATE_UNSERIALIZABLE" })
    expect(() => encodeUrlState(undefined)).toThrow(expected)
    expect(() => encodeUrlState(() => {})).toThrow(expected)
    expect(() => encodeUrlState(Symbol("x"))).toThrow(expected)

    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => encodeUrlState(circular)).toThrow(expected)
  })

  it("returns undefined without throwing for every corrupt input class", () => {
    const valid = encodeUrlState({ ok: true, items: [1, 2, 3] })
    const invalidUtf8 = `1${bytesToBase64Url(deflateRawSync(new Uint8Array([0xff, 0xfe, 0xfd])))}`
    const nonJson = `1${bytesToBase64Url(deflateRawSync(new TextEncoder().encode("{not valid json")))}`
    const garbageCompressed = `1${bytesToBase64Url(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))}`
    const truncated = valid.slice(0, Math.max(3, valid.length - 4))
    const nonCanonicalPadding = "1AB"

    const corruptInputs: (string | null | undefined)[] = [
      null,
      undefined,
      "",
      "1",
      `2${valid.slice(1)}`,
      `0${valid.slice(1)}`,
      `x${valid.slice(1)}`,
      "1a",
      "1+++",
      "1///",
      "1====",
      "1abc!",
      "1héllo",
      nonCanonicalPadding,
      garbageCompressed,
      truncated,
      invalidUtf8,
      nonJson,
    ]

    for (const input of corruptInputs) {
      expect(() => decodeUrlState(input)).not.toThrow()
      expect(decodeUrlState(input), String(input)).toBeUndefined()
    }
  })

  it("stops a 50 MiB decompression bomb fast and returns undefined", () => {
    const fiftyMiB = new Uint8Array(50 * 1024 * 1024)
    const bomb = `1${bytesToBase64Url(deflateRawSync(fiftyMiB))}`
    const started = performance.now()
    const result = decodeUrlState(bomb)
    const elapsedMs = performance.now() - started

    expect(result).toBeUndefined()
    expect(elapsedMs).toBeLessThan(200)
  })

  it("enforces exact maxBytes boundary", () => {
    const maxBytes = 64
    const exactValue = "a".repeat(maxBytes - 2)
    const overValue = "a".repeat(maxBytes - 1)

    expect(new TextEncoder().encode(JSON.stringify(exactValue)).byteLength).toBe(maxBytes)
    expect(new TextEncoder().encode(JSON.stringify(overValue)).byteLength).toBe(maxBytes + 1)

    const exactEncoded = encodeUrlState(exactValue)
    const overEncoded = encodeUrlState(overValue)

    expect(decodeUrlState(exactEncoded, { maxBytes })).toBe(exactValue)
    expect(decodeUrlState(overEncoded, { maxBytes })).toBeUndefined()
    expect(decodeUrlState(exactEncoded, { maxBytes: -1 })).toBeUndefined()
    expect(decodeUrlState(exactEncoded, { maxBytes: Number.NaN })).toBeUndefined()
    expect(decodeUrlState(exactEncoded, { maxBytes: Number.POSITIVE_INFINITY })).toBeUndefined()
  })
})
