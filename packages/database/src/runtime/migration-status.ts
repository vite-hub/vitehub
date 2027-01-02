/**
 * Reads which shipped migrations a live database has applied, and which are still pending, without changing it.
 * The build ships the migrations (`ShippedMigrations`), the ledger of the live database says what ran, and the data
 * loss check of `migrateOnStart` and `vitehub database migrate` runs on the pending ones. A build that targets a
 * hosted provider ships the migrations without their D1 SQL text, and marks the module `unsupported` for applying.
 * This module only reads. It never creates a ledger table and never runs a migration.
 */
import { sql } from "drizzle-orm"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { defaultD1MigrationsTable, readD1LedgerOf } from "../internal/d1-ledger.ts"
import { matchLedger, numberMigrationFolders } from "../internal/migration-ledger.ts"
import { withoutNewTableDataLoss } from "../internal/migration-sql.ts"
import { postgresLedgerTable, sqlString } from "../internal/postgres-ledger.ts"
import { isEmptySqlite, withoutEmptyDatabaseDataLoss } from "../internal/sqlite-ledger.ts"
import { isD1HttpClient, isLibsqlClient, postgresLedgerHasNames, postgresTarget, readLibsqlApplied, readPostgresLedgerRows, reconcilePostgresHistory, resolveDataLossApproval } from "./migrate-on-start.ts"

import type { D1Query } from "../internal/d1-ledger.ts"
import type { LedgerMigration } from "../internal/migration-ledger.ts"
import type { DataLossStatement } from "../internal/migration-sql.ts"
import type { EnsureMigrationsContext, ShippedDatabaseMigrations, ShippedStatusMigration } from "./migrate-on-start.ts"

export interface MigrationStatusEntry {
  /** What `vitehub database migrate` would refuse to apply. Only on a pending migration. */
  dataLoss?: DataLossStatement[]
  /** The migration folder name. */
  name: string
  state: "applied" | "pending"
}

export interface DatabaseMigrationStatus {
  /** The app allows data loss (`migrateOnStart.allowDataLoss: true`), so a start applies pending migrations that lose data. A list of migration names leaves it `false`. */
  allowDataLoss: boolean
  database: string
  dialect?: "postgresql" | "sqlite"
  /** The migrations the app ships, in the order they apply. */
  migrations: MigrationStatusEntry[]
  /** Why this database has no status. */
  problem?: string
}

type ShippedDatabase = ShippedDatabaseMigrations

function literal(value: unknown): string {
  return sqlString(String(value))
}

function sqliteQuery(db: unknown, database: string): D1Query {
  const all: unknown = Reflect.get(Object(db), "all")
  if (typeof all !== "function") throw databaseErrorDiagnostics.DATABASE_MIGRATE_ON_START_UNSUPPORTED({ database, problem: "It is not a SQLite database that can run a read." })
  return async (text, params = []) => {
    let index = 0
    const rows: unknown = await Reflect.apply(all, db, [sql.raw(text.replace(/\?/g, () => literal(params[index++])))])
    return Array.isArray(rows) ? rows : []
  }
}

async function readSqliteApplied(db: unknown, name: string, shipped: ShippedDatabase): Promise<Set<string>> {
  const client: unknown = Reflect.get(Object(db), "$client")
  const http = isD1HttpClient(client) ? client : undefined
  if (!http) {
    const applied = await readLibsqlApplied({ ...shipped, db, name })
    if (applied) return applied
  }
  const files = shipped.d1?.files ?? shipped.sqliteHistory?.files ?? numberMigrationFolders(shipped.migrations.map(migration => migration.name))
  const ledger = await readD1LedgerOf(http?.query ?? sqliteQuery(db, name), name, http?.migrationsTable ?? shipped.sqliteHistory?.table ?? defaultD1MigrationsTable, files, ledgerMigrations(shipped.migrations), { configuredTableOnly: !http })
  return new Set(files.filter(file => ledger.applied.has(file.name)).map(file => file.tag))
}

