import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"

import { dirname, join, resolve } from "pathe"

import { readDatabaseDefinitionOmitsConnectionUrl } from "../config.ts"
import { resolveConfigValue, unsetConfigValueEnvNames } from "../config-value.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { drizzlePostgresPoolOptions } from "../runtime/drizzle-postgres-options.ts"
import { localPgliteDir, resolveLocalSqlitePath } from "../runtime/local-path.ts"
import { findMisplacedMigrations, findPostgresLedger, groupPostgresTargets, migratePostgres, misplacedLedgerError, reconcilePostgresHistory, toDrizzlePostgresMigrationClient, toPgliteMigrationClient, toPostgresMigrationClient } from "../runtime/migrate-on-start.ts"
import { readPostgresEnvKey, runsOnPglite } from "../runtime/postgres-env.ts"
import { invariantError } from "@vite-hub/internal/invariant"
import { supabaseSessionUrl } from "@vite-hub/internal/supabase"

import { applyD1Migrations, createD1Query, listD1Migrations, readD1Ledger } from "./d1-migrations.ts"
import { readStartMigrations } from "./migrate-on-start.ts"
import { migrationSqlFile, readMigrations, readPendingMigration } from "./migration-journal.ts"
import { hubMigrationIdentitiesTable, hubMigrationsTable, ledgerUpgradeProblem, ledgerUpgradeStatements, matchLedger, matchRenamedRows, toLedgerRow } from "./migration-ledger.ts"
import { addStatementBreakpoints, migrationParts, quoteIdentifier, withoutNewTableDataLoss } from "./migration-sql.ts"
import { postgresLedgerTable } from "./postgres-ledger.ts"
import { emptySqliteGuard, isEmptySqlite, matchSqliteRecordedHistory, recordedLedgerTables, sqliteMigrationsTable, withoutEmptyDatabaseDataLoss } from "./sqlite-ledger.ts"

import type { Client as LibsqlClient } from "@libsql/client"
import type postgres from "postgres"
import type { Result } from "@vite-hub/runtime"
import type { ResolvedDrizzleDatabaseConfig } from "../types.ts"
import type { D1HttpTarget } from "./d1-migrations.ts"
import type { PostgresMigrationClient, PostgresMigrationSql, PostgresTarget } from "../runtime/migrate-on-start.ts"
import type { LedgerMatch, LedgerRow } from "./migration-ledger.ts"
import type { MigrationEntry, PendingMigration } from "./migration-journal.ts"

export type { PendingMigration } from "./migration-journal.ts"

export interface MigrationPlan {
  database: string
  /** Where `vitehub database migrate` applies migrations, without credentials. */
  target: string
  /** How many migrations of the journal the database already has. */
  applied: number
  /**
   * Applied migrations that only another ledger lists, such as NuxtHub's `_hub_migrations`, or a renamed folder in
   * Drizzle's ledger. `vitehub database migrate` records them in the ledger that it uses, and does not run them.
   */
  adopted: AdoptedMigration[]
  d1BatchThrough?: string
  requiresEmptySqlite?: boolean
  pending: PendingMigration[]
  /** Names that another ledger lists and no migration folder matches. They do not block. Set for Postgres. */
  unmatched?: AdoptedMigration[]
}

/** An applied migration that `vitehub database migrate` takes from another ledger. */
export interface AdoptedMigration {
  /** The ledger table that lists it. */
  from: string
  /** The migration folder, or the flat file name without `.sql`. */
  name: string
}

export type MigrationPlanErrorCode = "DATABASE_MIGRATION_CHECK_FAILED" | "DATABASE_MIGRATION_LEDGER_MISPLACED" | "DATABASE_MIGRATION_SCHEMA_CONFLICT" | "DATABASE_MIGRATION_SCHEMA_DENIED" | "DATABASE_MIGRATION_SCHEMA_MISSING" | "DATABASE_MISSING_CONNECTION"

type CheckFailure = (problem: string, cause?: unknown) => Error

export interface MigrationPlanOptions {
  env: NodeJS.ProcessEnv
  fetch?: typeof fetch
  projectRoot: string
}

