/*
 * Stores Schedule values as JSON in the Default Database. SQL batches keep
 * related writes together, bound statement parameters, and sweep expired rows.
 */
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { sql } from "drizzle-orm"

import { chunkParameters } from "./chunk-parameters.ts"
import { queryRows } from "./idempotency.ts"

import type { IdempotencyDatabase } from "./idempotency.ts"

/** The key-value storage that the Schedule run store reads and writes. */
export interface ScheduleStorage {
  delete(key: string): Promise<void>
  get(key: string): Promise<unknown>
  getMany(keys: readonly string[]): Promise<unknown[]>
  has(key: string): Promise<boolean>
  keys(base?: string): Promise<string[]>
  /** `ttl` is in seconds. Without it, the value stays. */
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
  setMany(entries: readonly (readonly [key: string, value: unknown, options?: { ttl?: number }])[]): Promise<void>
}

const table = sql.raw("vitehub_schedule_kv")
const sweepInterval = 600_000
const sweepLimit = 1_000
const ready = new WeakMap<object, true | Promise<void>>()
const swept = new WeakMap<object, number>()
const sweeping = new WeakSet<object>()

function prefixEnd(prefix: string): string | undefined {
  const points = Array.from(prefix)
  while (points.at(-1) === "\u{10FFFF}") points.pop()
  const last = points.pop()?.codePointAt(0)
  if (last === undefined) return undefined
  return points.join("") + String.fromCodePoint(last === 0xD7FF ? 0xE000 : last + 1)
}

function createTable(db: IdempotencyDatabase): Promise<void> {
  const current = ready.get(db)
  if (current === true) return Promise.resolve()
  if (current) return current
  const promise = (async () => {
    const expiresAt = db.execute ? sql.raw("BIGINT") : sql.raw("INTEGER")
    await queryRows(db, sql`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, expires_at ${expiresAt})`)
    await queryRows(db, sql`CREATE INDEX IF NOT EXISTS vitehub_schedule_kv_expires_at ON ${table} (expires_at)`)
    if (db.execute) await queryRows(db, sql`CREATE INDEX IF NOT EXISTS vitehub_schedule_kv_id_c ON ${table} (id COLLATE "C")`)
    ready.set(db, true)
  })()
  promise.catch(() => {
    if (ready.get(db) === promise) ready.delete(db)
  })
  ready.set(db, promise)
  return promise
}

async function sweep(db: IdempotencyDatabase, now: number): Promise<void> {
  if (sweeping.has(db)) return
  const last = swept.get(db)
  if (last !== undefined && now >= last && now - last < sweepInterval) return
  sweeping.add(db)
  swept.set(db, now)
  try {
    const statement = db.execute
      ? sql`DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE expires_at IS NOT NULL AND expires_at <= ${now} LIMIT ${sweepLimit} FOR UPDATE SKIP LOCKED))`
      : sql`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE expires_at IS NOT NULL AND expires_at <= ${now} LIMIT ${sweepLimit}) AND expires_at <= ${now}`
    await queryRows(db, statement)
  }
  catch (error) {
    logFailure({ field: "database", fields: { op: "schedule-kv-sweep" }, message: "Database could not delete expired schedule keys", error }, () => {
      console.warn("[vitehub] Database could not delete expired schedule keys. It tries again in ten minutes.", error)
    })
  }
  finally {
    sweeping.delete(db)
  }
}

/** Key-value rows in the table `vitehub_schedule_kv` of a Drizzle database. The first call creates the table. */
export function createDatabaseScheduleStorage(db: IdempotencyDatabase): ScheduleStorage {
  const live = () => sql`(expires_at IS NULL OR expires_at > ${Date.now()})`
  const run = async (statement: ReturnType<typeof sql>) => {
    const state = ready.get(db)
    if (state && state !== true) await state
    try {
      const rows = await queryRows(db, statement)
      if (ready.get(db) !== true) ready.set(db, true)
      return rows
    }
    catch (error) {
      if (ready.get(db) === true) throw error
      await createTable(db).catch(() => { throw error })
      return await queryRows(db, statement)
    }
  }
  const setMany: ScheduleStorage["setMany"] = async (entries) => {
    if (!entries.length) return
    const now = Date.now()
    for (const chunk of chunkParameters(entries, { per: 3 })) {
      const values = chunk.map(([key, value, options]) => {
        const expiresAt = options?.ttl === undefined ? null : now + Math.ceil(options.ttl * 1000)
        return sql`(${key}, ${JSON.stringify(value)}, ${expiresAt})`
      })
      await run(sql`INSERT INTO ${table} (id, value, expires_at) VALUES ${sql.join(values, sql`, `)}
        ON CONFLICT (id) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`)
    }
    await sweep(db, now)
  }
  return {
    async delete(key) {
      await run(sql`DELETE FROM ${table} WHERE id = ${key}`)
    },
    async get(key) {
      const [row] = await run(sql`SELECT value FROM ${table} WHERE id = ${key} AND ${live()}`)
      return row ? JSON.parse(String(row.value)) : null
    },
    async getMany(keys) {
      if (!keys.length) return []
      const found = new Map<string, unknown>()
      const unique = [...new Set(keys)]
      for (const chunk of chunkParameters(unique, { reserved: 1 })) {
        const rows = await run(sql`SELECT id, value FROM ${table} WHERE id IN (${sql.join(chunk.map(key => sql`${key}`), sql`, `)}) AND ${live()}`)
        for (const row of rows) found.set(String(row.id), JSON.parse(String(row.value)))
      }
      return keys.map(key => found.has(key) ? found.get(key) : null)
    },
    async has(key) {
      return (await run(sql`SELECT 1 AS found FROM ${table} WHERE id = ${key} AND ${live()}`)).length > 0
    },
    async keys(base = "") {
      const column = db.execute ? sql.raw('id COLLATE "C"') : sql.raw("id")
      const end = base ? prefixEnd(base) : undefined
      const where = !base
        ? live()
        : end === undefined
          ? sql`${column} >= ${base} AND ${live()}`
          : sql`${column} >= ${base} AND ${column} < ${end} AND ${live()}`
      const rows = await run(sql`SELECT id FROM ${table} WHERE ${where} ORDER BY ${column}`)
      return rows.map(row => String(row.id))
    },
    set: (key, value, options) => setMany([[key, value, options]]),
    setMany,
  }
}
