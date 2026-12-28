import { readFile, symlink } from "node:fs/promises"
import { join, resolve } from "node:path"

import ts from "typescript"
import { expect, it } from "vitest"

import { writeScheduleTypes } from "../src/registry-types.ts"
import { hubSchedule } from "../src/vite.ts"
import { runPluginConfig, scheduleProject } from "./support/setup.ts"

it.each(["@vite-hub/schedule", "vite-hub/schedule"])("checks %s Schedule names through the generated registry", async (importBase) => {
  const root = await scheduleProject("vitehub-schedule-types-", {
    "package.json": '{"type":"module"}',
    "server/schedules/daily-report.ts": `import { defineSchedule } from ${JSON.stringify(importBase)}\nexport default defineSchedule({ cron: "0 8 * * *", run() {} })\n`,
    "server/schedules/reminder.ts": [
      `import { defineSchedule } from ${JSON.stringify(importBase)}`,
      'import type { StandardSchemaV1 } from "@standard-schema/spec"',
      'declare const schema: StandardSchemaV1<{ email: string, sendAt: string }, { email: string, sendAt: Date }>',
      "export default defineSchedule({ schema, run({ payload }) { const sendAt: Date = payload.sendAt; return [payload.email, sendAt] } })",
      "",
    ].join("\n"),
    "consumer.ts": [
      `import { useSchedule } from ${JSON.stringify(importBase)}`,
      'await useSchedule("daily-report").run()',
      'await useSchedule("reminder").start({ at: "2026-11-28T09:00:00Z", payload: { email: "a@b.c", sendAt: "2026-11-28T09:00:00Z" } })',
      '// @ts-expect-error The payload is the schema input, not its output.',
      'await useSchedule("reminder").start({ at: "2026-11-28T09:00:00Z", payload: { email: "a@b.c", sendAt: new Date() } })',
      '// @ts-expect-error The payload must match the schema input.',
      'await useSchedule("reminder").start({ at: "2026-11-28T09:00:00Z", payload: { name: "x" } })',
      '// @ts-expect-error A Schedule with cron takes no payload.',
      'await useSchedule("daily-report").run({ payload: { name: "x" } })',
      'await useSchedule("reminder").run()',
      '// @ts-expect-error A typo in a Schedule name.',
      'useSchedule("daily-reprot")',
      '// @ts-expect-error A typo in a Schedule name without cron.',
      'useSchedule("remindr")',
      'declare const name: string',
      'await useSchedule(name).run()',
      'await useSchedule(name).start({ at: "2026-11-28T09:00:00Z" })',
      'await useSchedule(name).cancel("sched_1")',
    ].join("\n"),
  })
  await symlink(resolve(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "dir")
  await writeScheduleTypes(root, [{ handler: join(root, "server/schedules/daily-report.ts"), name: "daily-report" }], [{ handler: join(root, "server/schedules/reminder.ts"), name: "reminder", startable: true }], importBase)
  const program = ts.createProgram([join(root, "consumer.ts"), join(root, ".vitehub/schedule.d.ts")], {
    allowImportingTsExtensions: true,
    module: ts.ModuleKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    types: [],
    paths: {
      "@vite-hub/schedule": [resolve(import.meta.dirname, "../dist/index.d.ts")],
      "vite-hub/schedule": [resolve(import.meta.dirname, "../../vite-hub/src/schedule.ts")],
    },
  })
  expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
}, 30_000)

it("writes the Schedule names when Vite loads the config", async () => {
  const root = await scheduleProject("vitehub-schedule-types-plugin-", {
    "server/schedules/daily-report.ts": "export default defineSchedule({ cron: '0 8 * * *', run() {} })\n",
    "server/schedules/reminder.ts": "export default defineSchedule({ run() {} })\n",
  })

  await runPluginConfig(hubSchedule(), { root }, "serve")

  expect(await readFile(join(root, ".vitehub/schedule.d.ts"), "utf8")).toBe([
    'import "@vite-hub/schedule"',
    'declare module "@vite-hub/schedule" {',
    "  interface ScheduleRegistryState {",
    "    generated: true",
    "  }",
    "  interface ScheduleRegistry {",
    '    "daily-report": typeof import("../server/schedules/daily-report.ts").default',
    '    "reminder": typeof import("../server/schedules/reminder.ts").default',
    "  }",
    "}",
    "",
  ].join("\n"))
})
