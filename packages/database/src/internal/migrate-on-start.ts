import { join, resolve } from "pathe"

import { existsSync, readdirSync, readFileSync } from "node:fs"

import { readDatabaseDefinitionConnectionIsStatic } from "../config.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { resolveCloudflareD1BindingName } from "./cloudflare-config.ts"
import { listD1Migrations, recordD1MigrationNames } from "./d1-migrations.ts"
import { readMigrationsWithSql, readPendingMigration } from "./migration-journal.ts"
import { readOldMigrationsLayout } from "./migrations-layout.ts"

import type { MigrationEntry, PendingMigrationReadContext } from "./migration-journal.ts"
import type { DataLossApproval, MigrationBackup, ShippedDatabaseMigrations, StartMigration } from "../runtime/migrate-on-start.ts"
import type { DatabaseDialect, DatabaseIntegrationOptions, MigrationBackupOptions, ResolvedDBViteConfig } from "../types.ts"

/** The Nitro plugin that applies migrations at boot, relative to the Database project root. */
export const migrateOnStartPluginFile = ".vitehub/nitro/database/migrate-on-start.mjs"

export interface MigrateOnStartSettings {
  allowDataLoss: DataLossApproval
  backup?: MigrationBackup
  /** The app set `migrateOnStart`. Without it, a Node build migrates its Postgres databases and local SQLite files on start. */
  explicit: boolean
}

/** `false` turns migrate on start off. Unset turns it on for Postgres databases and local SQLite files. */
export function resolveMigrateOnStart(options: false | Pick<DatabaseIntegrationOptions, "migrateOnStart"> | undefined): MigrateOnStartSettings | undefined {
  if (options === false) return
  const value = options?.migrateOnStart
  if (value === false) return
  if (value === undefined) return { allowDataLoss: false, explicit: false }
  if (value === true) return { allowDataLoss: false, explicit: true }
  const backup = resolveMigrationBackup(value.backup)
  return { allowDataLoss: value.allowDataLoss ?? false, ...backup && { backup }, explicit: true }
}

function resolveMigrationBackup(value: boolean | MigrationBackupOptions | undefined): MigrationBackup | undefined {
  if (!value) return
  if (value === true) return { keep: 3 }
  const keep = value.keep ?? 3
  if (!Number.isInteger(keep) || keep < 1) {
    throw databaseErrorDiagnostics.DATABASE_MIGRATION_BACKUP_UNSUPPORTED({ problem: `\`keep\` is ${JSON.stringify(keep)}, and must be a whole number of 1 or more.` })
  }
  return { ...value.dir && { dir: value.dir }, keep }
}

/**
 * Returns the databases that the server migrates when it starts. An explicit `migrateOnStart` takes every database and
 * fails the build when one cannot migrate in the server process. The default takes the Postgres databases and the SQLite
 * databases with a literal `file:` URL of a build whose host is known to be Node, and nothing when the host is another
 * one or unknown. `selectLocalStartDatabases()` returns the SQLite databases whose URL is known only at runtime.
 */
export function selectMigrateOnStartDatabases(config: ResolvedDBViteConfig | undefined, settings: MigrateOnStartSettings, host: string | undefined): string[] {
  if (settings.explicit) {
    assertMigrateOnStartSupported(host)
    if (settings.backup) assertMigrationBackupSupported(config)
    return config?.databaseNames ?? []
  }
  if (!config || host !== "node") return []
  return config.databaseNames.filter((name) => {
    const database = config.databases[name]!
    return database.dialect === "postgresql" || (isLocalSqliteFile(database) && hasStaticConnection(config, name))
  })
}

/**
 * Returns the SQLite databases that the default migrates on a Node start only when their client opens a file on this
 * machine. Their URL is known only at runtime, such as `env({ default: "file:..." })`, so the build cannot tell a local
 * file from remote libSQL. The server checks the client when it starts and skips remote libSQL. An explicit
 * `migrateOnStart` returns nothing here, because `selectMigrateOnStartDatabases()` already takes every database.
 */
export function selectLocalStartDatabases(config: ResolvedDBViteConfig | undefined, settings: MigrateOnStartSettings, host: string | undefined): string[] {
  if (settings.explicit || !config || host !== "node") return []
  return config.databaseNames.filter((name) => {
    const database = config.databases[name]!
    if (database.dialect !== "sqlite" || database.cloudflare?.http) return false
    return typeof database.connection?.url !== "string" || !hasStaticConnection(config, name)
  })
}

