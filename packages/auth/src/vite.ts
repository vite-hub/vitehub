import { dirname, relative, resolve } from "node:path"

import { createNoExternalAddition, generatedViteHubWatchIgnoredAddition, isServerEnvironment, resolveViteHubProjectRoot, viteHubGeneratedCodeRoot, viteHubGeneratedOwner, VITEHUB_APP_BASE_URL, VITEHUB_NUXT_AUTH_DISCOVERY, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS, type resolveNuxtAuthDiscovery } from "@vite-hub/internal/build/vite"
import { createImportPath, ownModule } from "@vite-hub/internal/build/paths"
import { viteHubNitroBase } from "@vite-hub/internal/build/page-tools"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { summarizeDefinitions } from "@vite-hub/internal/inspect"
import { cloneRecord as cloneNitroConfig } from "@vite-hub/internal/object"

import { assertNoCachedAccessRoutes } from "./access-route-cache.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { readAuthClientSources, resolveAuthViteConfig, usesAuthDatabase } from "./config.ts"
import { authDeploymentEnv } from "./deployment-env.ts"
import { authMemoryDatabaseError } from "./database-options.ts"
import { authAbilitiesCandidates, discoverAuthClient, discoverAuthClientExtensions, discoverAuthDefinitions } from "./discovery.ts"
import { resetAuth } from "./runtime-state.ts"
import { authTableNames } from "./table-names.ts"
import { readAuthExistingSnapshot } from "./existing-tables.ts"
import { authJoinRelations, authSqlName, resolveAuthTableSpecs } from "./table-specs.ts"

