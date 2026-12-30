import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { quoteIdentifier } from "./sql-identifier.ts"
import type { PostgresMigrationSql } from "../runtime/migrate-on-start.ts"

export const defaultLedgerSchema = "drizzle"

export function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

export function postgresLedgerTable(schema = defaultLedgerSchema): string {
  return `${quoteIdentifier(schema)}."__drizzle_migrations"`
}

/**
 * Drizzle's Postgres ledger, created with the statement of `migrate` in `drizzle-orm/pg-core/async/session` 1.0, so
 * `drizzle-kit migrate`, `vitehub database migrate` and a starting server agree on what is applied.
 */
export function createPostgresLedger(table: string): string {
  return `CREATE TABLE IF NOT EXISTS ${table} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint, name text, applied_at timestamp with time zone DEFAULT now())`
}

export interface PostgresLedgerEntry {
  hash: string
  name: string
  when: number
}

export function insertPostgresLedgerRow(table: string, { hash, name, when }: PostgresLedgerEntry): string {
  return `INSERT INTO ${table} ("hash", "created_at", "name") VALUES (${sqlString(hash)}, ${when}, ${sqlString(name)})`
}

const postgresLedgerInsertChunkSize = 10_000

/** Inserts multiple Postgres ledger rows in chunked multi-row INSERT statements. */
export async function insertPostgresLedgerRows(sql: PostgresMigrationSql, ledger: string, rows: readonly PostgresLedgerEntry[]): Promise<void> {
  if (!rows.length) return
  for (let offset = 0; offset < rows.length; offset += postgresLedgerInsertChunkSize) {
    const chunk = rows.slice(offset, offset + postgresLedgerInsertChunkSize)
    const placeholders: string[] = []
    const params: Array<number | string> = []
    for (let index = 0; index < chunk.length; index++) {
      const row = chunk[index]!
      const base = index * 3
      placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3})`)
      params.push(row.hash, row.when, row.name)
    }
    await sql.unsafe(`insert into ${ledger} ("hash", "created_at", "name") values ${placeholders.join(", ")}`, params)
  }
}

interface PostgresSchemaAccess {
  create: boolean
  createSchema: boolean
  database: string
  found: boolean
  role: string
  usage: boolean
}

async function readPostgresSchemaAccess(sql: PostgresMigrationSql, schema: string): Promise<PostgresSchemaAccess> {
  const [row] = Array.from(await sql.unsafe("select exists (select 1 from pg_namespace where nspname = $1) as found, case when exists (select 1 from pg_namespace where nspname = $1) then has_schema_privilege($1, 'USAGE') end as can_use, case when exists (select 1 from pg_namespace where nspname = $1) then has_schema_privilege($1, 'CREATE') end as can_create, has_database_privilege(current_database(), 'CREATE') as can_create_schema, current_user as role, current_database() as database", [schema]))
  return { create: row?.can_create === true, createSchema: row?.can_create_schema === true, database: String(row?.database ?? ""), found: row?.found === true, role: String(row?.role ?? ""), usage: row?.can_use === true }
}

/**
 * Whether Drizzle's ledger of a Postgres database exists. With `schema`, the schema must exist, unless `createSchema`
 * lets ViteHub create it after the pending migrations, as on PGlite. The role must be able to read the ledger, or to
 * create it when it is missing. It checks the privileges first, because `to_regclass()` fails with 42501 in a schema
 * without USAGE.
 */
export async function findPostgresLedger(sql: PostgresMigrationSql, { createSchema, database, schema }: { createSchema?: boolean, database: string, schema?: string }): Promise<"found" | "missing" | "no-schema"> {
  const ledgerSchema = schema ?? defaultLedgerSchema
  const access = await readPostgresSchemaAccess(sql, ledgerSchema)
  const denied = (missing: "create-database" | "create-schema" | "usage") => databaseErrorDiagnostics.DATABASE_MIGRATION_SCHEMA_DENIED({ database, missing, postgresDatabase: access.database, role: access.role, schema: ledgerSchema })
  if (!access.found) {
    if (schema !== undefined) {
      if (createSchema) return "no-schema"
      throw databaseErrorDiagnostics.DATABASE_MIGRATION_SCHEMA_MISSING({ database, schema })
    }
    if (!access.createSchema) throw denied("create-database")
    return "missing"
  }
  if (!access.usage) throw denied("usage")
  const [existing] = Array.from(await sql.unsafe(`select to_regclass(${sqlString(postgresLedgerTable(schema))}) as ledger`))
  if (existing?.ledger) return "found"
  if (!access.create) throw denied("create-schema")
  return "missing"
}
