import { runInNewContext } from "node:vm"

import { ViteHubError } from "@vite-hub/runtime"
import { describe, expect, it } from "vitest"

import { defineSchedule } from "../src/definition.ts"
import { scheduleErrorDiagnostics } from "../src/error-diagnostics.ts"
import { createScheduleError, invalidScheduleValueDetails } from "../src/errors.ts"
import { runScheduleErrors } from "../src/run-errors.ts"
import { createMemoryScheduleRunStore, executeSchedule } from "../src/runtime.ts"
import { runScheduleFrom } from "../src/runtime/execute.ts"
import { runScheduleNow } from "../src/runtime/operations.ts"
import { installProcessScheduleRuntime } from "../src/runtime/process.ts"
import { normalizeScheduleRuntimeError } from "../src/runtime/static.ts"
import { createScheduleNitroConfig } from "../src/vite.ts"
import { tempRoot } from "./support/temp-root.ts"

const messageCodes = [
  "SCHEDULE_B0001", "SCHEDULE_B0002", "SCHEDULE_B0003", "SCHEDULE_B0004",
  "SCHEDULE_B0005", "SCHEDULE_B0006", "SCHEDULE_B0007", "SCHEDULE_B0008",
  "SCHEDULE_C0001", "SCHEDULE_C0002", "SCHEDULE_C0003", "SCHEDULE_C0004",
  "SCHEDULE_C0005", "SCHEDULE_C0006",
  "SCHEDULE_R0003", "SCHEDULE_R0004", "SCHEDULE_R0005", "SCHEDULE_R0006",
  "SCHEDULE_R0022", "SCHEDULE_R0023", "SCHEDULE_R0024", "SCHEDULE_R0025",
  "SCHEDULE_R0026", "SCHEDULE_R0027", "SCHEDULE_R0028", "SCHEDULE_R0030",
  "SCHEDULE_R0031", "SCHEDULE_R0032", "SCHEDULE_R0033", "SCHEDULE_R0034",
  "SCHEDULE_R0035",
] as const

const emptyRoot = () => tempRoot("vitehub-schedule-error-fixes-")

