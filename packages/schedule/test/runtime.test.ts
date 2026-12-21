import { runInNewContext } from "node:vm"

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { deserializeResponse, serializeResponse } from "@vite-hub/runtime/internal/response"
import { defineSchedule, type ScheduleDefinition, type ScheduleKVStorage, type ScheduleRunAttemptRecord, type ScheduleRunRecord } from "../src/index.ts"
import { createKVScheduleRunStore, createMemoryScheduleRunStore, createScheduleRun, executeStaticSchedule } from "../src/runtime.ts"
import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"
import { registerRunScope } from "@vite-hub/runtime/internal/run-scope"
import { runScheduleFrom } from "../src/runtime/execute.ts"
import { executeStaticSchedule as executeStaticScheduleHandler } from "../src/runtime/static.ts"
import { installProcessScheduleRuntime } from "../src/runtime/process.ts"
import { getScheduleRunStore, loadScheduleDefinition, resetScheduleRuntime, setScheduleRunStore, setScheduleRuntimeRegistry } from "../src/runtime/state.ts"
import { deferred } from "./support/setup.ts"

const DEFAULT_TIME = "2026-05-23T09:00:00.000Z"
const at = (iso = DEFAULT_TIME) => new Date(iso)

function createTestKVStore(): ScheduleKVStorage {
  const data = new Map<string, unknown>()
  return {
    async delete(key) { data.delete(key) },
    async get(key) { return (data.get(key) ?? null) as never },
    async has(key) { return data.has(key) },
    async keys(base = "") { return [...data.keys()].filter(key => key.startsWith(base)).sort() },
    async set(key, value) { data.set(key, value) },
  }
}

function createKVStore(prefix?: string) {
  const kvStore = createTestKVStore()
  return { kvStore, store: createKVScheduleRunStore({ kvStore, ...(prefix ? { prefix } : {}) }) }
}

const createStore = (kind: "memory" | "kv") => kind === "memory" ? createMemoryScheduleRunStore() : createKVStore().store

function runStatic(overrides: { cron?: string, name?: string, run?: () => unknown, scheduledAt?: Date } = {}) {
  const cron = overrides.cron ?? "0 9 * * *"
  return executeStaticSchedule({
    cron,
    definition: { cron, run: overrides.run ?? (async () => {}) },
    name: overrides.name ?? "report",
    scheduledAt: overrides.scheduledAt ?? at(),
  })
}

function makeRun(overrides: Partial<ScheduleRunRecord> & { id: string }): ScheduleRunRecord {
  const scheduledAt = overrides.scheduledAt ?? at()
  return {
    attemptCount: 0,
    createdAt: scheduledAt,
    scheduleId: "actual",
    status: "queued",
    target: "report",
    updatedAt: scheduledAt,
    ...overrides,
    scheduledAt,
  }
}

function makeAttempt(overrides: Partial<ScheduleRunAttemptRecord> & { id: string }): ScheduleRunAttemptRecord {
  const createdAt = overrides.createdAt ?? at()
  return {
    runId: "run/1",
    startedAt: createdAt,
    status: "running",
    updatedAt: createdAt,
    ...overrides,
    createdAt,
  }
}

it("reports an unsupported dynamic cron when the Process Runtime loads the Definition", async () => {
  const cron = ["59", "23", "L", "*", "*"].join(" ")
  await expect(installProcessScheduleRuntime({
    registry: { closeMonth: async () => defineSchedule({ cron, run: vi.fn() }) },
    scheduleRunStore: createMemoryScheduleRunStore(),
  })).rejects.toMatchObject({ code: "SCHEDULE_CRON_UNSUPPORTED", cause: expect.any(Error) })
})

function createColonKVStore(): ScheduleKVStorage {
  const store = createTestKVStore()
  const normalize = (key: string) => key.replaceAll("/", ":")
  return {
    delete: key => store.delete(normalize(key)),
    get: key => store.get(normalize(key)),
    has: key => store.has(normalize(key)),
    keys: base => store.keys(base === undefined ? undefined : normalize(base)),
    set: (key, value) => store.set(normalize(key), value),
  }
}

function createDelayedHasKVStore(): ScheduleKVStorage & { releaseHas: () => void } {
  const store = createTestKVStore()
  let held = false
  const gate = deferred()
  return {
    ...store,
    async has(key) {
      if (!held) {
        held = true
        await gate.promise
      }
      return await store.has(key)
    },
    releaseHas: gate.resolve,
  }
}

function createDelayedGetKVStore(): ScheduleKVStorage & { holdGets: () => void, releaseGet: () => void } {
  const store = createTestKVStore()
  let held = false
  let reads = 0
  const gate = deferred()
  return {
    ...store,
    async get(key) {
      if (held && (key.includes("/schedule-runs/") || key.includes("/schedule-run-attempts/"))) {
        if (++reads <= 2) await gate.promise
      }
      return await store.get(key)
    },
    holdGets() { held = true },
    releaseGet: gate.resolve,
  }
}

async function flushAsyncWork(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
  resetScheduleRuntime()
})

