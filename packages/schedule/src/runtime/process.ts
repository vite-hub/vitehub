export { onShutdown } from "@vite-hub/runtime/internal/shutdown"


import { isRecordOrFunction as isObject } from "@vite-hub/internal/object"
import { emitLogEvent } from "@vite-hub/internal/runtime/request-log"

import { createMemoryLeaseStore, getInstanceId, parseDuration } from "@vite-hub/runtime"

import { parseScheduleCronExpression } from "../cron.ts"
import { createProcessWakeDriver, DEFAULT_CATCH_UP_MS } from "../internal/process-wake-runtime.ts"
import { scheduleErrorDiagnostics } from "../error-diagnostics.ts"
import { createScheduleError } from "../errors.ts"
import { separateRunCheckpoint } from "./store.ts"
import { createOccurrenceClaims } from "./claims.ts"
import { isScheduleDue, scheduleOccurrencesBetween } from "./due.ts"
import { executeStaticSchedule, toRunId } from "./execute.ts"
import { markLoggedScheduleError } from "./static.ts"
import { getScheduleOccurrenceClaims, getScheduleRunStore, getScheduleRuntimeRegistry, registerProcessScheduleDefinitions, setProcessScheduleRuntimeInstallation, setScheduleOccurrenceClaims, setScheduleRunStore, setScheduleRuntimeRegistry } from "./state.ts"

import type { Duration, LeaseStore } from "@vite-hub/runtime"
import type { ProcessScheduleWake, ProcessWakeContext } from "../internal/process-wake-runtime.ts"
import type { ScheduleCronRecord } from "./due.ts"
import type { ScheduleDefinition, ScheduleDefinitionRegistry, ScheduleRunRecord, ScheduleRunStore } from "../types.ts"

export interface ProcessScheduleRuntimeOptions {
  /**
   * How far back, as a duration such as `"1h"`, the runtime runs due minutes that it did not check, such as minutes during a
   * restart. It catches up Schedules with a prior cron-triggered run.
   * Defaults to one hour. `"0s"` disables it.
   */
  catchUp?: Duration
  /** Maximum number of Schedule runs at the same time. Defaults to `1`. */
  concurrency?: number
  /** Time between two checks, as a duration from `"1ms"` to `"1m"`. Defaults to `"1m"`. */
  interval?: Duration
  /**
   * How long a process holds an occurrence after it stops renewing it, for example after a crash, as a duration. Then
   * another process runs the occurrence, if no process finished it. The holder renews it every third of this time.
   * Defaults to `"1m"`.
   */
  leaseTtl?: Duration
  /**
   * Where processes claim each occurrence, so one process runs it. Give every process the same shared store, such as
   * `createSqlLeaseStore()` from `@vite-hub/runtime` on the app Database. Defaults to `createMemoryLeaseStore()`, which
   * works for one process only.
   */
  leases?: LeaseStore
  /** Clock for tests. Defaults to the system clock. */
  now?: () => Date
  onError?: (error: unknown) => void
  /** Namespace for occurrence leases. Use the same prefix as the app's Schedule stores. Defaults to `vitehub:schedule`. */
  prefix?: string
  /** Static Schedule Definitions that this process runs on their cron. */
  registry: ScheduleDefinitionRegistry
  /**
   * The cron and time zone that the build read from the source of each Schedule in `registry`. The runtime loads the
   * module of a Schedule listed here when it is due, not at startup. It loads the other Schedules at startup.
   */
  timings?: Readonly<Record<string, ProcessScheduleTiming>>
  /** Stores Schedule Runs. Catch-up after a restart reads the newest cron-triggered run of each Schedule from it. */
  scheduleRunStore: ScheduleRunStore
}

export interface ScheduleRuntimeController {
  close(): Promise<void>
}

/** The cron of a Schedule and its time zone, UTC when not set. */
export interface ProcessScheduleTiming {
  cron: string
  timeZone?: string
}

type CronScheduleDefinition = ScheduleDefinition & { cron: string }

interface StaticScheduleEntry extends ProcessScheduleTiming {
  definition: () => Promise<CronScheduleDefinition>
  name: string
}

