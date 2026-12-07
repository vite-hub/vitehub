import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { resolveConfig } from "vite"
import { expect, it } from "vitest"
import { vitehub } from "../src/index.ts"
import viteHubNuxtModule from "../src/nuxt.ts"

const exec = promisify(execFile)
const require = createRequire(import.meta.url)

it.each([
  ["cloudflare", "vite"], ["vercel", "vite"],
  ["cloudflare", "nuxt"], ["vercel", "nuxt"],
] as const)("generates public dispatch types with %s runtime adapters in %s", async (preset, framework) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-public-dispatch-"))
  try {
    const customScheduleRoot = preset === "vercel" && framework === "vite"
    const scheduleRoot = customScheduleRoot ? join(root, "jobs") : root
    await mkdir(join(root, "src"))
    if (customScheduleRoot) await mkdir(join(scheduleRoot, "server/schedules"), { recursive: true })
    await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), '{"name":"public-dispatch","type":"module"}')
    await writeFile(join(root, "src/welcome.queue.ts"), [
      'import { defineQueue } from "vite-hub/queue"',
      'export default defineQueue<{ email: string }>({ run: ({ payload }) => payload.email })',
    ].join("\n"))
    await writeFile(join(scheduleRoot, customScheduleRoot ? "server/schedules/report.ts" : "src/report.schedule.ts"), [
      'import { defineSchedule } from "vite-hub/schedule"',
      'export default defineSchedule({ cron: "0 9 * * *", handler: context => context.scheduledAt.toISOString() })',
    ].join("\n"))
    const options = {
      agent: false, auth: false, blob: false, database: false,
      env: false, host: preset, kv: false, queue: true, rateLimit: false,
      realtime: false, sandboxTask: false, schedule: customScheduleRoot ? { projectRoot: "./jobs" } : true, workflow: false, workspace: false,
    } as const
    if (framework === "nuxt") {
      const hooks: Array<(config: Record<string, unknown>) => Promise<void>> = []
      await viteHubNuxtModule(options, {
        hook(name: string, callback: (config: Record<string, unknown>) => Promise<void>) {
          if (name === "nitro:config") hooks.push(callback)
        },
        options: { buildDir: join(root, ".nuxt"), rootDir: root, serverDir: join(root, "src") },
      })
      expect(hooks).not.toHaveLength(0)
      const nitroConfig = {}
      for (const hook of hooks) await hook(nitroConfig)
    }
    else {
      await resolveConfig({ configFile: false, root, plugins: vitehub(options) }, "build")
    }
    const contents = await readFile(join(root, ".vitehub/queue.d.ts"), "utf8")
    expect(contents).toContain(`declare module "vite-hub/queue"`)
    expect(contents).not.toContain("_internal")
    const scheduleTypes = await readFile(join(scheduleRoot, ".vitehub/schedule.d.ts"), "utf8")
    expect(scheduleTypes).toContain(`declare module "vite-hub/schedule"`)
    expect(scheduleTypes).toContain(`"report": true`)
    await writeFile(join(root, "consumer.mts"), [
      'import { useQueue } from "vite-hub/queue"',
      'const [error] = await useQueue("welcome").send({ email: "ada@example.test" })',
      'if (error) error.code satisfies "QUEUE_DELAY_TOO_LONG" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_NETLIFY_SEND_REFUSED" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_PAYLOAD_INVALID" | "QUEUE_PROVIDER_FAILED" | "QUEUE_PROVIDER_INVALID_RESPONSE" | "QUEUE_TRANSACTION_DATABASE_MISMATCH" | "QUEUE_UNSUPPORTED_OPTION" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"',
      'await useQueue("welcome").send({ email: "ada@example.test" })',
      '// @ts-expect-error Queue payload comes from the generated public map.',
      'await useQueue("welcome").send({ count: 1 })',
      'import { runSchedule, startSchedule } from "vite-hub/schedule"',
      'await runSchedule("report")',
      '// @ts-expect-error Schedule names come from the generated registry.',
      'await runSchedule("reprot")',
      '// @ts-expect-error A Static Schedule remains invalid even when there are no startable Definitions.',
      'await startSchedule("report", { at: new Date() })',
      'declare const scheduleName: string',
      'await startSchedule(scheduleName, { at: new Date() })',
    ].join("\n"))
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        allowImportingTsExtensions: true, module: "NodeNext", moduleResolution: "NodeNext",
        noEmit: true, skipLibCheck: true, strict: true, target: "ESNext", types: ["node"],
      },
      ...framework === "vite" ? { extends: "vite-hub/tsconfig" } : {},
      include: ["consumer.mts", "src/**/*.ts", framework === "nuxt" ? ".vitehub/*.d.ts" : ".vitehub/queue.d.ts"],
    }))
    const result = await exec(process.execPath, [require.resolve("typescript/lib/tsc.js"), "-p", join(root, "tsconfig.json")])
    expect(result.stdout).toBe("")
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}, 30_000)