describe("Schedule registry loading", () => {
  it("preserves newer in-flight registry loads when stale loads finish", async () => {
    const oldGate = deferred()
    const newGate = deferred()
    let newLoadCount = 0

    setScheduleRuntimeRegistry({
      report: async () => {
        await oldGate.promise
        return { cron: "0 9 * * *", run: async () => {} }
      },
    })
    const oldLoad = loadScheduleDefinition("report")
    await Promise.resolve()

    setScheduleRuntimeRegistry({
      report: async () => {
        newLoadCount++
        await newGate.promise
        return { cron: "0 10 * * *", run: async () => {} }
      },
    })
    const newLoad = loadScheduleDefinition("report")
    await Promise.resolve()
    oldGate.resolve()
    await expect(oldLoad).resolves.toBeUndefined()

    const sharedLoad = loadScheduleDefinition("report")
    await Promise.resolve()
    newGate.resolve()
    await Promise.all([newLoad, sharedLoad])

    expect(newLoadCount).toBe(1)
  })

  it("does not return stale in-flight registry loads to waiters after registry replacement", async () => {
    const oldGate = deferred()

    setScheduleRuntimeRegistry({
      report: async () => {
        await oldGate.promise
        return { cron: "0 9 * * *", run: async () => {} }
      },
    })
    void loadScheduleDefinition("report")
    await Promise.resolve()
    const staleWaiter = loadScheduleDefinition("report")

    setScheduleRuntimeRegistry({
      report: async () => ({ cron: "0 10 * * *", run: async () => {} }),
    })
    oldGate.resolve()

    await expect(staleWaiter).resolves.toBeUndefined()
    await expect(loadScheduleDefinition("report")).resolves.toMatchObject({ cron: "0 10 * * *" })
  })

  it("ignores inherited registry entries", async () => {
    const inheritedRegistry = {}
    Object.defineProperty(inheritedRegistry, "__proto__", {
      value: async () => ({ cron: "0 9 * * *", run: async () => {} }),
    })
    const registry = Object.create(inheritedRegistry) as Record<string, () => unknown>
    registry.report = async () => ({ cron: "0 9 * * *", run: async () => {} })
    setScheduleRuntimeRegistry(registry as Parameters<typeof setScheduleRuntimeRegistry>[0])

    await expect(loadScheduleDefinition("__proto__")).resolves.toBeUndefined()
    await expect(loadScheduleDefinition("report")).resolves.toMatchObject({ cron: "0 9 * * *" })
  })

  it("returns early for recursive loads of the same definition", async () => {
    setScheduleRuntimeRegistry({
      report: async () => {
        expect(await loadScheduleDefinition("report")).toBeUndefined()
        return { cron: "0 9 * * *", run: async () => {} }
      },
    })

    await expect(loadScheduleDefinition("report")).resolves.toMatchObject({ cron: "0 9 * * *" })
  })
})

describe("Schedule Run bookkeeping", () => {
  it("uses direct schedule run ids when source is omitted", async () => {
    await expect(createScheduleRun({
      scheduleId: "daily-report",
      scheduledAt: at(),
      target: "daily-report",
    })).resolves.toMatchObject({
      id: `srun_direct_daily-report_${DEFAULT_TIME}`,
    })
  })

  it("runs the handler inside the run scopes, such as the Workspace scope that drops a failed run's writes", async () => {
    const events: string[] = []
    registerRunScope(async (run) => {
      events.push("enter")
      try {
        await run()
      }
      finally {
        events.push("leave")
      }
    })
    await runStatic({ name: "mirror", run: () => { events.push("handler") } })
    await executeStaticScheduleHandler({
      cron: "0 9 * * *",
      definition: { cron: "0 9 * * *", run: () => { events.push("static handler") } },
      name: "mirror",
      scheduledAt: at(),
    })
    expect(events).toEqual(["enter", "handler", "leave", "enter", "static handler", "leave"])
  })

  it("accepts scheduledAt Date values from another JavaScript realm", async () => {
    const scheduledAt = runInNewContext(`new Date(${JSON.stringify(DEFAULT_TIME)})`) as Date
    const run = await runStatic({ name: "cross-realm-date", scheduledAt })
    expect(run.scheduledAt).toBeInstanceOf(Date)
    expect(run.scheduledAt.toISOString()).toBe(DEFAULT_TIME)
  })

  it("accepts genuine Dates without consulting a caller-defined tag", async () => {
    const scheduledAt = at()
    const readTag = vi.fn(() => { throw new TypeError("hostile date tag") })
    Object.defineProperty(scheduledAt, Symbol.toStringTag, { get: readTag })
    const run = await runStatic({ scheduledAt })
    expect(run.scheduledAt.toISOString()).toBe(DEFAULT_TIME)
    expect(readTag).not.toHaveBeenCalled()
  })

  it("rejects invalid Date values from another JavaScript realm", async () => {
    const scheduledAt = runInNewContext("new Date('invalid')") as Date
    await expect(runStatic({ name: "cross-realm-invalid-date", scheduledAt })).rejects.toMatchObject({ code: "SCHEDULE_INVALID_SCHEDULED_AT" })
  })

  it("rejects tagged, prototype-only, proxied, and invalid Dates before executing handlers", async () => {
    const handler = vi.fn(async () => {})
    const hostile = vi.fn(() => { throw new Error("must not be called") })
    const fake = { [Symbol.toStringTag]: "Date", getTime: hostile }
    const prototypeOnly = Object.create(Date.prototype) as Date
    const proxy = new Proxy(at(), {})
    const revoked = Proxy.revocable(at(), {})
    revoked.revoke()
    const invalid = new Date("bad")
    Object.defineProperty(invalid, Symbol.toStringTag, { value: "Custom" })
    for (const scheduledAt of [fake, prototypeOnly, proxy, revoked.proxy, invalid]) {
      await expect(runStatic({ name: "invalid-date-slot", run: handler, scheduledAt: scheduledAt as Date }))
        .rejects.toMatchObject({ code: "SCHEDULE_INVALID_SCHEDULED_AT" })
    }
    expect(handler).not.toHaveBeenCalled()
    expect(hostile).not.toHaveBeenCalled()
  })

  it("dedupes repeated due events and does not retry or overlap by default", async () => {
    let calls = 0
    const run = async () => { calls += 1 }
    const first = await runStatic({ run })
    const second = await runStatic({ run })

    expect(second).toEqual(first)
    expect(calls).toBe(1)
    expect(await getScheduleRunStore().listAttempts(first.id)).toHaveLength(1)
  })

  it("keeps run ids distinct for schedule ids with the same sanitized form", async () => {
    const first = await runStatic({ name: "daily/report" })
    const second = await runStatic({ name: "daily-report" })

    expect(first.id).toBe(`srun_static_daily%2Freport_${DEFAULT_TIME}`)
    expect(second.id).toBe(`srun_static_daily-report_${DEFAULT_TIME}`)
  })

  it("reloads an existing run when duplicate creation wins the race", async () => {
    const store = createMemoryScheduleRunStore()
    let calls = 0
    setScheduleRunStore({
      ...store,
      async createRun(run) {
        const created = await store.createRun(run)
        throw new Error(`Schedule Run already exists: ${created.id}`)
      },
    })
    const run = await runStatic({ name: "schedule-1", run: async () => { calls += 1 } })

    expect(run).toMatchObject({
      id: `srun_static_schedule-1_${DEFAULT_TIME}`,
      status: "queued",
    })
    expect(calls).toBe(0)
  })

  it("sends schedule.failed once the run is stored as failed", async () => {
    const events: unknown[] = []
    const stop = onRunFailed(async (event) => {
      const [run] = await getScheduleRunStore().listRuns()
      events.push({ event, stored: run?.status })
    })
    try {
      await expect(runStatic({ name: "nightly-sync", run: async () => { throw new Error("SMTP timeout") } })).rejects.toThrow("SMTP timeout")
      await runStatic({ name: "hourly-report", run: async () => "ok" })
    }
    finally {
      stop()
    }
    const [run] = (await getScheduleRunStore().listRuns()).filter(candidate => candidate.status === "failed")
    expect(events).toEqual([{
      event: { event: "schedule.failed", schedule: "nightly-sync", runId: run!.id, error: { message: "SMTP timeout" }, failedAt: run!.completedAt!.toISOString() },
      stored: "failed",
    }])
  })

  it.each([
    ["a null-prototype object", () => Object.create(null)],
    ["an unreadable Error", () => Object.defineProperty(new Error(), "message", { get() { throw new Error("cannot read message") } })],
  ])("records failure when the handler throws %s", async (_label, createThrown) => {
    const thrown: unknown = createThrown()
    const rejected = await runStatic({ run: () => { throw thrown } }).then(() => false, error => error === thrown)
    const [run] = await getScheduleRunStore().listRuns()
    expect(run).toMatchObject({
      completedAt: expect.any(Date),
      error: { message: "[unprintable thrown value]" },
      status: "failed",
    })
    expect(await getScheduleRunStore().listAttempts(run!.id)).toEqual([
      expect.objectContaining({ completedAt: expect.any(Date), error: run!.error, status: "failed" }),
    ])
    expect(rejected).toBe(true)
  })
})

