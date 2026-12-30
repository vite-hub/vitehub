import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"

import { bytes, readEdits } from "../src/codec.ts"
import type { Edit } from "../src/codec.ts"

describe("codec", () => {
  it("reads a sliced update from another realm", () => {
    const edits: Edit[] = [["alice", 128, 128, "🚀"]]
    const update = runInNewContext("new Uint8Array([0, ...data, 0]).subarray(1, -1)", { data: bytes(edits) })
    expect(readEdits(update)).toEqual(edits)
  })

  it("round-trips empty, single-edit, multi-span, undo, and multi-actor batches", () => {
    const cases: Edit[][] = [
      [],
      [["alice", 1, 1, "hello"]],
      [["alice", 2, 2, "!", ["alice", 1, 1]]],
      [["alice", 5, 12, "mid", ["alice", 2, 4]]],
      [["bob", 1, 7, "ok", ["alice", 5, 3]]],
      [["alice", 2, 2, [["alice", 1, 0, 1]]]],
      [["alice", 6, 15, [["alice", 1, 85_000, 85_004]]]],
      [["bob", 3, 20, [["alice", 1, 2, 5], ["bob", 2, 0, 3]]]],
      [["alice", 7, 16, null]],
      [
        ["alice", 1, 1, "seed"],
        ["alice", 2, 2, "a", ["alice", 1, 4]],
        ["alice", 3, 3, "b", ["alice", 2, 1]],
        ["alice", 4, 4, "c", ["alice", 3, 1]],
        ["alice", 5, 5, "🚀", ["alice", 4, 1]],
        ["alice", 6, 6, "d", ["alice", 5, 2]],
        ["alice", 7, 7, "e", ["alice", 6, 1]],
        ["alice", 8, 8, [["alice", 7, 0, 1]]],
        ["alice", 9, 9, null],
        ["bob", 1, 12, "hi", ["alice", 4, 1]],
        ["bob", 2, 15, "!", ["bob", 1, 2]],
      ],
    ]

    for (const edits of cases) {
      expect(readEdits(bytes(edits))).toEqual(edits)
    }
  })

  it("preserves arbitrary JS strings including leading U+FEFF BOM, lone surrogates, emoji, NUL, and astral text", () => {
    const weirdStrings = [
      "\uFEFF",
      "\uFEFFhello",
      "\uFEFF\uFEFFbom",
      "\uD800",
      "\uDC00",
      "\uDC00\uD800",
      "a\uD800🚀\uDC00z",
      "\u0000\u0001\u007F\u0080\uFFFF",
      "café 日本語 e\u0301 👨‍👩‍👧‍👦",
      "\uD800".repeat(5_000),
    ]

    for (const value of weirdStrings) {
      const edits: Edit[] = [["\uFEFFactor-\uD800-\uDC00", 1, 1, value]]
      expect(readEdits(bytes(edits))).toEqual(edits)
    }

    const bomActor: Edit[] = [["\uFEFFbom-actor", 1, 1, "\uFEFFtext"]]
    expect(readEdits(bytes(bomActor))).toEqual(bomActor)

    const chain: Edit[] = [
      ["a", 1, 1, "x"],
      ["a", 2, 2, "\uFEFF", ["a", 1, 1]],
      ["a", 3, 3, "\uD800", ["a", 2, 1]],
      ["a", 4, 4, "\uDC00", ["a", 3, 1]],
      ["a", 5, 5, "\uD800", ["a", 4, 1]],
      ["a", 6, 6, "y", ["a", 5, 1]],
    ]
    expect(readEdits(bytes(chain))).toEqual(chain)
  })

  it("preserves large safe integers up to MAX_SAFE_INTEGER", () => {
    const big = Number.MAX_SAFE_INTEGER - 1
    const edits: Edit[] = [
      ["a", big - 1, big, "x", ["a", 1, big - 5]],
      ["a", big, big, [["a", 1, big - 10, big]]],
    ]
    expect(readEdits(bytes(edits))).toEqual(edits)
  })

  it("packs typing deltas and sequential chains compactly", () => {
    const singleDelta = bytes([["writer", 1502, 1502, "a", ["writer", 1501, 1]]])
    expect(singleDelta.byteLength).toBeLessThan(20)

    const run: Edit[] = [["writer", 1, 1, "s"]]
    for (let i = 2; i <= 100; i++) {
      run.push(["writer", i, i, "a", ["writer", i - 1, 1]])
    }
    const encoded = bytes(run)
    expect(encoded.byteLength).toBeLessThan(130)
    expect(readEdits(encoded)).toEqual(run)
  })

  it("rejects malformed, truncated, trailing, overlong, and out-of-bounds updates", () => {
    const valid = bytes([
      ["alice", 1, 1, "hello"],
      ["alice", 2, 2, "a", ["alice", 1, 5]],
      ["alice", 3, 3, "b", ["alice", 2, 1]],
      ["alice", 4, 4, [["alice", 1, 0, 2]]],
      ["alice", 5, 5, null],
    ])

    for (let len = 0; len < valid.byteLength; len++) {
      expect(() => readEdits(valid.subarray(0, len))).toThrow(TypeError)
    }

    const withTrailing = new Uint8Array(valid.byteLength + 1)
    withTrailing.set(valid)
    expect(() => readEdits(withTrailing)).toThrow(TypeError)

    const badInputs = {
      "JSON payload": new TextEncoder().encode("[]"),
      "wrong magic byte": new Uint8Array([0x00, 0, 0]),
      "noncanonical varint": new Uint8Array([0x53, 0x80, 0x00, 0]),
      "overlong varint": new Uint8Array([0x53, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]),
      "varint overflow": new Uint8Array([0x53, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x10, 0]),
      "invalid UTF-8": new Uint8Array([0x53, 1, 4, 0xFF, 0xFE, 0]),
      "truncated code point": new Uint8Array([0x53, 1, 4, 0xE2, 0x82, 0]),
      "invalid continuation": new Uint8Array([0x53, 1, 4, 0xC2, 0x41, 0]),
      "overlong three-byte code point": new Uint8Array([0x53, 1, 6, 0xE0, 0x9F, 0xBF, 0]),
      "surrogate in UTF-8": new Uint8Array([0x53, 1, 6, 0xED, 0xA0, 0x80, 0]),
      "overlong four-byte code point": new Uint8Array([0x53, 1, 8, 0xF0, 0x8F, 0xBF, 0xBF, 0]),
      "code point above U+10FFFF": new Uint8Array([0x53, 1, 8, 0xF4, 0x90, 0x80, 0x80, 0]),
      "noncanonical empty UTF-16 string": new Uint8Array([0x53, 1, 1, 0]),
      "oversized actor count": new Uint8Array([0x53, 0xFF, 0xFF, 0x0F, 0]),
      "oversized edit count": new Uint8Array([0x53, 0, 0xFF, 0xFF, 0x0F]),
      "reserved flag": new Uint8Array([0x53, 1, 2, 0x61, 1, 0x80, 0, 1, 0, 2, 0x78]),
      "first edit repeats actor": new Uint8Array([0x53, 1, 2, 0x61, 1, 0x04, 1, 0, 2, 0x78]),
      "first edit increments sequence": new Uint8Array([0x53, 1, 2, 0x61, 1, 0x08, 0, 0, 2, 0x78]),
      "first edit starts a chain": new Uint8Array([0x53, 1, 2, 0x61, 1, 0xFF, 2, 0x61]),
      "actor index out of bounds": new Uint8Array([0x53, 1, 2, 0x61, 1, 0x10, 5, 1, 2, 0x78]),
      "first insert uses previous character": new Uint8Array([0x53, 1, 2, 0x61, 1, 0x31, 0, 1, 2, 0x78]),
      "invalid delete flag": new Uint8Array([0x53, 1, 2, 0x61, 1, 0x52, 0, 1]),
      "invalid undo flag": new Uint8Array([0x53, 1, 2, 0x61, 1, 0x33, 0, 2]),
    }

    for (const [name, bad] of Object.entries(badInputs)) {
      expect(() => readEdits(bad), name).toThrow(TypeError)
    }

    expect(() => readEdits("not-bytes" as unknown as Uint8Array)).toThrow(TypeError)
  })
})
