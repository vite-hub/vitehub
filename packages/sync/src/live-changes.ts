/**
 * Live streams on the same Database and cursor can share a queued change log read.
 * Remove the queue entry before starting SQL so a wake after a write always gets a fresh read.
 * Each stream still pulls its own rows. Workers keep all I/O in the request that started it.
 */
import { gt, max, sql } from "drizzle-orm"

import { syncChanges } from "./database.ts"

import type { SyncDatabase } from "./database.ts"

async function readChanges(db: SyncDatabase, seen: number) {
  const changed = await db.select({ table: syncChanges.tableName, seq: max(syncChanges.seq) }).from(syncChanges).where(gt(syncChanges.seq, seen)).groupBy(sql`+${syncChanges.tableName}`)
  const tables = new Set(changed.map(change => change.table))
  for (const change of changed) seen = Math.max(seen, change.seq ?? 0)
  return { tables, cursor: seen }
}

const queuedChanges = new WeakMap<SyncDatabase, Map<number, ReturnType<typeof readChanges>>>()

export function liveChanges(db: SyncDatabase, seen: number, interval: number) {
  if (globalThis.navigator?.userAgent === "Cloudflare-Workers" || typeof Reflect.get(globalThis, "WebSocketPair") === "function") return readChanges(db, seen)
  let queued = queuedChanges.get(db)
  if (!queued) queuedChanges.set(db, queued = new Map())
  const pending = queued.get(seen)
  if (pending) return pending
  const read = new Promise<void>(resolve => setTimeout(resolve, Math.min(interval / 100, 10))).then(() => {
    queued.delete(seen)
    return readChanges(db, seen)
  })
  queued.set(seen, read)
  return read
}
