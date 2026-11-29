import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { build, createNitro, prepare } from "nitro/builder"
import { nitro as nitroPlugin } from "nitro/vite"
import { createBuilder } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { NitroConfig } from "nitro/types"

import { createScheduleNitroConfig, hubSchedule } from "../src/vite.ts"

const roots: string[] = []
const scheduleGlobal = globalThis as typeof globalThis & {
  vitehubVercelScheduleRun?: { cron: string, registered: boolean, scheduledAt: unknown }
  vitehubVercelScheduleRuns?: number
}

afterEach(async () => {
  vi.unstubAllEnvs()
  delete scheduleGlobal.vitehubVercelScheduleRun
  delete scheduleGlobal.vitehubVercelScheduleRuns
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createApp(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  await mkdir(join(root, "server", "schedules"), { recursive: true })
  await mkdir(join(root, "shared"), { recursive: true })
  await writeFile(join(root, "package.json"), "{\"type\":\"module\"}\n")
  await symlink(fileURLToPath(new URL("../../../node_modules", import.meta.url)), join(root, "node_modules"), "dir")
  await writeFile(join(root, "shared", "registry.ts"), [
    "const channels = new Set<object>()",
    "export function registerChannel(channel: object) { channels.add(channel) }",
    "export function isRegistered(channel: object) { return channels.has(channel) }",
    "",
  ].join("\n"))
  await writeFile(join(root, "shared", "inbox.ts"), "export const inboxChannel = { name: 'inbox' }\n")
  await writeFile(join(root, "register.ts"), [
    "import { inboxChannel } from './shared/inbox.ts'",
    "import { registerChannel } from './shared/registry.ts'",
    "export default () => { registerChannel(inboxChannel) }",
    "",
  ].join("\n"))
  await writeFile(join(root, "server", "schedules", "poll.ts"), [
    `import { defineSchedule } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/schedule")))}`,
    "import { inboxChannel } from '../../shared/inbox.ts'",
    "import { isRegistered } from '../../shared/registry.ts'",
    "export default defineSchedule({",
    "  cron: '*/5 * * * *',",
    "  handler({ cron, scheduledAt }) {",
    "    globalThis.vitehubVercelScheduleRun = { cron, registered: isRegistered(inboxChannel), scheduledAt }",
    "    globalThis.vitehubVercelScheduleRuns = (globalThis.vitehubVercelScheduleRuns ?? 0) + 1",
    "  },",
    "})",
    "",
  ].join("\n"))
  return root
}

describe("Vercel cron jobs in a Nitro build", () => {
  it.each(["nitro", "vite"] as const)("runs the Schedule in the app's server function through %s", { timeout: 60_000 }, async (integration) => {
    const root = await createApp("vitehub-schedule-nitro-vercel-")
    const scheduleOptions = {
      command: "build",
      nitro: { preset: "vercel" },
      nitroOwnsPaths: true,
      projectRoot: root,
      root,
      runtimeImport: fileURLToPath(new URL("../dist/runtime/static.js", import.meta.url)),
    } as Parameters<typeof createScheduleNitroConfig>[0]
    const nitroOptions: NitroConfig = {
      compatibilityDate: "2026-10-01",
      dev: false,
      logLevel: 0,
      plugins: [join(root, "register.ts")],
      preset: "vercel",
      rootDir: root,
    }
    if (integration === "vite") {
      const builder = await createBuilder({
        configFile: false,
        logLevel: "silent",
        plugins: [hubSchedule(scheduleOptions), nitroPlugin(nitroOptions)],
        root,
      })
      await builder.buildApp()
    }
    else {
      const config = await createScheduleNitroConfig(scheduleOptions)
      expect(config).not.toBeNull()
      const nitro = await createNitro({
        ...nitroOptions,
        // SAFETY: createScheduleNitroConfig() returns Nitro module paths and plugin paths.
        modules: config!.modules as NonNullable<NitroConfig["modules"]>,
        plugins: [...config!.plugins as string[], ...nitroOptions.plugins!],
      })
      try {
        await prepare(nitro)
        await build(nitro)
      }
      finally {
        await nitro.close()
      }
    }

    const output = join(root, ".vercel", "output")
    const vercelConfig = JSON.parse(await readFile(join(output, "config.json"), "utf8")) as { crons?: unknown }
    expect(vercelConfig.crons).toEqual([{ path: "/api/vitehub/schedules/vercel/poll", schedule: "*/5 * * * *" }])
    const serverFunction = join(output, "functions", "__server.func")
    expect(await realpath(join(output, "functions", "api", "vitehub", "schedules", "vercel", "poll.func"))).toBe(await realpath(serverFunction))

    const server = await import(pathToFileURL(join(serverFunction, "index.mjs")).href) as {
      default: { fetch: (request: Request) => Promise<Response> }
    }
    const wake = (authorization?: string) => server.default.fetch(new Request("https://app.vercel.app/api/vitehub/schedules/vercel/poll", {
      headers: authorization ? { authorization } : {},
    }))

    vi.stubEnv("CRON_SECRET", undefined)
    const unconfigured = await wake("Bearer cron-secret")
    expect(unconfigured.status).toBe(401)
    expect(await unconfigured.text()).toBe("Unauthorized. Set CRON_SECRET in the Vercel project to run Schedules.")
    vi.stubEnv("CRON_SECRET", "cron-secret")
    expect((await wake("Bearer wrong")).status).toBe(401)
    expect(scheduleGlobal.vitehubVercelScheduleRun).toBeUndefined()

    expect((await wake("Bearer cron-secret")).status).toBe(204)
    expect(scheduleGlobal.vitehubVercelScheduleRun).toMatchObject({ cron: "*/5 * * * *", registered: true })
    expect(scheduleGlobal.vitehubVercelScheduleRun?.scheduledAt).toBeInstanceOf(Date)
  })

  async function buildWithNitro(root: string, nitroOptions: Partial<NitroConfig>) {
    const config = await createScheduleNitroConfig({
      command: "build",
      nitro: { preset: "vercel" },
      nitroOwnsPaths: true,
      projectRoot: root,
      root,
      runtimeImport: fileURLToPath(new URL("../dist/runtime/static.js", import.meta.url)),
    } as Parameters<typeof createScheduleNitroConfig>[0])
    expect(config).not.toBeNull()
    const nitro = await createNitro({
      compatibilityDate: "2026-10-01",
      dev: false,
      logLevel: 0,
      ...nitroOptions,
      // SAFETY: createScheduleNitroConfig() returns Nitro module paths and plugin paths.
      modules: config!.modules as NonNullable<NitroConfig["modules"]>,
      plugins: [...config!.plugins as string[], join(root, "register.ts")],
      preset: "vercel",
      rootDir: root,
    })
    try {
      await prepare(nitro)
      await build(nitro)
    }
    finally {
      await nitro.close()
    }
    const output = join(root, ".vercel", "output")
    const vercelConfig = JSON.parse(await readFile(join(output, "config.json"), "utf8")) as { crons: Array<{ path: string, schedule: string }> }
    const server = await import(pathToFileURL(join(output, "functions", "__server.func", "index.mjs")).href) as {
      default: { fetch: (request: Request) => Promise<Response> }
    }
    return {
      crons: vercelConfig.crons,
      wake: (path: string, authorization: string) => server.default.fetch(new Request(`https://app.vercel.app${path}`, {
        headers: { authorization },
        redirect: "manual",
      })),
    }
  }

  it("writes the cron path under the Nitro base URL and runs the Schedule there", { timeout: 60_000 }, async () => {
    const root = await createApp("vitehub-schedule-nitro-vercel-base-")
    const { crons, wake } = await buildWithNitro(root, { baseURL: "/portal/" })
    expect(crons).toEqual([{ path: "/portal/api/vitehub/schedules/vercel/poll", schedule: "*/5 * * * *" }])

    vi.stubEnv("CRON_SECRET", "cron-secret")
    expect((await wake(crons[0]!.path, "Bearer cron-secret")).status).toBe(204)
    expect(scheduleGlobal.vitehubVercelScheduleRuns).toBe(1)
  })

  it("runs every wake when the app caches all routes", { timeout: 60_000 }, async () => {
    const root = await createApp("vitehub-schedule-nitro-vercel-cache-")
    const { crons, wake } = await buildWithNitro(root, { routeRules: { "/**": { cache: { maxAge: 120 } } } })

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
    await writeFile(join(root, "server", "schedules", "foo.bar.ts"), `${defineSchedule}\nexport default defineSchedule({ cron: '0 * * * *', handler() {} })\n`)
    await writeFile(join(root, "foo_bar.schedule.ts"), `${defineSchedule}\nexport default defineSchedule({ cron: '0 * * * *', handler() {} })\n`)
    const buildApp = async () => await (await createBuilder({
      configFile: false,
      logLevel: "silent",
      plugins: [
        hubSchedule({ runtimeImport: fileURLToPath(new URL("../dist/runtime/static.js", import.meta.url)) } as Parameters<typeof hubSchedule>[0]),
        nitroPlugin({ compatibilityDate: "2026-10-01", dev: false, logLevel: 0, preset: "vercel", rootDir: root }),
      ],
      root,
    })).buildApp()
    await expect(buildApp()).rejects.toMatchObject({ code: "SCHEDULE_R0005" })
  })

  it("rejects Schedules that share a Vercel cron path", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-schedule-nitro-vercel-names-"))
    roots.push(root)
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    for (const name of ["foo.bar", "foo_bar"]) {
      await writeFile(join(root, "server", "schedules", `${name}.ts`), "export default defineSchedule({ cron: '0 * * * *', handler() {} })\n")
    }
    const config = await createScheduleNitroConfig({ command: "build", nitroOwnsPaths: true, root })
    expect(config).not.toBeNull()
    await expect(createNitro({
      compatibilityDate: "2026-10-01",
      dev: false,
      logLevel: 0,
      // SAFETY: createScheduleNitroConfig() returns Nitro module paths.
      modules: config!.modules as NitroConfig["modules"],
      preset: "vercel",
      rootDir: root,
    })).rejects.toMatchObject({ code: "SCHEDULE_R0005" })
  })
})