function hasStaticConnection(config: ResolvedDBViteConfig, name: string) {
  return (config.definitions ?? []).every(definition => definition.name !== name || readDatabaseDefinitionConnectionIsStatic(definition.handler))
}

/**
 * Returns the databases that the development server migrates when it starts. The server checks each client and skips
 * the databases that are not on this machine, so this list leaves out only D1 over HTTP.
 */
export function selectDevMigrateOnStartDatabases(config: ResolvedDBViteConfig | undefined): string[] {
  if (!config) return []
  return config.databaseNames.filter(name => !config.databases[name]!.cloudflare?.http)
}

function isLocalSqliteFile(database: ResolvedDBViteConfig["databases"][string]) {
  const url = database.connection?.url
  return database.dialect === "sqlite" && !database.cloudflare?.http && typeof url === "string" && /^file:/i.test(url.trim())
}

interface RenderMigrateOnStartOptions {
  databases: string[]
  localDatabases?: string[]
  dev?: boolean
  postgresServers?: boolean
  registryImport: string
  migrationsImport: string
  runtimeImport: string
}

/**
 * Renders the module of migrations that the server build ships, for the start plugin and `ensureMigrations()`. The
 * migrations are read now, so the server output does not need the migrations folder. A folder that cannot be read
 * fails only the call that needs it, so a build that never migrates in the server does not fail. `unsupported` marks a
 * build that cannot apply migrations in the server, such as one for a hosted provider. That build still ships the
 * ledger entries and the statements needed to check pending migrations for data loss.
 */
export function renderShippedMigrationsModule(config: ResolvedDBViteConfig | undefined, settings: Pick<MigrateOnStartSettings, "allowDataLoss" | "backup"> | undefined, unsupported?: string, wranglerTables?: ReadonlyMap<string, string>): string {
  const databases: Record<string, ShippedDatabaseMigrations | { fix?: string, problem: string }> = {}
  const statusOnly = Boolean(unsupported)
  for (const name of config?.databaseNames ?? []) {
    const database = readShippedDatabaseMigrations(config!, name, false, statusOnly)
    if (!database) continue
    if (statusOnly && !("problem" in database)) {
      const binding = config!.databases[name]?.cloudflare?.binding ?? config!.definitionDefaults.cloudflareProjections[name]?.binding
      const table = database.sqliteHistory?.table ?? wranglerTables?.get(resolveCloudflareD1BindingName(name, binding))
      if (database.sqliteHistory && table !== undefined) database.sqliteHistory.table = table
    }
    databases[name] = database
  }
  return `export default ${JSON.stringify({ allowDataLoss: settings?.allowDataLoss ?? false, ...settings?.backup && { backup: settings.backup }, databases, ...unsupported && { unsupported } })}\n`
}

/**
 * Renders a Nitro plugin that applies each database's pending migrations before the server handles requests. It shares
 * the run of `ensureMigrations()`, so a later call in the same process finds the migrations applied. Returns `undefined`
 * when no database has migrations.
 */
export function renderMigrateOnStartPlugin(config: ResolvedDBViteConfig, options: RenderMigrateOnStartOptions): string | undefined {
  const databases = options.databases.filter(name => hasMigrations(config, name, !options.dev))
  const localDatabases = options.dev ? [] : (options.localDatabases ?? []).filter(name => !databases.includes(name) && hasMigrations(config, name, false))
  if (!databases.length && !localDatabases.length) return
  if (options.dev) {
    return [
      `import { databases } from ${JSON.stringify(options.registryImport)}`,
      `import { ensureLocalDatabaseMigrations } from ${JSON.stringify(options.runtimeImport)}`,
      `import migrations from ${JSON.stringify(options.migrationsImport)}`,
      "",
      `export default () => ensureLocalDatabaseMigrations({ databases, load: async () => migrations }, ${JSON.stringify(databases)}${options.postgresServers ? ", { postgresServers: true }" : ""})`,
      "",
    ].join("\n")
  }
  return [
    `import { databases } from ${JSON.stringify(options.registryImport)}`,
    `import { ensureStartDatabaseMigrations } from ${JSON.stringify(options.runtimeImport)}`,
    `import migrations from ${JSON.stringify(options.migrationsImport)}`,
    "",
    "// Nitro imports plugins before it listens, so the server handles requests only after this finishes.",
    "// A failed migration rejects this import, and the server stops before it listens.",
    "// The prerender server runs during the build and must not migrate the runtime database.",
    `if (!import.meta.prerender) await ensureStartDatabaseMigrations({ databases, load: async () => migrations }, ${JSON.stringify(databases)}, ${JSON.stringify(localDatabases)})`,
    "",
    "export default () => {}",
    "",
  ].join("\n")
}

