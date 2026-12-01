import { mkdir, writeFile } from "node:fs/promises"

import { computePackageDir, createImportPath, resolveRuntimeModule as resolveRuntimeFromPkg } from "@vite-hub/internal/build/paths"
import { readProvisionedId } from "@vite-hub/internal/provision-state"
import { resolve } from "pathe"

import { isUnsetRuntimeEnvValue, resolveConfigValue, unsetConfigValueEnvNames, withConfigValueFallback } from "../config-value.ts"
import { definitionMayUseUnreadD1Http, isImplicitDefaultDatabase, isStaticD1HttpDefinition, mayUseRemoteLibsql, readDatabaseDefinitionConnectionIsStatic, serializeGeneratedRegistry } from "../config.ts"
import { implicitDefaultDatabaseContributions } from "../contributions.ts"
import { resolveCloudflareD1Bindings } from "./cloudflare.ts"
import { renderDatabaseRuntimeModule } from "./runtime-module.ts"
import { renderDatabaseConfigExpression, renderPostgresDatabaseExpression, renderPostgresRuntimeImports, usesSqlite } from "./runtime-config-expression.ts"

import type { ProvisionState } from "@vite-hub/internal/provision"
import type { CollectedDatabaseContributions } from "../contributions.ts"
import type { DatabaseConfigValue, ResolvedDBViteConfig, ResolvedDrizzleDatabaseConfig } from "../types.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

export const dbPackageName = "@vite-hub/database"
const packageDir = computePackageDir(import.meta.url)
const resolveRuntimeModule = (modulePath: string) => resolveRuntimeFromPkg(packageDir, modulePath)

export type DBProvider = "cloudflare" | "vercel"

function normalizeDefinitionDefaults(defaults: ResolvedDBViteConfig["definitionDefaults"]): ResolvedDBViteConfig["definitionDefaults"] {
  if (!defaults.cloudflare || defaults.cloudflare.binding === undefined) return defaults
  return {
    ...defaults,
    cloudflare: {
      ...defaults.cloudflare,
      binding: defaults.cloudflare.binding.trim() || undefined,
    },
  }
}

export function usesD1HttpOnly(runtimeConfig: ResolvedDBViteConfig) {
  return runtimeConfig.databaseNames.length > 0
    && runtimeConfig.databaseNames.every(name => Boolean(runtimeConfig.databases[name]?.cloudflare?.http))
    && runtimeConfig.definitions.every(definition => isStaticD1HttpDefinition(definition.handler))
}

/**
 * Reports whether a SQLite Database of the app can query a libSQL server. A hosted runtime opens libSQL only for a
 * remote URL, so without one the build ships no libSQL client: a Cloudflare build then reaches its Databases through
 * D1 only.
 */
export function usesRemoteLibsql(runtimeConfig: ResolvedDBViteConfig): boolean {
  return runtimeConfig.definitions.some((definition) => {
    const database = runtimeConfig.databases[definition.name]
    return database?.dialect !== "postgresql" && (!database || mayUseRemoteLibsql(definition.handler, database))
  })
}

