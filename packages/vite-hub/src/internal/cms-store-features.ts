/*
 * Resolves CMS store, Database, Auth definition, and Content GitHub KV features once the Vite project root is known.
 *
 * - Builds the base plugin list once synchronously so option validation and plugin inspection stay eager and unwrapped.
 * - When discovery activates additional features for the resolved project root, three enforce-ordered bridges
 *   (`pre`, normal, `post`) disable the base plugins, construct the resolved plugin list once, replay `config`,
 *   `configEnvironment`, and `configResolved`, and splice the unwrapped plugins into `config.plugins`.
 * - The Database guard returns a config patch before the bridges so Vite merges into a fresh config for each environment.
 * - Explicit `false` options are never overridden. Options marked with `markCmsStoreFeaturesResolved()` bypass bridges.
 */
import { existsSync } from "node:fs"
import { relative, resolve } from "node:path"

import { findDefinitionActivations } from "@vite-hub/internal/build/suffix-definitions"
import { resolveNuxtAuthDiscovery, resolveNuxtServerDirs, resolveViteHubProjectRoot, VITEHUB_NUXT_AUTH_DISCOVERY, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { flattenPluginOptions as resolvePluginOptions } from "@vite-hub/internal/contributions"
import { hasServerDatabaseDefinitions } from "@vite-hub/internal/definition-catalog"
import { featureDiscovery } from "@vite-hub/internal/features"
import { mergeConfig, parseAst } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { withPrintedDiagnostics } from "../hook-errors.ts"
import { isNitroOrderPlugin } from "../nitro-order.ts"
import { checkDefinitionPackages, findAuthActivationFile, resolveDefinitionFeatures } from "./definition-features.ts"
import { hasOwnerModule, ownerModules } from "./owner-modules.ts"

import type { ViteHubOptions } from "../plugins.ts"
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

interface DeferredDiscoveryOptions {
  auth?: boolean
  onPlugins?: (plugins: Plugin[]) => void
}

interface DeferredDiscoveryResult<T extends CmsStoreFeatureOptions> {
  changed: boolean
  missingChecks: Map<"auth" | "database", string>
  resolved: T
}

const orders = ["pre", undefined, "post"] as const
type Order = typeof orders[number]

const bridgeName = "vite-hub/cms-store-features"

export function resolveNuxtCmsDiscoveryProject(options: Parameters<typeof resolveNuxtAuthDiscovery>[0], viteRoot?: string): DiscoveryProject {
  return {
    projectRoot: resolveViteHubProjectRoot(options.rootDir || process.cwd()),
    viteRoot,
    serverDirs: resolveNuxtServerDirs(options),
    layerAliases: resolveNuxtAuthDiscovery(options).layerAliases,
  }
}

const contentExtensions = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]

function hasContentFile(project: { projectRoot: string, serverDirs?: readonly string[] }): boolean {
  const root = resolve(project.projectRoot)
  const serverDirs = project.serverDirs?.map(directory => resolve(root, directory)) ?? [resolve(root, "server")]
  for (const directory of serverDirs) {
    for (const extension of contentExtensions) {
      if (existsSync(resolve(directory, `content${extension}`))) return true
    }
  }
  return false
}

function hasFeatureDefinition(
  id: "comments" | "flags" | "forms" | "payments" | "quotas" | "search" | "sync",
  project: { projectRoot: string, serverDirs?: readonly string[] },
): boolean {
  return findDefinitionActivations(featureDiscovery(id), project.projectRoot, project.serverDirs ?? ["server"]).length > 0
}

function cmsStore(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("cmsVite") && hasContentFile(project) ? ownerModules.cmsVite?.cmsStore(project) : undefined
}

function usesComments(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("commentsVite") && hasFeatureDefinition("comments", project) && (ownerModules.commentsVite?.usesComments(project) ?? false)
}

function usesFlags(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("flagsVite") && hasFeatureDefinition("flags", project) && (ownerModules.flagsVite?.usesFlags(project) ?? false)
}

function usesForms(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("formsVite") && hasFeatureDefinition("forms", project) && (ownerModules.formsVite?.usesForms(project) ?? false)
}

function usesPayments(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("paymentsVite") && hasFeatureDefinition("payments", project) && (ownerModules.paymentsVite?.usesPayments(project) ?? false)
}

function usesSearch(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("searchVite") && hasFeatureDefinition("search", project) && (ownerModules.searchVite?.usesSearch(project) ?? false)
}

function usesSync(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("syncVite") && hasFeatureDefinition("sync", project) && (ownerModules.syncVite?.usesSync(project) ?? false)
}

function usesQuotas(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("quotasVite") && hasFeatureDefinition("quotas", project) && ownerModules.quotasVite?.findQuotasFile(project.projectRoot, project.serverDirs) !== undefined
}

