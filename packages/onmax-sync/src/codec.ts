import { raise } from "./errors.ts"

export type Point = [actor: string, sequence: number, end: number]
export type Span = [actor: string, sequence: number, start: number, end: number]
export type Edit = [actor: string, sequence: number, clock: number, value: string | Span[] | null, after?: Point]

const MAGIC = 0x53
const CHAIN = 0xFF
const SAME_ACTOR = 0x04
const SEQ_NEXT = 0x08
const CLOCK_IMPLICIT = 0x10
const AFTER_PREV = 0x20

const INITIAL_SCRATCH = 4096
const MAX_SCRATCH = 262_144

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const ASCII = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i))
const CODE_BUF = Array.from<number>({ length: 16 })

let scratch = new Uint8Array(INITIAL_SCRATCH)
let rpos = 0

function fail(): never {
  raise("DOCUMENT_UPDATE_INVALID")
}

function grow(needed: number): Uint8Array {
  let next = scratch.length
  while (next < needed) next *= 2
  const resized = new Uint8Array(next)
  resized.set(scratch)
  scratch = resized
  return resized
}

function varintSize(value: number): number {
  return value < 0x80 ? 1 : value < 0x4000 ? 2 : value < 0x200000 ? 3 : value < 0x10000000 ? 4 : 5
}

function writeUint(pos: number, value: number): number {
  if ((value | 0) === value && value >= 0) {
    if (value < 0x80) {
      const buf = pos >= scratch.length ? grow(pos + 1) : scratch
      buf[pos] = value
      return pos + 1
    }
    const buf = pos + 5 > scratch.length ? grow(pos + 5) : scratch
    while (value >= 0x80) {
      buf[pos++] = (value & 0x7F) | 0x80
      value >>>= 7
    }
    buf[pos++] = value
    return pos
  }
  if (!Number.isSafeInteger(value) || value < 0) fail()
  const buf = pos + 8 > scratch.length ? grow(pos + 8) : scratch
  while (value >= 0x80) {
    buf[pos++] = (value % 0x80) | 0x80
    value = Math.floor(value / 0x80)
  }
  buf[pos++] = value
  return pos
}

function writeUtf16(pos: number, value: string): number {
  const len = value.length
  pos = writeUint(pos, len * 2 + 1)
  const buf = pos + len * 2 > scratch.length ? grow(pos + len * 2) : scratch
  for (let i = 0; i < len; i++) {
    const code = value.charCodeAt(i)
    buf[pos++] = code & 0xFF
    buf[pos++] = code >>> 8
  }
  return pos
}

function writeUtf8Long(pos: number, value: string): number {
  const len = value.length
  const tagSize = varintSize(len * 2)
  const cap = len + (len >>> 2) + 16
  let buf = pos + tagSize + cap > scratch.length ? grow(pos + tagSize + cap) : scratch
  let result = textEncoder.encodeInto(value, buf.subarray(pos + tagSize))
  let read = result.read
  let written = result.written
  while (read < len) {
    const needed = pos + tagSize + written + (len - read) * 3
    if (needed > buf.length) buf = grow(needed)
    result = textEncoder.encodeInto(value.slice(read), buf.subarray(pos + tagSize + written))
    read += result.read
    written += result.written
  }
  const actualTag = written * 2
  const actualTagSize = varintSize(actualTag)
  if (actualTagSize !== tagSize) {
    if (pos + actualTagSize + written > buf.length) buf = grow(pos + actualTagSize + written)
    buf.copyWithin(pos + actualTagSize, pos + tagSize, pos + tagSize + written)
  }
  writeUint(pos, actualTag)
  return pos + actualTagSize + written
}