function renderRuntimeModule(file: string, runtimeConfig: ResolvedDBViteConfig, provider: DBProvider, shippedMigrations?: string) {
  const imports = runtimeConfig.definitions.flatMap((definition, index) => [
    `import definition_${index} from ${JSON.stringify(createImportPath(file, definition.handler))}`,
    `import schema_${index}, { relations as relations_${index} } from ${JSON.stringify(createImportPath(file, runtimeConfig.generatedSchemaFilesByDatabase[definition.name]!))}`,
  ])
  const databaseEntries = runtimeConfig.databaseNames.map((name, index) => [
    `  [${JSON.stringify(name)}]: {`,
    runtimeConfig.databases[name]?.dialect === "postgresql"
      ? `    db: ${renderPostgresDatabaseExpression(name, runtimeConfig, `definition_${index}`, `schema_${index}`, `relations_${index}`)},`
      : `    db: createHostedDrizzleDb(${renderDatabaseConfigExpression(name, runtimeConfig, `definition_${index}`)}, relations_${index}),`,
    `    relations: relations_${index},`,
    `    schema: schema_${index},`,
    "  },",
  ].join("\n"))

  return renderDatabaseRuntimeModule({
    chunkParametersImport: createImportPath(file, resolveRuntimeModule("runtime/chunk-parameters")),
    createAgentDatabaseImport: createImportPath(file, resolveRuntimeModule("runtime/agent")),
    databaseEntries,
    postgresConnectionImport: createImportPath(file, resolveRuntimeModule("runtime/postgres-connection")),
    ensureMigrationsImport: createImportPath(file, resolveRuntimeModule("runtime/migrate-on-start")),
    imports: [
      ...(usesSqlite(runtimeConfig) ? [`import { createHostedDrizzleDb, resolveRuntimeCloudflareConfig } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule(usesRemoteLibsql(runtimeConfig) ? "runtime/hosted" : "runtime/d1")))}`] : []),
      ...renderPostgresRuntimeImports(runtimeConfig, module => createImportPath(file, resolveRuntimeModule(module))),
      "",
      ...imports,
    ],
    migrations: shippedMigrations ? { import: createImportPath(file, shippedMigrations) } : { unsupported: `The build targets ${provider}.` },
    useDatabaseImport: createImportPath(file, resolveRuntimeModule("runtime/use-database")),
  })
}

/** Fails when a Cloudflare runtime module would hold a native D1 Database without a resolved resource. Vercel uses `assertVercelDatabaseConnections`. */
export function assertHostedDatabaseRuntimeResources(runtimeConfig: ResolvedDBViteConfig, providers: readonly DBProvider[] = ["cloudflare"]) {
  if (!providers.includes("cloudflare")) return
  const unprojectedNativeDatabases = runtimeConfig.databaseNames.filter((name) => {
    const database = runtimeConfig.databases[name]
    if (database?.dialect === "postgresql") return false
    const projection = runtimeConfig.definitionDefaults.cloudflareProjections?.[name]
    const cloudflare = database?.cloudflare ?? runtimeConfig.definitionDefaults.cloudflare
    return (projection?.resource === "opaque" || (projection?.resource === "configured" && !projection.binding))
      && cloudflare && !cloudflare.http && !isRemoteLibsqlConnectionUrl(database?.connection?.url)
  })
  if (unprojectedNativeDatabases.length) {
    const opaqueNativeDatabases = unprojectedNativeDatabases.filter(name => runtimeConfig.definitionDefaults.cloudflareProjections[name]?.resource === "opaque")
    if (opaqueNativeDatabases.length) {
      throw databaseErrorDiagnostics.DATABASE_OPAQUE_CLOUDFLARE_CONFIG({ databases: opaqueNativeDatabases })
    }
    throw databaseErrorDiagnostics.DATABASE_MISSING_D1_RESOURCE({ databases: unprojectedNativeDatabases, missing: "a resolved `cloudflare.databaseName`", unsetUrlEnv: unsetConnectionUrlEnv(runtimeConfig, unprojectedNativeDatabases) })
  }
  resolveCloudflareD1Bindings(runtimeConfig)
}

/**
 * Writes hosted modules before a framework resolves its generated runtime aliases. A build calls
 * `assertHostedDatabaseRuntimeResources` first; `nuxt prepare` writes the modules for types without the check.
 */
export async function writeHostedDatabaseRuntimeModules(
  generatedDir: string,
  runtimeConfig: ResolvedDBViteConfig,
  providers: readonly DBProvider[] = ["cloudflare", "vercel"],
  /** The shipped migrations module of a Node build whose Databases use D1 over HTTP. Hosted builds ship none. */
  shippedMigrations?: string,
) {
  const definitionDefaults = normalizeDefinitionDefaults(runtimeConfig.definitionDefaults)
  const normalizedRuntimeConfig = { ...runtimeConfig, definitionDefaults }
  const definitionDefaultsFile = resolve(generatedDir, "definition-defaults.mjs")
  await mkdir(generatedDir, { recursive: true })
  await Promise.all([
    writeFile(definitionDefaultsFile, `export default ${serializeGeneratedRegistry(definitionDefaults)}\n`, "utf8"),
    ...providers.map(async (provider) => {
      const file = resolve(generatedDir, `${provider}-runtime.mjs`)
      await writeFile(file, renderRuntimeModule(file, normalizedRuntimeConfig, provider, shippedMigrations), "utf8")
    }),
  ])
  return definitionDefaultsFile
}

