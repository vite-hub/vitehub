import { describe, expect, it, onTestFinished } from "vitest"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { equalityDeep } from "lib0/function"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"

import { realtimeStatusFingerprint } from "../src/document.ts"
import { realtimeErrorDiagnostics } from "../src/error-diagnostics.ts"
import { applyRealtimeSyncMessage, encodeSyncUpdate } from "../src/internal/server.ts"
import { planRealtimeSyncUpdate, realtimeStateBytes } from "../src/sync-update.ts"

function pendingStructRanges(update: Uint8Array) {
  const ranges = Y.createDeleteSet()
  for (const struct of Y.decodeUpdateV2(update).structs) {
    if (struct instanceof Y.Skip) continue
    const { client, clock } = struct.id
    const range = { clock, len: struct.length }
    const clientRanges = ranges.clients.get(client)
    if (clientRanges) clientRanges.push(range)
    else ranges.clients.set(client, [range])
  }
  return Y.mergeDeleteSets([ranges]).clients
}

function hasNewPendingRanges(before: Uint8Array | undefined | null, after: Uint8Array | undefined | null, rangesOf: typeof pendingStructRanges): boolean {
  if (!after || equalityDeep(before, after)) return false
  if (!before) return true
  const existing = rangesOf(before)
  for (const [client, ranges] of rangesOf(after)) {
    const known = existing.get(client) ?? []
    let index = 0
    for (const { clock, len } of ranges) {
      let range = known[index]
      while (range && range.clock + range.len <= clock) range = known[++index]
      if (!range || range.clock > clock || range.clock + range.len < clock + len) return true
    }
  }
  return false
}

function applyByCopy(data: Uint8Array, document: Y.Doc, origin: unknown, options: { maxStateBytes: number, readOnly?: boolean, protectStatus?: boolean }) {
  const apply = (target: Y.Doc) => {
    const decoder = decoding.createDecoder(data)
    decoding.readVarUint(decoder)
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    syncProtocol.readSyncMessage(decoder, encoder, target, origin)
    return encoding.length(encoder) > 1 ? encoding.toUint8Array(encoder) : undefined
  }
  const candidate = new Y.Doc()
  try {
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(document))
    const before = Y.snapshot(candidate)
    const pendingDeletes = candidate.store.pendingDs
    const pendingStructs = candidate.store.pendingStructs?.update
    const integratedUpdates: Uint8Array[] = []
    if (pendingStructs || pendingDeletes) candidate.on("update", (update: Uint8Array) => integratedUpdates.push(update))
    apply(candidate)
    if (
      hasNewPendingRanges(pendingStructs, candidate.store.pendingStructs?.update, pendingStructRanges)
      || hasNewPendingRanges(pendingDeletes, candidate.store.pendingDs, update => Y.decodeUpdateV2(update).ds.clients)
    ) {
      throw realtimeErrorDiagnostics.REALTIME_WRITE_REJECTED({ problem: "missing-state" })
    }
    if (options.readOnly && !Y.equalSnapshots(before, Y.snapshot(candidate))) throw realtimeErrorDiagnostics.REALTIME_WRITE_REJECTED({ problem: "read-only" })
    if (options.protectStatus !== false && realtimeStatusFingerprint(candidate) !== realtimeStatusFingerprint(document)) {
      throw realtimeErrorDiagnostics.REALTIME_WRITE_REJECTED({ problem: "status" })
    }
    if (Y.encodeStateAsUpdate(candidate).byteLength > options.maxStateBytes) throw realtimeErrorDiagnostics.REALTIME_DOCUMENT_TOO_LARGE()
    if (pendingStructs || pendingDeletes) {
      if (integratedUpdates.length) Y.applyUpdate(document, Y.mergeUpdates(integratedUpdates), origin)
      return
    }
  }
  finally {
    candidate.destroy()
  }
  return apply(document)
}

