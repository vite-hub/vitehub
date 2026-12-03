import { createScheduleError } from "./errors.ts"
import { runScheduleErrors } from "./run-errors.ts"
import { parseScheduledAt } from "./runtime/date.ts"
import { executeManualSchedule, resolveManualSchedule } from "./runtime/execute.ts"
import { waitForProcessScheduleRuntime } from "./runtime/state.ts"

import type { Result } from "@vite-hub/runtime"
import type { RunScheduleErrorCode } from "./run-errors.ts"
import type { RunScheduleOptions } from "./runtime/execute.ts"
import type { DynamicScheduleName, ScheduleDefinitionRegistry, ScheduleName, ScheduleRunRecord } from "./types.ts"

export type { RunScheduleErrorCode } from "./run-errors.ts"
export type { RunScheduleOptions } from "./runtime/execute.ts"

const registryModule = "#vitehub/schedule/registry"

export async function loadScheduleRegistry(): Promise<ScheduleDefinitionRegistry> {
  try {
    return (await import(/* @vite-ignore */ /* @vitehub-schedule-registry */ registryModule) as { default: ScheduleDefinitionRegistry }).default
  }
  catch (cause) {
    throw createScheduleError("SCHEDULE_DEFINITION_NOT_FOUND", { cause })
  }
}

/**
 * Runs a Static Schedule Definition now, as if its cron fired at `scheduledAt` (default: now).
 * It returns `[error, run]`. A failed handler is a run with `status: "failed"`, not an error. An invalid `scheduledAt`
 * or a failed run store is `error`. Definition loading errors, unknown names, and Definitions with `manual: false` throw.
 */
export function runSchedule(name: ScheduleName, options?: RunScheduleOptions): Promise<Result<ScheduleRunRecord, RunScheduleErrorCode>>
/** Runs the Static Schedule Definition with a name that the code reads at runtime. An unknown name throws. */
export function runSchedule<TName extends string>(name: DynamicScheduleName<TName>, options?: RunScheduleOptions): Promise<Result<ScheduleRunRecord, RunScheduleErrorCode>>
export async function runSchedule(name: string, options: RunScheduleOptions = {}): Promise<Result<ScheduleRunRecord, RunScheduleErrorCode>> {
  await waitForProcessScheduleRuntime()
  const registry = await loadScheduleRegistry()
  const definition = await resolveManualSchedule(registry, name)
  let scheduledAt: Date
  try {
    scheduledAt = parseScheduledAt(options.scheduledAt)
  }
  catch (cause) {
    return [runScheduleErrors.SCHEDULE_INVALID_SCHEDULED_AT({ cause }), undefined]
  }
  try {
    return [undefined, await executeManualSchedule(definition, name, scheduledAt)]
  }
  catch (cause) {
    return [runScheduleErrors.SCHEDULE_RUN_STORE_FAILED({ cause }), undefined]
  }
}
