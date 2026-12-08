import { normalizeRuntimeDiagnosticError } from "@vite-hub/runtime"
import { randomId } from "@vite-hub/internal/runtime/random"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"
import { errorCode, logFailure } from "@vite-hub/internal/runtime/request-log"

import { isScheduleDue } from "./due.ts"
import { executeSchedule } from "./execute.ts"
import { setStartedScheduleRuntime } from "./state.ts"
import { scheduleTimerWorkflowName } from "./started-name.ts"
import { checkSchedulePayload } from "../payload.ts"
import { startedScheduleErrors } from "../started-errors.ts"

import type { StartedScheduleRuntime } from "./state.ts"
import type { ScheduleDefinition, ScheduleDefinitionRegistry, StartedSchedule } from "../types.ts"

const minuteMs = 60_000

/** One Workflow instance of a cron Schedule runs the occurrences of one window, then starts the instance of the next. */
export const scheduleTimerWindowMs: number = 6 * 60 * minuteMs

export interface InstallStartedSchedulesOptions {
  /** Schedule Definitions without `cron`, by name. */
  registry: ScheduleDefinitionRegistry
}

/** Installs the Definitions that `useSchedule(name).start()` checks. The generated Nitro plugin calls it. */
export function installStartedSchedules(options: InstallStartedSchedulesOptions): void {
  setStartedScheduleRuntime({ registry: options.registry })
}

/** The payload of a Workflow instance of the `vitehub/schedule-timers` Workflow. */
export interface ScheduleTimer {
  at?: string
  createdAt: string
  cron?: string
  id: string
  name: string
  payload?: unknown
  timeZone?: string
  /** The window of a cron Schedule that this instance runs. */
  window?: number
}

function nameTag(name: string): string {
  let hash = 0x811C9DC5
  for (let index = 0; index < name.length; index++) {
    hash ^= name.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, "0")
}

/** A new started Schedule id. It holds a tag of the Definition name and the start time, which every host can read back. */
export function createStartedScheduleId(name: string): string {
  return randomId(`sched_${nameTag(name)}`)
}

const idPattern = /^sched_([0-9a-f]{8})_([0-9a-z]+)_[0-9a-z]+$/

/** The time that is in a started Schedule id, or `undefined` when `id` is not one. */
export function startedScheduleIdTime(id: string): number | undefined {
  const match = idPattern.exec(id)
  const time = match ? Number.parseInt(match[2]!, 36) : Number.NaN
  return Number.isSafeInteger(time) ? time : undefined
}

/** `true` when `id` is a started Schedule id of the Definition `name`. */
export function isStartedScheduleIdOf(id: string, name: string): boolean {
  return idPattern.exec(id)?.[1] === nameTag(name)
}

/** The Definition name, of `names`, whose tag is in the started Schedule id `id`. */
export function startedScheduleNameOf(id: string, names: readonly string[]): string | undefined {
  return names.find(name => isStartedScheduleIdOf(id, name))
}

export function windowOf(time: number): number {
  return Math.floor(time / scheduleTimerWindowMs)
}

/** The Workflow instance id of a window of the started Schedule `id`. The first window uses `id` itself. */
export function scheduleTimerInstanceId(id: string, window: number): string {
  const created = startedScheduleIdTime(id)
  return created !== undefined && window <= windowOf(created) ? id : `${id}-${window}`
}

/** The id of the started Schedule of a Workflow instance id. */
export function startedScheduleIdOfInstance(instanceId: string): string {
  return instanceId.replace(/-\d+$/, "")
}

export function toScheduleTimer(schedule: StartedSchedule): ScheduleTimer {
  return {
    ...(schedule.at ? { at: schedule.at.toISOString() } : {}),
    createdAt: schedule.createdAt.toISOString(),
    ...(schedule.cron === undefined ? {} : { cron: schedule.cron }),
    id: schedule.id,
    name: schedule.name,
    ...(schedule.payload === undefined ? {} : { payload: schedule.payload }),
    ...(schedule.timeZone === undefined ? {} : { timeZone: schedule.timeZone }),
    ...(schedule.cron === undefined ? {} : { window: windowOf(schedule.createdAt.getTime()) }),
  }
}