// Explicit env-resolved id wins; otherwise fall back to a provisioned id from Provision State.
function resolveDatabaseId(runtimeConfig: ResolvedDBViteConfig, name: string, provisionState: ProvisionState): string | undefined {
  return resolveConfigValue(runtimeConfig.databases[name]?.cloudflare?.databaseId)
    ?? readProvisionedId(provisionState, "cloudflare", "d1", name)
}

function isRemoteLibsqlConnectionUrl(value: DatabaseConfigValue | undefined) {
  const url = resolveConfigValue(value)
  return typeof url === "string"
    ? /^(?:libsql:|https?:\/\/)/i.test(url)
    : typeof value !== "undefined"
}

function hasConfigValue(value: DatabaseConfigValue | undefined) {
  const databaseId = resolveConfigValue(value)
  return typeof databaseId === "string"
    ? Boolean(databaseId.trim())
    : typeof value !== "undefined"
}

// A Postgres Definition runs on Cloudflare through a generated Hyperdrive binding or a direct connection URL.
function hasCloudflarePostgresConnection(database: ResolvedDBViteConfig["databases"][string]) {
  return hasConfigValue(database.hyperdrive?.hyperdriveId) || hasConfigValue(database.connection?.url)
}

function getCloudflareUnsupportedDatabases(runtimeConfig: ResolvedDBViteConfig, provisionState: ProvisionState) {
  return runtimeConfig.databaseNames.filter((name) => {
    const database = runtimeConfig.databases[name]
    if (database?.dialect === "postgresql") return !hasCloudflarePostgresConnection(database)
    if (runtimeConfig.definitionDefaults.cloudflareProjections[name]?.externalBinding) return false
    const hasD1Binding = hasConfigValue(resolveDatabaseId(runtimeConfig, name, provisionState)) || hasConfigValue(database?.cloudflare?.databaseName)
    return !hasD1Binding && !isRemoteLibsqlConnectionUrl(database?.connection?.url)
  })
}

function getCloudflareDatabasesMissingNames(runtimeConfig: ResolvedDBViteConfig, provisionState: ProvisionState) {
  return runtimeConfig.databaseNames.filter((name) => {
    const database = runtimeConfig.databases[name]
    if (database?.dialect === "postgresql") return false
    if (runtimeConfig.definitionDefaults.cloudflareProjections[name]?.externalBinding) return false
    const cloudflare = runtimeConfig.databases[name]?.cloudflare
    return hasConfigValue(resolveDatabaseId(runtimeConfig, name, provisionState))
      && !hasConfigValue(resolveConfigValue(cloudflare?.databaseName))
      && !cloudflare?.http
      && !isRemoteLibsqlConnectionUrl(database?.connection?.url)
  })
}

function getVercelUnsupportedDatabases(runtimeConfig: ResolvedDBViteConfig) {
  return runtimeConfig.databaseNames.filter((name) => {
    const database = runtimeConfig.databases[name]
    // A Vercel Function runs on Node, so postgres.js reads the PG* variables when the Definition has no `connection.url`.
    if (database?.dialect === "postgresql") return false
    const projection = runtimeConfig.definitionDefaults.cloudflareProjections[name]
    const provisionedId = projection?.resource === "opaque" ? undefined : projection?.provisionedId
    const hasD1Http = Boolean(database?.cloudflare?.http)
      && hasConfigValue(withConfigValueFallback(database.cloudflare?.databaseId, provisionedId))
    if (hasD1Http || isRemoteLibsqlConnectionUrl(database?.connection?.url)) return false
    if (isUnsetRuntimeEnvValue(database?.connection?.url)) return false
    const definition = runtimeConfig.definitions.find(item => item.name === name)
    return !definition || (readDatabaseDefinitionConnectionIsStatic(definition.handler) && !definitionMayUseUnreadD1Http(definition.handler))
  })
}

