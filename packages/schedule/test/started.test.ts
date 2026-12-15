import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

import { afterEach, describe, expect, it, vi } from "vitest"

import { defineSchedule } from "../src/definition.ts"
import { collectWorkflowContributions } from "../../workflow/src/contributions.ts"
import { writeProviderEntries } from "../../workflow/src/internal/vite-build.ts"
import { discoverScheduleDefinitions, discoverStartableScheduleDefinitions } from "../src/discovery.ts"
import { getScheduleRunStore, resetScheduleRuntime, setProcessScheduleRuntimeInstallation } from "../src/runtime/state.ts"
import { createStartedScheduleId, isStartedScheduleIdOf, scheduleTimerOccurrences, startedScheduleNameOf, windowOf } from "../src/runtime/started.ts"
import { useSchedule } from "../src/schedule.ts"
import { hubSchedule } from "../src/vite.ts"
import { advanceTo, installInlineStartedSchedules } from "./started-runtime.ts"

import type { ScheduleRunContext } from "../src/types.ts"

const directories: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  resetScheduleRuntime()
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  directories.push(dir)
  return dir
}

function installReminder() {
  const calls: ScheduleRunContext[] = []
  const reminder = defineSchedule({ run: (context) => { calls.push(context) } })
  installInlineStartedSchedules({ reminder: async () => ({ default: reminder }) })
  return calls
}

describe("defineSchedule without cron", () => {
  it("returns a Definition that only start() runs", () => {
    const definition = defineSchedule({ run: () => {}, manual: true })
    expect(Object.hasOwn(definition, "cron")).toBe(false)
    expect(definition.options).toEqual({ manual: true })
  })

  it("rejects timeZone, which belongs to start() then", () => {
    expect(() => defineSchedule({ run: () => {}, timeZone: "Europe/Madrid" })).toThrow(/timeZone needs a cron/)
  })
})

describe("discovery of Definitions without cron", () => {
  it("lists them apart and contributes the vitehub/schedule-timers Workflow that runs them", async () => {
    const rootDir = await createTempDir("vitehub-schedule-started-")
    await mkdir(join(rootDir, "server", "schedules"), { recursive: true })
    await writeFile(join(rootDir, "server", "schedules", "reminder.ts"), "export default defineSchedule({ run: () => {} })\n")
    await writeFile(join(rootDir, "server", "schedules", "daily.ts"), "export default defineSchedule({ cron: '0 8 * * *', run: () => {} })\n")

    expect(discoverScheduleDefinitions({ rootDir }).map(definition => definition.name)).toEqual(["daily"])
    expect(discoverStartableScheduleDefinitions({ rootDir })).toMatchObject([{ name: "reminder", startable: true }])
    const timerFile = join(rootDir, ".vitehub", "schedule-started", "timer.mjs")
    const workflows = await collectWorkflowContributions([hubSchedule()], { root: rootDir, projectRoot: rootDir })
    expect(workflows).toMatchObject([{ definition: { export: "default", module: timerFile }, name: "vitehub/schedule-timers" }])
    const source = await readFile(timerFile, "utf8")
    expect(source).toContain("export default defineWorkflow({")
    expect(source).toContain("\"reminder\": () => import(")
  })

  it.each(["server", "layer/server"])("uses the Schedule project root and its %s directory for timer discovery", async (dir) => {
    const root = await createTempDir("vitehub-schedule-roots-")
    const projectRoot = join(root, "jobs")
    const server = join(projectRoot, dir)
    const serverDirs = dir === "server" ? undefined : [server]
    await mkdir(join(server, "schedules"), { recursive: true })
    await writeFile(join(server, "schedules", "reminder.ts"), "export default defineSchedule({ run() {} })\n")
    const schedules = vi.fn(() => [])
    const plugins = [hubSchedule({ projectRoot: "jobs" }), { name: "extra", vitehub: { schedules } }]

    const workflows = await collectWorkflowContributions(plugins, { root, projectRoot: root, serverDirs })

    expect(workflows).toMatchObject([{ definition: { module: join(projectRoot, ".vitehub", "schedule-started", "timer.mjs") } }])
    expect(schedules).toHaveBeenCalledWith(expect.objectContaining({ root, projectRoot, serverDirs }))
  })

  it("contributes a timer Workflow that the Workflow build accepts on every provider", async () => {
    const rootDir = await createTempDir("vitehub-schedule-started-build-")
    const reminder = join(rootDir, "reminder.ts")
    await writeFile(reminder, "export default defineSchedule({ run: () => {} })\n")
    const reminders = { name: "reminders", vitehub: { schedules: [{ name: "reminder", definition: { module: reminder } }] } }
    const contributions = await collectWorkflowContributions([hubSchedule(), reminders], { root: rootDir, projectRoot: rootDir })
    expect(contributions.map(item => item.name)).toEqual(["vitehub/schedule-timers"])
    expect(await collectWorkflowContributions([hubSchedule({ timers: false }), reminders], { root: rootDir, projectRoot: rootDir })).toEqual([])

    for (const driver of ["cloudflare", "openworkflow"] as const) {
      const generatedDir = join(rootDir, ".vitehub", driver)
      await expect(writeProviderEntries(rootDir, { driver }, {}, undefined, false, undefined, rootDir, generatedDir, undefined, false, rootDir, undefined, contributions)).resolves.toBeDefined()
    }
    const generatedDir = join(rootDir, ".vitehub", "vercel")
    await writeProviderEntries(rootDir, { driver: "vercel" }, {}, undefined, false, undefined, rootDir, generatedDir, undefined, true, rootDir, undefined, contributions)
    const [file] = await readdir(join(generatedDir, "vercel-native"))
    const native = await readFile(join(generatedDir, "vercel-native", String(file)), "utf8")
    expect(native).toContain("\"use workflow\"")
    expect(native).toContain("next window")
  })

  it("contributes no Workflow when every Definition has a cron", async () => {
    const rootDir = await createTempDir("vitehub-schedule-started-none-")
    await mkdir(join(rootDir, "server", "schedules"), { recursive: true })
    await writeFile(join(rootDir, "server", "schedules", "daily.ts"), "export default defineSchedule({ cron: '0 8 * * *', run: () => {} })\n")

    expect(discoverScheduleDefinitions({ rootDir }).map(definition => definition.name)).toEqual(["daily"])
    expect(discoverStartableScheduleDefinitions({ rootDir })).toEqual([])
    expect(await collectWorkflowContributions([hubSchedule()], { root: rootDir, projectRoot: rootDir })).toEqual([])
  })
})

