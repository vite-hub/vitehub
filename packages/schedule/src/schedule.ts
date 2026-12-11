import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { scheduleCapabilities } from "./internal/capabilities.ts"
import { loadRunnableDefinition, runScheduleByName } from "./run.ts"
import { runScheduleErrors } from "./run-errors.ts"
import { parseScheduledAt } from "./runtime/date.ts"
import { nextScheduleOccurrences } from "./runtime/due.ts"
import { getHostScheduleInventory, getProcessScheduleDefinitions, waitForProcessScheduleRuntime } from "./runtime/state.ts"
import { startedScheduleErrors } from "./started-errors.ts"
import { cancelStartedSchedule, getStartedSchedule, listStartedSchedules, startStartedSchedule } from "./started.ts"

import type { Result } from "@vite-hub/runtime"
import type { Page, PageOptions } from "@vite-hub/runtime/grammar"
import type { ScheduleCapabilities } from "./internal/capabilities.ts"
import type { RunScheduleErrorCode } from "./run-errors.ts"
import type { RunScheduleOptions } from "./runtime/execute.ts"
import type { StartedScheduleErrorCode } from "./started-errors.ts"
import type { DynamicScheduleName, ScheduleName, SchedulePayload, ScheduleRunRecord, StartedSchedule, StartScheduleOptions } from "./types.ts"

/** Codes that the methods of `useSchedule()` return in the `[error, data]` tuple. */
export type ScheduleResultErrorCode = RunScheduleErrorCode | StartedScheduleErrorCode | "SCHEDULE_OPERATION_UNSUPPORTED"

type ScheduleCallResult<T> = Promise<Result<T, ScheduleResultErrorCode>>

/** Options for `useSchedule(name).nextOccurrences()`. */
export interface NextOccurrencesOptions {
  /** Instant to search after. Accepts a `Date` or ISO 8601 string with time zone. Defaults to now. */
  from?: Date | string
  /** Maximum number of upcoming UTC instants to return (1 to 100). Defaults to 10. */
  limit?: number
}

/** The client of one Schedule Definition, from `useSchedule(name)`. Each method returns `[error, data]` and does not throw. */
export interface ScheduleClient<TPayload = unknown> {
  /** What the host of the Schedules can do. */
  readonly capabilities: ScheduleCapabilities
  /** Stops a started Schedule of this Definition, so it does not run again. A run that already started finishes. */
  cancel: (id: string) => ScheduleCallResult<StartedSchedule>
  /** Reads a started Schedule of this Definition. */
  get: (id: string) => ScheduleCallResult<StartedSchedule>
  /** Reads the started Schedules of this Definition, oldest first, one page at a time. */
  list: (options?: PageOptions) => ScheduleCallResult<Page<StartedSchedule>>
  readonly name: string
  /** Returns up to `limit` upcoming UTC instants after `from` using the same cron, time zone, and DST rules as dispatch. */
  nextOccurrences: (options?: NextOccurrencesOptions) => ScheduleCallResult<Date[]>
  /** Runs the Definition now, as if its cron fired at `scheduledAt`. A failed handler is a run with `status: "failed"`. */
  run: (options?: RunScheduleOptions<TPayload>) => ScheduleCallResult<ScheduleRunRecord>
  /** Starts the Definition, which has no `cron`, once at `at` or on each occurrence of `cron` until `cancel()`. */
  start: (options: StartScheduleOptions<TPayload>) => ScheduleCallResult<StartedSchedule>
}

const defaultLimit = 20
const defaultOccurrencesLimit = 10
const maxLimit = 100

function cursorOf(schedule: StartedSchedule): string {
  return `${schedule.createdAt.getTime()}.${schedule.id}`
}

function invalidList(problem: string): Result<never, StartedScheduleErrorCode> {
  return [startedScheduleErrors.SCHEDULE_INVALID_OPTIONS({ problem }), undefined]
}

