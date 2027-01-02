import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, parse, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { readViteHubDevServerFile, removeViteHubDevServerFile, writeViteHubDevServerFile } from "../cli.ts"
import { isRecord } from "../object.ts"

import type { NuxtServerDirOptions } from "./paths.ts"
import type { ConfigEnv, EnvironmentOptions, ResolvedConfig, UserConfig, ViteDevServer } from "vite"

export type { NuxtServerDirOptions } from "./paths.ts"
export { addNuxtVueImports, type NuxtVueImportContext } from "./nuxt-vue-imports.ts"

type NoExternalValue = string | true | RegExp | (string | RegExp)[] | undefined
type WatchIgnoredMatcher = string | RegExp | ((testString: string, ...args: unknown[]) => boolean)
type WatchIgnoredValue = WatchIgnoredMatcher | WatchIgnoredMatcher[] | undefined

export interface ViteHubProviderImportContributor {
  vitehub?: {
    providerOutput?: {
      getImportAliases?: () => Promise<Record<string, string>> | Record<string, string>
      prepareSources?: (sources: { resolve: (path: string) => string, runnerOnly?: boolean }) => Promise<void> | void
    }
  }
}

export async function prepareViteHubProviderSources(
  plugins: ViteHubProviderImportContributor[],
  sources: { resolve: (path: string) => string, runnerOnly?: boolean },
): Promise<void> {
  for (const plugin of plugins) await plugin.vitehub?.providerOutput?.prepareSources?.(sources)
}

export async function collectViteHubProviderImportAliases(
  plugins: ViteHubProviderImportContributor[],
): Promise<Record<string, string>> {
  return Object.assign({}, ...await Promise.all(plugins.map(async plugin =>
    await plugin.vitehub?.providerOutput?.getImportAliases?.() ?? {},
  )))
}

const generatedViteHubFilesPattern = "**/.vitehub/**"
const projectRootDirectoryMarkers = [
  ["server", "agents"],
  ["server", "channels"],
  ["server", "connections"],
  ["server", "browsers"],
  ["server", "emails"],
  ["server", "schedules"],
  ["server", "workspaces"],
]
const projectRootFileMarkers = [
  ["package.json"],
  ["nuxt.config.ts"],
  ["nuxt.config.mts"],
  ["nuxt.config.js"],
  ["nuxt.config.mjs"],
]

export const VITEHUB_ENV_PUBLIC_ID = "#vitehub/env/public" as const
export const VITEHUB_ENV_SERVER_ID = "#vitehub/env/server" as const
export const VITEHUB_ENV_DESCRIPTION_ID = "#vitehub/env/description" as const

/** Record a selected plugin in its pre config hook, before other plugins consume the selection. */
export function markViteConfigPlugin(env: ConfigEnv, name: string): void {
  Reflect.set(env, Symbol.for(`vitehub.config-plugin:${name}`), true)
}

export function hasViteConfigPlugin(env: ConfigEnv, name: string): boolean {
  return Reflect.get(env, Symbol.for(`vitehub.config-plugin:${name}`)) === true
}

export function createNoExternalMerger(packageName: string) {
  return (current: NoExternalValue): NoExternalValue => {
    if (current === true) return true
    if (!current) return [packageName]
    const values = Array.isArray(current) ? current : [current]
    return values.includes(packageName) ? values : [...values, packageName]
  }
}

export function createNoExternalAddition(...packageNames: string[]) {
  return (current: NoExternalValue): string[] | undefined => {
    if (current === true) return
    const values = Array.isArray(current) ? current : [current]
    const missing = packageNames.filter(packageName => !values.includes(packageName))
    return missing.length ? missing : undefined
  }
}

export function isServerEnvironment(name: string, config: { consumer?: string }): boolean {
  return name === "ssr" || config.consumer === "server"
}

