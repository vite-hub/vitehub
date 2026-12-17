import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { ManualScheduleRunSummary, ScheduleAttemptsResult, ScheduleListResult, ScheduleRunAttemptSummary, ScheduleRunResult, ScheduleRunSummary, ScheduleRunsResult, StartedScheduleResult, StartedScheduleSummary } from "./runtime/operations.ts"

const runtime = () => import("./runtime/operations.ts")

const id = v.pipe(v.string(), v.minLength(1))

function formatRuns({ runs }: { runs: readonly ScheduleRunSummary[] }): string {
  if (runs.length === 0) return "No runs.\n"
  return `${table([
    ["RUN", "SCHEDULE", "STATUS", "SCHEDULED AT", "ATTEMPTS", "ERROR"],
    ...runs.map(run => [run.id, run.scheduleId, run.status, run.scheduledAt, String(run.attemptCount), run.error?.message ?? "-"]),
  ])}\n`
}

function formatAttempts({ attempts, run }: { attempts: readonly ScheduleRunAttemptSummary[], run: ScheduleRunSummary }): string {
  const header = `Run: ${run.id} (${run.status})\n`
  if (attempts.length === 0) return `${header}No attempts.\n`
  return `${header}${table([
    ["ATTEMPT", "STATUS", "STARTED AT", "COMPLETED AT", "ERROR"],
    ...attempts.map(attempt => [attempt.id, attempt.status, attempt.startedAt, attempt.completedAt ?? "-", attempt.error?.message ?? "-"]),
  ])}\n`
}

function formatRun({ run }: { run: ManualScheduleRunSummary }): string {
  const started = Date.parse(run.startedAt ?? "")
  const completed = Date.parse(run.completedAt ?? "")
  const duration = Number.isNaN(started) || Number.isNaN(completed) ? undefined : Math.max(0, completed - started)
  const time = duration === undefined ? "" : ` in ${duration < 1_000 ? `${duration} ms` : `${(duration / 1_000).toFixed(1)} s`}`
  return `${run.status} ${run.scheduleId}${time}${run.error ? `: ${run.error.message}` : ""}\nRun ${run.id}\nScheduled at ${run.scheduledAt}\n`
}

function defineScheduleOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "schedules", user: false })
}

const runs = defineScheduleOperation<{ id?: string, limit?: number }, ScheduleRunsResult>({
  cli: { command: ["schedule", "runs", "list"], format: formatRuns, positional: ["id"] },
  description: "List the recorded Schedule Runs, newest first. Pass `id`, a Schedule Definition name or a started Schedule id, to list the runs of one Schedule.",
  input: v.object({ id: v.optional(id), limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))) }),
  kind: "read",
  mcp: { catalog: true },
  name: "schedule.runs",
  run: async input => await (await runtime()).runScheduleRuns(input),
})

const attempts = defineScheduleOperation<{ id: string }, ScheduleAttemptsResult>({
  cli: { command: ["schedule", "runs", "get"], format: formatAttempts, positional: ["id"] },
  description: "Show one Schedule Run with its attempts, oldest first.",
  input: v.object({ id }),
  kind: "read",
  mcp: { catalog: true },
  name: "schedule.attempts",
  run: async input => await (await runtime()).runScheduleAttempts(input),
})

const run = defineScheduleOperation<{ at?: string, name: string }, ScheduleRunResult>({
  cli: { format: formatRun, positional: ["name"] },
  description: "Run a Static Schedule Definition now, unless it sets `manual: false`. `at` runs it as if the cron fired at that ISO 8601 date-time.",
  input: v.object({ at: v.optional(v.string()), name: id }),
  invoke: true,
  longRunning: true,
  kind: "write",
  mcp: { catalog: true },
  name: "schedule.run",
  run: async input => await (await runtime()).runScheduleNow(input),
  report: (_output, input) => `Ran the Schedule ${input.name}.`,
})

function timingOf(schedule: StartedScheduleSummary): string {
  if (schedule.at) return `once at ${schedule.at}`
  return schedule.timeZone && schedule.timeZone !== "UTC" ? `${schedule.cron} (${schedule.timeZone})` : schedule.cron ?? "-"
}

function formatSchedules({ definitions = [], schedules }: {
  definitions?: ScheduleListResult["definitions"]
  schedules: ScheduleListResult["schedules"]
}): string {
  if (definitions.length === 0 && schedules.length === 0) return "No Schedules.\n"
  const parts: string[] = []
  if (definitions.length > 0) {
    parts.push(table([
      ["SCHEDULE", "CRON"],
      ...definitions.map(definition => [definition.name, definition.timeZone && definition.timeZone !== "UTC" ? `${definition.cron} (${definition.timeZone})` : definition.cron]),
    ]))
  }
  if (schedules.length > 0) {
    parts.push(table([
      ["ID", "SCHEDULE", "RUNS", "STARTED AT"],
      ...schedules.map(schedule => [schedule.id, schedule.name, timingOf(schedule), schedule.createdAt]),
    ]))
  }
  return `${parts.join("\n\n")}\n`
}

function formatStartedSchedule(verb: string) {
  return ({ schedule }: { schedule: StartedScheduleSummary }) => `${verb} ${schedule.id}: ${schedule.name}, ${timingOf(schedule)}\n`
}

const list = defineScheduleOperation<{ name?: string }, ScheduleListResult>({
  cli: { format: formatSchedules, positional: ["name"] },
  description: "List the Static Schedule Definitions with their cron, and the Schedules that code started with useSchedule(name).start(), oldest first. `name` keeps one Definition and its started Schedules.",
  input: v.object({ name: v.optional(id) }),
  kind: "read",
  mcp: { catalog: true },
  name: "schedule.list",
  run: async input => await (await runtime()).runScheduleList(input),
})

const start = defineScheduleOperation<{ at?: string, cron?: string, name: string, payload?: unknown, timeZone?: string }, StartedScheduleResult>({
  cli: { format: formatStartedSchedule("Started"), positional: ["name"] },
  description: "Start a Schedule Definition without cron: once at `at` (ISO 8601 with a time zone), or on `cron` in `timeZone` until you cancel it. `payload` reaches the handler as `ctx.app.payload`.",
  input: v.object({ at: v.optional(v.string()), cron: v.optional(v.string()), name: id, payload: v.optional(v.unknown()), timeZone: v.optional(v.string()) }),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  name: "schedule.start",
  run: async input => await (await runtime()).runScheduleStart(input),
  report: () => "Started the Schedule.",
})

const cancel = defineScheduleOperation<{ id: string }, StartedScheduleResult>({
  cli: { format: formatStartedSchedule("Cancelled"), positional: ["id"] },
  description: "Cancel a started Schedule, so it does not run again.",
  input: v.object({ id }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "schedule.cancel",
  run: async input => await (await runtime()).runScheduleCancel(input),
  report: (_output, input) => `Cancelled the Schedule ${input.id}.`,
})

/**
 * The `schedule.*` operations: runs, attempts, run, list, start, and cancel. The Console, `vitehub schedule`, and agents
 * run them.
 */
export const scheduleOperations: readonly AnyOperation[] = [runs, attempts, run, list, start, cancel]

export type { ScheduleAttemptsResult, ScheduleListResult, ScheduleRunResult, ScheduleRunsResult, StartedScheduleResult }
