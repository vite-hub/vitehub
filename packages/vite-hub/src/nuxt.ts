import { addAnalyticsPlugin, addSyncSignOutPlugin } from "./nuxt-client-plugins.ts"
import { agentJournalStateUrl, defaultDatabaseD1Binding, explicitWranglerD1Bindings, usesOnlyPostgresDatabases, withCloudflareD1Default, withAnalytics, withComments, withConnectionsDatabase, withDataDir, withWebPush } from "./storage-config.ts"
import { applyCloudflareNodeCompatOptOut } from "./cloudflare-compatibility.ts"
import { finalizeCloudflareDeployment, resolveCloudflareRunWorkerFirst, writeCloudflareAssetsMiddleware } from "./cloudflare-assets-middleware.ts"
import { readProjectWranglerConfig } from "./cloudflare-custom-domain.ts"
import { resolveRedirectsPolicy } from "./redirects-vite.ts"
import { assertAgentInvocationsRetention, assertAgentInvocationsUrl, cloudflareAgentJournalHint, defaultJournalNeedsLibsql, hasAgentDefinitions, VITEHUB_AGENT_JOURNAL_STORE, writeAgentInvocationsNitroPlugin } from "./agent-invocations-vite.ts"
import { isDefaultAgentJournal } from "./agent-invocations-setting.ts"
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { findPackageJSON } from "node:module"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isFlatDefinitionSourceFile, writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { addViteHubDevPeerDevHandler, addViteHubDevPeerUpgradeSigner, type ViteHubDevPeerUpgradeServer } from "@vite-hub/internal/dev-peer"
import { addNuxtVueImports, getResolvedFeatureOptions, resolveNuxtAuthDiscovery, resolveNuxtNitroScanDirs, resolveNuxtServerDirs, resolveViteHubProjectRoot, VITEHUB_APP_BASE_URL, VITEHUB_GENERATED_ROOT, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_NITRO_SCAN_DIRS, VITEHUB_NUXT_AUTH_DISCOVERY, VITEHUB_PREPARE, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS, viteHubGeneratedOwner, viteHubNitroCodeDir, type NuxtServerDirOptions, type NuxtVueImportContext, type ViteHubGeneratedOwner } from "@vite-hub/internal/build/vite"
import { reportViteHubHint, startViteHubHints, VITEHUB_NUXT_HINTS, type ViteHubHintsConfig } from "@vite-hub/internal/hints"
import { removeViteHubDevServerFile, writeViteHubDevServerFile } from "@vite-hub/internal/cli"
import { describeDeploymentPlanOutput } from "@vite-hub/internal/build/deployment-plan-output"
import { generatedModules } from "./internal/generated-modules.ts"
import { nitroOptionalPeers } from "./internal/nitro-optional-peers.ts"
import { cloudflareDevShims, isCloudflareDevShim, type NitroAgentOptions, nitroRuntimeResolver, replaysNitroConfigResolved } from "./internal/nitro-replay.ts"
import { nitroViteImports } from "./internal/nitro-vite-imports.ts"
import { forgeBuildCheckPlugin } from "./internal/forge-build-check.ts"
import { drizzleBuildCheckPlugin } from "./internal/drizzle-build-check.ts"
import { withPrintedDiagnostics } from "./hook-errors.ts"
import { nitroCacheBypass } from "@vite-hub/internal/build/nitro-cache-bypass"
import { createFileUrlPlugin } from "@vite-hub/internal/build/rolldown"
import { hostFromNitroPreset, normalizeNitroPreset, resolveBuildHost, resolveBuildRunner, resolveDeploymentPlan } from "@vite-hub/internal/deployment"
import { cloudflareExportConditions } from "./deployment.ts"
import { isPlainObject as isRecord } from "@vite-hub/internal/object"
import { nuxtPageRoutes, type BundleVitePlugin, type NuxtPageLike } from "@vite-hub/bundle/vite"
import { createEnvImportAliases } from "@vite-hub/env/vite"
import { mergeGeneratedSourceNitroConfig, type GeneratedSourceHandler } from "@vite-hub/source/vite"
import { createLogger, mergeConfig, type ConfigEnv, type HookHandler, type Plugin, type PluginOption, type ResolvedConfig, type UserConfig, type ViteDevServer } from "vite"

import { isIncludedNitroPlugin } from "@vite-hub/internal/build/included-nitro-registry"
import { resolveCloudflareNames, resolveDeploymentIdentity } from "./internal/deployment-identity.ts"
import { resolveSandboxTaskDriver, viteHubPlugins, type ViteHubOptions } from "./plugins.ts"
import { installBrowserErrorsNuxt } from "./browser-errors-vite.ts"
import { installStaleChunkReloadNuxt, staleChunkReloadPluginName } from "./stale-chunk-reload.ts"
import { markCmsStoreFeaturesResolved, resolveCmsStoreFeatures, resolveNuxtCmsDiscoveryProject } from "./internal/cms-store-features.ts"
import { resolveDefinitionFeatures } from "./internal/definition-features.ts"
import { disabledKVConfigModule, disabledRedisDriver, disabledUpstashDriver, hasRedisStore, hasUpstashStore, redisDriverSpecifier, upstashDriverSpecifier } from "./internal/kv-runtime.ts"
import { consoleDevAccessNotice, consoleDevLink } from "./console/dev-access-notice.ts"
import { importOptionalOwner, isPackageInstalled, requireOptionalOwner, startPackageChecks } from "./internal/optional-owners.ts"
import { addViteHubUIStyles } from "./internal/nuxt-ui-styles.ts"
import { nuxtImageProviderDependency } from "./internal/nuxt-image.ts"
import { addDevicePlugin, addFlagsPlugins } from "./internal/nuxt-user-plugins.ts"
import { hasSyncDirectory, ownerModules } from "./internal/owner-modules.ts"
import { discoverConsoleBuildCatalog, type ConsoleBuildCatalog } from "./console/build.ts"
import { consoleAppModuleHasDocumentEditors, resolveConsoleRuntimeCapabilityImports, writeConsoleAppModule, type ConsoleAccessBuild, type ConsoleAppModuleOptions } from "./console/app-module.ts"
import { installConsoleProjectName, installConsoleSections } from "./console/runtime/server/sections.ts"
import { consoleOperationFeatures } from "./console/operation-features.ts"
import { resolveConsoleProjectName } from "./console/project.ts"
import { insertConsoleSection, resolveConsoleSectionIds, type ConsoleSectionId } from "./console/runtime/sections.ts"
import { consoleContributedSections, consoleDocumentEditorSectionIds, discoverConsoleEntrySections, isConsoleContributedSectionId } from "./console/contributions.ts"
import { addConsoleRpcHandler } from "./console/nitro.ts"
import { resolveConsoleHostedComments, resolveConsoleSiteAccess } from "./console/site-access.ts"
import { serializeConsoleRefresh, shouldRefreshConsoleForPath } from "./console/refresh.ts"
import { filterPluginOptions, flattenPlugins, pluginOptionHasName } from "./nuxt-plugin-options.ts"
import { nuxtConsolePluginDiscovery } from "./console/nuxt-plugin-discovery.ts"
import { assertConsoleAccess, assertConsoleProductionAuth, resolveConsoleOptions, resolveConsoleUrl, consoleInvocationRootPlugin, consoleAppModuleId, consoleOperationContributions, resolveConsoleAccessBuild, resolveGeneratedConsoleApp, reloadGeneratedServerModule, type ConsoleInvocationRootState } from "./console/vite.ts"

import type { DatabaseNuxtIntegrationOptions } from "@vite-hub/database"
import type { CommentsVitePlugin } from "@vite-hub/comments/vite"
import type { EnvDeclarations } from "@vite-hub/env"
import type { resolveKVViteConfig } from "@vite-hub/kv/vite"
import type { WorkflowVitePlugin } from "@vite-hub/workflow/vite"
import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { configFilePlugin, layerViteHubOptions, loadVitehubConfig, withDefaultHost } from "./config-file.ts"
import { assertViteHubOptions } from "./option-checks.ts"
import { nuxtServerAutoImportsEnabled, resolveViteHubServerImports } from "./nuxt-server-imports.ts"

const doctorExtensionEntry = fileURLToPath(new URL("./doctor", import.meta.url))
const consoleRuntimeRoot = fileURLToPath(new URL("./console/runtime", import.meta.url))

type ViteHubNuxtOptions = Omit<ViteHubOptions, "database"> & {
  database?: boolean | Exclude<DatabaseNuxtIntegrationOptions, false>
}

function explicitBlobOption(value: ViteHubOptions["blob"]): boolean {
  return Boolean(value && value !== true && ("driver" in value || "stores" in value))
}

function configuredProjectRootOption(value: unknown): string | undefined {
  return value && typeof value === "object" && "projectRoot" in value && typeof value.projectRoot === "string" ? value.projectRoot : undefined
}

function configuredProjectRoot(root: string, value: unknown): string | undefined {
  const option = configuredProjectRootOption(value)
  return option ? resolve(root, option) : undefined
}

function configuredScanDirs(value: unknown): string[] | undefined {
  return value && typeof value === "object" && "scanDirs" in value && Array.isArray(value.scanDirs)
    ? value.scanDirs.filter((entry): entry is string => typeof entry === "string")
    : undefined
}

function publishNuxtDevServer(nuxt: NuxtLike, access: ConsoleAccessBuild | undefined): void {
  const root = resolve(nuxt.options.rootDir || process.cwd())
  nuxt.hook?.("listen", (_server, listener) => {
    try {
      const url = new URL(listener.url)
      url.pathname = nuxt.options.app?.baseURL || "/"
      const link = consoleDevLink(access?.mode, url.href)
      if (link) console.info(link)
      writeViteHubDevServerFile(root, { root, url: url.href })
    }
    catch {
      // A read-only root only means commands must pass --url.
    }
  })
  nuxt.hook?.("close", async () => {
    try { removeViteHubDevServerFile(root) }
    catch {
      // The file is advisory.
    }
  })
}

type NuxtTypeReference = { path: string } | { types: string }
type NuxtTypeConfig = { compilerOptions?: { paths?: Record<string, string[]> } }
type NuxtPrepareTypesContext = { references: NuxtTypeReference[], sharedReferences?: NuxtTypeReference[], serverReferences?: NuxtTypeReference[], tsConfig: NuxtTypeConfig, sharedTsConfig: NuxtTypeConfig }

type NuxtLike = {
  _version?: string
  callHook?: (name: "restart") => Promise<void>
  hook?: {
    (name: "pages:routerOptions", callback: (context: { files: Array<{ path: string, optional?: boolean }> }) => void): void
    (name: "app:templatesGenerated", callback: (app: {
      components: Array<{ pascalName: string, filePath: string }>
      layouts?: Record<string, { file: string }>
      pages?: NuxtPageLike[]
    }) => Promise<void> | void): void
    (name: "close" | "nitro:config", callback: ((config: Record<string, unknown>) => Promise<void>) | (() => Promise<void>)): void
    (name: "vite:serverCreated", callback: (server: ViteDevServer) => void): void
    (name: "listen", callback: (server: unknown, listener: { url: string }) => void): void
    (name: "build:before" | "modules:done" | "nitro:build:before" | "ready", callback: () => Promise<void> | void): void
    (name: "prepare:types", callback: (context: NuxtPrepareTypesContext) => void): void
    (name: "imports:context", callback: (context: NuxtVueImportContext) => Promise<void>): void
  }
  options: {
    _installedModules?: Array<{ meta: { name?: string } }>
    _layers?: ReadonlyArray<NonNullable<NuxtServerDirOptions["_layers"]>[number] & { config?: { compatibilityDate?: unknown } }>
    _nitroMajor?: number
    _prepare?: boolean
    alias?: Record<string, string>
    app?: {
      baseURL?: string
    }
    build?: { transpile?: Array<string | RegExp | ((context: never) => unknown)> }
    buildDir: string
    compatibilityDate?: unknown
    css?: string[]
    dev?: boolean
    experimental?: {
      emitRouteChunkError?: unknown
      extraPageMetaExtractionKeys?: string[]
      nitroAutoImports?: boolean
      nitroViteEnvironment?: boolean
    }
    devServerHandlers?: Array<{
      handler: (event: import("./console/runtime/server/request.ts").ConsoleRequestEvent) => void
      route?: string
    }>
    modules?: unknown[]
    nitro?: Record<string, unknown>
    nitroLegacy?: unknown
    plugins?: Array<string | { src: string, mode?: "client" | "server" | "all" }>
    routeRules?: Record<string, {
      headers?: Record<string, string>
      [key: string]: unknown
    }>
    rootDir?: string
    router?: { options?: { sensitive?: boolean, strict?: boolean } }
    server?: { builder?: unknown }
    serverDir?: string
    srcDir?: string
    typesDir?: string
    vite?: UserConfig & { vue?: Record<string, unknown> }
    vitehub?: ViteHubNuxtOptions
    vitehubCliDiscovery?: true
    vitehubNodeTest?: true
    watch?: string[]
    typescript?: Record<string, unknown>
  }
}

const agentVueComposables = ["useAgent", "useAgentInvocation", "useAgentInvocations", "useChat"]
const h3RuntimeRoot = dirname(fileURLToPath(import.meta.resolve("h3/package.json")))
const cloudflareTypes = fileURLToPath(new URL("./cloudflare-types.d.ts", import.meta.url))
const cloudflareAppTypes = fileURLToPath(new URL("./cloudflare-app-types.d.ts", import.meta.url))
const cloudflareWorkersDeclaration = fileURLToPath(new URL("./cloudflare-workers.d.ts", import.meta.url))

function emailTemplateResolver(root: string): Plugin {
  const { resolveEmailTemplateModulePath } = requireOptionalOwner(ownerModules.emailVite, "email")
  return {
    name: "vite-hub/nuxt-email-templates",
    resolveId: id => resolveEmailTemplateModulePath(root, id),
  }
}