/**
 * Fails a Cloudflare build for a SQLite Definition without a D1 resource, including bindings the host could not resolve.
 * The implicit default Database is checked only when a contributed table or use needs it: an app can enable `database`
 * and never query it. Nuxt checks incomplete bindings separately against its host resource.
 */
export function assertDefinitionD1Resources(runtimeConfig: ResolvedDBViteConfig, contributions: CollectedDatabaseContributions, unresolvedDatabases: readonly string[] = []) {
  const implicitDefaultUsed = implicitDefaultDatabaseContributions(contributions).length > 0
  const databases = runtimeConfig.definitions.filter((definition) => {
    const database = runtimeConfig.databases[definition.name]!
    return (implicitDefaultUsed || !isImplicitDefaultDatabase(definition)) && database.dialect === "sqlite" && (!database.cloudflare || unresolvedDatabases.includes(definition.name)) && !hasRemoteDefinitionRuntime(database)
  }).map(definition => definition.name)
  if (!databases.length) return
  // The implicit default Database has no Definition file, so it takes its D1 resource from the module options.
  const options = runtimeConfig.definitions.some(isImplicitDefaultDatabase) ? "database" : "cloudflare"
  throw databaseErrorDiagnostics.DATABASE_MISSING_D1_RESOURCE({ databases, missing: `\`${options}.databaseName\``, unsetUrlEnv: unsetConnectionUrlEnv(runtimeConfig, databases) })
}

export function unsetConnectionUrlEnv(runtimeConfig: ResolvedDBViteConfig, databases: readonly string[]) {
  return databases.flatMap((database) => {
    const names = [...new Set(unsetConfigValueEnvNames(runtimeConfig.databases[database]?.connection?.url))]
    return names.length ? [{ database, names }] : []
  })
}

export function assertVercelDatabaseConnections(runtimeConfig: ResolvedDBViteConfig, contributions: CollectedDatabaseContributions) {
  const implicitDefaultUsed = implicitDefaultDatabaseContributions(contributions).length > 0
  const unsupported = new Set(getVercelUnsupportedDatabases(runtimeConfig))
  const databases = runtimeConfig.definitions
    .filter(definition => unsupported.has(definition.name) && (implicitDefaultUsed || !isImplicitDefaultDatabase(definition)))
    .map(definition => definition.name)
  if (databases.length) throw databaseErrorDiagnostics.DATABASE_MISSING_HOSTED_CONNECTION({ databases })
}

/** Reports whether a Definition reaches its database over the network: D1 HTTP or a remote libSQL URL. */
export function hasRemoteDefinitionRuntime(database: ResolvedDrizzleDatabaseConfig) {
  if (database.cloudflare?.http) return true
  const url = resolveConfigValue(database.connection?.url)
  return typeof url === "string" && /^(?:libsql:|https?:\/\/|wss?:\/\/)/i.test(url)
}

export function usesLongRunningServerEntry(options: { dev?: boolean, entry?: string, preset?: string }) {
  if (options.dev || options.preset === "nitro-prerender" || !options.entry) return false
  return /\/presets\/(?:node\/runtime\/node-(?:server|cluster)|bun\/runtime\/bun)(?:\.mjs)?$/.test(options.entry.replaceAll("\\", "/"))
}

/** Reports whether the hosted runtime module can serve every configured database on the provider. */
export function supportsHostedDatabaseRuntime(provider: DBProvider, runtimeConfig: ResolvedDBViteConfig, provisionState: ProvisionState) {
  return provider === "cloudflare"
    ? getCloudflareUnsupportedDatabases(runtimeConfig, provisionState).length === 0
      && getCloudflareDatabasesMissingNames(runtimeConfig, provisionState).length === 0
    : getVercelUnsupportedDatabases(runtimeConfig).length === 0
}
