import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { afterAll, describe, expect, it, vi } from "vitest"
import { createServer } from "vite"

import { contributeProviderDeploymentOutput, createDefaultCloudflareOutputRoot, createDefaultNetlifyOutputRoot, createDefaultVercelOutputRoot, finalizeProviderDeploymentOutputs, useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import { VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { defineSchedule } from "../src/definition.ts"
import { executeCloudflareStaticSchedules } from "../src/runtime/static.ts"
import { createScheduleNitroConfig, hubSchedule } from "../src/vite.ts"

const temporaryDirectories: string[] = []

afterAll(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

async function temporaryDirectory(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

async function runProviderOutputHooks(plugin: ReturnType<typeof hubSchedule>) {
  if (typeof plugin.buildEnd !== "function") throw new TypeError("Expected hubSchedule buildEnd hook")
  await plugin.buildEnd.call({} as never)
  if (!plugin.closeBundle || typeof plugin.closeBundle === "function") throw new TypeError("Expected hubSchedule closeBundle object hook")
  await (plugin.closeBundle as { handler: (this: never) => Promise<void> }).handler.call({} as never)
}

function hookHandler<T>(hook: unknown): T {
  const handler: unknown = typeof hook === "function" ? hook : Reflect.get(Object(hook), "handler")
  if (typeof handler !== "function") throw new TypeError("Expected a Vite hook.")
  return handler as T
}

function resolveScheduleRegistry(plugin: ReturnType<typeof hubSchedule>) {
  return hookHandler<(id: string) => unknown>(plugin.resolveId)("#vitehub/schedule/registry")
}

async function loadScheduleRegistry(plugin: ReturnType<typeof hubSchedule>) {
  return await hookHandler<(id: string) => string | Promise<string>>(plugin.load)("\0#vitehub/schedule/registry")
}

async function resolvePluginConfig(plugin: ReturnType<typeof hubSchedule>, root: string) {
  await (plugin.configResolved as (config: { root: string }) => Promise<void>)({ root })
}

function ownRuntime(path: string) {
  return fileURLToPath(new URL(`../dist/${path}.js`, import.meta.url))
}

describe("Vite schedule integration", () => {
  it("fails the build when a Definition without cron has no Workflow plugin to run it", async () => {
    const root = await temporaryDirectory("vitehub-schedule-workflow-missing-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "reminder.ts"), "export default defineSchedule({ run: () => undefined })\n")
    const config = hookHandler<(config: object, env: object) => Promise<unknown>>(hubSchedule().config)

    await expect(config({ root }, { command: "build", mode: "production" })).rejects.toMatchObject({ code: "SCHEDULE_WORKFLOW_MISSING" })
    await expect(config({ plugins: [[{ name: "@vite-hub/workflow/vite" }]], root }, { command: "build", mode: "production" })).resolves.not.toThrow()
    await expect(config({ root }, { command: "serve", mode: "development" })).resolves.not.toThrow()
  })

  it("keeps cron Definitions when a host opts out of timers", async () => {
    const root = await temporaryDirectory("vitehub-schedule-cron-only-")
    const schedules = join(root, "server", "schedules")
    await mkdir(schedules, { recursive: true })
    await writeFile(join(schedules, "reminder.ts"), "export default defineSchedule({ run() {} })\n")
    await writeFile(join(schedules, "daily.ts"), 'export default defineSchedule({ cron: "0 8 * * *", run() {} })\n')
    const plugin = hubSchedule({ timers: false })
    const config = hookHandler<(config: object, env: object) => Promise<unknown>>(plugin.config)
    await config({ root }, { command: "build", mode: "production" })

    const types = await readFile(join(root, ".vitehub/schedule.d.ts"), "utf8")
    expect(types).toContain('"daily"')
    expect(types).not.toContain('"reminder"')
    expect(existsSync(join(root, ".vitehub/nitro/schedule/started-registry.js"))).toBe(false)
  })

  it("uses current Definitions to explain unavailable manual runs", async () => {
    const root = await temporaryDirectory("vitehub-schedule-run-diagnostic-")
    const schedules = join(root, "server", "schedules")
    const nightly = join(schedules, "nightly.ts")
    const renamed = join(schedules, "renamed.ts")
    const wakeName = "vitehub/started-schedules"
    await mkdir(join(schedules, "vitehub"), { recursive: true })
    const definition = (manual: boolean) => `export default { cron: "0 8 * * *", run() {}, options: { manual: ${manual} } }`
    await writeFile(nightly, definition(false))
    await writeFile(join(schedules, "report.ts"), definition(true))
    await writeFile(join(schedules, `${wakeName}.ts`), definition(false))

    const server = await createServer({
      appType: "custom",
      configFile: false,
      logLevel: "silent",
      plugins: [hubSchedule({ providerOutput: false })],
      root,
      server: { middlewareMode: true, watch: null },
    })
    try {
      const { scheduleOperations } = await server.ssrLoadModule(ownRuntime("operations")) as typeof import("../src/operations.ts")
      const state = await server.ssrLoadModule(ownRuntime("runtime/state")) as typeof import("../src/runtime/state.ts")
      const { default: registry } = await server.ssrLoadModule("#vitehub/schedule/registry") as typeof import("#vitehub/schedule/registry")
      state.setHostScheduleInventory({ registry, timings: {} })
      const scheduleRun = scheduleOperations.find(operation => operation.name === "schedule.run")
      const run = async (name: string) => await Promise.resolve(scheduleRun?.run({ name }, { app: { access: { mode: "local", sections: "all" }, user: null }, caller: "cli" } as never)).then(
        () => ({ ok: true }),
        (error: unknown) => ({ ok: false, ...Object(Reflect.get(Object(error), "failure")) }),
      )
      const disabled = { code: "SCHEDULE_MANUAL_RUN_DISABLED", fix: expect.stringContaining("manual: false"), ok: false, status: 403 }
      const notFound = { code: "SCHEDULE_DEFINITION_NOT_FOUND", ok: false, status: 404 }

      await expect(run("nightly")).resolves.toMatchObject(disabled)
      await expect(run("report")).resolves.toMatchObject(notFound)
      await expect(run(wakeName)).resolves.toMatchObject(disabled)

      await rename(nightly, renamed)
      server.watcher.emit("unlink", nightly)
      server.watcher.emit("add", renamed)
      await expect.poll(() => run("renamed")).toMatchObject(disabled)
      await expect(run("nightly")).resolves.toMatchObject(notFound)
    }
    finally {
      await server.close()
    }
  })

  it("serializes shared Provider Output finalization", () => {
    expect(hubSchedule().closeBundle).toMatchObject({ order: "post", sequential: true })
  })

  it("collects provider import aliases without a Workflow plugin", async () => {
    const root = await temporaryDirectory("vitehub-schedule-provider-aliases-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })\n", "utf8")
    const getImportAliases = vi.fn(async () => ({}))
    const plugin = hubSchedule({ providerOutput: "standalone" })

    await (plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => unknown)({ root }, { command: "build", mode: "production" })
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist" },
      command: "build",
      plugins: [{ vitehub: { providerOutput: { getImportAliases } } }],
      resolve: { alias: [] },
      root,
    })
    await (plugin.buildEnd as (this: never) => Promise<void>).call({} as never)
    expect(getImportAliases).toHaveBeenCalledOnce()
    await (plugin.closeBundle as { handler: (this: never) => Promise<void> }).handler.call({} as never)

    expect(getImportAliases).toHaveBeenCalledOnce()
  })

  it("bundles aliased helpers without retaining unrelated output in a workspace", async () => {
    const workspace = await temporaryDirectory("vitehub-schedule-aliased-output-")
    const root = join(workspace, "apps", "web")
    const helperDir = join(root, "server", "lib", "dist")
    const scheduleDir = join(root, "server", "schedules")
    const earlier = join(root, ".vitehub", "schedule-generations", "earlier", "sources")
    const output = join(root, ".output")
    await Promise.all([helperDir, scheduleDir, earlier, output].map(directory => mkdir(directory, { recursive: true })))
    await Promise.all([
      writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n"),
      writeFile(join(root, "package.json"), '{"type":"module"}\n'),
      writeFile(join(helperDir, "report.mjs"), "export const report = () => 'aliased-report'\n"),
      writeFile(join(helperDir, "unused.mjs"), "export const unused = true\n"),
      writeFile(join(earlier, "old.mjs"), "export default {}\n"),
      writeFile(join(output, "old.mjs"), "export default {}\n"),
      writeFile(join(scheduleDir, "cleanup.ts"), [
        "import { defineSchedule } from '@vite-hub/schedule'",
        "import { report } from '@app/server/lib/dist/report.mjs'",
        "export default defineSchedule({ cron: '0 0 * * *', run: report })",
      ].join("\n")),
    ])
    const plugin = hubSchedule({ providerOutput: "standalone" })
    await hookHandler<(config: object, env: object) => unknown>(plugin.config)({ root }, { command: "build", mode: "production" })
    await hookHandler<(config: object) => Promise<void>>(plugin.configResolved)({
      build: { outDir: "dist" },
      command: "build",
      resolve: { alias: [{ find: "@app", replacement: root }] },
      root,
    })
    await runProviderOutputHooks(plugin)

    const entry = join(createDefaultVercelOutputRoot(root), "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs")
    await expect(readFile(entry, "utf8")).resolves.toContain("aliased-report")
    const retained = await readdir(join(root, ".vitehub", "schedule", "sources"), { recursive: true })
    expect(retained.some(file => file.endsWith("report.mjs"))).toBe(true)
    expect(retained.filter(file => /(?:^|[/\\])(?:\.vitehub|\.output|unused\.mjs)(?:$|[/\\])/.test(file))).toEqual([])
  })

  it("does not collect provider import aliases when no Schedule needs provider functions", async () => {
    const root = await temporaryDirectory("vitehub-schedule-provider-aliases-")
    const getImportAliases = vi.fn(async () => ({}))
    const plugin = hubSchedule()

    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist" },
      command: "build",
      plugins: [{ vitehub: { providerOutput: { getImportAliases } } }],
      resolve: { alias: [] },
      root,
    })
    await (plugin.buildEnd as (this: never) => Promise<void>).call({} as never)
    await (plugin.closeBundle as { handler: (this: never) => Promise<void> }).handler.call({} as never)

    expect(getImportAliases).not.toHaveBeenCalled()
  })

  it("runs before downstream framework integrations that consume Provider Output config", () => {
    const plugin = hubSchedule()

    expect(plugin.enforce).toBe("pre")
  })

  it("invalidates registries for updates under a forwarded server directory", async () => {
    const root = await temporaryDirectory("vitehub-schedule-hmr-")
    const serverDir = join(root, "backend")
    const plugin = hubSchedule()
    await (plugin.config as (config: Record<PropertyKey, unknown>, env: { command: "serve", mode: string }) => unknown)({
      [VITEHUB_SERVER_DIRS]: [serverDir],
      root,
    }, { command: "serve", mode: "development" })
    await resolvePluginConfig(plugin, root)
    const registry = {}
    const invalidateModule = vi.fn()

    const hotUpdate = hookHandler<(this: object, context: object) => void>(plugin.hotUpdate)
    hotUpdate.call({ environment: { config: { consumer: "client" }, moduleGraph: { getModuleById: () => registry, invalidateModule } } }, {
      file: join(serverDir, "schedules", "daily.ts"),
      server: { config: { root } },
    })

    expect(invalidateModule).toHaveBeenCalledWith(registry)
  })

  it("invalidates the registry in the Nitro environment graph", async () => {
    const root = await temporaryDirectory("vitehub-schedule-hmr-env-")
    const plugin = hubSchedule()
    await (plugin.config as (config: Record<PropertyKey, unknown>, env: { command: "serve", mode: string }) => unknown)({ root }, { command: "serve", mode: "development" })
    await resolvePluginConfig(plugin, root)
    const nitroRegistry = {}
    const invalidateNitroModule = vi.fn()
    const send = vi.fn()

    const hotUpdate = hookHandler<(this: object, context: object) => void>(plugin.hotUpdate)
    hotUpdate.call({
      environment: {
        config: { consumer: "server" },
        hot: { send },
        moduleGraph: { getModuleById: (id: string) => id === "\0#vitehub/schedule/registry" ? nitroRegistry : undefined, invalidateModule: invalidateNitroModule },
      },
    }, {
      file: join(root, "server", "schedules", "daily.ts"),
      server: { config: { root } },
    })

    expect(invalidateNitroModule).toHaveBeenCalledWith(nitroRegistry)
    expect(send).toHaveBeenCalledWith({ type: "full-reload" })
  })

  it("contributes discovered schedules to the in-flight Nitro config before framework plugins consume it", async () => {
    const root = await temporaryDirectory("vitehub-schedule-nitro-config-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "mirror.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '*/10 * * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const userConfig: Record<string, unknown> = {
      [VITEHUB_NITRO_CONFIG_CONTEXT]: true,
      root,
      nitro: {
        cloudflare: {
          wrangler: {
            triggers: { crons: ["0 0 * * *"] },
          },
        },
      },
    }
    const plugin = hubSchedule()
    const config = await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        cloudflare: {
          wrangler: {
            triggers: { crons: ["0 0 * * *", "*/10 * * * *"] },
          },
        },
        modules: [join(root, ".vitehub/nitro/schedule/module.mjs")],
        plugins: [join(root, ".vitehub/nitro/schedule/plugin.ts")],
      },
    })
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).resolves.toContain("cloudflare:scheduled")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).resolves.toContain("./provider-registry.js")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).resolves.toMatch(/[\\/]schedule[\\/](?:src|dist)[\\/]runtime[\\/]static\.(?:ts|js)"/)
    const moduleSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "module.mjs"), "utf8")
    expect(moduleSource).toContain("build:before")
    expect(moduleSource).toContain("dedupeCloudflareCrons")
    expect(moduleSource).toContain("\"*/10 * * * *\"")
    expect(moduleSource).not.toContain("import type")
    expect(moduleSource).not.toContain(": Nitro")
    expect(moduleSource).not.toContain(": void")
    expect(moduleSource).not.toContain("cron is string")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "provider-registry.js"), "utf8")).resolves.toContain("[\"mirror\"]: async () => import(")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "provider-registry.d.ts"), "utf8")).resolves.toContain("ScheduleRegistryDefinition")
  })

  it("installs started Schedules without a cron tick next to a time-zoned Static Definition", async () => {
    const root = await temporaryDirectory("vitehub-schedule-started-nitro-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "reminder.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ run: ({ payload }) => console.log(payload) })",
      "",
    ].join("\n"), "utf8")

    await writeFile(join(root, "server", "schedules", "daily.ts"), "export default defineSchedule({ cron: '0 8 * * *', timeZone: 'Europe/Madrid', run: () => {} })\n", "utf8")

    const userConfig: Record<string, unknown> = { [VITEHUB_NITRO_CONFIG_CONTEXT]: true, plugins: [{ name: "@vite-hub/workflow/vite" }], root }
    await (hubSchedule().config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )

    expect(userConfig).toMatchObject({ nitro: { cloudflare: { wrangler: { triggers: { crons: ["0 6,7 * * *"] } } } } })
    const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    expect(pluginSource).toContain(`import { installStartedSchedules } from ${JSON.stringify(ownRuntime("runtime"))}`)
    expect(pluginSource).toContain("installStartedSchedules({ registry: startedScheduleRegistry })")
    expect(pluginSource).not.toContain("StartedScheduleStore")
    expect(pluginSource).toContain('timeZoneCrons: {"daily":"0 6,7 * * *"}')
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "started-registry.js"), "utf8")).resolves.toContain("[\"reminder\"]: async () => import(")
    const providerRegistry = await readFile(join(root, ".vitehub", "nitro", "schedule", "provider-registry.js"), "utf8")
    expect(providerRegistry).not.toContain("started-schedules")
    expect(providerRegistry).not.toContain("[\"reminder\"]")
  })

  it("keeps the run retention of the Process Runtime and adds no started Schedule store", async () => {
    const root = await temporaryDirectory("vitehub-schedule-started-process-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "reminder.ts"), "export default defineSchedule({ run: () => {} })\n", "utf8")

    const userConfig: Record<string, unknown> = { plugins: [{ name: "@vite-hub/workflow/vite" }], root }
    await (hubSchedule({ retention: "7 days", runtime: { catchUp: "1h", driver: "process", prefix: "app:schedule" } }).config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )

    const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    expect(pluginSource).toContain(`const scheduleStoreOptions = { ...{\n  "prefix": "app:schedule",\n  "retention": "7 days"\n}, kvStore: scheduleKVStorage }`)
    expect(pluginSource).toContain("installStartedSchedules({ registry: startedScheduleRegistry })")
    expect(pluginSource).not.toContain("StartedScheduleStore")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "static-registry.js"), "utf8")).resolves.not.toContain("schedule-started")
  })

  it("installs an explicit Process Runtime through generated Nitro wiring", async () => {
    const root = await temporaryDirectory("vitehub-schedule-process-runtime-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "report.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '*/10 * * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const userConfig: Record<string, unknown> = { root }
    const plugin = hubSchedule({
      providerOutput: false,
      runtime: {
        concurrency: 2,
        driver: "process",
        interval: "5s",
        prefix: "brujula:schedule",
      },
    })
    const config = await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "serve", mode: "development" },
    )

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        plugins: [".vitehub/nitro/schedule/plugin.ts"],
      },
    })
    expect(userConfig).not.toHaveProperty("nitro.cloudflare")
    expect(userConfig).not.toHaveProperty("nitro.modules")

    const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    expect(pluginSource).toContain(`import { installProcessScheduleRuntime, onShutdown } from ${JSON.stringify(ownRuntime("runtime/process"))}`)
    expect(pluginSource).toContain(`import { createKVScheduleRunStore } from ${JSON.stringify(ownRuntime("runtime"))}`)
    expect(pluginSource).not.toContain("RuntimeScheduleStore")
    expect(pluginSource).not.toContain("from \"@vite-hub/kv\"")
    expect(pluginSource).toContain(`import { scheduleKVStorage } from ${JSON.stringify(ownRuntime("runtime/kv"))}`)
    expect(pluginSource).toContain("kvStore: scheduleKVStorage")
    expect(pluginSource).toContain("\"prefix\": \"brujula:schedule\"")
    expect(pluginSource).toContain("\"concurrency\": 2")
    expect(pluginSource).toContain("\"interval\": \"5s\"")
    expect(pluginSource).toContain("nitroApp.captureError")
    expect(pluginSource).not.toContain("hooks.hook('request'")
    expect(pluginSource).not.toContain("nitroApp.fetch")
    expect(pluginSource).toContain("if ('controller' in result) await result.controller.close()")
    expect(pluginSource).toContain("onShutdown(nitroApp, 'schedule', () => runtimeInstallation.then(async (result) => {")
    expect(pluginSource).not.toContain("SIGTERM")
    expect(pluginSource).not.toContain("setTimeout")
    expect(pluginSource).toContain("export default definePlugin((nitroApp) => {")
    expect(pluginSource).not.toContain("definePlugin(async")
    expect(pluginSource).not.toContain("runtime-registry.js")
    expect(pluginSource).toContain("staticScheduleRegistry from \"./static-registry.js\"")
    expect(pluginSource).toContain("registry: staticScheduleRegistry")
    expect(pluginSource).not.toContain("cloudflare:scheduled")
    const drainStart = pluginSource.indexOf("  onShutdown(nitroApp, 'schedule'")
    const drainEnd = pluginSource.indexOf("\n})", drainStart)
    const drainJavaScript = pluginSource.slice(drainStart, drainEnd)
    const closed = vi.fn(async () => {})
    const drains = new Map<string, () => Promise<void>>()
    new Function("onShutdown", "nitroApp", "runtimeInstallation", "captureRuntimeError", drainJavaScript)(
      (_app: unknown, name: string, drain: () => Promise<void>) => drains.set(name, drain),
      {},
      Promise.resolve({ controller: { close: closed } }),
      vi.fn(),
    )
    await drains.get("schedule")!()
    expect(closed).toHaveBeenCalledOnce()
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "runtime-registry.js"), "utf8")).rejects.toThrow()
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "static-registry.js"), "utf8")).resolves.toContain("server/schedules/report.ts")
    await resolvePluginConfig(plugin, root)
    expect(resolveScheduleRegistry(plugin)).toBe("\0#vitehub/schedule/registry")
    await expect(loadScheduleRegistry(plugin)).resolves.toContain("server/schedules/report.ts")
  })

  it("points the registry import at the Schedule registry and returns its source map", () => {
    const transform = hookHandler<(code: string) => { code: string, map: { mappings: string } } | undefined>(hubSchedule({ providerOutput: false }).transform)
    const code = "const registryModule = './registry.js'\nexport const load = () => import(/* @vite-ignore */ /* @vitehub-schedule-registry */ registryModule)\n"
    const result = transform(code)
    expect(result?.code).toBe("const registryModule = './registry.js'\nexport const load = () => import(\"#vitehub/schedule/registry\")\n")
    expect(result?.map.mappings).toMatch(/^[A-Za-z0-9+/,]+;[A-Za-z0-9+/,]+/)
    expect(transform("/* @vitehub-schedule-registry */ export {}\n")).toBeUndefined()
  })

  it("filters the resolveId and load hooks to the Schedule registry", () => {
    const plugin = hubSchedule({ providerOutput: false })
    const idFilter = (hook: unknown) => Reflect.get(Object(Reflect.get(Object(hook), "filter")), "id") as RegExp
    const ids = ["#vitehub/schedule/registry", "\0#vitehub/schedule/registry", "#vitehub/schedule/registry.mjs", "\0#vitehub/schedule/targets", "@vite-hub/schedule", "/app/server/schedules/report.ts"]
    expect(ids.filter(id => idFilter(plugin.resolveId).test(id))).toEqual(["#vitehub/schedule/registry"])
    expect(ids.filter(id => idFilter(plugin.load).test(id))).toEqual(["\0#vitehub/schedule/registry"])
  })

  it("gives a built Process Runtime the static cron of each Schedule, so it loads Schedule modules when they are due", async () => {
    const root = await temporaryDirectory("vitehub-schedule-process-timings-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await Promise.all([
      writeFile(join(root, "server", "schedules", "report.ts"), "import { defineSchedule } from '@vite-hub/schedule'\nexport default defineSchedule({ cron: '0 9 * * *', timeZone: 'Europe/Madrid', run: () => {} })\n", "utf8"),
      writeFile(join(root, "server", "schedules", "cleanup.ts"), "import { defineSchedule } from '@vite-hub/schedule'\nexport default defineSchedule({ cron: '*/5 * * * *', run: () => {} })\n", "utf8"),
      writeFile(join(root, "server", "schedules", "dynamic.ts"), "import { defineSchedule } from '@vite-hub/schedule'\nconst cron = process.env.CRON ?? '* * * * *'\nexport default defineSchedule({ cron, run: () => {} })\n", "utf8"),
    ])
    const generate = async (command: "build" | "serve") => {
      const plugin = hubSchedule({ projectRoot: root, providerOutput: false, runtime: { driver: "process" } })
      await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)({ root }, { command, mode: command === "build" ? "production" : "development" })
      return await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    }

    const built = await generate("build")
    const options = JSON.parse(/const processRuntimeOptions = (\{[\s\S]*?\n\})/.exec(built)![1]!) as unknown
    expect(options).toEqual({
      timings: {
        cleanup: { cron: "*/5 * * * *" },
        report: { cron: "0 9 * * *", timeZone: "Europe/Madrid" },
      },
    })
    expect(await generate("serve")).not.toContain("timings")
  })

  it("installs an explicit Process Runtime with an empty canonical registry", async () => {
    const root = await temporaryDirectory("vitehub-schedule-empty-process-runtime-")
    const userConfig: Record<string, unknown> = { root }
    const plugin = hubSchedule({
      projectRoot: root,
      providerOutput: false,
      runtime: { driver: "process" },
    })

    const config = await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "serve", mode: "development" },
    )

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        plugins: [".vitehub/nitro/schedule/plugin.ts"],
      },
    })
    const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    expect(pluginSource).toContain("staticScheduleRegistry from \"./static-registry.js\"")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "static-registry.js"), "utf8")).resolves.toContain("const registry = {")
    await resolvePluginConfig(plugin, root)
    expect(resolveScheduleRegistry(plugin)).toBe("\0#vitehub/schedule/registry")
    await expect(loadScheduleRegistry(plugin)).resolves.toContain("const registry = {")
  })

  it("lets the Process Runtime own Static Schedule execution when configured", async () => {
    const root = await temporaryDirectory("vitehub-schedule-process-static-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await mkdir(join(root, "src"), { recursive: true })
    await mkdir(join(root, "dist", "client"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "report.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '*/10 * * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")
    await writeFile(join(root, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const userConfig: Record<string, unknown> = { root }
    const plugin = hubSchedule({ runtime: { driver: "process" } })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )

    const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    expect(pluginSource).not.toContain("cloudflare:scheduled")
    expect(pluginSource).toContain("installProcessScheduleRuntime")
    expect(pluginSource).toContain("staticScheduleRegistry from \"./static-registry.js\"")
    const generatedStaticRegistry = await readFile(join(root, ".vitehub", "nitro", "schedule", "static-registry.js"), "utf8")
    await resolvePluginConfig(plugin, root)
    const runtimeRegistry = await loadScheduleRegistry(plugin)
    await expect(readFile(join(root, ".vitehub", "schedule", "registry.js"), "utf8")).rejects.toThrow()
    expect(runtimeRegistry).toContain("server/schedules/report.ts")
    expect(runtimeRegistry).toContain("src/cleanup.schedule.ts")
    expect(generatedStaticRegistry).toContain("server/schedules/report.ts")
    expect(generatedStaticRegistry).toContain("src/cleanup.schedule.ts")
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      resolve: { alias: [] },
      root,
    })
    await runProviderOutputHooks(plugin)
    expect(existsSync(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"))).toBe(false)
    await expect(readFile(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-cleanup.mjs"), "utf8")).rejects.toThrow()
  })

  it("honors explicit Nitro Provider Wake output with the Process Runtime", async () => {
    const root = await temporaryDirectory("vitehub-schedule-process-nitro-output-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule({ projectRoot: root, providerOutput: "nitro", runtime: { driver: "process" } })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { root },
      { command: "build", mode: "production" },
    )

    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).resolves.toContain("cloudflare:scheduled")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "static-registry.js"), "utf8")).resolves.not.toContain("src/cleanup.schedule.ts")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "module.mjs"), "utf8")).resolves.toContain("\"0 0 * * *\"")
  })

  it("honors explicit standalone Provider Wake output with the Process Runtime", async () => {
    const root = await temporaryDirectory("vitehub-schedule-process-standalone-output-")
    await mkdir(join(root, "src"), { recursive: true })
    await mkdir(join(root, "dist", "client"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule({ projectRoot: root, providerOutput: "standalone", runtime: { driver: "process" } })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { root },
      { command: "build", mode: "production" },
    )
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      resolve: { alias: [] },
      root,
    })
    await runProviderOutputHooks(plugin)

    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).resolves.not.toContain("cloudflare:scheduled")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "static-registry.js"), "utf8")).resolves.not.toContain("src/cleanup.schedule.ts")
    await expect(readFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), "utf8")).resolves.toContain("\"0 0 * * *\"")
    await expect(readFile(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-cleanup.mjs"), "utf8")).resolves.toContain("schedule: \"0 0 * * *\"")
  })

  it("snapshots schedules before deferred Provider Output finalization", async () => {
    const root = await temporaryDirectory("vitehub-schedule-provider-output-snapshot-")
    const scheduleFile = join(root, "src", "cleanup.schedule.ts")
    await mkdir(join(root, "src"), { recursive: true })
    await mkdir(join(root, "dist", "client"), { recursive: true })
    await writeFile(scheduleFile, "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })\n", "utf8")

    const prepareSources = async (sources: { resolve: (path: string) => string }) => {
      const retainedFile = sources.resolve(scheduleFile)
      await writeFile(retainedFile, `${await readFile(retainedFile, "utf8")}\n// Owner decoration.\n`)
    }
    const plugin = hubSchedule({ providerOutput: "standalone" })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { root },
      { command: "build", mode: "production" },
    )
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      plugins: [{ vitehub: { providerOutput: { prepareSources } } }],
      resolve: { alias: [] },
      root,
    })
    await (plugin.buildEnd as (this: never) => Promise<void>).call({} as never)

    await expect(readFile(scheduleFile, "utf8")).resolves.not.toContain("Owner decoration.")
    await writeFile(scheduleFile, "export default defineSchedule({ cron: '5 0 * * *', run: () => {} })\n", "utf8")
    await (plugin.closeBundle as { handler: (this: never) => Promise<void> }).handler.call({} as never)

    await expect(readFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), "utf8")).resolves.toContain("\"0 0 * * *\"")
    await expect(readFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), "utf8")).resolves.not.toContain("\"5 0 * * *\"")
    const registry = await readFile(join(root, ".vitehub", "schedule", "registry.mjs"), "utf8")
    expect(registry).toContain("./sources/")
    expect(registry).not.toContain("schedule-generations")
    const providerOutputs = await Promise.all([
      readFile(join(createDefaultCloudflareOutputRoot(root), "index.js"), "utf8"),
      readFile(join(root, ".vitehub", "schedule", "deno-cron.mjs"), "utf8"),
      readFile(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-cleanup.mjs"), "utf8"),
      readFile(join(createDefaultVercelOutputRoot(root), "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs"), "utf8"),
    ])
    expect(providerOutputs.join("\n")).not.toContain("schedule-generations")
    for (const output of providerOutputs) {
      expect(output).toContain('cron: "0 0 * * *"')
      expect(output).not.toContain('cron: "5 0 * * *"')
    }
    const retainedScheduleSpecifier = registry.match(/import\("(\.\/sources\/[^"]+\/cleanup\.schedule\.ts)"\)/)?.[1]
    expect(retainedScheduleSpecifier).toBeDefined()
    const retainedSchedulePath = retainedScheduleSpecifier!.slice(2)
    const retainedSchedule = await readFile(join(root, ".vitehub", "schedule", retainedSchedulePath), "utf8")
    expect(retainedSchedule).toContain("Owner decoration.")
    expect(retainedSchedule).toContain("cron: '0 0 * * *'")
  })

  it("resets pending Provider Output when schedule preparation fails", async () => {
    const root = await temporaryDirectory("vitehub-schedule-provider-output-invalid-")
    const scheduleFile = join(root, "src", "cleanup.schedule.ts")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(scheduleFile, "export default defineSchedule({ cron: getCron(), run: () => {} })\n", "utf8")

    const plugin = hubSchedule({ providerOutput: "standalone" })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { root },
      { command: "build", mode: "production" },
    )
    const config = {
      build: { outDir: "dist/client" },
      command: "build",
      plugins: [],
      resolve: { alias: [] },
      root,
    }
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)(config)
    const catalog = useProviderOutputCatalog(config)
    const write = vi.fn(async () => undefined)
    contributeProviderDeploymentOutput(catalog, { owner: "blob", rootDir: root, write })

    await expect((plugin.buildEnd as (this: never) => Promise<void>).call({} as never)).rejects.toThrow()
    await finalizeProviderDeploymentOutputs(catalog)

    expect(write).not.toHaveBeenCalled()
  })

  it("preserves forwarded server directories in standalone Provider Output", async () => {
    const root = await temporaryDirectory("vitehub-schedule-forwarded-standalone-output-")
    const serverDir = join(root, "backend")
    await mkdir(join(serverDir, "schedules"), { recursive: true })
    await mkdir(join(root, "dist", "client"), { recursive: true })
    await writeFile(join(serverDir, "schedules", "daily.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 2 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule({ projectRoot: root, providerOutput: "standalone" })
    await (plugin.config as (config: Record<PropertyKey, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { [VITEHUB_SERVER_DIRS]: [serverDir], root },
      { command: "build", mode: "production" },
    )
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      resolve: { alias: [] },
      root,
    })
    await runProviderOutputHooks(plugin)

    const config = JSON.parse(await readFile(join(root, ".vercel", "output", "config.json"), "utf8"))
    expect(config.crons).toContainEqual({
      path: "/api/vitehub/schedules/vercel/daily",
      schedule: "0 2 * * *",
    })
  })

  it("emits server schedules in explicit standalone Provider Wake output", async () => {
    const root = await temporaryDirectory("vitehub-schedule-server-standalone-output-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await mkdir(join(root, "dist", "client"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "report.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 9 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule({ projectRoot: root, providerOutput: "standalone" })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { root },
      { command: "build", mode: "production" },
    )
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      resolve: { alias: [] },
      root,
    })
    await runProviderOutputHooks(plugin)

    await expect(readFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), "utf8")).resolves.toContain("\"0 9 * * *\"")
    await expect(readFile(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-report.mjs"), "utf8")).resolves.toContain("schedule: \"0 9 * * *\"")
  })

  it("writes standalone Provider Output only for the host of Nitro's resolved preset", async () => {
    const root = await temporaryDirectory("vitehub-schedule-nitro-preset-output-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await mkdir(join(root, "dist", "client"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "report.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 9 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule({ projectRoot: root, providerOutput: "standalone" })
    const nitroModule = plugin.nitro as { setup: (nitro: { options: { preset: string } }) => void }
    nitroModule.setup({ options: { preset: "netlify" } })
    nitroModule.setup({ options: { preset: "nitro-prerender" } })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { root },
      { command: "build", mode: "production" },
    )
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      resolve: { alias: [] },
      root,
    })
    await runProviderOutputHooks(plugin)

    await expect(readFile(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-report.mjs"), "utf8")).resolves.toContain("schedule: \"0 9 * * *\"")
    expect(existsSync(createDefaultCloudflareOutputRoot(root))).toBe(false)
    expect(existsSync(createDefaultVercelOutputRoot(root))).toBe(false)
    expect(existsSync(join(root, ".vitehub", "schedule", "deno-cron.mjs"))).toBe(false)
  })

  it("writes a resolvable Process Runtime registry for direct Nitro config integration", async () => {
    const root = await temporaryDirectory("vitehub-schedule-direct-nitro-process-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "report.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 9 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    await expect(createScheduleNitroConfig({
      command: "serve",
      providerOutput: false,
      root,
      runtime: { driver: "process" },
    })).resolves.toMatchObject({
      plugins: [".vitehub/nitro/schedule/plugin.ts"],
    })

    const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    expect(pluginSource).toContain("staticScheduleRegistry from \"./static-registry.js\"")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "runtime-registry.js"), "utf8")).rejects.toThrow()
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "static-registry.js"), "utf8")).resolves.toContain("server/schedules/report.ts")
  })

  it("does not infer a Process Runtime from Nitro or discovered definitions", async () => {
    const root = await temporaryDirectory("vitehub-schedule-no-process-runtime-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "report.ts"), "export default defineSchedule({ cron: '* * * * *', run: () => {} })\n", "utf8")

    const plugin = hubSchedule()
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { root },
      { command: "serve", mode: "development" },
    )

    const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    expect(pluginSource).not.toContain("installProcessScheduleRuntime")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "runtime-registry.js"), "utf8")).rejects.toThrow()
  })

  it("adds no dev endpoint or Nitro dev handler, and contributes the schedule operations", async () => {
    const root = await temporaryDirectory("vitehub-schedule-no-dev-handler-")
    const plugin = hubSchedule({ projectRoot: root })
    expect(plugin.configureServer).toBeUndefined()
    const serveConfig: Record<string, unknown> = { nitro: { baseURL: "/app/" }, root }
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      serveConfig,
      { command: "serve", mode: "development" },
    )

    expect(JSON.stringify(serveConfig.nitro)).not.toContain("dev-handler")
    expect(JSON.stringify(serveConfig.nitro)).not.toContain("/_vitehub/schedule/dev")
    const [contribution] = (plugin.vitehub as { operations: Array<{ export: string, load(): Promise<readonly { name: string }[]>, module: string }> }).operations
    expect(contribution).toMatchObject({ export: "scheduleOperations", module: expect.stringMatching(/[\\/]schedule[\\/](?:src|dist)[\\/]operations\.(?:ts|js)$/) })
    expect((await contribution!.load()).map(operation => operation.name)).toEqual(["schedule.runs", "schedule.attempts", "schedule.run", "schedule.list", "schedule.start", "schedule.cancel"])
  })

  it("rejects invalid Process Runtime options before generating Nitro code", async () => {
    const root = await temporaryDirectory("vitehub-schedule-invalid-process-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "report.ts"), "export default defineSchedule({ cron: '* * * * *', run: () => {} })\n", "utf8")

    for (const runtime of [
      { driver: "process", interval: "0s" },
      { driver: "process", interval: "60001ms" },
      { concurrency: 0, driver: "process" },
      { driver: "process", prefix: 1 },
    ]) {
      const plugin = hubSchedule({ runtime: runtime as never })
      await expect((plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
        { root },
        { command: "serve", mode: "development" },
      )).rejects.toThrow("Process Runtime")
    }
  })

  it("discovers project server schedules when the Vite root is nested", async () => {
    const root = await temporaryDirectory("vitehub-schedule-nested-root-")
    const appRoot = join(root, "app")
    await mkdir(join(appRoot, "src"), { recursive: true })
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(appRoot, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")
    await writeFile(join(root, "server", "schedules", "sync.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 4 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const userConfig: Record<string, unknown> = { root: appRoot }
    const plugin = hubSchedule()
    const config = await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )
    await resolvePluginConfig(plugin, appRoot)
    const registry = await loadScheduleRegistry(plugin)

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        cloudflare: {
          wrangler: {
            triggers: { crons: ["0 4 * * *"] },
          },
        },
        modules: ["./.vitehub/nitro/schedule/module.mjs"],
        plugins: [".vitehub/nitro/schedule/plugin.ts"],
      },
    })
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).resolves.toContain("cloudflare:scheduled")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "module.mjs"), "utf8")).resolves.toContain("\"0 4 * * *\"")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "module.mjs"), "utf8")).resolves.not.toContain("\"0 0 * * *\"")
    await expect(readFile(join(appRoot, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).rejects.toThrow()
    expect(registry).toContain("[\"cleanup\"]: async () => import(")
    expect(registry).toContain("[\"sync\"]: async () => import(")
    expect(registry).toContain(`import(${JSON.stringify(join(root, "app", "src", "cleanup.schedule.ts"))})`)
    expect(registry).toContain(`import(${JSON.stringify(join(root, "server", "schedules", "sync.ts"))})`)
  })

  it("does not install Nitro plugin output for suffix-only standalone schedules by default", async () => {
    const root = await temporaryDirectory("vitehub-schedule-standalone-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule()
    const config = await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)({
      root,
    }, { command: "build", mode: "production" })

    expect(config).toBeNull()
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).rejects.toThrow()
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "module.mjs"), "utf8")).rejects.toThrow()
  })

  it("adds standalone schedules to Vercel's Nitro output config", async () => {
    const root = await temporaryDirectory("vitehub-schedule-vercel-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const userConfig: Record<string, unknown> = {
      nitro: {
        preset: "vercel",
        vercel: { config: { crons: [
          { path: "/api/user", schedule: "5 0 * * *" },
          { path: "/api/vitehub/schedules/vercel/authored", schedule: "10 0 * * *" },
          { path: "/api/vitehub/schedules/vercel/cleanup", schedule: "15 0 * * *" },
        ] } },
      },
      root,
    }
    const plugin = hubSchedule({ providerOutput: "standalone" })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )

    expect(userConfig).toMatchObject({
      nitro: {
        vercel: {
          config: {
            crons: [
              { path: "/api/user", schedule: "5 0 * * *" },
              { path: "/api/vitehub/schedules/vercel/authored", schedule: "10 0 * * *" },
              { path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" },
            ],
          },
        },
      },
    })
    expect(userConfig).not.toHaveProperty("nitro.plugins")
  })

  it("adds auto-selected standalone schedules to Vercel's Nitro output config", async () => {
    const root = await temporaryDirectory("vitehub-schedule-vercel-auto-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })\n", "utf8")

    const nitro = await createScheduleNitroConfig({
      command: "build",
      nitro: { preset: "vercel" },
      root,
    })

    expect(nitro).toMatchObject({
      vercel: { config: { crons: [{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" }] } },
    })
  })

  it("does not add auto-selected Vercel crons when Process Runtime owns the schedule", async () => {
    const root = await temporaryDirectory("vitehub-schedule-vercel-auto-process-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })\n", "utf8")

    const nitro = await createScheduleNitroConfig({
      command: "build",
      nitro: { preset: "vercel" },
      root,
      runtime: { driver: "process" },
    })

    expect(nitro).not.toHaveProperty("vercel.config.crons")
  })

  it.each(["NITRO_PRESET", "SERVER_PRESET"])("adds standalone schedules to Vercel Nitro config selected by %s", async (environmentVariable) => {
    const root = await temporaryDirectory("vitehub-schedule-vercel-env-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })\n", "utf8")
    vi.stubEnv(environmentVariable, "vercel")
    try {
      const nitro = await createScheduleNitroConfig({
        command: "build",
        providerOutput: "standalone",
        root,
      })
      expect(nitro).toMatchObject({
        vercel: { config: { crons: [{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" }] } },
      })
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("can force Nitro plugin output for suffix schedules", async () => {
    const root = await temporaryDirectory("vitehub-schedule-force-nitro-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule({ providerOutput: "nitro" })
    const userConfig: Record<string, unknown> = {
      root,
    }
    const config = await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        cloudflare: {
          wrangler: {
            triggers: { crons: ["0 0 * * *"] },
          },
        },
        modules: ["./.vitehub/nitro/schedule/module.mjs"],
        plugins: [".vitehub/nitro/schedule/plugin.ts"],
      },
    })
  })

  it("preserves existing Nitro build hooks while adding schedule Provider Output", async () => {
    const root = await temporaryDirectory("vitehub-schedule-nitro-hooks-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "mirror.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 4 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")
    const calls: string[] = []
    const userConfig: Record<string, unknown> = {
      root,
      nitro: {
        hooks: {
          "build:before": () => calls.push("existing"),
        },
      },
    }
    const plugin = hubSchedule()
    const config = await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )

    expect(config).toBeUndefined()
    const buildBefore = ((userConfig.nitro as { hooks?: Record<string, unknown> }).hooks?.["build:before"]) as () => void
    buildBefore()

    expect(calls).toEqual(["existing"])
    expect(userConfig).toMatchObject({
      nitro: {
        hooks: { "build:before": buildBefore },
        modules: ["./.vitehub/nitro/schedule/module.mjs"],
        plugins: [".vitehub/nitro/schedule/plugin.ts"],
      },
    })
  })

  it("skips standalone provider bundling when server schedules use Nitro provider output", async () => {
    const root = await temporaryDirectory("vitehub-schedule-nitro-skip-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await mkdir(join(root, "dist", "client"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "sync.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 4 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule()
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)({
      root,
    }, { command: "build", mode: "production" })
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      resolve: { alias: [] },
      root,
    })
    await (plugin.buildEnd as (this: never) => Promise<void>).call({} as never)
    expect(existsSync(join(root, ".vitehub", "schedule-generations"))).toBe(false)
    await (plugin.closeBundle as { handler: (this: never) => Promise<void> }).handler.call({} as never)

    expect(existsSync(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"))).toBe(false)
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "provider-registry.js"), "utf8")).resolves.toContain("server/schedules/sync.ts")
  })

  it("does not prepare a Workflow runtime when no schedules are defined", async () => {
    const root = await temporaryDirectory("vitehub-schedule-empty-workflow-")
    const prepareScheduleRuntime = vi.fn(async () => ({
      bundleAlias: {},
      native: false,
      registryFile: join(root, "workflow-registry.js"),
      runtimeModules: { state: "/workflow/runtime/state.js", vercelVite: "/workflow/runtime/vercel-vite.js" },
    }))
    const plugin = hubSchedule()
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      { root },
      { command: "build", mode: "production" },
    )
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      plugins: [{ vitehub: { workflow: { prepareScheduleRuntime } } }],
      resolve: { alias: [] },
      root,
    })

    await (plugin.buildEnd as (this: never) => Promise<void>).call({} as never)

    expect(prepareScheduleRuntime).not.toHaveBeenCalled()
  })

  it("keeps suffix standalone output when server schedules use Nitro provider output", async () => {
    const root = await temporaryDirectory("vitehub-schedule-mixed-output-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await mkdir(join(root, "src"), { recursive: true })
    await mkdir(join(root, "dist", "client"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "sync.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 4 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")
    await writeFile(join(root, "src", "cleanup.schedule.ts"), [
      "import { defineSchedule } from '@vite-hub/schedule'",
      "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })",
      "",
    ].join("\n"), "utf8")

    const plugin = hubSchedule()
    const userConfig: Record<string, unknown> = {
      root,
    }
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => unknown)(
      userConfig,
      { command: "build", mode: "production" },
    )
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
      build: { outDir: "dist/client" },
      command: "build",
      resolve: { alias: [] },
      root,
    })
    await runProviderOutputHooks(plugin)

    expect(userConfig).toMatchObject({
      nitro: {
        cloudflare: {
          wrangler: {
            triggers: { crons: ["0 4 * * *"] },
          },
        },
      },
    })
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "module.mjs"), "utf8")).resolves.toContain("\"0 4 * * *\"")
    await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "module.mjs"), "utf8")).resolves.not.toContain("\"0 0 * * *\"")
    await expect(readFile(join(root, ".vitehub", "schedule", "registry.mjs"), "utf8")).resolves.toContain("\"cleanup\"")
    await expect(readFile(join(root, ".vitehub", "schedule", "registry.mjs"), "utf8")).resolves.not.toContain("\"sync\"")
    await expect(readFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), "utf8")).resolves.toContain("\"0 0 * * *\"")
    await expect(readFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), "utf8")).resolves.not.toContain("\"0 4 * * *\"")
    await expect(readFile(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-cleanup.mjs"), "utf8")).resolves.toContain("schedule: \"0 0 * * *\"")
    await expect(readFile(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-sync.mjs"), "utf8")).rejects.toThrow()
  })

  it("keeps suffix Schedule discovery relative to a nested Vite root", async () => {
    const projectRoot = await temporaryDirectory("vitehub-schedule-project-root-")
    const viteRoot = join(projectRoot, "apps", "web")
    await mkdir(join(viteRoot, "src"), { recursive: true })
    await mkdir(join(projectRoot, "apps", "sibling", "src"), { recursive: true })
    await writeFile(join(viteRoot, "src", "cleanup.schedule.ts"), "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })\n")
    await writeFile(join(projectRoot, "apps", "sibling", "src", "noise.schedule.ts"), "export default defineSchedule({ cron: '0 1 * * *', run: () => {} })\n")

    const plugin = hubSchedule({ projectRoot })
    await (plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => unknown)({ root: viteRoot }, { command: "build", mode: "production" })
    await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({ build: { outDir: "dist" }, command: "build", resolve: { alias: [] }, root: viteRoot })
    await runProviderOutputHooks(plugin)

    const registry = await readFile(join(projectRoot, ".vitehub", "schedule", "registry.mjs"), "utf8")
    expect(registry).toContain('"cleanup"')
    expect(registry).not.toContain("noise")
  })

  it("serves a stable lazy registry for discovered schedule files", async () => {
    const root = await temporaryDirectory("vitehub-schedule-vite-")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, "src", "cleanup.schedule.ts"), "export default null\n", "utf8")
    await writeFile(join(root, "src", "reports.schedule.ts"), "export default defineSchedule({ cron: \"0 0 * * *\", run: () => {} })\n", "utf8")

    const plugin = hubSchedule({ projectRoot: root })
    await resolvePluginConfig(plugin, root)
    const registry = await loadScheduleRegistry(plugin)

    expect(resolveScheduleRegistry(plugin)).toBe("\0#vitehub/schedule/registry")
    expect(registry).toContain("[\"cleanup\"]: async () => import(")
    expect(registry).toContain("[\"reports\"]: async () => import(")
    expect(registry).toContain(`import(${JSON.stringify(join(root, "src", "cleanup.schedule.ts"))})`)
  })

  it("serves server schedules from the stable lazy registry", async () => {
    const root = await temporaryDirectory("vitehub-schedule-registry-server-")
    await mkdir(join(root, "server", "schedules"), { recursive: true })
    await writeFile(join(root, "server", "schedules", "sync.ts"), "export default defineSchedule({ cron: \"0 4 * * *\", run: () => {} })\n", "utf8")

    const plugin = hubSchedule({ providerOutput: false })
    await resolvePluginConfig(plugin, root)
    const registry = await loadScheduleRegistry(plugin)

    expect(registry).toContain(`["sync"]: async () => import(${JSON.stringify(join(root, "server", "schedules", "sync.ts"))})`)
  })

  it("serves an empty registry without special cases", async () => {
    const root = await temporaryDirectory("vitehub-schedule-vite-empty-")
    const plugin = hubSchedule()
    await resolvePluginConfig(plugin, root)

    expect(await loadScheduleRegistry(plugin)).toBe([
      "",
      "const registry = {",
      "}",
      "",
      "export default registry",
      "",
    ].join("\n"))
  })

  describe("cron per host", () => {
    it.each(["build", "serve"] as const)("rejects an unsupported Process Runtime cron in %s", async (command) => {
      const root = await temporaryDirectory("vitehub-schedule-unsupported-cron-")
      const file = join(root, "close-month.schedule.ts")
      await writeFile(file, "export default defineSchedule({\n  cron: '59 23 L * *',\n  run: () => {},\n})\n")

      await expect(createScheduleNitroConfig({ command, root, runtime: { driver: "process" } })).rejects.toMatchObject({
        code: "SCHEDULE_CRON_UNSUPPORTED",
        message: `[vitehub] ${file}:2: \`defineSchedule()\` uses cron "59 23 L * *", which the Schedule runtime cannot read: Failed to parse L: L is NaN.`,
      })
    })

    it("checks only the last cron property in a JavaScript Definition", async () => {
      const root = await temporaryDirectory("vitehub-schedule-shadowed-cron-")
      await writeFile(join(root, "cleanup.schedule.js"), "export default defineSchedule({ cron: '59 23 L * *', cron: '0 4 * * 1-5', run: () => {} })\n")

      await expect(createScheduleNitroConfig({ command: "build", root, runtime: { driver: "process" } })).resolves.not.toBeNull()
    })

    it.each([
      { cron: "0\t4 * * 1-5", override: undefined },
      { cron: "99 4 * * *", override: { cleanup: "0 4 * * 1-5" } },
    ])("builds and dispatches a Cloudflare wake for $cron", async ({ cron, override }) => {
      const root = await temporaryDirectory("vitehub-schedule-cloudflare-effective-cron-")
      await mkdir(join(root, "server", "schedules"), { recursive: true })
      await writeFile(join(root, "server", "schedules", "cleanup.ts"), `export default defineSchedule({ cron: ${JSON.stringify(cron)}, run: () => {} })\n`)

      const config = await createScheduleNitroConfig({ command: "build", cron: override, nitro: { preset: "cloudflare" }, root })
      const expectedTrigger = "0 4 * * MON,TUE,WED,THU,FRI"
      expect(config).toMatchObject({ cloudflare: { wrangler: { triggers: { crons: [expectedTrigger] } } } })
      const handler = vi.fn()
      const scheduledAt = new Date("2026-11-30T04:00:00Z")
      await executeCloudflareStaticSchedules({ cron: expectedTrigger, scheduledTime: scheduledAt.getTime() }, {
        cronOverrides: override,
        registry: { cleanup: async () => ({ default: defineSchedule({ cron, run: handler }) }) },
        triggerCrons: { cleanup: expectedTrigger },
      })
      expect(handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: `srun_static_cleanup_${scheduledAt.toISOString()}`, scheduledAt }))
    })

    async function createHourlyCleanup(prefix: string) {
      const root = await temporaryDirectory(prefix)
      await mkdir(join(root, "server", "schedules"), { recursive: true })
      await mkdir(join(root, "dist", "client"), { recursive: true })
      await writeFile(join(root, "server", "schedules", "cleanup.ts"), [
        "import { defineSchedule } from '@vite-hub/schedule'",
        "export default defineSchedule({ cron: '0 * * * *', run: () => { globalThis.cleanupRuns = (globalThis.cleanupRuns ?? 0) + 1 } })",
        "",
      ].join("\n"), "utf8")
      return root
    }

    async function buildStandalone(root: string, options: Parameters<typeof hubSchedule>[0]) {
      const plugin = hubSchedule({ projectRoot: root, providerOutput: "standalone", ...options })
      await (plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => unknown)(
        { root },
        { command: "build", mode: "production" },
      )
      await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({
        build: { outDir: "dist/client" },
        command: "build",
        logger: { warn: () => {} },
        resolve: { alias: [] },
        root,
      })
      await runProviderOutputHooks(plugin)
      return plugin
    }

    it.each([
      { override: { cleanup: "0 0 * * *" }, expected: "2026-07-16T00:00:00.000Z" },
      { override: undefined, expected: "2026-07-15T02:00:00.000Z" },
    ])("previews $expected inside the generated Netlify wake", async ({ override, expected }) => {
      const root = await createHourlyCleanup("vitehub-schedule-netlify-preview-")
      await writeFile(join(root, "server", "schedules", "cleanup.ts"), [
        "import { defineSchedule, useSchedule } from '@vite-hub/schedule'",
        "export default defineSchedule({ cron: '0 4 * * *', timeZone: 'Europe/Madrid', async run() {",
        "  const [error, dates] = await useSchedule('cleanup').nextOccurrences({ from: '2026-07-15T00:00:00Z', limit: 1 })",
        "  globalThis.netlifySchedulePreview = error?.code ?? dates?.map(date => date.toISOString())",
        "} })",
      ].join("\n"), "utf8")
      await buildStandalone(root, override ? { cron: override } : {})

      const { default: handler } = await import(pathToFileURL(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-cleanup.mjs")).href)
      vi.setSystemTime(new Date("2026-07-15T02:01:00Z"))
      try {
        expect((await handler(new Request("https://example.test/"))).status).toBe(204)
        expect(Reflect.get(globalThis, "netlifySchedulePreview")).toEqual([expected])
      }
      finally {
        vi.useRealTimers()
        Reflect.deleteProperty(globalThis, "netlifySchedulePreview")
      }
    })

    it("writes the build's cron in place of the declared one in standalone output", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-")
      const plugin = await buildStandalone(root, { cron: { cleanup: "0 0 * * *" } })

      const vercel = JSON.parse(await readFile(join(createDefaultVercelOutputRoot(root), "config.json"), "utf8"))
      expect(vercel.crons).toEqual([{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" }])
      await expect(readFile(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-cleanup.mjs"), "utf8")).resolves.toContain("schedule: \"0 0 * * *\"")
      const wrangler = JSON.parse(await readFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), "utf8"))
      expect(wrangler.triggers.crons).toEqual(["0 0 * * *"])
      const { default: worker } = await import(pathToFileURL(join(createDefaultCloudflareOutputRoot(root), "index.js")).href)
      const runs = () => (globalThis as { cleanupRuns?: number }).cleanupRuns ?? 0
      const before = runs()
      await worker.scheduled({ cron: "0 * * * *", scheduledTime: Date.now() }, {}, { waitUntil: vi.fn() })
      expect(runs()).toBe(before)
      await worker.scheduled({ cron: "0 0 * * *", scheduledTime: Date.now() }, {}, { waitUntil: vi.fn() })
      expect(runs()).toBe(before + 1)

      const { default: vercelFunction } = await import(pathToFileURL(join(createDefaultVercelOutputRoot(root), "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs")).href)
      const response = { end: vi.fn(), statusCode: 0 }
      vi.stubEnv("CRON_SECRET", "cron-secret")
      try {
        await vercelFunction({ headers: { authorization: "Bearer cron-secret" }, url: "/api/vitehub/schedules/vercel/cleanup" }, response)
      }
      finally {
        vi.unstubAllEnvs()
      }
      expect(response.statusCode).toBe(204)
      expect(runs()).toBe(before + 2)

      const inspector = (plugin.vitehub!.inspect as () => { definitions: Array<{ list: () => Promise<Array<{ fields: unknown[] }>> }> })().definitions[0]!
      const [summary] = await inspector.list()
      expect(summary!.fields).toEqual(expect.arrayContaining([
        { label: "Cron", value: "0 0 * * *" },
        { label: "Declared cron", value: "0 * * * *" },
      ]))
    })

    it("writes the build's cron to Vercel's Nitro output config", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-nitro-vercel-")
      await rm(join(root, "server"), { force: true, recursive: true })
      await mkdir(join(root, "src"), { recursive: true })
      await writeFile(join(root, "src", "cleanup.schedule.ts"), "export default defineSchedule({ cron: '0 * * * *', run: () => {} })\n", "utf8")

      const nitro = await createScheduleNitroConfig({
        command: "build",
        cron: { cleanup: "0 0 * * *" },
        nitro: { preset: "vercel" },
        root,
      })

      expect(nitro).toMatchObject({
        vercel: { config: { crons: [{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" }] } },
      })
    })

    it("registers the build's cron with Nitro's Cloudflare wake and matches triggers to it", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-nitro-cloudflare-")
      const userConfig: Record<string, unknown> = { [VITEHUB_NITRO_CONFIG_CONTEXT]: true, root }
      const plugin = hubSchedule({ cron: { cleanup: "0 0 * * *" } })
      await (plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => unknown)(
        userConfig,
        { command: "build", mode: "production" },
      )

      expect(userConfig).toMatchObject({ nitro: { cloudflare: { wrangler: { triggers: { crons: ["0 0 * * *"] } } } } })
      const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
      expect(pluginSource).toContain("executeCloudflareStaticSchedules(event, { cronOverrides: {\"cleanup\":\"0 0 * * *\"}, registry: scheduleRegistry, triggerCrons: {\"cleanup\":\"0 0 * * *\"} })")
      expect(pluginSource).toContain('setHostScheduleInventory({ timings: {"cleanup":{"cron":"0 0 * * *","timeZone":"UTC"}} })')
    })

    it("writes weekday names in Nitro's Cloudflare triggers with tab-separated cron fields", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-nitro-cloudflare-weekdays-")
      const userConfig: Record<string, unknown> = { [VITEHUB_NITRO_CONFIG_CONTEXT]: true, root }
      await (hubSchedule({ cron: { cleanup: "0\t4 * * 1-5" } }).config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => unknown)(
        userConfig,
        { command: "build", mode: "production" },
      )

      expect(userConfig).toMatchObject({ nitro: { cloudflare: { wrangler: { triggers: { crons: ["0 4 * * MON,TUE,WED,THU,FRI"] } } } } })
      await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "module.mjs"), "utf8")).resolves.toContain("\"0 4 * * MON,TUE,WED,THU,FRI\"")
      await expect(readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")).resolves.toContain('triggerCrons: {"cleanup":"0 4 * * MON,TUE,WED,THU,FRI"}')
    })

    it("fails the build when the cron names no Schedule", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-unknown-")

      await expect(createScheduleNitroConfig({ command: "build", cron: { cleanpu: "0 0 * * *" }, nitro: { preset: "vercel" }, root }))
        .rejects.toMatchObject({ code: "SCHEDULE_B0008", message: expect.stringContaining("names \"cleanpu\", but no Schedule has that name. Schedules: \"cleanup\"") })
    })

    it("moves the cron of a Schedule that the Process Runtime runs", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-process-")

      for (const command of ["build", "serve"] as const) {
        await createScheduleNitroConfig({ command, cron: { cleanup: "0 0 * * *" }, root, runtime: { driver: "process" } })
        const plugin = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
        expect(plugin).toMatch(/"timings": \{\s*"cleanup": \{\s*"cron": "0 0 \* \* \*",\s*"timeZone": "UTC"\s*\}\s*\}/)
      }
    })

    it("fails the build when a Process Runtime cron override is not a cron", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-process-invalid-")

      await expect(createScheduleNitroConfig({ command: "build", cron: { cleanup: "every day" }, root, runtime: { driver: "process" } }))
        .rejects.toThrow()
    })

    it("reports a hint when the Process Runtime claims occurrences in memory", async () => {
      const appRoot = await temporaryDirectory("vitehub-schedule-process-memory-hint-app-")
      const root = await createHourlyCleanup("vitehub-schedule-process-memory-hint-")
      const warn = vi.fn()
      const plugin = hubSchedule({ projectRoot: root, runtime: { driver: "process" } })
      await (plugin.configResolved as (config: Record<string, unknown>) => Promise<void>)({ build: { outDir: "dist/client" }, command: "build", logger: { warn }, resolve: { alias: [] }, root: appRoot })

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("The Process Runtime claims each Schedule occurrence in memory"))
      const report = JSON.parse(await readFile(join(appRoot, ".vitehub", "hints.json"), "utf8"))
      expect(report).toMatchObject({ command: "build", hints: [{ code: "SCHEDULE_PROCESS_CLAIMS_IN_MEMORY", docs: "https://vitehub.dev/docs/schedule/diagnostics/schedule_process_claims_in_memory" }] })
      await expect(readFile(join(root, ".vitehub", "hints.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    })

    it("reports a hint when a Cloudflare build keeps Schedule runs in Worker memory", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-worker-memory-hint-")
      const warn = vi.fn()

      await createScheduleNitroConfig({ command: "build", hints: { command: "build", logger: { warn }, root }, nitro: { preset: "cloudflare-module" }, root } as never)

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Static cron runs do not appear"))
      const report = JSON.parse(await readFile(join(root, ".vitehub", "hints.json"), "utf8"))
      expect(report).toMatchObject({ command: "build", hints: [{ code: "SCHEDULE_RUNS_IN_WORKER_MEMORY", docs: "https://vitehub.dev/docs/schedule/diagnostics/schedule_runs_in_worker_memory" }] })
    })

    it.each([
      { preset: "cloudflare-module", nitro: {}, expected: ["SCHEDULE_RUNS_IN_WORKER_MEMORY"] },
      { preset: "node-server", nitro: { preset: "cloudflare-module" }, expected: [] },
    ])("uses Nitro's resolved $preset preset for the Worker memory hint", async ({ preset, nitro, expected }) => {
      const root = await createHourlyCleanup("vitehub-schedule-resolved-preset-")
      const plugin = hubSchedule({ providerOutput: false })
      const config = { nitro, root }
      await hookHandler<(config: object, env: object) => Promise<void>>(plugin.config)(config, { command: "build", mode: "production" })
      hookHandler<(nitro: object) => void>(Reflect.get(Object(plugin.nitro), "setup"))({ options: { preset } })
      await hookHandler<(config: object) => Promise<void>>(plugin.configResolved)({ ...config, command: "build" })

      const report = JSON.parse(await readFile(join(root, ".vitehub", "hints.json"), "utf8")) as { hints: Array<{ code: string }> }
      expect(report.hints.map(hint => hint.code)).toEqual(expected)
    })

    it.each(["node-server", "vercel"])("does not report the Worker memory hint for %s", async (preset) => {
      const root = await createHourlyCleanup(`vitehub-schedule-worker-memory-${preset}-`)

      await createScheduleNitroConfig({ command: "build", nitro: { preset }, root })

      const report = JSON.parse(await readFile(join(root, ".vitehub", "hints.json"), "utf8"))
      expect(report.hints).toEqual([])
    })

    it("accepts the cron when host output wakes Static Schedules beside the Process Runtime", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-process-split-")

      await expect(createScheduleNitroConfig({ command: "build", cron: { cleanup: "0 0 * * *" }, providerOutput: "nitro", root, runtime: { driver: "process" } }))
        .resolves.toMatchObject({ cloudflare: { wrangler: { triggers: { crons: ["0 0 * * *"] } } } })
      const plugin = await buildStandalone(root, { cron: { cleanup: "0 0 * * *" }, runtime: { driver: "process" } })
      expect(plugin).toBeDefined()
      const vercel = JSON.parse(await readFile(join(createDefaultVercelOutputRoot(root), "config.json"), "utf8"))
      expect(vercel.crons).toEqual([{ path: "/api/vitehub/schedules/vercel/cleanup", schedule: "0 0 * * *" }])
    })
  })
})
