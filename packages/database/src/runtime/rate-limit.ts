/*
 * Counts fixed-window request budgets in the Default Database. One upsert counts a request and returns the count, so
 * every instance of the app, including each Worker isolate, shares one budget.
 * SQLite only shares completed table initialization: a D1 request can be canceled while its I/O is still pending.
 * Postgres shares in-flight initialization to avoid racing concurrent table creation on the same connection pool.
 */
import { parseDuration } from "@vite-hub/runtime"
import { sql } from "drizzle-orm"

import { queryRows } from "./idempotency.ts"

import type { Duration } from "@vite-hub/runtime"
import type { IdempotencyDatabase } from "./idempotency.ts"

/** The counter that `useDatabaseRateLimit()` returns. It has the shape of `checkRateLimit()` from Rate Limit. */
export type DatabaseRateLimit = (request: Request, name: string, options: { key: string, limit: number, window: Duration }) => Promise<[unknown, { allowed: boolean, retryAfter?: number } | undefined]>

const table = sql.raw("vitehub_rate_limit")
const sweepInterval = 60_000
const ready = new WeakMap<object, true | Promise<void>>()
const swept = new WeakMap<object, number>()

async function createTable(db: IdempotencyDatabase): Promise<void> {
  const initialization = ready.get(db)
  if (initialization === true) return
  if (initialization) return initialization
  const bigint = db.execute ? sql.raw("BIGINT") : sql.raw("INTEGER")
  const created = queryRows(db, sql`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, count INTEGER NOT NULL, expires_at ${bigint} NOT NULL)`)
    .then(() => { ready.set(db, true) })
  if (db.execute) ready.set(db, created)
  await created
}

async function sweep(db: IdempotencyDatabase, now: number): Promise<void> {
  if (now - (swept.get(db) ?? 0) < sweepInterval) return
  swept.set(db, now)
  await queryRows(db, sql`DELETE FROM ${table} WHERE expires_at <= ${now}`)
}

/** Fixed windows in the table `vitehub_rate_limit` of a Drizzle database. The first call creates the table. */
export function createDatabaseRateLimit(db: IdempotencyDatabase): DatabaseRateLimit {
  return async (_request, name, { key, limit, window }) => {
    try {
      const now = Date.now()
      const windowMs = parseDuration(window, "window")
      const id = `${name}:${windowMs}:${key}`
      await createTable(db)
      const [row] = await queryRows(db, sql`INSERT INTO ${table} (id, count, expires_at) VALUES (${id}, 1, ${now + windowMs})
        ON CONFLICT (id) DO UPDATE SET
          count = CASE WHEN ${table}.expires_at <= ${now} THEN 1 ELSE ${table}.count + 1 END,
          expires_at = CASE WHEN ${table}.expires_at <= ${now} THEN excluded.expires_at ELSE ${table}.expires_at END
        RETURNING count, expires_at`)
      await sweep(db, now).catch(() => {})
      const count = Number(row?.count)
      if (count <= limit) return [undefined, { allowed: true }]
      return [undefined, { allowed: false, retryAfter: Math.max(1, Math.ceil((Number(row?.expires_at) - now) / 1000)) }]
    }
    catch (error) {
      ready.delete(db)
      return [error, undefined]
    }
  }
}
