import { invariant } from "@vite-hub/internal/invariant"
import { isRecord } from "@vite-hub/internal/object"
import { leaseTable } from "@vite-hub/runtime"
import { sql } from "drizzle-orm"

import { daemonErrors } from "./errors.ts"

import type { LeaseRecord } from "@vite-hub/runtime"
import type { SQL } from "drizzle-orm"
import type { DaemonRecord, DaemonRecordPatch, DaemonStore } from "./store.ts"

/** A Drizzle database: Postgres runs every statement with `execute()`, SQLite with `all()`. */
export type DaemonDatabase =
  | { execute(query: SQL): PromiseLike<unknown> }
  | { all(query: SQL): PromiseLike<unknown>, execute?: undefined }

/** The table of Daemon records. The store creates it when it is missing. */
export const daemonTable = "vitehub_daemons"

const columns = `(name text primary key, state text, holder text, status text not null, started_at bigint, heartbeat_at bigint,
  restarts integer not null, last_error text, last_error_at bigint, restart_requested_at bigint)`

const metadataColumns = "holder, status, started_at, heartbeat_at, restarts, last_error, last_error_at, restart_requested_at"

async function rows(db: DaemonDatabase, statement: SQL): Promise<Record<string, unknown>[]> {
  const result = db.execute ? await db.execute(statement) : await db.all(statement)
  const records = isRecord(result) ? result.rows : result
  if (!Array.isArray(records) || !records.every(isRecord)) {
    throw daemonErrors.DAEMON_DATABASE_RESULT_INVALID()
  }
  return records
}

const number = (value: unknown) => value === null || value === undefined ? undefined : Number(value)
const text = (value: unknown) => typeof value === "string" ? value : undefined

function toMetadata(row: Record<string, unknown>): Omit<DaemonRecord, "state"> {
  const message = text(row.last_error)
  const at = number(row.last_error_at)
  return {
    holder: text(row.holder),
    status: row.status === "running" || row.status === "restarting" ? row.status : "stopped",
    startedAt: number(row.started_at),
    heartbeatAt: number(row.heartbeat_at),
    restarts: number(row.restarts) ?? 0,
    lastError: message !== undefined && at !== undefined ? { message, at } : undefined,
    restartRequestedAt: number(row.restart_requested_at),
  }
}

function toRecord(row: Record<string, unknown>): DaemonRecord {
  return { state: text(row.state), ...toMetadata(row) }
}

function toColumns(patch: DaemonRecordPatch): Map<string, string | number | null> {
  const values = new Map<string, string | number | null>()
  const set = (column: string, value: string | number | null | undefined) => {
    if (value !== undefined) values.set(column, value)
  }
  set("state", patch.state)
  set("holder", patch.holder)
  set("status", patch.status)
  set("started_at", patch.startedAt)
  set("heartbeat_at", patch.heartbeatAt)
  set("restarts", patch.restarts)
  set("restart_requested_at", patch.restartRequestedAt)
  if (patch.lastError !== undefined) {
    values.set("last_error", patch.lastError?.message ?? null)
    values.set("last_error_at", patch.lastError?.at ?? null)
  }
  return values
}

const numericColumns = new Set(["started_at", "heartbeat_at", "restarts", "last_error_at", "restart_requested_at"])

export interface DatabaseDaemonStoreOptions {
  /**
   * Throws unless `tx` is an open transaction of `db`. With it, `state.set(value, { transaction: tx })` writes in `tx`.
   * The generated plugin passes `joinTransaction` of `@vite-hub/database`.
   */
  joinTransaction?: (db: DaemonDatabase, tx: unknown) => void
}

function isDaemonDatabase(value: unknown): value is DaemonDatabase {
  return isRecord(value) && (typeof value.execute === "function" || typeof value.all === "function")
}

/**
 * Daemon records in the `vitehub_daemons` table of a Drizzle database, on Postgres and SQLite. Each write is one
 * upsert of the changed columns, so a restart request from another server does not overwrite the holder's heartbeat.
 */