describe("started Schedule ids", () => {
  it("carry a tag of the Definition name, so every host reads the name back", () => {
    const id = createStartedScheduleId("reminder")
    expect(id).toMatch(/^sched_[0-9a-f]{8}_[0-9a-z]+_[0-9a-z]+$/)
    expect(isStartedScheduleIdOf(id, "reminder")).toBe(true)
    expect(isStartedScheduleIdOf(id, "digest")).toBe(false)
    expect(startedScheduleNameOf(id, ["digest", "reminder"])).toBe("reminder")
    expect(startedScheduleNameOf(id, ["digest"])).toBeUndefined()
  })
})

describe("useSchedule(name).start()", () => {
  it("waits for the first Process Runtime before writing a started Schedule", async () => {
    installReminder()
    let finishInstall!: () => void
    setProcessScheduleRuntimeInstallation(new Promise<void>(resolve => { finishInstall = resolve }))
    const started = useSchedule("reminder").start({ at: new Date() })
    const [, beforeInstall] = await useSchedule("reminder").list()
    finishInstall()

    expect(beforeInstall?.items).toEqual([])
    expect(await started).toMatchObject([undefined, { name: "reminder" }])
  })

  it("returns the Process Runtime install error without writing a started Schedule", async () => {
    installReminder()
    const cause = new Error("runtime did not install")
    setProcessScheduleRuntimeInstallation(Promise.reject(cause))

    expect(await useSchedule("reminder").start({ at: new Date() })).toMatchObject([{ cause, code: "SCHEDULE_RUNTIME_INSTALL_FAILED" }, undefined])
    expect((await useSchedule("reminder").list())[1]?.items).toEqual([])
  })

  it("returns SCHEDULE_STORE_MISSING when the server installed no store", async () => {
    const [error] = await useSchedule("reminder").start({ at: new Date() })
    expect(error?.code).toBe("SCHEDULE_STORE_MISSING")
  })

  it("returns an error for a name without a Definition and for invalid options", async () => {
    installReminder()
    expect((await useSchedule("daily").start({ at: new Date() }))[0]?.code).toBe("SCHEDULE_NOT_STARTABLE")
    // @ts-expect-error at and cron are exclusive.
    expect((await useSchedule("reminder").start({ at: new Date(), cron: "* * * * *" }))[0]?.why).toMatch(/not both/)
    expect((await useSchedule("reminder").start({ cron: "* * *" }))[0]?.code).toBe("SCHEDULE_INVALID_OPTIONS")
    expect((await useSchedule("reminder").start({ cron: "0 9 * * *", timeZone: "+01:00" }))[0]?.why).toMatch(/IANA/)
    expect((await useSchedule("reminder").start({ at: "2026-11-08T09:00:00" }))[0]?.why).toMatch(/time zone/)
    expect((await useSchedule("reminder").start({ at: new Date(), payload: 1n }))[0]?.why).toMatch(/JSON/)
    expect((await useSchedule("reminder").list())[1]?.items).toEqual([])
  })

  it.each([
    { value: undefined }, { value: NaN }, { value: Infinity },
    { value: () => {} }, { value: Symbol("value") },
    [undefined], Array(1), new Date(), new Map(), new Set(), 1n, NaN, Infinity,
  ].map(payload => ({ payload })))("rejects non-JSON payload %# without storing it", async ({ payload }) => {
    installReminder()
    const [error] = await useSchedule("reminder").start({ at: new Date(), payload })
    expect(error?.code).toBe("SCHEDULE_INVALID_OPTIONS")
    expect((await useSchedule("reminder").list())[1]?.items).toEqual([])
  })

  it("accepts nested JSON and shared values, but rejects cycles", async () => {
    installReminder()
    const shared = { value: [null, true, false, 1, "text"] }
    const payload = { left: shared, right: shared }
    const [error, schedule] = await useSchedule("reminder").start({ at: new Date(), payload })
    expect(error).toBeUndefined()
    expect(schedule?.payload).toEqual(payload)
    expect(schedule?.payload).not.toBe(payload)
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect((await useSchedule("reminder").start({ at: new Date(), payload: cycle }))[0]?.code).toBe("SCHEDULE_INVALID_OPTIONS")
  })

  it("accepts a JSON payload from another JavaScript realm", async () => {
    installReminder()
    const [error, schedule] = await useSchedule("reminder").start({ at: new Date(), payload: runInNewContext('({ rows: [{ count: 3 }], empty: null })') })
    expect(error).toBeUndefined()
    expect(schedule?.payload).toEqual({ rows: [{ count: 3 }], empty: null })
  })

  it("skips one occurrence when the Definition fails to load, and keeps the Schedule", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-08T08:58:30Z") })
    const calls: string[] = []
    const reminder = defineSchedule({ run: ({ scheduledAt }) => { calls.push(scheduledAt.toISOString()) } })
    const load = vi.fn(async () => reminder)
    installInlineStartedSchedules({ reminder: load })
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const [, schedule] = await useSchedule("reminder").start({ cron: "* * * * *" })
    load.mockRejectedValueOnce(new Error("temporary failure"))
    await advanceTo("2026-11-08T09:01:00Z")
    expect(calls).toEqual(["2026-11-08T09:00:00.000Z", "2026-11-08T09:01:00.000Z"])
    expect(log).toHaveBeenCalledOnce()
    expect((await useSchedule("reminder").get(schedule!.id))[1]).toMatchObject({ cron: "* * * * *", id: schedule!.id })
    await useSchedule("reminder").cancel(schedule!.id)
  })

  it("runs a one-time Schedule once at `at` with its payload, then removes it", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-08T08:58:00Z") })
    const calls = installReminder()
    const [error, schedule] = await useSchedule("reminder").start({ at: "2026-11-08T09:00:00Z", payload: { text: "Call Ana" } })
    expect(error).toBeUndefined()
    expect(schedule).toMatchObject({ at: new Date("2026-11-08T09:00:00Z"), payload: { text: "Call Ana" }, name: "reminder" })

    await advanceTo("2026-11-08T08:59:59Z")
    expect(calls).toHaveLength(0)
    await advanceTo("2026-11-08T09:01:00Z")
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ attempt: 1, id: `srun_started_${schedule!.id}_2026-11-08T09:00:00.000Z`, payload: { text: "Call Ana" }, scheduledAt: new Date("2026-11-08T09:00:00Z") })

    expect((await useSchedule("reminder").get(schedule!.id))[0]?.code).toBe("SCHEDULE_NOT_FOUND")
    const runs = await getScheduleRunStore().listRuns({ scheduleId: schedule!.id })
    expect(runs.map(run => [run.id, run.status])).toEqual([[`srun_started_${schedule!.id}_2026-11-08T09:00:00.000Z`, "completed"]])
  })

  it("runs a cron Schedule in its time zone until it is cancelled", async () => {
    const calls = installReminder()
    vi.useFakeTimers({ now: new Date("2026-07-14T12:00:00Z") })
    const [, schedule] = await useSchedule("reminder").start({ cron: "0 9 * * *", timeZone: "Europe/Madrid" })

    await advanceTo("2026-07-15T07:30:00Z")
    expect(calls.map(call => call.scheduledAt.toISOString())).toEqual(["2026-07-15T07:00:00.000Z"])

    const [, cancelled] = await useSchedule("reminder").cancel(schedule!.id)
    expect(cancelled?.id).toBe(schedule!.id)
    await advanceTo("2026-07-16T07:30:00Z")
    expect(calls).toHaveLength(1)
    expect((await useSchedule("reminder").cancel(schedule!.id))[0]?.code).toBe("SCHEDULE_NOT_FOUND")
  })

  it("records a failed handler as a failed run and does not fail the Workflow instance", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-08T08:59:00Z") })
    const failing = defineSchedule({ run: () => { throw new Error("boom") } })
    installInlineStartedSchedules({ failing: async () => failing })
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const [, schedule] = await useSchedule("failing").start({ at: "2026-11-08T09:00:00Z" })

    await advanceTo("2026-11-08T09:00:30Z")
    const [run] = await getScheduleRunStore().listRuns({ scheduleId: schedule!.id })
    expect(run).toMatchObject({ error: { message: "boom" }, status: "failed" })
    expect(log).not.toHaveBeenCalled()
  })
})

