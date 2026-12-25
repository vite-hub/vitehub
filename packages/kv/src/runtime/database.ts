import { logFailure } from "@vite-hub/internal/runtime/request-log"

import type { KVDriverPage, KVItemDetails, KVMetadata, KVPageOptions, ResolvedDatabaseKVStoreConfig } from "../types.ts"
import type { KVRuntimeDriver } from "./driver.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { chunks } from "./batch.ts"
import { requireTtlMilliseconds } from "./ttl.ts"

/** The table that keeps the keys of every `database` store. Each store has its rows under its own `namespace`. */
export const kvTable = "vitehub_kv"

export type KVSqlParam = string | number | null

/**
 * Runs one statement and resolves its rows as objects keyed by column name. `postgresql` SQL uses `$1`, `$2`, ... and
 * `sqlite` SQL uses `?`. `maxParams` is the most values that one statement can bind, for example 100 on D1.
 */
export interface KVSqlClient {
  dialect: "postgresql" | "sqlite"
  maxParams?: number
  query(sql: string, params: KVSqlParam[]): Promise<readonly Record<string, unknown>[]>
}

/** The databases of the app, as `@vite-hub/database/runtime/registry` exports them. */
export type KVDatabases = Record<string, { db: object } | undefined>

interface PostgresJsClient {
  unsafe(sql: string, params: KVSqlParam[]): Promise<readonly Record<string, unknown>[]>
}

interface NodePostgresOrPgliteClient {
  query(sql: string, params: KVSqlParam[]): Promise<{ rows: readonly Record<string, unknown>[] }>
}

interface LibsqlClient {
  execute(statement: { sql: string, args: KVSqlParam[] }): Promise<{ rows: readonly Record<string, unknown>[] }>
}

interface D1Client {
  batch(statements: unknown[]): Promise<unknown>
  prepare(sql: string): { bind(...params: KVSqlParam[]): { all(): Promise<{ results?: Record<string, unknown>[] }> } }
}

const d1MaxParams = 100

const postgresConnectionUrl: unique symbol = Symbol.for("vitehub.database.postgres.connection-url")

type DatabaseAdapter = object & {
  readonly $client?: unknown
  readonly [postgresConnectionUrl]?: unknown
}

function hasMethod(value: unknown, name: string): boolean {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return false
  return typeof Reflect.get(value, name) === "function"
}

function isPostgresJsClient(value: unknown): value is PostgresJsClient {
  return hasMethod(value, "unsafe")
}

function isD1Client(value: unknown): value is D1Client {
  return hasMethod(value, "prepare") && hasMethod(value, "batch")
}

function isLibsqlClient(value: unknown): value is LibsqlClient {
  return hasMethod(value, "execute")
}

function isNodePostgresOrPgliteClient(value: unknown): value is NodePostgresOrPgliteClient {
  return hasMethod(value, "query")
    && (hasMethod(value, "connect") || (hasMethod(value, "exec") && hasMethod(value, "transaction")))
}

type SqlClient =
  | { kind: "postgres.js", client: PostgresJsClient }
  | { kind: "d1", client: D1Client }
  | { kind: "libsql", client: LibsqlClient }
  | { kind: "node-postgres-or-pglite", client: NodePostgresOrPgliteClient }

function sqlClient(value: unknown): SqlClient | undefined {
  if (isPostgresJsClient(value)) return { kind: "postgres.js", client: value }
  if (isD1Client(value)) return { kind: "d1", client: value }
  if (isLibsqlClient(value)) return { kind: "libsql", client: value }
  if (isNodePostgresOrPgliteClient(value)) return { kind: "node-postgres-or-pglite", client: value }
}

async function runStatement(value: unknown, database: string, sql: string, params: KVSqlParam[]): Promise<readonly Record<string, unknown>[]> {
  const target = sqlClient(value)
  switch (target?.kind) {
    case "postgres.js": return await target.client.unsafe(sql, params)
    case "d1": return (await target.client.prepare(sql).bind(...params).all()).results ?? []
    case "libsql": return (await target.client.execute({ sql, args: params })).rows
    case "node-postgres-or-pglite": return (await target.client.query(sql, params)).rows
    case undefined: throw kvErrorDiagnostics.KV_DATABASE_UNAVAILABLE({ database, problem: "unsupported" })
  }
}

