import { dirname, relative, resolve } from "node:path"

import { createNoExternalAddition, generatedViteHubWatchIgnoredAddition, isServerEnvironment, resolveViteHubProjectRoot, VITEHUB_NUXT_AUTH_DISCOVERY, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS, type resolveNuxtAuthDiscovery } from "@vite-hub/internal/build/vite"
import { createImportPath, ownModule } from "@vite-hub/internal/build/paths"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { summarizeDefinitions } from "@vite-hub/internal/inspect"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"

import { assertNoCachedAccessRoutes } from "./access-route-cache.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { readAuthClientSources, resolveAuthViteConfig, usesAuthDatabase } from "./config.ts"
import { authDeploymentEnv } from "./deployment-env.ts"
import { authMemoryDatabaseError } from "./database-options.ts"
import { authAbilitiesCandidates, discoverAuthClient, discoverAuthClientExtensions, discoverAuthDefinitions } from "./discovery.ts"
import { resetAuth } from "./runtime-state.ts"
import { authTableNames } from "./table-names.ts"
import { readAuthExistingTables } from "./existing-tables.ts"
import { authSqlName, resolveAuthTableSpecs } from "./table-specs.ts"

import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { ViteHubCliPluginMetadata } from "@vite-hub/internal/cli"
import type { ContributionContext } from "@vite-hub/internal/contributions"
import type { ViteHubDefinitionSummary, ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { Plugin, ResolvedConfig, UserConfig } from "vite"
import type { AuthExistingTables } from "./existing-tables.ts"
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

// No "#": the browser loads these two from `/@id/<id>` in dev, and "#" starts the URL fragment.
const RESOLVED_AUTH_ABILITIES_ID = "\0virtual:vitehub/auth/abilities"
const RESOLVED_AUTH_CLIENT_ID = "\0virtual:vitehub/auth/client"
const RESOLVED_AUTH_DEFINITION_ID = `\0${AUTH_DEFINITION_ID}`
const RESOLVED_AUTH_SERVER_ID = `\0${AUTH_SERVER_ID}`
const authPackageName = "@vite-hub/auth"
const envServerModuleId = "#vitehub/env/server"
const envVitePluginName = "@vite-hub/env/vite"
const generatedAuthAccessMiddlewareHandler = ".vitehub/auth/access-middleware.ts"
const generatedAuthRouteHandler = ".vitehub/auth/route.ts"
const generatedAuthSchema = ".vitehub/auth/schema.ts"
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
  plugins?: readonly unknown[]
}

/** The Better Auth tables that Auth adds to the Database that `authDatabase()` names. */
export interface AuthDatabaseContribution {
  name: "auth"
  database: string
  dialect: "postgresql" | "sqlite"
  /** The generated module of the Auth tables, with the plugins and additional fields of the Definition. */
  definition: { module: string, export: "authPostgresSchema" | "authSqliteSchema" }
  /** The schema keys and SQL names of the tables, so the Database lists them without loading the schema module. */
  tables: Readonly<Record<string, string>>
  reason: string
}

export type AuthVitePlugin = Plugin & {
  api: AuthVitePluginAPI
  vitehub: ViteHubInspectionPluginMetadata & ViteHubCliPluginMetadata & {
    databases: (context: AuthDatabaseContributionContext) => Promise<AuthDatabaseContribution[]>
  }
}

/** The specifiers of the Auth tables. Each host resolves them to the generated module, so an app imports the tables that Auth adds. */
export const authSchemaSpecifiers = ["@vite-hub/auth/schema", "vite-hub/auth/schema"] as const

/** The generated module of the Auth tables, which `authSchemaSpecifiers` resolve to when the Definition uses `authDatabase()`. */
export function authSchemaModule(config: Pick<ResolvedAuthViteConfig, "projectRoot">): string {
  return resolve(config.projectRoot, generatedAuthSchema)
}

/**
 * A module that builds the Auth tables with the plugins and additional fields of the Definition, and keeps the SQLite
 * tables that the Database has already as `existing` describes them. It imports the package module by file, because
 * the package specifier resolves to this module.
 */
