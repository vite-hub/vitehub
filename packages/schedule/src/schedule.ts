import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { scheduleCapabilities } from "./internal/capabilities.ts"
import { runScheduleByName } from "./run.ts"
import { cancelStartedSchedule, getStartedSchedule, listStartedSchedulesPage, startStartedSchedule } from "./started.ts"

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
  /** Stops a started Schedule of this Definition, so it does not run again. A run that already started finishes. */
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
      return await listStartedSchedulesPage({ ...options, name })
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
