import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"

import { join } from "pathe"

import { listD1Migrations } from "./d1-migrations.ts"
import { splitSqlStatements } from "./migration-sql.ts"
import { isRecord } from "@vite-hub/internal/object"

type MigratedTables = Map<string, Set<string>>
type MigrationHistory = { migrationsDir: string, missingSql: string[], files: Array<{ source: string, tag?: string }> }

export function sqliteIdentifier(name: string): string {
  return name.replace(/[A-Z]/g, letter => letter.toLowerCase())
}

export function migrationTableKey(table: string, schema?: string): string {
  return schema === undefined ? sqliteIdentifier(table) : JSON.stringify([schema, table])
}

export function readContributedMigrationHistory(migrationsDir: string, d1: boolean): MigrationHistory {
  const entries = existsSync(migrationsDir) ? readdirSync(migrationsDir, { withFileTypes: true }) : []
  const folders: string[] = []
  const missingSql: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const sql = join(migrationsDir, entry.name, "migration.sql")
    if (statSync(sql, { throwIfNoEntry: false })?.isFile()) folders.push(entry.name)
    else if (/^\d{14}_/.test(entry.name) || existsSync(join(migrationsDir, entry.name, "snapshot.json"))) missingSql.push(sql)
  }
  folders.sort((left, right) => left.localeCompare(right))
  const files = d1 && !missingSql.length
    ? listD1Migrations(migrationsDir).map(file => ({ source: file.source, tag: file.source === join(migrationsDir, file.name) ? undefined : file.tag }))
    : folders.map(tag => ({ source: join(migrationsDir, tag, "migration.sql"), tag }))
  return { migrationsDir, missingSql, files }
}

function snapshotAt(dir: string, tag: string): Record<string, unknown> | undefined {
  try {
    const snapshot: unknown = JSON.parse(readFileSync(join(dir, tag, "snapshot.json"), "utf8"))
    if (isRecord(snapshot)) return snapshot
  }
  catch {
    return undefined
  }
}

function tableColumns(ddl: readonly unknown[], postgres: boolean): MigratedTables {
  const tables: MigratedTables = new Map()
  for (const entity of ddl) {
    if (!isRecord(entity) || typeof entity.name !== "string") continue
    const name = entity.entityType === "tables" ? entity.name : entity.entityType === "columns" ? entity.table : undefined
    if (typeof name !== "string") continue
    const key = migrationTableKey(name, postgres && typeof entity.schema === "string" ? entity.schema : postgres ? "public" : undefined)
    const columns = tables.get(key) ?? new Set<string>()
    if (entity.entityType === "columns") columns.add(postgres ? entity.name : sqliteIdentifier(entity.name))
    tables.set(key, columns)
  }
  return tables
}

function sqliteTables(snapshots: readonly Record<string, unknown>[]): MigratedTables | undefined {
  const origin = "00000000-0000-0000-0000-000000000000"
  const empty = { ddl: "[]", tables: new Map<string, Set<string>>() }
  const states = new Map([[origin, empty]])
  const applied: MigratedTables = new Map()
  for (const snapshot of snapshots) {
    if (snapshot.dialect !== "sqlite" || typeof snapshot.id !== "string" || !Array.isArray(snapshot.ddl)
      || !Array.isArray(snapshot.prevIds) || snapshot.prevIds.length !== 1 || typeof snapshot.prevIds[0] !== "string") return
    const parent = states.get(snapshot.prevIds[0])
    const ddl = JSON.stringify(snapshot.ddl)
    if (!parent || parent.ddl === ddl) return
    const tables = tableColumns(snapshot.ddl, false)
    for (const [table, previous] of parent.tables) {
      const next = tables.get(table)
      if (!next) applied.delete(table)
      else for (const column of previous) if (!next.has(column)) applied.get(table)?.delete(column)
    }
    for (const [table, next] of tables) {
      const previous = parent.tables.get(table)
      const columns = applied.get(table) ?? new Set<string>()
      for (const column of next) if (!previous?.has(column)) columns.add(column)
      applied.set(table, columns)
    }
    states.set(snapshot.id, { ddl, tables })
  }
  return applied
}

