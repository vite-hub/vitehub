import { expect, it, vi } from "vitest"

import { bytes, type Edit } from "../src/codec.ts"
import { createDocument, type SyncDocument } from "../src/document.ts"

it("gives concurrent tabs independent writers and encodes a web response body", async () => {
  const first: SyncDocument = createDocument()
  const second = createDocument()
  first.insert(0, "a")
  second.insert(0, "b")
  const response = new Response(first.encode())
  second.apply(new Uint8Array(await response.arrayBuffer()))
  first.apply(second.encode(first.stateVector()))
  expect(first.text()).toBe(second.text())
  expect(Object.keys(first.stateVector())).toHaveLength(2)
  first.undo()
  expect(first.text()).toBe("b")
})

it("checks clocks, insertion points and all deletion spans when replaying edits", () => {
  const doc = createDocument("reader")
  const edits: Edit[] = [
    ["a", 1, 1, "abc"],
    ["a", 2, 2, "!", ["a", 1, 2]],
    ["a", 3, 3, [["a", 1, 0, 1], ["a", 1, 2, 3]]],
    ["a", 4, 4, null],
  ]
  doc.apply(bytes(edits))
  expect(doc.apply(bytes(edits))).toBe(false)
  const conflicts: Edit[] = [
    ["a", 1, 2, "abc"],
    ["a", 2, 2, "!"],
    ["a", 2, 2, "!", ["a", 1, 1]],
    ["a", 3, 3, [["a", 1, 0, 1]]],
    ["a", 3, 3, [["a", 1, 0, 1], ["a", 1, 1, 3]]],
    ["a", 4, 4, "!"],
  ]
  for (const edit of conflicts) {
    expect(() => doc.apply(bytes([edit]))).toThrow(expect.objectContaining({ code: "DOCUMENT_EDIT_CONFLICT" }))
  }
  expect(doc.text()).toBe("ab!c")
})

it("rejects whole batches without keeping edits, undo entries or pending conflicts", () => {
  const doc = createDocument("a")
  const vector = doc.stateVector()
  const snapshot = doc.encode()
  const batches: Edit[][] = [
    [["a", 1, 1, "a"], ["a", 2, 2, "b", ["a", 1, 5]]],
    [["a", 1, 1, "a"], ["a", 1, 1, "conflict"]],
    [["a", 2, 2, "a"], ["a", 2, 2, "conflict"]],
    [["a", 1, 1, "a"], ["b", 1, 2, [["a", 1, 0, 2]]]],
    [["a", 1, 1, "a"], ["a", 2, 2, null], ["a", 3, 3, null]],
    [["a", 1, 2, "a"], ["a", 2, 2, "b"]],
  ]
  for (const batch of batches) {
    const update = bytes(batch)
    expect(() => doc.apply(update)).toThrow()
    expect(doc.text()).toBe("")
    expect(doc.stateVector()).toEqual(vector)
    expect(doc.encode()).toEqual(snapshot)
    doc.undo()
    expect(doc.encode()).toEqual(snapshot)
  }
  doc.insert(0, "valid")
  expect(doc.text()).toBe("valid")
})

it("keeps concurrent insertions together and preserves other writers when undoing", () => {
  const a = createDocument("a")
  const b = createDocument("b")
  a.insert(0, "[]")
  b.apply(a.encode())
  a.insert(1, "ab")
  b.insert(1, "cd")
  a.insert(2, "A")
  b.insert(2, "B")
  a.apply(b.encode(a.stateVector()))
  b.apply(a.encode(b.stateVector()))
  expect(a.text()).toBe("[cBdaAb]")
  expect(b.text()).toBe(a.text())
  b.insert(5, "!")
  a.apply(b.encode(a.stateVector()))
  a.undo()
  a.undo()
  b.apply(a.encode(b.stateVector()))
  expect(a.text()).toBe("[cBd!]")
  expect(b.text()).toBe(a.text())
})

it("undoes only one delete across overlapping ranges and concurrent inserts", () => {
  const a = createDocument("a")
  const b = createDocument("b")
  const c = createDocument("c")
  a.insert(0, "abcdef")
  b.apply(a.encode())
  c.apply(a.encode())
  a.delete(1, 3)
  b.delete(2, 3)
  c.insert(3, "!")
  a.apply(b.encode())
  a.apply(c.encode())
  expect(a.text()).toBe("a!f")
  a.undo()
  expect(a.text()).toBe("ab!f")
  b.apply(a.encode(b.stateVector()))
  b.undo()
  c.apply(b.encode(c.stateVector()))
  expect(c.text()).toBe("abc!def")
  c.undo()
  a.apply(c.encode(a.stateVector()))
  expect(a.text()).toBe("abcdef")
})