function isStaticScheduleDefinition(value: unknown): value is CronScheduleDefinition {
  return isObject(value)
    && Object.hasOwn(value, "cron")
    && Object.hasOwn(value, "run")
    && typeof value.run === "function"
}

function unwrapDefinition(loaded: unknown): CronScheduleDefinition | undefined {
  if (isObject(loaded) && Object.hasOwn(loaded, "default") && isStaticScheduleDefinition(loaded.default)) return loaded.default
  return isStaticScheduleDefinition(loaded) ? loaded : undefined
}

function isTiming(value: unknown): value is ProcessScheduleTiming {
  return isObject(value) && String(value.cron) === value.cron && (value.timeZone === undefined || String(value.timeZone) === value.timeZone)
}

function lazyDefinition(name: string, load: ScheduleDefinitionRegistry[string]): () => Promise<CronScheduleDefinition> {
  let loading: Promise<CronScheduleDefinition> | undefined
  return () => loading ??= load().then((loaded) => {
    const definition = unwrapDefinition(loaded)
    if (!definition) throw scheduleErrorDiagnostics.SCHEDULE_DEFINITION_EXPORT_INVALID({ name })
    return definition
  }).catch((error: unknown) => {
    loading = undefined
    throw error
  })
}

async function loadStaticDefinitions(registry: ScheduleDefinitionRegistry, timings: ProcessScheduleRuntimeOptions["timings"] = {}): Promise<Map<string, StaticScheduleEntry>> {
  const entries = await Promise.all(Object.entries(registry).map(async ([name, load]): Promise<StaticScheduleEntry | undefined> => {
    const timing = Object.hasOwn(timings, name) ? timings[name] : undefined
    if (isTiming(timing)) {
      return { cron: timing.cron, definition: lazyDefinition(name, load), name, ...(timing.timeZone ? { timeZone: timing.timeZone } : {}) }
    }
    const definition = unwrapDefinition(await load())
    if (!definition) return undefined
    parseScheduleCronExpression(definition.cron, `Schedule "${name}"`)
    return { cron: definition.cron, definition: async () => definition, name, ...(definition.timeZone ? { timeZone: definition.timeZone } : {}) }
  }))
  return new Map(entries.flatMap(entry => entry ? [[entry.name, entry] as const] : []))
}

function scheduleCronRecord(entry: StaticScheduleEntry): ScheduleCronRecord {
  return {
    cron: entry.cron,
    id: entry.name,
    ...(entry.timeZone ? { timeZone: entry.timeZone } : {}),
  }
}

function createErrorReporter(onError: ProcessScheduleRuntimeOptions["onError"]): (error: unknown) => void {
  return (error) => {
    if (!onError) return
    try {
      void Promise.resolve(onError(error)).catch(() => {})
    }
    catch {
      // Synchronous onError failures must not crash the scheduled process runner.
    }
  }
}

const DEFAULT_LEASE_TTL_MS = 60_000
const minuteMs = 60_000

function resolveLeaseTtlMs(value: Duration | undefined): number {
  if (value === undefined) return DEFAULT_LEASE_TTL_MS
  const milliseconds = parseDuration(value, "leaseTtl")
  if (milliseconds <= 0) {
    throw scheduleErrorDiagnostics.SCHEDULE_R0024({ message: "Process Schedule Runtime leaseTtl must be longer than zero." })
  }
  return milliseconds
}

/**
 * Runs Static Schedule Definitions on their cron, in their `timeZone` (UTC by default), in this long-running process. It checks every minute, runs each
 * due minute once, and records each run in `scheduleRunStore`. After a restart it runs the minutes that no process
 * checked, within `catchUp`, for Schedules with a prior cron-triggered run.
 * Processes that share `leases` run each occurrence once between them. Call `close()` during host shutdown.
 */
export function installProcessScheduleRuntime(options: ProcessScheduleRuntimeOptions): Promise<ScheduleRuntimeController> {
  const startedAt = performance.now()
  const installation = installRuntime(options)
  setProcessScheduleRuntimeInstallation(installation)
  void installation.then(() => {
    const ms = Math.round(performance.now() - startedAt)
    if (!emitLogEvent({ field: "schedule", fields: { op: "install", ms }, level: "info", message: "Schedule runtime installed" })) console.info(`[vitehub:schedule] runtime installed in ${ms} ms`)
  }, () => {})
  return installation
}