describe("Manual Schedule runs", () => {
  const closeRegistry = (run: ScheduleDefinition["run"]) => ({
    close: async () => defineSchedule({ cron: "0 0 1 * *", manual: true, run }),
  })

  it("runs a manual Static Schedule Definition with a run id that cron runs cannot use", async () => {
    const calls: unknown[] = []
    const run = await runScheduleFrom({
      sync: async () => ({
        default: defineSchedule({ cron: "*/5 * * * *", manual: true, run: (context) => {
          calls.push(context.id)
          return { synced: 3 }
        } }),
      }),
    }, "sync")

    expect(run).toMatchObject({
      attemptCount: 1,
      scheduleId: "sync",
      status: "completed",
      target: "sync",
    })
    expect(run.id).toMatch(new RegExp(`^srun_manual_sync_${run.scheduledAt.toISOString()}_.+$`))
    expect(calls).toEqual([run.id])
    expect(await getScheduleRunStore().getRun(run.id)).toEqual(run)
  })

  it("runs a manual Definition as if its cron fired at a given Date or ISO 8601 string", async () => {
    const seen: string[] = []
    const registry = closeRegistry(({ scheduledAt }) => { seen.push(scheduledAt.toISOString()) })

    const fromString = await runScheduleFrom(registry, "close", { scheduledAt: "2026-03-01T00:00:00-05:00" })
    const fromDate = await runScheduleFrom(registry, "close", { scheduledAt: new Date("2028-02-29T23:59:59.999Z") })

    expect([fromString.scheduledAt.toISOString(), fromDate.scheduledAt.toISOString()]).toEqual(["2026-03-01T05:00:00.000Z", "2028-02-29T23:59:59.999Z"])
    expect(seen).toEqual(["2026-03-01T05:00:00.000Z", "2028-02-29T23:59:59.999Z"])
    await expect(runScheduleFrom(registry, "close", { scheduledAt: "2027-02-29T00:00:00Z" })).rejects.toMatchObject({ code: "SCHEDULE_INVALID_SCHEDULED_AT", details: { field: "scheduledAt", valueType: "string" } })
    await expect(runScheduleFrom(registry, "close", { scheduledAt: new Date("bad") })).rejects.toMatchObject({ code: "SCHEDULE_INVALID_SCHEDULED_AT" })
    expect(seen).toHaveLength(2)
  })

  it.each([
    ["2026-01-31T23:59:00.123456Z", "2026-01-31T23:59:00.123Z"],
    ["2026-01-31T23:59:00.123456789+01:00", "2026-01-31T22:59:00.123Z"],
  ])("normalizes fractional seconds in %s to milliseconds", async (scheduledAt, expected) => {
    const handler = vi.fn()
    const run = await runScheduleFrom(closeRegistry(handler), "close", { scheduledAt })
    expect(run.scheduledAt.toISOString()).toBe(expected)
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt: new Date(expected) }))
    expect(await getScheduleRunStore().getRun(run.id)).toEqual(run)
  })

  it("accepts a year-zero leap day and rejects invalid calendar days in early years", async () => {
    const handler = vi.fn()
    const registry = closeRegistry(handler)
    const run = await runScheduleFrom(registry, "close", { scheduledAt: "0000-02-29T00:00:00Z" })
    expect(run.scheduledAt.toISOString()).toBe("0000-02-29T00:00:00.000Z")
    for (const scheduledAt of ["0000-02-30T00:00:00Z", "0001-02-29T00:00:00Z", "0100-02-29T00:00:00Z"]) {
      await expect(runScheduleFrom(registry, "close", { scheduledAt })).rejects.toMatchObject({ code: "SCHEDULE_INVALID_SCHEDULED_AT" })
    }
    expect(handler).toHaveBeenCalledOnce()
  })

  it("creates distinct runs for concurrent manual invocations in one millisecond", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-09-29T10:00:00.000Z"))
    let calls = 0
    const registry = {
      sync: async () => defineSchedule({ cron: "*/5 * * * *", manual: true, run: () => ({ synced: ++calls }) }),
    }

    const runs = await Promise.all([runScheduleFrom(registry, "sync"), runScheduleFrom(registry, "sync")])

    expect(new Set(runs.map(run => run.id)).size).toBe(2)
    expect(calls).toBe(2)
    expect(await getScheduleRunStore().listRuns()).toHaveLength(2)
  })

  it("runs cross-realm handlers from a supplied registry", async () => {
    const calls: string[] = []
    const handler = runInNewContext('() => calls.push("cross-realm")', { calls }) as () => void
    const definition = { cron: "0 9 * * *", run: handler, options: { manual: true } }
    expect(handler).not.toBeInstanceOf(Function)

    await runScheduleFrom({ report: async () => ({ default: definition }) }, "report")
    expect(calls).toEqual(["cross-realm"])
  })

  it("does not load inherited definitions from the installed runtime registry", async () => {
    const inherited = { default: defineSchedule({ cron: "0 9 * * *", manual: true, run: () => {} }) }
    setScheduleRuntimeRegistry({ inherited: async () => Object.create(inherited) })

    await expect(loadScheduleDefinition("inherited")).resolves.toBeUndefined()
    expect(await getScheduleRunStore().listRuns()).toEqual([])
  })

  it("rejects inherited manual schedule definitions", async () => {
    const inherited = { default: defineSchedule({ cron: "0 9 * * *", manual: true, run: () => {} }) }

    await expect(runScheduleFrom({ inherited: async () => Object.create(inherited) }, "inherited")).rejects.toMatchObject({ code: "SCHEDULE_DEFINITION_NOT_FOUND" })
    expect(await getScheduleRunStore().listRuns()).toEqual([])
  })

  it("runs a Definition with cron that does not set manual", async () => {
    const handler = vi.fn()
    const run = await runScheduleFrom({ cron: async () => defineSchedule({ cron: "0 9 * * *", run: handler }) }, "cron")

    expect(run).toMatchObject({ scheduleId: "cron", status: "completed" })
    expect(run.id).toMatch(/^srun_manual_cron_/)
    expect(handler).toHaveBeenCalledOnce()
  })

  it("rejects definitions that set manual: false", async () => {
    const registry = {
      disabled: async () => defineSchedule({ cron: "0 9 * * *", manual: false, run: () => {} }),
      cronless: async () => ({ run: () => {} }) as unknown as ScheduleDefinition,
      undefinedCron: async () => ({ cron: undefined, run: () => {} }),
    }

    await expect(runScheduleFrom(registry, "disabled")).rejects.toMatchObject({ code: "SCHEDULE_MANUAL_RUN_DISABLED" })
    for (const name of ["cronless", "undefinedCron", "missing", "toString", ""]) {
      await expect(runScheduleFrom(registry, name)).rejects.toMatchObject({ code: "SCHEDULE_DEFINITION_NOT_FOUND" })
    }
    expect(await getScheduleRunStore().listRuns()).toEqual([])
  })
})