it("retains unresolved deltas across snapshots without acknowledging gaps or echoing", () => {
  const a = createDocument("__proto__")
  const b = createDocument("constructor")
  const observer = createDocument("receiver")
  const updates: Uint8Array[] = []
  const off = a.onUpdate(update => updates.push(update))
  const remote = vi.fn()
  observer.onUpdate(remote)
  a.insert(0, "one")
  a.insert(3, " two")
  a.delete(0, 1)
  b.apply(a.encode())
  b.insert(6, "!")
  const last = b.encode(a.stateVector())
  expect(observer.apply(last)).toBe(true)
  expect(observer.apply(last)).toBe(false)
  expect(observer.apply(updates[2])).toBe(true)
  expect(observer.apply(updates[0])).toBe(true)
  expect(observer.stateVector()).toEqual({ ["__proto__"]: 1 })
  const restored = createDocument("fresh")
  restored.apply(observer.encode())
  expect(restored.text()).toBe("one")
  const vector = JSON.parse(JSON.stringify(restored.stateVector()))
  const delta = a.encode(vector)
  for (const peer of [observer, restored]) {
    expect(peer.apply(delta)).toBe(true)
    expect(peer.apply(delta)).toBe(false)
    expect(peer.text()).toBe("ne two!")
    expect(peer.stateVector()).toEqual(b.stateVector())
    expect(peer.apply(b.encode(peer.stateVector()))).toBe(false)
  }
  expect(remote.mock.calls).toEqual([[last, "remote"], [updates[2], "remote"], [updates[0], "remote"], [delta, "remote"]])
  off()
  a.undo()
  expect(updates).toHaveLength(3)
})

it("reconnects across deleted runs and edits the restored text", () => {
  const writer = createDocument("writer")
  const peer = createDocument("peer")
  const seed = "abcdefghijklmnopqrstuvwxyz".repeat(10)
  writer.insert(0, seed)
  peer.apply(writer.encode())
  for (let i = seed.length; i > 0; i--) writer.insert(i, ".")
  const expanded = [...seed].join(".") + "."
  writer.delete(3, expanded.length - 6)
  const delta = writer.encode(peer.stateVector())
  peer.apply(delta)
  expect(peer.text()).toBe(expanded.slice(0, 3) + expanded.slice(-3))

  peer.insert(3, "!")
  writer.undo()
  peer.apply(writer.encode(peer.stateVector()))
  writer.apply(peer.encode(writer.stateVector()))
  const restored = expanded.slice(0, 3) + "!" + expanded.slice(3)
  expect(peer.text()).toBe(restored)
  expect(writer.text()).toBe(restored)
  peer.delete(1, restored.length - 2)
  expect(peer.text()).toBe("a.")
  peer.undo()
  expect(peer.text()).toBe(restored)
})

it("appends after the last visible character when a deleted suffix is restored", () => {
  const a = createDocument("a")
  const b = createDocument("b")
  a.insert(0, "abc")
  a.delete(1, 2)
  b.apply(a.encode())
  b.insert(1, "!")
  a.undo()
  a.apply(b.encode(a.stateVector()))
  b.apply(a.encode(b.stateVector()))
  expect(a.text()).toBe("a!bc")
  expect(b.text()).toBe(a.text())
})

it("uses UTF-16 offsets and preserves split surrogate pairs on the wire", () => {
  const a = createDocument("a")
  const b = createDocument("b")
  a.onUpdate(b.apply)
  a.insert(0, "😃e\u0301")
  a.insert(1, "\ud800")
  expect(b.text()).toBe("\ud83d\ud800\ude03e\u0301")
  a.delete(1, 1)
  expect(b.text()).toBe("😃e\u0301")
  a.delete(2, 2)
  expect(b.text()).toBe("😃")
  a.undo()
  a.undo()
  a.undo()
  expect(b.text()).toBe("😃e\u0301")
})

it("sends a large paste once and addresses it by range in subsequent edits", () => {
  const a = createDocument("a")
  const b = createDocument("b")
  const paste = "x".repeat(1_000_000)
  a.insert(0, paste)
  const snapshot = a.encode()
  expect(snapshot.byteLength).toBeLessThan(paste.length + 100)
  b.apply(snapshot)
  a.insert(500_000, "!")
  a.delete(1, paste.length - 1)
  const delta = a.encode(b.stateVector())
  expect(delta.byteLength).toBeLessThan(200)
  b.apply(delta)
  expect(b.text()).toBe("xx")
  a.undo()
  b.apply(a.encode(b.stateVector()))
  expect(b.text()).toBe(paste.slice(0, 500_000) + "!" + paste.slice(500_000))
})