function writeString(pos: number, value: string): number {
  const len = value.length
  if (len === 0) {
    const buf = pos >= scratch.length ? grow(pos + 1) : scratch
    buf[pos] = 0
    return pos + 1
  }
  if (len === 1) {
    const c = value.charCodeAt(0)
    if (c < 0x80) {
      const buf = pos + 2 > scratch.length ? grow(pos + 2) : scratch
      buf[pos] = 2
      buf[pos + 1] = c
      return pos + 2
    }
  }
  if (len <= 48) {
    const buf = pos + 2 + len * 3 > scratch.length ? grow(pos + 2 + len * 3) : scratch
    let p = pos + 1
    let i = 0
    for (; i < len; i++) {
      const c = value.charCodeAt(i)
      if (c >= 0x80) break
      buf[p++] = c
    }
    if (i === len) {
      buf[pos] = len << 1
      return p
    }
    for (; i < len; i++) {
      const c = value.charCodeAt(i)
      if (c < 0x80) {
        buf[p++] = c
      }
      else if (c < 0x800) {
        buf[p++] = 0xC0 | (c >>> 6)
        buf[p++] = 0x80 | (c & 0x3F)
      }
      else if (c < 0xD800 || c >= 0xE000) {
        buf[p++] = 0xE0 | (c >>> 12)
        buf[p++] = 0x80 | ((c >>> 6) & 0x3F)
        buf[p++] = 0x80 | (c & 0x3F)
      }
      else if (c <= 0xDBFF && i + 1 < len) {
        const c2 = value.charCodeAt(i + 1)
        if ((c2 & 0xFC00) !== 0xDC00) return writeUtf16(pos, value)
        i++
        const cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00)
        buf[p++] = 0xF0 | (cp >>> 18)
        buf[p++] = 0x80 | ((cp >>> 12) & 0x3F)
        buf[p++] = 0x80 | ((cp >>> 6) & 0x3F)
        buf[p++] = 0x80 | (cp & 0x3F)
      }
      else {
        return writeUtf16(pos, value)
      }
    }
    const byteLen = p - (pos + 1)
    if (byteLen < 64) {
      buf[pos] = byteLen << 1
      return p
    }
    buf.copyWithin(pos + 2, pos + 1, p)
    const tag = byteLen << 1
    buf[pos] = (tag & 0x7F) | 0x80
    buf[pos + 1] = tag >>> 7
    return p + 1
  }
  return value.isWellFormed() ? writeUtf8Long(pos, value) : writeUtf16(pos, value)
}

function canChain(edit: Edit, actor: string, seq: number, clock: number, prevLen: number): boolean {
  const val = edit[3]
  if (typeof val !== "string" || val.length !== 1) return false
  if (edit[1] !== seq + 1 || edit[2] !== clock + 1 || edit[0] !== actor) return false
  const after = edit[4]
  return after !== undefined && after[1] === seq && after[2] === prevLen && after[0] === actor
}

function writeChain(pos: number, edits: Edit[], start: number, end: number): number {
  const runLen = end - start
  const tagSize = varintSize(runLen * 2)
  const buf = pos + 1 + tagSize + runLen > scratch.length ? grow(pos + 1 + tagSize + runLen) : scratch
  buf[pos++] = CHAIN
  let p = pos + tagSize
  for (let k = start; k < end; k++) {
    const ch = edits[k][3]
    if (typeof ch !== "string") fail()
    const c = ch.charCodeAt(0)
    if (c >= 0x80) {
      let run = ""
      for (let j = start; j < end; j++) {
        const s = edits[j][3]
        if (typeof s !== "string") fail()
        run += s
      }
      return writeString(pos, run)
    }
    buf[p++] = c
  }
  writeUint(pos, runLen * 2)
  return p
}

function collectActors(edits: Edit[]): { actors: string[], actorIndex: Map<string, number> } {
  const actorIndex = new Map<string, number>()
  const actors: string[] = []
  const add = (id: string) => {
    if (!actorIndex.has(id)) {
      actorIndex.set(id, actors.length)
      actors.push(id)
    }
  }
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i]
    add(edit[0])
    const after = edit[4]
    if (after !== undefined) {
      add(after[0])
    }
    else {
      const value = edit[3]
      if (value !== null && typeof value !== "string") {
        for (let j = 0; j < value.length; j++) add(value[j][0])
      }
    }
  }
  return { actors, actorIndex }
}

