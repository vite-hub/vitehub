import { resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"

const held = new Set<DatabaseSync>()

interface Waiter {
  cleanup: () => void
  deadline: number
  onHandoff: (db: DatabaseSync) => void
  onPromote: () => void
  reject: (error: unknown) => void
  signal?: AbortSignal
  target: string
}

interface FileLockState {
  db?: DatabaseSync
  waiters: Waiter[]
}

const states = new Map<string, FileLockState>()

export interface LockOptions {
  signal?: AbortSignal
  timeout?: number
}

function lockedError(target: string): Error & { code: "ELOCKED" } {
  return Object.assign(new Error(`Lock is held for ${target}`), { code: "ELOCKED" as const })
}

function isBusyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "errcode" in error && Reflect.get(error, "errcode") === 5
}

function takeNextWaiter(state: FileLockState): Waiter | undefined {
  while (state.waiters.length > 0) {
    const waiter = state.waiters.shift()!
    waiter.cleanup()
    if (waiter.signal?.aborted) {
      waiter.reject(waiter.signal.reason)
      continue
    }
    if (performance.now() >= waiter.deadline) {
      waiter.reject(lockedError(waiter.target))
      continue
    }
    return waiter
  }
  return undefined
}

function promoteNext(file: string, state: FileLockState): void {
  const next = takeNextWaiter(state)
  if (next) next.onPromote()
  else states.delete(file)
}

function makeRelease(file: string, state: FileLockState, db: DatabaseSync): () => void {
  let active = true
  return () => {
    if (!active) return
    active = false
    const next = takeNextWaiter(state)
    if (next) {
      next.onHandoff(db)
      return
    }
    state.db = undefined
    states.delete(file)
    if (held.delete(db)) db.close()
  }
}

async function acquireSqlite(file: string, target: string, deadline: number, signal?: AbortSignal): Promise<DatabaseSync> {
  signal?.throwIfAborted()
  const db = new DatabaseSync(file, { timeout: 0 })
  let pause = 1
  let retrying = false
  let journalConfigured = false
  let acquired = false
  try {
    do {
      signal?.throwIfAborted()
      try {
        if (!journalConfigured) {
          db.exec("PRAGMA journal_mode=MEMORY")
          journalConfigured = true
        }
        db.exec("BEGIN IMMEDIATE")
        if (retrying && performance.now() >= deadline) break
        acquired = true
        return db
      }
      catch (error) {
        if (!isBusyError(error)) throw error
      }
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      try {
        await delay(Math.min(pause, remaining / 2), undefined, { signal })
      }
      catch (error) {
        signal?.throwIfAborted()
        throw error
      }
      retrying = true
      pause = Math.min(20, pause * 2)
    } while (performance.now() < deadline)
    throw lockedError(target)
  }
  finally {
    if (!acquired) db.close()
  }
}

export async function lock(target: string, { signal, timeout = 0 }: LockOptions = {}): Promise<() => void> {
  if (!Number.isFinite(timeout) || timeout < 0) throw Object.assign(new RangeError("Expected a finite, non-negative timeout in milliseconds."), { code: "ERR_OUT_OF_RANGE" })
  if (typeof target !== "string" || !target) throw Object.assign(new TypeError("Expected a non-empty lock target string."), { code: "ERR_INVALID_ARG_VALUE" })
  signal?.throwIfAborted()
  const file = resolve(target) + ".lock.sqlite"
  const deadline = performance.now() + timeout

  let state = states.get(file)
  if (state) {
    if (timeout === 0) throw lockedError(target)
    const handedOff = await new Promise<DatabaseSync | undefined>((resolveWait, rejectWait) => {
      const remaining = deadline - performance.now()
      if (remaining <= 0) {
        rejectWait(lockedError(target))
        return
      }
      let settled = false
      const remove = () => {
        const index = state!.waiters.indexOf(waiter)
        if (index !== -1) state!.waiters.splice(index, 1)
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        remove()
        cleanup()
        rejectWait(signal!.reason)
      }
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        remove()
        cleanup()
        rejectWait(lockedError(target))
      }, remaining)
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
      }
      const waiter: Waiter = {
        cleanup,
        deadline,
        onHandoff: (db) => {
          if (settled) return
          settled = true
          resolveWait(db)
        },
        onPromote: () => {
          if (settled) return
          settled = true
          resolveWait(undefined)
        },
        reject: (error) => {
          if (settled) return
          settled = true
          rejectWait(error)
        },
        signal,
        target,
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      state!.waiters.push(waiter)
    })
    if (handedOff) {
      return makeRelease(file, state, handedOff)
    }
  }
  else {
    state = { waiters: [] }
    states.set(file, state)
  }

  try {
    const db = await acquireSqlite(file, target, deadline, signal)
    state.db = db
    held.add(db)
    return makeRelease(file, state, db)
  }
  catch (error) {
    promoteNext(file, state)
    throw error
  }
}