/** Nitro RC externalizes dependencies by default; explicit inlining still needs CommonJS pre-bundling in workerd. */
export function workerdDependencyConfig(name: string, config: EnvironmentOptions, env: ConfigEnv): EnvironmentOptions | undefined {
  if (env.command !== "serve" || !isServerEnvironment(name, config) || config.resolve?.noExternal !== true) return
  if (!config.resolve.conditions?.some(condition => condition === "workerd" || condition === "worker")) return
  return { optimizeDeps: { noDiscovery: config.optimizeDeps?.noDiscovery ?? false, exclude: ["nitro"] } }
}

export interface ProviderOutputEnvironmentOwner {
  /** Install as the plugin's `buildApp` hook. */
  buildApp: (builder: { environments: Record<string, { isBuilt: boolean }> }) => Promise<void>
  /** Install as the plugin's `nitro` module. */
  nitro: { name: string, setup: (nitro: { options: NitroPackageLoadingOptions & { static?: boolean } }) => void }
  /** Whether a later environment of the same Vite build writes Provider Output. */
  defers: (context: { environment?: object } | undefined) => boolean
}

/**
 * Lets a plugin write Provider Output once per Vite build. Nitro builds the `nitro` environment after
 * the client and SSR environments, so those earlier environments defer to it. A `vite build()` call
 * without `buildApp` or a static Nitro build has no later environment and does not defer.
 */
export function createProviderOutputEnvironmentOwner(name: string): ProviderOutputEnvironmentOwner {
  let builder: { environments: Record<string, { isBuilt: boolean }> } | undefined
  let nitroBuildsServer = false
  return {
    async buildApp(next) {
      builder = next
    },
    nitro: {
      name,
      setup(nitro) {
        nitroBuildsServer = !nitro.options.static
      },
    },
    defers(context) {
      const nitro = builder?.environments.nitro
      return Boolean(nitroBuildsServer && nitro && !nitro.isBuilt && context?.environment && context.environment !== nitro)
    },
  }
}

type NitroPackageLoadingOptions = { devServer?: { runner?: string } }

/**
 * Use one app's effective Nitro runner for both environment configuration and generated imports.
 * `configureEnvironment` reads the runner after Nitro's `build:before` hooks and saves the decision for `load`.
 */
export function createNativePackageLoading(ssrPackageEntries: readonly string[] = []) {
  let nitro: { options: NitroPackageLoadingOptions } | undefined
  let native = false
  let nativeSsr = false
  const ssrDistDirs = ssrPackageEntries.map(entry => dirname(fileURLToPath(entry)).replace(/\\/g, "/") + "/")
  return {
    nitro: {
      setup(instance: { options: NitroPackageLoadingOptions }): void {
        nitro = instance
      },
    },
    configureEnvironment(name: string, env: { command: string, isSsrTargetWebworker?: boolean }, options?: EnvironmentOptions): boolean {
      if (name === "ssr") {
        nativeSsr = env.command === "serve" && !env.isSsrTargetWebworker && !options?.resolve?.conditions?.some(condition =>
          condition === "worker" || condition === "workerd" || condition === "browser" || condition === "edge-light" || condition === "deno",
        )
      }
      if (name !== "nitro") return false
      const runner = nitro?.options.devServer?.runner || process.env.NITRO_DEV_RUNNER || "node-worker"
      native = env.command === "serve" && (runner === "node-worker" || runner === "node-process" || runner === "self")
      return native
    },
    load(id: string, environmentName: string | undefined): string | undefined {
      if (environmentName === "nitro" && native) return loadNativePackageModule(id)
      if (environmentName === "ssr" && nativeSsr && ssrDistDirs.length) {
        const file = id.startsWith("file:") ? fileURLToPath(id) : id
        const path = file.replace(/\\/g, "/")
        if (/^vitehub-grants(?:-[\w-]+)?\.js$/.test(basename(path)) && ssrDistDirs.some(dir => dirname(path) + "/" === dir)) {
          return reexportNativeModule(file)
        }
      }
    },
  }
}

const nativePackageDistFile = /\/node_modules\/@vite-hub\/(?:agent|connections|runtime|workspace)\/dist\/.+\.js$/

