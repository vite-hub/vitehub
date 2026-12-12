import { afterEach, expect, it, vi } from "vitest"

import { installProcessScheduleRuntime } from "../src/runtime/process.ts"
import { resetScheduleRuntime, setScheduleRunStore } from "../src/runtime/state.ts"
import { createKVScheduleRunStore } from "../src/runtime/store.ts"
import { useSchedule } from "../src/schedule.ts"
import { installInlineStartedSchedules } from "./started-runtime.ts"

import type { ScheduleKVStorage } from "../src/runtime/kv-storage.ts"
import type { ScheduleRunRecord } from "../src/types.ts"

afterEach(() => {
  resetScheduleRuntime()
})

function createExpiringKVStore() {
  const data = new Map<string, { expiresAt?: number, value: unknown }>()
  let skew = 0
  const now = () => Date.now() + skew
  const live = (key: string) => {
    const entry = data.get(key)
    if (entry?.expiresAt !== undefined && entry.expiresAt <= now()) data.delete(key)
    return data.get(key)
  }
  const kvStore: ScheduleKVStorage = {
    async delete(key) {
      data.delete(key)
    },
    async get(key) {
      return (live(key)?.value ?? null) as never
    },
    async has(key) {
      return live(key) !== undefined
    },
    async keys(base = "") {
      return [...data.keys()].filter(key => key.startsWith(base) && live(key) !== undefined)
    },
    async set(key, value, options) {
      data.set(key, { value, ...(options?.ttl === undefined ? {} : { expiresAt: now() + options.ttl * 1000 }) })
    },
  }
  return {
    advance(milliseconds: number) {
      skew += milliseconds
    },
    data,
    kvStore,
  }
}

function staticRun(scheduleId: string, scheduledAt: Date, source = "static"): ScheduleRunRecord {
  return { id: `srun_${source}_${scheduleId}_${scheduledAt.toISOString()}`, scheduleId, target: scheduleId, scheduledAt,
    createdAt: scheduledAt, updatedAt: scheduledAt, status: "completed", attemptCount: 1 }
}

it("reads at most 3 entries for the newest of 10,000 runs, and catches up from it", async () => {
  const { kvStore } = createExpiringKVStore()
  const store = createKVScheduleRunStore({ kvStore })
  const first = Date.UTC(2026, 0, 1)
  for (let index = 0; index < 10_000; index++) {
    await store.createRun(staticRun("reconcile", new Date(first + index * 60_000)))
  }
  const latest = new Date(first + 9_999 * 60_000)
  const keys = vi.spyOn(kvStore, "keys")
  for (let index = 0; index < 1_001; index++) {
    await store.createRun(staticRun("reconcile", new Date(latest.getTime() + index * 60_000), "manual"))
  }
  expect(keys).not.toHaveBeenCalled()

  const get = vi.spyOn(kvStore, "get")
  const reopened = createKVScheduleRunStore({ kvStore })
  expect((await reopened.listRuns({ scheduleId: "reconcile", idPrefix: "srun_static_", limit: 1 })).map(run => run.scheduledAt)).toEqual([latest])
  expect(get.mock.calls.length).toBeLessThanOrEqual(3)
  expect(keys).not.toHaveBeenCalled()

  const handler = vi.fn()
  const controller = await installProcessScheduleRuntime({
    now: () => new Date(latest.getTime() + 2 * 60_000 + 20_000),
    registry: { reconcile: async () => ({ cron: "*/2 * * * *", run: handler }) },
    scheduleRunStore: reopened,
  })
  try {
    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt: new Date(latest.getTime() + 60_000) })))
  }
  finally {
    await controller.close()
  }
  expect(keys).not.toHaveBeenCalled()
}, 60_000)

it("applies the inclusive since cutoff to both ordinary and newest-run listings", async () => {
  const { kvStore } = createExpiringKVStore()
  const store = createKVScheduleRunStore({ kvStore })
  const at = new Date("2026-01-01T00:00:00Z")
  const run = staticRun("daily", at)
  await store.createRun(run)
  const keys = vi.spyOn(kvStore, "keys")
  const newest = { scheduleId: "daily", idPrefix: "srun_static_", limit: 1 }
  const after = new Date(at.getTime() + 1)
  expect((await store.listRuns({ ...newest, since: at })).map(entry => entry.id)).toEqual([run.id])
  expect(await store.listRuns({ ...newest, since: after })).toEqual([])
  expect(keys).not.toHaveBeenCalled()
  expect((await store.listRuns({ since: at })).map(entry => entry.id)).toEqual([run.id])
  expect(await store.listRuns({ since: after })).toEqual([])
})

