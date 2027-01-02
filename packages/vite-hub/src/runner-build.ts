/**
 * The build for a runner: `VITEHUB_RUNNER=home vite build` turns the project into a Node server with only the Agents and
 * Schedules that have `runner: "home"`.
 *
 * `runnerOptions()` reduces the options of the app to what those Agents and Schedules need. The app keeps its pages,
 * routes, Auth, MCP server, Console, and Database, so the runner has none of them. Agent and Schedule discovery select the
 * Definitions of the runner. See `discoverAgentDefinitions()` and `discoverScheduleDefinitions()`.
 *
 * `runnerPlugins()` removes the plugins that `vitehub()` always adds for the app, fails a build that has no Definition for
 * the runner or that uses data of the app, and sends the runs to the app when the app has `observability.otlp.ingest` and
 * a `publicUrl`. Just before Nitro builds, it removes everything that Nitro found in the app, from `nitro()`,
 * `nitro.config.ts`, or the server folders, with its storage and assets. Only the modules of Nitro and ViteHub stay.
 */
import { setAgentProjectAliases } from "@vite-hub/internal/build/colocated-agent-files"
import { readFileSync } from "node:fs"
import { findPackageJSON } from "node:module"
import { dirname, isAbsolute, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { viteHubPageToolsBase } from "@vite-hub/internal/build/page-tools"
import { resolveViteHubProjectRoot, type ViteHubProviderImportContributor, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { featureConfigKeys } from "@vite-hub/internal/features"
import { isViteHubPackageName } from "@vite-hub/internal/workspace-inventory"

import { isStandaloneNodePreset } from "./compile-cache.ts"
import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { generatedNitroPlugin } from "./generated-nitro-plugin.ts"
import { definitionFeaturesRootPlugin, resolveDefinitionFeatures } from "./internal/definition-features.ts"
import { frameworkProviderImportAliases, isGeneratedImporter } from "./internal/framework-dependencies.ts"
import { ownerModules } from "./internal/owner-modules.ts"
import { defaultOtlpIngestPath } from "./otlp-ingest-vite.ts"
import { normalizePublicUrl } from "./public-url.ts"

import type { ViteHubOptions } from "./plugins.ts"
import type { Nitro } from "nitro/types"
import type { Plugin, PluginOption } from "vite"

const appPlugins = new Set([
  ...["cms", "comments", "content", "flags", "forms", "payments", "quotas", "search", "sync", "webhooks"].map(owner => `@vite-hub/${owner}/vite`),
  "@vite-hub/content",
  "vite-hub/comments-off",
  "vite-hub/env-start-check",
  "vite-hub/optional-owner-entries",
  "vite-hub/skills",
  "vite-hub/task",
])

const appDataImports = new Map(([["blob", "Blob"], ["database", "Database"], ["kv", "KV"]] as const).flatMap(([owner, feature]) =>
  [`vite-hub/${owner}`, `@vite-hub/${owner}`].flatMap(id => [id, frameworkProviderImportAliases[id] ?? id]).map(id => [id, feature] as const),
))

function runnerFeatures(options: ViteHubOptions): ViteHubOptions {
  const off = Object.fromEntries(featureConfigKeys.map(key => [key, false]))
  const { channels, execution, models, preparation, shutdown } = typeof options.agent === "object" ? options.agent : {}
  const { environment, ...systemd } = typeof options.systemd === "object" ? options.systemd : {}
  const { cron, projectRoot, retention, runtime } = typeof options.schedule === "object" ? options.schedule : {}
  return {
    ...off,
    agent: options.agent && { channels, execution, models, preparation, shutdown },
    dataDir: options.dataDir,
    docker: false,
    env: options.env,
    name: options.name,
    node: options.node,
    sandbox: options.sandbox && { driver: options.sandbox.driver },
    schedule: typeof options.schedule === "object" ? { cron, projectRoot, retention, runtime } : options.schedule,
    systemd: options.systemd !== false && { ...systemd, environment: { HOST: "127.0.0.1", ...environment } },
    workspace: options.workspace,
  }
}

/** The options of the app, reduced to what the Agents and Schedules of a runner need. */
export function runnerOptions(options: ViteHubOptions, project: { projectRoot: string, viteRoot: string }): ViteHubOptions {
  const resolved = resolveDefinitionFeatures(runnerFeatures(options), project)
  return { ...resolved, kv: resolved.schedule ? { driver: "fs-lite" } : false }
}

/** `plugins` are those of `runnerOptions()`. The result is without the plugins of the app, and the checks and the run export of the runner. */
export function runnerPlugins(options: ViteHubOptions, plugins: readonly PluginOption[], runner: string, resolved: ViteHubOptions, project: { projectRoot: string, viteRoot: string }): PluginOption[] {
  return [
    definitionFeaturesRootPlugin(runnerFeatures(options), project),
    runnerBuildPlugin(runner, resolved),
    ...plugins.filter(plugin => !(plugin && "name" in plugin && appPlugins.has(plugin.name))),
    ...runnerExportPlugin(options),
  ]
}

export function agentPlacementPlugin(): Plugin & ViteHubProviderImportContributor {
  let prepareSources: ((sources: { resolve: (path: string) => string }) => Promise<void> | undefined) | undefined
  let checkImport: ((file: string) => string | undefined) | undefined
  return {
    name: "vite-hub/agent-placement",
    enforce: "pre",
    configResolved(config) {
      setAgentProjectAliases(config.root, config.resolve?.alias)
      // SAFETY: ViteHub sets the shared server directories during configuration.
      const serverDirs = (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS]
      prepareSources = sources => ownerModules.agentVite?.prepareRunnerAgentSources(sources, config.root, serverDirs)
      checkImport = ownerModules.agentVite?.createRunnerAgentImportCheck(config.root, serverDirs)
    },
    vitehub: { providerOutput: { prepareSources: sources => prepareSources?.(sources) } },
    load(id) {
      return checkImport?.(id.split(/[?#]/, 1)[0]!.replace(/\\/g, "/")) ?? null
    },
  }
}

function runnerBuildPlugin(runner: string, { agent, schedule }: ViteHubOptions): Plugin {
  return {
    name: "vite-hub/runner-build",
    enforce: "pre",
    config: {
      order: "pre",
      handler(config) {
        config.publicDir = false
        config.nitro = { ...config.nitro, preset: undefined }
      },
    },
    configEnvironment(name, config) {
      if (name !== "nitro" && config.build) config.build = { ...config.build, rolldownOptions: { ...config.build.rolldownOptions, input: undefined } }
    },
    nitro: {
      name: "vite-hub/runner-build",
      setup(nitro) {
        nitro.hooks.hook("build:before", () => removeAppServer(nitro))
      },
    },
    configResolved(config) {
      setAgentProjectAliases(config.root, config.resolve?.alias)
      // SAFETY: The resolved config keeps ViteHub's shared keys from the config hook.
      const shared = config as typeof config & { [VITEHUB_PROJECT_ROOT]?: string, [VITEHUB_SERVER_DIRS]?: string[] }
      const rootDir = shared[VITEHUB_PROJECT_ROOT] ? resolve(shared[VITEHUB_PROJECT_ROOT]) : resolveViteHubProjectRoot(config.root)
      const serverDirs = shared[VITEHUB_SERVER_DIRS]
      const serverRootDir = typeof schedule === "object" && schedule.projectRoot
        ? resolveViteHubProjectRoot(config.root, { projectRoot: schedule.projectRoot })
        : rootDir
      const hasAgents = agent && ownerModules.agentVite?.discoverAgentDefinitionEntries(config.root, serverDirs).length
      const hasSchedules = schedule && ownerModules.scheduleVite?.discoverScheduleDefinitions({ rootDir: config.root, serverDirs, serverRootDir }).length
      if (!hasAgents && !hasSchedules) throw viteHubErrorDiagnostics.VITE_HUB_RUNNER_EMPTY({ runner })
    },
    resolveId(source, importer) {
      const feature = appDataImports.get(source)
      if (!feature || !importer || !isAbsolute(importer) || isFrameworkModule(importer)) return
      throw viteHubErrorDiagnostics.VITE_HUB_RUNNER_FEATURE_OFF({ feature, importer, runner })
    },
  }
}

function removeAppServer(nitro: Nitro): void {
  const { options } = nitro
  if (!options.dev && !isStandaloneNodePreset(options.preset)) throw viteHubErrorDiagnostics.VITE_HUB_RUNNER_PRESET({ preset: options.preset })
  const errorHandlers = [options.errorHandler ?? []].flat()
  Object.assign(options, {
    devStorage: {},
    errorHandler: errorHandlers.filter(isFrameworkModule),
    handlers: options.handlers.filter(({ handler }) => isFrameworkModule(handler)),
    kv: {},
    plugins: options.plugins.filter(isFrameworkModule),
    prerender: { ...options.prerender, crawlLinks: false, routes: [] },
    publicAssets: [],
    renderer: undefined,
    routeRules: {},
    routes: {},
    scanDirs: [],
    scheduledTasks: {},
    serverAssets: [],
    serverEntry: false,
    storage: {},
    tasks: {},
  } satisfies Partial<typeof options>)
  for (const name of Object.keys(options.services)) delete options.services[name]
  nitro.scannedHandlers = []
  nitro.routing.sync()
}

function isFrameworkModule(id: string): boolean {
  if (isGeneratedImporter(id) || /^(?:@vite-hub|vite-hub)\//.test(id)) return true
  const manifest = isAbsolute(id) ? findPackageJSON(pathToFileURL(`${dirname(id)}/`)) : undefined
  const name = manifest && JSON.parse(readFileSync(manifest, "utf8")).name
  return name === "nitro" || isViteHubPackageName(name)
}

function runnerExportPlugin({ observability, publicUrl }: ViteHubOptions): Plugin[] {
  const ingest = typeof observability === "object" && observability.otlp?.ingest
  if (!ingest || typeof publicUrl !== "string") return []
  const { content, path = defaultOtlpIngestPath } = ingest === true ? {} : ingest
  return [generatedNitroPlugin("vite-hub/runner-export", "runner-export.mjs", ({ config }) => [
    `import { installRunnerExport } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/agent/observability/host")))}`,
    "",
    `export default () => installRunnerExport(${JSON.stringify({ content, endpoint: normalizePublicUrl(publicUrl) + viteHubPageToolsBase(config).base + path })})`,
    "",
  ].join("\n"), { position: "start" })]
}