/**
 * A SQL client over the Drizzle database of the app: postgres.js, node-postgres, PGlite, libSQL, or a D1 binding. The
 * Database adapters can expose these properties only on read. Read `$client` on each query because a Postgres Database
 * on Cloudflare has a client per request.
 */
export function kvSqlClientFromDatabase(db: DatabaseAdapter, database: string): KVSqlClient {
  const client = () => db.$client
  const kind = sqlClient(client())?.kind
  if (!kind) throw kvErrorDiagnostics.KV_DATABASE_UNAVAILABLE({ database, problem: "unsupported" })
  const isPostgresDatabase = typeof db[postgresConnectionUrl] === "function"
  const postgresql = isPostgresDatabase || kind === "postgres.js" || kind === "node-postgres-or-pglite"
  return {
    dialect: postgresql ? "postgresql" : "sqlite",
    ...(kind === "d1" ? { maxParams: d1MaxParams } : {}),
    query: (sql, params) => runStatement(client(), database, sql, params),
  }
}

const sweepIntervalMs = 60_000
const sweepBatchSize = 1000
const batchRows = 200

function decodeMetadata(text: string): KVMetadata | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
  }
  catch {
    return undefined
  }
}

function decodeCursor(cursor: string | undefined): string | undefined {
  if (!cursor) return undefined
  try {
    const value: unknown = JSON.parse(decodeURIComponent(cursor))
    const after: unknown = typeof value === "object" && value !== null && "after" in value ? value.after : undefined
    if (typeof after === "string") return after
  }
  catch {
    // Malformed cursor payloads fall through to the invalid cursor error below.
  }
  throw kvErrorDiagnostics.KV_INVALID_CURSOR({ problem: "invalid" })
}

function prefixEnd(prefix: string): string | undefined {
  const points = Array.from(prefix)
  while (points.at(-1) === "\u{10FFFF}") points.pop()
  const last = points.pop()?.codePointAt(0)
  if (last === undefined) return undefined
  return points.join("") + String.fromCodePoint(last === 0xD7FF ? 0xE000 : last + 1)
}

/**
 * KV in a table of the app's Database. Each atomic operation is one statement, so two servers that write one key at
 * the same time get one winner. Expiry uses the clock of the Database. Works on Postgres (postgres.js, node-postgres,
 * and PGlite) and on SQLite 3.35 or later, such as libSQL.
 */