describe("Schedule errors", () => {
  it("uses the shared ViteHub error contract", () => {
    const cause = new Error("private-provider-cause")
    const error = createScheduleError("SCHEDULE_DEFINITION_NOT_FOUND", { cause, requestId: "request-1" })

    expect(error).toBeInstanceOf(ViteHubError)
    expect(error.cause).toBe(cause)
    expect(error.toJSON()).toEqual({
      code: "SCHEDULE_DEFINITION_NOT_FOUND",
      message: "Static Schedule Definition was not found.",
      name: "ViteHubError",
      requestId: "request-1",
    })
    expect(JSON.stringify(error)).not.toContain("private-provider-cause")
  })

  it.each([
    [() => runScheduleFrom({}, "private-name-value"), "SCHEDULE_DEFINITION_NOT_FOUND"],
    [() => executeSchedule({ definition: { cron: "0 9 * * *", run: () => {} }, scheduleId: "report", scheduledAt: "private-date-value" as never, target: "report" }), "SCHEDULE_INVALID_SCHEDULED_AT"],
  ])("returns ViteHubError code %s", async (run, code) => {
    const error = await Promise.resolve().then(run).then(() => undefined, cause => cause)
    expect(error).toBeInstanceOf(ViteHubError)
    expect(error).toMatchObject({ code, name: "ViteHubError" })
    expect(JSON.stringify(error)).not.toMatch(/private-name-value|private-date-value/)
  })

  it("classifies a cross-realm Date as a date in error details", () => {
    const value = runInNewContext("new Date('2026-01-02T03:04:05.000Z')")
    expect(invalidScheduleValueDetails("scheduledAt", value)).toEqual({ field: "scheduledAt", valueType: "date" })
  })

  it("gives every Schedule diagnostic code a fix and its own docs page", () => {
    const diagnostics = [
      ...messageCodes.map(code => [code, scheduleErrorDiagnostics[code]({ message: "m" })] as const),
      ["SCHEDULE_DEFINITION_NOT_FOUND", runScheduleErrors.SCHEDULE_DEFINITION_NOT_FOUND({ name: "report" })] as const,
      ["SCHEDULE_OPERATION_FAILED", scheduleErrorDiagnostics.SCHEDULE_OPERATION_FAILED()] as const,
      ["SCHEDULE_RUN_NOT_FOUND", scheduleErrorDiagnostics.SCHEDULE_RUN_NOT_FOUND()] as const,
      ["SCHEDULE_DEFINITION_EXPORT_INVALID", scheduleErrorDiagnostics.SCHEDULE_DEFINITION_EXPORT_INVALID({ name: "daily-report" })] as const,
      ["SCHEDULE_CRON_UNSUPPORTED", scheduleErrorDiagnostics.SCHEDULE_CRON_UNSUPPORTED({ cron: "0 0 ? * *", reason: "Failed to parse ?: ? is NaN.", where: "`defineSchedule()`" })] as const,
    ]
    for (const [code, error] of diagnostics) {
      expect(error.code, code).toBe(code)
      expect(error.message, code).toMatch(/\S/)
      expect(error.fix, code).toMatch(/\S/)
      expect(error.docs, code).toBe(`https://vitehub.dev/docs/schedule/diagnostics/${code.toLowerCase()}`)
    }
    const exportInvalid = scheduleErrorDiagnostics.SCHEDULE_DEFINITION_EXPORT_INVALID({ name: "daily-report" })
    expect(exportInvalid.message).toBe("Schedule \"daily-report\" has no default export of defineSchedule() with a cron and a run function.")
    expect(exportInvalid.fix).toContain("defineSchedule({ cron, run })")
    expect(scheduleErrorDiagnostics.SCHEDULE_CRON_UNSUPPORTED({ cron: "0 0 ? * *", reason: "bad", where: "`defineSchedule()`" }).fix).toContain("`L` and `?` are not supported")
  })

  it("gives actionable fixes on invalid definitions, build options, and runtime calls", async () => {
    expect(() => defineSchedule({ cron: "0 9 * *", run: () => {} })).toThrow(expect.objectContaining({
      code: "SCHEDULE_C0002",
      fix: expect.stringContaining("`cron` as five fields"),
      message: "`defineSchedule()` cron must be a five-field cron expression.",
    }))
    expect(() => defineSchedule({ cron: "0 9 * * *", run: () => {}, retry: 3 } as never)).toThrow(expect.objectContaining({
      code: "SCHEDULE_C0004",
      fix: expect.stringContaining("`cron`, `manual`, `retries`, `run`, `schema`, `timeZone`, and `timeout`"),
    }))

    const root = await emptyRoot()
    await expect(createScheduleNitroConfig({ command: "build", root, runtime: { catchUp: 3_600_000 as never, driver: "process" } }))
      .rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID", fix: expect.stringContaining("\"1h\"") })
    await expect(createScheduleNitroConfig({ command: "build", retention: "30 minutes", root, runtime: { driver: "process" } }))
      .rejects.toMatchObject({
        code: "SCHEDULE_RETENTION_TOO_SHORT",
        fix: expect.stringContaining("`runtime.catchUp`"),
        message: "Schedule `retention` is \"30 minutes\", which is zero or shorter than the 1h that catch-up and restart recovery read back.",
      })
    await expect(createScheduleNitroConfig({ command: "build", retention: "forever" as never, root, runtime: { driver: "process" } }))
      .rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    await expect(createScheduleNitroConfig({ command: "build", root, runtime: { driver: "cron" } as never }))
      .rejects.toMatchObject({ code: "SCHEDULE_B0001", fix: expect.stringContaining("`runtime: { driver: \"process\" }`") })

    await expect(runScheduleNow({ name: "report" }, {})).rejects.toMatchObject({
      code: "SCHEDULE_DEFINITION_NOT_FOUND",
      fix: expect.stringContaining("console: { invoke: true }"),
      status: 404,
    })
    await expect(installProcessScheduleRuntime({ leaseTtl: "0s" } as never)).rejects.toMatchObject({
      code: "SCHEDULE_R0024",
      fix: expect.stringContaining("`runtime.leaseTtl`"),
    })

    const store = createMemoryScheduleRunStore()
    const now = new Date()
    const run = { attemptCount: 0, createdAt: now, id: "srun_1", scheduleId: "daily", scheduledAt: now, status: "queued" as const, target: "daily", updatedAt: now }
    await store.createRun(run)
    await expect(async () => await store.createRun(run)).rejects.toMatchObject({ code: "SCHEDULE_R0031", fix: expect.stringContaining("`getRun(id)`") })
    expect(normalizeScheduleRuntimeError("boom")).toMatchObject({ cause: "boom", code: "SCHEDULE_R0035", fix: expect.stringContaining("`error.cause`") })
  })
})
