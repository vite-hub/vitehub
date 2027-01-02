import { existsSync } from "node:fs"
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { describe, expect, it, onTestFinished, vi } from "vitest"
import { createServer } from "vite"

import { contributeProviderDeploymentOutput, createDefaultCloudflareOutputRoot, createDefaultNetlifyOutputRoot, createDefaultVercelOutputRoot, finalizeProviderDeploymentOutputs, useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import { VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { createOperationRegistry } from "@vite-hub/internal/operations"
import { defineSchedule } from "../src/definition.ts"
import { executeCloudflareStaticSchedules } from "../src/runtime/static.ts"
import { createScheduleNitroConfig, hubSchedule } from "../src/vite.ts"
import { hookHandler, loadScheduleRegistry, resolvePluginConfig, resolveScheduleRegistry, runPluginConfig, runProviderOutputHooks, scheduleProject, scheduleSource, tempRoot, writeFiles } from "./support/setup.ts"

import type { ScheduleOptions, ScheduleVitePlugin } from "../src/vite.ts"

const cleanupSchedule = scheduleSource("{ cron: '0 0 * * *', run: () => {} }")
const globalCleanupSchedule = "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })\n"
const cleanupCron = (schedule = "0 0 * * *") => ({ path: "/api/vitehub/schedules/vercel/cleanup", schedule })
const cloudflareTriggers = (crons: string[]) => ({ cloudflare: { wrangler: { triggers: { crons } } } })
const vercelCronConfig = (crons: Array<{ path: string, schedule: string }>) => ({ vercel: { config: { crons } } })

function ownRuntime(path: string) {
  return fileURLToPath(new URL(`../dist/${path}.js`, import.meta.url))
}

function readNitro(root: string, file: string) {
  return readFile(join(root, ".vitehub", "nitro", "schedule", file), "utf8")
}

const readRegistry = (root: string) => readFile(join(root, ".vitehub", "schedule", "registry.mjs"), "utf8")
const readWrangler = (root: string) => readFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), "utf8")
const readNetlifySchedule = (root: string, name = "cleanup") => readFile(join(createDefaultNetlifyOutputRoot(root), "functions", `vitehub-schedule-${name}.mjs`), "utf8")
const readVercelConfig = async (root: string) => JSON.parse(await readFile(join(createDefaultVercelOutputRoot(root), "config.json"), "utf8"))
const readHints = async (root: string) => JSON.parse(await readFile(join(root, ".vitehub", "hints.json"), "utf8")) as { command?: string, hints: Array<{ code: string, docs?: string }> }
const nitroSetup = (plugin: ReturnType<typeof hubSchedule>) => (plugin.nitro as { setup: (nitro: { options: object }) => void }).setup
const runLifecycleHook = (hook: unknown) => hookHandler<(this: never) => Promise<void>>(hook).call({} as never)

async function runNitroPlugin(
  root: string,
  options?: ScheduleOptions,
  config: Record<PropertyKey, unknown> = {},
  command: "build" | "serve" = "build",
) {
  const userConfig: Record<PropertyKey, unknown> = { root, ...config }
  const plugin = hubSchedule(options)
  const result = await runPluginConfig(plugin, userConfig, command)
  return { plugin, result, userConfig }
}

async function buildStandalone(
  root: string,
  options: ScheduleOptions = {},
  config: Record<PropertyKey, unknown> = {},
  resolved: Record<string, unknown> = {},
): Promise<ScheduleVitePlugin> {
  const plugin = hubSchedule({ projectRoot: root, providerOutput: "standalone", ...options })
  await runPluginConfig(plugin, { root, ...config })
  await resolvePluginConfig(plugin, { logger: { warn: () => {} }, root, ...resolved })
  await runProviderOutputHooks(plugin)
  return plugin
}