/** Fails the build when the server cannot migrate its databases. `host` is `undefined` or `node` for Node. */
export function assertMigrateOnStartSupported(host: string | undefined) {
  if (host && host !== "node") {
    throw databaseErrorDiagnostics.DATABASE_MIGRATE_ON_START_UNSUPPORTED({ problem: `The build targets ${host}.` })
  }
}

function assertMigrationBackupSupported(config: ResolvedDBViteConfig | undefined) {
  for (const name of config?.databaseNames ?? []) {
    const database = config!.databases[name]!
    if (database.dialect === "postgresql") {
      throw databaseErrorDiagnostics.DATABASE_MIGRATION_BACKUP_UNSUPPORTED({ database: name, problem: "It is a Postgres database." })
    }
    if (database.cloudflare?.http) {
      throw databaseErrorDiagnostics.DATABASE_MIGRATION_BACKUP_UNSUPPORTED({ database: name, problem: "It uses Cloudflare D1 over HTTP." })
    }
    const url = database.connection?.url
    if (typeof url === "string" && (url === ":memory:" || /^(?:libsql|https?|wss?):/i.test(url))) {
      throw databaseErrorDiagnostics.DATABASE_MIGRATION_BACKUP_UNSUPPORTED({ database: name, problem: url === ":memory:" ? "It is in memory." : "It uses remote libSQL." })
    }
  }
}

/** Reads the migration folders with the name, hash and timestamp that Drizzle's ledger stores. */
export function readStartMigrations(
  migrationsDir: string,
  dialect: DatabaseDialect,
  database?: string,
  options: { skipDataLoss?: boolean } = {},
): StartMigration[] {
  const { entries, sqlByTag } = readMigrationsWithSql(migrationsDir, database)
  return startMigrationsFromEntries(migrationsDir, entries, dialect, {
    entryIndex: new Map(entries.map((entry, index) => [entry.tag, index])),
    skipDataLoss: options.skipDataLoss,
    snapshots: new Map(),
    sqlByTag,
  })
}

function startMigrationsFromEntries(
  migrationsDir: string,
  entries: readonly MigrationEntry[],
  dialect: DatabaseDialect,
  context?: PendingMigrationReadContext,
): StartMigration[] {
  return entries.map((entry) => {
    const { dataLoss, noTransaction, statements } = readPendingMigration(migrationsDir, entry.tag, entries, dialect, context)
    return { dataLoss, hash: entry.hash, name: entry.tag, ...noTransaction && { noTransaction }, statements, when: entry.when }
  })
}

function hasDatabaseMigrations(config: ResolvedDBViteConfig, name: string): boolean {
  const database = config.databases[name]!
  const migrationsDir = resolve(config.rootDir, database.migrationsDir)
  if (!existsSync(migrationsDir)) return false
  const flat = Boolean(database.cloudflare?.http)
  const layout = readOldMigrationsLayout(migrationsDir, { existsSync, readdirSync })
  if (layout && !(layout === "flat" && flat)) throw databaseErrorDiagnostics.DATABASE_MIGRATIONS_OLD_LAYOUT({ database: name, dir: migrationsDir, layout })
  const mayUseD1 = database.dialect === "sqlite" && Boolean(database.cloudflare || config.definitionDefaults?.cloudflareProjections[name]?.resource === "opaque")
  const dirEntries = readdirSync(migrationsDir, { withFileTypes: true })
  let hasFolders = false
  for (const entry of dirEntries) {
    if (!entry.isDirectory()) continue
    const sqlFile = join(migrationsDir, entry.name, "migration.sql")
    if (existsSync(sqlFile)) {
      hasFolders = true
    }
    else if (/^\d{14}_/.test(entry.name)) {
      readFileSync(sqlFile, "utf8")
    }
  }
  if (mayUseD1) return hasFolders || listD1Migrations(migrationsDir).length > 0
  return hasFolders
}