function installEmailTemplateResolver(config: Record<string, unknown>, root: string): void {
  const rollupConfig = (config.rollupConfig ??= {}) as Record<string, unknown>
  const plugins = (rollupConfig.plugins ??= []) as Plugin[]
  if (!plugins.some(plugin => plugin.name === "vite-hub/nuxt-email-templates")) {
    plugins.push(emailTemplateResolver(root))
  }
}

type RollupExternal = string | RegExp | ReadonlyArray<string | RegExp> | ((id: string, importer: string | undefined, isResolved: boolean) => boolean | null | undefined | void) | undefined

function isExternalId(external: RollupExternal, id: string, importer: string | undefined, isResolved: boolean): boolean {
  if (typeof external === "function") return Boolean(external(id, importer, isResolved))
  if (external === undefined) return false
  return [external].flat().some(entry => typeof entry === "string" ? entry === id : entry.test(id))
}

const nitroCloudflareWorkersDev = {
  name: "vite-hub/nitro-cloudflare-workers-dev",
  options(options: { external?: RollupExternal }) {
    const external = options.external
    return { ...options, external: (id: string, importer: string | undefined, isResolved: boolean) => isCloudflareDevShim(id) ? false : isExternalId(external, id, importer, isResolved) }
  },
}

function nitroViteHubH3(generatedRoots: string[]) {
  const roots = generatedRoots.map(root => `${root.replaceAll("\\", "/").replace(/\/+$/, "")}/`)
  const owners = new Map<string, boolean>()
  return {
    name: "vite-hub/nitro-h3",
    resolveId: {
      filter: { id: /^h3(?:\/|$)/ },
      handler(id: string, importer?: string) {
        if (!/^h3(?:\/|$)/.test(id) || !importer) return
        const path = importer.split("?", 1)[0]!.replaceAll("\\", "/")
        if (!roots.some(root => path.startsWith(root))) {
          const directory = dirname(path)
          let owned = owners.get(directory)
          if (owned === undefined) {
            try {
              const manifest = findPackageJSON(pathToFileURL(path), import.meta.url)
              const pkg: unknown = manifest ? JSON.parse(readFileSync(manifest, "utf8")) : undefined
              const hostH3 = isRecord(pkg) && isRecord(pkg.devDependencies) && "h3" in pkg.devDependencies && !(isRecord(pkg.dependencies) && "h3" in pkg.dependencies)
              owned = isRecord(pkg) && !hostH3 && (pkg.name === "vite-hub" || (typeof pkg.name === "string" && pkg.name.startsWith("@vite-hub/"))
                || (pkg.name === "nitro" && typeof pkg.version === "string" && pkg.version.startsWith("3."))
                || (pkg.name === "h3" && typeof pkg.version === "string" && pkg.version.startsWith("2.")))
            }
            catch { owned = false }
            owners.set(directory, owned)
          }
          if (!owned) return
        }
        return fileURLToPath(import.meta.resolve(id))
      },
    },
  }
}

async function writeCloudflareDevShims(buildDir: string, alias: Record<string, string>): Promise<void> {
  const writes: Array<Promise<unknown>> = []
  for (const [id, shim] of Object.entries(cloudflareDevShims)) {
    if (alias[id] !== undefined) continue
    const file = join(buildDir, "vitehub", shim.file)
    alias[id] = file
    writes.push(writeFileIfChanged(file, shim.source))
  }
  await Promise.all(writes)
}

function normalizeWatchDir(dir: string): string {
  return resolve(dir).replaceAll("\\", "/").replace(/\/+$/, "") || "/"
}

function isNormalizedPathInside(normalizedFile: string, normalizedDir: string): boolean {
  return normalizedFile === normalizedDir || normalizedFile.startsWith(normalizedDir === "/" ? "/" : `${normalizedDir}/`)
}

function serializeComparableValue(value: unknown): string | undefined {
  if (value === undefined) return "undefined"
  let ok = true
  try {
    const text = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "function" || typeof item === "symbol" || (typeof item === "number" && !Number.isFinite(item))) { ok = false; return }
      if (item && typeof item === "object" && !Array.isArray(item)) {
        if (!isRecord(item)) { ok = false; return }
        return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      }
      return item
    })
    return ok ? text : undefined
  }
  catch { return undefined }
}

async function snapshotGeneratedTypeFileNames(roots: readonly string[]): Promise<string | undefined> {
  try {
    return (await Promise.all(roots.map(async (root) => {
      const entries = await readdir(join(root, ".vitehub"), { recursive: true }).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? [] : Promise.reject(error))
      const files = entries.filter(entry => entry.endsWith(".d.ts")).map(entry => entry.includes("\\") ? entry.replaceAll("\\", "/") : entry).filter(entry => entry !== "types.d.ts").sort()
      return `${root}\0${files.join("\0")}`
    }))).join("\n")
  }
  catch { return undefined }
}

function hasConsoleDiscoveryPlugin(plugins: readonly unknown[] | undefined): boolean {
  return Boolean(plugins?.some((candidate) => {
    if (!candidate || typeof candidate !== "object") return false
    const name = Reflect.get(candidate, "name")
    return name !== "vite-hub/console" && name !== "vite-hub/console-operations" && (name === "@vite-hub/analytics/vite" || name === "@vite-hub/database/vite" || "vitehub" in candidate)
  }))
}

function normalizeGeneratedNitroPlugins(config: Record<string, unknown>, root: string): void {
  if (!Array.isArray(config.plugins)) return
  config.plugins = config.plugins.map(plugin => typeof plugin === "string" && /^\.vitehub[\\/]/.test(plugin) && !isAbsolute(plugin) ? resolve(root, plugin) : plugin)
}

function installNitroBuildPlugins(config: Record<string, unknown>, generatedRoots: string[], dev = false, sections: readonly string[] = [], build = false, documents?: () => boolean | undefined, development?: boolean): void {
  const rollupConfig = (config.rollupConfig ??= {}) as Record<string, unknown>
  const plugins = (rollupConfig.plugins ??= []) as Array<{ name?: string }>
  for (const plugin of [nitroCacheBypass(), createFileUrlPlugin(), nitroViteHubH3(generatedRoots), nitroOptionalPeers(config), consoleOperationFeatures(sections, documents, development), ...dev ? [nitroCloudflareWorkersDev] : [], ...build ? [forgeBuildCheckPlugin(), withPrintedDiagnostics(drizzleBuildCheckPlugin())] : []]) {
    if (!plugins.some(candidate => candidate.name === plugin.name)) plugins.unshift(plugin)
  }
}

function pluginConfigResolvedHandler(plugin: Plugin): HookHandler<NonNullable<Plugin["configResolved"]>> | undefined {
  if (typeof plugin.configResolved === "function") return plugin.configResolved
  return plugin.configResolved?.handler
}

function asReplayResolvedConfig(config: UserConfig): ResolvedConfig {
  if (config.resolve?.alias && !Array.isArray(config.resolve.alias)) {
    config.resolve = { ...config.resolve, alias: Object.entries(config.resolve.alias).map(([find, replacement]) => ({ find, replacement })) }
  }
  if (!("logger" in config)) Object.assign(config, { logger: createLogger("silent") })
  // SAFETY: Nitro replay has applied every Vite config hook and normalized the fields used by ViteHub runtime owners.
  return config as unknown as ResolvedConfig
}

async function finalizeNitroReplayPlugins(plugins: Plugin[], config: UserConfig, command: ConfigEnv["command"], nitroOnly: boolean): Promise<void> {
  const databaseOwners = plugins.filter(plugin => plugin.name === "@vite-hub/database/vite")
  const agentOwners = command === "build" ? plugins.filter(plugin => plugin.name === "@vite-hub/agent/vite") : []
  const consumers = plugins.filter(plugin => plugin.name !== "@vite-hub/database/vite" && replaysNitroConfigResolved(plugin.name, nitroOnly))
  const resolvedConfig = asReplayResolvedConfig(config)
  for (const plugin of [...databaseOwners, ...agentOwners, ...consumers]) {
    const configResolved = pluginConfigResolvedHandler(plugin)
    if (!configResolved) continue
    // SAFETY: Rollup supplies an opaque plugin context; the replayed hook does not read it.
    await configResolved.call({} as never, plugin.name === "@vite-hub/agent/vite" || plugin.name === "@vite-hub/queue/vite" ? { ...resolvedConfig, command } : resolvedConfig)
  }
}

function installNitroRuntimeResolvers(config: Record<string, unknown>, plugins: Plugin[], agentOptions: NitroAgentOptions): void {
  const resolvers = plugins.map(plugin => nitroRuntimeResolver(plugin, config, agentOptions)?.plugin).filter((plugin): plugin is Plugin => Boolean(plugin))
  if (!resolvers.length) return

  const rollupConfig = (config.rollupConfig ??= {}) as Record<string, unknown>
  const configuredPlugins = rollupConfig.plugins as PluginOption | undefined
  const nitroPlugins = Array.isArray(configuredPlugins)
    ? configuredPlugins
    : configuredPlugins
      ? [configuredPlugins]
      : []
  rollupConfig.plugins = nitroPlugins
  for (const resolver of resolvers) {
    if (!nitroPlugins.some(candidate => pluginOptionHasName(candidate, resolver.name))) nitroPlugins.push(resolver)
  }
}

async function installNitroViteImports(config: Record<string, unknown>, root: string): Promise<void> {
  const rollupConfig = (config.rollupConfig ??= {}) as Record<string, unknown>
  const configuredPlugins: unknown = rollupConfig.plugins
  const plugins: unknown[] = Array.isArray(configuredPlugins) ? configuredPlugins : configuredPlugins ? [configuredPlugins] : []
  rollupConfig.plugins = plugins
  if (plugins.some(plugin => isRecord(plugin) && plugin.name === "vite-hub/nitro-raw-imports")) return

  const paths = isRecord(config.deps) ? config.deps.paths : undefined
  const rolldownPath = isRecord(paths) && typeof paths.rolldown === "string" ? paths.rolldown : undefined
  plugins.push(...await nitroViteImports(root, rolldownPath))
}

function addTypeScriptDefaults(options: Record<string, unknown>, includes: string[], excludes: string[], key: "sharedTsConfig" | "tsConfig" = "tsConfig"): void {
  const typescript = (options.typescript ??= {}) as Record<string, unknown>
  const tsConfig = (typescript[key] ??= {}) as Record<string, unknown>
  tsConfig.include = [...new Set([...((tsConfig.include as string[] | undefined) ?? []), ...includes])]
  if (excludes.length > 0) {
    tsConfig.exclude = [...new Set([...((tsConfig.exclude as string[] | undefined) ?? []), ...excludes])]
  }
}

function configuredProjectRoots(options: ViteHubOptions, rootDir: string, viteRoot: string): string[] {
  return Object.entries(options)
    .filter((entry): entry is [string, { projectRoot: string }] => {
      const value = entry[1]
      return Boolean(value && typeof value === "object" && "projectRoot" in value && typeof value.projectRoot === "string")
    })
    .map(([name, value]) => resolve(name === "database" ? rootDir : viteRoot, value.projectRoot))
}

async function addWebContainerBoundaryPlugin(nuxt: NuxtLike, projectRoot: string, routes: readonly string[]): Promise<void> {
  const src = join(projectRoot, ".vitehub/web-container/nuxt-boundary.mjs")
  await writeFileIfChanged(src, `import { addRouteMiddleware, defineNuxtPlugin, navigateTo, useRouter } from "#imports"
import { matchesWebContainerRoute } from "vite-hub/web-container"

const routes = ${JSON.stringify(routes)}
const isolated = path => matchesWebContainerRoute(path, routes)

export default defineNuxtPlugin({
  name: "vitehub:web-container",
  setup() {
    const router = useRouter()
    addRouteMiddleware("vitehub-web-container", (to, from) => {
      // The first navigation of a page load has nothing to leave.
      if (from.matched.length > 0 && isolated(to.path) !== isolated(from.path)) return navigateTo(router.resolve(to.fullPath).href, { external: true })
    }, { global: true })
  },
})
`)
  const plugins = (nuxt.options.plugins ??= [])
  if (!plugins.some(plugin => (typeof plugin === "string" ? plugin : plugin.src) === src)) plugins.push({ src, mode: "client" })
}

function onNuxtBuilderWatch(nuxt: NuxtLike, callback: (event: string, path: string) => Promise<void>): void {
  // SAFETY: Nuxt's hook overload includes builder:watch with this callback contract.
  const hookBuilderWatch = nuxt.hook as unknown as ((name: "builder:watch", callback: (event: string, path: string) => Promise<void>) => void) | undefined
  hookBuilderWatch?.("builder:watch", callback)
}

function restartOnSyncDefinitions(nuxt: NuxtLike, projectRoot: string): void {
  const folders = (resolveNuxtServerDirs(nuxt.options) ?? ["server"]).map(directory => resolve(projectRoot, directory, "sync"))
  onNuxtBuilderWatch(nuxt, async (event, path) => {
    if (event !== "add" && event !== "unlink" && event !== "addDir" && event !== "unlinkDir") return
    const file = resolve(projectRoot, path)
    const definition = event.endsWith("Dir") ? folders.includes(file) : folders.includes(dirname(file)) && isFlatDefinitionSourceFile(file)
    if (definition) await nuxt.callHook?.("restart")
  })
}

interface NuxtConsoleInstallOptions {
  nuxt: NuxtLike
  projectRoot: string
  name?: string
  sections: readonly ConsoleSectionId[]
  discovery: Omit<Parameters<typeof discoverConsoleBuildCatalog>[0], "projectRoot" | "sections">
  writeGeneratedApp: boolean
  canDiscoverDefinitions: () => boolean
  refreshResolvedApp: () => Promise<void> | undefined
  access?: ConsoleAccessBuild
  siteAccess: boolean
  hostedComments: boolean
  writeApp: (file: string, catalog: ConsoleBuildCatalog) => Promise<unknown>
}