function loadNativePackageModule(id: string): string | undefined {
  const file = id.startsWith("file:") ? fileURLToPath(id) : id
  if (!nativePackageDistFile.test(file.replace(/\\/g, "/"))) return
  return reexportNativeModule(file)
}

function reexportNativeModule(file: string): string {
  const url = JSON.stringify(pathToFileURL(realpathSync(file)).href)
  const hasDefault = /^export\s+default\b|^export\s*\{[^}]*\bdefault\s*[,}]/m.test(readFileSync(file, "utf8"))
  const native = JSON.stringify(`data:text/javascript,${encodeURIComponent(`export * from ${url}${hasDefault ? `\nexport { default } from ${url}` : ""}`)}`)
  return `export * from ${native}\n${hasDefault ? `export { default } from ${native}\n` : ""}`
}

/** A generated module, and the package export that receives it when Node loads the package in `vite dev`. */
export interface NativePackageInstall {
  /** The generated module, such as `./registry.mjs`. Omit it to clear a previous installation. */
  module?: string
  /** The package entry that exports `install`. */
  from: string
  /** The export that receives the module namespace. */
  install: string
}

/**
 * Render a Nitro plugin for `vite dev` that hands generated modules to the packages that read them.
 * A package that Node loads resolves its `#vitehub/*` imports to its own fallback module, which keeps what the plugin
 * installs. The install runs when Nitro evaluates the plugin, so it runs again when a reload re-evaluates a module.
 */
export function renderNativePackageInstallPlugin(installs: readonly NativePackageInstall[]): string {
  return [
    ...installs.flatMap(({ from, install, module }, index) => [
      `import { ${install} as viteHubInstall${index} } from ${JSON.stringify(from)}`,
      ...(module ? [`import * as viteHubModule${index} from ${JSON.stringify(module)}`] : []),
    ]),
    "",
    ...installs.map(({ module }, index) => `viteHubInstall${index}(${module ? `viteHubModule${index}` : "undefined"})`),
    "",
    "export default function viteHubNativePackagesPlugin() {}",
    "",
  ].join("\n")
}

interface NitroVercelConfig {
  environments?: Record<string, { build?: { outDir?: string } }>
  nitro?: { preset?: string }
  plugins?: unknown
}

export const VITEHUB_NITRO_CONFIG_CONTEXT = "__vitehubNitroConfigContext" as const
export const VITEHUB_GENERATED_ROOT = "__vitehubGeneratedRoot" as const
export const VITEHUB_PROJECT_ROOT = "__vitehubProjectRoot" as const
/** The application's mount path, which can differ from Nuxt's Vite asset base. */
export const VITEHUB_APP_BASE_URL = "__vitehubAppBaseURL" as const
/**
 * Server directories that ViteHub scans for Definitions. The first entry is the application.
 * Later entries are Nuxt layers in Nuxt priority order.
 */
export const VITEHUB_SERVER_DIRS = "__vitehubServerDirs" as const
export const VITEHUB_NITRO_SCAN_DIRS = "__vitehubNitroScanDirs" as const
export const VITEHUB_NUXT_AUTH_DISCOVERY = "__vitehubNuxtAuthDiscovery" as const

export interface NuxtAuthDiscovery {
  appDir: string | undefined
  layerAppDirs: string[]
  layerAliases: Readonly<Record<string, string>>
}

export function resolveNuxtAuthDiscovery(options: NuxtServerDirOptions & { alias?: Record<string, string> }): NuxtAuthDiscovery {
  const appDir = options.srcDir
  const appRoot = options.rootDir && resolve(options.rootDir)
  const layerAppDirs = (options._layers ?? []).flatMap((layer) => {
    const root = layer.config?.rootDir ?? layer.cwd
    const source = layer.config?.srcDir ?? layer.cwd ?? root
    return source && (!root || resolve(root) !== appRoot) ? [resolve(source)] : []
  })
  const layerAliases = Object.fromEntries(Object.entries(options.alias ?? {}).filter(([name]) => name.startsWith("#layers/")))
  return { appDir, layerAppDirs, layerAliases }
}
/**
 * Server Env declarations that ViteHub features add before `hubEnv()` builds the registry, such as the Server Env of
 * discovered Channels. The application's `env.server` wins field by field.
 */