function renderAuthSchemaModule(file: string, schema: AuthSchemaOptions, existing: AuthExistingTables | undefined): string {
  const options = JSON.stringify(schema)
  const packageModule = JSON.stringify(createImportPath(file, ownModule(import.meta.url, "schema")).replaceAll("\\", "/"))
  return [
    "// Generated by the Auth Vite plugin from the plugins and additional fields of the Auth Definition, and from the Auth",
    "// tables of the latest migration of the Database.",
    `import { createAuthPostgresSchema, createAuthSqliteSchema } from ${packageModule}`,
    "",
    `export * from ${packageModule}`,
    `export const authSqliteSchema = createAuthSqliteSchema(${options}${existing ? `, ${JSON.stringify(existing)}` : ""})`,
    `export const authPostgresSchema = createAuthPostgresSchema(${options})`,
    "",
  ].join("\n")
}

/**
 * The dialect and the migrations folder of the Database that gets the Auth tables, read from its Definition without
 * running it. Without a Database Definition, the Database integration adds the implicit `default` Database, which uses
 * SQLite unless another contribution needs Postgres.
 */
async function readTargetDatabase(context: AuthDatabaseContributionContext, database: string): Promise<{ dialect: "postgresql" | "sqlite", migrationsDir: string }> {
  const { discoverDatabaseDefinitions, getDefaultMigrationsDir, readDatabaseDefinitionDialect } = await import("@vite-hub/database/config")
  const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
  // Forward the filtered list too: sibling factories can recursively collect contributions.
  const plugins = (await flattenPluginOptions(context.plugins)).filter(plugin => Reflect.get(plugin, "name") !== AUTH_VITE_PLUGIN_NAME)
  const contributions = await collectDatabaseContributions(plugins, { ...context, plugins })
  const serverDirs = context.serverDirs?.slice()
  const target = discoverDatabaseDefinitions(context.rootDir, { contributions, serverDirs }).find(definition => definition.name === database)
  if (!target) return { dialect: "sqlite", migrationsDir: resolve(serverDirs?.[0] ?? resolve(context.rootDir, "server"), "databases", database, "migrations") }
  return { dialect: readDatabaseDefinitionDialect(target.handler), migrationsDir: resolve(context.rootDir, getDefaultMigrationsDir(context.rootDir, target, serverDirs)) }
}

interface AuthInspectionOptions {
  client?: readonly AuthSourceSummary[]
  config?: ResolvedAuthViteConfig
  projectRoot: string
  rootDir: string
  serverDirs?: string[]
}