type MigrationTarget =
  | ({ kind: "d1-http" } & D1HttpTarget)
  | { kind: "libsql", authToken?: string, url: string }
  | { kind: "local", path: string }
  | { kind: "pglite", path: string }
  | { kind: "postgres", url?: string }

const createSqliteMigrationsTable = `CREATE TABLE IF NOT EXISTS ${sqliteMigrationsTable} (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT)`

interface PostgresLedgerScope {
  createSchema?: boolean
  database: string
  schema?: string
}

function resolveSqliteTarget(database: ResolvedDrizzleDatabaseConfig, { env, projectRoot }: MigrationPlanOptions): Exclude<MigrationTarget, { kind: "postgres" | "pglite" }> | undefined {
  if (database.dialect === "postgresql") return
  if (database.cloudflare?.http && database.cloudflare.databaseId !== undefined) {
    const http = database.cloudflare.http
    return {
      accountId: env.CLOUDFLARE_ACCOUNT_ID?.trim() || undefined,
      databaseId: resolveConfigValue(database.cloudflare.databaseId, env)?.trim() || undefined,
      kind: "d1-http",
      token: env.CLOUDFLARE_API_TOKEN?.trim() || undefined,
      ...(http === true ? {} : { proxy: {
        token: resolveConfigValue(http.authToken, env)?.trim() || undefined,
        url: resolveConfigValue(http.url, env)?.trim() || undefined,
      } }),
    }
  }
  const url = resolveConfigValue(database.connection?.url, env)?.trim()
  if (!url) return
  if (/^(?:libsql:|https?:|wss?:)/i.test(url)) return { authToken: resolveConfigValue(database.connection?.authToken, env), kind: "libsql", url }
  if (isMemorySqliteUrl(url)) return
  return { kind: "local", path: resolve(projectRoot, resolveLocalSqlitePath(url)) }
}

/**
 * Resolves where the CLI reaches a Postgres Database: the PGlite folder, `connection.url`, or the PG* variables. Throws
 * `DATABASE_MISSING_CONNECTION` when the Definition sets a server `driver` and has none of them.
 */
export function resolvePostgresTarget(database: ResolvedDrizzleDatabaseConfig, { env, projectRoot }: Pick<MigrationPlanOptions, "env" | "projectRoot">): Extract<MigrationTarget, { kind: "postgres" | "pglite" }> {
  if (database.dialect !== "postgresql") throw invariantError("Expected a Postgres database for migration.")
  const url = resolveConfigValue(database.connection?.url, env)?.trim() || undefined
  if (runsOnPglite(database.driver, url, env)) return { kind: "pglite", path: resolve(projectRoot, localPgliteDir(database.name)) }
  if (!url && database.driver === "supabase") {
    const names = unsetConfigValueEnvNames(database.connection?.url, env)
    throw databaseErrorDiagnostics.DATABASE_MISSING_CONNECTION({ database: database.name, needs: names.join(" or ") || "`connection.url`" })
  }
  if (!url && !readPostgresEnvKey(env)) {
    throw databaseErrorDiagnostics.DATABASE_MISSING_CONNECTION({ database: database.name, needs: `\`connection.url\` or PG* environment variables such as \`PGHOST\`, because \`driver: "${database.driver}"\` turns the PGlite fallback off` })
  }
  return { kind: "postgres", url }
}

export function resolveMigrationTarget(database: ResolvedDrizzleDatabaseConfig, options: MigrationPlanOptions, file?: string) {
  if (database.dialect !== "postgresql") return resolveSqliteTarget(database, options)
  const { env } = options
  const url = database.connection?.url
  if (database.driver !== "supabase" && database.driver !== "pglite" && !resolveConfigValue(url, env)?.trim() && !env.PGHOST?.trim() && !env.PGDATABASE?.trim()) {
    if (url !== undefined || (file && !readDatabaseDefinitionOmitsConnectionUrl(file))) {
      const names = unsetConfigValueEnvNames(url, env)
      const needs = `a value for \`connection.url\`${names.length ? ` (${names.join(" or ")})` : ""} or a Postgres destination in PGHOST or PGDATABASE`
      throw databaseErrorDiagnostics.DATABASE_MISSING_CONNECTION({ database: database.name, needs })
    }
  }
  return resolvePostgresTarget(database, options)
}