export const VITEHUB_ENV_SERVER = "__vitehubEnvServer" as const

/** A host variable that a ViteHub package reads for the provider that the application configured. */
export interface PackageServerEnvField {
  /** The host variable names, in read order. The first name that is set supplies the value. */
  names: readonly string[]
  /** One sentence that says what the value unlocks. `inspectServerEnv()` and Setup pages show it. */
  description: string
  secret: boolean
  sourcePatterns?: Record<string, string>
}

/** Server Env fields by key. A nested object groups the fields of one store or Definition. */
export interface PackageServerEnvFields { [key: string]: PackageServerEnvField | PackageServerEnvFields }

function isPackageServerEnvField(value: PackageServerEnvField | PackageServerEnvFields): value is PackageServerEnvField {
  return Array.isArray(value.names)
}

/** The kind of a contributed field. `hubEnv()` declares it as an optional `env()` with a non-canonical source. */
export const PACKAGE_SERVER_ENV_FIELD = "vitehub-package-env-field" as const
function packageServerEnvDeclarations(fields: PackageServerEnvFields): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).flatMap(([key, field]) => {
    if (!isPackageServerEnvField(field)) {
      const group = packageServerEnvDeclarations(field)
      return Object.keys(group).length ? [[key, group]] : []
    }
    return [[key, { kind: PACKAGE_SERVER_ENV_FIELD, names: [...field.names], description: field.description, secret: field.secret, sourcePatterns: field.sourcePatterns }]]
  }))
}
function isServerEnvGroup(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && value.kind !== "env-variable" && value.kind !== PACKAGE_SERVER_ENV_FIELD
}

function mergeServerEnvGroups(base: Record<string, unknown>, added: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...base }
  for (const [key, value] of Object.entries(added)) {
    const current = merged[key]
    merged[key] = isServerEnvGroup(current) && isServerEnvGroup(value) ? mergeServerEnvGroups(current, value) : current ?? value
  }
  return merged
}

/**
 * Declare in Server Env the host variables that a package reads for its configured provider, under
 * `env.server.<group>`, so `inspectServerEnv()` and Setup pages list them with a description. Each value is optional:
 * the package reports a missing value when it uses the provider, and `deployment.json` keeps the deploy rule. The
 * source claims no canonical name, so the application can also read the variable under its own key. Declarations
 * that another feature already added at the same path stay, and the application's `env.server` wins field by field.
 */
export function contributeServerEnv(config: object, group: string, fields: PackageServerEnvFields): void {
  const declarations = packageServerEnvDeclarations(fields)
  if (!Object.keys(declarations).length) return
  const contributed: unknown = Reflect.get(config, VITEHUB_ENV_SERVER)
  const server = isRecord(contributed) ? contributed : {}
  Reflect.set(config, VITEHUB_ENV_SERVER, mergeServerEnvGroups(server, { [group]: declarations }))
}

const deferredServerEnv = "__vitehubDeferredServerEnv"

type ServerEnvContributor = (config: UserConfig) => void

function serverEnvContributors(config: object): ServerEnvContributor[] {
  const contributors: unknown = Reflect.get(config, deferredServerEnv)
  return Array.isArray(contributors) ? contributors : []
}

/** Register a contribution that needs the root returned by application config hooks. */
export function deferServerEnv(config: object, contribute: ServerEnvContributor): void {
  Reflect.set(config, deferredServerEnv, [...serverEnvContributors(config), contribute])
}

