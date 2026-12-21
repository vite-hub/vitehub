export type Point = [actor: string, sequence: number, end: number]
export type Span = [actor: string, sequence: number, start: number, end: number]
export type Edit = [actor: string, sequence: number, clock: number, value: string | Span[] | null, after?: Point]

const MAGIC = 0x53
const CHAIN = 0xFF
const SAME_ACTOR = 0x04
const SEQ_NEXT = 0x08
const CLOCK_IMPLICIT = 0x10
const AFTER_PREV = 0x20

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

let scratch = new Uint8Array(512)

function fail(): never {
  throw new TypeError("Invalid document update")
}

function grow(needed: number) {
  if (needed <= scratch.length) return
  let next = scratch.length
  while (next < needed) next *= 2
  const resized = new Uint8Array(next)
  resized.set(scratch)
  scratch = resized
}

function writeUint(pos: number, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) fail()
  grow(pos + 8)
  while (value >= 0x80) {
    scratch[pos++] = (value % 0x80) | 0x80
    value = Math.floor(value / 0x80)
  }
  scratch[pos++] = value
  return pos
}

function writeString(pos: number, value: string): number {
  const len = value.length
  if (len === 0) return writeUint(pos, 0)
  if (value.isWellFormed()) {
    const encoded = textEncoder.encode(value)
    pos = writeUint(pos, encoded.byteLength * 2)
    grow(pos + encoded.byteLength)
    scratch.set(encoded, pos)
    return pos + encoded.byteLength
  }
  pos = writeUint(pos, len * 2 + 1)
  grow(pos + len * 2)
  for (let i = 0; i < len; i++) {
    const code = value.charCodeAt(i)
    scratch[pos++] = code & 0xFF
    scratch[pos++] = code >>> 8
  }
  return pos
}

function canChain(edit: Edit, actor: string, seq: number, clock: number, prevLen: number): boolean {
  const [id, s, c, val, after] = edit
  return (
    prevLen > 0 && id === actor && s === seq + 1 && c === clock + 1
    && typeof val === "string" && val.length === 1
    && after !== undefined && after[0] === actor && after[1] === seq && after[2] === prevLen
  )
}