function usesAuthDatabase(auth: unknown, project: DiscoveryProject) {
  return auth !== false && hasOwnerModule("authVite") && findAuthActivationFile(project) !== undefined && (ownerModules.authVite?.usesAuthDatabase(project) ?? false)
}

function usesGitHubSources(project: { projectRoot: string, serverDirs?: readonly string[] }) {
  return hasOwnerModule("contentVite") && hasContentFile(project) && (ownerModules.contentVite?.usesGitHubSources(project, parseAst) ?? false)
}

interface EnvDiscoveryCache {
  authDiscovery: ReturnType<typeof resolveNuxtAuthDiscovery> | undefined
  configRoot: string | undefined
  projectRootOverride: string | undefined
  serverDirs: readonly string[] | undefined
  project: DiscoveryProject
  authFile?: { value: string | undefined }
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
    && cached.authDiscovery === config[VITEHUB_NUXT_AUTH_DISCOVERY]
  ) return cached
  const entry: EnvDiscoveryCache = {
    authDiscovery: config[VITEHUB_NUXT_AUTH_DISCOVERY],
    configRoot: config.root,
    projectRootOverride: config[VITEHUB_PROJECT_ROOT],
    serverDirs: config[VITEHUB_SERVER_DIRS],
    project: projectOf(config),
  }
  envDiscovery.set(env, entry)
  return entry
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
  return resolved.kv === undefined && hasOwnerModule("kvVite") && usesGitHubSources(project) ? { ...resolved, kv: true } : resolved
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

function flattenPluginOptions(option: unknown, plugins: unknown[]): unknown[] {
  if (Array.isArray(option)) for (const item of option) flattenPluginOptions(item, plugins)
  else if (option) plugins.push(option)
  return plugins
}

async function flattenAsyncPlugins(options: PluginOption[]): Promise<Plugin[]> {
  return (await Promise.all(options.map(async (option) => {
    const resolved = await option
    return Array.isArray(resolved) ? flattenAsyncPlugins(resolved) : resolved ? [resolved] : []
  }))).flat()
}

function isPluginObject(option: unknown): option is Plugin {
  return Object(option) === option && typeof option !== "function" && typeof Reflect.get(Object(option), "then") !== "function"
}

type SelectVariant = (config: CmsStoreConfig, env: ConfigEnv) => boolean

const integratedDatabasePlugin = Symbol("vite-hub/integrated-database-plugin")
const databasePluginName = "@vite-hub/database/vite"

function applies(plugin: Plugin, config: UserConfig, env: ConfigEnv): boolean {
  const apply = plugin.apply
  return typeof apply === "function" ? apply({ ...config, mode: env.mode }, env) : apply === undefined || apply === env.command
}

function hookOrder(hook: Plugin["config"] | Plugin["configEnvironment"] | Plugin["configResolved"]): Order {
  return typeof hook === "object" ? hook.order ?? undefined : undefined
}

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

function selectsDatabaseOwner(project: DiscoveryProject, options: CmsStoreFeatureOptions): boolean {
  return (options.comments !== false && usesComments(project)) || usesFlags(project) || usesForms(project) || usesPayments(project) || usesQuotas(project) || usesSearch(project) || usesSync(project) || usesAuthDatabase(options.auth, project)
}

function findDatabaseDefinitionDirectory(config: CmsStoreConfig): string | undefined {
  const root = resolve(config.root ?? process.cwd())
  return (config[VITEHUB_SERVER_DIRS] ?? [resolve(root, "server")])
    .map(server => resolve(server, "databases"))
    .find(hasServerDatabaseDefinitions)
}

function discoverDeferredFeatures<T extends CmsStoreFeatureOptions>(
  options: T,
  config: CmsStoreConfig,
  env: ConfigEnv,
  discoverAuth: boolean,
): DeferredDiscoveryResult<T> {
  const entry = discoveryFor(config, env)
  const project = entry.project
  let resolved = options
  let changed = false
  const missingChecks = new Map<"auth" | "database", string>()

  if (discoverAuth && resolved.auth === undefined) {
    entry.authFile ??= { value: findAuthActivationFile(project) }
    if (entry.authFile.value) {
      missingChecks.set("auth", relative(project.projectRoot, entry.authFile.value))
      resolved = { ...resolved, auth: true }
      changed = true
    }
  }

  const cmsUnset = hasUnsetCmsStoreFeature(resolved)
  const store = cmsUnset ? (entry.cmsStore ??= { value: cmsStore(project) }).value : undefined
  if (store) {
    const next = withCmsStoreFeatures(resolved, store)
    if (next.blob !== resolved.blob || next.database !== resolved.database || next.workspace !== resolved.workspace) {
      resolved = next
      changed = true
    }
  }
  else if (resolved.database === undefined) {
    if (selectsDatabaseOwner(project, resolved)) {
      resolved = { ...resolved, database: true }
      changed = true
    }
    else {
      const directory = findDatabaseDefinitionDirectory(config)
      if (directory !== undefined) {
        missingChecks.set("database", relative(resolve(config.root ?? process.cwd()), directory))
        resolved = { ...resolved, database: true }
        changed = true
      }
    }
  }

  if (resolved.kv === undefined && hasOwnerModule("contentVite") && hasOwnerModule("kvVite")) {
    entry.githubSources ??= usesGitHubSources(project)
    if (entry.githubSources) {
      resolved = { ...resolved, kv: true }
      changed = true
    }
  }

  return { changed, missingChecks, resolved }
}

