import type { ConsoleDatabaseEntry, ConsoleDatabaseInspection } from "../../console/internal.ts"
import { asc, count, desc, entityKindsOf, getTableColumns, is, or, sql } from "drizzle-orm"
import { DrizzleD1Database } from "drizzle-orm/d1"
import { getTableConfig as getSQLiteTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core"

import { consoleHttpError } from "../../console/runtime/server/http-error.ts"
import { getConsoleDatabase } from "../../console/runtime/server/database.ts"

import type { Column, SQL, SQLWrapper } from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"
import { viteHubErrorDiagnostics } from "../../error-diagnostics.ts"

type PgCoreModule = typeof import("drizzle-orm/pg-core")

let pgCorePromise: Promise<PgCoreModule> | undefined

function loadPgCore(): Promise<PgCoreModule> {
  return pgCorePromise ??= import("drizzle-orm/pg-core")
}

function isPgTable(value: unknown): value is PgTable {
  return entityKindsOf(value)?.has("PgTable") === true
}

const defaultLimit = 50
const maximumLimit = 100
const maximumSearchLength = 512
const maximumCellLength = 32 * 1_024
const maximumBlobBytes = 8 * 1_024

interface ConsoleDatabaseCell {
  kind: "bigint" | "boolean" | "bytes" | "date" | "json" | "null" | "number" | "text"
  truncated?: true
  value: string
}

interface ConsoleDatabaseColumn {
  foreignKey?: { column: string; table: string }
  key: string
  name: string
  nullable: boolean
  primary: boolean
  type: string
  unique: boolean
}

interface ConsoleDatabaseTable {
  columns: ConsoleDatabaseColumn[]
  name: string
}

interface ConsoleDatabaseRelationship {
  from: { column: string; table: string }
  to: { column: string; table: string }
}

interface ConsoleDatabaseQuery {
  database?: string
  direction?: "asc" | "desc"
  limit?: number
  offset?: number
  search?: string
  sort?: string
  table?: string
}

export interface ConsoleDatabaseResponse {
  database: string
  databases: string[]
  direction: "asc" | "desc"
  limit: number
  offset: number
  relationships: ConsoleDatabaseRelationship[]
  rows: Array<Record<string, ConsoleDatabaseCell>>
  search: string
  sort?: string
  table?: string
  tables: ConsoleDatabaseTable[]
  total: number
}

interface DatabaseTableEntry {
  columns: Array<[string, Column]>
  config: DatabaseTableConfig
  name: string
  primaryColumns: Column[]
  table: PgTable | SQLiteTable
}

interface DatabaseTableConfig {
  columns: readonly Column[]
  foreignKeys: ReadonlyArray<{ reference(): { columns: readonly Column[], foreignColumns: readonly Column[], foreignTable: PgTable | SQLiteTable } }>
  indexes: ReadonlyArray<{ config: { columns: readonly object[], unique: boolean, where?: SQL | undefined } }>
  name: string
  schema?: string | undefined
  primaryKeys: ReadonlyArray<{ columns: readonly Column[] }>
  uniqueConstraints: ReadonlyArray<{ columns: readonly Column[] }>
}

function tableConfig(table: PgTable | SQLiteTable, pgCore?: PgCoreModule): DatabaseTableConfig {
  return isPgTable(table) ? pgCore!.getTableConfig(table) : getSQLiteTableConfig(table)
}

type SQLiteDatabase = Extract<ConsoleDatabaseEntry["db"], { run: unknown }>
type PostgresDatabase = Extract<ConsoleDatabaseEntry, { db: { execute: unknown } }>["db"]

async function postgresTieBreakers(db: PostgresDatabase, table: PgTable, config: DatabaseTableConfig, primary: Column[]) {
  const qualifiedName = [config.schema, config.name].filter(name => name !== undefined)
    .map(name => `"${name.replaceAll('"', '""')}"`).join(".")
  const [relation] = await db.select({
    localKeys: sql<boolean>`relation.relkind <> 'r' or not exists (
      select 1 from pg_catalog.pg_inherits where inhparent = relation.oid
    )`,
    physicalKey: sql<boolean>`relation.relkind in ('r', 'p', 'm')
      and has_column_privilege(relation.oid, 'tableoid', 'SELECT')
      and has_column_privilege(relation.oid, 'ctid', 'SELECT')`,
  }).from(sql`pg_catalog.pg_class as relation where relation.oid = to_regclass(${qualifiedName})`)

  if (!relation || (relation.localKeys && primary.length)) return primary
  if (relation.physicalKey) return [...primary, sql`tableoid`, sql`ctid`]
  if (!relation.localKeys) return primary

  const [key] = await db.select({ columns: sql<string[]>`array_agg(attribute.attname::text order by key_column.position)` })
    .from(sql`pg_catalog.pg_index as key_index
      cross join lateral unnest(key_index.indkey) with ordinality as key_column(number, position)
      left join pg_catalog.pg_attribute as attribute
        on attribute.attrelid = key_index.indrelid and attribute.attnum = key_column.number
      where key_index.indrelid = to_regclass(${qualifiedName})
        and key_index.indisunique and key_index.indisvalid and key_index.indpred is null
        and key_column.position <= key_index.indnkeyatts
      group by key_index.indexrelid
      having bool_and(coalesce(attribute.attnotnull and has_column_privilege(attribute.attrelid, attribute.attnum, 'SELECT'), false))
      order by key_index.indexrelid limit 1`)
  return key?.columns.map(name => config.columns.find(column => column.name === name) ?? sql`${table}.${sql.identifier(name)}`) ?? primary
}

async function sqliteTieBreakers(db: SQLiteDatabase, config: DatabaseTableConfig, primary: Column[]) {
  if (primary.length === 1 && primary[0]!.getSQLType().toLowerCase() === "integer") return primary
  const tables = await db.all<{ schema: string, type: string, wr: number }>(sql`pragma table_list(${sql.identifier(config.name)})`)
  const table = tables.find(candidate => candidate.schema === "temp")
    ?? tables.find(candidate => candidate.schema === "main")
    ?? tables[0]
  if (!table || table.type !== "table" || table.wr) return primary

  const columns = await db.all<{ name: string }>(sql`pragma ${sql.identifier(table.schema)}.table_xinfo(${sql.identifier(config.name)})`)
  const names = new Set(columns.map(column => column.name.toLowerCase()))
  const rowid = ["rowid", "_rowid_", "oid"].find(name => !names.has(name))
  return rowid ? [...primary, sql.identifier(rowid)] : primary
}

function indexColumnName(column: object | undefined): string | undefined {
  return column && "name" in column && typeof column.name === "string" ? column.name : undefined
}

function requestError(statusCode: number, statusMessage: string): Error {
  return consoleHttpError(statusCode, viteHubErrorDiagnostics.VITE_HUB_R0050({ message: statusMessage }))
}

const postgresUndefinedTable = "42P01"
const sqliteMissingTable = /^(?:(?:SQLITE_ERROR|D1_ERROR)\s*:\s*)?no such table:/iu
const d1HttpErrorPrefix = /^Cloudflare D1 (?:request|query \d+) failed with HTTP \d+: /u

function isMissingTableError(error: unknown, postgres: boolean): boolean {
  const seen = new Set<unknown>()
  for (let current = error; current instanceof Error && !seen.has(current); current = current.cause) {
    seen.add(current)
    const code = Reflect.get(current, "code")
    if (postgres) {
      if (code === postgresUndefinedTable) return true
    }
    else {
      const reason = code === "DATABASE_D1_REQUEST_FAILED"
        ? current.message.replace(d1HttpErrorPrefix, "")
        : current.message
      if (sqliteMissingTable.test(reason)) return true
    }
  }
  return false
}

function integerParameter(value: number | undefined, name: string, fallback: number, maximum: number): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw requestError(400, `${name} must be an integer from 0 to ${maximum}.`)
  }
  return value
}

