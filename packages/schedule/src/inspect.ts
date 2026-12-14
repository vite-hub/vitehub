import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { isIanaTimeZone } from "@vite-hub/internal/runtime/time-zone"

import { ownModule } from "@vite-hub/internal/build/paths"
import { collectScheduleContributions } from "./contributions.ts"
import { discoverScheduleDefinitions, discoverStartableScheduleDefinitions } from "./discovery.ts"
import { isProviderCron, readStaticScheduleCronOption, readStaticScheduleTimeZone } from "./internal/provider-output.ts"
import { utcCronForTimeZone } from "./internal/time-zone-cron.ts"
import { parseCronFields } from "./os/cron.ts"
import { scheduleConsoleTiming } from "./runtime/console.ts"

import type { ViteHubConsoleRecord, ViteHubConsoleRuntimeRecordTableSection } from "@vite-hub/internal/console"
import type { ViteHubDefinitionField, ViteHubDefinitionSummary } from "@vite-hub/internal/inspect"
import type { DiscoveredScheduleDefinition } from "./types.ts"

export interface ScheduleInspectionOptions {
  /** Cron per Schedule name that this build's host runs in place of the declared cron. */
  cron?: Readonly<Record<string, string>>
  /** Vite plugins that can contribute Schedule Definitions through `vitehub.schedules`. */
  plugins?: readonly unknown[]
  projectRoot: string
  rootDir: string
  serverDirs?: string[]
  serverRootDir: string
  timers?: boolean
}

function inspectTimeZone(timeZone: string | null | undefined): string {
  return timeZone === null ? "Not a static string" : timeZone ?? "UTC"
}

function inspectHostCron(cron: string, timeZone: string): ViteHubDefinitionField[] {
  if (!isIanaTimeZone(timeZone) || !isProviderCron(cron) || !parseCronFields(cron)) return []
  const utcCron = utcCronForTimeZone(cron, timeZone)
  return utcCron ? [{ label: "Host cron (UTC)", value: utcCron }] : []
}

function summarizeScheduleDefinition(
  projectRoot: string,
  definition: DiscoveredScheduleDefinition,
  crons: ReadonlyMap<string, string>,
  overrides: Readonly<Record<string, string>> = {},
): ViteHubDefinitionSummary {
  const declaredCron = crons.get(definition.name)
  const cron = Object.hasOwn(overrides, definition.name) ? overrides[definition.name] : declaredCron
  const fields: ViteHubDefinitionField[] = [
    { label: "Kind", value: definition.startable ? "Started by code" : "Static schedule" },
  ]
  if (cron) {
    const timeZone = readStaticScheduleTimeZone(definition.handler)
    fields.push(
      { label: "Cron", value: cron },
      ...(declaredCron && declaredCron !== cron ? [{ label: "Declared cron", value: declaredCron }] : []),
      { label: "Time zone", value: inspectTimeZone(timeZone) },
      ...(declaredCron === cron && timeZone ? inspectHostCron(cron, timeZone) : []),
    )
  }
  if (definition.startable) {
    fields.push({ label: "Starts", value: "When code calls useSchedule(name).start(), once or on a cron" })
  }
  if (definition.manual && !definition.startable) {
    fields.push({ label: "Manual", value: "Enabled" })
  }
  if (definition.contributor) {
    fields.push({ label: "Contributed by", value: definition.contributor })
  }
  if (definition.reason) {
    fields.push({ label: "Reason", value: definition.reason })
  }
  return {
    fields,
    file: relativeDefinitionFile(projectRoot, definition.handler),
    name: definition.name,
    source: definition.source || "schedule",
  }
}

/**
 * Lists Schedule Definitions with their static cron when the Definition declares one, or the build's `cron` for it.
 * Contributed Definitions name the plugin that added them and its reason.
 */
export async function inspectScheduleDefinitions(options: ScheduleInspectionOptions): Promise<ViteHubDefinitionSummary[]> {
  const contributions = await collectScheduleContributions(options.plugins, {
    projectRoot: options.projectRoot,
    root: options.rootDir,
    serverDirs: options.serverDirs,
  })
  const discovery = {
    contributions,
    timers: options.timers,
    rootDir: options.rootDir,
    serverDirs: options.serverDirs,
    serverRootDir: options.serverRootDir,
  }
  const definitions = [...discoverScheduleDefinitions(discovery), ...discoverStartableScheduleDefinitions(discovery)]
    .sort((left, right) => left.name.localeCompare(right.name))
  const crons = new Map<string, string>()
  for (const definition of definitions) {
    if (definition.startable) continue
    const cron = readStaticScheduleCronOption(definition.handler)
    if (cron) crons.set(definition.name, cron)
  }
  return definitions.map(definition => summarizeScheduleDefinition(options.projectRoot, definition, crons, options.cron))
}

function definitionRecord(summary: ViteHubDefinitionSummary): ViteHubConsoleRecord {
  const field = (label: string) => summary.fields.find(entry => entry.label === label)?.value
  const cron = field("Cron")
  const timeZone = field("Time zone")
  const startable = field("Kind") === "Started by code"
  return {
    cells: {
      manual: field("Manual") === "Enabled" ? "Enabled" : "Disabled",
      schedule: summary.name,
      timing: startable ? "Started by code" : cron && timeZone ? scheduleConsoleTiming(cron, timeZone) : "-",
    },
    fields: [
      ...summary.fields,
      { label: "File", value: summary.file },
      { label: "Source", value: summary.source },
      startable
        ? { label: "Runs", value: `Use \`vitehub schedule list ${summary.name}\` to list the Schedules that code started, and \`vitehub schedule runs list <id>\` for the runs of one.` }
        : { label: "Runs", value: `Use \`vitehub schedule runs list ${summary.name}\` to list runs that this runtime recorded.` },
    ],
    id: `definition:${summary.name}`,
    runnable: field("Manual") === "Enabled",
  }
}

/** Lists Schedule Definitions as Console records. The ids use the `definition:` prefix. */
export async function inspectScheduleConsoleRecords(options: ScheduleInspectionOptions): Promise<ViteHubConsoleRecord[]> {
  return (await inspectScheduleDefinitions(options)).map(definitionRecord)
}

/**
 * Console section for Schedules. Records list discovered Schedule Definitions. When the server runs the Process Runtime,
 * the cron and time zone come from the loaded Definitions, so any expression shows its real value.
 * `vitehub inspect definitions` reads the same Definitions from source, and `vitehub schedule runs list <name>` lists the runs
 * that a runtime recorded.
 */
export const scheduleConsoleSection: ViteHubConsoleRuntimeRecordTableSection<ScheduleInspectionOptions> = {
  description: "Inspect Schedule Definitions.",
  icon: "i-vitehub-schedule",
  id: "schedules",
  label: "Schedules",
  read: inspectScheduleConsoleRecords,
  runtime: { export: "readScheduleConsoleRecords", module: ownModule(import.meta.url, "runtime/console") },
  view: {
    columns: [
      { key: "schedule", label: "Schedule" },
      { key: "timing", label: "Cron" },
      { key: "manual", label: "Manual" },
    ],
    kind: "record-table",
    notice: "The host runs each Schedule on its cron, in its time zone (UTC by default). A Definition without cron runs when code starts it with `useSchedule(name).start()`; each started Schedule has its own row. Static Definitions can also run from the Console or `vitehub schedule run`, unless they set `manual: false`. A development server allows this. A deployed app allows it only when you set `console: { invoke: true }`.",
  },
}
