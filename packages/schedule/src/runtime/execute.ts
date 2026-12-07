import { randomId } from "@vite-hub/internal/runtime/random"
import { emitLogEvent, errorCode } from "@vite-hub/internal/runtime/request-log"
import { isRecordOrFunction as isObjectRecord } from "@vite-hub/internal/object"
import { serializeResponse, toResponse } from "@vite-hub/runtime/internal/response"
import { emitRunFailed, toRunFailedError } from "@vite-hub/runtime/internal/run-failed"
import { runInRunScopes } from "@vite-hub/runtime/internal/run-scope"

import { createScheduleError } from "../errors.ts"
import { resolveAttemptPolicy, runAttempts } from "./attempts.ts"
import { parseScheduledAt, validateScheduledAt } from "./date.ts"
import { logScheduleRun } from "./log.ts"
import { normalizeRunSource, toRunId } from "./run-id.ts"
import { markLoggedScheduleError, normalizeScheduleRuntimeError } from "./static.ts"
import { getScheduleRunStore } from "./state.ts"
import { runWithScheduleWaitUntil } from "./wait-until.ts"

import type { ScheduleDefinition, ScheduleDefinitionRegistry, ScheduleRunAttemptRecord, ScheduleRunContext, ScheduleRunError, ScheduleRunRecord, ScheduleRunStore } from "../types.ts"

interface ExecuteScheduleOptions {
  captureHandlerFailure?: boolean
  claimed?: boolean
  definition: ScheduleDefinition
  oneShot?: boolean
  onExecution?: () => void
  payload?: unknown
  onRunLogged?: () => void
  runStore?: ScheduleRunStore
  runIdSuffix?: string
  scheduleId: string
  source?: "direct" | "manual" | "started" | "static"
  scheduledAt?: Date
  target: string
  waitUntil?: (promise: PromiseLike<unknown>) => void
}

interface ExecuteStaticScheduleOptions {
  claimed?: boolean
  cron: string
  definition: ScheduleDefinition
  name: string
  onExecution?: () => void
  onRunLogged?: () => void
  scheduledAt?: Date
  waitUntil?: (promise: PromiseLike<unknown>) => void
}

export interface RunScheduleOptions<TPayload = unknown> {
  /**
   * The time the handler receives as `scheduledAt`, as if the cron fired then. A string is an ISO 8601 date-time with a
   * time zone, such as `"2026-01-31T23:59:00Z"`. Defaults to now. The run records this time.
   */
  scheduledAt?: Date | string
  /** The payload that `run` gets. A Definition with `schema` checks it first. */
  payload?: TPayload
}

export { normalizeRunSource, toRunId } from "./run-id.ts"

export { isScheduleDate, validateScheduledAt } from "./date.ts"

function toRunError(error: unknown): ScheduleRunError {
  try {
    if (error instanceof Error) {
      return {
        message: error.message,
        name: error.name,
        stack: error.stack,
      }
    }
    return { message: String(error) }
  }
  catch {
    return { message: "[unprintable thrown value]" }
  }
}

function errorCodeField(error: unknown): { code?: string } {
  const code = errorCode(error)
  return code ? { code } : {}
}

function requireUpdatedRun(run: ScheduleRunRecord | undefined): ScheduleRunRecord {
  if (!run) {
    throw createScheduleError("SCHEDULE_RUN_NOT_FOUND")
  }
  return run
}

async function createOrGetRun(options: Omit<ExecuteScheduleOptions, "definition"> & { scheduledAt: Date }): Promise<{ created: boolean, run: ScheduleRunRecord }> {
  const store = options.runStore ?? getScheduleRunStore()
  const id = toRunId(options.source, options.scheduleId, options.scheduledAt, options.runIdSuffix)
  const existing = await store.getRun(id)
  if (existing) {
    return { created: false, run: existing }
  }

  const now = new Date()
  const runInput = {
    attemptCount: 0,
    createdAt: now,
    id,
    scheduleId: options.scheduleId,
    scheduledAt: options.scheduledAt,
    status: "queued" as const,
    target: options.target,
    updatedAt: now,
  }

  try {
    return {
      created: true,
      run: options.oneShot ? await store.createRun(runInput, { oneShot: true }) : await store.createRun(runInput),
    }
  }
  catch (error) {
    const run = await store.getRun(id)
    if (run) {
      return { created: false, run }
    }
    throw error
  }
}

