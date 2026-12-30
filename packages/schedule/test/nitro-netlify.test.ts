import { cp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { evlogBridgeKey } from "@vite-hub/internal/runtime/request-log"
import { createNitro } from "nitro/builder"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Nitro, NitroConfig, NitroModule } from "nitro/types"

import { createScheduleNitroConfig } from "../src/vite.ts"
import { buildScheduleNitroApp } from "./support/nitro.ts"
import { deferred, scheduleProject } from "./support/setup.ts"

const scheduleGlobal = globalThis as typeof globalThis & {
  vitehubNetlifyScheduleRun?: { id: string, nitroPlugin: unknown, scheduledAt: unknown }
  vitehubNetlifyNitroPlugin?: string
  vitehubNetlifyDrained?: unknown
  vitehubNetlifyStartup?: Promise<void>
}

afterEach(() => {
  vi.unstubAllEnvs()
  delete scheduleGlobal.vitehubNetlifyScheduleRun
  delete scheduleGlobal.vitehubNetlifyNitroPlugin
  delete scheduleGlobal.vitehubNetlifyDrained
  delete scheduleGlobal.vitehubNetlifyStartup
  Reflect.deleteProperty(globalThis, Symbol.for(evlogBridgeKey))
})

describe("Netlify scheduled functions in a Nitro build", () => {
  it.each([
    { integration: "nitro", layout: "legacy" },
    { integration: "vite", layout: "legacy" },
    { integration: "nitro", layout: "frameworks-api" },
    { integration: "vite", layout: "frameworks-api" },
  ] as const)("publishes the final server bundle and runs after Nitro's plugins through $integration ($layout)", { timeout: 60_000 }, async ({ integration, layout }) => {
    const startup = deferred()
    scheduleGlobal.vitehubNetlifyStartup = startup.promise
    const functionsSubdir = layout === "legacy" ? ".netlify/functions-internal" : ".netlify/v1/functions"
    const root = await scheduleProject("vitehub-schedule-nitro-netlify-", {
      [`${functionsSubdir}/vitehub-schedule-removed/vitehub-schedule-removed.mjs`]: "export const config = { schedule: '0 * * * *' }\n",
      "package.json": "{\"type\":\"module\"}\n",
      "configure.mjs": [
        "export default async () => {",
        "  await globalThis.vitehubNetlifyStartup",
        "  globalThis.vitehubNetlifyNitroPlugin = 'configured'",
        `  globalThis[Symbol.for(${JSON.stringify(evlogBridgeKey)})] = {`,
        "    createLogger: fields => ({ info() {}, emit: () => fields }),",
        "    async drain(event) {",
        "      await new Promise(resolve => setImmediate(resolve))",
        "      globalThis.vitehubNetlifyDrained = event.schedule",
        "    },",
        "  }",
        "}",
      ].join("\n"),
      "server/schedules/cleanup.ts": [
        `import { defineSchedule } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/schedule")))}`,
        "export default defineSchedule({",
        "  cron: '0 * * * *',",
        "  run({ id, scheduledAt }) {",
        "    globalThis.vitehubNetlifyScheduleRun = { id, nitroPlugin: globalThis.vitehubNetlifyNitroPlugin, scheduledAt }",
        "  },",
        "})",
        "",
      ].join("\n"),
    })
    const functionsDir = join(root, functionsSubdir)
    await symlink(fileURLToPath(new URL("../../../node_modules", import.meta.url)), join(root, "node_modules"), "dir")

    const scheduleOptions = {
      command: "build",
      cron: { cleanup: "0 0 * * *" },
      nitro: { preset: "netlify" },
      nitroOwnsPaths: true,
      projectRoot: root,
      root,
      runtimeImport: fileURLToPath(new URL("../dist/runtime/static.js", import.meta.url)),
    } as Parameters<typeof createScheduleNitroConfig>[0]
    let instance: Nitro | undefined
    const laterWriter: NitroModule = {
      name: "later-compiled-writer",
      setup(nitro) {
        instance = nitro
        nitro.hooks.hook("compiled", async () => {
          const migrations = join(nitro.options.output.serverDir, "migrations")
          await mkdir(migrations, { recursive: true })
          await writeFile(join(migrations, "0001.sql"), "CREATE TABLE scheduled_job (id integer);\n")
        })
      },
    }
    await buildScheduleNitroApp({
      extraModules: [laterWriter],
      extraPlugins: [{ name: "later-writer", nitro: laterWriter }],
      integration,
      nitroOptions: {
        compatibilityDate: "2026-10-01",
        dev: false,
        logLevel: 0,
        ...(layout === "legacy" ? { output: { dir: functionsDir } } : {}),
        plugins: [join(root, "configure.mjs")],
        preset: "netlify",
        rootDir: root,
      },
      root,
      scheduleOptions,
    })
    const nitro = instance!

    const functionName = "vitehub-schedule-cleanup"
    const functionDir = join(functionsDir, functionName)
    expect(functionsDir).toBe(resolve(nitro.options.output.dir))
    const functionSources = await readdir(functionsDir)
    expect(functionSources).toContain(functionName)
    expect(functionSources).not.toContain("vitehub-schedule-removed")
    await expect(readFile(join(nitro.options.output.serverDir, "migrations", "0001.sql"), "utf8")).resolves.toContain("CREATE TABLE")
    await expect(readFile(join(functionDir, "migrations", "0001.sql"), "utf8")).resolves.toContain("CREATE TABLE")
    const deployed = join(root, "deployed")
    await cp(functionDir, deployed, { recursive: true })
    await rm(join(root, ".netlify"), { force: true, recursive: true })
    await rm(join(root, "node_modules"))
    const scheduled = await import(pathToFileURL(join(deployed, `${functionName}.mjs`)).href) as {
      config: Record<string, unknown>
      default: (request: Request) => Promise<Response>
    }

    expect(typeof (await import(pathToFileURL(join(deployed, "main.mjs")).href) as { default: unknown }).default).toBe("function")
    expect(scheduled.config).toEqual({ includedFiles: ["**"], nodeBundler: "none", schedule: "0 0 * * *" })
    const response = scheduled.default(new Request("https://app.netlify.app/", { body: "{\"next_run\":\"\"}", method: "POST" }))
    setImmediate(startup.resolve)
    expect((await response).status).toBe(204)
    expect(scheduleGlobal.vitehubNetlifyScheduleRun).toMatchObject({ id: expect.stringMatching(/^srun_static_cleanup_/), nitroPlugin: "configured" })
    expect(scheduleGlobal.vitehubNetlifyScheduleRun?.scheduledAt).toBeInstanceOf(Date)
    expect(scheduleGlobal.vitehubNetlifyDrained).toMatchObject({ name: "cleanup", outcome: "success" })
  })

  it.each([
    { command: "build", preset: "node-server" },
    { command: "build", preset: "cloudflare_module" },
    { command: "build", preset: "netlify" },
    { command: "serve", preset: "netlify" },
  ] as const)("validates colliding names only for a resolved Netlify build ($command, $preset)", async ({ command, preset }) => {
    vi.stubEnv("NITRO_PRESET", undefined)
    vi.stubEnv("SERVER_PRESET", undefined)
    vi.stubEnv("VITEHUB_HOST", undefined)
    const root = await scheduleProject("vitehub-schedule-nitro-names-", {
      "server/schedules/foo.bar.ts": "export default defineSchedule({ cron: '0 * * * *', run() {} })\n",
      "server/schedules/foo_bar.ts": "export default defineSchedule({ cron: '0 * * * *', run() {} })\n",
    })
    const config = await createScheduleNitroConfig({ command, nitroOwnsPaths: true, root })
    expect(config).not.toBeNull()
    const create = () => createNitro({
      compatibilityDate: "2026-10-01",
      dev: command === "serve",
      logLevel: 0,
      modules: config!.modules as NitroConfig["modules"],
      preset,
      rootDir: root,
    })
    if (command === "build" && preset === "netlify") {
      await expect(create()).rejects.toMatchObject({ code: "SCHEDULE_R0006" })
    }
    else {
      const nitro = await create()
      await nitro.close()
    }
  })
})
