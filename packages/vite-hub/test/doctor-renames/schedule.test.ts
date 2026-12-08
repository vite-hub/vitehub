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
})
