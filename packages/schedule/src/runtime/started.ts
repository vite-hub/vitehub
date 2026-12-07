import { normalizeRuntimeDiagnosticError } from "@vite-hub/runtime"

import { isScheduleDue } from "./due.ts"
import { executeSchedule, toRunId } from "./execute.ts"
import { getScheduleOccurrenceClaims, getStartedScheduleRuntime, setStartedScheduleRuntime } from "./state.ts"
import { joinKey, keySegments } from "./store.ts"
import { checkSchedulePayload } from "../payload.ts"
import { startedScheduleErrors } from "../started-errors.ts"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"
import { errorCode, logFailure } from "@vite-hub/internal/runtime/request-log"

import type { ScheduleKVStorage } from "./kv-storage.ts"
import type { StartedScheduleRuntime } from "./state.ts"
import type { ScheduleDefinition, ScheduleDefinitionRegistry, ScheduleRunContext, StartedSchedule, StartedScheduleStore } from "../types.ts"

const minuteMs = 60_000

export interface InstallStartedSchedulesOptions {
  /**
   * How far back, in milliseconds, the first tick after a start runs cron minutes that no tick checked. Use it only with
   * a run store that survives restarts, because the run ids dedupe minutes that already ran. Defaults to `0`.
   */
  catchUpMs?: number
  /** Schedule Definitions without `cron`, by name. */
  registry: ScheduleDefinitionRegistry
  store: StartedScheduleStore
}

/** Installs the store and the Definitions that `useSchedule(name).start()` and the tick use. The generated Nitro plugin calls it. */
export function installStartedSchedules(options: InstallStartedSchedulesOptions): void {
  setStartedScheduleRuntime({ catchUpMs: options.catchUpMs ?? 0, registry: options.registry, store: options.store })
}

interface StoredStartedSchedule {
  at?: string
  createdAt: string
  cron?: string
  id: string
  payload?: unknown
  name: string
  timeZone?: string
}

function serialize(schedule: StartedSchedule): StoredStartedSchedule {
  return {
    ...(schedule.at ? { at: schedule.at.toISOString() } : {}),
    createdAt: schedule.createdAt.toISOString(),
    ...(schedule.cron === undefined ? {} : { cron: schedule.cron }),
    id: schedule.id,
    ...(schedule.payload === undefined ? {} : { payload: schedule.payload }),
    name: schedule.name,
    ...(schedule.timeZone === undefined ? {} : { timeZone: schedule.timeZone }),
  }
}

function deserialize(stored: StoredStartedSchedule): StartedSchedule {
  return {
    ...(stored.at ? { at: new Date(stored.at) } : {}),
    createdAt: new Date(stored.createdAt),
    ...(stored.cron === undefined ? {} : { cron: stored.cron }),
    id: stored.id,
    ...(stored.payload === undefined ? {} : { payload: stored.payload }),
    name: stored.name,
    ...(stored.timeZone === undefined ? {} : { timeZone: stored.timeZone }),
  }
}

/** Keeps started Schedules in this process only. They are lost on restart. Use it in tests. */
export function createMemoryStartedScheduleStore(): StartedScheduleStore {
  const schedules = new Map<string, StoredStartedSchedule>()
  return {
    async delete(id) {
      return schedules.delete(id)
    },
    async get(id) {
      const stored = schedules.get(id)
      return stored ? deserialize(stored) : undefined
    },
    async list() {
      return [...schedules.values()].map(deserialize)
    },
    async put(schedule) {
      schedules.set(schedule.id, serialize(schedule))
    },
  }
}

export interface KVStartedScheduleStoreOptions {
  kvStore: ScheduleKVStorage
  /** Key prefix. Defaults to `vitehub:schedule`, the prefix of the KV Schedule Run store. */
  prefix?: string
}

/**
 * Keeps started Schedules in KV, one key for each Schedule, so they survive restarts and deploys. A record never changes
 * after `put()`, so `list()` reads each key once per process and then only lists the keys.
 */
