import { relative, resolve } from "node:path"

import { resolveNuxtAuthDiscovery, resolveNuxtServerDirs, resolveViteHubProjectRoot, VITEHUB_NUXT_AUTH_DISCOVERY, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { flattenPluginOptions as resolvePluginOptions } from "@vite-hub/internal/contributions"
import { hasServerDatabaseDefinitions } from "@vite-hub/internal/definition-catalog"
import { parseAst } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { checkDefinitionPackages, findAuthDefinitionFile } from "./definition-features.ts"
import { ownerModules } from "./owner-modules.ts"

import type { ConfigEnv, Plugin, PluginOption, UserConfig } from "vite"

interface CmsPresetFeatureOptions {
  auth?: unknown
  blob?: unknown
  comments?: unknown
  database?: unknown
  kv?: unknown
  workspace?: unknown
}

type CmsPresetConfig = UserConfig & {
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

// An app without the CMS or Comments package cannot select their presets.
function cmsStore(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.cmsVite?.cmsStore(project)
}

function usesComments(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.commentsVite?.usesComments(project) ?? false
}

function usesForms(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.formsVite?.usesForms(project) ?? false
}

function usesSync(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.syncVite?.usesSync(project) ?? false
}

function usesAuthDatabase(auth: unknown, project: DiscoveryProject) {
  return auth !== false && (ownerModules.authVite?.usesAuthDatabase(project) ?? false)
}

/** A `github()` Source in `server/content.ts` keeps its head commit in KV. */
function usesGitHubSources(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return ownerModules.contentVite?.usesGitHubSources(project, parseAst) ?? false
}

function projectOf(config: CmsPresetConfig) {
  const viteRoot = resolve(config.root ?? process.cwd())
  const projectRoot = config[VITEHUB_PROJECT_ROOT]
    ? resolve(config[VITEHUB_PROJECT_ROOT])
    : resolveViteHubProjectRoot(viteRoot)
  return { projectRoot, serverDirs: config[VITEHUB_SERVER_DIRS], viteRoot, layerAliases: config[VITEHUB_NUXT_AUTH_DISCOVERY]?.layerAliases }
}

/** Options whose features a framework integration already resolved, for example Nuxt with a known root. */
const resolvedFeatureOptions = new WeakSet<object>()

/** The features that the `cms` preset needs. `vitehub()` turns on the ones left unset. */
function withCmsPresetFeatures<T extends CmsPresetFeatureOptions>(options: T, store: "blob-database" | "github"): T {
  return { ...options, blob: options.blob ?? (store === "blob-database" ? true : undefined), database: options.database ?? true, workspace: options.workspace ?? true }
}

/** Whether `vitehub()` can leave a `cms` preset feature unset for these options. */
function hasUnsetCmsPresetFeature(options: CmsPresetFeatureOptions): boolean {
  return options.blob === undefined || options.database === undefined || options.workspace === undefined
}

/**
 * Turn on the `cms` preset features for a known project root, as the Nuxt module does before it installs features.
 * It also turns on `kv` when it is unset and `server/content.ts` imports `github()`. Pass the final options to `markCmsPresetFeaturesResolved()` so `vitehub()` builds one plugin list.
 */
export function resolveCmsPresetFeatures<T extends CmsPresetFeatureOptions>(options: T, project: DiscoveryProject): T {
  const resolved = resolveStorageFeatures(options, project)
  // Without `@vite-hub/kv`, the app keeps no KV, and Content logs `CONTENT_R0021`.
  return resolved.kv === undefined && ownerModules.kvVite && usesGitHubSources(project) ? { ...resolved, kv: true } : resolved
}

function resolveStorageFeatures<T extends CmsPresetFeatureOptions>(options: T, project: Parameters<typeof resolveCmsPresetFeatures>[1]): T {
  const store = hasUnsetCmsPresetFeature(options) ? cmsStore(project) : undefined
  if (store) return withCmsPresetFeatures(options, store)
  // Comments, Forms, Sync, and `authDatabase()` need the Database only.
  if (options.database !== undefined) return options
  return (options.comments !== false && (options.comments || usesComments(project))) || usesForms(project) || usesSync(project) || usesAuthDatabase(options.auth, project) ? { ...options, database: true } : options
}

/**
 * Marks options whose `cms` preset features and Definition features are resolved, so `vitehub()` does not resolve them
 * again.
 */
export function markCmsPresetFeaturesResolved<T extends CmsPresetFeatureOptions>(options: T): T {
  resolvedFeatureOptions.add(options)
  return options
}

/** Whether a framework integration resolved the features of these options with `markCmsPresetFeaturesResolved()`. */
export function featureOptionsResolved(options: object): boolean {
  return resolvedFeatureOptions.has(options)
}

function selectedCmsPresetStore(config: CmsPresetConfig): "blob-database" | "github" | undefined {
  return cmsStore(projectOf(config))
}

function flattenPluginOptions(option: unknown, plugins: unknown[]): unknown[] {
  if (Array.isArray(option)) for (const item of option) flattenPluginOptions(item, plugins)
  else if (option) plugins.push(option)
  return plugins
}

function isPluginObject(option: unknown): option is Plugin {
  return Object(option) === option && !(option instanceof Function) && !(Reflect.get(Object(option), "then") instanceof Function)
}

function pluginKey(plugin: Plugin, seen: Map<string, number>): string {
  const index = seen.get(plugin.name) ?? 0
  seen.set(plugin.name, index + 1)
  return `${plugin.name}\u0000${index}`
}

type SelectVariant = (config: CmsPresetConfig, env: ConfigEnv) => boolean

const integratedDatabasePlugins = new WeakSet<Plugin>()
const databasePluginName = "@vite-hub/database/vite"

function withApply(apply: Plugin["apply"], when: SelectVariant): NonNullable<Plugin["apply"]> {
  return (config, env) => when(config, env) && (apply === undefined || (apply instanceof Function ? apply(config, env) : apply === env.command))
}

/** Gives a plugin option an `apply` that also requires `when(config)`, so Vite drops it otherwise. */
function applyWhen(option: unknown, when: SelectVariant): unknown {
  if (!isPluginObject(option)) {
    return Promise.resolve(option).then(resolved => Array.isArray(resolved) ? resolved.map(item => applyWhen(item, when)) : applyWhen(resolved, when))
  }
  option.apply = withApply(option.apply, when)
  return option
}

function selectsDatabaseOwner(config: CmsPresetConfig, options: CmsPresetFeatureOptions): boolean {
  const project = projectOf(config)
  // `comments: false` keeps `server/comments.ts` from turning the Database on, as `resolveCmsPresetFeatures()` does.
  return (options.comments !== false && usesComments(project)) || usesForms(project) || usesSync(project) || usesAuthDatabase(options.auth, project)
}

function selectsDatabaseDefinition(config: CmsPresetConfig): boolean {
  const root = resolve(config.root ?? process.cwd())
  const directory = (config[VITEHUB_SERVER_DIRS] ?? [resolve(root, "server")])
    .map(server => resolve(server, "databases"))
    .find(hasServerDatabaseDefinitions)
  if (directory === undefined) return false
  checkDefinitionPackages(new Map([["database", relative(root, directory)]]))
  return true
}

export function withAuthDefinitionPlugins<T extends CmsPresetFeatureOptions>(options: T, create: (options: T) => PluginOption[]): PluginOption[] {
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
    const project = projectOf(config)
    const file = findAuthDefinitionFile(project)
    if (file) checkDefinitionPackages(new Map([["auth", relative(project.projectRoot, file)]]))
    discovery.set(env, Boolean(file))
    return Boolean(file)
  }))
}

