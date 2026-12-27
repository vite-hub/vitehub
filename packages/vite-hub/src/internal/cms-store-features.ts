import { relative, resolve } from "node:path"

import { resolveNuxtAuthDiscovery, resolveNuxtServerDirs, resolveViteHubProjectRoot, VITEHUB_NUXT_AUTH_DISCOVERY, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { flattenPluginOptions as resolvePluginOptions } from "@vite-hub/internal/contributions"
import { hasServerDatabaseDefinitions } from "@vite-hub/internal/definition-catalog"
import { parseAst } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { checkDefinitionPackages, findAuthActivationFile } from "./definition-features.ts"
import { ownerModules } from "./owner-modules.ts"

import type { ConfigEnv, Plugin, PluginOption, UserConfig } from "vite"

interface CmsStoreFeatureOptions {
  auth?: unknown
  blob?: unknown
  comments?: unknown
  database?: unknown
  kv?: unknown
  workspace?: unknown
}

type CmsStoreConfig = UserConfig & {
  [VITEHUB_PROJECT_ROOT]?: string
  [VITEHUB_SERVER_DIRS]?: string[]
  [VITEHUB_NUXT_AUTH_DISCOVERY]?: ReturnType<typeof resolveNuxtAuthDiscovery>
}

interface DiscoveryProject {
  projectRoot: string
  viteRoot?: string
  serverDirs?: string[]
  layerAliases?: Readonly<Record<string, string>>
}

export function resolveNuxtCmsDiscoveryProject(options: Parameters<typeof resolveNuxtAuthDiscovery>[0], viteRoot?: string): DiscoveryProject {
  return {
    projectRoot: resolveViteHubProjectRoot(options.rootDir || process.cwd()),
    viteRoot,
    serverDirs: resolveNuxtServerDirs(options),
    layerAliases: resolveNuxtAuthDiscovery(options).layerAliases,
  }
}

function cmsStore(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.cmsVite?.cmsStore(project)
}

function usesComments(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.commentsVite?.usesComments(project) ?? false
}

function usesFlags(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.flagsVite?.usesFlags(project) ?? false
}

function usesForms(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.formsVite?.usesForms(project) ?? false
}

function usesPayments(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.paymentsVite?.usesPayments(project) ?? false
}

function usesSearch(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.searchVite?.usesSearch(project) ?? false
}

function usesSync(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.syncVite?.usesSync(project) ?? false
}

function usesQuotas(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.quotasVite?.findQuotasFile(project.projectRoot, project.serverDirs) !== undefined
}

function usesAuthDatabase(auth: unknown, project: DiscoveryProject) {
  return auth !== false && (ownerModules.authVite?.usesAuthDatabase(project) ?? false)
}

function usesGitHubSources(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.contentVite?.usesGitHubSources(project, parseAst) ?? false
}

interface EnvDiscoveryCache {
  configRoot: string | undefined
  projectRootOverride: string | undefined
  serverDirs: readonly string[] | undefined
  project: DiscoveryProject
  cmsStore?: { value: "blob-database" | "github" | undefined }
  githubSources?: boolean
}

const envDiscovery = new WeakMap<ConfigEnv, EnvDiscoveryCache>()

function discoveryFor(config: CmsStoreConfig, env: ConfigEnv): EnvDiscoveryCache {
  const cached = envDiscovery.get(env)
  if (
    cached
    && cached.configRoot === config.root
    && cached.projectRootOverride === config[VITEHUB_PROJECT_ROOT]
    && cached.serverDirs === config[VITEHUB_SERVER_DIRS]
  ) return cached
  const entry: EnvDiscoveryCache = {
    configRoot: config.root,
    projectRootOverride: config[VITEHUB_PROJECT_ROOT],
    serverDirs: config[VITEHUB_SERVER_DIRS],
    project: projectOf(config),
  }
  envDiscovery.set(env, entry)
  return entry
}

function projectForEnv(config: CmsStoreConfig, env?: ConfigEnv): DiscoveryProject {
  return env ? discoveryFor(config, env).project : projectOf(config)
}

function usesGitHubSourcesFor(config: CmsStoreConfig, env: ConfigEnv): boolean {
  const entry = discoveryFor(config, env)
  return entry.githubSources ??= usesGitHubSources(entry.project)
}

function projectOf(config: CmsStoreConfig): DiscoveryProject {
  const viteRoot = resolve(config.root ?? process.cwd())
  const projectRoot = config[VITEHUB_PROJECT_ROOT]
    ? resolve(config[VITEHUB_PROJECT_ROOT])
    : resolveViteHubProjectRoot(viteRoot)
  return { projectRoot, serverDirs: config[VITEHUB_SERVER_DIRS], viteRoot, layerAliases: config[VITEHUB_NUXT_AUTH_DISCOVERY]?.layerAliases }
}

const resolvedFeatureOptions = new WeakSet<object>()

function withCmsStoreFeatures<T extends CmsStoreFeatureOptions>(options: T, store: "blob-database" | "github"): T {
  return { ...options, blob: options.blob ?? (store === "blob-database" ? true : undefined), database: options.database ?? true, workspace: options.workspace ?? true }
}

function hasUnsetCmsStoreFeature(options: CmsStoreFeatureOptions): boolean {
  return options.blob === undefined || options.database === undefined || options.workspace === undefined
}

/**
 * Turn on the features of the default Content store for a known project root, as the Nuxt module does before it installs features.
 * It also turns on `kv` when it is unset and `server/content.ts` imports `github()`. Pass the final options to `markCmsStoreFeaturesResolved()` so `vitehub()` builds one plugin list.
 */
export function resolveCmsStoreFeatures<T extends CmsStoreFeatureOptions>(options: T, project: DiscoveryProject): T {
  const resolved = resolveStorageFeatures(options, project)
  return resolved.kv === undefined && ownerModules.kvVite && usesGitHubSources(project) ? { ...resolved, kv: true } : resolved
}

function resolveStorageFeatures<T extends CmsStoreFeatureOptions>(options: T, project: Parameters<typeof resolveCmsStoreFeatures>[1]): T {
  const store = hasUnsetCmsStoreFeature(options) ? cmsStore(project) : undefined
  if (store) return withCmsStoreFeatures(options, store)
  if (options.database !== undefined) return options
  return (options.comments !== false && (options.comments || usesComments(project))) || usesFlags(project) || usesForms(project) || usesPayments(project) || usesQuotas(project) || usesSearch(project) || usesSync(project) || usesAuthDatabase(options.auth, project) ? { ...options, database: true } : options
}

/**
 * Marks options whose default Content store features and Definition features are resolved, so `vitehub()` does not resolve them
 * again.
 */
export function markCmsStoreFeaturesResolved<T extends CmsStoreFeatureOptions>(options: T): T {
  resolvedFeatureOptions.add(options)
  return options
}

/** Whether a framework integration resolved the features of these options with `markCmsStoreFeaturesResolved()`. */
export function featureOptionsResolved(options: object): boolean {
  return resolvedFeatureOptions.has(options)
}

function selectedCmsStoreStore(config: CmsStoreConfig, env: ConfigEnv): "blob-database" | "github" | undefined {
  const entry = discoveryFor(config, env)
  entry.cmsStore ??= { value: cmsStore(entry.project) }
  return entry.cmsStore.value
}

function flattenPluginOptions(option: unknown, plugins: unknown[]): unknown[] {
  if (Array.isArray(option)) for (const item of option) flattenPluginOptions(item, plugins)
  else if (option) plugins.push(option)
  return plugins
}

function isPluginObject(option: unknown): option is Plugin {
  return Object(option) === option && typeof option !== "function" && typeof Reflect.get(Object(option), "then") !== "function"
}

function pluginKey(plugin: Plugin, seen: Map<string, number>): string {
  const index = seen.get(plugin.name) ?? 0
  seen.set(plugin.name, index + 1)
  return `${plugin.name}\u0000${index}`
}

type SelectVariant = (config: CmsStoreConfig, env: ConfigEnv) => boolean

const integratedDatabasePlugin = Symbol("vite-hub/integrated-database-plugin")
const databasePluginName = "@vite-hub/database/vite"

function withApply(apply: Plugin["apply"], when: SelectVariant): NonNullable<Plugin["apply"]> {
  return (config, env) => when(config, env) && (apply === undefined || (apply instanceof Function ? apply(config, env) : apply === env.command))
}

/** Makes every plugin in `option` apply only when `when` is true for the config. */
export function applyWhen(option: unknown, when: SelectVariant): unknown {
  if (Array.isArray(option)) return option.map(item => applyWhen(item, when))
  if (!option) return option
  if (!isPluginObject(option)) {
    return Promise.resolve(option).then(resolved => applyWhen(resolved, when))
  }
  option.apply = withApply(option.apply, when)
  return option
}

function selectsDatabaseOwner(config: CmsStoreConfig, options: CmsStoreFeatureOptions, env: ConfigEnv): boolean {
  const project = projectForEnv(config, env)
  return (options.comments !== false && usesComments(project)) || usesFlags(project) || usesForms(project) || usesPayments(project) || usesQuotas(project) || usesSearch(project) || usesSync(project) || usesAuthDatabase(options.auth, project)
}

function selectsDatabaseDefinition(config: CmsStoreConfig): boolean {
  const root = resolve(config.root ?? process.cwd())
  const directory = (config[VITEHUB_SERVER_DIRS] ?? [resolve(root, "server")])
    .map(server => resolve(server, "databases"))
    .find(hasServerDatabaseDefinitions)
  if (directory === undefined) return false
  checkDefinitionPackages(new Map([["database", relative(root, directory)]]))
  return true
}

export function withAuthDefinitionPlugins<T extends CmsStoreFeatureOptions>(options: T, create: (options: T) => PluginOption[]): PluginOption[] {
  let withAuth: unknown[]
  try {
    withAuth = flattenPluginOptions(create({ ...options, auth: true }), [])
  }
  catch (error) {
    withAuth = [{ name: "vite-hub/auth-definition", apply: () => { throw error } }]
  }
  const discovery = new WeakMap<ConfigEnv, boolean>()
  return integratedPlugins(composeVariants(flattenPluginOptions(create(options), []), withAuth, (config, env) => {
    const selected = discovery.get(env)
    if (selected !== undefined) return selected
    const project = projectForEnv(config, env)
    const file = findAuthActivationFile(project)
    if (file) checkDefinitionPackages(new Map([["auth", relative(project.projectRoot, file)]]))
    discovery.set(env, Boolean(file))
    return Boolean(file)
  }))
}

function switchPlugin(plain: Plugin, cms: Plugin, selection: { cms: boolean }, selectsCms: SelectVariant): Plugin {
  const pick = () => selection.cms ? cms : plain
  // SAFETY: Every own key of both instances is defined below as an accessor, and `apply` right after the loop.
  const plugin = {} as Plugin
  for (const key of new Set([...Reflect.ownKeys(plain), ...Reflect.ownKeys(cms)])) {
    if (key === "apply") continue
    Object.defineProperty(plugin, key, {
      configurable: true,
      enumerable: true,
      get: () => Reflect.get(pick(), key),
      set: value => { Reflect.set(pick(), key, value) },
    })
  }
  plugin.apply = (config, env) => {
    selection.cms = selectsCms(config, env)
    const apply = pick().apply
    return apply === undefined || (apply instanceof Function ? apply(config, env) : apply === env.command)
  }
  return plugin
}

function composeVariants(plain: unknown[], alt: unknown[], selects: SelectVariant): unknown[] {
  const selection = { cms: false }
  const plainByKey = new Map<string, Plugin>()
  const plainSeen = new Map<string, number>()
  for (const option of plain) if (isPluginObject(option)) plainByKey.set(pluginKey(option, plainSeen), option)
  const pairs = new Map<Plugin, Plugin>()
  const altSeen = new Map<string, number>()
  for (const option of alt) {
    if (!isPluginObject(option)) continue
    const match = plainByKey.get(pluginKey(option, altSeen))
    if (match) pairs.set(match, option)
  }
  const paired = new Set(pairs.values())

  const merged: unknown[] = []
  let altIndex = 0
  const flushAlt = (until?: Plugin) => {
    while (altIndex < alt.length && alt[altIndex] !== until) {
      const option = alt[altIndex++]
      if (!isPluginObject(option) || !paired.has(option)) merged.push(applyWhen(option, selects))
    }
    if (until) altIndex++
  }
  for (const option of plain) {
    const other = isPluginObject(option) ? pairs.get(option) : undefined
    if (!other || !isPluginObject(option)) {
      merged.push(applyWhen(option, (config, env) => !selects(config, env)))
      continue
    }
    flushAlt(other)
    merged.push(option === other ? option : switchPlugin(option, other, selection, selects))
  }
  flushAlt()
  return merged
}

/**
 * Builds the plugin list for `options`. When `database`, `blob`, or `workspace` is unset, the default store of
 * `server/content.ts` (`defineContent()` with `collections` and no `workspace`) turns it on. When `database` is unset, Database Definitions, `authDatabase()`, Comments, Forms, Payments, Quotas, or Sync turn it on.
 * When `kv` is unset, a `github()` Source in `server/content.ts` turns it on. The project root is known
 * only once Vite filters plugins, so each build of the list is merged into one that Vite filters, as `composeVariants()`
 * does. An explicit `false` is never overridden.
 */
export function withCmsStorePlugins<T extends CmsStoreFeatureOptions>(options: T, createPlain: (options: T) => PluginOption[]): PluginOption[] {
  if (resolvedFeatureOptions.has(options)) return createPlain(options)
  return [...integratedPlugins(flattenPluginOptions(composeCmsStorePlugins(options, createPlain), [])), databaseOwnerGuard()]
}

function databaseOwnerGuard(): Plugin {
  return {
    name: "vite-hub/database-owner",
    enforce: "pre",
    config: {
      order: "pre",
      async handler(config, env) {
        const plugins = await resolvePluginOptions(config.plugins)
        const directOwner = plugins.some(plugin =>
          isPluginObject(plugin) && plugin.name === databasePluginName && !Reflect.has(plugin, integratedDatabasePlugin)
          && (typeof plugin.apply === "function" ? plugin.apply({ ...config, mode: env.mode }, env) : !plugin.apply || plugin.apply === env.command),
        )
        if (directOwner) throw viteHubErrorDiagnostics.VITE_HUB_DATABASE_PLUGIN_CONFLICT()
      },
    },
  }
}

function composeCmsStorePlugins<T extends CmsStoreFeatureOptions>(options: T, createPlain: (options: T) => PluginOption[]): unknown[] {
  const create = (variant: T) => withContentKVPlugins(variant, createPlain)
  const cmsUnset = hasUnsetCmsStoreFeature(options)
  const databaseUnset = options.database === undefined
  if (!cmsUnset && !databaseUnset) return flattenPluginOptions(create(options), [])
  const attempt = (variant: T): unknown[] | { error: unknown } => {
    try {
      return flattenPluginOptions(create(variant), [])
    }
    catch (error) {
      return { error }
    }
  }
  const failing = (error: unknown): unknown[] => [{ name: "vite-hub/cms-store-features", apply: () => { throw error } }]
  const blob = cmsUnset ? attempt(withCmsStoreFeatures(options, "blob-database")) : undefined
  const github = cmsUnset ? attempt(withCmsStoreFeatures(options, "github")) : undefined
  const database = databaseUnset ? attempt({ ...options, database: true }) : undefined
  let merged = flattenPluginOptions(create(options), [])
  if (database) {
    const discovery = new WeakMap<ConfigEnv, boolean>()
    const ownerSelected = new WeakMap<ConfigEnv, boolean>()
    merged = composeVariants(merged, "error" in database ? failing(database.error) : database, (config, env) => {
      if (cmsUnset && selectedCmsStoreStore(config, env)) return false
      let owns = ownerSelected.get(env)
      if (owns === undefined) {
        owns = selectsDatabaseOwner(config, options, env)
        ownerSelected.set(env, owns)
      }
      if (owns) return true
      const selected = discovery.get(env) ?? selectsDatabaseDefinition(config)
      discovery.set(env, selected)
      return selected
    })
  }
  if (blob) merged = composeVariants(merged, "error" in blob ? failing(blob.error) : blob, (config, env) => selectedCmsStoreStore(config, env) === "blob-database")
  if (github) merged = composeVariants(merged, "error" in github ? failing(github.error) : github, (config, env) => selectedCmsStoreStore(config, env) === "github")
  return merged
}

function integratedPlugins(plugins: unknown[]): PluginOption[] {
  for (const plugin of plugins) if (isPluginObject(plugin) && plugin.name === databasePluginName) Reflect.set(plugin, integratedDatabasePlugin, true)
  // SAFETY: The merged list holds the Vite plugin options of every build.
  return plugins as PluginOption[]
}

function withContentKVPlugins<T extends CmsStoreFeatureOptions>(options: T, create: (options: T) => PluginOption[]): PluginOption[] {
  if (options.kv !== undefined || !ownerModules.contentVite || !ownerModules.kvVite) return create(options)
  let withKV: unknown[]
  try {
    withKV = flattenPluginOptions(create({ ...options, kv: true }), [])
  }
  catch {
    return create(options)
  }
  // SAFETY: Both lists hold the Vite plugin options of this build.
  return composeVariants(flattenPluginOptions(create(options), []), withKV, (config, env) => usesGitHubSourcesFor(config, env)) as PluginOption[]
}
