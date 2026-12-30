import { expect, it } from "vitest"

import { bytes, type Edit, readEdits } from "../src/codec.ts"

it("preserves byte lengths at the one-byte UTF-8 tag boundary", () => {
  const uuid = "550e8400-e29b-41d4-a716-446655440000"
  for (const text of ["x".repeat(63), "x".repeat(64), "é".repeat(32), "日".repeat(22), "🚀".repeat(16)]) {
    const edits: Edit[] = [[uuid, 1, 1, text]]
    const encoded = bytes(edits)
    expect(encoded[2]).toBe(72)
    expect(readEdits(encoded)).toEqual(edits)
  }
})

it("encodes consecutive keystrokes as one string with the original UTF-16 offsets", () => {
  for (const text of ["x".repeat(63), "x".repeat(64), "a".repeat(70) + "é", "a🚀b", "a\uD800b", "\uDC00x"]) {
    const edits: Edit[] = [["a", 1, 1, "x"]]
    for (let i = 0; i < text.length; i++) edits.push(["a", i + 2, i + 2, text[i], ["a", i + 1, 1]])
    const encoded = bytes(edits)
    expect(encoded[10]).toBe(0xFF)
    expect(encoded.subarray(11)).toEqual(bytes([["a", 1, 1, text]]).subarray(8))
    expect(readEdits(encoded)).toEqual(edits)
    expect(readEdits(bytes(edits, 1))).toEqual(edits.slice(1))
  }
})

it("preserves actor ordering when edits alternate between local and remote references", () => {
  const edits: Edit[] = [
    ["a", 1, 1, "hello"],
    ["a", 2, 2, "!", ["a", 1, 5]],
    ["a", 3, 5, "?", ["b", 1, 1]],
    ["b", 1, 4, "world", ["c", 1, 1]],
    ["a", 4, 8, [["d", 1, 0, 2], ["b", 1, 0, 1], ["a", 1, 0, 2]]],
    ["c", 1, 3, "seed"],
    ["d", 1, 2, "init"],
    ["a", 5, 9, null],
  ]
  const raw = bytes(edits)
  expect(readEdits(raw)).toEqual(edits)
})
