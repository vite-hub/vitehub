import { readFile, realpath, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { createNitro } from "nitro/builder"
import { nitro as nitroPlugin } from "nitro/vite"
import { createBuilder } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { NitroConfig } from "nitro/types"

import { createScheduleNitroConfig, hubSchedule } from "../src/vite.ts"
import { buildScheduleNitroApp } from "./support/nitro.ts"
import { scheduleProject } from "./support/setup.ts"

const runtimeImport = fileURLToPath(new URL("../dist/runtime/static.js", import.meta.url))
const scheduleGlobal = globalThis as typeof globalThis & {
  vitehubVercelScheduleRun?: { id: string, registered: boolean, scheduledAt: unknown }
  vitehubVercelScheduleRuns?: number
}

afterEach(() => {
  vi.unstubAllEnvs()
  delete scheduleGlobal.vitehubVercelScheduleRun
  delete scheduleGlobal.vitehubVercelScheduleRuns
})

async function createApp(prefix: string): Promise<string> {
  const root = await scheduleProject(prefix, {
    "package.json": "{\"type\":\"module\"}\n",
    "shared/registry.ts": [
      "const channels = new Set<object>()",
      "export function registerChannel(channel: object) { channels.add(channel) }",
      "export function isRegistered(channel: object) { return channels.has(channel) }",
      "",
    ].join("\n"),
    "shared/inbox.ts": "export const inboxChannel = { name: 'inbox' }\n",
    "register.ts": [
      "import { inboxChannel } from './shared/inbox.ts'",
      "import { registerChannel } from './shared/registry.ts'",
      "export default () => { registerChannel(inboxChannel) }",
      "",
    ].join("\n"),
    "server/schedules/poll.ts": [
      `import { defineSchedule } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/schedule")))}`,
      "import { inboxChannel } from '../../shared/inbox.ts'",
      "import { isRegistered } from '../../shared/registry.ts'",
      "export default defineSchedule({",
      "  cron: '*/5 * * * *',",
      "  run({ id, scheduledAt }) {",
      "    globalThis.vitehubVercelScheduleRun = { id, registered: isRegistered(inboxChannel), scheduledAt }",
      "    globalThis.vitehubVercelScheduleRuns = (globalThis.vitehubVercelScheduleRuns ?? 0) + 1",
      "  },",
      "})",
      "",
    ].join("\n"),
  })
  await symlink(fileURLToPath(new URL("../../../node_modules", import.meta.url)), join(root, "node_modules"), "dir")
  return root
}

async function buildVercelApp(root: string, integration: "nitro" | "vite", nitroOverrides: Partial<NitroConfig> = {}) {
  const scheduleOptions = {
    command: "build",
    nitro: { preset: "vercel" },
    nitroOwnsPaths: true,
    projectRoot: root,
    root,
    runtimeImport,
  } as Parameters<typeof createScheduleNitroConfig>[0]
  await buildScheduleNitroApp({
    integration,
    nitroOptions: {
      compatibilityDate: "2026-10-01",
      dev: false,
      logLevel: 0,
      plugins: [join(root, "register.ts")],
      preset: "vercel",
      rootDir: root,
      ...nitroOverrides,
    },
    root,
    scheduleOptions,
  })
  const output = join(root, ".vercel", "output")
  const vercelConfig = JSON.parse(await readFile(join(output, "config.json"), "utf8")) as { crons: Array<{ path: string, schedule: string }> }
  const serverFunction = join(output, "functions", "__server.func")
  const server = await import(pathToFileURL(join(serverFunction, "index.mjs")).href) as {
    default: { fetch: (request: Request) => Promise<Response> }
  }
  return {
    crons: vercelConfig.crons,
    output,
    serverFunction,
    wake: (path: string, authorization?: string) => server.default.fetch(new Request(`https://app.vercel.app${path}`, {
      headers: authorization ? { authorization } : {},
      redirect: "manual",
    })),
  }
}

describe("Vercel cron jobs in a Nitro build", () => {
  it.each(["nitro", "vite"] as const)("runs the Schedule in the app's server function through %s", { timeout: 60_000 }, async (integration) => {
    const root = await createApp("vitehub-schedule-nitro-vercel-")
    const { crons, output, serverFunction, wake } = await buildVercelApp(root, integration)
    expect(crons).toEqual([{ path: "/api/vitehub/schedules/vercel/poll", schedule: "*/5 * * * *" }])
    expect(await realpath(join(output, "functions", "api", "vitehub", "schedules", "vercel", "poll.func"))).toBe(await realpath(serverFunction))

    const wakePoll = (authorization?: string) => wake("/api/vitehub/schedules/vercel/poll", authorization)
    vi.stubEnv("CRON_SECRET", undefined)
    const unconfigured = await wakePoll("Bearer cron-secret")
    expect(unconfigured.status).toBe(401)
    expect(await unconfigured.text()).toBe("Unauthorized. Set CRON_SECRET in the Vercel project to run Schedules.")
    vi.stubEnv("CRON_SECRET", "cron-secret")
    expect((await wakePoll("Bearer wrong")).status).toBe(401)
    expect(scheduleGlobal.vitehubVercelScheduleRun).toBeUndefined()

    expect((await wakePoll("Bearer cron-secret")).status).toBe(204)
    expect(scheduleGlobal.vitehubVercelScheduleRun).toMatchObject({ id: expect.stringMatching(/^srun_static_poll_/), registered: true })
    expect(scheduleGlobal.vitehubVercelScheduleRun?.scheduledAt).toBeInstanceOf(Date)
  })

  it("writes the cron path under the Nitro base URL and runs the Schedule there", { timeout: 60_000 }, async () => {
    const root = await createApp("vitehub-schedule-nitro-vercel-base-")
    const { crons, wake } = await buildVercelApp(root, "nitro", { baseURL: "/portal/" })
    expect(crons).toEqual([{ path: "/portal/api/vitehub/schedules/vercel/poll", schedule: "*/5 * * * *" }])

    vi.stubEnv("CRON_SECRET", "cron-secret")
    expect((await wake(crons[0]!.path, "Bearer cron-secret")).status).toBe(204)
    expect(scheduleGlobal.vitehubVercelScheduleRuns).toBe(1)
  })

  it("runs every wake when the app caches all routes", { timeout: 60_000 }, async () => {
    const root = await createApp("vitehub-schedule-nitro-vercel-cache-")
    const { crons, wake } = await buildVercelApp(root, "nitro", { routeRules: { "/**": { cache: { maxAge: 120 } } } })

    vi.stubEnv("CRON_SECRET", "cron-secret")
    expect((await wake(crons[0]!.path, "Bearer wrong")).status).toBe(401)
    expect(scheduleGlobal.vitehubVercelScheduleRuns).toBeUndefined()
    expect((await wake(crons[0]!.path, "Bearer cron-secret")).status).toBe(204)
    expect((await wake(crons[0]!.path, "Bearer cron-secret")).status).toBe(204)
    expect(scheduleGlobal.vitehubVercelScheduleRuns).toBe(2)
  })

  it("rejects a server Schedule and a root Schedule that share a Vercel cron path", { timeout: 60_000 }, async () => {
    const root = await createApp("vitehub-schedule-nitro-vercel-mixed-")
    const defineSchedule = `import { defineSchedule } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/schedule")))}`
    await writeFile(join(root, "server", "schedules", "foo.bar.ts"), `${defineSchedule}\nexport default defineSchedule({ cron: '0 * * * *', run() {} })\n`)
    await writeFile(join(root, "foo_bar.schedule.ts"), `${defineSchedule}\nexport default defineSchedule({ cron: '0 * * * *', run() {} })\n`)
    const buildApp = async () => await (await createBuilder({
      configFile: false,
      logLevel: "silent",
      plugins: [
        hubSchedule({ runtimeImport } as Parameters<typeof hubSchedule>[0]),
        nitroPlugin({ compatibilityDate: "2026-10-01", dev: false, logLevel: 0, preset: "vercel", rootDir: root }),
      ],
      root,
    })).buildApp()
    await expect(buildApp()).rejects.toMatchObject({ code: "SCHEDULE_R0005" })
  })

  it("rejects Schedules that share a Vercel cron path", async () => {
    const root = await scheduleProject("vitehub-schedule-nitro-vercel-names-", {
      "server/schedules/foo.bar.ts": "export default defineSchedule({ cron: '0 * * * *', run() {} })\n",
      "server/schedules/foo_bar.ts": "export default defineSchedule({ cron: '0 * * * *', run() {} })\n",
    })
    const config = await createScheduleNitroConfig({ command: "build", nitroOwnsPaths: true, root })
    expect(config).not.toBeNull()
    await expect(createNitro({
      compatibilityDate: "2026-10-01",
      dev: false,
      logLevel: 0,
      modules: config!.modules as NitroConfig["modules"],
      preset: "vercel",
      rootDir: root,
    })).rejects.toMatchObject({ code: "SCHEDULE_R0005" })
  })
})
