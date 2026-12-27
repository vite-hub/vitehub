import { invariant } from "@vite-hub/internal/invariant"

import { isLazySqlQuery } from "./internal/bridge-fast-path.ts"

/**
 * A SQLite, libSQL, D1, or Postgres Drizzle database, such as `db` from `vite-hub/database`. The uses of a sealed value
 * live there, because every instance of the app must see the same count. KV cannot take a use atomically. Postgres is
 * recognized by `execute`.
 */
export type SealUsesDatabase =
  | { all: (query: string) => unknown[] | PromiseLike<unknown[]> }
  | { execute: (query: string) => unknown }

declare const sealUseCount: unique symbol

/** A positive safe integer: the number of times a sealed value can be read. */
export type SealUseCount = number & { readonly [sealUseCount]: true }

export function isSealUseCount(value: unknown): value is SealUseCount {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
}

const table = "vitehub_env_seal_uses"
const sweepIntervalMs = 60_000
const sweepBatchSize = 500
interface SealUsesRunner {
  readonly postgres: boolean
  readonly query: (statement: string) => Promise<unknown[]>
  readonly batch: (statements: readonly string[]) => Promise<unknown[][] | undefined>
}
const ready = new WeakMap<SealUsesDatabase, Promise<SealUsesRunner>>()

const sweptAt = new WeakMap<SealUsesDatabase, number>()
const sweeping = new WeakSet<SealUsesDatabase>()

function checkId(id: string): string {
  invariant(/^[\da-f]{32}$/.test(id), "a seal id must be 32 lowercase hex characters")
  return id
}

function runnerOf(db: SealUsesDatabase): SealUsesRunner {
  if ("execute" in db) {
    return {
      postgres: true,
      async query(statement) {
        const result: unknown = await db.execute(statement)
        if (Array.isArray(result)) return result
        const rows: unknown = Reflect.get(Object(result), "rows")
        return Array.isArray(rows) ? rows : []
      },
      async batch() {
        return undefined
      },
    }
  }
  const query = async (statement: string) => await db.all(statement)
  return {
    postgres: false,
    query,
    async batch(statements) {
      const batchFn: unknown = Reflect.get(db, "batch")
      if (typeof batchFn !== "function" || statements.length < 2) return undefined
      const prepared: unknown[] = []
      for (let index = 0; index < statements.length; index++) {
        const stmt = db.all(statements[index]!)
        if (!isLazySqlQuery(stmt)) {
          const results: unknown[][] = []
          for (let prev = 0; prev < index; prev++) {
            const prevResult: unknown = await prepared[prev]
            results.push(Array.isArray(prevResult) ? prevResult : [])
          }
          const current: unknown = await stmt
          results.push(Array.isArray(current) ? current : [])
          for (let rest = index + 1; rest < statements.length; rest++) {
            const rows = await db.all(statements[rest]!)
            results.push(Array.isArray(rows) ? rows : [])
          }
          return results
        }
        prepared.push(stmt)
      }
      const raw: unknown = await Reflect.apply(batchFn, db, [prepared])
      const items = Array.isArray(raw) ? raw : []
      return statements.map((_, index) => {
        const rows: unknown = items[index]
        return Array.isArray(rows) ? rows : []
      })
    },
  }
}

function initialize(db: SealUsesDatabase): Promise<SealUsesRunner> {
  let promise = ready.get(db)
  if (!promise) {
    promise = (async () => {
      const runner = runnerOf(db)
      const createTable = `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, uses BIGINT NOT NULL, expires_at BIGINT)`
      const createIndex = `CREATE INDEX IF NOT EXISTS ${table}_expires ON ${table} (expires_at) WHERE expires_at IS NOT NULL`
      const dropIndex = `DROP INDEX IF EXISTS ${table}_expires_at`
      if (!runner.postgres) {
        const batched = await runner.batch([createTable, createIndex, dropIndex]).catch(async () => await runner.batch([createTable, createIndex, dropIndex]))
        if (batched !== undefined) return runner
      }
      const define = async (statement: string) => {
        await runner.query(statement).catch(async () => await runner.query(statement))
      }
      await define(createTable)
      await define(createIndex)
      await define(dropIndex)
      return runner
    })()
    promise.catch(() => ready.delete(db))
    ready.set(db, promise)
  }
  return promise
}

