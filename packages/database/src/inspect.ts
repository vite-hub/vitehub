import { join, resolve } from "pathe"

import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { readProvisionedId, readProvisionStateSync } from "@vite-hub/internal/provision-state"
import { isWebContainer } from "@vite-hub/web-container/env"

import { collectDatabaseContributions, describeDatabaseContribution, resolveDatabaseContributionTargets, selectMigrationContributions } from "./contributions.ts"
import { resolveConfigValue } from "./config-value.ts"
import { discoverDatabaseDefinitions, getDefaultMigrationsDir, isImplicitDefaultDatabase, readDatabaseDefinitionDialect, readDatabaseDefinitionDriver, readDatabaseDefinitionReadReplication, readDatabaseDefinitionRemote, readDatabaseDefinitionReplicas, readStaticDatabaseSchema, resolveDBViteConfig } from "./config.ts"
import { planContributedMigrations } from "./internal/contributed-migrations.ts"
import { loadContributedDatabaseSchema } from "./internal/schema-tables.ts"
import { localPgliteDir } from "./runtime/local-path.ts"

import type { ViteHubDefinitionField, ViteHubDefinitionSummary, ViteHubResourceSummary } from "@vite-hub/internal/inspect"
import type { CollectedDatabaseContributions, DatabaseContributionContext, ResolvedDatabaseContribution, ResolvedDatabaseMigrations, ResolvedDatabaseUse } from "./contributions.ts"
import type { DatabaseConfigValue, DatabaseDialect, DatabaseOptions } from "./types.ts"

export interface DatabaseInspectionOptions {
  appDiscovery?: DatabaseContributionContext["appDiscovery"]
  /** Whether the integration's `cloudflare.http` makes development queries remote. */
  http?: boolean
  /** Without a Database Definition, list the implicit default Database that an enabled database uses. */
  implicitDefault?: boolean
  /** The `database` option, which describes the implicit default Database when the app has no Definition file. */
  options?: DatabaseOptions
  /** Vite plugins that can contribute tables through `vitehub.databases`. */
  plugins?: readonly unknown[]
  projectRoot: string
  /** The integration's `readReplication`, which a Definition inherits unless it sets its own. */
  readReplication?: boolean
  /** Root that Database Definitions are discovered from. */
  rootDir: string
  serverDirs?: string[]
  /** Vite root that contribution factories receive. Defaults to `rootDir`. */
  viteRoot?: string
}

const webContainerDriver = "SQLite WASM. This WebContainer cannot load native libSQL, so a local `file:` database lives in memory and ViteHub writes the whole file after each committed write. There is no WAL and no lock with other processes."

function describeTables(files: string[]) {
  const schemas = files.map(readStaticDatabaseSchema)
  const tableNames = [...new Set(schemas.flatMap(schema => schema.tableNames))]
  if (schemas.every(schema => schema.complete)) return tableNames.length ? tableNames.join(", ") : "None discovered"
  return tableNames.length ? `${tableNames.join(", ")}, plus an imported or spread schema` : "Imported or spread schema"
}

async function describeContributedTables(contribution: ResolvedDatabaseContribution, rootDir: string): Promise<ViteHubDefinitionField> {
  const tables = await loadContributedDatabaseSchema(contribution, join(rootDir, "package.json"), { onFallback: () => {} })
    .then(schema => schema.loaded ? schema.tableNames.join(", ") || "No tables" : "Module did not load", (error: unknown) => error instanceof Error ? error.message : String(error))
  return { label: "Contributed tables", value: [`${tables} from ${describeDatabaseContribution(contribution)}`, contribution.reason].filter(Boolean).join(". ") }
}

function describeUse(use: ResolvedDatabaseUse): ViteHubDefinitionField {
  return { label: "Used by", value: [describeDatabaseContribution(use), use.reason].filter(Boolean).join(". ") }
}

function describeContributedMigrations(contribution: ResolvedDatabaseMigrations, migrationsDir: string, dialect: DatabaseDialect, projectRoot: string): ViteHubDefinitionField {
  let value: string
  try {
    const { added, pending } = planContributedMigrations(migrationsDir, [contribution], dialect)
    const status = pending.length ? `${added.length} added, ${pending.length} not added yet. Run \`vitehub database generate\` to add them` : `${added.length} added`
    value = `${relativeDefinitionFile(projectRoot, contribution.migrations)} from ${describeDatabaseContribution(contribution)}: ${status}`
  }
  catch (error) {
    value = error instanceof Error ? error.message : String(error)
  }
  return { label: "Contributed migrations", value }
}