function isSingleActor(edits: Edit[], firstActor: string): boolean {
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i]
    if (edit[0] !== firstActor) return false
    const after = edit[4]
    if (after !== undefined) {
      if (after[0] !== firstActor) return false
    }
    else {
      const value = edit[3]
      if (value !== null && typeof value !== "string") {
        for (let j = 0; j < value.length; j++) {
          if (value[j][0] !== firstActor) return false
        }
      }
    }
  }
  return true
}

export function bytes(edits: Edit[]): Uint8Array {
  const editCount = edits.length
  if (editCount === 0) return new Uint8Array([MAGIC, 0, 0])

  const firstActor = edits[0][0]
  let actorIndex: Map<string, number> | undefined
  let pos: number

  scratch[0] = MAGIC
  if (isSingleActor(edits, firstActor)) {
    scratch[1] = 1
    pos = writeString(2, firstActor)
  }
  else {
    const collected = collectActors(edits)
    actorIndex = collected.actorIndex
    const actors = collected.actors
    pos = writeUint(1, actors.length)
    for (let i = 0; i < actors.length; i++) pos = writeString(pos, actors[i])
  }
  pos = writeUint(pos, editCount)

  let prevIdx = -1
  let prevActor = ""
  let prevSeq = 0
  let prevClock = 0
  let prevLen = 0

  for (let i = 0; i < editCount; i++) {
    if (
      prevLen > 0 && i + 1 < editCount
      && canChain(edits[i], prevActor, prevSeq, prevClock, prevLen)
      && canChain(edits[i + 1], prevActor, prevSeq + 1, prevClock + 1, 1)
    ) {
      let endIdx = i + 2
      prevSeq += 2
      prevClock += 2
      prevLen = 1
      while (endIdx < editCount && canChain(edits[endIdx], prevActor, prevSeq, prevClock, 1)) {
        endIdx++
        prevSeq++
        prevClock++
      }
      pos = writeChain(pos, edits, i, endIdx)
      i = endIdx - 1
      continue
    }

    const edit = edits[i]
    const actor = edit[0]
    const seq = edit[1]
    const clock = edit[2]
    const value = edit[3]
    const after = edit[4]
    const idx = actorIndex !== undefined ? actorIndex.get(actor)! : 0
    const kind = typeof value === "string" ? (after !== undefined ? 1 : 0) : value === null ? 3 : 2
    const sameActor = prevIdx >= 0 && idx === prevIdx
    const seqNext = prevSeq > 0 && seq === prevSeq + 1
    const implicitClock = prevClock > 0 ? clock === prevClock + 1 : clock === seq
    const afterPrev = kind === 1 && after !== undefined && (
      prevIdx >= 0
        ? prevLen > 0 && after[1] === prevSeq && after[2] === prevLen && after[0] === prevActor
        : seq > 1 && after[1] === seq - 1 && after[2] === 1 && after[0] === actor
    )

    const buf = pos + 2 > scratch.length ? grow(pos + 2) : scratch
    buf[pos++] = kind
      | (sameActor ? SAME_ACTOR : 0)
      | (seqNext ? SEQ_NEXT : 0)
      | (implicitClock ? CLOCK_IMPLICIT : 0)
      | (afterPrev ? AFTER_PREV : 0)
    if (!sameActor) {
      if (idx < 0x80) buf[pos++] = idx
      else pos = writeUint(pos, idx)
    }
    if (!seqNext) pos = writeUint(pos, seq)
    if (!implicitClock) pos = writeUint(pos, clock - seq)

    if (typeof value === "string") {
      pos = writeString(pos, value)
      if (after !== undefined && !afterPrev) {
        const refIdx = actorIndex !== undefined ? actorIndex.get(after[0])! : 0
        pos = writeUint(writeUint(writeUint(pos, refIdx), after[1]), after[2])
      }
      prevLen = value.length
    }
    else {
      if (value !== null) {
        pos = writeUint(pos, value.length)
        for (let j = 0; j < value.length; j++) {
          const span = value[j]
          const refIdx = actorIndex !== undefined ? actorIndex.get(span[0])! : 0
          pos = writeUint(writeUint(writeUint(writeUint(pos, refIdx), span[1]), span[2]), span[3] - span[2])
        }
      }
      prevLen = 0
    }
    prevIdx = idx
    prevActor = actor
    prevSeq = seq
    prevClock = clock
  }

  const out = scratch.slice(0, pos)
  if (scratch.length > MAX_SCRATCH) scratch = new Uint8Array(INITIAL_SCRATCH)
  return out
}