async function readPostgresApplied(db: unknown, name: string, shipped: ShippedDatabase): Promise<Set<string>> {
  const { client } = postgresTarget({ ...shipped, db, name })
  const schema = shipped.migrationsSchema
  const [found] = Array.from(await client.unsafe(`select to_regclass(${sqlString(postgresLedgerTable(schema))}) as ledger`))
  const rows = found?.ledger ? await readPostgresLedgerRows(client, schema, await postgresLedgerHasNames(client, schema)) : []
  const migrations = ledgerMigrations(shipped.migrations)
  const { applied } = matchLedger(rows, migrations)
  const history = await reconcilePostgresHistory(client, [{ name, tags: migrations.map(migration => migration.tag) }], applied, schema)
  return new Set([...applied, ...history.adopted])
}

function ledgerMigrations(migrations: readonly ShippedStatusMigration[]): LedgerMigration[] {
  return migrations.map(migration => ({ hash: migration.hash, tag: migration.name, when: migration.when }))
}

async function listPending(db: unknown, name: string, shipped: ShippedDatabase, applied: ReadonlySet<string>): Promise<Map<string, DataLossStatement[]>> {
  const sources = shipped.d1?.files.map(file => ({ dataLoss: "dataLoss" in file ? file.dataLoss : [], name: file.tag, statements: "statements" in file ? file.statements : [] }))
    ?? shipped.migrations.map(migration => ({ dataLoss: "dataLoss" in migration ? migration.dataLoss : [], name: migration.name, statements: "statements" in migration ? migration.statements : [] }))
  const pending = sources.filter(source => !applied.has(source.name))
  if (pending.every(source => !source.dataLoss.length)) return new Map(pending.map(migration => [migration.name, []]))
  const found = withoutNewTableDataLoss(pending, shipped.dialect)
  const checked = shipped.dialect === "postgresql" ? found : await withoutEmptyDatabaseDataLoss(found, () => {
    const client: unknown = Reflect.get(Object(db), "$client")
    const http = isD1HttpClient(client) ? client : undefined
    return isEmptySqlite(http?.query ?? sqliteQuery(db, name), [http?.migrationsTable ?? shipped.sqliteHistory?.table], Boolean(http || (shipped.d1 && !isLibsqlClient(client))))
  })
  return new Map(checked.map(migration => [migration.name, migration.dataLoss]))
}

async function readDatabaseStatus(context: EnsureMigrationsContext, name: string, database: ShippedDatabase | { fix?: string, problem: string } | undefined, allowDataLoss: boolean): Promise<DatabaseMigrationStatus> {
  if (!database) return { allowDataLoss, database: name, migrations: [] }
  if ("problem" in database) return { allowDataLoss, database: name, migrations: [], problem: database.problem }
  const tags = database.d1?.files.map(file => file.tag) ?? database.migrations.map(migration => migration.name)
  if (!tags.length) return { allowDataLoss, database: name, dialect: database.dialect, migrations: [] }
  try {
    const db = context.databases[name]!.db
    const applied = database.dialect === "postgresql" ? await readPostgresApplied(db, name, database) : await readSqliteApplied(db, name, database)
    const pending = await listPending(db, name, database, applied)
    return {
      allowDataLoss,
      database: name,
      dialect: database.dialect,
      migrations: tags.map((tag): MigrationStatusEntry => {
        const dataLoss = pending.get(tag)
        return dataLoss ? { ...dataLoss.length > 0 && { dataLoss }, name: tag, state: "pending" } : { name: tag, state: "applied" }
      }),
    }
  }
  catch (error) {
    return { allowDataLoss, database: name, dialect: database.dialect, migrations: [], problem: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Returns the migration status of `names`, or of every Database. A Database that cannot be read has a `problem` and
 * no migrations, so one broken database does not hide the others. It does not wait for or start a migration run.
 */
export async function readMigrationStatus(context: EnsureMigrationsContext, names?: readonly string[]): Promise<DatabaseMigrationStatus[]> {
  const selected = names ?? Object.keys(context.databases)
  const unknown = selected.find(name => !Object.hasOwn(context.databases, name))
  if (unknown !== undefined) throw databaseErrorDiagnostics.DATABASE_NOT_FOUND({ database: unknown })
  const shipped = await context.load()
  const allowDataLoss = resolveDataLossApproval(shipped.allowDataLoss) === true
  return Promise.all(selected.map(name => readDatabaseStatus(context, name, Object.hasOwn(shipped.databases, name) ? shipped.databases[name] : undefined, allowDataLoss)))
}
