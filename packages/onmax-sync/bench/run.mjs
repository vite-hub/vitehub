#!/usr/bin/env node
import assert from "node:assert/strict"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { gzipSync } from "node:zlib"
import * as esbuild from "esbuild"
import * as Y from "yjs"

const yjsOnly = process.argv.includes("--yjs-only")
const distDir = resolve(dirname(fileURLToPath(import.meta.url)), "../dist")
const TOKENS = ["a", " ", "sync ", "café", "crdt ", "\nline ", "123", "🚀", "edit."]
const CHARS = [..."abcdefghijklmnopqrstuvwxyz   .,\n", "é", "🚀"]

const p95 = (xs) => +[...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))].toFixed(1)
const avg = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)
const rng = (s) => () => {
  s = (s + 0x6D2B79F5) >>> 0
  let t = Math.imul(s ^ (s >>> 15), 1 | s)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const snap = (s, i) => {
  const p = Math.max(0, Math.min(s.length, i))
  return p > 0 && p < s.length && s.charCodeAt(p) >= 0xDC00 && s.charCodeAt(p) <= 0xDFFF ? p - 1 : p
}
const seedText = (n) => "The quick brown fox jumps over the lazy dog. Café sync 123.\n".repeat(Math.ceil(n / 60)).slice(0, n)
const applyOp = (doc, op) => (op[0] === 0 ? doc.insert(op[1], op[2]) : doc.delete(op[1], op[2]))

function makeTrace(size, warmup, count, typing, seed) {
  const rand = rng(seed), initial = seedText(size), ops = []
  let ref = initial, cur = Math.floor(ref.length / 2), burst = 0
  for (let i = 0; i < warmup + count; i++) {
    if (typing && --burst <= 0) { cur = snap(ref, Math.floor(rand() * (ref.length + 1))); burst = 25 + Math.floor(rand() * 35) }
    const pos = typing ? cur : snap(ref, rand() < 0.6 ? cur + Math.floor((rand() - 0.5) * 128) : Math.floor(rand() * (ref.length + 1)))
    if (rand() < (typing ? 0.14 : 0.3) && ref.length > 32 && (typing ? pos > 3 : pos < ref.length)) {
      const start = typing ? snap(ref, pos - 1 - Math.floor(rand() * 3)) : pos
      const end = snap(ref, Math.min(ref.length, typing ? pos : start + 1 + Math.floor(rand() * 6)))
      if (end > start) { ref = ref.slice(0, start) + ref.slice(end); cur = start; ops.push([1, start, end - start]); continue }
    }
    const text = (typing ? CHARS : TOKENS)[Math.floor(rand() * (typing ? CHARS.length : TOKENS.length))]
    ref = ref.slice(0, pos) + text + ref.slice(pos)
    cur = pos + text.length
    ops.push([0, pos, text])
  }
  return { initial, ops, warmup, expected: ref }
}

function createYjsDoc(actor) {
  const doc = new Y.Doc()
  let h = 2166136261
  for (let i = 0; i < actor.length; i++) h = Math.imul(h ^ actor.charCodeAt(i), 16777619)
  doc.clientID = (h >>> 0) || 1
  const text = doc.getText("content"), local = Symbol("local"), remote = Symbol("remote")
  const um = new Y.UndoManager(text, { captureTimeout: 0, trackedOrigins: new Set([local]) })
  const listeners = new Set()
  doc.on("update", (u, o) => { if (o === local || o === um) for (const fn of listeners) fn(u) })
  return {
    insert: (o, s) => doc.transact(() => text.insert(o, s), local),
    delete: (o, n) => doc.transact(() => text.delete(o, n), local),
    undo: () => um.undo(),
    text: () => text.toString(),
    apply: (b) => Y.applyUpdate(doc, b, remote),
    encode: (v) => (v === undefined ? Y.encodeStateAsUpdate(doc) : Y.encodeStateAsUpdate(doc, v)),
    stateVector: () => Y.encodeStateVector(doc),
    onUpdate: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
  }
}

async function bundleSize(opts) {
  const out = await esbuild.build({ bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true, write: false, ...opts })
  const raw = out.outputFiles[0].contents
  return { minB: raw.byteLength, gzipB: gzipSync(raw, { level: 9 }).byteLength }
}

function runTrace(create, trace, read = false) {
  const w = create("writer"), r = create("reader"), q = []
  let remoteEmits = 0
  w.onUpdate((u) => q.push(u))
  r.onUpdate((u, source) => { if (source === undefined) remoteEmits += u.byteLength })
  w.insert(0, trace.initial); q.length = 0; r.apply(w.encode())
  const localUs = [], remoteUs = [], deltaB = []
  for (let i = 0; i < trace.ops.length; i++) {
    q.length = 0
    const t0 = process.hrtime.bigint()
    applyOp(w, trace.ops[i])
    const localText = read && w.text()
    const t1 = process.hrtime.bigint()
    assert.ok(q.length > 0 && q[0].byteLength > 0)
    const t2 = process.hrtime.bigint()
    for (const u of q) r.apply(u)
    const remoteText = read && r.text()
    const t3 = process.hrtime.bigint()
    if (read) assert.equal(localText, remoteText)
    if (i >= trace.warmup) {
      localUs.push(Number(t1 - t0) / 1e3)
      remoteUs.push(Number(t3 - t2) / 1e3)
      deltaB.push(q.reduce((s, u) => s + u.byteLength, 0))
    }
  }
  const finalText = w.text()
  assert.equal(finalText, trace.expected); assert.equal(r.text(), trace.expected); assert.equal(remoteEmits, 0)
  return { localP95us: p95(localUs), remoteP95us: p95(remoteUs), deltaAvgB: avg(deltaB), snapB: w.encode().byteLength, finalText }
}

function runSyncAndUndo(create, coldTrace, incTrace) {
  const src = create("cold-src")
  src.onUpdate(() => {}); src.insert(0, coldTrace.initial)
  for (const op of coldTrace.ops) applyOp(src, op)
  const coldEnc = [], coldApply = [], incEnc = [], incApply = []
  let snapB = 0, diffB = 0, incSnapB = 0
  for (let i = -10; i < 100; i++) {
    const peer = create(`cold-${i}`)
    peer.onUpdate(() => {})
    const t0 = process.hrtime.bigint(), snapBytes = src.encode(), t1 = process.hrtime.bigint()
    peer.apply(snapBytes)
    const t2 = process.hrtime.bigint()
    assert.equal(peer.text(), coldTrace.expected); snapB = snapBytes.byteLength
    if (i >= 0) { coldEnc.push(Number(t1 - t0) / 1e3); coldApply.push(Number(t2 - t1) / 1e3) }

    const a = create(`inc-a-${i}`), b = create(`inc-b-${i}`)
    a.onUpdate(() => {}); b.onUpdate(() => {}); a.insert(0, incTrace.initial); b.apply(a.encode())
    for (const op of incTrace.ops) applyOp(a, op)
    const s0 = process.hrtime.bigint(), diff = a.encode(b.stateVector()), s1 = process.hrtime.bigint()
    b.apply(diff)
    const s2 = process.hrtime.bigint()
    assert.equal(b.text(), incTrace.expected); diffB = diff.byteLength; incSnapB = a.encode().byteLength
    if (i >= 0) { incEnc.push(Number(s1 - s0) / 1e3); incApply.push(Number(s2 - s1) / 1e3) }
  }
  const initial = seedText(10_000), a = create("alice"), b = create("bob"), qa = [], qb = []
  a.onUpdate((u, source) => { if (source === undefined) qa.push(u) })
  b.onUpdate((u, source) => { if (source === undefined) qb.push(u) })
  a.insert(0, initial); b.apply(a.encode()); qa.length = qb.length = 0
  let ref = initial, ca = 200, cb = 8_000
  const undoUs = [], remoteUs = [], undoB = []
  for (let i = 0; i < 120; i++) {
    const ta = `A${i} `, tb = `B${i} `
    a.insert(ca, ta); b.insert(cb, tb)
    for (const u of qb) a.apply(u); for (const u of qa) b.apply(u); qa.length = qb.length = 0
    ref = ref.slice(0, ca) + ta + ref.slice(ca, cb) + tb + ref.slice(cb)
    const undoAt = ca; ca += ta.length; cb += ta.length + tb.length
    if ((i + 1) % 4 === 0) {
      const t0 = process.hrtime.bigint(); a.undo(); const t1 = process.hrtime.bigint()
      assert.ok(qa.length > 0); for (const u of qa) b.apply(u)
      const t2 = process.hrtime.bigint()
      if (i >= 20) { undoUs.push(Number(t1 - t0) / 1e3); remoteUs.push(Number(t2 - t1) / 1e3); undoB.push(qa.reduce((s, u) => s + u.byteLength, 0)) }
      qa.length = 0; ref = ref.slice(0, undoAt) + ref.slice(undoAt + ta.length); ca = undoAt; cb -= ta.length
    }
  }
  assert.equal(a.text(), ref); assert.equal(b.text(), ref)
  return [
    ["cold-100k", { localP95us: p95(coldEnc), remoteP95us: p95(coldApply), deltaAvgB: snapB, snapB }],
    ["catchup-200", { localP95us: p95(incEnc), remoteP95us: p95(incApply), deltaAvgB: diffB, snapB: incSnapB }],
    ["undo-2peer", { localP95us: p95(undoUs), remoteP95us: p95(remoteUs), deltaAvgB: avg(undoB), snapB: a.encode().byteLength }, a.text()],
  ]
}

const yjsEntry = fileURLToPath(import.meta.resolve("yjs"))
const sizes = [{ entry: "yjs", ...(await bundleSize({ stdin: { contents: `export { Doc, UndoManager, applyUpdate, encodeStateAsUpdate, encodeStateVector } from ${JSON.stringify(yjsEntry)};`, resolveDir: dirname(yjsEntry), loader: "js" } })) }]
const engines = [["yjs", createYjsDoc]]
if (!yjsOnly) {
  for (const name of ["index", "presence", "document"]) sizes.push({ entry: `@onmax/sync/${name}`, ...(await bundleSize({ entryPoints: [resolve(distDir, `${name}.js`)] })) })
  engines.push(["@onmax/sync", (await import(pathToFileURL(resolve(distDir, "document.js")).href)).createDocument])
}
console.table(sizes)

const warmupTrace = makeTrace(8_000, 0, 800, false, 999)
const traces = [
  ["scale-1k", makeTrace(1_000, 60, 400, false, 101)],
  ["scale-10k", makeTrace(10_000, 60, 400, false, 202)],
  ["scale-100k", makeTrace(100_000, 60, 400, false, 303)],
  ["typing-2k", makeTrace(2_000, 100, 2_000, true, 404)],
  ["history-20k", makeTrace(10_000, 20_000, 1_000, false, 808)],
]
const coldTrace = makeTrace(100_000, 0, 500, false, 505), incTrace = makeTrace(10_000, 0, 200, false, 606)
const rows = [], texts = {}
for (const [engine, create] of engines) {
  runTrace(create, warmupTrace)
  texts[engine] = {}
  for (const [benchmark, trace] of traces) {
    const { finalText, ...m } = runTrace(create, trace)
    texts[engine][benchmark] = finalText; rows.push({ benchmark, engine, ...m })
  }
  for (const [benchmark, m, text] of runSyncAndUndo(create, coldTrace, incTrace)) {
    if (text !== undefined) texts[engine][benchmark] = text
    rows.push({ benchmark, engine, ...m })
  }
}
if (texts["@onmax/sync"]) for (const k of Object.keys(texts.yjs)) assert.equal(texts["@onmax/sync"][k], texts.yjs[k], `parity mismatch: ${k}`)
console.table(rows)

const retries = []
for (const delivered of [0, 100, 200]) {
  const samples = new Map(engines.map(([name]) => [name, []]))
  for (let i = -30; i < 200; i++) {
    const trace = makeTrace(10_000, 0, 200, false, 606 + i)
    for (const [engine, create] of i % 2 ? engines.toReversed() : engines) {
      const writer = create("writer"), reader = create("reader")
      writer.insert(0, trace.initial)
      const acknowledged = writer.stateVector()
      for (let j = 0; j < delivered; j++) applyOp(writer, trace.ops[j])
      reader.apply(writer.encode())
      for (let j = delivered; j < trace.ops.length; j++) applyOp(writer, trace.ops[j])
      const delta = writer.encode(acknowledged)
      const start = process.hrtime.bigint()
      reader.apply(delta)
      const elapsed = process.hrtime.bigint() - start
      assert.equal(reader.text(), trace.expected)
      if (i >= 0) samples.get(engine).push(Number(elapsed) / 1e3)
    }
  }
  for (const [engine, times] of samples) retries.push({ engine, alreadyDelivered: delivered, applyP95us: p95(times) })
}
console.table(retries)

const typing = makeTrace(10_000, 200, 2_000, true, 707)
console.table(engines.map(([engine, create]) => {
  const { localP95us, remoteP95us } = runTrace(create, typing, true)
  return { engine, editAndReadP95us: localP95us, applyAndReadP95us: remoteP95us }
}))