interface NuxtConsoleInstallResult {
  app: string
  discoveredEntrySections: ConsoleSectionId[]
  fullDiscoveryCompleted: boolean
}

async function installConsole({
  nuxt,
  projectRoot,
  name,
  sections,
  discovery,
  writeGeneratedApp,
  canDiscoverDefinitions,
  refreshResolvedApp,
  access,
  siteAccess,
  hostedComments,
  writeApp,
}: NuxtConsoleInstallOptions): Promise<NuxtConsoleInstallResult> {
  const { discoveryRoot, serverDirs } = discovery
  const app = resolveGeneratedConsoleApp(projectRoot, nuxt.options.dev === true)
  installConsoleProjectName(projectRoot, resolveConsoleProjectName(projectRoot, name))
  if (nuxt.options.dev && nuxt.hook) {
    Reflect.apply(nuxt.hook, nuxt, ["nitro:init", (nitro: { options: { devHandlers: Array<{ handler?: unknown, route?: string }> } }) => {
      addViteHubDevPeerDevHandler(nitro.options.devHandlers)
    }])
    Reflect.apply(nuxt.hook, nuxt, ["listen", (server: ViteHubDevPeerUpgradeServer & { address?: () => { address: string, port?: number } | string | null }) => {
      addViteHubDevPeerUpgradeSigner(server)
      const notice = consoleDevAccessNotice(access?.mode, server.address?.())
      if (notice) console.warn(notice)
    }])
  }
  const [documentEditorSections, discoveredEntrySections] = await Promise.all([
    Promise.all(consoleDocumentEditorSectionIds.map(async (section) => {
      const entry = await consoleContributedSections.get(section)?.documents?.entry({ discoveryRoot, projectRoot, serverDirs })
      return entry ? [section] : []
    })).then(entries => entries.flat()),
    discoverConsoleEntrySections({ discoveryRoot, projectRoot, serverDirs }),
  ])
  const entrySections = discoveredEntrySections.filter(section => !sections.includes(section))
  installConsoleSections(projectRoot, [...sections, ...entrySections, ...documentEditorSections])
  const nitro = (nuxt.options.nitro ??= {}) as Parameters<typeof addConsoleRpcHandler>[0] & { alias?: Record<string, string> }
  addConsoleRpcHandler(nitro, consoleRuntimeRoot, undefined, { siteAccess, hostedComments })
  nitro.alias = { ...nitro.alias, [consoleAppModuleId]: app }
  let lastDiscoverySectionsCount = -1
  const refreshAgentDefinitions = serializeConsoleRefresh(async () => {
    const discoverySections = canDiscoverDefinitions()
      ? sections
      : sections.filter(section => section !== "databases" && !isConsoleContributedSectionId(section))
    lastDiscoverySectionsCount = discoverySections.length
    const catalog = await discoverConsoleBuildCatalog({ ...discovery, projectRoot, sections: discoverySections })
    await writeApp(app, catalog)
  })
  if (writeGeneratedApp) await refreshAgentDefinitions()
  if (nuxt.options.dev && writeGeneratedApp) {
    (nuxt.options.watch ??= []).push(join(projectRoot, "console").replaceAll("\\", "/"))
    onNuxtBuilderWatch(nuxt, async (_event, path) => {
      if (!shouldRefreshConsoleForPath(path, { discoveryRoot, extraRoots: [discovery.databaseDiscoveryRoot, discovery.queueDiscoveryRoot, discovery.rateLimitDiscoveryRoot, discovery.scheduleDiscoveryRoot, discovery.workflowDiscoveryRoot, discovery.workspaceDiscoveryRoot], projectRoot, rateLimit: sections.includes("rate-limits") ? { root: discovery.rateLimitDiscoveryRoot, scanDirs: discovery.rateLimitScanDirs, serverDirs: discovery.rateLimitServerDirs } : undefined, serverDirs })) return
      await (refreshResolvedApp() ?? refreshAgentDefinitions())
    })
  }
  return { app, discoveredEntrySections, fullDiscoveryCompleted: writeGeneratedApp && lastDiscoverySectionsCount === sections.length }
}

type QueueNitroConfigHandler = (options: {
  development?: boolean
  nitro: Record<string, unknown>
  projectRoot: string
  root: string
  serverDirs?: string[]
  viteConfig?: UserConfig
}) => Promise<Record<string, unknown>>

type WorkflowNitroConfigHandler = (options: {
  nitro: Record<string, unknown>
  projectRoot: string
  serverDirs?: string[]
  transformRegistry?: (code: string, id: string) => string | Promise<string>
}) => Promise<Record<string, unknown>>

type WorkflowRegistryTransform = (code: string, id: string) => string | Promise<string>

function agentWorkflowRegistryTransform(plugin: Plugin): WorkflowRegistryTransform | undefined {
  return (plugin as Plugin & {
    vitehub?: { agent?: { transformWorkflowRegistry?: (code: string, id: string) => string | Promise<string> } }
  }).vitehub?.agent?.transformWorkflowRegistry
}

function nuxtViteEnvironment(nuxt: NuxtLike): ConfigEnv {
  return {
    command: nuxt.options.dev ? "serve" : "build",
    isPreview: false,
    isSsrBuild: true,
    mode: nuxt.options.vite?.mode ?? (nuxt.options.dev ? "development" : "production"),
  }
}

function configHandler(plugin: Plugin) {
  if (typeof plugin.config === "function") return plugin.config
  return plugin.config?.handler
}

function queueNitroConfigHandler(plugin: Plugin): QueueNitroConfigHandler | undefined {
  return (plugin as Plugin & {
    vitehub?: {
      queue?: {
        createNitroConfig?: QueueNitroConfigHandler
      }
    }
  }).vitehub?.queue?.createNitroConfig
}

function workflowNitroConfigHandler(plugin: Plugin): WorkflowNitroConfigHandler | undefined {
  return (plugin as Plugin & {
    vitehub?: {
      workflow?: {
        createNitroConfig?: WorkflowNitroConfigHandler
      }
    }
  }).vitehub?.workflow?.createNitroConfig
}

function deploymentOutputEnvPluginHandler(plugin: Plugin): ((envPlugin: Plugin) => void) | undefined {
  return (plugin as Plugin & {
    vitehub?: {
      deploymentOutput?: {
        useEnvPlugin?: (envPlugin: Plugin) => void
      }
    }
  }).vitehub?.deploymentOutput?.useEnvPlugin
}

type VitePluginNitroModule = {
  name?: string
  setup: (nitro: unknown) => void | Promise<void>
}

function vitePluginNitroModule(plugin: Plugin): VitePluginNitroModule | undefined {
  const nitro = (plugin as Plugin & { nitro?: VitePluginNitroModule }).nitro
  return nitro && typeof nitro.setup === "function" ? nitro : undefined
}

function installVitePluginNitroModules(config: Record<string, unknown>, plugins: Plugin[]): void {
  const configured = config.modules
  const modules = Array.isArray(configured) ? configured : configured ? [configured] : []
  config.modules = modules
  for (const plugin of plugins) {
    const nitroModule = vitePluginNitroModule(plugin)
    if (!nitroModule) continue
    if (!modules.some((candidate) => {
      if (candidate === nitroModule) return true
      return Boolean(nitroModule.name && candidate && typeof candidate === "object" && Reflect.get(candidate, "name") === nitroModule.name)
    })) modules.push(nitroModule)
  }
}

function withoutDeploymentOutput(options: readonly PluginOption[]): PluginOption[] {
  return options.flatMap((option) => {
    if (Array.isArray(option)) return [withoutDeploymentOutput(option)]
    if (option && typeof option === "object" && "name" in option && option.name === "vite-hub/deployment-output") {
      return []
    }
    return [option]
  })
}

function restoreNoExternals(config: Record<string, unknown>, incomingNoExternals: boolean | undefined): void {
  if (incomingNoExternals !== undefined) config.noExternals = incomingNoExternals
}

function linkedViteHubPackageRoots(projectRoot: string): string[] {
  const nodeModules = join(projectRoot, "node_modules")
  const scope = join(nodeModules, "@vite-hub")
  const links = [join(nodeModules, "vite-hub"), ...(existsSync(scope) ? readdirSync(scope).filter(name => name !== "ui").map(name => join(scope, name)) : [])]
  return links.filter(existsSync).map(link => realpathSync(link)).filter(root => !root.split(sep).includes("node_modules"))
}

const viteHubPackages = /(?:^|[\\/]node_modules[\\/])(?:vite-hub|@vite-hub[\\/](?!ui(?:[\\/]|$))[^\\/]+)(?:[\\/](?!(?:.*[\\/])?node_modules[\\/])|$)/
const viteHubPackageStrings = /^(?:vite-hub|@vite-hub\/[^/]*)$/

function addNoExternals(config: Record<string, unknown>, entries: Array<string | RegExp>): void {
  if (config.noExternals === true) return
  const current: unknown[] = Array.isArray(config.noExternals) ? config.noExternals : []
  const kept = current.filter(entry => typeof entry !== "string" || entry === "@vite-hub/ui" || !viteHubPackageStrings.test(entry))
  config.noExternals = [...new Set([...kept, viteHubPackages, ...entries])]
}

async function applyNitroConfig(
  plugins: Plugin[],
  nitroConfig: Record<string, unknown>,
  nuxt: NuxtLike,
  projectRoot: string,
  deferHint: Exclude<ViteHubHintsConfig[typeof VITEHUB_NUXT_HINTS], true | undefined>,
) {
  const incomingNoExternals = typeof nitroConfig.noExternals === "boolean" ? nitroConfig.noExternals : undefined
  const environment = nuxtViteEnvironment(nuxt)
  const serverDirs = resolveNuxtServerDirs(nuxt.options)
  const nitroScanDirs = resolveNuxtNitroScanDirs(nuxt.options, nitroConfig)
  const generatedRoot = join(nuxt.options.buildDir, "vitehub")
  let config = mergeConfig({
    plugins,
    resolve: {
      alias: nuxt.options.alias,
    },
    root: nuxt.options.rootDir || process.cwd(),
  }, nuxt.options.vite ?? {}) as UserConfig & {
    [VITEHUB_GENERATED_ROOT]?: string
    [VITEHUB_NITRO_CONFIG_CONTEXT]?: true
    [VITEHUB_NITRO_SCAN_DIRS]?: string[]
    [VITEHUB_NUXT_HINTS]?: typeof deferHint
    [VITEHUB_PREPARE]?: true
    [VITEHUB_PROJECT_ROOT]?: string
    [VITEHUB_SERVER_DIRS]?: string[]
    [VITEHUB_NUXT_AUTH_DISCOVERY]?: ReturnType<typeof resolveNuxtAuthDiscovery>
    [VITEHUB_APP_BASE_URL]?: string
    nitro?: Record<string, unknown>
    vitehubCliDiscovery?: true
    vitehubNodeTest?: true
  }
  config.root = resolve(nuxt.options.rootDir || process.cwd(), config.root || ".")
  const applies = (plugin: Plugin) => typeof plugin.apply !== "string" || plugin.apply === environment.command
  plugins = plugins.filter(applies)
  config.plugins = filterPluginOptions(config.plugins ?? [], applies)
  const restoreReplayOwnership = () => {
    config[VITEHUB_GENERATED_ROOT] = generatedRoot
    config[VITEHUB_NITRO_CONFIG_CONTEXT] = true
    config[VITEHUB_NUXT_HINTS] = deferHint
    config[VITEHUB_PROJECT_ROOT] = projectRoot
    config[VITEHUB_APP_BASE_URL] = nuxt.options.app?.baseURL || "/"
    if (serverDirs) config[VITEHUB_SERVER_DIRS] = serverDirs
    if (nitroScanDirs) config[VITEHUB_NITRO_SCAN_DIRS] = nitroScanDirs
    config[VITEHUB_NUXT_AUTH_DISCOVERY] = resolveNuxtAuthDiscovery(nuxt.options)
    if (nuxt.options._prepare) config[VITEHUB_PREPARE] = true
    if (nuxt.options.vitehubCliDiscovery) config.vitehubCliDiscovery = true
    if (nuxt.options.vitehubNodeTest) config.vitehubNodeTest = true
  }
  restoreReplayOwnership()
  config.build ??= {}
  config.nitro = nitroConfig
  config.server ??= {}
  const transformWorkflowRegistry = plugins.map(agentWorkflowRegistryTransform).find(Boolean)

  const orderedPlugins = [...plugins].sort((left, right) => {
    const order = (plugin: Plugin): number => plugin.name === "vite-hub/deployment-output"
      ? 3
      : plugin.name === "@vite-hub/env/vite" ? 2 : plugin.enforce === "pre" ? -1 : plugin.enforce === "post" ? 1 : 0
    return order(left) - order(right)
  })
  let replayedDatabaseDiscoveryRoot: string | undefined
  let hasReplayedDatabaseDiscoveryRoot = false
  for (const plugin of orderedPlugins) {
    const handler = configHandler(plugin)
    if (handler) {
      const previousDatabaseProjectRoot = configuredProjectRootOption(getResolvedFeatureOptions(config, "database"))
      const result = await handler.call({} as never, config, environment)
      const returnedDatabase = result ? getResolvedFeatureOptions(result, "database") : undefined
      if (result) {
        // SAFETY: Vite config hooks return Vite's UserConfig shape extended by Nitro's `nitro` key.
        const { nitro, ...viteConfig } = result as UserConfig & { nitro?: Record<string, unknown> }
        config = mergeConfig(config, viteConfig)
        // SAFETY: The ViteHub replay boundary accepts Nitro's open configuration object under the `nitro` key.
        if (nitro) config.nitro = nitro as Record<string, unknown>
      }
      if (plugin.name !== "@vite-hub/database/vite") {
        const database = getResolvedFeatureOptions(config, "database")
        if (returnedDatabase !== undefined || configuredProjectRootOption(database) !== previousDatabaseProjectRoot) {
          hasReplayedDatabaseDiscoveryRoot = true
          replayedDatabaseDiscoveryRoot = configuredProjectRoot(config.root || projectRoot, returnedDatabase ?? database)
        }
      }
      restoreReplayOwnership()
    }

    const createQueueNitroConfig = queueNitroConfigHandler(plugin)
    if (createQueueNitroConfig) {
      const projectRoot = nuxt.options.rootDir || process.cwd()
      config.nitro = await createQueueNitroConfig({
        development: nuxt.options.dev,
        nitro: config.nitro || {},
        projectRoot,
        root: projectRoot,
        serverDirs: resolveNuxtServerDirs(nuxt.options),
        viteConfig: config,
      })
    }

    const createWorkflowNitroConfig = workflowNitroConfigHandler(plugin)
    if (createWorkflowNitroConfig) {
      const projectRoot = nuxt.options.rootDir || process.cwd()
      config.nitro = await createWorkflowNitroConfig({
        nitro: config.nitro || {},
        projectRoot,
        serverDirs: resolveNuxtServerDirs(nuxt.options),
        transformRegistry: transformWorkflowRegistry,
      })
    }
  }

  config = { ...config }
  if (!nuxt.options.vitehubCliDiscovery) await finalizeNitroReplayPlugins(plugins, config, environment.command, !nuxt.options.experimental?.nitroViteEnvironment)

  if (!nuxt.options.dev && !nuxt.options._prepare) {
    if (!nuxt.options.experimental?.nitroViteEnvironment) {
      const workflow = plugins.find(plugin => plugin.name === "@vite-hub/workflow/vite") as WorkflowVitePlugin | undefined
      workflow?.vitehub?.workflow?.prepareSeparateNitroBuild?.(asReplayResolvedConfig(config))
    }
    if (!nuxt.options.vitehubCliDiscovery) {
      const rateLimit = plugins.find(plugin => plugin.name === "@vite-hub/rate-limit/vite")
      // SAFETY: The canonical Rate Limit owner exposes validation for Nitro-only builds.
      const api = rateLimit?.api as { validateNitroBuild?: (config: ResolvedConfig) => Promise<void> } | undefined
      await api?.validateNitroBuild?.(asReplayResolvedConfig(Object.assign({}, config, { command: environment.command })))
    }
  }

  if (config.nitro) {
    installVitePluginNitroModules(config.nitro, plugins)
    Object.assign(nitroConfig, config.nitro)
    restoreNoExternals(nitroConfig, incomingNoExternals)
    config.nitro = nitroConfig
  }
  return { config, plugins, hasReplayedDatabaseDiscoveryRoot, replayedDatabaseDiscoveryRoot }
}

