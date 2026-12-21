/*
 * One writer per actor. Each insert names its left neighbor in UTF-16 units.
 * Runs store the preorder of that tree. Newer siblings sort first, then actor
 * breaks ties. Descendants always have later clocks than their parents.
 * Deletes count independent covers of the original units. Undo removes only
 * the issuing actor's last edit. Only contiguous, resolved edits advance a vector.
 */

import { bytes, type Edit, type Point, readEdits, type Span } from "./codec.ts"

export { bindDocument } from "./bind.ts"

type Vector = Record<string, number>
type History = { edits: Edit[], pending: Map<number, Edit>, undo: Edit[] }
type Cursor = { count: number, depth: number }
type Run = { edit: Edit, start: number, end: number, hidden: number }

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function writer(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

function validEdit([actor, sequence, clock, value, after]: Edit) {
  if (!actor || !sequence || clock < sequence || clock >= Number.MAX_SAFE_INTEGER) return false
  function reference([id, seq]: Point | Span) {
    return !!id && seq > 0 && seq < (id === actor ? sequence : clock)
  }
  if (typeof value === "string") return !!value && (!after || (reference(after) && after[2] > 0))
  if (value === null) return sequence > 1
  return value.length > 0 && value.every(span => reference(span) && span[3] > span[2])
}

export function createDocument(actor: string) {
  if (!writer(actor)) throw new TypeError("Expected a non-empty actor")
  const histories = new Map<string, History>()
  const runs: Run[] = []
  const listeners = new Set<(update: Uint8Array) => void>()
  let clock = 0
  let size = 0

  function history(id: string): History {
    let log = histories.get(id)
    if (!log) {
      log = { edits: [], pending: new Map(), undo: [] }
      histories.set(id, log)
    }
    return log
  }
  const local = history(actor)

  function split(i: number, at: number) {
    const run = runs[i]
    if (at === run.start) return i
    if (at < run.end) {
      runs.splice(i + 1, 0, { ...run, start: at })
      run.end = at
    }
    return i + 1
  }

  function boundary([id, sequence, end]: Point) {
    const edit = history(id).edits[sequence - 1]
    const last = runs[runs.length - 1]
    if (last.edit === edit && last.end === end) return runs.length
    let i = 0
    while (runs[i].edit !== edit || runs[i].end < end) i++
    return split(i, end)
  }

  function cover(spans: Span[], delta: number) {
    let i = 0
    for (const [id, sequence, start, end] of spans) {
      const edit = history(id).edits[sequence - 1]
      while (runs[i].edit !== edit || runs[i].start > start || runs[i].end <= start) {
        i = (i + 1) % runs.length
      }
      i = split(i, start)
      for (; i < runs.length; i++) {
        const run = runs[i]
        if (run.edit !== edit) continue
        if (run.end > end) split(i, end)
        const visible = run.hidden === 0
        run.hidden += delta
        if (visible !== (run.hidden === 0)) size -= delta * (run.end - run.start)
        if (run.end === end) break
      }
    }
  }

  function integrate(edit: Edit, log: History) {
    const [id, , time, value, after] = edit
    log.edits.push(edit)
    clock = Math.max(clock, time)
    if (value === null) {
      const target = log.undo.pop()
      if (!target) throw new TypeError("Missing undo target")
      const previous = target[3]
      if (typeof previous === "string") cover([[id, target[1], 0, previous.length]], 1)
      else if (previous) cover(previous, -1)
      return
    }
    log.undo.push(edit)
    if (typeof value !== "string") return cover(value, 1)
    let i = after ? boundary(after) : 0
    while (i < runs.length) {
      const other = runs[i].edit
      if (other[2] < time || other[2] === time && other[0] < id) break
      i++
    }
    runs.splice(i, 0, { edit, start: 0, end: value.length, hidden: 0 })
    size += value.length
  }

  function publish(value: Edit[3], after?: Point) {
    if (clock >= Number.MAX_SAFE_INTEGER - 1) throw new RangeError("Document clock exhausted")
    if (local.pending.size) throw new Error("Missing edits from this actor")
    const edit: Edit = [actor, local.edits.length + 1, clock + 1, value]
    if (after) edit[4] = after
    integrate(edit, local)
    if (!listeners.size) return
    const update = bytes([edit])
    for (const listener of listeners) listener(update)
  }

  function known(log: History, sequence: number) {
    return log.edits[sequence - 1] ?? log.pending.get(sequence)
  }

  function editState(edit: Edit, log: History, cursor: Cursor, cursors: Map<History, Cursor>) {
    const [, , time, value, after] = edit
    const previous = known(log, cursor.count)
    if ((previous && previous[2] >= time) || (value === null && !cursor.depth)) return "invalid"
    let waiting = false
    const references = after ? [after] : Array.isArray(value) ? value : []
    for (const ref of references) {
      const source = histories.get(ref[0])
      const parent = source && known(source, ref[1])
      if (parent && (parent[2] >= time || typeof parent[3] !== "string" || (ref[3] ?? ref[2]) > parent[3].length)) return "invalid"
      if (!source || (cursors.get(source)?.count ?? source.edits.length) < ref[1]) waiting = true
    }
    return waiting ? "waiting" : "ready"
  }

  function apply(update: Uint8Array) {
    const edits = readEdits(update)
    if (!edits.every(validEdit)) throw new TypeError("Invalid document update")
    const added = new Set<Edit>()
    const resolved: Edit[] = []
    const invalid: Edit[] = []
    const cursors = new Map<History, Cursor>()
    try {
      for (const edit of edits) {
        const log = history(edit[0])
        const existing = known(log, edit[1])
        if (existing) {
          if (JSON.stringify(existing) !== JSON.stringify(edit)) throw new TypeError("Conflicting document edit")
          continue
        }
        log.pending.set(edit[1], edit)
        added.add(edit)
      }
      if (!added.size) return false
      let before
      do {
        before = resolved.length
        for (const log of histories.values()) {
          if (!log.pending.size) continue
          const cursor = cursors.get(log) ?? { count: log.edits.length, depth: log.undo.length }
          cursors.set(log, cursor)
          let edit
          while ((edit = log.pending.get(cursor.count + 1))) {
            const state = editState(edit, log, cursor, cursors)
            if (state === "waiting") break
            if (state === "invalid") {
              if (added.has(edit)) throw new TypeError("Invalid document edit")
              invalid.push(edit)
              break
            }
            resolved.push(edit)
            cursor.count++
            cursor.depth += edit[3] === null ? -1 : 1
          }
        }
      } while (before !== resolved.length)
    }
    catch (error) {
      for (const [id, sequence] of added) {
        const log = history(id)
        log.pending.delete(sequence)
        if (log !== local && !log.edits.length && !log.pending.size) histories.delete(id)
      }
      throw error
    }
    for (const [id, sequence] of invalid) history(id).pending.delete(sequence)
    for (const edit of resolved) {
      const log = history(edit[0])
      log.pending.delete(edit[1])
      integrate(edit, log)
    }
    return true
  }

  return {
    insert(offset: number, text: string) {
      if (!natural(offset) || offset > size) throw new RangeError("Invalid insert offset")
      if (typeof text !== "string") throw new TypeError("Expected text")
      if (!text) return
      if (!offset) return publish(text)
      if (offset === size) {
        const last = runs[runs.length - 1]
        if (!last.hidden) return publish(text, [last.edit[0], last.edit[1], last.end])
      }
      for (const run of runs) {
        if (run.hidden) continue
        if (offset <= run.end - run.start) return publish(text, [run.edit[0], run.edit[1], run.start + offset])
        offset -= run.end - run.start
      }
    },
    delete(offset: number, length: number) {
      if (!natural(offset) || !natural(length) || offset + length > size) throw new RangeError("Invalid delete range")
      if (!length) return
      const spans: Span[] = []
      for (const run of runs) {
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
      publish(spans)
    },
    text() {
      let text = ""
      for (const run of runs) {
        const value = run.edit[3]
        if (!run.hidden && typeof value === "string") text += value.slice(run.start, run.end)
      }
      return text
    },
    undo() {
      if (local.undo.length) publish(null)
    },
    apply,
    encode(vector: Vector = {}) {
      if (!vector || typeof vector !== "object" || Array.isArray(vector) || !Object.values(vector).every(natural)) throw new TypeError("Invalid state vector")
      const edits: Edit[] = []
      for (const [id, log] of histories) {
        const since = Object.hasOwn(vector, id) ? vector[id] : 0
        for (let i = since; i < log.edits.length; i++) edits.push(log.edits[i])
        for (const edit of log.pending.values()) if (edit[1] > since) edits.push(edit)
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
