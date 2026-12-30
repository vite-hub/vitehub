/*
 * One writer per actor. Each insert names its left neighbor in UTF-16 units.
 * Runs store the preorder of that tree. Newer siblings sort first, then actor
 * breaks ties. Descendants always have later clocks than their parents.
 * Deletes count independent covers of the original units. Undo removes only
 * the issuing actor's last edit. Only contiguous, resolved edits advance a vector.
 * Each run links to its successor. Blocks count visible units so a lookup
 * skips entire blocks. Groups count visible units across blocks.
 * Each insert also indexes its runs by start.
 * Only mutate the runs after validating the whole batch. Until then, depth
 * tracks the undo stack size implied by the accepted edits.
 */

import { bytes, type Edit, type Point, readEdits, type Span } from "./codec.ts"
import { raise } from "./errors.ts"

export { bindDocument } from "./bind.ts"

export type SyncDocument = ReturnType<typeof createDocument>
type UpdateListener = (update: Uint8Array, source?: unknown) => void
type Vector = Record<string, number>
type History = { id: string, edits: Edit[], runs: RunParts[], pending: Map<number, Edit>, undo: Edit[], depth: number }
type ChunkedParts = { chunks: Run[][] }
type RunParts = Run[] | ChunkedParts
type Group = { first?: Block, count: number, size: number, text?: string, next?: Group }
type Block = { first?: Run, count: number, size: number, text?: string, group: Group, next?: Block }
type Run = { edit: Edit, start: number, end: number, hidden: number, block: Block, next?: Run }