describe("KV Schedule Run Store", () => {
  function payloadReads(get: { mock: { calls: [string][] } }) {
    return get.mock.calls.filter(([key]) => /[/:]schedule-run(?:s|-attempts)[/:]/.test(key))
  }

  it("reads only attempts for the requested run and sees another store's writes", async () => {
    const { kvStore, store } = createKVStore()
    for (let index = 0; index < 200; index++) {
      await store.createAttempt(makeAttempt({ id: `opaque/attempt%_${index}`, runId: index < 2 ? "target/run%" : `other_${index}` }))
    }
    const get = vi.spyOn(kvStore, "get")
    expect((await store.listAttempts("target/run%")).map(attempt => attempt.id)).toEqual(["opaque/attempt%_0", "opaque/attempt%_1"])
    expect(payloadReads(get)).toHaveLength(2)
    await createKVScheduleRunStore({ kvStore }).createAttempt(makeAttempt({ id: "external/attempt%", runId: "target/run%" }))
    get.mockClear()
    expect(await store.listAttempts("target/run%")).toHaveLength(3)
    expect(payloadReads(get)).toHaveLength(3)
    get.mockClear()
    expect(await store.listAttempts("target/run")).toEqual([])
    expect(payloadReads(get)).toHaveLength(0)
  })

  it("fails a create and writes no record when its index write fails", async () => {
    const { kvStore, store } = createKVStore()
    const set = kvStore.set.bind(kvStore)
    vi.spyOn(kvStore, "set").mockImplementation(async (key, value) => {
      if (key.includes("-index/")) throw new Error("index unavailable")
      return set(key, value)
    })
    await expect(store.createRun(makeRun({ id: "run-1", scheduleId: "daily", target: "daily" }))).rejects.toThrow("index unavailable")
    await expect(store.createAttempt(makeAttempt({ id: "attempt-1", runId: "run-1" }))).rejects.toThrow("index unavailable")
    expect((await kvStore.keys()).filter(key => !key.endsWith("/indexes-v3"))).toEqual([])
  })

  it("limits payload reads to the newest matching indexed run keys", async () => {
    const { kvStore, store } = createKVStore()
    for (let index = 0; index < 100; index++) {
      const scheduledAt = new Date(Date.UTC(2026, 0, 1, 0, index))
      for (const scheduleId of ["digest_with_underscore", "other"]) {
        await store.createRun(makeRun({
          id: `srun_static_${encodeURIComponent(scheduleId)}_${scheduledAt.toISOString()}`,
          scheduleId,
          scheduledAt,
        }))
      }
    }
    const get = vi.spyOn(kvStore, "get")
    const runs = await store.listRuns({ scheduleId: "digest_with_underscore", limit: 10 })
    expect(runs).toHaveLength(10)
    expect(payloadReads(get)).toHaveLength(10)
    expect(runs[0]?.scheduledAt.toISOString()).toBe("2026-01-01T01:39:00.000Z")
    expect(runs.every(run => run.scheduleId === "digest_with_underscore")).toBe(true)
  })

  it("filters run ID prefixes before limiting indexed history with colon keys", async () => {
    const kvStore = createColonKVStore()
    const store = createKVScheduleRunStore({ kvStore })
    for (let index = 0; index < 1001; index++) {
      for (const source of ["static", "manual"]) {
        const scheduledAt = new Date(Date.UTC(2026, 0, source === "static" ? 1 : index % 2 ? 0 : 3, 0, index))
        await store.createRun(makeRun({
          attemptCount: 1,
          id: `srun_${source}_opaque/%_${index}`,
          scheduleId: "reconcile",
          scheduledAt,
          status: "completed",
          target: "reconcile",
        }))
      }
    }
    const get = vi.spyOn(kvStore, "get")
    const reopened = createKVScheduleRunStore({ kvStore })
    const controller = await installProcessScheduleRuntime({
      now: () => new Date("2026-01-01T16:41:20.000Z"),
      registry: { reconcile: async () => defineSchedule({ cron: "0 0 * * *", run: vi.fn() }) },
      scheduleRunStore: reopened,
    })
    await controller.close()
    expect(payloadReads(get)).toHaveLength(1)
    get.mockClear()
    const query = { scheduleId: "reconcile", idPrefix: "srun_static_", limit: 1 }
    expect((await reopened.listRuns(query)).map(run => run.id)).toEqual(["srun_static_opaque/%_1000"])
    expect(payloadReads(get)).toHaveLength(1)
    get.mockClear()
    expect(await reopened.listRunsBatch!([query, { ...query, idPrefix: "absent_" }])).toEqual([
      [expect.objectContaining({ scheduledAt: new Date("2026-01-01T16:40:00.000Z") })], [],
    ])
    expect(payloadReads(get)).toHaveLength(1)
  })

  it.each(["memory", "kv"] as const)("filters run ID prefixes before applying limits in the %s store", async (kind) => {
    const store = createStore(kind)
    for (const [id, scheduleId, time] of [
      ["srun_static_older", "daily", "2026-01-01T00:00:00Z"],
      ["srun_static_newer", "daily", "2026-01-02T00:00:00Z"],
      ["srun_manual_future", "daily", "2026-01-03T00:00:00Z"],
      ["srun_static_other", "other", "2026-01-04T00:00:00Z"],
    ] as const) {
      await store.createRun(makeRun({ attemptCount: 1, id, scheduleId, scheduledAt: at(time), status: "completed", target: "daily" }))
    }
    expect((await store.listRuns({ scheduleId: "daily", idPrefix: "srun_static_", limit: 1 })).map(run => run.id)).toEqual(["srun_static_newer"])
    expect((await store.listRuns({ idPrefix: "srun_static_" })).map(run => run.id)).toEqual(["srun_static_other", "srun_static_newer", "srun_static_older"])
  })

  it("ignores sibling schedule-run index namespaces", async () => {
    const { kvStore, store } = createKVStore()
    await store.createRun(makeRun({ attemptCount: 1, id: "run-1", status: "completed" }))
    await kvStore.set("vitehub:schedule/run-index-other/run-1", { scheduleId: "other", scheduledAt: at().getTime() })

    expect(await store.listRuns({ scheduleId: "other" })).toEqual([])
    expect((await store.listRuns({ scheduleId: "actual" })).map(run => run.id)).toEqual(["run-1"])
  })

  it("reads each history index entry once for a multi-Schedule history batch", async () => {
    const { kvStore, store } = createKVStore()
    for (const scheduleId of ["alpha", "beta", "gamma"]) {
      await store.createRun(makeRun({ id: `srun_static_${scheduleId}`, scheduleId }))
    }
    const get = vi.spyOn(kvStore, "get")
    const results = await store.listRunsBatch!(["alpha", "beta", "gamma", "alpha"].map(scheduleId => ({ scheduleId, limit: 1 })))
    expect(results.map(runs => runs[0]?.scheduleId)).toEqual(["alpha", "beta", "gamma", "alpha"])
    expect(get.mock.calls.filter(([key]) => key.includes("/run-history-index/"))).toHaveLength(3)
  })

  it("reads each run payload once per history batch", async () => {
    const { kvStore, store } = createKVStore()
    const response = await serializeResponse(new Response("retained payload"))
    for (const scheduleId of ["alpha", "beta", "gamma", "delta"]) {
      for (let index = 0; index < 8; index++) {
        await store.createRun(makeRun({
          attemptCount: 1,
          error: { name: "Error", message: "retained" },
          id: `${index % 2 ? "srun_static_" : "manual_"}${scheduleId}_opaque%_${index}`,
          response,
          scheduleId,
          scheduledAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
          status: "failed",
        }))
      }
    }
    const get = vi.spyOn(kvStore, "get")
    const clone = vi.spyOn(globalThis, "structuredClone")
    onTestFinished(() => clone.mockRestore())
    const results = await store.listRunsBatch!([
      ...["alpha", "beta", "gamma", "delta"].map(scheduleId => ({ scheduleId, limit: 1 })),
      { scheduleId: "alpha", limit: 1 },
      { limit: 3 }, {}, { scheduleId: "alpha" }, { limit: 16 }, { limit: 0 },
    ])
    expect(results.slice(0, 4).map(runs => runs[0]?.scheduleId)).toEqual(["alpha", "beta", "gamma", "delta"])
    expect(results[4]?.[0]?.id).toBe("srun_static_alpha_opaque%_7")
    expect(results[5]).toHaveLength(3)
    expect(results[5]?.every(run => run.scheduledAt.getUTCMinutes() === 7)).toBe(true)
    expect(results.slice(6).map(runs => runs.length)).toEqual([32, 8, 16, 0])
    expect(payloadReads(get)).toHaveLength(32)
    expect(clone.mock.calls.length).toBeLessThanOrEqual(32 + results.flat().length)
    results[0]![0]!.error!.message = "changed"
    results[0]![0]!.scheduledAt.setUTCFullYear(2000)
    expect(results[4]?.[0]?.error?.message).toBe("retained")
    expect(results[4]?.[0]?.scheduledAt.getUTCFullYear()).toBe(2026)
    get.mockClear()
    expect((await store.listRunsBatch!([{ scheduleId: "alpha", limit: 1 }]))[0]?.[0]?.id).toBe("srun_static_alpha_opaque%_7")
    expect(payloadReads(get)).toHaveLength(1)
  })

  it("shares key enumeration and run reads within each history batch", async () => {
    const { kvStore, store } = createKVStore()
    for (let index = 0; index < 20; index++) {
      const scheduledAt = new Date(Date.UTC(2026, 0, 1, 0, index))
      for (const scheduleId of ["alpha", "beta"]) {
        await store.createRun(makeRun({ id: `opaque%_${scheduleId}_${index}`, scheduleId, scheduledAt }))
      }
    }
    await store.listRuns({ limit: 0 })
    const keys = vi.spyOn(kvStore, "keys")
    const get = vi.spyOn(kvStore, "get")
    const queries = ["alpha", "beta"].map(scheduleId => ({ scheduleId, limit: 1 }))
    const results = await store.listRunsBatch!(queries)
    expect(results.map(runs => runs[0]?.id)).toEqual(["opaque%_alpha_19", "opaque%_beta_19"])
    expect(keys).toHaveBeenCalledTimes(1)
    expect(payloadReads(get)).toHaveLength(2)
    keys.mockClear()
    get.mockClear()
    await store.listRunsBatch!(queries)
    expect(keys).toHaveBeenCalledTimes(1)
    expect(payloadReads(get)).toHaveLength(2)
    await createKVScheduleRunStore({ kvStore }).createRun(makeRun({ id: "external_newest", scheduleId: "alpha", scheduledAt: at("2026-02-01T00:00:00Z") }))
    expect((await store.listRunsBatch!(queries))[0]?.[0]?.id).toBe("external_newest")
  })

  it("rereads records after an external update and skips a deleted record", async () => {
    const { kvStore, store } = createKVStore()
    const run = await store.createRun(makeRun({ id: "external-update", scheduleId: "alpha", scheduledAt: at("2026-01-01T00:00:00Z") }))
    expect((await store.listRuns({ scheduleId: "alpha" }))[0]).toMatchObject({ id: run.id, status: "queued" })

    const externalStore = createKVScheduleRunStore({ kvStore })
    await externalStore.updateRun(run.id, { status: "completed", updatedAt: at("2026-01-02T00:00:00Z") })
    expect((await store.listRuns({ scheduleId: "alpha" }))[0]).toMatchObject({ id: run.id, status: "completed" })
    await kvStore.delete((await kvStore.keys("vitehub:schedule/schedule-runs"))[0]!)
    expect(await store.listRuns({ scheduleId: "alpha" })).toEqual([])
  })

  it.each(["memory", "kv"] as const)("preserves opaque generated-shaped IDs in the %s store", async (kind) => {
    const store = createStore(kind)
    const ids = [`srun_static_%_${DEFAULT_TIME}`, `srun_static_other_${DEFAULT_TIME}`]
    for (const id of ids) await store.createRun(makeRun({ id }))
    expect((await store.listRuns({ scheduleId: "actual", limit: 10 })).map(run => run.id)).toEqual(ids)
  })

  it("rejects a run whose index write fails after writing, and lists only complete runs", async () => {
    const { kvStore, store } = createKVStore()
    const run = makeRun({ id: "older" })
    await store.createRun(run)
    const originalSet = kvStore.set.bind(kvStore)
    const set = vi.spyOn(kvStore, "set")
    set.mockImplementation(async (key, value) => {
      if (key.includes("/run-history-index/")) {
        await originalSet(key, value)
        throw new Error("index unavailable")
      }
      await originalSet(key, value)
    })
    const newer = { ...run, id: "index-failure", scheduledAt: at("2026-05-24T09:00:00.000Z") }
    await expect(store.createRun(newer)).rejects.toThrow("index unavailable")
    expect(await store.getRun(newer.id)).toBeUndefined()
    expect(await store.listRuns({ scheduleId: "actual", limit: 1 })).toEqual([run])
    set.mockImplementation(async (key, value) => {
      if (key.includes("/schedule-runs/")) throw new Error("record unavailable")
      await originalSet(key, value)
    })
    const failed = { ...run, id: "record-failure", scheduledAt: at("2026-05-25T09:00:00.000Z") }
    await expect(store.createRun(failed)).rejects.toThrow("record unavailable")
    expect(await store.getRun(failed.id)).toBeUndefined()
    expect(await store.listRuns({ scheduleId: "actual", limit: 1 })).toEqual([run])
    set.mockRestore()
    await store.createRun({ ...failed, scheduledAt: at("2026-05-22T09:00:00.000Z") })
    expect(await store.listRuns({ scheduleId: "actual", limit: 1 })).toEqual([run])
  })

  it("replaces the parent index when a failed attempt ID is reused", async () => {
    const { kvStore, store } = createKVStore()
    const originalSet = kvStore.set.bind(kvStore)
    const set = vi.spyOn(kvStore, "set").mockImplementation(async (key, value) => {
      if (key.includes("/schedule-run-attempts/")) throw new Error("record unavailable")
      await originalSet(key, value)
    })
    const attempt = makeAttempt({ id: "retry", runId: "run-1" })
    await expect(store.createAttempt(attempt)).rejects.toThrow("record unavailable")
    set.mockRestore()
    await store.createAttempt({ ...attempt, runId: "run-2" })
    expect(await store.listAttempts("run-1")).toEqual([])
    expect(await store.listAttempts("run-2")).toEqual([expect.objectContaining({ id: attempt.id })])
  })

  it("matches the ScheduleRunStore run and attempt contract and round-trips dates and errors", async () => {
    const { store } = createKVStore("tests/runs")
    const createdAt = at()
    const scheduledAt = at("2026-05-23T09:30:00.000Z")
    const startedAt = at("2026-05-23T09:30:01.000Z")
    const completedAt = at("2026-05-23T09:30:05.000Z")
    const updatedAt = at("2026-05-23T09:30:06.000Z")
    const error = { message: "boom", name: "TypeError", stack: "stack" }

    const run = await store.createRun(makeRun({ createdAt, id: "run/1", scheduleId: "schedule/1", scheduledAt, target: "daily/report", updatedAt: createdAt }))
    const attempt = await store.createAttempt(makeAttempt({ createdAt, id: "attempt/1", startedAt, updatedAt: createdAt }))

    expect(await store.getRun(run.id)).toEqual(run)
    expect(await store.getAttempt(attempt.id)).toEqual(attempt)
    expect(await store.listRuns()).toEqual([run])
    expect(await store.listAttempts(run.id)).toEqual([attempt])

    const failedRun = await store.updateRun(run.id, { attemptCount: 1, completedAt, error, startedAt, status: "failed", updatedAt })
    const failedAttempt = await store.updateAttempt(attempt.id, { completedAt, error, status: "failed", updatedAt })

    expect(failedRun).toMatchObject({ completedAt, error, scheduledAt, startedAt, status: "failed", updatedAt })
    expect(failedAttempt).toMatchObject({ completedAt, error, startedAt, status: "failed", updatedAt })

    error.message = "mutated source"
    expect((await store.getRun(run.id))?.error).toMatchObject({ message: "boom" })
    expect((await store.getAttempt(attempt.id))?.error).toMatchObject({ message: "boom" })

    failedRun!.error!.message = "mutated"
    failedAttempt!.error!.message = "mutated"
    expect((await store.getRun(run.id))?.error).toMatchObject({ message: "boom" })
    expect((await store.getAttempt(attempt.id))?.error).toMatchObject({ message: "boom" })
    const listedRun = (await store.listRuns())[0]
    listedRun!.error!.message = "listed mutation"
    expect((await store.getRun(run.id))?.error).toMatchObject({ message: "boom" })
    const listedAttempt = (await store.listAttempts(run.id))[0]
    listedAttempt!.error!.message = "listed mutation"
    expect((await store.getAttempt(attempt.id))?.error).toMatchObject({ message: "boom" })

    await expect(store.createRun(run)).rejects.toThrow("Schedule Run already exists: run/1")
    await expect(store.createAttempt(attempt)).rejects.toThrow("Schedule Run Attempt already exists: attempt/1")
    await expect(store.updateRun("missing", { status: "failed", updatedAt })).resolves.toBeUndefined()
    await expect(store.updateAttempt("missing", { status: "failed", updatedAt })).resolves.toBeUndefined()
  })

  it.each([
    ["run", "tests/runs-lock", "run/1"],
    ["attempt", "tests/run-attempts-lock", "attempt/1"],
  ] as const)("serializes concurrent creates for the same KV schedule %s key", async (kind, prefix, id) => {
    const kvStore = createDelayedHasKVStore()
    const store = createKVScheduleRunStore({ kvStore, prefix })
    const create = kind === "run"
      ? () => store.createRun(makeRun({ id, scheduleId: "schedule/1", target: "daily/report" }))
      : () => store.createAttempt(makeAttempt({ id }))

    const first = create()
    const second = create()
    await flushAsyncWork()
    kvStore.releaseHas()

    const results = await Promise.allSettled([first, second])
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1)
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1)
    await expect(kind === "run" ? store.getRun(id) : store.getAttempt(id)).resolves.toMatchObject({ id })
  })

  it("serializes concurrent updates for the same KV schedule run and attempt keys", async () => {
    const kvStore = createDelayedGetKVStore()
    const store = createKVScheduleRunStore({ kvStore, prefix: "tests/update-lock" })
    await store.createRun(makeRun({ id: "run/1", scheduleId: "schedule/1", target: "daily/report" }))
    await store.createAttempt(makeAttempt({ id: "attempt/1" }))

    kvStore.holdGets()
    const runStatus = store.updateRun("run/1", { status: "completed", updatedAt: at("2026-05-23T09:01:00.000Z") })
    const runAttempts = store.updateRun("run/1", { attemptCount: 1, updatedAt: at("2026-05-23T09:02:00.000Z") })
    const attemptStatus = store.updateAttempt("attempt/1", { status: "completed", updatedAt: at("2026-05-23T09:03:00.000Z") })
    const attemptError = store.updateAttempt("attempt/1", { error: { message: "late" }, updatedAt: at("2026-05-23T09:04:00.000Z") })
    await flushAsyncWork()
    kvStore.releaseGet()
    await Promise.all([runStatus, runAttempts, attemptStatus, attemptError])

    await expect(store.getRun("run/1")).resolves.toMatchObject({ status: "completed", attemptCount: 1 })
    await expect(store.getAttempt("attempt/1")).resolves.toMatchObject({ status: "completed", error: { message: "late" } })
  })
})

