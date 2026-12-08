import { createMemoryLeaseStore } from "@vite-hub/runtime"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineSchedule } from "../src/definition.ts"
import { occurrenceDoneKey } from "../src/runtime/claims.ts"
import { installProcessScheduleRuntime } from "../src/runtime/process.ts"
import { resetScheduleRuntime, setScheduleRunStore } from "../src/runtime/state.ts"
import { createMemoryScheduleRunStore } from "../src/runtime/store.ts"
import { useSchedule } from "../src/schedule.ts"
import { advanceTo, installInlineStartedSchedules } from "./started-runtime.ts"

const controllers: Array<{ close(): Promise<void> }> = []
const scheduledAt = new Date("2026-11-09T08:00:00.000Z")

afterEach(async () => {
  await Promise.all(controllers.splice(0).map(controller => controller.close()))
  resetScheduleRuntime()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe.each(["static", "started-once", "started-cron"] as const)("%s pre-handler recovery", (source) => {
  it.each(["getRun", "createRun", "createAttempt", "updateRun", "listAttempts", "updateAttempt"] as const)("retries after %s fails without publishing completion", async (operation) => {
    vi.useFakeTimers({ now: new Date(source === "static" ? "2026-11-09T08:00:10.000Z" : "2026-11-09T07:59:30.000Z") })
    const leases = createMemoryLeaseStore()
    const store = createMemoryScheduleRunStore()
    const handler = vi.fn()
    const onError = vi.fn()
    vi.spyOn(console, "error").mockImplementation(() => {})
    let runId = `srun_static_daily_${scheduledAt.toISOString()}`
    let scheduleId: string | undefined
    const failure = new Error(`${operation} unavailable`)

    if (source === "static") {
      if (operation === "listAttempts" || operation === "updateAttempt") {
        await store.createRun({ attemptCount: 1, createdAt: scheduledAt, id: runId, scheduleId: "daily", scheduledAt, status: "running", target: "daily", updatedAt: scheduledAt })
        await store.createAttempt({ createdAt: scheduledAt, id: "stopped", runId, startedAt: scheduledAt, status: "running", updatedAt: scheduledAt })
      }
      vi.spyOn(store, operation).mockRejectedValueOnce(failure)
      controllers.push(await installProcessScheduleRuntime({
        catchUpMs: 60_000,
        intervalMs: 60_000,
        leases,
        onError,
        registry: { daily: async () => defineSchedule({ cron: "0 8 * * *", run: handler }) },
        scheduleRunStore: store,
      }))
      await vi.advanceTimersByTimeAsync(0)
      expect(onError).toHaveBeenCalledWith(failure)
    }
    else {
      setScheduleRunStore(store)
      installInlineStartedSchedules({ daily: async () => defineSchedule({ run: handler }) })
      const [, schedule] = await useSchedule("daily").start(source === "started-once" ? { at: scheduledAt } : { cron: "0 8 * * *" })
      scheduleId = schedule!.id
      runId = `srun_started_${scheduleId}_${scheduledAt.toISOString()}`
      if (operation === "listAttempts" || operation === "updateAttempt") {
        await store.createRun({ attemptCount: 1, createdAt: scheduledAt, id: runId, scheduleId, scheduledAt, status: "running", target: "daily", updatedAt: scheduledAt })
        await store.createAttempt({ createdAt: scheduledAt, id: "stopped", runId, startedAt: scheduledAt, status: "running", updatedAt: scheduledAt })
      }
      vi.spyOn(store, operation).mockRejectedValueOnce(failure)
      await advanceTo("2026-11-09T08:00:10.000Z")
    }

    expect(handler).not.toHaveBeenCalled()
    if (source === "static") expect((await leases.get(occurrenceDoneKey(runId)))[1]).toBeNull()
    if (scheduleId) expect((await useSchedule("daily").get(scheduleId))[0]).toBeUndefined()

    await advanceTo("2026-11-09T08:01:10.000Z")
    expect(handler).toHaveBeenCalledTimes(1)
    expect((await store.getRun(runId))?.status).toBe("completed")
    if (source === "static") expect((await leases.get(occurrenceDoneKey(runId)))[1]).not.toBeNull()
    if (source === "started-once") expect((await useSchedule("daily").get(scheduleId!))[0]?.code).toBe("SCHEDULE_NOT_FOUND")
    if (source === "started-cron") await useSchedule("daily").cancel(scheduleId!)
  })

  it("keeps an actual handler failure final", async () => {
    vi.useFakeTimers({ now: new Date(source === "static" ? "2026-11-09T08:00:10.000Z" : "2026-11-09T07:59:30.000Z") })
    let runId = `srun_static_daily_${scheduledAt.toISOString()}`
    const leases = createMemoryLeaseStore()
    const handler = vi.fn(() => { throw new Error("handler failed") })
    const store = createMemoryScheduleRunStore()
    const onError = vi.fn()
    if (source === "static") {
      controllers.push(await installProcessScheduleRuntime({
        catchUpMs: 60_000,
        intervalMs: 60_000,
        leases,
        onError,
        registry: { daily: async () => defineSchedule({ cron: "0 8 * * *", run: handler }) },
        scheduleRunStore: store,
      }))
      await vi.advanceTimersByTimeAsync(60_000)
    }
    else {
      setScheduleRunStore(store)
      installInlineStartedSchedules({ daily: async () => defineSchedule({ run: handler }) })
      const [, schedule] = await useSchedule("daily").start(source === "started-once" ? { at: scheduledAt } : { cron: "0 8 * * *" })
      runId = `srun_started_${schedule!.id}_${scheduledAt.toISOString()}`
      await advanceTo("2026-11-09T08:02:10.000Z")
      if (source === "started-cron") await useSchedule("daily").cancel(schedule!.id)
    }
    expect(handler).toHaveBeenCalledTimes(1)
    expect((await store.getRun(runId))?.status).toBe("failed")
    if (source === "static") expect((await leases.get(occurrenceDoneKey(runId)))[1]).not.toBeNull()
  })
})