async function startAttempt(run: ScheduleRunRecord, attemptCount: number, store: ScheduleRunStore = getScheduleRunStore()): Promise<ScheduleRunAttemptRecord> {
  const now = new Date()
  const attempt = await store.createAttempt({
    createdAt: now,
    id: randomId("satt"),
    runId: run.id,
    startedAt: now,
    status: "running",
    updatedAt: now,
  })
  await store.updateRun(run.id, {
    attemptCount,
    startedAt: run.startedAt ?? now,
    status: "running",
    updatedAt: now,
  })
  return attempt
}

function toRunContext(run: ScheduleRunRecord, attempt: number, payload: unknown, signal: AbortSignal, waitUntil: (promise: PromiseLike<unknown>) => void): ScheduleRunContext {
  return {
    attempt,
    id: run.id,
    payload,
    scheduledAt: run.scheduledAt,
    signal,
    waitUntil,
  }
}

async function completeRun(run: ScheduleRunRecord, attempt: ScheduleRunAttemptRecord, response: ScheduleRunRecord["response"], store: ScheduleRunStore = getScheduleRunStore()): Promise<ScheduleRunRecord> {
  const now = new Date()
  await store.updateAttempt(attempt.id, {
    completedAt: now,
    status: "completed",
    updatedAt: now,
  })
  return requireUpdatedRun(await store.updateRun(run.id, {
    completedAt: now,
    response,
    status: "completed",
    updatedAt: now,
  }))
}

async function failRun(run: ScheduleRunRecord, attempt: ScheduleRunAttemptRecord, error: unknown, store: ScheduleRunStore = getScheduleRunStore()): Promise<ScheduleRunRecord> {
  const now = new Date()
  const serializedError = toRunError(error)
  await store.updateAttempt(attempt.id, {
    completedAt: now,
    error: serializedError,
    status: "failed",
    updatedAt: now,
  })
  return requireUpdatedRun(await store.updateRun(run.id, {
    completedAt: now,
    error: serializedError,
    status: "failed",
    updatedAt: now,
  }))
}

const stoppedAttemptError: ScheduleRunError = {
  message: "The process that ran this attempt stopped before the attempt finished.",
  name: "ScheduleAttemptStopped",
}

async function failStoppedAttempts(run: ScheduleRunRecord, store: ScheduleRunStore): Promise<void> {
  const now = new Date()
  for (const attempt of await store.listAttempts(run.id)) {
    if (attempt.status !== "running") continue
    await store.updateAttempt(attempt.id, { completedAt: now, error: stoppedAttemptError, status: "failed", updatedAt: now })
  }
}

export async function createScheduleRun(options: Omit<ExecuteScheduleOptions, "definition" | "waitUntil">): Promise<ScheduleRunRecord> {
  const scheduledAt = validateScheduledAt(options.scheduledAt ?? new Date())
  return (await createOrGetRun({ ...options, scheduledAt })).run
}

