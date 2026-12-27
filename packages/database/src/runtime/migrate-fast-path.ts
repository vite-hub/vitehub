import { postgresLedgerTable } from "../internal/postgres-ledger.ts"
import { sqliteMigrationsTable as migrationsTable } from "../internal/sqlite-ledger.ts"

import type { PostgresTarget, ShippedStatusMigration } from "./migrate-on-start.ts"

interface FastPathRow {
  hash?: unknown
  name?: unknown
}

function collectExpectedMigrations(databases: ReadonlyArray<{ migrations: readonly ShippedStatusMigration[] }>): Map<string, string> | undefined {
  const expected = new Map<string, string>()
  for (const database of databases) {
    for (const migration of database.migrations) {
      const existing = expected.get(migration.name)
      if (existing !== undefined && existing !== migration.hash) return undefined
      expected.set(migration.name, migration.hash)
    }
  }
  return expected
}

function matchRecordedRows(rows: readonly FastPathRow[], expected: ReadonlyMap<string, string>): { applied: Set<string>, hashes: Map<string, Set<string>> } | undefined {
  const applied = new Set<string>()
  const hashes = new Map<string, Set<string>>()
  for (const row of rows) {
    if (typeof row.name !== "string" || !row.name || typeof row.hash !== "string") return undefined
    applied.add(row.name)
    let set = hashes.get(row.name)
    if (!set) hashes.set(row.name, set = new Set())
    set.add(row.hash)
  }
  for (const [name, hash] of expected) {
    const recorded = hashes.get(name)
    if (!recorded || !recorded.has(hash)) return undefined
  }
  return { applied, hashes }
}

export async function isPostgresGroupUpToDate(group: readonly PostgresTarget[]): Promise<boolean> {
  if (!group.length || group.some(({ database }) => database.supabase)) return false
  const expected = collectExpectedMigrations(group.map(({ database }) => database))
  if (!expected || expected.size === 0) return false
  const ledger = postgresLedgerTable(group[0]!.database.migrationsSchema)
  try {
    const rows = Array.from(await group[0]!.client.unsafe(`select hash, name from ${ledger}`))
    return matchRecordedRows(rows, expected) !== undefined
  }
  catch {
    return false
  }
}

export async function tryReadSqliteFastPath(
  client: { execute: (statement: string) => Promise<{ rows: ArrayLike<Record<string, unknown>> }> },
  databases: ReadonlyArray<{ migrations: readonly ShippedStatusMigration[] }>,
): Promise<{ applied: Set<string>, hashes: Map<string, Set<string>>, upgrade: never[] } | undefined> {
  const expected = collectExpectedMigrations(databases)
  if (!expected || expected.size === 0) return undefined
  try {
    const result = await client.execute(`SELECT hash, name FROM "${migrationsTable}"`)
    const matched = matchRecordedRows(Array.from(result.rows), expected)
    return matched ? { ...matched, upgrade: [] } : undefined
  }
  catch {
    return undefined
  }
}