/**
 * One plugin that is the plain or the `cms` preset instance of the same plugin. Vite decides through `apply`, and
 * every other property reads from the chosen instance. Before Vite decides, it reads from the plain instance.
 */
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

/**
 * Merges two builds of the plugin list into one that Vite filters by `selects(config)`. `alt` is the build with more
 * features on. Each plugin that both builds share becomes one plugin that reads from the matching instance, and plugins
 * of only one build get an `apply` that keeps them for that case.
 */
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

  // Keep the order of both lists: each shared plugin is preceded by the plugins of either case that came before it.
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
 * Builds the plugin list for `options`. When `database`, `blob`, or `workspace` is unset, the `cms` preset in
 * `server/content.ts` turns it on. When `database` is unset, Database Definitions, `authDatabase()`, Comments, Forms, or Sync turn it on.
 * When `kv` is unset, a `github()` Source in `server/content.ts` turns it on. The project root is known
 * only once Vite filters plugins, so each build of the list is merged into one that Vite filters, as `composeVariants()`
 * does. An explicit `false` is never overridden.
 */
export function withCmsPresetPlugins<T extends CmsPresetFeatureOptions>(options: T, createPlain: (options: T) => PluginOption[]): PluginOption[] {
  if (resolvedFeatureOptions.has(options)) return createPlain(options)
  return [...integratedPlugins(flattenPluginOptions(composeCmsPresetPlugins(options, createPlain), [])), databaseOwnerGuard()]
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
          isPluginObject(plugin) && plugin.name === databasePluginName && !integratedDatabasePlugins.has(plugin)
          && (typeof plugin.apply === "function" ? plugin.apply({ ...config, mode: env.mode }, env) : !plugin.apply || plugin.apply === env.command),
        )
        if (directOwner) throw viteHubErrorDiagnostics.VITE_HUB_DATABASE_PLUGIN_CONFLICT()
      },
    },
  }
}

