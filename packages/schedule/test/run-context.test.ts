import { afterEach, describe, expect, it, vi } from "vitest"

import { defineSchedule } from "../src/definition.ts"
import { useSchedule } from "../src/index.ts"
import { executeSchedule } from "../src/runtime/execute.ts"
import { executeStaticSchedule } from "../src/runtime/static.ts"
import { resetScheduleRuntime, setScheduleRunStore } from "../src/runtime/state.ts"
import { createMemoryStartedScheduleStore, installStartedSchedules, runStartedSchedules } from "../src/runtime/started.ts"
import { createKVScheduleRunStore } from "../src/runtime/store.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { ScheduleRunContext } from "../src/types.ts"

const reminderSchema: StandardSchemaV1<{ email: string }, { email: string, lower: string }> = {
  "~standard": {
    validate: value => typeof value === "object" && value !== null && "email" in value && typeof value.email === "string"
      ? { value: { email: value.email, lower: value.email.toLowerCase() } }
      : { issues: [{ message: "email is required" }] },
    vendor: "test",
    version: 1,
  },
}

afterEach(() => {
  resetScheduleRuntime()
})

describe("the run context", () => {
  it("has id, attempt, scheduledAt, signal and payload", async () => {
    const seen: ScheduleRunContext[] = []
    let abortedDuringRun: boolean | undefined
    const definition = defineSchedule({ cron: "0 9 * * *", run: (context) => {
      seen.push(context)
      abortedDuringRun = context.signal.aborted
    } })
    const scheduledAt = new Date("2026-11-08T09:00:00Z")
    const run = await executeSchedule({ definition, scheduleId: "report", scheduledAt, source: "static", target: "report" })

    const [context] = seen
    expect(Object.keys(context!).sort()).toEqual(["attempt", "id", "payload", "scheduledAt", "signal", "waitUntil"])
    expect(context).toMatchObject({ attempt: 1, id: run.id, payload: undefined, scheduledAt })
    expect(context!.scheduledAt).toBeInstanceOf(Date)
    expect(context!.signal).toBeInstanceOf(AbortSignal)
    expect(abortedDuringRun).toBe(false)
  })

  it("keeps the signal open while Schedule reads a returned Response body", async () => {
    const definition = defineSchedule({ cron: "0 9 * * *", run: ({ signal }) => new Response(new ReadableStream({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode(signal.aborted ? "aborted" : "open"))
        controller.close()
      },
    })) })
    const run = await executeSchedule({ definition, scheduleId: "report", source: "static", target: "report" })
    expect(run.response?.body).toMatchObject({ data: btoa("open") })
  })

  it("keeps the signal open until the local waitUntil work of a host cron run ends", async () => {
    let aborted: boolean | undefined
    const definition = defineSchedule({ cron: "0 9 * * *", run: ({ signal, waitUntil }) => {
      waitUntil(new Promise<void>(resolve => setTimeout(resolve, 5)).then(() => { aborted = signal.aborted }))
    } })
    await executeStaticSchedule({ cron: definition.cron, definition, name: "report" })
    expect(aborted).toBe(false)
  })

  it("aborts the signal when the attempt ends", async () => {
    let signal: AbortSignal | undefined
    const definition = defineSchedule({ cron: "0 9 * * *", run: (context) => { signal = context.signal } })
    await executeSchedule({ definition, scheduleId: "report", source: "static", target: "report" })
    expect(signal?.aborted).toBe(true)
  })
})

describe("statuses", () => {
  it("uses the Workflow names", async () => {
    const statuses: string[] = []
    const store = createKVScheduleRunStore({ kvStore: memoryKV() })
    setScheduleRunStore(store)
    const ok = defineSchedule({ cron: "0 9 * * *", async run(context) { statuses.push((await store.getRun(context.id))!.status) } })
    const completed = await executeSchedule({ definition: ok, scheduleId: "ok", source: "static", target: "ok" })
    const failed = await executeSchedule({ captureHandlerFailure: true, definition: defineSchedule({ cron: "0 9 * * *", run: () => { throw new Error("boom") } }), scheduleId: "bad", source: "static", target: "bad" })

    expect(statuses).toEqual(["running"])
    expect(completed.status).toBe("completed")
    expect(failed.status).toBe("failed")
    expect((await store.listAttempts(completed.id)).map(attempt => attempt.status)).toEqual(["completed"])
  })

  it("reads records that an older version stored", async () => {
    const kv = memoryKV()
    const store = createKVScheduleRunStore({ kvStore: kv })
    const run = await store.createRun({ attemptCount: 0, createdAt: new Date(), id: "srun_old", scheduleId: "old", scheduledAt: new Date(), status: "queued", target: "old", updatedAt: new Date() })
    for (const [key, value] of kv.entries()) {
      if (typeof value === "object" && value !== null && "status" in value && value.status === "queued") kv.set(key, { ...value, status: "pending" })
    }
    expect((await store.getRun(run.id))?.status).toBe("queued")
    await store.updateRun(run.id, { status: "completed", updatedAt: new Date() })
    for (const [key, value] of kv.entries()) {
      if (typeof value === "object" && value !== null && "status" in value && value.status === "completed") kv.set(key, { ...value, status: "succeeded" })
    }
    expect((await store.getRun(run.id))?.status).toBe("completed")
  })
})