function describePostgresDevelopment(handler: string, name: string): string {
  const driver = readDatabaseDefinitionDriver(handler)
  if (driver === "supabase") return "Supabase Postgres via postgres.js. Set `SUPABASE_DB_URL` or `connection.url`."
  if (driver === "pglite") return `PGlite in \`${localPgliteDir(name)}\`, because the Definition sets \`driver: "pglite"\`. A production build fails.`
  return driver
    ? `A Postgres server, because the Definition sets \`driver: "${driver}"\`. It needs \`connection.url\` or the PG* variables.`
    : `PGlite in \`${localPgliteDir(name)}\` when there is no \`connection.url\` and no PG* variable.`
}

function describeReplicas(handler: string): ViteHubDefinitionField[] {
  const replicas = readDatabaseDefinitionReplicas(handler)
  if (!replicas) return []
  const count = replicas === true ? "Set" : `${replicas} ${replicas === 1 ? "URL" : "URLs"}`
  return [{ label: "Read replicas", value: `${count} in \`connection.replicas\`. \`db.$replica\` reads from one of them. A Hyperdrive binding and PGlite ignore them.` }]
}

function describeImplicitDefault(needs: readonly (ResolvedDatabaseContribution | ResolvedDatabaseUse)[], configured: boolean): string {
  const by = needs.length ? ` for ${[...new Set(needs.map(need => `plugin ${JSON.stringify(need.plugin)}`))].join(", ")}` : ""
  const source = configured ? "the `database` option describes an empty default Database" : "ViteHub adds an empty default Database"
  return `Implicit. The app has no Database Definition, so ${source}${by}. Add \`server/databases/default.ts\` to define it yourself.`
}

/**
 * Lists Database Definitions with their mode, non-default dialect, the tables their source declares, and the tables Vite plugins
 * contribute. Definitions are read from source without loading them.
 */
export async function inspectDatabaseDefinitions(options: DatabaseInspectionOptions): Promise<ViteHubDefinitionSummary[]> {
  const contributions = await collectDatabaseContributions(options.plugins, {
    appDiscovery: options.appDiscovery,
    database: options.options,
    projectRoot: options.projectRoot,
    root: options.viteRoot ?? options.rootDir,
    rootDir: options.rootDir,
    serverDirs: options.serverDirs,
  })
  const definitions = discoverDatabaseDefinitions(options.rootDir, {
    contributions,
    implicitDefault: options.implicitDefault,
    options: options.options,
    serverDirs: options.serverDirs,
  })
  const dialects = Object.fromEntries(definitions.map(definition => [definition.name, readDatabaseDefinitionDialect(definition.handler)]))
  const contributionsByDatabase = resolveDatabaseContributionTargets(definitions.map(definition => definition.name), contributions.tables, dialects)
  const usesByDatabase = resolveDatabaseContributionTargets(definitions.map(definition => definition.name), contributions.uses, dialects)
  const migrationsByDatabase = selectMigrationContributions(contributionsByDatabase, usesByDatabase)
  return await Promise.all(definitions.map(async definition => ({
    fields: [
      { label: "Mode", value: definition.mode === "default" ? "Default" : "Named" },
      ...(dialects[definition.name] === "postgresql" ? [{ label: "Dialect", value: "PostgreSQL" }] : []),
      ...isImplicitDefaultDatabase(definition)
        ? [{ label: "Definition", value: describeImplicitDefault([...contributionsByDatabase[definition.name] ?? [], ...usesByDatabase[definition.name] ?? []], options.options !== undefined && options.options !== false && options.options.dialect === "postgresql") }]
        : [],
      { label: "Tables", value: describeTables(definition.schemaSources.map(source => source.handler)) },
      ...(dialects[definition.name] === "postgresql" ? [{ label: "Development", value: describePostgresDevelopment(definition.handler, definition.name) }] : []),
      ...(dialects[definition.name] === "postgresql" && readDatabaseDefinitionDriver(definition.handler) === "node-postgres")
        ? [{ label: "Driver", value: "node-postgres. Queries use a `pg` Pool." }]
        : [],
      ...(dialects[definition.name] === "postgresql" && readDatabaseDefinitionDriver(definition.handler) === "postgres-js")
        ? [{ label: "Driver", value: "postgres-js. No PGlite fallback." }]
        : [],
      ...(dialects[definition.name] === "postgresql" && readDatabaseDefinitionDriver(definition.handler) === "drizzle-postgres")
        ? [{ label: "Driver", value: "drizzle-postgres. Queries use the Pool of Drizzle's own driver. Node only." }]
        : [],
      ...(dialects[definition.name] === "postgresql" ? describeReplicas(definition.handler) : []),
      ...(dialects[definition.name] !== "postgresql" && isWebContainer() ? [{ label: "Local driver", value: webContainerDriver }] : []),
      ...(dialects[definition.name] !== "postgresql" && (readDatabaseDefinitionRemote(definition.handler) ?? options.http))
        ? [{ label: "Development", value: "Remote. `vite dev` queries the real D1 database over HTTP, so writes change real data." }]
        : [],
      ...(readDatabaseDefinitionReadReplication(definition.handler) ?? options.readReplication)
        ? [{ label: "Read replication", value: "On. Reads use D1 read replicas, through one D1 session per request. Writes return a bookmark cookie." }]
        : [],
      ...(definition.contributor ? [{ label: "Contributed by", value: definition.contributor }] : []),
      ...(definition.reason ? [{ label: "Reason", value: definition.reason }] : []),
      ...(definition.migrationsDir ? [{ label: "Migrations", value: relativeDefinitionFile(options.projectRoot, definition.migrationsDir) }] : []),
      ...definition.schemaSources.length > 1
        ? [{ label: "Schema sources", value: definition.schemaSources.map(source => relativeDefinitionFile(options.projectRoot, source.handler)).join(", ") }]
        : [],
      ...await Promise.all((contributionsByDatabase[definition.name] ?? []).map(contribution => describeContributedTables(contribution, options.rootDir))),
      ...(usesByDatabase[definition.name] ?? []).map(describeUse),
      ...(migrationsByDatabase[definition.name] ?? []).map(contribution => describeContributedMigrations(
        contribution,
        resolve(options.rootDir, getDefaultMigrationsDir(options.rootDir, definition, options.serverDirs)),
        dialects[definition.name] ?? "sqlite",
        options.projectRoot,
      )),
    ],
    file: relativeDefinitionFile(options.projectRoot, definition.handler),
    name: definition.name,
    source: definition.source || "database",
  })))
}