function composeCmsPresetPlugins<T extends CmsPresetFeatureOptions>(options: T, createPlain: (options: T) => PluginOption[]): unknown[] {
  const create = (variant: T) => withContentKVPlugins(variant, createPlain)
  const cmsUnset = hasUnsetCmsPresetFeature(options)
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
  // An invalid combination with a variant's features fails only in apps that select it.
  const failing = (error: unknown): unknown[] => [{ name: "vite-hub/cms-preset-features", apply: () => { throw error } }]
  const blob = cmsUnset ? attempt(withCmsPresetFeatures(options, "blob-database")) : undefined
  const github = cmsUnset ? attempt(withCmsPresetFeatures(options, "github")) : undefined
  const database = databaseUnset ? attempt({ ...options, database: true }) : undefined
  // Built last, so it reports invalid options as before and is the latest instance of each integration.
  let merged = flattenPluginOptions(create(options), [])
  if (database) {
    const discovery = new WeakMap<ConfigEnv, boolean>()
    merged = composeVariants(merged, "error" in database ? failing(database.error) : database, (config, env) => {
      if (cmsUnset && selectedCmsPresetStore(config)) return false
      if (selectsDatabaseOwner(config, options)) return true
      const selected = discovery.get(env) ?? selectsDatabaseDefinition(config)
      discovery.set(env, selected)
      return selected
    })
  }
  if (blob) merged = composeVariants(merged, "error" in blob ? failing(blob.error) : blob, config => selectedCmsPresetStore(config) === "blob-database")
  if (github) merged = composeVariants(merged, "error" in github ? failing(github.error) : github, config => selectedCmsPresetStore(config) === "github")
  return merged
}

function integratedPlugins(plugins: unknown[]): PluginOption[] {
  for (const plugin of plugins) if (isPluginObject(plugin) && plugin.name === databasePluginName) integratedDatabasePlugins.add(plugin)
  // SAFETY: The merged list holds the Vite plugin options of every build.
  return plugins as PluginOption[]
}

/**
 * Builds the plugin list for `options`, with KV on when `kv` is unset and `server/content.ts` imports `github()`. A
 * `github()` Source keeps its head commit in KV. When the list with KV fails to build, such as without `@vite-hub/kv`,
 * the app keeps no KV, and Content logs `CONTENT_R0021` and reads the branch.
 */
function withContentKVPlugins<T extends CmsPresetFeatureOptions>(options: T, create: (options: T) => PluginOption[]): PluginOption[] {
  if (options.kv !== undefined || !ownerModules.contentVite || !ownerModules.kvVite) return create(options)
  let withKV: unknown[]
  try {
    withKV = flattenPluginOptions(create({ ...options, kv: true }), [])
  }
  catch {
    return create(options)
  }
  // SAFETY: Both lists hold the Vite plugin options of this build.
  return composeVariants(flattenPluginOptions(create(options), []), withKV, config => usesGitHubSources(projectOf(config))) as PluginOption[]
}
