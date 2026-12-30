import { expect, it } from "vitest"

import { createDocument } from "../src/document.ts"

it("skips fully deleted groups when editing the middle and end of a document", () => {
  const writer = createDocument("writer")
  for (let i = 0; i < 8_000; i++) writer.insert(i, String(i % 10))
  const original = "0123456789".repeat(800)
  const reader = createDocument("reader")
  reader.apply(writer.encode())
  expect(reader.text()).toBe(original)

  writer.delete(100, 7_800)
  writer.insert(100, "🚀")
  writer.delete(102, 100)
  writer.insert(102, "end")
  reader.apply(writer.encode(reader.stateVector()))
  expect(reader.text()).toBe(original.slice(0, 100) + "🚀end")
  reader.delete(100, 2)
  expect(reader.text()).toBe(original.slice(0, 100) + "end")
  reader.undo()
  for (let i = 0; i < 4; i++) writer.undo()
  reader.apply(writer.encode(reader.stateVector()))
  expect(reader.text()).toBe(original)
})

it("merges large offline branches in either order after overlapping deletes and undo", () => {
  const seed = createDocument("seed")
  for (let i = 0; i < 5_000; i++) seed.insert(i % 2 ? 0 : i, i % 7 ? "x" : "🚀")
  const left = createDocument("left")
  const right = createDocument("right")
  const snapshot = seed.encode()
  left.apply(snapshot)
  right.apply(snapshot)
  const vector = seed.stateVector()
  for (let i = 0; i < 1_500; i++) {
    left.insert(1_000 + i, "l")
    right.insert(1_000 + i, "r")
  }
  left.delete(500, 4_000)
  right.delete(900, 2_000)
  left.undo()
  const fromLeft = left.encode(vector)
  const fromRight = right.encode(vector)
  left.apply(fromRight)
  right.apply(fromLeft)
  expect(left.text()).toBe(right.text())
  right.undo()
  left.apply(right.encode(left.stateVector()))
  expect(left.text()).toBe(right.text())
  expect(left.text()).toContain("l".repeat(1_500))
  expect(left.text()).toContain("r".repeat(1_500))
})