describe("Schedule record copies", () => {
  it("keeps memory and KV records independent", async () => {
    const stores = [createMemoryScheduleRunStore(), createKVStore().store]
    const date = at()
    const run = makeRun({
      attemptCount: 1,
      completedAt: date,
      createdAt: date,
      error: { name: "Error", message: "original" },
      id: "run",
      scheduleId: "schedule",
      scheduledAt: date,
      startedAt: date,
      status: "failed",
      updatedAt: date,
    })
    const attempt = makeAttempt({
      completedAt: date,
      createdAt: date,
      error: { message: "original" },
      id: "attempt",
      runId: run.id,
      startedAt: date,
      status: "failed",
      updatedAt: date,
    })
    const expectedRun = structuredClone({ ...run, completedAt: run.completedAt, startedAt: run.startedAt, response: undefined })
    const expectedAttempt = structuredClone({ ...attempt, completedAt: attempt.completedAt })
    const expected = [expectedRun, expectedAttempt]
    const created = await Promise.all(stores.map(async store => [await store.createRun(run), await store.createAttempt(attempt)]))
    for (const records of created) expect(records).toEqual(expected)
    date.setUTCFullYear(2000)
    run.error!.message = "source mutation"
    attempt.error!.message = "source mutation"

    for (const [index, store] of stores.entries()) {
      const records = [
        ...created[index]!,
        (await store.getRun(run.id))!,
        (await store.getAttempt(attempt.id))!,
        ...(await store.listRuns()),
        ...(await store.listAttempts(run.id)),
        (await store.updateRun(run.id, { updatedAt: at() }))!,
        (await store.updateAttempt(attempt.id, { updatedAt: at() }))!,
      ]
      for (const record of records) {
        expect(record).toEqual("scheduleId" in record ? expectedRun : expectedAttempt)
        for (const value of Object.values(record)) {
          if (value instanceof Date) value.setUTCFullYear(1999)
        }
        record.error!.message = "output mutation"
      }
      expect([await store.getRun(run.id), await store.getAttempt(attempt.id)]).toEqual(expected)
    }
  })

  it("preserves invalid stored dates and treats empty optional timestamps as absent", async () => {
    const { kvStore, store } = createKVStore()
    await kvStore.set("vitehub:schedule/schedule-runs/run", {
      id: "run", scheduleId: "schedule", target: "report", attemptCount: 0, status: "queued",
      createdAt: "invalid", scheduledAt: "invalid", updatedAt: "invalid", startedAt: "", completedAt: "",
    })
    await kvStore.set("vitehub:schedule/schedule-run-attempts/attempt", {
      id: "attempt", runId: "run", status: "running",
      createdAt: "invalid", startedAt: "invalid", updatedAt: "invalid", completedAt: "",
    })
    const run = (await store.getRun("run"))!
    const attempt = (await store.getAttempt("attempt"))!
    expect(run.startedAt).toBeUndefined()
    expect(run.completedAt).toBeUndefined()
    expect(attempt.completedAt).toBeUndefined()
    for (const date of [run.createdAt, run.scheduledAt, run.updatedAt, attempt.createdAt, attempt.startedAt, attempt.updatedAt]) {
      expect(date).toBeInstanceOf(Date)
      expect(date.getTime()).toBeNaN()
    }
    await expect(store.updateRun("run", { updatedAt: new Date() })).rejects.toThrow(RangeError)
    await expect(store.updateAttempt("attempt", { updatedAt: new Date() })).rejects.toThrow(RangeError)
  })

  it("reports an uncloneable stored response before an invalid scheduled date", async () => {
    const { kvStore, store } = createKVStore()
    await kvStore.set("vitehub:schedule/schedule-runs/run", {
      id: "run", createdAt: DEFAULT_TIME, scheduledAt: Symbol("invalid"), response: () => {},
    })
    await expect(store.getRun("run")).rejects.toMatchObject({ name: "DataCloneError" })
  })
})

