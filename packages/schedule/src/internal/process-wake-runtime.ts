import { parseDuration } from "@vite-hub/runtime"

import { isScheduleDue, scheduleOccurrencesBetween } from "../runtime/due.ts"
import { scheduleErrorDiagnostics } from "../error-diagnostics.ts"

import type { ScheduleCronRecord } from "../runtime/due.ts"
import type { ProcessScheduleRuntimeOptions } from "../runtime/process.ts"

/** One Static Schedule that the process checks each minute. */
export type ProcessScheduleEntry = ScheduleCronRecord

/** One due occurrence of a Static Schedule. */
export interface ProcessScheduleWake {
  scheduleId: string
  scheduledAt: Date
  /** Last minute, in epoch milliseconds, in which the occurrence can start. Defaults to `scheduledAt` plus `catchUp`. */
  startBy?: number
}

export interface ProcessWakeContext {
  /** Newest cron-triggered run time, or `undefined` when none exists. */
  latestScheduledAt?(scheduleId: string): Promise<Date | undefined>
  /** Newest cron-triggered run times for several schedules, in input order. */
  latestScheduledAtBatch?(scheduleIds: readonly string[]): Promise<readonly (Date | undefined)[]>
  /** Occurrences held by another process or awaiting a lease-store retry. */
  retries?(): readonly ProcessScheduleWake[]
  reportError(error: unknown): void
  wake(input: ProcessScheduleWake): Promise<void>
}

export type ProcessWakeDriverOptions = Pick<ProcessScheduleRuntimeOptions, "catchUp" | "concurrency" | "interval" | "now">

export interface ProcessWakeDriver {
  close(): Promise<void>
  reconcile(entries: readonly ProcessScheduleEntry[]): Promise<void>
}

const minuteMs = 60_000
const DEFAULT_INTERVAL_MS = 60_000
const DEFAULT_CONCURRENCY = 1
export const DEFAULT_CATCH_UP_MS = 60 * 60_000

function validateDriverOptions(options: ProcessWakeDriverOptions): { catchUpMs: number, concurrency: number, intervalMs: number } {
  const intervalMs = options.interval === undefined ? DEFAULT_INTERVAL_MS : parseDuration(options.interval, "interval")
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY
  const catchUpMs = options.catchUp === undefined ? DEFAULT_CATCH_UP_MS : parseDuration(options.catchUp, "catchUp")
  if (intervalMs <= 0 || intervalMs > DEFAULT_INTERVAL_MS) {
    throw scheduleErrorDiagnostics.SCHEDULE_R0024({ message: "Process Schedule Runtime interval must be longer than zero and at most 1 minute." })
  }
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw scheduleErrorDiagnostics.SCHEDULE_R0025({ message: "Process Schedule Runtime concurrency must be a positive integer." })
  }
  return { catchUpMs, concurrency, intervalMs }
}

function floorUTCMinute(date: Date): number {
  return Math.floor(date.getTime() / minuteMs) * minuteMs
}

function occurrenceKey(input: ProcessScheduleWake): string {
  return `${input.scheduleId}:${input.scheduledAt.getTime()}`
}

function byScheduledAt(left: ProcessScheduleWake, right: ProcessScheduleWake): number {
  return left.scheduledAt.getTime() - right.scheduledAt.getTime()
}

/**
 * Creates the in-process minute scanner. `reconcile()` replaces the checked Schedules and starts the scanner on the
 * first call. `close()` stops the scanner and waits for active wakes. Timers do not keep the process alive.
 */
