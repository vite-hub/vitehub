import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { parseDuration, toResultError } from "@vite-hub/runtime"
import { runtimeErrorDiagnostics } from "@vite-hub/runtime/internal/error-diagnostics"
import { sql } from "drizzle-orm"

import type { Duration, Result } from "@vite-hub/runtime"
import type { SQL } from "drizzle-orm"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { schemaDatabase } from "./after-commit.ts"

export interface WithIdempotencyOptions {
  /** How long the stored result answers a repeat, such as `"1d"`. After that, the key is new again. Default `"1d"`. A number is refused. */
  ttl?: Duration
  /**
   * How long a running call holds the key, such as `"5m"`. A repeat in that time gets `DATABASE_IDEMPOTENCY_IN_PROGRESS`.
   * When a call crashes before it finishes, the next call after `timeout` runs `fn` again. Default `"5m"`. A number is
   * refused.
   */
  timeout?: Duration
  /** The Database that stores the keys. Default: the default or only Database. */
  database?: string
}

/** The codes that `withIdempotency()` returns. */
export type WithIdempotencyErrorCode = "DATABASE_IDEMPOTENCY_INVALID_OPTIONS" | "DATABASE_IDEMPOTENCY_IN_PROGRESS" | "RUNTIME_DURATION_INVALID"

/** A Drizzle database: Postgres runs every statement with `execute()`, SQLite with `all()`. */
export type IdempotencyDatabase =
  | { execute(query: SQL): PromiseLike<unknown> }
  | { all(query: SQL): PromiseLike<unknown>, execute?: undefined }

const table = sql.raw("vitehub_idempotency_keys")
const defaultTtl = 86_400_000
const defaultTimeout = 300_000
const sweepInterval = 60_000
const sweepLimit = 500

const ready = new WeakMap<object, Promise<void>>()
const swept = new WeakMap<object, number>()
const sweeping = new WeakSet<object>()

/** Runs one statement on a Drizzle database and resolves its rows as objects. */
export async function queryRows(db: IdempotencyDatabase, statement: SQL): Promise<Record<string, unknown>[]> {
  if (db.execute) {
    const result = await db.execute(statement)
    return (Array.isArray(result) ? result : (result as { rows: Record<string, unknown>[] }).rows)
  }
  return await db.all(statement) as Record<string, unknown>[]
}

function createTable(db: IdempotencyDatabase): Promise<void> {
  const identity = schemaDatabase(db)
  let promise = ready.get(identity)
  if (!promise) {
    promise = (async () => {
      const expiresAt = db.execute ? sql.raw("BIGINT") : sql.raw("INTEGER")
      const statements = [
        sql`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, claim TEXT, result TEXT, expires_at ${expiresAt} NOT NULL)`,
        sql`CREATE INDEX IF NOT EXISTS vitehub_idempotency_keys_expires_at ON ${table} (expires_at)`,
      ]
      if (!db.execute) {
        const batch: unknown = Reflect.get(db, "batch")
        const run: unknown = Reflect.get(db, "run")
        if (typeof batch === "function" && typeof run === "function") {
          const runBatch = () => Reflect.apply(batch, db, [statements.map(statement => Reflect.apply(run, db, [statement]))])
          await Promise.resolve(runBatch()).catch(() => runBatch())
          return
        }
      }
      const create = async (statement: SQL) => {
        await queryRows(db, statement).catch(() => queryRows(db, statement))
      }
      for (const statement of statements) await create(statement)
    })()
    promise.catch(() => ready.delete(identity))
    ready.set(identity, promise)
  }
  return promise
}

async function claimKey(db: IdempotencyDatabase, key: string, claim: string, now: number, lockedUntil: number) {
  const expired = sql`${table}.expires_at <= ${now}`
  const statement = sql`INSERT INTO ${table} (id, claim, result, expires_at) VALUES (${key}, ${claim}, NULL, ${lockedUntil})
    ON CONFLICT (id) DO UPDATE SET
      claim = CASE WHEN ${expired} THEN excluded.claim ELSE ${table}.claim END,
      result = CASE WHEN ${expired} THEN NULL ELSE ${table}.result END,
      expires_at = CASE WHEN ${expired} THEN excluded.expires_at ELSE ${table}.expires_at END
    RETURNING claim, result`
  try {
    return (await queryRows(db, statement))[0]
  }
  catch (error) {
    ready.delete(schemaDatabase(db))
    await createTable(db).catch(() => { throw error })
    return (await queryRows(db, statement))[0]
  }
}

