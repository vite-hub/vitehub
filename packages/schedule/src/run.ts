import { createScheduleError } from "./errors.ts"
import { runScheduleErrors } from "./run-errors.ts"
import { parseScheduledAt } from "./runtime/date.ts"
import { executeManualSchedule, loadStaticScheduleDefinition } from "./runtime/execute.ts"
import { getScheduleRuntimeRegistry, getStartedScheduleRuntime, waitForProcessScheduleRuntime } from "./runtime/state.ts"
import { startedScheduleErrors } from "./started-errors.ts"
import { checkSchedulePayload } from "./payload.ts"

import type { Result } from "@vite-hub/runtime"
import type { RunScheduleErrorCode } from "./run-errors.ts"
import type { RunScheduleOptions } from "./runtime/execute.ts"
import type { StartedScheduleErrorCode } from "./started-errors.ts"
import type { ScheduleDefinition, ScheduleDefinitionRegistry, ScheduleRunRecord } from "./types.ts"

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

export async function loadRunnableDefinition(name: string, hostRegistry?: ScheduleDefinitionRegistry): Promise<Result<ScheduleDefinition | undefined, StartedScheduleErrorCode>> {
  try {
    const hostDefinition = hostRegistry ? await loadStaticScheduleDefinition(name, hostRegistry, false) : undefined
    if (hostDefinition) return [undefined, hostDefinition]
    const registry = await loadScheduleRegistry().catch(() => ({}))
    const definition = await loadStaticScheduleDefinition(name, registry)
    if (definition) return [undefined, definition]
    const runtime = getScheduleRuntimeRegistry()
    const runtimeDefinition = runtime ? await loadStaticScheduleDefinition(name, runtime, false) : undefined
    if (runtimeDefinition) return [undefined, runtimeDefinition]
    const started = getStartedScheduleRuntime()?.registry
    return [undefined, started ? await loadStaticScheduleDefinition(name, started, false) : undefined]
  }
  catch (cause) {
    return [startedScheduleErrors.SCHEDULE_DEFINITION_LOAD_FAILED({ cause, name }), undefined]
  }
}

/**
 * Runs the Schedule Definition `name` now, as if its cron fired at `scheduledAt` (default: now). A failed handler is a
 * run with `status: "failed"`, not an error.
 */
export async function runScheduleByName(name: string, options: RunScheduleOptions = {}): Promise<Result<ScheduleRunRecord, RunScheduleErrorCode | StartedScheduleErrorCode>> {
  try {
    await waitForProcessScheduleRuntime()
  }
  catch (cause) {
    return [startedScheduleErrors.SCHEDULE_RUNTIME_INSTALL_FAILED({ cause }), undefined]
  }
  const [loadError, definition] = await loadRunnableDefinition(name)
  if (loadError) return [loadError, undefined]
  if (!definition) return [runScheduleErrors.SCHEDULE_DEFINITION_NOT_FOUND({ name }), undefined]
  if (definition.options?.manual === false) return [runScheduleErrors.SCHEDULE_MANUAL_RUN_DISABLED({ name }), undefined]
  let scheduledAt: Date
  try {
    scheduledAt = parseScheduledAt(options.scheduledAt)
  }
  catch (cause) {
    return [runScheduleErrors.SCHEDULE_INVALID_SCHEDULED_AT({ cause }), undefined]
  }
  const [payloadError, payload] = await checkSchedulePayload(name, definition, options.payload)
  if (payloadError) return [payloadError, undefined]
  try {
    return [undefined, await executeManualSchedule(definition, name, scheduledAt, payload)]
  }
  catch (cause) {
    return [runScheduleErrors.SCHEDULE_RUN_STORE_FAILED({ cause }), undefined]
  }
}
