import { agentJournalStateUrl, defaultDatabaseD1Binding, withComments, withConnectionsDatabase, withDataDir } from "./storage-config.ts"
import { assertAgentInvocationsRetention, assertAgentInvocationsUrl, cloudflareAgentJournalHint, defaultJournalNeedsLibsql, VITEHUB_AGENT_JOURNAL_STORE, writeAgentInvocationsNitroPlugin } from "./agent-invocations-vite.ts"
import { isDefaultAgentJournal } from "./agent-invocations-setting.ts"
import { invariant } from "@vite-hub/internal/invariant"
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { findPackageJSON } from "node:module"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { findNearestFile } from "pkg-types"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { addViteHubDevPeerDevHandler, addViteHubDevPeerUpgradeSigner, type ViteHubDevPeerUpgradeServer } from "@vite-hub/internal/dev-peer"
import { addNuxtVueImports, getResolvedFeatureOptions, resolveNuxtServerDirs, resolveViteHubProjectRoot, VITEHUB_APP_BASE_URL, VITEHUB_GENERATED_ROOT, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PREPARE, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS, viteHubGeneratedOwner, type NuxtServerDirOptions, type NuxtVueImportContext, type ViteHubGeneratedOwner } from "@vite-hub/internal/build/vite"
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
import { hostFromNitroPreset, normalizeNitroPreset, resolveBuildHost, resolveDeploymentPlan } from "@vite-hub/internal/deployment"
import { cloudflareExportConditions } from "./deployment.ts"
import { isPlainObject as isRecord } from "@vite-hub/internal/object"
import { nuxtPageRoutes } from "@vite-hub/bundle/vite"
import { createEnvImportAliases } from "@vite-hub/env/vite"
import { mergeGeneratedSourceNitroConfig, type GeneratedSourceHandler } from "@vite-hub/source/vite"
import { createLogger, mergeConfig } from "vite"

import { isIncludedNitroPlugin } from "@vite-hub/internal/build/included-nitro-registry"
import { applyCloudflareNodeCompatOptOut, cloudflareResourceScope, resolveCloudflareNames, resolveDeploymentIdentity, resolveSandboxTaskDriver, viteHubPlugins, type ViteHubOptions } from "./plugins.ts"
import { installBrowserErrorsNuxt } from "./browser-errors-vite.ts"
import { installStaleChunkReloadNuxt, staleChunkReloadPluginName } from "./stale-chunk-reload.ts"
import { markCmsPresetFeaturesResolved, resolveCmsPresetFeatures } from "./internal/cms-preset-features.ts"
import { resolveDefinitionFeatures } from "./internal/definition-features.ts"
import { disabledKVConfigModule, disabledRedisDriver, disabledUpstashDriver, hasRedisStore, hasUpstashStore, redisDriverSpecifier, upstashDriverSpecifier } from "./internal/kv-runtime.ts"
import { consoleDevAccessNotice } from "./console/dev-access-notice.ts"
import { importOptionalOwner, isPackageInstalled, requireOptionalOwner, startPackageChecks } from "./internal/optional-owners.ts"
import { nuxtImageProviderDependency } from "./internal/nuxt-image.ts"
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
import { serializeConsoleRefresh } from "./console/refresh.ts"
import { assertConsoleAccess, assertConsoleProductionAuth, resolveConsoleOptions, resolveConsoleUrl, consoleInvocationRootPlugin, consoleAppModuleId, consoleOperationContributions, resolveConsoleAccessBuild, resolveGeneratedConsoleApp, type ConsoleInvocationRootState } from "./console/vite.ts"

import type { BundleVitePlugin, NuxtPageLike } from "@vite-hub/bundle/vite"
import type { DatabaseNuxtIntegrationOptions } from "@vite-hub/database"
import type { CommentsVitePlugin } from "@vite-hub/comments/vite"
import type { EnvDeclarations } from "@vite-hub/env"
import type { resolveKVViteConfig } from "@vite-hub/kv/vite"
import type { WorkflowVitePlugin } from "@vite-hub/workflow/vite"
import type { ConfigEnv, HookHandler, Plugin, PluginOption, ResolvedConfig, UserConfig } from "vite"
import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { assertViteHubOptionKeys } from "./removed-options.ts"
import { nuxtServerAutoImportsEnabled, resolveViteHubServerImports } from "./nuxt-server-imports.ts"

const doctorExtensionEntry = fileURLToPath(new URL("./doctor", import.meta.url))
const consoleRuntimeRoot = fileURLToPath(new URL("./console/runtime", import.meta.url))

type ViteHubNuxtOptions = Omit<ViteHubOptions, "database"> & {
  database?: boolean | Exclude<DatabaseNuxtIntegrationOptions, false>
}

/** True when the app names a Blob driver or stores, which works on hosts without a default Blob store. */
function explicitBlobOption(value: ViteHubOptions["blob"]): boolean {
  return Boolean(value && value !== true && ("driver" in value || "stores" in value))
}

function configuredProjectRoot(root: string, value: unknown): string | undefined {
  return value && typeof value === "object" && "projectRoot" in value && typeof value.projectRoot === "string"
    ? resolve(root, value.projectRoot)
    : undefined
}

function configuredProjectRootOption(value: unknown): string | undefined {
  return value && typeof value === "object" && "projectRoot" in value && typeof value.projectRoot === "string"
    ? value.projectRoot
    : undefined
}

async function writeCloudflareAssetsMiddleware(projectRoot: string): Promise<string> {
  const file = join(projectRoot, ".vitehub/nitro/cloudflare-assets.mjs");
  await writeFileIfChanged(
    file,
    [
      'import { defineHandler } from "nitro"',
      "export default defineHandler(async event => {",
      "  const request = event.req",
      '  if (request.method !== "GET" && request.method !== "HEAD") return',
      "  const assets = request.runtime?.cloudflare?.env.ASSETS",
      "  if (!assets) return",
      "  const response = await assets.fetch(request)",
      "  if (response.status !== 404) return response",
      "})",
      "",
    ].join("\n"),
  );
  return file;
}

function configuredScanDirs(value: unknown): string[] | undefined {
  return value && typeof value === "object" && "scanDirs" in value && Array.isArray(value.scanDirs)
    ? value.scanDirs.filter((entry): entry is string => typeof entry === "string")
    : undefined
}

/**
 * Tell `vitehub` commands where `nuxt dev` listens: `.vitehub/dev-server.json` in the root, removed when Nuxt closes.
 * Nuxt runs Vite in middleware mode, so the Vite plugin cannot see the listener.
 */
function publishNuxtDevServer(nuxt: NuxtLike): void {
  const root = resolve(nuxt.options.rootDir || process.cwd())
  nuxt.hook?.("listen", (_server, listener) => {
    try {
      const url = new URL(listener.url)
      url.pathname = nuxt.options.app?.baseURL || "/"
      writeViteHubDevServerFile(root, { root, url: url.href })
    }
    catch {
      // A read-only root only means commands must pass --url.
    }
  })
  nuxt.hook?.("close", async () => {
    try {
      removeViteHubDevServerFile(root)
    }
    catch {
      // The file is advisory.
    }
  })
}

type NuxtTypeReference = { path: string } | { types: string }
type NuxtTypeConfig = { compilerOptions?: { paths?: Record<string, string[]> } }
type NuxtPrepareTypesContext = {
  references: NuxtTypeReference[]
  sharedReferences?: NuxtTypeReference[]
  serverReferences?: NuxtTypeReference[]
  tsConfig: NuxtTypeConfig
  sharedTsConfig: NuxtTypeConfig
}

