import { afterEach, describe, expect, it, vi } from "vitest"

import { createOperationRegistry } from "@vite-hub/internal/operations"

import { defineSchedule } from "../src/index.ts"
import { scheduleOperations } from "../src/operations.ts"
import { executeStaticSchedule } from "../src/runtime/execute.ts"
import { summarizeScheduleRun } from "../src/runtime/operations.ts"
import { registerProcessScheduleDefinitions, resetScheduleRuntime, setHostScheduleInventory, setProcessScheduleRuntimeInstallation, setScheduleRunStore, setScheduleRuntimeRegistry } from "../src/runtime/state.ts"
import { createMemoryScheduleRunStore } from "../src/runtime/store.ts"
import { installInlineStartedSchedules } from "./started-runtime.ts"

import type { OperationAccess } from "@vite-hub/internal/operations"
import type { ScheduleRunFunction } from "../src/types.ts"

const now = new Date("2026-05-23T08:15:00.000Z")
const registry = createOperationRegistry([{ operations: scheduleOperations }])

async function call(name: string, input: unknown, access: OperationAccess = { mode: "local", sections: "all" }) {
  return await registry.call(`schedule.${name}`, input, { app: { access, user: null }, caller: "cli" })
}

function scheduleListFormatter(): (output: unknown) => string {
  const cli = scheduleOperations.find(operation => operation.name === "schedule.list")?.cli
  if (!cli || !cli.format) throw new Error("Missing CLI formatter for schedule.list")
  return cli.format as (output: unknown) => string
}

async function runDigest(scheduledAt: Date, handler: ScheduleRunFunction = () => {}): Promise<void> {
  await executeStaticSchedule({ cron: "0 9 * * *", definition: { cron: "0 9 * * *", run: handler }, name: "digest", scheduledAt }).catch(() => {})
}

function installRegistry(value: Record<string, () => Promise<unknown>>): void {
  Reflect.set(globalThis, Symbol.for("vitehub.console.schedules"), value)
}

afterEach(() => {
  resetScheduleRuntime()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.console.schedules"))
  vi.useRealTimers()
})

