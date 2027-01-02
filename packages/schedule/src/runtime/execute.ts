import { randomId } from "@vite-hub/internal/runtime/random"
import { emitLogEvent, errorCode } from "@vite-hub/internal/runtime/request-log"
import { isRecordOrFunction as isObjectRecord } from "@vite-hub/internal/object"
import { serializeResponse, toResponse } from "@vite-hub/runtime/internal/response"
import { emitRunFailed, toRunFailedError } from "@vite-hub/runtime/internal/run-failed"
import { runInRunScopes } from "@vite-hub/runtime/internal/run-scope"

import { createScheduleError } from "../errors.ts"
import { resolveAttemptPolicy, runAttempts } from "./attempts.ts"
import { createOccurrenceClaims } from "./claims.ts"
import { parseScheduledAt, validateScheduledAt } from "./date.ts"
import { logScheduleRun } from "./log.ts"
import { normalizeRunSource, toRunId } from "./run-id.ts"
import { logScheduleRuntimeError, markLoggedScheduleError, normalizeScheduleRuntimeError } from "./static.ts"
import { unwrapDefinitionExport, unwrapStaticDefinition } from "./unwrap.ts"
import { getScheduleRunStore } from "./state.ts"
import { scheduleRunStoreBatch } from "./store.ts"
import { runWithScheduleWaitUntil } from "./wait-until.ts"

import type { LeaseStore } from "@vite-hub/runtime"
import type { ScheduleRunStoreBatch } from "./store.ts"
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

function getBatchStore(store: ScheduleRunStore): ScheduleRunStoreBatch | undefined {
  if (scheduleRunStoreBatch in store) {
    // SAFETY: Only createKVScheduleRunStore defines this non-enumerable internal symbol.
    return (store as ScheduleRunStore & { [scheduleRunStoreBatch]: ScheduleRunStoreBatch })[scheduleRunStoreBatch]
  }
}

async function finishRun(
  run: ScheduleRunRecord,
  attempt: ScheduleRunAttemptRecord,
  status: "completed" | "failed",
  extra: { error?: ScheduleRunError, response?: ScheduleRunRecord["response"] },
  store: ScheduleRunStore = getScheduleRunStore(),
): Promise<ScheduleRunRecord> {
  const now = new Date()
  const batch = getBatchStore(store)
  if (batch) {
    return requireUpdatedRun(await batch.finishRun(run, attempt.id, status, extra, now))
  }
  await store.updateAttempt(attempt.id, { completedAt: now, ...(extra.error ? { error: extra.error } : {}), status, updatedAt: now })
  return requireUpdatedRun(await store.updateRun(run.id, { completedAt: now, ...extra, status, updatedAt: now }))
}

const stoppedAttemptError: ScheduleRunError = {
  message: "The process that ran this attempt stopped before the attempt finished.",
  name: "ScheduleAttemptStopped",
}

async function failStoppedAttempts(run: ScheduleRunRecord, store: ScheduleRunStore): Promise<void> {
  const running = (await store.listAttempts(run.id)).filter(attempt => attempt.status === "running")
  if (!running.length) return
  const now = new Date()
  const patch = { completedAt: now, error: stoppedAttemptError, status: "failed" as const, updatedAt: now }
  const batch = getBatchStore(store)
  if (batch) {
    await batch.failAttempts(running.map(attempt => attempt.id), patch)
    return
  }
  for (let offset = 0; offset < running.length; offset += 16) {
    await Promise.all(running.slice(offset, offset + 16).map(attempt => store.updateAttempt(attempt.id, patch)))
  }
}

export async function createScheduleRun(options: Omit<ExecuteScheduleOptions, "definition" | "waitUntil">): Promise<ScheduleRunRecord> {
  const scheduledAt = validateScheduledAt(options.scheduledAt ?? new Date())
  return (await createOrGetRun({ ...options, scheduledAt })).run
}