describe("a stored payload that a tighter schema rejects", () => {
  it("fails once per occurrence and does not replay earlier minutes on the next wake", async () => {
    let accept = true
    let checks = 0
    const schema = {
      "~standard": {
        validate(value: unknown) {
          checks++
          return accept ? { value } : { issues: [{ message: "rejected" }] }
        },
        vendor: "test",
        version: 1 as const,
      },
    }
    const calls: unknown[] = []
    const reminder = defineSchedule({ run: (context) => { calls.push(context.payload) }, schema })
    vi.useFakeTimers({ now: new Date("2026-07-14T12:00:00Z") })
    installInlineStartedSchedules({ reminder: async () => ({ default: reminder }) })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const [, schedule] = await useSchedule("reminder").start({ cron: "* * * * *", payload: { ok: true } })
    accept = false

    for (const minute of ["12:01", "12:02", "12:03"]) {
      checks = 0
      await advanceTo(`2026-07-14T${minute}:30Z`)
      expect(checks).toBe(1)
    }
    accept = true
    await advanceTo("2026-07-14T12:04:30Z")
    expect(calls).toHaveLength(1)
    await useSchedule("reminder").cancel(schedule!.id)
  })
})

describe("a cron Schedule across Workflow windows", () => {
  it("chains the next instance at the end of each window and keeps one id", async () => {
    vi.useFakeTimers({ now: new Date("2026-07-14T05:58:30Z") })
    const calls = installReminder()
    const [, schedule] = await useSchedule("reminder").start({ cron: "*/1 * * * *" })
    await advanceTo("2026-07-14T06:01:30Z")
    expect(calls.map(call => call.scheduledAt.toISOString())).toEqual([
      "2026-07-14T05:59:00.000Z",
      "2026-07-14T06:00:00.000Z",
      "2026-07-14T06:01:00.000Z",
    ])
    expect((await useSchedule("reminder").get(schedule!.id))[1]?.id).toBe(schedule!.id)
    expect((await useSchedule("reminder").cancel(schedule!.id))[0]).toBeUndefined()
    await advanceTo("2026-07-14T06:05:00Z")
    expect(calls).toHaveLength(3)
  })

  it("parses the cron expression once across a full 6-hour timer window", () => {
    const createdAt = "2026-07-14T00:00:00.000Z"
    const timer = {
      createdAt,
      cron: "*/5 * * * *",
      id: "sched_window_cache",
      name: "reminder",
      timeZone: "UTC",
      window: windowOf(Date.parse(createdAt)) + 1,
    }
    const originalSet = WeakMap.prototype.set
    let cacheWrites = 0
    WeakMap.prototype.set = function (key, value) {
      if (key && typeof key === "object" && "id" in key && key.id === timer.id) cacheWrites++
      return originalSet.call(this, key, value)
    }
    try {
      const occurrences = scheduleTimerOccurrences(timer)
      expect(occurrences).toHaveLength(72)
      expect(cacheWrites).toBe(1)
    }
    finally {
      WeakMap.prototype.set = originalSet
    }
  })
})
