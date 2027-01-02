import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

import {
  createDirectoryDefinitionSource,
  discoverDefinitions,
  mergeDefinitions,
  normalizePathDefinitionName,
  normalizeSuffixDefinitionName,
  resolveDefinitionScanRoots,
} from "@vite-hub/internal/definition-catalog"
import { createModuleSuffixDefinitionSource } from "@vite-hub/internal/build/suffix-definitions"
import { findCalls, findDefaultExportCall, findProperty, objectProperties, scanModuleText, staticString } from "@vite-hub/internal/build/scan-module"
import { isRunnerName, resolveBuildRunner } from "@vite-hub/internal/deployment"
import { readSourceText } from "@vite-hub/internal/source-files"

import { describeScheduleContribution, duplicateScheduleError } from "./contributions.ts"
import { assertScheduleCronFields, parseScheduleCronExpression } from "./cron.ts"
import { scheduleTimerWorkflowName } from "./runtime/started-name.ts"

import type { Contribution } from "@vite-hub/internal/contributions"
import type { CollectedScheduleContribution } from "./contributions.ts"
import type { DiscoveredScheduleDefinition } from "./types.ts"
import { scheduleErrorDiagnostics } from "./error-diagnostics.ts"

/** Discovery source of Schedule Definitions that Vite plugins contribute through `vitehub.schedules`. */
export const contributedScheduleSource = "vite-plugin-contribution"

/**
 * Whether a Definition is a server Schedule: a `server/schedules/` file or a contribution. Server Schedules share one
 * delivery path, for example the generated Nitro wake plugin when `providerOutput` is `auto`.
 */
export function isServerScheduleDefinition(definition: Pick<DiscoveredScheduleDefinition, "source">): boolean {
  return definition.source === "server-schedules" || definition.source === contributedScheduleSource
}

const scheduleSuffixPattern = /\.schedule\.(?:c|m)?[jt]s$/i

function cronLocation(file: string, source: string, offset: number): string {
  return `[vitehub] ${file}:${source.slice(0, offset).split("\n").length}: \`defineSchedule()\``
}

export function assertStaticScheduleCron(file: string): void {
  const source = readSourceText(file)
  const definition = findDefaultExportCall(scanModuleText(source, file), ["defineSchedule"])
  const property = definition?.options && findProperty(definition.options, "cron")
  if (!property) return
  const cron = staticString(property.value)
  if (cron !== undefined) parseScheduleCronExpression(cron, cronLocation(file, source, property.node.start))
}

function readScheduleDiscoveryMetadata(file: string, contribution?: string): Pick<DiscoveredScheduleDefinition, "manual" | "runner" | "startable"> {
  const source = readSourceText(file)
  const module = scanModuleText(source, file)
  const definition = findDefaultExportCall(module, ["defineSchedule"])
  const unsupported = (offset: number, message: string): never => {
    const line = source.slice(0, offset).split("\n").length
    throw scheduleErrorDiagnostics.SCHEDULE_B0005({ message: `[vitehub] ${file}:${line}: ${message}` })
  }
  if (!definition) {
    const call = findCalls(module, ["defineSchedule"])[0]
    const message = "Schedule discovery requires a direct default export of defineSchedule() with literal options."
    if (call) unsupported(call.start, message)
    if (module.errors[0]) unsupported(0, `${message} The file has a syntax error: ${module.errors[0].message}`)
    if (contribution) {
      throw scheduleErrorDiagnostics.SCHEDULE_B0005({ message: `[vitehub] ${contribution} has no default export of defineSchedule(). The build reads contributed Schedules from source, so the module must contain \`export default defineSchedule({ cron: "...", run })\`.` })
    }
    return {}
  }

  const start = definition.call.start
  const cronProperty = definition.options && findProperty(definition.options, "cron")
  const cron = staticString(cronProperty?.value)
  let manual: boolean | undefined
  let runner: string | undefined
  for (const property of definition.options ? objectProperties(definition.options) : []) {
    if (property.key === undefined || property.computed) {
      unsupported(start, "Schedule discovery cannot resolve spread, computed, or escaped option keys. Declare manual with an unescaped literal key and a literal true or false value.")
    }
    if (property.key === "runner") {
      const name = staticString(property.value)
      if (!isRunnerName(name)) throw scheduleErrorDiagnostics.SCHEDULE_RUNNER_INVALID({ file })
      runner = name
    }
    if (property.key !== "manual") continue
    const value = property.node.type === "Property" && property.node.kind === "init" && !property.node.method && property.value?.type === "Literal" && typeof property.value.value === "boolean"
      ? property.value.value
      : undefined
    if (value === undefined) unsupported(start, "Schedule discovery requires manual to be a literal true or false; it cannot evaluate this expression.")
    manual = value === true
  }
  const placement = runner ? { runner } : {}
  if (runner && !cronProperty) throw scheduleErrorDiagnostics.SCHEDULE_RUNNER_NEEDS_CRON({ file })
  if (!cronProperty) return { manual: false, startable: true }
  if (cron !== undefined) assertScheduleCronFields(cron, cronLocation(file, source, cronProperty.node.start))
  return { ...placement, manual: manual ?? true }
}