function isMemorySqliteUrl(url: string): boolean {
  return url === ":memory:"
    || /^file:(?::memory:|memory:|\/\/(?:localhost\/)?(?::memory:|memory:))/i.test(url)
}

export function describeTarget(target: MigrationTarget, projectRoot: string): string {
  switch (target.kind) {
    case "d1-http":
      return target.proxy
        ? `D1 HTTP proxy ${withoutCredentials(target.proxy.url ?? "")}`
        : `Cloudflare D1 ${target.databaseId ?? "(no database id)"} over HTTP`
    case "libsql":
      return `libSQL ${withoutCredentials(target.url)}`
    case "local":
      return `local SQLite ${withinProject(target.path, projectRoot)}`
    case "pglite":
      return `PGlite ${withinProject(target.path, projectRoot)}`
    case "postgres":
      return target.url ? `Postgres ${withoutCredentials(target.url)}` : "Postgres from the PG* environment variables"
  }
}

function withinProject(path: string, projectRoot: string) {
  return path.startsWith(`${projectRoot}/`) ? path.slice(projectRoot.length + 1) : path
}

export function withoutCredentials(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`
  }
  catch {
    return "(invalid URL)"
  }
}

interface SqliteLedgers {
  drizzle?: { named: boolean, rows: LedgerRow[] }
  identities?: ReadonlyMap<string, string>
  recorded: Array<{ names: string[], table: string }>
}

async function withSqliteClient<T>(target: Extract<MigrationTarget, { kind: "libsql" | "local" }>, run: (client: LibsqlClient) => Promise<T>): Promise<T> {
  const { createClient } = await import("@libsql/client")
  const client = createClient(target.kind === "local" ? { url: `file:${target.path}` } : { authToken: target.authToken, url: target.url })
  try {
    return await run(client)
  }
  finally {
    client.close()
  }
}

async function readSqliteLedgers(client: LibsqlClient, recordedTables: readonly string[]): Promise<SqliteLedgers> {
  const candidates = [sqliteMigrationsTable, hubMigrationIdentitiesTable, ...recordedTables]
  const existing = await client.execute({ args: candidates, sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${candidates.map(() => "?").join(", ")})` })
  const tables = new Set(existing.rows.map(row => String(row.name)))
  const ledgers: SqliteLedgers = { recorded: [] }
  if (tables.has(hubMigrationIdentitiesTable)) {
    const result = await client.execute(`SELECT name, tag FROM ${hubMigrationIdentitiesTable}`)
    ledgers.identities = new Map(result.rows.map(row => [String(row.name), String(row.tag)]))
  }
  if (tables.has(sqliteMigrationsTable)) {
    const result = await client.execute(`SELECT * FROM ${sqliteMigrationsTable}`)
    ledgers.drizzle = { named: result.columns.includes("name"), rows: result.rows.map(row => toLedgerRow({ ...row })) }
  }
  for (const table of recordedTables) {
    if (!tables.has(table)) continue
    const result = await client.execute(`SELECT name FROM ${quoteIdentifier(table)}`)
    ledgers.recorded.push({ names: result.rows.map(row => String(row.name)), table })
  }
  return ledgers
}

function drizzleLedgerProblem(match: LedgerMatch, migrationsDir: string): string | undefined {
  const problem = ledgerUpgradeProblem(match)
  if (problem) return problem
  if (match.unmatched.length) {
    return `Its Drizzle Kit 0.x migrations table has ${match.unmatched.length} row(s) (id ${match.unmatched.join(", ")}) that match no migration folder in ${migrationsDir}, so Drizzle 1.0 cannot upgrade it. Restore the missing folders, or give each Definition its own database.`
  }
  return undefined
}

interface SqliteLedgerMatch {
  adopted: Map<string, string>
  applied: Set<string>
  match: LedgerMatch
  renamed: Map<string, string>
}