function readUint(input: Uint8Array, end: number): number {
  if (rpos >= end) fail()
  const b0 = input[rpos++]
  if (b0 < 0x80) return b0
  if (rpos >= end) fail()
  const b1 = input[rpos++]
  if (b1 < 0x80) {
    if (b1 === 0) fail()
    return (b0 & 0x7F) | (b1 << 7)
  }
  if (rpos >= end) fail()
  const b2 = input[rpos++]
  if (b2 < 0x80) {
    if (b2 === 0) fail()
    return (b0 & 0x7F) | ((b1 & 0x7F) << 7) | (b2 << 14)
  }
  let value = (b0 & 0x7F) | ((b1 & 0x7F) << 7) | ((b2 & 0x7F) << 14)
  let shift = 2097152
  for (let i = 3; i < 8; i++) {
    if (rpos >= end) fail()
    const byte = input[rpos++]
    value += (byte & 0x7F) * shift
    if (byte < 0x80) {
      if (value > Number.MAX_SAFE_INTEGER || byte === 0) fail()
      return value
    }
    shift *= 128
  }
  fail()
}

function decodeUtf16(input: Uint8Array, end: number, len: number): string {
  if (len * 2 > end - rpos) fail()
  let out = ""
  for (let done = 0; done < len;) {
    const chunk = Math.min(4096, len - done)
    const codes: number[] = []
    for (let i = 0; i < chunk; i++, rpos += 2) codes.push(input[rpos] | (input[rpos + 1] << 8))
    out += String.fromCharCode(...codes)
    done += chunk
  }
  return out
}

function decodeUtf8(input: Uint8Array, start: number, len: number): string {
  if (len === 1) {
    const b0 = input[start]
    if (b0 < 0x80) return ASCII[b0]
    fail()
  }
  if (len <= 16) {
    let mask = 0
    for (let i = 0; i < len; i++) {
      const b = input[start + i]
      mask |= b
      CODE_BUF[i] = b
    }
    if (mask < 0x80) {
      CODE_BUF.length = len
      return String.fromCharCode(...CODE_BUF)
    }
  }
  try {
    return textDecoder.decode(input.subarray(start, start + len))
  }
  catch {
    fail()
  }
}

function decodeText(input: Uint8Array, end: number): string {
  const tag = readUint(input, end)
  if (tag === 1) fail()
  const len = (tag - (tag & 1)) / 2
  if (len === 0) return ""
  if ((tag & 1) === 1) return decodeUtf16(input, end, len)
  if (len > end - rpos) fail()
  const start = rpos
  rpos += len
  return decodeUtf8(input, start, len)
}