/** Resolve features before a host reads plugin contributions without running Vite config hooks. */
export function resolveProjectFeatures(options: ViteHubOptions, config: CmsStoreConfig, env: ConfigEnv) {
  const definitions = resolveDefinitionFeatures(options, discoveryFor(config, env).project)
  const { missingChecks, resolved } = discoverDeferredFeatures(definitions, config, env, false)
  if (missingChecks.size) checkDefinitionPackages(missingChecks)
  return markCmsStoreFeaturesResolved({ ...resolved })
}

function guardBase(option: PluginOption, select: SelectVariant, disabled: Set<Plugin>, token: symbol): PluginOption {
  if (!option) return option
  if (Array.isArray(option)) return option.map(item => guardBase(item, select, disabled, token))
  if (!isPluginObject(option)) return Promise.resolve(option).then(resolved => guardBase(resolved, select, disabled, token))
  if (isNitroOrderPlugin(option)) return option
  disabled.add(option)
  Reflect.set(option, token, true)
  const apply = option.apply
  option.apply = (config, env) => !select(config, env)
    && (typeof apply === "function" ? apply(config, env) : apply === undefined || apply === env.command)
  return option
}

function stripDisabled(option: PluginOption, disabled: ReadonlySet<Plugin>, token: symbol): PluginOption {
  if (Array.isArray(option)) return option.map(item => stripDisabled(item, disabled, token))
  if (!option || !isPluginObject(option)) return option
  return disabled.has(option) || Reflect.has(option, token) ? false : option
}

function markIntegratedDatabase(plugins: readonly unknown[]): void {
  for (const plugin of plugins) if (isPluginObject(plugin) && plugin.name === databasePluginName) Reflect.set(plugin, integratedDatabasePlugin, true)
}

function integratedPlugins(plugins: unknown[]): PluginOption[] {
  markIntegratedDatabase(plugins)
  // SAFETY: The flattened list holds the Vite plugin options of this build.
  return plugins as PluginOption[]
}

/** Make Vite merge into a fresh config before a loader appends plugins to the inline build input. */
export function isolatePluginConfig(name: string, apply: SelectVariant): Plugin {
  return {
    name: `${name}/isolate`,
    enforce: "pre",
    apply,
    config: { order: "pre", handler: () => ({}) },
  }
}

function databaseOwnerGuard(select?: SelectVariant): Plugin {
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
        if (select?.(config, env)) return {}
      },
    },
  }
}

/**
 * Builds the plugin list for `options`. When `auth`, `database`, `blob`, `workspace`, or `kv` is unset, a single
 * discovery pass checks the Vite project root for Auth definitions, the default Content store, Database owners and
 * definitions, and `github()` Content sources. When discovery turns on extra features, three enforce-ordered bridges
 * build the resolved plugin list once and splice the unwrapped plugins into `config.plugins`. An explicit `false` is
 * never overridden.
 */