/** Collect static and deferred Server Env declarations without changing the config. */
export function collectServerEnv(config: object): unknown {
  const collected = { ...config }
  for (const contribute of serverEnvContributors(config)) contribute(collected)
  return Reflect.get(collected, VITEHUB_ENV_SERVER)
}
/** The deployment host that `vitehub()` selected, such as `"cloudflare"`. */
export const VITEHUB_DEPLOYMENT_HOST = "__vitehubDeploymentHost" as const
/**
 * Feature options that `vitehub()` and `vite-hub/nuxt` resolve for owner plugins during config hooks, such as the Queue
 * provider of the host. Apps set features only in `vitehub()`, so this key is private.
 */
export const VITEHUB_FEATURES = "__vitehubFeatures" as const

/** The features whose resolved options ViteHub passes to their owner plugins through the Vite config. */
export type ViteHubResolvedFeature = "blob" | "database" | "queue" | "rateLimit" | "sandbox"

/** The options that ViteHub resolved for a feature on this Vite config. The owner plugin names their type. */
export function getResolvedFeatureOptions<T>(config: object, feature: ViteHubResolvedFeature): T | undefined {
  const features: unknown = Reflect.get(config, VITEHUB_FEATURES)
  if (!features || typeof features !== "object") return undefined
  // SAFETY: Only ViteHub writes this private key, with the option type of the owner plugin for each feature.
  return Reflect.get(features, feature) as T | undefined
}

/** Passes resolved options of a feature to its owner plugin. Call it from a config hook, before the owner reads them. */
export function setResolvedFeatureOptions(config: object, feature: ViteHubResolvedFeature, value: unknown): void {
  const features: unknown = Reflect.get(config, VITEHUB_FEATURES)
  Reflect.set(config, VITEHUB_FEATURES, { ...(features && typeof features === "object" ? features : {}), [feature]: value })
}

/** The deployment host that `vitehub()` selected on this Vite config. */
export function getDeploymentHost(config: object): string | undefined {
  const host: unknown = Reflect.get(config, VITEHUB_DEPLOYMENT_HOST)
  return typeof host === "string" ? host : undefined
}

/** The prefix of the Cloudflare resources of a deployment, such as its Worker name. */
export function cloudflareResourceScope(deploymentName: string): string {
  return deploymentName.slice(0, 48).replace(/-+$/g, "")
}
/**
 * Set by `vite-hub/nuxt` when it replays Vite config hooks for `nuxt prepare`. Prepare uses `command: "build"` to write
 * the same types as the build, but it builds nothing.
 */
export const VITEHUB_PREPARE = "__vitehubPrepare" as const

/** Reports a Vite config hook call for a production build. `nuxt prepare` is not a build: it only writes types. */
export function isProductionBuild(config: object, environment: { command: string } | undefined): boolean {
  return environment?.command === "build" && Reflect.get(config, VITEHUB_PREPARE) !== true
}

/**
 * Lists the server directory of the application and of each Nuxt layer it extends.
 * The application comes first. Layers follow in Nuxt priority order, like Nuxt's own Nitro scan directories.
 */
export function resolveNuxtServerDirs(options: NuxtServerDirOptions): string[] | undefined {
  const appRoot = options.rootDir ? resolve(options.rootDir) : undefined
  let appDirectory = options.serverDir ? resolve(options.serverDir) : undefined
  const layerDirectories: string[] = []
  for (const layer of options._layers ?? []) {
    const root = layer.config?.rootDir ?? layer.cwd
    const isApp = Boolean(root && appRoot && resolve(root) === appRoot)
    if (isApp && appDirectory) continue
    const config = isApp ? options : layer.config ?? {}
    const sourceDir = config.srcDir ?? layer.cwd ?? root
    if (!sourceDir) continue
    const directory = resolve(sourceDir, config.serverDir ?? "server")
    if (isApp) appDirectory = directory
    else layerDirectories.push(directory)
  }
  if (!appDirectory && layerDirectories.length && appRoot) appDirectory = resolve(appRoot, "server")
  const directories = [...new Set([...(appDirectory ? [appDirectory] : []), ...layerDirectories])]
  return directories.length ? directories : undefined
}