export function readEdits(view: Uint8Array): Edit[] {
  if (!ArrayBuffer.isView(view) || view.BYTES_PER_ELEMENT !== 1 || view.byteLength < 3) fail()
  const raw: ArrayBufferView = view
  const input = raw instanceof Uint8Array ? raw : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  if (input[0] !== MAGIC) fail()
  const end = input.byteLength
  rpos = 1

  const actorCount = readUint(input, end)
  if (actorCount > end - rpos) fail()
  const actors: string[] = []
  for (let i = 0; i < actorCount; i++) actors.push(decodeText(input, end))

  const editCount = readUint(input, end)
  if (editCount > end - rpos) fail()
  const edits: Edit[] = []
  let prevIdx = -1
  let prevSeq = 0
  let prevClock = 0
  let prevLen = 0

  while (edits.length < editCount) {
    if (rpos >= end) fail()
    const flags = input[rpos++]
    if (flags === CHAIN) {
      if (prevIdx < 0 || prevLen === 0) fail()
      const tag = readUint(input, end)
      if (tag === 1) fail()
      const len = (tag - (tag & 1)) / 2
      if (len === 0) fail()
      const actor = actors[prevIdx]
      let run: string | undefined
      if ((tag & 1) === 0) {
        if (len > end - rpos) fail()
        const start = rpos
        rpos += len
        let ascii = true
        for (let k = 0; k < len; k++) {
          if (input[start + k] >= 0x80) {
            ascii = false
            break
          }
        }
        if (ascii) {
          if (edits.length + len > editCount || len > Number.MAX_SAFE_INTEGER - prevSeq || len > Number.MAX_SAFE_INTEGER - prevClock) fail()
          for (let k = 0; k < len; k++) {
            edits.push([actor, prevSeq + 1, prevClock + 1, ASCII[input[start + k]], [actor, prevSeq, prevLen]])
            prevSeq++
            prevClock++
            prevLen = 1
          }
          continue
        }
        run = decodeUtf8(input, start, len)
      }
      else {
        run = decodeUtf16(input, end, len)
      }
      if (run.length === 0 || edits.length + run.length > editCount || run.length > Number.MAX_SAFE_INTEGER - prevSeq || run.length > Number.MAX_SAFE_INTEGER - prevClock) fail()
      for (let k = 0; k < run.length; k++) {
        edits.push([actor, prevSeq + 1, prevClock + 1, run[k], [actor, prevSeq, prevLen]])
        prevSeq++
        prevClock++
        prevLen = 1
      }
      continue
    }

    const kind = flags & 0x03
    if ((flags & 0xC0) !== 0 || (kind !== 1 && (flags & AFTER_PREV) !== 0)) fail()

    const idx = (flags & SAME_ACTOR) !== 0 ? prevIdx : readUint(input, end)
    if (idx < 0 || idx >= actorCount) fail()
    const actor = actors[idx]

    const seq = (flags & SEQ_NEXT) !== 0
      ? (prevSeq === 0 || prevSeq >= Number.MAX_SAFE_INTEGER ? fail() : prevSeq + 1)
      : readUint(input, end)

    const clock = (flags & CLOCK_IMPLICIT) !== 0
      ? (prevClock >= Number.MAX_SAFE_INTEGER ? fail() : prevClock > 0 ? prevClock + 1 : seq)
      : seq + readUint(input, end)
    if (clock > Number.MAX_SAFE_INTEGER) fail()

    if (kind === 0 || kind === 1) {
      const text = decodeText(input, end)
      if (kind === 0) {
        edits.push([actor, seq, clock, text])
      }
      else if ((flags & AFTER_PREV) !== 0) {
        if (prevIdx >= 0 ? prevLen === 0 : seq <= 1) fail()
        edits.push([actor, seq, clock, text, prevIdx >= 0 ? [actors[prevIdx], prevSeq, prevLen] : [actor, seq - 1, 1]])
      }
      else {
        const refIdx = readUint(input, end)
        if (refIdx >= actorCount) fail()
        edits.push([actor, seq, clock, text, [actors[refIdx], readUint(input, end), readUint(input, end)]])
      }
      prevLen = text.length
    }
    else if (kind === 3) {
      edits.push([actor, seq, clock, null])
      prevLen = 0
    }
    else {
      const count = readUint(input, end)
      if (count === 0 || count > end - rpos) fail()
      const spans: Span[] = []
      for (let j = 0; j < count; j++) {
        const refIdx = readUint(input, end)
        if (refIdx >= actorCount) fail()
        const sSeq = readUint(input, end)
        const start = readUint(input, end)
        const spanEnd = start + readUint(input, end)
        if (spanEnd > Number.MAX_SAFE_INTEGER) fail()
        spans.push([actors[refIdx], sSeq, start, spanEnd])
      }
      edits.push([actor, seq, clock, spans])
      prevLen = 0
    }

    prevIdx = idx
    prevSeq = seq
    prevClock = clock
  }

  if (rpos !== end) fail()
  return edits
}
