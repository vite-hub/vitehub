import { expect, it } from "vitest"

import { bytes, type Edit } from "../src/codec.ts"
import { createDocument } from "../src/document.ts"

function picker(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed * n / 2 ** 32)
  }
}

it("keeps offsets exact while a paste fragments into hundreds of runs and every edit is undone", () => {
  const pick = picker(7)
  const a = createDocument("a")
  const b = createDocument("b")
  a.onUpdate(b.apply)
  a.insert(0, "0123456789".repeat(200))
  const states = [a.text()]
  for (let i = 0; i < 600; i++) {
    const text = states[i]
    const offset = pick(text.length)
    const length = pick(3) ? 0 : Math.min(text.length - offset, 1 + pick(i % 50 ? 8 : 900))
    const value = length ? "" : `<${i}>`
    if (length) a.delete(offset, length)
    else a.insert(offset, value)
    states.push(text.slice(0, offset) + value + text.slice(offset + length))
    expect(a.text()).toBe(states[i + 1])
  }
  a.insert(a.text().length, "end")
  expect(a.text()).toBe(states[600] + "end")
  expect(b.text()).toBe(a.text())
  for (const text of states.toReversed()) {
    a.undo()
    expect(a.text()).toBe(text)
    expect(b.text()).toBe(text)
  }
  a.undo()
  a.insert(0, "again")
  expect(a.text()).toBe("again")
  expect(b.text()).toBe("again")
})

it("converges when two writers fragment the same paste offline and edits arrive shuffled", () => {
  const pick = picker(11)
  const a = createDocument("a")
  const b = createDocument("b")
  a.insert(0, "abcdefghij".repeat(50))
  b.apply(a.encode())
  const updates: Uint8Array[] = [a.encode()]
  for (const peer of [a, b]) {
    peer.onUpdate((update, source) => {
      if (source === undefined) updates.push(update)
    })
    for (let i = 0; i < 300; i++) {
      const size = peer.text().length
      const offset = pick(size)
      if (i % 7 === 6) peer.undo()
      else if (i % 3) peer.insert(offset, `${i} `)
      else peer.delete(offset, Math.min(size - offset, 1 + pick(12)))
    }
  }
  a.apply(b.encode(a.stateVector()))
  b.apply(a.encode(b.stateVector()))
  const reader = createDocument("reader")
  while (updates.length) reader.apply(updates.splice(pick(updates.length), 1)[0])
  expect(b.text()).toBe(a.text())
  expect(reader.text()).toBe(a.text())
  expect(reader.stateVector()).toEqual(a.stateVector())
})

it("restores accepted edits, undo entries and buffered edits when a later edit in the batch is invalid", () => {
  const doc = createDocument("reader")
  doc.apply(bytes([["a", 1, 1, "abc"], ["b", 1, 5, "!", ["a", 2, 1]]]))
  const snapshot = doc.encode()
  const next: Edit[] = [["a", 2, 2, "d", ["a", 1, 3]], ["a", 3, 3, null], ["a", 4, 4, null]]
  expect(() => doc.apply(bytes([...next, ["a", 5, 5, null]]))).toThrow("Invalid document edit")
  expect(() => doc.apply(bytes([...next, ["c", 1, 9, "x", ["b", 1, 2]]]))).toThrow("Invalid document edit")
  expect(doc.text()).toBe("abc")
  expect(doc.stateVector()).toEqual({ a: 1 })
  expect(doc.encode()).toEqual(snapshot)
  expect(doc.apply(bytes(next))).toBe(true)
  expect(doc.text()).toBe("!")
  expect(doc.stateVector()).toEqual({ a: 4, b: 1 })
})

it("resolves out-of-order multi-actor causal chains, concurrent offset-0 merges, and chunked splits identically", () => {
  const chainEdits: Edit[] = [["ready", 1, 1, "0"]]
  const actors = ["ready", "waiting", "invalid", ...Array.from({ length: 120 }, (_, i) => `actor-${i}`)]
  for (let i = 1; i < actors.length; i++) {
    chainEdits.push([actors[i]!, 1, i + 1, "x", [actors[i - 1]!, 1, 1]])
  }
  const forward = createDocument("fwd")
  const reverse = createDocument("rev")
  forward.apply(bytes(chainEdits))
  reverse.apply(bytes(chainEdits.toReversed()))
  expect(reverse.text()).toBe(forward.text())
  expect(reverse.stateVector()).toEqual(forward.stateVector())
  expect(reverse.apply(bytes(chainEdits.toReversed()))).toBe(false)

  const a = createDocument("a")
  const b = createDocument("b")
  for (let i = 0; i < 200; i++) {
    a.insert(0, `a${i}`)
    b.insert(0, `b${i}`)
  }
  const ab = createDocument("ab")
  const ba = createDocument("ba")
  ab.apply(a.encode())
  ab.apply(b.encode())
  ba.apply(b.encode())
  ba.apply(a.encode())
  const cold = createDocument("cold")
  cold.apply(ab.encode())
  expect(cold.text()).toBe(ab.text())
  expect(ba.text()).toBe(ab.text())

  const writer = createDocument("writer")
  const seed = "abcdefghij".repeat(40)
  writer.insert(0, seed)
  let expected = seed
  const pick = picker(99)
  for (let i = 0; i < 160; i++) {
    const pos = pick(expected.length + 1)
    writer.insert(pos, "|")
    expected = expected.slice(0, pos) + "|" + expected.slice(pos)
  }
  expect(writer.text()).toBe(expected)
  writer.delete(50, 300)
  expected = expected.slice(0, 50) + expected.slice(350)
  expect(writer.text()).toBe(expected)
  const reader = createDocument("reader")
  reader.apply(writer.encode())
  expect(reader.text()).toBe(expected)
  writer.undo()
  reader.apply(writer.encode(reader.stateVector()))
  expect(reader.text()).toBe(writer.text())
})

it("handles malformed batches, duplicate edits, and pending invalidation cleanly", () => {
  const doc = createDocument("local")
  expect(doc.apply(bytes([["b", 1, 2, "!", ["a", 1, 1]]]))).toBe(true)
  expect(doc.apply(bytes([["b", 1, 2, "!", ["a", 1, 1]]]))).toBe(false)
  expect(() => doc.apply(bytes([["b", 1, 2, "?", ["a", 1, 1]]]))).toThrow(expect.objectContaining({ code: "DOCUMENT_EDIT_CONFLICT" }))
  expect(doc.apply(bytes([["a", 1, 5, "ok"]]))).toBe(true)
  expect(doc.text()).toBe("ok")
  expect(doc.stateVector()).toEqual({ a: 1 })
  expect(doc.apply(bytes([["b", 1, 6, "!", ["a", 1, 2]]]))).toBe(true)
  expect(doc.text()).toBe("ok!")
})