describe("defineSchedule({ run, schema })", () => {
  it("takes `run` and refuses `handler` with the new name", () => {
    expect(defineSchedule({ cron: "0 9 * * *", run: () => {} }).run).toBeTypeOf("function")
    // @ts-expect-error `handler` is now `run`.
    expect(() => defineSchedule({ cron: "0 9 * * *", handler: () => {} })).toThrow(/Rename `handler` to `run`/)
  })

  it("refuses a schema on a Definition with cron", () => {
    expect(() => defineSchedule({ cron: "0 9 * * *", schema: reminderSchema, run: () => {} })).toThrow(/schema/)
  })

  it("checks the payload of start() and run() and passes the schema output", async () => {
    const payloads: unknown[] = []
    const reminder = defineSchedule({ schema: reminderSchema, run: ({ payload }) => { payloads.push(payload) } })
    const store = createMemoryStartedScheduleStore()
    installStartedSchedules({ registry: { reminder: async () => ({ default: reminder }) }, store })
    const handle = useSchedule("reminder")

    const [invalid] = await handle.start({ at: "2030-01-01T09:00:00Z", payload: { name: "x" } })
    expect(invalid?.code).toBe("SCHEDULE_PAYLOAD_INVALID")
    expect(await store.list()).toEqual([])

    const [, started] = await handle.start({ at: "2026-01-01T09:00:00Z", payload: { email: "A@B.C" } })
    expect(started?.payload).toEqual({ email: "A@B.C" })
    await runStartedSchedules({ scheduledAt: new Date("2026-01-01T09:00:00Z"), waitUntil: vi.fn() })
    expect(payloads).toEqual([{ email: "A@B.C", lower: "a@b.c" }])

    expect((await handle.run({ payload: { name: "x" } }))[0]?.code).toBe("SCHEDULE_PAYLOAD_INVALID")
    const [error, run] = await handle.run({ payload: { email: "Q@R.S" } })
    expect(error).toBeUndefined()
    expect(run?.status).toBe("completed")
    expect(payloads.at(-1)).toEqual({ email: "Q@R.S", lower: "q@r.s" })
  })

  it("stores the JSON input of start() and passes the schema output on each wake", async () => {
    const isoDate: StandardSchemaV1<string, Date> = {
      "~standard": {
        validate: value => typeof value === "string" && !Number.isNaN(Date.parse(value)) ? { value: new Date(value) } : { issues: [{ message: "an ISO date is required" }] },
        vendor: "test",
        version: 1,
      },
    }
    const payloads: unknown[] = []
    const store = createMemoryStartedScheduleStore()
    installStartedSchedules({ registry: { due: async () => ({ default: defineSchedule({ schema: isoDate, run: ({ payload }) => { payloads.push(payload) } }) }) }, store })

    const [error, started] = await useSchedule("due").start({ at: "2026-01-01T09:00:00Z", payload: "2026-02-01T00:00:00.000Z" })
    expect(error).toBeUndefined()
    expect(started?.payload).toBe("2026-02-01T00:00:00.000Z")
    await runStartedSchedules({ scheduledAt: new Date("2026-01-01T09:00:00Z"), waitUntil: vi.fn() })
    expect(payloads).toEqual([new Date("2026-02-01T00:00:00.000Z")])
  })

  it("checks an omitted payload and stores no timer when the schema refuses it", async () => {
    const reminder = defineSchedule({ schema: reminderSchema, run: () => {} })
    const store = createMemoryStartedScheduleStore()
    installStartedSchedules({ registry: { reminder: async () => ({ default: reminder }) }, store })

    expect((await useSchedule("reminder").start({ at: "2030-01-01T09:00:00Z" }))[0]?.code).toBe("SCHEDULE_PAYLOAD_INVALID")
    expect(await store.list()).toEqual([])
  })

  it("returns a throwing schema and a failed Definition import as errors", async () => {
    const cause = new Error("refinement failed")
    const throwing: StandardSchemaV1<unknown, unknown> = { "~standard": { validate: async () => { throw cause }, vendor: "test", version: 1 } }
    const importError = new Error("module failed")
    installStartedSchedules({
      registry: {
        broken: async () => { throw importError },
        strict: async () => ({ default: defineSchedule({ schema: throwing, run: () => {} }) }),
      },
      store: createMemoryStartedScheduleStore(),
    })

    for (const result of [await useSchedule("strict").start({ at: "2030-01-01T09:00:00Z", payload: 1 }), await useSchedule("strict").run({ payload: 1 })]) {
      expect(result).toMatchObject([{ cause, code: "SCHEDULE_PAYLOAD_INVALID" }, undefined])
    }
    for (const result of [await useSchedule("broken").start({ at: "2030-01-01T09:00:00Z" }), await useSchedule("broken").run()]) {
      expect(result).toMatchObject([{ cause: importError, code: "SCHEDULE_DEFINITION_LOAD_FAILED" }, undefined])
    }
  })
})

function memoryKV() {
  const values = new Map<string, unknown>()
  return {
    entries: () => [...values.entries()],
    async delete(key: string) { return values.delete(key) },
    async get(key: string) { return values.has(key) ? structuredClone(values.get(key)) : null },
    async has(key: string) { return values.has(key) },
    async keys(prefix = "") { return [...values.keys()].filter(key => key.startsWith(prefix)) },
    async set(key: string, value: unknown) { values.set(key, structuredClone(value)) },
  }
}
