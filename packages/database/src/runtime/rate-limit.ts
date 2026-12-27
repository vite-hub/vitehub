/*
 * Counts fixed-window request budgets in the Default Database. One upsert counts a request and returns the count, so
 * every instance of the app, including each Worker isolate, shares one budget.
 * SQLite only shares completed table initialization: a D1 request can be canceled while its I/O is still pending.
 * Postgres shares in-flight initialization to avoid racing concurrent table creation on the same connection pool.
 */
import { parseDuration, toResultError } from "@vite-hub/runtime"
import { sql } from "drizzle-orm"
import { Diagnostic } from "nostics"

import { queryRows } from "./idempotency.ts"

import type { Duration, ResultError } from "@vite-hub/runtime"
import type { IdempotencyDatabase } from "./idempotency.ts"

/** The counts of a request. `retryAfter` is in seconds. */
export interface DatabaseRateLimitCounts {
  limit: number
  retryAfter?: number
  windowMs: number
}

/**
 * The counter that `useDatabaseRateLimit()` returns. It has the shape of `checkRateLimit()` from Rate Limit:
 * `[undefined, counts]` when the request is allowed, `[error, undefined]` with the code `RATE_LIMIT_LIMITED` when it is
 * not, and `[error, undefined]` with the driver error when counting fails.
 */
export type DatabaseRateLimit = (request: Request, name: string, options: { key: string, limit: number, window: Duration }) => Promise<[unknown, DatabaseRateLimitCounts | undefined]>

function limited(data: Required<DatabaseRateLimitCounts>): ResultError<"RATE_LIMIT_LIMITED", Required<DatabaseRateLimitCounts>> {
  const error = toResultError(new Diagnostic<Required<DatabaseRateLimitCounts>, "RATE_LIMIT_LIMITED">({
    code: "RATE_LIMIT_LIMITED",
    data,
    docs: "https://vitehub.dev/docs/rate-limit/limits-and-errors",
    fix: `Refuse the request, or answer with a cheaper fallback. The next request can pass in ${data.retryAfter} seconds.`,
    why: `The request used all ${data.limit} requests of the window.`,
  }))
  Object.defineProperty(error, "status", { configurable: true, enumerable: false, value: 429 })
  return error
}

const table = sql.raw("vitehub_rate_limit")
const sweepInterval = 60_000
const ready = new WeakMap<object, true | Promise<void>>()
const swept = new WeakMap<object, number>()

async function createTable(db: IdempotencyDatabase): Promise<void> {
  const initialization = ready.get(db)
  if (initialization === true) return
  if (initialization) return initialization
  const bigint = db.execute ? sql.raw("BIGINT") : sql.raw("INTEGER")
  const statements = [
    sql`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, count INTEGER NOT NULL, expires_at ${bigint} NOT NULL)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_rate_limit_expires_at ON ${table} (expires_at)`,
  ]
  const create = async () => {
    if (!db.execute) {
      const batch: unknown = Reflect.get(db, "batch")
      const run: unknown = Reflect.get(db, "run")
      if (typeof batch === "function" && typeof run === "function") {
        await Reflect.apply(batch, db, [statements.map(statement => Reflect.apply(run, db, [statement]))])
        return
      }
    }
    for (const statement of statements) await queryRows(db, statement)
  }
  const created = create().then(() => { ready.set(db, true) })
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
      const upsert = sql`INSERT INTO ${table} (id, count, expires_at) VALUES (${id}, 1, ${now + windowMs})
        ON CONFLICT (id) DO UPDATE SET
          count = CASE WHEN ${table}.expires_at <= ${now} THEN 1 ELSE ${table}.count + 1 END,
          expires_at = CASE WHEN ${table}.expires_at <= ${now} THEN excluded.expires_at ELSE ${table}.expires_at END
        RETURNING count, expires_at`
      const sweepDue = now - (swept.get(db) ?? 0) >= sweepInterval
      let row: Record<string, unknown> | undefined
      if (sweepDue && !db.execute) {
        const batch: unknown = Reflect.get(db, "batch")
        const run: unknown = Reflect.get(db, "run")
        if (typeof batch === "function" && typeof run === "function") {
          swept.set(db, now)
          const batched: unknown = await Reflect.apply(batch, db, [[db.all(upsert), Reflect.apply(run, db, [sql`DELETE FROM ${table} WHERE expires_at <= ${now}`])]])
          // SAFETY: `db.batch([db.all(upsert), db.run(delete)])` resolves its first entry to the upsert's returning rows.
          row = Array.isArray(batched) && Array.isArray(batched[0]) ? batched[0][0] as Record<string, unknown> | undefined : undefined
        }
      }
      if (!row) {
        ;[row] = await queryRows(db, upsert)
        if (sweepDue) await sweep(db, now).catch(() => {})
      }
      const count = Number(row?.count)
      if (count <= limit) return [undefined, { limit, windowMs }]
      return [limited({ limit, retryAfter: Math.max(1, Math.ceil((Number(row?.expires_at) - now) / 1000)), windowMs }), undefined]
    }
    catch (error) {
      ready.delete(db)
      return [error, undefined]
    }
  }
}
