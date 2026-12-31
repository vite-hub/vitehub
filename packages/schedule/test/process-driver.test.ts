import { tmpdir } from "node:os"
import { runInNewContext } from "node:vm"

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { tempRoot } from "./support/temp-root.ts"
import { createHostedKVStorage } from "../../kv/src/runtime/hosted-storage.ts"
import { defineSchedule } from "../src/definition.ts"
import { createProcessWakeDriver } from "../src/internal/process-wake-runtime.ts"
import { readScheduleConsoleRecords } from "../src/runtime/console.ts"
import { isScheduleDue } from "../src/runtime/due.ts"
import { toRunId } from "../src/runtime/execute.ts"
import { installProcessScheduleRuntime } from "../src/runtime/process.ts"
import { resetScheduleRuntime } from "../src/runtime/state.ts"
import { createKVScheduleRunStore, createMemoryScheduleRunStore } from "../src/runtime/store.ts"

import type { ProcessScheduleEntry, ProcessWakeContext, ProcessWakeDriver, ProcessWakeDriverOptions } from "../src/internal/process-wake-runtime.ts"
import type { ScheduleDefinition } from "../src/types.ts"

function record(id: string, options: Partial<ProcessScheduleEntry> = {}): ProcessScheduleEntry {
  return { cron: "* * * * *", id, ...options }
}

