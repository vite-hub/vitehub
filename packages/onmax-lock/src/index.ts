import { resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"

const held = new Set<DatabaseSync>()

export interface LockOptions {
  signal?: AbortSignal
  timeout?: number
}

export async function lock(target: string, { signal, timeout = 0 }: LockOptions = {}): Promise<() => void> {
  if (!Number.isFinite(timeout) || timeout < 0) throw Object.assign(new RangeError("Expected a finite, non-negative timeout in milliseconds."), { code: "ERR_OUT_OF_RANGE" })
  if (typeof target !== "string" || !target) throw Object.assign(new TypeError("Expected a non-empty lock target string."), { code: "ERR_INVALID_ARG_VALUE" })
  const file = resolve(target) + ".lock.sqlite"
  const deadline = performance.now() + timeout
  let pause = 1
  let retrying = false
  do {
    signal?.throwIfAborted()
    const db = new DatabaseSync(file, { timeout: 0 })
    try {
      db.exec("PRAGMA journal_mode=MEMORY; BEGIN IMMEDIATE")
      if (retrying && performance.now() >= deadline) {
        db.close()
        break
      }
      held.add(db)
      return () => {
        if (held.delete(db)) db.close()
      }
    }
    catch (error) {
      db.close()
      if (!(error instanceof Error && "errcode" in error && error.errcode === 5)) throw error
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
  throw Object.assign(new Error(`Lock is held for ${target}`), { code: "ELOCKED" })
}