function outcome(run: () => Uint8Array | undefined): string {
  try {
    const response = run()
    return response ? `ok ${response.byteLength}` : "ok"
  }
  catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

function differential(seed: number) {
  let state = seed
  const next = (bound: number) => Math.floor((state = (state * 1103515245 + 12345) % 2147483648) / 65536) % bound
  const word = () => "abcdefgh😀".slice(0, 1 + next(9)).repeat(1 + next(4))
  const seedDocument = new Y.Doc()
  seedDocument.getText("body").insert(0, "start ")
  seedDocument.getText("rich").insert(0, "bold", { bold: true })
  seedDocument.getMap("status").set("phase", "ready")
  seedDocument.getMap("fields").set("nested", new Y.Map())
  const server = new Y.Doc()
  Y.applyUpdate(server, Y.encodeStateAsUpdate(seedDocument))
  const fast = new Y.Doc()
  const full = new Y.Doc()
  for (const document of [fast, full]) {
    document.getText("body")
    document.getText("rich")
    document.getMap("status")
    document.getMap("fields")
    Y.applyUpdate(document, Y.encodeStateAsUpdate(seedDocument))
  }
  const fresh = () => {
    const client = new Y.Doc()
    Y.applyUpdate(client, Y.encodeStateAsUpdate(full))
    return client
  }
  const clients = [fresh(), fresh(), fresh()]
  const undo = clients.map(client => new Y.UndoManager(client.getText("body")))
  const held: Uint8Array[] = []
  const late = new Map<number, Uint8Array>()
  const direct = (update: Uint8Array) => {
    for (const document of [fast, full]) Y.applyUpdate(document, update, "server")
  }
  const counts = { fast: 0, accepted: 0, quota: 0, status: 0, readOnly: 0, missing: 0 }
  for (let step = 0; step < 600; step++) {
    const due = late.get(step)
    if (due) direct(due)
    if (next(8) === 0) {
      Y.applyUpdate(server, Y.encodeStateAsUpdate(full))
      const before = Y.encodeStateVector(server)
      const text = server.getText("body")
      const write = next(6)
      if (write === 0) server.getMap("status").set("phase", `step ${step}`)
      else if (write === 1) text.insert(next(text.length + 1), word())
      else if (write === 2 && text.length) text.delete(next(text.length), 1)
      else if (write === 3) server.getMap("fields").set("nested", new Y.Map())
      else if (write === 4) server.getText("rich").insert(0, word(), { bold: true })
      else {
        const first = Y.encodeStateVector(server)
        text.insert(0, "a")
        const second = Y.encodeStateVector(server)
        text.insert(1, "b")
        late.set(step + 1 + next(6), Y.encodeStateAsUpdate(server, first))
        direct(Y.encodeStateAsUpdate(server, second))
        continue
      }
      direct(Y.encodeStateAsUpdate(server, before))
    }
    const index = next(clients.length)
    const client = clients[index]!
    const updates: Uint8Array[] = []
    const capture = (update: Uint8Array) => updates.push(update)
    client.on("update", capture)
    const body = client.getText("body")
    const kind = next(20)
    if (kind < 8) body.insert(next(body.length + 1), word())
    else if (kind < 12 && body.length) {
      const at = next(body.length)
      body.delete(at, 1 + next(Math.min(40, body.length - at)))
    }
    else if (kind === 12) client.getMap("fields").set(`f${next(5)}`, next(2) ? word() : { n: next(100) })
    else if (kind === 13) client.getMap("status").set("phase", word())
    else if (kind === 14) client.getText("rich").insert(next(client.getText("rich").length + 1), word(), next(2) ? { bold: true } : {})
    else if (kind === 15 && client.getText("rich").length) client.getText("rich").delete(0, 1)
    else if (kind === 16) client.getMap("fields").set("nested", new Y.Map())
    else if (kind === 17) client.getMap<Y.Map<string>>("fields").get("nested")?.set(`k${next(3)}`, word())
    else if (kind === 18) undo[index]!.undo()
    else body.insert(body.length, word())
    client.off("update", capture)
    const update = updates.length ? Y.mergeUpdates(updates) : Y.encodeStateAsUpdate(client, Y.encodeStateVector(full))
    if (next(10) === 0) {
      held.push(update)
      continue
    }
    const message = next(4) === 0 && held.length ? encodeSyncUpdate(held.shift()!) : encodeSyncUpdate(update)
    const options = { maxStateBytes: Y.encodeStateAsUpdate(full).byteLength + next(5) * 200 - 100, readOnly: next(12) === 0, protectStatus: next(10) !== 0 }
    const plan = planRealtimeSyncUpdate(decoding.readVarUint8Array(decoding.createDecoder(message.subarray(2))), fast, options.protectStatus ? "status" : undefined)
    if (plan && !options.readOnly && realtimeStateBytes(fast).bytes + plan.bound <= options.maxStateBytes) counts.fast++
    const expected = outcome(() => applyByCopy(message, full, "peer", options))
    const actual = outcome(() => applyRealtimeSyncMessage(message, fast, "peer", options))
    expect(actual, `step ${step}`).toBe(expected)
    expect(Y.encodeStateAsUpdate(fast)).toEqual(Y.encodeStateAsUpdate(full))
    if (!fast.store.pendingStructs && !fast.store.pendingDs) expect(realtimeStateBytes(fast).bytes).toBeGreaterThanOrEqual(Y.encodeStateAsUpdate(fast).byteLength)
    if (expected.startsWith("ok")) counts.accepted++
    else if (expected.includes("room quota") || expected.includes("8 MiB")) counts.quota++
    else if (expected.includes("read-only")) counts.readOnly++
    else if (expected.includes("status")) counts.status++
    else counts.missing++
    if (!expected.startsWith("ok") || next(5) === 0) {
      clients[index]!.destroy()
      clients[index] = fresh()
      undo[index] = new Y.UndoManager(clients[index]!.getText("body"))
    }
  }
  return counts
}

describe("sync update checks", () => {
  it("only plans updates whose declared client sections match the decoded clients", () => {
    const first = new Y.Doc()
    const second = new Y.Doc()
    const room = new Y.Doc()
    onTestFinished(() => {
      first.destroy()
      second.destroy()
      room.destroy()
    })
    first.clientID = 1
    second.clientID = 2
    room.getText("body")
    first.getText("body").insert(0, "first")
    second.getText("body").insert(0, "second")
    const merged = Y.mergeUpdates([Y.encodeStateAsUpdate(first), Y.encodeStateAsUpdate(second)])
    expect(planRealtimeSyncUpdate(merged, room, "status")?.changes).toBe(true)

    const sectionCount = 1
    const structCount = 0
    const startClock = 0
    const deleteClientCount = 0
    const emptySection = Uint8Array.of(sectionCount, structCount, first.clientID, startClock, deleteClientCount)
    expect(planRealtimeSyncUpdate(emptySection, room, "status")).toBeUndefined()
  })

  it("rejects a struct that extends a known status write into another map", () => {
    const documents = [new Y.Doc(), new Y.Doc()]
    const seedDocument = new Y.Doc()
    seedDocument.getMap("fields").set("x", "old")
    seedDocument.getMap("status").set("phase", "ready")
    const encoder = encoding.createEncoder()
    for (const value of [1, 1, seedDocument.clientID, Y.getState(seedDocument.store, seedDocument.clientID) - 1]) encoding.writeVarUint(encoder, value)
    encoding.writeUint8(encoder, 32 | 8)
    encoding.writeVarUint(encoder, 1)
    encoding.writeVarString(encoder, "fields")
    encoding.writeVarString(encoder, "x")
    encoding.writeVarUint(encoder, 2)
    encoding.writeAny(encoder, "a")
    encoding.writeAny(encoder, "b")
    encoding.writeVarUint(encoder, 0)
    const message = encodeSyncUpdate(encoding.toUint8Array(encoder))
    for (const document of documents) {
      document.getMap("fields")
      document.getMap("status")
      Y.applyUpdate(document, Y.encodeStateAsUpdate(seedDocument))
    }
    const [fast, full] = documents as [Y.Doc, Y.Doc]
    const expected = outcome(() => applyByCopy(message, full, "peer", { maxStateBytes: 4096 }))
    expect(expected).toContain("status")
    expect(outcome(() => applyRealtimeSyncMessage(message, fast, "peer", { maxStateBytes: 4096 }))).toBe(expected)
    expect(fast.getMap("status").toJSON()).toEqual({ phase: "ready" })
  })

  it.each([1, 2, 3])("accept and reject the same updates as a full copy of the document, seed %i", (seed) => {
    const counts = differential(seed)
    expect(counts.quota).toBeGreaterThan(10)
    expect(counts.accepted).toBeGreaterThan(100)
    expect(counts.fast).toBeGreaterThan(50)
    expect(counts.status + counts.readOnly + counts.missing).toBeGreaterThan(10)
  })

  it.each([11, 22, 33])("matches full-copy semantics for TipTap Y.XmlFragment/Y.XmlElement/Y.XmlText with marks, seed %i", (seed) => {
    let state = seed
    const next = (bound: number) => Math.floor((state = (state * 1103515245 + 12345) % 2147483648) / 65536) % bound
    const word = () => "hello world ✨".slice(0, 1 + next(12)).repeat(1 + next(3))
    const mark = () => {
      const choice = next(4)
      if (choice === 0) return { bold: true }
      if (choice === 1) return { italic: true }
      if (choice === 2) return { link: { href: `https://example.com/${next(5)}` } }
      return {}
    }

    const seedDoc = new Y.Doc()
    seedDoc.getMap("status").set("phase", "ready")
    seedDoc.getMap("fields").set("title", "Start")
    const seedBody = seedDoc.getXmlFragment("body")
    for (let i = 0; i < 3; i++) {
      const p = new Y.XmlElement("paragraph")
      const t = new Y.XmlText()
      t.insert(0, `paragraph ${i} `, i === 0 ? { bold: true } : undefined)
      p.insert(0, [t])
      seedBody.push([p])
    }

    const fast = new Y.Doc()
    const full = new Y.Doc()
    for (const doc of [fast, full]) {
      doc.getXmlFragment("body")
      doc.getMap("status")
      doc.getMap("fields")
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(seedDoc))
    }
    const fresh = () => {
      const client = new Y.Doc()
      Y.applyUpdate(client, Y.encodeStateAsUpdate(full))
      return client
    }
    const clients = [fresh(), fresh()]
    const held: Uint8Array[] = []
    const counts = { fast: 0, accepted: 0, quota: 0, status: 0, readOnly: 0, missing: 0 }

    for (let step = 0; step < 450; step++) {
      const index = next(clients.length)
      const client = clients[index]!
      const updates: Uint8Array[] = []
      const capture = (update: Uint8Array) => updates.push(update)
      client.on("update", capture)
      const body = client.getXmlFragment("body")
      const kind = next(16)
      if (kind < 4) {
        const p = new Y.XmlElement(next(2) ? "paragraph" : "heading")
        if (p.nodeName === "heading") p.setAttribute("level", String(1 + next(3)))
        const t = new Y.XmlText()
        t.insert(0, word(), mark())
        p.insert(0, [t])
        body.insert(next(body.length + 1), [p])
      }
      else if (kind < 8 && body.length > 0) {
        const el = body.get(next(body.length))
        if (el instanceof Y.XmlElement && el.length > 0) {
          const text = el.get(0)
          if (text instanceof Y.XmlText) text.insert(next(text.length + 1), word(), mark())
        }
      }
      else if (kind < 11 && body.length > 0) {
        const el = body.get(next(body.length))
        if (el instanceof Y.XmlElement && el.length > 0) {
          const text = el.get(0)
          if (text instanceof Y.XmlText && text.length > 0) {
            const at = next(text.length)
            const len = 1 + next(Math.min(10, text.length - at))
            if (next(2)) text.delete(at, len)
            else text.format(at, len, mark())
          }
        }
      }
      else if (kind === 11 && body.length > 1) {
        body.delete(next(body.length), 1)
      }
      else if (kind === 12 && body.length > 0) {
        const el = body.get(next(body.length))
        if (el instanceof Y.XmlElement) el.setAttribute("data-k", word())
      }
      else if (kind === 13) {
        client.getMap("status").set("phase", word())
      }
      else if (kind === 14) {
        client.getMap("fields").set(`k${next(4)}`, next(2) ? word() : new Y.Map())
      }
      else {
        const p = new Y.XmlElement("paragraph")
        p.insert(0, [new Y.XmlText(word())])
        body.push([p])
      }
      client.off("update", capture)
      const update = updates.length ? Y.mergeUpdates(updates) : Y.encodeStateAsUpdate(client, Y.encodeStateVector(full))
      if (next(12) === 0) {
        held.push(update)
        continue
      }
      const message = next(5) === 0 && held.length ? encodeSyncUpdate(held.shift()!) : encodeSyncUpdate(update)
      const options = {
        maxStateBytes: Y.encodeStateAsUpdate(full).byteLength + next(5) * 400 - 150,
        readOnly: next(12) === 0,
        protectStatus: next(10) !== 0,
      }
      const plan = planRealtimeSyncUpdate(decoding.readVarUint8Array(decoding.createDecoder(message.subarray(2))), fast, options.protectStatus ? "status" : undefined)
      if (plan && !options.readOnly && realtimeStateBytes(fast).bytes + plan.bound <= options.maxStateBytes) counts.fast++
      const expected = outcome(() => applyByCopy(message, full, "peer", options))
      const actual = outcome(() => applyRealtimeSyncMessage(message, fast, "peer", options))
      expect(actual, `tiptap seed ${seed} step ${step}`).toBe(expected)
      expect(Y.encodeStateAsUpdate(fast)).toEqual(Y.encodeStateAsUpdate(full))
      if (!fast.store.pendingStructs && !fast.store.pendingDs) {
        expect(realtimeStateBytes(fast).bytes).toBeGreaterThanOrEqual(Y.encodeStateAsUpdate(fast).byteLength)
      }
      if (expected.startsWith("ok")) counts.accepted++
      else if (expected.includes("room quota") || expected.includes("8 MiB")) counts.quota++
      else if (expected.includes("read-only")) counts.readOnly++
      else if (expected.includes("status")) counts.status++
      else counts.missing++
      if (!expected.startsWith("ok") || next(6) === 0) {
        clients[index]!.destroy()
        clients[index] = fresh()
      }
    }
    expect(counts.fast).toBeGreaterThan(80)
    expect(counts.accepted).toBeGreaterThan(100)
    expect(counts.quota).toBeGreaterThan(5)
    expect(counts.status + counts.readOnly).toBeGreaterThan(10)
    seedDoc.destroy()
    fast.destroy()
    full.destroy()
    for (const c of clients) c.destroy()
  })
})
