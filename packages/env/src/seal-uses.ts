import { invariant } from "@vite-hub/internal/invariant"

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
type Query = (query: string) => Promise<unknown[]>
const ready = new WeakMap<SealUsesDatabase, Promise<Query>>()
const sweptAt = new WeakMap<SealUsesDatabase, number>()
const sweeping = new WeakSet<SealUsesDatabase>()

function checkId(id: string): string {
  invariant(/^[\da-f]{32}$/.test(id), "a seal id must be 32 lowercase hex characters")
  return id
}

function queryOf(db: SealUsesDatabase): Query {
  if ("execute" in db) {
    return async (query) => {
      const result: unknown = await db.execute(query)
      if (Array.isArray(result)) return result
      const rows: unknown = Reflect.get(Object(result), "rows")
      return Array.isArray(rows) ? rows : []
    }
  }
  return async query => await db.all(query)
}

function initialize(db: SealUsesDatabase): Promise<Query> {
  let promise = ready.get(db)
  if (!promise) {
    promise = (async () => {
      const query = queryOf(db)
      const define = async (statement: string) => {
        await query(statement).catch(async () => await query(statement))
      }
      await define(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, uses BIGINT NOT NULL, expires_at BIGINT)`)
      await define(`CREATE INDEX IF NOT EXISTS ${table}_expires ON ${table} (expires_at) WHERE expires_at IS NOT NULL`)
      await define(`DROP INDEX IF EXISTS ${table}_expires_at`)
      return query
    })()
    promise.catch(() => ready.delete(db))
    ready.set(db, promise)
  }
  return promise
}

async function sweepExpired(db: SealUsesDatabase, query: Query, now: number): Promise<void> {
  if (sweeping.has(db)) return
  const last = sweptAt.get(db)
  if (last !== undefined && now >= last && now - last < sweepIntervalMs) return
  sweeping.add(db)
  sweptAt.set(db, now)
  try {
    const statement = "execute" in db
      ? `DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE expires_at IS NOT NULL AND expires_at <= ${now} ORDER BY expires_at LIMIT ${sweepBatchSize} FOR UPDATE SKIP LOCKED))`
      : `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE expires_at IS NOT NULL AND expires_at <= ${now} ORDER BY expires_at LIMIT ${sweepBatchSize})`
    const deleted = await query(`${statement} RETURNING 1 AS swept`)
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

/** Keeps `uses` for a new id. The row holds no part of the value. */
export async function createSealUses(db: SealUsesDatabase, id: string, uses: SealUseCount, expiresAt: number | undefined): Promise<void> {
  const query = await initialize(db)
  await sweepExpired(db, query, Date.now())
  await query(`INSERT INTO ${table} (id, uses, expires_at) VALUES ('${checkId(id)}', ${uses}, ${expiresAt === undefined ? "NULL" : Math.ceil(expiresAt)})`)
}

/** Takes one use in one statement, so of two calls on the last use, one gets it. Returns false when no use is left. */
export async function takeSealUse(db: SealUsesDatabase, id: string): Promise<boolean> {
  const query = await initialize(db)
  const key = checkId(id)
  const rows = await query(`UPDATE ${table} SET uses = uses - 1 WHERE id = '${key}' AND uses > 0 AND (expires_at IS NULL OR expires_at > ${Date.now()}) RETURNING uses`)
  if (!rows.length) return false
  const remaining: unknown = typeof rows[0] === "object" && rows[0] !== null ? Reflect.get(rows[0], "uses") : undefined
  const hasUsesLeft = typeof remaining === "bigint"
    ? remaining > 0n
    : (typeof remaining === "number" || typeof remaining === "string") && Number(remaining) > 0
  if (!hasUsesLeft) await query(`DELETE FROM ${table} WHERE id = '${key}' AND uses <= 0`)
  return true
}

/** Deletes the uses of an id, such as one whose value expired. */
export async function deleteSealUses(db: SealUsesDatabase, id: string): Promise<void> {
  const query = await initialize(db)
  await query(`DELETE FROM ${table} WHERE id = '${checkId(id)}'`)
}