const bareName = String.raw`[a-z_\u0080-\uFFFF][\w$\u0080-\uFFFF]*`
const quotedName = String.raw`"(?:[^"]|"")+"`
const sqliteQuotes = String.raw`|'(?:[^']|'')+'|\x60(?:[^\x60]|\x60\x60)+\x60|\[[^\]]+\]`
const createTable = /^create\s+(?:(?:(?:global|local)\s+)?(temp|temporary)\s+|unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?/i
const dropTable = /^drop\s+table\s+(?:if\s+exists\s+)?/i
const renameTable = /^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?/i

export function readSqlMigrationTables(history: MigrationHistory, postgres: boolean) {
  const identifier = `(?:${quotedName}|${bareName}${postgres ? "" : sqliteQuotes})`
  const qualifiedName = new RegExp(String.raw`^(${identifier})(?:\s*\.\s*(${identifier}))?(?=\s|[;(,]|$)`, "i")
  const name = (token: string) => {
    const quote = token[0]!
    const value = "\"'`[".includes(quote) ? token.slice(1, -1).replaceAll(quote + quote, quote) : token
    return postgres && quote === "\"" ? value : sqliteIdentifier(value)
  }
  const tables = new Map<string, Set<string | undefined>>()
  const temp = postgres ? "pg_temp" : "temp"
  const resolveSchema = (known: Set<string | undefined>, schema?: string) => {
    if (known.has(schema)) return schema
    if (postgres && schema !== undefined && known.has(undefined)) return undefined
    if (postgres && schema === undefined) {
      if (known.has("public")) return "public"
      if (known.size === 1) return known.values().next().value
    }
    return schema
  }
  const change = (sql: string, operation: "create" | "alter" | "drop", temporary = false) => {
    const match = qualifiedName.exec(sql)
    if (!match) return ""
    const table = name(match[2] ?? match[1]!)
    const schema = temporary ? temp : match[2] ? name(match[1]!) : postgres ? undefined : "main"
    const rest = sql.slice(match[0].length).trimStart()
    const known = tables.get(table) ?? new Set<string | undefined>()
    if (operation === "create") {
      known.add(schema)
      tables.set(table, known)
    }
    else {
      const source = !match[2] && known.has(temp) ? temp : resolveSchema(known, schema)
      if (operation === "drop") known.delete(source)
      else if (known.has(source)) {
        const rename = /^rename\s+to\s+/i.exec(rest)
        const target = rename && qualifiedName.exec(rest.slice(rename[0].length))
        if (target && !target[2]) {
          const renamed = name(target[1]!)
          const schemas = tables.get(renamed) ?? new Set<string | undefined>()
          known.delete(source)
          schemas.add(source ?? schema)
          tables.set(renamed, schemas)
        }
      }
    }
    return rest
  }
  for (const { source } of history.files) {
    for (const statement of splitSqlStatements(readFileSync(source, "utf8"), postgres ? "postgresql" : "sqlite")) {
      const create = createTable.exec(statement)
      const drop = dropTable.exec(statement)
      const alter = renameTable.exec(statement)
      if (create) change(statement.slice(create[0].length), "create", !!create[1])
      else if (alter) change(statement.slice(alter[0].length), "alter")
      else if (drop) {
        let rest = change(statement.slice(drop[0].length), "drop")
        while (postgres && rest.startsWith(",")) rest = change(rest.slice(1).trimStart(), "drop")
      }
    }
  }
  return (table: string, schema = "public") => {
    const known = tables.get(postgres ? table : sqliteIdentifier(table))
    return !!known && (postgres ? known.has(schema) || known.has(undefined) : known.has("main"))
  }
}

/** Reads generated schema history only. Custom SQL with no corresponding DDL changes leaves the schema unknown. */
export async function readMigratedTables(history: MigrationHistory, contributed: ReadonlySet<string>, postgres: boolean): Promise<MigratedTables | undefined> {
  const tags = history.files.map(file => file.tag).filter(tag => tag === undefined || !contributed.has(tag))
  if (tags.length && tags.at(-1) === undefined) return
  const snapshots: Record<string, Record<string, unknown>> = Object.create(null)
  for (const tag of tags) {
    if (tag === undefined) continue
    const snapshot = snapshotAt(history.migrationsDir, tag)
    if (!snapshot) return
    snapshots[tag] = snapshot
  }
  const ordered = Object.values(snapshots)
  if (!ordered.length) return new Map()
  if (!postgres) return sqliteTables(ordered)
  if (ordered.some(snapshot => snapshot.type === "diff" ? !Array.isArray(snapshot.deltas) || !snapshot.deltas.length : !Array.isArray(snapshot.ddl) || !snapshot.ddl.length)) return
  try {
    const { reconstruct } = await import("drizzle-kit/api-postgres")
    return tableColumns((await reconstruct(snapshots)).ddl, true)
  }
  catch {
    return undefined
  }
}
