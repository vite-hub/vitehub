/*
 * Stores Schedule values as JSON in the Default Database. SQL batches keep
 * related writes together and bound the number of parameters per statement.
 */
import { sql } from "drizzle-orm"

import { chunkParameters } from "./chunk-parameters.ts"
import { queryRows } from "./idempotency.ts"

import type { IdempotencyDatabase } from "./idempotency.ts"

/** The key-value storage that the Schedule run store reads and writes. */
export interface ScheduleStorage {
  delete(key: string): Promise<void>
  get(key: string): Promise<unknown>
  has(key: string): Promise<boolean>
  keys(base?: string): Promise<string[]>
  /** `ttl` is in seconds. Without it, the value stays. */
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
  setMany(entries: readonly (readonly [key: string, value: unknown, options?: { ttl?: number }])[]): Promise<void>
}

const table = sql.raw("vitehub_schedule_kv")
const ready = new WeakMap<object, Promise<void>>()

function createTable(db: IdempotencyDatabase): Promise<void> {
  let promise = ready.get(db)
  if (!promise) {
    promise = (async () => {
      const expiresAt = db.execute ? sql.raw("BIGINT") : sql.raw("INTEGER")
      await queryRows(db, sql`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, expires_at ${expiresAt})`)
    })()
    promise.catch(() => ready.delete(db))
    ready.set(db, promise)
  }
  return promise
}

/** Key-value rows in the table `vitehub_schedule_kv` of a Drizzle database. The first call creates the table. */
export function createDatabaseScheduleStorage(db: IdempotencyDatabase): ScheduleStorage {
  const live = () => sql`(expires_at IS NULL OR expires_at > ${Date.now()})`
  const run = async (statement: ReturnType<typeof sql>) => {
    await createTable(db)
    return await queryRows(db, statement)
  }
  const setMany: ScheduleStorage["setMany"] = async (entries) => {
    const now = Date.now()
    for (const chunk of chunkParameters(entries, { per: 3 })) {
      const values = chunk.map(([key, value, options]) => {
        const expiresAt = options?.ttl === undefined ? null : now + Math.ceil(options.ttl * 1000)
        return sql`(${key}, ${JSON.stringify(value)}, ${expiresAt})`
      })
      await run(sql`INSERT INTO ${table} (id, value, expires_at) VALUES ${sql.join(values, sql`, `)}
        ON CONFLICT (id) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`)
    }
  }
  return {
    async delete(key) {
      await run(sql`DELETE FROM ${table} WHERE id = ${key}`)
    },
    async get(key) {
      const [row] = await run(sql`SELECT value FROM ${table} WHERE id = ${key} AND ${live()}`)
      return row ? JSON.parse(String(row.value)) : null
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