function matchSqliteLedgers(ledgers: SqliteLedgers, entries: readonly MigrationEntry[], database: ResolvedDrizzleDatabaseConfig): SqliteLedgerMatch | { problem: string } {
  const { migrationsDir } = database
  const rows = ledgers.drizzle?.rows ?? []
  const match = matchLedger(rows, entries)
  const problem = drizzleLedgerProblem(match, migrationsDir)
  if (problem) return { problem }
  const { applied } = match
  const renamed = matchRenamedRows(rows, entries, applied)
  const adopted = matchSqliteRecordedHistory(entries, new Set([...applied, ...renamed.keys()]), ledgers.recorded, () => listD1Migrations(migrationsDir), database.name, database.cloudflare?.migrationsTable === hubMigrationsTable, ledgers.identities)
  if ("problem" in adopted) return adopted
  for (const tag of renamed.keys()) adopted.set(tag, sqliteMigrationsTable)
  return { adopted, applied, match, renamed }
}

interface CliPostgresClient extends PostgresMigrationClient {
  end: () => Promise<unknown>
}

function requireProjectDriver(name: "drizzle-orm" | "pg" | "postgres", projectRoot: string, entry: string = name): unknown {
  try {
    return createRequire(join(projectRoot, "package.json"))(entry)
  }
  catch (error) {
    throw databaseErrorDiagnostics.DATABASE_POSTGRES_DRIVER_MISSING({ cause: error, name })
  }
}

function readPostgresServerOptions(env: NodeJS.ProcessEnv) {
  return {
    database: env.PGDATABASE,
    host: env.PGHOST,
    password: env.PGPASSWORD,
    port: env.PGPORT ? Number(env.PGPORT) : undefined,
    user: env.PGUSERNAME ?? env.PGUSER,
  }
}

/** Opens a postgres.js client for the CLI with `connection.url` or the PG* variables, like the generated Kit config. The CLI needs sessions, so it skips Supabase's transaction pooler. */
export function connectPostgres(target: { url?: string }, projectRoot: string, env: NodeJS.ProcessEnv): postgres.Sql {
  const commonJsOrEsmNamespace = requireProjectDriver("postgres", projectRoot) as typeof postgres | { default: typeof postgres }
  const connect = typeof commonJsOrEsmNamespace === "function" ? commonJsOrEsmNamespace : commonJsOrEsmNamespace.default
  const options = { connect_timeout: 10, max: 1, onnotice: () => {} }
  return target.url ? connect(supabaseSessionUrl(target.url), options) : connect({ ...readPostgresServerOptions(env), ...options })
}

function connectMigrationPostgres(target: { url?: string }, projectRoot: string, env: NodeJS.ProcessEnv, driver?: string): CliPostgresClient {
  if (driver === "node-postgres") {
    const { Pool } = requireProjectDriver("pg", projectRoot) as typeof import("pg")
    const pool = new Pool({ ...readPostgresServerOptions(env), ...target.url ? { connectionString: target.url } : {}, connectionTimeoutMillis: 10_000, max: 1 })
    return { ...toPostgresMigrationClient(pool), end: () => pool.end() }
  }
  if (driver === "drizzle-postgres") {
    const { createPool } = requireProjectDriver("drizzle-orm", projectRoot, "drizzle-orm/postgres/client/node") as typeof import("drizzle-orm/postgres/client/node")
    const pool = createPool({ ...drizzlePostgresPoolOptions(target.url, env), connectTimeout: 10_000, max: 1 })
    return { ...toDrizzlePostgresMigrationClient(pool), end: () => pool.end() }
  }
  const sql = connectPostgres(target, projectRoot, env)
  return { begin: run => sql.begin(run), end: () => sql.end({ timeout: 5 }), reserve: () => sql.reserve(), unsafe: (query, parameters) => sql.unsafe(query, parameters) }
}

async function readPostgresLedger(sql: PostgresMigrationSql, scope: PostgresLedgerScope): Promise<LedgerRow[]> {
  if (await findPostgresLedger(sql, scope) !== "found") return []
  return Array.from(await sql.unsafe(`select * from ${postgresLedgerTable(scope.schema)}`)).map(row => toLedgerRow(row))
}

function requireProjectPglite(projectRoot: string): typeof import("@electric-sql/pglite").PGlite {
  return (createRequire(join(projectRoot, "package.json"))("@electric-sql/pglite") as typeof import("@electric-sql/pglite")).PGlite
}

