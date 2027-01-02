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
 * a `publicUrl`.
 */
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { featureConfigKeys } from "@vite-hub/internal/features"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { generatedNitroPlugin } from "./generated-nitro-plugin.ts"
import { resolveDefinitionFeatures } from "./internal/definition-features.ts"
import { frameworkProviderImportAliases, isGeneratedImporter, optInImports } from "./internal/framework-dependencies.ts"
import { ownerModules } from "./internal/owner-modules.ts"
import { defaultOtlpIngestPath } from "./otlp-ingest-vite.ts"
import { normalizePublicUrl } from "./public-url.ts"

import type { ViteHubOptions } from "./plugins.ts"
import type { Plugin, PluginOption } from "vite"

const appPlugins = new Set([
  ...["cms", "comments", "content", "flags", "forms", "payments", "quotas", "search", "sync", "webhooks"].map(owner => `@vite-hub/${owner}/vite`),
  "@vite-hub/content",
  "vite-hub/env-start-check",
  "vite-hub/skills",
])

const databaseImports = ["vite-hub/database", "@vite-hub/database"]
const appDataImports = new Map<string, "Blob" | "Database" | "KV">([
  ...[...optInImports].map(([id, { name }]) => [id, name] as const),
  ...databaseImports.flatMap(id => [id, frameworkProviderImportAliases[id] ?? id]).map(id => [id, "Database"] as const),
])

/** The options of the app, reduced to what the Agents and Schedules of a runner need. */
export function runnerOptions(options: ViteHubOptions, project: { projectRoot: string, viteRoot: string }): ViteHubOptions {
  const off = Object.fromEntries(featureConfigKeys.map(key => [key, false]))
  const { channels, execution, models, preparation, shutdown } = typeof options.agent === "object" ? options.agent : {}
  const { environment, ...systemd } = typeof options.systemd === "object" ? options.systemd : {}
  const { projectRoot, retention, runtime } = typeof options.schedule === "object" ? options.schedule : {}
  const resolved = resolveDefinitionFeatures<ViteHubOptions>({
    ...off,
    agent: options.agent && { channels, execution, models, preparation, shutdown },
    dataDir: options.dataDir,
    docker: false,
    env: options.env,
    name: options.name,
    node: options.node,
    sandbox: options.sandbox,
    schedule: typeof options.schedule === "object" ? { projectRoot, retention, runtime } : options.schedule,
    systemd: options.systemd !== false && { ...systemd, environment: { HOST: "127.0.0.1", ...environment } },
    workspace: options.workspace,
  }, project)
  return { ...resolved, kv: Boolean(resolved.schedule) }
}

/** `plugins` are those of `runnerOptions()`. The result is without the plugins of the app, and the checks and the run export of the runner. */
export function runnerPlugins(options: ViteHubOptions, plugins: readonly PluginOption[], runner: string): PluginOption[] {
  return [
    runnerBuildPlugin(runner),
    ...plugins.filter(plugin => !(plugin && "name" in plugin && appPlugins.has(plugin.name))),
    ...runnerExportPlugin(options),
  ]
}

function runnerBuildPlugin(runner: string): Plugin {
  return {
    name: "vite-hub/runner-build",
    enforce: "pre",
    config: {
      order: "pre",
      handler(config) {
        config.publicDir = false
        config.nitro = {
          ...config.nitro,
          handlers: [],
          plugins: [],
          prerender: undefined,
          preset: undefined,
          renderer: false,
          routes: {},
          scanDirs: [],
          scheduledTasks: {},
          serverDir: false,
          serverEntry: false,
          tasks: {},
        }
      },
    },
    configEnvironment(name, config) {
      if (name !== "nitro" && config.build) config.build = { ...config.build, rolldownOptions: { ...config.build.rolldownOptions, input: undefined } }
    },
    nitro: {
      name: "vite-hub/runner-build",
      setup(nitro) {
        nitro.options.publicAssets = []
      },
    },
    configResolved(config) {
      // SAFETY: The resolved config keeps ViteHub's shared keys from the config hook.
      const shared = config as typeof config & { [VITEHUB_PROJECT_ROOT]?: string, [VITEHUB_SERVER_DIRS]?: string[] }
      const rootDir = shared[VITEHUB_PROJECT_ROOT] ? resolve(shared[VITEHUB_PROJECT_ROOT]) : resolveViteHubProjectRoot(config.root)
      const serverDirs = shared[VITEHUB_SERVER_DIRS]
      const found = ownerModules.agentVite?.discoverAgentDefinitionEntries(rootDir, serverDirs).length
        || ownerModules.scheduleVite?.discoverScheduleDefinitions({ rootDir, serverDirs }).length
        || ownerModules.scheduleVite?.discoverStartableScheduleDefinitions({ rootDir, serverDirs }).length
      if (!found) throw viteHubErrorDiagnostics.VITE_HUB_RUNNER_EMPTY({ runner })
    },
    resolveId(source, importer) {
      const feature = appDataImports.get(source)
      if (!feature || !importer || isGeneratedImporter(importer)) return
      throw viteHubErrorDiagnostics.VITE_HUB_RUNNER_FEATURE_OFF({ feature, importer, runner })
    },
  }
}

function runnerExportPlugin({ observability, publicUrl }: ViteHubOptions): Plugin[] {
  const ingest = typeof observability === "object" && observability.otlp?.ingest
  if (!ingest || typeof publicUrl !== "string") return []
  const { content, path = defaultOtlpIngestPath } = ingest === true ? {} : ingest
  const settings = { content, endpoint: normalizePublicUrl(publicUrl) + path }
  return [generatedNitroPlugin("vite-hub/runner-export", "runner-export.mjs", () => [
    `import { installRunnerExport } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/agent/observability/host")))}`,
    "",
    `export default () => installRunnerExport(${JSON.stringify(settings)})`,
    "",
  ].join("\n"), { position: "start" })]
}