/** Keeps `uses` for a new id. The row holds no part of the value. */
export async function createSealUses(db: SealUsesDatabase, id: string, uses: SealUseCount, expiresAt: number | undefined): Promise<void> {
  const runner = await initialize(db)
  const ins = `INSERT INTO ${table} (id, uses, expires_at) VALUES ('${checkId(id)}', ${uses}, ${expiresAt === undefined ? "NULL" : Math.ceil(expiresAt)})`
  const now = Date.now()
  const last = sweptAt.get(db)
  if (sweeping.has(db) || (last !== undefined && now >= last && now - last < sweepIntervalMs)) {
    await runner.query(ins)
    return
  }
  sweeping.add(db)
  sweptAt.set(db, now)
  try {
    const statement = runner.postgres
      ? `DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE expires_at IS NOT NULL AND expires_at <= ${now} ORDER BY expires_at LIMIT ${sweepBatchSize} FOR UPDATE SKIP LOCKED))`
      : `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE expires_at IS NOT NULL AND expires_at <= ${now} ORDER BY expires_at LIMIT ${sweepBatchSize})`
    const del = `${statement} RETURNING 1 AS swept`
    let deleted: unknown[]
    if (runner.postgres) {
      deleted = await runner.query(`WITH expired AS (${del}), created AS (${ins}) SELECT * FROM expired`)
    }
    else {
      const results = await runner.batch([del, ins])
      if (results) deleted = results[0] ?? []
      else {
        deleted = await runner.query(del)
        await runner.query(ins)
      }
    }
    if (deleted.length === sweepBatchSize) sweptAt.delete(db)
  }
  catch (error) {
    if (sweptAt.get(db) === now) {
      if (last === undefined) sweptAt.delete(db)
      else sweptAt.set(db, last)
    }
    throw error
  }
  finally {
    sweeping.delete(db)
  }
}

/** Takes one use in one statement, so of two calls on the last use, one gets it. Returns false when no use is left. */
export async function takeSealUse(db: SealUsesDatabase, id: string): Promise<boolean> {
  const runner = await initialize(db)
  const key = checkId(id)
  if (runner.postgres) {
    const rows = await runner.query(
      `WITH locked AS (SELECT id, uses FROM ${table} WHERE id = '${key}' AND uses > 0 AND (expires_at IS NULL OR expires_at > ${Date.now()}) FOR UPDATE), decremented AS (UPDATE ${table} SET uses = uses - 1 WHERE id IN (SELECT id FROM locked WHERE uses > 1) RETURNING id), consumed AS (DELETE FROM ${table} WHERE id IN (SELECT id FROM locked WHERE uses = 1) RETURNING id) SELECT id FROM decremented UNION ALL SELECT id FROM consumed`,
    )
    return rows.length > 0
  }
  const update = `UPDATE ${table} SET uses = uses - 1 WHERE id = '${key}' AND uses > 0 AND (expires_at IS NULL OR expires_at > ${Date.now()}) RETURNING uses`
  const cleanup = `DELETE FROM ${table} WHERE id = '${key}' AND uses <= 0`
  const batched = await runner.batch([update, cleanup])
  if (batched !== undefined) return (batched[0]?.length ?? 0) > 0
  const rows = await runner.query(update)
  if (!rows.length) return false
  const remaining: unknown = typeof rows[0] === "object" && rows[0] !== null ? Reflect.get(rows[0], "uses") : undefined
  const hasUsesLeft = typeof remaining === "bigint"
    ? remaining > 0n
    : (typeof remaining === "number" || typeof remaining === "string") && Number(remaining) > 0
  if (!hasUsesLeft) await runner.query(cleanup)
  return true
}

/** Deletes the uses of an id, such as one whose value expired. */
export async function deleteSealUses(db: SealUsesDatabase, id: string): Promise<void> {
  const runner = await initialize(db)
  await runner.query(`DELETE FROM ${table} WHERE id = '${checkId(id)}'`)
}