export interface DatabaseResourceInspectionOptions {
  contributions?: CollectedDatabaseContributions
  env?: Record<string, string | undefined>
  options: DatabaseOptions | undefined
  /** Root that holds `.vitehub/provision.json`. */
  provisionRoot: string
  rootDir: string
  serverDirs?: string[]
}

function describeConfiguredId(value: DatabaseConfigValue | undefined, env: Record<string, string | undefined>): Pick<ViteHubResourceSummary, "env" | "id" | "source"> {
  if (typeof value === "string") return value.trim() ? { id: value, source: "config" } : {}
  if (!value) return {}
  for (const name of value.source?.names ?? (value.source?.name ? [value.source.name] : [])) {
    const id = env[name]?.trim()
    if (id) return { env: name, id, source: "env" }
  }
  return typeof value.default === "string" && value.default.trim() ? { id: value.default, source: "config" } : {}
}

/**
 * Lists the D1 databases that Database Definitions bind natively, with where each id comes from.
 * Reads local config and Provision State only. D1 over HTTP, PostgreSQL, and opaque Definitions are left out.
 */
export function inspectDatabaseResources(options: DatabaseResourceInspectionOptions): ViteHubResourceSummary[] {
  const env = options.env ?? process.env
  const context = { contributions: options.contributions, implicitDefault: true, serverDirs: options.serverDirs }
  const configured = resolveDBViteConfig(options.options, options.rootDir, { ...context, provisionState: {} })
  if (!configured) return []
  const provisionState = readProvisionStateSync(options.provisionRoot)
  const resources: ViteHubResourceSummary[] = []
  for (const name of configured.databaseNames) {
    const database = configured.databases[name]
    const cloudflare = database?.cloudflare
    if (database?.dialect !== "sqlite" || !cloudflare || cloudflare.http) continue
    if (configured.definitionDefaults.cloudflareProjections[name]?.resource === "opaque") continue
    const fromConfig = describeConfiguredId(cloudflare.databaseId, env)
    const provisionedId = fromConfig.id ? undefined : readProvisionedId(provisionState, "cloudflare", "d1", name)
    const resourceName = resolveConfigValue(cloudflare.databaseName, env)
    resources.push({
      binding: cloudflare.binding,
      definition: name,
      host: "cloudflare",
      kind: "cloudflare-d1",
      ...(resourceName ? { name: resourceName } : {}),
      owner: "database",
      ...fromConfig,
      ...(provisionedId ? { id: provisionedId, source: "provision-state" } : {}),
    })
  }
  return resources
}
