import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: schedule", () => {
  it("reports the removed Schedule functions, imported or auto-imported", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/imported.ts": lines(
        "import { cancelSchedule, getSchedule, listSchedules, runSchedule, startSchedule } from \"vite-hub/schedule\"",
        "export const run = () => runSchedule(\"report\")",
        "export const start = () => startSchedule(\"reminder\", { at: new Date() })",
        "export const get = () => getSchedule(\"sched_1\")",
        "export const list = () => listSchedules()",
        "export const cancel = () => cancelSchedule(\"sched_1\")",
      ),
      "server/api/auto.ts": "export const start = () => startSchedule(\"reminder\", { at: new Date() })\n",
    })).toEqual(Array(6).fill("VHUB0033"))
  })

  it("reports the removed handler and context fields of defineSchedule", async () => {
    const files = {
      "server/schedules/report.ts": lines(
        "import { defineSchedule } from \"vite-hub/schedule\"",
        "export const other = (context) => context.runId",
        "export default defineSchedule({",
        "  async handler(context) {",
        "    await send(context.idempotencyKey, context.scheduledAt)",
        "  },",
        "})",
      ),
      "server/schedules/digest.ts": lines(
        "import { defineSchedule } from \"vite-hub/schedule\"",
        "export default defineSchedule({ run: ({ attemptId, id }) => [attemptId, id] })",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(3).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Rename `handler` to `run`")
    expect(text).toContain("no longer has `idempotencyKey`")
    expect(text).toContain("no longer has `attemptId`")
  })

  it("reports the Schedule number durations and renamed duration options", async () => {
    const files = {
      "server/plugins/schedule.ts": lines(
        "import { installProcessScheduleRuntime } from \"@vite-hub/schedule/internal/runtime/process\"",
        "import { installOsSchedule } from \"vite-hub/schedule/os\"",
        "installProcessScheduleRuntime({ catchUpMs: 60000, interval: 1000, registry })",
        "installOsSchedule(\"report\", schedule, { command, randomDelay: 30 })",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("`installProcessScheduleRuntime()` no longer reads `catchUpMs`")
    expect(text).toContain("Rename `catchUpMs` to `catchUp`")
    expect(text).toContain("`installProcessScheduleRuntime()` no longer takes the number 1000")
    expect(text).toContain("`installOsSchedule()` no longer takes the number 30")
  })

  it("reports the nested runtime duration options of hubSchedule", async () => {
    const files = {
      "vite.config.ts": lines(
        "import { hubSchedule } from \"vite-hub/schedule/vite\"",
        "export default [hubSchedule({ runtime: { driver: \"process\", catchUpMs: 0, intervalMs: 1000, leaseTtlMs: 30000 } })]",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(3).fill("VHUB0033"))
  })
})