export function fromScheduleTimer(timer: ScheduleTimer): StartedSchedule {
  return {
    ...(timer.at ? { at: new Date(timer.at) } : {}),
    createdAt: new Date(timer.createdAt),
    ...(timer.cron === undefined ? {} : { cron: timer.cron }),
    id: timer.id,
    name: timer.name,
    ...(timer.payload === undefined ? {} : { payload: timer.payload }),
    ...(timer.timeZone === undefined ? {} : { timeZone: timer.timeZone }),
  }
}

export function isScheduleTimer(value: unknown): value is ScheduleTimer {
  return isRecord(value) && typeof value.id === "string" && typeof value.name === "string" && typeof value.createdAt === "string"
}

/**
 * The times, as ISO strings, that this Workflow instance runs: `at` for a one-time Schedule, else the cron minutes of its
 * window after the start.
 */
export function scheduleTimerOccurrences(timer: ScheduleTimer): string[] {
  if (timer.at) return [timer.at]
  if (timer.cron === undefined || timer.window === undefined) return []
  const firstMinute = Math.floor(Date.parse(timer.createdAt) / minuteMs) * minuteMs + minuteMs
  const start = Math.max(timer.window * scheduleTimerWindowMs, firstMinute)
  const end = (timer.window + 1) * scheduleTimerWindowMs
  const due: string[] = []
  for (let minute = start; minute < end; minute += minuteMs) {
    const scheduledAt = new Date(minute)
    if (isScheduleDue({ cron: timer.cron, id: timer.id, timeZone: timer.timeZone }, scheduledAt)) due.push(scheduledAt.toISOString())
  }
  return due
}

/** The payload of the instance that runs the next window, or `undefined` for a one-time Schedule. */
export function nextScheduleTimer(timer: ScheduleTimer): { id: string, startAt: string, timer: ScheduleTimer } | undefined {
  if (timer.window === undefined) return undefined
  const window = timer.window + 1
  return { id: scheduleTimerInstanceId(timer.id, window), startAt: new Date(window * scheduleTimerWindowMs).toISOString(), timer: { ...timer, window } }
}

/** Starts the instance of the next window. The `next window` step of the `vitehub/schedule-timers` Workflow calls it. */
export async function startScheduleTimer(next: { id: string, timer: ScheduleTimer }): Promise<string> {
  const { useWorkflow } = await import("@vite-hub/workflow")
  const [error, run] = await useWorkflow(scheduleTimerWorkflowName).start(next.timer, { id: next.id })
  if (error) throw error
  return run.id
}

function unwrapStartableDefinition(loaded: unknown): ScheduleDefinition | undefined {
  const candidate = isRecord(loaded) && Object.hasOwn(loaded, "default") ? loaded.default : loaded
  return isRecord(candidate) && typeof candidate.run === "function" && !Object.hasOwn(candidate, "cron")
    // SAFETY: The checks above prove the fields that a started run reads.
    ? candidate as unknown as ScheduleDefinition
    : undefined
}

export async function loadStartableDefinition(runtime: StartedScheduleRuntime, name: string): Promise<ScheduleDefinition | undefined> {
  const load = Object.hasOwn(runtime.registry, name) ? runtime.registry[name] : undefined
  return unwrapStartableDefinition(await load?.())
}

const failingLoads = new Map<string, string>()

/**
 * Runs one occurrence of a started Schedule. The `run` step of the `vitehub/schedule-timers` Workflow calls it, so the
 * Schedule `retries` and `timeout` apply as on every other run, and a failed handler is a failed run, not a failed step.
 */