export function createKVStartedScheduleStore(options: KVStartedScheduleStoreOptions): StartedScheduleStore {
  const prefix = options.prefix ?? "vitehub:schedule"
  const kv = options.kvStore
  const key = (id: string) => joinKey(prefix, "started-schedules", id)
  const read = new Map<string, StartedSchedule>()
  return {
    async delete(id) {
      read.delete(id)
      if (!await kv.has(key(id))) return false
      await kv.delete(key(id))
      return true
    },
    async get(id) {
      const stored = await kv.get<StoredStartedSchedule>(key(id))
      return stored ? deserialize(stored) : undefined
    },
    async list() {
      const ids = new Set((await kv.keys(`${joinKey(prefix, "started-schedules")}/`)).map(entry => keySegments(entry, 1)[0]!))
      for (const id of read.keys()) if (!ids.has(id)) read.delete(id)
      const schedules: StartedSchedule[] = []
      for (const id of ids) {
        let schedule = read.get(id)
        if (!schedule) {
          const stored = await kv.get<StoredStartedSchedule>(key(id))
          if (!stored) continue
          schedule = deserialize(stored)
          read.set(id, schedule)
        }
        schedules.push(schedule)
      }
      return schedules
    },
    async put(schedule) {
      await kv.set(key(schedule.id), serialize(schedule))
    },
  }
}

function unwrapStartableDefinition(loaded: unknown): ScheduleDefinition | undefined {
  const candidate = isRecord(loaded) && Object.hasOwn(loaded, "default") ? loaded.default : loaded
  return isRecord(candidate) && typeof candidate.run === "function" && !Object.hasOwn(candidate, "cron")
    // SAFETY: The checks above prove the fields that the tick reads.
    ? candidate as unknown as ScheduleDefinition
    : undefined
}

function dueMinutes(schedule: StartedSchedule, first: number, last: number): Date[] {
  if (schedule.at) return schedule.at.getTime() <= last ? [schedule.at] : []
  const due: Date[] = []
  const start = Math.max(first, Math.floor(schedule.createdAt.getTime() / minuteMs) * minuteMs + minuteMs)
  for (let minute = start; minute <= last; minute += minuteMs) {
    const scheduledAt = new Date(minute)
    if (isScheduleDue({ cron: schedule.cron!, id: schedule.id, timeZone: schedule.timeZone }, scheduledAt)) due.push(scheduledAt)
  }
  return due
}

export async function loadStartableDefinition(runtime: StartedScheduleRuntime, name: string): Promise<ScheduleDefinition | undefined> {
  const load = Object.hasOwn(runtime.registry, name) ? runtime.registry[name] : undefined
  return unwrapStartableDefinition(await load?.())
}

async function runOccurrence(runtime: StartedScheduleRuntime, schedule: StartedSchedule, scheduledAt: Date, waitUntil: ScheduleRunContext["waitUntil"]): Promise<boolean> {
  const definition = await loadStartableDefinition(runtime, schedule.name)
  if (!definition) {
    if (schedule.at) await runtime.store.delete(schedule.id)
    throw startedScheduleErrors.SCHEDULE_NOT_STARTABLE({ name: schedule.name })
  }
  const [payloadError, payload] = await checkSchedulePayload(schedule.name, definition, schedule.payload)
  if (payloadError) {
    if (schedule.at) await runtime.store.delete(schedule.id)
    logFailure({ field: "schedule", fields: { op: "started", name: schedule.name, id: schedule.id }, level: "error", message: "Started Schedule payload rejected by its schema", error: payloadError, waitUntil: promise => waitUntil(promise) }, () => {
      console.error(`[vitehub:schedule] Started Schedule "${schedule.id}" of "${schedule.name}" has a payload that its schema rejects.`, normalizeRuntimeDiagnosticError(payloadError, { includeStack: true }))
    })
    return true
  }
  const claims = getScheduleOccurrenceClaims()
  const run = async (markFinal?: () => void) => {
    let final = false
    try {
      await executeSchedule({
        captureHandlerFailure: true,
        ...(claims ? { claimed: true } : {}),
        definition,
        oneShot: schedule.at !== undefined,
        payload,
        onExecution() {
          final = true
          markFinal?.()
        },
        scheduleId: schedule.id,
        scheduledAt,
        source: "started",
        target: schedule.name,
        waitUntil,
      })
    }
    finally {
      if (schedule.at && final) await runtime.store.delete(schedule.id)
    }
  }
  if (!claims) {
    await run()
    return true
  }
  return await claims.run(toRunId("started", schedule.id, scheduledAt), run) !== "held"
}