function pageOf(schedules: StartedSchedule[], options: PageOptions): Result<Page<StartedSchedule>, StartedScheduleErrorCode> {
  const { cursor, limit = defaultLimit } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) return invalidList(`\`limit\` must be a whole number from 1 to ${maxLimit}.`)
  const ordered = [...schedules].sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id))
  let start = 0
  if (cursor !== undefined) {
    const match = typeof cursor === "string" ? /^(\d+)\.(.+)$/.exec(cursor) : null
    if (!match) return invalidList("`cursor` must be the `cursor` of the previous page.")
    const time = Number(match[1])
    const id = match[2]!
    start = ordered.findIndex(schedule => schedule.createdAt.getTime() > time || (schedule.createdAt.getTime() === time && schedule.id > id))
    if (start === -1) start = ordered.length
  }
  const items = ordered.slice(start, start + limit)
  const last = items.at(-1)
  return [undefined, { cursor: last && start + limit < ordered.length ? cursorOf(last) : null, items }]
}


async function nextOccurrencesByName(name: string, options: NextOccurrencesOptions = {}): ScheduleCallResult<Date[]> {
  const { from, limit = defaultOccurrencesLimit } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    return invalidList(`\`limit\` must be a whole number from 1 to ${maxLimit}.`)
  }
  let start: Date
  try {
    start = parseScheduledAt(from)
  }
  catch (cause) {
    return [runScheduleErrors.SCHEDULE_INVALID_SCHEDULED_AT({ cause }), undefined]
  }
  try {
    await waitForProcessScheduleRuntime()
  }
  catch (cause) {
    return [startedScheduleErrors.SCHEDULE_RUNTIME_INSTALL_FAILED({ cause }), undefined]
  }
  const inventory = getHostScheduleInventory()
  const hostTiming = inventory && Object.hasOwn(inventory.timings, name) ? inventory.timings[name] : undefined
  let timing = getProcessScheduleDefinitions()?.get(name) ?? hostTiming
  if (!timing) {
    const [loadError, definition] = await loadRunnableDefinition(name, inventory?.registry)
    if (loadError) return [loadError, undefined]
    timing = definition
  }
  if (!timing) return [runScheduleErrors.SCHEDULE_DEFINITION_NOT_FOUND({ name }), undefined]
  if (timing.cron === undefined) return [undefined, []]
  return [undefined, nextScheduleOccurrences({ cron: timing.cron, id: name, ...(timing.timeZone ? { timeZone: timing.timeZone } : {}) }, start, limit)]
}

function createScheduleClient(name: string): ScheduleClient {
  const unsupported = (operation: keyof ScheduleCapabilities) => {
    const capabilities = scheduleCapabilities()
    return capabilities[operation] ? undefined : unsupportedOperation("SCHEDULE", capabilities, operation)
  }
  return {
    get capabilities() {
      return scheduleCapabilities()
    },
    async cancel(id) {
      const error = unsupported("start")
      if (error) return [error, undefined]
      return await cancelStartedSchedule(id, name)
    },
    async get(id) {
      const error = unsupported("start")
      return error ? [error, undefined] : await getStartedSchedule(id, name)
    },
    async list(options = {}) {
      const error = unsupported("list") ?? unsupported("start")
      if (error) return [error, undefined]
      const [storeError, schedules] = await listStartedSchedules({ name })
      return storeError ? [storeError, undefined] : pageOf(schedules, options)
    },
    name,
    nextOccurrences: async options => await nextOccurrencesByName(name, options),
    run: async options => await runScheduleByName(name, options),
    async start(options) {
      const error = unsupported("start")
      return error ? [error, undefined] : await startStartedSchedule(name, options)
    },
  }
}

/**
 * The client of one Schedule Definition. The name comes from `ScheduleRegistry`, which ViteHub writes to
 * `.vitehub/schedule.d.ts`. Each method returns `[error, data]`.
 *
 * ```ts
 * const [error, run] = await useSchedule("daily-report").run()
 * const [startError, reminder] = await useSchedule("reminder").start({ at: "2026-11-08T09:00:00Z", payload })
 * ```
 */
export function useSchedule<TName extends ScheduleName>(name: TName): ScheduleClient<SchedulePayload<TName>>
/** The client of the Schedule Definition with a name that the code reads at runtime. */
export function useSchedule<TName extends string>(name: DynamicScheduleName<TName>): ScheduleClient
export function useSchedule(name: string): ScheduleClient {
  return createScheduleClient(name)
}