function resolvedKVFromPlugin(plugin: Plugin | undefined, configured: ViteHubOptions["kv"]): ReturnType<typeof resolveKVViteConfig>["kv"] {
  const candidate: unknown = plugin
  // SAFETY: The canonical KV plugin name identifies the framework-owned configuration API.
  const kvPlugin = candidate as (Plugin & {
    api?: { getConfig?: () => ReturnType<typeof resolveKVViteConfig> }
  }) | undefined
  if (kvPlugin?.api?.getConfig) return kvPlugin.api.getConfig().kv
  return configured ? requireOptionalOwner(ownerModules.kvVite, "kv").resolveKVViteConfig(configured === true ? undefined : configured).kv : false
}

type NuxtDependencyContext = { options?: Partial<NuxtLike["options"]> }

type ViteHubNuxtModule = {
  (inlineOptions: Partial<ViteHubNuxtOptions> | undefined, nuxt?: unknown): Promise<void>
  getModuleDependencies: (nuxt?: unknown) => Promise<Record<string, { optional?: boolean; defaults?: Record<string, unknown>; overrides?: Record<string, unknown> }>>
  getMeta: () => Promise<{
    compatibility: { server: "nitro3" }
    configKey: "vitehub"
    name: "vite-hub/nuxt"
  }>
}

async function installViteHubUIRuntime(nuxt: NuxtLike): Promise<void> {
  if (!nuxt.hook) return
  const ui = await importOptionalOwner("@vite-hub/ui", () => import("@vite-hub/ui/nuxt"))
  const hook = nuxt.hook
  nuxt.hook("modules:done", () => {
    addViteHubUIStyles(nuxt, ui !== undefined)
    if (!ui) return
    const nitro: { alias?: Record<string, string> } = (nuxt.options.nitro ??= {})
    nitro.alias = { "katex/dist/katex.min.css": "mocked-exports/empty", ...nitro.alias }
    ui.addViteHubUIRuntime({
      hook: (name, callback) => Reflect.apply(hook, nuxt, [name, callback]),
      options: { build: { transpile: ((nuxt.options.build ??= {}).transpile ??= []) }, plugins: (nuxt.options.plugins ??= []), vite: (nuxt.options.vite ??= {}) },
    })
    ui.addViteHubUIComponents(nuxt)
  })
}

function assertSupportedNuxt(nuxt: NuxtLike): void {
  const builder = nuxt.options.server?.builder
  if (builder === "vite" || builder === "@nuxt/vite-server") {
    throw viteHubErrorDiagnostics.VITE_HUB_B0023({
      message: "[vitehub] vite-hub/nuxt needs Nitro 3, but Nuxt's Vite-only server builder does not run Nitro. Remove server.builder to use Nuxt's default Nitro builder.",
    })
  }
  const version = nuxt._version
  const [major = Number.NaN, minor = Number.NaN] = (version ?? "").split(".").map(part => Number.parseInt(part, 10))
  const nitroMajor = nuxt.options._nitroMajor
  if (nitroMajor === undefined ? !(major < 5) : nitroMajor === 3) return
  const nitroOptIn = nitroMajor === 2 && major === 4 && minor >= 7
  throw viteHubErrorDiagnostics.VITE_HUB_B0023({
    message: nitroOptIn
      ? `[vitehub] vite-hub/nuxt needs Nitro 3. This app runs Nuxt ${version} with Nitro 2. If the nitro package is missing, run pnpm add nitro. If it is already listed, remove any configuration that forces Nitro 2.`
      : `[vitehub] vite-hub/nuxt needs Nitro 3, which runs on Nuxt 4.7 with the nitro package, or on Nuxt 5. This app runs Nuxt ${version}. Upgrade Nuxt and add Nitro 3: pnpm add nuxt@^4.7.0 nitro`,
  })
}