/** Resolve Nitro scan roots from Nuxt config, or from the effective `nitro:config` hook input. */
export function resolveNuxtNitroScanDirs(options: NuxtServerDirOptions & { nitro?: Record<string, unknown> }, effective?: Record<string, unknown>): string[] | undefined {
  const projectRoot = resolve(options.rootDir ?? ".")
  const nitro = effective ?? options.nitro
  const root = typeof nitro?.rootDir === "string" ? resolve(nitro.rootDir) : projectRoot
  const serverDir = nitro?.serverDir
  const layerDirs = resolveNuxtServerDirs(options)
  if (!layerDirs && serverDir === undefined && nitro?.scanDirs === undefined) return
  const primary = typeof serverDir === "string"
    ? resolve(effective ? root : resolve(projectRoot, options.srcDir ?? "."), serverDir)
    : serverDir === false ? undefined : layerDirs?.[0]
  const scanDirs: unknown[] = Array.isArray(nitro?.scanDirs) ? nitro.scanDirs : []
  return [...new Set([
    ...(primary ? [primary] : []),
    ...scanDirs.filter(directory => typeof directory === "string").map(directory => resolve(root, directory)),
    ...(effective && Array.isArray(nitro?.scanDirs) ? [] : layerDirs ?? []),
  ])]
}

export interface DatabaseVitePlugin {
  api?: {
    getConfig?: () => { databases: Record<string, { dialect?: string, driver?: string } | undefined> } | undefined
    whenConfigResolved?: () => Promise<void> | undefined
  }
}

export function findDatabasePlugin(plugins: readonly unknown[] | undefined): DatabaseVitePlugin | undefined {
  for (const plugin of plugins ?? []) {
    if (Array.isArray(plugin)) {
      const found = findDatabasePlugin(plugin)
      if (found) return found
    }
    else if (isRecord(plugin) && plugin.name === "@vite-hub/database/vite") return plugin
  }
  return undefined
}

function includesVitePlugin(value: unknown, name: string): boolean {
  if (Array.isArray(value)) return value.some(plugin => includesVitePlugin(plugin, name))
  if (!value || typeof value !== "object") return false
  return "name" in value && value.name === name
}

