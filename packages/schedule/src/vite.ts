import { randomUUID } from "node:crypto"
import { ownModule } from "@vite-hub/internal/build/paths"
import { rm } from "node:fs/promises"
import { dirname, relative, resolve, normalize } from "node:path"
import MagicString from "magic-string"
import { parseDuration } from "@vite-hub/runtime"

import { contributeProviderDeploymentOutput, createProviderDeploymentOutputGenerationState, finalizeProviderDeploymentOutputs, shouldSkipViteProviderBuild, useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import { durabilityModuleFile } from "@vite-hub/internal/durability"
import { encodeProviderOutputAliases } from "@vite-hub/internal/build/bundle-options"
import { providerOutputAliasSources, removeProviderOutputArtifactDir, retainProviderOutputAliases, retainProviderOutputSources } from "@vite-hub/internal/build/provider-output-sources"
import { createRuntimeRegistryContents, writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { collectViteHubProviderImportAliases, createNoExternalMerger, createProviderOutputEnvironmentOwner, getDeploymentHost, hasNitroConfigContext, hasViteConfigPlugin, isServerEnvironment, prepareViteHubProviderSources, resolveViteHubProjectRoot, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { reportViteHubHint, startViteHubHints, VITEHUB_NUXT_HINTS } from "@vite-hub/internal/hints"
import { resolveHost } from "@vite-hub/internal/hosting"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"

import { scheduleDeploymentEnv } from "./deployment-env.ts"
import { collectScheduleContributions } from "./contributions.ts"
import { assertStaticScheduleCron, discoverScheduleDefinitions, discoverStartableScheduleDefinitions, isServerScheduleDefinition, scheduleTimerWorkflowContributions } from "./discovery.ts"
import { writeScheduleTypes } from "./registry-types.ts"
import { inspectScheduleDefinitions } from "./inspect.ts"
import { getVercelSchedulePath } from "./integrations/vercel.ts"
import { generateProviderOutputsWithinLock, netlifyScheduleFunctionNames, readDefinitionCrons, readRuntimeDefinitionCrons, readStaticScheduleTiming, readTimeZoneCrons, schedulePackageName } from "./internal/provider-output.ts"
import { renderScheduleRegistryModule } from "./internal/registry-module.ts"
import { parseScheduleCronExpression } from "./cron.ts"
import { cronWithWeekdayNames } from "./runtime/due.ts"
import { DEFAULT_SCHEDULE_RETENTION } from "./runtime/store.ts"

import type { Plugin, ResolvedConfig, UserConfig } from "vite"
import type { Duration } from "@vite-hub/runtime"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { ProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import type { ScheduleCronOverrides, ScheduleTimeZoneCrons, ScheduleWorkflowRuntime } from "./internal/provider-output.ts"
import type { ViteHubProviderImportContributor } from "@vite-hub/internal/build/vite"
import type { ContributingPlugin } from "@vite-hub/internal/contributions"
import type { ViteHubHintsConfig } from "@vite-hub/internal/hints"
import type { ViteHubInspectionPluginMetadata, ViteHubResourceSummary } from "@vite-hub/internal/inspect"
import type { OperationContributionEntry } from "@vite-hub/internal/operations"
import type { CollectedScheduleContribution } from "./contributions.ts"
import type { ScheduleDurabilityInput } from "./durability.ts"
import type { DiscoveredScheduleDefinition } from "./types.ts"
import { scheduleErrorDiagnostics } from "./error-diagnostics.ts"
import { isObject } from "@vite-hub/internal/object"

export { collectScheduleContributions } from "./contributions.ts"
export type {
  CollectedScheduleContribution,
  ScheduleContributingPlugin,
  ScheduleContribution,
  ScheduleContributionContext,
  ScheduleContributionFactory,
} from "./contributions.ts"
export { contributedScheduleSource, discoverScheduleDefinitions, discoverStartableScheduleDefinitions, type ScheduleDiscoveryOptions } from "./discovery.ts"
export { inspectScheduleDefinitions, type ScheduleInspectionOptions, scheduleConsoleSection } from "./inspect.ts"

export async function readScheduleDefinitionCrons(
  definitions: DiscoveredScheduleDefinition[],
): Promise<Map<string, string>> {
  return await readRuntimeDefinitionCrons(definitions)
}

const SCHEDULE_VITE_PLUGIN_NAME = "@vite-hub/schedule/vite"
const SCHEDULE_REGISTRY_ID = "#vitehub/schedule/registry"
const RESOLVED_SCHEDULE_REGISTRY_ID = "\0#vitehub/schedule/registry"
const scheduleRegistryImport = /\/\* @vite-ignore \*\/\s*\/\* @vitehub-schedule-registry \*\/\s*[\w$]+/g
const generatedNitroSchedulePlugin = ".vitehub/nitro/schedule/plugin.ts"
const generatedNitroProviderRegistry = ".vitehub/nitro/schedule/provider-registry.js"
const generatedNitroStaticRegistry = ".vitehub/nitro/schedule/static-registry.js"
const generatedNitroStartedRegistry = ".vitehub/nitro/schedule/started-registry.js"
const generatedNitroInventoryRegistry = ".vitehub/nitro/schedule/inventory-registry.js"
const defaultCatchUp: Duration = "1h"
const generatedNitroScheduleModule = "./.vitehub/nitro/schedule/module.mjs"
const generatedNitroNetlifyEntry = ".vitehub/nitro/schedule/netlify-entry.mjs"
const generatedNitroScheduleRunner = ".vitehub/nitro/schedule/runner.mjs"
const generatedNitroVercelHandler = ".vitehub/nitro/schedule/vercel-handler.mjs"
const generatedNitroVercelRoutes = ".vitehub/nitro/schedule/vercel"
const mergeNoExternal = createNoExternalMerger(schedulePackageName)

export interface ScheduleProcessRuntimeOptions {
  catchUp?: Duration
  concurrency?: number
  driver: "process"
  interval?: Duration
  /** How long a server holds an occurrence after it stops, before another server may run it. Defaults to `"1m"`. */
  leaseTtl?: Duration
  prefix?: string
}

export interface ScheduleOptions {
  /**
   * Cron per Schedule name for this build's host, in place of the cron that the Schedule declares. Set it in the
   * host's build config, such as `{ cleanup: "0 0 * * *" }` for Vercel Hobby, which runs cron jobs at most once a day.
   */
  cron?: Readonly<Record<string, string>>
  providerOutput?: "auto" | "standalone" | "nitro" | false
  projectRoot?: string
  retention?: Duration
  runtime?: ScheduleProcessRuntimeOptions
  /** Set to false on hosts that only run cron Definitions and have no timer Workflow. */
  timers?: boolean
}

export interface ScheduleNitroConfigOptions extends ScheduleOptions {
  command?: "build" | "serve"
  /** @internal Resolve generated Nitro registrations from the ViteHub project root. */
  nitroOwnsPaths?: boolean
  nitro?: unknown
  /** Vite plugins that can contribute Schedule Definitions through `vitehub.schedules`. */
  plugins?: readonly unknown[]
  root?: string
  /** @internal Framework-resolved server definition directories. */
  serverDirs?: string[]
}

interface InternalScheduleNitroConfigOptions extends ScheduleNitroConfigOptions {
  contributions?: readonly CollectedScheduleContribution[]
  leaseDatabaseImport?: string
  runDatabase?: { name: string, from: string }
  memoryProcessStores?: boolean
  preliminary?: boolean
  hints?: ViteHubHintsConfig
  resolvedNitroPreset?: string
}

interface InternalScheduleVitePluginOptions extends ScheduleOptions {
  databaseImport?: string
  importBase?: string
  requireKVPluginForProcessStores?: boolean
  providerImportAliases?: Record<string, string>
  runtimeImport?: string
}

export interface ScheduleVitePlugin {
  name: string
  /** The variables that Schedules read on the deployed host. See `scheduleDeploymentEnv()`. */
  api?: { deploymentEnv: DeploymentEnvContribution }
  [hook: string]: unknown
  vitehub?: ViteHubInspectionPluginMetadata & DurabilityPluginMetadata & { operations?: readonly OperationContributionEntry[] }
}

type NitroConfig = Record<string, unknown> & {
  cloudflare?: {
    wrangler?: {
      triggers?: {
        crons?: string[]
      } & Record<string, unknown>
    } & Record<string, unknown>
  } & Record<string, unknown>
  modules?: unknown[]
  plugins?: unknown[]
  vercel?: {
    config?: {
      crons?: Array<{ path: string, schedule: string }>
    } & Record<string, unknown>
  } & Record<string, unknown>
}

interface WorkflowVitePlugin extends Plugin {
  vitehub?: {
    workflow?: {
      prepareScheduleRuntime?: (artifactDir?: string) => Promise<ScheduleWorkflowRuntime | undefined>
    }
  }
}

type ViteConfigWithNitro = Omit<UserConfig, "nitro"> & {
  nitro?: NitroConfig
}

function resolveSchedulePluginRoots(root: string, options: Pick<ScheduleOptions, "projectRoot"> = {}) {
  const resolvedViteRoot = resolve(root)
  const resolvedProjectRoot = resolveViteHubProjectRoot(resolvedViteRoot, {
    projectRoot: options.projectRoot,
  })
  return { projectRoot: resolvedProjectRoot, viteRoot: resolvedViteRoot }
}

function durationOption(value: unknown, option: string): Duration | undefined {
  if (value === undefined) return
  // SAFETY: parseDuration() checks the value at runtime and throws RUNTIME_DURATION_INVALID for a wrong one.
  const duration = value as Duration
  parseDuration(duration, option)
  return duration
}

function resolveProcessRuntimeOptions(value: unknown): ScheduleProcessRuntimeOptions | undefined {
  if (value === undefined) return
  if (!isObject(value) || value.driver !== "process") {
    throw scheduleErrorDiagnostics.SCHEDULE_B0001({ message: "Schedule Process Runtime driver must be \"process\"." })
  }
  if (value.prefix !== undefined && typeof value.prefix !== "string") {
    throw scheduleErrorDiagnostics.SCHEDULE_B0002({ message: "Schedule Process Runtime prefix must be a string." })
  }
  const catchUp = durationOption(value.catchUp, "catchUp")
  const interval = durationOption(value.interval, "interval")
  if (interval !== undefined && (parseDuration(interval) <= 0 || parseDuration(interval) > 60_000)) {
    throw scheduleErrorDiagnostics.SCHEDULE_B0003({ message: "Schedule Process Runtime interval must be longer than zero and at most 1 minute." })
  }
  if (value.concurrency !== undefined && (typeof value.concurrency !== "number" || !Number.isInteger(value.concurrency) || value.concurrency < 1)) {
    throw scheduleErrorDiagnostics.SCHEDULE_B0004({ message: "Schedule Process Runtime concurrency must be a positive integer." })
  }
  const leaseTtl = durationOption(value.leaseTtl, "leaseTtl")
  if (leaseTtl !== undefined && parseDuration(leaseTtl) <= 0) {
    throw scheduleErrorDiagnostics.SCHEDULE_B0009({ message: "Schedule Process Runtime leaseTtl must be longer than zero." })
  }
  return {
    ...(catchUp !== undefined ? { catchUp } : {}),
    ...(value.concurrency !== undefined ? { concurrency: value.concurrency } : {}),
    driver: "process",
    ...(interval !== undefined ? { interval } : {}),
    ...(leaseTtl !== undefined ? { leaseTtl } : {}),
    ...(value.prefix !== undefined ? { prefix: value.prefix } : {}),
  }
}

function resolveScheduleRetention(value: unknown, processRuntime: ScheduleProcessRuntimeOptions | undefined): Duration | undefined {
  const catchUp = processRuntime?.catchUp ?? defaultCatchUp
  const catchUpMs = parseDuration(catchUp, "catchUp")
  if (value === undefined) {
    return catchUpMs > parseDuration(DEFAULT_SCHEDULE_RETENTION) ? catchUp : undefined
  }
  const retention = durationOption(value, "retention")!
  const milliseconds = parseDuration(retention)
  if (milliseconds <= 0 || (processRuntime && milliseconds < catchUpMs)) {
    throw scheduleErrorDiagnostics.SCHEDULE_RETENTION_TOO_SHORT({ catchUp, retention: JSON.stringify(retention) })
  }
  return retention
}

const databaseVitePluginName = "@vite-hub/database/vite"

function isScheduleDatabaseOwner(plugin: Plugin): plugin is Plugin & {
  api: { getDefaultDatabaseName: () => string | undefined, whenConfigResolved: () => Promise<void> | undefined }
} {
  return plugin.name === databaseVitePluginName && isObject(plugin.api)
    && typeof plugin.api.getDefaultDatabaseName === "function" && typeof plugin.api.whenConfigResolved === "function"
}

function assertScheduleWorkflowPlugin(plugins: readonly unknown[] | undefined, startable: readonly DiscoveredScheduleDefinition[]): void {
  if (!startable.length || hasVitePlugin(plugins, "@vite-hub/workflow/vite")) return
  throw scheduleErrorDiagnostics.SCHEDULE_WORKFLOW_MISSING({ names: startable.map(definition => JSON.stringify(definition.name)).join(", ") })
}

function hasVitePlugin(plugins: readonly unknown[] | undefined, name: string): boolean {
  return (plugins ?? []).some(plugin => Array.isArray(plugin) ? hasVitePlugin(plugin, name) : isObject(plugin) && plugin.name === name)
}

function resolveCronOverrides(
  value: unknown,
  definitions: DiscoveredScheduleDefinition[] | undefined,
): ScheduleCronOverrides | undefined {
  if (value === undefined) return
  if (!isObject(value) || Array.isArray(value)) {
    throw scheduleErrorDiagnostics.SCHEDULE_B0008({ message: "Schedule `cron` must map Schedule names to cron strings, such as `{ cleanup: \"0 0 * * *\" }`." })
  }
  const names = definitions && new Set(definitions.map(definition => definition.name))
  const overrides: Record<string, string> = {}
  for (const [name, cron] of Object.entries(value)) {
    if (typeof cron !== "string" || !cron.trim()) {
      throw scheduleErrorDiagnostics.SCHEDULE_B0008({ message: `Schedule \`cron\` gives "${name}" a value that is not a cron string.` })
    }
    if (names && !names.has(name)) {
      throw scheduleErrorDiagnostics.SCHEDULE_B0008({ message: `Schedule \`cron\` names "${name}", but no Schedule has that name. Schedules: ${[...names].map(entry => `"${entry}"`).join(", ") || "none"}.` })
    }
    overrides[name] = cron
  }
  return overrides
}

function moduleImportSpecifier(fromFile: string, targetFile: string): string {
  const specifier = relative(dirname(fromFile), targetFile).replace(/\\/g, "/")
  return specifier.startsWith(".") ? specifier : `./${specifier}`
}

function cloneNitroConfig(value: unknown): NitroConfig {
  const nitro = isObject(value) ? { ...value } : {}
  if (Array.isArray(nitro.plugins)) {
    nitro.plugins = [...nitro.plugins]
  }
  if (isObject(nitro.cloudflare)) {
    const cloudflare = { ...nitro.cloudflare }
    if (isObject(cloudflare.wrangler)) {
      const wrangler = { ...cloudflare.wrangler }
      if (isObject(wrangler.triggers)) {
        const triggers = { ...wrangler.triggers }
        if (Array.isArray(triggers.crons)) {
          triggers.crons = triggers.crons.filter((cron): cron is string => typeof cron === "string")
        }
        wrangler.triggers = triggers
      }
      cloudflare.wrangler = wrangler
    }
    nitro.cloudflare = cloudflare
  }
  return nitro as NitroConfig
}

function isGeneratedNitroRegistration(value: unknown, generatedPath: string): boolean {
  const suffix = generatedPath.replace(/^\.\//, "")
  return typeof value === "string"
    && (value === generatedPath || value.replaceAll("\\", "/").endsWith(`/${suffix}`))
}

function mergeNitroScheduleConfig(value: unknown, options: { crons: string[], module: string, plugin: string, providerWake: boolean }): NitroConfig {
  const nitro = cloneNitroConfig(value)
  nitro.plugins = Array.isArray(nitro.plugins)
    ? nitro.plugins.filter(plugin => !isGeneratedNitroRegistration(plugin, generatedNitroSchedulePlugin))
    : []
  const kit = createNitroServerKit(nitro)
  kit.addPlugin(options.plugin)
  // SAFETY: The kit preserves the Nitro config object shape while adding only Nitro plugins.
  const configured = kit.config as NitroConfig
  if (!options.providerWake) return configured
  configured.modules = [
    ...(Array.isArray(configured.modules)
      ? configured.modules.filter(module => !isGeneratedNitroRegistration(module, generatedNitroScheduleModule))
      : []),
    options.module,
  ]
  configured.cloudflare ||= {}
  configured.cloudflare.wrangler ||= {}
  const wrangler = configured.cloudflare.wrangler
  const existingTriggers = isObject(wrangler.triggers) ? wrangler.triggers : {}
  const existingCrons = Array.isArray(existingTriggers.crons)
    ? existingTriggers.crons.filter((cron): cron is string => typeof cron === "string")
    : []
  wrangler.triggers = {
    ...existingTriggers,
    crons: [...new Set([...existingCrons, ...options.crons])],
  }
  return configured
}

function mergeNitroVercelCrons(
  value: unknown,
  definitions: DiscoveredScheduleDefinition[],
  crons: Map<string, string>,
): NitroConfig {
  const nitro = cloneNitroConfig(value)
  const vercel = isObject(nitro.vercel) ? { ...nitro.vercel } : {}
  const config = isObject(vercel.config) ? { ...vercel.config } : {}
  const generatedPaths = new Set(definitions.map(definition => getVercelSchedulePath(definition.name)))
  const existing = Array.isArray(config.crons)
    ? config.crons.filter(cron => isObject(cron) && typeof cron.path === "string" && !generatedPaths.has(cron.path))
    : []
  config.crons = [
    ...existing,
    ...definitions.map(definition => ({
      path: getVercelSchedulePath(definition.name),
      schedule: crons.get(definition.name)!,
    })),
  ]
  vercel.config = config
  nitro.vercel = vercel
  return nitro
}

interface RenderNitroSchedulePluginOptions {
  cronOverrides: ScheduleCronOverrides
  triggerCrons: Readonly<Record<string, string>>
  hostTimings: Record<string, { cron: string, timeZone?: string }>
  inventoryRegistryFile?: string
  timeZoneCrons: ScheduleTimeZoneCrons
  leaseDatabaseImport?: string
  runDatabase?: InternalScheduleNitroConfigOptions["runDatabase"]
  recordHostRuns: boolean
  memoryProcessStores?: boolean
  pluginFile: string
  startedRegistryFile?: string
  processRuntime?: ScheduleProcessRuntimeOptions
  processTimings?: Record<string, { cron: string, timeZone?: string }>
  providerDefinitions: DiscoveredScheduleDefinition[]
  providerRegistryFile: string
  retention?: Duration
  staticRegistryFile: string
  runtimeImport?: string
}

const scheduleRuntimeModule = ownModule(import.meta.url, "runtime")
const scheduleKVRuntimeModule = ownModule(import.meta.url, "runtime/kv")
const scheduleProcessRuntimeModule = ownModule(import.meta.url, "runtime/process")
const scheduleStaticRuntimeModule = ownModule(import.meta.url, "runtime/static")
const scheduleStateModule = ownModule(import.meta.url, "runtime/state")

function renderNitroSchedulePlugin(options: RenderNitroSchedulePluginOptions): string {
  const providerWake = options.providerDefinitions.length > 0
  const installInventory = options.inventoryRegistryFile !== undefined || Object.keys(options.hostTimings).length > 0
  const processRuntime = options.processRuntime
  const processRuntimeOptions = processRuntime
      ? {
        ...(processRuntime.catchUp !== undefined ? { catchUp: processRuntime.catchUp } : {}),
        ...(processRuntime.concurrency !== undefined ? { concurrency: processRuntime.concurrency } : {}),
        ...(processRuntime.interval !== undefined ? { interval: processRuntime.interval } : {}),
        ...(processRuntime.leaseTtl !== undefined ? { leaseTtl: processRuntime.leaseTtl } : {}),
        ...(processRuntime.prefix !== undefined ? { prefix: processRuntime.prefix } : {}),
        ...(options.processTimings && Object.keys(options.processTimings).length ? { timings: options.processTimings } : {}),
      }
    : undefined
  const leaseDatabaseImport = processRuntime ? options.leaseDatabaseImport : undefined
  const scheduleStoreOptions = processRuntime?.prefix !== undefined ? { prefix: processRuntime.prefix } : {}
  const memoryStores = processRuntime && options.memoryProcessStores
  const runDatabase = options.runDatabase
  const memoryRunStore = memoryStores && !runDatabase
  const runStoreFactory = memoryRunStore ? "createMemoryScheduleRunStore" : "createKVScheduleRunStore"
  return [
    "import { definePlugin } from 'nitro'",
    ...(installInventory ? [`import { setHostScheduleInventory } from ${JSON.stringify(scheduleStateModule)}`] : []),
    ...(options.inventoryRegistryFile
      ? [`import inventoryRegistry from ${JSON.stringify(moduleImportSpecifier(options.pluginFile, options.inventoryRegistryFile))}`]
      : []),
    ...(providerWake
      ? [
          `import scheduleRegistry from ${JSON.stringify(moduleImportSpecifier(options.pluginFile, options.providerRegistryFile))}`,
          `import { executeCloudflareStaticSchedules } from ${JSON.stringify(options.runtimeImport ?? scheduleStaticRuntimeModule)}`,
        ]
      : []),
    ...(runDatabase && !processRuntime
      ? [`import { createKVScheduleRunStore, setScheduleRunStore } from ${JSON.stringify(scheduleRuntimeModule)}`]
      : []),
    ...(options.recordHostRuns ? [`import { executeStaticSchedule as executeRecordedSchedule } from ${JSON.stringify(scheduleRuntimeModule)}`] : []),
    ...(runDatabase ? [`import { useScheduleStorage } from ${JSON.stringify(runDatabase.from)}`] : []),
    ...(processRuntime
      ? [
          `import { logScheduleRuntimeError, normalizeScheduleRuntimeError } from ${JSON.stringify(options.runtimeImport ?? scheduleStaticRuntimeModule)}`,
          `import { ${runStoreFactory} } from ${JSON.stringify(scheduleRuntimeModule)}`,
          `import { installProcessScheduleRuntime, onShutdown } from ${JSON.stringify(scheduleProcessRuntimeModule)}`,
          ...(leaseDatabaseImport ? [`import { useLeases } from ${JSON.stringify(leaseDatabaseImport)}`] : []),
          `import staticScheduleRegistry from ${JSON.stringify(moduleImportSpecifier(options.pluginFile, options.staticRegistryFile))}`,
        ]
      : []),
    ...(!memoryStores && processRuntime && !runDatabase
      ? [`import { scheduleKVStorage } from ${JSON.stringify(scheduleKVRuntimeModule)}`]
      : []),
    ...(options.startedRegistryFile
      ? [
          `import { installStartedSchedules } from ${JSON.stringify(scheduleRuntimeModule)}`,
          `import startedScheduleRegistry from ${JSON.stringify(moduleImportSpecifier(options.pluginFile, options.startedRegistryFile))}`,
        ]
      : []),
    "",
    ...(processRuntime
      ? [
          `const processRuntimeOptions = ${JSON.stringify(processRuntimeOptions, null, 2)}`,
          ...(memoryRunStore ? [] : [`const scheduleStoreOptions = { ...${JSON.stringify({ ...scheduleStoreOptions, ...(options.retention ? { retention: options.retention } : {}) }, null, 2)}, kvStore: ${runDatabase ? `useScheduleStorage({ database: ${JSON.stringify(runDatabase.name)} })` : "scheduleKVStorage"} }`]),
          "",
        ]
      : []),
    "export default definePlugin((nitroApp) => {",
    ...(installInventory
      ? [`  setHostScheduleInventory({ timings: ${JSON.stringify(options.hostTimings)}${options.inventoryRegistryFile ? ", registry: inventoryRegistry" : ""} })`]
      : []),
    ...(options.startedRegistryFile
      ? [
          "  installStartedSchedules({ registry: startedScheduleRegistry })",
        ]
      : []),
    ...(runDatabase && !processRuntime
      ? [`  setScheduleRunStore(createKVScheduleRunStore({ kvStore: useScheduleStorage({ database: ${JSON.stringify(runDatabase.name)} })${options.retention ? `, retention: ${JSON.stringify(options.retention)}` : ""} }))`]
      : []),
    ...(providerWake
      ? [
          "  nitroApp.hooks.hook('cloudflare:scheduled', async (event) => {",
          `    await executeCloudflareStaticSchedules(event, { ${[
            options.recordHostRuns ? "run: executeRecordedSchedule, " : "",
            Object.keys(options.cronOverrides).length ? `cronOverrides: ${JSON.stringify(options.cronOverrides)}, ` : "",
            "registry: scheduleRegistry",
            Object.keys(options.timeZoneCrons).length ? `, timeZoneCrons: ${JSON.stringify(options.timeZoneCrons)}` : "",
            Object.keys(options.triggerCrons).length ? `, triggerCrons: ${JSON.stringify(options.triggerCrons)}` : "",
          ].join("")} })`,
          "  })",
        ]
      : []),
    ...(processRuntime
      ? [
          "  function captureRuntimeError(error: unknown) {",
          "    let runtimeError: Error",
          "    try {",
          "      runtimeError = normalizeScheduleRuntimeError(error)",
          "    }",
          "    catch {",
          "      return",
          "    }",
          "    try {",
          "      logScheduleRuntimeError(error, runtimeError)",
          "    }",
          "    catch {}",
          "    try {",
          "      nitroApp.captureError?.(runtimeError, { tags: ['vitehub-schedule'] })",
          "    }",
          "    catch {}",
          "  }",
          ...(leaseDatabaseImport
            ? [
                "  let leases",
                "  try {",
                "    leases = useLeases()",
                "  }",
                "  catch {",
                "    console.warn('[vitehub:schedule] Schedule leases need the default or only Database, and the app has several without a `default`, or none. Each server process runs every Schedule. Name one Database `default` to run more than one server.')",
                "  }",
              ]
            : []),
          "  const runtimeInstallation = installProcessScheduleRuntime({",
          "    ...processRuntimeOptions,",
          ...(leaseDatabaseImport ? ["    ...(leases ? { leases } : {}),"] : []),
          "    onError: captureRuntimeError,",
          "    registry: staticScheduleRegistry,",
          `    scheduleRunStore: ${runStoreFactory}(${memoryRunStore ? "" : "scheduleStoreOptions"}),`,
          "  }).then(",
          "    controller => ({ controller }),",
          "    error => {",
          "      captureRuntimeError(error)",
          "      return { error }",
          "    },",
          "  )",
          "  // ViteHub runs this drain on a stop signal, before the server closes HTTP, or when Nitro closes.",
          "  onShutdown(nitroApp, 'schedule', () => runtimeInstallation.then(async (result) => {",
          "    if ('controller' in result) await result.controller.close()",
          "  }).catch(captureRuntimeError))",
        ]
      : []),
    "})",
    "",
    `export const vitehubScheduleDefinitions = ${JSON.stringify(options.providerDefinitions.map(definition => definition.name))}`,
    "",
  ].join("\n")
}

interface NitroHostSchedule {
  cron: string
  inTimeZone?: boolean
  name: string
}

interface NitroVercelScheduleRoute {
  handler: string
  name: string
  route: string
}

interface NitroVercelScheduleRoutes {
  error?: SerializedScheduleError
  routes: NitroVercelScheduleRoute[]
}

interface RenderNitroScheduleModuleOptions {
  crons: string[]
  netlifyEntryFile: string
  runnerFile: string
  schedules: NitroHostSchedule[]
  vercel: NitroVercelScheduleRoutes
}

interface SerializedScheduleError {
  code: string
  message: string
  name: string
}

function serializeScheduleError(error: Error & { code: string }): SerializedScheduleError {
  return { ...error, code: error.code, message: error.message, name: error.name }
}

function resolveNitroVercelScheduleRoutes(root: string, schedules: NitroHostSchedule[], standaloneNames: string[]): NitroVercelScheduleRoutes {
  const paths = new Map<string, string>()
  for (const name of [...schedules.map(schedule => schedule.name), ...standaloneNames]) {
    const path = getVercelSchedulePath(name)
    const existing = paths.get(path)
    if (existing !== undefined) {
      const error = scheduleErrorDiagnostics.SCHEDULE_R0005({ message: `Schedule "${name}" and "${existing}" both use the same Vercel cron path: ${path}` })
      return { error: serializeScheduleError(error), routes: [] }
    }
    paths.set(path, name)
  }
  return {
    routes: schedules.map(({ name }, index) => ({
      handler: resolve(root, generatedNitroVercelRoutes, `${index}.mjs`),
      name,
      route: getVercelSchedulePath(name),
    })),
  }
}

function renderNitroScheduleRunner(options: { recordRuns: boolean, registryFile: string, runtimeImport: string, schedules: NitroHostSchedule[] }): string {
  const crons = Object.fromEntries(options.schedules.map(schedule => [schedule.name, schedule.cron]))
  const timeZoneNames = options.schedules.filter(schedule => schedule.inTimeZone).map(schedule => schedule.name)
  return [
    'import { useNitroApp } from "nitro/app"',
    `import scheduleRegistry from ${JSON.stringify(options.registryFile)}`,
    `import { ${options.recordRuns ? "" : "executeStaticSchedule, "}isTimeZoneWakeDue, missingScheduleDefinitionError, scheduledWakeTime, unwrapScheduleDefinition } from ${JSON.stringify(options.runtimeImport)}`,
    ...(options.recordRuns ? [`import { executeStaticSchedule } from ${JSON.stringify(scheduleRuntimeModule)}`] : []),
    "",
    `const crons = ${JSON.stringify(crons)}`,
    `const timeZoneNames = new Set(${JSON.stringify(timeZoneNames)})`,
    "",
    "export async function runViteHubSchedule(name) {",
    "  const scheduledAt = scheduledWakeTime(crons[name])",
    "  await useNitroApp().ready",
    "  const loader = scheduleRegistry[name]",
    "  const definition = loader ? unwrapScheduleDefinition(await loader()) : undefined",
    "  if (!definition) throw missingScheduleDefinitionError(name)",
    "  if (timeZoneNames.has(name) && !isTimeZoneWakeDue(definition, name, scheduledAt)) return",
    "  await executeStaticSchedule({ cron: crons[name], definition, name, scheduledAt })",
    "}",
    "",
  ].join("\n")
}

function renderNitroVercelScheduleHandler(options: { runnerFile: string, runtimeImport: string }): string {
  return [
    'import { defineHandler } from "nitro/h3"',
    `import { isScheduleCronAuthorized } from ${JSON.stringify(options.runtimeImport)}`,
    `import { runViteHubSchedule } from ${JSON.stringify(options.runnerFile)}`,
    "",
    "export function defineVercelScheduleHandler(name) {",
    "  return defineHandler(async (event) => {",
    "    const cronSecret = process.env.CRON_SECRET",
    "    if (!cronSecret) return new Response('Unauthorized. Set CRON_SECRET in the Vercel project to run Schedules.', { status: 401 })",
    "    if (!isScheduleCronAuthorized(event.req.headers.get('authorization'), cronSecret)) return new Response('Unauthorized.', { status: 401 })",
    "    await runViteHubSchedule(name)",
    "    return new Response(null, { status: 204 })",
    "  })",
    "}",
    "",
  ].join("\n")
}

function renderNitroVercelScheduleRoute(handlerFile: string, name: string): string {
  return [
    `import { defineVercelScheduleHandler } from ${JSON.stringify(handlerFile)}`,
    "",
    `export default defineVercelScheduleHandler(${JSON.stringify(name)})`,
    "",
  ].join("\n")
}

function renderNitroScheduleModule(options: RenderNitroScheduleModuleOptions): string {
  let netlifyFunctionNames = new Map<string, string>()
  let netlifyNameError: SerializedScheduleError | undefined
  try {
    netlifyFunctionNames = netlifyScheduleFunctionNames(options.schedules)
  }
  catch (error) {
    if (!scheduleErrorDiagnostics.SCHEDULE_R0006.is(error)) throw error
    netlifyNameError = serializeScheduleError(error)
  }
  const netlifySchedules = options.schedules.map(schedule => ({ ...schedule, functionName: netlifyFunctionNames.get(schedule.name) }))
  const crons = Object.fromEntries(options.schedules.map(schedule => [schedule.name, schedule.cron]))
  const vercelRoutes = options.vercel.routes.map(({ handler, name, route }) => ({ handler, route, schedule: crons[name] }))
  return [
    "import { cp, rm, writeFile } from 'node:fs/promises'",
    "import { join } from 'node:path'",
    "",
    `const crons = ${JSON.stringify(options.crons)}`,
    `const netlifySchedules = ${JSON.stringify(netlifySchedules)}`,
    `const netlifyNameError = ${JSON.stringify(netlifyNameError ?? null)}`,
    `const netlifyEntryFile = ${JSON.stringify(options.netlifyEntryFile)}`,
    `const runnerFile = ${JSON.stringify(options.runnerFile)}`,
    `const vercelRoutes = ${JSON.stringify(vercelRoutes)}`,
    `const vercelPathError = ${JSON.stringify(options.vercel.error ?? null)}`,
    "",
    "function dedupeCloudflareCrons(nitro) {",
    "  const wrangler = nitro.options.cloudflare?.wrangler",
    "  if (!wrangler?.triggers || !Array.isArray(wrangler.triggers.crons)) return",
    "  wrangler.triggers.crons = [...new Set(wrangler.triggers.crons.filter((cron) => typeof cron === 'string'))]",
    "}",
    "",
    "async function writeNetlifyScheduleFunctions(nitro) {",
    "  // Netlify Build reads generated sources from functions-internal or v1/functions, then bundles into functions.",
    "  // Keeping schedules in Nitro's cleaned output also removes functions for deleted or renamed Schedules.",
    "  const { dir: functionsDir, serverDir } = nitro.options.output",
    "  for (const { cron, functionName, name } of netlifySchedules) {",
    "    const functionDir = join(functionsDir, functionName)",
    "    await rm(functionDir, { force: true, recursive: true })",
    "    // Netlify deploys each function directory alone, so each one gets its own copy of the server bundle.",
    "    await cp(serverDir, functionDir, { filter: source => source !== join(serverDir, 'server.mjs'), recursive: true })",
    "    await writeFile(join(functionDir, `${functionName}.mjs`), [",
    "      \"import { runViteHubSchedule } from './main.mjs'\",",
    "      '',",
    "      'export default async function vitehubNetlifySchedule() {',",
    "      `  await runViteHubSchedule(${JSON.stringify(name)})`,",
    "      '  return new Response(null, { status: 204 })',",
    "      '}',",
    "      '',",
    "      `export const config = ${JSON.stringify({ includedFiles: ['**'], nodeBundler: 'none', schedule: cron })}`,",
    "      '',",
    "    ].join('\\n'))",
    "  }",
    "}",
    "",
    "async function setupNetlifySchedules(nitro) {",
    "  if (netlifyNameError) throw Object.assign(new Error(netlifyNameError.message), netlifyNameError)",
    "  if (!netlifySchedules.length) return",
    "  // The server bundle keeps Nitro's entry and also exports the Schedule runner for the scheduled functions.",
    "  await writeFile(netlifyEntryFile, `export { default } from ${JSON.stringify(nitro.options.entry)}\\nexport { runViteHubSchedule } from ${JSON.stringify(runnerFile)}\\n`)",
    "  nitro.options.entry = netlifyEntryFile",
    "  // Register after all modules have installed their compiled writers, including Database migrations.",
    "  nitro.hooks.hookOnce('build:before', () => {",
    "    nitro.hooks.hook('compiled', writeNetlifyScheduleFunctions)",
    "  })",
    "}",
    "",
    "function setupVercelSchedules(nitro) {",
    "  if (vercelPathError) throw Object.assign(new Error(vercelPathError.message), vercelPathError)",
    "  if (!vercelRoutes.length) return",
    "  for (const { handler, route } of vercelRoutes) {",
    "    nitro.options.handlers.push({ route, lazy: true, handler })",
    "    nitro.options.routeRules[route] = { ...nitro.options.routeRules[route], cache: false, isr: false }",
    "  }",
    "  const base = nitro.options.baseURL.replace(/\\/$/, '')",
    "  const vercelCrons = vercelRoutes.map(({ route, schedule }) => ({ path: `${base}${route}`, schedule }))",
    "  nitro.options.vercel ??= {}",
    "  nitro.options.vercel.config ??= {}",
    "  const paths = new Set(vercelCrons.map(cron => cron.path))",
    "  const existing = Array.isArray(nitro.options.vercel.config.crons) ? nitro.options.vercel.config.crons.filter(cron => !paths.has(cron?.path)) : []",
    "  nitro.options.vercel.config.crons = [...existing, ...vercelCrons]",
    "}",
    "",
    "export default async function vitehubScheduleModule(nitro) {",
    "  nitro.options.cloudflare ??= {}",
    "  nitro.options.cloudflare.wrangler ??= {}",
    "  nitro.options.cloudflare.wrangler.triggers ??= {}",
    "  const existingCrons = Array.isArray(nitro.options.cloudflare.wrangler.triggers.crons) ? nitro.options.cloudflare.wrangler.triggers.crons : []",
    "  nitro.options.cloudflare.wrangler.triggers.crons = [...new Set([...existingCrons, ...crons])]",
    "  nitro.hooks.hook('build:before', dedupeCloudflareCrons)",
    "  if (nitro.options.preset === 'netlify') await setupNetlifySchedules(nitro)",
    "  if (nitro.options.preset === 'vercel') setupVercelSchedules(nitro)",
    "}",
    "",
  ].join("\n")
}

function renderScheduleRegistryTypes(importBase = schedulePackageName): string {
  return [
    `import type { ScheduleRegistryDefinition } from ${JSON.stringify(importBase)}`,
    "",
    "declare const registry: Record<string, () => Promise<ScheduleRegistryDefinition | { default?: ScheduleRegistryDefinition }>>",
    "export default registry",
    "",
  ].join("\n")
}

interface WriteNitroSchedulePluginOptions {
  cronOverrides: ScheduleCronOverrides
  triggerCrons: Readonly<Record<string, string>>
  hostTimings: Record<string, { cron: string, timeZone?: string }>
  inventoryDefinitions: DiscoveredScheduleDefinition[]
  leaseDatabaseImport?: string
  runDatabase?: InternalScheduleNitroConfigOptions["runDatabase"]
  recordHostRuns: boolean
  memoryProcessStores?: boolean
  startableDefinitions: DiscoveredScheduleDefinition[]
  timeZoneCrons: ScheduleTimeZoneCrons
  crons: string[]
  importBase?: string
  hostSchedules: NitroHostSchedule[]
  processRuntime?: ScheduleProcessRuntimeOptions
  processTimings?: Record<string, { cron: string, timeZone?: string }>
  providerDefinitions: DiscoveredScheduleDefinition[]
  retention?: Duration
  standaloneScheduleNames: string[]
  staticDefinitions: DiscoveredScheduleDefinition[]
  runtimeImport?: string
}

async function writeNitroSchedulePlugin(root: string, options: WriteNitroSchedulePluginOptions): Promise<string> {
  const pluginFile = resolve(root, generatedNitroSchedulePlugin)
  const moduleFile = resolve(root, generatedNitroScheduleModule)
  const providerRegistryFile = resolve(root, generatedNitroProviderRegistry)
  const staticRegistryFile = resolve(root, generatedNitroStaticRegistry)
  const startedRegistryFile = options.startableDefinitions.length ? resolve(root, generatedNitroStartedRegistry) : undefined
  const inventoryRegistryFile = options.inventoryDefinitions.length ? resolve(root, generatedNitroInventoryRegistry) : undefined
  const writes = [
    writeFileIfChanged(pluginFile, renderNitroSchedulePlugin({
      cronOverrides: options.cronOverrides,
      triggerCrons: options.triggerCrons,
      hostTimings: options.hostTimings,
      inventoryRegistryFile,
      timeZoneCrons: options.timeZoneCrons,
      leaseDatabaseImport: options.leaseDatabaseImport,
      runDatabase: options.runDatabase,
      recordHostRuns: options.recordHostRuns,
      memoryProcessStores: options.memoryProcessStores,
      pluginFile,
      startedRegistryFile,
      processRuntime: options.processRuntime,
      ...(options.processTimings ? { processTimings: options.processTimings } : {}),
      providerDefinitions: options.providerDefinitions,
      providerRegistryFile,
      ...(options.retention ? { retention: options.retention } : {}),
      staticRegistryFile,
      runtimeImport: options.runtimeImport,
    })),
  ]
  if (inventoryRegistryFile) {
    writes.push(writeFileIfChanged(inventoryRegistryFile, createRuntimeRegistryContents(inventoryRegistryFile, options.inventoryDefinitions)))
    writes.push(writeFileIfChanged(inventoryRegistryFile.replace(/\.js$/, ".d.ts"), renderScheduleRegistryTypes(options.importBase)))
  }
  if (startedRegistryFile) {
    writes.push(writeFileIfChanged(startedRegistryFile, createRuntimeRegistryContents(startedRegistryFile, options.startableDefinitions)))
    writes.push(writeFileIfChanged(startedRegistryFile.replace(/\.js$/, ".d.ts"), renderScheduleRegistryTypes(options.importBase)))
  }
  if (options.processRuntime) {
    writes.push(writeFileIfChanged(staticRegistryFile, createRuntimeRegistryContents(staticRegistryFile, options.staticDefinitions)))
    writes.push(writeFileIfChanged(staticRegistryFile.replace(/\.js$/, ".d.ts"), renderScheduleRegistryTypes(options.importBase)))
  }
  if (options.providerDefinitions.length > 0) {
    writes.push(writeFileIfChanged(providerRegistryFile, createRuntimeRegistryContents(providerRegistryFile, options.providerDefinitions)))
    writes.push(writeFileIfChanged(providerRegistryFile.replace(/\.js$/, ".d.ts"), renderScheduleRegistryTypes(options.importBase)))
    const runnerFile = resolve(root, generatedNitroScheduleRunner)
    const vercelHandlerFile = resolve(root, generatedNitroVercelHandler)
    const runtimeImport = options.runtimeImport ?? scheduleStaticRuntimeModule
    writes.push(writeFileIfChanged(runnerFile, renderNitroScheduleRunner({ recordRuns: options.recordHostRuns, registryFile: providerRegistryFile, runtimeImport, schedules: options.hostSchedules })))
    writes.push(writeFileIfChanged(vercelHandlerFile, renderNitroVercelScheduleHandler({ runnerFile, runtimeImport })))
    const vercel = resolveNitroVercelScheduleRoutes(root, options.hostSchedules, options.standaloneScheduleNames)
    for (const { handler, name } of vercel.routes) writes.push(writeFileIfChanged(handler, renderNitroVercelScheduleRoute(vercelHandlerFile, name)))
    writes.push(writeFileIfChanged(moduleFile, renderNitroScheduleModule({
      crons: options.crons,
      netlifyEntryFile: resolve(root, generatedNitroNetlifyEntry),
      runnerFile,
      schedules: options.hostSchedules,
      vercel,
    })))
  }
  await Promise.all(writes)
  return generatedNitroSchedulePlugin
}

function hasServerScheduleDefinitions(definitions: DiscoveredScheduleDefinition[]): boolean {
  return definitions.some(isServerScheduleDefinition)
}

function hasViteSuffixScheduleDefinitions(definitions: DiscoveredScheduleDefinition[]): boolean {
  return definitions.some(definition => definition.source === "vite-suffix")
}

function selectNitroScheduleDefinitions(definitions: DiscoveredScheduleDefinition[], options: ScheduleOptions): DiscoveredScheduleDefinition[] {
  if (options.providerOutput === false || options.providerOutput === "standalone") return []
  if (options.providerOutput === "nitro") return definitions
  return definitions.filter(isServerScheduleDefinition)
}

function selectHostCronDefinitions(definitions: DiscoveredScheduleDefinition[], options: ScheduleOptions): DiscoveredScheduleDefinition[] {
  return resolveProcessRuntimeOptions(options.runtime) && options.providerOutput !== "nitro" ? [] : selectNitroScheduleDefinitions(definitions, options)
}

async function inspectScheduleResources(definitions: DiscoveredScheduleDefinition[], options: ScheduleOptions, output: { nitro: boolean, standalone: DiscoveredScheduleDefinition[] }): Promise<ViteHubResourceSummary[]> {
  const overrides = resolveCronOverrides(options.cron, definitions)
  const nitro = await readDefinitionCrons(output.nitro ? selectHostCronDefinitions(definitions, options) : [], overrides)
  const standalone = await readDefinitionCrons(output.standalone.filter(definition => !nitro.has(definition.name)), overrides)
  const resource = (definition: string, cron: string, inStandalone: boolean): ViteHubResourceSummary => ({
    definition,
    host: "cloudflare",
    kind: "cloudflare-cron",
    name: cronWithWeekdayNames(cron),
    note: inStandalone
      ? "Cloudflare runs the Schedule from `triggers.crons` in the Wrangler config of the standalone Schedule Worker."
      : "Cloudflare runs the Schedule from `triggers.crons` in the Wrangler config.",
    owner: "schedule",
    ...(inStandalone ? { standalone: true } : {}),
  })
  return [
    ...[...nitro].map(([definition, cron]) => resource(definition, cron, false)),
    ...[...standalone].map(([definition, cron]) => resource(definition, cron, true)),
  ]
}

function selectStandaloneProviderSource(definitions: DiscoveredScheduleDefinition[], options: ScheduleOptions): DiscoveredScheduleDefinition["source"] | undefined {
  if (options.providerOutput === "auto" || options.providerOutput === undefined) {
    return hasServerScheduleDefinitions(definitions) ? "vite-suffix" : undefined
  }
}

function shouldInstallNitroSchedulePlugin(definitions: DiscoveredScheduleDefinition[], options: ScheduleNitroConfigOptions, startable: number): boolean {
  return selectNitroScheduleDefinitions(definitions, options).length > 0 || options.runtime !== undefined || startable > 0
    || (options.nitroOwnsPaths === true && definitions.length > 0)
}

function shouldEmitStandaloneProviderOutput(definitions: DiscoveredScheduleDefinition[], options: ScheduleOptions): boolean {
  if (options.providerOutput === false || options.providerOutput === "nitro") return false
  if (options.providerOutput === "standalone") return definitions.length > 0
  if (hasServerScheduleDefinitions(definitions)) return hasViteSuffixScheduleDefinitions(definitions)
  return definitions.length > 0
}

function readNitroPreset(nitro: unknown): string {
  return isObject(nitro) && typeof nitro.preset === "string"
    ? nitro.preset
    : process.env.NITRO_PRESET || process.env.SERVER_PRESET || process.env.VITEHUB_HOST || ""
}

export async function createScheduleNitroConfig(options: ScheduleNitroConfigOptions = {}): Promise<NitroConfig | null> {
  const processRuntime = resolveProcessRuntimeOptions(options.runtime)
  const retention = resolveScheduleRetention(options.retention, processRuntime)
  const roots = resolveSchedulePluginRoots(options.root || process.cwd(), options)
  const internal = options as InternalScheduleNitroConfigOptions
  const hints = internal.hints ?? { root: options.root ?? roots.projectRoot, command: "build" as const }
  if (options.command === "build" && !internal.preliminary && !internal.hints) startViteHubHints(hints)
  // SAFETY: Only `hubSchedule()` passes the internal `contributions` field; public callers leave it undefined.
  const contributions = (options as InternalScheduleNitroConfigOptions).contributions
    ?? await collectScheduleContributions(options.plugins, { projectRoot: roots.projectRoot, root: roots.viteRoot, serverDirs: options.serverDirs })
  const definitions = discoverScheduleDefinitions({
    contributions,
    rootDir: roots.viteRoot,
    serverDirs: options.serverDirs,
    serverRootDir: roots.projectRoot,
  })
  const startableDefinitions = discoverStartableScheduleDefinitions({
    contributions,
    timers: options.timers,
    rootDir: roots.viteRoot,
    serverDirs: options.serverDirs,
    serverRootDir: roots.projectRoot,
  })
  const cronOverrides = resolveCronOverrides(options.cron, (options as InternalScheduleNitroConfigOptions).preliminary ? undefined : definitions)
  const installNitroPlugin = shouldInstallNitroSchedulePlugin(definitions, options, startableDefinitions.length)
  const nitroPreset = readNitroPreset(options.nitro)
  const nitroDefinitions = selectHostCronDefinitions(definitions, options)
  const cloudflare = (internal.resolvedNitroPreset ?? nitroPreset).startsWith("cloudflare")
  const recordHostRuns = installNitroPlugin && internal.runDatabase !== undefined && nitroDefinitions.length > 0
    && (cloudflare || (internal.resolvedNitroPreset ?? nitroPreset).startsWith("vercel"))
  const runDatabase = installNitroPlugin && (recordHostRuns || (processRuntime && internal.memoryProcessStores)) ? internal.runDatabase : undefined
  const standaloneProviderSource = selectStandaloneProviderSource(definitions, options)
  const standaloneDefinitions = (options.runtime === undefined || options.providerOutput === "standalone")
    && shouldEmitStandaloneProviderOutput(definitions, options)
    ? definitions.filter(definition => standaloneProviderSource === undefined || definition.source === standaloneProviderSource)
    : []
  if (options.command === "build" && !internal.preliminary && cloudflare && !processRuntime
    && definitions.length + startableDefinitions.length > 0 && (!runDatabase || standaloneDefinitions.some(definition => !nitroDefinitions.includes(definition)))) {
    reportViteHubHint(hints, scheduleErrorDiagnostics.SCHEDULE_RUNS_IN_WORKER_MEMORY())
  }
  const vercelDefinitions = options.command === "build" && nitroPreset.startsWith("vercel") ? standaloneDefinitions : []
  if (!installNitroPlugin && !vercelDefinitions.length) return null

  let nitro = options.nitro
  if (vercelDefinitions.length) {
    nitro = mergeNitroVercelCrons(nitro, vercelDefinitions, await readDefinitionCrons(vercelDefinitions, cronOverrides))
  }
  if (!installNitroPlugin) return nitro as NitroConfig

  if (processRuntime && options.command === "build" && !internal.preliminary && !internal.leaseDatabaseImport) {
    reportViteHubHint(hints, scheduleErrorDiagnostics.SCHEDULE_PROCESS_CLAIMS_IN_MEMORY())
  }
  const nitroCrons = options.command === "build" ? await readDefinitionCrons(nitroDefinitions, cronOverrides) : new Map<string, string>()
  const timeZoneCrons = options.command === "build" ? readTimeZoneCrons(nitroDefinitions, cronOverrides) : {}
  const triggerCrons = Object.fromEntries([...nitroCrons].map(([name, cron]) => [name, cronWithWeekdayNames(cron)]))
  const crons = [...new Set(Object.values(triggerCrons))]
  const hostSchedules = [...nitroCrons].map(([name, cron]) => ({ cron, ...(Object.hasOwn(timeZoneCrons, name) ? { inTimeZone: true } : {}), name }))
  const nitroDefinitionNames = new Set(nitroDefinitions.map(definition => definition.name))
  const staticDefinitions = definitions.filter(definition =>
    !nitroDefinitionNames.has(definition.name)
    && !(processRuntime && options.providerOutput === "standalone")
  )
  if (processRuntime) {
    for (const definition of staticDefinitions) assertStaticScheduleCron(definition.handler)
  }
  const processTimings = processRuntime
    ? Object.fromEntries(staticDefinitions.flatMap((definition) => {
        const override = cronOverrides && Object.hasOwn(cronOverrides, definition.name) ? cronOverrides[definition.name] : undefined
        if (override) {
          parseScheduleCronExpression(override, `Schedule \`cron\` for "${definition.name}"`)
          return [[definition.name, { cron: override, timeZone: "UTC" }]]
        }
        const timing = options.command === "build" ? readStaticScheduleTiming(definition.handler) : undefined
        return timing ? [[definition.name, timing]] : []
      }))
    : undefined
  const processNames = new Set(processRuntime ? staticDefinitions.map(definition => definition.name) : [])
  const hostTimings = new Map<string, { cron: string, timeZone?: string }>()
  const inventoryDefinitions = definitions.filter(({ name, handler }) => {
    if (processNames.has(name)) return false
    const override = options.providerOutput !== false && cronOverrides && Object.hasOwn(cronOverrides, name) ? cronOverrides[name] : undefined
    const timing = override ? { cron: override, timeZone: "UTC" } : options.command === "build" ? readStaticScheduleTiming(handler) : undefined
    if (!timing) return true
    hostTimings.set(name, timing)
    return false
  })
  const plugin = await writeNitroSchedulePlugin(roots.projectRoot, {
    cronOverrides: Object.fromEntries(Object.entries(cronOverrides ?? {}).filter(([name]) => nitroDefinitionNames.has(name))),
    triggerCrons,
    hostTimings: Object.fromEntries(hostTimings),
    inventoryDefinitions,
    crons,
    importBase: (options as InternalScheduleVitePluginOptions).importBase,
    leaseDatabaseImport: internal.leaseDatabaseImport,
    runDatabase,
    recordHostRuns,
    memoryProcessStores: internal.memoryProcessStores,
    hostSchedules,
    timeZoneCrons,
    processRuntime,
    ...(processTimings ? { processTimings } : {}),
    providerDefinitions: nitroDefinitions,
    ...(retention ? { retention } : {}),
    standaloneScheduleNames: standaloneDefinitions.map(definition => definition.name),
    startableDefinitions,
    staticDefinitions,
    runtimeImport: (options as InternalScheduleVitePluginOptions).runtimeImport,
  })
  return mergeNitroScheduleConfig(nitro, {
    crons,
    module: options.nitroOwnsPaths
      ? resolve(roots.projectRoot, generatedNitroScheduleModule)
      : generatedNitroScheduleModule,
    plugin: options.nitroOwnsPaths
      ? resolve(roots.projectRoot, plugin)
      : plugin,
    providerWake: nitroDefinitions.length > 0,
  })
}

export function hubSchedule(options: ScheduleOptions = {}): ScheduleVitePlugin {
  const internalOptions = options as InternalScheduleVitePluginOptions
  let resolved: ResolvedConfig | undefined
  let emitStandaloneProviderOutput = true
  let projectRoot: string | undefined
  let providerOutput: ProviderOutputCatalog | undefined
  const providerOutputGenerations = createProviderDeploymentOutputGenerationState()
  const providerOutputEnvironment = createProviderOutputEnvironmentOwner(SCHEDULE_VITE_PLUGIN_NAME)
  let nitroPreset: string | undefined
  let standaloneProviderSource: DiscoveredScheduleDefinition["source"] | undefined
  let serverDirs: string[] | undefined
  let viteRoot: string | undefined
  let contributions: CollectedScheduleContribution[] = []
  let command: "build" | "serve" | undefined
  let leaseDatabase = false
  const processStorageOptions = (hasPlugin: (name: string) => boolean) => {
    leaseDatabase = hasPlugin(databaseVitePluginName)
    return {
      ...(leaseDatabase ? { leaseDatabaseImport: internalOptions.databaseImport ?? "@vite-hub/database" } : {}),
      memoryProcessStores: internalOptions.requireKVPluginForProcessStores && !hasPlugin("@vite-hub/kv/vite"),
    }
  }

  async function collectPluginScheduleContributions(plugins: readonly unknown[] | undefined, roots: ReturnType<typeof resolveSchedulePluginRoots>, dirs = serverDirs) {
    return await collectScheduleContributions(plugins, { projectRoot: roots.projectRoot, root: roots.viteRoot, serverDirs: dirs })
  }

  function discoverRegistrySchedules() {
    if (!projectRoot || !viteRoot) {
      return []
    }

    return discoverScheduleDefinitions({
      contributions,
      rootDir: viteRoot,
      serverDirs,
      serverRootDir: projectRoot,
    })
  }

  function createRegistryContents() {
    return renderScheduleRegistryModule(discoverRegistrySchedules())
  }

  async function writeRegistryTypes(roots: ReturnType<typeof resolveSchedulePluginRoots>, definitions: DiscoveredScheduleDefinition[]) {
    const startable = discoverStartableScheduleDefinitions({ contributions, timers: options.timers, rootDir: roots.viteRoot, serverDirs, serverRootDir: roots.projectRoot })
    await writeScheduleTypes(roots.projectRoot, definitions, startable, internalOptions.importBase)
  }

  const plugin: Plugin & ContributingPlugin<"workflows"> = {
    name: SCHEDULE_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      workflows: async (context) => {
        const roots = resolveSchedulePluginRoots(context.root, options)
        const dirs = context.serverDirs ? [...context.serverDirs] : serverDirs
        return scheduleTimerWorkflowContributions({
          timers: options.timers,
          contributions: await collectPluginScheduleContributions(context.plugins, roots, dirs),
          rootDir: roots.viteRoot,
          serverDirs: dirs,
          serverRootDir: roots.projectRoot,
        })
      },
    },
    async config(config: UserConfig & { [VITEHUB_SERVER_DIRS]?: string[] }, env) {
      command = env.command
      serverDirs = config[VITEHUB_SERVER_DIRS] ?? serverDirs
      const roots = resolveSchedulePluginRoots(config.root || process.cwd(), options)
      contributions = await collectPluginScheduleContributions(config.plugins, roots)
      if (command === "build") assertScheduleWorkflowPlugin(config.plugins, discoverStartableScheduleDefinitions({ contributions, timers: options.timers, rootDir: roots.viteRoot, serverDirs, serverRootDir: roots.projectRoot }))
      const definitions = discoverScheduleDefinitions({
        contributions,
        rootDir: roots.viteRoot,
        serverDirs,
        serverRootDir: roots.projectRoot,
      })
      await writeRegistryTypes(roots, definitions)
      emitStandaloneProviderOutput = (options.runtime === undefined || options.providerOutput === "standalone") && shouldEmitStandaloneProviderOutput(definitions, options)
      standaloneProviderSource = selectStandaloneProviderSource(definitions, options)
      const nitroOptions: InternalScheduleNitroConfigOptions = {
        ...options,
        command: env.command,
        contributions,
        nitroOwnsPaths: hasNitroConfigContext(config),
        nitro: (config as { nitro?: unknown }).nitro,
        ...processStorageOptions(typeof Reflect.get(config, VITEHUB_NUXT_HINTS) === "function"
          ? name => hasVitePlugin(config.plugins, name)
          : name => hasViteConfigPlugin(env, name)),
        preliminary: true,
        root: config.root || process.cwd(),
        serverDirs,
      }
      const nitro = await createScheduleNitroConfig(nitroOptions)
      if (!nitro) return null
      ;(config as ViteConfigWithNitro).nitro = nitro
    },
    async configResolved(config) {
      startViteHubHints(config)
      resolved = config
      providerOutput = useProviderOutputCatalog(config)
      const roots = resolveSchedulePluginRoots(config.root, options)
      projectRoot = roots.projectRoot
      viteRoot = roots.viteRoot
      contributions = await collectPluginScheduleContributions(config.plugins, roots)
      const definitions = discoverRegistrySchedules()
      await writeRegistryTypes(roots, definitions)
      emitStandaloneProviderOutput = (options.runtime === undefined || options.providerOutput === "standalone") && shouldEmitStandaloneProviderOutput(definitions, options)
      standaloneProviderSource = selectStandaloneProviderSource(definitions, options)
      const storage = processStorageOptions(name => hasVitePlugin(config.plugins, name))
      const replay = typeof Reflect.get(config, VITEHUB_NUXT_HINTS) === "function"
      const resolvedCommand = config.command ?? (replay ? command : undefined)
      if (resolvedCommand) {
        const database = config.plugins?.find(isScheduleDatabaseOwner)
        await database?.api.whenConfigResolved()
        const name = database?.api.getDefaultDatabaseName()
        const nitro = await createScheduleNitroConfig({
          ...options,
          command: resolvedCommand,
          contributions,
          nitro: (config as ResolvedConfig & { nitro?: unknown }).nitro,
          nitroOwnsPaths: hasNitroConfigContext(config),
          ...storage,
          ...(name !== undefined && storage.leaseDatabaseImport ? { runDatabase: { name, from: `${storage.leaseDatabaseImport}/schedule-storage` } } : {}),
          hints: config.command ? config : { ...config, command: resolvedCommand },
          resolvedNitroPreset: nitroPreset,
          root: config.root,
          serverDirs,
        } as InternalScheduleNitroConfigOptions)
        if (nitro) {
          // SAFETY: Nitro integrations attach their generated config to the resolved Vite config at runtime.
          const configWithNitro = config as Omit<ResolvedConfig, "nitro"> & { nitro?: NitroConfig }
          configWithNitro.nitro = nitro
        }
      }
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) {
        return
      }
      return {
        resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) },
      }
    },
    hotUpdate(context) {
      const file = normalize(context.file).replace(/\\/g, "/")
      const scheduleRoots = (serverDirs ?? [resolve(projectRoot ?? resolved?.root ?? context.server.config.root, "server")])
        .map(directory => `${resolve(directory, "schedules").replace(/\\/g, "/")}/`)
      const serverSchedule = scheduleRoots.some(directory =>
        file.startsWith(directory) && /\.(?:c|m)?[jt]s$/i.test(file.slice(directory.length)),
      )
      const contributedSchedule = contributions.some(contribution => normalize(contribution.definition.module).replace(/\\/g, "/") === file)
      if (!/\.schedule\.(?:c|m)?[jt]s$/i.test(file) && !serverSchedule && !contributedSchedule) {
        return
      }

      const environment = this.environment
      const registry = environment.moduleGraph.getModuleById(RESOLVED_SCHEDULE_REGISTRY_ID)
      if (registry) {
        environment.moduleGraph.invalidateModule(registry)
        if (environment.config.consumer === "server") environment.hot.send({ type: "full-reload" })
      }
      if (projectRoot && viteRoot) return writeRegistryTypes({ projectRoot, viteRoot }, discoverRegistrySchedules())
    },
    resolveId: {
      filter: { id: /^#vitehub\/schedule\/registry$/ },
      handler(id) {
        if (id === SCHEDULE_REGISTRY_ID) {
          return RESOLVED_SCHEDULE_REGISTRY_ID
        }
      },
    },
    transform: {
      filter: { code: /\/\* @vitehub-schedule-registry \*\// },
      handler(code) {
        const output = new MagicString(code)
        for (const match of code.matchAll(scheduleRegistryImport)) output.overwrite(match.index, match.index + match[0].length, JSON.stringify(SCHEDULE_REGISTRY_ID))
        if (!output.hasChanged()) return
        return { code: output.toString(), map: output.generateMap({ hires: "boundary" }) }
      },
    },
    load: {
      filter: { id: /^\0#vitehub\/schedule\/registry$/ },
      handler(id) {
        if (id === RESOLVED_SCHEDULE_REGISTRY_ID) {
          return createRegistryContents()
        }
      },
    },
    buildApp: providerOutputEnvironment.buildApp,
    buildStart() {
      if (providerOutputEnvironment.defers(this)) return
      providerOutputGenerations.capture(this, providerOutput)
    },
    async buildEnd(error) {
      if (providerOutputEnvironment.defers(this)) return
      if (error) {
        await providerOutputGenerations.reset(this, providerOutput, error)
        return
      }
      if (!resolved || shouldSkipViteProviderBuild(resolved.command)) {
        return
      }
      const config = resolved
      const rootDir = projectRoot ?? config.root
      let artifactDir: string | undefined
      try {
        const discovered = discoverRegistrySchedules()
        const definitions = emitStandaloneProviderOutput ? discovered : []
        const cron = resolveCronOverrides(options.cron, discovered)
        const crons = await readDefinitionCrons(definitions, cron)
        const prepareWorkflow = definitions.length
          ? ((config.plugins ?? []) as WorkflowVitePlugin[])
            .find(candidate => candidate.vitehub?.workflow?.prepareScheduleRuntime)
            ?.vitehub?.workflow?.prepareScheduleRuntime
          : undefined
        artifactDir = resolve(rootDir, ".vitehub/schedule-generations", randomUUID())
        const contributionArtifactDir = artifactDir
        const workflow = await prepareWorkflow?.(resolve(contributionArtifactDir, "workflow"))
        const bundles = definitions.length > 0 || Boolean(workflow)
        const contributedAliases = bundles
          ? await collectViteHubProviderImportAliases((config.plugins ?? []) as Array<Plugin & ViteHubProviderImportContributor>)
          : {}
        const aliases = {
          ...encodeProviderOutputAliases(config.resolve.alias),
          ...contributedAliases,
          ...internalOptions.providerImportAliases,
          ...workflow?.bundleAlias,
        }
        const retainedSources = bundles
          ? await retainProviderOutputSources({
              aliases,
              artifactDir: resolve(contributionArtifactDir, "sources"),
              paths: [...definitions.map(definition => definition.handler), ...providerOutputAliasSources(aliases, [rootDir])],
              roots: [rootDir],
            })
          : { resolve: (path: string) => path }
        if (bundles) {
          // SAFETY: Configured plugins may expose the optional ViteHub provider contribution contract.
          await prepareViteHubProviderSources((config.plugins ?? []) as Array<Plugin & ViteHubProviderImportContributor>, retainedSources)
        }
        const retainedDefinitions = definitions.map(definition => ({
          ...definition,
          handler: retainedSources.resolve(definition.handler),
        }))
        const retainedAliases = retainProviderOutputAliases(aliases, retainedSources)
        const bundleExternal = workflow
          ? ["@vitejs/devtools-core", "@vitejs/devtools-kit", "@vitejs/devtools-rolldown"]
          : undefined
        contributeProviderDeploymentOutput(providerOutput, {
          discard: async failure => await removeProviderOutputArtifactDir(contributionArtifactDir, failure),
          owner: "schedule",
          rootDir,
          write: async ({ signal }) => {
            signal.throwIfAborted()
            const artifacts = await generateProviderOutputsWithinLock({
              bundleAlias: retainedAliases,
              bundleExternal,
              clientOutDir: resolve(config.root, config.build.outDir),
              definitions: retainedDefinitions,
              cron,
              crons,
              rootDir,
              retainedSourcesDir: resolve(contributionArtifactDir, "sources"),
              host: resolveHost({ nitro: nitroPreset ? { preset: nitroPreset } : (config as ResolvedConfig & { nitro?: unknown }).nitro }),
              runtimeImport: internalOptions.runtimeImport,
              signal,
              source: standaloneProviderSource,
              sourceRootDir: retainedSources.resolve(rootDir),
              workflow,
            })
            if (artifacts.definitions.length === 0) {
              await rm(resolve(rootDir, ".vitehub", "schedule", "sources"), { force: true, recursive: true })
            }
          },
        }, providerOutputGenerations.get(this))
      }
      catch (error) {
        if (artifactDir) await removeProviderOutputArtifactDir(artifactDir, error)
        await providerOutputGenerations.reset(this, providerOutput, error)
        throw error
      }
    },
    async renderError(error) {
      if (providerOutputEnvironment.defers(this)) return
      await providerOutputGenerations.reset(this, providerOutput, error)
    },
    closeBundle: {
      order: "post",
      sequential: true,
      async handler() {
        if (providerOutputEnvironment.defers(this)) return
        if (!resolved || shouldSkipViteProviderBuild(resolved.command)) return
        await finalizeProviderDeploymentOutputs(providerOutput)
      },
    },
  }

  // SAFETY: The implementation above supplies Vite's plugin hooks plus ViteHub's intentionally loose public hook index.
  const inspectable = plugin as ScheduleVitePlugin
  inspectable.nitro = {
    name: SCHEDULE_VITE_PLUGIN_NAME,
    setup(nitro: { options: { preset?: string, static?: boolean, cloudflare?: { wrangler?: { triggers?: { crons?: string[] } } } } }) {
      const preset = nitro.options.preset
      if (preset !== "nitro-prerender") nitroPreset = preset
      providerOutputEnvironment.nitro.setup(nitro)
      const nitroOwnsCrons = options.providerOutput === undefined || options.providerOutput === "auto" || options.providerOutput === "nitro"
      if (nitroOwnsCrons && preset?.startsWith("cloudflare") && !preset.includes("pages")) {
        const wrangler = (nitro.options.cloudflare ??= {}).wrangler ??= {}
        ;(wrangler.triggers ??= {}).crons ??= []
      }
    },
  }
  inspectable.api = { deploymentEnv: context => scheduleDeploymentEnv(discoverRegistrySchedules().length, context) }
  inspectable.vitehub = {
    ...plugin.vitehub,
    durability: () => options.runtime?.driver === "process"
      ? [{
          export: "scheduleDurability",
          input: { driver: "process", leases: leaseDatabase } satisfies ScheduleDurabilityInput,
          module: durabilityModuleFile(import.meta.url),
          primitive: "schedule",
        }]
      : [],
    operations: [{ export: "scheduleOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).scheduleOperations, module: ownModule(import.meta.url, "operations") }],
    inspect: () => ({
      definitions: [{
        kind: "schedule",
        label: "Schedules",
        list: () => {
          const roots = resolveSchedulePluginRoots(viteRoot ?? process.cwd(), options)
          return inspectScheduleDefinitions({ cron: options.cron, timers: options.timers, plugins: resolved?.plugins, projectRoot: roots.projectRoot, rootDir: roots.viteRoot, serverDirs, serverRootDir: roots.projectRoot })
        },
      }],
      resources: async () => {
        const host = nitroPreset
          ? resolveHost({ nitro: { preset: nitroPreset } })
          : (resolved && getDeploymentHost(resolved)) ?? resolveHost({ nitro: Reflect.get(resolved ?? {}, "nitro") })
        const definitions = discoverRegistrySchedules()
        const standaloneHost = resolveHost({ nitro: nitroPreset ? { preset: nitroPreset } : Reflect.get(resolved ?? {}, "nitro") })
        const standalone = emitStandaloneProviderOutput && (standaloneHost === undefined || standaloneHost === "cloudflare")
          ? definitions.filter(definition => !standaloneProviderSource || definition.source === standaloneProviderSource)
          : []
        return await inspectScheduleResources(definitions, options, { nitro: host === "cloudflare", standalone })
      },
    }),
  } satisfies ViteHubInspectionPluginMetadata & DurabilityPluginMetadata & { operations: readonly OperationContributionEntry[] }
  return inspectable
}