export function createDatabaseDaemonStore(database: () => DaemonDatabase, options: DatabaseDaemonStoreOptions = {}): DaemonStore {
  let ready: Promise<void> | undefined
  function open(): Promise<DaemonDatabase> {
    const db = database()
    if (!ready) {
      ready = rows(db, sql.raw(db.execute
        ? `do $$ begin perform pg_advisory_xact_lock(hashtext('${daemonTable}')); create table if not exists ${daemonTable} ${columns}; end $$`
        : `create table if not exists ${daemonTable} ${columns}`)).then(() => undefined)
      ready.catch(() => {
        ready = undefined
      })
    }
    return ready.then(() => db)
  }
  async function upsert(name: string, patch: DaemonRecordPatch, lease?: LeaseRecord, tx?: DaemonDatabase, returning = "name"): Promise<Record<string, unknown>[]> {
    const changed = toColumns(patch)
    if (!changed.size) return [{}]
    const db = tx ?? await open()
    const inserted = new Map<string, string | number | null>([["status", "stopped"], ["restarts", 0], ...changed])
    const names = sql.raw(["name", ...inserted.keys()].join(", "))
    const values = sql.join([sql`cast(${name} as text)`, ...Array.from(inserted, ([column, value]) => {
      const type = numericColumns.has(column) ? column === "restarts" ? "integer" : "bigint" : "text"
      return sql`cast(${value} as ${sql.raw(type)})`
    })], sql`, `)
    const updates = sql.raw([...changed.keys()].map(column => `${column} = excluded.${column}`).join(", "))
    const held = lease && sql`select expires_at from ${sql.raw(leaseTable)} where "key" = ${lease.key} and id = ${lease.id}`
    const source = !held ? sql`values (${values})` : db.execute
      ? sql`select ${values} from held where expires_at > (extract(epoch from clock_timestamp()) * 1000)::bigint`
      : sql`select ${values} where exists (${held} and expires_at > cast((julianday('now') - 2440587.5) * 86400000 as integer))`
    const lock = held && db.execute ? sql`with held as materialized (${held} for update)` : sql.empty()
    return await rows(db, sql`${lock} insert into ${sql.raw(daemonTable)} (${names}) ${source} on conflict (name) do update set ${updates} returning ${sql.raw(returning)}`)
  }
  async function read(name: string): Promise<DaemonRecord | undefined> {
    const [row] = await rows(await open(), sql`select * from ${sql.raw(daemonTable)} where name = ${name}`)
    return row ? toRecord(row) : undefined
  }
  async function readMetadata(name: string): Promise<Omit<DaemonRecord, "state"> | undefined> {
    const [row] = await rows(await open(), sql`select ${sql.raw(metadataColumns)} from ${sql.raw(daemonTable)} where name = ${name}`)
    return row ? toMetadata(row) : undefined
  }
  async function heartbeat(name: string, heartbeatAt: number, lease: LeaseRecord): Promise<{ written: boolean, restartRequestedAt?: number }> {
    const [row] = await upsert(name, { heartbeatAt }, lease, undefined, "restart_requested_at")
    if (!row) return { written: false }
    return { written: true, restartRequestedAt: number(row.restart_requested_at) }
  }
  const { joinTransaction } = options
  return {
    read,
    readMetadata,
    async write(name, patch) {
      await upsert(name, patch)
    },
    writeHeld: async (name, patch, lease) => (await upsert(name, patch, lease)).length !== 0,
    heartbeat,
    ...joinTransaction && {
      inTransaction(tx) {
        joinTransaction(database(), tx)
        invariant(isDaemonDatabase(tx), "a transaction of a Drizzle database runs SQL with execute() or all()")
        return {
          read,
          readMetadata,
          async write(name, patch) {
            await upsert(name, patch, undefined, tx)
          },
          writeHeld: async (name, patch, lease) => (await upsert(name, patch, lease, tx)).length !== 0,
        }
      },
    },
  }
}