import type { DatabaseContribution, DatabaseContributionContext } from "@vite-hub/database/vite"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { ViteHubCliPluginMetadata } from "@vite-hub/internal/cli"
import type { ContributionContext } from "@vite-hub/internal/contributions"
import type { ViteHubDefinitionSummary, ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { Plugin, ResolvedConfig, UserConfig } from "vite"
import type { AuthExistingSnapshot } from "./existing-tables.ts"
import type { AuthSchemaOptions } from "./table-specs.ts"
import type {
  AuthSourceSummary,
  AuthOptions,
  ResolvedAuthViteConfig,
} from "./types.ts"

export { resolveAuthViteConfig, usesAuthDatabase }
export { discoverAuthExtensions, discoverProjectAuthDefinition } from "./discovery.ts"

export const AUTH_ABILITIES_ID = "#vitehub/auth/abilities"
export const AUTH_CLIENT_ID = "#vitehub/auth/client"
export const AUTH_DEFINITION_ID = "#vitehub/auth/definition"
export const AUTH_SERVER_ID = "#vitehub/auth/server"
export const AUTH_VITE_PLUGIN_NAME = "@vite-hub/auth/vite"

const RESOLVED_AUTH_ABILITIES_ID = "\0virtual:vitehub/auth/abilities"
const RESOLVED_AUTH_CLIENT_ID = "\0virtual:vitehub/auth/client"
const RESOLVED_AUTH_DEFINITION_ID = `\0${AUTH_DEFINITION_ID}`
const RESOLVED_AUTH_SERVER_ID = `\0${AUTH_SERVER_ID}`
const authPackageName = "@vite-hub/auth"
const envServerModuleId = "#vitehub/env/server"
const envVitePluginName = "@vite-hub/env/vite"
const generatedAuthAccessMiddlewareHandler = "auth/access-middleware.ts"
const generatedAuthRouteHandler = "auth/route.ts"
const generatedAuthSchema = "auth/schema.ts"
const cachedAccessRouteGuardName = "vite-hub/auth-cached-access-route-guard"
const memoryDatabaseGuardName = "vite-hub/auth-memory-database-guard"
const mergeNoExternal = createNoExternalAddition(authPackageName)

type NitroConfig = Record<string, unknown>
type NitroHandler = { handler: string; lazy?: boolean; method?: string; middleware?: boolean; route: string }
type NitroBuild = {
  hooks: { hook: (name: "build:before" | "build:config" | "build:reload", callback: () => Promise<void>) => void }
  logger: { warn: (error: unknown) => void }
  options: { baseURL?: string, builder?: string | false, routeRules: Parameters<typeof assertNoCachedAccessRoutes>[1] }
}

export interface AuthVitePluginAPI {
  /** The variables that Auth reads on the deployed host. See `authDeploymentEnv()`. */
  deploymentEnv: DeploymentEnvContribution
  getConfig: () => ResolvedAuthViteConfig | undefined
  refresh: () => ResolvedAuthViteConfig | undefined
}

/** The roots that the Database integration passes to `vitehub.databases`. */
export interface AuthDatabaseContributionContext extends ContributionContext {
  /** The root that Database Definitions are discovered from. */
  rootDir: string
  /** The `database` option of the app. Without a Definition file, `dialect: "postgresql"` sets the dialect of the default Database. */
  database?: DatabaseContributionContext["database"]
  plugins?: readonly unknown[]
}

/** The Better Auth tables that Auth adds to the Database that `authDatabase()` names. */
export interface AuthDatabaseContribution {
  name: "auth"
  database: string
  dialect: "postgresql" | "sqlite"
  /** The generated module of the Auth tables, with the plugins and additional fields of the Definition. */
  definition: { module: string, export: "authPostgresSchema" | "authSqliteSchema" }
  /** The export of `definition.module` with the Drizzle relations of the Auth tables. */
  relations: "authPostgresRelations" | "authSqliteRelations"
  /** The schema keys and SQL names of the tables, so the Database lists them without loading the schema module. */
  tables: Readonly<Record<string, string>>
  validateAppTables?: DatabaseContribution["validateAppTables"]
  reason: string
}

export type AuthVitePlugin = Plugin & {
  api: AuthVitePluginAPI
  nitro: { name: string, setup(nitro: { options: { baseURL: string, replace: Record<string, unknown> } }): void }
  vitehub: ViteHubInspectionPluginMetadata & ViteHubCliPluginMetadata & {
    databaseTablesOnly: true
    databases: (context: AuthDatabaseContributionContext) => Promise<AuthDatabaseContribution[]>
  }
}

/** The specifiers of the Auth tables. Each host resolves them to the generated module, so an app imports the tables that Auth adds. */
export const authSchemaSpecifiers = ["@vite-hub/auth/schema", "vite-hub/auth/schema"] as const

/** The generated module of the Auth tables, which `authSchemaSpecifiers` resolve to when the Definition uses `authDatabase()`. */
export function authSchemaModule(config: Pick<ResolvedAuthViteConfig, "projectRoot">, vitest = false): string {
  return resolve(viteHubGeneratedCodeRoot(config.projectRoot, vitest ? "vitest" : "app"), "auth/public-schema.ts")
}

const columnAccess = (name: string): string => /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`

function renderAuthRelations(schema: AuthSchemaOptions): string {
  const specs = resolveAuthTableSpecs(schema)
  const relations: Record<string, string[]> = {}
  for (const { model, key, target, many, from, to } of authJoinRelations(specs)) {
    if (Object.hasOwn(specs[model]?.fields ?? {}, key)) continue
    (relations[model] ??= []).push(`    ${key}: r.${many ? "many" : "one"}.${target}({ from: r.${model}${columnAccess(from)}, to: r.${target}${columnAccess(to)} }),`)
  }
  return `r => ({\n${Object.entries(relations).map(([model, entries]) => `  ${model}: {\n${entries.join("\n")}\n  },`).join("\n")}\n})`
}

function renderAuthSchemaModule(file: string, schema: AuthSchemaOptions, snapshot: AuthExistingSnapshot | undefined, dialect: "postgresql" | "sqlite", publicEntry = false): string {
  const options = JSON.stringify(schema)
  const relations = renderAuthRelations(schema)
  const isPostgres = publicEntry ? dialect === "sqlite" : dialect === "postgresql"
  const typePrefix = isPostgres ? "AuthPostgres" : "AuthSqlite"
  const pure = publicEntry ? "/* @__PURE__ */ " : ""
  const moduleName = isPostgres ? "schema-postgres" : "schema-sqlite"
  const factoryName = isPostgres ? "createAuthPostgresSchema" : "createAuthSqliteSchema"
  const schemaExport = isPostgres ? "authPostgresSchema" : "authSqliteSchema"
  const relationsExport = isPostgres ? "authPostgresRelations" : "authSqliteRelations"
  const packageModule = JSON.stringify(createImportPath(file, ownModule(import.meta.url, moduleName)).replaceAll("\\", "/"))
  const snapshotArgs = !isPostgres && snapshot ? `, ${JSON.stringify(snapshot.tables)}, ${JSON.stringify(snapshot.schemaNames)}` : ""
  return [
    "// Generated by the Auth Vite plugin from the plugins and additional fields of the Auth Definition, and from the Auth",
    "// tables of the latest migration of the Database.",
    "import { defineRelationsPart } from \"drizzle-orm\"",
    `import { ${factoryName} } from ${packageModule}`,
    "",
    ...(publicEntry ? [
      'export * from "./schema.ts"',
      `export { ${factoryName} }`,
      `export type { ${typePrefix}CoreTable, ${typePrefix}Schema, ${typePrefix}SchemaFor, ${typePrefix}Table, ${typePrefix}TableOf } from ${packageModule}`,
    ] : [`export * from ${packageModule}`]),
    `export const ${schemaExport} = ${pure}${factoryName}(${options}${snapshotArgs})`,
    `export const ${relationsExport} = ${pure}defineRelationsPart(${schemaExport}, ${relations})`,
    "",
  ].join("\n")
}

async function readTargetDatabase(context: AuthDatabaseContributionContext, database: string): Promise<{ dialect: "postgresql" | "sqlite", migrationsDir: string }> {
  const { discoverAppDatabases, getDefaultMigrationsDir } = await import("@vite-hub/database/config")
  const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
  const contributions = await collectDatabaseContributions(context.plugins, context, { skipTableFactories: true })
  const serverDirs = context.serverDirs?.slice()
  const target = discoverAppDatabases(context.rootDir, { contributions, database: context.database, serverDirs }).get(database)
  if (!target) return { dialect: "sqlite", migrationsDir: resolve(serverDirs?.[0] ?? resolve(context.rootDir, "server"), "databases", database, "migrations") }
  return { dialect: target.dialect, migrationsDir: resolve(context.rootDir, getDefaultMigrationsDir(context.rootDir, target, serverDirs)) }
}

interface AuthInspectionOptions {
  client?: readonly AuthSourceSummary[]
  config?: ResolvedAuthViteConfig
  projectRoot: string
  rootDir: string
  serverDirs?: string[]
}

function inspectAuthDefinitions(options: AuthInspectionOptions): ViteHubDefinitionSummary[] {
  if (!options.config) return summarizeDefinitions(options.projectRoot, discoverAuthDefinitions(options.rootDir, { serverDirs: options.serverDirs }), "server-auth")
  const summary = (source: AuthSourceSummary, kind: string): ViteHubDefinitionSummary => ({
    fields: [
      ...source.plugins.length ? [{ label: "Plugins", value: source.plugins.join(", ") }] : [],
      ...source.fields.length ? [{ label: "Fields", value: source.fields.join(", ") }] : [],
    ],
    file: source.name,
    name: "default",
    source: kind,
  })
  const { definition, sources } = options.config
  return [
    ...sources.map((source, index) => summary(source, index ? "server-auth-extend" : definition.source)),
    ...(options.client ?? []).map(source => summary(source, /\.extend\.[cm]?[jt]s$/.test(source.file) ? "auth-client-extend" : "auth-client")),
  ]
}

export function createAuthNitroConfig(plugin: AuthVitePlugin, options: {
  appBaseURL?: string
  nitro: Record<string, unknown>
  projectRoot: string
  serverDirs?: string[]
  nuxtDiscovery?: ReturnType<typeof resolveNuxtAuthDiscovery>
}): Record<string, unknown> {
  const viteConfig: UserConfig & { nitro: Record<string, unknown> } = {
    root: options.projectRoot,
    nitro: options.nitro,
    ...(options.appBaseURL !== undefined ? { [VITEHUB_APP_BASE_URL]: options.appBaseURL } : {}),
    ...(options.serverDirs ? { [VITEHUB_SERVER_DIRS]: options.serverDirs } : {}),
    ...(options.nuxtDiscovery ? { [VITEHUB_NUXT_AUTH_DISCOVERY]: options.nuxtDiscovery } : {}),
  }
  if (plugin.config && typeof plugin.config === "function") {
    const dev = options.nitro.dev === true
    // SAFETY: This hook mutates the supplied Nitro config because Vite concatenates returned arrays.
    plugin.config.call({} as never, viteConfig, { command: dev ? "serve" : "build", isPreview: false, isSsrBuild: true, mode: dev ? "development" : "production" })
  }
  return viteConfig.nitro
}

interface InternalAuthModuleOptions {
  databaseDisabled?: boolean
  importBase?: string
  layerAliases?: Readonly<Record<string, string>>
}

function renderAuthDefinitionModule(config: ResolvedAuthViteConfig | undefined, options: { importBase?: string, runtimeServer?: string, serverEnv: boolean, testMode?: boolean } = { serverEnv: false }): string {
  if (!config) {
    return "export const definition = undefined\nexport const getAuthApp = () => undefined\nexport default definition\n"
  }
  const runtimeServer = JSON.stringify(options.runtimeServer ?? privateAuthImport(options.importBase ?? authPackageName, "runtime/server"))
  const [source, ...extensions] = config.sources
  return [
    ...extensions.length
      ? [
          `import authDefinition from ${JSON.stringify(config.definition.handler)}`,
          ...extensions.map((extension, index) => `import extension${index} from ${JSON.stringify(extension.file)}`),
          `import { applyAuthExtensions } from ${runtimeServer}`,
          `const definition = applyAuthExtensions(authDefinition, ${JSON.stringify(source?.name)}, [${extensions.map((extension, index) => `{ file: ${JSON.stringify(extension.name)}, extension: extension${index} }`).join(", ")}])`,
        ]
      : [`import definition from ${JSON.stringify(config.definition.handler)}`],
    options.testMode ? "export const getAuthApp = () => undefined" : 'export { useNitroApp as getAuthApp } from "nitro/app"',
    ...(options.serverEnv
      ? [
          `import { setAuthRuntimeEnvResolver } from ${runtimeServer}`,
          `import { useServerEnv } from ${JSON.stringify(envServerModuleId)}`,
          "setAuthRuntimeEnvResolver(useServerEnv, definition)",
        ]
      : []),
    `import { checkBuiltAuthPages } from ${runtimeServer}`,
    `checkBuiltAuthPages(definition, ${JSON.stringify(config.access.pages ?? {})})`,
    "export { definition }",
    "export default definition",
    "",
  ].join("\n")
}

export async function writeNuxtAuthDefinition(root: string, config: ResolvedAuthViteConfig): Promise<string> {
  const file = resolve(resolveViteHubProjectRoot(root), ".vitehub/auth/definition.ts")
  await writeFileIfChanged(file, renderAuthDefinitionModule(config, { runtimeServer: ownModule(import.meta.url, "runtime/server"), serverEnv: false }))
  return file
}

function privateAuthImport(importBase: string, entry: string): string {
  return importBase === "vite-hub/auth" ? ownModule(import.meta.url, entry) : `${importBase}/${entry}`
}

function renderAuthAbilitiesModule(config: ResolvedAuthViteConfig | undefined): string {
  return config?.abilities ? `export { default } from ${JSON.stringify(config.abilities)}\n` : "export default {}\n"
}

function renderAuthServerModule(options: { importBase?: string } = {}): string {
  const importBase = options.importBase ?? authPackageName
  const serverImport = `${importBase}/server`
  return [
    `export * from ${JSON.stringify(serverImport)}`,
    `export { default } from ${JSON.stringify(serverImport)}`,
    `export { createAuthAccessHandler, findVerifiedAuthUserId, sendSessionCookies } from ${JSON.stringify(privateAuthImport(importBase, "internal/server"))}`,
    "",
  ].join("\n")
}

function renderAuthRouteHandler(): string {
  return [
    `export { default } from ${JSON.stringify(AUTH_SERVER_ID)}`,
    "",
  ].join("\n")
}

function accessPublicRoutes(config: ResolvedAuthViteConfig): string[] {
  return [authRoutePattern(config.basePath), ...config.access.public ?? []]
}

function renderAuthAccessMiddlewareHandler(config: ResolvedAuthViteConfig | undefined, importBase = authPackageName): string {
  const routes = JSON.stringify(config?.access.routes ?? [])
  const publicRoutes = config?.access.routes.length ? `, ${JSON.stringify(accessPublicRoutes(config))}` : ""
  return [
    `import { createLazyAuthAccessHandler } from ${JSON.stringify(privateAuthImport(importBase, "runtime/server"))}`,
    "",
    `export default createLazyAuthAccessHandler(${routes}, () => import(${JSON.stringify(AUTH_SERVER_ID)})${publicRoutes})`,
    "",
  ].join("\n")
}

function typeImportSpecifier(from: string, file: string): string {
  const path = relative(from, file).replaceAll("\\", "/").replace(/\.([cm]?)ts$/, ".$1js")
  return path.startsWith(".") ? path : `./${path}`
}

function authAmbientTypesPath(root: string): string {
  return resolve(root, ".vitehub", "types", "auth.d.ts")
}

function authServerTypesPath(root: string): string {
  return resolve(root, ".vitehub", "types", "auth-server.d.ts")
}

function renderAuthClientModule(client: string | undefined, extensions: readonly AuthSourceSummary[]): string {
  return [
    client ? `import options from ${JSON.stringify(client)}` : "const options = undefined",
    ...extensions.map((extension, index) => `import extension${index} from ${JSON.stringify(extension.file)}`),
    "export default options",
    `export const extensions = [${extensions.map((extension, index) => `{ file: ${JSON.stringify(extension.name)}, extension: extension${index} }`).join(", ")}]`,
    "",
  ].join("\n")
}

function renderAuthAmbientTypes(options: { abilities?: string, client?: string, clientExtensions?: string[], definition?: string, extensions?: string[], importBase?: string, schema?: string, serverEnv: boolean } = { serverEnv: false }): string {
  const importBase = options.importBase ?? authPackageName
  const defaultOf = (file: string) => `typeof import(${JSON.stringify(file)}).default`
  const definition = options.definition && (options.extensions?.length
    ? `import(${JSON.stringify(importBase)}).ExtendedAuthDefinition<${defaultOf(options.definition)}, [${options.extensions.map(defaultOf).join(", ")}]>`
    : defaultOf(options.definition))
  const client = options.clientExtensions?.length
    ? `import(${JSON.stringify(`${importBase}/vue`)}).ExtendedAuthClientOptions<${options.client ? defaultOf(options.client) : "{}"}, [${options.clientExtensions.map(defaultOf).join(", ")}]>`
    : options.client && defaultOf(options.client)
  const entries = [
    ...definition ? [`definition: ${definition}`] : [],
    ...options.abilities ? [`abilities: typeof import(${JSON.stringify(options.abilities)}).default`] : [],
    ...client ? [`client: ${client}`] : [],
    ...options.schema ? [`schema: typeof import(${JSON.stringify(options.schema)})`] : [],
  ]
  const registry = entries.length ? [`interface AuthRegistry { ${entries.join("; ")} }`] : []
  if (definition) {
    const session = `Pick<import(${JSON.stringify(importBase)}).AuthAuthorization<{ definition: ${definition} }>, "user" | "session">`
    registry.push(`interface AuthRegistry { sessionResult: ${session} }`)
  }
  if (options.serverEnv) {
    return [
      `import type { ServerEnv } from ${JSON.stringify(envServerModuleId)}`,
      "",
      "declare global {",
      "  namespace ViteHub {",
      "    interface AuthRuntimeEnv extends ServerEnv {}",
      ...registry.map(line => `    ${line}`),
      "  }",
      "}",
      "",
    ].join("\n")
  }
  return registry.length ? ["declare namespace ViteHub {", ...registry.map(line => `  ${line}`), "}", ""].join("\n") : "export {}\n"
}

function renderAuthServerTypes(importBase: string = authPackageName): string {
  const serverImport = `${importBase}/server`
  return [
    `declare module ${JSON.stringify(AUTH_SERVER_ID)} {`,
    `  export * from ${JSON.stringify(serverImport)}`,
    `  export { default } from ${JSON.stringify(serverImport)}`,
    `  export const createAuthAccessHandler: typeof import(${JSON.stringify(privateAuthImport(importBase, "internal/server"))}).createAuthAccessHandler`,
    `  export const findVerifiedAuthUserId: typeof import(${JSON.stringify(privateAuthImport(importBase, "internal/server"))}).findVerifiedAuthUserId`,
    `  export const sendSessionCookies: typeof import(${JSON.stringify(privateAuthImport(importBase, "internal/server"))}).sendSessionCookies`,
    "}",
    "",
  ].join("\n")
}

async function refreshAuthGeneratedFiles(root: string, vitest: boolean, config: ResolvedAuthViteConfig | undefined, options: { client?: string, clientExtensions?: readonly AuthSourceSummary[], importBase?: string, serverEnv?: boolean }): Promise<void> {
  const codeRoot = viteHubGeneratedCodeRoot(root, vitest ? "vitest" : "app")
  const typeImport = (file: string) => typeImportSpecifier(dirname(authAmbientTypesPath(root)), file)
  await Promise.all([
    writeFileIfChanged(resolve(codeRoot, generatedAuthAccessMiddlewareHandler), renderAuthAccessMiddlewareHandler(config, options.importBase)),
    !vitest && writeFileIfChanged(authAmbientTypesPath(root), renderAuthAmbientTypes({
      abilities: config?.abilities && typeImport(config.abilities),
      client: options.client && typeImport(options.client),
      clientExtensions: options.clientExtensions?.map(extension => typeImport(extension.file)),
      definition: config && typeImport(config.definition.handler),
      extensions: config?.sources.slice(1).map(extension => typeImport(extension.file)),
      importBase: options.importBase,
      schema: config?.tables ? typeImportSpecifier(dirname(authAmbientTypesPath(root)), authSchemaModule(config)) : undefined,
      serverEnv: Boolean(options.serverEnv),
    })),
    !vitest && writeFileIfChanged(authServerTypesPath(root), renderAuthServerTypes(options.importBase)),
    writeFileIfChanged(resolve(codeRoot, generatedAuthRouteHandler), renderAuthRouteHandler()),
  ])
}

function hasServerEnvIntegration(config: ResolvedConfig | undefined): boolean {
  return Array.isArray(config?.plugins) && config.plugins.some(plugin => plugin.name === envVitePluginName)
}

function authRoutePattern(route: string): string {
  return `${route}/**`
}

const authApplicationBaseURLName = "__VITEHUB_AUTH_APP_BASE_URL__"
function authMountDefines(config?: ResolvedAuthViteConfig) {
  return config && config.route !== "/api/auth" ? { __VITEHUB_AUTH_MOUNT_ROUTE__: JSON.stringify(config.route) } : {}
}

const authDevName = "__VITEHUB_AUTH_DEV__"

function nitroApplicationBaseURL(value: unknown, fallback: string): string | undefined {
  const nitro = cloneNitroConfig(value)
  const baseURL = typeof nitro.baseURL === "string" ? nitro.baseURL : fallback
  return baseURL.split("/").some(Boolean) ? baseURL : undefined
}

const memoryDatabaseGuard = {
  name: memoryDatabaseGuardName,
  setup(nitro: NitroBuild) {
    nitro.hooks.hook(nitro.options.builder === false ? "build:before" : "build:config", () => Promise.reject(authMemoryDatabaseError()))
  },
}

function mergeNitroAuthHandler(value: unknown, config: ResolvedAuthViteConfig | undefined, dev: boolean, vitest: boolean, applicationBaseURL?: string): NitroConfig {
  const nitro = cloneNitroConfig(value)
  if (!config) return nitro
  nitro.replace = { ...cloneNitroConfig(nitro.replace), ...authMountDefines(config), [authDevName]: JSON.stringify(dev) }

  if (applicationBaseURL) {
    nitro.replace = { ...cloneNitroConfig(nitro.replace), [authApplicationBaseURLName]: JSON.stringify(applicationBaseURL) }
  }

  const kit = createNitroServerKit(nitro)
  const codeRoot = viteHubGeneratedCodeRoot(resolveViteHubProjectRoot(config.rootDir), vitest ? "vitest" : "app")
  const authHandlers: NitroHandler[] = [
    ...(config.route === false
      ? []
      : [{
          handler: resolve(codeRoot, generatedAuthRouteHandler),
          lazy: true,
          route: authRoutePattern(config.route),
        }]),
    ...(config.access.routes.length > 0
      ? [{
          handler: resolve(codeRoot, generatedAuthAccessMiddlewareHandler),
          middleware: true,
          route: "/**",
        }]
      : []),
  ]
  kit.addPlugin(ownModule(import.meta.url, "runtime/client-request-plugin"), "start")
  for (const handler of authHandlers) kit.addHandler(handler)
  // SAFETY: The kit preserves the Nitro config object shape while adding only Nitro handlers.
  const merged = kit.config as NitroConfig
  const guards = new Set([cachedAccessRouteGuardName, memoryDatabaseGuardName])
  const modules = (Array.isArray(merged.modules) ? merged.modules : []).filter(module => !guards.has(Reflect.get(Object(module), "name")))
  if (!dev && config.implicitMemory) modules.push(memoryDatabaseGuard)
  if (modules.length || Array.isArray(merged.modules)) merged.modules = modules
  if (config.access.routes.length > 0) {
    const { routes } = config.access
    const publicRoutes = accessPublicRoutes(config)
    merged.modules = [...modules, {
      name: cachedAccessRouteGuardName,
      setup(nitro: NitroBuild) {
        const check = () => assertNoCachedAccessRoutes(routes, nitro.options.routeRules, nitro.options.baseURL, publicRoutes, config.route !== false)
        nitro.hooks.hook(nitro.options.builder === false ? "build:before" : "build:config", check)
        nitro.hooks.hook("build:reload", () => check().catch((error: unknown) => nitro.logger.warn(error)))
      },
    }]
  }
  return merged
}

export function hubAuth(options?: AuthOptions, internalOptions: InternalAuthModuleOptions = {}): AuthVitePlugin {
  const importBase = internalOptions.importBase ?? authPackageName
  let vitest = false
  let resolved: ResolvedConfig | undefined
  let runtimeConfig: ResolvedAuthViteConfig | undefined
  let clientFile: string | undefined
  let clientSources: AuthSourceSummary[] = []
  const clientExtensions = () => clientSources.filter(source => source.file !== clientFile)
  let serverDirs: string[] | undefined
  let nuxtDiscovery: ReturnType<typeof resolveNuxtAuthDiscovery> | undefined
  let serverEnv = false
  let useNitroBase = false
  let resolvedBase: string | undefined

  function readViteAuthConfig(config: Pick<UserConfig, "root"> & { [VITEHUB_PROJECT_ROOT]?: string }) {
    const root = resolve(config.root ?? process.cwd())
    const projectRoot = config[VITEHUB_PROJECT_ROOT]
    return resolveAuthViteConfig(options, root, {
      projectRoot: projectRoot ? resolve(projectRoot) : resolveViteHubProjectRoot(root),
      serverDirs,
      layerAliases: nuxtDiscovery?.layerAliases ?? internalOptions.layerAliases,
    })
  }

  const invalidateAuthModules = <T>(graph: { getModuleById: (id: string) => T | undefined, invalidateModule: (module: T) => void }) => {
    for (const id of [RESOLVED_AUTH_ABILITIES_ID, RESOLVED_AUTH_DEFINITION_ID, RESOLVED_AUTH_SERVER_ID]) {
      const module = graph.getModuleById(id)
      if (module) graph.invalidateModule(module)
    }
  }
  const refreshGenerated = (projectRoot: string, config: ResolvedAuthViteConfig | undefined) =>
    refreshAuthGeneratedFiles(projectRoot, vitest, config, { client: clientFile, clientExtensions: clientExtensions(), importBase, serverEnv })

  function refreshRuntimeConfig(): ResolvedAuthViteConfig | undefined {
    if (!resolved) return
    runtimeConfig = readViteAuthConfig(resolved)
    resetAuth()
    return runtimeConfig
  }

  return {
    name: AUTH_VITE_PLUGIN_NAME,
    enforce: "pre",
    nitro: {
      name: AUTH_VITE_PLUGIN_NAME,
      setup({ options }) {
        if (!useNitroBase) return
        resolvedBase = JSON.stringify(options.baseURL)
        options.replace[authApplicationBaseURLName] = resolvedBase
      },
    },
    api: {
      deploymentEnv: () => authDeploymentEnv(runtimeConfig),
      getConfig: () => runtimeConfig,
      refresh: refreshRuntimeConfig,
    },
    vitehub: {
      databaseTablesOnly: true,
      cli: async () => options === false ? undefined : (await import("./cli.ts")).createAuthCliContributor(),
      async databases(context) {
        const authOptions = options
        if (authOptions === false) return []
        const config = resolveAuthViteConfig(authOptions, context.root, {
          projectRoot: context.projectRoot ?? resolveViteHubProjectRoot(context.root),
          serverDirs: context.serverDirs ?? serverDirs,
          layerAliases: nuxtDiscovery?.layerAliases ?? internalOptions.layerAliases,
        })
        if (!config?.tables) return []
        const { database, schema, manualModels } = config.tables
        const schemaModule = resolve(viteHubGeneratedCodeRoot(config.projectRoot, vitest ? "vitest" : "app"), generatedAuthSchema)
        const { dialect, migrationsDir } = await readTargetDatabase(context, database)
        const tables = schema ? Object.fromEntries(Object.keys(resolveAuthTableSpecs(schema)).map(model => [model, authSqlName(model)])) : authTableNames
        const snapshot = dialect === "sqlite" ? readAuthExistingSnapshot(migrationsDir, Object.values(tables)) : undefined
        await writeFileIfChanged(schemaModule, renderAuthSchemaModule(schemaModule, schema ?? {}, snapshot, dialect))
        const publicModule = authSchemaModule(config, vitest)
        await writeFileIfChanged(publicModule, renderAuthSchemaModule(publicModule, schema ?? {}, undefined, dialect, true))
        return [{
          name: "auth",
          database,
          dialect,
          definition: { module: schemaModule, export: dialect === "postgresql" ? "authPostgresSchema" : "authSqliteSchema" },
          relations: dialect === "postgresql" ? "authPostgresRelations" : "authSqliteRelations",
          tables,
          ...manualModels && {
            validateAppTables(columns) {
              for (const { plugin, file, model, fields } of manualModels) {
                const keys = columns.get(model)
                const missing = [...new Set(["id", ...fields])].filter(key => !keys?.includes(key)).map(key => `${model}.${key}`)
                if (missing.length) throw authErrorDiagnostics.AUTH_PLUGIN_FIELD_NOT_IN_SCHEMA({ plugin, file, fields: missing })
              }
            },
          },
          reason: "Stores the Better Auth users, sessions, accounts, and verifications, the tables and columns of the plugins and additional fields that the Auth Definition adds, and the Console MCP OAuth clients and tokens of authDatabase().",
        }]
      },
      inspect: () => {
        if (options === false) return
        return {
          definitions: [{
            kind: "auth",
            label: "Auth",
            list: () => {
              const rootDir = resolve(resolved?.root ?? process.cwd())
              return inspectAuthDefinitions({ client: clientSources, config: runtimeConfig, projectRoot: resolveViteHubProjectRoot(rootDir), rootDir, serverDirs })
            },
          }],
        }
      },
    },
    config(config, env) {
      vitest = viteHubGeneratedOwner(config) === "vitest"
      const configRoot = config.root || process.cwd()
      const discovery = config as typeof config & {
        [VITEHUB_SERVER_DIRS]?: string[]
        [VITEHUB_NUXT_AUTH_DISCOVERY]?: ReturnType<typeof resolveNuxtAuthDiscovery>
      }
      serverDirs = discovery[VITEHUB_SERVER_DIRS] ?? serverDirs
      nuxtDiscovery = discovery[VITEHUB_NUXT_AUTH_DISCOVERY] ?? nuxtDiscovery
      const authConfig = readViteAuthConfig(config)
      if (authConfig?.tables && internalOptions.databaseDisabled) {
        throw authErrorDiagnostics.AUTH_DATABASE_DISABLED({ definition: relative(configRoot, authConfig.definition.handler) })
      }
      const dev = env?.command === "serve"
      const appBase: unknown = Reflect.get(config, VITEHUB_APP_BASE_URL)
      resolvedBase = undefined
      useNitroBase = Boolean(authConfig) && typeof appBase !== "string"
      const fallback = typeof appBase === "string" ? viteHubNitroBase({ base: appBase }, {}) : viteHubNitroBase(config)
      const input = "nitro" in config ? config.nitro : undefined
      const applicationBaseURL = authConfig ? nitroApplicationBaseURL(input, fallback) : undefined
      const nitro = mergeNitroAuthHandler(input, authConfig, dev, vitest, applicationBaseURL)
      const hasNitroHandlers = Boolean(authConfig && (authConfig.route !== false || authConfig.access.routes.length > 0))
      const hasMemoryDatabaseGuard = Boolean(authConfig?.implicitMemory && !dev)
      if (hasNitroHandlers || applicationBaseURL || hasMemoryDatabaseGuard) {
        Object.assign(config, { nitro })
      }
      const contribution: UserConfig = {
        ...(authConfig?.tables ? { resolve: { alias: authSchemaSpecifiers.map(find => ({ find, replacement: authSchemaModule(authConfig, vitest) })) } } : {}),
        optimizeDeps: {
          exclude: [authPackageName, "vite-hub/auth"],
          include: [`${authPackageName} > better-auth/vue`],
        },
        ssr: {
          noExternal: mergeNoExternal(config.ssr?.noExternal),
        },
        server: {
          watch: {
            ignored: generatedViteHubWatchIgnoredAddition(config.server?.watch?.ignored),
          },
        },
      }
      contribution.define = {
        ...authMountDefines(authConfig),
        [authDevName]: JSON.stringify(dev),
        ...(applicationBaseURL ? { [authApplicationBaseURLName]: JSON.stringify(applicationBaseURL) } : {}),
      }
      return contribution
    },
    async configResolved(config) {
      resolved = config
      vitest = viteHubGeneratedOwner(config) === "vitest"
      serverEnv = hasServerEnvIntegration(config)
      const runtimeConfig = refreshRuntimeConfig()
      const projectRoot = resolveViteHubProjectRoot(config.root)
      const appDir = nuxtDiscovery?.appDir ?? config.root
      clientFile = options === false ? undefined : discoverAuthClient(appDir, nuxtDiscovery)
      clientSources = options === false ? [] : readAuthClientSources(clientFile, discoverAuthClientExtensions(appDir, nuxtDiscovery), projectRoot)
      await refreshGenerated(projectRoot, runtimeConfig)
    },
    configureServer(server) {
      const root = server.config.root
      const projectRoot = resolveViteHubProjectRoot(root)
      const candidates = new Set([root, projectRoot].flatMap((directory) => {
        const files = authAbilitiesCandidates(directory, { serverDirs })
        return [...files.app, ...files.layers]
      }))
      server.watcher.add([...new Set([...candidates].map(dirname))])
      let refresh = Promise.resolve()
      const onAbilitiesFile = (file: string) => {
        if (!candidates.has(resolve(file))) return
        refresh = refresh.then(async () => {
          await refreshGenerated(projectRoot, refreshRuntimeConfig())
          for (const environment of Object.values(server.environments)) invalidateAuthModules(environment.moduleGraph)
          server.ws.send({ type: "full-reload" })
        }).catch(error => server.config.logger.error(String(error)))
      }
      server.watcher.on("add", onAbilitiesFile)
      server.watcher.on("unlink", onAbilitiesFile)
    },
    configEnvironment(name, config) {
      const define = resolvedBase ? { [authApplicationBaseURLName]: resolvedBase } : undefined
      if (!isServerEnvironment(name, config)) return define ? { define } : undefined
      return {
        ...(define ? { define } : {}),
        resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) },
      }
    },
    async handleHotUpdate(context) {
      const changed = context.file.replace(/\\/g, "/")
      const authDefinition = runtimeConfig?.definition.handler.replace(/\\/g, "/")
      if (changed !== authDefinition && !/\/?server\.auth\.(?:c|m)?[jt]s$/i.test(changed) && !/\/server\/auth(?:\.extend)?\.(?:c|m)?[jt]s$/i.test(changed)) {
        return
      }

      await refreshGenerated(resolveViteHubProjectRoot(context.server.config.root), refreshRuntimeConfig())
      invalidateAuthModules(context.server.moduleGraph)
    },
    resolveId: {
      filter: { id: /^#vitehub\/auth\/(?:abilities|client|definition|server)$/ },
      handler(id) {
        if (id === AUTH_ABILITIES_ID) return RESOLVED_AUTH_ABILITIES_ID
        if (id === AUTH_CLIENT_ID) return RESOLVED_AUTH_CLIENT_ID
        if (id === AUTH_DEFINITION_ID) return RESOLVED_AUTH_DEFINITION_ID
        if (id === AUTH_SERVER_ID) return RESOLVED_AUTH_SERVER_ID
      },
    },
    load: {
      filter: { id: /^\0(?:virtual:vitehub\/auth\/(?:abilities|client)|#vitehub\/auth\/(?:definition|server))$/ },
      handler(id) {
        if (id === RESOLVED_AUTH_ABILITIES_ID) return renderAuthAbilitiesModule(runtimeConfig)
        if (id === RESOLVED_AUTH_CLIENT_ID) return renderAuthClientModule(clientFile, clientExtensions())
        if (id === RESOLVED_AUTH_DEFINITION_ID) return renderAuthDefinitionModule(runtimeConfig, { importBase, serverEnv, testMode: resolved?.mode === "test" })
        if (id === RESOLVED_AUTH_SERVER_ID) return renderAuthServerModule({ importBase })
      },
    },
  }
}