function truncate(value: string): Pick<ConsoleDatabaseCell, "truncated" | "value"> {
  return value.length > maximumCellLength
    ? { truncated: true, value: value.slice(0, maximumCellLength) }
    : { value }
}

function isDateValue(value: unknown): value is Date {
  if (value instanceof Date) return true
  try {
    Date.prototype.getTime.call(value)
    return true
  }
  catch {
    return false
  }
}

function isUint8ArrayValue(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && typedArrayTag !== undefined && typedArrayTag.call(value) === "Uint8Array"
}

const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get

function cell(value: unknown): ConsoleDatabaseCell {
  if (value === null || typeof value === "undefined") return { kind: "null", value: "NULL" }
  if (typeof value === "string") return { kind: "text", ...truncate(value) }
  if (typeof value === "number") return { kind: "number", value: String(value) }
  if (typeof value === "boolean") return { kind: "boolean", value: value ? "true" : "false" }
  if (typeof value === "bigint") return { kind: "bigint", value: String(value) }
  if (isDateValue(value)) {
    return Number.isNaN(Date.prototype.getTime.call(value))
      ? { kind: "text", value: "Invalid Date" }
      : { kind: "date", value: Date.prototype.toISOString.call(value) }
  }
  if (isUint8ArrayValue(value)) {
    const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")!.get!.call(value) as number
    const bytes = Uint8Array.prototype.subarray.call(value, 0, maximumBlobBytes)
    return {
      kind: "bytes",
      ...(byteLength > maximumBlobBytes ? { truncated: true as const } : {}),
      value: Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(""),
    }
  }
  try {
    const rendered = JSON.stringify(value)
    return typeof rendered === "string"
      ? { kind: "json", ...truncate(rendered) }
      : { kind: "text", ...truncate(String(value)) }
  }
  catch {
    return { kind: "text", ...truncate(String(value)) }
  }
}

