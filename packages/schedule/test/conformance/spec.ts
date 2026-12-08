import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"
import { inspectCapabilities } from "../../../runtime/src/capabilities.ts"
import { defineSchedule } from "../../src/definition.ts"
import { getScheduleRunStore } from "../../src/runtime/state.ts"
import { useSchedule } from "../../src/schedule.ts"

import { resetTimerWorkflow } from "./workflow-fakes.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { ScheduleDefinition, ScheduleRunContext, ScheduleRunRecord, StartedSchedule } from "../../src/types.ts"
import type { ScheduleConformanceHost } from "./host.ts"

const contextFields = ["attempt", "id", "payload", "scheduledAt", "signal", "waitUntil"]
const minuteMs = 60_000
const firstSlot = Date.parse("2030-01-01T09:00:00.000Z")

interface Call {
  context: ScheduleRunContext
  name: string
}

const calls: Call[] = []

const emailSchema: StandardSchemaV1<unknown, { email: string }> = {
  "~standard": {
    validate: (value) => {
      const email = typeof value === "object" && value !== null ? Reflect.get(value, "email") : undefined
      return typeof email === "string" ? { value: { email } } : { issues: [{ message: "Expected a string", path: ["email"] }] }
    },
    vendor: "conformance",
    version: 1,
  },
}

function record(name: string) {
  return (context: ScheduleRunContext) => {
    calls.push({ context, name })
  }
}

const attemptErrors: Record<string, unknown> = {}

function definitions(): Record<string, ScheduleDefinition> {
  return {
    broken: defineSchedule({ cron: "*/5 * * * *", run: () => {
      throw new Error("boom")
    } }),
    flags: defineSchedule({ run: () => undefined }),
    flaky: defineSchedule({
      cron: "*/5 * * * *",
      retries: { backoff: "constant", delay: "1s", limit: 2 },
      run: (context) => {
        calls.push({ context, name: "flaky" })
        if (context.attempt < 3) throw new Error(`attempt ${context.attempt}`)
      },
    }),
    hopeless: defineSchedule({
      cron: "*/5 * * * *",
      retries: { backoff: "constant", delay: "1s", limit: 1 },
      run: (context) => {
        calls.push({ context, name: "hopeless" })
        throw new Error("never")
      },
    }),
    slow: defineSchedule({
      cron: "*/5 * * * *",
      timeout: "2s",
      run: (context) => {
        calls.push({ context, name: "slow" })
        return new Promise((_, reject) => {
          context.signal.addEventListener("abort", () => {
            attemptErrors.slow = context.signal.reason
            reject(context.signal.reason)
          })
        })
      },
    }),
    private: defineSchedule({ cron: "*/5 * * * *", manual: false, run: record("private") }),
    reminder: defineSchedule({ run: record("reminder"), schema: emailSchema }),
    ticker: defineSchedule({ cron: "*/5 * * * *", run: record("ticker") }),
  }
}

function callsOf(name: string): Call[] {
  return calls.filter(call => call.name === name)
}