describe("schedule operations", () => {
  it("reports a failed Process Runtime install from schedule.start as unavailable", async () => {
    installInlineStartedSchedules({ reminder: async () => defineSchedule({ run: () => {} }) })
    setProcessScheduleRuntimeInstallation(Promise.reject(new Error("runtime did not install")))

    expect(await call("start", { name: "reminder", cron: "0 9 * * *" })).toMatchObject({ failure: { code: "SCHEDULE_RUNTIME_INSTALL_FAILED", status: 503 }, ok: false })
  })

  it("are the `vitehub schedule` commands of the Schedules section", () => {
    expect(scheduleOperations.map(operation => [operation.name, operation.kind, operation.section, operation.cli?.command ?? operation.name.split(".")])).toEqual([
      ["schedule.runs", "read", "schedules", ["schedule", "runs", "list"]],
      ["schedule.attempts", "read", "schedules", ["schedule", "runs", "get"]],
      ["schedule.run", "write", "schedules", ["schedule", "run"]],
      ["schedule.list", "read", "schedules", ["schedule", "list"]],
      ["schedule.start", "write", "schedules", ["schedule", "start"]],
      ["schedule.cancel", "destructive", "schedules", ["schedule", "cancel"]],
    ])
  })

  it("skips the default CLI deadline only for `vitehub schedule run`", () => {
    expect(scheduleOperations.filter(operation => operation.longRunning).map(operation => operation.name)).toEqual(["schedule.run"])
  })

  it("lets only run and start reach app code", () => {
    expect(scheduleOperations.filter(operation => operation.invoke).map(operation => operation.name)).toEqual(["schedule.run", "schedule.start"])
  })

  it("list runs newest first with a limit and redact error messages", async () => {
    const handler = () => {
      throw new Error("Request to https://user:hunter2@example.test failed")
    }
    await runDigest(new Date("2026-05-21T09:00:00.000Z"), handler)
    await runDigest(new Date("2026-05-22T09:00:00.000Z"), handler)

    const result = await call("runs", { id: "digest", limit: 1 })

    expect(result).toMatchObject({ ok: true, output: { runs: [{ scheduledAt: "2026-05-22T09:00:00.000Z", status: "failed" }] } })
    expect(JSON.stringify(result)).not.toContain("hunter2")
    expect(await call("runs", { id: "digest", limit: 0 })).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
    expect(await call("runs", { id: "digest", limit: 101 })).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
    expect(await call("runs", { id: "digest", limit: 100 })).toMatchObject({ ok: true })
    expect(await call("runs", { id: "" })).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
  })

  it("list the runs of every Schedule, newest first, when no id is passed", async () => {
    await runDigest(new Date("2026-05-21T09:00:00.000Z"))
    await executeStaticSchedule({ cron: "0 10 * * *", definition: { cron: "0 10 * * *", run: () => {} }, name: "cleanup", scheduledAt: new Date("2026-05-22T10:00:00.000Z") })

    expect(await call("runs", {})).toMatchObject({
      ok: true,
      output: { runs: [{ scheduleId: "cleanup", scheduledAt: "2026-05-22T10:00:00.000Z" }, { scheduleId: "digest", scheduledAt: "2026-05-21T09:00:00.000Z" }] },
    })
    expect(await call("runs", { limit: 1 })).toMatchObject({ ok: true, output: { runs: [{ scheduleId: "cleanup" }] } })
    expect(await call("runs", { id: "digest" })).toMatchObject({ ok: true, output: { runs: [{ scheduleId: "digest" }] } })
  })

  it("limits omitted run queries to the newest 100 records before reading the store", async () => {
    const store = createMemoryScheduleRunStore()
    const listRuns = vi.spyOn(store, "listRuns")
    setScheduleRunStore(store)
    for (let index = 0; index < 101; index++) {
      await runDigest(new Date(now.getTime() + index * 86_400_000))
    }

    const result = await call("runs", { id: "digest" })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("Expected runs.")
    const runs = (result.output as { runs: Array<{ scheduledAt: string }> }).runs
    expect(runs).toHaveLength(100)
    expect(runs[0]?.scheduledAt).toBe(new Date(now.getTime() + 100 * 86_400_000).toISOString())
    expect(runs.at(-1)?.scheduledAt).toBe(new Date(now.getTime() + 86_400_000).toISOString())
    expect(listRuns).toHaveBeenCalledWith({ scheduleId: "digest", limit: 100 })
  })

  it("redact error names and response status text", async () => {
    await runDigest(new Date("2026-05-22T09:00:00.000Z"), () => {
      const error = new Error("safe message")
      error.name = "Authorization: Bearer secret-name"
      throw error
    })

    const result = await call("runs", { id: "digest" })
    expect(result).toMatchObject({ ok: true, output: { runs: [{ error: { name: "Authorization: [redacted]" } }] } })
    const summary = summarizeScheduleRun({
      attemptCount: 1,
      id: "run",
      createdAt: now,
      updatedAt: now,
      response: { body: { data: "", encoding: "base64", mediaType: "text/plain" }, headers: [], status: 401, statusText: "Authorization: Bearer response-secret" },
      scheduleId: "digest",
      scheduledAt: now,
      status: "completed",
      target: "digest",
    })
    expect(summary.response?.statusText).toBe("Authorization: [redacted]")
  })

  it("list the attempts of one run, and say when the run is unknown", async () => {
    await runDigest(new Date("2026-05-22T09:00:00.000Z"))
    const runs = await call("runs", { id: "digest" })
    if (!runs.ok) throw new Error("Expected runs.")
    const runId = (runs.output as { runs: Array<{ id: string }> }).runs[0]!.id

    expect(await call("attempts", { id: runId })).toMatchObject({ ok: true, output: { attempts: [{ runId, status: "completed" }], run: { id: runId } } })
    expect(await call("attempts", { id: "srun_missing" })).toMatchObject({ failure: { code: "SCHEDULE_RUN_NOT_FOUND", fix: expect.any(String), status: 404 }, ok: false })
  })

  it.each(["listRuns", "getRun", "listAttempts"] as const)("hides unknown store failures from %s", async (method) => {
    const store = createMemoryScheduleRunStore()
    setScheduleRunStore(store)
    await runDigest(now)
    const [run] = await store.listRuns({ scheduleId: "digest" })
    const read = vi.spyOn(store, method).mockImplementation(() => {
      throw new Error("Driver failed for postgres://user:private-password@db.internal/history")
    })

    const result = await call(method === "listRuns" ? "runs" : "attempts", { id: method === "listRuns" ? "digest" : run!.id })
    expect(result).toEqual(expect.objectContaining({ failure: { code: "SCHEDULE_OPERATION_FAILED", docs: "https://vitehub.dev/docs/schedule/diagnostics/schedule_operation_failed", fix: expect.stringContaining("error.cause"), why: "Schedule operation failed.", status: 500 }, ok: false }))
    expect(read).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(result)).not.toContain("private-password")
  })

  it("run a Static Schedule Definition from the installed registry and record the run", async () => {
    const effect = vi.fn()
    installRegistry({
      fail: async () => defineSchedule({ cron: "0 9 * * *", run: () => { throw new Error("Bearer abc.def.ghi rejected") } }),
      locked: async () => defineSchedule({ cron: "0 9 * * *", manual: false, run: effect }),
      sync: async () => ({ default: defineSchedule({ cron: "0 9 * * *", run: effect }) }),
    })

    const succeeded = await call("run", { name: "sync" })
    expect(succeeded).toMatchObject({ ok: true, output: { run: { completedAt: expect.any(String), id: expect.stringMatching(/^srun_manual_sync_/), scheduleId: "sync", startedAt: expect.any(String), status: "completed" } } })
    expect(effect).toHaveBeenCalledTimes(1)
    expect(await call("runs", { id: "sync" })).toMatchObject({ ok: true, output: { runs: [{ status: "completed" }] } })

    const failed = await call("run", { name: "fail" })
    expect(failed).toMatchObject({ ok: true, output: { run: { error: { message: "Bearer [redacted] rejected" }, status: "failed" } } })
    expect(JSON.stringify(failed)).not.toContain("abc.def.ghi")

    expect(await call("run", { name: "locked" })).toMatchObject({ failure: { code: "SCHEDULE_MANUAL_RUN_DISABLED", status: 403 }, ok: false })
    expect(await call("run", { name: "missing" })).toMatchObject({ failure: { code: "SCHEDULE_DEFINITION_NOT_FOUND", status: 404 }, ok: false })
    expect(effect).toHaveBeenCalledTimes(1)
  })

  it("run a manual Schedule as if it fired at a given time and record that time", async () => {
    const seen: Date[] = []
    installRegistry({ close: async () => defineSchedule({ cron: "59 23 * * *", manual: true, run: ({ scheduledAt }) => { seen.push(scheduledAt) } }) })

    const result = await call("run", { at: "2026-01-31T23:59:00+01:00", name: "close" })
    expect(result).toMatchObject({ ok: true, output: { run: { scheduledAt: "2026-01-31T22:59:00.000Z", status: "completed" } } })
    expect(seen.map(date => date.toISOString())).toEqual(["2026-01-31T22:59:00.000Z"])
    expect(await call("runs", { id: "close" })).toMatchObject({ ok: true, output: { runs: [{ id: expect.stringMatching(/^srun_manual_close_2026-01-31T22:59:00\.000Z_/), scheduledAt: "2026-01-31T22:59:00.000Z" }] } })
  })

  it.each(["2026-02-30T00:00:00Z", "2026-01-31T23:59:00", "2026-01-31", "tomorrow", "2026-01-31T24:00:00Z", ""])("reject the run time %j with a named error and run nothing", async (at) => {
    const effect = vi.fn()
    installRegistry({ close: async () => defineSchedule({ cron: "59 23 * * *", manual: true, run: effect }) })

    expect(await call("run", { at, name: "close" })).toMatchObject({ failure: { code: "SCHEDULE_INVALID_SCHEDULED_AT", fix: expect.stringContaining("2026-01-31T23:59:00Z"), status: 400 }, ok: false })
    expect(effect).not.toHaveBeenCalled()
    expect(await call("runs", { id: "close" })).toMatchObject({ ok: true, output: { runs: [] } })
  })

  it("do not run anything when Console invocation installed no registry", async () => {
    expect(await call("run", { name: "sync" })).toMatchObject({
      failure: { code: "SCHEDULE_DEFINITION_NOT_FOUND", fix: expect.stringContaining("console: { invoke: true }"), status: 404 },
      ok: false,
    })
  })

  it("let a read-only grant read runs but not run a Schedule", async () => {
    const effect = vi.fn()
    installRegistry({ sync: async () => defineSchedule({ cron: "0 9 * * *", manual: true, run: effect }) })
    const readOnly: OperationAccess = { mode: "cloudflare-access", sections: ["schedules:read"] }

    expect(await call("runs", { id: "sync" }, readOnly)).toMatchObject({ ok: true })
    expect(await call("attempts", { id: "srun_missing" }, readOnly)).toMatchObject({ failure: { code: "SCHEDULE_RUN_NOT_FOUND" }, ok: false })
    expect(await call("run", { name: "sync" }, readOnly)).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(await call("runs", { id: "sync" }, { mode: "cloudflare-access", sections: ["kv"] })).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(effect).not.toHaveBeenCalled()
    expect(await call("run", { name: "sync" }, { mode: "cloudflare-access", sections: ["schedules"] })).toMatchObject({ ok: true })
    expect(effect).toHaveBeenCalledTimes(1)
  })

  it("list the cron Schedules of an app that starts none, without a store", async () => {
    const unrelated = vi.fn(() => { throw new Error("do not load this Schedule") })
    setScheduleRuntimeRegistry({
      digest: unrelated,
      "pr-upkeep": unrelated,
    })
    registerProcessScheduleDefinitions(new Map([
      ["digest", { cron: "0 9 * * 1-5", timeZone: "Europe/Copenhagen" }],
      ["pr-upkeep", { cron: "*/15 * * * *" }],
    ]))
    const format = scheduleListFormatter()

    const listed = await call("list", {})
    expect(listed).toEqual(expect.objectContaining({
      ok: true,
      output: {
        definitions: [{ cron: "0 9 * * 1-5", name: "digest", timeZone: "Europe/Copenhagen" }, { cron: "*/15 * * * *", name: "pr-upkeep" }],
        schedules: [],
      },
    }))
    expect(listed.ok && format(listed.output)).toBe("SCHEDULE   CRON\ndigest     0 9 * * 1-5 (Europe/Copenhagen)\npr-upkeep  */15 * * * *\n")
    expect(await call("list", { name: "pr-upkeep" })).toMatchObject({ ok: true, output: { definitions: [{ name: "pr-upkeep" }], schedules: [] } })
    expect(unrelated).not.toHaveBeenCalled()
  })

  it("say that an app without Schedules has none", async () => {
    const format = scheduleListFormatter()
    const listed = await call("list", {})
    expect(listed).toEqual(expect.objectContaining({ ok: true, output: { definitions: [], schedules: [] } }))
    expect(listed.ok && format(listed.output)).toBe("No Schedules.\n")
  })

  it("only loads the requested Schedule when the host has no static timing for it", async () => {
    const unrelated = vi.fn(() => { throw new Error("do not load this Schedule") })
    setHostScheduleInventory({
      registry: { digest: async () => defineSchedule({ cron: "0 9 * * *", run: () => {} }), report: unrelated },
      timings: {},
    })
    expect(await call("list", { name: "digest" })).toEqual(expect.objectContaining({
      ok: true,
      output: { definitions: [{ cron: "0 9 * * *", name: "digest" }], schedules: [] },
    }))
    expect(unrelated).not.toHaveBeenCalled()
  })

  it("start, list, and cancel the Schedules that code starts", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-07T00:00:00Z"), toFake: ["Date"] })
    installInlineStartedSchedules({ reminder: async () => defineSchedule({ run: () => {} }) })

    const started = await call("start", { at: "2026-11-08T09:00:00Z", name: "reminder", payload: { text: "hi" } })
    expect(started).toMatchObject({ ok: true, output: { schedule: { at: "2026-11-08T09:00:00.000Z", name: "reminder", payload: { text: "hi" } } } })
    const id = (started as { output: { schedule: { id: string } } }).output.schedule.id
    const listed = await call("list", {})
    const format = scheduleListFormatter()
    expect(listed.ok && format(listed.output)).toContain(`${id}  reminder  once at 2026-11-08T09:00:00.000Z`)
    expect(format({ schedules: [{ at: "2026-11-08T09:00:00.000Z", createdAt: "2026-11-07T00:00:00.000Z", id, name: "reminder" }] }))
      .toContain(`${id}  reminder  once at 2026-11-08T09:00:00.000Z`)

    expect(await call("cancel", { id })).toMatchObject({ ok: true, output: { schedule: { id } } })
    expect(await call("list", { name: "reminder" })).toEqual(expect.objectContaining({ ok: true, output: { definitions: [], schedules: [] } }))
    expect(await call("cancel", { id })).toMatchObject({ failure: { code: "SCHEDULE_NOT_FOUND", status: 404 }, ok: false })
    expect(await call("start", { cron: "0 9 * * *", name: "daily" })).toMatchObject({ failure: { code: "SCHEDULE_NOT_STARTABLE", status: 404 }, ok: false })
  })
})