export function bytes(edits: Edit[]): Uint8Array {
  const actorIndex = new Map<string, number>()
  const actors: string[] = []
  const intern = (id: string) => {
    let idx = actorIndex.get(id)
    if (idx === undefined) {
      idx = actors.length
      actorIndex.set(id, idx)
      actors.push(id)
    }
    return idx
  }

  for (const [actor, , , value, after] of edits) {
    intern(actor)
    if (after) intern(after[0])
    else if (Array.isArray(value)) for (const span of value) intern(span[0])
  }

  scratch[0] = MAGIC
  let pos = writeUint(1, actors.length)
  for (const id of actors) pos = writeString(pos, id)
  pos = writeUint(pos, edits.length)

  let prevIdx = -1, prevActor = "", prevSeq = 0, prevClock = 0, prevLen = 0
  for (let i = 0; i < edits.length; i++) {
    if (
      prevIdx >= 0 && i + 1 < edits.length
      && canChain(edits[i], prevActor, prevSeq, prevClock, prevLen)
      && canChain(edits[i + 1], prevActor, prevSeq + 1, prevClock + 1, 1)
    ) {
      let run = ""
      while (i < edits.length && canChain(edits[i], prevActor, prevSeq, prevClock, prevLen)) {
        run += edits[i++][3] as string
        prevSeq++
        prevClock++
        prevLen = 1
      }
      i--
      grow(pos + 1)
      scratch[pos++] = CHAIN
      pos = writeString(pos, run)
      continue
    }

    const [actor, seq, clock, value, after] = edits[i]
    const idx = actorIndex.get(actor)!
    const kind = typeof value === "string" ? (after ? 1 : 0) : value === null ? 3 : 2
    const sameActor = prevIdx >= 0 && idx === prevIdx
    const seqNext = prevSeq > 0 && seq === prevSeq + 1
    const implicitClock = prevClock > 0 ? clock === prevClock + 1 : clock === seq
    const afterPrev = kind === 1 && after !== undefined && (
      prevIdx >= 0
        ? prevLen > 0 && after[0] === prevActor && after[1] === prevSeq && after[2] === prevLen
        : seq > 1 && after[0] === actor && after[1] === seq - 1 && after[2] === 1
    )

    grow(pos + 1)
    scratch[pos++] = kind
      | (sameActor ? SAME_ACTOR : 0)
      | (seqNext ? SEQ_NEXT : 0)
      | (implicitClock ? CLOCK_IMPLICIT : 0)
      | (afterPrev ? AFTER_PREV : 0)
    if (!sameActor) pos = writeUint(pos, idx)
    if (!seqNext) pos = writeUint(pos, seq)
    if (!implicitClock) pos = writeUint(pos, clock - seq)

    if (kind === 0 || kind === 1) {
      const text = value as string
      pos = writeString(pos, text)
      if (kind === 1 && !afterPrev && after) {
        pos = writeUint(writeUint(writeUint(pos, actorIndex.get(after[0])!), after[1]), after[2])
      }
      prevLen = text.length
    }
    else {
      if (Array.isArray(value)) {
        pos = writeUint(pos, value.length)
        for (const [sActor, sSeq, start, end] of value) {
          pos = writeUint(writeUint(writeUint(writeUint(pos, actorIndex.get(sActor)!), sSeq), start), end - start)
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
  if (scratch.length > 4096) scratch = new Uint8Array(512)
  return out
}

export function readEdits(view: Uint8Array): Edit[] {
  if (!ArrayBuffer.isView(view) || view.BYTES_PER_ELEMENT !== 1 || view.byteLength < 3 || view[0] !== MAGIC) fail()
  const input = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  const end = input.byteLength
  let pos = 1

  const readUint = (): number => {
    let value = 0, shift = 1
    for (let i = 0; i < 8; i++) {
      if (pos >= end) fail()
      const byte = input[pos++]
      value += (byte & 0x7F) * shift
      if (byte < 0x80) {
        if (value > Number.MAX_SAFE_INTEGER || (i > 0 && byte === 0)) fail()
        return value
      }
      shift *= 128
    }
    fail()
  }

  const decodeText = (): string => {
    const tag = readUint()
    if (tag === 1) fail()
    const len = (tag - (tag & 1)) / 2
    if (len === 0) return ""
    if ((tag & 1) === 1) {
      if (len * 2 > end - pos) fail()
      let out = ""
      for (let done = 0; done < len;) {
        const chunk = Math.min(4096, len - done)
        const codes: number[] = []
        for (let i = 0; i < chunk; i++, pos += 2) codes.push(input[pos] | (input[pos + 1] << 8))
        out += String.fromCharCode(...codes)
        done += chunk
      }
      return out
    }
    if (len > end - pos) fail()
    const slice = input.subarray(pos, pos + len)
    pos += len
    return textDecoder.decode(slice)
  }

  const readActor = (): string => {
    const idx = readUint()
    if (idx >= actors.length) fail()
    return actors[idx]
  }

  const actorCount = readUint()
  if (actorCount > end - pos) fail()
  const actors: string[] = []
  for (let i = 0; i < actorCount; i++) actors.push(decodeText())

  const editCount = readUint()
  if (editCount > end - pos) fail()
  const edits: Edit[] = []
  let prevIdx = -1, prevSeq = 0, prevClock = 0, prevLen = 0

  while (edits.length < editCount) {
    if (pos >= end) fail()
    const flags = input[pos++]
    if (flags === CHAIN) {
      if (prevIdx < 0 || prevLen === 0) fail()
      const run = decodeText()
      if (run.length === 0 || edits.length + run.length > editCount) fail()
      const actor = actors[prevIdx]
      for (let k = 0; k < run.length; k++) {
        if (prevSeq >= Number.MAX_SAFE_INTEGER || prevClock >= Number.MAX_SAFE_INTEGER) fail()
        edits.push([actor, prevSeq + 1, prevClock + 1, run[k], [actor, prevSeq, prevLen]])
        prevSeq++
        prevClock++
        prevLen = 1
      }
      continue
    }

    const kind = flags & 0x03
    if ((flags & 0xC0) !== 0 || (kind !== 1 && (flags & AFTER_PREV) !== 0)) fail()

    const idx = (flags & SAME_ACTOR) !== 0 ? prevIdx : readUint()
    if (idx < 0 || idx >= actors.length) fail()
    const actor = actors[idx]

    const seq = (flags & SEQ_NEXT) !== 0
      ? (prevSeq === 0 || prevSeq >= Number.MAX_SAFE_INTEGER ? fail() : prevSeq + 1)
      : readUint()

    const clock = (flags & CLOCK_IMPLICIT) !== 0
      ? (prevClock >= Number.MAX_SAFE_INTEGER ? fail() : prevClock > 0 ? prevClock + 1 : seq)
      : seq + readUint()
    if (clock > Number.MAX_SAFE_INTEGER) fail()

    if (kind === 0 || kind === 1) {
      const text = decodeText()
      if (kind === 0) {
        edits.push([actor, seq, clock, text])
      }
      else if ((flags & AFTER_PREV) !== 0) {
        if (prevIdx >= 0 ? prevLen === 0 : seq <= 1) fail()
        edits.push([actor, seq, clock, text, prevIdx >= 0 ? [actors[prevIdx], prevSeq, prevLen] : [actor, seq - 1, 1]])
      }
      else {
        edits.push([actor, seq, clock, text, [readActor(), readUint(), readUint()]])
      }
      prevLen = text.length
    }
    else if (kind === 3) {
      edits.push([actor, seq, clock, null])
      prevLen = 0
    }
    else {
      const count = readUint()
      if (count === 0 || count > end - pos) fail()
      const spans: Span[] = []
      for (let j = 0; j < count; j++) {
        const sActor = readActor(), sSeq = readUint(), start = readUint(), spanEnd = start + readUint()
        if (spanEnd > Number.MAX_SAFE_INTEGER) fail()
        spans.push([sActor, sSeq, start, spanEnd])
      }
      edits.push([actor, seq, clock, spans])
      prevLen = 0
    }

    prevIdx = idx
    prevSeq = seq
    prevClock = clock
  }

  if (pos !== end) fail()
  return edits
}
