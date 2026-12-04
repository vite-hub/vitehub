import { d1MigrationNamesFile } from "./d1-ledger.ts"
import { findRenumbered, hubMigrationsTable, matchHubMigrations, matchRecordedNames, nameLedgerTables } from "./migration-ledger.ts"

import type { LedgerMigration, NamedMigration } from "./migration-ledger.ts"

export const sqliteMigrationsTable = "__drizzle_migrations"

export function recordedLedgerTables(table?: string): string[] {
  return [...new Set([...nameLedgerTables, ...table ? [table] : []])]
}

export function quoteSqliteIdentifier(name: string): string {
  return `"${name.replaceAll("\"", "\"\"")}"`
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