type NuxtLike = {
  /** The installed Nuxt version, such as `5.0.0-2611052317-a04317f`. */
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
    (name: "listen", callback: (server: unknown, listener: { url: string }) => void): void
    (name: "build:before" | "modules:done" | "nitro:build:before", callback: () => void): void
    (name: "prepare:types", callback: (context: NuxtPrepareTypesContext) => void): void
    (name: "imports:context", callback: (context: NuxtVueImportContext) => Promise<void>): void
  }
  options: {
    _installedModules?: Array<{ meta: { name?: string } }>
    _layers?: NuxtServerDirOptions["_layers"]
    _nitroMajor?: number
    /** True for `nuxt prepare`, which loads Nuxt with `dev: false` and writes types without a build. */
    _prepare?: boolean
    alias?: Record<string, string>
    app?: {
      baseURL?: string
    }
    build?: { transpile?: Array<string | RegExp | ((context: never) => unknown)> }
    buildDir: string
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

/**
 * `nuxt dev` with the Cloudflare preset runs the server on Node, where ViteHub aliases `cloudflare:workers` and
 * `cloudflare:email` to Node stubs. ViteHub's generated Nitro plugins list those schemes as external for the Worker
 * build, and the bundler asks `external` before it applies aliases, so the dev bundle would keep an import that Node
 * cannot load.
 */
const nitroCloudflareWorkersDev = {
  name: "vite-hub/nitro-cloudflare-workers-dev",
  options(options: { external?: RollupExternal }) {
    const external = options.external
    return { ...options, external: (id: string, importer: string | undefined, isResolved: boolean) => isCloudflareDevShim(id) ? false : isExternalId(external, id, importer, isResolved) }
  },
}

/**
 * Keep ViteHub's own `h3` imports on H3 2. Nuxt's Nitro v2 compatibility layer resolves `h3` to an H3 1 shim for
 * server code that it marks as legacy.
 */
function nitroViteHubH3(generatedRoots: string[]) {
  const roots = generatedRoots.map(root => `${root.replaceAll("\\", "/").replace(/\/+$/, "")}/`)
  const owners = new Map<string, boolean>()
  return {
    name: "vite-hub/nitro-h3",
    resolveId(id: string, importer?: string) {
      if (!/^h3(?:\/|$)/.test(id) || !importer) return
      const path = importer.split("?", 1)[0]!.replaceAll("\\", "/")
      if (!roots.some(root => path.startsWith(root))) {
        const directory = dirname(path)
        let owned = owners.get(directory)
        if (owned === undefined) {
          try {
            const manifest = findPackageJSON(pathToFileURL(path), import.meta.url)
            const pkg: unknown = manifest ? JSON.parse(readFileSync(manifest, "utf8")) : undefined
            // A ViteHub package that lists h3 only for development, such as the `@vite-hub/docs` Nuxt module, writes
            // its handlers for the host's Nitro through `#imports`, so they keep the host's H3.
            const hostH3 = isRecord(pkg) && isRecord(pkg.devDependencies) && "h3" in pkg.devDependencies && !(isRecord(pkg.dependencies) && "h3" in pkg.dependencies)
            owned = isRecord(pkg) && !hostH3 && (pkg.name === "vite-hub" || (typeof pkg.name === "string" && pkg.name.startsWith("@vite-hub/"))
              || (pkg.name === "nitro" && typeof pkg.version === "string" && pkg.version.startsWith("3."))
              || (pkg.name === "h3" && typeof pkg.version === "string" && pkg.version.startsWith("2.")))
          }
          catch { owned = false } // Virtual modules without a package retain the host's resolution.
          owners.set(directory, owned)
        }
        if (!owned) return
      }
      return fileURLToPath(import.meta.resolve(id))
    },
  }
}

/** Node development uses request bindings without importing the production Cloudflare runtime. */
async function writeCloudflareDevShims(buildDir: string, alias: Record<string, string>): Promise<void> {
  for (const [id, shim] of Object.entries(cloudflareDevShims)) {
    if (alias[id] !== undefined) continue
    const file = join(buildDir, "vitehub", shim.file)
    await writeFileIfChanged(file, shim.source)
    alias[id] = file
  }
}

function normalizeGeneratedNitroPlugins(config: Record<string, unknown>, root: string): void {
  if (!Array.isArray(config.plugins)) return
  config.plugins = config.plugins.map(plugin => typeof plugin === "string" && /^\.vitehub[\\/]/.test(plugin) && !isAbsolute(plugin) ? resolve(root, plugin) : plugin)
}

/**
 * Put these plugins before Nitro's own resolvers, so they see generated and cache imports first. Each one goes first, so
 * in a build the Forge and Drizzle checks can see imports before Nitro resolves them.
 */
function installNitroBuildPlugins(config: Record<string, unknown>, generatedRoots: string[], dev = false, sections: readonly string[] = [], build = false, documents?: () => boolean | undefined, development?: boolean): void {
  const rollupConfig = (config.rollupConfig ??= {}) as Record<string, unknown>
  const plugins = (rollupConfig.plugins ??= []) as Array<{ name?: string }>
  for (const plugin of [nitroCacheBypass(), nitroViteHubH3(generatedRoots), nitroOptionalPeers(config), consoleOperationFeatures(sections, documents, development), ...dev ? [nitroCloudflareWorkersDev] : [], ...build ? [forgeBuildCheckPlugin(), withPrintedDiagnostics(drizzleBuildCheckPlugin())] : []]) {
    if (!plugins.some(candidate => candidate.name === plugin.name)) plugins.unshift(plugin)
  }
}

function pluginOptionHasName(option: PluginOption, name: string): boolean {
  if (Array.isArray(option)) return option.some(candidate => pluginOptionHasName(candidate, name))
  return Boolean(option && Reflect.get(Object(option), "name") === name)
}

function pluginConfigResolvedHandler(plugin: Plugin): HookHandler<NonNullable<Plugin["configResolved"]>> | undefined {
  if (typeof plugin.configResolved === "function") return plugin.configResolved
  return plugin.configResolved?.handler
}

function asReplayResolvedConfig(config: UserConfig): ResolvedConfig {
  if (config.resolve?.alias && !Array.isArray(config.resolve.alias)) {
    config.resolve = { ...config.resolve, alias: Object.entries(config.resolve.alias).map(([find, replacement]) => ({ find, replacement })) }
  }
  // SAFETY: Nitro replay has applied every Vite config hook and normalized the fields used by ViteHub runtime owners.
  if (!("logger" in config)) Object.assign(config, { logger: createLogger("silent") })
  return config as unknown as ResolvedConfig
}

async function finalizeNitroReplayPlugins(plugins: Plugin[], config: UserConfig, command: ConfigEnv["command"], nitroOnly: boolean): Promise<void> {
  // Nuxt can reuse its Vite build cache and only build Nitro. Resolve the Database owner first so consumers such as
  // KV can read its Definitions, layers, and contributions without waiting for Vite's configResolved or buildStart.
  const databaseOwners = plugins.filter(plugin => plugin.name === "@vite-hub/database/vite")
  const agentOwners = command === "build" ? plugins.filter(plugin => plugin.name === "@vite-hub/agent/vite") : []
  const consumers = plugins.filter(plugin => plugin.name !== "@vite-hub/database/vite" && replaysNitroConfigResolved(plugin.name, nitroOnly))
  const resolvedConfig = asReplayResolvedConfig(config)
  for (const plugin of [...databaseOwners, ...agentOwners, ...consumers]) {
    const configResolved = pluginConfigResolvedHandler(plugin)
    if (!configResolved) continue
    // SAFETY: Rollup supplies an opaque plugin context; the replayed hook does not read it.
    await configResolved.call({} as never, plugin.name === "@vite-hub/agent/vite" ? { ...resolvedConfig, command } : resolvedConfig)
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

/**
 * Adds the client plugin that opens `@vite-hub/device`. On a page that the server rendered, it opens the device after
 * hydration, so the first render matches the server HTML. Without server HTML, it opens the device before the app
 * mounts, so the first render shows the stored copies. With Auth, it names the account of `useUserSession()`, and
 * `signOut()` waits until the copies are gone. The plugin goes to `.vitehub/device/`, because Nuxt clears its build
 * directory after modules run.
 */
async function addDevicePlugin(nuxt: NuxtLike, projectRoot: string, options: { version: string | undefined, auth: boolean }): Promise<void> {
  const src = join(projectRoot, ".vitehub/device/nuxt-plugin.mjs")
  const open = `openDevice(${options.version === undefined ? "" : JSON.stringify({ version: options.version })})`
  // The session read, and the copies that go before `signOut()` opens the next page.
  const account = `
    const report = ([error]) => error && console.warn(error)
    const session = useUserSession()
    // A session read that failed names nobody, so an offline reload keeps the copies.
    watch(() => session.ready.value && !session.error.value ? session.user.value?.id ?? null : undefined, (account) => {
      if (account !== undefined) setDeviceAccount(account).then(report)
    }, { immediate: true, flush: "sync" })
    onSignOut(() => setDeviceAccount(null).then(report))`
  await writeFileIfChanged(src, `import { defineNuxtPlugin, watch } from "#imports"
import { openDevice, setDeviceAccount } from "vite-hub/device"
${options.auth ? `import { onSignOut, useUserSession } from "vite-hub/auth/vue"\n` : ""}
export default defineNuxtPlugin({
  name: "vitehub:device",${options.auth ? `\n  dependsOn: ["vitehub:auth"],` : ""}
  async setup(nuxtApp) {${options.auth ? account : ""}
    // Hydration does not wait for IndexedDB. A read that hydrates renders what the server rendered either way.
    if (nuxtApp.payload.serverRendered) nuxtApp.hooks.hookOnce("app:suspense:resolve", () => void ${open})
    else await ${open}
  },
})
`)
  const plugins = (nuxt.options.plugins ??= [])
  if (!plugins.some(plugin => (typeof plugin === "string" ? plugin : plugin.src) === src)) plugins.push({ src, mode: "client" })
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

/**
 * Restarts the dev server when a file of `server/sync/` comes or goes. Sync reads the folder when the server starts, for
 * the routes and the types of `useSync()`, so a new definition answers `SYNC_UNKNOWN_NAME` until a restart.
 */
function restartOnSyncDefinitions(nuxt: NuxtLike, projectRoot: string): void {
  const folders = (resolveNuxtServerDirs(nuxt.options) ?? ["server"]).map(directory => resolve(projectRoot, directory, "sync"))
  // SAFETY: Nuxt's hook overload includes builder:watch with this callback contract.
  const hookBuilderWatch = nuxt.hook as unknown as ((name: "builder:watch", callback: (event: string, path: string) => Promise<void>) => void) | undefined
  hookBuilderWatch?.("builder:watch", async (event, path) => {
    if (event !== "add" && event !== "unlink" && event !== "addDir" && event !== "unlinkDir") return
    const file = resolve(projectRoot, path)
    // Sync reads `<name>.ts`, `.mts`, `.js`, and `.mjs` files, not declarations.
    const definition = event.endsWith("Dir") ? folders.includes(file) : folders.includes(dirname(file)) && /\.m?[jt]s$/.test(file) && !file.endsWith(".d.ts")
    if (definition) await nuxt.callHook?.("restart")
  })
}

/**
 * Adds the client plugin that names the user of ViteHub Auth to Sync, and forgets the synced rows after a sign-out, so
 * the next person on the device does not see them. The queued writes stay for the account that made them, and go out
 * when it signs in again. `signOut()` waits for the plugin. The plugin goes to `.vitehub/sync/`, because Nuxt clears its
 * build directory after modules run.
 */
async function addSyncSignOutPlugin(nuxt: NuxtLike, projectRoot: string): Promise<void> {
  const src = join(projectRoot, ".vitehub/sync/nuxt-sign-out.mjs")
  await writeFileIfChanged(src, `import { defineNuxtPlugin, watch } from "#imports"
import { onSignOut, useUserSession } from "vite-hub/auth/vue"
import { clearSync, setSyncUser } from "vite-hub/sync/client"

export default defineNuxtPlugin({
  name: "vite-hub:sync-sign-out",
  dependsOn: ["vitehub:auth"],
  setup() {
    const session = useUserSession()
    // A session read that failed names nobody, so an offline reload keeps the user.
    watch(() => session.ready.value && !session.error.value ? session.user.value?.id ?? null : undefined, (id) => {
      if (id !== undefined) setSyncUser(id)
    }, { immediate: true, flush: "sync" })
    onSignOut(async () => {
      await clearSync({ keepWrites: true })
      setSyncUser(null)
    })
  },
})
`)
  const plugins = (nuxt.options.plugins ??= [])
  if (!plugins.some(plugin => (typeof plugin === "string" ? plugin : plugin.src) === src)) plugins.push({ src, mode: "client" })
}

interface NuxtConsoleInstallOptions {
  nuxt: NuxtLike
  projectRoot: string
  /** The `name` option of `vitehub`, which `project.get` reports. */
  name?: string
  sections: readonly ConsoleSectionId[]
  /** Where Console discovery reads Agents, Schedules, Databases, and contributed sections. */
  discovery: Omit<Parameters<typeof discoverConsoleBuildCatalog>[0], "projectRoot" | "sections">
  /** Write the generated app module at setup and on development changes. CLI discovery writes nothing. */
  writeGeneratedApp: boolean
  /** Whether Nitro config is resolved, so discovery can read Database and contributed section definitions. */
  canDiscoverDefinitions: () => boolean
  access?: ConsoleAccessBuild
  siteAccess: boolean
  hostedComments: boolean
  /** Writes the generated Console app module. The `nitro:config` hook writes it with the same writer. */
  writeApp: (file: string, catalog: ConsoleBuildCatalog) => Promise<void>
}

async function installConsole({
  nuxt,
  projectRoot,
  name,
  sections,
  discovery,
  writeGeneratedApp,
  canDiscoverDefinitions,
  access,
  siteAccess,
  hostedComments,
  writeApp,
}: NuxtConsoleInstallOptions): Promise<string> {
  const { discoveryRoot, serverDirs } = discovery
  const app = resolveGeneratedConsoleApp(projectRoot, nuxt.options.dev === true)
  installConsoleProjectName(projectRoot, resolveConsoleProjectName(projectRoot, name))
  if (nuxt.options.dev && nuxt.hook) {
    // Nuxt runs Nitro's app in a worker that never sees the client's address. The Nuxt process signs
    // loopback requests before Nitro forwards them.
    Reflect.apply(nuxt.hook, nuxt, ["nitro:init", (nitro: { options: { devHandlers: Array<{ handler?: unknown, route?: string }> } }) => {
      addViteHubDevPeerDevHandler(nitro.options.devHandlers)
    }])
    // WebSocket upgrades, such as Realtime rooms of the Console, skip Nitro's dev handlers. Sign them on the listener.
    Reflect.apply(nuxt.hook, nuxt, ["listen", (server: ViteHubDevPeerUpgradeServer & { address?: () => { address: string, port?: number } | string | null }) => {
      addViteHubDevPeerUpgradeSigner(server)
      const notice = consoleDevAccessNotice(access?.mode, server.address?.())
      if (notice) console.warn(notice)
    }])
  }
  const documentEditorSections = (await Promise.all(consoleDocumentEditorSectionIds.map(async (section) => {
    const entry = await consoleContributedSections.get(section)?.documents?.entry({ discoveryRoot, projectRoot, serverDirs })
    return entry ? [section] : []
  }))).flat()
  // Record table sections that an application module turns on, such as Comments with server/comments.ts.
  const entrySections = (await discoverConsoleEntrySections({ discoveryRoot, projectRoot, serverDirs })).filter(section => !sections.includes(section))
  installConsoleSections(projectRoot, [...sections, ...entrySections, ...documentEditorSections])
  const nitro = (nuxt.options.nitro ??= {}) as Parameters<typeof addConsoleRpcHandler>[0] & { alias?: Record<string, string> }
  // Nitro adds its `baseURL`, which Nuxt sets to `app.baseURL`, to every route, asset, and route rule.
  addConsoleRpcHandler(nitro, consoleRuntimeRoot, undefined, { siteAccess, hostedComments })
  nitro.alias = { ...nitro.alias, [consoleAppModuleId]: app }
  const refreshAgentDefinitions = serializeConsoleRefresh(async () => {
    const discoverySections = canDiscoverDefinitions()
      ? sections
      : sections.filter(section => section !== "databases" && !isConsoleContributedSectionId(section))
    const catalog = await discoverConsoleBuildCatalog({ ...discovery, projectRoot, sections: discoverySections })
    await writeApp(app, catalog)
  })
  if (writeGeneratedApp) await refreshAgentDefinitions()
  if (nuxt.options.dev && writeGeneratedApp) {
    // SAFETY: Nuxt's hook overload includes builder:watch with this callback contract.
    const hookBuilderWatch = nuxt.hook as unknown as ((name: "builder:watch", callback: (event: string, path: string) => Promise<void>) => void) | undefined
    hookBuilderWatch?.("builder:watch", async (_event, _path) => {
      await refreshAgentDefinitions()
    })
  }
  return app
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

function flattenPlugins(options: readonly unknown[]): Plugin[] {
  const plugins: Plugin[] = []
  for (const option of options) {
    if (Array.isArray(option)) plugins.push(...flattenPlugins(option))
    else if (option && typeof option === "object" && "name" in option) plugins.push(option as Plugin)
  }
  return plugins
}

function filterPluginOptions(
  options: readonly PluginOption[],
  keep: (plugin: Plugin) => boolean,
): PluginOption[] {
  return options.flatMap((option) => {
    if (Array.isArray(option)) {
      const nested = filterPluginOptions(option, keep)
      return nested.length > 0 ? [nested] : []
    }
    const plugin = flattenPlugins([option])[0]
    if (plugin && !keep(plugin)) return []
    return [option]
  })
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

/** Vite config hooks can replace an explicit `noExternals` boolean with a package list. Keep the boolean. */
function restoreNoExternals(config: Record<string, unknown>, incomingNoExternals: boolean | undefined): void {
  if (incomingNoExternals !== undefined) config.noExternals = incomingNoExternals
}

/**
 * A workspace links ViteHub packages from their source folders, so their real paths do not contain `@vite-hub/`.
 * Nitro loads such a package from Node, which cannot read the generated aliases.
 */
function linkedViteHubPackageRoots(projectRoot: string): string[] {
  const nodeModules = join(projectRoot, "node_modules")
  const scope = join(nodeModules, "@vite-hub")
  const links = [join(nodeModules, "vite-hub"), ...(existsSync(scope) ? readdirSync(scope).map(name => join(scope, name)) : [])]
  return links.filter(existsSync).map(link => realpathSync(link)).filter(root => !root.split(sep).includes("node_modules"))
}

const viteHubPackages = /(?:^|[\\/]node_modules[\\/])(?:vite-hub|@vite-hub[\\/][^\\/]+)(?:[\\/](?!(?:.*[\\/])?node_modules[\\/])|$)/
const viteHubPackageStrings = /^(?:vite-hub|@vite-hub\/[^/]*)$/

/**
 * Nitro reads a string entry as an unanchored path pattern, so `"vite-hub"` (which Nuxt also adds from `build.transpile`)
 * matches a project folder such as `~/vite-hub-shop`. Nitro then bundles every dependency of that app, and native packages
 * such as libSQL fail to load. Replace those strings with a pattern for the installed ViteHub packages only.
 */
function addNoExternals(config: Record<string, unknown>, entries: Array<string | RegExp>): void {
  if (config.noExternals === true) return
  const current: unknown[] = Array.isArray(config.noExternals) ? config.noExternals : []
  const kept = current.filter(entry => typeof entry !== "string" || !viteHubPackageStrings.test(entry))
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
  const environment = {
    command: nuxt.options.dev ? "serve" : "build",
    isPreview: false,
    isSsrBuild: true,
    mode: nuxt.options.vite?.mode ?? (nuxt.options.dev ? "development" : "production"),
  } as const
  const serverDirs = resolveNuxtServerDirs(nuxt.options)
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
    [VITEHUB_NUXT_HINTS]?: typeof deferHint
    [VITEHUB_PREPARE]?: true
    [VITEHUB_PROJECT_ROOT]?: string
    [VITEHUB_SERVER_DIRS]?: string[]
    [VITEHUB_APP_BASE_URL]?: string
    nitro?: Record<string, unknown>
    vitehubCliDiscovery?: true
    vitehubNodeTest?: true
  }
  config.root = resolve(nuxt.options.rootDir || process.cwd(), config.root || ".")
  // Filter command-only plugins from both lists without re-evaluating Vite's functional `apply` selection.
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
    // `nuxt prepare` replays the hooks as a build so the types match it, but it builds nothing.
    if (nuxt.options._prepare) config[VITEHUB_PREPARE] = true
    // A CLI command or the Node test runner loads the project while its dev server may run. Plugins that see these
    // flags write generated code into their own root, as they do when the CLI resolves a plain Vite config.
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
      // The Database options that this hook returned, before Vite merges them into the earlier ones.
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
        // The replayed config holds the Cloudflare provider output that the deployment output plugin composes last.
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
  await finalizeNitroReplayPlugins(plugins, config, environment.command, !nuxt.options.experimental?.nitroViteEnvironment)

  if (!nuxt.options.dev && !nuxt.options._prepare) {
    if (!nuxt.options.experimental?.nitroViteEnvironment) {
      const workflow = plugins.find(plugin => plugin.name === "@vite-hub/workflow/vite") as WorkflowVitePlugin | undefined
      workflow?.vitehub?.workflow?.prepareSeparateNitroBuild?.(asReplayResolvedConfig(config))
    }
    const rateLimit = plugins.find(plugin => plugin.name === "@vite-hub/rate-limit/vite")
    // SAFETY: The canonical Rate Limit owner exposes validation for Nitro-only builds.
    const api = rateLimit?.api as { validateNitroBuild?: (config: ResolvedConfig) => Promise<void> } | undefined
    await api?.validateNitroBuild?.(asReplayResolvedConfig(Object.assign({}, config, { command: environment.command })))
  }

  if (config.nitro) {
    installVitePluginNitroModules(config.nitro, plugins)
    Object.assign(nitroConfig, config.nitro)
    restoreNoExternals(nitroConfig, incomingNoExternals)
    config.nitro = nitroConfig
  }
  return { config, hasReplayedDatabaseDiscoveryRoot, replayedDatabaseDiscoveryRoot }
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

/** Matches Nuxt's `NuxtModule` contract, so `modules: [viteHubNuxt]` type-checks. */
type ViteHubNuxtModule = {
  (inlineOptions: Partial<ViteHubNuxtOptions> | undefined, nuxt?: unknown): Promise<void>
  getModuleDependencies: (nuxt?: unknown) => Promise<Record<string, { optional?: boolean; defaults?: Record<string, unknown>; overrides?: Record<string, unknown> }>>
  getMeta: () => Promise<{
    compatibility: { server: "nitro3" }
    configKey: "vitehub"
    name: "vite-hub/nuxt"
  }>
}

/**
 * An app that imports `vite-hub/ui` parts gets their runtime without adding `@vite-hub/ui/nuxt`: the plugin that gives
 * them Nuxt UI's Nuxt icon, their icons in the `@nuxt/icon` client bundle, the Shiki WebAssembly alias, and component
 * auto-imports. `@vite-hub/ui` owns all of them. Headless apps do not need the optional Nuxt UI peer or its module, so
 * they must not receive a plugin that imports it.
 */
async function installViteHubUIRuntime(nuxt: NuxtLike): Promise<void> {
  if (!nuxt.hook || !isPackageInstalled("@nuxt/ui")) return
  const ui = await importOptionalOwner("@vite-hub/ui", () => import("@vite-hub/ui/nuxt"))
  if (!ui) return
  const hook = nuxt.hook
  nuxt.hook("modules:done", () => {
    // The package can be present for the Console alone. Only Nuxt UI's module generates its component themes.
    // Wait until every module has installed, including modules that enable Nuxt UI after vite-hub/nuxt.
    if (!nuxt.options._installedModules?.some(({ meta }) => meta.name === "@nuxt/ui")) return
    ui.addViteHubUIRuntime({
      hook: (name, callback) => Reflect.apply(hook, nuxt, [name, callback]),
      options: {
        build: { transpile: ((nuxt.options.build ??= {}).transpile ??= []) },
        plugins: (nuxt.options.plugins ??= []),
        vite: (nuxt.options.vite ??= {}),
      },
    })
    // Auto-import the components, as the UI module did. The app still imports `@vite-hub/ui/styles.css` itself.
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Merges `inline` into `config` one leaf at a time. The inline value wins; arrays and other values are replaced. */
function mergeOptionLeaves(inline: Record<string, unknown>, config: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...config }
  for (const [key, value] of Object.entries(inline)) {
    if (value === undefined) continue
    const current = merged[key]
    merged[key] = isPlainObject(value) && isPlainObject(current) ? mergeOptionLeaves(value, current) : value
  }
  return merged
}

/**
 * Merges the inline options of a `modules` entry into the `vitehub` key of nuxt.config.ts, one leaf at a time, as in
 * `defineNuxtModule`. A top-level feature switch set to `true` turns the feature on with its defaults, so it keeps the
 * options object that the other form gives. Deeper `true` values, such as Env values, replace like any other leaf.
 */
function mergeNuxtModuleOptions(inline: unknown, config: unknown): Record<string, unknown> {
  const configured = isPlainObject(config) ? config : {}
  if (!isPlainObject(inline)) return { ...configured }
  const features = Object.fromEntries(Object.entries(inline).filter(([key, value]) => !(value === true && isPlainObject(configured[key]))))
  return mergeOptionLeaves(features, configured)
}

const viteHubNuxtModule: ViteHubNuxtModule = async function viteHubNuxtModule(inlineOptions, nuxtInstance): Promise<void> {
  if (!nuxtInstance) return
  // SAFETY: Nuxt supplies this module callback with its instance; NuxtLike describes only the members this integration uses.
  const nuxt = nuxtInstance as NuxtLike
  assertSupportedNuxt(nuxt)
  // Nuxt does not run the Vite Doctor plugin, so `vite-doctor/nuxt` receives the extension through its hook.
  if (nuxt.hook) {
    Reflect.apply(nuxt.hook, nuxt, ["doctor:extendExtensions", (entries: string[]) => {
      entries.push(doctorExtensionEntry)
    }])
  }

  await installViteHubUIRuntime(nuxt)

  const configuredModuleOptions = mergeNuxtModuleOptions(inlineOptions, nuxt.options.vitehub) as ViteHubNuxtOptions
  assertViteHubOptionKeys(configuredModuleOptions, "the `vitehub` options of nuxt.config.ts")
  const moduleOptions = { ...configuredModuleOptions, host: resolveNuxtBuildHost(configuredModuleOptions.host, nuxt.options.nitro) }
  const rootDir = nuxt.options.rootDir || process.cwd()
  const projectRoot = resolveViteHubProjectRoot(rootDir)
  const viteRoot = resolve(rootDir, typeof nuxt.options.vite?.root === "string" ? nuxt.options.vite.root : rootDir)
  const discoveryProject = { projectRoot, serverDirs: resolveNuxtServerDirs(nuxt.options), viteRoot }
  // Definition files, such as `server/auth.ts`, turn their features on, and the `cms` preset turns on Workspace,
  // Database, and Blob. Nuxt knows the root here, so resolve them once.
  const options = markCmsPresetFeaturesResolved(withConnectionsDatabase(withDataDir(resolveCmsPresetFeatures(withComments(resolveDefinitionFeatures({
    ...moduleOptions,
    // `vitehub()` reads `false` as "off" and unset as "development operation RPC only".
    console: moduleOptions.console === false ? false : resolveConsoleOptions(moduleOptions.console),
  } as ViteHubOptions, discoveryProject)), discoveryProject))))
  const consoleOptions = resolveConsoleOptions(options.console)
  const plan = resolveDeploymentPlan(moduleOptions.host)
  // Explicit Database roots are relative to Nuxt's rootDir; automatic discovery uses the ViteHub project root.
  const journalDatabaseRoot = options.database && options.database !== true && options.database.projectRoot !== undefined
    ? rootDir
    : projectRoot
  const agentJournal = options.agent && options.agent !== true ? options.agent.invocations : undefined
  /**
   * In Nuxt, an explicit Database root is relative to rootDir, and replayed Vite plugins can change the Database.
   * A production build resolves the D1 binding of the default journal here and hands it to the Agent Invocations Vite
   * plugin, so the plugin writes the same binding when the Vite build runs its config hook again.
   */
  const writeNuxtAgentJournal = async (database: typeof options.database, databaseRoot: string) => {
    if (!options.agent || nuxt.options.dev || nuxt.options.vitehubCliDiscovery || !isDefaultAgentJournal(agentJournal)) return
    // An explicit `databaseUrl` keeps libSQL.
    const definitions = { implicitDefault: true, provisionRoot: viteRoot, root: databaseRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) }
    const d1Binding = agentJournal?.databaseUrl ? undefined : defaultDatabaseD1Binding(plan.host, database, definitions)
    assertAgentInvocationsRetention(agentJournal?.retention, { d1: d1Binding }, agentJournal?.databaseUrl)
    if (!nuxt.options._prepare) assertAgentInvocationsUrl(plan.host, agentJournal?.databaseUrl)
    ;(nuxt.options.vite as Record<string, unknown>)[VITEHUB_AGENT_JOURNAL_STORE] = { d1: d1Binding }
    const libsql = defaultJournalNeedsLibsql({ build: true, databaseUrl: agentJournal?.databaseUrl, host: plan.host })
    await writeAgentInvocationsNitroPlugin({ build: !nuxt.options.dev, database: Boolean(options.database), d1Binding, default: agentJournal, libsql, projectRoot, stateUrl: agentJournalStateUrl(options) })
    return cloudflareAgentJournalHint(plan.host, d1Binding, agentJournal?.databaseUrl)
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
    const cloudflare = (nitro.cloudflare ??= {}) as Record<string, unknown>;
    cloudflare.deployConfig ??= true;
    const wasm = (nitro.wasm ??= {}) as Record<string, unknown>;
    wasm.lazy ??= true;
    if (!nuxt.options.dev)
      nitro.exportConditions = cloudflareExportConditions(nitro.exportConditions);
    if (!nuxt.options.dev) {
      if (nuxt.hook)
        Reflect.apply(nuxt.hook, nuxt, [
          "nitro:init",
          (instance: {
            options: {
              dev?: boolean;
              output: { serverDir: string };
            };
            hooks: { hook: (name: string, callback: () => Promise<void>) => void };
          }) => {
            instance.hooks.hook("compiled", async () => {
              if (instance.options.dev) return;
              const config = await findNearestFile(
                ["wrangler.json", "wrangler.jsonc", "wrangler.toml"],
                { startingFrom: rootDir },
              ).catch(() => undefined);
              if (!config) return;
              const generated = join(instance.options.output.serverDir, "wrangler.json");
              if (!existsSync(generated)) return;
              const redirect = join(dirname(config), ".wrangler/deploy/config.json");
              await mkdir(dirname(redirect), { recursive: true });
              await writeFile(
                redirect,
                `${JSON.stringify({ configPath: relative(dirname(redirect), generated) })}\n`,
              );
            });
          },
        ]);
    }
    // Nitro 3 resolves the Cloudflare preset to `cloudflare-dev` in development, which runs the server in workerd.
    // ViteHub's Cloudflare development shims bindings on Node, so keep Nitro's Node runner unless the app picks one.
    if (nuxt.options.dev) {
      const devServer = (nitro.devServer ??= {}) as Record<string, unknown>
      // Copy the environment choice before Nitro's preset can fill in its own runner default.
      devServer.runner ??= process.env.NITRO_DEV_RUNNER || "node-worker"
    }
  }
  nuxt.options.vite ??= {}
  nuxt.options.vite.root ??= rootDir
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
    sandboxTask: resolveSandboxTaskDriver(options.sandboxTask, plan) !== undefined,
  })
  if (nuxt.options.dev) consoleSections.splice(0, consoleSections.length, ...insertConsoleSection(consoleSections, "setup"))
  const runtimeCapabilityImports = {
    blob: consoleBlobEnabled ? "vite-hub/blob" : false,
    connections: options.connections ? generatedModules.connectionsAgent : false,
    console: consoleOptions ? generatedModules.consoleAgent : false,
    db: options.database ? "@vite-hub/database/runtime/registry" : false,
    i18n: options.i18n ? "vite-hub/i18n/server" : false,
    // The `page()` Capability reaches the page through Realtime.
    realtime: options.realtime ? "vite-hub/realtime/agent" : false,
    // The Email capability exists only when the app configures Email, and KV only when the app installed its package.
    ...ownerModules.emailVite && options.email ? { email: "vite-hub/email" } : {},
    ...ownerModules.kvVite ? { kv: "vite-hub/kv" } : {},
  } satisfies Record<string, false | string>
  const consoleInvocationRootState: ConsoleInvocationRootState = {}
  const consoleInvokeEnabled = consoleOptions ? consoleOptions.invoke ?? Boolean(nuxt.options.dev) : false
  let generatedConsoleAppPath: string | undefined
  let consoleWorkflowConfigResolved = false
  const effectiveAuth = options.auth
  // With Nuxt's server auto-imports on, every enabled feature adds its server helpers. The table is in `nuxt-server-imports.ts`.
  const serverAutoImports = resolveViteHubServerImports({
    ...options,
    auth: effectiveAuth,
    blob: options.blob && (plan.services.blob.supported || explicitBlobOption(options.blob)),
    env: options.env !== false,
    kv: effectiveKV,
    queue: effectiveQueue && plan.services.queue.supported,
    sandboxTask: resolveSandboxTaskDriver(options.sandboxTask, plan) !== undefined,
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
  if (consoleOptions) {
    const configuredConsole = resolveConsoleOptions(consoleOptions)
    invariant(configuredConsole, "resolveConsoleOptions() returns options for a console option that is set")
    if (!nuxt.options.vitehubCliDiscovery) {
      const appAuth = effectiveAuth
        ? requireOptionalOwner(ownerModules.authVite, "auth").resolveAuthViteConfig(undefined, viteRoot, { serverDirs: resolveNuxtServerDirs(nuxt.options) })
        : undefined;
      consoleHasPrimaryAuth = Boolean(appAuth);
      const authIndex = consoleSections.indexOf("auth");
      if (!appAuth && authIndex !== -1) consoleSections.splice(authIndex, 1);
      if (appAuth && authIndex === -1) consoleSections.push("auth");
      assertConsoleAccess(configuredConsole, { auth: appAuth })
      // `console.authorize` is a path in nuxt.config.ts, so it resolves from rootDir, not from the Vite root (srcDir).
      consoleAccess = resolveConsoleAccessBuild(configuredConsole, { root: rootDir })
      if (!nuxt.options.dev && !nuxt.options._prepare) assertConsoleProductionAuth(configuredConsole)
    }
  }
  const consoleSiteAccess = resolveConsoleSiteAccess(options.comments, { projectRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) })
  const consoleHostedComments = resolveConsoleHostedComments(options.comments, { projectRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) })
  // Module setup and the `nitro:config` hook write the same Console app module. Only the file and the catalog differ.
  let consoleDocumentEditors: boolean | undefined
  const writeNuxtConsoleApp = (file: string, catalog: ConsoleBuildCatalog) => {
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
      site: consoleSiteAccess,
    }
    consoleDocumentEditors = consoleAppModuleHasDocumentEditors(appModule)
    return writeConsoleAppModule(appModule)
  }
  const viteConfig = nuxt.options.vite as UserConfig & {
    [VITEHUB_GENERATED_ROOT]?: string
    [VITEHUB_NITRO_CONFIG_CONTEXT]?: true
    [VITEHUB_NUXT_HINTS]?: true
    [VITEHUB_PREPARE]?: true
    [VITEHUB_PROJECT_ROOT]?: string
    [VITEHUB_SERVER_DIRS]?: string[]
    [VITEHUB_APP_BASE_URL]?: string
  }
  const secondaryProjectRoots = [...new Set([
    ...configuredProjectRoots(options, rootDir, viteRoot),
    ...(options.connections ? [viteRoot] : []),
  ])].filter(root => root !== projectRoot)
  const generatedTypes = [
    relative(nuxt.options.buildDir, join(projectRoot, ".vitehub/types.d.ts")),
    ...(effectiveQueue ? [relative(nuxt.options.buildDir, join(projectRoot, ".vitehub/queue.d.ts"))] : []),
    ...secondaryProjectRoots
      .map(root => relative(nuxt.options.buildDir, join(root, ".vitehub/**/*.d.ts"))),
  ]
  const generatedData = secondaryProjectRoots
    .map(root => relative(nuxt.options.buildDir, join(root, ".vitehub/data/**/*.d.ts")))
  addTypeScriptDefaults(nuxt.options, generatedTypes, generatedData)
  // Code under shared/ can type-import server files, such as server/auth.ts, which use the generated declarations.
  addTypeScriptDefaults(nuxt.options, generatedTypes, generatedData, "sharedTsConfig")
  addTypeScriptDefaults((nuxt.options.nitro ??= {}), generatedTypes, generatedData)
  // Nuxt excludes `node_modules`, so it drops these declarations from `include` in an installed app.
  // A `/// <reference>` in the declaration files that Nuxt writes loads them anyway.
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
  if (options.database) {
    const databaseOptions = options.database === true ? {} : { ...options.database }
    const definitions = discoverNuxtDatabaseDefinitions(
      resolveViteHubProjectRoot(rootDir, { projectRoot: databaseOptions.projectRoot }),
      databaseOptions.projectRoot === undefined ? resolveNuxtServerDirs(nuxt.options) : undefined,
    )
    // Cloudflare SQLite Definitions default to D1 unless a driver is explicit.
    const defaultD1 = plan.host === "cloudflare" && !("driver" in databaseOptions) && !definitions.onlyPostgres
    let databaseName: string | undefined
    if (defaultD1 && !definitions.found && databaseOptions.databaseName === undefined && !hasCompleteNitroD1Binding(nuxt.options.nitro, databaseOptions.binding ?? "DB")) {
      const workersBuildsName = process.env.WRANGLER_CI_OVERRIDE_NAME
      const identity = resolveDeploymentIdentity(viteRoot, options.name, workersBuildsName)
      databaseName = cloudflareResourceScope(resolveCloudflareNames(identity, rootDir, workersBuildsName).resourceScope)
    }
    const { hubDatabase: hubDatabaseNuxt } = requireOptionalOwner(await importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/nuxt")), options.connections ? "connections" : "database")
    await hubDatabaseNuxt(defaultD1 ? { driver: "cloudflare", ...databaseOptions, ...databaseName ? { databaseName } : {} } : databaseOptions)(undefined, nuxt)
  }
  const resolvedNuxtDatabase = getResolvedFeatureOptions<typeof options.database>(viteConfig, "database")
  const journalDatabase = options.database && options.database !== true && options.database.driver === "cloudflare"
    && resolvedNuxtDatabase && resolvedNuxtDatabase !== true && resolvedNuxtDatabase.driver === "cloudflare"
    ? { ...options.database, binding: resolvedNuxtDatabase.binding, databaseId: resolvedNuxtDatabase.databaseId }
    : options.database
  await writeNuxtAgentJournal(journalDatabase, journalDatabaseRoot)

  const installedPlugins = flattenPlugins(viteHubPlugins(markCmsPresetFeaturesResolved({
    ...options,
    ...(effectiveKV !== undefined ? { kv: effectiveKV } : {}),
  } as ViteHubOptions)))
    // Nuxt runs its own Nitro.
    .filter(plugin => !isIncludedNitroPlugin(plugin))
    .filter(plugin => !(options.database && plugin.name === "@vite-hub/database/vite"))
    .filter(plugin => !consoleOptions || !["vite-hub/console", "vite-hub/console-invocation-root"].includes(plugin.name))
    // Nuxt renders its own HTML. `installStaleChunkReloadNuxt()` adds the Nuxt plugin.
    .filter(plugin => plugin.name !== staleChunkReloadPluginName)
  const plugins = [
    ...installedPlugins.filter(plugin => plugin.name !== "vite-hub/deployment-output"),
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
    // Nuxt runs the Console in its own Nitro, without the Console Vite plugin. The CLI and `vitehub inspect` read the
    // Console operations from this plugin, as they read them from the Console Vite plugin in a Vite app.
    ...(consoleOptions ? [{
      name: "vite-hub/console-operations",
      vitehub: { operations: () => consoleOperationContributions(() => consoleSections) },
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
  // Nuxt runs separate Vite builds and then Nitro; all phases belong to this build command.
  const bundlePlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/bundle/vite") as BundleVitePlugin | undefined
  if (bundlePlugin && !nuxt.options.dev) {
    nuxt.hook?.("build:before", () => { bundlePlugin.api.startBuild() })
    let routerOptions: { files: Array<{ path: string, optional?: boolean }> } | undefined
    // Keep the context so files added by later hooks are also visible after templates are generated.
    nuxt.hook?.("pages:routerOptions", (context) => { routerOptions = context })
    // Nuxt resolves pages and layouts before the client build, so the client report can say what each route loads.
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
  // `seo: { sitemap }` lists the Nuxt pages without a dynamic part. Nuxt resolves pages after Nitro's config, and again
  // in development when a page is added or removed.
  // SAFETY: The plugin name identifies the ViteHub SEO plugin and its public page API.
  const seoPlugin = replayPlugins.find(plugin => plugin.name === "vite-hub/seo") as (Plugin & { api: { setPages(paths: readonly string[]): Promise<void> } }) | undefined
  if (seoPlugin) nuxt.hook?.("app:templatesGenerated", app => seoPlugin.api.setPages(nuxtPageRoutes(app.pages ?? []).filter(route => !route.unavailable).map(route => route.path)))
  // Nuxt rewrites production component names using its resolved registry, including directory prefixes and modes.
  // SAFETY: The plugin name identifies the Comments plugin and its public component registry API.
  const commentsPlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/comments/vite") as CommentsVitePlugin | undefined
  if (commentsPlugin) {
    await commentsPlugin.api.setComponents([])
    // Templates are generated after the entire components:extend chain, including later modules and dev rescans.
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
  if (options.env !== false && generatedOwner === "app") await envPlugin?.api?.prepareTypes?.(envPlugin.api.resolveDeclarations?.(viteConfig), viteRoot, generatedOwner)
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
  const emailTemplatePaths = (await prepareEmailTemplates(false)) ?? {}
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
  if (!emailPlugin) await emailCleanupPlugin?.api?.prepareTypes?.(projectRoot)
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
  let generatedSourceHandlers = await sourcePlugin?.api?.prepareSources?.({
    projectRoot,
    serverDirs: resolveNuxtServerDirs(nuxt.options),
  }) ?? []
  // SAFETY: The plugin name identifies the Connections preparation API.
  const connectionsPlugin = replayPlugins.find(plugin => plugin.name === "@vite-hub/connections/vite" || plugin.name === "@vite-hub/connections/types-cleanup") as Plugin & {
    api?: { prepareTypes?: (options: { projectRoot: string, serverDirs?: string[] }) => Promise<void> }
  } | undefined
  await connectionsPlugin?.api?.prepareTypes?.({
    projectRoot: viteRoot,
    serverDirs: resolveNuxtServerDirs(nuxt.options),
  })
  const typesPlugin = replayPlugins.find(plugin => plugin.name === "vite-hub/types") as Plugin & {
    api?: {
      prepareTypes?: (options: { projectRoot: string }) => Promise<void>
      setPrepareSources?: (prepareSources: ((options: {
        projectRoot: string
        serverDirs?: string[]
      }) => Promise<GeneratedSourceHandler[]>) | undefined) => void
    }
  } | undefined
  let generatedSourceRestart = Promise.resolve()
  let generatedSourceRestartClosed = false
  const removeGeneratedHandlersListener = sourcePlugin?.api?.onGeneratedHandlersChanged?.((handlers: GeneratedSourceHandler[]) => {
    const restart = generatedSourceRestart.then(async () => {
      if (generatedSourceRestartClosed) return
      const previousHandlers = generatedSourceHandlers
      generatedSourceHandlers = handlers
      try {
        await typesPlugin?.api?.prepareTypes?.({ projectRoot })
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
  if (nuxt.options.dev && !nuxt.options.vitehubCliDiscovery) publishNuxtDevServer(nuxt)
  if (options.agent) {
    await requireOptionalOwner(ownerModules.agentVite, "agent").writeAgentNameTypes({
      projectRoot,
      rootDir: viteRoot,
      serverDirs: discoveryProject.serverDirs,
    })
  }
  typesPlugin?.api?.setPrepareSources?.(sourcePlugin?.api?.prepareSources)
  await typesPlugin?.api?.prepareTypes?.({ projectRoot })

  const consoleUrl = resolveConsoleUrl(consoleOptions)
  const consoleUrlDefine = consoleUrl === undefined ? {} : { __VITEHUB_CONSOLE_URL__: JSON.stringify(consoleUrl) }
  viteConfig.define = {
    ...viteConfig.define,
    __VITEHUB_APP_BASE_URL__: JSON.stringify(nuxt.options.app?.baseURL || "/"),
    ...consoleUrlDefine,
  }
  viteConfig[VITEHUB_GENERATED_ROOT] = join(nuxt.options.buildDir, "vitehub")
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
  nuxt.options.vite.plugins = [
    ...plugins.map(plugin => existingPluginsByName.get(plugin.name) || plugin),
    ...filterPluginOptions(existing, plugin => !plugins.some(candidate => candidate.name === plugin.name)),
  ]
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
  // Registered after every module's own hook. @nuxtjs/mcp-toolkit points `h3` at nitropack's H3 1 on every Nitro, and
  // Nitro 3's runtime then cannot import `h3/rules`. Nuxt 5 gives Nitro 2 modules H3 1 through its compatibility layer.
  // Remove when @nuxtjs/mcp-toolkit releases https://github.com/nuxt-modules/mcp-toolkit/pull/416.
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
  nuxt.hook?.("nitro:config", async (config) => {
    if (consoleUrl !== undefined) config.replace = { ...isRecord(config.replace) ? config.replace : {}, ...consoleUrlDefine }
    // An explicit false becomes a selective list below; retain its policy when the same config is replayed.
    const previousExternalList = nitro3ExternalLists.get(config)
    if (previousExternalList && config.noExternals === previousExternalList) config.noExternals = false
    const incomingNoExternals = config.noExternals
    const nextHints: typeof replayHints = []
    const {
      config: replayConfig,
      hasReplayedDatabaseDiscoveryRoot,
      replayedDatabaseDiscoveryRoot,
    } = await applyNitroConfig(replayPlugins, config, nuxt, projectRoot, hint => nextHints.push(hint))
    if (options.env !== false) await envPlugin?.api?.prepareTypes?.(envPlugin.api.resolveDeclarations?.(replayConfig), viteRoot, generatedOwner)
    // The replayed hooks can write declarations, such as the Blob store names. `nuxt prepare` builds nothing after this
    // hook, so reference them in `.vitehub/types.d.ts` now.
    await typesPlugin?.api?.prepareTypes?.({ projectRoot })
    consoleWorkflowConfigResolved = true
    // Replayed Vite plugins can change the Database configuration and its discovery root.
    const replayedDatabase = hasReplayedDatabaseDiscoveryRoot
      ? getResolvedFeatureOptions<typeof options.database>(replayConfig, "database") ?? journalDatabase
      : journalDatabase
    if (plan.host === "cloudflare") {
      const journalHint = await writeNuxtAgentJournal(
        replayedDatabase && replayedDatabase !== true && hasReplayedDatabaseDiscoveryRoot
          ? { ...replayedDatabase, projectRoot: replayedDatabaseDiscoveryRoot }
          : replayedDatabase,
        hasReplayedDatabaseDiscoveryRoot ? projectRoot : journalDatabaseRoot,
      )
      if (journalHint) nextHints.push(journalHint)
    }
    replayHints = nextHints
    if (consoleOptions) {
      const resolvedKV = resolvedKVFromPlugin(retainedKVPlugin, effectiveKV)
      const replayedBlob = getResolvedFeatureOptions<ViteHubOptions["blob"]>(replayConfig, "blob") ?? effectiveBlob
      const replayedExplicitBlob = Boolean(replayedBlob && replayedBlob !== true && ("driver" in replayedBlob || "stores" in replayedBlob))
      const replayedBlobEnabled = Boolean(replayedBlob) && (plan.services.blob.supported || replayedExplicitBlob)
      const resolvedReplayedBlob = replayedBlobEnabled
        ? requireOptionalOwner(ownerModules.blobVite, "blob").resolveBlobViteConfig(replayedBlob === true ? undefined : replayedBlob, { hosting: plan.nitroPreset }).blob
        : false
      const resolvedSections = resolveConsoleSectionIds({
        ...options,
        auth: consoleHasPrimaryAuth,
        env: options.env !== false,
        blob: replayedBlobEnabled,
        database: getResolvedFeatureOptions(replayConfig, "database") ?? options.database,
        email: options.email,
        kv: resolvedKV,
        queue: effectiveQueue === false
          ? false
          : effectiveQueue === undefined
            ? undefined
            : getResolvedFeatureOptions(replayConfig, "queue") ?? effectiveQueue,
        sandboxTask: Boolean(getResolvedFeatureOptions(replayConfig, "sandboxTask") ?? options.sandboxTask) && resolveSandboxTaskDriver(options.sandboxTask, plan) !== undefined,
        workspace: options.workspace,
        workflow: options.workflow,
      })
      const entrySections = await discoverConsoleEntrySections({ discoveryRoot: viteRoot, projectRoot, serverDirs: resolveNuxtServerDirs(nuxt.options) })
      consoleSections.splice(0, consoleSections.length, ...new Set([...resolvedSections, ...entrySections]))
      if (nuxt.options.dev) consoleSections.splice(0, consoleSections.length, ...insertConsoleSection(consoleSections, "setup"))
      consoleBlobStores.splice(
        0,
        consoleBlobStores.length,
        ...(resolvedReplayedBlob ? Object.keys(resolvedReplayedBlob.stores || { default: resolvedReplayedBlob.store }) : []),
      )
      installConsoleSections(projectRoot, consoleSections)
      installConsoleProjectName(projectRoot, resolveConsoleProjectName(projectRoot, options.name))
      addConsoleRpcHandler(config, consoleRuntimeRoot, undefined, { siteAccess: consoleSiteAccess, hostedComments: consoleHostedComments })
      // CLI discovery resolves no Console access, so its plugin would differ from the running dev server's and make
      // that server rebuild. The Vite Console plugin skips this write in CLI discovery too.
      if (!nuxt.options.vitehubCliDiscovery) {
        const consoleCatalog = await discoverConsoleBuildCatalog({
          contentImportBase: "vite-hub/content",
          databaseDiscoveryRoot: hasReplayedDatabaseDiscoveryRoot
            ? replayedDatabaseDiscoveryRoot
            : configuredDatabaseDiscoveryRoot,
          discoveryRoot: viteRoot,
          plugins: nuxt.options.vite?.plugins,
          projectRoot,
          queueDiscoveryRoot: rootDir,
          rateLimitDiscoveryRoot: configuredProjectRoot(viteRoot, getResolvedFeatureOptions(replayConfig, "rateLimit") ?? options.rateLimit),
          rateLimitScanDirs: configuredScanDirs(getResolvedFeatureOptions(replayConfig, "rateLimit") ?? options.rateLimit),
          sections: consoleSections,
          scheduleDiscoveryRoot: configuredProjectRoot(viteRoot, options.schedule),
          serverDirs: resolveNuxtServerDirs(nuxt.options),
          workspaceDiscoveryRoot: configuredProjectRoot(viteRoot, options.workspace),
          workflowDiscoveryRoot: rootDir,
        })
        await writeNuxtConsoleApp(
          generatedConsoleAppPath ?? resolveGeneratedConsoleApp(projectRoot, nuxt.options.dev === true),
          consoleCatalog,
        )
      }
    }
    Object.assign(config, mergeGeneratedSourceNitroConfig(config, generatedSourceHandlers))
    // Facade exports, owner runtimes, and generated `.vitehub` modules must resolve generated aliases and virtual modules
    // inside Nitro. Node, which loads external modules, cannot read those aliases.
    addNoExternals(config, [join(projectRoot, ".vitehub"), h3RuntimeRoot, ...linkedViteHubPackageRoots(projectRoot)])
    if (incomingNoExternals === false && Array.isArray(config.noExternals)) nitro3ExternalLists.set(config, config.noExternals)
    else nitro3ExternalLists.delete(config)
    // When Nuxt builds Nitro in a Vite environment, the ViteHub plugins already run there.
    if (!nuxt.options.experimental?.nitroViteEnvironment) {
      installNitroRuntimeResolvers(config, replayPlugins, {
        root: replayConfig.root || viteRoot,
        projectRoot: rootDir,
        serverDirs: resolveNuxtServerDirs(nuxt.options),
      })
      await installNitroViteImports(config, rootDir)
    }
    normalizeGeneratedNitroPlugins(config, projectRoot)
    installNitroBuildPlugins(config, [join(projectRoot, ".vitehub"), join(nuxt.options.buildDir, "vitehub")], nuxt.options.dev === true && plan.host === "cloudflare", consoleSections, !nuxt.options.dev, () => nuxt.options.dev ? consoleDocumentEditorSectionIds.length > 0 : consoleDocumentEditors, nuxt.options.dev === true)
    if (nuxt.options.dev && plan.host === "cloudflare") {
      await writeCloudflareDevShims(nuxt.options.buildDir, (config.alias ??= {}) as Record<string, string>)
    }
    if (plan.host === "cloudflare") {
      if (!nuxt.options.dev) {
        // Nitro 3 reloads its config before the production build.
        const handler = await writeCloudflareAssetsMiddleware(projectRoot);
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
    for (const [name, path] of Object.entries(generatedAliases)) alias[name] ??= path
    // The Console and Agents bundle KV operations even with KV off, and Nitro refuses their unresolved imports. With KV
    // off, the config says so. vitehub() stubs only the Upstash driver; there a missing config makes the KV runtime fall
    // back to environment defaults.
    const kv = resolvedKVFromPlugin(retainedKVPlugin, effectiveKV)
    if (!kv) {
      const virtual = (config.virtual ??= {}) as Record<string, string>
      if (virtual["#vitehub/kv/config"] === undefined || virtual["#vitehub/kv/config"] === disabledKVConfigModule) {
        virtual["#vitehub/kv/config"] = disabledKVConfigModule
        // Nitro's final Vite environment must also resolve imports from linked workspace packages. Its virtual
        // config alone is not available to Nuxt's bare import resolver in that environment.
        const disabledConfig = join(projectRoot, ".vitehub/nuxt/disabled-kv-config.mjs")
        await writeFileIfChanged(disabledConfig, disabledKVConfigModule)
        alias["#vitehub/kv/config"] ??= disabledConfig
      }
    }
    if (!hasUpstashStore(kv)) alias[upstashDriverSpecifier] ??= disabledUpstashDriver
    if (!hasRedisStore(kv)) alias[redisDriverSpecifier] ??= disabledRedisDriver
  })
  if (options.agent) {
    addNuxtVueImports(nuxt, "vite-hub/agent/vue", agentVueComposables)
    prebundleNuxtClientModule(nuxt.options.vite, "vite-hub/agent/vue")
  }
  addNuxtVueImports(nuxt, "vite-hub/source/client", ["useCollection"])
  if (options.observability && options.observability !== true && options.observability.browserErrors) await installBrowserErrorsNuxt(nuxt, projectRoot)
  await installStaleChunkReloadNuxt(nuxt, projectRoot)
  if (isPackageInstalled("@vite-hub/choices")) addNuxtVueImports(nuxt, "vite-hub/choices/vue", ["useChoices"])
  if (isPackageInstalled("@vite-hub/forms")) {
    addNuxtVueImports(nuxt, "vite-hub/forms/vue", ["useFormAction"])
    if (isPackageInstalled("@formisch/vue")) addNuxtVueImports(nuxt, "vite-hub/forms/formisch", ["useFormSubmit"])
  }
  if (options.device !== false && isPackageInstalled("@vite-hub/device")) {
    // `openDevice()` belongs to the plugin, so it is not auto-imported.
    addNuxtVueImports(nuxt, "vite-hub/device/vue", ["useStoredData", "useStoredFetch"])
    addNuxtVueImports(nuxt, "vite-hub/device", ["setDeviceAccount", "clearDevice", "inspectDevice"])
    await addDevicePlugin(nuxt, projectRoot, { version: options.device?.version, auth: Boolean(effectiveAuth) && options.device?.account !== false })
  }
  if (options.webContainer) await addWebContainerBoundaryPlugin(nuxt, projectRoot, options.webContainer.routes)
  // `server/sync/` turns Sync on, so `useSync()` is imported only then.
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
    generatedConsoleAppPath = await installConsole({
      nuxt,
      projectRoot,
      name: options.name,
      sections: consoleSections,
      siteAccess: consoleSiteAccess,
      hostedComments: consoleHostedComments,
      discovery: {
        contentImportBase: "vite-hub/content",
        databaseDiscoveryRoot: configuredDatabaseDiscoveryRoot,
        discoveryRoot: viteRoot,
        plugins: nuxt.options.vite?.plugins,
        queueDiscoveryRoot: rootDir,
        rateLimitDiscoveryRoot: configuredProjectRoot(viteRoot, options.rateLimit),
        rateLimitScanDirs: configuredScanDirs(options.rateLimit),
        scheduleDiscoveryRoot: configuredProjectRoot(viteRoot, options.schedule),
        serverDirs: resolveNuxtServerDirs(nuxt.options),
        workflowDiscoveryRoot: rootDir,
        workspaceDiscoveryRoot: configuredProjectRoot(viteRoot, options.workspace),
      },
      writeGeneratedApp: !nuxt.options.vitehubCliDiscovery,
      canDiscoverDefinitions: () => consoleWorkflowConfigResolved,
      access: consoleAccess,
      writeApp: writeNuxtConsoleApp,
    })
  }
}

viteHubNuxtModule.getMeta = async () => ({
  // Nuxt 5 then skips its Nitro 2 compatibility scan of this package, which parses every file that the
  // module's server entries import.
  compatibility: { server: "nitro3" },
  configKey: "vitehub",
  name: "vite-hub/nuxt",
})

viteHubNuxtModule.getModuleDependencies = async (nuxt) => {
  // Nuxt asks for the dependencies first on each start of the app, also after a start that failed before Vite closed
  // its plugins. Forget the package checks of an earlier start, so a reload sees the packages installed since then.
  startPackageChecks()
  const image = nuxtImageProviderDependency((nuxt as { options?: Parameters<typeof nuxtImageProviderDependency>[0] } | undefined)?.options ?? {})
  const content = await resolveNuxtContentDatabaseDependencies(nuxt)
  if (!isPackageInstalled("@nuxt/ui")) return { ...content, ...image }
  const ui = await importOptionalOwner("@vite-hub/ui", () => import("@vite-hub/ui/nuxt"))
  return { ...ui?.viteHubUIIconDependencies, ...content, ...image }
}

/**
 * The Nuxt Content `database` default that the default Database gives, such as Postgres or remote libSQL. Nuxt applies
 * dependency defaults before it sets up any module, so Content reads it in any module order. A Database with an explicit
 * `driver` keeps its own Content wiring, and Cloudflare keeps Content on D1.
 */
async function resolveNuxtContentDatabaseDependencies(nuxtInstance: unknown) {
  // SAFETY: Nuxt passes its instance to `getModuleDependencies`; NuxtLike describes only the options read here.
  const nuxtOptions = (nuxtInstance as NuxtLike | undefined)?.options
  if (!nuxtOptions || nuxtOptions.dev) return {}
  const configured = { ...nuxtOptions.vitehub } as ViteHubNuxtOptions
  if (resolveNuxtBuildHost(configured.host, nuxtOptions.nitro) === "cloudflare") return {}
  const project = { projectRoot: resolveViteHubProjectRoot(nuxtOptions.rootDir || process.cwd()), serverDirs: resolveNuxtServerDirs(nuxtOptions) }
  const { database } = withConnectionsDatabase(resolveCmsPresetFeatures(withComments(configured as ViteHubOptions), project))
  if (!database || (database !== true && database.driver !== undefined)) return {}
  const owner = await importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/nuxt"))
  return owner?.hubDatabase(database === true ? {} : { ...database }).getModuleDependencies(nuxtInstance) ?? {}
}

/** Without a `host` option, a Nuxt app that sets `nitro.preset`, such as `cloudflare-module`, builds for that host. */
function resolveNuxtBuildHost(host: ViteHubNuxtOptions["host"], nitro: Record<string, unknown> | undefined) {
  const preset = nitro?.preset
  return resolveBuildHost(host ?? hostFromNitroPreset(typeof preset === "string" ? preset : undefined))
}

export default viteHubNuxtModule

function hasCompleteNitroD1Binding(nitro: unknown, binding: string) {
  const cloudflare = isRecord(nitro) && isRecord(nitro.cloudflare) ? nitro.cloudflare : undefined
  const bindings = cloudflare && isRecord(cloudflare.wrangler) ? cloudflare.wrangler.d1_databases : undefined
  return Array.isArray(bindings) && bindings.some(entry => isRecord(entry)
    && entry.binding === binding
    && typeof entry.database_id === "string" && Boolean(entry.database_id.trim())
    && typeof entry.database_name === "string" && Boolean(entry.database_name.trim()))
}

function discoverNuxtDatabaseDefinitions(rootDir: string, serverDirs: string[] | undefined) {
  const { discoverDatabaseDefinitions, readDatabaseDefinitionDialect } = requireOptionalOwner(ownerModules.databaseConfig, "database")
  const definitions = discoverDatabaseDefinitions(rootDir, { serverDirs })
  return {
    found: definitions.length > 0,
    onlyPostgres: definitions.length > 0 && definitions.every(definition => readDatabaseDefinitionDialect(definition.handler) === "postgresql"),
  }
}

function prebundleNuxtClientModule(vite: { optimizeDeps?: { include?: string[] } }, id: string): void {
  const include = ((vite.optimizeDeps ??= {}).include ??= [])
  if (!include.includes(id)) include.push(id)
}
