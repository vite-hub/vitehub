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
const ready = new WeakMap<object, Promise<void>>()
const swept = new WeakMap<object, number>()

function createTable(db: IdempotencyDatabase): Promise<void> {
  let promise = ready.get(db)
  if (!promise) {
    promise = (async () => {
      const expiresAt = db.execute ? sql.raw("BIGINT") : sql.raw("INTEGER")
      await queryRows(db, sql`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, expires_at ${expiresAt})`)
      await queryRows(db, sql`CREATE INDEX IF NOT EXISTS vitehub_schedule_kv_expires_at ON ${table} (expires_at)`)
    })()
    promise.catch(() => ready.delete(db))
    ready.set(db, promise)
  }
  return promise
}

async function sweep(db: IdempotencyDatabase, now: number): Promise<void> {
  const last = swept.get(db)
  if (last !== undefined && now >= last && now - last < sweepInterval) return
  swept.set(db, now)
  try {
    await queryRows(db, sql`DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE expires_at IS NOT NULL AND expires_at <= ${now} LIMIT ${sweepLimit}) AND expires_at <= ${now}`)
  }
  catch (error) {
    logFailure({ field: "database", fields: { op: "schedule-kv-sweep" }, message: "Database could not delete expired schedule keys", error }, () => {
      console.warn("[vitehub] Database could not delete expired schedule keys. It tries again in ten minutes.", error)
    })
  }
}

/** Key-value rows in the table `vitehub_schedule_kv` of a Drizzle database. The first call creates the table. */
export function createDatabaseScheduleStorage(db: IdempotencyDatabase): ScheduleStorage {
  const live = () => sql`(expires_at IS NULL OR expires_at > ${Date.now()})`
  const run = async (statement: ReturnType<typeof sql>) => {
    await createTable(db)
    return await queryRows(db, statement)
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
      const prefix = !db.execute && base.endsWith("/")
        ? sql`id >= ${base} AND id < ${base.slice(0, -1) + "0"}`
        : sql`substr(id, 1, ${[...base].length}) = ${base}`
      const rows = await run(sql`SELECT id FROM ${table} WHERE ${prefix} AND ${live()} ORDER BY id`)
      return rows.map(row => String(row.id))
    },
    set: (key, value, options) => setMany([[key, value, options]]),
    setMany,
  }
}
