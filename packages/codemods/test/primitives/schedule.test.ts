import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"
import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("schedule")

describe("primitives: schedule", () => {
  it("applies the Schedule table", async () => {
    const cwd = await createApp({
      "server/api/report.ts": [
        "import { runSchedule } from \"vite-hub/schedule\"",
        "export const run = () => runSchedule(\"report\")",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.followUps.map(followUp => followUp.message).join("\n")).toContain("`runSchedule` no longer exists in `vite-hub/schedule`")
  })

  it("renames handler and the removed context fields of the Schedule table", () => {
    const code = [
      "import { defineSchedule } from \"vite-hub/schedule\"",
      "export const a = defineSchedule({ cron: \"0 0 * * *\", async handler(context) { send(context.idempotencyKey, context.runId, context.scheduledAt, context.target) } })",
      "export const b = defineSchedule({ handler: ({ idempotencyKey, attemptId: attempt }) => idempotencyKey })",
      "export const c = (context) => context.runId",
      "",
    ].join("\n")
    const result = planRenames("a.ts", code, renames)
    expect(result?.after).toBe([
      "import { defineSchedule } from \"vite-hub/schedule\"",
      "export const a = defineSchedule({ cron: \"0 0 * * *\", async run(context) { send(context.idempotencyKey, context.id, context.scheduledAt, context.target) } })",
      "export const b = defineSchedule({ run: ({ idempotencyKey, attemptId: attempt }) => idempotencyKey })",
      "export const c = (context) => context.runId",
      "",
    ].join("\n"))
    const idempotencyKey = "The context of `defineSchedule({ run })` no longer has `idempotencyKey`. To keep the same dedupe key, build it from the Schedule name and `scheduledAt`, such as `` `schedule:report:${scheduledAt.toISOString()}` ``. `id` is the run ID, and each manual run gets a new one."
    expect(result?.followUps.map(followUp => followUp.message)).toEqual([
      idempotencyKey,
      "The context of `defineSchedule({ run })` no longer has `target`. Use the Schedule name, the file name under `server/schedules/`.",
      idempotencyKey,
      "The context of `defineSchedule({ run })` no longer has `attemptId`. Read `id` for the run and `attempt` for the attempt number, which starts at `1`.",
    ])
  })

  it("renames the duration options and turns numbers into strings", () => {
    const code = [
      "import { installProcessScheduleRuntime } from \"@vite-hub/schedule/internal/runtime/process\"",
      "import { installOsSchedule } from \"vite-hub/schedule/os\"",
      "installProcessScheduleRuntime({ catchUpMs: 3600000, intervalMs: 1000, leaseTtlMs: 90000, registry })",
      "installOsSchedule(\"report\", schedule, { command, randomDelaySeconds: 300 })",
      "",
    ].join("\n")
    const result = planRenames("a.ts", code, renames)
    expect(result?.after).toBe([
      "import { installProcessScheduleRuntime } from \"@vite-hub/schedule/internal/runtime/process\"",
      "import { installOsSchedule } from \"vite-hub/schedule/os\"",
      "installProcessScheduleRuntime({ catchUp: \"1h\", interval: \"1s\", leaseTtl: \"90s\", registry })",
      "installOsSchedule(\"report\", schedule, { command, randomDelay: \"5m\" })",
      "",
    ].join("\n"))
  })

  it("renames the nested runtime duration options of hubSchedule", () => {
    const code = [
      "import { hubSchedule } from \"vite-hub/schedule/vite\"",
      "export default [hubSchedule({ runtime: { driver: \"process\", catchUpMs: 0, intervalMs: 1000, leaseTtlMs: 30000 } })]",
      "",
    ].join("\n")
    expect(planRenames("vite.config.ts", code, renames)?.after).toBe([
      "import { hubSchedule } from \"vite-hub/schedule/vite\"",
      "export default [hubSchedule({ runtime: { driver: \"process\", catchUp: \"0s\", interval: \"1s\", leaseTtl: \"30s\" } })]",
      "",
    ].join("\n"))
  })
})