async function sweep(db: IdempotencyDatabase): Promise<void> {
  const now = Date.now()
  const identity = schemaDatabase(db)
  if (sweeping.has(identity)) return
  const last = swept.get(identity)
  if (last !== undefined && now >= last && now - last < sweepInterval) return
  sweeping.add(identity)
  swept.set(identity, now)
  try {
    const statement = db.execute
      ? sql`DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE expires_at <= ${now} LIMIT ${sweepLimit} FOR UPDATE SKIP LOCKED))`
      : sql`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE expires_at <= ${now} LIMIT ${sweepLimit}) AND expires_at <= ${now}`
    await queryRows(db, statement)
  }
  catch (error) {
    logFailure({ field: "database", fields: { op: "idempotency-sweep" }, message: "Database could not delete expired idempotency keys", error }, () => {
      console.warn("[vitehub] Database could not delete expired idempotency keys. It tries again in one minute.", error)
    })
  }
  finally {
    sweeping.delete(identity)
  }
}

type Milliseconds = Result<number, "DATABASE_IDEMPOTENCY_INVALID_OPTIONS" | "RUNTIME_DURATION_INVALID">

function readMilliseconds(value: Duration | undefined, option: "timeout" | "ttl", fallback: number): Milliseconds {
  if (value === undefined) return [undefined, fallback]
  try {
    const milliseconds = parseDuration(value, option, "ceil")
    return milliseconds > 0 ? [undefined, milliseconds] : [databaseErrorDiagnostics.DATABASE_IDEMPOTENCY_INVALID_OPTIONS({ option }), undefined]
  }
  catch (error) {
    if (runtimeErrorDiagnostics.RUNTIME_DURATION_INVALID.is(error)) return [toResultError(error), undefined]
    throw error
  }
}

/**
 * Runs `fn` once for `key` on the Database `db`. The core of `withIdempotency()`, which passes the app's Database.
 *
 * One statement claims the key, or returns the row that holds it: the stored result, or the claim of a running call.
 * The claim is a new random ID for each call, so a call whose claim expired cannot overwrite the next call's result.
 */
export async function runIdempotent<T>(
  db: IdempotencyDatabase,
  key: string,
  fn: () => T | PromiseLike<T>,
  options: Omit<WithIdempotencyOptions, "database"> = {},
): Promise<Result<Awaited<T>, WithIdempotencyErrorCode>> {
  if (typeof key !== "string" || !key) return [databaseErrorDiagnostics.DATABASE_IDEMPOTENCY_INVALID_OPTIONS({ option: "key" }), undefined]
  const [ttlError, ttl] = readMilliseconds(options.ttl, "ttl", defaultTtl)
  if (ttlError) return [ttlError, undefined]
  const [timeoutError, timeout] = readMilliseconds(options.timeout, "timeout", defaultTimeout)
  if (timeoutError) return [timeoutError, undefined]

  await createTable(db)
  const now = Date.now()
  const claim = crypto.randomUUID()
  const row = await claimKey(db, key, claim, now, now + timeout)
  await sweep(db)
  if (row?.claim === null) {
    // SAFETY: the stored text is the JSON of a result of `fn` for this key.
    return [undefined, (row.result === null ? undefined : JSON.parse(String(row.result))) as Awaited<T>]
  }
  if (row?.claim !== claim) return [databaseErrorDiagnostics.DATABASE_IDEMPOTENCY_IN_PROGRESS({ key }), undefined]

  let value: Awaited<T>
  let stored: string | null
  try {
    value = await fn()
    stored = value === undefined ? null : JSON.stringify(value)
  }
  catch (error) {
    await queryRows(db, sql`DELETE FROM ${table} WHERE id = ${key} AND claim = ${claim}`).catch(() => {})
    throw error
  }
  await queryRows(db, sql`UPDATE ${table} SET claim = NULL, result = ${stored}, expires_at = ${Date.now() + ttl} WHERE id = ${key} AND claim = ${claim}`)
  return [undefined, value]
}