const viteHubNuxtModule: ViteHubNuxtModule = async function viteHubNuxtModule(inlineOptions, nuxtInstance): Promise<void> {
  const runner = resolveBuildRunner()
  if (runner) throw viteHubErrorDiagnostics.VITE_HUB_RUNNER_NUXT({ runner })
  if (!nuxtInstance) return
  // SAFETY: Nuxt supplies this module callback with its instance; NuxtLike describes only the members this integration uses.
  const nuxt = nuxtInstance as NuxtLike
  assertSupportedNuxt(nuxt)
  if (nuxt.hook) {
    Reflect.apply(nuxt.hook, nuxt, ["doctor:extendExtensions", (entries: string[]) => {
      entries.push(doctorExtensionEntry)
    }])
  }

  const rootDir = nuxt.options.rootDir || process.cwd()
  const configFile = nuxtConfigFiles.get(nuxt) ?? loadVitehubConfig(rootDir)
  nuxtConfigFiles.delete(nuxt)
  if (configFile.file) (nuxt.options.watch ??= []).push(configFile.file.replaceAll("\\", "/"))
  const layered = layerViteHubOptions(configFile.file, [["file", configFile.options], ["nuxt.config", nuxt.options.vitehub], ["inline", inlineOptions]])
  const configuredModuleOptions: ViteHubNuxtOptions = layered.options
  assertViteHubOptions(configuredModuleOptions, "the `vitehub` options of nuxt.config.ts")
  if (configuredModuleOptions.ui !== false) await installViteHubUIRuntime(nuxt)
  const moduleOptions = { ...configuredModuleOptions, host: resolveNuxtBuildHost(configuredModuleOptions.host, nuxt.options.nitro) }
  const viteRoot = resolve(rootDir, typeof nuxt.options.vite?.root === "string" ? nuxt.options.vite.root : rootDir)
  const discoveryProject = resolveNuxtCmsDiscoveryProject(nuxt.options, viteRoot)
  const { projectRoot } = discoveryProject
  const options = markCmsStoreFeaturesResolved(withConnectionsDatabase(withDataDir(resolveCmsStoreFeatures(withWebPush(withAnalytics(withComments(resolveDefinitionFeatures({
    ...moduleOptions,
    console: moduleOptions.console === false ? false : resolveConsoleOptions(moduleOptions.console),
  } as ViteHubOptions, discoveryProject)))), discoveryProject))))
  const consoleOptions = resolveConsoleOptions(options.console, nuxt.options.dev && !nuxt.options.vitehubCliDiscovery && !nuxt.options._prepare)
  const plan = resolveDeploymentPlan(moduleOptions.host)
  const configuredDatabase = options.database === true ? {} : options.database
  const databaseDefinitionRoot = configuredDatabase ? resolveViteHubProjectRoot(rootDir, { projectRoot: configuredDatabase.projectRoot }) : rootDir
  const databaseDefinitionDirs = configuredDatabase && configuredDatabase.projectRoot === undefined ? discoveryProject.serverDirs : undefined
  const workersBuildsName = process.env.WRANGLER_CI_OVERRIDE_NAME
  const database = plan.host === "cloudflare" && configuredDatabase
    ? withCloudflareD1Default(
      configuredDatabase,
      resolveCloudflareNames(resolveDeploymentIdentity(viteRoot, options.name, workersBuildsName), projectRoot, workersBuildsName).resourceScope,
      () => usesOnlyPostgresDatabases(databaseDefinitionRoot, databaseDefinitionDirs, configuredDatabase),
      explicitWranglerD1Bindings(nuxt.options.nitro, readProjectWranglerConfig(viteRoot)),
      !requireOptionalOwner(ownerModules.databaseConfig, "database").discoverDatabaseDefinitions(databaseDefinitionRoot, { serverDirs: databaseDefinitionDirs }).length,
    )
    : options.database
  const journalDatabaseRoot = options.database && options.database !== true && options.database.projectRoot !== undefined
    ? rootDir
    : projectRoot
  const agentJournal = options.agent && options.agent !== true ? options.agent.invocations : undefined
  let startupJournalKey: string | undefined
  /**
   * In Nuxt, an explicit Database root is relative to rootDir, and replayed Vite plugins can change the Database.
   * A production build resolves the D1 binding of the default journal here and hands it to the Agent Invocations Vite
   * plugin, so the plugin writes the same binding when the Vite build runs its config hook again.
   */
  const writeNuxtAgentJournal = async (database: typeof options.database, databaseRoot: string) => {
    if (!options.agent || nuxt.options.dev || nuxt.options.vitehubCliDiscovery || !isDefaultAgentJournal(agentJournal)) return
    const definitions = { implicitDefault: true, provisionRoot: viteRoot, root: databaseRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) }
    const d1Binding = agentJournal?.databaseUrl ? undefined : defaultDatabaseD1Binding(plan.host, database, definitions)
    assertAgentInvocationsRetention(agentJournal?.retention, { d1: d1Binding }, agentJournal?.databaseUrl)
    if (!nuxt.options._prepare) assertAgentInvocationsUrl(plan.host, agentJournal?.databaseUrl)
    ;(nuxt.options.vite as Record<string, unknown>)[VITEHUB_AGENT_JOURNAL_STORE] = { d1: d1Binding }
    const libsql = defaultJournalNeedsLibsql({ build: true, databaseUrl: agentJournal?.databaseUrl, host: plan.host })
    const journalOptions = { build: !nuxt.options.dev, database: Boolean(options.database), d1Binding, default: agentJournal, libsql, projectRoot, stateUrl: agentJournalStateUrl(options) }
    const key = serializeComparableValue(journalOptions)
    if (key === undefined || key !== startupJournalKey) await writeAgentInvocationsNitroPlugin(journalOptions, viteHubNitroCodeDir(viteConfig))
    startupJournalKey = key
    return hasAgentDefinitions(projectRoot, definitions.serverDirs) ? cloudflareAgentJournalHint(plan.host, d1Binding, agentJournal?.databaseUrl) : undefined
  }
  const nitro = (nuxt.options.nitro ??= {})
  const nitroPreset = plan.host === "deno" ? "deno-server" : plan.nitroPreset
  if (typeof nitro.preset === "string" && normalizeNitroPreset(nitro.preset) !== nitroPreset) {
    throw viteHubErrorDiagnostics.VITE_HUB_B0009({ message: "[vitehub] vitehub host " + JSON.stringify(plan.host) + " conflicts with the effective Nitro preset " + JSON.stringify(nitro.preset) + "." })
  }
  nitro.preset = nitroPreset
  if (options.realtime) {
    const features = (nitro.features ??= {}) as Record<string, unknown>
    features.websocket = true
  }
  if (plan.host === "cloudflare") {
    const cloudflare: Record<string, unknown> = isRecord(nitro.cloudflare) ? nitro.cloudflare : {}
    nitro.cloudflare = cloudflare
    cloudflare.deployConfig ??= true
    const wasm: Record<string, unknown> = isRecord(nitro.wasm) ? nitro.wasm : {}
    nitro.wasm = wasm
    wasm.lazy ??= true
    if (!nuxt.options.dev) {
      nitro.exportConditions = cloudflareExportConditions(nitro.exportConditions)
      if (nuxt.hook) {
        Reflect.apply(nuxt.hook, nuxt, ["nitro:init", (instance: {
          options: { baseURL?: string, cloudflare?: unknown, viteHubMarkdownPages?: boolean, dev?: boolean, handlers?: unknown[], output: { serverDir: string }, publicAssets?: Array<{ baseURL?: string, fallthrough?: boolean }>, rootDir?: string }
          routing?: { sync?: () => void }
          hooks: { hook: (name: string, callback: () => Promise<void>) => void }
        }) => {
          let workerRulesOverride: unknown[] | undefined
          instance.hooks.hook("build:before", async () => {
            if (instance.options.dev) return
            const handler = join(projectRoot, ".vitehub/nitro/cloudflare-assets.mjs")
            const routing = resolveCloudflareRunWorkerFirst(instance.options, rootDir, resolveRedirectsPolicy(options.redirects))
            workerRulesOverride = routing.workerRulesOverride
            const { runWorkerFirst, htmlHandling } = routing
            if (runWorkerFirst === false) {
              if (Array.isArray(instance.options.handlers)) {
                const nextHandlers = instance.options.handlers.filter(entry => !(isRecord(entry) && entry.handler === handler))
                if (nextHandlers.length !== instance.options.handlers.length) { instance.options.handlers = nextHandlers; instance.routing?.sync?.() }
              }
              return
            }
            await writeCloudflareAssetsMiddleware(projectRoot, runWorkerFirst, typeof instance.options.baseURL === "string" ? instance.options.baseURL : nuxt.options.app?.baseURL, htmlHandling)
          })
          instance.hooks.hook("compiled", async () => {
            if (instance.options.dev) return
            await finalizeCloudflareDeployment(instance.options.rootDir ?? rootDir, instance.options.output.serverDir, workerRulesOverride)
          })
        }])
      }
    }
    if (nuxt.options.dev) {
      const devServer = (nitro.devServer ??= {}) as Record<string, unknown>
      devServer.runner ??= process.env.NITRO_DEV_RUNNER || "node-worker"
    }
  }
  nuxt.options.vite ??= {}
  nuxt.options.vite.root ??= rootDir
  const viteBuild = (nuxt.options.vite.build ??= {})
  const rolldownExperimental = ((viteBuild.rolldownOptions ??= {}).experimental ??= {})
  rolldownExperimental.lazyBarrel ??= true
  const configuredDatabaseDiscoveryRoot = configuredProjectRoot(rootDir, options.database)
  const effectiveBlob = consoleOptions ? options.blob : false
  const explicitBlob = explicitBlobOption(effectiveBlob)
  const consoleBlobEnabled = Boolean(effectiveBlob) && (plan.services.blob.supported || explicitBlob)
  const resolvedConsoleBlob = consoleBlobEnabled
    ? requireOptionalOwner(ownerModules.blobVite, "blob").resolveBlobViteConfig(effectiveBlob === true ? undefined : effectiveBlob, { hosting: plan.nitroPreset }).blob
    : false
  const consoleBlobStores = resolvedConsoleBlob
    ? Object.keys(resolvedConsoleBlob.stores || { default: resolvedConsoleBlob.store })
    : []
  const effectiveKV = options.kv
  const effectiveQueue = options.queue
  const consoleSections = resolveConsoleSectionIds({
    ...options,
    env: options.env !== false,
    blob: consoleBlobEnabled,
    kv: effectiveKV,
    queue: effectiveQueue,
    sandbox: { tasks: resolveSandboxTaskDriver(options.sandbox?.tasks, plan) !== undefined },
  })
  if (nuxt.options.dev) consoleSections.splice(0, consoleSections.length, ...insertConsoleSection(consoleSections, "setup"))
  const runtimeCapabilityImports = {
    blob: consoleBlobEnabled ? "vite-hub/blob" : false,
    connections: options.connections ? generatedModules.connectionsAgent : false,
    console: consoleOptions ? generatedModules.consoleAgent : false,
    db: options.database ? "@vite-hub/database/runtime/registry" : false,
    i18n: options.i18n ? "vite-hub/i18n/server" : false,
    realtime: options.realtime ? "vite-hub/realtime/agent" : false,
    ...ownerModules.emailVite && options.email ? { email: "vite-hub/email" } : {},
    ...ownerModules.kvVite ? { kv: "vite-hub/kv" } : {},
  } satisfies Record<string, false | string>
  const consoleInvocationRootState: ConsoleInvocationRootState = {}
  const consoleInvokeEnabled = consoleOptions ? consoleOptions.invoke ?? Boolean(nuxt.options.dev) : false
  let generatedConsoleAppPath: string | undefined
  let consoleWorkflowConfigResolved = false
  let refreshResolvedConsoleApp: (() => Promise<void>) | undefined
  const effectiveAuth = options.auth
  const flagsFiles = { projectRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) }
  const readDefinitionFiles = () => ({
    flags: ownerModules.flagsVite?.usesFlags(flagsFiles) ?? false,
    payments: ownerModules.paymentsVite?.usesPayments(discoveryProject) ?? false,
    quotas: ownerModules.quotasVite?.findQuotasFile(projectRoot, flagsFiles.serverDirs) !== undefined,
    search: ownerModules.searchVite?.usesSearch(flagsFiles) ?? false,
  })
  const definitionFiles = readDefinitionFiles()
  if (nuxt.options.dev) {
    const definitionWatchDirs = [...new Set([...(flagsFiles.serverDirs ?? ["server"]).map(dir => normalizeWatchDir(resolve(projectRoot, dir))), ...(discoveryProject.serverDirs ?? ["server"]).map(dir => normalizeWatchDir(resolve(discoveryProject.projectRoot, dir)))])]
    const definitionWatchBaseRoots = [...new Set([projectRoot, rootDir, ...(nuxt.options.srcDir ? [resolve(rootDir, nuxt.options.srcDir)] : [])])]
    const isDefinitionWatchPath = (watchPath: string): boolean => !watchPath || (isAbsolute(watchPath)
      ? definitionWatchDirs.some(dir => isNormalizedPathInside(resolve(watchPath).replaceAll("\\", "/"), dir))
      : definitionWatchBaseRoots.some(base => definitionWatchDirs.some(dir => isNormalizedPathInside(resolve(base, watchPath).replaceAll("\\", "/"), dir))))
    onNuxtBuilderWatch(nuxt, async (event, path) => {
      if ((event !== "add" && event !== "unlink") || !isDefinitionWatchPath(path)) return
      const next = readDefinitionFiles()
      if (next.flags !== definitionFiles.flags || next.payments !== definitionFiles.payments || next.quotas !== definitionFiles.quotas || next.search !== definitionFiles.search) await nuxt.callHook?.("restart")
    })
  }
  const serverAutoImports = resolveViteHubServerImports({
    ...options,
    auth: effectiveAuth,
    blob: options.blob && (plan.services.blob.supported || explicitBlobOption(options.blob)),
    env: options.env !== false,
    flags: definitionFiles.flags,
    kv: effectiveKV,
    payments: definitionFiles.payments,
    queue: effectiveQueue && plan.services.queue.supported,
    quotas: Boolean(options.database) && definitionFiles.quotas,
    sandbox: resolveSandboxTaskDriver(options.sandbox?.tasks, plan) !== undefined,
    search: definitionFiles.search,
    seo: Boolean(options.seo?.sitemap),
    source: true,
    workflow: Boolean(options.workflow),
  })
  if (nuxtServerAutoImportsEnabled(nuxt.options)) {
    const { installNuxtServerAutoImports } = await import("./internal/nuxt-server-auto-imports.ts")
    // SAFETY: Nuxt passes the module its instance, which provides the hook and ignore options used here.
    installNuxtServerAutoImports(nuxtInstance as Parameters<typeof installNuxtServerAutoImports>[0], serverAutoImports)
  }
  let consoleHasPrimaryAuth = false;
  let consoleAccess: ConsoleAccessBuild | undefined
  if (consoleOptions && !nuxt.options.vitehubCliDiscovery) {
    const appAuth = effectiveAuth
      ? requireOptionalOwner(ownerModules.authVite, "auth").resolveAuthViteConfig(undefined, viteRoot, discoveryProject)
      : undefined;
    consoleHasPrimaryAuth = Boolean(appAuth);
    const authIndex = consoleSections.indexOf("auth");
    if (!appAuth && authIndex !== -1) consoleSections.splice(authIndex, 1);
    if (appAuth && authIndex === -1) consoleSections.push("auth");
    assertConsoleAccess(consoleOptions, { auth: appAuth })
    consoleAccess = resolveConsoleAccessBuild(consoleOptions, { root: rootDir })
    if (!nuxt.options.dev && !nuxt.options._prepare) assertConsoleProductionAuth(consoleOptions)
  }
  const consoleSiteAccess = resolveConsoleSiteAccess(options.comments, { projectRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) })
  const consoleHostedComments = options.console !== undefined && resolveConsoleHostedComments(options.comments, { projectRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) })
  let consoleDocumentEditors: boolean | undefined
  let consoleRateLimitConfig: ResolvedConfig | undefined
  let nitroScanDirs = resolveNuxtNitroScanDirs(nuxt.options)
  let consoleDevServer: ViteDevServer | undefined
  if (consoleOptions && nuxt.options.dev) nuxt.hook?.("vite:serverCreated", (server) => { consoleDevServer = server })
  const writeNuxtConsoleApp = async (file: string, catalog: ConsoleBuildCatalog) => {
    const appModule: ConsoleAppModuleOptions = {
      file,
      projectRoot,
      name: options.name,
      sections: consoleSections,
      catalog,
      blobStores: consoleBlobStores,
      invoke: consoleInvokeEnabled,
      active: () => !consoleInvocationRootState.closed,
      access: consoleAccess,
      runtimeCapabilityImports: resolveConsoleRuntimeCapabilityImports(runtimeCapabilityImports, replayPlugins),
      development: nuxt.options.dev === true,
      target: { host: { name: plan.host, preset: nitroPreset }, framework: { name: "nuxt", version: nuxt._version } },
      site: options.console !== undefined && consoleSiteAccess,
    }
    consoleDocumentEditors = consoleAppModuleHasDocumentEditors(appModule)
    if (await writeConsoleAppModule(appModule) && consoleDevServer) reloadGeneratedServerModule(consoleDevServer, file)
  }
  const viteConfig = nuxt.options.vite as UserConfig & {
    vitehubNuxtBuild?: boolean
    [VITEHUB_GENERATED_ROOT]?: string
    [VITEHUB_NITRO_CONFIG_CONTEXT]?: true
    [VITEHUB_NITRO_SCAN_DIRS]?: string[]
    [VITEHUB_NUXT_HINTS]?: true
    [VITEHUB_PREPARE]?: true
    [VITEHUB_PROJECT_ROOT]?: string
    [VITEHUB_SERVER_DIRS]?: string[]
    [VITEHUB_APP_BASE_URL]?: string
  }
  viteConfig.vitehubNuxtBuild = !nuxt.options.dev
  const secondaryProjectRoots = [...new Set([
    ...configuredProjectRoots(options, rootDir, viteRoot),
    ...(options.connections ? [viteRoot] : []),
  ])].filter(root => root !== projectRoot)
  const typesEntry = join(projectRoot, ".vitehub/types.d.ts")
  const generatedTypes = [
    relative(nuxt.options.buildDir, typesEntry),
    ...(effectiveQueue ? [relative(nuxt.options.buildDir, join(projectRoot, ".vitehub/queue.d.ts"))] : []),
    ...secondaryProjectRoots
      .map(root => relative(nuxt.options.buildDir, join(root, ".vitehub/**/*.d.ts"))),
  ]
  const generatedData = secondaryProjectRoots
    .map(root => relative(nuxt.options.buildDir, join(root, ".vitehub/data/**/*.d.ts")))
  const consolePages = join(projectRoot, "console")
  const hasConsolePages = existsSync(consolePages)
  const typeOptions = hasConsolePages ? { projectRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) } : { projectRoot }
  addTypeScriptDefaults(nuxt.options, hasConsolePages ? [...generatedTypes, relative(nuxt.options.buildDir, join(consolePages, "**/*.vue"))] : generatedTypes, generatedData)
  addTypeScriptDefaults(nuxt.options, generatedTypes, generatedData, "sharedTsConfig")
  nuxt.hook?.("ready", () => {
    nuxt.hook?.("prepare:types", ({ sharedReferences, serverReferences, tsConfig, sharedTsConfig }) => {
      serverReferences?.push({ path: typesEntry })
      const typesDir = nuxt.options.typesDir || nuxt.options.buildDir
      sharedReferences?.push({ path: join(typesDir, "types/server-imports.d.ts") })
      for (const [alias, targets] of Object.entries(tsConfig.compilerOptions?.paths ?? {})) {
        if (alias === "#imports/server" || alias.startsWith("#internal/server-imports/")) {
          const paths = ((sharedTsConfig.compilerOptions ??= {}).paths ??= {})
          paths[alias] ??= targets
        }
      }
    })
  })
  addTypeScriptDefaults((nuxt.options.nitro ??= {}), generatedTypes, generatedData)
  if (plan.host === "cloudflare") {
    const hasWorkerTypes = isPackageInstalled("@cloudflare/workers-types")
    const appTypes = { path: hasWorkerTypes ? cloudflareAppTypes : cloudflareWorkersDeclaration }
    const serverTypes = { path: hasWorkerTypes ? cloudflareTypes : cloudflareWorkersDeclaration }
    nuxt.hook?.("prepare:types", ({ references, sharedReferences, serverReferences, tsConfig, sharedTsConfig }) => {
      references.push(appTypes)
      sharedReferences?.push(appTypes)
      serverReferences?.push(serverTypes)
      if (hasWorkerTypes) {
        for (const config of [tsConfig, sharedTsConfig]) {
          const paths = ((config.compilerOptions ??= {}).paths ??= {})
          paths["cloudflare:workers"] ??= [cloudflareAppTypes]
        }
      }
    })
  }
  if (database) {
    const { hubDatabase: hubDatabaseNuxt } = requireOptionalOwner(await importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/nuxt")), options.connections ? "connections" : "database")
    await hubDatabaseNuxt(database === true ? {} : { ...database })(undefined, nuxt)
  }
  const resolvedNuxtDatabase = getResolvedFeatureOptions<typeof options.database>(viteConfig, "database")
  const journalDatabase = database && database !== true && database.driver === "cloudflare"
    && resolvedNuxtDatabase && resolvedNuxtDatabase !== true && resolvedNuxtDatabase.driver === "cloudflare"
    ? { ...database, binding: resolvedNuxtDatabase.binding, databaseId: resolvedNuxtDatabase.databaseId }
    : database
  await writeNuxtAgentJournal(journalDatabase, journalDatabaseRoot)

  const installedPlugins = flattenPlugins(viteHubPlugins(markCmsStoreFeaturesResolved({
    ...options,
    ...(effectiveKV !== undefined ? { kv: effectiveKV } : {}),
  } as ViteHubOptions), true, discoveryProject.layerAliases))
    .filter(plugin => !isIncludedNitroPlugin(plugin))
    .filter(plugin => !(options.database && plugin.name === "@vite-hub/database/vite"))
    .filter(plugin => !consoleOptions || !["vite-hub/console", "vite-hub/console-invocation-root"].includes(plugin.name))
    .filter(plugin => plugin.name !== staleChunkReloadPluginName)
  const plugins = [
    ...installedPlugins.filter(plugin => plugin.name !== "vite-hub/deployment-output"),
    configFilePlugin(withDefaultHost(layered, moduleOptions.host), false),
    ...(nuxt.options.vitehubCliDiscovery ? [{
      name: "vite-hub/deployment-inspect",
      vitehub: {
        inspect: () => {
          // SAFETY: Nuxt's Nitro options use the public rootDir and output.dir configuration contract.
          const nitro = nuxt.options.nitro as { rootDir?: string, output?: { dir?: string } } | undefined
          return { providerOutput: describeDeploymentPlanOutput(plan, resolve(nitro?.rootDir ?? rootDir), nitro?.output?.dir) }
        },
      },
    }] : []),
    ...(consoleOptions ? [{
      name: "vite-hub/console-operations",
      vitehub: { operations: () => consoleOperationContributions(() => consoleSections, () => ({
        databaseDiscoveryRoot: configuredDatabaseDiscoveryRoot,
        discoveryRoot: viteRoot,
        plugins: nuxt.options.vite?.plugins,
        projectRoot,
        serverDirs: resolveNuxtServerDirs(nuxt.options),
      })) },
    }] : []),
    ...(consoleOptions && options.agent ? [consoleInvocationRootPlugin(consoleInvocationRootState)] : []),
  ]
  const existing = withoutDeploymentOutput(
    Array.isArray(nuxt.options.vite?.plugins) ? nuxt.options.vite.plugins : [],
  )
  const existingPluginsByName = new Map(
    flattenPlugins(existing)
      .filter(plugin => plugin.name)
      .map(plugin => [plugin.name, plugin]),
  )
  const replayPlugins = [
    ...installedPlugins.map(plugin => existingPluginsByName.get(plugin.name) || plugin),
    ...flattenPlugins(existing).filter(plugin =>
      (plugin.name.startsWith("@vite-hub/") || plugin.name.startsWith("vite-hub/"))
      && !plugins.some(candidate => candidate.name === plugin.name),
    ),
  ]
  const bundlePlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/bundle/vite") as BundleVitePlugin | undefined
  if (bundlePlugin && !nuxt.options.dev) {
    nuxt.hook?.("build:before", () => { bundlePlugin.api.startBuild() })
    let routerOptions: { files: Array<{ path: string, optional?: boolean }> } | undefined
    nuxt.hook?.("pages:routerOptions", (context) => { routerOptions = context })
    nuxt.hook?.("app:templatesGenerated", (app) => {
      const customOptions = routerOptions?.files.find(file => !file.optional)
      const layoutComponent = app.components.find(component => component.pascalName === "NuxtLayout")?.filePath
      bundlePlugin.api.setRoutes(customOptions ? [] : nuxtPageRoutes(app.pages ?? [], layoutComponent ? app.layouts : {}, layoutComponent), {
        sensitive: nuxt.options.router?.options?.sensitive ?? true,
        strict: nuxt.options.router?.options?.strict ?? false,
        ...(customOptions ? { unavailable: `Custom router options (${customOptions.path}) can change routes or matching at runtime.` } : {}),
      })
    })
  }
  // SAFETY: The plugin name identifies the ViteHub SEO plugin and its public page API.
  const seoPlugin = replayPlugins.find(plugin => plugin.name === "vite-hub/seo") as (Plugin & { api: { setPages(paths: readonly string[]): Promise<void> } }) | undefined
  if (seoPlugin) nuxt.hook?.("app:templatesGenerated", app => seoPlugin.api.setPages(nuxtPageRoutes(app.pages ?? []).filter(route => !route.unavailable).map(route => route.path)))
  // SAFETY: The plugin name identifies the Comments plugin and its public component registry API.
  const commentsPlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/comments/vite") as CommentsVitePlugin | undefined
  if (commentsPlugin) {
    nuxt.hook?.("app:templatesGenerated", app => commentsPlugin.api.setComponents(app.components))
  }
  const retainedKVPlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/kv/vite")
  const envPlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/env/vite") as Plugin & {
    api?: {
      prepareTypes?: (declarations: EnvDeclarations | undefined, viteRoot: string, owner?: ViteHubGeneratedOwner) => Promise<void>
      resolveDeclarations?: (config: object) => EnvDeclarations | undefined
      resolveProjectRoot?: (viteRoot: string) => string
    }
  } | undefined
  if (envPlugin) {
    for (const plugin of replayPlugins) deploymentOutputEnvPluginHandler(plugin)?.(envPlugin)
  }
  const generatedOwner = viteHubGeneratedOwner(nuxt.options)
  const emailPluginCandidate: unknown = replayPlugins.find(plugin => plugin.name === "@vite-hub/email/vite")
  // SAFETY: The plugin name identifies the ViteHub Email plugin and its public preparation API.
  const emailPlugin = emailPluginCandidate as
    | (Plugin & {
        api?: {
          prepareTypes?: (options: {
            materialize?: boolean
            projectRoot: string
            serverDirs?: string[]
            vue?: { pluginOptions?: Record<string, unknown>, alias?: NonNullable<UserConfig["resolve"]>["alias"] }
          }) => Promise<Record<string, string>>
        }
      })
    | undefined
  const prepareEmailTemplates = (materialize: boolean) => emailPlugin?.api?.prepareTypes?.({
    materialize,
    projectRoot,
    serverDirs: resolveNuxtServerDirs(nuxt.options),
    vue: { pluginOptions: nuxt.options.vite?.vue, alias: mergeConfig({ resolve: { alias: nuxt.options.alias } }, { resolve: nuxt.options.vite?.resolve }).resolve.alias },
  })
  nuxt.hook?.("build:before", async () => {
    if (!nuxt.options._prepare && !nuxt.options.vitehubCliDiscovery) await prepareEmailTemplates(true)
  })
  const emailCleanupCandidate: unknown = replayPlugins.find(
    plugin => plugin.name === "@vite-hub/email/optional-peer-resolver",
  )
  // SAFETY: The plugin name identifies the ViteHub Email cleanup plugin preparation API.
  const emailCleanupPlugin = emailCleanupCandidate as
    | (Plugin & {
        api?: { prepareTypes?: (root: string) => Promise<void> }
      })
    | undefined
  // SAFETY: The plugin name identifies the ViteHub Source plugin and its public preparation API.
  const sourcePlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/source/vite") as Plugin & {
    api?: {
      onGeneratedHandlersChanged?: (
        listener: (handlers: GeneratedSourceHandler[]) => Promise<void> | void,
        options?: { handlesHostRestart?: boolean, projectRoot?: string },
      ) => () => void
      prepareSources?: (options: {
        projectRoot: string
        serverDirs?: string[]
      }) => Promise<GeneratedSourceHandler[]>
    }
  } | undefined
  // SAFETY: The plugin name identifies the Connections preparation API.
  const connectionsPlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/connections/vite" || plugin.name === "@vite-hub/connections/types-cleanup") as Plugin & {
    api?: { prepareTypes?: (options: { projectRoot: string, serverDirs?: string[] }) => Promise<void> }
  } | undefined
  const typesPlugin = replayPlugins.find(plugin => plugin.name === "vite-hub/types") as Plugin & {
    api?: {
      prepareTypes?: (options: { projectRoot: string, serverDirs?: string[] }) => Promise<void>
      setPrepareSources?: (prepareSources: ((options: {
        projectRoot: string
        serverDirs?: string[]
      }) => Promise<GeneratedSourceHandler[]>) | undefined) => void
    }
  } | undefined
  const setupServerDirs = resolveNuxtServerDirs(nuxt.options)
  const [, initialEnvDeclarationsKey, emailTemplatePathsResult, , generatedSourceHandlersResult] = await Promise.all([
    commentsPlugin?.api.setComponents([]),
    options.env !== false && generatedOwner === "app" && envPlugin?.api?.prepareTypes
      ? (async () => { const declarations = envPlugin.api!.resolveDeclarations?.(viteConfig); await envPlugin.api!.prepareTypes!(declarations, viteRoot, generatedOwner); return serializeComparableValue(declarations) })()
      : undefined,
    prepareEmailTemplates(false),
    !emailPlugin ? emailCleanupPlugin?.api?.prepareTypes?.(projectRoot) : undefined,
    sourcePlugin?.api?.prepareSources?.({ projectRoot, serverDirs: setupServerDirs }),
    connectionsPlugin?.api?.prepareTypes?.({ projectRoot: viteRoot, serverDirs: setupServerDirs }),
    options.agent ? requireOptionalOwner(ownerModules.agentVite, "agent").writeAgentNameTypes({ projectRoot, rootDir: viteRoot, serverDirs: discoveryProject.serverDirs }) : undefined,
  ])
  let startupEnvDeclarationsKey: string | undefined = initialEnvDeclarationsKey
  const emailTemplatePaths = emailTemplatePathsResult ?? {}
  let generatedSourceHandlers = generatedSourceHandlersResult ?? []
  let generatedSourceRestart = Promise.resolve()
  let generatedSourceRestartClosed = false
  const removeGeneratedHandlersListener = sourcePlugin?.api?.onGeneratedHandlersChanged?.((handlers: GeneratedSourceHandler[]) => {
    const restart = generatedSourceRestart.then(async () => {
      if (generatedSourceRestartClosed) return
      const previousHandlers = generatedSourceHandlers
      generatedSourceHandlers = handlers
      try {
        await typesPlugin?.api?.prepareTypes?.(typeOptions)
        if (generatedSourceRestartClosed) return
        await nuxt.callHook?.("restart")
      }
      catch (error) {
        generatedSourceHandlers = previousHandlers
        throw error
      }
    })
    generatedSourceRestart = restart.catch(() => {})
    return restart
  }, { handlesHostRestart: true, projectRoot })
  if (removeGeneratedHandlersListener) {
    nuxt.hook?.("close", async () => {
      generatedSourceRestartClosed = true
      removeGeneratedHandlersListener()
    })
  }
  if (nuxt.options.dev && !nuxt.options.vitehubCliDiscovery) publishNuxtDevServer(nuxt, consoleAccess)
  typesPlugin?.api?.setPrepareSources?.(sourcePlugin?.api?.prepareSources)
  await typesPlugin?.api?.prepareTypes?.(typeOptions)
  const typesSnapshotRoots = [projectRoot, ...secondaryProjectRoots]
  let startupTypesSnapshot = !hasConsolePages && typesPlugin?.api?.prepareTypes ? await snapshotGeneratedTypeFileNames(typesSnapshotRoots) : undefined

  const consoleUrl = resolveConsoleUrl(consoleOptions)
  const consoleUrlDefine = consoleUrl === undefined ? {} : { __VITEHUB_CONSOLE_URL__: JSON.stringify(consoleUrl) }
  viteConfig.define = {
    ...viteConfig.define,
    __VITEHUB_APP_BASE_URL__: JSON.stringify(nuxt.options.app?.baseURL || "/"),
    ...consoleUrlDefine,
  }
  const generatedRoot = join(nuxt.options.buildDir, "vitehub")
  viteConfig[VITEHUB_GENERATED_ROOT] = generatedRoot
  viteConfig[VITEHUB_NITRO_CONFIG_CONTEXT] = true
  viteConfig[VITEHUB_NUXT_HINTS] = true
  const hints: ViteHubHintsConfig = { root: projectRoot, [VITEHUB_PROJECT_ROOT]: projectRoot, command: nuxt.options.dev ? "serve" : "build" }
  let replayHints: Parameters<typeof reportViteHubHint>[1][] = []
  const startHints = () => {
    if (!nuxt.options._prepare && !nuxt.options.vitehubCliDiscovery) startViteHubHints(hints, nuxt)
  }
  nuxt.hook?.("build:before", startHints)
  nuxt.hook?.("nitro:build:before", () => {
    if (nuxt.options._prepare || nuxt.options.vitehubCliDiscovery) return
    startHints()
    for (const hint of replayHints) reportViteHubHint(hints, hint)
  })
  viteConfig[VITEHUB_PROJECT_ROOT] = projectRoot
  viteConfig[VITEHUB_APP_BASE_URL] = nuxt.options.app?.baseURL || "/"
  const viteServerDirs = resolveNuxtServerDirs(nuxt.options)
  if (viteServerDirs) viteConfig[VITEHUB_SERVER_DIRS] = viteServerDirs
  if (nitroScanDirs) viteConfig[VITEHUB_NITRO_SCAN_DIRS] = nitroScanDirs
  const nuxtViteHubPlugins = plugins.map(plugin => existingPluginsByName.get(plugin.name) || plugin)
  const consolePluginDiscovery = nuxtConsolePluginDiscovery(nuxtViteHubPlugins, () => refreshResolvedConsoleApp?.())
  nuxt.options.vite.plugins = [
    ...nuxtViteHubPlugins,
    ...filterPluginOptions(existing, plugin => !plugins.some(candidate => candidate.name === plugin.name)),
  ]
  if (consoleOptions && !nuxt.options.vitehubCliDiscovery && !nuxt.options._prepare) nuxt.options.vite.plugins.push(consolePluginDiscovery.plugin)
  const configuredEnvProjectRootOption = options.env && typeof options.env === "object"
    ? options.env.projectRoot
    : undefined
  const configuredEnvProjectRoot = configuredEnvProjectRootOption
    ? resolve(viteRoot, configuredEnvProjectRootOption)
    : undefined
  const envProjectRoot = envPlugin?.api?.resolveProjectRoot?.(viteRoot) ?? configuredEnvProjectRoot ?? projectRoot
  if (envPlugin?.api?.resolveProjectRoot && configuredEnvProjectRoot) {
    if (configuredEnvProjectRoot !== envProjectRoot) {
      throw viteHubErrorDiagnostics.VITE_HUB_B0011({ message: `[vitehub] Env projectRoot ${JSON.stringify(configuredEnvProjectRootOption)} conflicts with the installed Env Vite plugin.` })
    }
  }
  const generatedAliases: Record<string, string> = {
    ...(options.env === false ? {} : createEnvImportAliases({ projectRoot: envProjectRoot })),
    ...(!nuxt.options.dev ? Object.fromEntries(Object.entries(emailTemplatePaths).map(([name, path]) => [
        `#vitehub/emails/${name}`,
        path,
      ])) : {}),
    ...(emailPlugin && !nuxt.options.dev
      ? { "#vitehub/emails": join(projectRoot, ".vitehub/email/templates") }
      : {}),
  }
  nuxt.hook?.("modules:done", () => {
    nuxt.hook?.("nitro:config", async (config) => {
      const alias = isRecord(config.alias) ? config.alias : undefined
      if (typeof alias?.h3 !== "string") return
      const manifest = findPackageJSON(pathToFileURL(alias.h3), import.meta.url)
      const pkg: unknown = manifest ? JSON.parse(readFileSync(manifest, "utf8")) : undefined
      if (isRecord(pkg) && pkg.name === "h3" && typeof pkg.version === "string" && pkg.version.startsWith("1.")) delete alias.h3
    })
  })
  const nitro3ExternalLists = new WeakMap<object, readonly unknown[]>()
  let generatedFiles: Array<{ path: string, contents: Buffer, mtime: number }> | undefined
  let startupConsoleEntrySections: ConsoleSectionId[] | undefined
  let startupConsoleEntryServerDirsKey: string | undefined
  let startupConsoleDiscoveryKey: string | undefined
  const computeStartupConsoleDiscoveryKey = (params: { blobStores: readonly string[], databaseDiscoveryRoot: string | undefined, plugins?: readonly unknown[], rateLimitDiscoveryRoot: string | undefined, rateLimitScanDirs: readonly string[] | undefined, rateLimitServerDirs: readonly string[] | undefined, sections: readonly ConsoleSectionId[], serverDirs: readonly string[] | undefined }): string | undefined =>
    params.sections.includes("rate-limits") || hasConsoleDiscoveryPlugin(params.plugins)
      ? undefined
      : serializeComparableValue({ access: consoleAccess, blobStores: params.blobStores, contentImportBase: "vite-hub/content", databaseDiscoveryRoot: params.databaseDiscoveryRoot, development: nuxt.options.dev === true, generatedApp: generatedConsoleAppPath ?? resolveGeneratedConsoleApp(projectRoot, nuxt.options.dev === true), invoke: consoleInvokeEnabled, name: options.name, projectRoot, queueDiscoveryRoot: rootDir, rateLimitDiscoveryRoot: params.rateLimitDiscoveryRoot, rateLimitScanDirs: params.rateLimitScanDirs, rateLimitServerDirs: params.rateLimitServerDirs, root: viteRoot, runtimeCapabilityImports: resolveConsoleRuntimeCapabilityImports(runtimeCapabilityImports, replayPlugins), scheduleDiscoveryRoot: configuredProjectRoot(viteRoot, options.schedule), sections: params.sections, serverDirs: params.serverDirs, site: options.console !== undefined && consoleSiteAccess, workflowDiscoveryRoot: rootDir, workspaceDiscoveryRoot: configuredProjectRoot(viteRoot, options.workspace) })
  const restoreGeneratedFiles = async (replacedByCache: boolean) => {
    if (!generatedFiles) return
    if (replacedByCache) await rm(generatedRoot, { force: true, recursive: true })
    await mapWithLimit([...new Set(generatedFiles.map(({ path }) => dirname(path)))], 32, dir => mkdir(dir, { recursive: true }))
    await mapWithLimit(generatedFiles, 32, async ({ path, contents, mtime }) => { await writeFile(path, contents); await utimes(path, mtime, mtime) })
    generatedFiles = undefined
  }
  nuxt.hook?.("build:before", () => restoreGeneratedFiles(false))
  nuxt.hook?.("nitro:build:before", () => restoreGeneratedFiles(true))
  nuxt.hook?.("nitro:config", async (config) => {
    if (config.compatibilityDate === undefined && nuxt.options._layers?.some(layer => layer.config?.compatibilityDate !== undefined)) config.compatibilityDate = nuxt.options.compatibilityDate
    if (consoleUrl !== undefined) config.replace = { ...isRecord(config.replace) ? config.replace : {}, ...consoleUrlDefine }
    const previousExternalList = nitro3ExternalLists.get(config)
    if (previousExternalList && config.noExternals === previousExternalList) config.noExternals = false
    const incomingNoExternals = config.noExternals
    const nextHints: typeof replayHints = []
    const { config: replayConfig, plugins: nitroPlugins, hasReplayedDatabaseDiscoveryRoot, replayedDatabaseDiscoveryRoot } = await applyNitroConfig(replayPlugins, config, nuxt, projectRoot, hint => nextHints.push(hint))
    nitroScanDirs = replayConfig[VITEHUB_NITRO_SCAN_DIRS]
    if (nitroScanDirs) viteConfig[VITEHUB_NITRO_SCAN_DIRS] = nitroScanDirs
    consoleRateLimitConfig = asReplayResolvedConfig(Object.assign({}, replayConfig, { command: nuxt.options.dev ? "serve" : "build" }))
    let envTypesUpdated = false
    if (options.env !== false && envPlugin?.api?.prepareTypes) {
      const replayedEnvDeclarations = envPlugin.api.resolveDeclarations?.(replayConfig)
      const replayedEnvDeclarationsKey = serializeComparableValue(replayedEnvDeclarations)
      if (startupEnvDeclarationsKey === undefined || replayedEnvDeclarationsKey === undefined || replayedEnvDeclarationsKey !== startupEnvDeclarationsKey) {
        await envPlugin.api.prepareTypes(replayedEnvDeclarations, viteRoot, generatedOwner)
        envTypesUpdated = true
      }
    }
    startupEnvDeclarationsKey = undefined
    if (typesPlugin?.api?.prepareTypes) {
      const afterReplayTypesSnapshot = !envTypesUpdated && startupTypesSnapshot !== undefined && !existsSync(consolePages) ? await snapshotGeneratedTypeFileNames(typesSnapshotRoots) : undefined
      if (envTypesUpdated || startupTypesSnapshot === undefined || afterReplayTypesSnapshot === undefined || afterReplayTypesSnapshot !== startupTypesSnapshot) await typesPlugin.api.prepareTypes(typeOptions)
    }
    startupTypesSnapshot = undefined
    consoleWorkflowConfigResolved = true
    const replayedDatabase = hasReplayedDatabaseDiscoveryRoot ? getResolvedFeatureOptions<typeof options.database>(replayConfig, "database") ?? journalDatabase : journalDatabase
    if (plan.host === "cloudflare") {
      const nextJournalDatabase = replayedDatabase && replayedDatabase !== true && hasReplayedDatabaseDiscoveryRoot ? { ...replayedDatabase, projectRoot: replayedDatabaseDiscoveryRoot } : replayedDatabase
      const nextJournalDatabaseRoot = hasReplayedDatabaseDiscoveryRoot ? projectRoot : journalDatabaseRoot
      const journalHint = await writeNuxtAgentJournal(nextJournalDatabase, nextJournalDatabaseRoot)
      if (journalHint) nextHints.push(journalHint)
    }
    startupJournalKey = undefined
    replayHints = nextHints
    if (consoleOptions) {
      const resolvedKV = resolvedKVFromPlugin(retainedKVPlugin, effectiveKV)
      const replayedBlob = getResolvedFeatureOptions<ViteHubOptions["blob"]>(replayConfig, "blob") ?? effectiveBlob
      const replayedBlobEnabled = Boolean(replayedBlob) && (plan.services.blob.supported || Boolean(replayedBlob && replayedBlob !== true && ("driver" in replayedBlob || "stores" in replayedBlob)))
      const resolvedReplayedBlob = replayedBlobEnabled ? requireOptionalOwner(ownerModules.blobVite, "blob").resolveBlobViteConfig(replayedBlob === true ? undefined : replayedBlob, { hosting: plan.nitroPreset }).blob : false
      const resolvedSections = resolveConsoleSectionIds({
        ...options, auth: consoleHasPrimaryAuth, env: options.env !== false, blob: replayedBlobEnabled,
        database: getResolvedFeatureOptions(replayConfig, "database") ?? options.database, email: options.email, kv: resolvedKV,
        queue: effectiveQueue === false ? false : effectiveQueue === undefined ? undefined : getResolvedFeatureOptions(replayConfig, "queue") ?? effectiveQueue,
        sandbox: { tasks: Boolean(getResolvedFeatureOptions(replayConfig, "sandbox") ?? options.sandbox?.tasks) && resolveSandboxTaskDriver(options.sandbox?.tasks, plan) !== undefined },
        workspace: options.workspace, workflow: options.workflow,
      })
      const currentServerDirs = resolveNuxtServerDirs(nuxt.options)
      const entrySections = startupConsoleEntrySections !== undefined && serializeComparableValue(currentServerDirs) === startupConsoleEntryServerDirsKey
        ? startupConsoleEntrySections
        : await discoverConsoleEntrySections({ discoveryRoot: viteRoot, projectRoot, serverDirs: currentServerDirs })
      startupConsoleEntrySections = undefined
      startupConsoleEntryServerDirsKey = undefined
      consoleSections.splice(0, consoleSections.length, ...new Set([...resolvedSections, ...entrySections]))
      if (nuxt.options.dev) consoleSections.splice(0, consoleSections.length, ...insertConsoleSection(consoleSections, "setup"))
      consoleBlobStores.splice(0, consoleBlobStores.length, ...(resolvedReplayedBlob ? Object.keys(resolvedReplayedBlob.stores || { default: resolvedReplayedBlob.store }) : []))
      installConsoleSections(projectRoot, consoleSections)
      installConsoleProjectName(projectRoot, resolveConsoleProjectName(projectRoot, options.name))
      addConsoleRpcHandler(config, consoleRuntimeRoot, undefined, { siteAccess: consoleSiteAccess, hostedComments: consoleHostedComments })
      if (!nuxt.options.vitehubCliDiscovery) {
        const resolvedDatabaseDiscoveryRoot = hasReplayedDatabaseDiscoveryRoot ? replayedDatabaseDiscoveryRoot : configuredDatabaseDiscoveryRoot
        const resolvedRateLimitDiscoveryRoot = configuredProjectRoot(viteRoot, getResolvedFeatureOptions(replayConfig, "rateLimit") ?? options.rateLimit)
        const resolvedRateLimitScanDirs = configuredScanDirs(getResolvedFeatureOptions(replayConfig, "rateLimit") ?? options.rateLimit)
        refreshResolvedConsoleApp = serializeConsoleRefresh(async () => {
          const consoleCatalog = await discoverConsoleBuildCatalog({
            contentImportBase: "vite-hub/content", databaseDiscoveryRoot: resolvedDatabaseDiscoveryRoot, discoveryRoot: viteRoot,
            operationResolution: { alias: nuxt.options.alias, root: viteRoot }, plugins: consolePluginDiscovery.plugins ?? nitroPlugins,
            projectRoot, queueDiscoveryRoot: rootDir, rateLimitConfig: consoleRateLimitConfig, rateLimitDiscoveryRoot: resolvedRateLimitDiscoveryRoot,
            rateLimitScanDirs: resolvedRateLimitScanDirs, rateLimitServerDirs: nitroScanDirs, sections: consoleSections,
            scheduleDiscoveryRoot: configuredProjectRoot(viteRoot, options.schedule), serverDirs: resolveNuxtServerDirs(nuxt.options),
            workspaceDiscoveryRoot: configuredProjectRoot(viteRoot, options.workspace), workflowDiscoveryRoot: rootDir,
          })
          await writeNuxtConsoleApp(generatedConsoleAppPath ?? resolveGeneratedConsoleApp(projectRoot, nuxt.options.dev === true), consoleCatalog)
        })
        const resolvedConsoleDiscoveryKey = computeStartupConsoleDiscoveryKey({ blobStores: consoleBlobStores, databaseDiscoveryRoot: resolvedDatabaseDiscoveryRoot, plugins: consolePluginDiscovery.plugins ?? nitroPlugins, rateLimitDiscoveryRoot: resolvedRateLimitDiscoveryRoot, rateLimitScanDirs: resolvedRateLimitScanDirs, rateLimitServerDirs: nitroScanDirs, sections: consoleSections, serverDirs: currentServerDirs })
        if (startupConsoleDiscoveryKey === undefined || resolvedConsoleDiscoveryKey === undefined || resolvedConsoleDiscoveryKey !== startupConsoleDiscoveryKey) await refreshResolvedConsoleApp()
        startupConsoleDiscoveryKey = undefined
      }
    }
    Object.assign(config, mergeGeneratedSourceNitroConfig(config, generatedSourceHandlers))
    addNoExternals(config, [join(projectRoot, ".vitehub"), h3RuntimeRoot, ...linkedViteHubPackageRoots(projectRoot)])
    if (incomingNoExternals === false && Array.isArray(config.noExternals)) nitro3ExternalLists.set(config, config.noExternals)
    else nitro3ExternalLists.delete(config)
    if (!nuxt.options.experimental?.nitroViteEnvironment) {
      installNitroRuntimeResolvers(config, replayPlugins, {
        root: replayConfig.root || viteRoot,
        projectRoot: rootDir,
        serverDirs: resolveNuxtServerDirs(nuxt.options),
      })
      await installNitroViteImports(config, rootDir)
    }
    normalizeGeneratedNitroPlugins(config, projectRoot)
    installNitroBuildPlugins(config, [join(projectRoot, ".vitehub"), generatedRoot], nuxt.options.dev === true && plan.host === "cloudflare", consoleSections, !nuxt.options.dev, () => nuxt.options.dev ? consoleDocumentEditorSectionIds.length > 0 : consoleDocumentEditors, nuxt.options.dev === true)
    if (plan.host === "cloudflare") {
      if (!nuxt.options.dev) {
        config.viteHubCloudflareAssets = true
        const handler = await writeCloudflareAssetsMiddleware(
          projectRoot,
          true,
          typeof config.baseURL === "string" ? config.baseURL : nuxt.options.app?.baseURL,
        );
        const handlers = Array.isArray(config.handlers) ? config.handlers : [];
        if (!handlers.some((entry) => isRecord(entry) && entry.handler === handler))
          config.handlers = [...handlers, { handler, route: "/**", middleware: true }];
      }
      const cloudflare = (config.cloudflare ??= {}) as Record<string, unknown>;
      applyCloudflareNodeCompatOptOut(cloudflare, typeof config.rootDir === "string" ? config.rootDir : rootDir)
    }
    if (emailPlugin && nuxt.options.dev) {
      installEmailTemplateResolver(config, join(projectRoot, ".vitehub/email/templates"))
    }
    const alias = (config.alias ??= {}) as Record<string, string>
    if (nuxt.options.dev && plan.host === "cloudflare") await writeCloudflareDevShims(nuxt.options.buildDir, alias)
    for (const [name, path] of Object.entries(generatedAliases)) alias[name] ??= path
    const kv = resolvedKVFromPlugin(retainedKVPlugin, effectiveKV)
    if (!kv) {
      const virtual = (config.virtual ??= {}) as Record<string, string>
      if (virtual["#vitehub/kv/config"] === undefined || virtual["#vitehub/kv/config"] === disabledKVConfigModule) {
        virtual["#vitehub/kv/config"] = disabledKVConfigModule
        const disabledConfig = join(projectRoot, ".vitehub/nuxt/disabled-kv-config.mjs")
        await writeFileIfChanged(disabledConfig, disabledKVConfigModule)
        alias["#vitehub/kv/config"] ??= disabledConfig
      }
    }
    if (!hasUpstashStore(kv)) alias[upstashDriverSpecifier] ??= disabledUpstashDriver
    if (!hasRedisStore(kv)) alias[redisDriverSpecifier] ??= disabledRedisDriver
    if (!nuxt.options.dev) {
      const entries = await readdir(generatedRoot, { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return []
        throw error
      })
      generatedFiles = await mapWithLimit(entries.filter(entry => entry.isFile()), 32, async (entry) => {
        const path = join(entry.parentPath, entry.name)
        const [contents, info] = await Promise.all([readFile(path), stat(path)])
        return { path, contents, mtime: info.mtimeMs / 1000 }
      })
    }
  })
  if (options.agent) {
    addNuxtVueImports(nuxt, "vite-hub/agent/vue", agentVueComposables)
    prebundleNuxtClientModule(nuxt.options.vite, "vite-hub/agent/vue")
  }
  addNuxtVueImports(nuxt, "vite-hub/source/client", ["useCollection"])
  if (options.observability && options.observability !== true && options.observability.browserErrors) await installBrowserErrorsNuxt(nuxt, projectRoot)
  if (options.analytics && (options.analytics === true || options.analytics.pageviews !== false)) await addAnalyticsPlugin(nuxt, projectRoot)
  await installStaleChunkReloadNuxt(nuxt, projectRoot)
  if (isPackageInstalled("@vite-hub/choices")) addNuxtVueImports(nuxt, "vite-hub/choices/vue", ["useChoices"])
  if (isPackageInstalled("@vite-hub/compress")) addNuxtVueImports(nuxt, "vite-hub/compress/vue", ["useUrlState"])
  if (definitionFiles.flags) {
    addNuxtVueImports(nuxt, "vite-hub/flags/vue", ["refreshFlags", "useFlags"])
    await addFlagsPlugins(nuxt, projectRoot, { auth: Boolean(effectiveAuth) })
  }
  if (isPackageInstalled("@vite-hub/forms")) {
    addNuxtVueImports(nuxt, "vite-hub/forms/vue", ["useFormAction"])
    if (isPackageInstalled("@formisch/vue")) addNuxtVueImports(nuxt, "vite-hub/forms/formisch", ["useFormSubmit"])
  }
  if (options.device !== false && isPackageInstalled("@vite-hub/device")) {
    addNuxtVueImports(nuxt, "vite-hub/device/vue", ["useStoredData", "useStoredFetch"])
    addNuxtVueImports(nuxt, "vite-hub/device", ["setDeviceAccount", "clearDevice", "inspectDevice"])
    await addDevicePlugin(nuxt, projectRoot, { version: options.device?.version, auth: Boolean(effectiveAuth) && options.device?.account !== false })
  }
  if (options.webContainer) await addWebContainerBoundaryPlugin(nuxt, projectRoot, options.webContainer.routes)
  if (isPackageInstalled("@vite-hub/sync")) addNuxtVueImports(nuxt, "vite-hub/sync/vue", ["useAdjacentQueries", "useDelivery", "useDraft", "createLocalCache"])
  if (isPackageInstalled("@vite-hub/sync") && hasSyncDirectory(projectRoot, resolveNuxtServerDirs(nuxt.options))) {
    addNuxtVueImports(nuxt, "vite-hub/sync/vue", ["useSync"])
    addNuxtVueImports(nuxt, "vite-hub/sync/client", ["clearSync"])
    if (effectiveAuth) await addSyncSignOutPlugin(nuxt, projectRoot)
  }
  if (nuxt.options.dev && isPackageInstalled("@vite-hub/sync")) restartOnSyncDefinitions(nuxt, projectRoot)
  if (options.i18n) {
    await requireOptionalOwner(ownerModules.i18nNuxt, "i18n").installI18nNuxt({ options: { plugins: (nuxt.options.plugins ??= []) } }, { importBase: "vite-hub/i18n", nitroMajorVersion: 3, projectRoot })
    addNuxtVueImports(nuxt, "vite-hub/i18n/vue", ["useLocale"])
  }
  if (effectiveAuth) {
    const envOptions = options.env || {}
    const { default: hubAuthNuxt } = requireOptionalOwner(await importOptionalOwner("@vite-hub/auth", () => import("@vite-hub/auth/nuxt")), "auth")
    hubAuthNuxt({
      auth: effectiveAuth === true ? undefined : effectiveAuth,
      env: options.env === false
        ? false
        : { projectRoot: envOptions.projectRoot },
      importsFrom: "vite-hub/auth/vue",
      nitro: false,
    }, nuxt)
  }
  const nuxtAlias = (nuxt.options.alias ??= {})
  const nitroAlias = ((nuxt.options.nitro ??= {}).alias ??= {}) as Record<string, string>
  if (emailPlugin && nuxt.options.dev) {
    installEmailTemplateResolver(nuxt.options.nitro, join(projectRoot, ".vitehub/email/templates"))
  }
  for (const [name, path] of Object.entries(generatedAliases)) {
    nuxtAlias[name] ??= path
    nitroAlias[name] ??= path
  }
  if (options.blob) addNuxtVueImports(nuxt, "vite-hub/blob/vue", ["useMultipartUpload", "useUpload"])
  if (options.realtime) {
    addNuxtVueImports(nuxt, "vite-hub/realtime", ["defineRealtime"])
    addNuxtVueImports(nuxt, "vite-hub/realtime/vue", ["useRealtimeTiptap"])
    prebundleNuxtClientModule(nuxt.options.vite, "vite-hub/realtime/vue")
    prebundleNuxtClientModule(nuxt.options.vite, "@vite-hub/realtime > yjs")
  }
  if (consoleOptions) {
    const initialConsoleServerDirs = resolveNuxtServerDirs(nuxt.options)
    const initialRateLimitDiscoveryRoot = configuredProjectRoot(viteRoot, options.rateLimit)
    const initialRateLimitScanDirs = configuredScanDirs(options.rateLimit)
    const consoleInstalled = await installConsole({
      nuxt, projectRoot, name: options.name, sections: consoleSections, siteAccess: consoleSiteAccess, hostedComments: consoleHostedComments,
      discovery: { contentImportBase: "vite-hub/content", databaseDiscoveryRoot: configuredDatabaseDiscoveryRoot, discoveryRoot: viteRoot, operationResolution: { alias: nuxt.options.alias, root: viteRoot }, get plugins() { return consolePluginDiscovery.plugins }, queueDiscoveryRoot: rootDir, get rateLimitConfig() { return consoleRateLimitConfig }, rateLimitDiscoveryRoot: initialRateLimitDiscoveryRoot, rateLimitScanDirs: initialRateLimitScanDirs, get rateLimitServerDirs() { return nitroScanDirs }, scheduleDiscoveryRoot: configuredProjectRoot(viteRoot, options.schedule), serverDirs: initialConsoleServerDirs, workflowDiscoveryRoot: rootDir, workspaceDiscoveryRoot: configuredProjectRoot(viteRoot, options.workspace) },
      writeGeneratedApp: !nuxt.options.vitehubCliDiscovery, canDiscoverDefinitions: () => consoleWorkflowConfigResolved, refreshResolvedApp: () => refreshResolvedConsoleApp?.(), access: consoleAccess, writeApp: writeNuxtConsoleApp,
    })
    generatedConsoleAppPath = consoleInstalled.app
    startupConsoleEntrySections = consoleInstalled.discoveredEntrySections
    startupConsoleEntryServerDirsKey = serializeComparableValue(initialConsoleServerDirs)
    startupConsoleDiscoveryKey = consoleInstalled.fullDiscoveryCompleted ? computeStartupConsoleDiscoveryKey({ blobStores: consoleBlobStores, databaseDiscoveryRoot: configuredDatabaseDiscoveryRoot, plugins: consolePluginDiscovery.plugins, rateLimitDiscoveryRoot: initialRateLimitDiscoveryRoot, rateLimitScanDirs: initialRateLimitScanDirs, rateLimitServerDirs: nitroScanDirs, sections: consoleSections, serverDirs: initialConsoleServerDirs }) : undefined
  }
  const transpile = nuxt.options.build?.transpile
  if (transpile) {
    const index = transpile.length
    nuxt.hook?.("modules:done", () => {
      if (transpile[index] === "vite-hub")
        transpile[index] = /(?:^|[\\/]node_modules[\\/])vite-hub(?:[\\/](?!(?:.*[\\/])?node_modules[\\/])|$)/
    })
  }
}

