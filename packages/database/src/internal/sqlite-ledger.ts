import { d1MigrationNamesFile, readRowValue } from "./d1-ledger.ts"
import { findRenumbered, hubMigrationIdentitiesTable, hubMigrationsTable, matchHubMigrations, matchRecordedNames, nameLedgerTables } from "./migration-ledger.ts"
import { quoteIdentifier } from "./sql-identifier.ts"
import { splitSqlStatements } from "./sql-split.ts"

import type { LedgerMigration, NamedMigration } from "./migration-ledger.ts"
import type { DataLossMigration } from "./migration-sql.ts"

export const sqliteMigrationsTable = "__drizzle_migrations"

export function recordedLedgerTables(table?: string): string[] {
  return [...new Set([...nameLedgerTables, ...table ? [table] : []])]
}

/**
 * Whether a SQLite or D1 database held nothing before the run: no table or view besides the migration tables and the
 * names that SQLite (`sqlite_`) and D1 (`_cf_`) reserve, and no recorded migration. Both reads must return a value, so a
 * database that does not answer is not empty.
 */
export async function isEmptySqlite(query: (sql: string) => Promise<ArrayLike<unknown>>, migrationsTables: ReadonlyArray<string | undefined>, d1 = false): Promise<boolean> {
  return Boolean(await emptySqliteGuard(query, migrationsTables, d1))
}

/** The first statement of the write batch. SQLite raises integer overflow only if a table, view or ledger row appeared after the check. */
export async function emptySqliteGuard(query: (sql: string) => Promise<ArrayLike<unknown>>, migrationsTables: ReadonlyArray<string | undefined>, d1 = false, d1Table?: string): Promise<string | undefined> {
  const ledgers = new Set<unknown>([sqliteMigrationsTable, hubMigrationIdentitiesTable, ...nameLedgerTables, ...migrationsTables])
  try {
    const catalog = "SELECT json_group_array(name) AS names FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*'"
    const [found] = Array.from(await query(d1 ? catalog : `${catalog} HAVING NOT EXISTS (SELECT 1 FROM pragma_database_list WHERE name <> 'main')`))
    const names: unknown = JSON.parse(String(readRowValue(found, "names", 0)))
    if (!Array.isArray(names)) return undefined
    const tables = new Set<string>()
    for (const name of names) {
      if (typeof name !== "string") return undefined
      if (!ledgers.has(name)) {
        if (d1 && name.startsWith("_cf_")) continue
        return undefined
      }
      tables.add(name)
      const [recorded] = Array.from(await query(`SELECT count(*) AS count FROM ${quoteIdentifier(name)}`))
      const count = readRowValue(recorded, "count", 0)
      if (count !== 0 && count !== "0" && count !== 0n) return undefined
    }
    if (d1Table) {
      tables.add(d1Table)
      if (d1Table === hubMigrationsTable) tables.add(hubMigrationIdentitiesTable)
    }
    const excluded = [...tables].map(table => `'${table.replaceAll("'", "''")}'`).join(", ")
    const objects = `SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*'${d1 ? " AND name NOT GLOB '_cf_*'" : ""}${excluded ? ` AND name NOT IN (${excluded})` : ""}`
    const checks = [objects, ...[...tables].map(table => `SELECT 1 FROM ${quoteIdentifier(table)}`)]
    return `WITH vitehub_occupied AS (${checks.join(" UNION ALL ")}) SELECT abs(-9223372036854775808) WHERE EXISTS (SELECT 1 FROM vitehub_occupied)`
  }
  catch {
    return undefined
  }
}

/** Removes the data loss that `withoutNewTableDataLoss()` kept when the database was empty before the run. It asks only when some is left. */
export async function withoutEmptyDatabaseDataLoss<T extends DataLossMigration>(migrations: T[], isEmpty: () => Promise<boolean>): Promise<T[]> {
  if (migrations.every(migration => !migration.dataLoss.length) || !await isEmpty()) return migrations
  if (migrations.some(migration => migration.statements.some(sql => splitSqlStatements(sql).some(statement => /^ATTACH\b/i.test(statement))))) return migrations
  return migrations.map(migration => ({ ...migration, dataLoss: [] }))
}

export function matchSqliteRecordedHistory(entries: readonly LedgerMigration[], applied: ReadonlySet<string>, recordedLedgers: ReadonlyArray<{ names: string[], table: string }>, readFiles: () => readonly NamedMigration[], database: string, wranglerTable: boolean, identities?: ReadonlyMap<string, string>): Map<string, string> | { problem: string } {
  const adopted = new Map<string, string>()
  if (!recordedLedgers.some(ledger => ledger.names.length)) return adopted
  const tags = new Set(entries.map(entry => entry.tag))
  const files = readFiles().filter(file => tags.has(file.tag))
  const unmatched = new Map<string, string>()
  let hubNames: string[] = []
  for (const { names, table } of recordedLedgers) {
    if (table === hubMigrationsTable) {
      hubNames = names
      continue
    }
    const recorded = matchRecordedNames(names, files)
    for (const tag of recorded.applied.keys()) {
      if (!applied.has(tag) && !adopted.has(tag)) adopted.set(tag, table)
    }
    for (const name of recorded.unmatched) unmatched.set(name, table)
  }
  if (hubNames.length) {
    const history = matchHubMigrations(new Map(hubNames.map(name => [name, [hubMigrationsTable]])), files.map(file => ({ ...file, database })), new Set([...applied, ...adopted.keys()]), "sqlite", wranglerTable, identities)
    if ("problem" in history) return history
    for (const tag of history.adopted) adopted.set(tag, hubMigrationsTable)
  }
  const renumbered = findRenumbered([...unmatched.keys()], files, new Set([...applied, ...adopted.keys()]))
  if (renumbered) {
    const { moved, name } = renumbered
    return { problem: `The migrations table ${unmatched.get(name)} lists ${name}, but that migration is now ${moved.name} (${moved.tag}), so ViteHub would apply it again. Restore ${d1MigrationNamesFile} next to the migrations, or set "${moved.tag}": "${name.replace(/\.sql$/, "")}.sql" in it.` }
  }
  return adopted
}
