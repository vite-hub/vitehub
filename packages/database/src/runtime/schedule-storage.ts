import { sql } from "drizzle-orm"

import { queryRows } from "./idempotency.ts"

import type { IdempotencyDatabase } from "./idempotency.ts"

/** The key-value storage that the Schedule run store reads and writes. Its shape matches `ScheduleKVStorage`. */
export interface ScheduleStorage {
  delete(key: string): Promise<void>
  get<T = unknown>(key: string): Promise<T | null>
  has(key: string): Promise<boolean>
  keys(base?: string): Promise<string[]>
  /** `ttl` is in seconds. Without it, the value stays. */
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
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
  return {
    async delete(key) {
      await run(sql`DELETE FROM ${table} WHERE id = ${key}`)
    },
    async get<T = unknown>(key: string) {
      const [row] = await run(sql`SELECT value FROM ${table} WHERE id = ${key} AND ${live()}`)
      // SAFETY: the stored text is the JSON of the value that `set()` wrote.
      return row ? JSON.parse(String(row.value)) as T : null
    },
    async has(key) {
      return (await run(sql`SELECT 1 AS found FROM ${table} WHERE id = ${key} AND ${live()}`)).length > 0
    },
    async keys(base = "") {
      const rows = await run(sql`SELECT id FROM ${table} WHERE substr(id, 1, ${[...base].length}) = ${base} AND ${live()} ORDER BY id`)
      return rows.map(row => String(row.id))
    },
    async set(key, value, options) {
      const expiresAt = options?.ttl === undefined ? null : Date.now() + Math.ceil(options.ttl * 1000)
      await run(sql`INSERT INTO ${table} (id, value, expires_at) VALUES (${key}, ${JSON.stringify(value)}, ${expiresAt})
        ON CONFLICT (id) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`)
    },
  }
}