async function installRuntime(options: ProcessScheduleRuntimeOptions): Promise<ScheduleRuntimeController> {
  const previousRegistry = getScheduleRuntimeRegistry()
  const previousScheduleRunStore = getScheduleRunStore()
  const previousClaims = getScheduleOccurrenceClaims()
  const reportError = createErrorReporter(options.onError)
  const leaseTtlMs = resolveLeaseTtlMs(options.leaseTtl)
  const catchUpMs = options.catchUp === undefined ? DEFAULT_CATCH_UP_MS : parseDuration(options.catchUp, "catchUp")
  const claims = createOccurrenceClaims({
    doneTtlMs: catchUpMs + leaseTtlMs + 2 * minuteMs,
    leases: options.leases ?? createMemoryLeaseStore(),
    now: options.now,
    owner: getInstanceId(),
    prefix: options.prefix,
    reportError,
    ttlMs: leaseTtlMs,
  })
  const held = new Map<string, ProcessScheduleWake>()
  const pendingWork = new Set<Promise<unknown>>()
  const activeWakes = new Set<Promise<void>>()
  let closing = false
  let definitions = new Map<string, StaticScheduleEntry>()
  const recoveredTimes = new Map<string, Date>()
  let startupLatestRuns: Map<string, ScheduleRunRecord | undefined> | undefined

  function waitUntil(value: PromiseLike<unknown>): void {
    const promise = Promise.resolve(value)
    pendingWork.add(promise)
    void promise.then(
      () => pendingWork.delete(promise),
      (error) => {
        pendingWork.delete(promise)
        reportError(error)
      },
    )
  }

  const context: ProcessWakeContext = {
    async latestScheduledAt(scheduleId) {
      if (startupLatestRuns?.has(scheduleId)) {
        const run = startupLatestRuns.get(scheduleId)
        startupLatestRuns.delete(scheduleId)
        return run?.scheduledAt ?? recoveredTimes.get(scheduleId)
      }
      try {
        const [run] = await options.scheduleRunStore.listRuns({ scheduleId, idPrefix: "srun_static_", limit: 1 })
        return run?.scheduledAt ?? recoveredTimes.get(scheduleId)
      }
      catch (error) {
        reportError(error)
        return recoveredTimes.get(scheduleId)
      }
    },
    ...(options.scheduleRunStore.listRunsBatch && {
      async latestScheduledAtBatch(scheduleIds) {
        if (startupLatestRuns && scheduleIds.every(id => startupLatestRuns!.has(id))) {
          const cached = startupLatestRuns
          startupLatestRuns = undefined
          return scheduleIds.map(id => cached.get(id)?.scheduledAt ?? recoveredTimes.get(id))
        }
        const results = await options.scheduleRunStore.listRunsBatch!(
          scheduleIds.map(scheduleId => ({ scheduleId, idPrefix: "srun_static_", limit: 1 })),
        )
        return scheduleIds.map((id, index) => results[index]?.[0]?.scheduledAt ?? recoveredTimes.get(id))
      },
    }),
    reportError,
    retries() {
      const currentMinute = Math.floor((options.now?.() ?? new Date()).getTime() / minuteMs) * minuteMs
      for (const [runId, input] of held) {
        if (currentMinute > (input.startBy ?? input.scheduledAt.getTime() + catchUpMs)) held.delete(runId)
      }
      return [...held.values()]
    },
    wake(input) {
      if (closing) return Promise.resolve()
      const wake = (async () => {
        const entry = definitions.get(input.scheduleId)
        if (!entry || !isScheduleDue(scheduleCronRecord(entry), input.scheduledAt)) {
          throw createScheduleError("SCHEDULE_NOT_DUE")
        }
        const definition = await entry.definition()
        const runId = toRunId("static", entry.name, input.scheduledAt)
        let logged = false
        try {
          const result = await claims.run(runId, onExecution => executeStaticSchedule({
            claimed: true,
            cron: entry.cron,
            definition,
            name: entry.name,
            onExecution,
            onRunLogged: () => { logged = true },
            scheduledAt: input.scheduledAt,
            waitUntil,
          }), { scheduledAt: input.scheduledAt })
          if (result === "held") held.set(runId, { scheduleId: input.scheduleId, scheduledAt: input.scheduledAt, startBy: input.scheduledAt.getTime() + catchUpMs + leaseTtlMs + minuteMs })
          else held.delete(runId)
        }
        catch (error) {
          held.set(runId, { ...held.get(runId), scheduleId: input.scheduleId, scheduledAt: input.scheduledAt })
          throw logged ? markLoggedScheduleError(error) : error
        }
      })()
      activeWakes.add(wake)
      void wake.finally(() => activeWakes.delete(wake)).catch(() => {})
      return wake
    },
  }
  const driver = createProcessWakeDriver(options, context)

  async function readStartupLatestRuns(scheduleIds: readonly string[]): Promise<Map<string, ScheduleRunRecord | undefined> | undefined> {
    const store = options.scheduleRunStore
    if (store.listRunsBatch) {
      try {
        const results = await store.listRunsBatch(
          scheduleIds.map(scheduleId => ({ scheduleId, idPrefix: "srun_static_", limit: 1 })),
        )
        if (results.length !== scheduleIds.length) {
          reportError(new Error(`listRunsBatch returned ${results.length} results for ${scheduleIds.length} schedules`))
          return undefined
        }
        const latestBySchedule = new Map<string, ScheduleRunRecord | undefined>()
        for (let index = 0; index < scheduleIds.length; index++) {
          latestBySchedule.set(scheduleIds[index]!, results[index]?.[0])
        }
        return latestBySchedule
      }
      catch (error) {
        reportError(error)
        return undefined
      }
    }
    const latestBySchedule = new Map<string, ScheduleRunRecord | undefined>()
    for (let offset = 0; offset < scheduleIds.length; offset += 16) {
      const batch = scheduleIds.slice(offset, offset + 16)
      await Promise.all(batch.map(async (scheduleId) => {
        try {
          const [run] = await store.listRuns({ scheduleId, idPrefix: "srun_static_", limit: 1 })
          latestBySchedule.set(scheduleId, run)
        }
        catch (error) {
          reportError(error)
        }
      }))
    }
    return latestBySchedule
  }

  async function readRecoveryRuns(ids: string[]): Promise<readonly (ScheduleRunRecord | undefined)[]> {
    const store = options.scheduleRunStore
    if (store.getRuns) {
      try {
        return await store.getRuns(ids)
      }
      catch (error) {
        reportError(error)
      }
    }
    const results: Array<ScheduleRunRecord | undefined> = []
    for (let offset = 0; offset < ids.length; offset += 16) {
      results.push(...await Promise.all(ids.slice(offset, offset + 16).map(async (id) => {
        try {
          return await store.getRun(id)
        }
        catch (error) {
          reportError(error)
          return undefined
        }
      })))
    }
    return results
  }

  async function recoverUnfinishedOccurrences(): Promise<void> {
    if (catchUpMs <= 0 || definitions.size === 0) return
    const currentMinute = Math.floor((options.now?.() ?? new Date()).getTime() / minuteMs) * minuteMs
    const firstMinute = Math.ceil((currentMinute - catchUpMs) / minuteMs) * minuteMs
    if (firstMinute >= currentMinute) return

    const entries = [...definitions.values()]
    const latestBySchedule = await readStartupLatestRuns(entries.map(entry => entry.name))
    startupLatestRuns = latestBySchedule

    const useBatchRead = Boolean(options.scheduleRunStore.getRuns)
    const batchSize = useBatchRead ? 100 : 16
    const maxConcurrency = useBatchRead ? 8 : 1
    const inFlight = new Set<Promise<void>>()
    let pending: Array<{ runId: string, scheduleId: string }> = []

    const flushBatch = async (batch: Array<{ runId: string, scheduleId: string }>) => {
      try {
        const runs = await readRecoveryRuns(batch.map(candidate => candidate.runId))
        for (let index = 0; index < batch.length; index++) {
          const run = runs[index]
          if (!run) continue
          const scheduleId = batch[index]!.scheduleId
          const recovered = recoveredTimes.get(scheduleId)
          if (!recovered || recovered < run.scheduledAt) recoveredTimes.set(scheduleId, run.scheduledAt)
          if (run.status !== "queued" && run.status !== "running") continue
          held.set(run.id, { scheduleId, scheduledAt: run.scheduledAt })
        }
      }
      catch (error) {
        reportError(error)
      }
    }

    const scheduleFlush = async (batch: Array<{ runId: string, scheduleId: string }>) => {
      const task = flushBatch(batch).finally(() => {
        inFlight.delete(task)
      })
      inFlight.add(task)
      if (inFlight.size >= maxConcurrency) {
        await Promise.race(inFlight)
      }
    }

    for (const entry of entries) {
      try {
        const schedule = scheduleCronRecord(entry)
        let scanEnd = currentMinute
        if (!(separateRunCheckpoint in options.scheduleRunStore) && latestBySchedule?.has(entry.name)) {
          const latest = latestBySchedule.get(entry.name)
          if (!latest) continue
          const latestMs = latest.scheduledAt.getTime()
          if (latestMs < firstMinute) continue
          const latestMatchesOccurrenceId = latest.id === toRunId("static", entry.name, latest.scheduledAt)
          if (
            latestMatchesOccurrenceId
            && latestMs < currentMinute
            && (latest.status === "queued" || latest.status === "running")
            && isScheduleDue(schedule, latest.scheduledAt)
          ) {
            held.set(latest.id, { scheduleId: entry.name, scheduledAt: latest.scheduledAt })
          }
          scanEnd = latestMatchesOccurrenceId
            ? Math.min(currentMinute, Math.ceil(latestMs / minuteMs) * minuteMs)
            : Math.min(currentMinute, Math.floor(latestMs / minuteMs) * minuteMs + minuteMs)
          if (scanEnd <= firstMinute) continue
        }

        for (let end = scanEnd; end > firstMinute; end -= 24 * 60 * minuteMs) {
          const start = Math.max(firstMinute, end - 24 * 60 * minuteMs)
          const occurrences = scheduleOccurrencesBetween(schedule, start, end)
          for (let index = occurrences.length - 1; index >= 0; index--) {
            pending.push({ runId: toRunId("static", entry.name, occurrences[index]!), scheduleId: entry.name })
            if (pending.length === batchSize) {
              const batch = pending
              pending = []
              await scheduleFlush(batch)
            }
          }
        }
      }
      catch (error) {
        reportError(error)
      }
    }
    if (pending.length > 0) await scheduleFlush(pending)
    await Promise.all(inFlight)
  }

  setScheduleRuntimeRegistry(options.registry)
  setScheduleRunStore(options.scheduleRunStore)
  setScheduleOccurrenceClaims(claims)
  try {
    definitions = await loadStaticDefinitions(options.registry, options.timings)
    await recoverUnfinishedOccurrences()
    try {
      await driver.reconcile([...definitions.values()].map(scheduleCronRecord))
    }
    finally {
      startupLatestRuns = undefined
      recoveredTimes.clear()
    }
  }
  catch (error) {
    try {
      await driver.close()
    }
    catch (closeError) {
      reportError(closeError)
    }
    if (getScheduleRuntimeRegistry() === options.registry) setScheduleRuntimeRegistry(previousRegistry)
    if (getScheduleRunStore() === options.scheduleRunStore) setScheduleRunStore(previousScheduleRunStore)
    if (getScheduleOccurrenceClaims() === claims) setScheduleOccurrenceClaims(previousClaims)
    throw error
  }

  const processDefinitions = new Map([...definitions].map(([name, entry]) => [name, { cron: entry.cron, ...(entry.timeZone ? { timeZone: entry.timeZone } : {}) }]))
  const unregisterDefinitions = registerProcessScheduleDefinitions(processDefinitions)

  let closePromise: Promise<void> | undefined
  return {
    close() {
      if (closePromise) return closePromise
      closing = true
      return closePromise = (async () => {
        while (activeWakes.size > 0) {
          await Promise.allSettled(activeWakes)
        }
        while (pendingWork.size > 0) {
          await Promise.allSettled(pendingWork)
        }
        await driver.close()
        unregisterDefinitions()
        if (getScheduleOccurrenceClaims() === claims) setScheduleOccurrenceClaims(undefined)
      })()
    },
  }
}
