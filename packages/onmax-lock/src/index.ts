import { resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"

export interface LockOptions {
  signal?: AbortSignal
  timeout?: number
}

export async function lock(target: string, { signal, timeout = 0 }: LockOptions = {}): Promise<() => void> {
  if (!Number.isFinite(timeout) || timeout < 0) throw new RangeError("Expected a non-negative timeout in milliseconds.")
  if (!target) throw new TypeError("Expected a lock target.")
  const file = resolve(target) + ".lock.sqlite"
  const deadline = performance.now() + timeout
  let pause = 1
  do {
    signal?.throwIfAborted()
    const db = new DatabaseSync(file, { timeout: 0 })
    try {
      db.exec("BEGIN IMMEDIATE")
      return () => {
        if (db.isOpen) db.close()
      }
    }
    catch (error) {
      db.close()
      if (!(error instanceof Error && "errcode" in error && error.errcode === 5)) throw error
    }
    const remaining = deadline - performance.now()
    if (remaining <= 0) break
    try {
      await delay(Math.min(pause, remaining), undefined, { signal })
    }
    catch (error) {
      signal?.throwIfAborted()
      throw error
    }
    pause = Math.min(20, pause * 2)
  } while (performance.now() < deadline)
  throw Object.assign(new Error(`Lock is held for ${target}`), { code: "ELOCKED" })
}
