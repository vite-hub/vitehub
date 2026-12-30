import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { afterEach, describe, expect, it, vi } from "vitest"

import * as driverCapabilities from "../src/capabilities.ts"
import { defineSchedule } from "../src/definition.ts"
import * as root from "../src/index.ts"
import { useSchedule } from "../src/index.ts"
import { resetScheduleRuntime } from "../src/runtime/state.ts"
import { installInlineStartedSchedules } from "./started-runtime.ts"

const handler = vi.fn()

afterEach(() => {
  handler.mockReset()
  resetScheduleRuntime()
  vi.unstubAllEnvs()
})

function installReminder() {
  const reminder = defineSchedule({ run: handler })
  installInlineStartedSchedules({ reminder: async () => ({ default: reminder }) })
}

describe("useSchedule()", () => {
  it("is the only way in from the root", () => {
    for (const name of ["runSchedule", "startSchedule", "getSchedule", "listSchedules", "cancelSchedule"]) expect(root).not.toHaveProperty(name)
    expect(Object.keys(useSchedule("report")).sort()).toEqual(["cancel", "capabilities", "get", "list", "name", "nextOccurrences", "run", "start"])
  })

  it("runs a Definition without cron by hand", async () => {
    installReminder()
    const [error, run] = await useSchedule("reminder").run({ scheduledAt: "2026-11-08T09:00:00Z" })
    expect(error).toBeUndefined()
    expect(run).toMatchObject({ scheduleId: "reminder", status: "completed", target: "reminder" })
    expect(handler).toHaveBeenCalledOnce()
  })

  it("starts, reads, pages and cancels the Schedules of one Definition", async () => {
    installReminder()
    const reminder = useSchedule("reminder")
    const started = []
    for (const minute of [1, 2, 3]) {
      const [error, schedule] = await reminder.start({ at: `2030-01-01T09:0${minute}:00Z`, payload: { minute } })
      expect(error).toBeUndefined()
      started.push(schedule!)
    }

    expect(await reminder.get(started[0]!.id)).toEqual([undefined, started[0]])
    const [, first] = await reminder.list({ limit: 2 })
    expect(first?.items).toHaveLength(2)
    expect(first?.cursor).toEqual(expect.any(String))
    const [, second] = await reminder.list({ cursor: first!.cursor!, limit: 2 })
    expect(second?.cursor).toBeNull()
    expect([...first!.items, ...second!.items].map(schedule => schedule.id).sort()).toEqual(started.map(schedule => schedule.id).sort())
    expect((await reminder.list({ limit: 0 }))[0]?.code).toBe("SCHEDULE_INVALID_OPTIONS")
    expect((await reminder.list({ cursor: "nope" }))[0]?.code).toBe("SCHEDULE_INVALID_OPTIONS")

    expect(await reminder.cancel(started[1]!.id)).toEqual([undefined, started[1]])
    expect((await reminder.get(started[1]!.id))[0]?.code).toBe("SCHEDULE_NOT_FOUND")
    expect((await useSchedule("report").get(started[0]!.id))[0]?.code).toBe("SCHEDULE_NOT_FOUND")
    expect((await useSchedule("report").cancel(started[0]!.id))[0]?.code).toBe("SCHEDULE_NOT_FOUND")
    expect((await useSchedule("report").list())[1]).toEqual({ cursor: null, items: [] })
  })

  it("reads only the requested page plus one lookahead when paging started Schedules", async () => {
    installReminder()
    const reminder = useSchedule("reminder")
    for (let index = 0; index < 10; index++) {
      const [error] = await reminder.start({ at: "2030-01-01T09:00:00Z", payload: { index } })
      expect(error).toBeUndefined()
    }
    let schedGets = 0
    const origMapGet = Map.prototype.get
    vi.spyOn(Map.prototype, "get").mockImplementation(function (this: Map<unknown, unknown>, key: unknown) {
      if (typeof key === "string" && key.includes("sched_")) schedGets++
      return origMapGet.call(this, key)
    })
    const [firstError, first] = await reminder.list({ limit: 2 })
    expect(firstError).toBeUndefined()
    expect(first?.items).toHaveLength(2)
    expect(schedGets).toBe(3)

    schedGets = 0
    const [invalidError] = await reminder.list({ limit: 0 })
    expect(invalidError?.code).toBe("SCHEDULE_INVALID_OPTIONS")
    expect(schedGets).toBe(0)
    vi.restoreAllMocks()
  })

  it.each([["deno", "Deno.cron"], ["aws-lambda", "AWS Lambda"]])("reports capabilities and refuses start on %s", async (host, reason) => {
    installReminder()
    expect(inspectCapabilities(useSchedule("reminder").capabilities)?.driver).toBe("process")
    vi.stubEnv("VITEHUB_HOST", host)
    const reminder = useSchedule("reminder")
    expect(reminder.capabilities).toMatchObject({ start: false })
    const [error] = await reminder.start({ at: new Date() })
    expect(error).toMatchObject({ code: "SCHEDULE_OPERATION_UNSUPPORTED", data: { driver: host, operation: "start" } })
    expect(error?.why).toContain(reason)
    for (const call of [reminder.get("x"), reminder.list(), reminder.cancel("x")]) expect((await call)[0]?.code).toBe("SCHEDULE_OPERATION_UNSUPPORTED")
  })

  it("gives a reason for every false flag of every driver", () => {
    const reports = Object.values(driverCapabilities).map(capabilities => inspectCapabilities(capabilities)!)
    expect(reports.map(report => report.driver).sort()).toEqual(["cloudflare", "deno", "netlify", "process", "vercel"])
    for (const report of reports) {
      for (const [key, value] of Object.entries(report.flags)) if (value === false) expect(report.reasons[key], `${report.driver}.${key}`).toBeTruthy()
    }
  })
})