export function defineScheduleConformanceSuite(host: ScheduleConformanceHost): void {
  let slot = firstSlot

  function nextSlot(): Date {
    const at = new Date(slot)
    slot += 5 * minuteMs
    return at
  }

  async function settle(): Promise<void> {
    let done = false
    const idle = host.idle().then(() => {
      done = true
    })
    for (let round = 0; round < 300 && !done; round++) await vi.advanceTimersByTimeAsync(100)
    await idle
  }

  async function wake(at: Date): Promise<void> {
    vi.setSystemTime(at)
    host.fire(at)
    await settle()
  }

  async function advanceTo(at: Date): Promise<void> {
    await vi.advanceTimersByTimeAsync(Math.max(0, at.getTime() - Date.now()))
    await settle()
  }

  async function runsOf(scheduleId: string): Promise<ScheduleRunRecord[]> {
    return await getScheduleRunStore().listRuns({ scheduleId })
  }

  describe(`schedule conformance: ${host.name}`, () => {
    beforeAll(async () => {
      vi.useFakeTimers({ now: firstSlot - 2.5 * minuteMs })
      await host.setup(definitions())
    })
    afterAll(async () => {
      await host.teardown()
      resetTimerWorkflow()
      vi.useRealTimers()
    })

    defineCapabilityConformance({
      capabilities: host.capabilities,
      operations: {
        list: async () => await useSchedule("flags").list(),
        start: async () => await useSchedule("flags").start({ at: new Date(Date.now() + 3_600_000) }),
      },
      facts: ["catchUp", "details", "history"],
      primitive: "SCHEDULE",
    })

    describe("handle", () => {
      it("reports the capabilities and the driver of the host", () => {
        const schedule = useSchedule("ticker")
        expect(schedule.name).toBe("ticker")
        expect(schedule.capabilities).toEqual(host.capabilities)
        expect(inspectCapabilities(schedule.capabilities)?.driver).toBe(host.name)
      })
    })

    describe("cron", () => {
      it("runs a Definition when the host wakes on its cron, with the same context on every host", async () => {
        const at = nextSlot()
        await wake(at)
        const [call] = callsOf("ticker").filter(found => found.context.scheduledAt.getTime() === at.getTime())
        expect(call).toBeDefined()
        const { context } = call!
        expect(Object.keys(context).sort()).toEqual(contextFields)
        expect(context).toMatchObject({ attempt: 1, payload: undefined })
        expect(context.id).toEqual(expect.any(String))
        expect(context.scheduledAt).toEqual(at)
        expect(context.signal).toBeInstanceOf(AbortSignal)
      })

      it("aborts the signal when the attempt ends", async () => {
        const at = nextSlot()
        await wake(at)
        const call = callsOf("ticker").find(found => found.context.scheduledAt.getTime() === at.getTime())
        expect(call?.context.signal.aborted).toBe(true)
      })

      it("does not run a Definition outside its cron", async () => {
        const at = nextSlot()
        const before = callsOf("ticker").length
        await wake(new Date(at.getTime() + minuteMs))
        expect(callsOf("ticker")).toHaveLength(before)
      })

      it("gives the same run id to the same tick", async () => {
        const at = nextSlot()
        await wake(at)
        await wake(at)
        const ids = callsOf("ticker").filter(call => call.context.scheduledAt.getTime() === at.getTime()).map(call => call.context.id)
        expect(ids.length).toBeGreaterThan(0)
        expect(new Set(ids).size).toBe(1)
      })

      it("keeps the cron run of a Definition with manual: false", async () => {
        const at = nextSlot()
        await wake(at)
        expect(callsOf("private").some(call => call.context.scheduledAt.getTime() === at.getTime())).toBe(true)
      })

      it.runIf(host.capabilities.history)("records the run with the statuses of Workflow, as Dates", async () => {
        const at = nextSlot()
        await wake(at)
        const call = callsOf("ticker").find(found => found.context.scheduledAt.getTime() === at.getTime())
        const run = (await runsOf("ticker")).find(found => found.id === call?.context.id)
        expect(run).toMatchObject({ attemptCount: 1, scheduleId: "ticker", status: "completed", target: "ticker" })
        expect(run?.scheduledAt).toEqual(at)
        expect(run?.completedAt).toBeInstanceOf(Date)
        expect(run?.createdAt).toBeInstanceOf(Date)
      })

      it.runIf(host.capabilities.history)("records a failed handler as a failed run", async () => {
        const at = nextSlot()
        await wake(at)
        const run = (await runsOf("broken")).find(found => found.scheduledAt.getTime() === at.getTime())
        expect(run).toMatchObject({ attemptCount: 1, error: { message: "boom" }, status: "failed" })
      })

      it.runIf(!host.capabilities.history)("keeps no run record of a cron run", async () => {
        await wake(nextSlot())
        expect(await runsOf("ticker")).toEqual([])
      })
    })

    describe("retries", () => {
      it("runs a failed attempt again after the delay, with a higher attempt number and the same id", async () => {
        const at = nextSlot()
        await wake(at)
        const found = callsOf("flaky").filter(call => call.context.scheduledAt.getTime() === at.getTime())
        expect(found.map(call => call.context.attempt)).toEqual([1, 2, 3])
        expect(new Set(found.map(call => call.context.id)).size).toBe(1)
        expect(found.slice(0, 2).every(call => call.context.signal.aborted)).toBe(true)
      })

      it.runIf(host.capabilities.history)("records each attempt and the final status", async () => {
        const at = nextSlot()
        await wake(at)
        const run = (await runsOf("flaky")).find(found => found.scheduledAt.getTime() === at.getTime())
        expect(run).toMatchObject({ attemptCount: 3, status: "completed" })
        const attempts = await getScheduleRunStore().listAttempts(run!.id)
        expect(attempts.map(attempt => attempt.status).sort()).toEqual(["completed", "failed", "failed"])
      })

      it("stops after the limit and fails the run with the last error", async () => {
        const at = nextSlot()
        await wake(at)
        const found = callsOf("hopeless").filter(call => call.context.scheduledAt.getTime() === at.getTime())
        expect(found.map(call => call.context.attempt)).toEqual([1, 2])
        if (!host.capabilities.history) return
        const run = (await runsOf("hopeless")).find(item => item.scheduledAt.getTime() === at.getTime())
        expect(run).toMatchObject({ attemptCount: 2, error: { message: "never" }, status: "failed" })
      })

      it("does not retry a Definition without retries", async () => {
        const at = nextSlot()
        await wake(at)
        expect(callsOf("broken").filter(call => call.context.scheduledAt.getTime() === at.getTime())).toHaveLength(0)
        if (host.capabilities.history) expect((await runsOf("broken")).find(run => run.scheduledAt.getTime() === at.getTime())).toMatchObject({ attemptCount: 1, status: "failed" })
      })
    })

    describe("timeout", () => {
      it("aborts the signal when the timeout passes and fails the attempt", async () => {
        const at = nextSlot()
        await wake(at)
        const call = callsOf("slow").find(found => found.context.scheduledAt.getTime() === at.getTime())
        expect(call?.context.signal.aborted).toBe(true)
        expect(attemptErrors.slow).toMatchObject({ name: "ScheduleTimeoutError" })
        if (!host.capabilities.history) return
        const run = (await runsOf("slow")).find(found => found.scheduledAt.getTime() === at.getTime())
        expect(run).toMatchObject({ error: { name: "ScheduleTimeoutError" }, status: "failed" })
      })
    })

    describe("run", () => {
      it("runs the Definition now and returns the record", async () => {
        const scheduledAt = new Date("2030-02-01T10:00:00.000Z")
        const [error, run] = await useSchedule("ticker").run({ scheduledAt })
        expect(error).toBeUndefined()
        expect(run).toMatchObject({ scheduleId: "ticker", status: "completed", target: "ticker" })
        expect(run?.scheduledAt).toEqual(scheduledAt)
        const call = callsOf("ticker").find(found => found.context.id === run?.id)
        expect(Object.keys(call?.context ?? {}).sort()).toEqual(contextFields)
        expect(call?.context).toMatchObject({ attempt: 1, scheduledAt })
      })

      it("returns a failed handler as a record, not as an error", async () => {
        const [error, run] = await useSchedule("broken").run()
        expect(error).toBeUndefined()
        expect(run).toMatchObject({ error: { message: "boom" }, status: "failed" })
      })

      it("returns SCHEDULE_MANUAL_RUN_DISABLED and SCHEDULE_DEFINITION_NOT_FOUND", async () => {
        expect((await useSchedule("private").run())[0]).toMatchObject({ code: "SCHEDULE_MANUAL_RUN_DISABLED" })
        expect((await useSchedule("missing").run())[0]).toMatchObject({ code: "SCHEDULE_DEFINITION_NOT_FOUND" })
      })
    })

    describe.runIf(host.capabilities.start)("start", () => {
      it("starts, reads and cancels the Schedules of one Definition", async () => {
        const reminder = useSchedule("reminder")
        const at = new Date(slot + 60 * minuteMs)
        const started: StartedSchedule[] = []
        for (const index of [1, 2, 3]) {
          const [error, schedule] = await reminder.start({ at: new Date(at.getTime() + index * minuteMs), payload: { email: `a${index}@example.com` } })
          expect(error).toBeUndefined()
          started.push(schedule!)
        }
        const shape = (schedule: StartedSchedule) => host.capabilities.details ? schedule : { createdAt: schedule.createdAt, id: schedule.id, name: schedule.name }
        expect(await reminder.get(started[0]!.id)).toEqual([undefined, shape(started[0]!)])
        expect(await reminder.cancel(started[1]!.id)).toEqual([undefined, shape(started[1]!)])
        expect((await reminder.get(started[1]!.id))[0]).toMatchObject({ code: "SCHEDULE_NOT_FOUND" })
        expect((await useSchedule("ticker").get(started[0]!.id))[0]).toMatchObject({ code: "SCHEDULE_NOT_FOUND" })
        for (const schedule of [started[0]!, started[2]!]) await reminder.cancel(schedule.id)
      })

      it.runIf(host.capabilities.list)("pages the started Schedules of one Definition", async () => {
        const reminder = useSchedule("reminder")
        const at = new Date(slot + 60 * minuteMs)
        const started: StartedSchedule[] = []
        for (const index of [1, 2, 3]) started.push((await reminder.start({ at: new Date(at.getTime() + index * minuteMs), payload: { email: `p${index}@example.com` } }))[1]!)
        const [, first] = await reminder.list({ limit: 2 })
        expect(first?.items).toHaveLength(2)
        const [, second] = await reminder.list({ cursor: first!.cursor!, limit: 2 })
        expect(second?.cursor).toBeNull()
        expect([...first!.items, ...second!.items].map(schedule => schedule.id).sort()).toEqual(started.map(schedule => schedule.id).sort())
        for (const schedule of started) await reminder.cancel(schedule.id)
      })

      it(`returns ${host.capabilities.details ? "the full record" : "only id, name and createdAt"} from get(), as capabilities.details says`, async () => {
        const reminder = useSchedule("reminder")
        const [, schedule] = await reminder.start({ at: new Date(slot + 120 * minuteMs), payload: { email: "d@example.com" } })
        const [error, found] = await reminder.get(schedule!.id)
        expect(error).toBeUndefined()
        expect(found).toEqual(host.capabilities.details ? schedule : { createdAt: schedule!.createdAt, id: schedule!.id, name: "reminder" })
        expect(Object.hasOwn(found!, "at")).toBe(host.capabilities.details)
        await reminder.cancel(schedule!.id)
      })

      it("returns SCHEDULE_PAYLOAD_INVALID and starts nothing when the schema rejects the payload", async () => {
        const [error, schedule] = await useSchedule("reminder").start({ at: new Date(Date.now() + 3_600_000), payload: { email: 1 } })
        expect(schedule).toBeUndefined()
        expect(error).toMatchObject({ code: "SCHEDULE_PAYLOAD_INVALID" })
      })

      it("runs a one-time Schedule once at its time, with the context and the schema output", async () => {
        const at = nextSlot()
        const runAt = new Date(at.getTime() + minuteMs)
        vi.setSystemTime(at)
        const [error, schedule] = await useSchedule("reminder").start({ at: runAt, payload: { email: "ada@example.com", extra: true } })
        expect(error).toBeUndefined()
        await advanceTo(new Date(runAt.getTime() + minuteMs))
        const found = callsOf("reminder").filter(call => call.context.scheduledAt.getTime() === runAt.getTime())
        expect(found).toHaveLength(1)
        const { context } = found[0]!
        expect(Object.keys(context).sort()).toEqual(contextFields)
        expect(context).toMatchObject({ attempt: 1, payload: { email: "ada@example.com" } })
        expect(context.signal).toBeInstanceOf(AbortSignal)
        expect((await useSchedule("reminder").get(schedule!.id))[0]).toMatchObject({ code: "SCHEDULE_NOT_FOUND" })
        const run = (await runsOf(schedule!.id))[0]
        expect(run).toMatchObject({ attemptCount: 1, scheduleId: schedule!.id, status: "completed", target: "reminder" })
        expect(run?.id).toBe(context.id)
      })

      it("does not run a cancelled Schedule", async () => {
        const at = nextSlot()
        const runAt = new Date(at.getTime() + minuteMs)
        vi.setSystemTime(at)
        const before = callsOf("reminder").length
        const [, schedule] = await useSchedule("reminder").start({ at: runAt, payload: { email: "grace@example.com" } })
        expect((await useSchedule("reminder").cancel(schedule!.id))[0]).toBeUndefined()
        await advanceTo(new Date(runAt.getTime() + minuteMs))
        expect(callsOf("reminder")).toHaveLength(before)
      })
    })

    describe.runIf(!host.capabilities.start)("start is unsupported", () => {
      it("returns SCHEDULE_OPERATION_UNSUPPORTED from start, get, list and cancel", async () => {
        const reminder = useSchedule("reminder")
        const results = [
          await reminder.start({ at: new Date(Date.now() + 3_600_000) }),
          await reminder.get("x"),
          await reminder.list(),
          await reminder.cancel("x"),
        ]
        for (const [error] of results) expect(error).toMatchObject({ code: "SCHEDULE_OPERATION_UNSUPPORTED" })
      })
    })
  })
}