function connectMigrationPglite(path: string, projectRoot: string, database: ResolvedDrizzleDatabaseConfig): CliPostgresClient {
  let PGlite: typeof import("@electric-sql/pglite").PGlite
  try {
    PGlite = requireProjectPglite(projectRoot)
  }
  catch (error) {
    throw databaseErrorDiagnostics.DATABASE_PGLITE_NOT_INSTALLED({ cause: error, database: database.name, reason: database.driver === "pglite" ? "driver" : "no-connection" })
  }
  mkdirSync(dirname(path), { recursive: true })
  const client = new PGlite(path)
  return { ...toPgliteMigrationClient(client), end: () => client.close() }
}

export type MigrationPlanResult = Result<MigrationPlan, MigrationPlanErrorCode>

function migrationCheckError(database: ResolvedDrizzleDatabaseConfig, error: unknown): MigrationPlanResult {
  if (databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED.is(error)
    || databaseErrorDiagnostics.DATABASE_MISSING_CONNECTION.is(error)
    || databaseErrorDiagnostics.DATABASE_MIGRATION_LEDGER_MISPLACED.is(error)
    || databaseErrorDiagnostics.DATABASE_MIGRATION_SCHEMA_CONFLICT.is(error)
    || databaseErrorDiagnostics.DATABASE_MIGRATION_SCHEMA_DENIED.is(error)
    || databaseErrorDiagnostics.DATABASE_MIGRATION_SCHEMA_MISSING.is(error)) return [error, undefined]
  const problem = error instanceof Error ? error.message : String(error)
  return [databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ cause: error, database: database.name, problem }), undefined]
}

function buildMigrationPlan(database: ResolvedDrizzleDatabaseConfig, target: MigrationTarget, options: MigrationPlanOptions, entries: MigrationEntry[], applied: ReadonlySet<string>, adopted: ReadonlyMap<string, string>): MigrationPlan {
  const pending = entries
    .filter(entry => !applied.has(entry.tag) && !adopted.has(entry.tag))
    .map(entry => readPendingMigration(database.migrationsDir, entry.tag, entries, database.dialect))
  return {
    adopted: [...adopted].map(([name, from]) => ({ from, name })),
    applied: entries.length - pending.length,
    database: database.name,
    pending: withoutNewTableDataLoss(pending, database.dialect),
    target: describeTarget(target, options.projectRoot),
  }
}

export async function readPostgresMigrationPlans(databases: ResolvedDrizzleDatabaseConfig[], options: MigrationPlanOptions): Promise<Map<string, MigrationPlanResult>> {
  const plans = new Map<string, MigrationPlanResult>()
  const targets: Array<{ client: CliPostgresClient, createSchema?: boolean, database: ResolvedDrizzleDatabaseConfig, entries: MigrationEntry[], key?: string, target: MigrationTarget }> = []
  try {
    for (const database of databases) {
      try {
        const target = resolvePostgresTarget(database, options)
        const entries = readMigrations(database.migrationsDir, database.name)
        const planEmpty = () => plans.set(database.name, [undefined, buildMigrationPlan(database, target, options, entries, new Set(), new Map())])
        if (!entries.length) {
          planEmpty()
          continue
        }
        if (target.kind === "postgres") {
          const client = connectMigrationPostgres(target, options.projectRoot, options.env, database.driver)
          targets.push({ client, database, entries, target })
          continue
        }
        let PGlite: typeof import("@electric-sql/pglite").PGlite
        try {
          PGlite = requireProjectPglite(options.projectRoot)
        }
        catch (error) {
          const serverFix = database.driver === "pglite" ? 'Remove `driver: "pglite"` and set `connection.url`' : "Set `connection.url`"
          throw databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ cause: error, database: database.name, problem: `It runs on PGlite, but the project cannot load \`@electric-sql/pglite\`. ${serverFix} to migrate a Postgres server, or install PGlite with \`pnpm add -D @electric-sql/pglite\`.` })
        }
        if (!existsSync(target.path)) {
          planEmpty()
          continue
        }
        const db = new PGlite(target.path)
        const client = { ...toPgliteMigrationClient(db), end: () => db.close() }
        targets.push({ client, createSchema: true, database, entries, key: `pglite:${target.path}`, target })
      }
      catch (error) {
        plans.set(database.name, migrationCheckError(database, error))
      }
    }
    for (const group of await groupPostgresTargets(targets)) {
      const { client, createSchema, database } = group[0]!
      try {
        const migrations = group.flatMap(({ entries }) => entries)
        const schema = database.migrationsSchema
        const rows = await readPostgresLedger(client, { createSchema, database: database.name, schema })
        const match = matchLedger(rows, migrations)
        const problem = drizzleLedgerProblem(match, database.migrationsDir)
        if (problem) throw databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ database: database.name, problem })
        const history = await reconcilePostgresHistory(client, group.map(({ database, entries }) => ({ name: database.name, tags: entries.map(entry => entry.tag) })), match.applied, schema)
        const misplaced = await findMisplacedMigrations(client, { migrations, pending: migrations.filter(entry => !match.applied.has(entry.tag) && !history.adopted.includes(entry.tag)), schema })
        if (misplaced.exact.length || misplaced.unverified.length) throw misplacedLedgerError(database.name, schema!, migrations, misplaced, rows.length + history.adopted.length)
        for (const { database, target, entries } of group) {
          const adopted = new Map(entries.filter(entry => history.adopted.includes(entry.tag)).map(entry => [entry.tag, hubMigrationsTable]))
          const plan = buildMigrationPlan(database, target, options, entries, match.applied, adopted)
          if (database === group[0]!.database && history.unmatched.length) plan.unmatched = history.unmatched.map(name => ({ from: hubMigrationsTable, name }))
          plans.set(database.name, [undefined, plan])
        }
      }
      catch (error) {
        for (const { database } of group) plans.set(database.name, migrationCheckError(database, error))
      }
    }
  }
  catch (error) {
    for (const { database } of targets) plans.set(database.name, migrationCheckError(database, error))
  }
  finally {
    await Promise.all(targets.map(async ({ client, database }) => {
      try {
        await client.end()
      }
      catch (error) {
        if (!plans.get(database.name)?.[0]) plans.set(database.name, migrationCheckError(database, error))
      }
    }))
  }
  return plans
}