export async function executeSchedule(options: ExecuteScheduleOptions): Promise<ScheduleRunRecord> {
  const scheduledAt = validateScheduledAt(options.scheduledAt ?? new Date())
  const runStore = options.runStore ?? getScheduleRunStore()
  const batch = getBatchStore(runStore)
  let run: ScheduleRunRecord
  let firstAttempt: number
  let attempt: ScheduleRunAttemptRecord

  if (batch) {
    const id = toRunId(options.source, options.scheduleId, scheduledAt, options.runIdSuffix)
    const now = new Date()
    const started = await batch.startRun(
      {
        attemptCount: 1,
        createdAt: now,
        id,
        scheduleId: options.scheduleId,
        scheduledAt,
        startedAt: now,
        status: "running",
        target: options.target,
        updatedAt: now,
      },
      {
        createdAt: now,
        id: randomId("satt"),
        runId: id,
        startedAt: now,
        status: "running",
        updatedAt: now,
      },
      options.oneShot ? { oneShot: true } : undefined,
    )
    run = started.run
    if (!started.created) {
      if (!options.claimed || run.status === "completed" || run.status === "failed") {
        options.onExecution?.()
        return run
      }
      await failStoppedAttempts(run, runStore)
      firstAttempt = run.attemptCount + 1
      attempt = await startAttempt(run, firstAttempt, runStore)
    }
    else {
      firstAttempt = 1
      attempt = started.attempt!
    }
  }
  else {
    const { created, run: loadedRun } = await createOrGetRun({ ...options, scheduledAt })
    run = loadedRun
    if (!created) {
      if (!options.claimed || run.status === "completed" || run.status === "failed") {
        options.onExecution?.()
        return run
      }
      await failStoppedAttempts(run, runStore)
    }
    firstAttempt = run.attemptCount + 1
    attempt = await startAttempt(run, firstAttempt, runStore)
  }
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
    const failed = await recordRun(() => finishRun(run, attempt, "failed", { error: toRunError(error) }, runStore))
    await emitRunFailed({ event: "schedule.failed", schedule: failed.scheduleId, runId: failed.id, error: toRunFailedError(error), failedAt: (failed.completedAt ?? new Date()).toISOString() })
    if (options.captureHandlerFailure) return failed
    if (logged) options.onRunLogged?.()
    throw error
  }
  logScheduleRun(runLog, startedAt, "success", waitUntil)
  return await recordRun(() => finishRun(run, attempt, "completed", { response }, runStore))
}

/** Claim a recorded host delivery before reading or resuming its run. */
export function createHostScheduleRunner(leases: LeaseStore): (options: ExecuteStaticScheduleOptions) => Promise<void> {
  const claims = createOccurrenceClaims({
    leases,
    ttlMs: 60_000,
    doneTtlMs: 60 * 60_000,
    reportError: error => logScheduleRuntimeError(error, normalizeScheduleRuntimeError(error)),
  })
  return async (options: ExecuteStaticScheduleOptions) => {
    const scheduledAt = validateScheduledAt(options.scheduledAt ?? new Date())
    const runId = toRunId("static", options.name, scheduledAt)
    await claims.run(runId, onExecution => executeStaticSchedule({ ...options, claimed: true, onExecution, scheduledAt }))
  }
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

export async function loadStaticScheduleDefinition(name: string, registry: ScheduleDefinitionRegistry, cron = true): Promise<ScheduleDefinition | undefined> {
  const entry = Object.hasOwn(registry, name) ? registry[name] : undefined
  if (typeof entry !== "function") return undefined
  const loaded: unknown = await entry()
  if (cron) return unwrapStaticDefinition(loaded)
  const direct = isObjectRecord(loaded) && Object.hasOwn(loaded, "run") && typeof loaded.run === "function" ? loaded : undefined
  // SAFETY: Direct or default-exported definitions are verified to expose a callable `run` property above.
  return (direct ?? unwrapDefinitionExport(loaded)) as ScheduleDefinition | undefined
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