/**
 * Runs the started Schedules that are due at the minute of `context.scheduledAt`. It is the handler of the
 * `vitehub/started-schedules` Schedule, which the host wakes each minute. A handler failure is recorded in the run of
 * that started Schedule and logged; it does not fail the tick.
 */
export async function runStartedSchedules(context: Pick<ScheduleRunContext, "scheduledAt" | "waitUntil">): Promise<void> {
  const runtime = getStartedScheduleRuntime()
  if (!runtime) throw startedScheduleErrors.SCHEDULE_STORE_MISSING()
  const minute = Math.floor(context.scheduledAt.getTime() / minuteMs) * minuteMs
  const first = runtime.checkedThrough === undefined
    ? minute - runtime.catchUpMs
    : Math.min(minute, runtime.checkedThrough + minuteMs)
  const schedules = await runtime.store.list()
  const occurrences = schedules.flatMap(schedule => dueMinutes(schedule, first, minute).map(scheduledAt => ({ schedule, scheduledAt })))
  const held = runtime.held ??= new Map()
  const byId = new Map(schedules.map(schedule => [schedule.id, schedule]))
  const failing = runtime.failing ??= new Map()
  for (const id of failing.keys()) {
    if (!byId.has(id)) failing.delete(id)
  }
  for (const [runId, entry] of held) {
    const schedule = byId.get(entry.scheduleId)
    if (!schedule) held.delete(runId)
    else if (!occurrences.some(occurrence => occurrence.schedule.id === schedule.id && occurrence.scheduledAt.getTime() === entry.scheduledAt.getTime())) {
      occurrences.push({ schedule, scheduledAt: entry.scheduledAt })
    }
  }
  const results = await Promise.allSettled(occurrences.map(({ schedule, scheduledAt }) => runOccurrence(runtime, schedule, scheduledAt, context.waitUntil)))
  results.forEach((result, index) => {
    const { schedule, scheduledAt } = occurrences[index]!
    const runId = toRunId("started", schedule.id, scheduledAt)
    if (result.status === "fulfilled") {
      if (result.value) held.delete(runId)
      else held.set(runId, { scheduleId: schedule.id, scheduledAt })
      failing.delete(schedule.id)
      return
    }
    held.set(runId, { scheduleId: schedule.id, scheduledAt })
    const cause = errorCode(result.reason) ?? (result.reason instanceof Error ? result.reason.message : String(result.reason))
    if (failing.get(schedule.id) === cause) return
    failing.set(schedule.id, cause)
    logFailure({ field: "schedule", fields: { op: "started", name: schedule.name, id: schedule.id }, level: "error", message: "Started Schedule failed", error: result.reason, waitUntil: promise => context.waitUntil(promise) }, () => {
      console.error(`[vitehub:schedule] Started Schedule "${schedule.id}" of "${schedule.name}" failed.`, normalizeRuntimeDiagnosticError(result.reason, { includeStack: true }))
    })
  })
  if (results.every(result => result.status === "fulfilled")) {
    runtime.checkedThrough = Math.max(runtime.checkedThrough ?? minute, minute)
  }
}
