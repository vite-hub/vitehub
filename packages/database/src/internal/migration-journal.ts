import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"

import { join } from "pathe"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { findDataLossFromSplit, isNoTransactionMigration, migrationParts, splitSqlStatements } from "./migration-sql.ts"
import { readOldMigrationsLayout } from "./migrations-layout.ts"

import type { DatabaseDialect } from "../types.ts"
import type { DataLossStatement, ReferencingKey, TableColumns, TableReferences } from "./migration-sql.ts"
import { hasObjectTag } from "./d1-ledger.ts"

const indexOnlyStatement = /^\s*(?:CREATE\s+(?:UNIQUE\s+)?INDEX\s|DROP\s+INDEX\s)/i
const snapshotStatement = /^(?:DROP\s+TABLE|DELETE\s+FROM)\b/i

/** Shared per-run caches for `readPendingMigration()` so snapshots and SQL files are read at most once. */
export interface PendingMigrationReadContext {
  entryIndex?: ReadonlyMap<string, number>
  skipDataLoss?: boolean
  snapshots?: Map<string, { columns: TableColumns, references: TableReferences } | undefined>
  sqlByTag?: ReadonlyMap<string, string>
}

/** A migration in the migrations folder that the database has not applied. */
export interface PendingMigration {
  dataLoss: DataLossStatement[]
  name: string
  /** A Postgres migration whose first line is `-- vitehub:no-transaction`: it runs outside the transaction, one statement at a time. */
  noTransaction?: true
  statements: string[]
}

/** A migration that Drizzle Kit 1.0 writes as `<YYYYMMDDHHmmss>_<name>/migration.sql` beside its `snapshot.json`. */
export interface MigrationEntry {
  /** SHA-256 of `migration.sql`, the `hash` that Drizzle's ledger stores. */
  hash: string
  /** The folder name, the `name` that Drizzle's ledger stores. */
  tag: string
  /** The folder timestamp in milliseconds, the `created_at` that Drizzle's ledger stores. */
  when: number
}

function folderMillis(tag: string): number {
  const part = (start: number, end: number) => Number.parseInt(tag.slice(start, end), 10)
  return Date.UTC(part(0, 4), part(4, 6) - 1, part(6, 8), part(8, 10), part(10, 12), part(12, 14))
}

/** The SQL file of a migration: `<tag>/migration.sql`, or `<tag>.sql` for a flat file such as a hand-written D1 migration. */
export function migrationSqlFile(migrationsDir: string, tag: string): string {
  const folder = join(migrationsDir, tag, "migration.sql")
  return existsSync(folder) ? folder : join(migrationsDir, `${tag}.sql`)
}

/**
 * Reads the migration folders of `migrationsDir` in the order that Drizzle's migrator applies them. `flat` accepts a
 * folder of flat `.sql` files, which only D1 HTTP applies itself; Drizzle skips them.
 */
export function readMigrations(migrationsDir: string, database?: string, options: { flat?: boolean } = {}): MigrationEntry[] {
  return readMigrationsWithSql(migrationsDir, database, options).entries
}

/** Same as `readMigrations()`, also returning the already-read `migration.sql` text by tag. */
export function readMigrationsWithSql(migrationsDir: string, database?: string, options: { flat?: boolean } = {}): { entries: MigrationEntry[], sqlByTag: Map<string, string> } {
  const sqlByTag = new Map<string, string>()
  if (!existsSync(migrationsDir)) return { entries: [], sqlByTag }
  const layout = readOldMigrationsLayout(migrationsDir, { existsSync, readdirSync })
  if (layout && !(layout === "flat" && options.flat)) throw databaseErrorDiagnostics.DATABASE_MIGRATIONS_OLD_LAYOUT({ database, dir: migrationsDir, layout })
  const entries = readdirSync(migrationsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && (/^\d{14}_/.test(entry.name) || existsSync(join(migrationsDir, entry.name, "migration.sql"))))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .map((tag) => {
      const sql = readFileSync(join(migrationsDir, tag, "migration.sql"), "utf8")
      sqlByTag.set(tag, sql)
      return {
        hash: createHash("sha256").update(sql).digest("hex"),
        tag,
        when: folderMillis(tag),
      }
    })
  return { entries, sqlByTag }
}