export function createProcessWakeDriver(options: ProcessWakeDriverOptions, context: ProcessWakeContext): ProcessWakeDriver {
  const { catchUpMs, concurrency, intervalMs } = validateDriverOptions(options)
  const now = options.now ?? (() => new Date(Date.now()))

  let schedules = new Map<string, ProcessScheduleEntry>()
  const queued = new Map<string, ProcessScheduleWake>()
  let pending = queued.entries()
  const active = new Set<string>()
  let dispatched = new Set<string>()
  let occurrenceMinute: number | undefined
  let scannedThrough: number | undefined
  let started = false
  let closing = false
  let closed = false
  let timer: ReturnType<typeof setInterval> | undefined
  let workers = 0
  let onIdle: (() => void) | undefined
  let closePromise: Promise<void> | undefined

  let lock: Promise<unknown> = Promise.resolve()
  function exclusive<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = lock.then(operation)
    lock = result.then(() => {}, () => {})
    return result
  }

  function reportError(error: unknown): void {
    try {
      context.reportError(error)
    }
    catch {
      // Error reporter failures must not crash the process wake loop.
    }
  }

  function take(): ProcessScheduleWake | undefined {
    for (const [key, input] of pending) {
      queued.delete(key)
      if (floorUTCMinute(now()) > (input.startBy ?? input.scheduledAt.getTime() + catchUpMs)) continue
      return input
    }
    pending = queued.entries()
    return undefined
  }

  async function work(): Promise<void> {
    try {
      for (let input = take(); input; input = take()) {
        const key = occurrenceKey(input)
        active.add(key)
        try {
          await context.wake(input)
        }
        catch (error) {
          reportError(error)
        }
        finally {
          active.delete(key)
        }
      }
    }
    finally {
      workers -= 1
      if (workers === 0) onIdle?.()
    }
  }

  function startWorkers(): void {
    while (workers < concurrency && queued.size > 0) {
      workers += 1
      void work()
    }
  }

  function dueOccurrences(entries: Iterable<ProcessScheduleEntry>, first: number, last: number): ProcessScheduleWake[] {
    const firstMinute = Math.ceil(first / minuteMs) * minuteMs
    const lastMinute = Math.floor(last / minuteMs) * minuteMs
    if (firstMinute > lastMinute) return []
    const endMs = lastMinute + minuteMs
    const due: ProcessScheduleWake[] = []
    for (const schedule of entries) {
      let occurrences: Date[]
      try {
        occurrences = scheduleOccurrencesBetween(schedule, firstMinute, endMs)
      }
      catch (error) {
        reportError(error)
        continue
      }
      for (const scheduledAt of occurrences) due.push({ scheduleId: schedule.id, scheduledAt })
    }
    return due.sort(byScheduledAt)
  }

  function enqueue(due: readonly ProcessScheduleWake[], currentMinute: number, retries: readonly ProcessScheduleWake[] = []): void {
    if (closing) return
    if (occurrenceMinute !== undefined && currentMinute < occurrenceMinute) return
    if (occurrenceMinute !== currentMinute) dispatched = new Set()
    for (const input of due) {
      const key = occurrenceKey(input)
      if (queued.has(key) || active.has(key)) continue
      if (input.scheduledAt.getTime() === currentMinute) {
        if (dispatched.has(input.scheduleId)) continue
        dispatched.add(input.scheduleId)
      }
      queued.set(key, input)
    }
    for (const input of retries) {
      const key = occurrenceKey(input)
      const schedule = schedules.get(input.scheduleId)
      if (!schedule || queued.has(key) || active.has(key) || !isScheduleDue(schedule, input.scheduledAt)) continue
      queued.set(key, input)
    }
    occurrenceMinute = currentMinute
    scannedThrough = Math.max(scannedThrough ?? currentMinute, currentMinute)
    startWorkers()
  }

  function scan(): void {
    const currentMinute = floorUTCMinute(now())
    const first = scannedThrough === undefined
      ? currentMinute
      : Math.min(currentMinute, Math.max(scannedThrough + minuteMs, currentMinute - catchUpMs))
    enqueue(dueOccurrences(schedules.values(), first, currentMinute), currentMinute, context.retries?.() ?? [])
  }

  async function resolveLatestScheduledAt(entries: readonly ProcessScheduleEntry[]): Promise<readonly (Date | undefined)[]> {
    if (context.latestScheduledAtBatch) {
      try {
        return await context.latestScheduledAtBatch(entries.map(entry => entry.id))
      }
      catch (error) {
        reportError(error)
      }
    }
    if (!context.latestScheduledAt) return []
    const results: Array<Date | undefined> = []
    for (let offset = 0; offset < entries.length; offset += 16) {
      results.push(...await Promise.all(entries.slice(offset, offset + 16).map(async (schedule) => {
        try {
          return await context.latestScheduledAt!(schedule.id)
        }
        catch (error) {
          reportError(error)
          return undefined
        }
      })))
    }
    return results
  }

  async function catchUp(entries: readonly ProcessScheduleEntry[]): Promise<void> {
    if ((!context.latestScheduledAt && !context.latestScheduledAtBatch) || catchUpMs <= 0 || entries.length === 0) return
    const currentMinute = floorUTCMinute(now())
    if (Math.ceil((currentMinute - catchUpMs) / minuteMs) * minuteMs >= currentMinute) return
    const latestTimes = await resolveLatestScheduledAt(entries)
    const due: ProcessScheduleWake[] = []
    for (let index = 0; index < entries.length; index++) {
      const latest = latestTimes[index]
      if (!latest) continue
      const first = Math.max(floorUTCMinute(latest) + minuteMs, currentMinute - catchUpMs)
      due.push(...dueOccurrences([entries[index]!], first, currentMinute - minuteMs))
    }
    enqueue(due.sort(byScheduledAt), currentMinute)
  }

  async function reconcile(records: readonly ProcessScheduleEntry[]): Promise<void> {
    const scheduledAt = new Date(floorUTCMinute(now()))
    for (const record of records) isScheduleDue(record, scheduledAt)

    const next = new Map(records.map(record => [record.id, { ...record }]))
    for (const [key, input] of queued) {
      const schedule = next.get(input.scheduleId)
      if (schedule && isScheduleDue(schedule, input.scheduledAt)) continue
      queued.delete(key)
      if (occurrenceMinute === input.scheduledAt.getTime() && !active.has(key)) dispatched.delete(input.scheduleId)
    }
    schedules = next

    if (closing) return
    const startScanner = !started
    if (startScanner) await catchUp(records)
    scan()
    if (startScanner) {
      timer = setInterval(() => {
        exclusive(() => {
          if (!closing) scan()
        }).catch(reportError)
      }, intervalMs)
      timer.unref?.()
      started = true
    }
  }

  async function close(): Promise<void> {
    await exclusive(() => {
      closing = true
      queued.clear()
      clearInterval(timer)
    })
    if (workers > 0) await new Promise<void>((resolve) => { onIdle = resolve })
    closed = true
  }

  return {
    close() {
      return closePromise ??= close()
    },
    reconcile(entries) {
      if (closed) return Promise.reject(scheduleErrorDiagnostics.SCHEDULE_R0026({ message: "Process Schedule Runtime is closed." }))
      return exclusive(() => reconcile(entries))
    },
  }
}