const BLOCK_RUNS = 64
const GROUP_BLOCKS = 64
const PARTS_CHUNK = 64

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function writer(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

function validReference(ref: Point | Span, edit: Edit) {
  return !!ref[0] && ref[1] > 0 && ref[1] < (ref[0] === edit[0] ? edit[1] : edit[2])
}

function sameEdit(a: Edit, b: Edit) {
  if (a[2] !== b[2]) return false
  const x = a[3]
  const y = b[3]
  if (x === y) return a[4]?.[0] === b[4]?.[0] && a[4]?.[1] === b[4]?.[1] && a[4]?.[2] === b[4]?.[2]
  if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false
  for (let i = 0; i < x.length; i++) {
    const left = x[i]
    const right = y[i]
    if (left[0] !== right[0] || left[1] !== right[1] || left[2] !== right[2] || left[3] !== right[3]) return false
  }
  return true
}

function validEdit(edit: Edit) {
  const actor = edit[0]
  const sequence = edit[1]
  const clock = edit[2]
  const value = edit[3]
  const after = edit[4]
  if (!actor || !sequence || clock < sequence || clock >= Number.MAX_SAFE_INTEGER) return false
  if (typeof value === "string") return !!value && (!after || (validReference(after, edit) && after[2] > 0))
  if (value === null) return sequence > 1
  for (const span of value) {
    if (!validReference(span, edit) || span[3] <= span[2]) return false
  }
  return value.length > 0
}

function resize(block: Block, change: number) {
  block.group.text = undefined
  block.text = undefined
  block.size += change
  block.group.size += change
}

function blockText(block: Block) {
  let text = ""
  for (let run = block.first; run && run.block === block; run = run.next) {
    const value = run.edit[3]
    if (!run.hidden && typeof value === "string") text += value.slice(run.start, run.end)
  }
  return text
}

function groupText(group: Group) {
  let text = ""
  for (let block = group.first; block && block.group === group; block = block.next) {
    text += block.text ??= blockText(block)
  }
  return text
}

function splitGroup(group: Group) {
  let first = group.first!
  for (let i = 0; i < GROUP_BLOCKS / 2; i++) first = first.next!
  const next: Group = { first, count: group.count - GROUP_BLOCKS / 2, size: 0, text: undefined, next: group.next }
  for (let moved: Block | undefined = first; moved && moved.group === group; moved = moved.next) {
    moved.group = next
    next.size += moved.size
  }
  group.count = GROUP_BLOCKS / 2
  group.size -= next.size
  group.next = next
}

export function createDocument(actor: string = crypto.randomUUID()) {
  if (!writer(actor)) raise("DOCUMENT_ACTOR_INVALID")
  const histories = new Map<string, History>()
  const pendingHistories = new Set<History>()
  const top: Group = { first: undefined, count: 1, size: 0, text: undefined, next: undefined }
  const head: Block = { first: undefined, count: 0, size: 0, text: undefined, group: top, next: undefined }
  top.first = head
  let tail = head
  const listeners = new Set<UpdateListener>()
  let clock = 0
  let size = 0
  let blocker = ""

  function history(id: string): History {
    let log = histories.get(id)
    if (!log) {
      log = { id, edits: [], runs: [], pending: new Map(), undo: [], depth: 0 }
      histories.set(id, log)
    }
    return log
  }
  const local = history(actor)

  function place(run: Run, left: Run | undefined, added: number) {
    const block = run.block
    if (left) left.next = run
    else block.first = run
    resize(block, added)
    if (++block.count <= BLOCK_RUNS) return
    let first = block.first!
    for (let i = 0; i < BLOCK_RUNS / 2; i++) first = first.next!
    const next: Block = { first, count: block.count - BLOCK_RUNS / 2, size: 0, text: undefined, group: block.group, next: block.next }
    for (let moved: Run | undefined = first; moved && moved.block === block; moved = moved.next) {
      moved.block = next
      if (!moved.hidden) next.size += moved.end - moved.start
    }
    block.count = BLOCK_RUNS / 2
    block.size -= next.size
    block.next = next
    if (tail === block) tail = next
    if (++block.group.count > GROUP_BLOCKS) splitGroup(block.group)
  }

  function findChunk(chunks: Run[][], end: number) {
    let low = 0
    let high = chunks.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      const chunk = chunks[middle]!
      if (chunk[chunk.length - 1]!.end < end) low = middle + 1
      else high = middle
    }
    return low
  }

  function findInChunk(chunk: Run[], end: number) {
    let low = 0
    let high = chunk.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (chunk[middle]!.end < end) low = middle + 1
      else high = middle
    }
    return low
  }

  function splitRun(runs: RunParts[], slot: number, c: number, i: number, at: number) {
    const parts = runs[slot]!
    const chunk = Array.isArray(parts) ? parts : parts.chunks[c]!
    const run = chunk[i]!
    if (at === run.end) return
    const { edit, end, hidden, block } = run
    run.end = at
    const right: Run = { edit, start: at, end, hidden, block, next: run.next }
    if (i + 1 === chunk.length) chunk.push(right)
    else chunk.splice(i + 1, 0, right)
    place(right, run, 0)
    if (chunk.length > PARTS_CHUNK) {
      const half = chunk.length >> 1
      const rest = chunk.splice(half)
      if (Array.isArray(parts)) runs[slot] = { chunks: [chunk, rest] }
      else parts.chunks.splice(c + 1, 0, rest)
    }
  }

  function applyHidden(run: Run, delta: number) {
    const visible = run.hidden === 0
    run.hidden += delta
    if (visible === (run.hidden === 0)) return
    const change = delta * (run.end - run.start)
    size -= change
    resize(run.block, -change)
  }

  function cover(spans: Span[], delta: number) {
    for (const span of spans) {
      const start = span[2]
      const end = span[3]
      const runs = history(span[0]).runs
      const slot = span[1] - 1
      let parts = runs[slot]!
      let c = Array.isArray(parts) ? 0 : findChunk(parts.chunks, start + 1)
      let chunk = Array.isArray(parts) ? parts : parts.chunks[c]!
      let i = findInChunk(chunk, start + 1)
      if (chunk[i]!.start < start) {
        splitRun(runs, slot, c, i, start)
        parts = runs[slot]!
        if (Array.isArray(parts)) {
          chunk = parts
          i++
        }
        else {
          c = findChunk(parts.chunks, start + 1)
          chunk = parts.chunks[c]!
          i = findInChunk(chunk, start + 1)
        }
      }
      if (Array.isArray(parts)) {
        for (; i < parts.length && parts[i]!.start < end; i++) {
          const run = parts[i]!
          if (run.end > end) {
            splitRun(runs, slot, 0, i, end)
            applyHidden(run, delta)
            break
          }
          applyHidden(run, delta)
        }
      }
      else {
        const chunks = parts.chunks
        outer: for (; c < chunks.length; c++, i = 0) {
          const list = chunks[c]!
          for (; i < list.length; i++) {
            const run = list[i]!
            if (run.start >= end) break outer
            if (run.end > end) {
              splitRun(runs, slot, c, i, end)
              applyHidden(run, delta)
              break outer
            }
            applyHidden(run, delta)
          }
        }
      }
    }
  }

  function accept(edit: Edit, log: History) {
    log.edits.push(edit)
    log.depth += edit[3] === null ? -1 : 1
  }

  function integrate(edit: Edit, log: History) {
    const id = edit[0]
    const time = edit[2]
    const value = edit[3]
    const after = edit[4]
    if (typeof value !== "string") log.runs.push([])
    clock = Math.max(clock, time)
    if (value === null) {
      const target = log.undo.pop()
      if (!target) raise("DOCUMENT_UNDO_TARGET")
      const previous = target[3]
      if (typeof previous === "string") cover([[id, target[1], 0, previous.length]], 1)
      else if (previous) cover(previous, -1)
      return
    }
    log.undo.push(edit)
    if (typeof value !== "string") return cover(value, 1)
    let left: Run | undefined
    if (after) {
      const runs = history(after[0]).runs
      const slot = after[1] - 1
      const parts = runs[slot]!
      if (Array.isArray(parts)) {
        const at = findInChunk(parts, after[2])
        left = parts[at]!
        splitRun(runs, slot, 0, at, after[2])
      }
      else {
        const c = findChunk(parts.chunks, after[2])
        const chunk = parts.chunks[c]!
        const at = findInChunk(chunk, after[2])
        left = chunk[at]!
        splitRun(runs, slot, c, at, after[2])
      }
    }
    let right = left ? left.next : head.first
    while (right) {
      const other = right.edit
      if (other[2] < time || other[2] === time && other[0] < id) break
      left = right
      right = right.next
    }
    const run: Run = { edit, start: 0, end: value.length, hidden: 0, block: left ? left.block : head, next: right }
    log.runs.push([run])
    place(run, left, value.length)
    size += value.length
  }

  function publish(value: Edit[3], after?: Point) {
    if (clock >= Number.MAX_SAFE_INTEGER - 1) raise("DOCUMENT_CLOCK_EXHAUSTED")
    if (local.pending.size) raise("DOCUMENT_ACTOR_BEHIND")
    const sequence = local.edits.length + 1
    const edit: Edit = after ? [actor, sequence, clock + 1, value, after] : [actor, sequence, clock + 1, value]
    accept(edit, local)
    integrate(edit, local)
    if (!listeners.size) return
    const update = bytes([edit])
    for (const listener of listeners) listener(update)
  }

  function known(log: History, sequence: number) {
    if (sequence <= log.edits.length) return log.edits[sequence - 1]
    if (log.pending.size) return log.pending.get(sequence)
  }

  function referenceState(ref: Point | Span, time: number) {
    const source = histories.get(ref[0])
    if (!source) return "waiting"
    const parent = known(source, ref[1])
    if (!parent) return "waiting"
    if (parent[2] >= time || typeof parent[3] !== "string" || (ref[3] ?? ref[2]) > parent[3].length) return "invalid"
    return source.edits.length < ref[1] ? "waiting" : "ready"
  }

  function editState(edit: Edit, log: History): "ready" | "waiting" | "invalid" {
    const sequence = edit[1]
    const time = edit[2]
    const value = edit[3]
    const after = edit[4]
    if (sequence > 1 && log.edits[sequence - 2]![2] >= time) return "invalid"
    if (after) {
      const state = referenceState(after, time)
      if (state === "waiting") blocker = after[0]
      return state
    }
    if (value === null) return log.depth ? "ready" : "invalid"
    if (typeof value === "string") return "ready"
    let waiting = false
    for (const span of value) {
      const state = referenceState(span, time)
      if (state === "invalid") return state
      if (state === "waiting" && !waiting) {
        waiting = true
        blocker = span[0]
      }
    }
    return waiting ? "waiting" : "ready"
  }

  function apply(update: Uint8Array, source: unknown = "remote") {
    const edits = readEdits(update)
    let buffered: Set<Edit> | undefined
    const resolved: Edit[] = []
    const invalid: Edit[] = []
    try {
      for (const edit of edits) {
        if (!validEdit(edit)) raise("DOCUMENT_UPDATE_INVALID")
        const log = history(edit[0])
        const existing = known(log, edit[1])
        if (existing) {
          if (!sameEdit(existing, edit)) raise("DOCUMENT_EDIT_CONFLICT")
          continue
        }
        const state = edit[1] === log.edits.length + 1 ? editState(edit, log) : "waiting"
        if (state === "invalid") raise("DOCUMENT_EDIT_INVALID")
        if (state === "ready") {
          accept(edit, log)
          resolved.push(edit)
          continue
        }
        log.pending.set(edit[1], edit)
        pendingHistories.add(log)
        buffered ??= new Set()
        buffered.add(edit)
      }
      if (!buffered && !resolved.length) return false
      if (pendingHistories.size) {
        let waiters: Map<string, Set<History>> | undefined
        const readyQueue: History[] = []
        let queued: Set<History> | undefined

        const drain = (log: History) => {
          let accepted = false
          let edit: Edit | undefined
          while ((edit = log.pending.get(log.edits.length + 1))) {
            const state = editState(edit, log)
            if (state === "waiting") {
              waiters ??= new Map()
              let set = waiters.get(blocker)
              if (!set) {
                set = new Set()
                waiters.set(blocker, set)
              }
              set.add(log)
              break
            }
            if (state === "invalid") {
              if (buffered?.has(edit)) raise("DOCUMENT_EDIT_INVALID")
              invalid.push(edit)
              break
            }
            accept(edit, log)
            resolved.push(edit)
            accepted = true
          }
          if (accepted && waiters) {
            const waking = waiters.get(log.id)
            if (waking) {
              waiters.delete(log.id)
              queued ??= new Set()
              for (const next of waking) {
                if (!queued.has(next)) {
                  queued.add(next)
                  readyQueue.push(next)
                }
              }
            }
          }
        }

        for (const log of pendingHistories) drain(log)
        for (let i = 0; i < readyQueue.length; i++) {
          const log = readyQueue[i]!
          queued!.delete(log)
          drain(log)
        }
      }
    }
    catch (error) {
      for (const [id] of resolved) {
        const log = history(id)
        log.edits.pop()
        log.depth = log.undo.length
      }
      if (buffered) {
        for (const [id, sequence] of buffered) {
          const log = history(id)
          log.pending.delete(sequence)
          if (!log.pending.size) pendingHistories.delete(log)
        }
      }
      for (const [id] of edits) {
        const log = histories.get(id)
        if (log && log !== local && !log.edits.length && !log.pending.size) histories.delete(id)
      }
      throw error
    }
    for (const [id, sequence] of invalid) {
      const log = history(id)
      log.pending.delete(sequence)
      if (!log.pending.size) pendingHistories.delete(log)
    }
    if (resolved.length > 1) {
      let sorted = true
      for (let i = 1; i < resolved.length; i++) {
        const prev = resolved[i - 1]!
        const curr = resolved[i]!
        if (prev[2] > curr[2] || (prev[2] === curr[2] && prev[0] > curr[0])) {
          sorted = false
          break
        }
      }
      if (!sorted) {
        resolved.sort((a, b) => a[2] - b[2] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      }
    }
    for (const edit of resolved) {
      const log = history(edit[0])
      if (log.pending.size) {
        log.pending.delete(edit[1])
        if (!log.pending.size) pendingHistories.delete(log)
      }
      integrate(edit, log)
    }
    for (const listener of listeners) listener(update, source)
    return true
  }

  function locate(offset: number): [Run, number] {
    let block = tail
    if (offset === size - 1 && tail.size) offset = tail.size - 1
    else {
      let group = top
      while (offset >= group.size) {
        offset -= group.size
        group = group.next!
      }
      block = group.first!
    }
    while (offset >= block.size) {
      offset -= block.size
      block = block.next!
    }
    let run = block.first!
    while (run.hidden || offset >= run.end - run.start) {
      if (!run.hidden) offset -= run.end - run.start
      run = run.next!
    }
    return [run, run.start + offset]
  }

  return {
    insert(offset: number, text: string) {
      if (!natural(offset) || offset > size) raise("DOCUMENT_INSERT_OFFSET")
      if (typeof text !== "string") raise("DOCUMENT_TEXT_INVALID")
      if (!text) return
      if (!offset) return publish(text)
      const [run, at] = locate(offset - 1)
      publish(text, [run.edit[0], run.edit[1], at + 1])
    },
    delete(offset: number, length: number) {
      if (!natural(offset) || !natural(length) || offset + length > size) raise("DOCUMENT_DELETE_RANGE")
      if (!length) return
      const spans: Span[] = []
      const [first, at] = locate(offset)
      for (let run: Run | undefined = first; run; run = run.next) {
        if (run.hidden) continue
        const start = run === first ? at : run.start
        const end = Math.min(start + length, run.end)
        spans.push([run.edit[0], run.edit[1], start, end])
        length -= end - start
        if (!length) break
      }
      publish(spans)
    },
    text() {
      let text = ""
      for (let group: Group | undefined = top; group; group = group.next) {
        text += group.text ??= groupText(group)
      }
      return text
    },
    undo() {
      if (local.undo.length) publish(null)
    },
    apply,
    encode(vector: Vector = {}, onPending?: (update: Uint8Array) => void) {
      if (!vector || typeof vector !== "object" || Array.isArray(vector) || !Object.values(vector).every(natural)) raise("DOCUMENT_VECTOR_INVALID")
      if (histories.size === 1 && !local.pending.size) {
        return bytes(local.edits, Object.hasOwn(vector, actor) ? vector[actor] : 0)
      }
      const edits: Edit[] = []
      for (const [id, log] of histories) {
        const since = Object.hasOwn(vector, id) ? vector[id] : 0
        for (let i = since; i < log.edits.length; i++) edits.push(log.edits[i])
        for (const edit of log.pending.values()) {
          if (edit[1] <= since) continue
          if (onPending) onPending(bytes([edit]))
          else edits.push(edit)
        }
      }
      return bytes(edits)
    },
    stateVector(): Vector {
      const entries: [string, number][] = []
      for (const [id, log] of histories) {
        if (log.edits.length) entries.push([id, log.edits.length])
      }
      return Object.fromEntries(entries)
    },
    onUpdate(listener: UpdateListener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