describe("Schedule response persistence", () => {
  it.each(["memory", "kv"] as const)("preserves binary bodies and header tuples in the %s store", async (kind) => {
    const store = createStore(kind)
    const now = new Date()
    const response = await serializeResponse(new Response(new Uint8Array([0, 128, 255]), { headers: { "x-result": "saved" } }))
    const run = await store.createRun(makeRun({
      id: "response-run",
      response,
      scheduleId: "schedule/response",
      scheduledAt: now,
      status: "completed",
      target: "daily/report",
    }))
    expect(run.response).toEqual(response)
    const stored = await store.getRun(run.id)
    expect(stored?.response).toEqual(response)
    const restored = deserializeResponse(stored!.response!)
    expect(restored.headers.get("x-result")).toBe("saved")
    expect(new Uint8Array(await restored.arrayBuffer())).toEqual(new Uint8Array([0, 128, 255]))
    Object.assign(run.response!.headers[0]!, { 1: "changed" })
    expect((await store.getRun(run.id))?.response).toEqual(response)
    expect((await store.listRuns())[0]?.response).toEqual(response)

    const expected = structuredClone(response)
    const updated = await store.updateRun(run.id, { response, updatedAt: now })
    const listed = (await store.listRuns())[0]!
    for (const value of [response, stored!.response!, updated!.response!, listed.response!]) {
      expect(value).toEqual(expected)
      Object.assign(value.body, { data: "AA==" })
      Object.assign(value.headers[0]!, { 1: "mutated" })
    }
    const fresh = (await store.getRun(run.id))!.response!
    expect(fresh).toEqual(expected)
    expect(new Uint8Array(await deserializeResponse(fresh).arrayBuffer())).toEqual(new Uint8Array([0, 128, 255]))
  })
})