it("rejects malformed deltas and invalid local ranges and skips empty edits", () => {
  expect(() => createDocument("")).toThrow()
  const doc = createDocument("a")
  const update = vi.fn()
  doc.onUpdate(update)
  for (const data of [
    new Uint8Array([255]),
    bytes([["a", 1, 1, "x"]]).slice(0, -1),
    bytes([["a", 1, 1, ""]]),
    bytes([["a", 1, 1, [["b", 1, 0, 1]]]]),
    bytes([["a", 2, 2, [["a", 1, 0, 0]]]]),
  ]) {
    expect(() => doc.apply(data)).toThrow()
  }
  expect(() => doc.encode({ a: -1 })).toThrow()
  expect(() => doc.insert(-1, "x")).toThrow()
  expect(() => doc.insert(0.5, "x")).toThrow()
  expect(() => doc.delete(0, 1)).toThrow()
  expect(() => doc.delete(0, NaN)).toThrow()
  doc.insert(0, "")
  doc.delete(0, 0)
  doc.undo()
  expect(update).not.toHaveBeenCalled()
})

it("converges after shuffled repeated edits from four disconnected writers", () => {
  const edits: Uint8Array[] = []
  const peers = ["a", "b", "c", "d"].map(createDocument)
  let seed = 42
  function pick(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed * n / 2 ** 32)
  }
  for (const peer of peers) peer.onUpdate((update, source) => {
    if (source === undefined) edits.push(update)
  })
  for (let i = 0; i < 500; i++) {
    const peer = peers[pick(peers.length)]
    const before = peer.text()
    const offset = pick(before.length + 1)
    const choice = pick(8)
    if (choice === 0 && edits.length) peer.apply(edits[pick(edits.length)])
    else if (choice === 1) peer.undo()
    else if (choice === 2) peer.apply(peers[pick(peers.length)].encode(peer.stateVector()))
    else if (choice < 5 && offset < before.length) {
      const length = 1 + pick(before.length - offset)
      peer.delete(offset, length)
      expect(peer.text()).toBe(before.slice(0, offset) + before.slice(offset + length))
    }
    else {
      const value = ["🎵", "x", "猫", "e\u0301"][pick(4)]
      peer.insert(offset, value)
      expect(peer.text()).toBe(before.slice(0, offset) + value + before.slice(offset))
    }
  }
  const fresh = createDocument("fresh")
  for (const peer of [...peers, fresh]) {
    for (let i = edits.length - 1; i >= 0; i--) {
      const j = pick(i + 1)
      const edit = edits[j]
      edits[j] = edits[i]
      edits[i] = edit
      peer.apply(edit)
      expect(peer.apply(edit)).toBe(false)
    }
    expect(peer.text()).toBe(peers[0].text())
    expect(peer.stateVector()).toEqual(peers[0].stateVector())
  }
})

it("retains a pending edit when a rejected batch supplies an invalid dependency", () => {
  const doc = createDocument("reader")
  const pending = bytes([["b", 1, 2, "!", ["a", 1, 2]]])
  doc.apply(pending)
  const snapshot = doc.encode()
  expect(() => doc.apply(bytes([
    ["a", 1, 1, "x"],
    ["c", 1, 2, "x", ["a", 1, 3]],
  ]))).toThrow()
  expect(doc.encode()).toEqual(snapshot)
  expect(doc.apply(pending)).toBe(false)
  doc.apply(bytes([["a", 1, 1, "ok"]]))
  expect(doc.text()).toBe("ok!")
})

it("refreshes visible text across blocks after overlapping deletes and undo", () => {
  const a = createDocument("a")
  const b = createDocument("b")
  const text = "0123456789".repeat(20)
  for (let i = 0; i < text.length; i++) a.insert(i, text[i])
  b.apply(a.encode())
  expect(a.text()).toBe(text)
  expect(b.text()).toBe(text)
  a.delete(5, 120)
  b.delete(85, 100)
  expect(a.text()).toBe(text.slice(0, 5) + text.slice(125))
  expect(b.text()).toBe(text.slice(0, 85) + text.slice(185))
  a.apply(b.encode(a.stateVector()))
  expect(a.text()).toBe(text.slice(0, 5) + text.slice(185))
  a.undo()
  expect(a.text()).toBe(b.text())
  b.undo()
  a.apply(b.encode(a.stateVector()))
  expect(a.text()).toBe(text)
})
