import { afterEach, describe, expect, it, vi } from "vitest"

import { defineSchedule, useSchedule } from "../src/index.ts"
import { getScheduleRunStore, resetScheduleRuntime, setProcessScheduleRuntimeInstallation } from "../src/runtime/state.ts"
import { deferred } from "./support/setup.ts"

const handler = vi.hoisted(() => vi.fn())

vi.mock("#vitehub/schedule/registry", async () => {
  const { defineSchedule } = await import("../src/definition.ts")
  return {
    default: {
      invalid: async () => ({ default: defineSchedule({ cron: "0 9 * * *", run: handler, timeZone: "Not/AZone" }) }),
      locked: async () => ({ default: defineSchedule({ cron: "0 9 * * *", run: () => {}, manual: false }) }),
      report: async () => ({ default: defineSchedule({ cron: "0 9 * * *", run: handler }) }),
    },
  }
})

afterEach(() => {
  handler.mockReset()
  resetScheduleRuntime()
})

describe("useSchedule(name).run()", () => {
  it("waits for the first Process Runtime before running a handler", async () => {
    const install = deferred()
    setProcessScheduleRuntimeInstallation(install.promise)
    const run = useSchedule("report").run()
    await new Promise<void>(resolve => setImmediate(resolve))
    install.resolve()

    expect(handler).not.toHaveBeenCalled()
    expect(await run).toMatchObject([undefined, { status: "completed" }])
  })

  it("returns the Process Runtime install failure without running a handler", async () => {
    const cause = new Error("runtime did not install")
    setProcessScheduleRuntimeInstallation(Promise.reject(cause))

    expect(await useSchedule("report").run()).toMatchObject([{ cause, code: "SCHEDULE_RUNTIME_INSTALL_FAILED" }, undefined])
    expect(handler).not.toHaveBeenCalled()
  })

  it("runs a Definition of the generated registry without manual or a registry argument", async () => {
    const [error, run] = await useSchedule("report").run({ scheduledAt: "2026-01-31T23:59:00Z" })

    expect(error).toBeUndefined()
    if (error) throw error
    expect(run).toMatchObject({ scheduleId: "report", status: "completed" })
    expect(run.scheduledAt.toISOString()).toBe("2026-01-31T23:59:00.000Z")
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt: new Date("2026-01-31T23:59:00Z") }))
    expect(await getScheduleRunStore().getRun(run.id)).toEqual(run)
  })

  it("returns names outside the generated registry and Definitions with manual: false as errors", async () => {
    expect(await useSchedule("missing").run()).toMatchObject([{ code: "SCHEDULE_DEFINITION_NOT_FOUND" }, undefined])
    expect(await useSchedule("locked").run()).toMatchObject([{ code: "SCHEDULE_MANUAL_RUN_DISABLED" }, undefined])
    // @ts-expect-error The registry is no longer an option.
    await useSchedule("report").run({ registry: {} })
    expect(handler).toHaveBeenCalledOnce()
  })

  it("returns a failed handler as a failed run, not as an error", async () => {
    handler.mockRejectedValueOnce(new Error("report failed"))

    const [error, run] = await useSchedule("report").run()

    expect(error).toBeUndefined()
    expect(run).toMatchObject({ scheduleId: "report", status: "failed" })
  })

  it("returns the diagnostic of a lazy Definition as an error before accessing the store", async () => {
    const getRun = vi.spyOn(getScheduleRunStore(), "getRun")
    expect(await useSchedule("invalid").run()).toMatchObject([{ cause: { code: "SCHEDULE_C0006" }, code: "SCHEDULE_DEFINITION_LOAD_FAILED" }, undefined])
    expect(getRun).not.toHaveBeenCalled()
  })

  it("returns the store failure if writing completion fails after the handler runs", async () => {
    const cause = new Error("completion write failed")
    const updateAttempt = vi.spyOn(getScheduleRunStore(), "updateAttempt").mockRejectedValueOnce(cause)
    expect(await useSchedule("report").run()).toMatchObject([{ cause, code: "SCHEDULE_RUN_STORE_FAILED" }, undefined])
    expect(handler).toHaveBeenCalledOnce()
    expect(updateAttempt).toHaveBeenCalledOnce()
  })

  it("returns an invalid scheduledAt and a failed run store as errors", async () => {
    expect(await useSchedule("report").run({ scheduledAt: "2026-01-31" })).toMatchObject([{ code: "SCHEDULE_INVALID_SCHEDULED_AT" }, undefined])

    const cause = new Error("KV unavailable")
    vi.spyOn(getScheduleRunStore(), "createRun").mockRejectedValueOnce(cause)
    expect(await useSchedule("report").run()).toMatchObject([{ cause, code: "SCHEDULE_RUN_STORE_FAILED" }, undefined])
    expect(handler).not.toHaveBeenCalled()
  })

  it("keeps defineSchedule() in the same root", () => {
    expect(defineSchedule({ cron: "0 9 * * *", run: () => {} })).toMatchObject({ cron: "0 9 * * *" })
  })
})