/** Lists each file of the resolved source list, with the plugins and fields it adds, as serializable inspection summaries. */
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
  nitro: Record<string, unknown>
  projectRoot: string
  serverDirs?: string[]
  nuxtDiscovery?: ReturnType<typeof resolveNuxtAuthDiscovery>
}): Record<string, unknown> {
  const viteConfig: UserConfig & { nitro: Record<string, unknown> } = {
    root: options.projectRoot,
    nitro: options.nitro,
    ...(options.serverDirs ? { [VITEHUB_SERVER_DIRS]: options.serverDirs } : {}),
    ...(options.nuxtDiscovery ? { [VITEHUB_NUXT_AUTH_DISCOVERY]: options.nuxtDiscovery } : {}),
  }
  // SAFETY: This hook mutates the supplied Nitro config because Vite concatenates returned arrays.
  if (plugin.config && typeof plugin.config === "function") {
    const dev = options.nitro.dev === true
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
    // The Auth server module imports this module, so the Env resolver is set before the first Auth instance.
    ...(options.serverEnv
      ? [
          `import { setAuthRuntimeEnvResolver } from ${runtimeServer}`,
          `import { useServerEnv } from ${JSON.stringify(envServerModuleId)}`,
          "setAuthRuntimeEnvResolver(useServerEnv, definition)",
        ]
      : []),
    // The Nuxt module guards the pages of `access.pages` that the build reads. The server stops when the Definition has others.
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

/** Private Auth entries of the distribution. */
function privateAuthImport(importBase: string, entry: string): string {
  return importBase === "vite-hub/auth" ? ownModule(import.meta.url, entry) : `${importBase}/${entry}`
}

/** The rules of `shared/abilities.ts` for the server and the app, or no rules. */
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

/** `access.public`, and the Auth route: sign-in and the OAuth callback must work without a session. */
function accessPublicRoutes(config: ResolvedAuthViteConfig): string[] {
  return [authRoutePattern(config.basePath), ...config.access.public ?? []]
}

function renderAuthAccessMiddlewareHandler(config: ResolvedAuthViteConfig | undefined, importBase = authPackageName): string {
  const routes = JSON.stringify(config?.access.routes ?? [])
  const publicRoutes = config?.access.routes.length ? `, ${JSON.stringify(accessPublicRoutes(config))}` : ""
  return [
    `import { createLazyAuthAccessHandler } from ${JSON.stringify(privateAuthImport(importBase, "runtime/server"))}`,
    "",
    // Every request runs this middleware. It loads Better Auth only for a request that an access route matches.
    `export default createLazyAuthAccessHandler(${routes}, () => import(${JSON.stringify(AUTH_SERVER_ID)})${publicRoutes})`,
    "",
  ].join("\n")
}

/** A relative `import()` type specifier that resolves under NodeNext and bundler resolution: `auth.ts` becomes `auth.js`. */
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
  // The ServerEnv import makes this file a module, so its global names need `declare global`.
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

/**
 * The declaration of the virtual module. It stays out of a file with imports, which would make it an augmentation of
 * a module that must already resolve. When only the bundler resolves `#vitehub/auth/server`, the tsconfig would not
 * find it and the types of everything that imports the Auth handlers would be `any`. An `export ... from` in this
 * block must name a package: TypeScript drops one with a file path (TS2439), and the private entry of `vite-hub` is a
 * file path. A `typeof import()` type takes any path.
 */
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

async function refreshAuthGeneratedFiles(root: string, config?: ResolvedAuthViteConfig, options: { client?: string, clientExtensions?: readonly AuthSourceSummary[], importBase?: string, serverEnv?: boolean } = {}): Promise<void> {
  const typeImport = (file: string) => typeImportSpecifier(dirname(authAmbientTypesPath(root)), file)
  await Promise.all([
    writeFileIfChanged(resolve(root, generatedAuthAccessMiddlewareHandler), renderAuthAccessMiddlewareHandler(config, options.importBase)),
    writeFileIfChanged(authAmbientTypesPath(root), renderAuthAmbientTypes({
      abilities: config?.abilities && typeImport(config.abilities),
      client: options.client && typeImport(options.client),
      clientExtensions: options.clientExtensions?.map(extension => typeImport(extension.file)),
      definition: config && typeImport(config.definition.handler),
      extensions: config?.sources.slice(1).map(extension => typeImport(extension.file)),
      importBase: options.importBase,
      schema: config?.tables ? typeImportSpecifier(dirname(authAmbientTypesPath(root)), authSchemaModule(config)) : undefined,
      serverEnv: Boolean(options.serverEnv),
    })),
    writeFileIfChanged(authServerTypesPath(root), renderAuthServerTypes(options.importBase)),
    writeFileIfChanged(resolve(root, generatedAuthRouteHandler), renderAuthRouteHandler()),
  ])
}

function hasServerEnvIntegration(config: ResolvedConfig | undefined): boolean {
  return Array.isArray(config?.plugins) && config.plugins.some(plugin => plugin.name === envVitePluginName)
}

function cloneNitroConfig(value: unknown): NitroConfig {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {}
}

function authRoutePattern(route: string): string {
  return `${route}/**`
}

const authApplicationBaseURLName = "__VITEHUB_AUTH_APP_BASE_URL__"
// Auth server code reads it to turn Better Auth's limiter on outside a development server, also on hosts without `NODE_ENV`.
const authDevName = "__VITEHUB_AUTH_DEV__"

/** Return Nitro `baseURL` when the host serves the app below a path, such as Nuxt `app.baseURL`. */
function nitroApplicationBaseURL(value: unknown): string | undefined {
  const nitro = cloneNitroConfig(value)
  const baseURL = typeof nitro.baseURL === "string" ? nitro.baseURL : "/"
  return baseURL.split("/").some(Boolean) ? baseURL : undefined
}

/** Fails a production build, not the first sign-in. `nuxt prepare` also creates Nitro, but it does not build. */
const memoryDatabaseGuard = {
  name: memoryDatabaseGuardName,
  setup(nitro: NitroBuild) {
    nitro.hooks.hook(nitro.options.builder === false ? "build:before" : "build:config", () => Promise.reject(authMemoryDatabaseError()))
  },
}

function mergeNitroAuthHandler(value: unknown, config: ResolvedAuthViteConfig | undefined, dev: boolean): NitroConfig {
  const nitro = cloneNitroConfig(value)
  if (!config) return nitro
  nitro.replace = { ...cloneNitroConfig(nitro.replace), [authDevName]: JSON.stringify(dev) }

  // Nitro serves Auth routes below its baseURL, so Auth server code needs the same path for Better Auth routes and callbacks.
  const applicationBaseURL = nitroApplicationBaseURL(nitro)
  if (applicationBaseURL) {
    nitro.replace = { ...cloneNitroConfig(nitro.replace), [authApplicationBaseURLName]: JSON.stringify(applicationBaseURL) }
  }

  const kit = createNitroServerKit(nitro)
  const authHandlers: NitroHandler[] = [
    ...(config.route === false
      ? []
      : [{
          handler: resolve(resolveViteHubProjectRoot(config.rootDir), generatedAuthRouteHandler),
          // Better Auth loads with the first Auth request, not when the server starts.
          lazy: true,
          route: authRoutePattern(config.route),
        }]),
    ...(config.access.routes.length > 0
      ? [{
          handler: resolve(resolveViteHubProjectRoot(config.rootDir), generatedAuthAccessMiddlewareHandler),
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
        const check = () => assertNoCachedAccessRoutes(routes, nitro.options.routeRules, nitro.options.baseURL, publicRoutes)
        // A bundler calls `build:config` after every `build:before` hook, such as Nuxt's `nitro:build:before`, and before
        // it builds or prerenders. Without a builder, Nitro calls only `build:before`.
        nitro.hooks.hook(nitro.options.builder === false ? "build:before" : "build:config", check)
        // In development, `nitro.updateConfig()` replaces the route rules and calls only `build:reload`. The development
        // server keeps the new rules and logs the error as a warning.
        nitro.hooks.hook("build:reload", () => check().catch((error: unknown) => nitro.logger.warn(error)))
      },
    }]
  }
  return merged
}

export function hubAuth(options?: AuthOptions, internalOptions: InternalAuthModuleOptions = {}): AuthVitePlugin {
  // `vitehub({ auth: { redirects } })` was the only object form. Its pages are in `access` of `server/auth.ts` now.
  const configured: unknown = options
  if (configured !== undefined && configured !== false) throw authErrorDiagnostics.AUTH_REDIRECTS_MOVED()
  const importBase = internalOptions.importBase ?? authPackageName
  let resolved: ResolvedConfig | undefined
  let runtimeConfig: ResolvedAuthViteConfig | undefined
  // The app's `auth.client.ts`, which the default Vue client loads with Better Auth.
  let clientFile: string | undefined
  let clientSources: AuthSourceSummary[] = []
  const clientExtensions = () => clientSources.filter(source => source.file !== clientFile)
  let serverDirs: string[] | undefined
  let nuxtDiscovery: ReturnType<typeof resolveNuxtAuthDiscovery> | undefined
  let serverEnv = false

  function readViteAuthConfig(config: Pick<UserConfig, "root"> & { [VITEHUB_PROJECT_ROOT]?: string }) {
    const root = resolve(config.root ?? process.cwd())
    const projectRoot = config[VITEHUB_PROJECT_ROOT]
    return resolveAuthViteConfig(options, root, {
      projectRoot: projectRoot ? resolve(projectRoot) : resolveViteHubProjectRoot(root),
      serverDirs,
      layerAliases: nuxtDiscovery?.layerAliases ?? internalOptions.layerAliases,
    })
  }

  function refreshRuntimeConfig(): ResolvedAuthViteConfig | undefined {
    if (!resolved) return
    runtimeConfig = readViteAuthConfig(resolved)
    resetAuth()
    return runtimeConfig
  }

  return {
    name: AUTH_VITE_PLUGIN_NAME,
    enforce: "pre",
    api: {
      deploymentEnv: () => authDeploymentEnv(runtimeConfig),
      getConfig: () => runtimeConfig,
      refresh: refreshRuntimeConfig,
    },
    vitehub: {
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
        const { database, schema } = config.tables
        const schemaModule = authSchemaModule(config)
        const { dialect, migrationsDir } = await readTargetDatabase(context, database)
        const tables = schema ? Object.fromEntries(Object.keys(resolveAuthTableSpecs(schema)).map(model => [model, authSqlName(model)])) : authTableNames
        // SQLite changes a column default, a UNIQUE constraint, or a foreign key only with a table rebuild. Tables that
        // the Database has already, such as the hand-written Better Auth tables of an app, keep them.
        const existing = dialect === "sqlite" ? readAuthExistingTables(migrationsDir, Object.values(tables)) : undefined
        await writeFileIfChanged(schemaModule, renderAuthSchemaModule(schemaModule, schema ?? {}, existing && Object.keys(existing).length ? existing : undefined))
        return [{
          name: "auth",
          database,
          dialect,
          definition: { module: schemaModule, export: dialect === "postgresql" ? "authPostgresSchema" : "authSqliteSchema" },
          tables,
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
      // Integrations such as the Nuxt module call this hook without a Vite environment.
      const dev = env?.command === "serve"
      const nitro = mergeNitroAuthHandler((config as { nitro?: unknown }).nitro, authConfig, dev)
      const hasNitroHandlers = Boolean(authConfig && (authConfig.route !== false || authConfig.access.routes.length > 0))
      const applicationBaseURL = authConfig ? nitroApplicationBaseURL(nitro) : undefined
      const hasMemoryDatabaseGuard = Boolean(authConfig?.implicitMemory && !dev)
      if (hasNitroHandlers || applicationBaseURL || hasMemoryDatabaseGuard) {
        // Replace Nitro in place because Vite concatenates arrays from returned config hooks.
        Object.assign(config, { nitro })
      }
      const contribution: UserConfig = {
        ...(authConfig?.tables ? { resolve: { alias: authSchemaSpecifiers.map(find => ({ find, replacement: authSchemaModule(authConfig) })) } } : {}),
        // The optimizer resolves package #imports without Vite's virtual-module hooks, so a prebundled entry would load
        // the empty fallbacks, not the app's `shared/abilities.ts` and `auth.client.ts`.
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
      // The default Vue Auth client sends requests below the same Nitro baseURL.
      contribution.define = {
        [authDevName]: JSON.stringify(dev),
        ...(applicationBaseURL ? { [authApplicationBaseURLName]: JSON.stringify(applicationBaseURL) } : {}),
      }
      return contribution
    },
    async configResolved(config) {
      resolved = config
      serverEnv = hasServerEnvIntegration(config)
      const runtimeConfig = refreshRuntimeConfig()
      const projectRoot = resolveViteHubProjectRoot(config.root)
      const appDir = nuxtDiscovery?.appDir ?? config.root
      clientFile = options === false ? undefined : discoverAuthClient(appDir, nuxtDiscovery)
      clientSources = options === false ? [] : readAuthClientSources(clientFile, discoverAuthClientExtensions(appDir, nuxtDiscovery), projectRoot)
      await refreshAuthGeneratedFiles(projectRoot, runtimeConfig, { client: clientFile, clientExtensions: clientExtensions(), importBase, serverEnv })
    },
    configureServer(server) {
      const root = server.config.root
      const projectRoot = resolveViteHubProjectRoot(root)
      const candidates = new Set([root, projectRoot].flatMap((directory) => {
        const files = authAbilitiesCandidates(directory, { serverDirs })
        return [...files.app, ...files.layers]
      }))
      // Watch directories so new files also emit add events, including layers outside the Vite root.
      server.watcher.add([...new Set([...candidates].map(dirname))])
      let refresh = Promise.resolve()
      const onAbilitiesFile = (file: string) => {
        if (!candidates.has(resolve(file))) return
        refresh = refresh.then(async () => {
          const config = refreshRuntimeConfig()
          await refreshAuthGeneratedFiles(projectRoot, config, { client: clientFile, clientExtensions: clientExtensions(), importBase, serverEnv })
          for (const environment of Object.values(server.environments)) {
            for (const id of [RESOLVED_AUTH_ABILITIES_ID, RESOLVED_AUTH_DEFINITION_ID, RESOLVED_AUTH_SERVER_ID]) {
              const module = environment.moduleGraph.getModuleById(id)
              if (module) environment.moduleGraph.invalidateModule(module)
            }
          }
          server.ws.send({ type: "full-reload" })
        }).catch(error => server.config.logger.error(String(error)))
      }
      server.watcher.on("add", onAbilitiesFile)
      server.watcher.on("unlink", onAbilitiesFile)
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) {
        return
      }
      return {
        resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) },
      }
    },
    async handleHotUpdate(context) {
      const changed = context.file.replace(/\\/g, "/")
      const authDefinition = runtimeConfig?.definition.handler.replace(/\\/g, "/")
      if (changed !== authDefinition && !/\/?server\.auth\.(?:c|m)?[jt]s$/i.test(changed) && !/\/server\/auth(?:\.extend)?\.(?:c|m)?[jt]s$/i.test(changed)) {
        return
      }

      const config = refreshRuntimeConfig()
      await refreshAuthGeneratedFiles(resolveViteHubProjectRoot(context.server.config.root), config, { client: clientFile, clientExtensions: clientExtensions(), importBase, serverEnv })
      for (const id of [RESOLVED_AUTH_ABILITIES_ID, RESOLVED_AUTH_DEFINITION_ID, RESOLVED_AUTH_SERVER_ID]) {
        const module = context.server.moduleGraph.getModuleById(id)
        if (module) context.server.moduleGraph.invalidateModule(module)
      }
    },
    resolveId: {
      filter: { id: /^#vitehub\/auth\/(?:abilities|client|definition|server)$/ },
      handler(id) {
        if (id === AUTH_ABILITIES_ID) return RESOLVED_AUTH_ABILITIES_ID
        if (id === AUTH_CLIENT_ID) return clientExtensions().length ? RESOLVED_AUTH_CLIENT_ID : clientFile ?? RESOLVED_AUTH_CLIENT_ID
        if (id === AUTH_DEFINITION_ID) return RESOLVED_AUTH_DEFINITION_ID
        if (id === AUTH_SERVER_ID) return RESOLVED_AUTH_SERVER_ID
      },
    },
    load: {
      filter: { id: /^\0(?:virtual:vitehub\/auth\/(?:abilities|client)|#vitehub\/auth\/(?:definition|server))$/ },
      handler(id) {
        if (id === RESOLVED_AUTH_ABILITIES_ID) return renderAuthAbilitiesModule(runtimeConfig)
        if (id === RESOLVED_AUTH_CLIENT_ID) return clientExtensions().length ? renderAuthClientModule(clientFile, clientExtensions()) : "export default undefined\n"
        if (id === RESOLVED_AUTH_DEFINITION_ID) return renderAuthDefinitionModule(runtimeConfig, { importBase, serverEnv, testMode: resolved?.mode === "test" })
        if (id === RESOLVED_AUTH_SERVER_ID) return renderAuthServerModule({ importBase })
      },
    },
  }
}
