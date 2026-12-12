import { existsSync } from "node:fs"
import { workflowRuntimeModule } from "../src/internal/runtime-modules.ts"
import { EventEmitter } from "node:events"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { build } from "esbuild"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createWorkflowDevPluginModule, workflowDevGeneratedDir } from "../src/internal/dev-registry.ts"
import * as devRegistry from "../src/internal/dev-registry.ts"
import { hubWorkflow } from "../src/vite.ts"
import { VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"

import type { ResolvedWorkflowOptions, WorkflowOptions } from "../src/types.ts"

let root: string | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  if (root) await rm(root, { force: true, recursive: true })
  root = undefined
})

function workflowModule(name: string, result = name): string {
  return [
    "import { defineWorkflow } from '@vite-hub/workflow'",
    "",
    `export default defineWorkflow({ run: async () => ({ result: ${JSON.stringify(result)} }) })`,
    "",
  ].join("\n")
}

async function createApp(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), "vitehub-workflow-dev-registry-"))
  await writeFile(join(root, "package.json"), "{\"type\":\"module\"}\n")
  await mkdir(join(root, "server/workflows"), { recursive: true })
  await writeFile(join(root, "server/workflows/welcome.ts"), workflowModule("welcome"))
  return root
}

type ConfigHook = (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => Promise<unknown>

function configHook(options?: WorkflowOptions): ConfigHook {
  const hook = hubWorkflow(options).config
  if (!hook || typeof hook === "function") throw new TypeError("Expected the hubWorkflow config hook to be an object hook.")
  expect(hook.order).toBe("pre")
  return hook.handler as unknown as ConfigHook
}

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 30_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Condition was not met in 30 seconds.")
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

describe("Workflow dev registry", () => {
  it("leaves the run history out of the plugin outside `vite dev`", () => {
    const code = createWorkflowDevPluginModule({ driver: "vercel" })
    expect(code).not.toContain("enableWorkflowDevRuns")
    expect(code).not.toContain("runtime/dev-runs")
  })

  it("turns on the run history only in `vite dev`", () => {
    const code = createWorkflowDevPluginModule({ driver: "vercel" }, true)
    expect(code).toContain(`import { enableWorkflowDevRuns } from ${JSON.stringify(workflowRuntimeModule("dev-runs"))}`)
    expect(code).toContain("  enableWorkflowDevRuns()\n")
  })

  it.each<ResolvedWorkflowOptions>([
    { driver: "vercel" },
    { driver: "cloudflare" },
    { driver: "openworkflow", sqlite: { path: ".data/workflow.sqlite" } },
    { driver: "openworkflow", postgres: { url: "postgres://localhost/workflow" } },
    { driver: "openworkflow", postgres: { url: { kind: "env-variable", source: { kind: "env", name: "OPENWORKFLOW_POSTGRES_URL" } } } },
  ])("installs the selected runtime configuration at startup: %j", async (workflow) => {
    const projectRoot = await createApp()
    await configHook(workflow)({ root: projectRoot }, { command: "serve", mode: "development" })

    const nitroDir = join(projectRoot, "node_modules/nitro")
    await mkdir(nitroDir, { recursive: true })
    await writeFile(join(nitroDir, "package.json"), JSON.stringify({ type: "module", exports: "./index.mjs" }))
    await writeFile(join(nitroDir, "index.mjs"), "export const definePlugin = setup => setup\n")
    const pluginFile = join(projectRoot, workflowDevGeneratedDir, "dev-plugin.mjs")
    expect(await readFile(pluginFile, "utf8")).toContain(`from ${JSON.stringify(workflowRuntimeModule("dev-runs"))}`)
    const workerFile = join(projectRoot, "worker.mjs")
    await writeFile(workerFile, [
      `import { getWorkflowRuntimeConfig, getWorkflowRuntimeRegistry } from ${JSON.stringify(workflowRuntimeModule("state"))}`,
      "export const installOpenWorkflow = app => { app.worker = { config: getWorkflowRuntimeConfig(), registry: getWorkflowRuntimeRegistry() } }",
    ].join("\n"))
    await writeFile(pluginFile, (await readFile(pluginFile, "utf8")).replace(workflowRuntimeModule("openworkflow-worker"), workerFile))
    const { default: startup } = await import(/* @vite-ignore */ pathToFileURL(pluginFile).href)
    const nitroApp = { worker: undefined }
    await startup(nitroApp)
    const state = await import(/* @vite-ignore */ pathToFileURL(workflowRuntimeModule("state")).href) as typeof import("../src/runtime/state.ts")
    expect(state.getWorkflowRuntimeConfig()).toEqual(workflow)
    expect(state.getWorkflowRuntimeRegistry()).toHaveProperty("welcome")
    expect(nitroApp.worker).toEqual(workflow.driver === "openworkflow" ? { config: workflow, registry: state.getWorkflowRuntimeRegistry() } : undefined)
  })

  it("installs OpenWorkflow after the runtime config and registry only for its provider", () => {
    for (const workflow of [{ driver: "openworkflow" }, { driver: "openworkflow", worker: false }] satisfies ResolvedWorkflowOptions[]) {
      const code = createWorkflowDevPluginModule(workflow)
      expect(code).toContain(`import { installOpenWorkflow } from ${JSON.stringify(workflowRuntimeModule("openworkflow-worker"))}`)
      expect(code.indexOf("installOpenWorkflow(nitroApp)")).toBeGreaterThan(code.indexOf("setWorkflowRuntimeRegistry(registry)"))
    }
    for (const workflow of [{ driver: "vercel" }, { driver: "cloudflare" }] satisfies ResolvedWorkflowOptions[]) {
      expect(createWorkflowDevPluginModule(workflow)).not.toContain("installOpenWorkflow")
    }
  })

  it("adds the registry plugin before Nitro reads its config in development", async () => {
    const projectRoot = await createApp()
    const nitro = { plugins: ["./server/plugins/app.ts"] }
    const config: Record<string, unknown> = { nitro, root: projectRoot }
    await configHook({ driver: "vercel" })(config, { command: "serve", mode: "development" })

    const directory = join(projectRoot, workflowDevGeneratedDir)
    expect(config.nitro).toMatchObject({ plugins: [join(directory, "dev-plugin.mjs"), "./server/plugins/app.ts"] })
    expect(nitro.plugins).toHaveLength(1)
    const registry = await readFile(join(directory, "dev-registry.mjs"), "utf8")
    expect(registry).toContain("\"welcome\"")
    expect(registry).toContain("server/workflows/welcome.ts")
  })

  it("gives start() the request through a middleware on every host with Workflow enabled", async () => {
    const projectRoot = await createApp()
    const middlewareFile = join(projectRoot, workflowDevGeneratedDir, "request-middleware.mjs")
    const handler = { handler: middlewareFile, middleware: true, route: "/**" }
    const dev: Record<string, unknown> = { root: projectRoot }
    await configHook({ driver: "openworkflow" })(dev, { command: "serve", mode: "development" })
    const build: Record<string, unknown> = { root: projectRoot }
    const nodeBuild = hubWorkflow({ driver: "openworkflow", sqlite: { path: ".data/workflow.sqlite" } }, { hosting: "node" }).config
    if (!nodeBuild || typeof nodeBuild === "function") throw new TypeError("Expected config object hook")
    await (nodeBuild.handler as unknown as ConfigHook)(build, { command: "build", mode: "production" })
    const disabled: Record<string, unknown> = { root: projectRoot }
    await configHook(false)(disabled, { command: "serve", mode: "development" })

    expect(dev.nitro).toMatchObject({ handlers: [handler] })
    expect(build.nitro).toMatchObject({ handlers: [handler] })
    expect(disabled.nitro).toMatchObject({ handlers: [] })

    const nitroDir = join(projectRoot, "node_modules/nitro")
    await mkdir(nitroDir, { recursive: true })
    await writeFile(join(nitroDir, "package.json"), JSON.stringify({ type: "module", exports: "./index.mjs" }))
    await writeFile(join(nitroDir, "index.mjs"), "export const defineMiddleware = handler => handler\n")
    const { default: middleware } = await import(/* @vite-ignore */ pathToFileURL(middlewareFile).href) as { default: <T>(event: unknown, next: () => T) => T }
    const state = await import(/* @vite-ignore */ pathToFileURL(workflowRuntimeModule("state")).href) as typeof import("../src/runtime/state.ts")
    const event = { req: new Request("https://shop.example/signup") }
    const [requestEvent, providerEvent] = middleware(event, () => [state.getWorkflowRequestEvent(), state.getWorkflowRuntimeEvent()])
    expect(requestEvent).toBe(event)
    expect(providerEvent).not.toBe(event)
  })

  it.each([
    ["a CLI command", { vitehubCliDiscovery: true }, ".vitehub/cli/nitro/workflow"],
    ["the Node test runner", { vitehubCliDiscovery: true, vitehubNodeTest: true }, ".vitehub/node-test/nitro/workflow"],
  ])("writes the current registry for %s into its own root and leaves the dev server's registry alone", async (_owner, markers, generatedDir) => {
    const projectRoot = await createApp()
    const directory = join(projectRoot, workflowDevGeneratedDir)
    await mkdir(directory, { recursive: true })
    const devRegistryFile = join(directory, "dev-registry.mjs")
    await writeFile(devRegistryFile, "export default 'from the dev server'\n")
    await writeFile(join(projectRoot, "server/workflows/onboard.ts"), workflowModule("onboard"))
    const config: Record<string, unknown> = { nitro: {}, root: projectRoot, ...markers }

    const result = await configHook({ driver: "openworkflow" })(config, { command: "serve", mode: "development" })

    const ownDirectory = join(projectRoot, generatedDir)
    expect(config.nitro).toMatchObject({ plugins: [join(ownDirectory, "dev-plugin.mjs")] })
    expect(result).toEqual({ test: { setupFiles: [join(ownDirectory, "test-setup.mjs")] } })
    expect(await readFile(join(ownDirectory, "dev-registry.mjs"), "utf8")).toContain("\"onboard\"")
    expect(await readFile(devRegistryFile, "utf8")).toBe("export default 'from the dev server'\n")
  })

  it("discovers Workflows from the resolved project root for a nested Vite root", async () => {
    const projectRoot = await createApp()
    const appRoot = join(projectRoot, "app")
    await mkdir(appRoot)
    const config: Record<string, unknown> = { root: appRoot }
    await configHook({ driver: "vercel" })(config, { command: "serve", mode: "development" })

    const registry = await readFile(join(projectRoot, workflowDevGeneratedDir, "dev-registry.mjs"), "utf8")
    expect(registry).toContain("server/workflows/welcome.ts")
  })

  it("uses the authoritative project root when the custom Vite root has its own package", async () => {
    const projectRoot = await createApp()
    const appRoot = join(projectRoot, "custom-vite-root")
    await mkdir(appRoot)
    await writeFile(join(appRoot, "package.json"), '{"type":"module"}')
    await mkdir(join(projectRoot, "src"))
    await writeFile(join(projectRoot, "src/report.workflow.ts"), workflowModule("report"))
    await configHook({ driver: "vercel" })({ root: appRoot, __vitehubProjectRoot: projectRoot }, { command: "serve", mode: "development" })
    const registry = await readFile(join(projectRoot, workflowDevGeneratedDir, "dev-registry.mjs"), "utf8")
    expect(registry).toContain("src/report.workflow.ts")
    expect(existsSync(join(appRoot, workflowDevGeneratedDir))).toBe(false)
  })

  it.each(["root", "projectRoot"])("uses a final %s change through the startup path Nitro captured", async (changedOption) => {
    const projectRoot = await createApp()
    const finalRoot = join(projectRoot, "final")
    await mkdir(join(finalRoot, "server/workflows"), { recursive: true })
    await writeFile(join(finalRoot, "package.json"), '{"type":"module"}')
    await writeFile(join(finalRoot, "server/workflows/latest.ts"), workflowModule("latest"))
    const plugin = hubWorkflow({ driver: "vercel" })
    const config: Record<string, unknown> = { root: projectRoot }
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)(config, { command: "serve", mode: "development" })
    const startupPath = join(projectRoot, workflowDevGeneratedDir, "dev-plugin.mjs")
    expect(config.nitro).toMatchObject({ plugins: [startupPath] })
    const finalConfig = changedOption === "root" ? { root: finalRoot } : { root: projectRoot, __vitehubProjectRoot: finalRoot }
    await (plugin.configResolved as (config: unknown) => Promise<void>)(finalConfig)
    const nitroDir = join(projectRoot, "node_modules/nitro")
    await mkdir(nitroDir, { recursive: true })
    await writeFile(join(nitroDir, "package.json"), JSON.stringify({ type: "module", exports: "./index.mjs" }))
    await writeFile(join(nitroDir, "index.mjs"), "export const definePlugin = setup => setup\n")
    const { default: startup } = await import(/* @vite-ignore */ pathToFileURL(startupPath).href)
    await startup()
    const state = await import(/* @vite-ignore */ pathToFileURL(workflowRuntimeModule("state")).href) as typeof import("../src/runtime/state.ts")
    expect(state.getWorkflowRuntimeRegistry()).toHaveProperty("latest")
    expect(state.getWorkflowRuntimeRegistry()).not.toHaveProperty("welcome")
    expect(await readFile(join(finalRoot, workflowDevGeneratedDir, "dev-registry.mjs"), "utf8")).toContain("latest")
  })

  it("preserves explicit server directories with a nested Vite root", async () => {
    const projectRoot = await createApp()
    const appRoot = join(projectRoot, "app")
    const serverRoot = join(projectRoot, "custom-server")
    await mkdir(appRoot)
    await mkdir(join(serverRoot, "workflows"), { recursive: true })
    await writeFile(join(serverRoot, "workflows/custom.ts"), workflowModule("custom"))
    await configHook({ driver: "vercel" })({
      root: appRoot,
      __vitehubServerDirs: [serverRoot],
    }, { command: "serve", mode: "development" })

    const registry = await readFile(join(projectRoot, workflowDevGeneratedDir, "dev-registry.mjs"), "utf8")
    expect(registry).toContain("custom-server/workflows/custom.ts")
    expect(registry).not.toContain("server/workflows/welcome.ts")
  })

  it("uses final server directories from configResolved", async () => {
    const projectRoot = await createApp()
    const serverRoot = join(projectRoot, "final-server")
    await mkdir(join(serverRoot, "workflows"), { recursive: true })
    await writeFile(join(serverRoot, "workflows/final.ts"), workflowModule("final"))
    const plugin = hubWorkflow({ driver: "vercel" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot }, { command: "serve", mode: "development" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({
      root: projectRoot,
      [VITEHUB_SERVER_DIRS]: [serverRoot],
    })

    const registry = await readFile(join(projectRoot, workflowDevGeneratedDir, "dev-registry.mjs"), "utf8")
    expect(registry).toContain("final-server/workflows/final.ts")
    expect(registry).not.toContain("server/workflows/welcome.ts")
  })

  it("keeps build output free of dev plugins and installs a disabled dev bootstrap", async () => {
    const projectRoot = await createApp()
    const build: Record<string, unknown> = { root: projectRoot }
    await configHook({ driver: "vercel" })(build, { command: "build", mode: "production" })
    expect(build.nitro).toBeUndefined()

    const disabled: Record<string, unknown> = { root: projectRoot }
    await configHook(false)(disabled, { command: "serve", mode: "development" })
    expect(disabled.nitro).toMatchObject({ plugins: [join(projectRoot, workflowDevGeneratedDir, "dev-plugin.mjs")] })
    const generated = await readFile(join(projectRoot, workflowDevGeneratedDir, "dev-plugin.mjs"), "utf8")
    expect(generated).toContain("setWorkflowRuntimeConfig(false)")
    expect(await readFile(join(projectRoot, workflowDevGeneratedDir, "dev-registry.mjs"), "utf8")).not.toContain("welcome")
  })

  it("keeps the build bootstrap when `vite dev` starts in the same project during a build", async () => {
    const projectRoot = await createApp()
    const plugin = hubWorkflow({ driver: "openworkflow", sqlite: { path: ".data/workflow.sqlite" } }, { hosting: "node" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    const build: Record<string, unknown> = { root: projectRoot }
    await (hook.handler as unknown as ConfigHook)(build, { command: "build", mode: "production" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: projectRoot })

    const dev: Record<string, unknown> = { root: projectRoot }
    await configHook({ driver: "openworkflow" })(dev, { command: "serve", mode: "development" })

    const [buildPlugin] = (build.nitro as { plugins: string[] }).plugins
    const [devPlugin] = (dev.nitro as { plugins: string[] }).plugins
    const generated = await readFile(buildPlugin!, "utf8")
    expect(generated).not.toContain("enableWorkflowDevRuns")
    expect(generated).toContain('setWorkflowRuntimeConfig({"driver":"openworkflow","sqlite":{"path":".data/workflow.sqlite"}})')
    expect(await readFile(devPlugin!, "utf8")).toContain("enableWorkflowDevRuns")
  })

  it("warns once with the diagnostic code when the Workflow configuration is invalid in `vite dev`", async () => {
    const projectRoot = await createApp()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const hook = configHook({ driver: "openworkflow", postgres: "postgres://localhost/workflow" } as unknown as WorkflowOptions)
    await hook({ root: projectRoot }, { command: "serve", mode: "development" })
    await hook({ root: projectRoot }, { command: "serve", mode: "development" })
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[vitehub:workflow\] WORKFLOW_C0005: `workflow.postgres` must be a plain object\..* runs without Workflows/))
  })

  it.each<{ workflow: WorkflowOptions, provider: string }>([
    { workflow: { driver: "vercel" }, provider: "vercel" },
    { workflow: { driver: "openworkflow", sqlite: { path: ".data/workflow.sqlite" } }, provider: "openworkflow" },
  ])("reserves the Node build bootstrap for $provider", async ({ workflow, provider }) => {
    const projectRoot = await createApp()
    const plugin = hubWorkflow(workflow, { hosting: "node" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    const config: Record<string, unknown> = { root: projectRoot }
    await (hook.handler as unknown as ConfigHook)(config, { command: "build", mode: "production" })
    expect(config.nitro).toMatchObject({ plugins: [join(projectRoot, workflowDevGeneratedDir, "build-plugin.mjs")] })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: projectRoot })
    const generated = await readFile(join(projectRoot, workflowDevGeneratedDir, "build-plugin.mjs"), "utf8")
    expect(generated).toContain(`"driver":"${provider}"`)
    expect(generated).not.toContain("runtime/dev-runs")
    expect(generated).not.toContain("enableWorkflowDevRuns")
    expect(await readFile(join(projectRoot, workflowDevGeneratedDir, "build-registry.mjs"), "utf8")).toContain("welcome")
  })

  it.each(["build", "serve"] as const)("infers OpenWorkflow and starts its worker for a Node %s without workflow options", async (command) => {
    const projectRoot = await createApp()
    const plugin = hubWorkflow({}, { hosting: "node-server" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    const config: Record<string, unknown> = { root: projectRoot }
    await (hook.handler as unknown as ConfigHook)(config, { command, mode: command === "build" ? "production" : "development" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: projectRoot })
    const generated = await readFile(join(projectRoot, workflowDevGeneratedDir, command === "build" ? "build-plugin.mjs" : "dev-plugin.mjs"), "utf8")
    expect(generated).toContain(command === "build"
      ? 'setWorkflowRuntimeConfig({"driver":"openworkflow"})'
      : 'setWorkflowRuntimeConfig({"driver":"openworkflow","sqlite":{"path":".vitehub/data/openworkflow.sqlite.db"}})')
    expect(generated).toContain("installOpenWorkflow(nitroApp)")
  })

  async function buildWithDatabase(getConfig: () => { databases: Record<string, { dialect?: string }> } | undefined) {
    const projectRoot = await createApp()
    const plugin = hubWorkflow({}, { databaseImport: "vite-hub/database", hosting: "node-server" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot }, { command: "build", mode: "production" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ plugins: [[{ api: { getConfig }, name: "@vite-hub/database/vite" }]], root: projectRoot })
    const generated = () => readFile(join(projectRoot, workflowDevGeneratedDir, "build-plugin.mjs"), "utf8")
    return { generated, plugin }
  }

  it.each([
    ["postgresql", true],
    ["sqlite", false],
  ] as const)("passes the %s Default Database URL to OpenWorkflow: %s", async (dialect, uses) => {
    const { generated, plugin } = await buildWithDatabase(() => ({ databases: { default: { dialect } } }))
    expect(plugin.vitehub?.durability?.()).toMatchObject([{ input: { defaultDatabase: uses } }])

    if (uses) {
      expect(await generated()).toContain(`import { getPostgresConnectionUrl } from "vite-hub/database"`)
      expect(await generated()).toContain(`installOpenWorkflow(nitroApp, { databaseUrl: () => getPostgresConnectionUrl("default") })`)
    }
    else {
      expect(await generated()).not.toContain("getPostgresConnectionUrl")
      expect(await generated()).toContain("installOpenWorkflow(nitroApp)")
    }
  })

  it("reads the Database config again at buildStart when the Database resolves after Workflow", async () => {
    let databaseConfig: { databases: Record<string, { dialect?: string }> } | undefined
    const { generated, plugin } = await buildWithDatabase(() => databaseConfig)
    expect(await generated()).not.toContain("getPostgresConnectionUrl")

    databaseConfig = { databases: { default: { dialect: "postgresql" } } }
    await (plugin.buildStart as unknown as () => Promise<void>).call({})

    expect(await generated()).toContain(`installOpenWorkflow(nitroApp, { databaseUrl: () => getPostgresConnectionUrl("default") })`)
    expect(plugin.vitehub?.durability?.()).toMatchObject([{ input: { defaultDatabase: true } }])
  })

  it("does not read Database Definition files without the Database plugin", async () => {
    const projectRoot = await createApp()
    await mkdir(join(projectRoot, "server/databases"), { recursive: true })
    await writeFile(join(projectRoot, "server/databases/config.ts"), `export default { dialect: "postgresql" }\n`)
    const plugin = hubWorkflow({}, { hosting: "node-server" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot }, { command: "build", mode: "production" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ plugins: [], root: projectRoot })

    expect(await readFile(join(projectRoot, workflowDevGeneratedDir, "build-plugin.mjs"), "utf8")).not.toContain("getPostgresConnectionUrl")
  })

  it.each<[ResolvedWorkflowOptions, ResolvedWorkflowOptions]>([
    [{ driver: "openworkflow" }, { driver: "openworkflow", sqlite: { path: ".vitehub/data/openworkflow.sqlite.db" } }],
    [{ postgres: { schema: "jobs" }, driver: "openworkflow" }, { postgres: { schema: "jobs" }, driver: "openworkflow", sqlite: { path: ".vitehub/data/openworkflow.sqlite.db" } }],
    [{ driver: "openworkflow", remote: true }, { driver: "openworkflow", remote: true }],
    [{ postgres: { url: "postgres://localhost/dev" }, driver: "openworkflow" }, { postgres: { url: "postgres://localhost/dev" }, driver: "openworkflow" }],
    [{ driver: "openworkflow", sqlite: { path: ".data/dev.sqlite" } }, { driver: "openworkflow", sqlite: { path: ".data/dev.sqlite" } }],
  ])("keeps OpenWorkflow in vite dev on local storage unless remote is set: %j", (workflow, installed) => {
    const code = createWorkflowDevPluginModule(workflow, true)
    expect(code).toContain(`setWorkflowRuntimeConfig(${JSON.stringify(installed)})`)
    expect(createWorkflowDevPluginModule(workflow)).toContain(`setWorkflowRuntimeConfig(${JSON.stringify(workflow)})`)
  })

  it("keeps the run history out of the import graph of every published runtime entry", async () => {
    const packageRoot = fileURLToPath(new URL("..", import.meta.url))
    const entries = ["index.ts", "operations.ts", "runtime/execute.ts", "runtime/state.ts", "runtime/cloudflare-runner.ts", "runtime/cloudflare-vite.ts", "runtime/vercel-vite.ts", "runtime/openworkflow-worker.ts"]
    const { metafile } = await build({
      absWorkingDir: packageRoot,
      bundle: true,
      entryPoints: entries.map(entry => join(packageRoot, "src", entry)),
      external: ["#vitehub/workflow/registry"],
      format: "esm",
      metafile: true,
      outdir: "out",
      packages: "external",
      platform: "node",
      write: false,
    })
    const inputs = Object.keys(metafile.inputs)
    expect(inputs).toContain("src/runtime/drivers.ts")
    expect(inputs).toContain("src/runtime/operations.ts")
    expect(inputs).toContain("src/runtime/dev-recorder.ts")
    expect(inputs).not.toContain("src/runtime/dev-runs.ts")
  })

  it.each([
    { hosting: "cloudflare", workflow: {} },
    { hosting: "vercel", workflow: {} },
    { hosting: "node", workflow: { driver: "cloudflare" } },
    { hosting: "node", workflow: false },
  ] as const)("leaves the reserved build bootstrap inert for $hosting with $workflow", async ({ hosting, workflow }) => {
    const projectRoot = await createApp()
    const plugin = hubWorkflow(workflow, { hosting })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot }, { command: "build", mode: "production" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: projectRoot })
    const generated = await readFile(join(projectRoot, workflowDevGeneratedDir, "build-plugin.mjs"), "utf8")
    expect(generated).not.toContain("setWorkflowRuntimeConfig")
    expect(generated).not.toContain("build-registry.mjs")
    expect(await readFile(join(projectRoot, workflowDevGeneratedDir, "build-registry.mjs"), "utf8")).not.toContain("welcome")
  })

  it("keeps plugin options when config exposes an undefined Workflow value", async () => {
    const projectRoot = await createApp()
    const plugin = hubWorkflow({ driver: "vercel" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot, workflow: undefined }, { command: "serve", mode: "development" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: projectRoot, workflow: undefined })
    const generated = await readFile(join(projectRoot, workflowDevGeneratedDir, "dev-plugin.mjs"), "utf8")
    expect(generated).toContain('"driver":"vercel"')
    expect(generated).not.toContain("setWorkflowRuntimeConfig(false)")
  })

  it.each(["serve", "build"] as const)("clears stale Workflow declarations when Workflow is disabled for %s", async (command) => {
    const projectRoot = await createApp()
    const folder = join(projectRoot, "server/workflows/onboard-user")
    await mkdir(folder)
    await writeFile(join(folder, "index.ts"), workflowModule("onboard-user"))
    const plugin = hubWorkflow({ driver: "vercel" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot }, { command, mode: "development" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: projectRoot })
    const typesFile = join(projectRoot, ".vitehub/workflow.d.ts")
    expect(await readFile(typesFile, "utf8")).toContain('"onboard-user"')

    await rm(folder, { recursive: true })
    const disabledPlugin = hubWorkflow(false)
    const disabledHook = disabledPlugin.config
    if (!disabledHook || typeof disabledHook === "function") throw new TypeError("Expected config object hook")
    await (disabledHook.handler as unknown as ConfigHook)({ root: projectRoot }, { command, mode: "development" })
    await (disabledPlugin.configResolved as (config: unknown) => Promise<void>)({ root: projectRoot })

    const types = await readFile(typesFile, "utf8")
    expect(types).toContain("interface WorkflowRegistry")
    expect(types).not.toContain("onboard-user")
  })

  it("keeps a declaration available to the types entry before the first Workflow folder is added", async () => {
    const projectRoot = await createApp()
    const plugin = hubWorkflow({ driver: "vercel" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot }, { command: "serve", mode: "development" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: projectRoot })
    const typesFile = join(projectRoot, ".vitehub/workflow.d.ts")
    expect(await readFile(typesFile, "utf8")).toContain("interface WorkflowRegistry")

    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
    const server = { watcher, environments: {}, config: { logger: { error: vi.fn() } } }
    if (typeof plugin.configureServer !== "function") throw new TypeError("Expected configureServer")
    await plugin.configureServer.call({} as never, server as never)
    const folder = join(projectRoot, "server/workflows/onboard-user")
    await mkdir(folder)
    await writeFile(join(folder, "index.ts"), workflowModule("onboard-user"))
    watcher.emit("add", join(folder, "index.ts"))

    await waitFor(async () => (await readFile(typesFile, "utf8")).includes('"onboard-user"'))
    expect(server.config.logger.error).not.toHaveBeenCalled()
  })

  it.each(["nested", "external"])("watches Workflow additions and deletions in %s roots", async (layout) => {
    const sandbox = await createApp()
    const projectRoot = join(sandbox, "project")
    const appRoot = join(projectRoot, "app")
    const serverRoot = layout === "nested" ? join(projectRoot, "server") : join(sandbox, "external-server")
    await mkdir(appRoot, { recursive: true })
    await mkdir(join(serverRoot, "workflows"), { recursive: true })
    await writeFile(join(projectRoot, "package.json"), '{"type":"module"}')
    const plugin = hubWorkflow({ driver: "vercel" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: appRoot }, { command: "serve", mode: "development" })
    const discover = vi.spyOn(devRegistry, "discoverWorkflowDevDefinitions")
    await (plugin.configResolved as (config: unknown) => Promise<void>)({
      root: appRoot,
      ...(layout === "nested" ? {} : { [VITEHUB_SERVER_DIRS]: [serverRoot] }),
    })

    const watched = new Set([appRoot])
    const watcher = Object.assign(new EventEmitter(), {
      add: vi.fn((directories: string[]) => { for (const directory of directories) watched.add(resolve(directory)) }),
    })
    const server = { watcher, environments: {}, config: { logger: { error: vi.fn() } } }
    if (typeof plugin.configureServer !== "function") throw new TypeError("Expected configureServer")
    await plugin.configureServer.call({} as never, server as never)
    expect(watcher.add).toHaveBeenCalled()
    const notify = (event: string, file: string) => {
      if ([...watched].some(directory => file.startsWith(`${directory}/`))) watcher.emit(event, file)
    }
    const report = join(serverRoot, "workflows/report.ts")
    const registry = join(projectRoot, workflowDevGeneratedDir, "dev-registry.mjs")
    const types = join(projectRoot, ".vitehub/workflow.d.ts")
    const initialTypes = await readFile(types, "utf8")
    await writeFile(report, workflowModule("report"))
    notify("add", report)
    await waitFor(async () => (await readFile(types, "utf8")).includes('"report"'))
    expect(await readFile(registry, "utf8")).toContain('"report"')
    await rm(report)
    notify("unlink", report)
    await waitFor(async () => await readFile(types, "utf8") === initialTypes)
    expect(await readFile(registry, "utf8")).not.toContain('"report"')
    expect(discover).toHaveBeenCalledTimes(3)
    expect(server.config.logger.error).not.toHaveBeenCalled()
  })

  it("serializes overlapping refreshes and writes the latest discovery last", async () => {
    const projectRoot = await createApp()
    const plugin = hubWorkflow({ driver: "vercel" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected config object hook")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot }, { command: "serve", mode: "development" })
    let release = () => {}
    const barrier = new Promise<void>(resolve => { release = resolve })
    const originalWrite = devRegistry.writeWorkflowDevRegistryFiles
    const write = vi.spyOn(devRegistry, "writeWorkflowDevRegistryFiles")
      .mockImplementationOnce(async options => { await barrier; return originalWrite(options) })
    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
    const server = { watcher, environments: {}, config: { logger: { error: vi.fn() } } }
    if (typeof plugin.configureServer !== "function") throw new TypeError("Expected configureServer")
    await plugin.configureServer.call({} as never, server as never)
    const report = join(projectRoot, "server/workflows/report.ts")
    await writeFile(report, workflowModule("report"))
    watcher.emit("add", report)
    await waitFor(async () => write.mock.calls.length === 1)
    await rm(report)
    watcher.emit("unlink", report)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(write).toHaveBeenCalledTimes(1)
    release()
    await waitFor(async () => write.mock.calls.length === 2)
    const registry = join(projectRoot, workflowDevGeneratedDir, "dev-registry.mjs")
    await waitFor(async () => !(await readFile(registry, "utf8")).includes('"report"'))
    expect(server.config.logger.error).not.toHaveBeenCalled()
  })

  it.each(["nitro", "ssr"])("refreshes the registry in the %s dev runtime on Workflow add, unlink, and change", async (environmentName) => {
    const projectRoot = await createApp()
    const plugin = hubWorkflow({ driver: "vercel" })
    const hook = plugin.config
    if (!hook || typeof hook === "function") throw new TypeError("Expected the hubWorkflow config hook to be an object hook.")
    await (hook.handler as unknown as ConfigHook)({ root: projectRoot }, { command: "serve", mode: "development" })

    const registryFile = join(projectRoot, workflowDevGeneratedDir, "dev-registry.mjs")
    const registryModule = { file: registryFile }
    const helperFile = join(projectRoot, "server/lib/workflow-helpers.ts")
    const workflowDependency = { file: join(projectRoot, "server/workflows/welcome.ts"), importers: new Set([registryModule]) }
    const helperModule = { file: helperFile, importers: new Set([workflowDependency]) }
    const writeRegistry = devRegistry.writeWorkflowDevRegistryFiles
    vi.spyOn(devRegistry, "writeWorkflowDevRegistryFiles").mockImplementation(async options => {
      const result = await writeRegistry(options)
      return { ...result, changed: result.changed.map(file => file.replace(/\//g, "\\")) }
    })
    const queriedFiles: string[] = []
    const invalidated: unknown[] = []
    const reloads: unknown[] = []
    const errors: string[] = []
    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
    const server = {
      config: { logger: { error: (message: string) => errors.push(message) } },
      environments: {
        [environmentName]: {
          hot: { send: (message: unknown) => reloads.push(message) },
          moduleGraph: {
            getModulesByFile: (file: string) => {
              queriedFiles.push(file)
              return file === registryFile ? new Set([registryModule]) : file === helperFile ? new Set([helperModule]) : undefined
            },
            invalidateModule: (module: unknown) => invalidated.push(module),
          },
        },
      },
      watcher,
    }
    const configureServer = plugin.configureServer
    if (typeof configureServer !== "function") throw new TypeError("Expected the hubWorkflow configureServer hook.")
    await configureServer.call({} as never, server as never)

    const report = join(projectRoot, "server/workflows/report.ts")
    await writeFile(report, workflowModule("report"))
    watcher.emit("add", report)
    await waitFor(async () => invalidated.length > 0)
    expect(await readFile(registryFile, "utf8")).toContain("\"report\"")
    expect(invalidated).toEqual([registryModule])

    watcher.emit("change", join(projectRoot, "server/routes/index.ts"))
    watcher.emit("change", registryFile)
    await rm(report)
    watcher.emit("unlink", report)
    await waitFor(async () => invalidated.length > 1)
    expect(await readFile(registryFile, "utf8")).not.toContain("\"report\"")
    expect(invalidated).toEqual([registryModule, registryModule])
    await writeFile(join(projectRoot, "server/workflows/welcome.ts"), workflowModule("welcome", "updated"))
    watcher.emit("change", join(projectRoot, "server/workflows/welcome.ts"))
    await waitFor(async () => invalidated.length > 2)
    expect(invalidated).toEqual([registryModule, registryModule, registryModule])
    await mkdir(join(projectRoot, "server/lib"), { recursive: true })
    await writeFile(helperFile, 'export const result = "changed helper"\n')
    watcher.emit("change", helperFile)
    await waitFor(async () => invalidated.length > 3)
    expect(invalidated).toEqual([registryModule, registryModule, registryModule, registryModule])
    expect(reloads).toEqual([
      { type: "full-reload", triggeredBy: report },
      { type: "full-reload", triggeredBy: report },
      { type: "full-reload", triggeredBy: join(projectRoot, "server/workflows/welcome.ts") },
      { type: "full-reload", triggeredBy: helperFile },
    ])
    expect(queriedFiles.every(file => !file.includes("\\"))).toBe(true)
    expect(errors).toEqual([])
  })
})