describe("Vite schedule integration", () => {
  it("fails the build when a Definition without cron has no Workflow plugin to run it", async () => {
    const root = await scheduleProject("vitehub-schedule-workflow-missing-", {
      "server/schedules/reminder.ts": "export default defineSchedule({ run: () => undefined })\n",
    })
    const plugin = hubSchedule()

    await expect(runPluginConfig(plugin, { root })).rejects.toMatchObject({ code: "SCHEDULE_WORKFLOW_MISSING" })
    await expect(runPluginConfig(plugin, { plugins: [[{ name: "@vite-hub/workflow/vite" }]], root })).resolves.not.toThrow()
    await expect(runPluginConfig(plugin, { root }, "serve")).resolves.not.toThrow()
  })

  it("keeps cron Definitions when a host opts out of timers", async () => {
    const root = await scheduleProject("vitehub-schedule-cron-only-", {
      "server/schedules/reminder.ts": "export default defineSchedule({ run() {} })\n",
      "server/schedules/daily.ts": 'export default defineSchedule({ cron: "0 8 * * *", run() {} })\n',
    })
    await runPluginConfig(hubSchedule({ timers: false }), { root })

    const types = await readFile(join(root, ".vitehub/schedule.d.ts"), "utf8")
    expect(types).toContain('"daily"')
    expect(types).not.toContain('"reminder"')
    expect(existsSync(join(root, ".vitehub/nitro/schedule/started-registry.js"))).toBe(false)
  })

  it("uses current Definitions to explain unavailable manual runs", async () => {
    const wakeName = "vitehub/started-schedules"
    const definition = (manual: boolean) => `export default { cron: "0 8 * * *", run() {}, options: { manual: ${manual} } }`
    const root = await scheduleProject("vitehub-schedule-run-diagnostic-", {
      "server/schedules/nightly.ts": definition(false),
      "server/schedules/report.ts": definition(true),
      [`server/schedules/${wakeName}.ts`]: definition(false),
    })
    const nightly = join(root, "server", "schedules", "nightly.ts")
    const renamed = join(root, "server", "schedules", "renamed.ts")

    const server = await createServer({
      appType: "custom",
      configFile: false,
      logLevel: "silent",
      plugins: [hubSchedule({ providerOutput: false })],
      root,
      server: { middlewareMode: true, watch: null },
    })
    onTestFinished(() => server.close())
    const { scheduleOperations } = await server.ssrLoadModule(ownRuntime("operations")) as typeof import("../src/operations.ts")
    const state = await server.ssrLoadModule(ownRuntime("runtime/state")) as typeof import("../src/runtime/state.ts")
    const { default: registry } = await server.ssrLoadModule("#vitehub/schedule/registry") as typeof import("#vitehub/schedule/registry")
    state.setHostScheduleInventory({ registry, timings: {} })
    const operations = createOperationRegistry([{ operations: scheduleOperations }])
    const run = async (name: string) => await operations.call("schedule.run", { name }, { app: { access: { mode: "local", sections: "all" }, user: null }, caller: "cli" })
    const disabled = { failure: { code: "SCHEDULE_MANUAL_RUN_DISABLED", fix: expect.stringContaining("manual: false"), status: 403 }, ok: false }
    const notFound = { failure: { code: "SCHEDULE_DEFINITION_NOT_FOUND", status: 404 }, ok: false }

    await expect(run("nightly")).resolves.toMatchObject(disabled)
    await expect(run("report")).resolves.toMatchObject(notFound)
    await expect(run(wakeName)).resolves.toMatchObject(disabled)

    await rename(nightly, renamed)
    server.watcher.emit("unlink", nightly)
    server.watcher.emit("add", renamed)
    await expect.poll(() => run("renamed")).toMatchObject(disabled)
    await expect(run("nightly")).resolves.toMatchObject(notFound)
  })

  it("serializes shared Provider Output finalization", () => {
    expect(hubSchedule().closeBundle).toMatchObject({ order: "post", sequential: true })
  })

  it("collects provider import aliases without a Workflow plugin", async () => {
    const root = await scheduleProject("vitehub-schedule-provider-aliases-", {
      "src/cleanup.schedule.ts": globalCleanupSchedule,
    })
    const getImportAliases = vi.fn(async () => ({}))
    const plugin = hubSchedule({ providerOutput: "standalone" })

    await runPluginConfig(plugin, { root })
    await resolvePluginConfig(plugin, { build: { outDir: "dist" }, plugins: [{ vitehub: { providerOutput: { getImportAliases } } }], root })
    await runLifecycleHook(plugin.buildEnd)
    expect(getImportAliases).toHaveBeenCalledOnce()
    await runLifecycleHook(plugin.closeBundle)

    expect(getImportAliases).toHaveBeenCalledOnce()
  })

  it("bundles aliased helpers without retaining unrelated output in a workspace", async () => {
    const workspace = await scheduleProject("vitehub-schedule-aliased-output-", {
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
      "apps/web/package.json": '{"type":"module"}\n',
      "apps/web/server/lib/dist/report.mjs": "export const report = () => 'aliased-report'\n",
      "apps/web/server/lib/dist/unused.mjs": "export const unused = true\n",
      "apps/web/.vitehub/schedule-generations/earlier/sources/old.mjs": "export default {}\n",
      "apps/web/.output/old.mjs": "export default {}\n",
      "apps/web/server/schedules/cleanup.ts": [
        "import { defineSchedule } from '@vite-hub/schedule'",
        "import { report } from '@app/server/lib/dist/report.mjs'",
        "export default defineSchedule({ cron: '0 0 * * *', run: report })",
      ].join("\n"),
    })
    const root = join(workspace, "apps", "web")
    const plugin = hubSchedule({ providerOutput: "standalone" })
    await runPluginConfig(plugin, { root })
    await resolvePluginConfig(plugin, { build: { outDir: "dist" }, resolve: { alias: [{ find: "@app", replacement: root }] }, root })
    await runProviderOutputHooks(plugin)

    const entry = join(createDefaultVercelOutputRoot(root), "functions", "api", "vitehub", "schedules", "vercel", "cleanup.func", "index.mjs")
    await expect(readFile(entry, "utf8")).resolves.toContain("aliased-report")
    const retained = await readdir(join(root, ".vitehub", "schedule", "sources"), { recursive: true })
    expect(retained.some(file => file.endsWith("report.mjs"))).toBe(true)
    expect(retained.filter(file => /(?:^|[/\\])(?:\.vitehub|\.output|unused\.mjs)(?:$|[/\\])/.test(file))).toEqual([])
  })

  it("does not collect provider import aliases when no Schedule needs provider functions", async () => {
    const root = await tempRoot("vitehub-schedule-provider-aliases-")
    const getImportAliases = vi.fn(async () => ({}))
    const plugin = hubSchedule()

    await resolvePluginConfig(plugin, { build: { outDir: "dist" }, plugins: [{ vitehub: { providerOutput: { getImportAliases } } }], root })
    await runProviderOutputHooks(plugin)

    expect(getImportAliases).not.toHaveBeenCalled()
  })

  it("runs before downstream framework integrations that consume Provider Output config", () => {
    const plugin = hubSchedule()

    expect(plugin.enforce).toBe("pre")
  })

  it("invalidates registries for updates under a forwarded server directory", async () => {
    const root = await tempRoot("vitehub-schedule-hmr-")
    const serverDir = join(root, "backend")
    const plugin = hubSchedule()
    await runPluginConfig(plugin, { [VITEHUB_SERVER_DIRS]: [serverDir], root }, "serve")
    await resolvePluginConfig(plugin, root)
    const registry = {}
    const invalidateModule = vi.fn()

    hookHandler<(this: object, context: object) => void>(plugin.hotUpdate).call({
      environment: { config: { consumer: "client" }, moduleGraph: { getModuleById: () => registry, invalidateModule } },
    }, {
      file: join(serverDir, "schedules", "daily.ts"),
      server: { config: { root } },
    })

    expect(invalidateModule).toHaveBeenCalledWith(registry)
  })

  it("invalidates the registry in the Nitro environment graph", async () => {
    const root = await tempRoot("vitehub-schedule-hmr-env-")
    const plugin = hubSchedule()
    await runPluginConfig(plugin, { root }, "serve")
    await resolvePluginConfig(plugin, root)
    const nitroRegistry = {}
    const invalidateNitroModule = vi.fn()
    const send = vi.fn()

    hookHandler<(this: object, context: object) => void>(plugin.hotUpdate).call({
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
    const root = await scheduleProject("vitehub-schedule-nitro-config-", {
      "server/schedules/mirror.ts": scheduleSource("{ cron: '*/10 * * * *', run: () => {} }"),
    })

    const { result: config, userConfig } = await runNitroPlugin(root, undefined, {
      [VITEHUB_NITRO_CONFIG_CONTEXT]: true,
      nitro: cloudflareTriggers(["0 0 * * *"]),
    })

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        ...cloudflareTriggers(["0 0 * * *", "*/10 * * * *"]),
        modules: [join(root, ".vitehub/nitro/schedule/module.mjs")],
        plugins: [join(root, ".vitehub/nitro/schedule/plugin.ts")],
      },
    })
    await expect(readNitro(root, "plugin.ts")).resolves.toContain("cloudflare:scheduled")
    await expect(readNitro(root, "plugin.ts")).resolves.toContain("./provider-registry.js")
    await expect(readNitro(root, "plugin.ts")).resolves.toMatch(/await import\(".*[\\/]schedule[\\/](?:src|dist)[\\/]runtime[\\/]static\.(?:ts|js)"\)/)
    await expect(readNitro(root, "plugin.ts")).resolves.not.toMatch(/^import \{ executeCloudflareStaticSchedules \}/m)
    const moduleSource = await readNitro(root, "module.mjs")
    expect(moduleSource).toContain("build:before")
    expect(moduleSource).toContain("dedupeCloudflareCrons")
    expect(moduleSource).toContain("\"*/10 * * * *\"")
    expect(moduleSource).not.toContain("import type")
    expect(moduleSource).not.toContain(": Nitro")
    expect(moduleSource).not.toContain(": void")
    expect(moduleSource).not.toContain("cron is string")
    await expect(readNitro(root, "provider-registry.js")).resolves.toContain("[\"mirror\"]: async () => import(")
    await expect(readNitro(root, "provider-registry.d.ts")).resolves.toContain("ScheduleRegistryDefinition")
  })

  it("installs started Schedules without a cron tick next to a time-zoned Static Definition", async () => {
    const root = await scheduleProject("vitehub-schedule-started-nitro-", {
      "server/schedules/reminder.ts": scheduleSource("{ run: ({ payload }) => console.log(payload) }"),
      "server/schedules/daily.ts": "export default defineSchedule({ cron: '0 8 * * *', timeZone: 'Europe/Madrid', run: () => {} })\n",
    })

    const { userConfig } = await runNitroPlugin(root, undefined, {
      [VITEHUB_NITRO_CONFIG_CONTEXT]: true,
      plugins: [{ name: "@vite-hub/workflow/vite" }],
    })

    expect(userConfig).toMatchObject({ nitro: cloudflareTriggers(["0 6,7 * * *"]) })
    const pluginSource = await readNitro(root, "plugin.ts")
    expect(pluginSource).toContain(`import { installStartedSchedules } from ${JSON.stringify(ownRuntime("runtime"))}`)
    expect(pluginSource).toContain("installStartedSchedules({ registry: startedScheduleRegistry })")
    expect(pluginSource).not.toContain("StartedScheduleStore")
    expect(pluginSource).toContain('timeZoneCrons: {"daily":"0 6,7 * * *"}')
    await expect(readNitro(root, "started-registry.js")).resolves.toContain("[\"reminder\"]: async () => import(")
    const providerRegistry = await readNitro(root, "provider-registry.js")
    expect(providerRegistry).not.toContain("started-schedules")
    expect(providerRegistry).not.toContain("[\"reminder\"]")
  })

  it("keeps the run retention of the Process Runtime and adds no started Schedule store", async () => {
    const root = await scheduleProject("vitehub-schedule-started-process-", {
      "server/schedules/reminder.ts": "export default defineSchedule({ run: () => {} })\n",
    })

    await runPluginConfig(
      hubSchedule({ retention: "7 days", runtime: { catchUp: "1h", driver: "process", prefix: "app:schedule" } }),
      { plugins: [{ name: "@vite-hub/workflow/vite" }], root },
    )

    const pluginSource = await readNitro(root, "plugin.ts")
    expect(pluginSource).toContain(`const scheduleStoreOptions = { ...{\n  "prefix": "app:schedule",\n  "retention": "7 days"\n}, kvStore: scheduleKVStorage }`)
    expect(pluginSource).toContain("installStartedSchedules({ registry: startedScheduleRegistry })")
    expect(pluginSource).not.toContain("StartedScheduleStore")
    await expect(readNitro(root, "static-registry.js")).resolves.not.toContain("schedule-started")
  })

  it("installs an explicit Process Runtime through generated Nitro wiring", async () => {
    const root = await scheduleProject("vitehub-schedule-process-runtime-", {
      "server/schedules/report.ts": scheduleSource("{ cron: '*/10 * * * *', run: () => {} }"),
    })

    const { plugin, result: config, userConfig } = await runNitroPlugin(root, {
      providerOutput: false,
      runtime: { concurrency: 2, driver: "process", interval: "5s", prefix: "brujula:schedule" },
    }, {}, "serve")

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({ nitro: { plugins: [".vitehub/nitro/schedule/plugin.ts"] } })
    expect(userConfig).not.toHaveProperty("nitro.cloudflare")
    expect(userConfig).not.toHaveProperty("nitro.modules")

    const pluginSource = await readNitro(root, "plugin.ts")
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
    await expect(readNitro(root, "runtime-registry.js")).rejects.toThrow()
    await expect(readNitro(root, "static-registry.js")).resolves.toContain("server/schedules/report.ts")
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
    const root = await scheduleProject("vitehub-schedule-process-timings-", {
      "server/schedules/report.ts": scheduleSource("{ cron: '0 9 * * *', timeZone: 'Europe/Madrid', run: () => {} }"),
      "server/schedules/cleanup.ts": scheduleSource("{ cron: '*/5 * * * *', run: () => {} }"),
      "server/schedules/dynamic.ts": "import { defineSchedule } from '@vite-hub/schedule'\nconst cron = process.env.CRON ?? '* * * * *'\nexport default defineSchedule({ cron, run: () => {} })\n",
    })
    const generate = async (command: "build" | "serve") => {
      const plugin = hubSchedule({ projectRoot: root, providerOutput: false, runtime: { driver: "process" } })
      await runPluginConfig(plugin, { root }, command)
      return await readNitro(root, "plugin.ts")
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
    const root = await tempRoot("vitehub-schedule-empty-process-runtime-")
    const { plugin, result: config, userConfig } = await runNitroPlugin(root, {
      projectRoot: root,
      providerOutput: false,
      runtime: { driver: "process" },
    }, {}, "serve")

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({ nitro: { plugins: [".vitehub/nitro/schedule/plugin.ts"] } })
    const pluginSource = await readNitro(root, "plugin.ts")
    expect(pluginSource).toContain("staticScheduleRegistry from \"./static-registry.js\"")
    await expect(readNitro(root, "static-registry.js")).resolves.toContain("const registry = {")
    await resolvePluginConfig(plugin, root)
    expect(resolveScheduleRegistry(plugin)).toBe("\0#vitehub/schedule/registry")
    await expect(loadScheduleRegistry(plugin)).resolves.toContain("const registry = {")
  })

  it("lets the Process Runtime own Static Schedule execution when configured", async () => {
    const root = await scheduleProject("vitehub-schedule-process-static-", {
      "server/schedules/report.ts": scheduleSource("{ cron: '*/10 * * * *', run: () => {} }"),
      "src/cleanup.schedule.ts": cleanupSchedule,
    }, ["dist/client"])

    const plugin = hubSchedule({ runtime: { driver: "process" } })
    await runPluginConfig(plugin, { root })

    const pluginSource = await readNitro(root, "plugin.ts")
    expect(pluginSource).not.toContain("cloudflare:scheduled")
    expect(pluginSource).toContain("installProcessScheduleRuntime")
    expect(pluginSource).toContain("staticScheduleRegistry from \"./static-registry.js\"")
    const generatedStaticRegistry = await readNitro(root, "static-registry.js")
    await resolvePluginConfig(plugin, root)
    const runtimeRegistry = await loadScheduleRegistry(plugin)
    await expect(readFile(join(root, ".vitehub", "schedule", "registry.js"), "utf8")).rejects.toThrow()
    expect(runtimeRegistry).toContain("server/schedules/report.ts")
    expect(runtimeRegistry).toContain("src/cleanup.schedule.ts")
    expect(generatedStaticRegistry).toContain("server/schedules/report.ts")
    expect(generatedStaticRegistry).toContain("src/cleanup.schedule.ts")
    await resolvePluginConfig(plugin, { root })
    await runProviderOutputHooks(plugin)
    expect(existsSync(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"))).toBe(false)
    await expect(readNetlifySchedule(root)).rejects.toThrow()
  })

  it("honors explicit Nitro Provider Wake output with the Process Runtime", async () => {
    const root = await scheduleProject("vitehub-schedule-process-nitro-output-", {
      "src/cleanup.schedule.ts": cleanupSchedule,
    })

    await runNitroPlugin(root, { projectRoot: root, providerOutput: "nitro", runtime: { driver: "process" } })

    await expect(readNitro(root, "plugin.ts")).resolves.toContain("cloudflare:scheduled")
    await expect(readNitro(root, "static-registry.js")).resolves.not.toContain("src/cleanup.schedule.ts")
    await expect(readNitro(root, "module.mjs")).resolves.toContain("\"0 0 * * *\"")
  })

  it("honors explicit standalone Provider Wake output with the Process Runtime", async () => {
    const root = await scheduleProject("vitehub-schedule-process-standalone-output-", {
      "src/cleanup.schedule.ts": cleanupSchedule,
    }, ["dist/client"])

    await buildStandalone(root, { runtime: { driver: "process" } })

    await expect(readNitro(root, "plugin.ts")).resolves.not.toContain("cloudflare:scheduled")
    await expect(readNitro(root, "static-registry.js")).resolves.not.toContain("src/cleanup.schedule.ts")
    await expect(readWrangler(root)).resolves.toContain("\"0 0 * * *\"")
    await expect(readNetlifySchedule(root)).resolves.toContain("schedule: \"0 0 * * *\"")
  })

  it("snapshots schedules before deferred Provider Output finalization", async () => {
    const root = await scheduleProject("vitehub-schedule-provider-output-snapshot-", {
      "src/cleanup.schedule.ts": globalCleanupSchedule,
    }, ["dist/client"])
    const scheduleFile = join(root, "src", "cleanup.schedule.ts")

    const prepareSources = async (sources: { resolve: (path: string) => string }) => {
      const retainedFile = sources.resolve(scheduleFile)
      await writeFile(retainedFile, `${await readFile(retainedFile, "utf8")}\n// Owner decoration.\n`)
    }
    const plugin = hubSchedule({ providerOutput: "standalone" })
    await runPluginConfig(plugin, { root })
    await resolvePluginConfig(plugin, { plugins: [{ vitehub: { providerOutput: { prepareSources } } }], root })
    await runLifecycleHook(plugin.buildEnd)

    await expect(readFile(scheduleFile, "utf8")).resolves.not.toContain("Owner decoration.")
    await writeFile(scheduleFile, "export default defineSchedule({ cron: '5 0 * * *', run: () => {} })\n", "utf8")
    await runLifecycleHook(plugin.closeBundle)

    await expect(readWrangler(root)).resolves.toContain("\"0 0 * * *\"")
    await expect(readWrangler(root)).resolves.not.toContain("\"5 0 * * *\"")
    const registry = await readRegistry(root)
    expect(registry).toContain("./sources/")
    expect(registry).not.toContain("schedule-generations")
    const providerOutputs = await Promise.all([
      readFile(join(createDefaultCloudflareOutputRoot(root), "index.js"), "utf8"),
      readFile(join(root, ".vitehub", "schedule", "deno-cron.mjs"), "utf8"),
      readNetlifySchedule(root),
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
    const root = await scheduleProject("vitehub-schedule-provider-output-invalid-", {
      "src/cleanup.schedule.ts": "export default defineSchedule({ cron: getCron(), run: () => {} })\n",
    })

    const plugin = hubSchedule({ providerOutput: "standalone" })
    await runPluginConfig(plugin, { root })
    const config = { build: { outDir: "dist/client" }, command: "build", plugins: [], resolve: { alias: [] }, root }
    await resolvePluginConfig(plugin, config)
    const catalog = useProviderOutputCatalog(config)
    const write = vi.fn(async () => undefined)
    contributeProviderDeploymentOutput(catalog, { owner: "blob", rootDir: root, write })

    await expect(runLifecycleHook(plugin.buildEnd)).rejects.toThrow()
    await finalizeProviderDeploymentOutputs(catalog)

    expect(write).not.toHaveBeenCalled()
  })

  it("preserves forwarded server directories in standalone Provider Output", async () => {
    const root = await scheduleProject("vitehub-schedule-forwarded-standalone-output-", {
      "backend/schedules/daily.ts": scheduleSource("{ cron: '0 2 * * *', run: () => {} }"),
    }, ["dist/client"])
    const serverDir = join(root, "backend")

    await buildStandalone(root, {}, { [VITEHUB_SERVER_DIRS]: [serverDir] })

    const config = await readVercelConfig(root)
    expect(config.crons).toContainEqual({
      path: "/api/vitehub/schedules/vercel/daily",
      schedule: "0 2 * * *",
    })
  })

  it("emits server schedules in explicit standalone Provider Wake output", async () => {
    const root = await scheduleProject("vitehub-schedule-server-standalone-output-", {
      "server/schedules/report.ts": scheduleSource("{ cron: '0 9 * * *', run: () => {} }"),
    }, ["dist/client"])

    await buildStandalone(root)

    await expect(readWrangler(root)).resolves.toContain("\"0 9 * * *\"")
    await expect(readNetlifySchedule(root, "report")).resolves.toContain("schedule: \"0 9 * * *\"")
  })

  it.each(["cloudflare-module", "cloudflare_module", "cloudflare-durable"])("writes an empty cron list for a %s build with no Schedule cron, so a deploy removes the old cron", (preset) => {
    const nitro = { options: { preset } }
    nitroSetup(hubSchedule())(nitro)

    expect(nitro.options).toMatchObject(cloudflareTriggers([]))
  })

  it("keeps the crons of the app in a Cloudflare build with no Schedule cron", () => {
    const nitro = { options: { preset: "cloudflare-module", ...cloudflareTriggers(["0 5 * * *"]) } }
    nitroSetup(hubSchedule())(nitro)

    expect(nitro.options).toMatchObject(cloudflareTriggers(["0 5 * * *"]))
  })

  it.each([false, "standalone"] as const)("writes no cron list when providerOutput is %s, so a deploy keeps the crons set outside the build", (providerOutput) => {
    const nitro = { options: { preset: "cloudflare-module" } }
    nitroSetup(hubSchedule({ providerOutput }))(nitro)

    expect(nitro.options).toEqual({ preset: "cloudflare-module" })
  })

  it("writes an empty cron list when providerOutput is nitro", () => {
    const nitro = { options: { preset: "cloudflare-module" } }
    nitroSetup(hubSchedule({ providerOutput: "nitro" }))(nitro)

    expect(nitro.options).toMatchObject(cloudflareTriggers([]))
  })

  it.each(["cloudflare-pages", "node-server", "nitro-prerender"])("writes no Cloudflare cron list for a %s build", (preset) => {
    const nitro = { options: { preset } }
    nitroSetup(hubSchedule())(nitro)

    expect(nitro.options).toEqual({ preset })
  })

  it("removes the cron of the last Schedule from the standalone Cloudflare Worker and keeps the crons of the app", async () => {
    const root = await scheduleProject("vitehub-schedule-standalone-last-", {
      "server/schedules/report.ts": scheduleSource("{ cron: '0 9 * * *', run: () => {} }"),
    }, ["dist/client"])
    await buildStandalone(root)
    const config = JSON.parse(await readWrangler(root)) as { triggers: { crons: string[] } }
    expect(config.triggers.crons).toEqual(["0 9 * * *"])
    await writeFile(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"), JSON.stringify({ ...config, triggers: { crons: ["0 5 * * *", "0 9 * * *"] } }))

    await rm(join(root, "server/schedules/report.ts"))
    await buildStandalone(root)

    expect(JSON.parse(await readWrangler(root)).triggers.crons).toEqual(["0 5 * * *"])
  })

  it("writes standalone Provider Output only for the host of Nitro's resolved preset", async () => {
    const root = await scheduleProject("vitehub-schedule-nitro-preset-output-", {
      "server/schedules/report.ts": scheduleSource("{ cron: '0 9 * * *', run: () => {} }"),
    }, ["dist/client"])

    const plugin = hubSchedule({ projectRoot: root, providerOutput: "standalone" })
    const nitroModule = plugin.nitro as { setup: (nitro: { options: { preset: string } }) => void }
    nitroModule.setup({ options: { preset: "netlify" } })
    nitroModule.setup({ options: { preset: "nitro-prerender" } })
    await runPluginConfig(plugin, { root })
    await resolvePluginConfig(plugin, { root })
    await runProviderOutputHooks(plugin)

    await expect(readNetlifySchedule(root, "report")).resolves.toContain("schedule: \"0 9 * * *\"")
    expect(existsSync(createDefaultCloudflareOutputRoot(root))).toBe(false)
    expect(existsSync(createDefaultVercelOutputRoot(root))).toBe(false)
    expect(existsSync(join(root, ".vitehub", "schedule", "deno-cron.mjs"))).toBe(false)
  })

  it("writes a resolvable Process Runtime registry for direct Nitro config integration", async () => {
    const root = await scheduleProject("vitehub-schedule-direct-nitro-process-", {
      "server/schedules/report.ts": scheduleSource("{ cron: '0 9 * * *', run: () => {} }"),
    })

    await expect(createScheduleNitroConfig({
      command: "serve",
      providerOutput: false,
      root,
      runtime: { driver: "process" },
    })).resolves.toMatchObject({
      plugins: [".vitehub/nitro/schedule/plugin.ts"],
    })

    const pluginSource = await readNitro(root, "plugin.ts")
    expect(pluginSource).toContain("staticScheduleRegistry from \"./static-registry.js\"")
    await expect(readNitro(root, "runtime-registry.js")).rejects.toThrow()
    await expect(readNitro(root, "static-registry.js")).resolves.toContain("server/schedules/report.ts")
  })

  it("does not infer a Process Runtime from Nitro or discovered definitions", async () => {
    const root = await scheduleProject("vitehub-schedule-no-process-runtime-", {
      "server/schedules/report.ts": "export default defineSchedule({ cron: '* * * * *', run: () => {} })\n",
    })

    await runPluginConfig(hubSchedule(), { root }, "serve")

    const pluginSource = await readNitro(root, "plugin.ts")
    expect(pluginSource).not.toContain("installProcessScheduleRuntime")
    await expect(readNitro(root, "runtime-registry.js")).rejects.toThrow()
  })

  it("adds no dev endpoint or Nitro dev handler, and contributes the schedule operations", async () => {
    const root = await tempRoot("vitehub-schedule-no-dev-handler-")
    const plugin = hubSchedule({ projectRoot: root })
    expect(plugin.configureServer).toBeUndefined()
    const serveConfig: Record<PropertyKey, unknown> = { nitro: { baseURL: "/app/" }, root }
    await runPluginConfig(plugin, serveConfig, "serve")

    expect(JSON.stringify(serveConfig.nitro)).not.toContain("dev-handler")
    expect(JSON.stringify(serveConfig.nitro)).not.toContain("/_vitehub/schedule/dev")
    const [contribution] = (plugin.vitehub as { operations: Array<{ export: string, load(): Promise<readonly { name: string }[]>, module: string }> }).operations
    expect(contribution).toMatchObject({ export: "scheduleOperations", module: expect.stringMatching(/[\\/]schedule[\\/](?:src|dist)[\\/]operations\.(?:ts|js)$/) })
    expect((await contribution!.load()).map(operation => operation.name)).toEqual(["schedule.runs", "schedule.attempts", "schedule.run", "schedule.list", "schedule.start", "schedule.cancel"])
  })

  it("rejects invalid Process Runtime options before generating Nitro code", async () => {
    const root = await scheduleProject("vitehub-schedule-invalid-process-", {
      "server/schedules/report.ts": "export default defineSchedule({ cron: '* * * * *', run: () => {} })\n",
    })

    for (const runtime of [
      { driver: "process", interval: "0s" },
      { driver: "process", interval: "60001ms" },
      { concurrency: 0, driver: "process" },
      { driver: "process", prefix: 1 },
    ]) {
      await expect(runPluginConfig(hubSchedule({ runtime: runtime as never }), { root }, "serve")).rejects.toThrow("Process Runtime")
    }
  })

  it("discovers project server schedules when the Vite root is nested", async () => {
    const root = await scheduleProject("vitehub-schedule-nested-root-", {
      "app/src/cleanup.schedule.ts": cleanupSchedule,
      "server/schedules/sync.ts": scheduleSource("{ cron: '0 4 * * *', run: () => {} }"),
    })
    const appRoot = join(root, "app")

    const { plugin, result: config, userConfig } = await runNitroPlugin(appRoot)
    await resolvePluginConfig(plugin, appRoot)
    const registry = await loadScheduleRegistry(plugin)

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        ...cloudflareTriggers(["0 4 * * *"]),
        modules: ["./.vitehub/nitro/schedule/module.mjs"],
        plugins: [".vitehub/nitro/schedule/plugin.ts"],
      },
    })
    await expect(readNitro(root, "plugin.ts")).resolves.toContain("cloudflare:scheduled")
    await expect(readNitro(root, "module.mjs")).resolves.toContain("\"0 4 * * *\"")
    await expect(readNitro(root, "module.mjs")).resolves.not.toContain("\"0 0 * * *\"")
    await expect(readNitro(appRoot, "plugin.ts")).rejects.toThrow()
    expect(registry).toContain("[\"cleanup\"]: async () => import(")
    expect(registry).toContain("[\"sync\"]: async () => import(")
    expect(registry).toContain(`import(${JSON.stringify(join(root, "app", "src", "cleanup.schedule.ts"))})`)
    expect(registry).toContain(`import(${JSON.stringify(join(root, "server", "schedules", "sync.ts"))})`)
  })

  it("does not install Nitro plugin output for suffix-only standalone schedules by default", async () => {
    const root = await scheduleProject("vitehub-schedule-standalone-", {
      "src/cleanup.schedule.ts": cleanupSchedule,
    })

    const config = await runPluginConfig(hubSchedule(), { root })

    expect(config).toBeNull()
    await expect(readNitro(root, "plugin.ts")).rejects.toThrow()
    await expect(readNitro(root, "module.mjs")).rejects.toThrow()
  })

  it("adds standalone schedules to Vercel's Nitro output config", async () => {
    const root = await scheduleProject("vitehub-schedule-vercel-", {
      "src/cleanup.schedule.ts": cleanupSchedule,
    })

    const { userConfig } = await runNitroPlugin(root, { providerOutput: "standalone" }, {
      nitro: {
        preset: "vercel",
        ...vercelCronConfig([
          { path: "/api/user", schedule: "5 0 * * *" },
          { path: "/api/vitehub/schedules/vercel/authored", schedule: "10 0 * * *" },
          cleanupCron("15 0 * * *"),
        ]),
      },
    })

    expect(userConfig).toMatchObject({
      nitro: vercelCronConfig([
        { path: "/api/user", schedule: "5 0 * * *" },
        { path: "/api/vitehub/schedules/vercel/authored", schedule: "10 0 * * *" },
        cleanupCron(),
      ]),
    })
    expect(userConfig).not.toHaveProperty("nitro.plugins")
  })

  it("adds auto-selected standalone schedules to Vercel's Nitro output config", async () => {
    const root = await scheduleProject("vitehub-schedule-vercel-auto-", {
      "src/cleanup.schedule.ts": globalCleanupSchedule,
    })

    const nitro = await createScheduleNitroConfig({ command: "build", nitro: { preset: "vercel" }, root })
    expect(nitro).toMatchObject(vercelCronConfig([cleanupCron()]))
  })

  it("does not add auto-selected Vercel crons when Process Runtime owns the schedule", async () => {
    const root = await scheduleProject("vitehub-schedule-vercel-auto-process-", {
      "src/cleanup.schedule.ts": globalCleanupSchedule,
    })

    const nitro = await createScheduleNitroConfig({ command: "build", nitro: { preset: "vercel" }, root, runtime: { driver: "process" } })
    expect(nitro).not.toHaveProperty("vercel.config.crons")
  })

  it.each(["NITRO_PRESET", "SERVER_PRESET"])("adds standalone schedules to Vercel Nitro config selected by %s", async (environmentVariable) => {
    const root = await scheduleProject("vitehub-schedule-vercel-env-", {
      "src/cleanup.schedule.ts": globalCleanupSchedule,
    })
    vi.stubEnv(environmentVariable, "vercel")
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const nitro = await createScheduleNitroConfig({ command: "build", providerOutput: "standalone", root })
    expect(nitro).toMatchObject(vercelCronConfig([cleanupCron()]))
  })

  it("can force Nitro plugin output for suffix schedules", async () => {
    const root = await scheduleProject("vitehub-schedule-force-nitro-", {
      "src/cleanup.schedule.ts": cleanupSchedule,
    })

    const { result: config, userConfig } = await runNitroPlugin(root, { providerOutput: "nitro" })

    expect(config).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        ...cloudflareTriggers(["0 0 * * *"]),
        modules: ["./.vitehub/nitro/schedule/module.mjs"],
        plugins: [".vitehub/nitro/schedule/plugin.ts"],
      },
    })
  })

  it("preserves existing Nitro build hooks while adding schedule Provider Output", async () => {
    const root = await scheduleProject("vitehub-schedule-nitro-hooks-", {
      "server/schedules/mirror.ts": scheduleSource("{ cron: '0 4 * * *', run: () => {} }"),
    })
    const calls: string[] = []
    const { result: config, userConfig } = await runNitroPlugin(root, undefined, {
      nitro: { hooks: { "build:before": () => calls.push("existing") } },
    })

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
    const root = await scheduleProject("vitehub-schedule-nitro-skip-", {
      "server/schedules/sync.ts": scheduleSource("{ cron: '0 4 * * *', run: () => {} }"),
    }, ["dist/client"])

    const plugin = hubSchedule()
    await runPluginConfig(plugin, { root })
    await resolvePluginConfig(plugin, { root })
    await runLifecycleHook(plugin.buildEnd)
    expect(existsSync(join(root, ".vitehub", "schedule-generations"))).toBe(false)
    await runLifecycleHook(plugin.closeBundle)

    expect(existsSync(join(createDefaultCloudflareOutputRoot(root), "wrangler.json"))).toBe(false)
    await expect(readNitro(root, "provider-registry.js")).resolves.toContain("server/schedules/sync.ts")
  })

  it("does not prepare a Workflow runtime when no schedules are defined", async () => {
    const root = await tempRoot("vitehub-schedule-empty-workflow-")
    const prepareScheduleRuntime = vi.fn(async () => ({
      bundleAlias: {},
      native: false,
      registryFile: join(root, "workflow-registry.js"),
      runtimeModules: { state: "/workflow/runtime/state.js", vercelVite: "/workflow/runtime/vercel-vite.js" },
    }))
    const plugin = hubSchedule()
    await runPluginConfig(plugin, { root })
    await resolvePluginConfig(plugin, { plugins: [{ vitehub: { workflow: { prepareScheduleRuntime } } }], root })

    await runLifecycleHook(plugin.buildEnd)

    expect(prepareScheduleRuntime).not.toHaveBeenCalled()
  })

  it("keeps suffix standalone output when server schedules use Nitro provider output", async () => {
    const root = await scheduleProject("vitehub-schedule-mixed-output-", {
      "server/schedules/sync.ts": scheduleSource("{ cron: '0 4 * * *', run: () => {} }"),
      "src/cleanup.schedule.ts": cleanupSchedule,
    }, ["dist/client"])

    const { plugin, userConfig } = await runNitroPlugin(root)
    await resolvePluginConfig(plugin, { root })
    await runProviderOutputHooks(plugin)

    expect(userConfig).toMatchObject({ nitro: cloudflareTriggers(["0 4 * * *"]) })
    await expect(readNitro(root, "module.mjs")).resolves.toContain("\"0 4 * * *\"")
    await expect(readNitro(root, "module.mjs")).resolves.not.toContain("\"0 0 * * *\"")
    await expect(readRegistry(root)).resolves.toContain("\"cleanup\"")
    await expect(readRegistry(root)).resolves.not.toContain("\"sync\"")
    await expect(readWrangler(root)).resolves.toContain("\"0 0 * * *\"")
    await expect(readWrangler(root)).resolves.not.toContain("\"0 4 * * *\"")
    await expect(readNetlifySchedule(root)).resolves.toContain("schedule: \"0 0 * * *\"")
    await expect(readNetlifySchedule(root, "sync")).rejects.toThrow()
  })

  it("keeps suffix Schedule discovery relative to a nested Vite root", async () => {
    const projectRoot = await scheduleProject("vitehub-schedule-project-root-", {
      "apps/web/src/cleanup.schedule.ts": globalCleanupSchedule,
      "apps/sibling/src/noise.schedule.ts": "export default defineSchedule({ cron: '0 1 * * *', run: () => {} })\n",
    })
    const viteRoot = join(projectRoot, "apps", "web")

    const plugin = hubSchedule({ projectRoot })
    await runPluginConfig(plugin, { root: viteRoot })
    await resolvePluginConfig(plugin, { build: { outDir: "dist" }, root: viteRoot })
    await runProviderOutputHooks(plugin)

    const registry = await readRegistry(projectRoot)
    expect(registry).toContain('"cleanup"')
    expect(registry).not.toContain("noise")
  })

  it("serves a stable lazy registry for discovered schedule files", async () => {
    const root = await scheduleProject("vitehub-schedule-vite-", {
      "src/cleanup.schedule.ts": "export default null\n",
      "src/reports.schedule.ts": "export default defineSchedule({ cron: \"0 0 * * *\", run: () => {} })\n",
    })

    const plugin = hubSchedule({ projectRoot: root })
    await resolvePluginConfig(plugin, root)
    const registry = await loadScheduleRegistry(plugin)

    expect(resolveScheduleRegistry(plugin)).toBe("\0#vitehub/schedule/registry")
    expect(registry).toContain("[\"cleanup\"]: async () => import(")
    expect(registry).toContain("[\"reports\"]: async () => import(")
    expect(registry).toContain(`import(${JSON.stringify(join(root, "src", "cleanup.schedule.ts"))})`)
  })

  it("serves server schedules from the stable lazy registry", async () => {
    const root = await scheduleProject("vitehub-schedule-registry-server-", {
      "server/schedules/sync.ts": "export default defineSchedule({ cron: \"0 4 * * *\", run: () => {} })\n",
    })

    const plugin = hubSchedule({ providerOutput: false })
    await resolvePluginConfig(plugin, root)
    const registry = await loadScheduleRegistry(plugin)

    expect(registry).toContain(`["sync"]: async () => import(${JSON.stringify(join(root, "server", "schedules", "sync.ts"))})`)
  })

  it("serves an empty registry without special cases", async () => {
    const root = await tempRoot("vitehub-schedule-vite-empty-")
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
      const root = await scheduleProject("vitehub-schedule-unsupported-cron-", {
        "close-month.schedule.ts": "export default defineSchedule({\n  cron: '59 23 L * *',\n  run: () => {},\n})\n",
      })
      const file = join(root, "close-month.schedule.ts")

      await expect(createScheduleNitroConfig({ command, root, runtime: { driver: "process" } })).rejects.toMatchObject({
        code: "SCHEDULE_CRON_UNSUPPORTED",
        message: `[vitehub] ${file}:2: \`defineSchedule()\` uses cron "59 23 L * *", which the Schedule runtime cannot read: Failed to parse L: L is NaN.`,
      })
    })

    it("checks only the last cron property in a JavaScript Definition", async () => {
      const root = await scheduleProject("vitehub-schedule-shadowed-cron-", {
        "cleanup.schedule.js": "export default defineSchedule({ cron: '59 23 L * *', cron: '0 4 * * 1-5', run: () => {} })\n",
      })

      await expect(createScheduleNitroConfig({ command: "build", root, runtime: { driver: "process" } })).resolves.not.toBeNull()
    })

    it.each([
      { cron: "0\t4 * * 1-5", override: undefined },
      { cron: "99 4 * * *", override: { cleanup: "0 4 * * 1-5" } },
    ])("builds and dispatches a Cloudflare wake for $cron", async ({ cron, override }) => {
      const root = await scheduleProject("vitehub-schedule-cloudflare-effective-cron-", {
        "server/schedules/cleanup.ts": `export default defineSchedule({ cron: ${JSON.stringify(cron)}, run: () => {} })\n`,
      })

      const config = await createScheduleNitroConfig({ command: "build", cron: override, nitro: { preset: "cloudflare" }, root })
      const expectedTrigger = "0 4 * * MON,TUE,WED,THU,FRI"
      expect(config).toMatchObject(cloudflareTriggers([expectedTrigger]))
      const handler = vi.fn()
      const scheduledAt = new Date("2026-11-30T04:00:00Z")
      await executeCloudflareStaticSchedules({ cron: expectedTrigger, scheduledTime: scheduledAt.getTime() }, {
        cronOverrides: override,
        registry: { cleanup: async () => ({ default: defineSchedule({ cron, run: handler }) }) },
        triggerCrons: { cleanup: expectedTrigger },
      })
      expect(handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: `srun_static_cleanup_${scheduledAt.toISOString()}`, scheduledAt }))
    })

    function createHourlyCleanup(prefix: string) {
      return scheduleProject(prefix, {
        "server/schedules/cleanup.ts": scheduleSource("{ cron: '0 * * * *', run: () => { globalThis.cleanupRuns = (globalThis.cleanupRuns ?? 0) + 1 } }"),
      }, ["dist/client"])
    }

    it.each([
      { override: { cleanup: "0 0 * * *" }, expected: "2026-07-16T00:00:00.000Z" },
      { override: undefined, expected: "2026-07-15T02:00:00.000Z" },
    ])("previews $expected inside the generated Netlify wake", async ({ override, expected }) => {
      const root = await createHourlyCleanup("vitehub-schedule-netlify-preview-")
      await writeFiles(root, {
        "server/schedules/cleanup.ts": [
          "import { defineSchedule, useSchedule } from '@vite-hub/schedule'",
          "export default defineSchedule({ cron: '0 4 * * *', timeZone: 'Europe/Madrid', async run() {",
          "  const [error, dates] = await useSchedule('cleanup').nextOccurrences({ from: '2026-07-15T00:00:00Z', limit: 1 })",
          "  globalThis.netlifySchedulePreview = error?.code ?? dates?.map(date => date.toISOString())",
          "} })",
        ].join("\n"),
      })
      await buildStandalone(root, override ? { cron: override } : {})

      const { default: handler } = await import(pathToFileURL(join(createDefaultNetlifyOutputRoot(root), "functions", "vitehub-schedule-cleanup.mjs")).href)
      vi.setSystemTime(new Date("2026-07-15T02:01:00Z"))
      onTestFinished(() => {
        vi.useRealTimers()
        Reflect.deleteProperty(globalThis, "netlifySchedulePreview")
      })
      expect((await handler(new Request("https://example.test/"))).status).toBe(204)
      expect(Reflect.get(globalThis, "netlifySchedulePreview")).toEqual([expected])
    })

    it("writes the build's cron in place of the declared one in standalone output", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-")
      const plugin = await buildStandalone(root, { cron: { cleanup: "0 0 * * *" } })

      expect((await readVercelConfig(root)).crons).toEqual([cleanupCron()])
      await expect(readNetlifySchedule(root)).resolves.toContain("schedule: \"0 0 * * *\"")
      expect(JSON.parse(await readWrangler(root)).triggers.crons).toEqual(["0 0 * * *"])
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
      onTestFinished(() => { vi.unstubAllEnvs() })
      await vercelFunction({ headers: { authorization: "Bearer cron-secret" }, url: "/api/vitehub/schedules/vercel/cleanup" }, response)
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
      await writeFiles(root, {
        "src/cleanup.schedule.ts": "export default defineSchedule({ cron: '0 * * * *', run: () => {} })\n",
      })

      const nitro = await createScheduleNitroConfig({ command: "build", cron: { cleanup: "0 0 * * *" }, nitro: { preset: "vercel" }, root })
      expect(nitro).toMatchObject(vercelCronConfig([cleanupCron()]))
    })

    it.each([undefined, "home"])("splits cron overrides across builds for %s", async (runner) => {
      vi.stubEnv("VITEHUB_RUNNER", runner)
      onTestFinished(() => { vi.unstubAllEnvs() })
      const root = await scheduleProject("vitehub-schedule-placement-", {
        "server/schedules/cleanup.ts": scheduleSource("{ cron: '0 * * * *', run: () => {} }"),
        "server/schedules/learn.ts": scheduleSource("{ cron: '0 * * * *', runner: 'home', run: () => {} }"),
      }, ["dist/client"])
      const cron = { cleanup: "0 1 * * *", learn: "0 2 * * *" }
      const config = await createScheduleNitroConfig({ command: "build", cron, nitro: { preset: "cloudflare" }, root })
      expect(config).toMatchObject(cloudflareTriggers([runner ? cron.learn : cron.cleanup]))
    })

    it("registers the build's cron with Nitro's Cloudflare wake and matches triggers to it", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-nitro-cloudflare-")
      const { userConfig } = await runNitroPlugin(root, { cron: { cleanup: "0 0 * * *" } }, { [VITEHUB_NITRO_CONFIG_CONTEXT]: true })

      expect(userConfig).toMatchObject({ nitro: cloudflareTriggers(["0 0 * * *"]) })
      const pluginSource = await readNitro(root, "plugin.ts")
      expect(pluginSource).toContain("executeCloudflareStaticSchedules(event, { cronOverrides: {\"cleanup\":\"0 0 * * *\"}, registry: scheduleRegistry, triggerCrons: {\"cleanup\":\"0 0 * * *\"} })")
      expect(pluginSource).toContain('setHostScheduleInventory({ timings: {"cleanup":{"cron":"0 0 * * *","timeZone":"UTC"}} })')
    })

    it("writes weekday names in Nitro's Cloudflare triggers with tab-separated cron fields", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-nitro-cloudflare-weekdays-")
      const { userConfig } = await runNitroPlugin(root, { cron: { cleanup: "0\t4 * * 1-5" } }, { [VITEHUB_NITRO_CONFIG_CONTEXT]: true })

      expect(userConfig).toMatchObject({ nitro: cloudflareTriggers(["0 4 * * MON,TUE,WED,THU,FRI"]) })
      await expect(readNitro(root, "module.mjs")).resolves.toContain("\"0 4 * * MON,TUE,WED,THU,FRI\"")
      await expect(readNitro(root, "plugin.ts")).resolves.toContain('triggerCrons: {"cleanup":"0 4 * * MON,TUE,WED,THU,FRI"}')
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
        const plugin = await readNitro(root, "plugin.ts")
        expect(plugin).toMatch(/"timings": \{\s*"cleanup": \{\s*"cron": "0 0 \* \* \*",\s*"timeZone": "UTC"\s*\}\s*\}/)
      }
    })

    it("fails the build when a Process Runtime cron override is not a cron", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-process-invalid-")

      await expect(createScheduleNitroConfig({ command: "build", cron: { cleanup: "every day" }, root, runtime: { driver: "process" } }))
        .rejects.toThrow()
    })

    it("reports a hint when the Process Runtime claims occurrences in memory", async () => {
      const appRoot = await tempRoot("vitehub-schedule-process-memory-hint-app-")
      const root = await createHourlyCleanup("vitehub-schedule-process-memory-hint-")
      const warn = vi.fn()
      const plugin = hubSchedule({ projectRoot: root, runtime: { driver: "process" } })
      await resolvePluginConfig(plugin, { logger: { warn }, root: appRoot })

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("The Process Runtime claims each Schedule occurrence in memory"))
      expect(await readHints(appRoot)).toMatchObject({ command: "build", hints: [{ code: "SCHEDULE_PROCESS_CLAIMS_IN_MEMORY", docs: "https://vitehub.dev/docs/schedule/diagnostics/schedule_process_claims_in_memory" }] })
      await expect(readHints(root)).rejects.toMatchObject({ code: "ENOENT" })
    })

    it("reports a hint when a Cloudflare build keeps Schedule runs in Worker memory", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-worker-memory-hint-")
      const warn = vi.fn()

      await createScheduleNitroConfig({ command: "build", hints: { command: "build", logger: { warn }, root }, nitro: { preset: "cloudflare-module" }, root } as never)

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Static cron runs do not appear"))
      expect(await readHints(root)).toMatchObject({ command: "build", hints: [{ code: "SCHEDULE_RUNS_IN_WORKER_MEMORY", docs: "https://vitehub.dev/docs/schedule/diagnostics/schedule_runs_in_worker_memory" }] })
    })

    it.each([
      { preset: "cloudflare-module", nitro: {}, expected: ["SCHEDULE_RUNS_IN_WORKER_MEMORY"] },
      { preset: "node-server", nitro: { preset: "cloudflare-module" }, expected: [] },
    ])("uses Nitro's resolved $preset preset for the Worker memory hint", async ({ preset, nitro, expected }) => {
      const root = await createHourlyCleanup("vitehub-schedule-resolved-preset-")
      const { plugin, userConfig } = await runNitroPlugin(root, { providerOutput: false }, { nitro })
      hookHandler<(nitro: object) => void>(Reflect.get(Object(plugin.nitro), "setup"))({ options: { preset } })
      await resolvePluginConfig(plugin, userConfig)

      expect((await readHints(root)).hints.map(hint => hint.code)).toEqual(expected)
    })

    it.each(["node-server", "vercel"])("does not report the Worker memory hint for %s", async (preset) => {
      const root = await createHourlyCleanup(`vitehub-schedule-worker-memory-${preset}-`)

      await createScheduleNitroConfig({ command: "build", nitro: { preset }, root })

      expect((await readHints(root)).hints).toEqual([])
    })

    it("accepts the cron when host output wakes Static Schedules beside the Process Runtime", async () => {
      const root = await createHourlyCleanup("vitehub-schedule-cron-override-process-split-")

      await expect(createScheduleNitroConfig({ command: "build", cron: { cleanup: "0 0 * * *" }, providerOutput: "nitro", root, runtime: { driver: "process" } }))
        .resolves.toMatchObject(cloudflareTriggers(["0 0 * * *"]))
      const plugin = await buildStandalone(root, { cron: { cleanup: "0 0 * * *" }, runtime: { driver: "process" } })
      expect(plugin).toBeDefined()
      expect((await readVercelConfig(root)).crons).toEqual([cleanupCron()])
    })
  })
})