export async function runScheduleTimer(registry: ScheduleDefinitionRegistry, timer: ScheduleTimer, scheduledAt: string): Promise<{ runId: string, status: string }> {
  const pending: PromiseLike<unknown>[] = []
  const waitUntil = (promise: PromiseLike<unknown>) => {
    pending.push(promise)
  }
  let definition: ScheduleDefinition | undefined
  try {
    definition = await loadStartableDefinition({ registry }, timer.name)
  }
  catch (cause) {
    const key = errorCode(cause) ?? (cause instanceof Error ? cause.message : String(cause))
    if (failingLoads.get(timer.id) !== key) {
      failingLoads.set(timer.id, key)
      logFailure({ field: "schedule", fields: { op: "started", name: timer.name, id: timer.id }, level: "error", message: "Started Schedule Definition failed to load", error: cause, waitUntil }, () => {
        console.error(`[vitehub:schedule] Started Schedule "${timer.id}" of "${timer.name}" skipped ${scheduledAt}, because its Definition failed to load.`, normalizeRuntimeDiagnosticError(cause, { includeStack: true }))
      })
    }
    await Promise.allSettled(pending)
    return { runId: "", status: "skipped" }
  }
  failingLoads.delete(timer.id)
  if (!definition) throw startedScheduleErrors.SCHEDULE_NOT_STARTABLE({ name: timer.name })
  const [payloadError, payload] = await checkSchedulePayload(timer.name, definition, timer.payload)
  if (payloadError) {
    logFailure({ field: "schedule", fields: { op: "started", name: timer.name, id: timer.id }, level: "error", message: "Started Schedule payload rejected by its schema", error: payloadError, waitUntil }, () => {
      console.error(`[vitehub:schedule] Started Schedule "${timer.id}" of "${timer.name}" has a payload that its schema rejects.`, normalizeRuntimeDiagnosticError(payloadError, { includeStack: true }))
    })
    await Promise.allSettled(pending)
    return { runId: "", status: "rejected" }
  }
  try {
    const run = await executeSchedule({
      captureHandlerFailure: true,
      claimed: true,
      definition,
      oneShot: timer.at !== undefined,
      payload,
      scheduleId: timer.id,
      scheduledAt: new Date(scheduledAt),
      source: "started",
      target: timer.name,
      waitUntil,
    })
    return { runId: run.id, status: run.status }
  }
  finally {
    await Promise.allSettled(pending)
  }
}

const scheduleTimerRunRetries = { backoff: "constant", delay: "1m", limit: 5 } as const

/** The steps of a Workflow that the `vitehub/schedule-timers` Workflow uses. */
export interface ScheduleTimerStep {
  do: (name: string, options: { retries: typeof scheduleTimerRunRetries }, run: () => Promise<unknown>) => Promise<unknown>
  sleepUntil: (name: string, date: Date) => Promise<void>
}

/** Runs one instance of the `vitehub/schedule-timers` Workflow: each occurrence of its window, then the next window. */
export async function runScheduleTimerInstance(registry: ScheduleDefinitionRegistry, timer: ScheduleTimer, step: ScheduleTimerStep): Promise<void> {
  for (const at of scheduleTimerOccurrences(timer)) {
    await step.sleepUntil("wait", new Date(at))
    await step.do("run", { retries: scheduleTimerRunRetries }, async () => await runScheduleTimer(registry, timer, at))
  }
  const next = nextScheduleTimer(timer)
  if (next) {
    await step.sleepUntil("window", new Date(next.startAt))
    await step.do("next window", { retries: scheduleTimerRunRetries }, async () => await startScheduleTimer(next))
  }
}

/** The Definition of the `vitehub/schedule-timers` Workflow. The generated `.vitehub/schedule-started/timer.mjs` passes it to `defineWorkflow()`. */
export function scheduleTimerWorkflow(registry: ScheduleDefinitionRegistry): { run: (event: { payload: ScheduleTimer }, step: ScheduleTimerStep) => Promise<void> } {
  return { run: async (event, step) => await runScheduleTimerInstance(registry, event.payload, step) }
}