function hasMigrations(config: ResolvedDBViteConfig, name: string, strict: boolean): boolean {
  try {
    return hasDatabaseMigrations(config, name)
  }
  catch (error) {
    if (strict) throw error
    return true
  }
}

function readShippedDatabaseMigrations(config: ResolvedDBViteConfig, name: string, strict: boolean, statusOnly = false): ShippedDatabaseMigrations | { fix?: string, problem: string } | undefined {
  try {
    return readDatabaseMigrations(config, name, statusOnly)
  }
  catch (error) {
    if (strict) throw error
    const fix: unknown = Reflect.get(Object(error), "fix")
    return { ...typeof fix === "string" && { fix }, problem: error instanceof Error ? error.message : String(error) }
  }
}

function statusEntries<T extends Pick<StartMigration, "dataLoss" | "statements">, U>(entries: T[], identity: (entry: T) => U) {
  const lastRisk = entries.findLastIndex(entry => entry.dataLoss.length > 0)
  return entries.map((entry, index) => {
    const metadata = identity(entry)
    return index > lastRisk ? metadata : { ...metadata, dataLoss: entry.dataLoss, statements: entry.statements }
  })
}

function readDatabaseMigrations(config: ResolvedDBViteConfig, name: string, statusOnly = false): ShippedDatabaseMigrations | undefined {
  const database = config.databases[name]!
  const migrationsDir = resolve(config.rootDir, database.migrationsDir)
  const mayUseD1 = database.dialect === "sqlite" && (database.cloudflare || config.definitionDefaults?.cloudflareProjections[name]?.resource === "opaque")
  const { entries, sqlByTag } = readMigrationsWithSql(migrationsDir, name, { flat: Boolean(database.cloudflare?.http) })
  const context: PendingMigrationReadContext = {
    entryIndex: new Map(entries.map((entry, index) => [entry.tag, index])),
    snapshots: new Map(),
    sqlByTag,
  }
  const fullMigrations = statusOnly && mayUseD1 ? undefined : startMigrationsFromEntries(migrationsDir, entries, database.dialect, context)
  const migrations = fullMigrations
    ? (statusOnly ? statusEntries(fullMigrations, ({ hash, name: tag, when }) => ({ hash, name: tag, when })) : fullMigrations)
    : entries.map(({ hash, tag, when }) => ({ hash, name: tag, when }))
  const computedByTag = fullMigrations ? new Map(fullMigrations.map(migration => [migration.name, migration])) : undefined
  const files = mayUseD1 ? recordD1MigrationNames(migrationsDir).map((file) => {
    const folder = file.source === join(migrationsDir, file.tag, "migration.sql")
    const sql = (folder ? sqlByTag.get(file.tag) : undefined) ?? readFileSync(file.source, "utf8")
    const { dataLoss, statements } = folder
      ? computedByTag?.get(file.tag) ?? readPendingMigration(migrationsDir, file.tag, entries, "sqlite", context)
      : readPendingMigration(migrationsDir, file.tag, [], "sqlite", { sqlByTag: new Map([[file.tag, sql]]) })
    return {
      dataLoss,
      name: file.name,
      ...!statusOnly && { sql },
      statements,
      tag: file.tag,
    }
  }) : undefined
  const d1 = files && { files: statusOnly ? statusEntries(files, ({ name: fileName, tag }) => ({ name: fileName, tag })) : files }
  if (!migrations.length && !d1?.files.length) return
  const sqliteHistory = database.dialect === "sqlite" && !database.cloudflare?.http ? {
    files: listD1Migrations(migrationsDir).map(({ name: fileName, tag }) => ({ name: fileName, tag })),
    table: database.cloudflare?.migrationsTable,
  } : undefined
  return { ...d1 && { d1 }, dialect: database.dialect, migrations, ...database.migrationsSchema !== undefined && { migrationsSchema: database.migrationsSchema }, ...sqliteHistory && { sqliteHistory }, ...database.driver === "supabase" && { supabase: true } }
}
