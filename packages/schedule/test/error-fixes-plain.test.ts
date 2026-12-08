import { expect, it } from "vitest"

import { scheduleErrorDiagnostics } from "../src/error-diagnostics.ts"

it("gives SCHEDULE_DEFINITION_EXPORT_INVALID a fix and its own docs page", () => {
  const error = scheduleErrorDiagnostics.SCHEDULE_DEFINITION_EXPORT_INVALID({ name: "daily-report" })
  expect(error.message).toBe("Schedule \"daily-report\" has no default export of defineSchedule() with a cron and a run function.")
  expect(error.fix).toContain("defineSchedule({ cron, run })")
  expect(error.docs).toBe("https://vitehub.dev/docs/schedule/diagnostics/schedule_definition_export_invalid")
})

it("gives SCHEDULE_CRON_UNSUPPORTED a fix that names the supported syntax", () => {
  const error = scheduleErrorDiagnostics.SCHEDULE_CRON_UNSUPPORTED({ cron: "0 0 ? * *", reason: "Failed to parse ?: ? is NaN.", where: "`defineSchedule()`" })
  expect(error.fix).toContain("`L` and `?` are not supported")
  expect(error.docs).toBe("https://vitehub.dev/docs/schedule/diagnostics/schedule_cron_unsupported")
})