/**
 * Lists the migrations that `vitehub database migrate` would apply to one database, with their statements that lose data.
 * It reads the Drizzle migrations table, or Wrangler's `d1_migrations` table for D1 HTTP, and changes nothing.
 */
export async function readMigrationPlan(
  database: ResolvedDrizzleDatabaseConfig,
  options: MigrationPlanOptions,
): Promise<MigrationPlanResult> {
  const fail: CheckFailure = (problem, cause) => databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ cause, database: database.name, problem })
  try {
    if (database.dialect === "postgresql") return (await readPostgresMigrationPlans([database], options)).get(database.name)!
    const target = resolveSqliteTarget(database, options)
    if (!target) {
      const url = resolveConfigValue(database.connection?.url, options.env)?.trim()
      const problem = url
        ? "It uses an in-memory SQLite URL, which a separate migration process cannot inspect. Use a file-backed SQLite URL."
        : "It has no `connection.url`."
      return [databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ database: database.name, problem }), undefined]
    }
    const entries = readMigrations(database.migrationsDir, database.name, { flat: target.kind === "d1-http" })
    if (target.kind === "d1-http") {
      const query = createD1Query(target, fail, options.fetch)
      const ledger = await readD1Ledger(query, database, entries)
      const pending = listD1Migrations(database.migrationsDir)
        .filter(file => !ledger.applied.has(file.name))
        .map(file => readPendingMigration(database.migrationsDir, file.tag, entries, database.dialect))
      const adopted = ledger.adopted.map(migration => ({ from: migration.from, name: migration.tag }))
      const checked = withoutNewTableDataLoss(pending)
      const accepted = await withoutEmptyDatabaseDataLoss(checked, () => isEmptySqlite(query, [ledger.table], true))
      const d1BatchThrough = accepted === checked ? undefined : pending.findLast(file => file.dataLoss.length)?.name
      return [undefined, { adopted, applied: ledger.applied.size, ...d1BatchThrough && { d1BatchThrough }, database: database.name, pending: accepted, target: describeTarget(target, options.projectRoot) }]
    }
    const missing = target.kind === "local" && !existsSync(target.path)
    const ledgers = !entries.length || missing
      ? { recorded: [] }
      : await withSqliteClient(target, client => readSqliteLedgers(client, recordedLedgerTables(database.cloudflare?.migrationsTable)))
    const match = matchSqliteLedgers(ledgers, entries, database)
    if ("problem" in match) return [databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ database: database.name, problem: match.problem }), undefined]
    const plan = buildMigrationPlan(database, target, options, entries, match.applied, match.adopted)
    const pending = await withoutEmptyDatabaseDataLoss(plan.pending, async () => missing || await withSqliteClient(target, client => isEmptySqlite(async sql => (await client.execute(sql)).rows, [database.cloudflare?.migrationsTable])))
    return [undefined, { ...plan, pending, ...pending !== plan.pending && { requiresEmptySqlite: true } }]
  }
  catch (error) {
    return migrationCheckError(database, error)
  }
}

