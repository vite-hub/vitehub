import { describe, expect, it } from "vitest"

import { bytes, readEdits } from "../src/codec.ts"
import type { Edit } from "../src/codec.ts"

describe("codec edge cases", () => {
  it("round-trips strings across ASCII, UTF-8, tag-shift, and long encodeInto boundaries", () => {
    const values = [
      "",
      "a",
      "\u0000",
      "\u007F",
      "\u0080",
      "\u07FF",
      "\u0800",
      "\uD7FF",
      "\uE000",
      "\uFEFF",
      "\uFFFF",
      "\uD800",
      "\uDBFF",
      "\uDC00",
      "\uDFFF",
      "a".repeat(16),
      "a".repeat(17),
      "a".repeat(48),
      "a".repeat(49),
      "日".repeat(21),
      "日".repeat(22),
      "日".repeat(48),
      "日".repeat(49),
      "日".repeat(50),
      "日".repeat(5_000),
      "日".repeat(60_000),
      "🚀".repeat(24),
      "🚀".repeat(50_000),
      "abc\uD800",
      "\uD800abc",
      "a\uD800b",
      "a\uD800\uD800\uDC00",
      "a".repeat(60) + "\uD800",
    ]

    for (const value of values) {
      const edits: Edit[] = [["writer", 1, 1, value]]
      expect(readEdits(bytes(edits))).toEqual(edits)
    }
  })

  it("round-trips single-actor, cross-actor reference, and >128-actor batches", () => {
    const crossAfter: Edit[] = [["alice", 1, 5, "x", ["bob", 1, 1]]]
    expect(readEdits(bytes(crossAfter))).toEqual(crossAfter)

    const crossDelete: Edit[] = [["alice", 2, 5, [["bob", 1, 0, 1]]]]
    expect(readEdits(bytes(crossDelete))).toEqual(crossDelete)

    const manyActors: Edit[] = []
    for (let i = 0; i < 140; i++) {
      manyActors.push([`actor-${i}`, 1, i + 1, `v${i}`])
    }
    expect(readEdits(bytes(manyActors))).toEqual(manyActors)
  })

  it("round-trips long ASCII, non-ASCII, and surrogate chains", () => {
    const asciiChain: Edit[] = [["a", 1, 1, "start"]]
    for (let i = 2; i <= 90; i++) {
      asciiChain.push(["a", i, i, String.fromCharCode(65 + (i % 26)), ["a", i - 1, i === 2 ? 5 : 1]])
    }
    expect(readEdits(bytes(asciiChain))).toEqual(asciiChain)

    const utf8Chain: Edit[] = [
      ["a", 1, 1, "s"],
      ["a", 2, 2, "é", ["a", 1, 1]],
      ["a", 3, 3, "日", ["a", 2, 1]],
      ["a", 4, 4, "a", ["a", 3, 1]],
    ]
    expect(readEdits(bytes(utf8Chain))).toEqual(utf8Chain)
  })

  it("round-trips varint boundaries and rejects invalid numeric inputs on encode", () => {
    const boundaries = [
      1,
      127,
      128,
      16_383,
      16_384,
      2_097_151,
      2_097_152,
      268_435_455,
      268_435_456,
      2_147_483_647,
      2_147_483_648,
      Number.MAX_SAFE_INTEGER,
    ]
    for (const n of boundaries) {
      const edits: Edit[] = [["a", n, n, "x", ["a", 1, n]]]
      expect(readEdits(bytes(edits))).toEqual(edits)
    }

    const badEdits: Edit[][] = [
      [["a", -1, 1, "x"]],
      [["a", 1.5, 2, "x"]],
      [["a", Number.NaN, 1, "x"]],
      [["a", 2, 1, "x"]],
      [["a", Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 1, "x"]],
      [["a", 1, Number.MAX_SAFE_INTEGER + 3, "x"]],
      [["a", 2, 2, [["a", 1, 5, 2]]]],
    ]
    for (const edits of badEdits) {
      expect(() => bytes(edits)).toThrow(TypeError)
    }
  })

  it("accepts non-zero offset and other 1-byte views and rejects malformed frames", () => {
    const edits: Edit[] = [["alice", 1, 1, "café"], ["alice", 2, 2, "🚀", ["alice", 1, 4]]]
    const raw = bytes(edits)
    const padded = new Uint8Array(raw.byteLength + 4)
    padded.set(raw, 2)

    expect(readEdits(padded.subarray(2, 2 + raw.byteLength))).toEqual(edits)
    expect(readEdits(new Int8Array(padded.buffer, 2, raw.byteLength) as unknown as Uint8Array)).toEqual(edits)
    expect(readEdits(new Uint8ClampedArray(padded.buffer, 2, raw.byteLength) as unknown as Uint8Array)).toEqual(edits)

    expect(() => readEdits(new Uint16Array(4) as unknown as Uint8Array)).toThrow(TypeError)
    expect(() => readEdits(new DataView(raw.buffer) as unknown as Uint8Array)).toThrow(TypeError)
    expect(() => readEdits(raw.buffer as unknown as Uint8Array)).toThrow(TypeError)

    const badFrames = [
      new Uint8Array([0x53, 1, 2, 0x80, 0]),
      new Uint8Array([0x53, 1, 4, 0xC0, 0x80, 0]),
      new Uint8Array([0x53, 1, 6, 0xE0, 0x80, 0x80, 0]),
      new Uint8Array([0x53, 1, 6, 0xED, 0xA0, 0x80, 0]),
      new Uint8Array([0x53, 1, 8, 0xF4, 0x90, 0x80, 0x80, 0]),
      new Uint8Array([0x53, 0x80, 0x80, 0x00, 0]),
      new Uint8Array([0x53, 0x80, 0x80, 0x80, 0x00, 0]),
      new Uint8Array([0x53, 1, 2, 0x61, 2, 0x10, 0, 1, 2, 0x78, 0xFF, 0]),
      new Uint8Array([0x53, 1, 2, 0x61, 2, 0x10, 0, 1, 2, 0x78, 0xFF, 4, 0x61, 0x62]),
      new Uint8Array([0x53, 1, 2, 0x61, 2, 0x10, 0, 1, 2, 0x78, 0xFF, 2, 0xFF]),
      new Uint8Array([0x53, 1, 2, 0x61, 2, 0x10, 0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x0F, 2, 0x78, 0xFF, 2, 0x61]),
    ]
    for (const frame of badFrames) {
      expect(() => readEdits(frame)).toThrow(TypeError)
    }
  })
})
