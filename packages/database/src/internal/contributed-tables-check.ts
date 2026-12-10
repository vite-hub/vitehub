import { statSync } from "node:fs"

import { relative, resolve } from "pathe"

import { describeDatabaseContribution } from "../contributions.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { describeContributedMigration, planContributedMigrations } from "./contributed-migrations.ts"
import { migrationTableKey, readContributedMigrationHistory, readCreatedTables, readMigratedTables, sqliteIdentifier } from "./contributed-migration-history.ts"
import { loadContributedTableColumns } from "./schema-tables.ts"

import type { ResolvedDBViteConfig } from "../types.ts"

/**
 * Fails the build when the migrations of a Database do not create the tables and columns that Vite plugins contribute
 * to it, or do not hold their contributed SQL yet. The app did not write those tables, so it cannot see that a new
 * version of the plugin changed them. Without this check, the first request that uses them fails after the deploy.
 * When the generated history establishes what the migrations create, report missing tables and columns. Without that
 * history, for example with hand-written SQL migrations, report a table that no `CREATE TABLE` statement names.
 */
export async function assertContributedTablesGenerated(config: ResolvedDBViteConfig, options: { alias?: Record<string, string> } = {}): Promise<void> {
  const missing: string[] = []
  const databases: string[] = []
  const restore: string[] = []
  for (const name of config.databaseNames) {
    const database = config.databases[name]
    const tables = config.tableContributionsByDatabase[name] ?? []
    const migrations = config.migrationContributionsByDatabase[name] ?? []
    if (!database || (!tables.length && !migrations.length)) continue
    const migrationsDir = resolve(config.rootDir, database.migrationsDir)
    const before = missing.length
    const restoreBefore = restore.length
    const plan = planContributedMigrations(migrationsDir, migrations, database.dialect)
    for (const migration of plan.pending) missing.push(`the migration ${describeContributedMigration(migration)}`)
    const postgres = database.dialect === "postgresql"
    const d1 = !postgres && !!(database.cloudflare ?? config.definitionDefaults.cloudflare)
    const history = readContributedMigrationHistory(migrationsDir, d1)
    const missingSql = new Set(history.missingSql)
    for (const migration of plan.added) {
      const sql = resolve(migrationsDir, migration.folder, "migration.sql")
      if (!statSync(sql, { throwIfNoEntry: false })?.isFile()) missingSql.add(sql)
    }
    for (const sql of missingSql) restore.push(relative(config.rootDir, sql) || sql)
    const migrated = tables.length && !missingSql.size
      ? await readMigratedTables(history, new Set(plan.added.map(migration => migration.folder)), postgres)
      : undefined
    const written = tables.length && !missingSql.size && !migrated ? readCreatedTables(migrationsDir, postgres) : undefined
    if (migrated || written) {
      for (const contribution of tables) {
        const owner = describeDatabaseContribution(contribution)
        const parent = config.generatedSchemaFilesByDatabase[name] ?? resolve(config.rootDir, "package.json")
        for (const { name: table, schema, columns } of await loadContributedTableColumns(contribution, parent, options)) {
          const key = migrationTableKey(table, postgres ? schema ?? "public" : undefined)
          const label = postgres && schema !== "public" ? `${schema ?? "public"}.${table}` : table
          if (!migrated) {
            if (!written?.has(key) && !(postgres && written?.has(migrationTableKey(table, "*")))) missing.push(`the table "${label}" from ${owner}`)
            continue
          }
          const created = migrated.get(key)
          if (!created) {
            missing.push(`the table "${label}" from ${owner}`)
            continue
          }
          const absent = columns.filter(column => !created.has(postgres ? column : sqliteIdentifier(column)))
          if (absent.length) missing.push(`the column${absent.length > 1 ? "s" : ""} ${absent.map(column => `"${column}"`).join(", ")} of the table "${label}" from ${owner}`)
        }
      }
    }
    if (missing.length > before || restore.length > restoreBefore) databases.push(`"${name}" (${relative(config.rootDir, migrationsDir) || migrationsDir})`)
  }
  if (missing.length || restore.length) throw databaseErrorDiagnostics.DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED({ databases, missing, restore })
}

/**
 * In dev, the missing migrations do not stop the server. Warn with the diagnostic and tell the developer
 * to generate them and start the dev server again. This check never throws: any other failure is logged.
 */
export async function warnContributedTablesNotGenerated(config: ResolvedDBViteConfig, warn: (message: string) => void, options: { alias?: Record<string, string> } = {}): Promise<void> {
  try {
    await assertContributedTablesGenerated(config, options)
  }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED") {
      const restore = "fix" in error && typeof error.fix === "string" && error.fix.startsWith("Restore")
      warn([
        "why" in error ? error.why : error.message,
        restore ? "Restore the missing `migration.sql` files from the original migrations." : "",
        "Run `vitehub database generate`, then start the dev server again.",
      ].filter(Boolean).join("\n"))
      return
    }
    warn(`Could not check that contributed tables have migrations: ${error instanceof Error ? error.message : String(error)}`)
  }
}