export function withCmsStorePlugins<T extends CmsStoreFeatureOptions>(
  options: T,
  createPlain: (options: T) => PluginOption[],
  discovery?: DeferredDiscoveryOptions,
): PluginOption[] {
  if (resolvedFeatureOptions.has(options)) return createPlain(options)
  const discoverAuth = Boolean(discovery?.auth && options.auth === undefined)
  const needsDiscovery = discoverAuth
    || hasUnsetCmsStoreFeature(options)
    || options.database === undefined
    || (options.kv === undefined && hasOwnerModule("contentVite") && hasOwnerModule("kvVite"))

  const basePlugins = integratedPlugins(flattenPluginOptions(createPlain(options), []))
  if (!needsDiscovery) return [...basePlugins, databaseOwnerGuard()]

  interface SelectionCache {
    authDiscovery: ReturnType<typeof resolveNuxtAuthDiscovery> | undefined
    configRoot: string | undefined
    projectRootOverride: string | undefined
    serverDirs: readonly string[] | undefined
    result: DeferredDiscoveryResult<T>
  }
  const selections = new WeakMap<ConfigEnv, SelectionCache>()
  const resolveSelection = (config: CmsStoreConfig, env: ConfigEnv): DeferredDiscoveryResult<T> => {
    const cached = selections.get(env)
    if (
      cached
      && cached.configRoot === config.root
      && cached.projectRootOverride === config[VITEHUB_PROJECT_ROOT]
      && cached.serverDirs === config[VITEHUB_SERVER_DIRS]
      && cached.authDiscovery === config[VITEHUB_NUXT_AUTH_DISCOVERY]
    ) return cached.result
    const result = discoverDeferredFeatures(options, config, env, discoverAuth)
    selections.set(env, {
      authDiscovery: config[VITEHUB_NUXT_AUTH_DISCOVERY],
      configRoot: config.root,
      projectRootOverride: config[VITEHUB_PROJECT_ROOT],
      serverDirs: config[VITEHUB_SERVER_DIRS],
      result,
    })
    return result
  }

  const select: SelectVariant = (config, env) => resolveSelection(config, env).changed
  const disabledBase = new Set<Plugin>()
  const baseToken = Symbol("vite-hub/cms-store-base")
  const bridgeSlot = Symbol("vite-hub/cms-store-bridge")
  const guardedBase = basePlugins.map(option => guardBase(option, select, disabledBase, baseToken))

  const resolvedKey = (resolved: T) => [
    resolved.auth === options.auth ? "0" : "1",
    resolved.blob === options.blob ? "0" : "1",
    resolved.database === options.database ? "0" : "1",
    resolved.workspace === options.workspace ? "0" : "1",
    resolved.kv === options.kv ? "0" : "1",
  ].join("")
  const createdCache = new Map<string, Plugin[]>()

  let plugins: Plugin[] = []
  const bridges = orders.map((order): Plugin => {
    const bridge: Plugin = {
      name: `${bridgeName}/${order ?? "normal"}`,
      enforce: order,
      apply: select,
      config: {
        order,
        async handler(config, env) {
          if (order === "pre") {
            const selection = resolveSelection(config, env)
            if (selection.missingChecks.size) checkDefinitionPackages(selection.missingChecks)
            const key = resolvedKey(selection.resolved)
            let created = createdCache.get(key)
            if (!created) {
              created = await flattenAsyncPlugins(createPlain(selection.resolved))
              markIntegratedDatabase(created)
              discovery?.onPlugins?.(created)
              createdCache.set(key, created)
            }
            plugins = created.filter(plugin => !isNitroOrderPlugin(plugin) && applies(plugin, config, env))
            plugins = orders.flatMap(enforce => plugins.filter(plugin => plugin.enforce === enforce))
            const existing = (config.plugins ?? []).map(option => stripDisabled(option, disabledBase, baseToken))
            config.plugins = [...existing, ...plugins]
          }
          for (const plugin of plugins) {
            const hook = plugin.config
            if (!hook || hookOrder(hook) !== order) continue
            const handler = typeof hook === "object" ? hook.handler : hook
            const result = await handler.call(this, config, env)
            if (result && result !== config) Object.assign(config, mergeConfig(config, result))
          }
        },
      },
      configEnvironment: {
        order,
        async handler(environment, config, env) {
          for (const plugin of plugins) {
            const hook = plugin.configEnvironment
            if (!hook || hookOrder(hook) !== order) continue
            const handler = typeof hook === "object" ? hook.handler : hook
            const result = await handler.call(this, environment, config, env)
            if (result && result !== config) Object.assign(config, mergeConfig(config, result))
          }
        },
      },
      configResolved: {
        order,
        async handler(config) {
          if (order === "pre") {
            // SAFETY: Vite builds this array for the current config and uses the same array to select environment plugins.
            const resolvedPlugins = config.plugins as Plugin[]
            for (const slot of bridges) {
              const index = resolvedPlugins.findIndex(plugin => plugin === slot || (Reflect.has(plugin, bridgeSlot) && Reflect.get(plugin, bridgeSlot) === slot.enforce))
              if (index !== -1) resolvedPlugins.splice(index, 1, ...plugins.filter(plugin => plugin.enforce === slot.enforce))
            }
          }
          await Promise.all(plugins.map((plugin) => {
            const hook = plugin.configResolved
            if (!hook || hookOrder(hook) !== order) return
            const handler = typeof hook === "object" ? hook.handler : hook
            return handler.call(this, config)
          }))
        },
      },
    }
    Reflect.set(bridge, bridgeSlot, order)
    return withPrintedDiagnostics(bridge)
  })

  return [databaseOwnerGuard(select), ...bridges, ...guardedBase]
}