export async function executeSchedule(options: ExecuteScheduleOptions): Promise<ScheduleRunRecord> {
  const scheduledAt = validateScheduledAt(options.scheduledAt ?? new Date())
  const { created, run } = await createOrGetRun({ ...options, scheduledAt })

  const runStore = options.runStore ?? getScheduleRunStore()
  if (!created) {
    if (!options.claimed || run.status === "completed" || run.status === "failed") {
      options.onExecution?.()
      return run
    }
    await failStoppedAttempts(run, runStore)
  }

  const firstAttempt = run.attemptCount + 1
  let attempt = await startAttempt(run, firstAttempt, runStore)
  options.onExecution?.()
  const runLog = {
    name: run.target,
    ...(run.scheduleId === run.target ? {} : { id: run.scheduleId }),
    runId: run.id,
    source: normalizeRunSource(options.source),
    scheduledAt: run.scheduledAt,
    attempt: firstAttempt,
  }
  const waitUntil = options.waitUntil ? { waitUntil: (promise: Promise<unknown>) => options.waitUntil?.(promise) } : {}
  const recordRun = async (write: () => Promise<ScheduleRunRecord>) => {
    try {
      return await write()
    }
    catch (error) {
      const recorded = emitLogEvent({ field: "schedule", fields: { op: "record-run", name: run.target, runId: run.id, ...errorCodeField(error) }, level: "error", message: "Schedule could not record a finished run", ...waitUntil })
      throw recorded ? markLoggedScheduleError(error) : error
    }
  }
  const startedAt = performance.now()
  let response: ScheduleRunRecord["response"]
  const policy = resolveAttemptPolicy(options.definition)
  try {
    response = await runAttempts(policy, async ({ attempt: number, signal }) => {
      const value = await runInRunScopes(() => runWithScheduleWaitUntil(
        waitUntil => options.definition.run(toRunContext(run, firstAttempt + number - 1, options.payload, signal, waitUntil)),
        options.waitUntil,
      ))
      return await serializeResponse(toResponse(value))
    }, async (_number, error, final) => {
      if (final) return
      const now = new Date()
      await runStore.updateAttempt(attempt.id, { completedAt: now, error: toRunError(error), status: "failed", updatedAt: now })
    }, async (number) => {
      if (number > 1) attempt = await startAttempt(run, firstAttempt + number - 1, runStore)
    })
  }
  catch (error) {
    const logged = logScheduleRun(runLog, startedAt, "failure", { error: normalizeScheduleRuntimeError(error), ...waitUntil })
    const failed = await recordRun(() => failRun(run, attempt, error, runStore))
    await emitRunFailed({ event: "schedule.failed", schedule: failed.scheduleId, runId: failed.id, error: toRunFailedError(error), failedAt: (failed.completedAt ?? new Date()).toISOString() })
    if (options.captureHandlerFailure) return failed
    if (logged) options.onRunLogged?.()
    throw error
  }
  logScheduleRun(runLog, startedAt, "success", waitUntil)
  return await recordRun(() => completeRun(run, attempt, response, runStore))
}

export async function executeStaticSchedule(options: ExecuteStaticScheduleOptions): Promise<ScheduleRunRecord> {
  return await executeSchedule({
    ...(options.claimed ? { claimed: true } : {}),
    definition: options.definition,
    onExecution: options.onExecution,
    ...(options.onRunLogged ? { onRunLogged: options.onRunLogged } : {}),
    scheduleId: options.name,
    source: "static",
    scheduledAt: options.scheduledAt,
    target: options.name,
    waitUntil: options.waitUntil,
  })
}

function isScheduleDefinition(value: unknown, cron: boolean): value is ScheduleDefinition {
  return isObjectRecord(value)
    && Object.hasOwn(value, "run")
    && typeof value.run === "function"
    && (!cron || (Object.hasOwn(value, "cron") && typeof value.cron === "string"))
}

export async function loadStaticScheduleDefinition(name: string, registry: ScheduleDefinitionRegistry, cron = true): Promise<ScheduleDefinition | undefined> {
  const entry = Object.hasOwn(registry, name) ? registry[name] : undefined
  const loaded: unknown = typeof entry === "function" ? await entry() : undefined
  const record = isObjectRecord(loaded) ? loaded : undefined
  const definition = record && isScheduleDefinition(record, cron)
    ? record
    : record && Object.hasOwn(record, "default") && isScheduleDefinition(record.default, cron)
      ? record.default
      : undefined
  return definition
}

export async function resolveManualSchedule(registry: ScheduleDefinitionRegistry, name: string): Promise<ScheduleDefinition> {
  const definition = typeof name === "string" && name ? await loadStaticScheduleDefinition(name, registry) : undefined
  if (!definition) {
    throw createScheduleError("SCHEDULE_DEFINITION_NOT_FOUND")
  }
  if (definition.options?.manual === false) {
    throw createScheduleError("SCHEDULE_MANUAL_RUN_DISABLED")
  }
  return definition
}

export function executeManualSchedule(definition: ScheduleDefinition, name: string, scheduledAt: Date, payload?: unknown): Promise<ScheduleRunRecord> {
  return executeSchedule({
    captureHandlerFailure: true,
    definition,
    ...(payload === undefined ? {} : { payload }),
    runIdSuffix: randomId("manual"),
    scheduleId: name,
    scheduledAt,
    source: "manual",
    target: name,
  })
}

/** Runs a Static Schedule Definition of `registry` immediately, unless it sets `manual: false`. */
export async function runScheduleFrom(registry: ScheduleDefinitionRegistry, name: string, options: RunScheduleOptions = {}): Promise<ScheduleRunRecord> {
  const definition = await resolveManualSchedule(registry, name)
  return await executeManualSchedule(definition, name, parseScheduledAt(options.scheduledAt))
}
