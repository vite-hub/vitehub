interface RenderDatabaseRuntimeModuleOptions {
  chunkParametersImport: string
  createAgentDatabaseImport: string
  databaseEntries: string[]
  ensureMigrationsImport: string
  imports: string[]
  postgresConnectionImport: string
  setup?: string[]
  migrations: { import: string } | { unsupported: string }
  shareWithNodeCopy?: boolean
  useDatabaseImport: string
}

/**
 * Renders the runtime Database registry that Nuxt and hosted functions alias `@vite-hub/database/runtime/registry` to.
 * Database Definitions import `@vite-hub/database`, which re-exports this module, and this module imports the
 * Definitions. It reads them only on the first Database access, so the import cycle works in any load order.
 */
export function renderDatabaseRuntimeModule(options: RenderDatabaseRuntimeModuleOptions): string {
  return [
    `import { createAgentDatabase, createDatabaseBindingLookup, defaultDatabaseNotConfiguredError, pingDatabaseEntries } from ${JSON.stringify(options.createAgentDatabaseImport)}`,
    `import { createUseDatabase${options.shareWithNodeCopy ? ", shareRuntimeDatabases" : ""} } from ${JSON.stringify(options.useDatabaseImport)}`,
    `export { chunkParameters } from ${JSON.stringify(options.chunkParametersImport)}`,
    `import { readPostgresConnectionUrl } from ${JSON.stringify(options.postgresConnectionImport)}`,
    ...options.imports,
    "",
    "let configuredDatabases",
    "function configured() {",
    "  if (configuredDatabases) return configuredDatabases",
    ...(options.setup ?? []).map(line => line ? `  ${line}` : line),
    "  configuredDatabases = {",
    ...options.databaseEntries.map(line => `  ${line}`),
    "  }",
    "  return configuredDatabases",
    "}",
    "let resolvedDatabases",
    "function resolved() {",
    "  resolvedDatabases ??= {",
    "    ...configured(),",
    "    default: configured().default || {",
    "      db: new Proxy({}, {",
    "        get() { throw defaultDatabaseNotConfiguredError() },",
    "      }),",
    "      relations: {},",
    "      schema: {},",
    "    },",
    "  }",
    "  return resolvedDatabases",
    "}",
    "function deferred(resolve, bindMethods) {",
    "  return new Proxy({}, {",
    "    get: (_, property) => {",
    "      const target = resolve()",
    "      const value = Reflect.get(target, property, target)",
    "      return bindMethods && property !== \"$client\" && typeof value === \"function\" ? value.bind(target) : value",
    "    },",
    "    getOwnPropertyDescriptor: (_, property) => {",
    "      const descriptor = Reflect.getOwnPropertyDescriptor(resolve(), property)",
    "      return descriptor && { ...descriptor, configurable: true }",
    "    },",
    "    getPrototypeOf: () => Reflect.getPrototypeOf(resolve()),",
    "    has: (_, property) => Reflect.has(resolve(), property),",
    "    ownKeys: () => Reflect.ownKeys(resolve()),",
    "  })",
    "}",
    "export const databases = deferred(resolved)",
    "export function useDatabase(name) {",
    "  return createUseDatabase(databases, Object.keys(configured()))(name)",
    "}",
    "export const useDatabaseBinding = createDatabaseBindingLookup(databases)",
    "export const agentDb = createAgentDatabase(databases)",
    "export function pingDatabases() { return pingDatabaseEntries(databases, Object.keys(configured())) }",
    "export const db = deferred(() => resolved().default.db, true)",
    "export const schema = deferred(() => resolved().default.schema)",
    "export function getPostgresConnectionUrl(name = \"default\") { return readPostgresConnectionUrl(databases, name) }",
    "import" in options.migrations
      ? `const loadMigrations = () => import(${JSON.stringify(options.migrations.import)}).then(module => module.default)`
      : `const loadMigrations = async () => (${JSON.stringify({ allowDataLoss: false, databases: {}, unsupported: options.migrations.unsupported })})`,
    `export async function ensureMigrations(name) { const { ensureDatabaseMigrations } = await import(${JSON.stringify(options.ensureMigrationsImport)}); return ensureDatabaseMigrations({ databases, load: loadMigrations }, name === undefined ? undefined : [name]) }`,
    `export async function getMigrationStatus(name) { const { readMigrationStatus } = await import(${JSON.stringify(options.ensureMigrationsImport)}); return readMigrationStatus({ databases, load: loadMigrations }, name === undefined ? undefined : [name]) }`,
    ...(options.shareWithNodeCopy ? ["export default function shareDatabasesOnStartup() { shareRuntimeDatabases(() => ({ configured: new Set(Object.keys(configured())), databases })) }"] : []),
    "",
  ].join("\n")
}