/**
 * Records the applied migrations that only another ledger lists in Drizzle's ledger of a SQLite or libSQL database,
 * so Drizzle Kit does not run them again. A Drizzle Kit 0.x ledger gets the upgrade of Drizzle 1.0 first, so the new
 * rows have names and cannot change how Drizzle matches the old ones. A renamed folder renames its row. Returns the
 * error when the check fails.
 */
export async function adoptSqliteMigrations(
  database: ResolvedDrizzleDatabaseConfig,
  options: MigrationPlanOptions,
  onAdopted: (migration: AdoptedMigration) => void,
): Promise<unknown> {
  const target = resolveSqliteTarget(database, options)
  if (target?.kind !== "local" && target?.kind !== "libsql") return
  if (target.kind === "local" && !existsSync(target.path)) return
  try {
    const entries = readMigrations(database.migrationsDir, database.name)
    if (!entries.length) return
    await withSqliteClient(target, async (client) => {
      const ledgers = await readSqliteLedgers(client, recordedLedgerTables(database.cloudflare?.migrationsTable))
      const match = matchSqliteLedgers(ledgers, entries, database)
      if ("problem" in match) throw databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ database: database.name, problem: match.problem })
      if (!match.adopted.size) return
      const appliedAt = new Date().toISOString()
      await client.batch([
        ...!ledgers.drizzle
          ? [createSqliteMigrationsTable]
          : ledgers.drizzle.named ? [] : ledgerUpgradeStatements(sqliteMigrationsTable, match.match),
        ...entries.filter(entry => match.adopted.has(entry.tag)).map(entry => match.renamed.has(entry.tag)
          ? { args: [entry.tag, entry.when, match.renamed.get(entry.tag)!], sql: `UPDATE ${sqliteMigrationsTable} SET "name" = ?, "created_at" = ? WHERE "name" = ?` }
          : { args: [entry.hash, entry.when, entry.tag, appliedAt], sql: `INSERT INTO ${sqliteMigrationsTable} ("hash", "created_at", "name", "applied_at") VALUES (?, ?, ?, ?)` }),
      ], "write")
      for (const [name, from] of match.adopted) onAdopted({ from, name })
    })
  }
  catch (error) {
    return error
  }
}

/** Runs the SQLite migrations in process when a migration needs statement splitting or an empty database. */
export async function migrateSplitSqlite(
  database: ResolvedDrizzleDatabaseConfig,
  options: MigrationPlanOptions,
  check: () => Promise<boolean>,
  onApplied: (name: string) => void,
  requiresEmpty = false,
): Promise<number | undefined> {
  const target = resolveSqliteTarget(database, options)
  if (target?.kind !== "local" && target?.kind !== "libsql") return
  const scripts = readMigrations(database.migrationsDir, database.name).map(entry => {
    const sql = readFileSync(migrationSqlFile(database.migrationsDir, entry.tag), "utf8")
    return { ...entry, sql, needsSplit: addStatementBreakpoints(sql) !== sql }
  })
  if (!requiresEmpty && !scripts.some(script => script.needsSplit)) return

  return await withSqliteClient(target, async (client) => {
    const ledgers = await readSqliteLedgers(client, recordedLedgerTables(database.cloudflare?.migrationsTable))
    const match = matchSqliteLedgers(ledgers, scripts, database)
    if ("problem" in match) throw databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ database: database.name, problem: match.problem })
    const pending = scripts.filter(script => !match.applied.has(script.tag) && !match.adopted.has(script.tag))
    if (!requiresEmpty && !pending.some(script => script.needsSplit)) return
    if (!await check()) return 1
    const guard = requiresEmpty ? await emptySqliteGuard(async sql => (await client.execute(sql)).rows, [database.cloudflare?.migrationsTable]) : undefined
    if (requiresEmpty && (pending.length !== scripts.length || !guard)) {
      throw databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ database: database.name, problem: "Could not confirm that the database is still empty. Run the migration check again." })
    }

    const appliedAt = new Date().toISOString()
    await client.migrate([
      ...guard ? [guard] : [],
      ...!ledgers.drizzle ? [createSqliteMigrationsTable] : ledgers.drizzle.named ? [] : ledgerUpgradeStatements(sqliteMigrationsTable, match.match),
      ...pending.flatMap(script => [
        ...migrationParts(script.sql, "sqlite"),
        { args: [script.hash, script.when, script.tag, appliedAt], sql: `INSERT INTO ${sqliteMigrationsTable} ("hash", "created_at", "name", "applied_at") VALUES (?, ?, ?, ?)` },
      ]),
    ])
    for (const script of pending) onApplied(script.tag)
    return 0
  })
}