viteHubNuxtModule.getMeta = async () => ({
  compatibility: { server: "nitro3" },
  configKey: "vitehub",
  name: "vite-hub/nuxt",
})

const nuxtConfigFiles = new WeakMap<object, ReturnType<typeof loadVitehubConfig>>()

viteHubNuxtModule.getModuleDependencies = async (nuxtInstance) => {
  startPackageChecks()
  // SAFETY: Nuxt passes its instance to `getModuleDependencies`; NuxtDependencyContext describes only the options read here.
  const nuxt = nuxtInstance as NuxtDependencyContext | undefined
  const nuxtOptions = nuxt?.options
  const file = nuxt && nuxtOptions ? nuxtConfigFiles.get(nuxt) ?? loadVitehubConfig(nuxtOptions.rootDir || process.cwd()) : undefined
  if (nuxt && file) nuxtConfigFiles.set(nuxt, file)
  const inline = nuxtOptions?.modules?.find(entry => Array.isArray(entry) && (entry[0] === "vite-hub/nuxt" || entry[0] === viteHubNuxtModule))
  const { options } = layerViteHubOptions(file?.file, [["file", file?.options], ["nuxt.config", nuxtOptions?.vitehub], ["inline", Array.isArray(inline) ? inline[1] : undefined]])
  const image = nuxtImageProviderDependency({ ...nuxtOptions, vitehub: options })
  const [content, ui] = await Promise.all([
    resolveNuxtContentDatabaseDependencies(nuxt, options),
    importOptionalOwner("@vite-hub/ui", () => import("@vite-hub/ui/nuxt")),
  ])
  return { ...ui?.viteHubUIIconDependencies, ...content, ...image }
}

