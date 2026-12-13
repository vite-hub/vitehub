import { describe, expect, it } from "vitest"

import { compressErrors } from "../src/errors.ts"
import { normalizeCompressOptions } from "../src/options.ts"
import { isExcludedPath } from "../src/runtime/shared.ts"

import type { CompressOption } from "../src/types.ts"

function expectInvalidOption(value: unknown): ReturnType<typeof compressErrors.COMPRESS_OPTION_INVALID> {
  try {
    normalizeCompressOptions(value as CompressOption)
  }
  catch (error) {
    expect(compressErrors.is(error)).toBe(true)
    expect(compressErrors.COMPRESS_OPTION_INVALID.is(error)).toBe(true)
    if (compressErrors.COMPRESS_OPTION_INVALID.is(error)) return error
  }
  throw new Error(`Expected COMPRESS_OPTION_INVALID for ${String(value)}`)
}

describe("normalizeCompressOptions", () => {
  it("returns undefined when disabled or omitted", () => {
    expect(normalizeCompressOptions(undefined)).toBeUndefined()
    expect(normalizeCompressOptions(false)).toBeUndefined()
  })

  it("populates defaults for true and an empty object", () => {
    const expected = {
      encodings: ["zstd", "br", "gzip"],
      etag: true,
      exclude: [],
      mode: "auto",
      static: false,
      threshold: 1024,
    }
    const fromTrue = normalizeCompressOptions(true)
    const fromEmpty = normalizeCompressOptions({})
    expect(fromTrue).toEqual(expected)
    expect(fromEmpty).toEqual(expected)
    expect(fromTrue?.encodings).not.toBe(fromEmpty?.encodings)
    expect(fromTrue?.exclude).not.toBe(fromEmpty?.exclude)
  })

  it("normalizes valid option values and deduplicates encodings preserving order", () => {
    expect(normalizeCompressOptions({
      encodings: ["gzip", "br", "gzip", "zstd", "br"],
      etag: false,
      exclude: ["/api/stream", "/events", "/api/stream"],
      mode: "always",
      static: false,
      threshold: 0,
    })).toEqual({
      encodings: ["gzip", "br", "zstd"],
      etag: false,
      exclude: ["/api/stream", "/events"],
      mode: "always",
      static: false,
      threshold: 0,
    })

    expect(normalizeCompressOptions({ mode: "off", threshold: -0 })).toEqual({
      encodings: ["zstd", "br", "gzip"],
      etag: true,
      exclude: [],
      mode: "off",
      static: false,
      threshold: 0,
    })
  })

  it("rejects empty encodings with guidance pointing to mode: \"off\"", () => {
    const error = expectInvalidOption({ encodings: [] })
    expect(error.code).toBe("COMPRESS_OPTION_INVALID")
    expect(error.why).toContain('mode: "off"')
    expect(error.fix).toContain('mode: "off"')
    expect(error.docs).toBe("https://vitehub.dev/docs/compress/diagnostics/compress_option_invalid")
  })

  it("rejects non-object top-level values and unknown keys", () => {
    for (const invalid of [null, 42, "auto", [], new Date()]) {
      const error = expectInvalidOption(invalid)
      expect(error.why).toContain("`compress`")
    }
    const unknown = expectInvalidOption({ mod: "always" })
    expect(unknown.why).toContain("`mod`")
  })

  it("validates mode, etag, static, and encodings", () => {
    for (const mode of ["on", "", 1, null, true]) {
      expect(expectInvalidOption({ mode }).why).toContain("`mode`")
    }
    for (const etag of ["true", 1, null, {}]) {
      expect(expectInvalidOption({ etag }).why).toContain("`etag`")
    }
    for (const staticOption of ["false", 0, null, []]) {
      expect(expectInvalidOption({ static: staticOption }).why).toContain("`static`")
    }
    for (const encodings of ["gzip", null, 123, ["deflate"], ["br", "deflate"], [1]]) {
      expect(expectInvalidOption({ encodings }).why).toContain("`encodings`")
    }
  })

  it("validates threshold as a finite non-negative safe integer", () => {
    for (const threshold of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "1024", null]) {
      expect(expectInvalidOption({ threshold }).why).toContain("`threshold`")
    }
  })

  it("validates exclude as an array of strings starting with /", () => {
    for (const exclude of ["/api", null, 42, [""], ["api/stream"], ["/valid", "missing-slash"], [123]]) {
      expect(expectInvalidOption({ exclude }).why).toContain("`exclude`")
    }
  })
})

describe("isExcludedPath", () => {
  it("matches the exact path and subpaths below it without matching sibling prefixes", () => {
    expect(isExcludedPath("/api/stream", ["/api/stream"])).toBe(true)
    expect(isExcludedPath("/api/stream/", ["/api/stream"])).toBe(true)
    expect(isExcludedPath("/api/stream/events", ["/api/stream"])).toBe(true)
    expect(isExcludedPath("/api/streaming", ["/api/stream"])).toBe(false)
    expect(isExcludedPath("/api", ["/api/stream"])).toBe(false)
  })

  it("handles trailing slashes, root prefix, and empty exclude lists", () => {
    expect(isExcludedPath("/api/stream", ["/api/stream/"])).toBe(true)
    expect(isExcludedPath("/api/stream/events", ["/api/stream/"])).toBe(true)
    expect(isExcludedPath("/api/streaming", ["/api/stream/"])).toBe(false)
    expect(isExcludedPath("/", ["/"])).toBe(true)
    expect(isExcludedPath("/anything", ["/"])).toBe(true)
    expect(isExcludedPath("/api/stream", [])).toBe(false)
  })
})