it.each(["queued", "running"] as const)("keeps superseded %s runs until they finish", async status => {
  const { advance, kvStore } = createExpiringKVStore()
  const store = createKVScheduleRunStore({ kvStore, retention: "1 minute" })
  const at = new Date("2026-01-01T00:00:00Z")
  const older = { ...staticRun("daily", at), status }
  const backfill = { ...staticRun("daily", new Date(at.getTime() - 60_000)), status }
  await store.createRun(older)
  await store.createAttempt({ id: "active-attempt", runId: older.id, createdAt: at, startedAt: at, updatedAt: at, status: "running" })
  await store.createRun(staticRun("daily", new Date(at.getTime() + 60_000)))
  await store.createRun(backfill)
  advance(61_000)
  expect(await store.getRun(older.id)).toMatchObject({ status })
  expect(await store.getRun(backfill.id)).toMatchObject({ status })
  expect(await store.updateAttempt("active-attempt", { status: "completed", updatedAt: at })).toBeDefined()
  for (const run of [older, backfill]) expect(await store.updateRun(run.id, { status: "completed", updatedAt: at })).toBeDefined()
  advance(61_000)
  expect(await store.getRun(older.id)).toBeUndefined()
  expect(await store.getRun(backfill.id)).toBeUndefined()
  expect(await store.getAttempt("active-attempt")).toBeUndefined()
})

it("expires a completed one-shot with its attempt and without leaving a newest marker", async () => {
  const { advance, kvStore, data } = createExpiringKVStore()
  const store = createKVScheduleRunStore({ kvStore, retention: "1 minute" })
  setScheduleRunStore(store)
  const handler = vi.fn()
  installInlineStartedSchedules({ reminder: async () => ({ run: handler }) })
  const at = new Date("2026-01-01T00:00:00Z")
  const [error, schedule] = await useSchedule("reminder").start({ at })
  expect(error).toBeUndefined()
  await vi.waitFor(async () => expect((await store.listRuns({ scheduleId: schedule!.id }))[0]?.status).toBe("completed"))
  expect(handler).toHaveBeenCalledOnce()
  expect((await useSchedule("reminder").get(schedule!.id))[0]?.code).toBe("SCHEDULE_NOT_FOUND")
  const [run] = await store.listRuns({ scheduleId: schedule!.id })
  const [attempt] = await store.listAttempts(run!.id)
  expect(run?.status).toBe("completed")
  expect(attempt?.status).toBe("completed")
  expect([...data.keys()].some(key => key.includes("/newest-run/"))).toBe(false)
  advance(61_000)
  expect(await store.getRun(run!.id)).toBeUndefined()
  expect(await store.getAttempt(attempt!.id)).toBeUndefined()
  expect(await store.listRuns()).toEqual([])
  expect(await store.listAttempts(run!.id)).toEqual([])
})

it("expires runs and attempts after retention, and keeps the newest run of each source", async () => {
  const { advance, kvStore } = createExpiringKVStore()
  const store = createKVScheduleRunStore({ kvStore, retention: "30 days" })
  const day = 24 * 60 * 60_000
  const start = Date.UTC(2026, 0, 2, 9)
  const older = staticRun("daily", new Date(start))
  const newer = staticRun("daily", new Date(start + day))
  const backfill = staticRun("daily", new Date(start - day))
  const manual = staticRun("daily", new Date(start + 2 * day + 5_000), "manual")
  const attempt = (id: string, runId: string) => ({ id, runId, createdAt: new Date(start), startedAt: new Date(start),
    updatedAt: new Date(start), status: "completed" as const })
  await store.createRun(older)
  await store.createAttempt(attempt("older-attempt", older.id))
  await store.createRun(newer)
  await store.createAttempt(attempt("newer-attempt", newer.id))
  await store.createRun(backfill)
  await store.createRun(manual)
  await store.updateRun(older.id, { status: "failed", updatedAt: new Date(start + 3 * day) })
  await store.createAttempt(attempt("late-attempt", older.id))

  advance(29 * day)
  expect((await store.listRuns({ scheduleId: "daily" })).map(run => run.id)).toEqual([manual.id, newer.id, older.id, backfill.id])

  advance(2 * day)
  const reopened = createKVScheduleRunStore({ kvStore, retention: "30 days" })
  expect((await reopened.listRuns({ scheduleId: "daily" })).map(run => run.id)).toEqual([manual.id, newer.id])
  expect(await reopened.getRun(older.id)).toBeUndefined()
  expect(await reopened.getAttempt("older-attempt")).toBeUndefined()
  expect(await reopened.getAttempt("late-attempt")).toBeUndefined()
  expect(await reopened.listAttempts(older.id)).toEqual([])
  expect((await reopened.listAttempts(newer.id)).map(entry => entry.id)).toEqual(["newer-attempt"])
  expect(await reopened.getRun(newer.id)).toEqual(newer)

  const handler = vi.fn()
  const controller = await installProcessScheduleRuntime({
    now: () => new Date(start + 40 * day + 60_000 + 20_000),
    registry: { daily: async () => ({ cron: "0 9 * * *", run: handler }) },
    scheduleRunStore: reopened,
  })
  try {
    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt: new Date(start + 40 * day) })))
  }
  finally {
    await controller.close()
  }
})