function createDiscoveredScheduleDefinition(source: DiscoveredScheduleDefinition["source"]) {
  return (context: { file: string, name: string }): DiscoveredScheduleDefinition => {
    const metadata = readScheduleDiscoveryMetadata(context.file)
    return {
      ...metadata,
      handler: context.file,
      name: context.name,
      source,
    }
  }
}

function normalizeSuffixScheduleName(rootDir: string, file: string) {
  return normalizeSuffixDefinitionName(rootDir, file, scheduleSuffixPattern, { stripPrefix: "src/" })
}

function normalizeDirectoryScheduleName(directory: string, file: string) {
  return normalizePathDefinitionName(directory, file)
}

function createContributedScheduleDefinition(contribution: CollectedScheduleContribution): DiscoveredScheduleDefinition {
  const file = contribution.definition.module
  if (!existsSync(file)) {
    throw scheduleErrorDiagnostics.SCHEDULE_B0007({ message: `[vitehub] ${describeScheduleContribution(contribution)} adds Schedule "${contribution.name}", but the Definition module does not exist.` })
  }
  const definition: DiscoveredScheduleDefinition = {
    ...readScheduleDiscoveryMetadata(file, describeScheduleContribution(contribution)),
    contributor: contribution.plugin,
    handler: file,
    name: contribution.name,
    source: contributedScheduleSource,
  }
  if (contribution.reason) definition.reason = contribution.reason
  return definition
}

function mergeContributedScheduleDefinitions(
  discovered: DiscoveredScheduleDefinition[],
  contributions: readonly CollectedScheduleContribution[] | undefined,
): DiscoveredScheduleDefinition[] {
  if (!contributions?.length) return discovered
  const definitions = new Map(discovered.map(definition => [definition.name, definition]))
  for (const contribution of contributions) {
    const existing = definitions.get(contribution.name)
    if (existing) {
      const first = existing.source === contributedScheduleSource
        ? describeScheduleContribution({ definition: { export: "default", module: existing.handler }, plugin: existing.contributor ?? "unnamed plugin" })
        : existing.handler
      throw duplicateScheduleError(contribution.name, first, describeScheduleContribution(contribution))
    }
    definitions.set(contribution.name, createContributedScheduleDefinition(contribution))
  }
  return [...definitions.values()].sort((left, right) => left.name.localeCompare(right.name))
}

export interface ScheduleDiscoveryOptions {
  /** Schedule Definitions that Vite plugins contribute. See `collectScheduleContributions()`. */
  contributions?: readonly CollectedScheduleContribution[]
  mode?: "vite-suffix"
  rootDir: string
  scanDirs?: string[]
  serverDirs?: string[]
  serverRootDir?: string
  timers?: boolean
}

type DiscoverScheduleDefinitionsOptions =
  | ScheduleDiscoveryOptions
  | { mode: "server-schedules", scanDirs: string[] }

function discoverBuildScheduleDefinitions(options: DiscoverScheduleDefinitionsOptions): DiscoveredScheduleDefinition[] {
  const runner = resolveBuildRunner()
  return discoverAllScheduleDefinitions(options).filter(definition => definition.runner === runner)
}

function discoverAllScheduleDefinitions(options: DiscoverScheduleDefinitionsOptions): DiscoveredScheduleDefinition[] {
  if (options.mode === "server-schedules") {
    return discoverDefinitions("schedule", [
      createDirectoryDefinitionSource("server-schedules", options.scanDirs, "schedules", {
        createDefinition: createDiscoveredScheduleDefinition("server-schedules"),
        normalizeName: normalizeDirectoryScheduleName,
      }),
    ])
  }

  const roots = resolveDefinitionScanRoots(options.rootDir, options.scanDirs)
  const serverRoots = resolveDefinitionScanRoots(options.serverRootDir || options.rootDir, options.scanDirs)
  const serverScanDirs = options.serverDirs ?? serverRoots.map(root => resolve(root, "server"))

  for (const directory of serverScanDirs) {
    if (roots.every((root) => {
      const path = relative(resolve(root), resolve(directory))
      return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)
    })) {
      roots.push(directory)
    }
  }

  return mergeContributedScheduleDefinitions(mergeDefinitions(
    "schedule",
    discoverDefinitions("schedule", [
      createModuleSuffixDefinitionSource("vite-suffix", roots, scheduleSuffixPattern, normalizeSuffixScheduleName, {
        createDefinition: createDiscoveredScheduleDefinition("vite-suffix"),
      }),
    ]).filter(definition => !serverScanDirs.some((directory) => {
      const path = relative(resolve(directory, "schedules"), definition.handler)
      return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)
    })),
    discoverDefinitions("schedule", [
      createDirectoryDefinitionSource("server-schedules", serverScanDirs, "schedules", {
        createDefinition: createDiscoveredScheduleDefinition("server-schedules"),
        normalizeName: normalizeDirectoryScheduleName,
      }),
    ]),
  ), options.contributions)
}