async function flushAsyncWork(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

async function createDriver(context: ProcessWakeContext, options: ProcessWakeDriverOptions = {}): Promise<ProcessWakeDriver> {
  return createProcessWakeDriver(options, context)
}

afterEach(() => {
  vi.useRealTimers()
  resetScheduleRuntime()
})

describe("Process Schedule Runtime", () => {
  it("runs and records attempts for a long Schedule name on fs-lite", async () => {
    const base = await tempRoot("vitehub-schedule-", tmpdir())
    const storage = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
    const scheduleRunStore = createKVScheduleRunStore({ kvStore: {
      delete: key => storage.removeItem(key),
      get: key => storage.getItem(key),
      has: key => storage.hasItem(key),
      keys: key => storage.getKeys(key),
      set: (key, value) => storage.setItem(key, value),
    } })
    const name = "a".repeat(154)
    const handler = vi.fn()
    onTestFinished(() => storage.dispose())
    const controller = await installProcessScheduleRuntime({
      now: () => new Date("2026-07-11T09:00:20.000Z"),
      registry: { [name]: async () => ({ cron: "0 9 * * *", run: handler }) },
      scheduleRunStore,
    })
    try {
      await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    }
    finally {
      await controller.close()
    }
    const [run] = await scheduleRunStore.listRuns({ scheduleId: name })
    expect(run?.status).toBe("completed")
    expect(await scheduleRunStore.listAttempts(run!.id)).toHaveLength(1)
  })

  it("evaluates a Static Schedule cron in its declared time zone", async () => {
    const handlers = { madrid: vi.fn(), utc: vi.fn() }
    for (const now of ["2026-07-15T06:00:00.000Z", "2026-01-15T07:00:00.000Z", "2026-07-15T08:00:00.000Z"]) {
      const scheduleRunStore = createMemoryScheduleRunStore()
      const controller = await installProcessScheduleRuntime({
        catchUp: "0s",
        now: () => new Date(now),
        registry: {
          madrid: async () => defineSchedule({ cron: "0 8 * * *", run: handlers.madrid, timeZone: "Europe/Madrid" }),
          utc: async () => defineSchedule({ cron: "0 8 * * *", run: handlers.utc }),
        },
        scheduleRunStore,
      })
      await vi.waitFor(async () => expect(await scheduleRunStore.listRuns()).toEqual([expect.objectContaining({ status: "completed" })]))
      await controller.close()
    }

    expect(handlers.madrid.mock.calls.map(([context]) => context.scheduledAt.toISOString())).toEqual(["2026-07-15T06:00:00.000Z", "2026-01-15T07:00:00.000Z"])
    expect(handlers.utc.mock.calls.map(([context]) => context.scheduledAt.toISOString())).toEqual(["2026-07-15T08:00:00.000Z"])
  })

  it("does not catch up a Static Schedule that has no run, or minutes outside catchUp", async () => {
    const scheduleRunStore = createMemoryScheduleRunStore()
    const previous = new Date("2026-10-16T12:50:00.000Z")
    await scheduleRunStore.createRun({ attemptCount: 1, createdAt: previous, id: "srun_static_reconcile_2026-10-16T12:50:00.000Z", scheduleId: "reconcile", scheduledAt: previous, status: "completed", target: "reconcile", updatedAt: previous })
    const reconcile = vi.fn()
    const fresh = vi.fn()
    const controller = await installProcessScheduleRuntime({
      catchUp: "30m",
      now: () => new Date("2026-10-16T15:01:20.000Z"),
      registry: {
        fresh: async () => ({ cron: "*/10 * * * *", run: fresh }),
        reconcile: async () => ({ cron: "*/10 * * * *", run: reconcile }),
      },
      scheduleRunStore,
    })

    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(3))
    await controller.close()
    expect(reconcile.mock.calls.map(([context]) => context.scheduledAt.toISOString())).toEqual([
      "2026-10-16T14:40:00.000Z",
      "2026-10-16T14:50:00.000Z",
      "2026-10-16T15:00:00.000Z",
    ])
    expect(fresh).not.toHaveBeenCalled()
  })

  it("loads a Schedule with a build timing when it is due, not at startup", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T09:01:20.000Z"))
    const scheduleRunStore = createMemoryScheduleRunStore()
    const handler = vi.fn()
    const due = vi.fn(async () => ({ default: { cron: "*/5 * * * *", run: handler } }))
    const later = vi.fn(async () => ({ default: { cron: "0 3 * * *", run: vi.fn() } }))
    const controller = await installProcessScheduleRuntime({
      catchUp: "0s",
      registry: { due, later },
      scheduleRunStore,
      timings: { due: { cron: "*/5 * * * *" }, later: { cron: "0 3 * * *", timeZone: "Europe/Madrid" } },
    })

    expect(due).not.toHaveBeenCalled()
    expect(later).not.toHaveBeenCalled()
    expect(await readScheduleConsoleRecords()).toEqual([
      expect.objectContaining({ fields: [{ label: "Cron", value: "*/5 * * * *" }, { label: "Time zone", value: "UTC" }], id: "definition:due" }),
      expect.objectContaining({ fields: [{ label: "Cron", value: "0 3 * * *" }, { label: "Time zone", value: "Europe/Madrid" }], id: "definition:later" }),
    ])
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2))
    await controller.close()

    expect(due).toHaveBeenCalledOnce()
    expect(later).not.toHaveBeenCalled()
    expect((await scheduleRunStore.listRuns()).map(run => run.status)).toEqual(["completed", "completed"])
  })

  it("loads a timed Schedule again on its next wake after the load failed", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T09:01:20.000Z"))
    const handler = vi.fn()
    const onError = vi.fn()
    const load = vi.fn<() => Promise<ScheduleDefinition>>()
      .mockRejectedValueOnce(new Error("module failed"))
      .mockResolvedValue({ cron: "*/5 * * * *", run: handler })
    const controller = await installProcessScheduleRuntime({
      catchUp: "0s",
      onError,
      registry: { report: load },
      scheduleRunStore: createMemoryScheduleRunStore(),
      timings: { report: { cron: "*/5 * * * *" } },
    })

    expect(load).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "module failed" })))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    await controller.close()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it("loads Static Schedule definitions from module default exports before named exports", async () => {
    const defaultHandler = vi.fn()
    const namedHandler = vi.fn()
    const controller = await installProcessScheduleRuntime({
      now: () => new Date("2026-07-11T09:00:20.000Z"),
      registry: {
        "daily-report": async () => ({
          default: { cron: "0 9 * * *", run: defaultHandler },
          run: namedHandler,
        }) as unknown as ScheduleDefinition,
      },
      scheduleRunStore: createMemoryScheduleRunStore(),
    })

    await vi.waitFor(() => expect(defaultHandler).toHaveBeenCalledOnce())
    await controller.close()
    expect(namedHandler).not.toHaveBeenCalled()
  })

  it("runs static definitions with cross-realm handlers", async () => {
    const calls: string[] = []
    const handler = runInNewContext('() => calls.push("cross-realm")', { calls }) as () => void
    const controller = await installProcessScheduleRuntime({
      now: () => new Date("2026-07-11T09:00:20.000Z"),
      registry: { report: async () => ({ cron: "0 9 * * *", run: handler }) },
      scheduleRunStore: createMemoryScheduleRunStore(),
    })

    await vi.waitFor(() => expect(calls).toEqual(["cross-realm"]))
    await controller.close()
  })

  it("skips Static Schedule definitions with an inherited cron property", async () => {
    const inherited = { cron: "* * * * *" }
    const handler = vi.fn()
    const definition = Object.assign(Object.create(inherited), { handler })
    const scheduleRunStore = createMemoryScheduleRunStore()
    const controller = await installProcessScheduleRuntime({
      now: () => new Date("2026-07-11T09:00:20.000Z"),
      registry: { "inherited-cron": async () => definition },
      scheduleRunStore,
    })

    await flushAsyncWork()
    await controller.close()
    expect(handler).not.toHaveBeenCalled()
    expect(await scheduleRunStore.listRuns()).toEqual([])
  })

  it("rejects invalid options and restores runtime state", async () => {
    await expect(installProcessScheduleRuntime({ interval: "0s", registry: {}, scheduleRunStore: createMemoryScheduleRunStore() })).rejects.toThrow("interval must be longer than zero")
    await expect(installProcessScheduleRuntime({
      registry: { invalid: async () => ({ cron: "bad", run: () => {} }) },
      scheduleRunStore: createMemoryScheduleRunStore(),
    })).rejects.toThrow("five-field cron expression")
  })

  it("recovers unfinished occurrences in bounded exact-ID batches without listing history", async () => {
    const kv = new Map<string, unknown>()
    const getMany = vi.fn(async (keys: readonly string[]) => keys.map(key => kv.get(key)))
    const keys = vi.fn(async (prefix?: string) => [...kv.keys()].filter(key => !prefix || key.startsWith(prefix)))
    const baseStore = createKVScheduleRunStore({ kvStore: {
      delete: async key => { kv.delete(key) },
      get: async key => kv.get(key),
      getMany,
      has: async key => kv.has(key),
      keys,
      set: async (key, value) => { kv.set(key, value) },
      setMany(entries) { for (const [key, value] of entries) kv.set(key, value) },
    } })
    const oldTime = new Date("2026-11-08T09:00:00.000Z")
    const unfinishedTime = new Date("2026-11-09T09:50:00.000Z")
    await baseStore.createRun({ attemptCount: 1, createdAt: oldTime, id: "srun_static_alpha_2026-11-08T09:00:00.000Z", scheduleId: "alpha", scheduledAt: oldTime, status: "completed", target: "alpha", updatedAt: oldTime })
    await baseStore.createRun({ attemptCount: 1, createdAt: unfinishedTime, id: "srun_static_alpha_2026-11-09T09:50:00.000Z", scheduleId: "alpha", scheduledAt: unfinishedTime, status: "running", target: "alpha", updatedAt: unfinishedTime })
    const run = vi.fn()

    const controller = await installProcessScheduleRuntime({
      catchUp: "1h",
      now: () => new Date("2026-11-09T10:00:20.000Z"),
      registry: {
        alpha: async () => ({ cron: "* * * * *", run }),
        beta: async () => ({ cron: "* * * * *", run: vi.fn() }),
      },
      scheduleRunStore: baseStore,
      timings: {
        alpha: { cron: "* * * * *" },
        beta: { cron: "* * * * *" },
      },
    })
    try {
      await vi.waitFor(() => expect(run).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt: unfinishedTime })))
    }
    finally {
      await controller.close()
    }

    const recoveryCalls = getMany.mock.calls.filter(([ids]) => ids.length > 0 && ids.every(id => id.includes("/schedule-runs/")))
    const newestCalls = getMany.mock.calls.filter(([ids]) => ids.length > 0 && ids.every(id => id.includes("/newest-run/")))
    expect(recoveryCalls.map(([ids]) => ids.length)).toEqual([1, 50])
    expect(newestCalls.map(([ids]) => ids.length)).toEqual([2])
    expect(recoveryCalls.flatMap(([ids]) => ids).some(id => id.includes("srun_static_beta_"))).toBe(false)
    expect(new Set(recoveryCalls.flatMap(([ids]) => ids)).size).toBe(51)
    expect(keys).not.toHaveBeenCalled()
  })

  it("skips idle and stale schedules during startup recovery and reuses newest runs for catch-up", async () => {
    const kv = new Map<string, unknown>()
    const getMany = vi.fn(async (keys: readonly string[]) => keys.map(key => kv.get(key)))
    const baseStore = createKVScheduleRunStore({ kvStore: {
      delete: async key => { kv.delete(key) },
      get: async key => kv.get(key),
      getMany,
      has: async key => kv.has(key),
      keys: async (prefix?: string) => [...kv.keys()].filter(key => !prefix || key.startsWith(prefix)),
      set: async (key, value) => { kv.set(key, value) },
      setMany(entries) { for (const [key, value] of entries) kv.set(key, value) },
    } })
    const staleTime = new Date("2026-11-08T09:00:00.000Z")
    const queuedTime = new Date("2026-11-09T09:20:00.000Z")
    const runningTime = new Date("2026-11-09T09:50:00.000Z")
    await baseStore.createRun({ attemptCount: 1, createdAt: staleTime, id: toRunId("static", "stale", staleTime), scheduleId: "stale", scheduledAt: staleTime, status: "completed", target: "stale", updatedAt: staleTime })
    await baseStore.createRun({ attemptCount: 0, createdAt: queuedTime, id: toRunId("static", "active", queuedTime), scheduleId: "active", scheduledAt: queuedTime, status: "queued", target: "active", updatedAt: queuedTime })
    await baseStore.createRun({ attemptCount: 1, createdAt: runningTime, id: toRunId("static", "active", runningTime), scheduleId: "active", scheduledAt: runningTime, status: "running", target: "active", updatedAt: runningTime })

    const activeCalls: string[] = []
    const staleCalls: string[] = []
    const idleRun = vi.fn()
    const controller = await installProcessScheduleRuntime({
      catchUp: "1h",
      concurrency: 4,
      now: () => new Date("2026-11-09T10:00:20.000Z"),
      registry: {
        active: async () => ({ cron: "*/10 * * * *", run: ({ scheduledAt }) => { activeCalls.push(scheduledAt.toISOString()) } }),
        idle: async () => ({ cron: "* * * * *", run: idleRun }),
        stale: async () => ({ cron: "0 * * * *", run: ({ scheduledAt }) => { staleCalls.push(scheduledAt.toISOString()) } }),
      },
      scheduleRunStore: baseStore,
      timings: {
        active: { cron: "*/10 * * * *" },
        idle: { cron: "* * * * *" },
        stale: { cron: "0 * * * *" },
      },
    })
    try {
      await vi.waitFor(() => {
        expect(activeCalls).toContain(queuedTime.toISOString())
        expect(activeCalls).toContain(runningTime.toISOString())
        expect(staleCalls).toContain("2026-11-09T09:00:00.000Z")
      })
    }
    finally {
      await controller.close()
    }

    const newestCalls = getMany.mock.calls.filter(([ids]) => ids.length > 0 && ids.every(id => id.includes("/newest-run/")))
    const recoveryProbes = getMany.mock.calls.filter(([ids]) => ids.length > 0 && ids.every(id => id.includes("/schedule-runs/")))
    expect(newestCalls).toHaveLength(1)
    expect(newestCalls[0]![0]).toHaveLength(3)
    const probedIds = recoveryProbes.flatMap(([ids]) => ids)
    expect(probedIds.some(id => id.includes("srun_static_idle_"))).toBe(false)
    expect(probedIds.filter(id => id.includes("srun_static_stale_"))).toHaveLength(1)
    expect(idleRun).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt: new Date("2026-11-09T10:00:00.000Z") }))
  })

  it.each(["failed lookup", "missing checkpoint", "failed lookup and missing checkpoint", "failed lookup and failed retry", "stale checkpoint"])("scans the full recovery window after a %s", async (scenario) => {
    const kv = new Map<string, unknown>()
    const baseStore = createKVScheduleRunStore({ kvStore: {
      delete: async key => { kv.delete(key) },
      get: async key => kv.get(key),
      getMany: async keys => keys.map(key => kv.get(key)),
      has: async key => kv.has(key),
      keys: async (prefix?: string) => [...kv.keys()].filter(key => !prefix || key.startsWith(prefix)),
      set: async (key, value) => { kv.set(key, value) },
    } })
    const unfinishedTime = new Date("2026-11-09T09:20:00.000Z")
    await baseStore.createRun({ attemptCount: 1, createdAt: unfinishedTime, id: toRunId("static", "alpha", unfinishedTime), scheduleId: "alpha", scheduledAt: unfinishedTime, status: "running", target: "alpha", updatedAt: unfinishedTime })

    const failLookup = scenario.includes("failed lookup")
    if (scenario === "stale checkpoint") {
      const checkpoint = [...kv].filter(([key]) => key.includes("/newest-run/"))
      const scheduledAt = new Date("2026-11-09T09:40:00.000Z")
      await baseStore.createRun({ attemptCount: 1, createdAt: scheduledAt, id: toRunId("static", "alpha", scheduledAt), scheduleId: "alpha", scheduledAt, status: "running", target: "alpha", updatedAt: scheduledAt })
      for (const [key, value] of checkpoint) kv.set(key, value)
    }
    if (scenario.includes("missing checkpoint")) {
      for (const key of kv.keys()) {
        if (key.includes("/newest-run/")) kv.delete(key)
      }
    }
    const retryFailure = new Error("listRuns unavailable")
    const batchFailure = new Error("listRunsBatch unavailable")
    const onError = vi.fn()
    const run = vi.fn()
    const controller = await installProcessScheduleRuntime({
      catchUp: "1h",
      now: () => new Date("2026-11-09T10:00:20.000Z"),
      onError,
      registry: { alpha: async () => ({ cron: "*/10 * * * *", run }) },
      scheduleRunStore: !failLookup ? baseStore : {
        ...baseStore,
        async listRuns(options) {
          if (scenario.includes("failed retry")) throw retryFailure
          return baseStore.listRuns(options)
        },
        async listRunsBatch() {
          throw batchFailure
        },
      },
      timings: { alpha: { cron: "*/10 * * * *" } },
    })
    try {
      await vi.waitFor(() => {
        for (const minute of [20, 30, 40, 50]) {
          const scheduledAt = new Date(`2026-11-09T09:${minute}:00.000Z`)
          expect(run).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt }))
        }
      })
    }
    finally {
      await controller.close()
    }

    if (scenario.includes("failed retry")) expect(onError).toHaveBeenCalledWith(retryFailure)
    if (failLookup) expect(onError).toHaveBeenCalledWith(batchFailure)
  })

  it("pools candidate recovery IDs across multiple active schedules into 100-key concurrent batches", async () => {
    const kv = new Map<string, unknown>()
    let activeBatches = 0
    let maxConcurrentBatches = 0
    const batchSizes: number[] = []
    let trackBatches = false
    const baseStore = createKVScheduleRunStore({ kvStore: {
      delete: async key => { kv.delete(key) },
      get: async key => kv.get(key),
      getMany: async (keys) => {
        const isRunBatch = trackBatches && keys.length > 4 && keys.every(key => key.includes("/schedule-runs/"))
        if (isRunBatch) {
          batchSizes.push(keys.length)
          activeBatches++
          if (activeBatches > maxConcurrentBatches) maxConcurrentBatches = activeBatches
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        try {
          return keys.map(key => kv.get(key))
        }
        finally {
          if (isRunBatch) activeBatches--
        }
      },
      has: async key => kv.has(key),
      keys: async (prefix?: string) => [...kv.keys()].filter(key => !prefix || key.startsWith(prefix)),
      set: async (key, value) => { kv.set(key, value) },
      setMany(entries) { for (const [key, value] of entries) kv.set(key, value) },
    } })

    const names = ["s1", "s2", "s3", "s4"]
    const latestTime = new Date("2026-11-09T09:55:00.000Z")
    const olderUnfinished = new Date("2026-11-09T09:10:00.000Z")
    for (const name of names) {
      await baseStore.createRun({ attemptCount: 1, createdAt: olderUnfinished, id: toRunId("static", name, olderUnfinished), scheduleId: name, scheduledAt: olderUnfinished, status: "running", target: name, updatedAt: olderUnfinished })
      await baseStore.createRun({ attemptCount: 1, createdAt: latestTime, id: toRunId("static", name, latestTime), scheduleId: name, scheduledAt: latestTime, status: "completed", target: name, updatedAt: latestTime })
    }

    const recovered: string[] = []
    const registry = Object.fromEntries(names.map(name => [
      name,
      async () => ({ cron: "* * * * *", run: ({ scheduledAt }: { scheduledAt: Date }) => {
        if (scheduledAt.getTime() === olderUnfinished.getTime()) recovered.push(name)
      } }),
    ]))
    const timings = Object.fromEntries(names.map(name => [name, { cron: "* * * * *" }]))

    trackBatches = true
    const controller = await installProcessScheduleRuntime({
      catchUp: "1h",
      concurrency: 4,
      now: () => new Date("2026-11-09T10:00:20.000Z"),
      registry,
      scheduleRunStore: baseStore,
      timings,
    })
    trackBatches = false
    try {
      await vi.waitFor(() => expect(recovered.toSorted()).toEqual(names))
    }
    finally {
      await controller.close()
    }

    expect(batchSizes).toEqual([100, 100, 20])
    expect(maxConcurrentBatches).toBeGreaterThan(1)
  })

  it.each([
    { catchUp: "72h" as const, cron: "30 2 * * *", now: "2026-03-30T06:00:00.000Z", timeZone: "Europe/Madrid" },
    { catchUp: "72h" as const, cron: "30 2 * * *", now: "2026-10-26T06:00:00.000Z", timeZone: "Europe/Madrid" },
    { catchUp: "8h" as const, cron: "30 * * * *", now: "2026-10-25T05:00:00.000Z", timeZone: "Europe/Madrid" },
    { catchUp: "72h" as const, cron: "30 2 * * *", now: "2026-03-09T12:00:00.000Z", timeZone: "America/New_York" },
    { catchUp: "72h" as const, cron: "30 1 * * *", now: "2026-11-02T12:00:00.000Z", timeZone: "America/New_York" },
  ])("matches minute-by-minute isScheduleDue oracle across DST transitions ($cron $timeZone)", async ({ catchUp, cron, now, timeZone }) => {
    const currentMs = Date.parse(now)
    const hours = Number(catchUp.slice(0, -1))
    const catchUpMs = hours * 60 * 60_000
    const startMs = currentMs - catchUpMs
    const cronRecord = { cron, id: "dst", timeZone }
    const expectedPast: string[] = []
    for (let minute = startMs; minute < currentMs; minute += 60_000) {
      const candidate = new Date(minute)
      if (isScheduleDue(cronRecord, candidate)) expectedPast.push(candidate.toISOString())
    }
    const expectedAll = [...expectedPast, ...(isScheduleDue(cronRecord, new Date(currentMs)) ? [new Date(currentMs).toISOString()] : [])]

    const driverWakes: string[] = []
    const driver = createProcessWakeDriver({ catchUp, now: () => new Date(currentMs) }, {
      latestScheduledAtBatch: async () => [new Date(startMs - 60_000)],
      reportError: vi.fn(),
      wake: async (input) => { driverWakes.push(input.scheduledAt.toISOString()) },
    })
    await driver.reconcile([cronRecord])
    await vi.waitFor(() => expect(driverWakes).toHaveLength(expectedAll.length))
    await driver.close()
    expect(driverWakes).toEqual(expectedAll)

    const store = createMemoryScheduleRunStore()
    for (const iso of expectedPast) {
      const scheduledAt = new Date(iso)
      await store.createRun({
        attemptCount: 1,
        createdAt: scheduledAt,
        id: toRunId("static", "dst", scheduledAt),
        scheduleId: "dst",
        scheduledAt,
        status: "running",
        target: "dst",
        updatedAt: scheduledAt,
      })
    }
    const recovered: string[] = []
    const controller = await installProcessScheduleRuntime({
      catchUp,
      now: () => new Date(currentMs),
      registry: { dst: async () => defineSchedule({ cron, run: ({ scheduledAt }) => { recovered.push(scheduledAt.toISOString()) }, timeZone }) },
      scheduleRunStore: store,
      timings: { dst: { cron, timeZone } },
    })
    await vi.waitFor(() => expect(recovered).toHaveLength(expectedPast.length))
    await controller.close()
    expect(recovered.toSorted()).toEqual(expectedPast)
  })
})

