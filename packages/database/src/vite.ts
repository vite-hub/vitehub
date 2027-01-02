import { readFile, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"

import { durabilityModuleFile } from "@vite-hub/internal/durability"
import { databaseDurabilityUrl } from "./durability.ts"
import { writeFileIfChangedSync } from "@vite-hub/internal/definition-catalog"
import { getHostingProvider, resolveHost, resolveHostPreset } from "@vite-hub/internal/hosting"
import { contributeProviderRuntime, createProviderDeploymentOutputGenerationState, resetProviderOutputRuntime, shouldSkipViteProviderBuild, useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import { contributeServerEnv, createNoExternalAddition, deferServerEnv, getDeploymentHost, getResolvedFeatureOptions, isServerEnvironment, markViteConfigPlugin, resolveNitroVercelFunctionName, resolveViteHubProjectRoot, viteHubGeneratedCodeRoot, viteHubGeneratedOwner, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { isRecord } from "@vite-hub/internal/object"
import { normalize } from "pathe"
import { computePackageDir, resolveRuntimeModule } from "@vite-hub/internal/build/paths"
import { wasmSqliteTraceDeps } from "@vite-hub/internal/runtime/sqlite-wasm"
import { isWebContainer } from "@vite-hub/web-container/env"

import { createDbCliContributor } from "./cli.ts"
import { databaseDeploymentEnv } from "./deployment-env.ts"
import { databaseServerEnv } from "./server-env.ts"
import { databaseErrorDiagnostics } from "./error-diagnostics.ts"
import { collectDatabaseContributions } from "./contributions.ts"
import { resolveDefaultDatabase } from "./default-database-name.ts"
import { cloudflareOptions, mergeCloudflareD1Bindings, mergeCloudflareHyperdriveBindings, resolveCloudflareD1Bindings, resolveCloudflareHyperdriveBindings, resolveWranglerMigrationTables } from "./internal/cloudflare.ts"
import { assertD1MigrationTargets, collapseGeneratedWranglerD1Bindings, writeManagedD1Bindings } from "./internal/wrangler-output.ts"
import { copyD1MigrationFiles } from "./internal/d1-migrations.ts"
import { libsqlStartupRule } from "./internal/bundle-startup.ts"
import { resolveDBViteConfig, serializeGeneratedRegistry } from "./config.ts"
import { removeGeneratedDatabaseTypes, writeGeneratedDatabaseArtifacts } from "./internal/generated.ts"
import { pgliteDatabases, renderDatabaseConfigExpression, renderPostgresDatabaseExpression, renderPostgresRuntimeImports, usesD1ReadReplication, usesPostgres, usesSqlite } from "./internal/runtime-config-expression.ts"
import { assertDefinitionD1Resources, assertHostedDatabaseRuntimeResources, assertHostedDatabaseConnections, dbPackageName, supportsHostedDatabaseRuntime, usesLongRunningServerEntry, usesRemoteLibsql, writeHostedDatabaseRuntimeModules } from "./internal/vite-build.ts"
import { assertContributedTablesGenerated, warnContributedTablesNotGenerated } from "./internal/contributed-tables-check.ts"
import { assertDrizzlePostgresHost, DRIZZLE_POSTGRES_NODE_ENTRY_AND_TRANSPORT, drizzlePostgresDatabases, keepDrizzlePostgresTransport } from "./internal/drizzle-postgres.ts"
import { eventsPluginFile, eventsSweepScheduleFile, findEventListeners, renderEventsPlugin, renderEventsSweepSchedule } from "./internal/events-discovery.ts"
import { migrateOnStartPluginFile, renderMigrateOnStartPlugin, renderShippedMigrationsModule, resolveMigrateOnStart, selectDevMigrateOnStartDatabases, selectLocalStartDatabases, selectMigrateOnStartDatabases } from "./internal/migrate-on-start.ts"
import { installMigrateOnDeploy } from "./internal/migrate-on-deploy.ts"
import { readProvisionStateSync } from "@vite-hub/internal/provision-state"
import { inspectDatabaseDefinitions, inspectDatabaseResources } from "./inspect.ts"
import { createDatabaseProvisionStep } from "./provision.ts"
import { resolveSourceImport } from "./internal/source-dependencies.ts"

import type { DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { ViteHubCliContributor } from "@vite-hub/internal/cli"
import type { ViteHubInspectionContributor } from "@vite-hub/internal/inspect"
import type { ProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { DBProvider } from "./internal/vite-build.ts"
import type { DatabaseBundleStartupRule } from "./internal/bundle-startup.ts"
import type { ModuleNode, Plugin, ResolvedConfig, ViteDevServer } from "vite"
import type { ContributionContext, ContributionFactory } from "@vite-hub/internal/contributions"
import type { CollectedDatabaseContributions, DatabaseContributingPlugin } from "./contributions.ts"
import type { DatabaseTableNameOptions } from "./internal/schema-tables.ts"
import type { DatabaseOptions, NuxtDatabaseViteOptions, ResolvedDBViteConfig } from "./types.ts"

export const DB_VIRTUAL_SCHEMA_ID = "#vitehub/database/schema"
export const DB_VIRTUAL_DATABASES_ID = "#vitehub/database/databases"
const DB_VIRTUAL_MIGRATIONS_ID = "#vitehub/database/migrations"
const DB_VIRTUAL_DEFINITION_DEFAULTS_ID = "#vitehub/database/definition-defaults"
const DB_LIBSQL_IMPORT = "#vitehub/database/libsql"
export const DB_VITE_PLUGIN_NAME = "@vite-hub/database/vite"
export { inspectDatabaseDefinitions, type DatabaseInspectionOptions } from "./inspect.ts"
export { collectDatabaseContributions, describeDatabaseContribution, resolveDatabaseContributionTargets, resolveDefaultDatabase } from "./contributions.ts"
export { resolveDefaultDialect } from "./default-dialect.ts"
export type {
  CollectedDatabaseContribution,
  CollectedDatabaseContributions,
  CollectedDatabaseDefinitionContribution,
  CollectedDatabaseUse,
  DatabaseContributingPlugin,
  DatabaseContribution,
  DatabaseContributionContext,
  DatabaseContributionEntry,
  DatabaseContributionFactory,
  DatabaseContributionFields,
  DatabaseDefinitionContribution,
  DatabaseUseContribution,
  DefaultDatabaseResolution,
  ResolvedDatabaseContribution,
  ResolvedDatabaseUse,
} from "./contributions.ts"

const DB_INTERNAL_VIRTUAL_SCHEMA_ID = "virtual:vitehub/database/schema"
const DB_INTERNAL_VIRTUAL_DATABASES_ID = "virtual:vitehub/database/databases"
const DB_INTERNAL_VIRTUAL_MIGRATIONS_ID = "virtual:vitehub/database/migrations"
const RESOLVED_DB_VIRTUAL_SCHEMA_ID = `\0${DB_VIRTUAL_SCHEMA_ID}`
const RESOLVED_DB_VIRTUAL_DATABASES_ID = `\0${DB_VIRTUAL_DATABASES_ID}`
const RESOLVED_DB_VIRTUAL_MIGRATIONS_ID = `\0${DB_VIRTUAL_MIGRATIONS_ID}`
const RESOLVED_DB_VIRTUAL_DEFINITION_DEFAULTS_ID = `\0${DB_VIRTUAL_DEFINITION_DEFAULTS_ID}`
const NITRO_MIGRATIONS_DIR = ".vitehub/database/migrations"
const NITRO_REQUEST_SCOPE_MIDDLEWARE = ".vitehub/nitro/database/request-scope.mjs"
const NITRO_REQUEST_STATS_MIDDLEWARE = ".vitehub/nitro/database/request-stats.mjs"
const NITRO_DEV_REGISTRY_PLUGIN = ".vitehub/nitro/database/dev-registry.mjs"
const HOSTED_RUNTIME_DIR = ".vitehub/database"
const DB_REGISTRY_ENTRY_PATTERN = /(?:^|\/)(?:@vite-hub\/database|database)\/dist\/runtime\/registry\.js$/
const DB_ROOT_ENTRY_PATTERN = /(?:^|\/)(?:(?:@vite-hub\/database|database)\/dist\/index|vite-hub\/dist\/database)\.js$/

export interface DBVitePluginAPI {
  /** The variables that the Database Definitions read on the deployed host. See `databaseDeploymentEnv()`. */
  deploymentEnv: DeploymentEnvContribution
  getConfig: () => ResolvedDBViteConfig | undefined
  getDefaultDatabaseName: () => string | undefined
  /** Discovery inputs for this Vite root, also available before configResolved. */
  getDiscoveryScope: (viteRoot: string) => {
    database: DatabaseOptions | undefined
    rootDir: string
    serverDirs: string[] | undefined
  }
  /** Root that Database Definitions are discovered from, after `database.projectRoot`. */
  getProjectRoot: () => string
  isEnabled: () => boolean
  refresh: () => Promise<ResolvedDBViteConfig | undefined>
  whenConfigResolved: () => Promise<void> | undefined
}

interface DBCliContributingPlugin {
  vitehub?: NonNullable<DatabaseContributingPlugin["vitehub"]> & DurabilityPluginMetadata & {
    cli?: () => Promise<ViteHubCliContributor | undefined>
    inspect?: () => ViteHubInspectionContributor | undefined
    events?: boolean
    schedules?: ContributionFactory
  }
}

interface DatabaseNitroHooks {
  hook(name: "build:before", callback: () => void): void
  hook(name: "compiled", callback: () => Promise<void>): void
  hook(name: "vitehub:bundle:rules", callback: (rules: DatabaseBundleStartupRule[]) => void): void
}

interface DatabaseNitroHost {
  hooks: DatabaseNitroHooks
  options: {
    cloudflare?: { wrangler?: { d1_databases?: unknown, hyperdrive?: unknown, compatibility_flags?: unknown } }
    commands?: Record<string, unknown>
    dev?: boolean
    entry?: string
    handlers?: Array<{ handler: string, middleware?: boolean, route?: string }>
    output: { dir?: string, serverDir: string }
    plugins?: string[]
    preset?: string
    traceDeps?: (string | RegExp)[]
  }
}

export type DBVitePlugin = Plugin & DBCliContributingPlugin & {
  api: DBVitePluginAPI
  nitro: { name: string, setup: (nitro: DatabaseNitroHost) => void }
}

const mergeNoExternal = createNoExternalAddition(dbPackageName)

function viteStringAliases(alias: ResolvedConfig["resolve"]["alias"] | undefined): Record<string, string> {
  return Object.fromEntries((alias ?? []).flatMap(entry => String(entry.find) === entry.find ? [[String(entry.find), entry.replacement]] : []))
}

function resolveDatabaseVirtualId(id: string) {
  if (id === DB_VIRTUAL_SCHEMA_ID || id === DB_INTERNAL_VIRTUAL_SCHEMA_ID) return RESOLVED_DB_VIRTUAL_SCHEMA_ID
  if (id === DB_VIRTUAL_DATABASES_ID || id === DB_INTERNAL_VIRTUAL_DATABASES_ID) return RESOLVED_DB_VIRTUAL_DATABASES_ID
  if (id === DB_VIRTUAL_MIGRATIONS_ID || id === DB_INTERNAL_VIRTUAL_MIGRATIONS_ID) return RESOLVED_DB_VIRTUAL_MIGRATIONS_ID
  if (id === DB_VIRTUAL_DEFINITION_DEFAULTS_ID) return RESOLVED_DB_VIRTUAL_DEFINITION_DEFAULTS_ID
}

function importsDatabaseRoot(id: string) {
  return id === "@vite-hub/database" || id === "vite-hub/database" || DB_ROOT_ENTRY_PATTERN.test(normalize(id))
}

function isDefinitionModule(config: ResolvedDBViteConfig, importer: string) {
  const file = normalize(importer.split("?")[0]!)
  return config.definitions.some(definition =>
    normalize(definition.handler) === file || definition.schemaSources.some(source => normalize(source.handler) === file))
}

function rewriteRegistryVirtualImports(code: string) {
  return code
    .replaceAll(DB_VIRTUAL_SCHEMA_ID, DB_INTERNAL_VIRTUAL_SCHEMA_ID)
    .replaceAll(DB_VIRTUAL_DATABASES_ID, DB_INTERNAL_VIRTUAL_DATABASES_ID)
    .replaceAll(DB_VIRTUAL_MIGRATIONS_ID, DB_INTERNAL_VIRTUAL_MIGRATIONS_ID)
}

function renderSchemaModule(config: ResolvedDBViteConfig | undefined) {
  if (!config?.databaseNames.length) {
    return "const schema = {}\nexport { schema }\nexport default schema\n"
  }
  const defaultName = config.databaseNames.includes("default") ? "default" : config.databaseNames[0]!
  return [
    `export * from ${JSON.stringify(config.generatedSchemaFilesByDatabase[defaultName])}`,
    `export { default, schema } from ${JSON.stringify(config.generatedSchemaFilesByDatabase[defaultName])}`,
    "",
  ].join("\n")
}

function renderDatabasesModule(config: ResolvedDBViteConfig | undefined, dev: boolean, localLimits?: "d1") {
  if (!config?.databaseNames.length) {
    return "export const databases = {}\nexport default databases\n"
  }

  const imports = config.definitions.map((definition, index) => [
    `import definition_${index} from ${JSON.stringify(definition.handler)}`,
    `import schema_${index}, { relations as relations_${index} } from ${JSON.stringify(config.generatedSchemaFilesByDatabase[definition.name])}`,
  ].join("\n"))
  const entries = config.definitions.map((definition, index) => [
    `  [${JSON.stringify(definition.name)}]: {`,
    config.databases[definition.name]?.dialect === "postgresql"
      ? `    db: ${renderPostgresDatabaseExpression(definition.name, config, `definition_${index}`, `schema_${index}`, `relations_${index}`, dev)},`
      : dev
        ? `    config: resolveDevRemoteConfig(${renderDatabaseConfigExpression(definition.name, config, `definition_${index}`, localLimits)}, definition_${index}.remote),`
        : `    config: ${renderDatabaseConfigExpression(definition.name, config, `definition_${index}`, localLimits)},`,
    `    relations: relations_${index},`,
    `    schema: schema_${index},`,
    "  },",
  ].join("\n"))

  return [
    ...(usesSqlite(config) ? [`import { ${dev ? "resolveDevRemoteConfig, " : ""}resolveRuntimeCloudflareConfig } from ${JSON.stringify(resolveRuntimeModule(computePackageDir(import.meta.url), "internal/cloudflare-config"))}`] : []),
    ...imports,
    ...renderPostgresRuntimeImports(config, module => resolveRuntimeModule(computePackageDir(import.meta.url), module), dev),
    "",
    "export const databases = {",
    ...entries,
    "}",
    "export default databases",
    "",
  ].join("\n")
}

function renderDatabaseDurabilityModule(config: ResolvedDBViteConfig, dev: boolean) {
  const safeConfig: ResolvedDBViteConfig = {
    ...config,
    databases: Object.fromEntries(Object.entries(config.databases).map(([name, database]) => [name, {
      ...database,
      connection: database.connection?.url === undefined ? undefined : { url: databaseDurabilityUrl(database.connection.url) },
    }])),
  }
  const entries = config.definitions.map((definition, index) => {
    const expression = renderDatabaseConfigExpression(definition.name, safeConfig, `definition_${index}`)
    return dev ? `resolveDevRemoteConfig(${expression}, definition_${index}.remote)` : expression
  })
  return [
    `import { databaseDurability as report } from ${JSON.stringify(durabilityModuleFile(import.meta.url))}`,
    `import { resolveDevRemoteConfig, resolveRuntimeCloudflareConfig } from ${JSON.stringify(resolveRuntimeModule(computePackageDir(import.meta.url), "internal/cloudflare-config"))}`,
    ...config.definitions.map((definition, index) => `import definition_${index} from ${JSON.stringify(definition.handler)}`),
    "export function databaseDurability(_input, context) {",
    `  const databases = [${entries.join(",\n")}].map(database => ({`,
    "    dialect: database.dialect, name: database.name, http: database.cloudflare?.http, url: database.connection?.url,",
    "  }))",
    "  return report({ databases }, context)",
    "}",
    "",
  ].join("\n")
}

function renderNitroRequestScopeMiddleware() {
  return [
    `import { getRequestCloudflareEnv, runWithActiveCloudflareEnv, runWithDatabaseRequest } from ${JSON.stringify(resolveRuntimeModule(computePackageDir(import.meta.url), "runtime/state"))}`,
    "",
    "export default (event, next) => {",
    "  const env = getRequestCloudflareEnv(event) ?? globalThis.__env__",
    "  return runWithActiveCloudflareEnv(env, () => runWithDatabaseRequest(event, next))",
    "}",
    "",
  ].join("\n")
}

function renderNitroRequestStatsMiddleware() {
  return [
    `import { runWithDatabaseRequestStats } from ${JSON.stringify(resolveRuntimeModule(computePackageDir(import.meta.url), "runtime/request-stats"))}`,
    "",
    "export default (event, next) => runWithDatabaseRequestStats(event, next)",
    "",
  ].join("\n")
}

function devServerTargetsCloudflare(config: ResolvedConfig | undefined): boolean {
  if (config?.command !== "serve") return false
  return resolveHost({ hosting: getDeploymentHost(config), nitro: Reflect.get(config, "nitro") }) === "cloudflare"
}

function resolveHostingProvider(config: ResolvedConfig, nitroOptions?: { preset?: string }) {
  if (nitroOptions?.preset) return getHostingProvider(nitroOptions.preset)
  const hosting = getHostingProvider(resolveHost({ nitro: Reflect.get(config, "nitro") }))
  if (hosting) return hosting
  return resolveNitroVercelFunctionName(config, "database") ? "vercel" : undefined
}

function resolveHostedProvider(config: ResolvedConfig, nitroOptions?: { preset?: string }): DBProvider | undefined {
  const provider = resolveHostingProvider(config, nitroOptions)
  return provider === "netlify" ? undefined : provider
}

function normalizeModulePath(id: string) {
  return normalize(id.split("?", 1)[0]!)
}

function moduleGraphContainsFile(server: Pick<ViteDevServer, "moduleGraph">, entry: string, changedFile: string, affected: readonly ModuleNode[] = []) {
  const root = server.moduleGraph.getModuleById(entry)
  const pending: ModuleNode[] = root ? [root] : []
  const visited = new Set<ModuleNode>()
  while (pending.length) {
    const module = pending.pop()!
    if (visited.has(module)) continue
    visited.add(module)
    if (module.id && normalizeModulePath(module.id) === changedFile) return true
    pending.push(...module.importedModules)
  }
  const importerSearch: ModuleNode[] = [...affected]
  const importerVisited = new Set<ModuleNode>()
  while (importerSearch.length) {
    const module = importerSearch.pop()!
    if (importerVisited.has(module)) continue
    importerVisited.add(module)
    if (module.id && normalizeModulePath(module.id) === normalizeModulePath(entry)) return true
    importerSearch.push(...module.importers)
  }
  return false
}

async function collectSourceDependencies(file: string, require: NodeRequire, files: Set<string>) {
  file = normalize(file)
  if (files.has(file)) return
  files.add(file)
  let source: string
  try { source = await readFile(file, "utf8") } catch { return }
  const imports = source.matchAll(/(?:from\s*["']|import\s*\(\s*["']|import\s*["']|export\s+[^;]*?from\s*["'])([^"']+)["']/g)
  for (const match of imports) {
    try {
      const resolved = resolveSourceImport(match[1]!, file, require)
      if (resolved) await collectSourceDependencies(normalize(resolved), require, files)
    }
    catch { /* unresolved aliases are handled by the host module graph */ }
  }
}

export function hubDatabase(options?: DatabaseOptions): DBVitePlugin {
  let updateMigrateOnDeploy: (() => void) | undefined
  let nitroOptions: DatabaseNitroHost["options"] | undefined
  let nitroMigrations: Array<{ binding: string, source: string, target: string }> = []
  let missingD1Ids: string[] = []
  let managedD1Bindings: ReturnType<typeof resolveCloudflareD1Bindings>["d1Databases"] = []
  let providerOutput: ProviderOutputCatalog | undefined
  const siblingRuntimeGenerations = createProviderDeploymentOutputGenerationState()
  let resolved: ResolvedConfig | undefined
  let contributedTablesChecked: Promise<void> | undefined
  let runtimeConfig: ResolvedDBViteConfig | undefined
  let configReady: Promise<void> | undefined
  let vitest = false
  const generatedRoot = (root: string) => viteHubGeneratedCodeRoot(root, vitest ? "vitest" : "app")
  const generatedFile = (root: string, file: string) => resolve(generatedRoot(root), file.slice(".vitehub/".length))
  let generatedArtifacts: Promise<unknown> = Promise.resolve()
  let serverDirs: string[] | undefined
  let contributions: CollectedDatabaseContributions = { definitions: [], tables: [], uses: [] }
  let contributionFiles = new Set<string>()
  let contributionDependencyFiles = new Set<string>()
  let contributionDirectories = new Set<string>()

  function resolvedOptions() {
    return (resolved && getResolvedFeatureOptions<DatabaseOptions>(resolved, "database")) ?? options
  }

  function integrationReadReplication() {
    const database = resolvedOptions()
    return database && database.driver === "cloudflare" ? database.readReplication : undefined
  }

  function databaseRoot(database = resolvedOptions(), viteRoot = resolved?.root ?? process.cwd()) {
    return resolve(viteRoot, database && "projectRoot" in database ? database.projectRoot ?? "." : ".")
  }

  function databaseServerDirs(database = resolvedOptions(), root = databaseRoot(database)) {
    if (database && "nuxtServerDirs" in database) {
      // SAFETY: Only the Database Nuxt bridge sets `nuxtServerDirs`, and it always sets a string array.
      return (database as NuxtDatabaseViteOptions).nuxtServerDirs
    }
    return database && "projectRoot" in database && database.projectRoot !== undefined
      ? [resolve(root, "server")]
      : serverDirs
  }

  function getDiscoveryScope(viteRoot: string) {
    const database = resolvedOptions()
    const rootDir = databaseRoot(database, viteRoot)
    return { database, rootDir, serverDirs: databaseServerDirs(database, rootDir) }
  }

  function appDiscovery(config = resolved) {
    const root: unknown = config && Reflect.get(config, VITEHUB_PROJECT_ROOT)
    return { projectRoot: typeof root === "string" ? resolve(root) : resolveViteHubProjectRoot(config?.root ?? process.cwd()), serverDirs }
  }

  function tableNameOptions(strict = false): DatabaseTableNameOptions {
    const logger = resolved?.logger
    return {
      alias: viteStringAliases(resolved?.resolve?.alias),
      onFallback: strict ? undefined : message => logger ? logger.warn(message) : console.warn(message),
      worker: !strict && resolved?.command === "serve",
    }
  }

  async function resolveConfig(config: ResolvedConfig) {
    resolved = config
    vitest = viteHubGeneratedOwner(config) === "vitest"
    providerOutput = useProviderOutputCatalog(config)
    const scope = getDiscoveryScope(config.root)
    contributions = scope.database === false
      ? { definitions: [], tables: [], uses: [] }
      : await collectDatabaseContributions(config.plugins, { ...scope, appDiscovery: appDiscovery(config), projectRoot: resolveViteHubProjectRoot(config.root), root: config.root })
    const require = createRequire(pathToFileURL(resolve(databaseRoot(), "package.json")))
    contributionFiles = new Set(contributions.tables.flatMap(contribution => {
      try {
        return [normalize(require.resolve(contribution.definition.module))]
      }
      catch {
        return []
      }
    }))
    contributionDependencyFiles = new Set()
    const cliDiscovery = Reflect.get(config, "vitehubCliDiscovery") === true
    if (!cliDiscovery) {
      for (const file of contributionFiles) await collectSourceDependencies(file, require, contributionDependencyFiles)
    }
    contributionDirectories = new Set()
    for (const file of contributionFiles) {
      contributionDirectories.add(dirname(file))
    }
    const refresh = refreshRuntimeConfig()
    if (config.command === "serve" && !cliDiscovery) {
      // SAFETY: Vite always sets `logger`. Tests that call this hook pass a partial config without it.
      const logger = config.logger as ResolvedConfig["logger"] | undefined
      const report = (log: "warn" | "error") => (message: string) => logger ? logger[log](message) : console[log](message)
      refresh.then(() => {
        const database = resolvedOptions()
        if (runtimeConfig && !(database && "nuxtHostResource" in database)) {
          return warnContributedTablesNotGenerated(runtimeConfig, report("warn"), { alias: viteStringAliases(config.resolve?.alias) })
        }
      }).catch((error: unknown) => report("error")(error instanceof Error ? error.message : String(error)))
    }
    else await refresh
    mergeNitroCloudflareD1Bindings()
    installNitroPostgresRequestScope()
    installNitroRequestStats()
    installNitroDevRegistry()
    installNitroMigrateOnStart()
    installNitroEvents()
    installNitroPostgresShutdown()
    updateMigrateOnDeploy?.()
  }

  async function waitForGeneratedArtifacts() {
    let generation: Promise<unknown>
    do {
      generation = generatedArtifacts
      await generation
    } while (generation !== generatedArtifacts)
  }

  async function refreshRuntimeConfig(options: { strict?: boolean } = {}) {
    if (!resolved) return
    runtimeConfig = resolveDBViteConfig(resolvedOptions(), databaseRoot(), {
      contributions,
      generatedRoot: generatedRoot(databaseRoot()),
      implicitDefault: true,
      provisionRoot: resolved.root,
      serverDirs: databaseServerDirs(),
    })
    const config = runtimeConfig
    const root = databaseRoot()
    const schemaOptions = { ...tableNameOptions(options.strict), skipTypes: vitest, dev: resolved.command === "serve" }
    generatedArtifacts = generatedArtifacts.catch(() => {}).then(() => config
      ? writeGeneratedDatabaseArtifacts(config, schemaOptions)
      : vitest ? undefined : removeGeneratedDatabaseTypes(root))
    await waitForGeneratedArtifacts()
    return runtimeConfig
  }

  function mergeNitroCloudflareD1Bindings() {
    if (!nitroOptions || !runtimeConfig || getHostingProvider(nitroOptions.preset) !== "cloudflare") return
    const database = resolvedOptions()
    if (database && "nuxtHostResource" in database) return
    const hyperdrive = resolveCloudflareHyperdriveBindings(runtimeConfig)
    if (hyperdrive.length) {
      const wrangler = (nitroOptions.cloudflare ??= {}).wrangler ??= {}
      wrangler.hyperdrive = mergeCloudflareHyperdriveBindings(wrangler.hyperdrive, hyperdrive)
    }
    const { d1Databases, missingDatabaseIds } = resolveCloudflareD1Bindings(runtimeConfig, { provisionState: readProvisionStateSync(resolved?.root ?? process.cwd()) })
    missingD1Ids = missingDatabaseIds
    managedD1Bindings = d1Databases
    if (!d1Databases.length) return
    const bindings = d1Databases.map(binding => binding.migrations_dir
      ? { ...binding, migrations_dir: `${NITRO_MIGRATIONS_DIR}/${binding.binding}` }
      : binding)
    const wrangler = (nitroOptions.cloudflare ??= {}).wrangler ??= {}
    const merged = mergeCloudflareD1Bindings(wrangler.d1_databases, bindings)
    const sources = new Map(d1Databases.map(binding => [binding.binding, binding.migrations_dir]))
    nitroMigrations = merged.flatMap(({ binding, migrations_dir: target }) => {
      const source = sources.get(binding)
      return source && target ? [{ binding, source: resolve(databaseRoot(), source), target }] : []
    })
    assertD1MigrationTargets(merged, nitroMigrations.map(item => item.target))
    wrangler.d1_databases = merged
  }

  function writeNitroModule(file: string, source: string) {
    const path = generatedFile(databaseRoot(), file)
    writeFileIfChangedSync(path, source)
    return path.split(sep).join("/")
  }

  function installNitroPostgresRequestScope() {
    if (!nitroOptions || !runtimeConfig || !(usesPostgres(runtimeConfig) || usesD1ReadReplication(runtimeConfig)) || getHostingProvider(nitroOptions.preset) !== "cloudflare") return
    const handler = writeNitroModule(NITRO_REQUEST_SCOPE_MIDDLEWARE, renderNitroRequestScopeMiddleware())
    const handlers = nitroOptions.handlers ??= []
    if (!handlers.some(item => item.handler === handler)) handlers.unshift({ handler, middleware: true, route: "/**" })
  }

  function installNitroRequestStats() {
    const database = resolvedOptions()
    if (!nitroOptions || !runtimeConfig || (database && "nuxtHostResource" in database)) return
    if (getHostingProvider(nitroOptions.preset) === "cloudflare") {
      const wrangler = (nitroOptions.cloudflare ??= {}).wrangler ??= {}
      const flags = Array.isArray(wrangler.compatibility_flags) ? [...wrangler.compatibility_flags] : []
      if (!flags.includes("nodejs_als")) flags.push("nodejs_als")
      wrangler.compatibility_flags = flags
    }
    const handler = writeNitroModule(NITRO_REQUEST_STATS_MIDDLEWARE, renderNitroRequestStatsMiddleware())
    const handlers = nitroOptions.handlers ??= []
    if (!handlers.some(item => item.handler === handler)) handlers.unshift({ handler, middleware: true, route: "/**" })
  }

  function renderViteShippedMigrationsModule() {
    const provider = resolved?.command === "build" ? resolveHostedProvider(resolved, nitroOptions) : undefined
    const tables = provider === "cloudflare" ? resolveWranglerMigrationTables(resolved!.root, nitroOptions?.cloudflare?.wrangler?.d1_databases) : undefined
    return renderShippedMigrationsModule(runtimeConfig, resolveMigrateOnStart(resolvedOptions()), provider ? `The build targets ${provider}.` : undefined, tables)
  }

  function installNitroDevRegistry() {
    if (!nitroOptions?.dev || !runtimeConfig) return
    const plugin = writeNitroModule(NITRO_DEV_REGISTRY_PLUGIN, "import \"@vite-hub/database/runtime/registry\"\n\nexport default function viteHubDatabaseDevRegistry() {}\n")
    const plugins = nitroOptions.plugins ??= []
    if (!plugins.includes(plugin)) plugins.push(plugin)
  }

  function installNitroMigrateOnStart() {
    const database = resolvedOptions()
    const settings = resolveMigrateOnStart(database)
    if (!nitroOptions || !runtimeConfig || !settings || Reflect.get(resolved ?? {}, "vitehubCliDiscovery") === true || nitroOptions.preset === "nitro-prerender" || (database && "nuxtHostResource" in database)) return
    const dev = Boolean(nitroOptions.dev)
    const host = resolveHost({ nitro: nitroOptions }) ?? resolveHostPreset({ nitro: nitroOptions })
    const databases = dev
      ? selectDevMigrateOnStartDatabases(runtimeConfig)
      : selectMigrateOnStartDatabases(runtimeConfig, settings, host)
    const packageDir = computePackageDir(import.meta.url)
    const source = renderMigrateOnStartPlugin(runtimeConfig, {
      databases,
      dev,
      postgresServers: dev && settings.explicit,
      localDatabases: dev ? [] : selectLocalStartDatabases(runtimeConfig, settings, host),
      registryImport: resolveRuntimeModule(packageDir, "runtime/registry"),
      migrationsImport: DB_INTERNAL_VIRTUAL_MIGRATIONS_ID,
      runtimeImport: resolveRuntimeModule(packageDir, "runtime/migrate-on-start"),
    })
    if (!source) return
    const plugin = writeNitroModule(migrateOnStartPluginFile, source)
    const plugins = nitroOptions.plugins ??= []
    if (!plugins.includes(plugin)) plugins.push(plugin)
  }

  function eventListeners() {
    return findEventListeners(databaseServerDirs() ?? [resolve(databaseRoot(), "server")])
  }

  function hasPackageEvents(plugins: readonly unknown[] = []) {
    return plugins.some(plugin => isRecord(plugin) && isRecord(plugin.vitehub) && plugin.vitehub.events === true)
  }

  async function discoverPackageEvents(context: ContributionContext) {
    if (hasPackageEvents(context.plugins)) return true
    for (const plugin of context.plugins ?? []) {
      if (!isRecord(plugin) || !isRecord(plugin.vitehub) || typeof plugin.vitehub.discoverEvents !== "function") continue
      if (await plugin.vitehub.discoverEvents(context)) return true
    }
    return false
  }

  function installNitroEvents() {
    if (!nitroOptions || !runtimeConfig) return
    const listeners = eventListeners()
    if (!listeners.length && !hasPackageEvents(resolved?.plugins)) return
    const plugin = writeNitroModule(eventsPluginFile, renderEventsPlugin(listeners, resolveRuntimeModule(computePackageDir(import.meta.url), "events")))
    const plugins = nitroOptions.plugins ??= []
    if (!plugins.includes(plugin)) plugins.push(plugin)
  }

  function installNitroPostgresShutdown() {
    const database = resolvedOptions()
    if (!nitroOptions || !usesLongRunningServerEntry(nitroOptions) || !runtimeConfig || !usesPostgres(runtimeConfig) || (database && "nuxtHostResource" in database)) return
    const plugin = resolveRuntimeModule(computePackageDir(import.meta.url), "runtime/postgres-shutdown")
    const plugins = nitroOptions.plugins ??= []
    if (!plugins.includes(plugin)) plugins.push(plugin)
  }

  function bundlesLibsql() {
    if (resolved?.command !== "build") return true
    if (runtimeConfig && !usesSqlite(runtimeConfig)) return false
    if (resolveHostedProvider(resolved, nitroOptions) !== "cloudflare") return true
    return runtimeConfig ? usesRemoteLibsql(runtimeConfig) : false
  }

  async function copyNitroMigrations(serverDir: string) {
    if (!nitroMigrations.length) return
    await rm(resolve(serverDir, NITRO_MIGRATIONS_DIR), { force: true, recursive: true })
    await Promise.all(nitroMigrations.map(({ source, target }) => copyD1MigrationFiles(source, resolve(serverDir, target))))
  }

  return {
    name: DB_VITE_PLUGIN_NAME,
    enforce: "pre",
    api: {
      deploymentEnv: context => databaseDeploymentEnv(runtimeConfig, context),
      getConfig: () => runtimeConfig,
      getDefaultDatabaseName: () => {
        const resolution = resolveDefaultDatabase(runtimeConfig?.databaseNames ?? [])
        return resolution.status === "resolved" ? resolution.name : undefined
      },
      getDiscoveryScope,
      getProjectRoot: databaseRoot,
      isEnabled: () => resolvedOptions() !== false,
      refresh: () => refreshRuntimeConfig(),
      whenConfigResolved: () => configReady,
    },
    nitro: {
      name: "@vite-hub/database/cloudflare-bindings",
      setup(nitro) {
        nitroOptions = nitro.options
        if (isWebContainer()) nitro.options.traceDeps = [...new Set([...nitro.options.traceDeps ?? [], ...wasmSqliteTraceDeps])]
        mergeNitroCloudflareD1Bindings()
        installNitroPostgresRequestScope()
        installNitroRequestStats()
        installNitroDevRegistry()
        installNitroMigrateOnStart()
        installNitroEvents()
        installNitroPostgresShutdown()
        const hooks: DatabaseNitroHooks = nitro.hooks
        updateMigrateOnDeploy = installMigrateOnDeploy({ hooks, options: nitro.options }, () => {
          const database = resolvedOptions()
          if (!database || !database.migrateOnDeploy || "nuxtHostResource" in database || !runtimeConfig) return
          return {
            bindings: nitroMigrations.map(item => item.binding),
            config: runtimeConfig,
            discovery: resolved != null && Reflect.get(resolved, "vitehubCliDiscovery") === true,
            missingD1Ids,
          }
        })
        hooks.hook("vitehub:bundle:rules", (rules) => {
          const rule = libsqlStartupRule(runtimeConfig, nitro.options.preset)
          if (rule) rules.push(rule)
        })
        hooks.hook("compiled", async () => {
          const database = resolvedOptions()
          if (database && "nuxtHostResource" in database) return
          const { serverDir } = nitro.options.output
          if (nitroOptions && getHostingProvider(nitroOptions.preset) === "cloudflare") {
            await collapseGeneratedWranglerD1Bindings(serverDir, nitroMigrations.map(item => item.target))
            await writeManagedD1Bindings(serverDir, managedD1Bindings)
          }
          await copyNitroMigrations(serverDir)
        })
      },
    },
    vitehub: {
      schedules: async (context) => {
        const database = resolvedOptions()
        if (database === false) return []
        const root = database && "projectRoot" in database && database.projectRoot !== undefined
          ? databaseRoot(database, context.root)
          : context.projectRoot
        const directories = databaseServerDirs(database, root) ?? context.serverDirs ?? ["server"]
        if (!findEventListeners(directories.map(directory => resolve(root, directory))).length && !await discoverPackageEvents(context)) return []
        const module = generatedFile(root, eventsSweepScheduleFile)
        writeFileIfChangedSync(module, renderEventsSweepSchedule())
        return [{ definition: { module }, name: "events/sweep", reason: "Runs the due Events deliveries again, so a retry does not wait for the next emit." }]
      },
      durability: () => {
        if (!runtimeConfig) return []
        const module = generatedFile(databaseRoot(), ".vitehub/database/durability.mjs")
        writeFileIfChangedSync(module, renderDatabaseDurabilityModule(runtimeConfig, resolved?.command === "serve"))
        return [{ export: "databaseDurability", input: {}, module, primitive: "database" }]
      },
      cli: async () => {
        const db = resolvedOptions()
        if (db === false) return
        const contributor = createDbCliContributor(db?.cli, refreshRuntimeConfig, () => viteStringAliases(resolved?.resolve?.alias))
        const provision = [createDatabaseProvisionStep(databaseRoot, db, () => ({ contributions, serverDirs: databaseServerDirs() }))]
        return contributor ? { ...contributor, provision } : { namespaces: [], provision }
      },
      inspect: () => {
        const database = resolvedOptions()
        if (database === false) return
        return {
          definitions: [{
            kind: "database",
            label: "Databases",
            list: () => inspectDatabaseDefinitions({
              appDiscovery: appDiscovery(),
              http: !!cloudflareOptions(database)?.http,
              implicitDefault: true,
              options: database,
              plugins: resolved?.plugins,
              projectRoot: resolveViteHubProjectRoot(resolved?.root ?? process.cwd()),
              readReplication: integrationReadReplication(),
              rootDir: databaseRoot(),
              serverDirs: databaseServerDirs(),
              viteRoot: resolved?.root,
            }),
          }],
          resources: () => inspectDatabaseResources({
            contributions,
            options: resolvedOptions(),
            provisionRoot: resolved?.root ?? process.cwd(),
            rootDir: databaseRoot(),
            serverDirs: databaseServerDirs(),
          }),
        }
      },
    },
    config: {
      order: "pre",
      handler(config, env) {
        vitest = viteHubGeneratedOwner(config) === "vitest"
        markViteConfigPlugin(env, DB_VITE_PLUGIN_NAME)
        serverDirs = (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS] ?? serverDirs
        deferServerEnv(config, application => {
          const database = getResolvedFeatureOptions<DatabaseOptions>(application, "database") ?? options
          if (database === false) return
          const root = databaseRoot(database, application.root ?? process.cwd())
          const implicitDefault = !(database && "nuxtHostResource" in database)
          let definitions: ResolvedDBViteConfig | undefined
          try {
            definitions = resolveDBViteConfig(database, root, { generatedRoot: generatedRoot(root), implicitDefault, provisionState: {}, serverDirs: databaseServerDirs(database, root) })
          }
          catch {
            // Defer database configuration errors until configResolved runs.
          }
          const nitro = (application as { nitro?: DatabaseNitroHost["options"] }).nitro
          contributeServerEnv(application, "database", databaseServerEnv(definitions, getDeploymentHost(application) ?? resolveHost({ nitro }), nitro?.cloudflare?.wrangler?.hyperdrive))
        })
      },
    },
    configResolved(config) {
      return configReady = resolveConfig(config)
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) {
        return
      }

      return {
        resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) },
      }
    },
    buildStart() {
      const database = resolvedOptions()
      if (resolved?.command === "build" && runtimeConfig && !(database && "nuxtHostResource" in database)) {
        const databases = pgliteDatabases(runtimeConfig)
        if (databases.length) throw databaseErrorDiagnostics.DATABASE_PGLITE_IN_BUILD({ databases })
      }
      if (resolved && runtimeConfig && !(database && "nuxtHostResource" in database) && !shouldSkipViteProviderBuild(resolved.command)) {
        const host = resolveHostingProvider(resolved, nitroOptions)
        assertDrizzlePostgresHost(runtimeConfig, host)
        if (host === "cloudflare") {
          const { unresolved } = resolveCloudflareD1Bindings(runtimeConfig, { provisionState: readProvisionStateSync(resolved.root) })
          assertDefinitionD1Resources(runtimeConfig, contributions, unresolved.map(binding => binding.database))
        }
        const deployment = resolveHost({ hosting: getDeploymentHost(resolved), nitro: nitroOptions?.preset ? nitroOptions : Reflect.get(resolved, "nitro") })
        if (deployment === "aws-lambda") assertHostedDatabaseConnections(runtimeConfig, contributions, deployment)
        else if (host === "vercel" || host === "netlify") assertHostedDatabaseConnections(runtimeConfig, contributions, host)
      }
      resetProviderOutputRuntime(providerOutput)
      siblingRuntimeGenerations.capture(this, providerOutput)
      if (resolved?.command === "build" && runtimeConfig && !(database && "nuxtHostResource" in database)) {
        contributedTablesChecked ??= assertContributedTablesGenerated(runtimeConfig, { alias: viteStringAliases(resolved.resolve?.alias) })
        return contributedTablesChecked
      }
    },
    async handleHotUpdate(context) {
      if (!runtimeConfig) return

      const changedFile = normalizeModulePath(context.file)
      const isDatabaseUpdate = [...runtimeConfig.definitions.map(definition => definition.handler), ...contributionDependencyFiles].some(file =>
        normalizeModulePath(file) === changedFile
        || moduleGraphContainsFile(context.server, file, changedFile, context.modules),
      ) || [...contributionDirectories].some(directory => changedFile === directory || changedFile.startsWith(`${normalizeModulePath(directory)}/`))
      if (!isDatabaseUpdate) return

      await refreshRuntimeConfig()

      for (const id of [
        RESOLVED_DB_VIRTUAL_SCHEMA_ID,
        RESOLVED_DB_VIRTUAL_DATABASES_ID,
        RESOLVED_DB_VIRTUAL_MIGRATIONS_ID,
        RESOLVED_DB_VIRTUAL_DEFINITION_DEFAULTS_ID,
        ...Object.values(runtimeConfig?.generatedSchemaFilesByDatabase ?? {}),
      ]) {
        const module = context.server.moduleGraph.getModuleById(id)
        if (module) context.server.moduleGraph.invalidateModule(module)
      }
    },
    async buildEnd(error) {
      const resetRuntimeContribution = () => {
        providerOutput?.resetRuntimeContributions(siblingRuntimeGenerations.get(this), "database")
      }
      if (error) {
        resetRuntimeContribution()
        await siblingRuntimeGenerations.reset(this, providerOutput, error)
        return
      }
      if (!resolved || !runtimeConfig || shouldSkipViteProviderBuild(resolved.command)) {
        resetRuntimeContribution()
        return
      }
      const provider = resolveHostedProvider(resolved, nitroOptions)
      if (!provider) {
        resetRuntimeContribution()
        return
      }
      const runtimeDir = generatedFile(databaseRoot(), HOSTED_RUNTIME_DIR)
      if (!supportsHostedDatabaseRuntime(provider, runtimeConfig, readProvisionStateSync(resolved.root))) {
        resetRuntimeContribution()
        const database = resolvedOptions()
        if (provider === "vercel" && database && "nuxtHostResource" in database) return
        await Promise.all([
          rm(resolve(runtimeDir, `${provider}-runtime.mjs`), { force: true }),
          rm(resolve(runtimeDir, "definition-defaults.mjs"), { force: true }),
        ])
        return
      }
      assertHostedDatabaseRuntimeResources(runtimeConfig, [provider])
      const tables = provider === "cloudflare" ? resolveWranglerMigrationTables(resolved.root, nitroOptions?.cloudflare?.wrangler?.d1_databases) : undefined
      const definitionDefaults = await writeHostedDatabaseRuntimeModules(runtimeDir, runtimeConfig, [provider], undefined, tables)
      const runtimeModule = resolve(runtimeDir, `${provider}-runtime.mjs`)
      contributeProviderRuntime(providerOutput, {
        owner: "database",
        runtimeModules: provider === "cloudflare"
          ? { cloudflare: runtimeModule, "cloudflare-definition-defaults": definitionDefaults }
          : { vercel: runtimeModule, "vercel-definition-defaults": definitionDefaults },
      }, siblingRuntimeGenerations.get(this))
    },
    async closeBundle() {
      if (resolved?.command === "serve") await waitForGeneratedArtifacts().catch(() => {})
    },
    resolveId: {
      filter: { id: [
        /^(?:(?:#|virtual:)vitehub\/database\/(?:schema|databases|migrations)|#vitehub\/database\/(?:definition-defaults|definition-runtime|libsql))$/,
        /^(?:@vite-hub\/database|vite-hub\/database)$/,
        /(?:^|[\\/])(?:(?:@vite-hub[\\/]database|database)[\\/]dist[\\/]index|vite-hub[\\/]dist[\\/]database)\.js$/,
      ] },
      handler(id, importer) {
        if (id === "#vitehub/database/definition-runtime") {
          if (resolved?.command === "build" && resolveHostingProvider(resolved, nitroOptions) === "netlify") return resolveRuntimeModule(computePackageDir(import.meta.url), "runtime/definition-hosted")
          return
        }
        if (id === DB_LIBSQL_IMPORT) return bundlesLibsql() ? undefined : resolveRuntimeModule(computePackageDir(import.meta.url), "runtime/libsql-disabled")
        const virtualId = resolveDatabaseVirtualId(id)
        if (virtualId) return virtualId
        if (importer && runtimeConfig && importsDatabaseRoot(id) && isDefinitionModule(runtimeConfig, importer)) {
          return resolveRuntimeModule(computePackageDir(import.meta.url), "definition")
        }
      },
    },
    transform: {
      filter: { id: [/(?:^|[\\/])(?:@vite-hub[\\/]database|database)[\\/]dist[\\/]runtime[\\/]registry\.js$/, DRIZZLE_POSTGRES_NODE_ENTRY_AND_TRANSPORT] },
      handler(code, id) {
        if (DB_REGISTRY_ENTRY_PATTERN.test(normalize(id))) return rewriteRegistryVirtualImports(code)
        if (resolved?.command === "build" && runtimeConfig && drizzlePostgresDatabases(runtimeConfig).length && DRIZZLE_POSTGRES_NODE_ENTRY_AND_TRANSPORT.test(id)) return keepDrizzlePostgresTransport(code)
      },
    },
    load: {
      filter: { id: /^\0#vitehub\/database\/(?:schema|databases|migrations|definition-defaults)$/ },
      handler(id) {
        if (id === RESOLVED_DB_VIRTUAL_SCHEMA_ID) return waitForGeneratedArtifacts().then(() => renderSchemaModule(runtimeConfig))
        if (id === RESOLVED_DB_VIRTUAL_DATABASES_ID) return waitForGeneratedArtifacts().then(() => renderDatabasesModule(runtimeConfig, resolved?.command === "serve", devServerTargetsCloudflare(resolved) ? "d1" : undefined))
        if (id === RESOLVED_DB_VIRTUAL_MIGRATIONS_ID) return waitForGeneratedArtifacts().then(() => renderViteShippedMigrationsModule())
        if (id === RESOLVED_DB_VIRTUAL_DEFINITION_DEFAULTS_ID) {
          const options = resolvedOptions()
          return `export default ${serializeGeneratedRegistry({
            ...runtimeConfig?.definitionDefaults ?? {
              ...(options && options.driver === "cloudflare" ? { cloudflare: cloudflareOptions(options) ?? {} } : {}),
              ...(options && options.connection ? { connection: options.connection } : {}),
            },
            ...(resolved?.command === "serve" ? { dev: true } : {}),
          })}\n`
        }
      },
    },
  }
}