function readSnapshotTables(migrationsDir: string, tag: string): { columns: TableColumns, references: TableReferences } | undefined {
  const file = join(migrationsDir, tag, "snapshot.json")
  if (!existsSync(file)) return
  let snapshot: unknown
  try {
    snapshot = JSON.parse(readFileSync(file, "utf8"))
  }
  catch {
    return
  }
  if (!hasObjectTag(snapshot) || !Array.isArray(snapshot.ddl)) return
  const tables = new Map<string, string[]>()
  const references = new Map<string, ReferencingKey[]>()
  for (const entity of snapshot.ddl) {
    if (!hasObjectTag(entity) || typeof entity.name !== "string") continue
    if (entity.entityType === "tables" && !tables.has(entity.name.toLowerCase())) tables.set(entity.name.toLowerCase(), [])
    if (entity.entityType === "columns" && typeof entity.table === "string") {
      const columns = tables.get(entity.table.toLowerCase()) ?? []
      columns.push(entity.name)
      tables.set(entity.table.toLowerCase(), columns)
    }
    const onDelete = typeof entity.onDelete === "string" ? entity.onDelete.toUpperCase() : undefined
    if (entity.entityType === "fks" && typeof entity.table === "string" && typeof entity.tableTo === "string"
      && (onDelete === "CASCADE" || onDelete === "SET NULL" || onDelete === "SET DEFAULT")) {
      const keys = references.get(entity.tableTo.toLowerCase()) ?? []
      keys.push({ table: entity.table, columns: Array.isArray(entity.columns) ? entity.columns.filter((column): column is string => typeof column === "string") : [], onDelete })
      references.set(entity.tableTo.toLowerCase(), keys)
    }
  }
  return { columns: tables, references }
}

function readCachedSnapshotTables(
  migrationsDir: string,
  tag: string,
  cache: Map<string, { columns: TableColumns, references: TableReferences } | undefined> | undefined,
): { columns: TableColumns, references: TableReferences } | undefined {
  if (cache?.has(tag)) return cache.get(tag)
  const snapshot = readSnapshotTables(migrationsDir, tag)
  cache?.set(tag, snapshot)
  return snapshot
}

/** Reads one migration with the parts that Drizzle runs one by one, see `migrationParts()`, and the statements that lose data. */
export function readPendingMigration(
  migrationsDir: string,
  tag: string,
  entries: readonly MigrationEntry[],
  dialect: DatabaseDialect,
  context?: PendingMigrationReadContext,
): PendingMigration {
  const sql = context?.sqlByTag?.get(tag) ?? readFileSync(migrationSqlFile(migrationsDir, tag), "utf8")
  const noTransaction = dialect === "postgresql" && isNoTransactionMigration(sql)
  const statements = noTransaction ? splitSqlStatements(sql, dialect) : migrationParts(sql, dialect)
  if (context?.skipDataLoss) return { dataLoss: [], name: tag, ...noTransaction && { noTransaction }, statements }
  const split = noTransaction ? statements : statements.flatMap(part => splitSqlStatements(part, dialect))
  const needsSnapshot = split.some(statement => snapshotStatement.test(statement))
  let before: TableColumns | undefined
  let references: TableReferences | undefined
  if (needsSnapshot) {
    const index = context?.entryIndex ? (context.entryIndex.get(tag) ?? -1) : entries.findIndex(entry => entry.tag === tag)
    before = index < 0 ? undefined : new Map<string, string[]>()
    for (let previous = index - 1; previous >= 0; previous--) {
      const prevTag = entries[previous]!.tag
      const snapshot = readCachedSnapshotTables(migrationsDir, prevTag, context?.snapshots)
      before = snapshot?.columns
      references = snapshot?.references
      if (before) break
      const prevSql = context?.sqlByTag?.get(prevTag) ?? readFileSync(migrationSqlFile(migrationsDir, prevTag), "utf8")
      const intervening = splitSqlStatements(prevSql, dialect)
      if (!intervening.every(statement => indexOnlyStatement.test(statement))) break
      before = new Map<string, string[]>()
    }
  }
  return { dataLoss: findDataLossFromSplit(split, before, references), name: tag, ...noTransaction && { noTransaction }, statements }
}
