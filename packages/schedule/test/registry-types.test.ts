import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import ts from "typescript"
import { expect, it } from "vitest"

import { writeScheduleTypes } from "../src/registry-types.ts"
import { hubSchedule } from "../src/vite.ts"

it.each(["@vite-hub/schedule", "vite-hub/schedule"])("checks %s Schedule names through the generated registry", async (importBase) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-schedule-types-"))
  try {
    await symlink(resolve(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    await writeScheduleTypes(root, [{ handler: join(root, "server/schedules/daily-report.ts"), name: "daily-report" }], [{ handler: join(root, "server/schedules/reminder.ts"), name: "reminder", startable: true }], importBase)
    const consumer = join(root, "consumer.ts")
    await writeFile(consumer, [
      `import { cancelSchedule, runSchedule, startSchedule } from ${JSON.stringify(importBase)}`,
      'await runSchedule("daily-report")',
      'await startSchedule("reminder", { at: "2026-11-28T09:00:00Z" })',
      '// @ts-expect-error A typo in a Static Schedule name.',
      'await runSchedule("daily-reprot")',
      '// @ts-expect-error A Schedule without cron does not run by name.',
      'await runSchedule("reminder")',
      '// @ts-expect-error A typo in a Schedule name without cron.',
      'await startSchedule("remindr", { at: "2026-11-28T09:00:00Z" })',
      '// @ts-expect-error A Static Schedule runs on its cron, so code does not start it.',
      'await startSchedule("daily-report", { at: "2026-11-28T09:00:00Z" })',
      'declare const name: string',
      'await runSchedule(name)',
      'await startSchedule(name, { at: "2026-11-28T09:00:00Z" })',
      'await cancelSchedule(name)',
    ].join("\n"))
    const program = ts.createProgram([consumer, join(root, ".vitehub/schedule.d.ts")], {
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
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}, 30_000)

it("writes the Schedule names when Vite loads the config", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-schedule-types-plugin-"))
  try {
    await mkdir(join(root, "server/schedules"), { recursive: true })
    await writeFile(join(root, "server/schedules/daily-report.ts"), "export default defineSchedule({ cron: '0 8 * * *', handler() {} })\n")
    await writeFile(join(root, "server/schedules/reminder.ts"), "export default defineSchedule({ handler() {} })\n")

    await (hubSchedule().config as (config: Record<string, unknown>, env: { command: "serve", mode: string }) => unknown)({ root }, { command: "serve", mode: "development" })

    expect(await readFile(join(root, ".vitehub/schedule.d.ts"), "utf8")).toBe([
      'import "@vite-hub/schedule"',
      'declare module "@vite-hub/schedule" {',
      "  interface ScheduleRegistryState {",
      "    generated: true",
      "  }",
      "  interface ScheduleRegistry {",
      '    "daily-report": true',
      '    "vitehub/started-schedules": true',
      "  }",
      "  interface StartableScheduleRegistry {",
      '    "reminder": true',
      "  }",
      "}",
      "",
    ].join("\n"))
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})
