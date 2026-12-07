import { afterEach, expect, it, vi } from "vitest"

import { installProcessScheduleRuntime } from "../src/runtime/process.ts"
import { createKVStartedScheduleStore, installStartedSchedules, runStartedSchedules } from "../src/runtime/started.ts"
import { resetScheduleRuntime, setScheduleRunStore } from "../src/runtime/state.ts"
import { createKVScheduleRunStore } from "../src/runtime/store.ts"
import { useSchedule } from "../src/schedule.ts"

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
    createdAt: scheduledAt, updatedAt: scheduledAt, status: "succeeded", attemptCount: 1 }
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
    registry: { reconcile: async () => ({ cron: "*/2 * * * *", handler }) },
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

it.each(["pending", "running"] as const)("keeps superseded %s runs until they finish", async status => {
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
  expect(await store.updateAttempt("active-attempt", { status: "succeeded", updatedAt: at })).toBeDefined()
  for (const run of [older, backfill]) expect(await store.updateRun(run.id, { status: "succeeded", updatedAt: at })).toBeDefined()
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
  const startedStore = createKVStartedScheduleStore({ kvStore })
  installStartedSchedules({ registry: { reminder: async () => ({ handler }) }, store: startedStore })
  const at = new Date("2026-01-01T00:00:00Z")
  const [error, schedule] = await useSchedule("reminder").start({ at })
  expect(error).toBeUndefined()
  await runStartedSchedules({ id: "tick", idempotencyKey: "tick", scheduledAt: at, waitUntil: () => {} })
  expect(handler).toHaveBeenCalledOnce()
  expect(await startedStore.get(schedule!.id)).toBeUndefined()
  const [run] = await store.listRuns({ scheduleId: schedule!.id })
  const [attempt] = await store.listAttempts(run!.id)
  expect(run?.status).toBe("succeeded")
  expect(attempt?.status).toBe("succeeded")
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
    updatedAt: new Date(start), status: "succeeded" as const })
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
    registry: { daily: async () => ({ cron: "0 9 * * *", handler }) },
    scheduleRunStore: reopened,
  })
  try {
    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt: new Date(start + 40 * day) })))
  }
  finally {
    await controller.close()
  }
})

it("moves a version 2 history to the newest-first index once, with retention on older runs", async () => {
  const { data, kvStore } = createExpiringKVStore()
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
  for (const minute of [0, 1, 2]) {
    const id = `srun_static_daily_${at(minute)}`
    await kvStore.set(`vitehub:schedule/schedule-runs/${encodeURIComponent(id)}`, { id, scheduleId: "daily", target: "daily",
      scheduledAt: at(minute), createdAt: at(minute), updatedAt: at(minute), status: "succeeded", attemptCount: 1 })
    await kvStore.set(`vitehub:schedule/run-index/${encodeURIComponent(id)}`, { scheduleId: "daily", scheduledAt: Date.parse(at(minute)) })
    await kvStore.set(`vitehub:schedule/schedule-run-attempts/attempt-${minute}`, { id: `attempt-${minute}`, runId: id,
      createdAt: at(minute), startedAt: at(minute), updatedAt: at(minute), status: "succeeded" })
    await kvStore.set(`vitehub:schedule/attempt-index/attempt-${minute}`, { runId: id })
  }
  await kvStore.set("vitehub:schedule/indexes-v2", true)
  const oldOneShot = "sched_completed_once"
  const oldOneShotRun = staticRun(oldOneShot, new Date(at(0)), "started")
  await kvStore.set(`vitehub:schedule/schedule-runs/${encodeURIComponent(oldOneShotRun.id)}`, {
    ...oldOneShotRun, createdAt: at(0), scheduledAt: at(0), updatedAt: at(0),
  })

  const store = createKVScheduleRunStore({ kvStore })
  expect((await store.listRuns({ scheduleId: "daily", limit: 2 })).map(run => run.scheduledAt.toISOString())).toEqual([at(2), at(1)])
  expect((await store.listAttempts(`srun_static_daily_${at(0)}`)).map(attempt => attempt.id)).toEqual(["attempt-0"])
  expect([...data.keys()].filter(key => /\/(?:run-index|attempt-index|indexes-v2)(?:\/|$)/.test(key))).toEqual([])
  const expiring = (key: string) => data.get(key)?.expiresAt !== undefined
  expect(expiring(`vitehub:schedule/schedule-runs/${encodeURIComponent(`srun_static_daily_${at(0)}`)}`)).toBe(true)
  expect(expiring("vitehub:schedule/schedule-run-attempts/attempt-0")).toBe(true)
  expect(expiring(`vitehub:schedule/schedule-runs/${encodeURIComponent(`srun_static_daily_${at(2)}`)}`)).toBe(false)
  expect(expiring("vitehub:schedule/schedule-run-attempts/attempt-2")).toBe(false)
  expect(expiring(`vitehub:schedule/schedule-runs/${encodeURIComponent(oldOneShotRun.id)}`)).toBe(true)

  const set = vi.spyOn(kvStore, "set")
  await createKVScheduleRunStore({ kvStore }).listRuns()
  expect(set).not.toHaveBeenCalled()
})