function databaseTables(schema: Record<string, unknown>, pgCore?: PgCoreModule): DatabaseTableEntry[] {
  return Object.values(schema)
    .filter((value): value is PgTable | SQLiteTable => is(value, SQLiteTable) || isPgTable(value))
    .map((table) => {
      // SAFETY: Drizzle's table column map contains Column values, while Object.entries only erases that value type.
      const columns = Object.entries(getTableColumns(table)) as Array<[string, Column]>
      const config = tableConfig(table, pgCore)
      const identifier = (name: string) => /[."]/.test(name) ? `"${name.replaceAll('"', '""')}"` : name
      const name = isPgTable(table)
        ? [config.schema, config.name].filter((part): part is string => part !== undefined).map(identifier).join(".")
        : config.name
      const primaryColumns = [...new Set([...config.columns.filter(column => column.primary), ...config.primaryKeys.flatMap(key => key.columns)])]
      return { columns, config, name, primaryColumns, table }
    })
    .sort((left, right) => left.name.localeCompare(right.name))
}

function tableMetadata(entries: readonly DatabaseTableEntry[]): {
  relationships: ConsoleDatabaseRelationship[]
  tables: ConsoleDatabaseTable[]
} {
  const tableNames = new Map(entries.map(entry => [entry.table, entry.name]))
  const relationships: ConsoleDatabaseRelationship[] = []
  const tables = entries.map((entry) => {
    const config = entry.config
    const columnKeys = new Map(entry.columns.map(([key, column]) => [column, key]))
    const primary = new Set([
      ...config.columns.filter(column => column.primary),
      ...config.primaryKeys.flatMap(key => key.columns),
    ])
    const unique = new Set([
      ...config.columns.filter(column => column.isUnique),
      ...config.uniqueConstraints.filter(constraint => constraint.columns.length === 1).flatMap(constraint => constraint.columns),
      ...config.indexes
        .filter(index => index.config.unique && !index.config.where && index.config.columns.length === 1)
        .flatMap(index => config.columns.filter(column => column.name === indexColumnName(index.config.columns[0]))),
    ])
    const foreignKeys = new Map<Column, { column: string; table: string }>()
    for (const foreignKey of config.foreignKeys) {
      const reference = foreignKey.reference()
      const foreignTable = tableNames.get(reference.foreignTable)
      if (!foreignTable) continue
      for (const [index, column] of reference.columns.entries()) {
        const foreignColumn = reference.foreignColumns[index]
        if (!foreignColumn) continue
        const target = { column: foreignColumn.name, table: foreignTable }
        foreignKeys.set(column, target)
        relationships.push({
          from: { column: column.name, table: entry.name },
          to: target,
        })
      }
    }
    return {
      columns: config.columns.flatMap((column): ConsoleDatabaseColumn[] => {
        const key = columnKeys.get(column)
        return key
          ? [{
              ...(foreignKeys.has(column) ? { foreignKey: foreignKeys.get(column) } : {}),
              key,
              name: column.name,
              nullable: !column.notNull,
              primary: primary.has(column),
              type: column.getSQLType(),
              unique: unique.has(column),
            }]
          : []
      }),
      name: entry.name,
    }
  })
  return { relationships, tables }
}

interface CachedConsoleDatabaseSchema {
  entries: DatabaseTableEntry[]
  metadata: { tables: ConsoleDatabaseTable[]; relationships: ConsoleDatabaseRelationship[] }
  pgCore?: PgCoreModule
}

const schemaCache = new WeakMap<Record<string, unknown>, CachedConsoleDatabaseSchema>()
const tieBreakersCache = new WeakMap<object, WeakMap<object, ReadonlyArray<Column | SQLWrapper>>>()

/** Reads only schema metadata. It never queries table rows. */
export async function consoleDatabaseSchema(requested: string | null): Promise<{
  database: ConsoleDatabaseInspection["databases"][string]
  requestedDatabase: string
  inspection: ConsoleDatabaseInspection
  entries: DatabaseTableEntry[]
  metadata: { tables: ConsoleDatabaseTable[]; relationships: ConsoleDatabaseRelationship[] }
  pgCore?: PgCoreModule
}> {
  const inspection = getConsoleDatabase()
  if (!inspection.names.length) throw requestError(404, "No Database Definitions are configured.")

  const requestedDatabase = requested || inspection.names[0]!
  if (!inspection.names.includes(requestedDatabase)) throw requestError(404, "Database not found.")
  const database = inspection.databases[requestedDatabase]
  if (!database) throw requestError(404, "Database not found.")

  let cached = schemaCache.get(database.schema)
  if (!cached) {
    const pgCore = Object.values(database.schema).some(isPgTable) ? await loadPgCore() : undefined
    const entries = databaseTables(database.schema, pgCore)
    const metadata = tableMetadata(entries)
    cached = { entries, metadata, pgCore }
    schemaCache.set(database.schema, cached)
  }
  return { database, requestedDatabase, inspection, ...cached }
}

/** One page of rows of a database table, with the tables of the database, for the `databases.*` operations. */
export async function browseConsoleDatabase(query: ConsoleDatabaseQuery): Promise<ConsoleDatabaseResponse> {
  const { database, requestedDatabase, inspection, entries, metadata, pgCore } = await consoleDatabaseSchema(query.database ?? null)
  const requestedTable = query.table || undefined
  const entry = requestedTable ? entries.find(candidate => candidate.name === requestedTable) : undefined

  const limit = integerParameter(query.limit, "limit", defaultLimit, maximumLimit)
  if (limit < 1) throw requestError(400, `limit must be an integer from 1 to ${maximumLimit}.`)
  const offset = integerParameter(query.offset, "offset", 0, Number.MAX_SAFE_INTEGER)
  const search = (query.search || "").trim()
  if (search.length > maximumSearchLength) throw requestError(400, "search is too long.")
  const direction = query.direction === "desc" ? "desc" : "asc"
  const requestedSort = query.sort || undefined
  const sort = requestedSort && entry?.columns.some(([key]) => key === requestedSort)
    ? requestedSort
    : undefined
  if (requestedSort && !sort) throw requestError(400, "sort must name a column in the selected table.")

  let rows: Array<Record<string, unknown>> = []
  let total = 0
  if (entry) {
    const postgres = isPgTable(entry.table)
    const conditions = search
      ? or(...entry.columns.map(([, column]) => postgres
          ? sql`strpos(lower(cast(${column} as text)), lower(${search})) > 0`
          : sql`instr(lower(cast(${column} as text)), lower(${search})) > 0`))
      : undefined
    const { config, primaryColumns } = entry
    const sortColumn = entry.columns.find(([key]) => key === sort)?.[1]
    const order = direction === "desc" ? desc : asc
    const databaseDriver = database.db
    // SAFETY: Postgres and SQLite query builders share the select/where/orderBy/limit/offset API used here.
    const db = databaseDriver as SQLiteDatabase
    // SAFETY: A Definition has one dialect, so entry.table matches the SQLiteTable query builder surface of db.
    const table = entry.table as SQLiteTable
    const dateText = new Map(entry.columns
      .filter(([, column]) => postgres && pgCore && (is(column, pgCore.PgTimestamp) || is(column, pgCore.PgDate)))
      .map(([key, column]) => [key, { alias: `${key}\u0000text`, field: sql<string | null>`cast(${column} as text)` }]))
    let rowsQuery = db.select({
      ...getTableColumns(table),
      ...Object.fromEntries(Array.from(dateText.values(), ({ alias, field }) => [alias, field])),
    }).from(table).$dynamic()
    let countQuery = db.select({ value: count() }).from(table).$dynamic()
    if (conditions) {
      rowsQuery = rowsQuery.where(conditions)
      countQuery = countQuery.where(conditions)
    }
    const tableName = entry.name
    const readPage = async () => {
      const byTable = tieBreakersCache.get(databaseDriver)
      const cachedTieBreakers = byTable?.get(entry.table)
      const tieBreakers = cachedTieBreakers ?? (isPgTable(entry.table)
        ? await postgresTieBreakers(databaseDriver as PostgresDatabase, entry.table, config, primaryColumns)
        : await sqliteTieBreakers(db, config, primaryColumns))
      const orderColumns = [...new Set([sortColumn, ...tieBreakers].filter(column => column !== undefined))]
      if (!orderColumns.length && entry.columns[0]) orderColumns.push(entry.columns[0][1])
      const page = await Promise.all([
        rowsQuery.orderBy(...orderColumns.map(column => order(column))).limit(limit).offset(offset),
        countQuery,
      ])
      if (!cachedTieBreakers) {
        let nextByTable = tieBreakersCache.get(databaseDriver)
        if (!nextByTable) tieBreakersCache.set(databaseDriver, nextByTable = new WeakMap())
        nextByTable.set(entry.table, tieBreakers)
      }
      return page
    }
    const [selectedRows, totals] = await readPage().catch((error: unknown) => {
      if (isMissingTableError(error, postgres)) {
        throw consoleHttpError(409, viteHubErrorDiagnostics.DATABASE_TABLE_MISSING({
          database: requestedDatabase,
          nativeD1: is(databaseDriver, DrizzleD1Database),
          table: tableName,
        }))
      }
      throw error
    })
    rows = selectedRows.map((row: Record<string, unknown>) => {
      const result = { ...row }
      for (const [key, { alias }] of dateText) {
        const value = result[key]
        if (isDateValue(value) && Number.isNaN(Date.prototype.getTime.call(value))) result[key] = result[alias]
        delete result[alias]
      }
      return result
    })
    total = totals[0]?.value ?? 0
  }

  return {
    database: requestedDatabase,
    databases: [...inspection.names],
    direction,
    limit,
    offset,
    relationships: metadata.relationships,
    rows: rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, cell(value)]))),
    search,
    ...(sort ? { sort } : {}),
    ...(entry ? { table: entry.name } : {}),
    tables: metadata.tables,
    total,
  }
}