const timerWorkflowFile = ".vitehub/schedule-started/timer.mjs"

function timerWorkflowSource(definitions: readonly DiscoveredScheduleDefinition[]): string {
  const resolveEntry = (specifier: string) => JSON.stringify(fileURLToPath(import.meta.resolve(specifier)).replace(/\\/g, "/"))
  return [
    `import { defineWorkflow } from ${resolveEntry("@vite-hub/workflow")}`,
    `import { nextScheduleTimer, runScheduleTimer, scheduleTimerOccurrences, startScheduleTimer } from ${resolveEntry("@vite-hub/schedule/internal/runtime")}`,
    "",
    "const registry = {",
    ...definitions.map(definition => `  ${JSON.stringify(definition.name)}: () => import(${JSON.stringify(definition.handler.replace(/\\/g, "/"))}),`),
    "}",
    "",
    "export default defineWorkflow({",
    "  async run(event, step) {",
    "    const timer = event.payload",
    "    for (const at of scheduleTimerOccurrences(timer)) {",
    "      await step.sleepUntil(\"wait\", new Date(at))",
    "      await step.do(\"run\", { retries: { backoff: \"constant\", delay: \"1m\", limit: 5 } }, async () => await runScheduleTimer(registry, timer, at))",
    "    }",
    "    const next = nextScheduleTimer(timer)",
    "    if (!next) return",
    "    await step.sleepUntil(\"window\", new Date(next.startAt))",
    "    await step.do(\"next window\", { retries: { backoff: \"constant\", delay: \"1m\", limit: 5 } }, async () => await startScheduleTimer(next))",
    "  },",
    "})",
    "",
  ].join("\n")
}

/**
 * The `vitehub/schedule-timers` Workflow that runs the Schedules that code starts with `useSchedule(name).start()`.
 * The Schedule plugin contributes it through `vitehub.workflows` when a Definition has no `cron`.
 */
export function scheduleTimerWorkflowContributions(options: DiscoverScheduleDefinitionsOptions): Contribution[] {
  const root = discoveryRoot(options)
  const definitions = discoverStartableScheduleDefinitions(options)
  if (!root || !definitions.length) return []
  const file = resolve(root, timerWorkflowFile)
  const source = timerWorkflowSource(definitions)
  if (!existsSync(file) || readFileSync(file, "utf8") !== source) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
  }
  return [{
    definition: { export: "default", module: file },
    name: scheduleTimerWorkflowName,
    reason: "Runs the Schedules that code starts with useSchedule(name).start(). Each started Schedule is one instance.",
  }]
}

function discoveryRoot(options: DiscoverScheduleDefinitionsOptions): string | undefined {
  return "rootDir" in options ? options.serverRootDir || options.rootDir : undefined
}

/** Discovers the Schedule Definitions that run on a cron. `discoverStartableScheduleDefinitions()` lists the others. */
export function discoverScheduleDefinitions(options: DiscoverScheduleDefinitionsOptions): DiscoveredScheduleDefinition[] {
  return discoverCronCatalog(options).definitions
}

export function discoverCronCatalog(options: DiscoverScheduleDefinitionsOptions): { all: DiscoveredScheduleDefinition[], definitions: DiscoveredScheduleDefinition[] } {
  const runner = resolveBuildRunner()
  const all = discoverAllScheduleDefinitions(options).filter(definition => !definition.startable)
  return { all, definitions: all.filter(definition => definition.runner === runner) }
}

/** Discovers the Schedule Definitions without `cron`. Only `useSchedule(name).start()` runs them. */
export function discoverStartableScheduleDefinitions(options: DiscoverScheduleDefinitionsOptions): DiscoveredScheduleDefinition[] {
  if ("timers" in options && options.timers === false) return []
  return discoverBuildScheduleDefinitions(options).filter(definition => definition.startable)
}