export default function createDatabaseKVDriver(options: ResolvedDatabaseKVStoreConfig, connect: () => Promise<KVSqlClient>): KVRuntimeDriver {
  const table = kvTable
  const namespace = options.namespace
  let pending: Promise<KVSqlClient> | undefined
  let sweptAt = 0
  let sweeping = false
  let sweepFailing = false
  let utf8: boolean | undefined
  let keyOrder = `"key"`

  /**
   * Prefix ranges compare bytes, so Postgres needs an index in that order. It only makes lists faster, so an app role
   * that does not own the table keeps working without it. The lock makes two servers that start together build it once.
   */
  async function preparePostgres(client: KVSqlClient): Promise<void> {
    const name = `${table}_key_bytes`
    const [state] = await client.query(`select to_regclass('${name}') as found, pg_encoding_to_char(d.encoding) as encoding, to_jsonb(d)->>'datlocprovider' as provider, d.datcollate as collation from pg_database d where d.datname = current_database()`, [])
    utf8 = state?.encoding === "UTF8"
    if (!utf8) return
    const provider = state?.provider ?? "c"
    if (provider === "b" || (provider === "c" && /^(?:C|POSIX|C\.UTF-?8)$/i.test(String(state?.collation)))) keyOrder = `"key" collate "C"`
    if (state?.found) return
    await client.query(`do $$ begin perform pg_advisory_xact_lock(hashtext('${table}')); create index if not exists ${name} on ${table} (namespace, "key" collate "C"); exception when insufficient_privilege or read_only_sql_transaction then null; end $$`, [])
  }

  async function ready(): Promise<KVSqlClient> {
    pending ??= (async () => {
      const client = await connect()
      const columns = `(namespace text not null, "key" text not null, value text not null, expires_at bigint, metadata text, primary key (namespace, "key"))`
      const index = `create index if not exists ${table}_expires_at on ${table} (expires_at)`
      const migrated = await client.query(`select metadata from ${table} limit 0`, []).then(() => true, () => false)
      if (!migrated && client.dialect === "postgresql") {
        await client.query(`do $$ begin perform pg_advisory_xact_lock(hashtext('${table}')); create table if not exists ${table} ${columns}; alter table ${table} add column if not exists metadata text; ${index}; end $$`, [])
      }
      else if (!migrated) {
        await client.query(`create table if not exists ${table} ${columns}`, [])
        await client.query(`select metadata from ${table} limit 0`, []).catch(async () => {
          await client.query(`alter table ${table} add column metadata text`, []).catch(() => client.query(`select metadata from ${table} limit 0`, []))
        })
        await client.query(index, [])
      }
      if (client.dialect === "postgresql") await preparePostgres(client)
      return client
    })()
    pending.catch(() => {
      pending = undefined
    })
    return pending
  }

  async function query(sql: string, params: KVSqlParam[]): Promise<readonly Record<string, unknown>[]> {
    const client = await ready()
    const now = client.dialect === "postgresql"
      ? "(extract(epoch from statement_timestamp()) * 1000)::bigint"
      : "cast((julianday('now') - 2440587.5) * 86400000 as integer)"
    let index = 0
    const text = sql.replaceAll("{now}", now)
    return client.query(client.dialect === "postgresql" ? text.replace(/\?/g, () => `$${++index}`) : text, params)
  }

  async function queryText(sql: string, params: KVSqlParam[], columns: readonly ("key" | "value")[]) {
    const { dialect } = await ready()
    const prefix = "!"
    const projection = columns.map(column => dialect === "postgresql" ? `'${prefix}' || ${table}."${column}" as "${column}"` : `"${column}"`).join(", ")
    const rows = await query(sql.replace("{text}", projection), params)
    if (dialect !== "postgresql") return rows
    return rows.map((row) => {
      const decoded = { ...row }
      for (const column of columns) decoded[column] = String(row[column]).slice(prefix.length)
      return decoded
    })
  }

  const live = `(expires_at is null or expires_at > {now})`

  async function sweep(): Promise<void> {
    if (sweeping || Date.now() - sweptAt < sweepIntervalMs) return
    sweeping = true
    sweptAt = Date.now()
    try {
      const { dialect } = await ready()
      const lock = dialect === "postgresql" ? " for update skip locked" : ""
      const rows = await query(`delete from ${table} where (namespace, "key") in (
        select namespace, "key" from ${table} where namespace = ? and expires_at <= {now} limit ${sweepBatchSize}${lock}
      ) returning 1`, [namespace])
      sweepFailing = false
      if (rows.length === sweepBatchSize) sweptAt = 0
    }
    catch (error) {
      if (!sweepFailing) {
        logFailure({ field: "kv", fields: { op: "expiry-sweep", driver: "database", namespace }, message: "KV could not delete expired rows", error }, () => {
          console.warn(`[vitehub] KV could not delete expired rows from ${table}. It tries again every minute.`, error)
        })
      }
      sweepFailing = true
    }
    finally {
      sweeping = false
    }
  }

  async function prefixFilter(prefix: string | undefined, after?: string): Promise<[string, KVSqlParam[]]> {
    const client = await ready()
    const postgresql = client.dialect === "postgresql"
    if (!prefix) return ["", []]
    utf8 ??= (await client.query("select length(cast('a' as blob)) as bytes", []))[0]?.bytes === 1
    if (!utf8) return [` and substr("key", 1, ?) = ?`, [[...prefix].length, prefix]]
    const column = postgresql ? `"key" collate "C"` : `"key"`
    const end = prefixEnd(prefix)
    const upper: [string, KVSqlParam[]] = end === undefined ? ["", []] : [` and ${column} < ?`, [end]]
    if (!postgresql && after?.startsWith(prefix)) return upper
    return [` and ${column} >= ?${upper[0]}`, [prefix, ...upper[1]]]
  }

  async function keys(prefix: string | undefined): Promise<string[]> {
    const [filter, params] = await prefixFilter(prefix)
    const rows = await queryText(`select {text} from ${table} where namespace = ? and ${live}${filter} order by ${table}.${keyOrder}`, [namespace, ...params], ["key"])
    return rows.map(row => String(row.key))
  }

  async function upsert(items: readonly { key: string, value: string }[], setOptions: { ttl?: unknown, metadata?: unknown } | undefined): Promise<void> {
    void sweep()
    const ttl = setOptions?.ttl
    const ms = ttl === undefined || ttl === null || ttl === 0 ? undefined : requireTtlMilliseconds(ttl)
    const metadata = setOptions?.metadata === undefined ? null : JSON.stringify(setOptions.metadata)
    const row = `(?, ?, ?, ${ms === undefined ? "null" : "{now} + cast(? as bigint)"}, ?)`
    const { maxParams } = await ready()
    const perRow = ms === undefined ? 4 : 5
    for (const batch of chunks(items, maxParams === undefined ? batchRows : Math.floor(maxParams / perRow))) {
      await query(
        `insert into ${table} (namespace, "key", value, expires_at, metadata) values ${batch.map(() => row).join(", ")}
         on conflict (namespace, "key") do update set value = excluded.value, expires_at = excluded.expires_at, metadata = excluded.metadata`,
        batch.flatMap(item => ms === undefined ? [namespace, item.key, item.value, metadata] : [namespace, item.key, item.value, ms, metadata]),
      )
    }
  }

  const driver: KVRuntimeDriver = {
    name: "vitehub-kv-database",
    options,
    async hasItem(key) {
      return (await query(`select 1 as found from ${table} where namespace = ? and "key" = ? and ${live}`, [namespace, key])).length > 0
    },
    async getItem(key) {
      const [row] = await queryText(`select {text} from ${table} where namespace = ? and "key" = ? and ${live}`, [namespace, key], ["value"])
      return row ? String(row.value) : null
    },
    async getItems(items) {
      const values = new Map<string, string>()
      const { maxParams } = await ready()
      for (const batch of chunks([...new Set(items.map(item => item.key))], maxParams === undefined ? batchRows : maxParams - 1)) {
        const rows = await queryText(
          `select {text} from ${table} where namespace = ? and "key" in (${batch.map(() => "?").join(", ")}) and ${live}`,
          [namespace, ...batch],
          ["key", "value"],
        )
        for (const row of rows) values.set(String(row.key), String(row.value))
      }
      return items.map(item => ({ key: item.key, value: values.get(item.key) ?? null }))
    },
    setItem: (key, value, setOptions?: { ttl?: unknown, metadata?: unknown }) => upsert([{ key, value }], setOptions),
    setItems: (items, setOptions?: { ttl?: unknown, metadata?: unknown }) => upsert(items, setOptions),
    async expiryItem(key) {
      const [row] = await query(`select expires_at from ${table} where namespace = ? and "key" = ? and ${live}`, [namespace, key])
      if (!row) return undefined
      return row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at)
    },
    async removeItem(key) {
      await query(`delete from ${table} where namespace = ? and "key" = ?`, [namespace, key])
    },
    getKeys: base => keys(base),
    async clear(base) {
      const [filter, params] = await prefixFilter(base)
      await query(`delete from ${table} where namespace = ?${filter}`, [namespace, ...params])
    },
    async listKeys({ cursor, limit, prefix }: KVPageOptions): Promise<KVDriverPage> {
      const after = decodeCursor(cursor)
      const [filter, params] = await prefixFilter(prefix, after)
      const rows = await queryText(
        `select {text}, expires_at, metadata from ${table} where namespace = ? and ${live}${filter}${after === undefined ? "" : ` and ${keyOrder} > ?`} order by ${table}.${keyOrder} limit ?`,
        [namespace, ...params, ...after === undefined ? [] : [after], limit + 1],
        ["key"],
      )
      const pageRows = rows.slice(0, limit)
      const page = pageRows.map(row => String(row.key))
      const details = new Map<string, KVItemDetails>()
      for (const row of pageRows) {
        const detail: KVItemDetails = {}
        if (row.expires_at !== null && row.expires_at !== undefined) detail.expiresAt = Number(row.expires_at)
        const metadata = typeof row.metadata === "string" ? decodeMetadata(row.metadata) : undefined
        if (metadata) detail.metadata = metadata
        if (detail.expiresAt !== undefined || detail.metadata !== undefined) details.set(String(row.key), detail)
      }
      const found = details.size === 0 ? { keys: page } : { keys: page, details }
      if (rows.length <= limit) return found
      return { ...found, cursor: encodeURIComponent(JSON.stringify({ after: page.at(-1) })) }
    },
    async setIfAbsentItem(key, value, ttl) {
      void sweep()
      const ms = ttl === undefined ? undefined : requireTtlMilliseconds(ttl)
      const rows = await query(
        `insert into ${table} (namespace, "key", value, expires_at) values (?, ?, ?, ${ms === undefined ? "null" : "{now} + cast(? as bigint)"})
         on conflict (namespace, "key") do update set value = excluded.value, expires_at = excluded.expires_at, metadata = null
         where ${table}.expires_at is not null and ${table}.expires_at <= {now}
         returning "key"`,
        ms === undefined ? [namespace, key, value] : [namespace, key, value, ms],
      )
      return rows.length > 0
    },
    async getAndDeleteItem(key) {
      const [row] = await queryText(`delete from ${table} where namespace = ? and "key" = ? returning {text}, ${live} as live`, [namespace, key], ["value"])
      if (!row || !(row.live === true || Number(row.live) === 1)) return null
      return String(row.value)
    },
    async incrementItem(key, ttl, by = 1) {
      const ms = ttl === undefined ? undefined : requireTtlMilliseconds(ttl)
      void sweep()
      const { dialect } = await ready()
      const value = `${table}.value`
      const integer = dialect === "postgresql"
        ? `${value} ~ '^(0|-{0,1}[1-9][0-9]{0,15})$'`
        : `(length(${value}) <= 17 and (${value} = '0' or (${value} glob '[1-9]*' and ${value} not glob '*[^0-9]*') or (${value} glob '-[1-9]*' and substr(${value}, 2) not glob '*[^0-9]*')))`
      const counter = `(case when ${integer} then cast(${value} as bigint) end)`
      const expired = `${table}.expires_at is not null and ${table}.expires_at <= {now}`
      const step = String(by)
      const rows = await query(
        `insert into ${table} (namespace, "key", value, expires_at) values (?, ?, ?, ${ms === undefined ? "null" : "{now} + cast(? as bigint)"})
         on conflict (namespace, "key") do update set
           value = case when ${expired} then cast(? as text) else cast(${counter} + cast(? as bigint) as text) end,
           expires_at = case when ${expired} then excluded.expires_at else ${table}.expires_at end,
           metadata = case when ${expired} then null else ${table}.metadata end
         where (${expired}) or ${counter} + cast(? as bigint) between -9007199254740991 and 9007199254740991
         returning value`,
        [namespace, key, step, ...ms === undefined ? [] : [ms], step, step, step],
      )
      if (rows.length === 0) throw kvErrorDiagnostics.KV_INVALID_COUNTER()
      const counterValue = Number(rows[0]!.value)
      if (!Number.isSafeInteger(counterValue)) throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "The counter exceeds the JavaScript safe integer range." })
      return counterValue
    },
    async deleteIfEqualsItem(key, expected) {
      const rows = await query(`delete from ${table} where namespace = ? and "key" = ? and value = ? and ${live} returning "key"`, [namespace, key, expected])
      return rows.length > 0
    },
    async dispose() {
      pending = undefined
    },
  }
  return driver
}
