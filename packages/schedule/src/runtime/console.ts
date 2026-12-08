import { scheduleCapabilities } from "../internal/capabilities.ts"
import { listStartedSchedules } from "../started.ts"
import { getProcessScheduleDefinitions, getStartedScheduleRuntime, waitForProcessScheduleRuntime } from "./state.ts"
import { resolveManualSchedule } from "./execute.ts"

import type { ViteHubConsoleRecord } from "@vite-hub/internal/console"
import type { ScheduleDefinitionRegistry, StartedSchedule } from "../types.ts"

const consoleSchedulesKey = Symbol.for("vitehub.console.schedules")

/** The Cron column of the Console: the cron, with the time zone when it is not UTC. */
export function scheduleConsoleTiming(cron: string, timeZone: string): string {
  return timeZone === "UTC" ? cron : `${cron} (${timeZone})`
}

function startedScheduleRecord(schedule: StartedSchedule): ViteHubConsoleRecord {
  const timeZone = schedule.timeZone ?? "UTC"
  const timing = schedule.at ? `once at ${schedule.at.toISOString()}` : scheduleConsoleTiming(schedule.cron ?? "", timeZone)
  return {
    cells: { manual: "-", schedule: `${schedule.name} (${schedule.id})`, timing },
    fields: [
      { label: "Kind", value: "Started schedule" },
      { label: "ID", value: schedule.id },
      { label: "Definition", value: schedule.name },
      ...(schedule.at ? [{ label: "Runs at", value: schedule.at.toISOString() }] : [{ label: "Cron", value: schedule.cron ?? "" }, { label: "Time zone", value: timeZone }]),
      { label: "Started at", value: schedule.createdAt.toISOString() },
      { label: "Payload", value: schedule.payload === undefined ? "-" : JSON.stringify(schedule.payload) },
      { label: "Runs", value: `Use \`vitehub schedule runs list ${schedule.id}\` to list its runs, and \`vitehub schedule cancel ${schedule.id}\` to stop it.` },
    ],
    id: `started:${schedule.id}`,
  }
}

/**
 * The cron and time zone of each Schedule that this process runs, read from the loaded Definitions on each Console
 * request, and one record for each Schedule that code started with `useSchedule(name).start()`. Each Definition record updates the
 * build-time record of its Schedule. Without a Process Runtime, provider cron output uses the static UTC cron that the
 * build checked.
 */
export async function readScheduleConsoleRecords(): Promise<ViteHubConsoleRecord[]> {
  await waitForProcessScheduleRuntime()
  const registry: ScheduleDefinitionRegistry = Reflect.get(globalThis, consoleSchedulesKey) ?? {}
  const definitions = getProcessScheduleDefinitions()
  const candidates = await Promise.all(Object.keys(registry).map(name => resolveManualSchedule(registry, name).then(() => name, () => undefined)))
  const runnable = new Set(candidates.filter(name => name !== undefined))
  const records: ViteHubConsoleRecord[] = [...new Set([...definitions?.keys() ?? [], ...runnable])].map((name) => {
    const definition = definitions?.get(name)
    const timeZone = definition?.timeZone ?? "UTC"
    const cron = definition?.cron
    const canRun = runnable.has(name)
    return {
      cells: { ...(canRun ? { manual: "Enabled" } : {}), schedule: name, ...(cron === undefined ? {} : { timing: scheduleConsoleTiming(cron, timeZone) }) },
      fields: [
        ...(cron === undefined ? [] : [{ label: "Cron", value: cron }, { label: "Time zone", value: timeZone }]),
        ...(canRun ? [{ label: "Manual", value: "Enabled" }] : []),
      ],
      id: `definition:${name}`,
      ...(canRun ? { runnable: true } : {}),
    }
  })
  if (!getStartedScheduleRuntime() || !scheduleCapabilities().list) return records
  const [error, schedules] = await listStartedSchedules()
  if (error) throw error
  return [...records, ...schedules.map(startedScheduleRecord)]
}