export function hasNitroConfigContext(config: {
  [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean
  plugins?: unknown
}): boolean {
  return config[VITEHUB_NITRO_CONFIG_CONTEXT] === true || includesVitePlugin(config.plugins, "nitro:main")
}

export function resolveNitroVercelFunctionName(
  config: NitroVercelConfig,
  product: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const preset = config.nitro?.preset || env.NITRO_PRESET || env.SERVER_PRESET
  const nitro = Boolean(preset) || hasNitroConfigContext(config)
  const clientOutDir = config.environments?.client?.build?.outDir
  const vercel = preset
    ? preset.startsWith("vercel")
    : env.VITEHUB_HOST === "vercel"
      || Boolean(env.VERCEL)
      || Boolean(clientOutDir && /(^|[/\\])\.vercel[/\\]output([/\\]|$)/.test(clientOutDir))
  return nitro && vercel
    ? `__${product}.func`
    : undefined
}

export function shouldSkipViteProviderBuild(command: "build" | "serve" | undefined): boolean {
  return command === "serve"
}

export function generatedViteHubWatchIgnoredAddition(ignored: WatchIgnoredValue): string[] | undefined {
  const values = Array.isArray(ignored) ? ignored : [ignored]
  return values.includes(generatedViteHubFilesPattern) ? undefined : [generatedViteHubFilesPattern]
}

/** Finds the optional config in this project, without looking in its ancestors. */
export function findViteHubConfigFile(root: string): string | undefined {
  return ["ts", "mts", "js", "mjs"].map(ext => resolve(root, `vitehub.config.${ext}`)).find(existsSync)
}

export function resolveViteHubProjectRoot(root: string, options: { projectRoot?: string } = {}): string {
  const resolvedRoot = resolve(root)
  const temporaryRoot = resolve(tmpdir())
  const sharedTemporaryRoot = dirname(temporaryRoot) === parse(temporaryRoot).root ? temporaryRoot : undefined
  if (options.projectRoot) return resolve(resolvedRoot, options.projectRoot)

  if (basename(resolvedRoot) === "app") {
    const parent = dirname(resolvedRoot)
    if (parent !== sharedTemporaryRoot && (hasProjectRootDirectoryMarker(parent) || hasProjectRootFileMarker(parent, ["nuxt.config.ts", "nuxt.config.mts", "nuxt.config.js", "nuxt.config.mjs"]))) return parent
  }

  let current = resolvedRoot
  while (true) {
    if (current === sharedTemporaryRoot && resolvedRoot !== current) return resolvedRoot
    if (hasProjectRootMarker(current)) return current

    const parent = dirname(current)
    if (parent === current) return resolvedRoot
    current = parent
  }
}

export function resolveViteHubGeneratedRoot(config: {
  [VITEHUB_GENERATED_ROOT]?: string
  root?: string
}): string {
  if (viteHubGeneratedOwner(config) === "vitest") return viteHubGeneratedCodeRoot(resolveViteHubProjectRoot(config.root ?? process.cwd()), "vitest")
  return config[VITEHUB_GENERATED_ROOT]
    ? resolve(config[VITEHUB_GENERATED_ROOT])
    : resolve(resolveViteHubProjectRoot(config.root ?? process.cwd()), ".vitehub")
}

function hasProjectRootDirectoryMarker(root: string): boolean {
  for (const marker of projectRootDirectoryMarkers) {
    try {
      if (statSync(resolve(root, ...marker)).isDirectory()) return true
    }
    catch (error) {
      if (!isMissingProjectMarker(error)) throw error
    }
  }
  return false
}

function hasProjectRootMarker(root: string): boolean {
  if (hasProjectRootDirectoryMarker(root)) return true
  return hasProjectRootFileMarker(root, projectRootFileMarkers.flat())
}

function hasProjectRootFileMarker(root: string, markers: string[][] | string[]): boolean {
  for (const marker of markers) {
    const path = Array.isArray(marker) ? marker : [marker]
    try {
      if (statSync(resolve(root, ...path)).isFile()) return true
    }
    catch (error) {
      if (!isMissingProjectMarker(error)) throw error
    }
  }
  return false
}

function isMissingProjectMarker(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === "ENOENT" || code === "ENOTDIR"
}

/**
 * Whether the app at `root` installs `name`, in its own `node_modules` or one of its parents. `require.resolve` would
 * also read `NODE_PATH`, which pnpm bin scripts point at every hoisted package.
 */
export function installsPackage(root: string, name: string): boolean {
  for (let directory = resolve(root); ; directory = dirname(directory)) {
    if (existsSync(resolve(directory, "node_modules", name, "package.json"))) return true
    if (dirname(directory) === directory) return false
  }
}

/**
 * The process that owns a generated-code directory: the dev server or build of the app, a CLI command that loads the
 * project, Vitest, or the Node test runner of `vite-hub/test/register`. Each one writes only its own directory, so a CLI
 * command or a test run never rewrites the files that a running dev server reads.
 */
export type ViteHubGeneratedOwner = "app" | (typeof viteHubNestedGeneratedOwners)[number]

/** The owners whose generated code sits in a folder of the same name inside `.vitehub`. */
export const viteHubNestedGeneratedOwners = ["cli", "node-test", "vitest"] as const

/** The owner of the generated code that a Vite or Nuxt config writes, from its markers and active plugins. */
export function viteHubGeneratedOwner(config: object): ViteHubGeneratedOwner {
  if (Reflect.get(config, "vitehubNodeTest") === true) return "node-test"
  if (Reflect.get(config, "vitehubCliDiscovery") === true) return "cli"
  return includesVitePlugin(Reflect.get(config, "plugins"), "vitest:config") ? "vitest" : "app"
}

/**
 * The generated-code folder of an owner, relative to the project root: `.vitehub` for the app and
 * a subfolder for each other owner. State that the processes share, such as the Email outbox or the Env secret,
 * stays in `.vitehub`, and so do the declaration files that TypeScript reads, because their contents follow only the
 * Definitions.
 */
export function viteHubGeneratedCodeDir(owner: ViteHubGeneratedOwner = "app"): string {
  return owner === "app" ? ".vitehub" : `.vitehub/${owner}`
}

/** Nuxt can load a production configuration for tests while its dev server is still running. */
export function viteHubNitroCodeDir(config: UserConfig | ResolvedConfig): string {
  const owner = viteHubGeneratedOwner(config)
  return owner === "app" && Reflect.get(config, "vitehubNuxtBuild") === true ? ".vitehub/nuxt-build" : viteHubGeneratedCodeDir(owner)
}

/** The absolute generated-code folder of an owner. See {@link viteHubGeneratedCodeDir}. */
export function viteHubGeneratedCodeRoot(projectRoot: string, owner: ViteHubGeneratedOwner = "app"): string {
  return resolve(projectRoot, viteHubGeneratedCodeDir(owner))
}

export function viteHubEnvAmbientTypesPath(root: string): string {
  return resolve(root, ".vitehub", "types", "env.d.ts")
}

export function viteHubEnvPublicModulePath(root: string, owner?: ViteHubGeneratedOwner): string {
  return resolve(viteHubGeneratedCodeRoot(root, owner), "env", "public.mjs")
}

export function viteHubEnvPublicModuleTypesPath(root: string): string {
  return resolve(root, ".vitehub", "env", "public.d.ts")
}

export function viteHubEnvServerModulePath(root: string, owner?: ViteHubGeneratedOwner): string {
  return resolve(viteHubGeneratedCodeRoot(root, owner), "env", "server.mjs")
}

export function viteHubEnvDescriptionModulePath(root: string, owner?: ViteHubGeneratedOwner): string {
  return resolve(viteHubGeneratedCodeRoot(root, owner), "env", "description.mjs")
}

export function viteHubEnvServerModuleTypesPath(root: string): string {
  return resolve(root, ".vitehub", "env", "server.d.ts")
}

export function createViteHubEnvImportAliases(root: string): Record<string, string> {
  return {
    [VITEHUB_ENV_PUBLIC_ID]: viteHubEnvPublicModulePath(root),
    [VITEHUB_ENV_SERVER_ID]: viteHubEnvServerModulePath(root),
    [VITEHUB_ENV_DESCRIPTION_ID]: viteHubEnvDescriptionModulePath(root),
  }
}

const publishedDevServers = new WeakSet<NonNullable<ViteDevServer["httpServer"]>>()

/**
 * Tell `vitehub` commands where this dev server listens: `.vitehub/dev-server.json` in the project root, removed when
 * the server closes. A host that runs Vite in middleware mode has no listening server and writes nothing.
 */
export function publishViteHubDevServer(server: ViteDevServer): void {
  const http = server.httpServer
  if (!http || server.config.server.middlewareMode || publishedDevServers.has(http)) return
  publishedDevServers.add(http)
  const root = resolve(server.config.root)
  let publishedUrl: string | undefined
  const write = () => {
    const address = http.address()
    if (!address || typeof address === "string") return
    const host = address.address === "::" || address.address === "0.0.0.0" ? "localhost" : address.family === "IPv6" ? `[${address.address}]` : address.address
    const url = server.resolvedUrls?.local[0] ?? `${server.config.server.https ? "https" : "http"}://${host}:${address.port}${server.config.base}`
    try {
      writeViteHubDevServerFile(root, { root, url })
      publishedUrl = url
    }
    catch {
      // A read-only project root only means commands must pass --url.
    }
  }
  const remove = () => {
    try {
      if (publishedUrl && readViteHubDevServerFile(root)?.url === publishedUrl) removeViteHubDevServerFile(root)
    }
    catch {
      // The file is advisory.
    }
  }
  if (http.listening) write()
  else http.once("listening", write)
  http.once("close", remove)
}
