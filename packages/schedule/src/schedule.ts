import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { scheduleCapabilities } from "./internal/capabilities.ts"
import { runScheduleByName } from "./run.ts"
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

/** The client of one Schedule Definition, from `useSchedule(name)`. Each method returns `[error, data]` and does not throw. */
export interface ScheduleClient<TPayload = unknown> {
  /** What the host of the Schedules can do. */
  readonly capabilities: ScheduleCapabilities
  /** Removes a started Schedule of this Definition, so it does not run again. A run that already started finishes. */
  cancel: (id: string) => ScheduleCallResult<StartedSchedule>
  /** Reads a started Schedule of this Definition. */
  get: (id: string) => ScheduleCallResult<StartedSchedule>
  /** Reads the started Schedules of this Definition, oldest first, one page at a time. */
  list: (options?: PageOptions) => ScheduleCallResult<Page<StartedSchedule>>
  readonly name: string
  /** Runs the Definition now, as if its cron fired at `scheduledAt`. A failed handler is a run with `status: "failed"`. */
  run: (options?: RunScheduleOptions<TPayload>) => ScheduleCallResult<ScheduleRunRecord>
  /** Starts the Definition, which has no `cron`, once at `at` or on each occurrence of `cron` until `cancel()`. */
  start: (options: StartScheduleOptions<TPayload>) => ScheduleCallResult<StartedSchedule>
}

const defaultLimit = 20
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

function ofName<T extends StartedSchedule>(name: string, id: string, result: Result<T, StartedScheduleErrorCode>): Result<T, StartedScheduleErrorCode> {
  const [error, schedule] = result
  if (error) return [error, undefined]
  return schedule.name === name ? [undefined, schedule] : [startedScheduleErrors.SCHEDULE_NOT_FOUND({ id: String(id) }), undefined]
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
      const [missing] = ofName(name, id, await getStartedSchedule(id))
      return missing ? [missing, undefined] : await cancelStartedSchedule(id)
    },
    async get(id) {
      const error = unsupported("start")
      return error ? [error, undefined] : ofName(name, id, await getStartedSchedule(id))
    },
    async list(options = {}) {
      const error = unsupported("start")
      if (error) return [error, undefined]
      const [storeError, schedules] = await listStartedSchedules({ name })
      return storeError ? [storeError, undefined] : pageOf(schedules, options)
    },
    name,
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