async function resolveNuxtContentDatabaseDependencies(nuxtInstance: NuxtDependencyContext | undefined, configured: ViteHubOptions) {
  const nuxtOptions = nuxtInstance?.options
  if (!nuxtOptions || nuxtOptions.dev) return {}
  if (resolveNuxtBuildHost(configured.host, nuxtOptions.nitro) === "cloudflare") return {}
  const project = resolveNuxtCmsDiscoveryProject(nuxtOptions)
  const { database } = withConnectionsDatabase(resolveCmsStoreFeatures(withWebPush(withAnalytics(withComments(configured))), project))
  if (!database || (database !== true && database.driver !== undefined)) return {}
  const owner = await importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/nuxt"))
  return owner?.hubDatabase(database === true ? {} : { ...database }).getModuleDependencies(nuxtInstance) ?? {}
}

function resolveNuxtBuildHost(host: ViteHubNuxtOptions["host"], nitro: Record<string, unknown> | undefined) {
  const preset = nitro?.preset
  return resolveBuildHost(host ?? hostFromNitroPreset(typeof preset === "string" ? preset : undefined))
}

export default viteHubNuxtModule

function prebundleNuxtClientModule(vite: { optimizeDeps?: { include?: string[] } }, id: string): void {
  const include = ((vite.optimizeDeps ??= {}).include ??= [])
  if (!include.includes(id)) include.push(id)
}