/**
 * Applies the pending migrations of a D1 HTTP database with Wrangler's ledger, so `wrangler d1 migrations apply` and
 * `vitehub database migrate` agree on what is applied. Returns the error, or a problem message, when a migration does not apply.
 */
export async function migrateD1Http(
  database: ResolvedDrizzleDatabaseConfig,
  options: MigrationPlanOptions,
  onApplied: (name: string) => void,
  onAdopted: (migration: AdoptedMigration) => void,
  batchThrough?: string,
): Promise<unknown> {
  const target = resolveSqliteTarget(database, options)
  if (target?.kind !== "d1-http") return `The database "${database.name}" does not use D1 HTTP.`
  try {
    const query = createD1Query(target, problem => databaseErrorDiagnostics.DATABASE_D1_MIGRATION_FAILED({ database: database.name, problem }), options.fetch)
    const ledger = await readD1Ledger(query, database, readMigrations(database.migrationsDir, database.name, { flat: true }))
    const guard = batchThrough ? await emptySqliteGuard(query, [ledger.table], true, ledger.table) : undefined
    if (batchThrough && (ledger.applied.size || !guard)) {
      return "Could not confirm that the D1 database is still empty. Run the migration check again."
    }
    await applyD1Migrations(query, ledger, database.migrationsDir, onApplied, migration => onAdopted({ from: migration.from, name: migration.tag }), batchThrough, guard)
  }
  catch (error) {
    return error
  }
}

/**
 * Applies the pending migrations of the Postgres databases with the runtime's `migratePostgres()`, the one that a server
 * runs on start. It holds the same advisory lock, so `vitehub database migrate` and a starting server never migrate at the
 * same time, and Definitions on one Postgres database migrate together. A PGlite folder migrates the same way, and gets
 * the same ledger rows as `drizzle-kit migrate`. Returns the error when the migrations do not apply.
 */
export async function migratePostgresDatabases(
  databases: ResolvedDrizzleDatabaseConfig[],
  options: MigrationPlanOptions & { allowDataLoss: boolean },
  log: (message: string) => void,
): Promise<unknown> {
  const clients: CliPostgresClient[] = []
  try {
    const targets = databases.map((database): PostgresTarget => {
      const target = resolvePostgresTarget(database, options)
      const migrations = readStartMigrations(database.migrationsDir, database.dialect)
      const client = target.kind === "pglite"
        ? connectMigrationPglite(target.path, options.projectRoot, database)
        : connectMigrationPostgres(target, options.projectRoot, options.env, database.driver)
      clients.push(client)
      return { client, database: { migrations, migrationsSchema: database.migrationsSchema, name: database.name, ...database.driver === "supabase" && { supabase: true } }, ...target.kind === "pglite" && { createSchema: true, key: `pglite:${target.path}` } }
    })
    await migratePostgres(targets, { allowDataLoss: options.allowDataLoss, log })
  }
  catch (error) {
    return error
  }
  finally {
    await Promise.all(clients.map(client => client.end()))
  }
}