describe("Process Schedule Wake Driver", () => {
  it("wakes each due schedule once per process minute", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T09:00:20.000Z"))
    const wake = vi.fn<ProcessWakeContext["wake"]>(async () => {})
    const driver = await createDriver({
      reportError: vi.fn(),
      wake,
    }, { interval: "1s" })

    await driver.reconcile([
      record("daily"),
      record("hourly", { cron: "30 * * * *" }),
    ])
    await flushAsyncWork()
    await vi.advanceTimersByTimeAsync(30_000)

    expect(wake).toHaveBeenCalledTimes(1)
    expect(wake).toHaveBeenCalledWith({
      scheduleId: "daily",
      scheduledAt: new Date("2026-07-11T09:00:00.000Z"),
    })

    await vi.advanceTimersByTimeAsync(30_000)
    expect(wake).toHaveBeenCalledTimes(2)
    expect(wake).toHaveBeenLastCalledWith({
      scheduleId: "daily",
      scheduledAt: new Date("2026-07-11T09:01:00.000Z"),
    })

    await driver.close()
  })

  it("reconciles additions and removals without polling the schedule store", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T09:00:20.000Z"))
    const wake = vi.fn<ProcessWakeContext["wake"]>(async () => {})
    const driver = await createDriver({
      reportError: vi.fn(),
      wake,
    }, { interval: "1s" })

    await driver.reconcile([record("first")])
    await flushAsyncWork()
    await driver.reconcile([record("second")])
    await flushAsyncWork()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(wake.mock.calls.map(([input]) => input.scheduleId)).toEqual(["first", "second", "second"])
    await driver.close()
  })

  it.each([1, 2])("bounds queued work by the catch-up window (minutes waiting: %s)", async (minutesWaiting) => {
    vi.useFakeTimers({ now: new Date("2026-07-11T09:00:20.000Z") })
    let releaseFirst!: () => void
    const wake = vi.fn<ProcessWakeContext["wake"]>(async () => {
      if (wake.mock.calls.length === 1) await new Promise<void>(resolve => { releaseFirst = resolve })
    })
    const driver = await createDriver({ reportError: vi.fn(), wake }, { catchUp: "1m", concurrency: 1, interval: "1s" })
    await driver.reconcile([record("blocker", { cron: "0 9 * * *" }), record("target", { cron: "0 9 * * *" })])
    await vi.advanceTimersByTimeAsync(minutesWaiting * 60_000)
    releaseFirst()
    await flushAsyncWork()
    expect(wake).toHaveBeenCalledTimes(minutesWaiting === 1 ? 2 : 1)
    await driver.close()
  })

  it("skips removed wakes and drains retained and newly added wakes in order", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T09:00:20.000Z"))
    let releaseFirst: (() => void) | undefined
    const wake = vi.fn<ProcessWakeContext["wake"]>(async () => {
      if (!releaseFirst) await new Promise<void>(resolve => { releaseFirst = resolve })
    })
    const driver = await createDriver({
      reportError: vi.fn(),
      wake,
    }, { concurrency: 1, interval: "1s" })

    await driver.reconcile([record("first"), record("removed"), record("retained")])
    await flushAsyncWork()
    expect(wake).toHaveBeenCalledTimes(1)

    await driver.reconcile([record("first"), record("added"), record("retained")])
    releaseFirst?.()
    await flushAsyncWork()

    expect(wake.mock.calls.map(([input]) => input.scheduleId)).toEqual(["first", "retained", "added"])
    await driver.close()
  })

  it("preserves a current-minute dispatch when pruning an older queued occurrence", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T09:01:20.000Z"))
    let releaseFirst!: () => void
    const wake = vi.fn<ProcessWakeContext["wake"]>(async () => {
      if (wake.mock.calls.length === 1) {
        await new Promise<void>(resolve => { releaseFirst = resolve })
      }
    })
    const driver = await createDriver({
      reportError: vi.fn(),
      wake,
    }, { concurrency: 1, interval: "1s" })

    await driver.reconcile([record("blocker"), record("daily")])
    await vi.advanceTimersByTimeAsync(60_000)
    await driver.reconcile([record("blocker"), record("daily", { cron: "*/2 * * * *" })])
    releaseFirst()
    await flushAsyncWork()
    await flushAsyncWork()

    const currentDailyWakes = wake.mock.calls.filter(([input]) => (
      input.scheduleId === "daily" && input.scheduledAt.getTime() === new Date("2026-07-11T09:02:00.000Z").getTime()
    ))
    expect(currentDailyWakes).toHaveLength(1)
    await driver.close()
  })

  it("reports synchronous wake errors and continues scanning later minutes", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T09:00:20.000Z"))
    const error = new Error("wake failed synchronously")
    const reportError = vi.fn<ProcessWakeContext["reportError"]>()
    const wake = vi.fn<ProcessWakeContext["wake"]>()
      .mockImplementationOnce(() => { throw error })
      .mockResolvedValue(undefined)
    const driver = await createDriver({ reportError, wake }, { interval: "1s" })

    await expect(driver.reconcile([record("daily")])).resolves.toBeUndefined()
    await flushAsyncWork()
    expect(reportError).toHaveBeenCalledWith(error)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(wake).toHaveBeenCalledTimes(2)

    await driver.close()
  })

  it("validates options and cron expressions before reconciliation succeeds", async () => {
    const context: ProcessWakeContext = {
      reportError: vi.fn(),
      wake: vi.fn(),
    }

    expect(() => createProcessWakeDriver({ interval: "0s" }, context)).toThrow("interval must be longer than zero")
    expect(() => createProcessWakeDriver({ interval: "60001ms" }, context)).toThrow("at most 1 minute")
    expect(() => createProcessWakeDriver({ concurrency: 0 }, context)).toThrow("concurrency must be a positive integer")
    expect(() => createProcessWakeDriver({ catchUp: "-1s" as never }, context)).toThrow("catchUp")

    const driver = await createDriver(context)
    await expect(driver.reconcile([record("invalid", { cron: "bad" })])).rejects.toThrow("five-field cron expression")
    await driver.close()
  })

  it("stops timers and rejects reconciliation after close", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T09:00:20.000Z"))
    const wake = vi.fn<ProcessWakeContext["wake"]>(async () => {})
    const driver = await createDriver({
      reportError: vi.fn(),
      wake,
    }, { interval: "1s" })

    await driver.reconcile([record("daily")])
    await flushAsyncWork()
    await driver.close()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(wake).toHaveBeenCalledTimes(1)
    await expect(driver.reconcile([record("later")])).rejects.toThrow("is closed")
  })

  it.each([
    "0000-01-01T00:00:59.999Z",
    "0099-07-11T09:00:20.123Z",
    "1969-12-31T23:59:59.999Z",
    "2026-07-11T09:00:20.123Z",
  ])("preserves the calendar year when rounding %s to a due minute", async (timestamp) => {
    const now = new Date(timestamp)
    const wake = vi.fn(async () => {})
    const reportError = vi.fn()
    const driver = createProcessWakeDriver({ catchUp: "0s", now: () => now }, { reportError, wake })
    onTestFinished(() => driver.close())
    await driver.reconcile([record("every-minute")])
    await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce())
    expect(wake).toHaveBeenCalledWith({
      scheduleId: "every-minute",
      scheduledAt: new Date(timestamp.replace(/:\d{2}\.\d{3}Z$/, ":00.000Z")),
    })
    expect(reportError).not.toHaveBeenCalled()
    expect(now.toISOString()).toBe(timestamp)
  })

  it("does not keep the host process alive solely for polling", async () => {
    const probe = setInterval(() => {}, 60_000)
    const timerPrototype = Object.getPrototypeOf(probe) as { unref: () => unknown }
    clearInterval(probe)
    const unref = vi.spyOn(timerPrototype, "unref")
    const driver = await createDriver({
      reportError: vi.fn(),
      wake: vi.fn(),
    })

    onTestFinished(async () => {
      await driver.close()
      unref.mockRestore()
    })
    await driver.reconcile([])
    expect(unref).toHaveBeenCalledOnce()
  })
})
