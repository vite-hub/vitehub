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
  if (value >= 0x4000 || (value >>> 0) !== value) return writeUintWide(pos, value)
  const buf = pos + 2 > scratch.length ? grow(pos + 2) : scratch
  if (value < 0x80) {
    buf[pos] = value
    return pos + 1
  }
  buf[pos] = (value & 0x7F) | 0x80
  buf[pos + 1] = value >>> 7
  return pos + 2
}

function writeUintWide(pos: number, value: number): number {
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

function writeUtf8(pos: number, value: string): number {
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
  if (len <= 63) {
    const end = pos + 1 + len * 3
    const buf = end > scratch.length ? grow(end) : scratch
    let p = pos + 1
    for (let i = 0; i < len; i++) {
      const c = value.charCodeAt(i)
      if (c < 0x80) buf[p++] = c
      else if (c < 0x800) {
        buf[p++] = 0xC0 | (c >>> 6)
        buf[p++] = 0x80 | (c & 0x3F)
      }
      else if (c >= 0xD800 && c <= 0xDFFF) {
        const point = value.codePointAt(i)!
        if (point < 0x10000) return writeUtf16(pos, value)
        i++
        buf[p++] = 0xF0 | (point >>> 18)
        buf[p++] = 0x80 | ((point >>> 12) & 0x3F)
        buf[p++] = 0x80 | ((point >>> 6) & 0x3F)
        buf[p++] = 0x80 | (point & 0x3F)
      }
      else {
        buf[p++] = 0xE0 | (c >>> 12)
        buf[p++] = 0x80 | ((c >>> 6) & 0x3F)
        buf[p++] = 0x80 | (c & 0x3F)
      }
    }
    if (p - pos > 64) return writeUtf8(pos, value)
    buf[pos] = (p - pos - 1) << 1
    return p
  }
  return value.isWellFormed() ? writeUtf8(pos, value) : writeUtf16(pos, value)
}

function writeChain(pos: number, edits: Edit[], from: number, to: number) {
  const count = to - from
  let p = writeUint(pos, count * 2)
  const buf = p + count > scratch.length ? grow(p + count) : scratch
  for (let k = from; k < to; k++) {
    // SAFETY: canChain checks that every edit in this range holds a single-character string.
    const code = (edits[k][3] as string).charCodeAt(0)
    if (code >= 0x80) {
      let run = ""
      for (let j = from; j < to; j++) run += edits[j][3]
      return writeString(pos, run)
    }
    buf[p++] = code
  }
  return p
}

function canChain(edit: Edit, actor: string, seq: number, clock: number, prevLen: number): boolean {
  const val = edit[3]
  if (typeof val !== "string" || val.length !== 1) return false
  if (edit[1] !== seq + 1 || edit[2] !== clock + 1 || edit[0] !== actor) return false
  const after = edit[4]
  return after !== undefined && after[1] === seq && after[2] === prevLen && after[0] === actor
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

export function bytes(edits: Edit[], singleActorStart?: number) {
  const start = singleActorStart ?? 0
  if (start >= edits.length) return new Uint8Array([MAGIC, 0, 0])

  const firstActor = edits[start][0]
  let actorIndex: Map<string, number> | undefined
  let pos: number

  scratch[0] = MAGIC
  if (singleActorStart !== undefined || isSingleActor(edits, firstActor)) {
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
  pos = writeUint(pos, edits.length - start)

  let prevIdx = -1
  let prevActor = ""
  let prevSeq = 0
  let prevClock = 0
  let prevLen = 0

  for (let i = start; i < edits.length; i++) {
    if (
      prevLen > 0 && i + 1 < edits.length
      && canChain(edits[i], prevActor, prevSeq, prevClock, prevLen)
      && canChain(edits[i + 1], prevActor, prevSeq + 1, prevClock + 1, 1)
    ) {
      let endIdx = i + 2
      prevSeq += 2
      prevClock += 2
      prevLen = 1
      while (endIdx < edits.length && canChain(edits[endIdx], prevActor, prevSeq, prevClock, 1)) {
        endIdx++
        prevSeq++
        prevClock++
      }
      if (pos >= scratch.length) grow(pos + 1)
      scratch[pos++] = CHAIN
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
    const sameActor = prevIdx >= 0 && (!actorIndex || actor === prevActor)
    const idx = sameActor ? prevIdx : actorIndex !== undefined ? actorIndex.get(actor)! : 0
    const kind = typeof value === "string" ? (after !== undefined ? 1 : 0) : value === null ? 3 : 2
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
        const refIdx = actorIndex && after[0] !== actor ? actorIndex.get(after[0])! : idx
        pos = writeUint(writeUint(writeUint(pos, refIdx), after[1]), after[2])
      }
      prevLen = value.length
    }
    else {
      if (value !== null) {
        pos = writeUint(pos, value.length)
        for (let j = 0; j < value.length; j++) {
          const span = value[j]
          const refIdx = actorIndex && span[0] !== actor ? actorIndex.get(span[0])! : idx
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
  return readUintWide(input, end, b0, b1)
}

function readUintWide(input: Uint8Array, end: number, b0: number, b1: number): number {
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
  if (len <= 16) {
    let text = ""
    const stop = start + len
    for (let i = start; i < stop; i++) {
      const byte = input[i]
      if (byte < 0x80) {
        text += ASCII[byte]
        continue
      }
      const extra = byte < 0xE0 ? 1 : byte < 0xF0 ? 2 : 3
      if (byte < 0xC2 || byte > 0xF4 || i + extra >= stop) fail()
      let point = byte & (0x3F >>> extra)
      for (let j = 0; j < extra; j++) {
        const part = input[++i]
        if ((part & 0xC0) !== 0x80) fail()
        point = (point << 6) | (part & 0x3F)
      }
      if (extra === 2 && point < 0x800 || extra === 3 && point < 0x10000) fail()
      if (point >= 0xD800 && point <= 0xDFFF || point > 0x10FFFF) fail()
      text += String.fromCodePoint(point)
    }
    return text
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
  if (tag === 2 && rpos < end && input[rpos] < 0x80) return ASCII[input[rpos++]]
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
      const actor = actors[prevIdx]
      const run = decodeText(input, end)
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
      if (count === 0 || count > (end - rpos) / 4) fail()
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
