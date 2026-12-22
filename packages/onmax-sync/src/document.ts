/*
 * One writer per actor. Each insert names its left neighbor in UTF-16 units.
 * Runs store the preorder of that tree. Newer siblings sort first, then actor
 * breaks ties. Descendants always have later clocks than their parents.
 * Deletes count independent covers of the original units. Undo removes only
 * the issuing actor's last edit. Only contiguous, resolved edits advance a vector.
 * Blocks chain the runs in document order and total their visible units, so an
 * offset skips whole blocks. A history also lists the runs of each insert by
 * start. An update joins the logs once valid and reaches the runs once the
 * whole batch is, so depth counts the undo entries of the logs, not the runs.
 */

import { bytes, type Edit, type Point, readEdits, type Span } from "./codec.ts"
import { raise } from "./errors.ts"

export { bindDocument } from "./bind.ts"

type Vector = Record<string, number>
type History = { edits: Edit[], runs: Run[][], pending: Map<number, Edit>, undo: Edit[], depth: number }
type Block = { runs: Run[], size: number, next?: Block }
type Run = { edit: Edit, start: number, end: number, hidden: number, block: Block }

const BLOCK_RUNS = 64

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function writer(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

function validReference(ref: Point | Span, edit: Edit) {
  return !!ref[0] && ref[1] > 0 && ref[1] < (ref[0] === edit[0] ? edit[1] : edit[2])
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

export function createDocument(actor: string) {
  if (!writer(actor)) raise("DOCUMENT_ACTOR_INVALID")
  const histories = new Map<string, History>()
  const head: Block = { runs: [], size: 0 }
  let tail = head
  const listeners = new Set<(update: Uint8Array) => void>()
  let clock = 0
  let size = 0

  function history(id: string): History {
    let log = histories.get(id)
    if (!log) {
      log = { edits: [], runs: [], pending: new Map(), undo: [], depth: 0 }
      histories.set(id, log)
    }
    return log
  }
  const local = history(actor)

  function place(run: Run, block: Block, at: number) {
    if (block.runs.length === BLOCK_RUNS) {
      const next: Block = { runs: block.runs.splice(BLOCK_RUNS / 2), size: 0, next: block.next }
      for (const moved of next.runs) {
        moved.block = next
        if (!moved.hidden) next.size += moved.end - moved.start
      }
      block.size -= next.size
      block.next = next
      if (tail === block) tail = next
      if (at > block.runs.length) {
        at -= block.runs.length
        block = next
      }
    }
    run.block = block
    if (at === block.runs.length) block.runs.push(run)
    else block.runs.splice(at, 0, run)
    if (!run.hidden) block.size += run.end - run.start
    return at
  }

  function find(parts: Run[], end: number) {
    let low = 0
    let high = parts.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (parts[middle].end < end) low = middle + 1
      else high = middle
    }
    return low
  }

  function split(parts: Run[], i: number, at: number) {
    const run = parts[i]
    const position = run.block.runs.indexOf(run) + 1
    if (at === run.end) return position
    const { edit, end, hidden, block } = run
    if (!hidden) block.size -= end - at
    run.end = at
    const right = { edit, start: at, end, hidden, block }
    parts.splice(i + 1, 0, right)
    return place(right, block, position)
  }

  function runsOf(ref: Point | Span) {
    return history(ref[0]).runs[ref[1] - 1]
  }

  function cover(spans: Span[], delta: number) {
    for (const span of spans) {
      const start = span[2]
      const end = span[3]
      const parts = runsOf(span)
      let i = find(parts, start + 1)
      if (parts[i].start < start) split(parts, i++, start)
      for (; i < parts.length && parts[i].start < end; i++) {
        const run = parts[i]
        if (run.end > end) split(parts, i, end)
        const visible = run.hidden === 0
        run.hidden += delta
        if (visible === (run.hidden === 0)) continue
        const change = delta * (run.end - run.start)
        size -= change
        run.block.size -= change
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
    let block = head
    let i = 0
    if (after) {
      const parts = runsOf(after)
      const at = find(parts, after[2])
      i = split(parts, at, after[2])
      block = parts[at].block
    }
    for (;; i++) {
      if (i === block.runs.length) {
        if (!block.next) break
        block = block.next
        i = 0
      }
      const other = block.runs[i].edit
      if (other[2] < time || other[2] === time && other[0] < id) break
    }
    const run: Run = { edit, start: 0, end: value.length, hidden: 0, block }
    log.runs.push([run])
    place(run, block, i)
    size += value.length
  }

  function publish(value: Edit[3], after?: Point) {
    if (clock >= Number.MAX_SAFE_INTEGER - 1) raise("DOCUMENT_CLOCK_EXHAUSTED")
    if (local.pending.size) raise("DOCUMENT_ACTOR_BEHIND")
    const edit: Edit = [actor, local.edits.length + 1, clock + 1, value]
    if (after) edit[4] = after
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

  function editState(edit: Edit, log: History) {
    const sequence = edit[1]
    const time = edit[2]
    const value = edit[3]
    const after = edit[4]
    if (sequence > 1 && log.edits[sequence - 2][2] >= time) return "invalid"
    if (after) return referenceState(after, time)
    if (value === null) return log.depth ? "ready" : "invalid"
    if (typeof value === "string") return "ready"
    let waiting = false
    for (const span of value) {
      const state = referenceState(span, time)
      if (state === "invalid") return state
      if (state === "waiting") waiting = true
    }
    return waiting ? "waiting" : "ready"
  }

  function apply(update: Uint8Array) {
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
          if (JSON.stringify(existing) !== JSON.stringify(edit)) raise("DOCUMENT_EDIT_CONFLICT")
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
        buffered ??= new Set()
        buffered.add(edit)
      }
      if (!buffered && !resolved.length) return false
      let before
      do {
        before = resolved.length
        for (const log of histories.values()) {
          if (!log.pending.size) continue
          let edit
          while ((edit = log.pending.get(log.edits.length + 1))) {
            const state = editState(edit, log)
            if (state === "waiting") break
            if (state === "invalid") {
              if (buffered?.has(edit)) raise("DOCUMENT_EDIT_INVALID")
              invalid.push(edit)
              break
            }
            accept(edit, log)
            resolved.push(edit)
          }
        }
      } while (before !== resolved.length)
    }
    catch (error) {
      for (const [id] of resolved) {
        const log = history(id)
        log.edits.pop()
        log.depth = log.undo.length
      }
      if (buffered) {
        for (const [id, sequence] of buffered) history(id).pending.delete(sequence)
      }
      for (const [id] of edits) {
        const log = histories.get(id)
        if (log && log !== local && !log.edits.length && !log.pending.size) histories.delete(id)
      }
      throw error
    }
    for (const [id, sequence] of invalid) history(id).pending.delete(sequence)
    for (const edit of resolved) {
      const log = history(edit[0])
      if (log.pending.size) log.pending.delete(edit[1])
      integrate(edit, log)
    }
    return true
  }

  return {
    insert(offset: number, text: string) {
      if (!natural(offset) || offset > size) raise("DOCUMENT_INSERT_OFFSET")
      if (typeof text !== "string") raise("DOCUMENT_TEXT_INVALID")
      if (!text) return
      if (!offset) return publish(text)
      let block = head
      if (offset === size && tail.size) {
        block = tail
        offset = tail.size
      }
      while (offset > block.size) {
        offset -= block.size
        block = block.next!
      }
      for (const run of block.runs) {
        if (run.hidden) continue
        if (offset <= run.end - run.start) return publish(text, [run.edit[0], run.edit[1], run.start + offset])
        offset -= run.end - run.start
      }
    },
    delete(offset: number, length: number) {
      if (!natural(offset) || !natural(length) || offset + length > size) raise("DOCUMENT_DELETE_RANGE")
      if (!length) return
      const spans: Span[] = []
      for (let block = head; length; block = block.next!) {
        if (offset >= block.size) {
          offset -= block.size
          continue
        }
        for (const run of block.runs) {
          if (run.hidden) continue
          const width = run.end - run.start
          if (offset >= width) {
            offset -= width
            continue
          }
          const start = run.start + offset
          const end = Math.min(start + length, run.end)
          spans.push([run.edit[0], run.edit[1], start, end])
          length -= end - start
          if (!length) break
          offset = 0
        }
      }
      publish(spans)
    },
    text() {
      let text = ""
      for (let block: Block | undefined = head; block; block = block.next) {
        for (const run of block.runs) {
          const value = run.edit[3]
          if (!run.hidden && typeof value === "string") text += value.slice(run.start, run.end)
        }
      }
      return text
    },
    undo() {
      if (local.undo.length) publish(null)
    },
    apply,
    encode(vector: Vector = {}, onPending?: (update: Uint8Array) => void) {
      if (!vector || typeof vector !== "object" || Array.isArray(vector) || !Object.values(vector).every(natural)) raise("DOCUMENT_VECTOR_INVALID")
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
    onUpdate(listener: (update: Uint8Array) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
