import { EventEmitter } from "node:events"
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises"
import { createRequire, registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { commentsSchema } from "@vite-hub/comments/database"
import { defineOperation } from "@vite-hub/internal/operations"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/payload/sqlite"
import { build } from "esbuild"
import ts from "typescript"
import { strictObject } from "valibot"
import { resolveConfig } from "vite"
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import {
  getResolvedFeatureOptions,
  resolveViteHubProjectRoot,
  setResolvedFeatureOptions,
  type NuxtVueImportContext,
  VITEHUB_GENERATED_ROOT,
  VITEHUB_NITRO_CONFIG_CONTEXT,
  VITEHUB_PROJECT_ROOT,
  VITEHUB_ENV_SERVER,
  VITEHUB_FEATURES,
  VITEHUB_SERVER_DIRS,
} from "@vite-hub/internal/build/vite"
import { collectViteHubProviderOutputEntries } from "@vite-hub/internal/inspect"
import { viteHubDevPeerUpgradeListener } from "@vite-hub/internal/dev-peer"
import { resolveDeploymentPlan } from "@vite-hub/internal/deployment"
import { hubBlob } from "@vite-hub/blob/vite"
import { hubBrowser } from "@vite-hub/browser/vite"
import { hubAgent } from "@vite-hub/agent/vite"
import { hubContent } from "@vite-hub/content/vite"
import { hubComments } from "@vite-hub/comments/vite"
import { env, hubEnv } from "@vite-hub/env/vite"
import { hubEmail } from "@vite-hub/email/vite"
import { hubKV, kvStorageDriver } from "@vite-hub/kv/vite"
import { hubRateLimit } from "../../rate-limit/src/vite.ts"
import { hubRealtime } from "@vite-hub/realtime/vite"
import { hubSchedule } from "@vite-hub/schedule/vite"
import { viteHubUIIcons } from "@vite-hub/ui/nuxt"
import type { ConfigEnv, Plugin, PluginOption, Rolldown, UserConfig } from "vite"
import type { BlobOptions } from "@vite-hub/blob/types"
import { getConsoleSections } from "../src/console/runtime/server/sections.ts"
import { forgetPackageChecks } from "../src/internal/optional-owners.ts"

const h3RuntimeRoot = dirname(fileURLToPath(import.meta.resolve("h3/package.json")))
const kvCacheDriver = kvStorageDriver
const viteHubPackages = /(?:^|[\\/]node_modules[\\/])(?:vite-hub|@vite-hub[\\/](?!ui(?:[\\/]|$))[^\\/]+)(?:[\\/](?!(?:.*[\\/])?node_modules[\\/])|$)/

const tmp = await mkdtemp(resolve(tmpdir(), "vitehub-nuxt-test-"))
afterAll(async () => await rm(tmp, { force: true, recursive: true }))
const kvConsoleSections = new RegExp(String.raw`installConsoleSections\("${tmp.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}/vitehub-nuxt", \[[^\]]*"kv"`)

const consoleRoutes = [{ route: "/_vitehub/**" }, { route: "/_vitehub" }, { route: "/_vitehub/rpc/**" }, { route: "/_vitehub/site" }]

function resolvedFeatures(features: Record<string, unknown>): UserConfig {
  return { [VITEHUB_FEATURES]: features } as UserConfig
}

function isTestRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && Object(value) === value && Object.getPrototypeOf(value) === Object.prototype
}

const mocks = vi.hoisted(() => ({
  objectHook: vi.fn((config: { nitro?: Record<string, unknown> }) => ({
    nitro: {
      ...config.nitro,
      handlers: [{ handler: "server/handler.ts", route: "/api/example" }],
    },
  })),
  existingQueueConfig: vi.fn(),
  existingQueueNitroConfig: vi.fn(async ({ nitro }: { nitro: Record<string, unknown> }) => ({
    ...nitro,
    queues: {
      handlers: [{ handler: "custom-server/queues/email.ts" }],
    },
  })),
  existingOwnerConfig: vi.fn((config: { nitro?: Record<string, unknown> }) => ({
    nitro: {
      ...config.nitro,
      ownerPlugin: true,
    },
  })),
  envHook: vi.fn((config: Record<string, unknown>) => {
    config.envReady = true
  }),
  outputHook: vi.fn(),
  agentHook: vi.fn((config: { [VITEHUB_SERVER_DIRS]?: string[]; nitro?: Record<string, unknown>; root?: string }) => {
    const replace = isTestRecord(config.nitro?.replace)
      ? config.nitro.replace
      : {}
    return {
      nitro: {
        ...config.nitro,
        handlers: config[VITEHUB_SERVER_DIRS]?.map(serverDir => ({
          handler: `${serverDir}/agents/support.ts`,
        })),
        modules: ["agent-module"],
        replace: {
          __VITEHUB_AGENT_APP_ROOT__: JSON.stringify(config.root),
          ...replace,
        },
      },
    }
  }),
  agentWorkflowRegistryTransform: vi.fn((code: string) => `// transformed\n${code}`),
  queueNitroConfig: vi.fn(async ({ nitro }: { nitro: Record<string, unknown> }) => ({
    ...nitro,
    unexpectedQueue: true,
  })),
  sandboxTaskHook: vi.fn((config: { [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean; nitro?: Record<string, unknown> }) => ({
    nitro: {
      ...config.nitro,
      sandbox: config[VITEHUB_NITRO_CONFIG_CONTEXT],
    },
  })),
  useEnvPlugin: vi.fn(),
  vitehub: vi.fn(),
  workflowNitroConfig: vi.fn(async ({ nitro }: { nitro: Record<string, unknown> }) => ({
    ...nitro,
    workflows: true,
  })),
}))

vi.mock("../src/plugins.ts", async importOriginal => ({ ...await importOriginal<typeof import("../src/plugins.ts")>(), viteHubPlugins: mocks.vitehub }))
vi.mock("../src/internal/optional-owners.ts", async importOriginal => {
  const original = await importOriginal<typeof import("../src/internal/optional-owners.ts")>()
  return { ...original, isPackageInstalled: vi.fn(original.isPackageInstalled) }
})

import { agentInvocationsVitePlugin } from "../src/agent-invocations-vite.ts"
import { consoleVitePlugin } from "../src/console/vite.ts"
import { logsVitePlugin } from "../src/logs-vite.ts"
import viteHubNuxtModule from "../src/nuxt.ts"
import { unavailableServicesPlugin } from "../src/unavailable-services.ts"
import { viteHubTypesPlugin } from "../src/internal/types.ts"
import { optionalOwnerImportsPlugin } from "../src/internal/owner-modules.ts"
import { generatedModules } from "../src/internal/generated-modules.ts"
import { isPackageInstalled } from "../src/internal/optional-owners.ts"
import { hostManagedAuthorize, productionConsole } from "./support/console-authorize.ts"

function serverAutoImports<Created extends { nuxt: { options: object } }>(created: Created): Created {
  Object.assign(created.nuxt.options, { experimental: { nitroAutoImports: true } })
  return created
}

function consoleAgentOptions(generated: string): Map<string, string> {
  const source = ts.createSourceFile("plugin.mjs", generated, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  function findOptions(node: ts.Node): ts.ObjectLiteralExpression | undefined {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "installConsoleAgentDefinitions") {
      const options = node.arguments[1]
      if (options && ts.isObjectLiteralExpression(options)) return options
    }
    return ts.forEachChild(node, findOptions)
  }
  const options = findOptions(source)
  if (!options) throw new Error("Missing installConsoleAgentDefinitions options")
  const values = new Map<string, string>()
  for (const property of options.properties) {
    if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
      values.set(property.name.text, property.initializer.getText(source))
    }
    else if (ts.isShorthandPropertyAssignment(property)) values.set(property.name.text, property.name.text)
  }
  return values
}

function createNuxt(dev = false, plugins: PluginOption[] = []) {
  const nitroInitHooks: Array<(instance: { options: { handlers: Array<{ handler: string, route: string, middleware?: boolean }>, output: { serverDir: string } }, hooks: { hook: (name: string, callback: () => Promise<void>) => void } }) => void> = []
  const routerOptionsHooks: Array<(context: { files: Array<{ path: string, optional?: boolean }> }) => void> = []
  const componentsExtendHooks: Array<(components: Array<{ pascalName: string, filePath: string }>) => Promise<void>> = []
  const templatesGeneratedHooks: Array<(app: { components: Array<{ pascalName: string, filePath: string }>, pages?: Array<{ path: string, file: string }>, layouts?: Record<string, { file: string }> }) => Promise<void>> = []
  const builderWatchHooks: Array<(event: string, path: string) => Promise<void>> = []
  const viteServerCreatedHooks: Array<(server: { watcher: { add: (paths: string[]) => void; on: (event: string, callback: (path: string) => void) => void } }, context: { isClient: boolean }) => void> = []
  const closeHooks: Array<() => Promise<void>> = []
  const listenHooks: Array<(server: unknown, listener: { url: string }) => void> = []
  const nitroConfigHooks: Array<(config: Record<string, unknown>) => Promise<void>> = []
  const nitroBuildBeforeHooks: Array<() => Promise<void> | void> = []
  const doctorExtensionHooks: Array<(entries: string[]) => void> = []
  const iconHooks: Array<(icons: Set<string>) => void> = []
  const modulesDoneHooks: Array<() => void> = []
  const readyHooks: Array<() => void> = []
  const buildBeforeHooks: Array<() => Promise<void> | void> = []
  const importsContextHooks: Array<(context: NuxtVueImportContext) => Promise<void>> = []
  type TypeReference = { path: string } | { types: string }
  type TypeConfig = { compilerOptions?: { paths?: Record<string, string[]> } }
  type PrepareTypesContext = {
    references: TypeReference[]
    sharedReferences: TypeReference[]
    serverReferences: TypeReference[]
    tsConfig: TypeConfig
    sharedTsConfig: TypeConfig
  }
  const prepareTypesHooks: Array<(context: PrepareTypesContext) => void> = []
  let modulesDone = false
  function runModulesDoneHook() {
    if (modulesDone) return
    modulesDone = true
    for (const hook of modulesDoneHooks) hook()
  }
  async function runNitroConfigHook(config: Record<string, unknown>) {
    runModulesDoneHook()
    if (!nitroConfigHooks.length) throw new TypeError("Expected a Nitro config hook.")
    for (const hook of nitroConfigHooks) await hook(config)
  }
  const nuxt = {
    callHook: vi.fn(async (_name: "restart") => {}),
    hook(name: "pages:routerOptions" | "nitro:init" | "components:extend" | "app:templatesGenerated" | "build:before" | "builder:watch" | "close" | "doctor:extendExtensions" | "icon:clientBundleIcons" | "listen" | "modules:done" | "nitro:build:before" | "imports:context" | "nitro:config" | "prepare:types" | "ready" | "vite:serverCreated", callback: (typeof routerOptionsHooks)[number] | (typeof importsContextHooks)[number] | (typeof prepareTypesHooks)[number] | (typeof nitroInitHooks)[number] | (() => void) | (() => Promise<void>) | ((config: Record<string, unknown>) => Promise<void>) | ((entries: string[]) => void) | ((server: unknown, listener: { url: string }) => void) | ((icons: Set<string>) => void)) {
      if (name === "pages:routerOptions") routerOptionsHooks.push(callback as (typeof routerOptionsHooks)[number])
      else if (name === "nitro:init") nitroInitHooks.push(callback as (typeof nitroInitHooks)[number])
      else if (name === "icon:clientBundleIcons") iconHooks.push(callback as (icons: Set<string>) => void)
      else if (name === "modules:done") modulesDoneHooks.push(callback as () => void)
      else if (name === "build:before") buildBeforeHooks.push(callback as (typeof buildBeforeHooks)[number])
      else if (name === "components:extend") componentsExtendHooks.push(callback as (typeof componentsExtendHooks)[number])
      else if (name === "app:templatesGenerated") templatesGeneratedHooks.push(callback as (typeof templatesGeneratedHooks)[number])
      else if (name === "listen") listenHooks.push(callback as (typeof listenHooks)[number])
      else if (name === "doctor:extendExtensions") doctorExtensionHooks.push(callback as (entries: string[]) => void)
      else if (name === "nitro:config") nitroConfigHooks.push(callback as (config: Record<string, unknown>) => Promise<void>)
      else if (name === "nitro:build:before") nitroBuildBeforeHooks.push(callback as (typeof nitroBuildBeforeHooks)[number])
      else if (name === "builder:watch") builderWatchHooks.push(callback as (event: string, path: string) => Promise<void>)
      else if (name === "vite:serverCreated") viteServerCreatedHooks.push(callback as (typeof viteServerCreatedHooks)[number])
      else if (name === "close") closeHooks.push(callback as () => Promise<void>)
      else if (name === "prepare:types") prepareTypesHooks.push(callback as (typeof prepareTypesHooks)[number])
      else if (name === "ready") readyHooks.push(callback as () => void)
      else if (name === "imports:context") importsContextHooks.push(callback as (typeof importsContextHooks)[number])
    },
    options: {
      _installedModules: [] as Array<{ meta: { name: string } }>,
      alias: {
        "~": `${tmp}/vitehub-nuxt/app`,
      },
      build: { transpile: [] as Array<string | RegExp> },
      buildDir: `${tmp}/vitehub-nuxt/.nuxt`,
      dev,
      devServerHandlers: undefined as Array<{
        handler: (event: import("../src/console/runtime/server/request.ts").ConsoleRequestEvent) => void
        route?: string
      }> | undefined,
      modules: undefined as unknown[] | undefined,
      nitro: {} as Record<string, unknown>,
      plugins: [] as Array<string | { src: string }>,
      routeRules: {} as Record<string, { headers?: Record<string, string>; [key: string]: unknown }>,
      router: { options: {} as { sensitive?: boolean, strict?: boolean } },
      rootDir: `${tmp}/vitehub-nuxt`,
      serverDir: `${tmp}/vitehub-nuxt/custom-server` as string | undefined,
      srcDir: `${tmp}/vitehub-nuxt/app`,
      vite: { plugins } as UserConfig & { vue?: Record<string, unknown> },
      vitehubCliDiscovery: undefined as true | undefined,
      watch: undefined as string[] | undefined,
    },
  }
  return {
    async vueImports() {
      const imports: Array<{ as?: string, from: string, name: string }> = []
      const addons: ReturnType<NuxtVueImportContext["getInternalContext"]>["addons"] = []
      const context = { getImports: async () => imports, getInternalContext: () => ({ addons }) }
      for (const hook of importsContextHooks) await hook(context)
      for (const addon of addons) addon.extendImports?.(imports)
      return imports.map(({ from, name }) => ({ from, name }))
    },
    routerOptionsHooks,
    templatesGeneratedHooks,
    buildBeforeHooks,
    closeHooks,
    componentsExtendHooks,
    listenHooks,
    nitroConfigHooks,
    nitroBuildBeforeHooks,
    nitroInitHooks,
    nuxt,
    viteServerCreatedHooks,
    async runComponentScan(components: Array<{ pascalName: string, filePath: string }>) {
      for (const hook of componentsExtendHooks) await hook(components)
      for (const hook of templatesGeneratedHooks) await hook({ components })
    },
    async runBuilderWatchHook(path = `${tmp}/vitehub-nuxt/console.fixture.json`, event = "change") {
      for (const hook of builderWatchHooks) await hook(event, path)
    },
    async runCloseHook() {
      for (const hook of closeHooks) await hook()
    },
    runNitroConfigHook,
    async resolveNitroConfig<Config extends Record<string, unknown> = Record<string, unknown>>() {
      const config = {} as Config
      await runNitroConfigHook(config)
      return config
    },
    runIconHook() {
      const icons = new Set<string>()
      for (const hook of iconHooks) hook(icons)
      return icons
    },
    runModulesDoneHook,
    runDoctorExtensionsHook() {
      const entries: string[] = []
      for (const hook of doctorExtensionHooks) hook(entries)
      return entries
    },
    runPrepareTypesHook(nitroHook?: (context: PrepareTypesContext) => void) {
      if (nitroHook) prepareTypesHooks.push(nitroHook)
      for (const hook of readyHooks.splice(0)) hook()
      const context: PrepareTypesContext = { references: [], sharedReferences: [], serverReferences: [], tsConfig: {}, sharedTsConfig: {} }
      for (const hook of prepareTypesHooks) hook(context)
      return context
    },
  }
}

async function setUpNuxt(options: Parameters<typeof viteHubNuxtModule>[0], ...args: Parameters<typeof createNuxt>) {
  const application = createNuxt(...args)
  await viteHubNuxtModule(options, application.nuxt)
  return application
}

function mockPlugin(name: string, api: Record<string, unknown>) {
  mocks.vitehub.mockReturnValue([{ api, name }])
}

function generatedRoute(name: string) {
  return {
    handler: `${tmp}/vitehub-nuxt/.vitehub/source/routes/${name}.mjs`,
    method: "get" as const,
    route: `/api/${name}`,
  }
}

async function generatedConsoleSections(development = true): Promise<string[]> {
  const generated = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app${development ? "-dev" : ""}.mjs`, "utf8")
  const sections = /installConsoleSections\("[^"]*", (\[[^\]]*\])/.exec(generated)?.[1]
  if (!sections) throw new TypeError("Expected the generated Console app module to install sections.")
  return JSON.parse(sections) as string[]
}

function nitroOptions(nuxt: ReturnType<typeof createNuxt>["nuxt"]): Record<string, unknown> {
  return (nuxt.options as typeof nuxt.options & { nitro: Record<string, unknown> }).nitro
}

async function keepOnlyPlugins(...names: string[]) {
  const { viteHubPlugins } = await vi.importActual<typeof import("../src/plugins.ts")>("../src/plugins.ts")
  mocks.vitehub.mockImplementation((options: Parameters<typeof viteHubPlugins>[0]) => viteHubPlugins(options).filter(
    plugin => isTestRecord(plugin) && names.includes(String(plugin.name)),
  ))
}

async function developmentConsoleApp(application: ReturnType<typeof createNuxt>): Promise<string> {
  await application.runNitroConfigHook(nitroOptions(application.nuxt))
  return await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")
}

const agentJournalPlugin = `${tmp}/vitehub-nuxt/.vitehub/nuxt-build/nitro/agent/invocations.mjs`

async function writeSource(file: string, source: string) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, source)
}

async function tempDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(prefix)
  onTestFinished(() => rm(directory, { force: true, recursive: true }))
  return directory
}

async function appWithKit() {
  const rootDir = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-ui-styles-"))
  const kit = resolve(rootDir, "node_modules/@vite-hub/kit")
  await mkdir(resolve(kit, "dist/styles"), { recursive: true })
  const files = ["tokens.css", "default.css", "default.scoped.css"]
  await writeFile(resolve(kit, "package.json"), JSON.stringify({ name: "@vite-hub/kit", exports: Object.fromEntries(files.map(name => [`./styles/${name}`, `./dist/styles/${name}`])) }))
  for (const name of files) await writeFile(resolve(kit, "dist/styles", name), "")
  return { kit, rootDir }
}

async function writeNuxtAgentDefinition() {
  const directory = `${tmp}/vitehub-nuxt/custom-server/agents`
  await writeSource(`${directory}/support.ts`, "export default defineAgent({ driver: { run: () => \"done\" } })\n")
  onTestFinished(() => rm(directory, { force: true, recursive: true }))
}

async function generatedAgentJournal(application: ReturnType<typeof createNuxt>, replay = false): Promise<string> {
  if (replay) await application.runNitroConfigHook(nitroOptions(application.nuxt))
  return await readFile(agentJournalPlugin, "utf8")
}

function nitroPlugins(nuxt: ReturnType<typeof createNuxt>["nuxt"]): string[] {
  const plugins = nitroOptions(nuxt).plugins
  if (!Array.isArray(plugins) || !plugins.every(plugin => typeof plugin === "string")) {
    throw new TypeError("Expected string-valued Nitro plugins.")
  }
  return plugins
}

function nitroHandlerRoutes(config: Record<string, unknown>): Array<string | undefined> {
  const handlers = config.handlers
  if (!Array.isArray(handlers)) return []
  return (handlers as Array<{ route?: string }>).map(handler => handler.route)
}

describe("ViteHub Nuxt integration", () => {
  it.each([
    ["4.6.4", 2],
    ["3.17.0", undefined],
  ] as const)("stops on Nuxt %s with a diagnostic that names Nuxt 4.7 and Nuxt 5", async (version, nitroMajor) => {
    const application = createNuxt(false)
    Object.assign(application.nuxt, { _version: version })
    Object.assign(application.nuxt.options, { _nitroMajor: nitroMajor })
    await expect(viteHubNuxtModule({ host: "node" }, application.nuxt)).rejects.toMatchObject({
      code: "VITE_HUB_B0023",
      message: expect.stringContaining(`needs Nitro 3, which runs on Nuxt 4.7 with the nitro package, or on Nuxt 5. This app runs Nuxt ${version}.`),
    })
    expect(mocks.vitehub).not.toHaveBeenCalled()
  })

  it("explains both ways to switch Nuxt 4.7 from Nitro 2 to Nitro 3", async () => {
    const application = createNuxt(false)
    Object.assign(application.nuxt, { _version: "4.7.0" })
    Object.assign(application.nuxt.options, { _nitroMajor: 2 })
    await expect(viteHubNuxtModule({ host: "node" }, application.nuxt)).rejects.toMatchObject({
      code: "VITE_HUB_B0023",
      message: expect.stringContaining("This app runs Nuxt 4.7.0 with Nitro 2. If the nitro package is missing, run pnpm add nitro. If it is already listed, remove any configuration that forces Nitro 2."),
    })
    expect(mocks.vitehub).not.toHaveBeenCalled()
  })

  it.each(["vite", "@nuxt/vite-server"])("rejects the %s server builder even when Nuxt selects Nitro 3", async (builder) => {
    const application = createNuxt(false)
    Object.assign(application.nuxt, { _version: "4.7.0" })
    Object.assign(application.nuxt.options, { _nitroMajor: 3, server: { builder } })
    await expect(viteHubNuxtModule({ host: "node" }, application.nuxt)).rejects.toMatchObject({
      code: "VITE_HUB_B0023",
      message: expect.stringContaining("Remove server.builder to use Nuxt's default Nitro builder."),
    })
    expect(mocks.vitehub).not.toHaveBeenCalled()
  })

  it.each([
    ["4.7.0", 3],
    ["5.0.0-2611222336-0ed8910", 3],
  ] as const)("sets up on Nuxt %s when Nuxt builds the server with Nitro %s", async (version, nitroMajor) => {
    const application = createNuxt(false)
    Object.assign(application.nuxt, { _version: version })
    Object.assign(application.nuxt.options, { _nitroMajor: nitroMajor })
    await viteHubNuxtModule({ host: "node" }, application.nuxt)
    expect(mocks.vitehub).toHaveBeenCalled()
  })

  it.each([
    ["the vitehub key", { vitehub: { preset: "cloudflare" } }, {}],
    ["inline options", {}, { preset: "cloudflare" }],
  ])("fails on the unknown preset option in %s", async (_, config, inline) => {
    const application = createNuxt(false)
    Object.assign(application.nuxt.options, config)
    await expect(viteHubNuxtModule(inline as Parameters<typeof viteHubNuxtModule>[0], application.nuxt)).rejects.toMatchObject({
      code: "VITE_HUB_UNKNOWN_OPTION",
      message: expect.stringContaining("`preset` in the `vitehub` options of nuxt.config.ts is not a ViteHub option."),
    })
    expect(mocks.vitehub).not.toHaveBeenCalled()
  })

  it("sets up on a Nuxt 5 nightly", async () => {
    const application = createNuxt(false)
    Object.assign(application.nuxt, { _version: "5.0.0-2611052317-a04317f" })
    await expect(viteHubNuxtModule({ host: "node" }, application.nuxt)).resolves.toBeUndefined()
    await application.runCloseHook()
  })

  beforeEach(async () => {
    vi.unstubAllEnvs()
    await writeSource(`${tmp}/vitehub-nuxt/package.json`, `${JSON.stringify({ name: "vitehub-nuxt" })}\n`)
    await rm(`${tmp}/vitehub-nuxt/app/package.json`, { force: true })
    await rm(`${tmp}/vitehub-nuxt/custom-server`, { force: true, recursive: true })
    await rm(`${tmp}/vitehub-nuxt/.vitehub/nitro/console`, { force: true, recursive: true })
    mocks.objectHook.mockClear()
    mocks.agentHook.mockClear()
    mocks.agentWorkflowRegistryTransform.mockClear()
    mocks.existingQueueConfig.mockClear()
    mocks.existingQueueNitroConfig.mockClear()
    mocks.existingOwnerConfig.mockClear()
    mocks.envHook.mockClear()
    mocks.outputHook.mockClear()
    mocks.queueNitroConfig.mockClear()
    mocks.sandboxTaskHook.mockClear()
    mocks.useEnvPlugin.mockClear()
    mocks.workflowNitroConfig.mockClear()
    mocks.vitehub.mockReset()
    mocks.vitehub.mockReturnValue([
      false,
      [
        {
          name: "vite-hub/deployment-host",
          config(config: { nitro?: Record<string, unknown> }) {
            const cloudflare = config.nitro?.cloudflare as Record<string, unknown> | undefined
            const wrangler = cloudflare?.wrangler as Record<string, unknown> | undefined
            config.nitro = {
              ...config.nitro,
              cloudflare: {
                ...cloudflare,
                wrangler: {
                  ...wrangler,
                  name: "vitehub-nuxt",
                },
              },
              preset: "cloudflare_module",
            }
            ;(config as Record<string, unknown>).queue = {
              namePrefix: "vitehub-nuxt-",
            }
          },
        },
      ],
      {
        name: "@vite-hub/agent/vite",
        config: mocks.agentHook,
        vitehub: {
          agent: {
            transformWorkflowRegistry: mocks.agentWorkflowRegistryTransform,
          },
        },
      },
      {
        name: "@vite-hub/queue/vite",
        config: vi.fn(),
        vitehub: {
          queue: {
            createNitroConfig: mocks.queueNitroConfig,
          },
        },
      },
      {
        name: "@vite-hub/sandbox/task/vite",
        config: mocks.sandboxTaskHook,
      },
      {
        name: "@vite-hub/workflow/vite",
        vitehub: {
          workflow: {
            createNitroConfig: mocks.workflowNitroConfig,
          },
        },
      },
      {
        name: "vite-hub/object-hook",
        config: {
          handler: mocks.objectHook,
        },
      },
      {
        name: "vite-hub/deployment-output",
        enforce: "post",
        config: mocks.outputHook,
        vitehub: {
          deploymentOutput: {
            useEnvPlugin: mocks.useEnvPlugin,
          },
        },
      },
      {
        name: "@vite-hub/env/vite",
        api: {
          resolveProjectRoot: vi.fn((root: string) => {
            const envOptions = (
              mocks.vitehub.mock.calls.at(-1)?.[0] as
                | {
                    env?: { projectRoot?: string }
                  }
                | undefined
            )?.env
            return envOptions?.projectRoot ? resolve(root, envOptions.projectRoot) : resolveViteHubProjectRoot(root)
          }),
        },
        config: mocks.envHook,
      },
    ])
  })

  it("passes Nuxt's resolved component registry to the retained Comments plugin", async () => {
    const setComponents = vi.fn(async (_components: Array<{ pascalName: string, filePath: string }>) => {})
    const retained = { name: "@vite-hub/comments/vite", api: { setComponents } }
    const unused = vi.fn()
    mocks.vitehub.mockReturnValue([{ name: retained.name, api: { setComponents: unused } }])
    const { runComponentScan } = await setUpNuxt({ host: "node" }, false, [retained])
    expect(setComponents).toHaveBeenCalledWith([])
    const components = [{ pascalName: "CustomCard", filePath: `${tmp}/vitehub-nuxt/widgets/Card.client.vue` }]
    await runComponentScan(components)
    expect(setComponents).toHaveBeenLastCalledWith(components)
    expect(unused).not.toHaveBeenCalled()
  })

  it("writes the final component map after later hooks on initial scans and development rescans", async () => {
    const root = await tempDirectory("/tmp/vitehub-comments-nuxt-")
    await mkdir(resolve(root, "server"))
    await mkdir(resolve(root, "widgets"))
    await writeFile(resolve(root, "server/comments.ts"), "export const comments = defineComments()")
    await writeFile(resolve(root, "widgets/Card.vue"), "<template />")
    const plugin = hubComments()
    const { nuxt, componentsExtendHooks, runComponentScan } = createNuxt(true, [plugin])
    nuxt.options.rootDir = root
    await viteHubNuxtModule({ host: "node" }, nuxt)
    const config: UserConfig = { root }
    const configure = plugin.config as { handler: (config: UserConfig, env: ConfigEnv) => Promise<void> }
    await configure.handler(config, { command: "serve", mode: "development" })
    let finalName = "InitialCard"
    componentsExtendHooks.push(async (components) => {
      await Promise.resolve()
      components.splice(0, components.length, { pascalName: finalName, filePath: resolve(root, "widgets/Card.vue") })
    })
    const readMap = async () => (await import(`data:text/javascript,${encodeURIComponent(await readFile(resolve(root, ".vitehub/nitro/comments/components.mjs"), "utf8"))}`)).default
    for (const name of ["InitialCard", "RescannedCard"]) {
      finalName = name
      await runComponentScan([{ pascalName: "RemovedCard", filePath: resolve(root, "widgets/Card.vue") }])
      const map = await readMap()
      expect(map[name]).toEqual(["widgets/Card.vue"])
      expect(map).not.toHaveProperty("RemovedCard")
      if (name === "RescannedCard") expect(map).not.toHaveProperty("InitialCard")
    }
  })

  it.each(["cloudflare", "vercel"] as const)("retains %s deployment inspection metadata without installing the writer", async (preset) => {
    const { nuxt } = createNuxt()
    nuxt.options.vitehubCliDiscovery = true
    nuxt.options.nitro = { rootDir: "/tmp/nuxt-nitro-root", output: { dir: "custom-output" } }
    await viteHubNuxtModule({ host: preset }, nuxt)
    const entries = await collectViteHubProviderOutputEntries(nuxt.options.vite.plugins ?? [])
    expect(entries).toContainEqual(expect.objectContaining({ owner: "vite-hub", path: "/tmp/nuxt-nitro-root/custom-output/deployment.json" }))
    expect(entries).toContainEqual(expect.objectContaining({ owner: "vite-hub", path: preset === "cloudflare" ? "/tmp/nuxt-nitro-root/custom-output/server/wrangler.json" : "/tmp/nuxt-nitro-root/custom-output/config.json" }))
    expect(nuxt.options.vite.plugins).not.toContainEqual(expect.objectContaining({ name: "vite-hub/deployment-output" }))
  })

  it("registers the ViteHub Doctor Extension entry for vite-doctor/nuxt", async () => {
    const { runDoctorExtensionsHook } = await setUpNuxt({ host: "node" })
    const entries = runDoctorExtensionsHook()
    expect(entries).toEqual([fileURLToPath(new URL("../src/doctor", import.meta.url))])
    const { default: extension } = await import(`${entries[0]}.ts`)
    expect(extension).toMatchObject({ name: "vite-hub" })
  })

  it.each([
    { name: "a config preset matches an env value", nitroEnv: "node-server", serverEnv: undefined },
    { name: "a CLI preset matches a shadowed env value", nitroEnv: "cloudflare-module", serverEnv: "node-server" },
    { name: "no env value matches", nitroEnv: "vercel", serverEnv: undefined },
  ])("reports the effective Nitro preset and possible sources when $name", async ({ nitroEnv, serverEnv }) => {
    vi.stubEnv("NITRO_PRESET", nitroEnv)
    vi.stubEnv("SERVER_PRESET", serverEnv)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const { nuxt } = createNuxt()
    nuxt.options.nitro = { preset: "node-server" }
    await expect(viteHubNuxtModule({ console: false, env: false, host: "cloudflare" }, nuxt)).rejects.toMatchObject({
      code: "VITE_HUB_B0009",
      message: '[vitehub] vitehub host "cloudflare" conflicts with the effective Nitro preset "node-server".',
      fix: expect.stringContaining("Check where the preset is set: `nitro.preset` in `nuxt.config.ts`, the Nuxt CLI `--preset` or `--target` flag, or the `NITRO_PRESET` or `SERVER_PRESET` environment variable."),
    })
  })

  it("keeps ViteHub discovery rooted at the Nuxt project", async () => {
    const { nuxt } = createNuxt()
    delete nuxt.options.vite.root

    await viteHubNuxtModule({ host: "cloudflare" }, nuxt)

    expect(nuxt.options.vite.root).toBe(nuxt.options.rootDir)
    expect(Reflect.get(nuxt.options.vite, "__vitehubProjectRoot")).toBe(nuxt.options.rootDir)
  })

  it("aliases cloudflare:email to a Node stub in nuxt dev of a Cloudflare app", async () => {
    const { runNitroConfigHook } = await setUpNuxt({ host: "cloudflare" }, true)
    const config: Record<string, unknown> = { rollupConfig: { external: ["cloudflare:email", "cloudflare:workers"] } }
    await runNitroConfigHook(config)
    const alias = config.alias as Record<string, string>
    expect(alias["cloudflare:email"]).toMatch(/[\\/]vitehub[\\/]cloudflare-email\.dev\.mjs$/)
    const { EmailMessage } = await import(/* @vite-ignore */ pathToFileURL(alias["cloudflare:email"]!).href) as { EmailMessage: new (from: string, to: string, raw: string) => object }
    expect(new EmailMessage("site@onmax.me", "maxi@onmax.me", "Subject: Hi")).toEqual({ from: "site@onmax.me", raw: "Subject: Hi", to: "maxi@onmax.me" })
    const plugins = (config.rollupConfig as { plugins: Array<{ name?: string, options?: (options: { external?: unknown }) => { external?: unknown } }> }).plugins
    const plugin = plugins.find(entry => entry.name === "vite-hub/nitro-cloudflare-workers-dev")
    const external = plugin!.options!({ external: ["cloudflare:email", "cloudflare:workers"] }).external as (id: string, importer: string | undefined, isResolved: boolean) => boolean
    expect(external("cloudflare:email", undefined, false)).toBe(false)
  })

  it("lets Nitro's dev shim answer cloudflare:workers in nuxt dev, and only there", async () => {
    type External = (id: string, importer: string | undefined, isResolved: boolean) => boolean
    type RollupOptions = { external?: unknown }
    const devPlugin = async (dev: boolean) => {
      const { runNitroConfigHook } = await setUpNuxt({ host: "cloudflare" }, dev)
      const config: Record<string, unknown> = { rollupConfig: { external: ["cloudflare:workers", "node:fs", /^@scope\//] } }
      await runNitroConfigHook(config)
      const plugins = (config.rollupConfig as { plugins?: Array<{ name?: string, options?: (options: RollupOptions) => RollupOptions }> }).plugins
      return plugins?.find(plugin => plugin.name === "vite-hub/nitro-cloudflare-workers-dev")
    }
    expect(await devPlugin(false)).toBeUndefined()
    const plugin = await devPlugin(true)
    expect(plugin).toBeDefined()
    for (const external of [["cloudflare:workers", "node:fs", /^@scope\//], (id: string) => id === "cloudflare:workers" || id === "node:fs" || id.startsWith("@scope/"), undefined]) {
      const result = plugin!.options!({ external }).external as External
      expect(result("cloudflare:workers", undefined, false)).toBe(false)
      expect(result("node:fs", undefined, false)).toBe(external !== undefined)
      expect(result("@scope/x", undefined, false)).toBe(external !== undefined)
      expect(result("vue", undefined, false)).toBe(false)
    }
  })

  it("checks for a missing Forge in Nuxt builds, before the optional peers become external", async () => {
    const pluginNames = async (dev: boolean) => {
      const { resolveNitroConfig } = await setUpNuxt({ host: "cloudflare" }, dev)
      const config = await resolveNitroConfig()
      return (config.rollupConfig as { plugins: Plugin[] }).plugins.map(plugin => plugin.name)
    }
    const names = await pluginNames(false)
    expect(names.indexOf("vite-hub/forge-build-check")).toBeGreaterThanOrEqual(0)
    expect(names.indexOf("vite-hub/forge-build-check")).toBeLessThan(names.indexOf("vite-hub/nitro-optional-peers"))
    expect(await pluginNames(true)).not.toContain("vite-hub/forge-build-check")
  })

  it("keeps the disabled KV config file when its content is the same", async () => {
    const disabledConfig = `${tmp}/vitehub-nuxt/.vitehub/nuxt/disabled-kv-config.mjs`
    const replay = async () => {
      const { runNitroConfigHook } = await setUpNuxt({ host: "cloudflare" })
      await runNitroConfigHook({})
    }
    await replay()
    const written = new Date("2020-01-01T00:00:00Z")
    await utimes(disabledConfig, written, written)
    await replay()
    expect((await stat(disabledConfig)).mtime).toEqual(written)
  })

  it.each([false, true])("resolves unstorage's Cloudflare import during Nitro replay (dev: %s)", async (dev) => {
    mocks.vitehub.mockReturnValue([{ name: "vite-hub/dependencies" }, hubKV({ driver: "cloudflare", binding: "KV" })])
    const { resolveNitroConfig } = await setUpNuxt({ kv: true, host: "cloudflare" }, dev)
    const config = await resolveNitroConfig()
    const { plugins } = config.rollupConfig as { plugins: Plugin[] }
    const resolver = plugins.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/kv/vite")
    const resolveId = typeof resolver?.resolveId === "function" ? resolver.resolveId : resolver?.resolveId?.handler
    if (!resolveId) throw new TypeError("Expected the Nitro KV resolver.")
    const resolveImport = (importer: string) => Reflect.apply(resolveId, {}, ["cloudflare:workers", importer, { isEntry: false }])
    const result = await resolveImport("/app/node_modules/unstorage/dist/drivers/cloudflare-kv-binding.mjs")
    if (dev) {
      expect(result).toBeUndefined()
      expect(config.alias).toHaveProperty("cloudflare:workers", expect.stringContaining("cloudflare-workers.dev.mjs"))
    }
    else {
      expect(result).toEqual({ external: true, id: "cloudflare:workers" })
    }
    expect(await resolveImport("/app/server/api/example.ts")).toBeUndefined()
  })

  it("discovers Definitions in every Nuxt layer server directory, application first", async () => {
    const serverDirsHook = vi.fn()
    const { nuxt, runNitroConfigHook } = createNuxt(true, [{ name: "vite-hub/server-dirs", config: serverDirsHook }])
    Object.assign(nuxt.options, {
      _layers: [
        { config: { rootDir: `${tmp}/vitehub-nuxt` }, cwd: `${tmp}/vitehub-nuxt` },
        { config: { rootDir: "/tmp/vitehub-layers/auth", serverDir: "/tmp/vitehub-layers/auth/server" }, cwd: "/tmp/vitehub-layers/auth" },
        { config: { rootDir: "/tmp/vitehub-layers/blog", serverDir: "/tmp/vitehub-layers/blog/server" }, cwd: "/tmp/vitehub-layers/blog" },
      ],
    })
    const serverDirs = [`${tmp}/vitehub-nuxt/custom-server`, "/tmp/vitehub-layers/auth/server", "/tmp/vitehub-layers/blog/server"]

    await viteHubNuxtModule({ host: "node" }, nuxt)
    expect(Reflect.get(nuxt.options.vite, VITEHUB_SERVER_DIRS)).toEqual(serverDirs)

    await runNitroConfigHook(nitroOptions(nuxt))
    expect(serverDirsHook).toHaveBeenCalledWith(expect.objectContaining({ [VITEHUB_SERVER_DIRS]: serverDirs }), expect.anything())
  })

  it.each([false, true])("runs the production build checks of replayed Vite plugins only in a build (prepare: %s)", async (prepare) => {
    mocks.vitehub.mockReturnValue([logsVitePlugin({})])
    const { nuxt, runNitroConfigHook } = createNuxt()
    Object.assign(nuxt.options, { _prepare: prepare })
    await viteHubNuxtModule({ console: false, env: false, logs: true, host: "cloudflare" }, nuxt)

    const result = runNitroConfigHook({})
    if (prepare) await expect(result).resolves.toBeUndefined()
    else await expect(result).rejects.toThrow("Production Logs needs an existing source")
  })

  it("references the declarations that replayed Vite plugins write after one Nuxt prepare", async () => {
    await rm(`${tmp}/vitehub-nuxt/.vitehub`, { force: true, recursive: true })
    mocks.vitehub.mockReturnValue([
      hubBlob({ stores: { default: { driver: "fs" }, media: { driver: "fs" } } }),
      viteHubTypesPlugin(),
    ])
    const { nuxt, runNitroConfigHook } = createNuxt()
    Object.assign(nuxt.options, { _prepare: true })
    await viteHubNuxtModule({ console: false, env: false, host: "node" }, nuxt)
    await runNitroConfigHook(nitroOptions(nuxt))

    const aggregate = `${tmp}/vitehub-nuxt/.vitehub/types.d.ts`
    await expect(readFile(aggregate, "utf8")).resolves.toContain('/// <reference path="./types/blob.d.ts" />')
    const entry = `${tmp}/vitehub-nuxt/blob-store-names.mts`
    await writeFile(entry, [
      "import { blob } from \"@vite-hub/blob\"",
      "blob.store(\"media\")",
      "// @ts-expect-error The app configures no `medai` store.",
      "blob.store(\"medai\")",
    ].join("\n"))
    const program = ts.createProgram([entry, aggregate], {
      module: ts.ModuleKind.NodeNext,
      noEmit: true,
      paths: { "@vite-hub/blob": [fileURLToPath(new URL("../../blob/src/index.ts", import.meta.url))] },
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ESNext,
    })
    expect(ts.getPreEmitDiagnostics(program, program.getSourceFile(entry)).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
  })

  it.each([false, true])("reports missing facade owners through Nuxt Nitro resolution (dev: %s)", async (dev) => {
    mocks.vitehub.mockReturnValue([optionalOwnerImportsPlugin()])
    const { nuxt, resolveNitroConfig } = await setUpNuxt({ console: false, env: false, host: "node" }, dev)
    const nitroConfig = await resolveNitroConfig()
    const { plugins } = nitroConfig.rollupConfig as { plugins: Plugin[] }
    const bundleFacade = (source: string) => build({
      bundle: true,
      format: "esm",
      logLevel: "silent",
      packages: "external",
      platform: "node",
      write: false,
      stdin: { contents: `import ${JSON.stringify(source)}`, resolveDir: nuxt.options.rootDir },
      plugins: [{
        name: "nuxt-nitro-optional-owners",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^vite-hub\// }, async (args) => {
            for (const plugin of plugins) {
              const resolveId = typeof plugin.resolveId === "function" ? plugin.resolveId : plugin.resolveId?.handler
              if (!resolveId) continue
              await Reflect.apply(resolveId, {}, [args.path, args.importer, { ssr: true, isEntry: false }])
            }
          })
        },
      }],
    })
    const facades = [
      ["vite-hub/ui", "@vite-hub/ui"],
      ["vite-hub/ui/headless", "@vite-hub/ui"],
      ["vite-hub/ui/styles.css", "@vite-hub/ui"],
      ["vite-hub/ui/styles/core.css", "@vite-hub/ui"],
      ["vite-hub/ui/styles/review.css", "@vite-hub/ui"],
      ["vite-hub/ui/styles/comments.css", "@vite-hub/ui"],
      ["vite-hub/presets/babysitter/server", "@vite-hub/presets"],
      ["vite-hub/shell", "@vite-hub/shell"],
      ["vite-hub/shell/workspace", "@vite-hub/shell"],
    ] as const
    const ownerRoots = [...new Set(facades.map(([, owner]) => owner))]
      .map(owner => new URL("./", import.meta.resolve(`${owner}/package.json`)).href)
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context)
        if (ownerRoots.some(root => resolved.url.startsWith(root))) {
          throw new Error(`Cannot find package '${specifier}'`)
        }
        return resolved
      },
    })
    forgetPackageChecks()
    onTestFinished(forgetPackageChecks)
    try {
      for (const [source, owner] of facades) {
        await expect(bundleFacade(source)).rejects.toMatchObject({
          errors: [{ detail: { code: "VITE_HUB_R0136" }, text: expect.stringContaining(`pnpm add ${owner}`) }],
        })
      }
      await expect(bundleFacade("vite-hub/queue")).resolves.toBeDefined()
    }
    finally {
      hooks.deregister()
    }
    for (const [source] of facades) await expect(bundleFacade(source)).resolves.toBeDefined()
  })

  it("leaves apps without the optional UI package without its Nuxt runtime", async () => {
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "@vite-hub/ui" || specifier.startsWith("@vite-hub/ui/")) throw new Error(`Cannot find package '${specifier}'`)
        return nextResolve(specifier, context)
      },
    })
    forgetPackageChecks()
    onTestFinished(() => {
      hooks.deregister()
      forgetPackageChecks()
    })
    expect(await viteHubNuxtModule.getModuleDependencies()).toEqual({})
    const { nuxt, runIconHook } = await setUpNuxt({ console: false, device: false, env: false, host: "node" })
    expect(nuxt.options.plugins).toEqual([])
    expect([...runIconHook()]).toEqual([])
  })

  it("sees the UI package installed after a Nuxt start that failed before Vite", async () => {
    let hidden = true
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (hidden && (specifier === "@vite-hub/ui" || specifier.startsWith("@vite-hub/ui/"))) throw new Error(`Cannot find package '${specifier}'`)
        return nextResolve(specifier, context)
      },
    })
    forgetPackageChecks()
    onTestFinished(() => {
      hooks.deregister()
      forgetPackageChecks()
    })
    expect(await viteHubNuxtModule.getModuleDependencies()).toEqual({})
    const failed = createNuxt()
    failed.nuxt.options.nitro = { preset: "vercel" }
    await expect(viteHubNuxtModule({ console: false, env: false, host: "node" }, failed.nuxt)).rejects.toMatchObject({ code: "VITE_HUB_B0009" })
    hidden = false
    expect(await viteHubNuxtModule.getModuleDependencies()).not.toEqual({})
  })

  it("registers the vitehub Nuxt Image provider for a served Blob Store", async () => {
    const options = (blob: BlobOptions, modules: unknown[] = ["vite-hub/nuxt", ["@nuxt/image", {}]]) => ({ options: { modules, vitehub: { blob } } })
    const served: BlobOptions = { driver: "fs", serve: { access: "public", publicBaseUrl: "https://cdn.example/", route: "/media/" }, images: { sizes: [320, 960] } }
    expect(await viteHubNuxtModule.getModuleDependencies(options(served))).toMatchObject({
      "@nuxt/image": {
        optional: true,
        defaults: { providers: { vitehub: { options: { baseURL: "https://cdn.example/media", imageSizes: [320, 960] }, provider: "vite-hub/blob/nuxt-image" } } },
      },
    })
    expect(await viteHubNuxtModule.getModuleDependencies(options({ driver: "fs", serve: { access: "public" } }))).toMatchObject({
      "@nuxt/image": { defaults: { providers: { vitehub: { options: { baseURL: "/_vitehub/blob" } } } } },
    })
    expect(await viteHubNuxtModule.getModuleDependencies(options({ driver: "fs" }))).not.toHaveProperty("@nuxt/image")
    expect(await viteHubNuxtModule.getModuleDependencies(options(served, ["vite-hub/nuxt"]))).not.toHaveProperty("@nuxt/image")
  })

  it("registers the ViteHub Iconify collection before Nuxt Icon setup", async () => {
    const dependencies = await viteHubNuxtModule.getModuleDependencies()
    expect(dependencies).toMatchObject({
      "@nuxt/icon": {
        optional: true,
        defaults: {
          customCollections: [expect.objectContaining({
            prefix: "vitehub",
            icons: expect.objectContaining({ kv: expect.objectContaining({ body: expect.any(String) }) }),
          })],
        },
      },
    })
  })

  it("registers the Nuxt Image provider from the file, unless a higher layer disables Blob", async () => {
    const rootDir = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-image-"))
    await writeFile(resolve(rootDir, "vitehub.config.ts"), 'export default { blob: { driver: "fs", serve: { access: "public", route: "/media" } } }\n')
    const options = { rootDir, modules: ["vite-hub/nuxt", "@nuxt/image"] }
    expect(await viteHubNuxtModule.getModuleDependencies({ options })).toMatchObject({
      "@nuxt/image": { defaults: { providers: { vitehub: { options: { baseURL: "/media" } } } } },
    })
    expect(await viteHubNuxtModule.getModuleDependencies({ options: { ...options, vitehub: { blob: false } } })).not.toHaveProperty("@nuxt/image")
    expect(await viteHubNuxtModule.getModuleDependencies({ options: { ...options, modules: [["vite-hub/nuxt", { blob: false }], "@nuxt/image"] } })).not.toHaveProperty("@nuxt/image")
  })

  it.each([["node", true], ["cloudflare", false]] as const)("gives Nuxt Content the Postgres Database on %s: %s", async (host, mapped) => {
    const rootDir = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-content-"))
    await writeFile(resolve(rootDir, "package.json"), '{"private":true,"type":"module"}')
    await writeSource(resolve(rootDir, "server/databases/default.ts"), "export default defineDatabase({ dialect: 'postgresql', connection: { url: process.env.DATABASE_URL }, schema: {} })\n")
    await writeFile(resolve(rootDir, "vitehub.config.ts"), "export default { database: true }\n")
    const nuxt = { options: { dev: false, modules: ["@nuxt/content"], rootDir, vitehub: { host } } }
    const dependencies = await viteHubNuxtModule.getModuleDependencies(nuxt)
    expect(dependencies["@nuxt/content"]).toEqual(mapped ? { defaults: { database: { type: "postgresql", url: "" } } } : undefined)
  })

  it("gives the vite-hub/ui parts their runtime, icons, and auto-imports without Nuxt UI", async () => {
    const { componentsExtendHooks, nuxt, runIconHook, runModulesDoneHook } = await setUpNuxt({ console: false, env: false, host: "node" })
    await viteHubNuxtModule({ console: false, env: false, host: "node" }, nuxt)
    nuxt.options.build.transpile.push("vite-hub")
    runModulesDoneHook()
    const transpiles = (path: string) => nuxt.options.build.transpile.some(entry =>
      typeof entry === "string" ? path.includes(entry) : entry.test(path),
    )
    expect(transpiles("vite-hub/nuxt")).toBe(true)
    expect(transpiles("@vite-hub/ui")).toBe(false)
    expect(transpiles("/app/node_modules/vite-hub/dist/nuxt.js")).toBe(true)
    expect(transpiles("/app/node_modules/vite-hub/node_modules/@vite-hub/ui/dist/index.js")).toBe(false)
    expect(transpiles("/app/node_modules/vite-hub/node_modules/libsql/index.js")).toBe(false)
    const runtime = nuxt.options.plugins.filter(plugin => String(typeof plugin === "string" ? plugin : plugin.src).endsWith("/ui/dist/runtime/nuxt-plugin.js"))
    expect(runtime).toHaveLength(1)
    expect(nuxt.options.build.transpile).not.toContain("@vite-hub/ui")
    expect(nuxt.options.nitro.alias).toEqual({ "katex/dist/katex.min.css": "mocked-exports/empty" })
    expect(nuxt.options.build.transpile.filter(entry => typeof entry === "string" && entry.endsWith("/ui/dist/runtime"))).toHaveLength(1)
    const components: Array<{ pascalName: string, filePath: string, export?: string }> = []
    for (const hook of componentsExtendHooks) await hook(components)
    expect(components.filter(component => component.pascalName === "Chat")).toEqual([
      expect.objectContaining({ export: "Chat", filePath: expect.stringMatching(/\/ui\/dist\/parts\/components\/chat\.js$/) }),
    ])
    expect([...runIconHook()].sort()).toEqual([...viteHubUIIcons].sort())
    expect(viteHubUIIcons).toEqual(expect.arrayContaining(["lucide:arrow-left", "lucide:check", "lucide:pencil", "lucide:trash-2", "lucide:x"]))
  })

  it.each([
    ["without Nuxt UI", [], "default.css"],
    ["next to Nuxt UI", [{ meta: { name: "@nuxt/ui" } }], "default.scoped.css"],
  ])("loads the kit styles and the ViteHub UI core styles of an app with @vite-hub/kit %s", async (_, installedModules, family) => {
    const { kit, rootDir } = await appWithKit()
    const { nuxt, runModulesDoneHook } = createNuxt()
    Object.assign(nuxt.options, { rootDir, buildDir: resolve(rootDir, ".nuxt"), css: ["~/assets/main.css"], _installedModules: installedModules })
    await viteHubNuxtModule({ console: false, env: false, host: "node" }, nuxt)
    runModulesDoneHook()
    const styles = resolve(rootDir, ".nuxt/vitehub/ui.css")
    expect(Reflect.get(nuxt.options, "css")).toEqual([styles, "~/assets/main.css"])
    expect((await readFile(styles, "utf8")).split("\n")).toEqual([
      "@layer theme, base, kit, comark, components, utilities;",
      `@import ${JSON.stringify(resolve(kit, "dist/styles/tokens.css"))} layer(theme);`,
      `@import ${JSON.stringify(resolve(kit, "dist/styles", family))} layer(kit);`,
      expect.stringMatching(/^@import ".+\/ui\/dist\/styles\/core\.css";$/),
      "",
    ])
  })

  it("loads the kit styles of an app with @vite-hub/kit and without @vite-hub/ui", async () => {
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "@vite-hub/ui" || specifier.startsWith("@vite-hub/ui/")) throw new Error(`Cannot find package '${specifier}'`)
        return nextResolve(specifier, context)
      },
    })
    forgetPackageChecks()
    onTestFinished(() => {
      hooks.deregister()
      forgetPackageChecks()
    })
    const { kit, rootDir } = await appWithKit()
    const { nuxt, runModulesDoneHook } = createNuxt()
    Object.assign(nuxt.options, { rootDir, buildDir: resolve(rootDir, ".nuxt") })
    await viteHubNuxtModule({ console: false, env: false, host: "node" }, nuxt)
    runModulesDoneHook()
    const styles = resolve(rootDir, ".nuxt/vitehub/ui.css")
    expect(Reflect.get(nuxt.options, "css")).toEqual([styles])
    expect((await readFile(styles, "utf8")).split("\n")).toEqual([
      "@layer theme, base, kit, comark, components, utilities;",
      `@import ${JSON.stringify(resolve(kit, "dist/styles/tokens.css"))} layer(theme);`,
      `@import ${JSON.stringify(resolve(kit, "dist/styles/default.css"))} layer(kit);`,
      "",
    ])
  })

  it("adds no UI plugin, components or styles to an app with @vite-hub/kit and ui: false", async () => {
    const { rootDir } = await appWithKit()
    const { componentsExtendHooks, nuxt, runModulesDoneHook } = createNuxt()
    Object.assign(nuxt.options, { rootDir, buildDir: resolve(rootDir, ".nuxt"), css: ["~/assets/main.css"] })
    await viteHubNuxtModule({ console: false, env: false, host: "node", ui: false }, nuxt)
    runModulesDoneHook()
    expect(Reflect.get(nuxt.options, "css")).toEqual(["~/assets/main.css"])
    expect(nuxt.options.plugins.filter(plugin => String(typeof plugin === "string" ? plugin : plugin.src).endsWith("/ui/dist/runtime/nuxt-plugin.js"))).toHaveLength(0)
    const components: Array<{ pascalName: string, filePath: string }> = []
    for (const hook of componentsExtendHooks) await hook(components)
    expect(components.filter(component => component.pascalName === "Chat")).toEqual([])
    await expect(readFile(resolve(rootDir, ".nuxt/vitehub/ui.css"), "utf8")).rejects.toThrow()
  })

  it("adds no styles when the app did not install @vite-hub/kit", async () => {
    const rootDir = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-ui-styles-"))
    const { nuxt, runModulesDoneHook } = createNuxt()
    Object.assign(nuxt.options, { rootDir, buildDir: resolve(rootDir, ".nuxt") })
    await viteHubNuxtModule({ console: false, env: false, host: "node" }, nuxt)
    runModulesDoneHook()
    expect(Reflect.get(nuxt.options, "css")).toBeUndefined()
  })

  it("installs the Email resolver for Nitro Console output", async () => {
    const defaultPlugins = mocks.vitehub()
    const resolveId = vi.fn(function(this: unknown, id: string) {
      if (id === "#vitehub/email/definition") return "\0vitehub-test-email-definition"
    })
    const load = vi.fn(function(this: unknown, id: string) {
      if (id === "\0vitehub-test-email-definition") return "export const outboxRuntimeId = 'email resolver reached'"
    })
    mocks.vitehub.mockReturnValueOnce([
      defaultPlugins,
      {
        name: "@vite-hub/email/vite",
        resolveId,
        load,
      },
    ])
    const development = await setUpNuxt({ console: { auth: false }, email: true, host: "node" }, true)
    const nitroConfig = nitroOptions(development.nuxt)
    await development.runNitroConfigHook(nitroConfig)
    const rollupConfig = nitroConfig.rollupConfig as { plugins?: Plugin[] }
    const resolver = rollupConfig.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/email/vite")
    if (!resolver || typeof resolver.resolveId !== "function" || typeof resolver.load !== "function") {
      throw new TypeError("Expected Nitro Email resolver hooks.")
    }
    if (typeof resolver.resolveId !== "function" || typeof resolver.load !== "function") {
      throw new TypeError("Expected callable Nitro Email resolver hooks.")
    }
    const hooks = resolver as unknown as {
      resolveId: (this: unknown, id: string, importer: string | undefined, options: { ssr: boolean; isEntry: boolean }) => unknown
      load: (this: unknown, id: string) => unknown
    }
    const hookContext = { marker: "email-resolver-context" }
    const importer = `${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`
    const options = { ssr: true, isEntry: false }
    const resolved = await hooks.resolveId.call(hookContext, "#vitehub/email/definition", importer, options)
    expect(resolved).toBe("\0vitehub-test-email-definition")
    expect(resolveId).toHaveBeenCalledWith("#vitehub/email/definition", importer, options)
    expect(resolveId.mock.instances.at(-1)).toBe(hookContext)
    expect(await hooks.load.call(hookContext, String(resolved))).toContain("email resolver reached")
    expect(load).toHaveBeenCalledWith(String(resolved), { ssr: true })
    expect(load.mock.instances.at(-1)).toBe(hookContext)
    const generatedPlugin = `${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`
    expect(await readFile(generatedPlugin, "utf8"))
      .toMatch(/[\\/]email[\\/](?:src|dist)[\\/]runtime[\\/]console\.(?:ts|js)"/)
    const result = await build({
      bundle: true,
      entryPoints: [generatedPlugin],
      format: "esm",
      packages: "external",
      platform: "node",
      write: false,
      plugins: [{
        name: "nitro-email-resolver-test",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^#vitehub\/email\/definition$/ }, async args => ({
            path: String(await hooks.resolveId.call({}, args.path, undefined, { ssr: false, isEntry: false })),
            namespace: "nitro-email",
          }))
          pluginBuild.onLoad({ filter: /.*/, namespace: "nitro-email" }, async args => ({
            contents: String(await hooks.load.call({}, args.path)),
            loader: "js",
          }))
        },
      }],
    })
    expect(result.outputFiles?.[0]?.text).toContain("installConsoleDefinitions")
  })

  it.each([false, true])("bundles facade, owner, and generated imports through Nitro runtime aliases (dev: %s)", async (dev) => {
    const { nuxt, runNitroConfigHook } = createNuxt(dev)
    const noExternals = ["existing-inline", "@vite-hub/ui"]
    const nitroConfig: { noExternals: unknown } = { noExternals }

    await viteHubNuxtModule({ host: "node", blob: true, kv: true, database: true }, nuxt)
    await runNitroConfigHook(nitroConfig)
    await runNitroConfigHook(nitroConfig)

    expect(nitroConfig.noExternals).toEqual(["existing-inline", "@vite-hub/ui", viteHubPackages, `${tmp}/vitehub-nuxt/.vitehub`, h3RuntimeRoot])
    expect(noExternals).toEqual(["existing-inline", "@vite-hub/ui"])
  })

  it("bundles only ViteHub's packages when the project folder name contains vite-hub", async () => {
    const { nuxt, runNitroConfigHook } = createNuxt(true)
    const nitroConfig: { noExternals: unknown } = { noExternals: ["vite-hub", "@vite-hub/kv", "@nuxt/"] }

    await viteHubNuxtModule({ host: "node", database: true }, nuxt)
    await runNitroConfigHook(nitroConfig)

    const entries = nitroConfig.noExternals as Array<string | RegExp>
    expect(entries).not.toContain("vite-hub")
    expect(entries).not.toContain("@vite-hub/kv")
    expect(entries).toContain("@nuxt/")
    const matches = (id: string) => entries.some(entry => typeof entry === "string" ? id.includes(entry) : entry.test(id))
    expect(matches("/app/node_modules/.pnpm/@vite-hub+database@0.0.1/node_modules/@vite-hub/database/dist/runtime.mjs")).toBe(true)
    expect(matches("/app/node_modules/vite-hub/dist/nuxt.mjs")).toBe(true)
    expect(matches("vite-hub/database")).toBe(true)
    expect(matches("@vite-hub/kv")).toBe(true)
    expect(matches("@vite-hub/ui")).toBe(false)
    expect(matches("/app/node_modules/@vite-hub/ui/dist/index.js")).toBe(false)
    expect(matches("/tmp/vite-hub-shop/node_modules/.pnpm/libsql@0.5.29/node_modules/libsql/index.js")).toBe(false)
    expect(matches("/app/node_modules/vite-hub/node_modules/libsql/index.js")).toBe(false)
    expect(matches("/app/node_modules/@vite-hub/database/node_modules/@libsql/client/lib-esm/node.js")).toBe(false)
  })

  it.each([false, true])("bundles linked workspace packages through Nitro runtime aliases (dev: %s)", async (dev) => {
    const { nuxt, runNitroConfigHook } = createNuxt(dev)
    const nodeModules = resolve(nuxt.options.rootDir, "node_modules")
    const frameworkRoot = resolve(tmp, "linked-framework")
    const authRoot = resolve(tmp, "linked-auth")
    const installedRoot = resolve(nodeModules, ".pnpm/kv")
    onTestFinished(() => rm(nodeModules, { recursive: true, force: true }))
    for (const directory of [resolve(nodeModules, "@vite-hub"), frameworkRoot, authRoot, installedRoot]) {
      await mkdir(directory, { recursive: true })
    }
    await symlink(frameworkRoot, resolve(nodeModules, "vite-hub"), "junction")
    await symlink(authRoot, resolve(nodeModules, "@vite-hub/auth"), "junction")
    const uiRoot = resolve(tmp, "linked-ui")
    await mkdir(uiRoot, { recursive: true })
    await symlink(uiRoot, resolve(nodeModules, "@vite-hub/ui"), "junction")
    await symlink(installedRoot, resolve(nodeModules, "@vite-hub/kv"), "junction")
    const nitroConfig: Record<string, unknown> = {}
    await viteHubNuxtModule({ console: false }, nuxt)
    await runNitroConfigHook(nitroConfig)
    await runNitroConfigHook(nitroConfig)
    expect(nitroConfig.noExternals).toEqual([viteHubPackages, resolve(nuxt.options.rootDir, ".vitehub"), h3RuntimeRoot, frameworkRoot, authRoot])
  })

  it("reports KV and Schedule hints for Nitro-only builds without resetting on Vite or prepare", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-hints-"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.stubEnv("REDIS_URL", "redis://localhost:6379")
    onTestFinished(() => {
      vi.unstubAllEnvs()
      warn.mockRestore()
    })
    const file = resolve(root, ".vitehub/hints.json")
    const report = async () => JSON.parse(await readFile(file, "utf8"))
    const setup = async (prepare = false, discovery = false) => {
      const schedule = hubSchedule({ projectRoot: resolve(root, "schedules"), runtime: { driver: "process" } })
      mocks.vitehub.mockReturnValue([hubKV(undefined, { hosting: "node" }), schedule])
      const app = createNuxt(false)
      Object.assign(app.nuxt.options, { rootDir: root, buildDir: resolve(root, ".nuxt"), _prepare: prepare, vitehubCliDiscovery: discovery || undefined })
      await viteHubNuxtModule({ console: false, env: false, host: "node" }, app.nuxt)
      await app.runNitroConfigHook({})
      return { ...app, schedule }
    }

    const cached = await setup()
    await expect(readFile(file, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    for (const hook of cached.nitroBuildBeforeHooks) await hook()
    const expected = [expect.objectContaining({ code: "KV_REDIS_URL_UNUSED" }), expect.objectContaining({ code: "SCHEDULE_PROCESS_CLAIMS_IN_MEMORY" })]
    expect((await report()).hints).toEqual(expect.arrayContaining(expected))
    const before = await report()
    for (const app of [await setup(true), await setup(false, true)]) {
      for (const hook of [...app.buildBeforeHooks, ...app.nitroBuildBeforeHooks]) await hook()
    }
    expect(await report()).toEqual(before)

    const cold = await setup()
    for (const hook of cold.buildBeforeHooks) await hook()
    expect((await report()).hints).toEqual([])
    const configResolved = cold.schedule.configResolved as (config: Record<string, unknown>) => Promise<void>
    for (const rootDir of [root, resolve(root, "app")]) {
      await configResolved({ ...cold.nuxt.options.vite, root: rootDir, command: "build", logger: { warn } })
    }
    for (const hook of cold.nitroBuildBeforeHooks) await hook()
    expect((await report()).hints).toEqual(expect.arrayContaining(expected))
    expect(warn.mock.calls.filter(([message]) => String(message).includes("The Process Runtime claims each Schedule occurrence in memory"))).toHaveLength(2)
    await expect(readFile(resolve(root, "schedules/.vitehub/hints.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("loads mode-specific KV credentials only in Nitro's server replay", async () => {
    const envDir = await mkdtemp(resolve(tmpdir(), "vitehub-nuxt-kv-env-"))
    for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) vi.stubEnv(name, undefined)
    await writeFile(resolve(envDir, ".env.development"), "KV_REST_API_URL=https://nuxt-kv.test\nKV_REST_API_TOKEN=nuxt-kv-secret\n")
    const plugin = hubKV({ remote: true })
    mocks.vitehub.mockReturnValue([{ name: "vite-hub/dependencies" }, plugin])
    const { nuxt, resolveNitroConfig } = createNuxt(true)
    nuxt.options.vite.envDir = envDir
    onTestFinished(async () => {
      vi.unstubAllEnvs()
      await rm(envDir, { force: true, recursive: true })
    })
    await viteHubNuxtModule({ kv: true, host: "node" }, nuxt)
    const config = await resolveNitroConfig()
    const { plugins } = config.rollupConfig as { plugins: Plugin[] }
    const resolver = plugins.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/kv/vite")
    const load = typeof resolver?.load === "function" ? resolver.load : resolver?.load?.handler
    if (!load) throw new TypeError("Expected the Nitro KV load hook.")
    const module = await Reflect.apply(load, {}, ["\0#vitehub/kv/config"])
    expect(module).toContain("https://nuxt-kv.test")
    expect(module).toContain("nuxt-kv-secret")
    expect(JSON.stringify(plugin.api.getConfig())).not.toContain("nuxt-kv-secret")
    const clientLoad = typeof plugin.load === "function" ? plugin.load : plugin.load!.handler
    expect(await Reflect.apply(clientLoad, {}, ["\0#vitehub/kv/config", { ssr: false }])).not.toContain("nuxt-kv-secret")
    expect(process.env.KV_REST_API_TOKEN).toBeUndefined()
  })

  it("registers Content KV when Nuxt 5 builds Nitro 3 without a Vite environment", async () => {
    const content = hubContent()
    mocks.vitehub.mockReturnValue([content, hubKV(undefined, { hosting: "node" })])
    const { nuxt, resolveNitroConfig } = createNuxt(false)
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    const file = resolve(nuxt.options.serverDir!, "content.ts")
    await writeSource(file, "export default {}")
    await viteHubNuxtModule({ kv: true, host: "node" }, nuxt)
    const config = await resolveNitroConfig()
    const modules = config.modules as Array<typeof content.nitro>
    const module = modules.find(candidate => candidate.name === content.nitro.name)
    expect(module).toBeDefined()
    const options = { dev: true, rollupConfig: { plugins: [] as Plugin[] } }
    module!.setup({ options })
    const plugin = options.rollupConfig.plugins.find(candidate => candidate.name === "@vite-hub/content/nitro")!
    const transform = typeof plugin.transform === "function" ? plugin.transform : plugin.transform!.handler
    expect(await Reflect.apply(transform, {}, ["export default {}", file])).toMatchObject({ code: expect.stringContaining("__vitehubRegisterContentKV(__vitehubContentKV, ") })
  })

  it.each(["application", "layer", "contribution"])("infers Postgres KV from a %s Database when Nuxt skips the Vite build", async (source) => {
    const plugin = hubKV(undefined, { databaseImport: "@vite-hub/database/runtime/registry", hosting: "node" })
    mocks.vitehub.mockReturnValue([plugin])
    const { nuxt, resolveNitroConfig } = createNuxt(false)
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    const root = await tempDirectory(resolve(tmp, "kv-database-"))
    const directory = source === "application" ? resolve(nuxt.options.serverDir!, "databases") : resolve(root, "server/databases")
    const definition = resolve(directory, "default.ts")
    await writeSource(definition, `import { defineDatabase } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/database")))}\nexport default defineDatabase({ dialect: "postgresql", schema: {} })`)
    if (source === "layer") Object.assign(nuxt.options, { _layers: [{ config: { rootDir: root }, cwd: root }] })
    if (source === "contribution") nuxt.options.vite.plugins!.push({
      name: "test/database-contribution",
      vitehub: { databases: [{ name: "default", definition }] },
    } as Plugin)

    await viteHubNuxtModule({ database: true, kv: true, host: "node" }, nuxt)
    const database = (nuxt.options.vite.plugins as Plugin[]).find(candidate => candidate.name === "@vite-hub/database/vite")
    expect(database?.api.getConfig()).toBeUndefined()
    const config = await resolveNitroConfig()
    const { plugins } = config.rollupConfig as { plugins: Plugin[] }
    const resolver = plugins.find(candidate => candidate.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/kv/vite")
    const load = typeof resolver?.load === "function" ? resolver.load : resolver?.load?.handler
    if (!load) throw new TypeError("Expected the Nitro KV load hook.")
    const output = await Reflect.apply(load, {}, ["\0#vitehub/kv/config"])
    expect(output).toContain('"driver":"database"')
    expect(output).toContain('export const loadDatabases = () => import("@vite-hub/database/runtime/registry").then(module => module.databases);')
  })

  it("resolves Blob and KV virtual runtime modules during Nitro bundling", async () => {
    let resolvedKv: unknown
    let resolvedBlob: unknown
    const kvResolveId = vi.fn((id: string) => id === "#vitehub/kv/config" ? "\0#vitehub/kv/config" : undefined)
    const kvLoad = vi.fn((id: string) => id === "\0#vitehub/kv/config" ? `export const kv = ${JSON.stringify(resolvedKv)}` : undefined)
    const blobResolveId = vi.fn((id: string) => id === "#vitehub/blob/config" ? "\0#vitehub/blob/config" : undefined)
    const blobLoad = vi.fn((id: string) => id === "\0#vitehub/blob/config" ? `export const blob = ${JSON.stringify(resolvedBlob)}` : undefined)
    mocks.vitehub.mockReturnValue([
      {
        configResolved(config: { kv?: unknown }) {
          resolvedKv = config.kv
        },
        load: kvLoad,
        name: "@vite-hub/kv/vite",
        resolveId: kvResolveId,
      },
      {
        configResolved(config: { blob?: unknown }) {
          resolvedBlob = config.blob
        },
        load: blobLoad,
        name: "@vite-hub/blob/vite",
        resolveId: blobResolveId,
      },
    ])
    const { nuxt, runNitroConfigHook } = createNuxt()
    Object.assign(nuxt.options.vite, {
      blob: { driver: "r2" },
      kv: { binding: "KV", driver: "cloudflare" },
    })
    const existingPlugin: Plugin = { name: "existing-nitro-plugin" }
    const nitroConfig: { rollupConfig: { plugins: Plugin } } = {
      rollupConfig: { plugins: existingPlugin },
    }

    await viteHubNuxtModule({ blob: true, kv: true, host: "cloudflare" }, nuxt)
    await runNitroConfigHook(nitroConfig)

    const plugins = nitroConfig.rollupConfig.plugins as unknown as Plugin[]
    expect(plugins.map(plugin => plugin.name)).toEqual([
      "vite-hub/drizzle-build-check",
      "vite-hub/forge-build-check",
      "vite-hub/console-operation-features",
      "vite-hub/nitro-optional-peers",
      "vite-hub/nitro-h3",
      "vitehub-file-url",
      "vite-hub/nitro-cache-bypass",
      "existing-nitro-plugin",
      "vite-hub/nuxt-runtime-resolver:@vite-hub/kv/vite",
      "vite-hub/nuxt-runtime-resolver:@vite-hub/blob/vite",
      "builtin:vite-import-glob",
      "vite-hub/nitro-raw-imports",
    ])
    const kvResolver = plugins.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/kv/vite")!
    const blobResolver = plugins.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/blob/vite")!
    const context = { marker: "nitro-context" }
    expect(Reflect.apply(kvResolver.resolveId as Function, context, ["#vitehub/kv/config"])).toBe("\0#vitehub/kv/config")
    expect(Reflect.apply(kvResolver.load as Function, context, ["\0#vitehub/kv/config"])).toBe(
      'export const kv = {"binding":"KV","driver":"cloudflare"}',
    )
    expect(Reflect.apply(blobResolver.resolveId as Function, context, ["#vitehub/blob/config"])).toBe("\0#vitehub/blob/config")
    expect(Reflect.apply(blobResolver.load as Function, context, ["\0#vitehub/blob/config"])).toBe(
      'export const blob = {"driver":"r2"}',
    )
    expect(kvResolveId.mock.contexts[0]).toBe(context)
    expect(kvLoad.mock.contexts[0]).toBe(context)
    expect(kvLoad).toHaveBeenCalledWith("\0#vitehub/kv/config", { ssr: true })
    expect(blobLoad).toHaveBeenCalledWith("\0#vitehub/blob/config", { ssr: true })
    expect(blobResolveId.mock.contexts[0]).toBe(context)
    expect(blobLoad.mock.contexts[0]).toBe(context)
  })

  it("keeps the hook filters of replayed Nitro resolvers", async () => {
    const filter = { id: /^\0?#vitehub\/kv\/config$/ }
    mocks.vitehub.mockReturnValue([{
      load: { filter, handler: () => "export const kv = {}" },
      name: "@vite-hub/kv/vite",
      resolveId: { filter, handler: () => "\0#vitehub/kv/config" },
    }])
    const { resolveNitroConfig } = await setUpNuxt({ kv: true })
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()

    const resolver = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/kv/vite")
    expect(resolver?.resolveId).toEqual({ filter, handler: expect.any(Function) })
    expect(resolver?.load).toEqual({ filter, handler: expect.any(Function) })
  })

  it("does not replay runtime resolvers when Nuxt builds Nitro in a Vite environment", async () => {
    const owner = hubAgent()
    mocks.vitehub.mockReturnValue([
      { load: () => undefined, name: "@vite-hub/kv/vite", resolveId: () => undefined },
      { name: owner.name, vitehub: { agent: owner.vitehub?.agent } },
    ])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: true } })
    await viteHubNuxtModule({ kv: true }, nuxt)
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()

    expect(config.rollupConfig?.plugins?.map(plugin => plugin.name)).not.toContain("vite-hub/nuxt-runtime-resolver:@vite-hub/kv/vite")
    expect(config.rollupConfig?.plugins?.map(plugin => plugin.name)).not.toContain("vite-hub/nuxt-runtime-resolver:@vite-hub/agent/vite")
  })

  it("initializes Workflow and forwards its server transform in Nitro-only replay", async () => {
    const configResolved = vi.fn()
    const transform = vi.fn(() => ({ code: "native-with-workflow-id" }))
    mocks.vitehub.mockReturnValue([{
      name: "@vite-hub/workflow/vite",
      configResolved,
      transform: { filter: { code: /use workflow/ }, handler: transform },
    }])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    await viteHubNuxtModule({ workflow: true, host: "vercel" }, nuxt)
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()
    expect(configResolved).toHaveBeenCalled()
    const resolver = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/workflow/vite")
    const hook = resolver?.transform
    if (!hook || typeof hook === "function") throw new TypeError("Expected a filtered Workflow transform.")
    expect(hook.filter).toEqual({ code: /use workflow/ })
    const result = await Reflect.apply(hook.handler, {}, ['"use workflow"', "/server/workflows/native.ts", { moduleType: "ts" }])
    expect(result).toEqual({ code: "native-with-workflow-id" })
    expect(transform).toHaveBeenCalledWith('"use workflow"', "/server/workflows/native.ts", { moduleType: "ts", ssr: true })
    await Reflect.apply(hook.handler, {}, ['"use workflow"', "/server/workflows/native.ts"])
    expect(transform).toHaveBeenLastCalledWith('"use workflow"', "/server/workflows/native.ts", { ssr: true })
  })

  it("leaves configResolved to the Vite config that the CLI resolves next", async () => {
    const configResolved = vi.fn()
    mocks.vitehub.mockReturnValue([{ name: "@vite-hub/workflow/vite", configResolved }])
    const { nuxt, runNitroConfigHook } = createNuxt()
    nuxt.options.vitehubCliDiscovery = true
    await viteHubNuxtModule({ workflow: true, host: "node" }, nuxt)
    await runNitroConfigHook({})
    expect(configResolved).not.toHaveBeenCalled()
  })

  it("forwards the i18n server transform in Nitro-only replay", async () => {
    const transform = vi.fn(() => ({ code: "compiled-message" }))
    const filter = { id: { include: [/\.ts$/] } }
    mocks.vitehub.mockReturnValue([{ name: "@vite-hub/i18n/vite", transform: { filter, handler: transform } }])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    await viteHubNuxtModule({ i18n: { locales: ["en", "es"] } }, nuxt)
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()
    const hook = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/i18n/vite")?.transform
    if (!hook || typeof hook === "function") throw new TypeError("Expected a filtered i18n transform.")
    expect(hook.filter).toEqual(filter)
    expect(await Reflect.apply(hook.handler, {}, ["t`Payment received`", "/server/api/pay.ts"])).toEqual({ code: "compiled-message" })
    expect(transform).toHaveBeenCalledWith("t`Payment received`", "/server/api/pay.ts", { ssr: true })
  })

  it("bundles the Schedule registry for useSchedule() in Nitro-only replay", async () => {
    const configResolved = vi.fn()
    mocks.vitehub.mockReturnValue([{
      name: "@vite-hub/schedule/vite",
      configResolved,
      resolveId: { filter: { id: /^#vitehub\/schedule\/registry$/ }, handler: () => "\0#vitehub/schedule/registry" },
      load: { filter: { id: /^\0#vitehub\/schedule\/registry$/ }, handler: () => "export default { 'daily-report': {} }" },
      transform: { filter: { code: /@vitehub-schedule-registry/ }, handler: (code: string) => code.replace(/registryModule/, "\"#vitehub/schedule/registry\"") },
    }])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    await viteHubNuxtModule({ schedule: true }, nuxt)
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()
    expect(configResolved).toHaveBeenCalled()
    const resolver = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/schedule/vite")
    const handler = (hook: unknown) => Reflect.get(Object(hook), "handler") as Function
    const code = "import(/* @vite-ignore */ /* @vitehub-schedule-registry */ registryModule)"
    expect(await Reflect.apply(handler(resolver?.transform), {}, [code, "/node_modules/@vite-hub/schedule/dist/run.js"])).toBe("import(/* @vite-ignore */ /* @vitehub-schedule-registry */ \"#vitehub/schedule/registry\")")
    expect(Reflect.apply(handler(resolver?.resolveId), {}, ["#vitehub/schedule/registry"])).toBe("\0#vitehub/schedule/registry")
    expect(Reflect.apply(handler(resolver?.load), {}, ["\0#vitehub/schedule/registry"])).toBe("export default { 'daily-report': {} }")
  })

  it("rewrites the Server Env import of Agent Channels in Nitro-only replay", async () => {
    mocks.vitehub.mockReturnValue([hubEnv()])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    await viteHubNuxtModule({ env: {} }, nuxt)
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()
    const transform = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/env/vite")?.transform
    if (!transform || typeof transform === "function") throw new TypeError("Expected a filtered Env transform.")
    expect(transform.filter).toEqual({ code: "/* @vitehub-env */" })
    const code = "const serverEnvModuleId = \"#vitehub/env/server\"\nawait import(/* @vite-ignore */ /* @vitehub-env */ serverEnvModuleId)"
    expect(await Reflect.apply(transform.handler, {}, [code, "/node_modules/@vite-hub/agent/dist/channels.js"])).toMatchObject({
      code: "const serverEnvModuleId = \"#vitehub/env/server\"\nawait import(\"#vitehub/env/server\")",
      map: { version: 3, mappings: expect.stringMatching(/\w/) },
    })
  })

  it("bundles Server Env in Nitro without a Vite build or generated runtime", async () => {
    const root = await tempDirectory(resolve(import.meta.dirname, ".nuxt-env-replay-"))
    const serverDir = resolve(root, "server")
    await writeSource(resolve(serverDir, "routes/env.ts"), `
      const serverEnvModuleId = "#vitehub/env/server"
      export default async () => (await import(/* @vite-ignore */ /* @vitehub-env */ serverEnvModuleId)).useServerEnv().gmail.clientId
    `)
    mocks.vitehub.mockReturnValue([hubEnv({ server: { gmail: { clientId: env({ source: env.source("SHOP_GMAIL_CLIENT_ID"), default: "shop-client" }) } } })])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, { rootDir: root, srcDir: root, serverDir, buildDir: resolve(root, ".nuxt"), experimental: { nitroViteEnvironment: false } })
    await viteHubNuxtModule({ env: {} }, nuxt)
    await expect(readFile(resolve(root, ".vitehub/env/server.mjs"))).rejects.toMatchObject({ code: "ENOENT" })
    const config = await resolveNitroConfig<{ alias?: Record<string, string>, rollupConfig?: { plugins?: Plugin[] } }>()
    const replay = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/env/vite")
    const { build, createNitro, prepare } = await import("nitro/builder")
    const host = await createNitro({
      rootDir: root,
      serverDir,
      preset: "standard",
      builder: "rolldown",
      logLevel: 0,
      alias: { "#vitehub/env/server": config.alias!["#vitehub/env/server"]! },
      rollupConfig: { plugins: [replay] },
    })
    onTestFinished(() => host.close())
    await prepare(host)
    await build(host)
    const entry = pathToFileURL(resolve(root, ".output/server/index.mjs")).href
    const { default: server } = await import(/* @vite-ignore */ entry) as { default: { fetch: (request: Request) => Promise<Response> } }
    const response = await server.fetch(new Request("http://localhost/env"))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("shop-client")
  }, 60_000)

  it("bundles Skills imports with Nitro's Rolldown instead of the app's copy", async () => {
    const { nuxt, runNitroConfigHook } = createNuxt()
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    const root = nuxt.options.rootDir
    const appRolldown = resolve(root, "node_modules/rolldown")
    onTestFinished(() => rm(appRolldown, { recursive: true, force: true }))
    await writeSource(resolve(appRolldown, "package.json"), JSON.stringify({ name: "rolldown", exports: { "./experimental": "./experimental.mjs" } }))
    await writeFile(resolve(appRolldown, "experimental.mjs"), "export const viteImportGlobPlugin = () => ({ name: 'different-rolldown-copy' })")
    const nitroRolldown = createRequire(import.meta.resolve("nitro")).resolve("rolldown")
    await viteHubNuxtModule({}, nuxt)
    const config: { deps: { paths: { rolldown: string } }, rollupConfig?: { plugins?: Rolldown.RolldownPluginOption[] } } = {
      deps: { paths: { rolldown: nitroRolldown } },
    }
    await runNitroConfigHook(config)
    await runNitroConfigHook(config)
    await writeSource(resolve(root, "skills/release/SKILL.md"), "---\nname: release\n---\n")
    await writeSource(resolve(root, "server/skills.ts"), [
      "import skillMd from '../skills/release/SKILL.md?raw'",
      "export const files = import.meta.glob('../skills/**', { query: '?raw', import: 'default', eager: true })",
      "export const raw = skillMd",
    ].join("\n"))
    const { rolldown } = await import(pathToFileURL(nitroRolldown).href) as typeof Rolldown
    const bundle = await rolldown({ input: resolve(root, "server/skills.ts"), plugins: config.rollupConfig?.plugins })
    onTestFinished(() => bundle.close())
    const { output: [chunk] } = await bundle.generate({ format: "esm" })
    const module = await import(`data:text/javascript;base64,${Buffer.from(chunk.code).toString("base64")}`)
    expect(module.files).toEqual({ "../skills/release/SKILL.md": "---\nname: release\n---\n" })
    expect(module.raw).toBe("---\nname: release\n---\n")
  })

  it("bundles glob() Sources in Nitro-only replay", async () => {
    const id = /^\0vitehub-source-glob:/
    mocks.vitehub.mockReturnValue([{
      name: "@vite-hub/source/vite",
      resolveId: { filter: { id }, handler: (source: string) => source },
      load: { filter: { id }, handler: () => "export default {}" },
      transform: { filter: { code: /\bvite-hub\/source["'`]/ }, handler: () => ({ code: "import __vitehubGlob0 from \"\\0vitehub-source-glob:docs\"", map: null }) },
    }])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    await viteHubNuxtModule({}, nuxt)
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()
    const resolver = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/source/vite")
    const handler = (hook: unknown) => Reflect.get(Object(hook), "handler") as Function
    const code = "import { glob } from \"vite-hub/source\"\nexport const docs = glob(\"docs/**/*.md\")"
    expect(await Reflect.apply(handler(resolver?.transform), {}, [code, "/server/content.ts"])).toEqual({ code: "import __vitehubGlob0 from \"\\0vitehub-source-glob:docs\"", map: null })
    expect(Reflect.apply(handler(resolver?.resolveId), {}, ["\0vitehub-source-glob:docs"])).toBe("\0vitehub-source-glob:docs")
    expect(Reflect.apply(handler(resolver?.load), {}, ["\0vitehub-source-glob:docs"])).toBe("export default {}")
  })

  it("checks direct folder Agent imports before the catalog loads in Nuxt 5's separate Nitro 3 build", async () => {
    const root = await tempDirectory(resolve(import.meta.dirname, ".nuxt-agent-workspace-"))
    const builderRoot = "node_modules/nuxt/node_modules/@nuxt/nitro-server"
    for (const [directory, manifest] of [
      ["node_modules/nuxt", { name: "nuxt", version: "5.0.0", dependencies: { "@nuxt/nitro-server": "5.0.0" } }],
      [builderRoot, { name: "@nuxt/nitro-server", dependencies: { nitro: "3.0.261102-rc" } }],
      [`${builderRoot}/node_modules/nitro`, { name: "nitro", version: "3.0.261102-rc" }],
    ] as const) {
      await writeSource(resolve(root, directory, "package.json"), JSON.stringify(manifest))
    }
    const owner = hubAgent()
    mocks.vitehub.mockReturnValue([{ name: owner.name, vitehub: { agent: owner.vitehub?.agent } }])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, {
      rootDir: root,
      srcDir: resolve(root, "app"),
      serverDir: resolve(root, "custom-server"),
      buildDir: resolve(root, ".nuxt"),
      experimental: { nitroViteEnvironment: false },
    })
    await viteHubNuxtModule({ agent: true, host: "node" }, nuxt)
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()
    const resolver = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/agent/vite")
    const transform = typeof resolver?.transform === "function" ? resolver.transform : resolver?.transform?.handler
    if (!transform) throw new TypeError("Expected the Nitro Agent transform hook.")

    const sources = {
      review: "export default defineAgent({ channels: { github: github({ pullRequest: true }) }, driver: { run: () => 'ok' } })",
      declared: "export default defineAgent({ workspace: {}, channels: { github: github({ pullRequest: true }) }, driver: { run: () => 'ok' } })",
      dynamic: "const options = () => ({ workspace: {}, driver: { run: () => 'ok' } })\nexport default defineAgent(options())",
      plain: "export default defineAgent({ driver: { run: () => 'ok' } })",
      flat: "export default defineAgent({ channels: { github: github({ pullRequest: true }) }, driver: { run: () => 'ok' } })",
    }
    for (const [name, body] of Object.entries(sources)) {
      const file = resolve(root, "custom-server/agents", name === "flat" ? "flat.ts" : `${name}/agent.ts`)
      const source = `import { defineAgent } from '@vite-hub/agent'\nimport { github } from '@vite-hub/channels/adapters'\n${body}`
      await writeSource(file, source)
      const transformed: { code: string } | undefined = await Reflect.apply(transform, {}, [source, file])
      const artifact = resolve(root, `${name}.mjs`)
      await build({ stdin: { contents: transformed?.code ?? source, loader: "ts", resolveDir: dirname(file) }, outfile: artifact, format: "esm" })
      const loaded = import(/* @vite-ignore */ pathToFileURL(artifact).href)
      if (name === "review") await expect(loaded).rejects.toMatchObject({ code: "AGENT_R1037" })
      else expect((await loaded).default).toBeDefined()
    }
  })

  it.each([
    { directory: "shared", cycle: true },
    { directory: "node_modules/owner", cycle: false },
  ])("registers named Channels in Nuxt 4.7 Nitro (cycle through $directory: $cycle)", async ({ directory, cycle }) => {
    const root = await tempDirectory(resolve(import.meta.dirname, ".nuxt-agent-channels-"))
    const owner = hubAgent()
    mocks.vitehub.mockReturnValue([{ name: owner.name, vitehub: { agent: owner.vitehub?.agent } }])
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options, { rootDir: root, serverDir: resolve(root, "server"), buildDir: resolve(root, ".nuxt"), experimental: { nitroViteEnvironment: false } })
    nuxt.options.vite.root = resolve(root, "app")
    await viteHubNuxtModule({ agent: true, host: "node" }, nuxt)
    const config = await resolveNitroConfig<{ rollupConfig?: { plugins?: Plugin[] } }>()
    const resolver = config.rollupConfig?.plugins?.find(plugin => plugin.name === "vite-hub/nuxt-runtime-resolver:@vite-hub/agent/vite")
    const transform = typeof resolver?.transform === "function" ? resolver.transform : resolver?.transform?.handler
    if (!transform) throw new TypeError("Expected the Nitro Agent transform hook.")

    const channel = resolve(root, "server/channels/hooks.ts")
    const agent = resolve(root, "server/agents/support.ts")
    const helper = resolve(root, directory, "owner.ts")
    const source = "import { defineAgent } from '@vite-hub/agent'\nexport default defineAgent({ channels: ['hooks'], runtime: false, driver: { run: () => 'ok' } })\n"
    const specifier = cycle ? "#shared/owner" : "owner"
    await writeSource(helper, `export { default } from ${JSON.stringify(agent)}\n`)
    await writeSource(channel, `import { defineChannel } from '@vite-hub/channels'
import { webhook } from '@vite-hub/channels/adapters'
import { defineChannelTrigger } from '@vite-hub/agent/channels'
import owner from '${specifier}'
export default defineChannel({ adapter: webhook({ secret: false }), on: { webhook: defineChannelTrigger({ tasks: { reply: { agent: owner } }, invoke: () => ({ task: 'reply', input: { prompt: 'reply' } }) }) } })`)
    await writeSource(agent, source)
    const resolved: string[] = []
    const context = {
      resolve: async (id: string) => {
        resolved.push(id)
        if (id === specifier) return { id: helper }
        if (id === agent) return { id: agent }
        return null
      },
    }

    const result = Reflect.apply(transform, context, [source, agent])
    if (cycle) {
      await expect(result).rejects.toThrow("whose static imports lead back to that Agent")
      return
    }
    const transformed: { code: string, map: unknown } = await result
    expect(transformed.map).toBeDefined()
    expect(transformed.code).toContain(`import vitehubChannel0 from ${JSON.stringify(channel)}`)
    expect(transformed.code).toContain(`vitehubRegisterAgentChannels({ ["hooks"]: vitehubChannel0 })`)
    expect(transformed.code).toContain(`vitehubWithDiscoveredAgentName(`)
    expect(resolved, "the import cycle check skips installed packages").toEqual(["@vite-hub/channels", "@vite-hub/channels/adapters", "@vite-hub/agent/channels", specifier])
  })

  it.each([
    { dev: false, enabled: true },
    { dev: true, enabled: true },
    { dev: false, enabled: false },
    { dev: true, enabled: false },
  ])("bundles service availability through Nuxt Nitro (dev: $dev, enabled: $enabled)", async ({ dev, enabled }) => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-availability-"))
    await writeSource(resolve(root, "server/realtime/docs.ts"), "export default {}\n")
    const preset = enabled ? "cloudflare" : "node"
    mocks.vitehub.mockReturnValue([
      unavailableServicesPlugin(resolveDeploymentPlan(preset), { browser: false, realtime: false }),
      ...enabled ? [hubBrowser(), hubRealtime()] : [],
    ])
    const { nuxt, runNitroConfigHook } = createNuxt(dev)
    Object.assign(nuxt.options, {
      rootDir: root,
      srcDir: root,
      serverDir: resolve(root, "server"),
      buildDir: resolve(root, ".nuxt"),
    })
    const nitroConfig: Record<string, unknown> = { preset }
    await viteHubNuxtModule({ console: false, env: false, host: preset }, nuxt)
    await runNitroConfigHook(nitroConfig)
    const { plugins } = nitroConfig.rollupConfig as { plugins: Plugin[] }
    const result = await build({
      bundle: true,
      format: "esm",
      platform: "node",
      write: false,
      stdin: {
        contents: [
          'import browser from "#vitehub/browser/availability"',
          'import realtime from "#vitehub/realtime/availability"',
          "export default { browser, realtime }",
        ].join("\n"),
        resolveDir: root,
      },
      plugins: [{
        name: "nuxt-nitro-availability",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^#vitehub\/(browser|realtime)\/availability$/ }, async (args) => {
            for (const plugin of plugins) {
              const resolveId = typeof plugin.resolveId === "function" ? plugin.resolveId : plugin.resolveId?.handler
              if (!resolveId) continue
              const id = await Reflect.apply(resolveId, {}, [args.path, undefined, { ssr: true, isEntry: false }])
              if (typeof id === "string") return { path: id, namespace: "availability" }
            }
          })
          pluginBuild.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: "cloudflare:workers", namespace: "cloudflare-workers" }))
          pluginBuild.onLoad({ filter: /.*/, namespace: "cloudflare-workers" }, () => ({ contents: "export const env = { $DurableObject: \"binding\" }", loader: "js" }))
          pluginBuild.onLoad({ filter: /.*/, namespace: "availability" }, async (args) => {
            for (const plugin of plugins) {
              const load = typeof plugin.load === "function" ? plugin.load : plugin.load?.handler
              if (!load) continue
              const contents = await Reflect.apply(load, {}, [args.path])
              if (typeof contents === "string") return { contents, loader: "js" }
            }
          })
        },
      }],
    })
    const { default: availability } = await import(`data:text/javascript,${encodeURIComponent(result.outputFiles[0]!.text)}`)
    expect(availability).toMatchObject({ browser: { available: enabled }, realtime: { available: enabled } })
    if (enabled) expect(availability.realtime.durableObjects()).toBe("binding")
    if (!enabled) {
      expect(availability.browser).toMatchObject({
        host: "node",
        reason: "vitehub() does not enable Browser.",
        fix: "Set `browser: true` in vitehub().",
      })
    }
  })

  it("gives the Console's KV operations a disabled config and Upstash stub when KV is off", async () => {
    const { nuxt, runNitroConfigHook } = createNuxt()
    const nitroConfig: Record<string, unknown> = {}

    await viteHubNuxtModule({ comments: false, console: productionConsole, host: "cloudflare" }, nuxt)
    await runNitroConfigHook(nitroConfig)

    const kvConfig = (nitroConfig.virtual as Record<string, string> | undefined)?.["#vitehub/kv/config"]
    expect(kvConfig).toBeTypeOf("string")
    const kvAlias = (nitroConfig.alias as Record<string, string>)["#vitehub/kv/config"]!
    expect(await readFile(kvAlias, "utf8")).toBe(kvConfig)
    const bundled = await build({
      alias: { "#vitehub/kv/config": kvAlias },
      bundle: true,
      stdin: { contents: 'export { kv } from "#vitehub/kv/config"', resolveDir: nuxt.options.rootDir },
      write: false,
    })
    expect(bundled.outputFiles[0]?.text).toContain("kv = false")
    const kvConfigModule = await import(`data:text/javascript,${encodeURIComponent(kvConfig!)}`) as Record<string, unknown>
    expect({ ...kvConfigModule }).toEqual({ default: { hosting: undefined, kv: false }, hosting: undefined, kv: false })
    const stub = (nitroConfig.alias as Record<string, string>)["@vite-hub/kv/runtime/upstash-driver"]!
    const { default: upstashDriver } = await import(pathToFileURL(stub).href) as { default: () => never }
    expect(() => upstashDriver()).toThrow(expect.objectContaining({ code: "VITE_HUB_R0001" }))
  })

  it("gives the disabled KV config when Comments is on and KV is unset", async () => {
    await keepOnlyPlugins("@vite-hub/kv/vite")
    const { nuxt, runNitroConfigHook } = createNuxt(true)
    const nitroConfig: Record<string, unknown> = {}

    await viteHubNuxtModule({ comments: true, console: { auth: false }, host: "node" }, nuxt)
    await runNitroConfigHook(nitroConfig)

    expect(nuxt.options.vite.plugins).not.toContainEqual(expect.objectContaining({ name: "@vite-hub/kv/vite" }))
    const kvAlias = (nitroConfig.alias as Record<string, string>)["#vitehub/kv/config"]
    expect(kvAlias).toBeTypeOf("string")
    expect(await readFile(kvAlias!, "utf8")).toContain("export const kv = false")
  })

  it("installs the disabled KV config in development too, and keeps the app's own config and alias", async () => {
    const { nuxt, runNitroConfigHook } = createNuxt(true)
    const nitroConfig: Record<string, unknown> = {
      alias: { "@vite-hub/kv/runtime/upstash-driver": "/app/upstash.mjs" },
      virtual: { "#vitehub/kv/config": "export const kv = { custom: true }" },
    }

    await viteHubNuxtModule({ console: { auth: false }, host: "cloudflare" }, nuxt)
    await runNitroConfigHook(nitroConfig)

    expect(nitroConfig).toMatchObject({
      alias: { "@vite-hub/kv/runtime/upstash-driver": "/app/upstash.mjs" },
      virtual: { "#vitehub/kv/config": "export const kv = { custom: true }" },
    })
    expect(nitroConfig.alias).not.toHaveProperty("#vitehub/kv/config")

    const fresh = createNuxt(true)
    const freshConfig: Record<string, unknown> = {}
    await viteHubNuxtModule({ console: { auth: false }, host: "cloudflare" }, fresh.nuxt)
    await fresh.runNitroConfigHook(freshConfig)
    expect(freshConfig).toHaveProperty(["virtual", "#vitehub/kv/config"], expect.stringContaining("export const kv = false"))
  })

  it("stubs the Upstash driver for a KV store on another driver and keeps the KV plugin's config", async () => {
    const { nuxt, runNitroConfigHook } = createNuxt(false, [{
      name: "@vite-hub/kv/vite",
      api: { getConfig: () => ({ kv: { store: { binding: "KV", driver: "cloudflare" as const } } }) },
    }])
    const nitroConfig: Record<string, unknown> = {}

    await viteHubNuxtModule({ comments: false, console: productionConsole, kv: true, host: "cloudflare" }, nuxt)
    await runNitroConfigHook(nitroConfig)

    expect((nitroConfig.virtual as Record<string, string> | undefined)?.["#vitehub/kv/config"]).toBeUndefined()
    expect((nitroConfig.alias as Record<string, string>)["@vite-hub/kv/runtime/upstash-driver"]).toMatch(/[\\/]internal[\\/]disabled-upstash-driver\.(?:ts|js)$/)
  })

  it("keeps the Upstash driver for an Upstash KV store", async () => {
    const { nuxt, runNitroConfigHook } = createNuxt(false, [{
      name: "@vite-hub/kv/vite",
      api: { getConfig: () => ({ kv: { store: { driver: "upstash" as const, url: "https://kv.example.com", token: "token" } } }) },
    }])
    const nitroConfig: Record<string, unknown> = {}

    await viteHubNuxtModule({ comments: false, console: productionConsole, kv: true, host: "cloudflare" }, nuxt)
    await runNitroConfigHook(nitroConfig)

    expect((nitroConfig.alias as Record<string, string> | undefined)?.["@vite-hub/kv/runtime/upstash-driver"]).toBeUndefined()
  })

  it("installs Nitro modules owned by replayed ViteHub plugins", async () => {
    const setup = vi.fn()
    const nitroModule = { name: "@vite-hub/sandbox/task/provider-runtime", setup }
    mocks.vitehub.mockReturnValue([{
      name: "@vite-hub/sandbox/task/vite",
      nitro: nitroModule,
    }])
    const { nuxt, runNitroConfigHook } = createNuxt()
    const existingModule = { name: "existing-module", setup: vi.fn() }
    const nitroConfig: Record<string, unknown> = { modules: existingModule }

    await viteHubNuxtModule({ host: "cloudflare", sandbox: { tasks: true } }, nuxt)
    await runNitroConfigHook(nitroConfig)

    expect(nitroConfig.modules).toEqual([existingModule, nitroModule])
  })

  it.each([false, true])("starts a bundle session before each Nuxt production build (retained plugin: %s)", async (retained) => {
    const startBuild = vi.fn()
    const nitroModule = { name: "@vite-hub/bundle/nitro", setup: vi.fn() }
    const plugin = {
      name: "@vite-hub/bundle/vite",
      api: { startBuild },
      nitro: nitroModule,
    }
    mocks.vitehub.mockReturnValue([{ ...plugin, api: { startBuild: retained ? vi.fn() : startBuild } }])
    const { buildBeforeHooks, resolveNitroConfig } = await setUpNuxt({ bundle: true, host: "cloudflare" }, false, retained ? [plugin] : [])
    const config = await resolveNitroConfig()
    expect(config.modules).toContain(nitroModule)
    expect(startBuild).not.toHaveBeenCalled()
    for (const hook of buildBeforeHooks) await hook()
    for (const hook of buildBeforeHooks) await hook()
    expect(startBuild).toHaveBeenCalledTimes(2)
  })

  it("captures Nuxt route matching defaults and configured options", async () => {
    const setRoutes = vi.fn()
    mocks.vitehub.mockReturnValue([{ name: "@vite-hub/bundle/vite", api: { startBuild: vi.fn(), setRoutes } }])
    const { nuxt, routerOptionsHooks, templatesGeneratedHooks } = await setUpNuxt({ bundle: true }, false)
    const context = { files: [{ path: "nuxt/pages/runtime/router.options", optional: true }] }
    for (const hook of routerOptionsHooks) hook(context)
    const app = { components: [], pages: [{ path: "/Docs", file: "/app/pages/docs.vue" }] }
    for (const hook of templatesGeneratedHooks) await hook(app)
    expect(setRoutes).toHaveBeenLastCalledWith([{ path: "/Docs", files: ["/app/pages/docs.vue"] }], { sensitive: true, strict: false })
    nuxt.options.router.options = { sensitive: false, strict: true }
    for (const hook of templatesGeneratedHooks) await hook(app)
    expect(setRoutes).toHaveBeenLastCalledWith(expect.any(Array), { sensitive: false, strict: true })
    context.files.push({ path: "/app/router.options.ts", optional: false })
    for (const hook of templatesGeneratedHooks) await hook(app)
    expect(setRoutes).toHaveBeenLastCalledWith([], {
      sensitive: false, strict: true,
      unavailable: "Custom router options (/app/router.options.ts) can change routes or matching at runtime.",
    })
  })

  it("passes the resolved NuxtLayout renderer to bundle route capture", async () => {
    const setRoutes = vi.fn()
    mocks.vitehub.mockReturnValue([{ name: "@vite-hub/bundle/vite", api: { startBuild: vi.fn(), setRoutes } }])
    const { templatesGeneratedHooks } = await setUpNuxt({ bundle: true }, false)
    const app = {
      components: [{ pascalName: "NuxtLayout", filePath: "/nuxt/nuxt-layout.js" }],
      pages: [{ path: "/", file: "/app/pages/index.vue" }],
      layouts: { default: { file: "/app/layouts/default.vue" } },
    }
    for (const hook of templatesGeneratedHooks) await hook(app)
    expect(setRoutes).toHaveBeenLastCalledWith([{
      path: "/", files: ["/app/layouts/default.vue", "/app/pages/index.vue"],
      layout: { file: "/app/layouts/default.vue", component: "/nuxt/nuxt-layout.js" },
    }], { sensitive: true, strict: false })
    for (const hook of templatesGeneratedHooks) await hook({ ...app, components: [] })
    expect(setRoutes).toHaveBeenLastCalledWith([{
      path: "/", files: ["/app/pages/index.vue"],
    }], { sensitive: true, strict: false })
  })

  it("finalizes Sandbox Wrangler config after every Nuxt replay contributor", async () => {
    const configResolved = vi.fn((config: { nitro?: Record<string, unknown> }) => {
      const migrations = ((config.nitro!.cloudflare as Record<string, unknown>).wrangler as Record<string, unknown>).migrations as Array<Record<string, unknown>>
      migrations.splice(0, migrations.length, {
        tag: "shared-v1",
        new_sqlite_classes: migrations.flatMap(migration => migration.new_sqlite_classes as string[] || []),
      })
    })
    mocks.vitehub.mockReturnValue([
      {
        name: "@vite-hub/sandbox/task/vite",
        config: mocks.sandboxTaskHook,
        configResolved,
      },
      {
        name: "vite-hub/later-cloudflare",
        config(config: { nitro?: Record<string, unknown> }) {
          const cloudflare = config.nitro?.cloudflare as Record<string, unknown>
          const wrangler = cloudflare.wrangler as Record<string, unknown>
          ;(wrangler.migrations as Array<Record<string, unknown>>).push({
            tag: "shared-v1",
            new_sqlite_classes: ["LaterObject"],
          })
        },
      },
    ])
    const { nuxt, runNitroConfigHook } = createNuxt()
    const nitroConfig = {
      cloudflare: {
        wrangler: {
          migrations: [{ tag: "shared-v1", new_sqlite_classes: ["Sandbox"] }],
        },
      },
    }

    await viteHubNuxtModule({ host: "cloudflare", sandbox: { tasks: true } }, nuxt)
    await runNitroConfigHook(nitroConfig)

    expect(configResolved).toHaveBeenCalledOnce()
    expect(nitroConfig.cloudflare.wrangler.migrations).toEqual([{
      tag: "shared-v1",
      new_sqlite_classes: ["Sandbox", "LaterObject"],
    }])
  })

  it("replays Env configuration with the selected CLI stage", async () => {
    const development = createNuxt(true)
    development.nuxt.options.vite = { mode: "staging" }
    await viteHubNuxtModule({ host: "node" }, development.nuxt)
    await development.runNitroConfigHook({})
    expect(mocks.envHook).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ command: "serve", mode: "staging" }))
  })

  it("enables Agent invocation in Nuxt development and keeps production read-only by default", async () => {
    const development = createNuxt(true)
    const existingConsoleHandler = vi.fn()
    development.nuxt.options.devServerHandlers = [{ handler: existingConsoleHandler, route: "/_vitehub/api" }]
    development.nuxt.options.routeRules["/_vitehub/**"] = {
      headers: { "cache-control": "private" },
      swr: false,
    }
    await viteHubNuxtModule({ agent: true, blob: true, comments: false, console: { auth: false }, kv: true, host: "node" }, development.nuxt)

    expect(nitroOptions(development.nuxt).handlers).toContainEqual(expect.objectContaining({ route: "/_vitehub/**", handler: expect.stringMatching(/server\/entry\.js$/) }))
    expect(nitroOptions(development.nuxt).publicAssets ?? []).toEqual([])
    expect(development.nuxt.options.nitro).toMatchObject({
      handlers: consoleRoutes,
      alias: { "#vitehub/console/app": `${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs` },
    })
    expect(nitroOptions(development.nuxt).plugins ?? []).not.toContainEqual(expect.stringContaining("/nitro/console/"))
    expect(development.nuxt.options.routeRules).toEqual({ "/_vitehub/**": { headers: { "cache-control": "private" }, swr: false } })
    expect(development.nuxt.options.devServerHandlers).toEqual([{ handler: existingConsoleHandler, route: "/_vitehub/api" }])
    expect(development.nuxt.options.vite.plugins).toContainEqual(expect.objectContaining({ name: "vite-hub/console-invocation-root" }))
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.toContain(
      `installConsoleSections("${tmp}/vitehub-nuxt", ["setup","env","agents","skills","usage","channels","blob","kv"])`,
    )
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.toContain(
      `installConsoleAgentDefinitions([], { projectRoot: "${tmp}/vitehub-nuxt", invoke: true, capabilities: async () => {`,
    )
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.toContain(
      `installConsoleBlob("${tmp}/vitehub-nuxt", vitehubConsoleBlob, ["default"])`,
    )
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.toMatch(
      kvConsoleSections,
    )

    const production = await setUpNuxt({
        agent: true,
        comments: false, console: productionConsole,
        kv: true,
        host: "node",
      }, false)
    expect(production.nuxt.options.nitro).toMatchObject({
      handlers: consoleRoutes,
      alias: { "#vitehub/console/app": `${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs` },
    })
    expect(Object.keys(production.nuxt.options.routeRules ?? {})).not.toContain("/_vitehub/**")
    expect(production.nuxt.options.devServerHandlers).toBeUndefined()
    expect(production.nuxt.options.vite.plugins).toContainEqual(expect.objectContaining({ name: "vite-hub/console-invocation-root" }))
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`, "utf8")).resolves.toContain(
      `installConsoleAgentDefinitions([], { projectRoot: "${tmp}/vitehub-nuxt", capabilities: async () => {`,
    )
  })

  it.each([
    [true, undefined],
    [true, { auth: false }],
    [false, productionConsole],
  ] as const)("uses Vite's active plugins for the Console catalog (dev: %s, console: %o)", async (dev, options) => {
    const operations = vi.fn(() => [{ module: "inactive/operations", load: async () => [] }])
    const consoleSections = vi.fn(() => [])
    const plugin: Plugin & { vitehub: object } = { name: "inactive", apply: dev ? "build" : "serve", vitehub: { operations, consoleSections } }
    const conditional: Plugin & { vitehub: object } = { ...plugin, name: "inactive-function", apply: (_, env) => env.command === plugin.apply }
    const active: Plugin & { vitehub: object } = {
      name: "reports",
      apply: (config, env) => config.server?.middlewareMode === true && !env.isSsrBuild,
      vitehub: {
        operations: [{
          module: "fixture-reports/operations",
          load: async () => [defineOperation({ description: "List reports.", input: strictObject({}), kind: "read", mcp: { catalog: true }, name: "reports.list", run: () => [] })],
        }],
        consoleSections: [{
          description: "Review reports.",
          icon: "i-lucide-file-text",
          id: "reports",
          label: "Reports",
          view: { kind: "operation-view", operation: "reports.list", notice: "Reports from the fixture.", columns: [{ key: "title", label: "Title" }] },
        }],
      },
    }
    const application = createNuxt(dev, [[plugin, Promise.resolve(conditional), active]])
    onTestFinished(() => application.runCloseHook())
    await viteHubNuxtModule({ host: "node", console: options }, application.nuxt)
    await application.runNitroConfigHook({})
    const app = `${tmp}/vitehub-nuxt/.vitehub/nitro/console/${dev ? "app-dev" : "app"}.mjs`
    await expect(readFile(app, "utf8")).resolves.not.toContain("fixture-reports/operations")
    const capture = application.nuxt.options.vite.plugins?.find(candidate => candidate && "name" in candidate && candidate.name === "vite-hub/nuxt-console-plugins")
    const config = await resolveConfig({ configFile: false, plugins: [capture, [plugin, Promise.resolve(conditional), active]], server: { middlewareMode: true } }, dev ? "serve" : "build")
    expect(config.plugins).toContain(active)
    const source = await readFile(app, "utf8")
    expect(source).toContain('import("fixture-reports/operations")')
    expect(source).toContain('{ operations: vitehubConsoleOperations0, plugin: "reports" }')
    expect(source).toContain('sections: [{"plugin":"reports","section":')
    expect(source).toContain('"operation":"reports.list"')
    if (dev) {
      await application.runBuilderWatchHook()
      await expect(readFile(app, "utf8")).resolves.toContain('import("fixture-reports/operations")')
    }
    expect(consoleSections).not.toHaveBeenCalled()
    expect(operations).not.toHaveBeenCalled()
  })

  it.each([true, false])("builds the Connections Console section (dev: %s)", async (dev) => {
    const application = createNuxt(dev)
    onTestFinished(() => application.runCloseHook())
    const configure = () => viteHubNuxtModule({
      host: "node",
      connections: true,
      database: true,
      console: dev ? { auth: false } : productionConsole,
    }, application.nuxt)
    await configure()
    await expect(generatedConsoleSections(dev)).resolves.toContain("connections")
  })

  it("gives Nuxt Connections the implicit default Database when the app has no Database Definition", async () => {
    await keepOnlyPlugins("@vite-hub/connections/vite")
    const application = createNuxt(true)
    const definition = `${tmp}/vitehub-nuxt/custom-server/databases/default.ts`
    await rm(definition, { force: true })
    await rm(`${tmp}/vitehub-nuxt/.vitehub/connections/database.ts`, { force: true })
    onTestFinished(async () => {
      await rm(definition, { force: true })
      await application.runCloseHook()
    })
    await viteHubNuxtModule({ host: "node", connections: true, console: { auth: false } }, application.nuxt)
    const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
    const { discoverDatabaseDefinitions, isImplicitDefaultDatabase } = await import("@vite-hub/database/config")
    const serverDirs = [`${tmp}/vitehub-nuxt/custom-server`]
    const contributions = await collectDatabaseContributions(application.nuxt.options.vite.plugins, {
      projectRoot: `${tmp}/vitehub-nuxt`,
      root: `${tmp}/vitehub-nuxt/app`,
      rootDir: `${tmp}/vitehub-nuxt`,
      serverDirs,
    })
    expect(contributions.definitions).toEqual([])
    expect(contributions.uses).toEqual([expect.objectContaining({ database: "default", name: "connections", plugin: "@vite-hub/connections/vite" })])
    const discover = () => discoverDatabaseDefinitions(`${tmp}/vitehub-nuxt`, { contributions, implicitDefault: true, serverDirs })
    expect(discover().map(isImplicitDefaultDatabase)).toEqual([true])
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/connections/database.ts`, "utf8")).rejects.toThrow()

    await writeSource(definition, "export default defineDatabase({ schema: {} })\n")
    expect(discover()).toEqual([expect.objectContaining({ handler: definition, name: "default" })])
  })

  it.each([
    ["/", false],
    ["/portal/", false],
    ["/", true],
    ["/portal/", true],
    ["/portal/", undefined],
  ] as const)("publishes the Nuxt dev server with base %s (Console: %s), and removes the file on close", async (baseURL, consoleEnabled) => {
    const file = `${tmp}/vitehub-nuxt/.vitehub/dev-server.json`
    await rm(file, { force: true })
    const application = createNuxt(true)
    Object.assign(application.nuxt.options, { app: { baseURL } })
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    onTestFinished(() => { info.mockRestore() })
    await viteHubNuxtModule({ host: "node", console: consoleEnabled ? { auth: false } : consoleEnabled }, application.nuxt)
    expect(application.listenHooks).toHaveLength(consoleEnabled === false ? 1 : 2)
    await expect(readFile(file, "utf8")).rejects.toThrow()
    const server = new EventEmitter()
    const upgrade = vi.fn()
    server.on("upgrade", upgrade)
    for (const listen of application.listenHooks) listen(server, { url: "http://localhost:3000/" })
    expect(server.listeners("upgrade")).toEqual(consoleEnabled === false ? [upgrade] : [viteHubDevPeerUpgradeListener, upgrade])
    const links = info.mock.calls.filter(([line]) => String(line).includes("_vitehub/console/"))
    expect(links).toEqual(consoleEnabled === false ? [] : [[expect.stringContaining(`http://localhost:3000${baseURL}_vitehub/console/`)]])
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ root: `${tmp}/vitehub-nuxt`, url: `http://localhost:3000${baseURL}` })
    await application.runCloseHook()
    await expect(readFile(file, "utf8")).rejects.toThrow()
  })

  it.each([
    ["::1", false],
    ["::", true],
  ] as const)("warns about unsigned Console access only beyond loopback (address %s)", async (address, shouldWarn) => {
    const application = createNuxt(true)
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    onTestFinished(async () => {
      info.mockRestore()
      warn.mockRestore()
      await application.runCloseHook()
    })
    await viteHubNuxtModule({ host: "node", console: { auth: false } }, application.nuxt)
    const server = Object.assign(new EventEmitter(), { address: () => ({ address, port: 3000 }) })
    for (const listen of application.listenHooks) listen(server, { url: "http://localhost:3000/" })
    const notice = expect.stringContaining("without a signature")
    expect(info).not.toHaveBeenCalledWith(notice)
    if (shouldWarn) expect(warn).toHaveBeenCalledWith(notice)
    else expect(warn).not.toHaveBeenCalledWith(notice)
  })

  it("does not publish a dev server for a build or for CLI discovery", async () => {
    const build = await setUpNuxt({ host: "node" }, false)
    expect(build.listenHooks).toHaveLength(0)
    const discovery = createNuxt(true)
    discovery.nuxt.options.vitehubCliDiscovery = true
    await viteHubNuxtModule({ host: "node" }, discovery.nuxt)
    expect(discovery.listenHooks).toHaveLength(0)
  })

  it("leaves the dev server's Console plugin alone during CLI discovery", async () => {
    const plugin = `${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`
    await rm(plugin, { force: true })
    const discovery = createNuxt(true)
    discovery.nuxt.options.vitehubCliDiscovery = true
    await viteHubNuxtModule({ host: "node", agent: true, console: productionConsole }, discovery.nuxt)
    await discovery.runNitroConfigHook({})

    await expect(readFile(plugin, "utf8")).rejects.toThrow()
    await discovery.runCloseHook()
  })

  it("tells replayed Vite plugins about CLI discovery, so the Console RPC plugin leaves the dev server's plugin alone", async () => {
    const plugin = `${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`
    await rm(plugin, { force: true })
    mocks.vitehub.mockReturnValue([consoleVitePlugin({})])
    const discovery = createNuxt(true)
    discovery.nuxt.options.vitehubCliDiscovery = true
    await viteHubNuxtModule({ host: "node" }, discovery.nuxt)
    await discovery.runNitroConfigHook({})

    await expect(readFile(plugin, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    await discovery.runCloseHook()
  })

  it("gives a Nuxt app without Comments the Hosted Comments entry and loader of the Console", async () => {
    const application = await setUpNuxt({ console: {}, host: "node" })
    const config = await application.resolveNitroConfig<{ handlers?: Array<{ handler: string, route?: string }>, plugins?: string[] }>()

    expect(config.handlers).toContainEqual(expect.objectContaining({ route: "/_vitehub/**", handler: expect.stringMatching(/server\/entry-hosted-comments\.js$/) }))
    expect(config.plugins?.filter(plugin => plugin.endsWith("/runtime/hosted-comments-loader.js"))).toHaveLength(1)
    await application.runCloseHook()
  })

  it("installs the local Console app in Nuxt development without a console option", async () => {
    mocks.vitehub.mockReturnValue([consoleVitePlugin({})])
    const application = await setUpNuxt({ host: "node" }, true)
    const config = await application.resolveNitroConfig<{ alias?: Record<string, string>, plugins?: string[] }>()

    expect(nitroOptions(application.nuxt)).toMatchObject({ alias: { "#vitehub/console/app": `${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs` } })
    expect(config.plugins?.filter(plugin => plugin.endsWith("/runtime/operation-loader.js"))).toHaveLength(1)
    await application.runCloseHook()
  })

  it.each([undefined, false] as const)("passes the original console value to vitehub() (console: %o)", async (value) => {
    const application = await setUpNuxt({ console: value, env: false, host: "node" }, true)

    const options: unknown = mocks.vitehub.mock.lastCall?.[0]
    expect(options).toHaveProperty("console", value)
    await application.runCloseHook()
  })

  it.each([false, true])("carries the Node data directory into the Nuxt Agent journal with the Console on: %s", async (consoleOn) => {
    await rm(agentJournalPlugin, { force: true })
    const application = await setUpNuxt({
      host: "node",
      dataDir: `${tmp}/vitehub-nuxt/persistent data`,
      agent: true,
      ...(consoleOn ? { console: productionConsole } : {}),
    }, false)

    await expect(generatedAgentJournal(application)).resolves.toContain(
      `"databaseUrl":${JSON.stringify(pathToFileURL(`${tmp}/vitehub-nuxt/persistent data/agent-invocations.sqlite`).href)}`,
    )
    if (consoleOn) expect(consoleAgentOptions(await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`, "utf8")).has("databaseUrl")).toBe(false)
    await application.runCloseHook()
  })

  it.each([false, true])("stores the Cloudflare Agent journal in a discovered D1 Database binding with the Console on: %s", async (consoleOn) => {
    await rm(agentJournalPlugin, { force: true })
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, 'export default defineDatabase({ cloudflare: { binding: "APP_DB", databaseName: "app" }, schema: {} })\n')
    const application = await setUpNuxt({
      host: "cloudflare",
      agent: true,
      ...(consoleOn ? { console: productionConsole } : {}),
      database: true,
    }, false)

    await expect(generatedAgentJournal(application)).resolves.toContain(`d1: { binding: "APP_DB", env: async () => (await import("cloudflare:workers")).env }`)
    await application.runCloseHook()
  })

  it("builds a Cloudflare Definition without a D1 name on the D1 database that provision names after the app", async () => {
    await rm(agentJournalPlugin, { force: true })
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, "export default defineDatabase({ schema: {} })\n")
    await writeSource(`${tmp}/vitehub-nuxt/.vitehub/provision.json`, JSON.stringify({ cloudflare: { d1: { default: "d1-id" } } }))
    onTestFinished(() => rm(`${tmp}/vitehub-nuxt/.vitehub/provision.json`, { force: true }))
    const linkFile = `${tmp}/vitehub-nuxt/.vitehub/link.json`
    await writeFile(linkFile, JSON.stringify({ schemaVersion: 2, targets: { cloudflare: { project: { name: "shop-live" } } } }))
    onTestFinished(() => rm(linkFile, { force: true }))
    const application = await setUpNuxt({ host: "cloudflare", name: "shop-renamed", agent: true, console: productionConsole, database: { migrateOnDeploy: true } }, false)

    expect(await generatedAgentJournal(application, true)).toContain('d1: { binding: "DB",')
    const wrangler = (nitroOptions(application.nuxt).cloudflare as { wrangler: { d1_databases: Array<{ binding: string, database_id?: string, database_name?: string }> } }).wrangler
    expect(wrangler.d1_databases).toContainEqual(expect.objectContaining({ binding: "DB", database_id: "d1-id", database_name: "shop-live-db" }))
    await application.runCloseHook()
  })

  it.each([
    ["default", [{ file: "default.ts", body: 'cloudflare: { binding: "DB", databaseName: "own-db", databaseId: "own-id" }' }], [{ binding: "DB", database_id: "own-id", database_name: "own-db" }]],
    ["owned and inherited", [
      { file: "default.ts", body: 'cloudflare: { binding: "DB", databaseName: "own-db", databaseId: "own-id" }' },
      { file: "audit.ts", body: 'name: "audit"' },
    ], [{ binding: "DB", database_id: "own-id", database_name: "own-db" }, { binding: "DB_AUDIT", database_name: "vitehub-nuxt-db" }]],
    ["named only", [
      { file: "users.ts", body: 'name: "users", cloudflare: { binding: "DB_USERS", databaseName: "users-db", databaseId: "users-id" }' },
      { file: "content.ts", body: 'name: "content", cloudflare: { binding: "DB_CONTENT", databaseName: "content-db", databaseId: "content-id" }' },
    ], [{ binding: "DB_USERS", database_id: "users-id", database_name: "users-db" }, { binding: "DB_CONTENT", database_id: "content-id", database_name: "content-db" }]],
  ])("keeps the D1 databases that Cloudflare Definitions name: %s", async (_case, definitions, expected) => {
    await rm(agentJournalPlugin, { force: true })
    for (const { file, body } of definitions) await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/${file}`, `export default defineDatabase({ schema: {}, ${body} })\n`)
    const application = createNuxt(false)
    Object.assign(application.nuxt.options, { content: { database: { type: "sqlite", filename: "content.sqlite" } } })
    await viteHubNuxtModule({ host: "cloudflare", agent: true, console: productionConsole, database: true }, application.nuxt)
    await application.runNitroConfigHook(nitroOptions(application.nuxt))

    const wrangler = (nitroOptions(application.nuxt).cloudflare as { wrangler: { d1_databases: Array<{ binding: string, database_id?: string, database_name?: string }> } }).wrangler
    expect(wrangler.d1_databases).toEqual(expect.arrayContaining(expected.map(binding => expect.objectContaining(binding))))
    expect(wrangler.d1_databases).toHaveLength(expected.length)
    expect(application.nuxt.options).toHaveProperty("content.database", { type: "sqlite", filename: "content.sqlite" })
    await application.runCloseHook()
  })

  it.each([
    { binding: undefined, provisioned: false },
    { binding: "APP_DB", provisioned: false },
    { binding: undefined, provisioned: true },
    { binding: "APP_DB", provisioned: true },
  ])("stores the Cloudflare Agent journal in the D1 binding of the implicit default Database: %j", async ({ binding, provisioned }) => {
    await rm(agentJournalPlugin, { force: true })
    await rm(`${tmp}/vitehub-nuxt/custom-server/databases`, { force: true, recursive: true })
    const srcDir = `${tmp}/vitehub-nuxt/app`
    await rm(`${srcDir}/.vitehub/provision.json`, { force: true })
    if (provisioned) {
      await writeSource(`${srcDir}/.vitehub/provision.json`, JSON.stringify({ cloudflare: { d1Nuxt: { "app-db": "app-id" } } }))
    }
    const application = createNuxt(false)
    Object.assign(application.nuxt.options.vite, { root: srcDir })
    await viteHubNuxtModule({
      host: "cloudflare",
      agent: true,
      console: productionConsole,
      database: { driver: "cloudflare", databaseName: "app-db", ...(provisioned ? {} : { databaseId: "app-id" }), ...(binding ? { binding } : {}) },
    }, application.nuxt)

    const generated = await generatedAgentJournal(application)
    const replayed = await generatedAgentJournal(application, true)
    expect(nitroOptions(application.nuxt)).toMatchObject({
      cloudflare: { wrangler: { d1_databases: [{ binding: binding ?? "DB", database_id: "app-id", database_name: "app-db" }] } },
    })
    expect(generated).toContain(`d1: { binding: "${binding ?? "DB"}",`)
    expect(replayed).toContain(`d1: { binding: "${binding ?? "DB"}",`)
    expect(generated).toContain("defaultFileInCwd: true")
    expect(replayed).toContain("defaultFileInCwd: true")
    await rm(`${srcDir}/.vitehub/provision.json`, { force: true })
    await application.runCloseHook()
  })

  it.each(["definition", "contribution", "sqlite"] as const)("selects the Node Agent journal after Database replay: %s", async (source) => {
    mocks.vitehub.mockReturnValue([agentInvocationsVitePlugin({ database: true, host: "node" })])
    await rm(agentJournalPlugin, { force: true })
    await writeNuxtAgentDefinition()
    await mkdir(`${tmp}/vitehub-nuxt/custom-server/databases`, { recursive: true })
    const definition = `${tmp}/vitehub-nuxt/custom-server/databases/default.ts`
    const contribution = { name: "feature/vite", vitehub: { databases: [{ name: "feature", dialect: "postgresql", reason: "Test." }] } }
    if (source === "contribution") await rm(definition, { force: true })
    else await writeFile(definition, `export default defineDatabase({ ${source === "definition" ? 'dialect: "postgresql", driver: "node-postgres", ' : ""}schema: {} })\n`)
    const application = createNuxt(false, source === "contribution" ? [contribution] : [])
    Object.assign(application.nuxt.options, { _prepare: true })
    await viteHubNuxtModule({ host: "node", agent: true, database: true }, application.nuxt)

    const generated = await generatedAgentJournal(application, true)
    if (source !== "sqlite") expect(generated).toContain('database: "default"')
    else expect(generated).not.toContain('database: "default"')
    await application.runCloseHook()
  })

  it("includes Agent journal tables when Nuxt uses a separate Database root", async () => {
    mocks.vitehub.mockReturnValue([agentInvocationsVitePlugin({ database: true, host: "node" })])
    await writeNuxtAgentDefinition()
    const storage = `${tmp}/vitehub-nuxt/journal-storage`
    onTestFinished(() => rm(storage, { force: true, recursive: true }))
    await writeSource(`${storage}/server/databases/default.ts`, 'export default defineDatabase({ dialect: "postgresql", driver: "node-postgres", schema: {} })\n')
    const application = createNuxt(false)
    onTestFinished(() => application.runCloseHook())
    Object.assign(application.nuxt.options, { _prepare: true })
    await viteHubNuxtModule({ host: "node", agent: true, database: { projectRoot: "journal-storage" } }, application.nuxt)

    expect(await generatedAgentJournal(application, true)).toContain('database: "default"')
    const schema = await readFile(`${storage}/.vitehub/database/schema/default.ts`, "utf8")
    expect(schema).toContain("agentDefaultJournalPostgresSchema")
    expect(schema).toContain("agentInvocationsPostgresSchema")
  })

  it.each(["", 'cloudflare: { binding: "APP_DB", databaseName: "app" },'])("uses the effective Nuxt D1 Database binding with Definition config %s", async (config) => {
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, `export default defineDatabase({ ${config} schema: {} })\n`)
    const application = await setUpNuxt({
      host: "cloudflare",
      agent: true,
      console: productionConsole,
      database: { driver: "cloudflare" },
    }, false)
    const generated = await generatedAgentJournal(application)
    expect(generated).toContain(`d1: { binding: "${config ? "APP_DB" : "DB"}",`)
    await application.runCloseHook()
  })

  it.each([
    ["no Definition", false, "my-app-db"],
    ["a Definition without a D1 name", true, "my-app-db"],
  ] as const)("names the default Cloudflare D1 `<deployment>-db` with %s", async (_label, definition, databaseName) => {
    if (definition) {
      await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, "export default defineDatabase({ schema: {} })\n")
    }
    const application = await setUpNuxt({ host: "cloudflare", name: "My App", database: true }, false)

    const database = getResolvedFeatureOptions<{ databaseName?: string, defaultD1?: { name: string } }>(application.nuxt.options.vite, "database")
    expect(definition ? database?.defaultD1?.name : database?.databaseName).toBe(databaseName)
    await application.runCloseHook()
  })

  it.each([
    [undefined, "shop-live-db"],
    ["shop-original", "shop-original-db"],
  ])("keeps the linked default D1 after a Nuxt app rename (resource scope: %s)", async (resourceScope, databaseName) => {
    const root = `${tmp}/vitehub-nuxt`
    const link = resolve(root, ".vitehub/link.json")
    onTestFinished(() => rm(link, { force: true }))
    await writeSource(link, JSON.stringify({ schemaVersion: 1, host: "cloudflare", project: { name: "shop-live" }, resourceScope }))
    const application = await setUpNuxt({ host: "cloudflare", name: "shop-renamed", database: true }, false)

    expect(getResolvedFeatureOptions<{ databaseName?: string }>(application.nuxt.options.vite, "database")?.databaseName).toBe(databaseName)
    await application.runCloseHook()
  })

  it("keeps the deployment name when `databaseName` is set to undefined", async () => {
    const application = await setUpNuxt({ host: "cloudflare", name: "My App", database: { databaseName: undefined } }, false)

    expect(getResolvedFeatureOptions<{ databaseName?: string }>(application.nuxt.options.vite, "database")?.databaseName).toBe("my-app-db")
    await application.runCloseHook()
  })

  it.each([undefined, "existing-id"])("keeps a named Nitro Wrangler D1 binding with ID %s instead of naming a new D1", async (databaseId) => {
    const application = createNuxt(false)
    application.nuxt.options.nitro = { cloudflare: { wrangler: { d1_databases: [{ binding: "DB", database_id: databaseId, database_name: "existing-db" }] } } }
    await viteHubNuxtModule({ host: "cloudflare", name: "My App", database: true }, application.nuxt)

    expect(getResolvedFeatureOptions<{ databaseName?: string }>(application.nuxt.options.vite, "database")?.databaseName).toBeUndefined()
    await application.runCloseHook()
  })

  it("does not name a D1 when a Nuxt layer Definition names its D1", async () => {
    const layer = await mkdtemp(resolve(tmp, "d1-layer-"))
    await writeSource(resolve(layer, "server/databases/default.ts"), 'export default defineDatabase({ schema: {}, cloudflare: { databaseName: "layer-db", databaseId: "layer-id" } })\n')
    const application = createNuxt(false)
    Object.assign(application.nuxt.options, { _layers: [{ config: { rootDir: layer }, cwd: layer }] })
    await viteHubNuxtModule({ host: "cloudflare", name: "My App", database: true }, application.nuxt)

    expect(getResolvedFeatureOptions<{ databaseName?: string }>(application.nuxt.options.vite, "database")?.databaseName).toBeUndefined()
    await application.runCloseHook()
  })

  it("reports an orphan Auth extension in a Nuxt layer", async () => {
    const layer = await tempDirectory(resolve(tmp, "auth-extension-layer-"))
    const serverDir = resolve(layer, "backend")
    await writeSource(resolve(serverDir, "auth.extend.ts"), "export default extendAuth({})\n")
    const { nuxt } = createNuxt(false)
    Object.assign(nuxt.options, { _layers: [{ config: { rootDir: layer, serverDir }, cwd: layer }] })
    await expect(viteHubNuxtModule({}, nuxt)).rejects.toMatchObject({ code: "AUTH_EXTENSION_WITHOUT_DEFINITION" })
  })

  it("names the default D1 from the package of the Vite root like the Worker", async () => {
    await writeSource(`${tmp}/vitehub-nuxt/frontend/package.json`, JSON.stringify({ name: "frontend-name" }))
    const application = createNuxt(false)
    application.nuxt.options.vite.root = "frontend"
    await viteHubNuxtModule({ host: "cloudflare", database: true }, application.nuxt)

    expect(getResolvedFeatureOptions<{ databaseName?: string }>(application.nuxt.options.vite, "database")?.databaseName).toBe("frontend-name-db")
    await application.runCloseHook()
  })

  it.each([
    ["", undefined],
    ['dialect: "postgresql",', undefined],
  ])("gives Nuxt Content only the default D1 Database of discovered Definitions: %s", async (dialect, contentDatabase) => {
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, `export default defineDatabase({ ${dialect} schema: {} })\n`)
    const application = await setUpNuxt({ host: "cloudflare", database: true }, false)

    expect((application.nuxt.options as { content?: { database?: unknown } }).content?.database).toEqual(contentDatabase)
    await application.runCloseHook()
  })

  it.each([false, true])("checks the Cloudflare Agent journal file URL only in a build (prepare: %s)", async (prepare) => {
    await rm(agentJournalPlugin, { force: true })
    const invocations = { databaseUrl: "file:./journal.sqlite" }
    mocks.vitehub.mockReturnValue([agentInvocationsVitePlugin({ database: false, default: invocations, host: "cloudflare" })])
    const application = createNuxt(false)
    Object.assign(application.nuxt.options, { _prepare: prepare })
    const result = viteHubNuxtModule({ agent: { invocations }, console: false, env: false, host: "cloudflare" }, application.nuxt)

    if (prepare) {
      await expect(result).resolves.toBeUndefined()
      const generated = await generatedAgentJournal(application)
      expect(generated).toContain('"databaseUrl":"file:./journal.sqlite"')
      await expect(generatedAgentJournal(application, true)).resolves.toBe(generated)
    }
    else {
      await expect(result).rejects.toThrow("agent.invocations.databaseUrl is a local file")
    }
    await application.runCloseHook()
  })

  it("rejects maxSize with a remote default journal before Nuxt code generation", async () => {
    const application = createNuxt(false)
    await expect(viteHubNuxtModule({
      host: "node",
      agent: { invocations: { databaseUrl: "libsql://journal.example.com", retention: { maxSize: "500 MB" } } },
    }, application.nuxt)).rejects.toThrow("agent.invocations.retention.maxSize needs a local SQLite file")
    await application.runCloseHook()
  })

  it("reads Database options only from the vite-hub/nuxt options, not from a top-level Nuxt `database` key", async () => {
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, 'export default defineDatabase({ schema: {} })\n')
    const application = createNuxt(false)
    Object.assign(application.nuxt.options, {
      database: { binding: "TOP_LEVEL_DB", driver: "cloudflare" },
    })
    await viteHubNuxtModule({
      host: "cloudflare",
      agent: true,
      console: productionConsole,
      database: true,
    }, application.nuxt)
    const generated = await generatedAgentJournal(application)
    expect(generated).not.toContain("TOP_LEVEL_DB")
    const databaseOptions = getResolvedFeatureOptions<{ binding?: string }>(application.nuxt.options.vite, "database")
    expect(databaseOptions).toMatchObject({ driver: "cloudflare", defaultD1: { name: "vitehub-nuxt-db" } })
    expect(databaseOptions?.binding).not.toBe("TOP_LEVEL_DB")
    await application.runCloseHook()
  })

  it("keeps the effective Nuxt D1 binding when the Vite build runs the Agent journal plugin again", async () => {
    await keepOnlyPlugins("vite-hub/agent-invocations")
    await rm(agentJournalPlugin, { force: true })
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, 'export default defineDatabase({ cloudflare: { binding: "APP_DB", databaseName: "app" }, schema: {} })\n')
    const application = await setUpNuxt({ host: "cloudflare", agent: true, database: true }, false)
    expect(await generatedAgentJournal(application)).toContain('d1: { binding: "APP_DB",')

    const plugin = (application.nuxt.options.vite.plugins as unknown[]).find(
      (candidate): candidate is Plugin => isTestRecord(candidate) && candidate.name === "vite-hub/agent-invocations",
    )
    const hook = plugin?.config
    if (!hook) throw new TypeError("Expected the Agent Invocations config hook.")
    await Reflect.apply("handler" in hook ? hook.handler : hook, {}, [application.nuxt.options.vite, { command: "build", mode: "production" }])
    expect(await readFile(agentJournalPlugin, "utf8")).toContain('d1: { binding: "APP_DB",')
    await application.runCloseHook()
  })

  it.each([false, { binding: "REPLAY_DB", databaseId: "replay-id", databaseName: "replayed", driver: "cloudflare" as const }])("uses replayed Database configuration for the Cloudflare journal in a Nitro-only build: %j", async (database) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    onTestFinished(() => { warn.mockRestore() })
    await writeNuxtAgentDefinition()
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, 'export default defineDatabase({ schema: {} })\n')
    const application = createNuxt(false, [{
      name: "vite-hub/database-replay",
      config: () => resolvedFeatures({ database }),
    }])
    Object.assign(application.nuxt.options, { experimental: { buildCache: true, nitroViteEnvironment: false } })
    await viteHubNuxtModule({
      host: "cloudflare", agent: true, console: productionConsole,
      database: { binding: "INITIAL_DB", databaseId: "initial-id", databaseName: "initial", driver: "cloudflare" },
    }, application.nuxt)
    const generated = await generatedAgentJournal(application, true)
    expect(generated).not.toContain('d1: { binding: "INITIAL_DB",')
    if (database) expect(generated).toContain('d1: { binding: "REPLAY_DB",')
    else expect(generated).not.toContain("d1: { binding:")
    for (const hook of application.nitroBuildBeforeHooks) await hook()
    const journalWarnings = warn.mock.calls.filter(([message]) => String(message).includes("AGENT_JOURNAL_IN_WORKER_MEMORY"))
    expect(journalWarnings).toHaveLength(database ? 0 : 1)
    await application.runCloseHook()
  })

  it.each([undefined, "replayed"])("uses the replayed Database discovery root for the Cloudflare journal: %s", async (projectRoot) => {
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/initial/server/databases/default.ts`, 'export default defineDatabase({ cloudflare: { binding: "INITIAL_DB", databaseId: "initial-id", databaseName: "initial" }, schema: {} })\n')
    const definitionRoot = projectRoot ? `${tmp}/vitehub-nuxt/replayed/server` : `${tmp}/vitehub-nuxt/custom-server`
    await writeSource(resolve(definitionRoot, "databases/default.ts"), 'export default defineDatabase({ cloudflare: { binding: "REPLAY_DB", databaseId: "replayed-id", databaseName: "replayed" }, schema: {} })\n')
    const application = await setUpNuxt({
      host: "cloudflare", agent: true, console: productionConsole,
      database: { databaseId: "initial-id", databaseName: "initial", projectRoot: "custom-server/initial" },
    }, false, [{
      name: "vite-hub/database-replay",
      config(config: UserConfig) {
        setResolvedFeatureOptions(config, "database", { projectRoot })
      },
    }])
    const generated = await generatedAgentJournal(application, true)
    expect(generated).toContain('d1: { binding: "REPLAY_DB",')
    expect(generated).not.toContain('d1: { binding: "INITIAL_DB",')
    await application.runCloseHook()
  })

  it("discovers the Nuxt Console D1 journal from the Database project root", async () => {
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/databases/default.ts`, 'export default defineDatabase({ cloudflare: { binding: "APP_DB", databaseName: "app" }, schema: {} })\n')
    await writeSource(`${tmp}/vitehub-nuxt/custom-server/data/server/databases/default.ts`, 'export default defineDatabase({ cloudflare: { binding: "DATA_DB", databaseName: "data" }, schema: {} })\n')
    const application = await setUpNuxt({
      host: "cloudflare",
      agent: true,
      console: productionConsole,
      database: { projectRoot: "custom-server/data" },
    }, false)
    const generated = await generatedAgentJournal(application)
    expect(generated).toContain('d1: { binding: "DATA_DB",')
    expect(generated).not.toContain('d1: { binding: "APP_DB",')
    await application.runCloseHook()
  })

  it.each([undefined, "data"])("discovers the Nuxt Console D1 journal above an app root with Database projectRoot %s", async (databaseProjectRoot) => {
    const directory = await tempDirectory("/tmp/vitehub-nuxt-journal-root-")
    const appRoot = resolve(directory, "app")
    const databaseRoot = databaseProjectRoot ? resolve(appRoot, databaseProjectRoot) : directory
    await mkdir(appRoot, { recursive: true })
    await writeFile(resolve(directory, "package.json"), '{"name":"journal-root"}\n')
    await writeSource(resolve(databaseRoot, "src/database.ts"), 'export default defineDatabase({ cloudflare: { binding: "PROJECT_DB", databaseName: "project" }, schema: {} })\n')
    const application = createNuxt(false)
    application.nuxt.options.rootDir = appRoot
    application.nuxt.options.serverDir = resolve(appRoot, "server")
    await viteHubNuxtModule({
      host: "cloudflare",
      agent: true,
      console: productionConsole,
      database: databaseProjectRoot ? { projectRoot: databaseProjectRoot } : true,
    }, application.nuxt)
    const generated = await readFile(resolve(directory, ".vitehub/nuxt-build/nitro/agent/invocations.mjs"), "utf8")
    expect(generated).toContain('d1: { binding: "PROJECT_DB",')
    await application.runCloseHook()
  })

  it("keeps the Nuxt Agent journal in memory with a libSQL Database on Cloudflare", async () => {
    const application = await setUpNuxt({
      host: "cloudflare",
      agent: true,
      console: productionConsole,
      database: { connection: { url: "libsql://journal.example.com" } },
    }, false)

    const generated = await generatedAgentJournal(application)
    expect(generated).toContain("defaultFileInCwd: true } }")
    expect(generated).not.toContain("cloudflare:workers")
    await application.runCloseHook()
  })

  it("preserves Console shorthand invocation with a Node data directory", async () => {
    const application = await setUpNuxt({
      host: "node",
      dataDir: `${tmp}/vitehub-nuxt/persistent data`,
      agent: true,
      console: { auth: false },
    }, true)
    const generated = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")
    expect(generated).toContain("invoke: true")
    expect(consoleAgentOptions(generated).has("databaseUrl")).toBe(false)
    await application.runCloseHook()
  })

  it("installs only KV navigation and metadata for a KV-only Console", async () => {
    const development = await setUpNuxt({
      comments: false, console: productionConsole,
      kv: {
        stores: {
          cache: { base: ".vitehub/data/cache", driver: "fs-lite" },
          default: { driver: "fs-lite" },
        },
      },
      host: "node",
    }, true)
    expect(development.nuxt.options.nitro).toMatchObject({
      handlers: consoleRoutes,
    })
    expect(development.nuxt.options.vite.plugins).not.toContainEqual(expect.objectContaining({ name: "vite-hub/console-invocation-root" }))
    const generated = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")
    expect(generated).toContain(`from ${JSON.stringify(generatedModules.consoleSetup)}`)
    expect(generated).not.toContain(`from "vite-hub/console/server"`)
    expect(generated).toContain(`installConsoleSections("${tmp}/vitehub-nuxt", ["setup","env","kv"])`)
    expect(generated).not.toContain("installConsoleInvocations")
  })

  it("keeps the production Console plugin when a development server writes after the build", async () => {
    await setUpNuxt({ console: productionConsole, host: "node" }, false)
    await setUpNuxt({ console: { auth: false }, host: "node" }, true)

    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`, "utf8")).resolves.toContain(`installConsoleDevelopment("${tmp}/vitehub-nuxt", false)`)
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.toContain(`installConsoleDevelopment("${tmp}/vitehub-nuxt", true, "/__vitehub/setup")`)
  })

  it.each([["/", ""], ["/portal/", "/portal"]])("mounts every Console route once below Nuxt app.baseURL %s", async (baseURL, mount) => {
    const production = createNuxt(false)
    Object.assign(production.nuxt.options, { app: { baseURL } })
    await viteHubNuxtModule({ console: productionConsole, host: "vercel" }, production.nuxt)

    const { handlers, publicAssets = [] } = nitroOptions(production.nuxt) as { handlers: Array<{ route: string }>, publicAssets?: Array<{ baseURL?: string }> }
    const paths = [...handlers.map(handler => handler.route), ...publicAssets.map(asset => asset.baseURL)]
    expect(paths.filter(path => path?.includes("//"))).toEqual([])
    if (mount) expect(paths.filter(path => path?.startsWith(mount))).toEqual([])
    expect(handlers).toContainEqual(expect.objectContaining({ route: "/_vitehub/**" }))
    expect(publicAssets).not.toContainEqual(expect.objectContaining({ baseURL: "/_vitehub/.well-known/skills" }))
  })

  it.each([false, true])("keeps one Console route below the Nuxt base after config replay (dev: %s)", async (dev) => {
    const application = createNuxt(dev)
    Object.assign(application.nuxt.options, { app: { baseURL: "/portal/" } })
    await viteHubNuxtModule({ console: true, host: "node" }, application.nuxt)

    const config = nitroOptions(application.nuxt)
    const assertRoutes = () => {
      expect(nitroHandlerRoutes(config).filter(route => route === "/_vitehub/**")).toHaveLength(1)
      expect(nitroHandlerRoutes(config).filter(route => route?.startsWith("/portal"))).toEqual([])
    }
    onTestFinished(() => application.runCloseHook())
    assertRoutes()
    await application.runNitroConfigHook(config)
    assertRoutes()
    await application.runNitroConfigHook(config)
    assertRoutes()
  })

  it("keeps resolved Nuxt features when applying the effective KV configuration", async () => {
    await keepOnlyPlugins("vite-hub/agent-invocations")
    const application = await setUpNuxt({ agent: { invocations: false }, host: "node" }, false)
    expect(application.nuxt.options.vite.plugins).not.toContainEqual(expect.objectContaining({ name: "vite-hub/agent-invocations" }))
  })

  it.each([false, true])("uses the KV configuration for Nitro cache and the `kv` mount (dev: %s)", async (dev) => {
    await keepOnlyPlugins("vite-hub/deployment-host", "vite-hub/dependencies", "@vite-hub/kv/vite")

    const enabled = serverAutoImports(createNuxt(dev))
    await viteHubNuxtModule({ cache: { driver: "kv" }, kv: { driver: "fs-lite" }, host: "node" }, enabled.nuxt)
    expect(enabled.nuxt.options.vite.plugins).toContainEqual(expect.objectContaining({ name: "@vite-hub/kv/vite" }))
    const config = { ...nitroOptions(enabled.nuxt), imports: { imports: [] } }
    await enabled.runNitroConfigHook(config)
    expect(config.imports).toMatchObject({ imports: expect.arrayContaining([{ from: "vite-hub/kv", name: "kv", priority: -1 }]) })
    const mount = { base: "nitro-cache", driver: kvCacheDriver }
    expect(config).toMatchObject({ $development: { kv: { cache: mount } }, kv: { cache: mount, kv: { driver: kvCacheDriver } } })

    const disabled = await setUpNuxt({ cache: { driver: "kv" }, kv: false, host: "node" }, dev)
    await expect(disabled.runNitroConfigHook(nitroOptions(disabled.nuxt))).rejects.toThrow("`kv` is not enabled")
  })

  it("uses the KV configuration for the Nuxt Console", async () => {
    const named = createNuxt(true)
    const stores = {
      default: { driver: "fs-lite" as const },
      cache: { driver: "fs-lite" as const },
      sessions: { driver: "fs-lite" as const },
    }

    await viteHubNuxtModule({ console: { auth: false }, kv: { stores }, host: "node" }, named.nuxt)

    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.toMatch(
      kvConsoleSections,
    )

    mocks.vitehub.mockReturnValue([])

    const disabled = await setUpNuxt({ console: { auth: false }, kv: false, host: "node" }, true)
    const disabledNitroConfig = nitroOptions(disabled.nuxt)
    await disabled.runNitroConfigHook(disabledNitroConfig)

    await expect(generatedConsoleSections()).resolves.not.toContain("kv")
    expect(disabledNitroConfig.handlers).toContainEqual(expect.objectContaining({ route: "/_vitehub/**" }))

    const applicationKVHandler = { handler: "/tmp/application-kv-handler.ts", route: "/_vitehub/api/kv" }
    const conflicting = createNuxt(true)
    conflicting.nuxt.options.nitro = { handlers: [applicationKVHandler] }

    await viteHubNuxtModule({ console: { auth: false }, kv: { driver: "fs-lite" }, host: "node" }, conflicting.nuxt)
    expect(nitroOptions(conflicting.nuxt).handlers).toEqual(expect.arrayContaining([
      applicationKVHandler,
      expect.objectContaining({ route: "/_vitehub/**" }),
    ]))
  })

  it("keeps an application Blob route beside the Console RPC route", async () => {
    const development = createNuxt(true)
    development.nuxt.options.nitro = {
      handlers: [{ handler: "~/server/api/blob.ts", route: "/_vitehub/api/blob" }],
    }

    await viteHubNuxtModule({ blob: true, console: { auth: false }, host: "node" }, development.nuxt)
    expect(nitroOptions(development.nuxt).handlers).toEqual(expect.arrayContaining([
      expect.objectContaining({ route: "/_vitehub/api/blob" }),
      expect.objectContaining({ route: "/_vitehub/**" }),
    ]))
  })

  it("uses the effective Vite Blob stores for the Nuxt Console", async () => {
    const development = createNuxt(true)
    const blob = {
      stores: {
        archive: { base: ".vitehub/data/archive", driver: "fs" as const },
        default: { base: ".vitehub/data/default", driver: "fs" as const },
        media: { base: ".vitehub/data/media", driver: "fs" as const },
      },
    }

    await viteHubNuxtModule({ blob, console: { auth: false }, host: "node" }, development.nuxt)

    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.toContain(
      `installConsoleBlob("${tmp}/vitehub-nuxt", vitehubConsoleBlob, ["default","archive","media"])`,
    )
  })

  it("uses replay-resolved Database configuration for the Nuxt Console", async () => {
    const development = await setUpNuxt({ comments: false, console: productionConsole, database: true, host: "node" }, true, [{
      name: "vite-hub/database-replay",
      config: () => resolvedFeatures({ database: false }),
    }])
    const nitroConfig = nitroOptions(development.nuxt)
    await development.runNitroConfigHook(nitroConfig)
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.not.toContain(
      "installConsoleDefinitions",
    )
  })

  it("discovers the Nuxt Console Database catalog from the configured project root", async () => {
    const definition = `${tmp}/vitehub-nuxt/data/server/databases/default.ts`
    await writeSource(definition, "export default defineDatabase({ schema: { notes } })\n")
    const development = createNuxt(true)
    development.nuxt.options.serverDir = undefined

    onTestFinished(() => rm(`${tmp}/vitehub-nuxt/data`, { force: true, recursive: true }))
    await viteHubNuxtModule({ console: { auth: false }, database: { projectRoot: "data" }, host: "node" }, development.nuxt)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`"file":"data/server/databases/default.ts"`)
    expect(generated).toContain(`"name":"default"`)
  })

  it("resolves the Database project root before Nuxt runtime and Console setup", async () => {
    const definition = `${tmp}/vitehub-nuxt/app/packages/db/server/databases/default.ts`
    await writeSource(definition, "export default defineDatabase({ schema: { notes } })\n")
    const development = createNuxt(true)
    Object.assign(development.nuxt.options.vite, { root: "app" })
    development.nuxt.options.serverDir = undefined

    onTestFinished(() => rm(`${tmp}/vitehub-nuxt/app/packages/db`, { force: true, recursive: true }))
    await viteHubNuxtModule({ console: { auth: false }, database: { projectRoot: "app/packages/db" }, host: "node" }, development.nuxt)
    expect(getResolvedFeatureOptions(development.nuxt.options.vite, "database")).toMatchObject({
      projectRoot: `${tmp}/vitehub-nuxt/app/packages/db`,
    })
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`"file":"app/packages/db/server/databases/default.ts"`)
    expect(generated).toContain(`"name":"default"`)
  })

  it("uses the replay-resolved default Database root for the Nuxt Console", async () => {
    const definition = `${tmp}/vitehub-nuxt/server/databases/default.ts`
    await writeSource(definition, "export default defineDatabase({ schema: { notes } })\n")
    const development = createNuxt(true, [{
      name: "vite-hub/database-replay",
      config: () => resolvedFeatures({
        database: { projectRoot: `${tmp}/vitehub-nuxt` },
      }),
    }])
    development.nuxt.options.rootDir = `${tmp}/vitehub-nuxt/app`
    development.nuxt.options.serverDir = undefined

    onTestFinished(() => rm(resolve(definition, "../.."), { force: true, recursive: true }))
    await viteHubNuxtModule({ console: { auth: false }, database: true, host: "node" }, development.nuxt)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`"file":"server/databases/default.ts"`)
    expect(generated).toContain(`"name":"default"`)
  })

  it("prefers an explicit replayed Database root over the configured root", async () => {
    const runtimeDefinition = `${tmp}/vitehub-nuxt/server/databases/default.ts`
    const nuxtDefinition = `${tmp}/vitehub-nuxt/custom-server/databases/default.ts`
    await writeSource(runtimeDefinition, "export default defineDatabase({ schema: { runtime } })\n")
    await writeSource(nuxtDefinition, "export default defineDatabase({ schema: { nuxt } })\n")
    const development = createNuxt(true, [{
      name: "vite-hub/database-replay",
      config: () => resolvedFeatures({
        database: { projectRoot: "." },
      }),
    }])

    onTestFinished(async () => {
      await rm(resolve(runtimeDefinition, "../.."), { force: true, recursive: true })
      await rm(resolve(nuxtDefinition, "../.."), { force: true, recursive: true })
    })
    await viteHubNuxtModule({
      console: { auth: false },
      database: { projectRoot: `${tmp}/vitehub-nuxt/custom-server` },
      host: "node",
    }, development.nuxt)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`"file":"server/databases/default.ts"`)
    expect(generated).toContain(`"value":"runtime"`)
    expect(generated).not.toContain(`"file":"custom-server/databases/default.ts"`)
    expect(generated).not.toContain(`"value":"nuxt"`)
  })

  it("preserves a replay-cleared Database root for the Nuxt Console", async () => {
    const runtimeDefinition = `${tmp}/vitehub-nuxt/custom-server/databases/default.ts`
    const configuredDefinition = `${tmp}/vitehub-nuxt/configured-database/server/databases/default.ts`
    await writeSource(runtimeDefinition, "export default defineDatabase({ schema: { runtime } })\n")
    await writeSource(configuredDefinition, "export default defineDatabase({ schema: { configured } })\n")
    const development = createNuxt(true, [{
      name: "vite-hub/database-replay",
      config: () => resolvedFeatures({ database: {} }),
    }])

    onTestFinished(async () => {
      await rm(resolve(runtimeDefinition, "../.."), { force: true, recursive: true })
      await rm(resolve(configuredDefinition, "../.."), { force: true, recursive: true })
    })
    await viteHubNuxtModule({
      console: { auth: false },
      database: { projectRoot: `${tmp}/vitehub-nuxt/configured-database` },
      host: "node",
    }, development.nuxt)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`"file":"custom-server/databases/default.ts"`)
    expect(generated).toContain(`"value":"runtime"`)
    expect(generated).not.toContain(`"file":"configured-database/server/databases/default.ts"`)
    expect(generated).not.toContain(`"value":"configured"`)
  })

  it("preserves an in-place replayed Database root with a custom Nuxt server directory", async () => {
    const runtimeDefinition = `${tmp}/vitehub-nuxt/server/databases/default.ts`
    const nuxtDefinition = `${tmp}/vitehub-nuxt/custom-server/databases/default.ts`
    await writeSource(runtimeDefinition, "export default defineDatabase({ schema: { runtime } })\n")
    await writeSource(nuxtDefinition, "export default defineDatabase({ schema: { nuxt } })\n")
    const development = createNuxt(true, [{
      name: "vite-hub/database-replay",
      config(config: UserConfig) {
        const database = getResolvedFeatureOptions<{ projectRoot?: string }>(config, "database")
        if (database) database.projectRoot = "."
      },
    }])

    onTestFinished(async () => {
      await rm(resolve(runtimeDefinition, "../.."), { force: true, recursive: true })
      await rm(resolve(nuxtDefinition, "../.."), { force: true, recursive: true })
    })
    await viteHubNuxtModule({ console: { auth: false }, database: true, host: "node" }, development.nuxt)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`"file":"server/databases/default.ts"`)
    expect(generated).toContain(`"value":"runtime"`)
    expect(generated).not.toContain(`"file":"custom-server/databases/default.ts"`)
  })

  it("uses the replay-resolved Queue configuration for the Nuxt Console", async () => {
    const replayed = await setUpNuxt({ comments: false, console: productionConsole, host: "node", queue: true }, true, [{
      name: "vite-hub/queue-replay",
      config: () => resolvedFeatures({ queue: false }),
    }])
    const replayedNitroConfig = nitroOptions(replayed.nuxt)
    await replayed.runNitroConfigHook(replayedNitroConfig)
    await expect(generatedConsoleSections()).resolves.not.toContain("queues")
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.not.toContain(
      "installConsoleDefinitions",
    )
  })

  it("discovers Nuxt Console Agents and Workflows from their runtime definition roots", async () => {
    const rootWorkflow = `${tmp}/vitehub-nuxt/release.workflow.ts`
    const viteWorkflow = `${tmp}/vitehub-nuxt/app/preview.workflow.ts`
    const rootAgent = `${tmp}/vitehub-nuxt/unrelated.agent.ts`
    const viteAgent = `${tmp}/vitehub-nuxt/app/support.agent.ts`
    await writeFile(rootWorkflow, "export default defineWorkflow({ run: async () => undefined })\n")
    await writeSource(viteWorkflow, "export default defineWorkflow({ run: async () => undefined })\n")
    await writeFile(rootAgent, "export default defineAgent({})\n")
    await writeFile(viteAgent, "export default defineAgent({})\n")
    const development = createNuxt(true)
    Reflect.deleteProperty(development.nuxt.options, "serverDir")
    development.nuxt.options.vite.root = `${tmp}/vitehub-nuxt/app`

    onTestFinished(async () => {
      await rm(rootWorkflow, { force: true })
      await rm(viteWorkflow, { force: true })
      await rm(rootAgent, { force: true })
      await rm(viteAgent, { force: true })
    })
    await viteHubNuxtModule({ agent: true, console: { auth: false }, host: "node", workflow: true }, development.nuxt)
    let generated = await developmentConsoleApp(development)

    expect(generated).toContain('"file":"release.workflow.ts","name":"release"')
    expect(generated).not.toContain('"name":"preview"')
    expect(generated).toContain('fallbackName: "support"')
    expect(generated).not.toContain('fallbackName: "unrelated"')

    await development.runBuilderWatchHook(viteAgent)
    generated = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")
    expect(generated).toContain('"file":"release.workflow.ts","name":"release"')
    expect(generated).not.toContain('"name":"preview"')
    expect(generated).toContain('fallbackName: "support"')
    expect(generated).not.toContain('fallbackName: "unrelated"')
  })

  it("omits implicitly disabled Netlify Workflow from the Nuxt Console", async () => {
    const implicit = await setUpNuxt({ agent: { invocations: false }, console: { auth: false }, host: "netlify" }, true)
    const implicitNitroConfig = nitroOptions(implicit.nuxt)
    await implicit.runNitroConfigHook(implicitNitroConfig)

    await expect(generatedConsoleSections()).resolves.not.toContain("workflows")

    await setUpNuxt({
      agent: { invocations: false },
      console: { auth: false },
      host: "netlify",
      workflow: { driver: "vercel" },
    }, true)
    await expect(generatedConsoleSections()).resolves.toContain("workflows")
  })

  it("reconciles the Nuxt Console from the retained KV plugin", async () => {
    const retainedKV = {
      name: "@vite-hub/kv/vite",
      api: {
        getConfig: () => ({
          kv: {
            store: { base: ".vitehub/data/kv", driver: "fs-lite" as const },
            stores: {
              default: { base: ".vitehub/data/kv", driver: "fs-lite" as const },
              sessions: { base: ".vitehub/data/sessions", driver: "fs-lite" as const },
            },
          },
        }),
      },
    }
    const retained = await setUpNuxt({ console: { auth: false }, kv: true, host: "node" }, true, [retainedKV])
    await retained.runNitroConfigHook(nitroOptions(retained.nuxt))

    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).resolves.toMatch(
      kvConsoleSections,
    )
  })

  it("keeps entry-discovered Console sections through Nitro replay", async () => {
    const entry = `${tmp}/vitehub-nuxt/custom-server/comments.ts`
    await writeSource(entry, 'throw new Error("Console discovery must not execute the Comments module")\n')
    const application = createNuxt(false)
    onTestFinished(async () => {
      await application.runCloseHook()
      await rm(entry, { force: true })
    })
    await viteHubNuxtModule({ console: productionConsole, host: "node" }, application.nuxt)
    expect(getConsoleSections()).toContain("comments")
    await expect(generatedConsoleSections(false)).resolves.toContain("comments")
    const config = nitroOptions(application.nuxt)
    for (let replay = 0; replay < 2; replay++) {
      await application.runNitroConfigHook(config)
      expect(getConsoleSections()).toContain("comments")
      await expect(generatedConsoleSections(false)).resolves.toContain("comments")
      expect(nitroHandlerRoutes(config)).toContain("/_vitehub/**")
    }
  })

  it("does not open Console storage during CLI discovery", async () => {
    const root = `${tmp}/vitehub-nuxt-cli-discovery`
    await rm(root, { force: true, recursive: true })
    const generatedPlugin = resolve(root, ".vitehub/nitro/console/app.mjs")
    const activePlugin = "// active plugin\n"
    await writeSource(generatedPlugin, activePlugin)
    const discovery = createNuxt(false)
    discovery.nuxt.options.rootDir = root
    discovery.nuxt.options.buildDir = resolve(root, ".nuxt")
    discovery.nuxt.options.vitehubCliDiscovery = true

    onTestFinished(() => rm(root, { force: true, recursive: true }))
    await viteHubNuxtModule({ console: { auth: false }, host: "node" }, discovery.nuxt)
    await expect(readFile(resolve(root, ".vitehub/data/console.sqlite")))
      .rejects.toMatchObject({ code: "ENOENT" })
    await expect(readFile(generatedPlugin, "utf8")).resolves.toBe(activePlugin)
  })

  it("installs only discovered Workspace metadata for a Workspace-only Console", async () => {
    const definition = `${tmp}/vitehub-nuxt/custom-server/workspaces/docs/config.ts`
    await mkdir(resolve(definition, "..", "workspace"), { recursive: true })
    await writeFile(
      definition,
      `export default defineWorkspace({ store: { driver: "memory" } })\nthrow new Error("The Console must not initialize Workspace Definitions during discovery.")\n`,
    )
    onTestFinished(() => rm(resolve(definition, ".."), { force: true, recursive: true }))
    const development = await setUpNuxt({ comments: false, console: productionConsole, host: "node", workspace: true }, true)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`from ${JSON.stringify(generatedModules.consoleSetup)}`)
    expect(generated).toContain(`import(${JSON.stringify(generatedModules.consoleDefinitions)})`)
    expect(generated).not.toContain(`from "vite-hub/console/server"`)
    expect(generated).toContain(`installConsoleSections("${tmp}/vitehub-nuxt", ["setup","env","workspaces"])`)
    expect(generated).toContain(`installConsoleDefinitions("${tmp}/vitehub-nuxt", {"workspaces":{"definitions":[{"fields":[{"label":"Kind","value":"Workspace Definition"},{"label":"Source root","value":"custom-server/workspaces/docs/workspace"}],"file":"custom-server/workspaces/docs/config.ts","name":"docs","source":"server-workspaces-directory-config"}],"kind":"definition-catalog"}}, `)
    expect(generated).not.toContain("The Console must not initialize")
    expect(generated).not.toContain("installConsoleInvocations")
  })

  it("installs read-only Database inspection for a Database-only Console", async () => {
    const definition = `${tmp}/vitehub-nuxt/custom-server/databases/default.ts`
    await writeSource(
      definition,
      `export default defineDatabase({ schema: { notes, users } })\nthrow new Error("The Console must not evaluate Database Definitions during discovery.")\n`,
    )
    onTestFinished(() => rm(definition, { force: true }))
    const development = await setUpNuxt({ comments: false, console: productionConsole, database: true, host: "node" }, true)
    expect(development.nuxt.options.nitro).toMatchObject({
      handlers: consoleRoutes,
    })
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`from ${JSON.stringify(generatedModules.consoleSetup)}`)
    expect(generated).toContain(`import(${JSON.stringify(generatedModules.consoleDefinitions)})`)
    expect(generated).toContain(`import(${JSON.stringify(generatedModules.consoleDatabase)})`)
    expect(generated).toContain(`import("@vite-hub/database/runtime/registry")`)
    expect(generated).not.toContain(`from "vite-hub/console/server"`)
    expect(generated).toContain(`installConsoleSections("${tmp}/vitehub-nuxt", ["setup","env","databases"])`)
    expect(generated).toContain(`installConsoleDefinitions("${tmp}/vitehub-nuxt", {"databases":{"definitions":[{"fields":[{"label":"Mode","value":"Default"},{"label":"Tables","value":"notes, users"}],"file":"custom-server/databases/default.ts","name":"default","source":"server-databases"}],"kind":"definition-catalog"}}, `)
    expect(generated).toContain(`installConsoleDatabase("${tmp}/vitehub-nuxt", vitehubConsoleDatabases, ["default"], vitehubConsoleMigrationStatus)`)
    expect(generated).not.toContain("The Console must not evaluate")
    expect(generated).not.toContain("installConsoleInvocations")
  })

  it("installs the Content section for the Console", async () => {
    const entry = `${tmp}/vitehub-nuxt/custom-server/content.ts`
    await writeSource(entry, `import { defineContent } from "vite-hub/content"\nimport { documents } from "vite-hub/content/collections"\nexport default defineContent({ workspace: "site", collections: { posts: documents({ path: "posts/*.md", fields: {} }) } })\n`)
    onTestFinished(() => rm(entry, { force: true }))
    const development = await setUpNuxt({ blob: true, console: { auth: false }, host: "node", workspace: true }, true)
    expect(nitroHandlerRoutes(nitroOptions(development.nuxt))).toContain("/_vitehub/**")
    await expect(generatedConsoleSections()).resolves.toContain("content")
  })

  it("turns the Database on for comments and installs the comments Nitro plugin", async () => {
    const entry = `${tmp}/vitehub-nuxt/custom-server/comments.ts`
    const migration = `${tmp}/vitehub-nuxt/custom-server/databases/default/migrations/20261120000000_comments`
    await writeSource(entry, `import { defineComments } from "vite-hub/comments"\nexport default defineComments({ authorize: () => true })\n`)
    onTestFinished(async () => {
      await rm(migration, { force: true, recursive: true })
      await rm(entry, { force: true })
    })
    const snapshot = await generateDrizzleJson(commentsSchema)
    const statements = await generateMigration(await generateDrizzleJson({}), snapshot)
    await writeSource(`${migration}/snapshot.json`, JSON.stringify(snapshot))
    await writeSource(`${migration}/migration.sql`, statements.join("\n--> statement-breakpoint\n"))
    mocks.vitehub.mockReturnValue([hubComments()])
    const { nuxt, runNitroConfigHook } = await setUpNuxt({ host: "node" })
    expect(mocks.vitehub.mock.calls.at(-1)?.[0]).toMatchObject({ database: true })
    const config = nitroOptions(nuxt)
    await runNitroConfigHook(config)
    expect(nitroPlugins(nuxt)).toContain(`${tmp}/vitehub-nuxt/.vitehub/nuxt-build/nitro/comments/plugin.mjs`)
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nuxt-build/nitro/comments/plugin.mjs`, "utf8")).resolves.toContain("defineCommentsPlugin({")

    await viteHubNuxtModule({ database: false, host: "node" }, createNuxt().nuxt)
    expect(mocks.vitehub.mock.calls.at(-1)?.[0]).toMatchObject({ database: false })
  })

  it("installs only discovered Queue metadata for a Queue-only Console", async () => {
    const definition = `${tmp}/vitehub-nuxt/custom-server/queues/email.ts`
    await writeSource(
      definition,
      `throw new Error("The Console must not evaluate Queue Definitions during discovery.")\n`,
    )
    onTestFinished(() => rm(definition, { force: true }))
    const development = await setUpNuxt({ comments: false, console: productionConsole, host: "node", queue: true }, true)
    const nitroConfig = nitroOptions(development.nuxt)
    await development.runNitroConfigHook(nitroConfig)
    expect(nitroConfig).toMatchObject({
      handlers: [{ handler: "server/handler.ts", route: "/api/example" }, ...consoleRoutes],
    })
    expect(development.nuxt.options.vite.plugins).not.toContainEqual(expect.objectContaining({ name: "vite-hub/console-invocation-root" }))
    const generated = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")
    expect(generated).toContain(`installConsoleSections("${tmp}/vitehub-nuxt", ["setup","env","queues"])`)
    expect(generated).toContain(`installConsoleDefinitions("${tmp}/vitehub-nuxt", {"queues":{"definitions":[{"fields":[],"file":"custom-server/queues/email.ts","name":"email","source":"server-queues"}],"kind":"definition-catalog"}}, `)
    expect(generated).not.toContain("The Console must not evaluate")
    expect(generated).not.toContain("installConsoleInvocations")
  })

  it("discovers Nuxt Queue Definitions from the Queue runtime root", async () => {
    const rootQueue = `${tmp}/vitehub-nuxt/email.queue.ts`
    const viteQueue = `${tmp}/vitehub-nuxt/app/preview.queue.ts`
    await writeFile(rootQueue, "export default defineQueue({})\n")
    await writeSource(viteQueue, "export default defineQueue({})\n")
    const development = createNuxt(true)
    Reflect.deleteProperty(development.nuxt.options, "serverDir")
    development.nuxt.options.vite.root = `${tmp}/vitehub-nuxt/app`

    onTestFinished(async () => {
      await rm(rootQueue, { force: true })
      await rm(viteQueue, { force: true })
    })
    await viteHubNuxtModule({ console: { auth: false }, host: "node", queue: true }, development.nuxt)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain('"file":"email.queue.ts"')
    expect(generated).toContain('"file":"app/preview.queue.ts"')
  })

  it("validates changed server Rate Limits when only Nitro replays a cached build", async () => {
    const definition = `${tmp}/rate-limit-layer/backend/rate-limit.ts`
    await mkdir(resolve(definition, ".."), { recursive: true })
    const policy = (enforcement: string) => `import { requireRateLimit } from "vite-hub/rate-limit"\nrequireRateLimit(event, "uploads", { enforcement: "${enforcement}", limit: 25, window: "10s" })\n`
    onTestFinished(() => rm(definition, { force: true }))
    mocks.vitehub.mockReturnValue([hubRateLimit({ driver: "memory" })])
    const { nuxt, runNitroConfigHook } = createNuxt()
    Object.assign(nuxt.options, { _layers: [{ cwd: `${tmp}/rate-limit-layer`, config: { serverDir: "backend" } }] })
    await viteHubNuxtModule({ console: false, env: false, host: "node", rateLimit: true }, nuxt)
    await writeFile(definition, policy("best-effort"))
    await runNitroConfigHook(nitroOptions(nuxt))
    await writeFile(definition, policy("strict"))
    await expect(runNitroConfigHook(nitroOptions(nuxt))).rejects.toMatchObject({ code: "RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED" })
  })

  it("keeps the dev server installers intact when tests load Nuxt in build mode", async () => {
    const root = resolve(tmp, "vitehub-nuxt/.vitehub")
    const load = async (dev: boolean) => {
      const rateLimit = hubRateLimit()
      mocks.vitehub.mockReturnValue([rateLimit, hubBlob({ driver: "fs" })])
      const { nuxt, runNitroConfigHook } = await setUpNuxt({ console: false, env: false, host: "cloudflare" }, dev)
      const config = nitroOptions(nuxt)
      await runNitroConfigHook(config)
      if (dev) await resolveConfig({ ...nuxt.options.vite, configFile: false, plugins: [rateLimit], root: nuxt.options.rootDir }, "serve")
      return config
    }
    await load(true)
    const paths = ["rate-limit/plugin.ts", "blob/plugin.ts", "blob/middleware.ts", "blob/runtime.mjs"]
    const readDev = () => Promise.all(paths.map(file => readFile(resolve(root, "nitro", file), "utf8")))
    const before = await readDev()
    expect(before[0]).toContain('"driver":"memory"')
    const build = await load(false)
    const installer = resolve(root, "nuxt-build/nitro/rate-limit/plugin.ts")
    expect(build).toHaveProperty("plugins", expect.arrayContaining([installer, resolve(root, "nuxt-build/nitro/blob/plugin.ts")]))
    await expect(readFile(installer, "utf8")).resolves.toContain('"driver":"durable-object"')
    expect(await readDev()).toEqual(before)
  })

  it("refreshes the Rate Limit installer and manifest on a Cloudflare Nitro-only rebuild", async () => {
    const root = `${tmp}/vitehub-nuxt`
    const definition = resolve(root, "custom-server/rate-limit.ts")
    const extra = resolve(root, "extra-server/api/uploads.post.ts")
    const installer = resolve(root, ".vitehub/nuxt-build/nitro/rate-limit/plugin.ts")
    const manifest = resolve(root, ".vitehub/rate-limit/manifest.json")
    const policy = (window: string) => `import { requireRateLimit } from "vite-hub/rate-limit"\nrequireRateLimit(event, "uploads", { limit: 25, window: "${window}" })\n`
    await mkdir(resolve(definition, ".."), { recursive: true })
    await mkdir(resolve(extra, ".."), { recursive: true })
    onTestFinished(() => rm(definition, { force: true }))
    onTestFinished(() => rm(extra, { force: true }))
    mocks.vitehub.mockReturnValue([hubRateLimit({ driver: "cloudflare-binding", namespace: "uploads-worker" })])
    const { nuxt, runNitroConfigHook } = await setUpNuxt({ console: false, env: false, host: "cloudflare" })
    const config = { ...nitroOptions(nuxt), rootDir: root, scanDirs: ["extra-server"] }
    await writeFile(definition, policy("1m"))
    await runNitroConfigHook(config)
    expect(config).toHaveProperty("cloudflare.wrangler.ratelimits", [expect.objectContaining({ simple: { limit: 25, period: 60 } })])
    await expect(readFile(installer, "utf8")).resolves.not.toContain("getKVStoreDriver")
    await writeFile(extra, policy("1d"))
    await rm(definition)
    await runNitroConfigHook(config)
    expect(config).not.toHaveProperty("cloudflare.wrangler.ratelimits.0")
    expect(config).toHaveProperty("cloudflare.wrangler.durable_objects.bindings", [{ class_name: "ViteHubRateLimit", name: "VITEHUB_RATE_LIMIT" }])
    await expect(readFile(manifest, "utf8").then(JSON.parse)).resolves.toMatchObject({ rateLimits: [{ name: "uploads", driver: "durable-object" }] })
  })

  it("validates Cloudflare dev startup and updates against inferred production KV", async () => {
    vi.stubEnv("KV_REST_API_URL", "https://rate-limit-kv.test")
    vi.stubEnv("KV_REST_API_TOKEN", "test-token")
    const root = `${tmp}/vitehub-nuxt`
    const definition = resolve(root, "server/rate-limit.ts")
    const policy = (window: string) => `import { requireRateLimit } from "vite-hub/rate-limit"\nrequireRateLimit(event, "uploads", { limit: 25, window: "${window}" })\n`
    await mkdir(resolve(definition, ".."), { recursive: true })
    onTestFinished(() => rm(definition, { force: true }))
    const kv = hubKV(undefined, { hosting: "cloudflare" })
    const rateLimit = hubRateLimit()
    const error = vi.fn()
    const config = { build: { outDir: "dist" }, command: "serve", logger: { error }, nitro: { preset: "cloudflare-module" }, plugins: [kv, rateLimit], resolve: { alias: [] }, root }
    const runKVConfig = typeof kv.config === "function" ? kv.config : kv.config!.handler
    await Reflect.apply(runKVConfig, {}, [config, { command: "serve", mode: "development" }])
    expect(kv.api.getConfig().kv).toMatchObject({ store: { driver: "cloudflare" } })
    await writeFile(definition, policy("1d"))
    await Reflect.apply(rateLimit.configResolved as Function, {}, [config])
    await expect(readFile(resolve(root, ".vitehub/nitro/rate-limit/plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')
    await writeFile(definition, policy("1h"))
    await Reflect.apply(rateLimit.handleHotUpdate as Function, {}, [{ file: definition, server: { config } }])
    expect(error).not.toHaveBeenCalled()
  })

  it.each(["build", "dev", "prepare"])("validates explicit KV in Nitro replay (%s)", async (mode) => {
    mocks.vitehub.mockReturnValue([hubRateLimit({ driver: "kv" }), hubKV({ driver: "fs-lite" })])
    const { nuxt, runNitroConfigHook } = createNuxt(mode === "dev")
    if (mode === "prepare") Object.assign(nuxt.options, { _prepare: true })
    await viteHubNuxtModule({ console: false, env: false, host: "node" }, nuxt)
    const result = runNitroConfigHook(nitroOptions(nuxt))
    if (mode === "build") await expect(result).rejects.toMatchObject({ code: "RATE_LIMIT_KV_STORE_UNSUPPORTED" })
    else await expect(result).resolves.toBeUndefined()
  })

  it.each([undefined, "fs-lite"] as const)("validates KV-backed Rate Limits in CLI build discovery with KV driver %s", async (driver) => {
    const kv = hubKV(driver ? { driver } : undefined, { hosting: "node" })
    mocks.vitehub.mockReturnValue([hubRateLimit({ driver: "kv" }), kv])
    const root = await mkdtemp(resolve(tmp, "cli-postgres-rate-limit-"))
    const serverDir = resolve(root, "server")
    const directory = resolve(serverDir, "databases")
    await writeSource(resolve(directory, "default.ts"), `import { defineDatabase } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/database")))}\nexport default defineDatabase({ dialect: "postgresql", schema: {} })`)

    const { nuxt, runNitroConfigHook } = createNuxt()
    Object.assign(nuxt.options, { rootDir: root, serverDir, buildDir: resolve(root, ".nuxt"), vitehubCliDiscovery: true })
    await viteHubNuxtModule({ console: false, database: true, env: false, host: "node", kv: true, rateLimit: { driver: "kv" } }, nuxt)
    await runNitroConfigHook(nitroOptions(nuxt))
    const config = { ...nuxt.options.vite, configFile: false as const, root, vitehubCliDiscovery: true }
    const resolved = resolveConfig(config, "build", "production")
    if (driver === "fs-lite") await expect(resolved).rejects.toMatchObject({ code: "RATE_LIMIT_KV_STORE_UNSUPPORTED" })
    else {
      await resolved
      expect(kv.api.getConfig().kv).toMatchObject({ store: { driver: "database" } })
    }
  })

  it("lists Rate Limits from active layers in the development Console", async () => {
    const layer = resolve(tmp, "rate-limit-layer")
    const extra = resolve(tmp, "rate-limit-nitro-extra")
    await writeSource(resolve(layer, "api/share.ts"), 'import { useRateLimit } from "vite-hub/rate-limit"\nuseRateLimit("share", { limit: 5, window: "1m" })')
    await writeSource(resolve(extra, "api/upload.post.ts"), 'import { useRateLimit } from "vite-hub/rate-limit"\nuseRateLimit("upload", { limit: 5, window: "1m" })')
    onTestFinished(() => rm(layer, { force: true, recursive: true }))
    onTestFinished(() => rm(extra, { force: true, recursive: true }))
    mocks.vitehub.mockReturnValue([{ name: "vite-hub/dependencies" }, hubRateLimit({ driver: "memory" })])
    const { nuxt, runNitroConfigHook } = createNuxt(true)
    Object.assign(nuxt.options, { _layers: [{ cwd: layer, config: { serverDir: "api" } }] })
    await viteHubNuxtModule({ console: productionConsole, host: "node", rateLimit: true }, nuxt)
    await runNitroConfigHook(nitroOptions(nuxt))
    await runNitroConfigHook({ ...nitroOptions(nuxt), rootDir: tmp, scanDirs: ["rate-limit-nitro-extra", resolve(layer, "api")] })
    const generated = await readFile(resolve(nuxt.options.rootDir, ".vitehub/nitro/console/app-dev.mjs"), "utf8")
    expect(generated).toContain('"file":"../rate-limit-layer/api/share.ts","name":"share"')
    expect(generated).toContain('"file":"../rate-limit-nitro-extra/api/upload.post.ts","name":"upload"')
  })

  it("installs only discovered Rate Limit policies for a Rate-Limit-only Console", async () => {
    const policyRoot = `${tmp}/vitehub-nuxt/packages/console-policies`
    const definition = `${policyRoot}/rules/upload.ts`
    const projectRoot = "packages/console-policies"
    const scanDirs = ["rules"]
    await writeSource(
      definition,
      [
        'import { requireRateLimit } from "vite-hub/rate-limit"',
        'requireRateLimit(event, "uploads", { enforcement: "strict", failure: "allow", limit: 25, window: "10s" })',
        'throw new Error("The Console must not evaluate Rate Limit modules during discovery.")',
        "",
      ].join("\n"),
    )
    onTestFinished(() => rm(policyRoot, { force: true, recursive: true }))
    const { name, api } = hubRateLimit({ projectRoot, scanDirs, driver: "memory" })
    mocks.vitehub.mockReturnValue([{ name, api }, { name: "test:example-handler", config: { handler: mocks.objectHook } }])
    const development = await setUpNuxt({
      comments: false, console: productionConsole,
      host: "node",
      rateLimit: { projectRoot, scanDirs },
    }, true)
    await development.runNitroConfigHook(nitroOptions(development.nuxt))
    expect(development.nuxt.options.nitro).toMatchObject({
      handlers: [{ handler: "server/handler.ts", route: "/api/example" }, ...consoleRoutes],
    })
    const generated = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")
    expect(generated).toContain(`from ${JSON.stringify(generatedModules.consoleSetup)}`)
    expect(generated).toContain(`import(${JSON.stringify(generatedModules.consoleDefinitions)})`)
    expect(generated).not.toContain(`from "vite-hub/console/server"`)
    expect(generated).toContain(`installConsoleSections("${tmp}/vitehub-nuxt", ["setup","env","rate-limits"])`)
    expect(generated).toContain(`installConsoleDefinitions("${tmp}/vitehub-nuxt", {"rate-limits":{"definitions":[{"fields":[{"label":"Limit","value":"25"},{"label":"Window","value":"10s"},{"label":"Enforcement","value":"Strict"},{"label":"Counter","value":"memory, strict, one counter in each server process or Worker isolate"},{"label":"Provider failure","value":"Allow"},{"label":"Source location","value":"2:1"}],"file":"${projectRoot}/rules/upload.ts","name":"uploads","source":"require-rate-limit"}],"kind":"definition-catalog"}}, `)
    expect(generated).not.toContain("The Console must not evaluate")
    expect(generated).not.toContain("installConsoleInvocations")
  })

  it("installs discovered Schedule timing metadata for a Schedule-only Console", async () => {
    const definition = `${tmp}/vitehub-nuxt/custom-server/schedules/daily.ts`
    await writeSource(
      definition,
      `export default defineSchedule({ cron: "0 9 * * *", run() { throw new Error("The Console must not evaluate Schedule Definitions during discovery.") } })\n`,
    )
    onTestFinished(() => rm(definition, { force: true }))
    const development = await setUpNuxt({ comments: false, console: productionConsole, host: "node", schedule: true }, true)
    const nitroConfig = nitroOptions(development.nuxt)
    await development.runNitroConfigHook(nitroConfig)
    expect(nitroConfig).toMatchObject({
      handlers: [{ handler: "server/handler.ts", route: "/api/example" }, ...consoleRoutes],
    })
    expect(development.nuxt.options.vite.plugins).not.toContainEqual(expect.objectContaining({ name: "vite-hub/console-invocation-root" }))
    const generated = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")
    expect(generated).toContain(`from ${JSON.stringify(generatedModules.consoleSetup)}`)
    expect(generated).toContain(`import(${JSON.stringify(generatedModules.consoleDefinitions)})`)
    expect(generated).not.toContain(`from "vite-hub/console/server"`)
    expect(generated).toContain(`installConsoleSections("${tmp}/vitehub-nuxt", ["setup","env","schedules"])`)
    expect(generated).toContain(`installConsoleDefinitions("${tmp}/vitehub-nuxt", {"schedules":{"kind":"record-table","records":[{"cells":{"manual":"Enabled","schedule":"daily","timing":"0 9 * * *"},"fields":[{"label":"Kind","value":"Static schedule"},{"label":"Cron","value":"0 9 * * *"},{"label":"Time zone","value":"UTC"},{"label":"Manual","value":"Enabled"},{"label":"File","value":"custom-server/schedules/daily.ts"},{"label":"Source","value":"server-schedules"},`)
    expect(generated).toContain(`{ readScheduleConsoleRecords: vitehubConsoleRuntimeReader0 }`)
    expect(generated).toMatch(/import\("[^"]*[\\/]schedule[\\/](?:src|dist)[\\/]runtime[\\/]console\.(?:ts|js)"\)/)
    expect(generated).toContain(`{ "schedules": async () => { const { readScheduleConsoleRecords: vitehubConsoleRuntimeReader0 }`)
    expect(generated).not.toContain("The Console must not evaluate")
    expect(generated).not.toContain("installConsoleInvocations")
  })

  it("keeps Schedule inspection on the runtime root when replay changes config", async () => {
    const runtimeDefinition = `${tmp}/vitehub-nuxt/custom-server/schedules/runtime.ts`
    const replayedDefinition = `${tmp}/vitehub-nuxt/replayed/schedules/inactive.ts`
    await writeSource(runtimeDefinition, `export default defineSchedule({ cron: "0 9 * * *", run() {} })\n`)
    await writeSource(replayedDefinition, `export default defineSchedule({ cron: "0 10 * * *", run() {} })\n`)
    const development = createNuxt(true, [{
      name: "vite-hub/schedule-replay",
      config(config: UserConfig & { schedule?: { projectRoot?: string } }) {
        config.schedule = { projectRoot: "replayed" }
      },
    }])

    onTestFinished(async () => {
      await rm(resolve(runtimeDefinition, "../.."), { force: true, recursive: true })
      await rm(resolve(replayedDefinition, "../.."), { force: true, recursive: true })
    })
    await viteHubNuxtModule({
      console: { auth: false },
      host: "node",
      schedule: { projectRoot: "custom-server" },
    }, development.nuxt)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`{"label":"File","value":"custom-server/schedules/runtime.ts"}`)
    expect(generated).not.toContain(`{"label":"File","value":"replayed/schedules/inactive.ts"}`)
  })

  it("installs discovered Sandbox metadata for a Sandbox-only Console", async () => {
    const definition = `${tmp}/vitehub-nuxt/preview.sandbox-task.ts`
    await writeFile(definition, `export default defineSandboxTask({ run: async () => { throw new Error("must not run") } })\n`)
    onTestFinished(() => rm(definition, { force: true }))
    const development = await setUpNuxt({ comments: false, console: productionConsole, host: "cloudflare", sandbox: { tasks: true } }, true)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`from ${JSON.stringify(generatedModules.consoleSetup)}`)
    expect(generated).toContain(`import(${JSON.stringify(generatedModules.consoleDefinitions)})`)
    expect(generated).not.toContain(`from "vite-hub/console/server"`)
    expect(generated).toContain(`installConsoleDefinitions("${tmp}/vitehub-nuxt", {"sandbox-tasks":{"definitions":[{"fields":[{"label":"Kind","value":"Definition"},{"label":"Timeout","value":"300 s (default)"}],"file":"preview.sandbox-task.ts","name":"preview","source":"vite-suffix"}],"kind":"definition-catalog"}}, `)
    expect(generated).not.toContain("must not run")
  })

  it("rejects host-managed production Console on non-Node hosts", async () => {
    const development = createNuxt(true)
    await expect(viteHubNuxtModule({ agent: true, console: { auth: false }, host: "cloudflare" }, development.nuxt)).resolves.toBeUndefined()
    expect(development.nuxt.options.nitro?.handlers).toContainEqual(expect.objectContaining({ route: "/_vitehub/**" }))

    const production = createNuxt(false)
    await expect(viteHubNuxtModule({
      agent: true,
      console: { auth: false, authorize: hostManagedAuthorize },
      host: "cloudflare",
    }, production.nuxt)).rejects.toMatchObject({ code: "VITE_HUB_B0022" })
  })

  it("uses standalone owner plugins in the Nuxt Console app", async () => {
    const { nuxt, runNitroConfigHook } = await setUpNuxt({ agent: true, console: productionConsole, host: "node" }, false, [hubEmail({ driver: "log" }), hubRealtime()])
    await runNitroConfigHook(nitroOptions(nuxt))

    const app = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`, "utf8")
    expect(app).toContain('import("vite-hub/email")')
    expect(app).toContain('installConsoleAgentRealtime(() => import("vite-hub/realtime/agent"))')
  })

  it("passes host-managed invocation into the Nuxt Console plugin", async () => {
    await setUpNuxt({
      agent: true,
      console: { ...productionConsole, invoke: true },
      host: "node",
    }, false)
    const generated = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`, "utf8")
    const registration = consoleAgentOptions(generated)
    expect(registration.get("invoke")).toBe("true")
    for (const key of ["observations", "retention", "databaseUrl"]) expect(registration.has(key)).toBe(false)
  })

  it.each([undefined, `${tmp}/vitehub-nuxt/persistent data`])("takes signed calls for bare Console enablement with dataDir %s", async (dataDir) => {
    const production = createNuxt(false)
    await expect(viteHubNuxtModule({ console: true, host: "node", dataDir }, production.nuxt)).resolves.toBeUndefined()
    await expect(readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`, "utf8")).resolves.toContain('installConsoleAccess({ mode: "token" })')
  })

  it("rejects a production Console without sign-in", async () => {
    await expect(viteHubNuxtModule({ console: { auth: false }, host: "node" }, createNuxt(false).nuxt))
      .rejects.toMatchObject({ code: "VITE_HUB_B0022" })
    await expect(viteHubNuxtModule({ console: { auth: false }, host: "node" }, createNuxt(true).nuxt)).resolves.toBeUndefined()
  })

  it.each(["_prepare", "vitehubCliDiscovery"])("allows auth: false during Nuxt %s", async (key) => {
    const { nuxt } = createNuxt(false)
    Object.assign(nuxt.options, { [key]: true })
    await expect(viteHubNuxtModule({ console: { auth: false }, host: "node" }, nuxt)).resolves.toBeUndefined()
  })

  it("discovers callback-backed Auth policy for a production Console", async () => {
    const authDefinition = `${tmp}/vitehub-nuxt/custom-server/auth.ts`
    await writeSource(authDefinition, `
      export default defineAuth({
        access: { routes: [
          { route: "/_vitehub/**", authorize: authorizeConsole },
          { route: "/_vitehub/api/**", authorize: authorizeConsole },
        ] },
      })
    `)
    onTestFinished(() => rm(authDefinition, { force: true }))
    const production = createNuxt(false)

    await expect(viteHubNuxtModule({
      auth: true,
      console: true,
      host: "node",
    }, production.nuxt)).resolves.toBeUndefined()

    expect(nitroOptions(production.nuxt).handlers).toEqual(expect.arrayContaining([expect.objectContaining({ route: "/_vitehub/**" })]))
    const replayed: Record<string, unknown> = {}
    for (const hook of production.nitroConfigHooks) await hook(replayed)
    expect(replayed.handlers).toEqual(expect.arrayContaining([expect.objectContaining({ route: "/_vitehub/**" })]))
  })

  it.each(["node", "cloudflare"] as const)("generates Connections production Nitro output for %s", async (preset) => {
    await keepOnlyPlugins("vite-hub/deployment-host", "@vite-hub/connections/vite")
    const production = createNuxt(false)
    const definition = `${tmp}/vitehub-nuxt/custom-server/connections/mail.ts`
    const actor = `${tmp}/vitehub-nuxt/custom-server/connections-actor.ts`
    const generatedDir = `${tmp}/vitehub-nuxt/.vitehub/nuxt-build/nitro/connections`
    await writeSource(actor, "export default () => \"user:owner\"\n")
    await writeSource(definition, `import { apiKey, defineConnection } from "vite-hub/connections"
export default defineConnection({ provider: apiKey({ origins: ["https://api.example.com"] }) })
`)
    await rm(generatedDir, { recursive: true, force: true })
    onTestFinished(async () => {
      await production.runCloseHook()
      await rm(definition, { force: true })
      await rm(actor, { force: true })
    })
    await viteHubNuxtModule({
      connections: { management: { actor } },
      database: preset === "cloudflare" ? { databaseId: "connections-id", databaseName: "connections" } : true,
      console: productionConsole,
      host: preset,
    }, production.nuxt)
    const config = nitroOptions(production.nuxt)
    await production.runNitroConfigHook(config)
    expect(config.preset).toBe(preset === "node" ? "node-server" : "cloudflare-module")
    const registry = resolve(generatedDir, "registry.ts")
    const handler = resolve(generatedDir, "handler.ts")
    expect(config.alias).toMatchObject({ "#vitehub/connections/registry": registry })
    expect(config.noExternals).toEqual(expect.arrayContaining([viteHubPackages]))
    expect(await readFile(registry, "utf8")).toContain(`registry["mail"] = () => import(${JSON.stringify(definition)})`)
    expect(config.handlers).toEqual(expect.arrayContaining([
      { handler, lazy: true, method: "post", meta: { vitehubOwnAccess: true }, route: "/_vitehub/connections" },
      { handler, lazy: true, method: "get", meta: { vitehubOwnAccess: true }, route: "/_vitehub/connections/connect/**" },
      { handler, lazy: true, method: "get", meta: { vitehubOwnAccess: true }, route: "/_vitehub/connections/callback" },
    ]))
    const output = await build({
      alias: config.alias as Record<string, string>,
      bundle: true,
      entryPoints: [registry, handler],
      format: "esm",
      outdir: resolve(generatedDir, "bundled"),
      packages: "external",
      platform: preset === "node" ? "node" : "neutral",
      write: false,
    })
    expect(output.outputFiles.map(file => file.text).join("\n")).toContain("https://api.example.com")
    expect(output.outputFiles.map(file => file.text).join("\n")).toContain("createConnectionsHandler")
  })

  it("adds the Connections Console section for the Connections management API", async () => {
    const development = createNuxt(true)
    development.nuxt.options.vite.root = `${tmp}/vitehub-nuxt/app`
    await viteHubNuxtModule({
      connections: { management: true },
      database: true,
      console: { auth: false, authorize: hostManagedAuthorize },
      host: "node",
    }, development.nuxt)
    const config = nitroOptions(development.nuxt)
    await development.runNitroConfigHook(config)

    await expect(generatedConsoleSections()).resolves.toContain("connections")
  })

  it("mounts the Console routes below the Nitro base, which is the Nuxt app base URL", async () => {
    const production = createNuxt(false)
    Object.assign(production.nuxt.options, { app: { baseURL: "/portal/" } })
    await viteHubNuxtModule({ console: productionConsole, host: "node" }, production.nuxt)
    await production.runNitroConfigHook(nitroOptions(production.nuxt))

    const config = nitroOptions(production.nuxt)
    expect(production.nuxt.options.vite).toHaveProperty("__vitehubAppBaseURL", "/portal/")
    expect(mocks.objectHook).toHaveBeenCalledWith(expect.objectContaining({ __vitehubAppBaseURL: "/portal/" }), expect.anything())
    expect(nitroHandlerRoutes(config)).toContain("/_vitehub/**")
    expect(nitroHandlerRoutes(config).filter(route => route?.startsWith("/portal"))).toEqual([])
    expect(config.publicAssets ?? []).not.toContainEqual(expect.objectContaining({ baseURL: "/_vitehub/assets" }))
    const app = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`, "utf8")
    expect(app).not.toContain("installConsolePageTool")
    expect(app).not.toContain("export default")
  })

  it("sets the self-hosted Console origin from console.url in the Vite define and the Nitro replace", async () => {
    const { nuxt, runNitroConfigHook } = await setUpNuxt({ console: { ...productionConsole, url: "https://console.example.com/" }, host: "node" }, false)
    const nitroConfig = { replace: { __VITEHUB_EXISTING_REPLACEMENT__: "existing" } }
    await runNitroConfigHook(nitroConfig)
    expect(nuxt.options.vite.define).toMatchObject({ __VITEHUB_CONSOLE_URL__: JSON.stringify("https://console.example.com") })
    expect(nitroConfig.replace).toMatchObject({
      __VITEHUB_CONSOLE_URL__: JSON.stringify("https://console.example.com"),
      __VITEHUB_EXISTING_REPLACEMENT__: "existing",
    })
  })

  it.each([false, undefined] as const)("leaves application OAuth discovery routes alone with console.auth %j", async (auth) => {
    const application = createNuxt(auth === false)
    const applicationHandlers = [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/**",
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/**",
    ].map((route, index) => ({ handler: `/application/discovery-${index}.js`, route }))
    application.nuxt.options.nitro.handlers = [...applicationHandlers]
    await viteHubNuxtModule({ console: auth === false ? { auth, authorize: hostManagedAuthorize } : { authorize: hostManagedAuthorize }, host: "node" }, application.nuxt)
    const config = nitroOptions(application.nuxt)
    expect(config.handlers).toEqual(expect.arrayContaining(applicationHandlers))
    mocks.objectHook.mockImplementationOnce(config => ({ nitro: { ...config.nitro, handlers: [...applicationHandlers] } }))
    await application.runNitroConfigHook(config)
    expect(config.handlers).toEqual(expect.arrayContaining(applicationHandlers))
    expect(nitroHandlerRoutes(config).filter(route => route?.startsWith("/.well-known/"))).toEqual(applicationHandlers.map(handler => handler.route))
  })

  it("resolves Console file paths from the Nuxt rootDir when the Vite root is the app folder", async () => {
    const authorize = `${tmp}/vitehub-nuxt/server/console-authorize.ts`
    await writeSource(authorize, "export default () => true\n")
    onTestFinished(async () => {
      await rm(authorize, { force: true })
      await rm(`${tmp}/vitehub-nuxt/app/.vitehub`, { force: true, recursive: true })
    })
    const production = createNuxt(false)
    production.nuxt.options.vite.root = production.nuxt.options.srcDir
    await viteHubNuxtModule({ console: { authorize: "./server/console-authorize.ts" }, host: "node" }, production.nuxt)
    await production.runNitroConfigHook(nitroOptions(production.nuxt))
    expect(await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app.mjs`, "utf8")).toContain(pathToFileURL(authorize).href)
  })

  it("uses the normalized relative Vite root for Auth assertion and middleware", async () => {
    const authDefinition = `${tmp}/vitehub-nuxt/frontend/server/auth.ts`
    await writeSource(authDefinition, `
      export default defineAuth({
        access: { routes: [
          { route: "/_vitehub/**", authorize: authorizeConsole },
          { route: "/_vitehub/api/**", authorize: authorizeConsole },
        ] },
      })
    `)
    onTestFinished(() => rm(`${tmp}/vitehub-nuxt/frontend`, { force: true, recursive: true }))
    const defaultPlugins = mocks.vitehub()
    const authConfig = vi.fn((config: { nitro?: { handlers?: unknown[] } }) => ({
      nitro: {
        ...config.nitro,
        handlers: [...(config.nitro?.handlers ?? []), { route: "/api/auth/**" }],
      },
    }))
    mocks.vitehub.mockClear()
    mocks.vitehub.mockReturnValueOnce([
      defaultPlugins,
      { config: authConfig, name: "@vite-hub/auth/vite" },
    ])
    const production = createNuxt(false)
    Reflect.deleteProperty(production.nuxt.options, "serverDir")
    Object.assign(production.nuxt.options.vite, { root: "frontend" })

    await viteHubNuxtModule({
      auth: true,
      console: true,
      host: "node",
    }, production.nuxt)
    const nitroConfig = await production.resolveNitroConfig()

    expect(nitroConfig).toMatchObject({
      handlers: expect.arrayContaining([expect.objectContaining({ route: "/api/auth/**" })]),
    })
    expect(authConfig).toHaveBeenCalledWith(
      expect.objectContaining({ root: `${tmp}/vitehub-nuxt/frontend` }),
      expect.anything(),
    )
  })

  it("leaves the Console out of production when the option is omitted", async () => {
    const { nuxt } = await setUpNuxt({ host: "node" }, false)

    expect(nuxt.options.nitro).not.toHaveProperty("handlers")
    expect(nuxt.options.nitro).not.toHaveProperty("publicAssets")
    expect(nuxt.options.routeRules).toEqual({})
  })

  it("does not install the console when explicitly disabled", async () => {
    const { nuxt } = await setUpNuxt({ console: false, host: "node" }, true)

    expect(nuxt.options.nitro).not.toHaveProperty("handlers")
    expect(nuxt.options.nitro).not.toHaveProperty("publicAssets")
    expect(nuxt.options.routeRules).toEqual({})
    expect(nuxt.options.vite.plugins).not.toContainEqual(
      expect.objectContaining({ name: "vite-hub/console-invocation-root" }),
    )
  })

  it.each([
    ["cloudflare", "cloudflare-module"],
    ["vercel", "vercel"],
  ] as const)("exposes the %s Nitro preset during Nuxt module setup", async (preset, nitroPreset) => {
    const { nuxt } = await setUpNuxt({ host: preset })

    expect(nitroOptions(nuxt)).toMatchObject({ preset: nitroPreset })
  })

  it.each([
    ["deno", false, "deno-server"],
    ["cloudflare", true, "cloudflare-module"],
  ] as const)("uses the Nitro 3 preset for %s with realtime %s", async (preset, realtime, expectedPreset) => {
    const { nuxt, runNitroConfigHook } = await setUpNuxt({ console: false, host: preset, realtime })
    expect(nitroOptions(nuxt).preset).toBe(expectedPreset)
    const config: Record<string, unknown> = { ...nitroOptions(nuxt) }
    await runNitroConfigHook(config)
    await runNitroConfigHook(config)
    expect(mocks.sandboxTaskHook).toHaveBeenCalledWith(expect.objectContaining({ [VITEHUB_NITRO_CONFIG_CONTEXT]: true }), expect.anything())
  })

  it("detects the Nitro preset from the host's build variables when host is omitted", async () => {
    for (const name of ["VITEHUB_HOST", "NITRO_PRESET", "SERVER_PRESET", "WORKERS_CI", "NETLIFY", "NOW_BUILDER", "VERCEL_ENV", "DENO_DEPLOY", "DENO_DEPLOYMENT_ID"]) vi.stubEnv(name, "")
    vi.stubEnv("VERCEL", "1")
    const { nuxt } = await setUpNuxt({})

    expect(nitroOptions(nuxt)).toMatchObject({ preset: "vercel" })
  })

  it.each(["cloudflare-module", "cloudflare_module"])("builds for the host of nitro.preset %s when host is omitted", async (preset) => {
    for (const name of ["VITEHUB_HOST", "NITRO_PRESET", "SERVER_PRESET", "WORKERS_CI", "NETLIFY", "NOW_BUILDER", "VERCEL_ENV", "DENO_DEPLOY", "DENO_DEPLOYMENT_ID"]) vi.stubEnv(name, "")
    vi.stubEnv("VERCEL", "1")
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, { nitro: { preset } })

    await viteHubNuxtModule({}, nuxt)

    expect(nitroOptions(nuxt)).toMatchObject({ preset: "cloudflare-module", wasm: { lazy: true } })
  })

  it("rejects a conflicting Nitro preset during Nuxt module setup", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, { nitro: { preset: "vercel" } })

    await expect(viteHubNuxtModule({ host: "cloudflare" }, nuxt)).rejects.toThrow(
      'vitehub host "cloudflare" conflicts with the effective Nitro preset "vercel"',
    )
  })

  it("defaults Cloudflare WASM loading to lazy during Nuxt module setup", async () => {
    const { nuxt } = await setUpNuxt({ host: "cloudflare" })

    expect(nitroOptions(nuxt)).toMatchObject({ wasm: { lazy: true } })
  })

  it("resolves the module export condition in Cloudflare builds only", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, { nitro: { exportConditions: ["custom"] } })
    await viteHubNuxtModule({ host: "cloudflare" }, nuxt)
    expect(nitroOptions(nuxt)).toMatchObject({ exportConditions: ["custom", "module"] })

    const development = await setUpNuxt({ host: "cloudflare" }, true)
    expect(nitroOptions(development.nuxt)).not.toHaveProperty("exportConditions")

    const { nuxt: vercelNuxt } = createNuxt()
    await viteHubNuxtModule({ host: "vercel" }, vercelNuxt)
    expect(nitroOptions(vercelNuxt)).not.toHaveProperty("exportConditions")
  })

  it("keeps Nuxt development with the Cloudflare host on Nitro's Node runner", async () => {
    vi.stubEnv("NITRO_DEV_RUNNER", "")
    const development = await setUpNuxt({ host: "cloudflare", realtime: true }, true)
    expect(nitroOptions(development.nuxt)).toMatchObject({ devServer: { runner: "node-worker" }, preset: "cloudflare-module" })

    const chosen = createNuxt(true)
    Object.assign(chosen.nuxt.options, { nitro: { devServer: { runner: "miniflare" } } })
    await viteHubNuxtModule({ host: "cloudflare" }, chosen.nuxt)
    expect(nitroOptions(chosen.nuxt)).toMatchObject({ devServer: { runner: "miniflare" } })

    const production = await setUpNuxt({ host: "cloudflare" })
    expect(nitroOptions(production.nuxt)).not.toHaveProperty("devServer")

    for (const runner of ["node-worker", "miniflare"]) {
      vi.stubEnv("NITRO_DEV_RUNNER", runner)
      const fromEnv = await setUpNuxt({ host: "cloudflare" }, true)
      expect(nitroOptions(fromEnv.nuxt)).toMatchObject({ devServer: { runner } })

      const explicit = createNuxt(true)
      Object.assign(explicit.nuxt.options, { nitro: { devServer: { runner: "custom-runner" } } })
      await viteHubNuxtModule({ host: "cloudflare" }, explicit.nuxt)
      expect(nitroOptions(explicit.nuxt)).toMatchObject({ devServer: { runner: "custom-runner" } })
    }
  })

  it.each([undefined, false, true])("defaults Cloudflare deployment output while preserving an explicit %s setting", async (deployConfig) => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, { nitro: { cloudflare: { deployConfig, wrangler: { name: "existing-worker" } } } })

    await viteHubNuxtModule({ host: "cloudflare" }, nuxt)

    expect(nitroOptions(nuxt)).toMatchObject({
      cloudflare: { deployConfig: deployConfig ?? true, wrangler: { name: "existing-worker" } },
    })
  })

  describe("Node compatibility flags", () => {
    async function configured(inline: string[], project?: string[]) {
      const rootDir = await mkdtemp(resolve(tmpdir(), "vitehub-nuxt-node-compat-"))
      try {
        if (project) await writeFile(resolve(rootDir, "wrangler.json"), JSON.stringify({ compatibility_flags: project }))
        const { nuxt, runNitroConfigHook } = createNuxt()
        const config: { cloudflare: { nodeCompat: boolean, wrangler: Record<string, unknown> }, modules?: unknown[], rootDir: string } = {
          cloudflare: { nodeCompat: true, wrangler: { compatibility_flags: [...inline] } },
          rootDir,
        }
        await viteHubNuxtModule({ host: "cloudflare" }, nuxt)
        await runNitroConfigHook(config)
        await runNitroConfigHook(config)
        return config
      }
      finally {
        await rm(rootDir, { force: true, recursive: true })
      }
    }

    it.each([
      ["no flags", [], undefined, true],
      ["other inline flags", ["custom"], undefined, true],
      ["an inline nodejs_compat", ["nodejs_compat"], undefined, true],
      ["a project nodejs_compat_v2", [], ["nodejs_compat_v2"], true],
      ["an inline no_nodejs_compat", ["no_nodejs_compat"], undefined, false],
      ["a project no_nodejs_compat", [], ["no_nodejs_compat"], false],
    ] as const)("keeps the app's flags for %s", async (_label, inline, project, nodeCompat) => {
      const config = await configured([...inline], project && [...project])
      expect(config.cloudflare.wrangler.compatibility_flags).toEqual([...inline])
      expect(config.cloudflare.nodeCompat).toBe(nodeCompat)
    })

    it("leaves the flags alone without nodeCompat", async () => {
      const { nuxt, runNitroConfigHook } = createNuxt()
      const config = { cloudflare: { nodeCompat: false, wrangler: { compatibility_flags: ["custom"] } } }
      await viteHubNuxtModule({ host: "cloudflare" }, nuxt)
      await runNitroConfigHook(config)
      expect(config.cloudflare.wrangler.compatibility_flags).toEqual(["custom"])
    })
  })

  it("resolves server Env in Nitro and leaves Wrangler's alias to the project", async () => {
    for (const override of [undefined, "/custom/env.mjs"]) {
      const { nuxt, runNitroConfigHook } = createNuxt()
      const config: Record<string, unknown> = { cloudflare: { wrangler: override ? { alias: { "#vitehub/env/server": override } } : {} } }
      await viteHubNuxtModule({ host: "cloudflare" }, nuxt)
      await runNitroConfigHook(config)
      expect(config).toHaveProperty("alias.#vitehub/env/server", `${tmp}/vitehub-nuxt/.vitehub/env/server.mjs`)
      expect((config.cloudflare as { wrangler: { alias?: unknown } }).wrangler.alias).toEqual(override ? { "#vitehub/env/server": override } : undefined)
    }
  })

  it("preserves explicit Nuxt WASM loading and leaves other presets unchanged", async () => {
    const { nuxt: cloudflareNuxt } = createNuxt()
    Object.assign(cloudflareNuxt.options, { nitro: { wasm: { lazy: false } } })

    await viteHubNuxtModule({ host: "cloudflare" }, cloudflareNuxt)

    expect(nitroOptions(cloudflareNuxt)).toMatchObject({ wasm: { lazy: false } })

    const { nuxt: vercelNuxt } = createNuxt()
    await viteHubNuxtModule({ host: "vercel" }, vercelNuxt)

    expect(nitroOptions(vercelNuxt)).not.toHaveProperty("wasm")
  })

  it.each([false, true])("filters command-only plugins from replay hooks and config.plugins (dev: %s)", async (dev) => {
    const serve: Plugin = { name: "vite-hub/serve-only", apply: "serve", config: vi.fn(() => undefined) }
    const build: Plugin = { name: "vite-hub/build-only", apply: "build", config: vi.fn(() => undefined) }
    const observer: Plugin = {
      name: "vite-hub/observer",
      config(config) {
        expect(config.plugins).toContain(dev ? serve : build)
        expect(config.plugins).not.toContain(dev ? build : serve)
      },
    }
    mocks.vitehub.mockReturnValue([serve, build, observer])
    const { runNitroConfigHook } = await setUpNuxt({ host: "node" }, dev)
    await runNitroConfigHook({})

    expect((dev ? serve : build).config).toHaveBeenCalledOnce()
    expect((dev ? build : serve).config).not.toHaveBeenCalled()
  })

  it.each(["installed", "existing"] as const)("preserves Vite's functional apply selection for %s replay plugins", async (source) => {
    let calls = 0
    const apply = vi.fn((config: UserConfig) => ++calls === 1 && config.mode === "production")
    const hook = vi.fn((_config: UserConfig) => undefined)
    const plugin: Plugin = { name: "vite-hub/selected", apply, config: hook }
    const selected = await resolveConfig({ configFile: false, plugins: [plugin] }, "build", "production")
    expect(selected.plugins).toContain(plugin)
    hook.mockClear()

    mocks.vitehub.mockReturnValue(source === "installed" ? [plugin] : [])
    const { runNitroConfigHook } = await setUpNuxt({ host: "node" }, false, source === "existing" ? [plugin] : [])
    await runNitroConfigHook({})

    expect(apply).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledOnce()
    expect(hook).toHaveBeenCalledWith(expect.objectContaining({ plugins: expect.arrayContaining([plugin]) }), expect.anything())
  })

  it("installs flattened ViteHub plugins and applies their config hooks to Nitro", async () => {
    const existingPlugin = {
      name: "vite-hub/object-hook",
      config: {
        handler: mocks.objectHook,
      },
    }
    const existingQueuePlugin = {
      name: "@vite-hub/queue/vite",
      config: mocks.existingQueueConfig,
      vitehub: {
        queue: {
          createNitroConfig: mocks.existingQueueNitroConfig,
        },
      },
    }
    const existingOwnerPlugin = {
      name: "@vite-hub/auth/vite",
      config: mocks.existingOwnerConfig,
    }
    const { nuxt, runNitroConfigHook } = createNuxt(true, [
      [existingQueuePlugin, existingOwnerPlugin, existingPlugin, { name: "vite-hub/deployment-output" }],
    ])
    mocks.outputHook.mockImplementationOnce((config: { nitro?: Record<string, unknown> }) => {
      if (!(config as Record<string, unknown>).envReady) return
      const cloudflare = config.nitro?.cloudflare as Record<string, unknown> | undefined
      const wrangler = cloudflare?.wrangler as Record<string, unknown> | undefined
      config.nitro = {
        ...config.nitro,
        cloudflare: {
          ...cloudflare,
          wrangler: {
            ...wrangler,
            secrets: { required: ["VITEHUB_TOKEN"] },
          },
        },
      }
    })

    await viteHubNuxtModule({ console: false, host: "cloudflare" }, nuxt)

    expect(
      (
        nuxt.options.vite as typeof nuxt.options.vite & {
          [VITEHUB_GENERATED_ROOT]?: string
        }
      )[VITEHUB_GENERATED_ROOT],
    ).toBe(`${tmp}/vitehub-nuxt/.nuxt/vitehub`)
    expect(
      (
        nuxt.options.vite as typeof nuxt.options.vite & {
          [VITEHUB_SERVER_DIRS]?: string[]
        }
      )[VITEHUB_SERVER_DIRS],
    ).toEqual([`${tmp}/vitehub-nuxt/custom-server`])
    expect((nuxt.options.vite.plugins as unknown[]).flat(Infinity)).toEqual([
      expect.objectContaining({ name: "vite-hub/deployment-host" }),
      expect.objectContaining({ name: "@vite-hub/agent/vite" }),
      existingQueuePlugin,
      expect.objectContaining({ name: "@vite-hub/sandbox/task/vite" }),
      expect.objectContaining({ name: "@vite-hub/workflow/vite" }),
      existingPlugin,
      expect.objectContaining({ name: "@vite-hub/env/vite" }),
      expect.objectContaining({ name: "vite-hub/config-file" }),
      existingOwnerPlugin,
    ])

    const d1Binding = {
      binding: "DB",
      database_id: "database-id",
      database_name: "database-name",
    }
    const nitroConfig = {
      cloudflare: {
        wrangler: {
          d1_databases: [d1Binding, d1Binding],
          observability: { enabled: true },
        },
      },
    }
    await runNitroConfigHook(nitroConfig)

    expect(mocks.existingQueueConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        queue: { namePrefix: "vitehub-nuxt-" },
      }),
      expect.anything(),
    )
    expect(mocks.existingQueueNitroConfig).toHaveBeenCalledWith({
      development: true,
      nitro: expect.objectContaining({ preset: "cloudflare_module" }),
      projectRoot: `${tmp}/vitehub-nuxt`,
      root: `${tmp}/vitehub-nuxt`,
      serverDirs: [`${tmp}/vitehub-nuxt/custom-server`],
      viteConfig: expect.objectContaining({ queue: { namePrefix: "vitehub-nuxt-" } }),
    })
    expect(mocks.workflowNitroConfig).toHaveBeenCalledWith({
      nitro: expect.objectContaining({ preset: "cloudflare_module" }),
      projectRoot: `${tmp}/vitehub-nuxt`,
      serverDirs: [`${tmp}/vitehub-nuxt/custom-server`],
      transformRegistry: mocks.agentWorkflowRegistryTransform,
    })
    expect(mocks.queueNitroConfig).not.toHaveBeenCalled()
    expect(mocks.existingOwnerConfig).toHaveBeenCalledOnce()
    expect(mocks.agentHook).toHaveBeenCalledWith(
      expect.objectContaining({
        [VITEHUB_GENERATED_ROOT]: `${tmp}/vitehub-nuxt/.nuxt/vitehub`,
        [VITEHUB_SERVER_DIRS]: [`${tmp}/vitehub-nuxt/custom-server`],
      }),
      expect.anything(),
    )
    expect(mocks.sandboxTaskHook).toHaveBeenCalledWith(
      expect.objectContaining({
        [VITEHUB_NITRO_CONFIG_CONTEXT]: true,
        [VITEHUB_PROJECT_ROOT]: `${tmp}/vitehub-nuxt`,
      }),
      expect.anything(),
    )
    expect(mocks.objectHook).toHaveBeenCalledWith(
      expect.objectContaining({
        nitro: expect.objectContaining({ preset: "cloudflare_module" }),
        resolve: {
          alias: {
            "~": `${tmp}/vitehub-nuxt/app`,
            "#vitehub/env/public": `${tmp}/vitehub-nuxt/.vitehub/env/public.mjs`,
            "#vitehub/env/server": `${tmp}/vitehub-nuxt/.vitehub/env/server.mjs`,
            "#vitehub/env/description": `${tmp}/vitehub-nuxt/.vitehub/env/description.mjs`,
          },
        },
        root: `${tmp}/vitehub-nuxt`,
      }),
      {
        command: "serve",
        isPreview: false,
        isSsrBuild: true,
        mode: "development",
      },
    )
    expect(mocks.outputHook).toHaveBeenCalledOnce()
    expect(mocks.envHook).toHaveBeenCalledOnce()
    expect(mocks.useEnvPlugin).toHaveBeenCalledWith(expect.objectContaining({ name: "@vite-hub/env/vite" }))
    expect(nitroConfig).toEqual({
      alias: {
        "cloudflare:email": `${tmp}/vitehub-nuxt/.nuxt/vitehub/cloudflare-email.dev.mjs`,
        "cloudflare:workers": `${tmp}/vitehub-nuxt/.nuxt/vitehub/cloudflare-workers.dev.mjs`,
        "#vitehub/env/description": `${tmp}/vitehub-nuxt/.vitehub/env/description.mjs`,
        "#vitehub/env/public": `${tmp}/vitehub-nuxt/.vitehub/env/public.mjs`,
        "#vitehub/env/server": `${tmp}/vitehub-nuxt/.vitehub/env/server.mjs`,
        "#vitehub/kv/config": `${tmp}/vitehub-nuxt/.vitehub/nuxt/disabled-kv-config.mjs`,
        "@vite-hub/kv/runtime/redis-driver": expect.stringMatching(/[\\/]internal[\\/]disabled-redis-driver\.(?:ts|js)$/),
        "@vite-hub/kv/runtime/upstash-driver": expect.stringMatching(/[\\/]internal[\\/]disabled-upstash-driver\.(?:ts|js)$/),
      },
      cloudflare: {
        wrangler: {
          d1_databases: [d1Binding, d1Binding],
          name: "vitehub-nuxt",
          observability: { enabled: true },
          secrets: { required: ["VITEHUB_TOKEN"] },
        },
      },
      ownerPlugin: true,
      handlers: [{ handler: "server/handler.ts", route: "/api/example" }],
      modules: ["agent-module"],
      noExternals: [viteHubPackages, `${tmp}/vitehub-nuxt/.vitehub`, h3RuntimeRoot],
      preset: "cloudflare_module",
      queues: {
        handlers: [{ handler: "custom-server/queues/email.ts" }],
      },
      replace: {
        __VITEHUB_AGENT_APP_ROOT__: JSON.stringify(`${tmp}/vitehub-nuxt`),
      },
      rollupConfig: {
        plugins: [
          expect.objectContaining({ name: "vite-hub/nitro-cloudflare-workers-dev" }),
          expect.objectContaining({ name: "vite-hub/console-operation-features" }),
          expect.objectContaining({ name: "vite-hub/nitro-optional-peers" }),
          expect.objectContaining({ name: "vite-hub/nitro-h3" }),
          expect.objectContaining({ name: "vitehub-file-url" }),
          expect.objectContaining({ name: "vite-hub/nitro-cache-bypass" }),
          expect.objectContaining({ name: "builtin:vite-import-glob" }),
          expect.objectContaining({ name: "vite-hub/nitro-raw-imports" }),
        ],
      },
      sandbox: true,
      virtual: { "#vitehub/kv/config": "export const hosting = undefined\nexport const kv = false\nexport const loadDatabases = undefined\nexport default { hosting, kv }\n" },
      workflows: true,
    })
  })

  it.each(["cached", "uncached", "prepare"])("checks Agent State on a %s Nuxt build", async (mode) => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-state-warning-"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.stubEnv("VITEHUB_AGENT_STATE_URL", undefined)
    vi.stubEnv("VERCEL", "1")
    onTestFinished(() => {
      vi.unstubAllEnvs()
      warn.mockRestore()
    })
    const owner = hubAgent()
    mocks.vitehub.mockReturnValue([owner])
    const app = createNuxt()
    const serverDir = resolve(root, "server")
    Object.assign(app.nuxt.options, {
      rootDir: root,
      serverDir,
      buildDir: resolve(root, ".nuxt"),
      experimental: { nitroViteEnvironment: false },
      _prepare: mode === "prepare",
    })
    await writeSource(resolve(serverDir, "agents/support.ts"), "export default {}\n")
    await viteHubNuxtModule({ console: false, env: false, host: "vercel" }, app.nuxt)
    await app.runNitroConfigHook({})
    if (mode === "uncached") {
      for (const hook of app.buildBeforeHooks) await hook()
      const configResolvedHook: unknown = owner.configResolved
      const configResolved = configResolvedHook as (config: Record<string, unknown>) => Promise<void>
      await configResolved({ ...app.nuxt.options.vite, root, command: "build", logger: { info: vi.fn(), warn } })
    }
    if (mode !== "prepare") for (const hook of app.nitroBuildBeforeHooks) await hook()
    expect(warn.mock.calls.filter(([message]) => String(message).includes("AGENT_R0893"))).toHaveLength(mode === "prepare" ? 0 : 1)
  })

  it("uses the same Postgres Agent State in routes and the Workflow registry on a Nuxt cache hit", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-postgres-agent-state-"))
    const serverDir = resolve(root, "server")
    const { viteHubPlugins } = await vi.importActual<typeof import("../src/plugins.ts")>("../src/plugins.ts")
    mocks.vitehub.mockImplementation(options => viteHubPlugins(options).filter(plugin => isTestRecord(plugin) && [
      "@vite-hub/agent/vite", "@vite-hub/database/vite", "@vite-hub/workflow/vite", "vite-hub/deployment-host",
    ].includes(String(plugin.name))))
    const app = createNuxt(false)
    Object.assign(app.nuxt.options, { rootDir: root, serverDir, buildDir: resolve(root, ".nuxt"), experimental: { nitroViteEnvironment: false } })
    await writeSource(resolve(serverDir, "agents/support.ts"), "export default {}\n")
    await writeSource(resolve(serverDir, "databases/default.ts"), 'export default defineDatabase({ dialect: "postgresql", driver: "node-postgres", schema: {} })\n')
    await viteHubNuxtModule({ agent: true, console: false, database: true, env: false, host: "node", workflow: true }, app.nuxt)
    await app.runNitroConfigHook({ preset: "node-server" })

    const route = await readFile(resolve(root, ".nuxt/vitehub/agent/chat-webhook-route.ts"), "utf8")
    const registry = await readFile(resolve(root, ".vitehub/nitro/workflow/build-registry.mjs"), "utf8")
    for (const artifact of [route, registry]) {
      expect(artifact).toContain('createDatabaseAgentState({ ...viteHubChatStateOptions, database: "default" })')
      expect(artifact).toContain("process.env.VITEHUB_AGENT_STATE_URL")
      expect(artifact).not.toContain("agent-state.sqlite")
    }
  })

  it("writes primitive deployment env on a Nuxt Nitro-only cache hit", async () => {
    const { viteHubPlugins } = await vi.importActual<typeof import("../src/plugins.ts")>("../src/plugins.ts")
    mocks.vitehub.mockImplementation((options: Parameters<typeof viteHubPlugins>[0]) => viteHubPlugins(options).filter(
      plugin => isTestRecord(plugin) && ["vite-hub/deployment-host", "vite-hub/deployment-output", "@vite-hub/blob/vite"].includes(String(plugin.name)),
    ))
    const { nuxt, resolveNitroConfig } = createNuxt(false)
    Object.assign(nuxt.options, { experimental: { nitroViteEnvironment: false } })
    const outputDir = await tempDirectory(resolve(tmp, "deployment-env-"))
    await viteHubNuxtModule({ host: "node", blob: { driver: "fs" }, env: false, queue: false, rateLimit: false }, nuxt)
    const config = await resolveNitroConfig()
    const compiled: Array<() => Promise<void>> = []
    const nitro = {
      options: { ...config, preset: "node-server", rootDir: nuxt.options.rootDir, commands: {}, output: { dir: outputDir, serverDir: resolve(outputDir, "server") } },
      hooks: { hook: (name: string, callback: () => Promise<void>) => { if (name === "compiled") compiled.push(callback) } },
    }
    for (const module of config.modules as Array<unknown>) {
      if (typeof module === "function") await module(nitro)
    }
    await writeSource(resolve(outputDir, "server/index.mjs"), "export default {}\n")
    for (const callback of compiled) await callback()
    const manifest = JSON.parse(await readFile(resolve(outputDir, "deployment.json"), "utf8"))
    expect(manifest.env).toContainEqual({ names: ["VITEHUB_SECRET"], required: false, secret: true, hasDefault: false, owners: ["blob"] })
  })

  it("binds deployment output to an existing Env plugin selected for replay", async () => {
    const existingEnvPlugin = {
      name: "@vite-hub/env/vite",
      api: { resolveProjectRoot: (root: string) => resolveViteHubProjectRoot(root) },
      config: vi.fn(),
    }
    const { nuxt } = await setUpNuxt({ host: "cloudflare" }, false, [existingEnvPlugin])

    expect(mocks.useEnvPlugin).toHaveBeenCalledWith(existingEnvPlugin)
    expect((nuxt.options.vite.plugins as unknown[]).flat(Infinity)).toContain(existingEnvPlugin)
  })

  it("preserves promised Vite plugins during module setup", async () => {
    const promisedPlugin = Promise.resolve({ name: "promised-vite-plugin" })
    const nestedPromisedPlugin = Promise.resolve({ name: "nested-promised-vite-plugin" })
    const { nuxt } = await setUpNuxt({ host: "node" }, false, [promisedPlugin, [nestedPromisedPlugin]])

    const configuredPlugins = nuxt.options.vite.plugins as unknown[]
    expect(configuredPlugins).toContain(promisedPlugin)
    expect(configuredPlugins.flat(Infinity)).toContain(nestedPromisedPlugin)
  })

  it("replays configured Nuxt Vite options into Nitro hooks", async () => {
    const { nuxt, runNitroConfigHook } = createNuxt()
    Object.assign(nuxt.options.vite, {
      root: `${tmp}/vitehub-nuxt/custom-vite-root`,
      workspace: false,
    })

    await viteHubNuxtModule({ host: "cloudflare" }, nuxt)
    const nitroConfig = {
      replace: {
        __VITEHUB_EXISTING_REPLACEMENT__: "existing",
      },
    }
    await runNitroConfigHook(nitroConfig)

    expect(mocks.agentHook).toHaveBeenCalledWith(
      expect.objectContaining({
        [VITEHUB_PROJECT_ROOT]: `${tmp}/vitehub-nuxt`,
        root: `${tmp}/vitehub-nuxt/custom-vite-root`,
        workspace: false,
      }),
      expect.anything(),
    )
    expect(nitroConfig.replace).toEqual({
      __VITEHUB_AGENT_APP_ROOT__: JSON.stringify(`${tmp}/vitehub-nuxt/custom-vite-root`),
      __VITEHUB_EXISTING_REPLACEMENT__: "existing",
    })
  })

  it("removes Sandbox Console metadata when Nuxt replay disables Sandbox", async () => {
    const development = await setUpNuxt({ console: { auth: false }, host: "cloudflare", sandbox: { tasks: true } }, true, [{
      name: "vite-hub/sandbox-replay",
      config: () => resolvedFeatures({ sandbox: false }),
    }])
    const generated = await developmentConsoleApp(development)
    expect(generated).not.toContain(`"sandbox-tasks"`)
    expect(generated).not.toContain(`"section":"sandbox-tasks"`)
  })

  it("keeps Sandbox Console metadata disabled when replay runs on an unsupported preset", async () => {
    const development = await setUpNuxt({ console: { auth: false }, host: "netlify", sandbox: { tasks: true } }, true)
    const generated = await developmentConsoleApp(development)
    expect(generated).not.toContain(`"sandbox-tasks"`)
    expect(generated).not.toContain(`"section":"sandbox-tasks"`)
  })

  it("turns Sandbox Tasks on for an explicit Vercel provider on the Node host", async () => {
    const development = await setUpNuxt({ console: { auth: false }, host: "node", sandbox: { tasks: { driver: "vercel", runtime: "node22" } } }, true)
    const generated = await developmentConsoleApp(development)
    expect(generated).toContain(`"sandbox-tasks"`)
  })

  it("removes Blob Console metadata when Nuxt replay disables Blob", async () => {
    const development = await setUpNuxt({ blob: { driver: "fs" }, console: { auth: false }, host: "node" }, true, [{
      name: "vite-hub/blob-replay",
      config: () => resolvedFeatures({ blob: false }),
    }])
    const generated = await developmentConsoleApp(development)
    expect(generated).not.toContain(`"blob"`)
    expect(generated).not.toContain("installConsoleBlob")
  })

  it("finalizes deployment output after later ViteHub post hooks", async () => {
    const lateCloudflarePlugin = {
      name: "vite-hub/custom-cloudflare",
      enforce: "post" as const,
      config() {
        return {
          nitro: {
            cloudflare: {
              wrangler: {
                env: { staging: { name: "staging-worker" } },
              },
            },
          },
        }
      },
    }
    const { runNitroConfigHook } = await setUpNuxt({ host: "cloudflare" }, false, [lateCloudflarePlugin])
    await runNitroConfigHook({})

    expect(mocks.outputHook).toHaveBeenCalledWith(
      expect.objectContaining({
        nitro: expect.objectContaining({
          cloudflare: expect.objectContaining({
            wrangler: expect.objectContaining({ env: { staging: { name: "staging-worker" } } }),
          }),
        }),
      }),
      expect.anything(),
    )
  })

  const generatedTypes = { path: resolve(tmp, "vitehub-nuxt/.vitehub/types.d.ts") }
  const serverImportTypes = { path: expect.stringMatching(/\.nuxt\/types\/server-imports\.d\.ts$/) }

  it("adds scoped Workers types to the app and full Workers types to Nitro", async () => {
    const { nuxt, runPrepareTypesHook } = await setUpNuxt({ host: "cloudflare" })

    const appTypes = expect.stringMatching(/cloudflare-app-types\.d\.ts$/)
    const appConfig = { compilerOptions: { paths: { "cloudflare:workers": [appTypes] } } }
    expect(runPrepareTypesHook()).toEqual({
      references: [{ path: appTypes }],
      sharedReferences: [{ path: appTypes }, serverImportTypes],
      serverReferences: [{ path: expect.stringMatching(/cloudflare-types\.d\.ts$/) }, generatedTypes],
      tsConfig: appConfig,
      sharedTsConfig: appConfig,
    })
    for (const typescript of [nuxt.options.nitro.typescript, Reflect.get(nuxt.options, "typescript")]) {
      expect(JSON.stringify(typescript)).not.toMatch(/cloudflare-(?:app-types|types|workers)\.d\.ts/)
    }
  })

  it("declares cloudflare:workers for generated files when the app does not install @cloudflare/workers-types", async () => {
    const installed = vi.mocked(isPackageInstalled).getMockImplementation()!
    vi.mocked(isPackageInstalled).mockImplementation(name => name !== "@cloudflare/workers-types" && installed(name))
    onTestFinished(() => { vi.mocked(isPackageInstalled).mockImplementation(installed) })
    const { runPrepareTypesHook } = await setUpNuxt({ host: "cloudflare" })

    const workers = { path: expect.stringMatching(/cloudflare-workers\.d\.ts$/) }
    expect(runPrepareTypesHook()).toEqual({ references: [workers], sharedReferences: [workers, serverImportTypes], serverReferences: [workers, generatedTypes], tsConfig: {}, sharedTsConfig: {} })
  })

  it("adds no Workers types on another host, and gives the shared project the Nitro auto-import declarations", async () => {
    const { runPrepareTypesHook } = await setUpNuxt({ host: "node" })

    expect(runPrepareTypesHook()).toEqual({ references: [], sharedReferences: [serverImportTypes], serverReferences: [generatedTypes], tsConfig: {}, sharedTsConfig: {} })
  })

  it("loads shared Nitro declarations from the custom types directory", async () => {
    const { nuxt, runPrepareTypesHook } = createNuxt()
    const typesDir = resolve(nuxt.options.rootDir, ".nuxt-types")
    Object.assign(nuxt.options, { typesDir })

    await viteHubNuxtModule({ host: "node" }, nuxt)

    expect(runPrepareTypesHook().sharedReferences).toEqual([{ path: resolve(typesDir, "types/server-imports.d.ts") }])
  })

  it("copies Nitro auto-import aliases after Nitro prepares types and keeps shared overrides", async () => {
    const { nuxt, runPrepareTypesHook } = createNuxt()
    const source = "#internal/server-imports/module-helpers"
    const overridden = "#internal/server-imports/overridden-helpers"
    const paths = {
      [source]: ["../external/node_modules/module-helpers/index.d.ts"],
      [overridden]: ["../external/node_modules/overridden-helpers/index.d.ts"],
      "#imports/server": ["./types/server-imports"],
      "#app": ["../app"],
    }

    await viteHubNuxtModule({ host: "node" }, nuxt)

    const { sharedTsConfig } = runPrepareTypesHook(({ tsConfig, sharedTsConfig }) => {
      tsConfig.compilerOptions = { paths }
      sharedTsConfig.compilerOptions = { paths: { [overridden]: ["../shared/overridden"] } }
    })
    expect(sharedTsConfig.compilerOptions?.paths).toEqual({
      [source]: paths[source],
      [overridden]: ["../shared/overridden"],
      "#imports/server": paths["#imports/server"],
    })
  })

  it.each([
    ["module flag", true, true],
    ["module options", { namePrefix: "app-" }, true],
    ["disabled module", false, false],
    ["unconfigured Queue", undefined, false],
  ] as const)("includes Queue types in Nuxt and Nitro for %s", async (_name, queue, enabled) => {
    const { nuxt } = await setUpNuxt({ host: "cloudflare", queue })

    const include = { tsConfig: { include: ["../.vitehub/types.d.ts", ...(enabled ? ["../.vitehub/queue.d.ts"] : [])] } }
    expect(nuxt.options).toMatchObject({ nitro: { typescript: include }, typescript: include })
  })

  it("exposes materialized Email templates to Nuxt and Nitro on Vercel", async () => {
    mockPlugin("@vite-hub/email/vite", { prepareTypes: vi.fn() })
    const { nuxt, resolveNitroConfig } = await setUpNuxt({ email: true, host: "vercel" })
    const nitroConfig = await resolveNitroConfig()

    const emailTemplates = `${tmp}/vitehub-nuxt/.vitehub/email/templates`
    expect((nuxt.options.alias as Record<string, string>)["#vitehub/emails"]).toBe(emailTemplates)
    expect(
      (nuxt.options as typeof nuxt.options & { nitro: { alias: Record<string, string> } }).nitro.alias[
        "#vitehub/emails"
      ],
    ).toBe(emailTemplates)
    expect((nitroConfig.alias as Record<string, string>)["#vitehub/emails"]).toBe(emailTemplates)
  })

  it("prepares Email template types at setup, and materializes the templates when Nuxt starts the build", async () => {
    const prepareTypes = vi.fn().mockResolvedValue({
      "monthly-recap": `${tmp}/vitehub-nuxt/.vitehub/email/templates/monthly-recap.mjs`,
      "monthly-recap/detail": `${tmp}/vitehub-nuxt/.vitehub/email/templates/monthly-recap~2Fdetail.mjs`,
    })
    mockPlugin("@vite-hub/email/vite", { prepareTypes })
    const { buildBeforeHooks, nuxt } = createNuxt()
    const compilerOptions = { delimiters: ["[[", "]]"] }
    nuxt.options.vite.vue = { template: { compilerOptions } }
    nuxt.options.vite.resolve = { alias: { "@mail": `${tmp}/vitehub-nuxt/custom-server/emails` } }
    const vue = expect.objectContaining({
      alias: expect.objectContaining({ "@mail": `${tmp}/vitehub-nuxt/custom-server/emails` }),
      pluginOptions: { template: { compilerOptions } },
    })

    await viteHubNuxtModule({ email: true, host: "cloudflare" }, nuxt)

    expect(prepareTypes).toHaveBeenCalledExactlyOnceWith({
      materialize: false,
      projectRoot: `${tmp}/vitehub-nuxt`,
      serverDirs: [`${tmp}/vitehub-nuxt/custom-server`],
      vue,
    })
    for (const hook of buildBeforeHooks) await hook()
    expect(prepareTypes).toHaveBeenLastCalledWith({
      materialize: true,
      projectRoot: `${tmp}/vitehub-nuxt`,
      serverDirs: [`${tmp}/vitehub-nuxt/custom-server`],
      vue,
    })
    const emailTemplates = `${tmp}/vitehub-nuxt/.vitehub/email/templates`
    expect((nuxt.options.alias as Record<string, string>)["#vitehub/emails/monthly-recap"]).toBe(
      `${emailTemplates}/monthly-recap.mjs`,
    )
    expect((nuxt.options.alias as Record<string, string>)["#vitehub/emails/monthly-recap/detail"]).toBe(
      `${emailTemplates}/monthly-recap~2Fdetail.mjs`,
    )
    expect((nuxt.options.alias as Record<string, string>)["#vitehub/emails"]).toBe(emailTemplates)
    expect(
      (nuxt.options as typeof nuxt.options & { nitro: { alias: Record<string, string> } }).nitro.alias[
        "#vitehub/emails"
      ],
    ).toBe(emailTemplates)
  })

  it("resolves live-added nested Email templates dynamically during Nuxt development", async () => {
    const prepareTypes = vi.fn().mockResolvedValue({
      monthly: `${tmp}/vitehub-nuxt/.vitehub/email/templates/monthly.mjs`,
    })
    mockPlugin("@vite-hub/email/vite", { prepareTypes })
    const { nuxt, resolveNitroConfig } = await setUpNuxt({ email: true, host: "vercel" }, true)
    const nitroConfig = await resolveNitroConfig()

    expect(nuxt.options.alias).not.toHaveProperty("#vitehub/emails/monthly")
    const rollupConfig = nitroConfig.rollupConfig as {
      plugins: Array<{ name: string; resolveId: (id: string) => string | undefined }>
    }
    const resolver = rollupConfig.plugins.find(plugin => plugin.name === "vite-hub/nuxt-email-templates")
    expect(resolver?.resolveId("#vitehub/emails/monthly/detail")).toBe(
      `${tmp}/vitehub-nuxt/.vitehub/email/templates/monthly~2Fdetail.mjs`,
    )
  })

  it("exposes templates from a directly installed Email plugin", async () => {
    const prepareTypes = vi.fn()
    const { nuxt, resolveNitroConfig } = await setUpNuxt({ host: "cloudflare" }, false, [
      {
        api: { prepareTypes },
        name: "@vite-hub/email/vite",
      },
    ])
    const nitroConfig = await resolveNitroConfig()

    expect(prepareTypes).toHaveBeenCalledWith({
      materialize: false,
      projectRoot: `${tmp}/vitehub-nuxt`,
      serverDirs: [`${tmp}/vitehub-nuxt/custom-server`],
      vue: expect.any(Object),
    })
    const emailTemplates = `${tmp}/vitehub-nuxt/.vitehub/email/templates`
    expect((nuxt.options.alias as Record<string, string>)["#vitehub/emails"]).toBe(emailTemplates)
    expect((nitroConfig.alias as Record<string, string>)["#vitehub/emails"]).toBe(emailTemplates)
  })

  it("exposes Email templates on non-host-specific Nitro presets", async () => {
    const prepareTypes = vi.fn()
    mockPlugin("@vite-hub/email/vite", { prepareTypes })
    const { nuxt, resolveNitroConfig } = await setUpNuxt({ email: { driver: "resend" }, host: "node" })
    const nitroConfig = await resolveNitroConfig()

    expect(prepareTypes).toHaveBeenCalledWith({
      materialize: false,
      projectRoot: `${tmp}/vitehub-nuxt`,
      serverDirs: [`${tmp}/vitehub-nuxt/custom-server`],
      vue: expect.any(Object),
    })
    const emailTemplates = `${tmp}/vitehub-nuxt/.vitehub/email/templates`
    expect((nuxt.options.alias as Record<string, string>)["#vitehub/emails"]).toBe(emailTemplates)
    expect((nitroConfig.alias as Record<string, string>)["#vitehub/emails"]).toBe(emailTemplates)
  })

  it("includes generated types from a configured Env project root", async () => {
    const { nuxt } = await setUpNuxt({ env: { projectRoot: "apps/api" }, host: "node" })

    const tsConfig = {
      exclude: ["../apps/api/.vitehub/data/**/*.d.ts"],
      include: ["../.vitehub/types.d.ts", "../apps/api/.vitehub/**/*.d.ts"],
    }
    expect((nuxt.options as typeof nuxt.options & { typescript: Record<string, unknown> }).typescript).toMatchObject({
      sharedTsConfig: tsConfig,
      tsConfig,
    })
  })

  it("accepts Env declarations under vitehub and installs generated runtime aliases", async () => {
    const { nuxt, runNitroConfigHook } = createNuxt()
    const githubToken = { source: "GITHUB_TOKEN" }

    await viteHubNuxtModule(
      {
        env: {
          projectRoot: "apps/api",
          server: { githubToken },
        },
        host: "node",
      } as never,
      nuxt,
    )

    expect(mocks.vitehub).toHaveBeenCalledWith({
      env: { projectRoot: "apps/api", server: { githubToken } },
      host: "node",
    }, true, {})
    expect(nuxt.options.vite).not.toHaveProperty("env")
    expect(nuxt.options.alias).toMatchObject({
      "#vitehub/env/server": `${tmp}/vitehub-nuxt/apps/api/.vitehub/env/server.mjs`,
    })

    const nitroConfig = { alias: { "#custom": "./custom.mjs" } }
    await runNitroConfigHook(nitroConfig)
    expect(nitroConfig.alias).toMatchObject({
      "#vitehub/env/server": `${tmp}/vitehub-nuxt/apps/api/.vitehub/env/server.mjs`,
      "#custom": "./custom.mjs",
    })
  })

  it("refreshes Console Env inventory after Nuxt Vite config replay", async () => {
    const envPlugin = hubEnv() as unknown as Plugin
    const contribution: Plugin = {
      name: "vite-hub/env-inventory-contribution",
      config: () => ({ root: `${tmp}/vitehub-nuxt`, [VITEHUB_ENV_SERVER]: { replayedToken: env({ secret: true }) } }) as UserConfig,
    }
    const { nuxt, runNitroConfigHook } = await setUpNuxt({ console: { auth: false }, host: "node" }, true, [envPlugin, contribution])
    const descriptionPath = `${tmp}/vitehub-nuxt/.vitehub/env/description.mjs`
    expect(await readFile(descriptionPath, "utf8")).not.toContain("replayedToken")
    await runNitroConfigHook(nitroOptions(nuxt))
    const description = await readFile(descriptionPath, "utf8")
    expect(description).toContain("env.server.replayedToken")
    expect(description).not.toContain("import ")
    expect(await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/console/app-dev.mjs`, "utf8")).toContain("#vitehub/env/description")
  })

  it("prepares Env types before collecting generated declarations", async () => {
    const steps: string[] = []
    const prepareEnvTypes = vi.fn(async () => {
      steps.push("env")
    })
    const prepareTypes = vi.fn(async () => {
      steps.push("types")
    })
    const githubToken = { source: "GITHUB_TOKEN" }
    const resolveDeclarations = vi.fn(() => ({ server: { githubToken } }))
    mocks.vitehub.mockReturnValue([
      {
        api: { prepareTypes: prepareEnvTypes, resolveDeclarations, resolveProjectRoot: (root: string) => root },
        name: "@vite-hub/env/vite",
      },
      {
        api: { prepareTypes },
        name: "vite-hub/types",
      },
    ])
    const { nuxt } = await setUpNuxt({ env: { server: { githubToken } }, host: "node" } as never)

    expect(resolveDeclarations).toHaveBeenCalledWith(nuxt.options.vite)
    expect(prepareEnvTypes).toHaveBeenCalledWith({ server: { githubToken } }, `${tmp}/vitehub-nuxt`, "app")
    expect(steps).toEqual(["env", "types"])
  })

  it("prepares Env files for CLI discovery only after replay", async () => {
    const prepareEnvTypes = vi.fn()
    const githubToken = { source: "GITHUB_TOKEN" }
    mockPlugin("@vite-hub/env/vite", { prepareTypes: prepareEnvTypes, resolveDeclarations: () => ({ server: { githubToken } }), resolveProjectRoot: (root: string) => root })
    const { nuxt, runNitroConfigHook } = createNuxt(true)
    nuxt.options.vitehubCliDiscovery = true

    await viteHubNuxtModule({ env: { server: { githubToken } }, host: "node" } as never, nuxt)

    expect(prepareEnvTypes).not.toHaveBeenCalled()
    await runNitroConfigHook({})
    expect(prepareEnvTypes).toHaveBeenCalledExactlyOnceWith({ server: { githubToken } }, `${tmp}/vitehub-nuxt`, "cli")
  })

  it("removes disabled Email types before collecting generated declarations", async () => {
    const steps: string[] = []
    const cleanupEmailTypes = vi.fn(async () => {
      steps.push("email")
    })
    const prepareTypes = vi.fn(async () => {
      steps.push("types")
    })
    mocks.vitehub.mockReturnValue([
      {
        api: { prepareTypes: cleanupEmailTypes },
        name: "@vite-hub/email/optional-peer-resolver",
      },
      {
        api: { prepareTypes },
        name: "vite-hub/types",
      },
    ])
    await setUpNuxt({ host: "node" } as never)

    expect(cleanupEmailTypes).toHaveBeenCalledWith(`${tmp}/vitehub-nuxt`)
    expect(steps).toEqual(["email", "types"])
  })

  it("registers generated Collection handlers without replacing unrelated handlers", async () => {
    const generated = generatedRoute("meals")
    const prepareSources = vi.fn(async () => [generated])
    mockPlugin("@vite-hub/source/vite", { prepareSources })
    const { runNitroConfigHook } = await setUpNuxt({ host: "node" })
    const existing = { handler: "server/health.ts", method: "get", route: "/api/health" }
    const nitroConfig = { handlers: [existing] }
    await runNitroConfigHook(nitroConfig)

    expect(prepareSources).toHaveBeenCalledWith({
      projectRoot: `${tmp}/vitehub-nuxt`,
      serverDirs: [`${tmp}/vitehub-nuxt/custom-server`],
    })
    expect(nitroConfig.handlers).toEqual([existing, { ...generated, lazy: true }])
  })

  it("restarts Nuxt with the current generated Source handlers", async () => {
    const first = generatedRoute("meals")
    const second = generatedRoute("drinks")
    const third = generatedRoute("snacks")
    let listener: ((handlers: Array<{ handler: string; method: "get"; route: string }>) => Promise<void> | void) | undefined
    const removeListener = vi.fn()
    const onGeneratedHandlersChanged = vi.fn((value: NonNullable<typeof listener>) => {
      listener = value
      return removeListener
    })
    const prepareTypes = vi.fn(async () => {})
    mocks.vitehub.mockReturnValue([
      {
        api: {
          onGeneratedHandlersChanged,
          prepareSources: vi.fn(async () => [first]),
        },
        name: "@vite-hub/source/vite",
      },
      {
        api: { prepareTypes, setPrepareSources: vi.fn() },
        name: "vite-hub/types",
      },
    ])
    const { closeHooks, nuxt, resolveNitroConfig } = await setUpNuxt({ console: false, host: "node" }, true)
    expect(onGeneratedHandlersChanged).toHaveBeenCalledWith(expect.any(Function), {
      handlesHostRestart: true,
      projectRoot: `${tmp}/vitehub-nuxt`,
    })
    nuxt.callHook.mockRejectedValueOnce(new Error("restart failed"))
    await expect(listener?.([second])).rejects.toThrow("restart failed")
    const failedNitroConfig = await resolveNitroConfig()
    expect(failedNitroConfig.handlers).toEqual([{ ...first, lazy: true }])

    await listener?.([second])
    expect(nuxt.callHook).toHaveBeenCalledWith("restart")
    expect(prepareTypes).toHaveBeenLastCalledWith({ projectRoot: `${tmp}/vitehub-nuxt` })
    expect(prepareTypes.mock.invocationCallOrder.at(-1)).toBeLessThan(nuxt.callHook.mock.invocationCallOrder.at(-1)!)

    const nitroConfig = await resolveNitroConfig()
    expect(nitroConfig.handlers).toEqual([{ ...second, lazy: true }])

    let rejectOlderRestart: ((reason?: unknown) => void) | undefined
    const olderRestart = new Promise<void>((_resolve, reject) => {
      rejectOlderRestart = reject
    })
    nuxt.callHook.mockImplementationOnce(() => olderRestart)
    const olderUpdate = listener?.([first])
    const newerUpdate = listener?.([third])
    const olderFailure = expect(olderUpdate).rejects.toThrow("restart failed")
    rejectOlderRestart?.(new Error("restart failed"))
    await olderFailure
    await newerUpdate

    const concurrentNitroConfig = await resolveNitroConfig()
    expect(concurrentNitroConfig.handlers).toEqual([{ ...third, lazy: true }])

    let finishPendingPreparation: (() => void) | undefined
    prepareTypes.mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishPendingPreparation = resolve
    }))
    const callsBeforeClose = nuxt.callHook.mock.calls.length
    const preparationsBeforeClose = prepareTypes.mock.calls.length
    const pendingUpdate = listener?.([first])
    const queuedUpdate = listener?.([second])
    await vi.waitFor(() => expect(prepareTypes).toHaveBeenCalledTimes(preparationsBeforeClose + 1))
    closeHooks.forEach(hook => hook())
    finishPendingPreparation?.()
    await Promise.all([pendingUpdate, queuedUpdate])
    expect(nuxt.callHook).toHaveBeenCalledTimes(callsBeforeClose)
    expect(removeListener).toHaveBeenCalledOnce()
  })

  it("binds type preparation to the selected Source plugin", async () => {
    const defaultPrepareSources = vi.fn(async () => [])
    const selectedPrepareSources = vi.fn(async () => [])
    const setPrepareSources = vi.fn()
    mocks.vitehub.mockReturnValue([
      {
        api: { prepareSources: defaultPrepareSources },
        name: "@vite-hub/source/vite",
      },
      {
        api: { prepareTypes: vi.fn(), setPrepareSources },
        name: "vite-hub/types",
      },
    ])
    const selectedSource = {
      api: { prepareSources: selectedPrepareSources },
      name: "@vite-hub/source/vite",
    }
    const { nuxt } = await setUpNuxt({ host: "node" }, false, [selectedSource])

    expect(selectedPrepareSources).toHaveBeenCalledWith({
      projectRoot: `${tmp}/vitehub-nuxt`,
      serverDirs: [`${tmp}/vitehub-nuxt/custom-server`],
    })
    expect(defaultPrepareSources).not.toHaveBeenCalled()
    expect(setPrepareSources).toHaveBeenCalledWith(selectedPrepareSources)
    const configuredPlugins = nuxt.options.vite.plugins as Plugin[]
    expect(configuredPlugins.indexOf(selectedSource)).toBeLessThan(
      configuredPlugins.findIndex(plugin => plugin.name === "vite-hub/types"),
    )
  })

  it("rejects handlers that bypass a generated Collection route", async () => {
    const generated = generatedRoute("meals")
    mockPlugin("@vite-hub/source/vite", { prepareSources: vi.fn(async () => [generated]) })
    const { runNitroConfigHook } = await setUpNuxt({ host: "node" })

    await expect(
      runNitroConfigHook({
        handlers: [{ handler: "server/api/meals.get.ts", method: "get", route: "/api/meals" }],
      }),
    ).rejects.toThrow('Generated Collection route "/api/meals" conflicts with an existing GET handler')
  })

  it("rejects scanned server routes that bypass a generated Collection route", async () => {
    const generated = generatedRoute("meals")
    mockPlugin("@vite-hub/source/vite", { prepareSources: vi.fn(async () => [generated]) })
    const { resolveNitroConfig } = await setUpNuxt({ host: "node" })
    const nitroConfig = await resolveNitroConfig()

    const modules = nitroConfig.modules as Array<{
      name?: string
      setup?: (nitro: {
        hooks: { hook: (name: "build:before", callback: () => void) => void }
        scannedHandlers: Array<{ method?: string; route?: string }>
      }) => void
    }>
    const guard = modules.find(module => module.name === "vite-hub/generated-route-guard")
    let checkRoutes = () => {}
    guard?.setup?.({
      hooks: {
        hook(_name, callback) {
          checkRoutes = callback
        },
      },
      scannedHandlers: [{ route: "/api/meals" }],
    })

    expect(checkRoutes).toThrow('Generated Collection route "/api/meals" conflicts with an existing GET handler')
  })

  it("derives Env aliases from an existing Env Vite plugin", async () => {
    const envPlugin = {
      name: "@vite-hub/env/vite",
      api: {
        resolveProjectRoot: (root: string) => resolve(root, "packages/config"),
      },
    }
    const { nuxt } = await setUpNuxt({ host: "node" }, false, [envPlugin])

    expect(nuxt.options.alias).toMatchObject({
      "#vitehub/env/server": `${tmp}/vitehub-nuxt/packages/config/.vitehub/env/server.mjs`,
    })
  })

  it("keeps Env runtime aliases disabled", async () => {
    const { nuxt } = await setUpNuxt({ env: false, host: "node" })

    const alias = nuxt.options.alias as Record<string, string>
    expect(alias).not.toHaveProperty("#vitehub/env/server")
  })

  it("includes generated types from every configured integration project root", async () => {
    const { nuxt } = await setUpNuxt({
        channels: { projectRoot: "apps/api" },
        env: { projectRoot: "packages/config" },
        host: "node",
      })

    expect((nuxt.options as typeof nuxt.options & { typescript: Record<string, unknown> }).typescript).toMatchObject({
      tsConfig: {
        exclude: ["../apps/api/.vitehub/data/**/*.d.ts", "../packages/config/.vitehub/data/**/*.d.ts"],
        include: ["../.vitehub/types.d.ts", "../apps/api/.vitehub/**/*.d.ts", "../packages/config/.vitehub/**/*.d.ts"],
      },
    })
  })

  it("resolves generated type roots from the Nuxt project root", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options.vite, { root: "app" })
    await writeSource(`${tmp}/vitehub-nuxt/app/package.json`, `${JSON.stringify({ name: "vitehub-app" })}\n`)

    await viteHubNuxtModule({ env: { projectRoot: "packages/config" }, host: "node" }, nuxt)

    expect((nuxt.options as typeof nuxt.options & { typescript: Record<string, unknown> }).typescript).toMatchObject({
      tsConfig: {
        exclude: ["../app/packages/config/.vitehub/data/**/*.d.ts"],
        include: ["../.vitehub/types.d.ts", "../app/packages/config/.vitehub/**/*.d.ts"],
      },
    })
  })

  it("resolves Database generated types from the Nuxt root", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options.vite, { root: "app" })
    await writeSource(`${tmp}/vitehub-nuxt/app/package.json`, `${JSON.stringify({ name: "vitehub-app" })}\n`)

    await viteHubNuxtModule({ database: { projectRoot: "packages/db" }, host: "node" }, nuxt)

    expect((nuxt.options as typeof nuxt.options & { typescript: Record<string, unknown> }).typescript).toMatchObject({
      tsConfig: {
        exclude: ["../packages/db/.vitehub/data/**/*.d.ts"],
        include: ["../.vitehub/types.d.ts", "../packages/db/.vitehub/**/*.d.ts"],
      },
    })
  })

  it("ignores a Database project root in a top-level Nuxt `database` key", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, {
      database: { projectRoot: "packages/db" },
    })

    await viteHubNuxtModule({ database: true, host: "node" }, nuxt)

    const { tsConfig } = (nuxt.options as typeof nuxt.options & { typescript: { tsConfig: { exclude?: string[], include?: string[] } } }).typescript
    expect([...tsConfig.exclude ?? [], ...tsConfig.include ?? []].join("\n")).not.toContain("packages/db")
  })

  it("imports the Database runtime of the generated Nuxt middleware by path", async () => {
    const { nuxt, resolveNitroConfig } = createNuxt()
    Object.assign(nuxt.options.vite, {
      root: `${tmp}/vitehub-nuxt/custom-vite-root`,
    })

    await viteHubNuxtModule(
      { database: { databaseId: "content-id", databaseName: "content" }, host: "cloudflare" },
      nuxt,
    )
    const nitroConfig = await resolveNitroConfig()

    expect((nuxt.options.vite.plugins as unknown[]).flat(Infinity)).toContainEqual(
      expect.objectContaining({ name: "@vite-hub/database/vite" }),
    )
    expect(nitroConfig).toMatchObject({
      alias: {
        "@vite-hub/database/runtime/registry": `${tmp}/vitehub-nuxt/.vitehub/database/cloudflare-runtime.mjs`,
      },
    })
    expect(nitroConfig).not.toHaveProperty("alias.@vite-hub/database/runtime/state")
    const middleware = await readFile(`${tmp}/vitehub-nuxt/.vitehub/nitro/database/middleware.ts`, "utf8")
    expect(middleware).toContain(`from ${JSON.stringify(fileURLToPath(import.meta.resolve("@vite-hub/database/runtime/state")))}`)
  })

  it("installs the Auth Vue and server runtime integration through module options", async () => {
    const { nitroConfigHooks, nuxt, vueImports } = await setUpNuxt({ auth: true, host: "cloudflare" })

    const options = nuxt.options as typeof nuxt.options & {
      nitro: { alias: Record<string, string>; plugins: string[] }
    }
    expect((await vueImports()).filter(entry => entry.from === "vite-hub/auth/vue").map(entry => entry.name)).toEqual([
      "useAbility",
      "useAuthClient",
      "useUserSession",
    ])
    expect(options.nitro.alias["#vitehub/env/server"]).toBe(`${tmp}/vitehub-nuxt/.vitehub/env/server.mjs`)
    expect(options.nitro.alias["#vitehub/env/description"]).toBe(`${tmp}/vitehub-nuxt/.vitehub/env/description.mjs`)
    expect(options.nitro.plugins).toHaveLength(1)
    expect(options.nitro.plugins[0]).toMatch(/\/runtime\/nuxt\.js$/)
    expect(nitroConfigHooks).toHaveLength(1)
  })

  it("auto-imports the server helpers of every enabled feature after Nuxt's own entries", async () => {
    const { nuxt, runNitroConfigHook } = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ blob: true, database: true, kv: true, host: "node", queue: true, rateLimit: true, schedule: true }, nuxt)

    const config: Record<string, unknown> = { imports: { autoImport: true, imports: [{ from: "#app", name: "useAppConfig" }] } }
    await runNitroConfigHook(config)

    const names = (from: string, ...list: string[]) => list.map(name => ({ from, name, priority: -1 }))
    expect(config).toHaveProperty("imports.imports", [
      { from: "#app", name: "useAppConfig" },
      ...names("vite-hub/blob", "blob"),
      ...names("vite-hub/database", "db", "schema", "useDatabase"),
      ...names("vite-hub/env", "checkServiceToken", "requireServiceToken", "useServerEnv", "verifyWebhook"),
      ...names("vite-hub/kv", "kv"),
      ...names("vite-hub/queue", "defineQueue", "useQueue"),
      ...names("vite-hub/rate-limit", "checkRateLimit", "peekRateLimit", "requireRateLimit", "resetRateLimit", "useRateLimit"),
      ...names("vite-hub/schedule", "useSchedule"),
      ...names("vite-hub/source", "useSource"),
    ])
  })

  it("auto-imports Quotas only with server/quotas.ts and the Database, and restarts the dev server when the file comes or goes", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-quotas-"))
    await mkdir(resolve(root, "server"))
    const setup = async (options: Parameters<typeof viteHubNuxtModule>[0]) => {
      const app = serverAutoImports(createNuxt(true))
      Object.assign(app.nuxt.options, { rootDir: root, serverDir: resolve(root, "server") })
      await viteHubNuxtModule({ env: false, host: "node", ...options }, app.nuxt)
      const config: { imports: { imports: { from: string, name: string }[] } } = { imports: { imports: [] } }
      await app.runNitroConfigHook(config)
      return { app, quotas: config.imports.imports.filter(entry => entry.from === "vite-hub/quotas").map(entry => entry.name) }
    }
    const definition = resolve(root, "server/quotas.ts")

    const withoutDefinition = await setup({ database: true })
    expect(withoutDefinition.quotas).toEqual([])
    await withoutDefinition.app.runBuilderWatchHook(resolve(root, "server/api/todos.ts"), "add")
    expect(withoutDefinition.app.nuxt.callHook).not.toHaveBeenCalledWith("restart")
    await writeFile(definition, "export default defineQuotas({ limits: { runs: 10 } })\n")
    await withoutDefinition.app.runBuilderWatchHook(definition, "add")
    expect(withoutDefinition.app.nuxt.callHook).toHaveBeenCalledWith("restart")

    expect((await setup({ database: false })).quotas).toEqual([])
    const withDefinition = await setup({ database: true })
    expect(withDefinition.quotas).toEqual(["defineQuotas", "quotas"])
    await rm(definition)
    await withDefinition.app.runBuilderWatchHook(definition, "unlink")
    expect(withDefinition.app.nuxt.callHook).toHaveBeenCalledWith("restart")
  })

  it("auto-imports Source and the server helpers of enabled features", async () => {
    const kvOnly = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ env: false, kv: true, host: "node" }, kvOnly.nuxt)
    const kvConfig: Record<string, unknown> = { imports: { imports: [] } }
    await kvOnly.runNitroConfigHook(kvConfig)
    expect(kvConfig).toHaveProperty("imports.imports", [
      { from: "vite-hub/kv", name: "kv", priority: -1 },
      { from: "vite-hub/source", name: "useSource", priority: -1 },
    ])

    const defaults = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ host: "node" }, defaults.nuxt)
    const defaultConfig: Record<string, unknown> = { imports: { imports: [] } }
    await defaults.runNitroConfigHook(defaultConfig)
    expect(defaultConfig).toHaveProperty("imports.imports", [
      { from: "vite-hub/env", name: "checkServiceToken", priority: -1 },
      { from: "vite-hub/env", name: "requireServiceToken", priority: -1 },
      { from: "vite-hub/env", name: "useServerEnv", priority: -1 },
      { from: "vite-hub/env", name: "verifyWebhook", priority: -1 },
      { from: "vite-hub/source", name: "useSource", priority: -1 },
    ])

    const netlify = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ env: false, host: "netlify", queue: true }, netlify.nuxt)
    const netlifyConfig: Record<string, unknown> = { imports: { imports: [] } }
    await netlify.runNitroConfigHook(netlifyConfig)
    expect(netlifyConfig).toHaveProperty("imports.imports", [
      ...["defineQueue", "useQueue"].map(name => ({ from: "vite-hub/queue", name, priority: -1 })),
      { from: "vite-hub/source", name: "useSource", priority: -1 },
    ])
  })

  it("auto-imports payments only when the app has server/payments.ts, and restarts the dev server when the file comes or goes", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-payments-"))
    await mkdir(resolve(root, "server"))
    const setup = async (dev: boolean) => {
      const app = serverAutoImports(createNuxt(dev))
      Object.assign(app.nuxt.options, { rootDir: root, serverDir: resolve(root, "server") })
      await viteHubNuxtModule({ env: false, host: "node" }, app.nuxt)
      const config: { imports: { imports: { from: string, name: string }[] } } = { imports: { imports: [] } }
      await app.runNitroConfigHook(config)
      return { app, payments: config.imports.imports.filter(entry => entry.name === "payments") }
    }
    const entry = resolve(root, "server/payments.ts")

    const withoutEntry = await setup(true)
    expect(withoutEntry.payments).toEqual([])
    await withoutEntry.app.runBuilderWatchHook(resolve(root, "server/api/todos.ts"), "add")
    expect(withoutEntry.app.nuxt.callHook).not.toHaveBeenCalledWith("restart")
    await writeFile(entry, "export default definePayments({ provider: stripe(), onPaid() {} })\n")
    await withoutEntry.app.runBuilderWatchHook(entry, "add")
    expect(withoutEntry.app.nuxt.callHook).toHaveBeenCalledWith("restart")

    const withEntry = await setup(true)
    expect(withEntry.payments).toEqual([expect.objectContaining({ from: "vite-hub/payments", name: "payments" })])
    await rm(entry)
    await withEntry.app.runBuilderWatchHook(entry, "unlink")
    expect(withEntry.app.nuxt.callHook).toHaveBeenCalledWith("restart")
  })

  it("auto-imports useSearch only when the app has an index in server/search/, and restarts the dev server when it comes or goes", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-search-"))
    await mkdir(resolve(root, "server/search"), { recursive: true })
    const setup = async () => {
      const app = serverAutoImports(createNuxt(true))
      Object.assign(app.nuxt.options, { rootDir: root, serverDir: resolve(root, "server") })
      await viteHubNuxtModule({ env: false, host: "node" }, app.nuxt)
      const config: { imports: { imports: { from: string, name: string }[] } } = { imports: { imports: [] } }
      await app.runNitroConfigHook(config)
      return { app, search: config.imports.imports.filter(entry => entry.from === "vite-hub/search") }
    }
    const index = resolve(root, "server/search/posts.ts")

    const withoutIndex = await setup()
    expect(withoutIndex.search).toEqual([])
    await withoutIndex.app.runBuilderWatchHook(resolve(root, "server/api/posts.ts"), "add")
    expect(withoutIndex.app.nuxt.callHook).not.toHaveBeenCalledWith("restart")
    await writeFile(index, "export default defineSearch({ fields: ['title'], rows: () => [] })\n")
    await withoutIndex.app.runBuilderWatchHook(index, "add")
    expect(withoutIndex.app.nuxt.callHook).toHaveBeenCalledWith("restart")

    const withIndex = await setup()
    expect(withIndex.search).toEqual([expect.objectContaining({ from: "vite-hub/search", name: "useSearch" })])
    await rm(index)
    await withIndex.app.runBuilderWatchHook(index, "unlink")
    expect(withIndex.app.nuxt.callHook).toHaveBeenCalledWith("restart")
  })

  it.each([
    { host: "cloudflare", agent: true, workflow: undefined, enabled: false },
    { host: "node", agent: true, workflow: undefined, enabled: false },
    { host: "vercel", agent: true, workflow: undefined, enabled: false },
    { host: "netlify", agent: true, workflow: undefined, enabled: false },
    { host: "cloudflare", agent: true, workflow: true, enabled: true },
    { host: "cloudflare", agent: false, workflow: undefined, enabled: false },
    { host: "cloudflare", agent: false, workflow: true, enabled: true },
  ] as const)("selects server imports for effective Workflow enablement: %j", async ({ host, agent, workflow, enabled }) => {
    const { nuxt, runNitroConfigHook } = serverAutoImports(createNuxt())
    Object.assign(nuxt.options, { vitehub: { agent } })
    await viteHubNuxtModule({ env: false, host, workflow }, nuxt)

    const config: { imports: { imports: { from: string, name: string }[] } } = { imports: { imports: [] } }
    await runNitroConfigHook(config)
    expect(config.imports.imports.filter(entry => entry.from === "vite-hub/workflow").map(entry => entry.name)).toEqual(
      enabled ? ["useWorkflow"] : [],
    )
  })

  it.each([false, true])("auto-imports I18n server helpers from inline or Nuxt module options: %s", async (inline) => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-i18n-"))
    for (const [name, manifest] of [
      ["nuxt", { name: "nuxt", dependencies: { "@nuxt/nitro-server": "5.0.0" } }],
      ["@nuxt/nitro-server", { name: "@nuxt/nitro-server", dependencies: { nitro: "3.0.261102-rc" } }],
      ["nitro", { name: "nitro", version: "3.0.261102-rc" }],
    ] as const) {
      const directory = resolve(root, "node_modules", name)
      await writeSource(resolve(directory, "package.json"), JSON.stringify(manifest))
    }
    const { nuxt, runNitroConfigHook } = serverAutoImports(createNuxt())
    nuxt.options.rootDir = root
    nuxt.options.buildDir = resolve(root, ".nuxt")
    nuxt.options.serverDir = resolve(root, "server")
    const i18n = { locales: ["en", "es"], workspace: "translations" }
    if (!inline) Object.assign(nuxt.options, { vitehub: { i18n } })
    await viteHubNuxtModule({ env: false, host: "node", ...inline ? { i18n } : {} }, nuxt)

    const config: Record<string, unknown> = { imports: { imports: [] } }
    await runNitroConfigHook(config)
    expect(config).toHaveProperty("imports.imports", [
      { from: "vite-hub/i18n/server", name: "getRequestI18n", priority: -1 },
      { from: "vite-hub/i18n/server", name: "useTranslations", priority: -1 },
      { from: "vite-hub/source", name: "useSource", priority: -1 },
    ])
  })

  it("merges inline module options into the vitehub key per leaf", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, {
      vitehub: {
        kv: { driver: "redis", url: "env:REDIS_URL" },
        queue: { namePrefix: "app" },
        cache: true,
        realtime: true,
        i18n: { locales: ["en", "es"], workspace: "translations" },
      },
    })
    await viteHubNuxtModule({
      env: false,
      host: "node",
      kv: true,
      queue: false,
      cache: { driver: "fs-lite", base: "cache" },
      i18n: { locales: ["en", "fr"] },
    }, nuxt)

    expect(mocks.vitehub.mock.calls.at(-1)?.[0]).toMatchObject({
      kv: { driver: "redis", url: "env:REDIS_URL" },
      queue: false,
      cache: { driver: "fs-lite", base: "cache" },
      realtime: true,
      i18n: { locales: ["en", "fr"], workspace: "translations" },
    })
  })

  it("rejects an inline `true` for Env even when the app configures Env with an object", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, { vitehub: { env: {} } })
    const inline = { host: "node", ["env"]: true } as unknown as Parameters<typeof viteHubNuxtModule>[0]
    await expect(viteHubNuxtModule(inline, nuxt)).rejects.toMatchObject({
      code: "VITE_HUB_INVALID_OPTION",
      message: expect.stringContaining("must be `false` or an object of options"),
    })
  })

  it.each([
    ["observability.logs", { observability: { logs: false } }],
    ["logs.evlog", { logs: { evlog: { enabled: false } } }],
    ["cloudflare.secretsFile", { cloudflare: { vars: true, secretsFile: ".env" } }],
  ])("rejects the nested option `%s` in Nuxt config", async (key, vitehub) => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, { vitehub })
    await expect(viteHubNuxtModule({ host: "node" }, nuxt)).rejects.toMatchObject({
      code: "VITE_HUB_UNKNOWN_OPTION",
      message: expect.stringContaining(`\`${key}\` in the \`vitehub\` options of nuxt.config.ts is not a ViteHub option.`),
    })
  })

  it("lets an inline `true` replace a nested option that is an object", async () => {
    const { nuxt } = createNuxt()
    const declaration = { default: false }
    Object.assign(nuxt.options, { vitehub: { env: { define: { FEATURE_ENABLED: declaration }, server: { FLAG: declaration } } } })
    await viteHubNuxtModule({ host: "node", env: { define: { FEATURE_ENABLED: true }, server: { FLAG: true } } } as Parameters<typeof viteHubNuxtModule>[0], nuxt)

    expect(mocks.vitehub.mock.calls.at(-1)?.[0]).toMatchObject({ env: { define: { FEATURE_ENABLED: true }, server: { FLAG: true } } })
  })

  it("reads feature switches from the Nuxt module options", async () => {
    const { nuxt, runNitroConfigHook } = serverAutoImports(createNuxt())
    Object.assign(nuxt.options, { vitehub: { kv: {}, rateLimit: {} } })
    await viteHubNuxtModule({ env: false, host: "node" }, nuxt)

    const config: Record<string, unknown> = { imports: { imports: [] } }
    await runNitroConfigHook(config)
    expect(config).toHaveProperty("imports.imports", expect.arrayContaining([
      { from: "vite-hub/kv", name: "kv", priority: -1 },
      { from: "vite-hub/rate-limit", name: "requireRateLimit", priority: -1 },
    ]))
  })

  it("adds no server auto-imports when the app turns Nuxt auto-imports off", async () => {
    const autoImportOff = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ kv: true, host: "node", queue: true }, autoImportOff.nuxt)
    const autoImportOffConfig: Record<string, unknown> = { imports: { autoImport: false, imports: [] } }
    await autoImportOff.runNitroConfigHook(autoImportOffConfig)
    expect(autoImportOffConfig).toHaveProperty("imports.imports", [])

    const nitroImportsOff = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ blob: true, kv: true, host: "node" }, nitroImportsOff.nuxt)
    const nitroImportsOffConfig: Record<string, unknown> = { imports: false }
    await nitroImportsOff.runNitroConfigHook(nitroImportsOffConfig)
    expect(nitroImportsOffConfig.imports).toBe(false)

    const unset = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ kv: true, host: "node" }, unset.nuxt)
    const unsetConfig = await unset.resolveNitroConfig()
    expect(unsetConfig).not.toHaveProperty("imports")
  })

  it.each([
    ["no switch", {}, false],
    ["experimental.nitroAutoImports", { experimental: { nitroAutoImports: true } }, true],
    ["nitroLegacy: true", { nitroLegacy: true }, true],
    ["nitroLegacy without imports: false", { nitroLegacy: { h3: false } }, true],
    ["nitroLegacy with imports: false", { nitroLegacy: { imports: false } }, false],
  ])("adds server auto-imports only when Nuxt server auto-imports are on: %s", async (_, options, enabled) => {
    const { nuxt, runNitroConfigHook } = createNuxt()
    Object.assign(nuxt.options, options)
    await viteHubNuxtModule({ env: false, kv: true, host: "node" }, nuxt)

    const config: Record<string, unknown> = { imports: { imports: [] } }
    await runNitroConfigHook(config)
    expect(config).toHaveProperty("imports.imports", enabled
      ? [{ from: "vite-hub/kv", name: "kv", priority: -1 }, { from: "vite-hub/source", name: "useSource", priority: -1 }]
      : [])
  })

  it("keeps a server auto-import name that another source already configures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { nuxt, runNitroConfigHook } = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ env: false, kv: true, host: "node", queue: true }, nuxt)

    const config: Record<string, unknown> = {
      imports: {
        imports: [{ from: "~/server/utils/kv", name: "kv" }],
        presets: [{ from: "custom-queue", imports: ["defineQueue", ["enqueue", "useQueue"]] }],
      },
    }
    await runNitroConfigHook(config)

    expect(config).toHaveProperty("imports.imports", [
      { from: "~/server/utils/kv", name: "kv" },
      { from: "vite-hub/kv", name: "kv", priority: -1, disabled: true },
      { from: "vite-hub/queue", name: "defineQueue", priority: -1, disabled: true },
      { from: "vite-hub/queue", name: "useQueue", priority: -1, disabled: true },
      { from: "vite-hub/source", name: "useSource", priority: -1 },
    ])
    expect(warn.mock.calls.map(([message]) => String(message)).filter(message => message.includes("auto-import")).map(message => message.split(" already")[0])).toEqual([
      "[vitehub] ~/server/utils/kv",
      "[vitehub] custom-queue",
      "[vitehub] custom-queue",
    ])
    warn.mockRestore()
  })

  it("registers each server auto-import once when Nuxt replays the Nitro config", async () => {
    const { nuxt, runNitroConfigHook } = serverAutoImports(createNuxt())
    await viteHubNuxtModule({ env: false, kv: true, host: "node" }, nuxt)

    const config: Record<string, unknown> = { imports: { imports: [] } }
    await runNitroConfigHook(config)
    await runNitroConfigHook(config)
    expect(config).toHaveProperty("imports.imports", [
      { from: "vite-hub/kv", name: "kv", priority: -1 },
      { from: "vite-hub/source", name: "useSource", priority: -1 },
    ])
  })

  const localSyncImports = ["useAdjacentQueries", "useDelivery", "useDraft", "createLocalCache"].map(name => ({ from: "vite-hub/sync/vue", name }))

  it("auto-imports Agent Vue clients only when Agent Definitions are enabled", async () => {
    const { vueImports } = await setUpNuxt({ agent: true, host: "cloudflare" })

    expect(await vueImports()).toEqual([
      { from: "vite-hub/agent/vue", name: "useAgent" },
      { from: "vite-hub/agent/vue", name: "useAgentInvocation" },
      { from: "vite-hub/agent/vue", name: "useAgentInvocations" },
      { from: "vite-hub/agent/vue", name: "useChat" },
      { from: "vite-hub/source/client", name: "useCollection" },
      { from: "vite-hub/choices/vue", name: "useChoices" },
      { from: "vite-hub/compress/vue", name: "useUrlState" },
      { from: "vite-hub/forms/vue", name: "useFormAction" },
      { from: "vite-hub/forms/formisch", name: "useFormSubmit" },
      { from: "vite-hub/device/vue", name: "useStoredData" },
      { from: "vite-hub/device/vue", name: "useStoredFetch" },
      { from: "vite-hub/device", name: "setDeviceAccount" },
      { from: "vite-hub/device", name: "clearDevice" },
      { from: "vite-hub/device", name: "inspectDevice" },
      ...localSyncImports,
    ])
  })

  it("prebundles the Agent Vue client and preserves configured optimizer entries", async () => {
    const enabled = createNuxt(true)
    enabled.nuxt.options.vite.optimizeDeps = { include: ["consumer-client"] }
    await viteHubNuxtModule({ agent: true, host: "node" }, enabled.nuxt)
    expect(enabled.nuxt.options.vite.optimizeDeps.include).toEqual(["consumer-client", "vite-hub/agent/vue"])

    const existing = createNuxt(true)
    existing.nuxt.options.vite.optimizeDeps = { include: ["vite-hub/agent/vue"] }
    await viteHubNuxtModule({ agent: true, host: "node" }, existing.nuxt)
    expect(existing.nuxt.options.vite.optimizeDeps.include).toEqual(["vite-hub/agent/vue"])

    const disabled = createNuxt(true)
    disabled.nuxt.options.vite.optimizeDeps = { include: ["consumer-client"] }
    await viteHubNuxtModule({ host: "node" }, disabled.nuxt)
    expect(disabled.nuxt.options.vite.optimizeDeps.include).toEqual(["consumer-client"])
  })

  it("prebundles the Realtime Vue client and one shared Yjs with the editor packages of the app", async () => {
    const enabled = createNuxt(true)
    enabled.nuxt.options.vite.optimizeDeps = { include: ["@tiptap/vue-3"] }
    await viteHubNuxtModule({ host: "node", realtime: true }, enabled.nuxt)
    expect(enabled.nuxt.options.vite.optimizeDeps.include).toEqual(["@tiptap/vue-3", "vite-hub/realtime/vue", "@vite-hub/realtime > yjs"])

    const disabled = await setUpNuxt({ host: "node" }, true)
    expect(disabled.nuxt.options.vite.optimizeDeps?.include ?? []).not.toContain("vite-hub/realtime/vue")
  })

  it("auto-imports the Blob upload composables only when Blob is enabled", async () => {
    const withBlob = createNuxt()
    const withoutBlob = createNuxt()

    await viteHubNuxtModule({ blob: true, host: "node" }, withBlob.nuxt)
    await viteHubNuxtModule({ host: "node" }, withoutBlob.nuxt)

    expect(await withBlob.vueImports()).toEqual([
      { from: "vite-hub/source/client", name: "useCollection" },
      { from: "vite-hub/choices/vue", name: "useChoices" },
      { from: "vite-hub/compress/vue", name: "useUrlState" },
      { from: "vite-hub/forms/vue", name: "useFormAction" },
      { from: "vite-hub/forms/formisch", name: "useFormSubmit" },
      { from: "vite-hub/device/vue", name: "useStoredData" },
      { from: "vite-hub/device/vue", name: "useStoredFetch" },
      { from: "vite-hub/device", name: "setDeviceAccount" },
      { from: "vite-hub/device", name: "clearDevice" },
      { from: "vite-hub/device", name: "inspectDevice" },
      ...localSyncImports,
      { from: "vite-hub/blob/vue", name: "useMultipartUpload" },
      { from: "vite-hub/blob/vue", name: "useUpload" },
    ])
    expect(await withoutBlob.vueImports()).toEqual([{ from: "vite-hub/source/client", name: "useCollection" }, { from: "vite-hub/choices/vue", name: "useChoices" }, { from: "vite-hub/compress/vue", name: "useUrlState" }, { from: "vite-hub/forms/vue", name: "useFormAction" }, { from: "vite-hub/forms/formisch", name: "useFormSubmit" }, { from: "vite-hub/device/vue", name: "useStoredData" }, { from: "vite-hub/device/vue", name: "useStoredFetch" }, { from: "vite-hub/device", name: "setDeviceAccount" }, { from: "vite-hub/device", name: "clearDevice" }, { from: "vite-hub/device", name: "inspectDevice" }, ...localSyncImports])
  })

  describe("WebContainer", () => {
    it("sends the isolation headers on the routes and loads a new document across them", async () => {
      const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-web-container-"))
      const { nuxt, runNitroConfigHook } = createNuxt(false)
      nuxt.options.rootDir = root
      const { webContainerHeaders, webContainerVitePlugin } = await import("@vite-hub/web-container/vite")
      mocks.vitehub.mockReturnValue([webContainerVitePlugin({ routes: ["/play/**"] })])
      await viteHubNuxtModule({ host: "node", webContainer: { routes: ["/play/**"] } }, nuxt)
      expect(mocks.vitehub.mock.calls.at(-1)?.[0]).toMatchObject({ webContainer: { routes: ["/play/**"] } })
      const config: Record<string, unknown> = { routeRules: { "/api/**": { cors: true } } }
      await runNitroConfigHook(config)
      expect(config.routeRules).toMatchObject({
        "/api/**": { cors: true },
        "/play": { headers: webContainerHeaders },
        "/play/**": { headers: webContainerHeaders },
      })

      const src = resolve(root, ".vitehub/web-container/nuxt-boundary.mjs")
      expect(nuxt.options.plugins).toContainEqual({ src, mode: "client" })
      const middleware: { current?: (to: { path: string, fullPath: string }, from: { path: string, matched: unknown[] }) => unknown } = {}
      vi.doMock("#imports", () => ({
        addRouteMiddleware: (_name: string, handler: typeof middleware.current, options: { global?: boolean }) => {
          if (options.global) middleware.current = handler
        },
        defineNuxtPlugin: <T>(plugin: T) => plugin,
        navigateTo: (path: string, options: { external?: boolean }) => ({ path, external: options.external }),
        useRouter: () => router,
      }))
      const { createMemoryHistory, createRouter } = await import("vue-router")
      const router = createRouter({ history: createMemoryHistory("/portal/"), routes: [{ path: "/:path(.*)*", component: {} }] })
      vi.doMock("vite-hub/web-container", async () => ({ matchesWebContainerRoute: (await import("@vite-hub/web-container")).matchesWebContainerRoute }))
      const copy = await mkdtemp(resolve(import.meta.dirname, ".web-container-plugin-"))
      try {
        await writeFile(resolve(copy, "plugin.mjs"), await readFile(src, "utf8"))
        const { default: plugin } = await import(pathToFileURL(resolve(copy, "plugin.mjs")).href) as { default: { setup: () => void } }
        plugin.setup()
      }
      finally {
        await rm(copy, { recursive: true, force: true })
        vi.doUnmock("#imports")
        vi.doUnmock("vite-hub/web-container")
      }
      const navigate = (from: string, to: string, first = false) => middleware.current!(router.resolve(`${to}?x=1#target`), { path: from, matched: first ? [] : [{}] })
      expect(navigate("/docs", "/play/editor")).toEqual({ path: "/portal/play/editor?x=1#target", external: true })
      expect(navigate("/play", "/docs")).toEqual({ path: "/portal/docs?x=1#target", external: true })
      expect(navigate("/play", "/play/editor")).toBeUndefined()
      expect(navigate("/docs", "/guide")).toBeUndefined()
      expect(navigate("/docs", "/play", true)).toBeUndefined()
    })

    it("adds no boundary without webContainer", async () => {
      const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-web-container-"))
      const { nuxt } = createNuxt(false)
      nuxt.options.rootDir = root
      await viteHubNuxtModule({ host: "node" }, nuxt)
      expect(nuxt.options.plugins.map(plugin => typeof plugin === "string" ? plugin : plugin.src)).not.toContain(resolve(root, ".vitehub/web-container/nuxt-boundary.mjs"))
    })
  })

  describe("Device", () => {
    async function setup(options: Parameters<typeof viteHubNuxtModule>[0]) {
      const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-device-"))
      const { nuxt, vueImports } = createNuxt()
      nuxt.options.rootDir = root
      await viteHubNuxtModule({ host: "node", ...options }, nuxt)
      const src = resolve(root, ".vitehub/device/nuxt-plugin.mjs")
      return { imports: await vueImports(), plugins: nuxt.options.plugins, src }
    }

    async function runPlugin(src: string, nuxtApp: { payload: { serverRendered?: boolean } }) {
      const { computed, ref } = await import("vue")
      const calls: string[] = []
      const resolveHook = { current: undefined as (() => unknown) | undefined }
      const signOut = { listener: undefined as (() => unknown) | undefined }
      const state = ref<{ pending: boolean, error: Error | null, user: { id: string } | null }>({ pending: true, error: null, user: null })
      vi.doMock("#imports", async () => ({ defineNuxtPlugin: <T>(plugin: T) => plugin, watch: (await import("vue")).watch }))
      vi.doMock("vite-hub/device", () => ({
        openDevice: async (options?: { version?: string }) => void calls.push(`open ${JSON.stringify(options ?? {})}`),
        setDeviceAccount: async (account: string | null) => {
          calls.push(`account ${account}`)
          return [undefined, undefined]
        },
      }))
      vi.doMock("vite-hub/auth/vue", () => ({
        onSignOut: (listener: () => unknown) => {
          signOut.listener = listener
          return () => undefined
        },
        useUserSession: () => ({
          ready: computed(() => !state.value.pending),
          error: computed(() => state.value.error),
          user: computed(() => state.value.user),
        }),
      }))
      const copy = await mkdtemp(resolve(import.meta.dirname, ".device-plugin-"))
      try {
        await writeFile(resolve(copy, "plugin.mjs"), await readFile(src, "utf8"))
        const { default: plugin } = await import(pathToFileURL(resolve(copy, "plugin.mjs")).href) as { default: { name: string, dependsOn?: string[], setup: (app: unknown) => Promise<void> } }
        const app = { ...nuxtApp, hooks: { hookOnce: (name: string, hook: () => unknown) => void (name === "app:suspense:resolve" && (resolveHook.current = hook)) } }
        await plugin.setup(app)
        return { plugin, calls, state, resolveHook, signOut }
      }
      finally {
        await rm(copy, { recursive: true, force: true })
        vi.doUnmock("#imports")
        vi.doUnmock("vite-hub/device")
        vi.doUnmock("vite-hub/auth/vue")
      }
    }

    it("auto-imports the stored reads and opens the device in a client plugin, after hydration when the server rendered the page", async () => {
      const { imports, plugins, src } = await setup({})
      expect(imports).toEqual(expect.arrayContaining([
        { from: "vite-hub/device/vue", name: "useStoredData" },
        { from: "vite-hub/device/vue", name: "useStoredFetch" },
        { from: "vite-hub/device", name: "setDeviceAccount" },
        { from: "vite-hub/device", name: "clearDevice" },
        { from: "vite-hub/device", name: "inspectDevice" },
      ]))
      expect(imports).not.toContainEqual(expect.objectContaining({ name: "openDevice" }))
      expect(plugins).toEqual([{ src, mode: "client" }])

      const rendered = await runPlugin(src, { payload: { serverRendered: true } })
      expect(rendered.plugin).toMatchObject({ name: "vitehub:device" })
      expect(rendered.plugin.dependsOn).toBeUndefined()
      expect(rendered.calls).toEqual([])
      rendered.resolveHook.current?.()
      expect(rendered.calls).toEqual(["open {}"])

      const spa = await runPlugin(src, { payload: {} })
      expect(spa.calls).toEqual(["open {}"])
      expect(spa.resolveHook.current).toBeUndefined()
    })

    it("names the account of ViteHub Auth when its session is ready, and waits for the copies to go on sign-out", async () => {
      const { src } = await setup({ auth: true })
      const { plugin, calls, state, signOut } = await runPlugin(src, { payload: {} })
      expect(plugin.dependsOn).toEqual(["vitehub:auth"])
      expect(calls).toEqual(["open {}"])
      state.value = { pending: false, error: null, user: { id: "ada" } }
      expect(calls).toEqual(["open {}", "account ada"])
      state.value = { pending: false, error: new Error("Failed to fetch"), user: null }
      expect(calls).toEqual(["open {}", "account ada"])
      state.value = { pending: false, error: null, user: null }
      expect(calls).toEqual(["open {}", "account ada", "account null"])
      state.value = { pending: false, error: null, user: { id: "grace" } }
      await signOut.listener?.()
      expect(calls).toEqual(["open {}", "account ada", "account null", "account grace", "account null"])
    })

    it("opens the device with its version, and leaves the account to the app with account: false", async () => {
      const { src } = await setup({ auth: true, device: { version: "2", account: false } })
      const { plugin, calls, state, signOut } = await runPlugin(src, { payload: {} })
      expect(plugin.dependsOn).toBeUndefined()
      state.value = { pending: false, error: null, user: { id: "ada" } }
      expect(calls).toEqual(["open {\"version\":\"2\"}"])
      expect(signOut.listener).toBeUndefined()
    })

    it("adds nothing with device: false or without @vite-hub/device", async () => {
      const off = await setup({ device: false })
      expect(off.plugins).toEqual([])
      expect(off.imports).not.toContainEqual(expect.objectContaining({ from: "vite-hub/device/vue" }))

      const installed = vi.mocked(isPackageInstalled).getMockImplementation()!
      vi.mocked(isPackageInstalled).mockImplementation(name => name !== "@vite-hub/device" && installed(name))
      onTestFinished(() => { vi.mocked(isPackageInstalled).mockImplementation(installed) })
      const missing = await setup({})
      expect(missing.plugins).toEqual([])
      expect(missing.imports).not.toContainEqual(expect.objectContaining({ from: "vite-hub/device" }))
    })
  })

  it("auto-imports useSync only when the app has server/sync/", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-sync-"))
    await mkdir(resolve(root, "server/sync"), { recursive: true })
    const withSync = createNuxt()
    withSync.nuxt.options.rootDir = root
    withSync.nuxt.options.serverDir = resolve(root, "server")
    const withoutSync = createNuxt()

    await viteHubNuxtModule({ host: "node" }, withSync.nuxt)
    await viteHubNuxtModule({ host: "node" }, withoutSync.nuxt)

    expect(await withSync.vueImports()).toContainEqual({ from: "vite-hub/sync/vue", name: "useSync" })
    expect(await withSync.vueImports()).toContainEqual({ from: "vite-hub/sync/client", name: "clearSync" })
    expect(await withoutSync.vueImports()).not.toContainEqual({ from: "vite-hub/sync/vue", name: "useSync" })
    expect(await withoutSync.vueImports()).toContainEqual({ from: "vite-hub/sync/vue", name: "useDelivery" })
    expect(withSync.nuxt.options.plugins).not.toContainEqual({
      src: resolve(root, ".vitehub/sync/nuxt-sign-out.mjs"),
      mode: "client",
    })
  })

  it("auto-imports the Flags server helpers only with server/flags.ts, and restarts the dev server when the file comes", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-flags-"))
    const setup = async (dev: boolean) => {
      const app = serverAutoImports(createNuxt(dev))
      Object.assign(app.nuxt.options, { rootDir: root, serverDir: resolve(root, "server") })
      await viteHubNuxtModule({ host: "node" }, app.nuxt)
      const config: { imports: { imports: Array<{ from: string, name: string }> } } = { imports: { imports: [] } }
      await app.runNitroConfigHook(config)
      return { app, flags: config.imports.imports.filter(entry => entry.from === "vite-hub/flags").map(entry => entry.name) }
    }

    const development = await setup(true)
    expect(development.flags).toEqual([])
    await development.app.runBuilderWatchHook(resolve(root, "server/api/todos.ts"), "add")
    expect(development.app.nuxt.callHook).not.toHaveBeenCalledWith("restart")
    await mkdir(resolve(root, "server"), { recursive: true })
    await writeFile(resolve(root, "server/flags.ts"), "export default {}\n")
    await development.app.runBuilderWatchHook(resolve(root, "server/flags.ts"), "add")
    expect(development.app.nuxt.callHook).toHaveBeenCalledWith("restart")

    expect((await setup(false)).flags).toEqual(["setFlagChoice", "useFlags"])
  })

  it("restarts the dev server when a Sync definition comes or goes, also before server/sync/ exists", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-sync-restart-"))
    const development = createNuxt(true)
    development.nuxt.options.rootDir = root
    development.nuxt.options.serverDir = resolve(root, "server")
    await viteHubNuxtModule({ host: "node" }, development.nuxt)

    await development.runBuilderWatchHook(resolve(root, "server/sync/todos.ts"), "change")
    await development.runBuilderWatchHook(resolve(root, "server/api/todos.ts"), "add")
    await development.runBuilderWatchHook(resolve(root, "server/sync/README.md"), "add")
    for (const suffix of ["d.ts", "d.mts", "test.ts", "spec.js"]) {
      await development.runBuilderWatchHook(resolve(root, `server/sync/todos.${suffix}`), "add")
    }
    expect(development.nuxt.callHook).not.toHaveBeenCalledWith("restart")
    await development.runBuilderWatchHook(resolve(root, "server/sync"), "addDir")
    await development.runBuilderWatchHook(resolve(root, "server/sync/todos.ts"), "add")
    await development.runBuilderWatchHook("server/sync/todos.ts", "unlink")
    expect(development.nuxt.callHook.mock.calls.filter(([name]) => name === "restart")).toHaveLength(3)
  })

  it("clears Sync after a sign-out of ViteHub Auth, only when the app has Auth and server/sync/", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-sync-auth-"))
    await mkdir(resolve(root, "server/sync"), { recursive: true })
    const { nuxt } = createNuxt()
    nuxt.options.rootDir = root
    nuxt.options.serverDir = resolve(root, "server")

    await viteHubNuxtModule({ auth: true, host: "node" }, nuxt)

    const src = resolve(root, ".vitehub/sync/nuxt-sign-out.mjs")
    expect(nuxt.options.plugins).toContainEqual({ src, mode: "client" })
  })

  it("keeps the queued writes of the user who signs out, and names the user of each write to Sync", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-sync-auth-"))
    await mkdir(resolve(root, "server/sync"), { recursive: true })
    const { nuxt } = createNuxt()
    nuxt.options.rootDir = root
    nuxt.options.serverDir = resolve(root, "server")
    await viteHubNuxtModule({ auth: true, host: "node" }, nuxt)

    const { computed, ref, watch } = await import("vue")
    const sync = await import("@vite-hub/sync/client")
    const signOut = { listener: undefined as (() => unknown) | undefined }
    const state = ref<{ pending: boolean, error: Error | null, user: { id: string } | null }>({ pending: true, error: null, user: null })
    vi.doMock("#imports", async () => ({ defineNuxtPlugin: <T>(plugin: T) => plugin, watch: (await import("vue")).watch }))
    vi.doMock("vite-hub/sync/client", () => sync)
    vi.doMock("vite-hub/auth/vue", () => ({
      onSignOut: (listener: () => unknown) => {
        signOut.listener = listener
        return () => undefined
      },
      useUserSession: () => ({
        ready: computed(() => !state.value.pending),
        error: computed(() => state.value.error),
        user: computed(() => state.value.user),
      }),
    }))
    const copy = await mkdtemp(resolve(import.meta.dirname, ".sync-plugin-"))
    vi.stubGlobal("window", new EventTarget())
    vi.stubGlobal("document", new EventTarget())
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) })
    const store = sync.createSync("todos", { interval: false, fetch: async () => { throw new TypeError("Failed to fetch") } })
    const writes = Array<ReturnType<typeof store.insert>>()
    let stop: (() => void) | undefined
    onTestFinished(async () => {
      stop?.()
      store.destroy()
      await sync.clearSync()
      vi.unstubAllGlobals()
      await rm(copy, { recursive: true, force: true })
      vi.doUnmock("#imports")
      vi.doUnmock("vite-hub/sync/client")
      vi.doUnmock("vite-hub/auth/vue")
    })
    await writeFile(resolve(copy, "plugin.mjs"), await readFile(resolve(root, ".vitehub/sync/nuxt-sign-out.mjs"), "utf8"))
    const { default: plugin } = await import(pathToFileURL(resolve(copy, "plugin.mjs")).href) as { default: { dependsOn?: string[], setup: () => void } }
    plugin.setup()
    expect(plugin.dependsOn).toEqual(["vitehub:auth"])
    stop = watch(() => state.value.user, user => {
      if (user) writes.push(store.insert({ title: "Offline" }))
    }, { flush: "sync" })
    state.value = { pending: false, error: null, user: { id: "ada" } }
    expect(store.getState()).toMatchObject({ queued: 1, rows: [{ title: "Offline" }] })
    state.value = { pending: false, error: new Error("Failed to fetch"), user: null }
    await signOut.listener?.()
    expect(writes[0]?.state).toBe("queued")
    expect(store.getState()).toMatchObject({ queued: 0, rows: [] })
  })

  it("auto-imports Realtime definition and Vue helpers", async () => {
    const { nuxt, vueImports } = await setUpNuxt({ host: "cloudflare", realtime: true })

    expect(nitroOptions(nuxt)).toMatchObject({
      features: { websocket: true },
      preset: "cloudflare-module",
      wasm: { lazy: true },
    })
    const imports = await vueImports()
    expect(imports).toContainEqual({
      from: "vite-hub/realtime",
      name: "defineRealtime",
    })
    expect(imports).toContainEqual({
      from: "vite-hub/realtime/vue",
      name: "useRealtimeTiptap",
    })
  })

  it("does not resolve a relative Vite root twice for Auth Env imports", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options.vite, { root: "app" })

    await viteHubNuxtModule({ auth: true, host: "cloudflare" }, nuxt)

    expect((nuxt.options.alias as Record<string, string>)["#vitehub/env/server"]).toBe(
      resolve(".vitehub/env/server.mjs"),
    )
  })

  it("keeps Auth composables without Env runtime wiring", async () => {
    const { nuxt, vueImports } = await setUpNuxt({ auth: true, env: false, host: "cloudflare" })

    const options = nuxt.options
    expect((await vueImports()).filter(entry => entry.from === "vite-hub/auth/vue").map(entry => entry.name)).toEqual([
      "useAbility",
      "useAuthClient",
      "useUserSession",
    ])
    expect(options.alias).not.toHaveProperty("#vitehub/env/server")
    expect(options.nitro.alias).toEqual({})
    expect(options.nitro).not.toHaveProperty("plugins")
  })

  it("does not concatenate complete Nitro arrays returned by config hooks", async () => {
    mocks.vitehub.mockReturnValue([
      {
        name: "vite-hub/first",
        config: () => ({
          nitro: {
            modules: ["first"],
          },
        }),
      },
      {
        name: "vite-hub/second",
        config: (config: { nitro?: Record<string, unknown> }) => ({
          nitro: {
            ...config.nitro,
            modules: [...((config.nitro?.modules as string[] | undefined) ?? []), "second"],
          },
        }),
      },
    ])
    const { nuxt, runNitroConfigHook } = createNuxt()
    const nitroConfig = {}

    await viteHubNuxtModule({ host: "node" }, nuxt)
    await runNitroConfigHook(nitroConfig)

    expect(nitroConfig).toMatchObject({
      modules: ["first", "second"],
    })
  })

  it.each([
    { incomingNoExternals: undefined, inPlace: false },
    { incomingNoExternals: false, inPlace: false },
    { incomingNoExternals: true, inPlace: false },
    { incomingNoExternals: ["consumer"], inPlace: false },
    { incomingNoExternals: false, inPlace: true },
    { incomingNoExternals: true, inPlace: true },
  ])("keeps replayed package lists in noExternals and an explicit boolean ($incomingNoExternals, inPlace: $inPlace)", async ({ incomingNoExternals, inPlace }) => {
    const matcher = /consumer-package/
    const noExternals = ["consumer", "@consumer/server", matcher]
    mocks.vitehub.mockReturnValue([{
      name: "vite-hub/nitro-inlining",
      config: (config: { nitro?: Record<string, unknown> }) => {
        if (inPlace) {
          config.nitro ??= {}
          config.nitro.noExternals = noExternals
          return
        }
        return { nitro: { ...config.nitro, noExternals } }
      },
    }])
    const { nuxt, runNitroConfigHook } = createNuxt()
    const nitroConfig: Record<string, unknown> = incomingNoExternals === undefined ? {} : { noExternals: incomingNoExternals }

    await viteHubNuxtModule({ host: "node" }, nuxt)
    const viteHubEntries = [viteHubPackages, `${tmp}/vitehub-nuxt/.vitehub`, h3RuntimeRoot]
    const expected = incomingNoExternals === true ? true : incomingNoExternals === false ? viteHubEntries : [...noExternals, ...viteHubEntries]
    await runNitroConfigHook(nitroConfig)
    expect(nitroConfig.noExternals).toEqual(expected)
    await runNitroConfigHook(nitroConfig)
    expect(nitroConfig.noExternals).toEqual(expected)
    expect(noExternals).toEqual(["consumer", "@consumer/server", matcher])
    expect(nitroConfig).not.toHaveProperty("externals")
  })

  it.each([
    { noExternals: true },
    { noExternals: false },
    { noExternals: undefined },
    { noExternals: [] },
    { noExternals: ["consumer-package"] },
  ])("adds ViteHub's packages to Nitro noExternals $noExternals", async ({ noExternals }) => {
    mocks.vitehub.mockReturnValue([])
    const { nuxt, runNitroConfigHook } = createNuxt()
    const nitroConfig: Record<string, unknown> = noExternals === undefined ? {} : { noExternals }

    await viteHubNuxtModule({ host: "node" }, nuxt)
    await runNitroConfigHook(nitroConfig)

    const viteHubEntries = [viteHubPackages, `${tmp}/vitehub-nuxt/.vitehub`, h3RuntimeRoot]
    if (noExternals === true) expect(nitroConfig.noExternals).toBe(true)
    else expect(nitroConfig.noExternals).toEqual([...Array.isArray(noExternals) ? noExternals : [], ...viteHubEntries])
  })

  it.each([
    { incomingNoExternals: undefined, replayList: false },
    { incomingNoExternals: false, replayList: false },
    { incomingNoExternals: false, replayList: true },
    { incomingNoExternals: true, replayList: true },
  ])("keeps required Nitro 3 inlining with policy $incomingNoExternals (replayList: $replayList) and H3 2", async ({ incomingNoExternals, replayList }) => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-nitro3-externals-"))
    const writePackage = async (directory: string, manifest: object) => {
      await writeSource(resolve(directory, "package.json"), JSON.stringify(manifest))
    }
    const nuxtRoot = resolve(root, "node_modules/nuxt")
    const builderRoot = resolve(nuxtRoot, "node_modules/@nuxt/nitro-server")
    await writePackage(nuxtRoot, { name: "nuxt", dependencies: { "@nuxt/nitro-server": "5.0.0" } })
    await writePackage(builderRoot, { name: "@nuxt/nitro-server", dependencies: { nitro: "3.0.261102-rc" } })
    await writePackage(resolve(builderRoot, "node_modules/nitro"), { name: "nitro", version: "3.0.261102-rc" })
    mocks.vitehub.mockReturnValue(!replayList ? [] : [{
      name: "consumer-nitro-inlining",
      config: () => ({ nitro: { noExternals: ["consumer", "@consumer/server"] } }),
    }])
    const { nuxt, runModulesDoneHook, runNitroConfigHook } = createNuxt()
    nuxt.options.rootDir = root
    nuxt.options.buildDir = resolve(root, ".nuxt")
    nuxt.options.serverDir = resolve(root, "server")
    const h3One = resolve(root, "node_modules/nitropack/node_modules/h3")
    await writePackage(h3One, { name: "h3", version: "1.15.11" })
    await writeFile(resolve(h3One, "index.cjs"), "")
    const transpiled = /^\/app\/node_modules\/docs(?!.*node_modules)/
    const nitroConfig: Record<string, unknown> = { noExternals: incomingNoExternals ?? ["@nuxt/", transpiled], alias: { h3: resolve(h3One, "index.cjs"), kept: "/app/kept.ts" } }

    await viteHubNuxtModule({ console: false, host: "node" }, nuxt)
    runModulesDoneHook()
    await runNitroConfigHook(nitroConfig)

    const owned = [viteHubPackages, resolve(root, ".vitehub"), h3RuntimeRoot]
    const inlined = incomingNoExternals === undefined ? ["@nuxt/", transpiled] : []
    const expectedNoExternals = incomingNoExternals === true
      ? true
      : [...inlined, ...owned]
    expect(nitroConfig.noExternals).toEqual(expectedNoExternals)
    await runNitroConfigHook(nitroConfig)
    expect(nitroConfig.noExternals).toEqual(expectedNoExternals)
    expect(nitroConfig).not.toHaveProperty("externals")
    expect(nitroConfig.alias).not.toHaveProperty("h3")
    expect(nitroConfig.alias).toHaveProperty("kept", "/app/kept.ts")
    nitroConfig.noExternals = true
    await runNitroConfigHook(nitroConfig)
    expect(nitroConfig.noExternals).toBe(true)
  })

  it("resolves generated Workspace plugins from the project rather than server directory", async () => {
    const fixture = await setUpNuxt({ host: "node" }, false)
    const config = { plugins: [".vitehub/nitro/workspace/plugin.ts", "/consumer/plugin.ts", "package-plugin"] }
    await fixture.runNitroConfigHook(config)
    expect(config.plugins).toEqual([`${tmp}/vitehub-nuxt/.vitehub/nitro/workspace/plugin.ts`, "/consumer/plugin.ts", "package-plugin"])
  })

  it("keeps H3 2 for ViteHub modules while leaving application H3 imports to Nuxt", async () => {
    const fixture = await setUpNuxt({ host: "node" }, false)
    const config = await fixture.resolveNitroConfig()
    const plugins = (config.rollupConfig as { plugins: Array<{ name: string, resolveId?: ((id: string, importer: string) => string | undefined) | { handler: (id: string, importer: string) => string | undefined } }> }).plugins
    const resolver = plugins.find(plugin => plugin.name === "vite-hub/nitro-h3")!
    const resolveId = typeof resolver.resolveId === "function" ? resolver.resolveId : resolver.resolveId?.handler
    for (const importer of [fileURLToPath(import.meta.resolve("@vite-hub/auth")), `${tmp}/vitehub-nuxt/.vitehub/nitro/workspace/plugin.ts`, `${tmp}/vitehub-nuxt/.nuxt/vitehub/runtime.mjs`, fileURLToPath(new URL("../src/nuxt.ts", import.meta.url))]) {
      expect(resolveId?.("h3", importer)).toBe(fileURLToPath(import.meta.resolve("h3")))
    }
    expect(resolveId?.("h3", "/app/server/api/example.ts")).toBeUndefined()
    expect(resolveId?.("other", "/app/node_modules/vite-hub/dist/nuxt.js")).toBeUndefined()
  })

  it("leaves H3 to the host for a ViteHub Nuxt module whose handlers use the host's Nitro", async () => {
    const directory = await tempDirectory("/tmp/vitehub-h3-host-")
    const root = resolve(directory, "node_modules/@vite-hub/docs")
    const importer = resolve(root, "dist/runtime/server/page.js")
    await writeSource(resolve(root, "package.json"), JSON.stringify({ name: "@vite-hub/docs", version: "0.1.0", devDependencies: { h3: "2.0.0" } }))
    await writeSource(importer, "")
    const fixture = await setUpNuxt({ host: "node" }, false)
    const config = await fixture.resolveNitroConfig()
    const plugins = (config.rollupConfig as { plugins: Array<{ name: string, resolveId?: ((id: string, importer: string) => string | undefined) | { handler: (id: string, importer: string) => string | undefined } }> }).plugins
    const resolver = plugins.find(plugin => plugin.name === "vite-hub/nitro-h3")!
    const resolveId = typeof resolver.resolveId === "function" ? resolver.resolveId : resolver.resolveId?.handler
    expect(resolveId?.("h3", importer)).toBeUndefined()
  })

  it.each([
    ["node_modules/nitro", "nitro", "3.0.0-beta.1", true],
    ["node_modules/.pnpm/nitro@3.0.0/node_modules/nitro", "nitro", "3.0.0", true],
    ["node_modules/h3", "h3", "2.0.0", true],
    ["node_modules/.pnpm/h3@2.0.0/node_modules/h3", "h3", "2.0.0", true],
    ["node_modules/vite-hub", "vite-hub", "0.0.4", true],
    ["node_modules/@vite-hub/auth", "@vite-hub/auth", "0.0.4", true],
    ["packages/auth", "@vite-hub/auth", "0.0.4", true],
    ["vite-hub", "consumer", "1.0.0", false],
    ["@vite-hub", "consumer", "1.0.0", false],
    [".vitehub", "consumer", "1.0.0", false],
    ["vite-hub/node_modules/nitropack", "nitropack", "2.0.0", false],
    ["@vite-hub/node_modules/unrelated", "unrelated", "1.0.0", false],
    [".vitehub/node_modules/h3", "h3", "1.0.0", false],
  ] as const)("identifies the H3 owner at the package boundary %s", async (layout, name, version, owned) => {
    const directory = await tempDirectory("/tmp/vitehub-h3-owner-")
    const root = resolve(directory, layout)
    const importer = resolve(root, "dist/runtime.mjs")
    await writeSource(resolve(root, "package.json"), JSON.stringify({ name, version }))
    await writeSource(importer, "")
    const fixture = await setUpNuxt({ host: "node" }, false)
    const config = await fixture.resolveNitroConfig()
    const plugins = (config.rollupConfig as { plugins: Array<{ name: string, resolveId?: ((id: string, importer: string) => string | undefined) | { handler: (id: string, importer: string) => string | undefined } }> }).plugins
    const resolver = plugins.find(plugin => plugin.name === "vite-hub/nitro-h3")!
    const resolveId = typeof resolver.resolveId === "function" ? resolver.resolveId : resolver.resolveId?.handler
    for (const path of [importer, importer.replaceAll("/", "\\")]) {
      expect(resolveId?.("h3", path)).toBe(owned ? fileURLToPath(import.meta.resolve("h3")) : undefined)
    }
  })

  it("uses runtime bindings in Node Cloudflare development without a consumer shim", async () => {
    const fixture = await setUpNuxt({ host: "cloudflare" }, true)
    const config = await fixture.resolveNitroConfig()
    const alias = config.alias as Record<string, string>
    const shim = await import(alias["cloudflare:workers"]!)
    vi.stubGlobal("__env__", { EXAMPLE: "binding" })
    vi.stubEnv("FALLBACK", "process")
    try {
      expect(shim.env.EXAMPLE).toBe("binding")
      expect(shim.env.FALLBACK).toBe("process")
      expect(Object.hasOwn(shim.env, "EXAMPLE")).toBe(true)
      expect(Object.hasOwn(shim.env, "FALLBACK")).toBe(true)
      expect(Object.hasOwn(shim.env, "MISSING_BINDING")).toBe(false)
      expect(Object.keys(shim.env)).toContain("EXAMPLE")
      expect(Object.assign({}, shim.env)).toMatchObject({ EXAMPLE: "binding", FALLBACK: "process" })
      vi.stubGlobal("__env__", { NEXT: "next request" })
      expect(Object.hasOwn(shim.env, "EXAMPLE")).toBe(false)
      expect(Object.assign({}, shim.env)).toMatchObject({ NEXT: "next request", FALLBACK: "process" })
      vi.stubGlobal("__env__", undefined)
      expect(Object.assign({}, shim.env)).toHaveProperty("FALLBACK", "process")
      let completed = false
      await shim.waitUntil(Promise.resolve().then(() => { completed = true }))
      expect(completed).toBe(true)
    }
    finally { vi.unstubAllGlobals(); vi.unstubAllEnvs() }
    const production = await setUpNuxt({ host: "cloudflare" }, false)
    const productionConfig = await production.resolveNitroConfig()
    expect(productionConfig.alias).not.toHaveProperty("cloudflare:workers")
  })

  it("preserves Nitro inline-all policy", async () => {
    mocks.vitehub.mockReturnValue([])
    const { nuxt, runNitroConfigHook } = createNuxt()
    const nitroConfig = { externals: { inline: true, trace: false } }
    await viteHubNuxtModule({ host: "node" }, nuxt)
    await runNitroConfigHook(nitroConfig)
    expect(nitroConfig.externals).toEqual({ inline: true, trace: false })
  })

  it("does nothing when Nuxt has not initialized", async () => {
    await expect(viteHubNuxtModule({ host: "node" })).resolves.toBeUndefined()
    expect(mocks.vitehub).not.toHaveBeenCalled()
  })

  it("merges top-level Nuxt options with inline module options", async () => {
    const { nuxt } = createNuxt()
    Object.assign(nuxt.options, {
      vitehub: {
        agent: true,
        host: "node",
      },
    })

    await viteHubNuxtModule({ host: "cloudflare" }, nuxt)

    expect(mocks.vitehub).toHaveBeenCalledWith({
      agent: true,
      host: "cloudflare",
    }, true, {})
  })

  it.each([undefined, "custom-output"])(
    "exposes Nuxt deployment inspection during CLI discovery with output %s",
    async (outputDir) => {
      const { nuxt } = createNuxt();
      nuxt.options.vitehubCliDiscovery = true;
      nuxt.options.nitro = {
        rootDir: "/tmp/nuxt-nitro-root",
        ...(outputDir ? { output: { dir: outputDir } } : {}),
      };
      await viteHubNuxtModule({ host: "cloudflare" }, nuxt);
      const plugins = nuxt.options.vite.plugins as unknown[]
      const entries = await collectViteHubProviderOutputEntries(plugins);
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            owner: "vite-hub",
            path: `/tmp/nuxt-nitro-root/${outputDir ?? ".output"}/deployment.json`,
          }),
          expect.objectContaining({
            owner: "vite-hub",
            path: `/tmp/nuxt-nitro-root/${outputDir ?? ".output"}/server/wrangler.json`,
          }),
        ]),
      );
    },
  );

  it("exposes Nuxt module metadata for vitehub configuration", async () => {
    await expect(viteHubNuxtModule.getMeta()).resolves.toEqual({
      compatibility: { server: "nitro3" },
      configKey: "vitehub",
      name: "vite-hub/nuxt",
    })
  })

  it("serves Cloudflare assets after middleware and writes the deploy pointer beside the project config", async () => {
    mocks.vitehub.mockReturnValue([]);
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-assets-"));
    for (const [name, manifest] of Object.entries({
      nuxt: { name: "nuxt", dependencies: { "@nuxt/nitro-server": "5.0.0" } },
      "@nuxt/nitro-server": { name: "@nuxt/nitro-server", dependencies: { nitro: "3.0.0" } },
      nitro: { name: "nitro", version: "3.0.0" },
    })) {
      await writeSource(
        resolve(root, "node_modules", name, "package.json"),
        JSON.stringify(manifest),
      );
    }
    await mkdir(resolve(root, "docs"));
    await writeFile(resolve(root, "wrangler.jsonc"), '{ "name": "fixture" }');
    const fixture = createNuxt();
    Object.assign(fixture.nuxt.options, {
      rootDir: resolve(root, "docs"),
      buildDir: resolve(root, "docs/.nuxt"),
      serverDir: resolve(root, "docs/server"),
    });
    await viteHubNuxtModule({ host: "cloudflare", console: false }, fixture.nuxt);
    const callbacks = new Map<string, () => Promise<void>>();
    const instance = {
      options: {
        handlers: [{ handler: "application.mjs", route: "/**", middleware: true }],
        output: { serverDir: resolve(root, "docs/dist/server") },
      },
      hooks: {
        hook: (name: string, callback: () => Promise<void>) => {
          callbacks.set(name, callback);
        },
      },
    };
    await fixture.runNitroConfigHook(instance.options);
    for (const hook of fixture.nitroInitHooks) hook(instance);
    const handler = instance.options.handlers.at(-1)!.handler;
  expect(handler).toMatch(/cloudflare-assets\.mjs$/);
    expect(instance.options.handlers[0]?.handler).toBe("application.mjs");
    expect(await readFile(handler, "utf8")).toContain('from "nitro"');
    const manifest = resolve(root, "public-assets.mjs");
    await writeSource(manifest, 'export const hasAsset = id => ["/guide/index.html"].includes(id)');
    const bundle = await build({
      entryPoints: [handler],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      alias: { nitro: fileURLToPath(import.meta.resolve("h3")), "#nitro/virtual/public-assets": manifest },
    });
    const { default: serve } = await import(
      `data:text/javascript;base64,${Buffer.from(bundle.outputFiles![0]!.text).toString("base64")}`
    );
    const fetch = vi.fn(async () => new Response("static page"));
    const request = new Request("https://docs.test/guide/");
    Object.assign(request, { runtime: { cloudflare: { env: { ASSETS: { fetch } } } } });
    expect(await (await serve({ req: request })).text()).toBe("static page");
    fetch.mockResolvedValueOnce(new Response("missing", { status: 404 }));
    expect(await serve({ req: request })).toBeUndefined();
    fetch.mockClear();
    expect(await serve({ req: new Request(request, { method: "POST" }) })).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    await writeSource(resolve(instance.options.output.serverDir, "wrangler.json"), "{}");
    await callbacks.get("compiled")!();
    expect(
      JSON.parse(await readFile(resolve(root, ".wrangler/deploy/config.json"), "utf8")),
    ).toEqual({ configPath: "../../docs/dist/server/wrangler.json" });
  });

  it.each([
    { preset: "node-server", markdown: true, project: '{}', enabled: false },
    { preset: "cloudflare_durable", markdown: true, project: '{}', enabled: true },
    { preset: "cloudflare-module", markdown: false, project: '{}', enabled: false },
    { preset: "cloudflare-module", markdown: true, project: '{"assets":{"run_worker_first":false}}', enabled: false },
    { preset: "cloudflare-module", markdown: true, project: '{ /* run_worker_first */ "name":"fixture" }', enabled: true },
  ])("resolves Cloudflare asset routing for $preset with Markdown $markdown with parent config $project", async ({ preset, markdown, project, enabled }) => {
    mocks.vitehub.mockReturnValue([]);
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-assets-skip-"));
    for (const [name, manifest] of Object.entries({
      nuxt: { name: "nuxt", dependencies: { "@nuxt/nitro-server": "5.0.0" } },
      "@nuxt/nitro-server": { name: "@nuxt/nitro-server", dependencies: { nitro: "3.0.0" } },
      nitro: { name: "nitro", version: "3.0.0" },
    })) {
      await writeSource(
        resolve(root, "node_modules", name, "package.json"),
        JSON.stringify(manifest),
      );
    }
    await mkdir(resolve(root, "app"));
    await writeFile(resolve(root, "wrangler.jsonc"), project);
    const fixture = createNuxt();
    Object.assign(fixture.nuxt.options, {
      rootDir: resolve(root, "app"),
      buildDir: resolve(root, "app/.nuxt"),
      serverDir: resolve(root, "app/server"),
    });
    await viteHubNuxtModule({ host: "cloudflare", console: false }, fixture.nuxt);
    const callbacks = new Map<string, () => Promise<void>>();
    const sync = vi.fn();
    const instance = {
      options: {
        preset,
        runtimeConfig: { agentDiscovery: { routes: [{ path: "/docs/**" }] } },
        prerender: { routes: ["/about"] },
        viteHubMarkdownPages: markdown,
        publicAssets: [{ baseURL: "/_nuxt/" }, { baseURL: "/_nuxt/builds" }],
        handlers: [{ handler: "application.mjs", route: "/**", middleware: true }],
        output: { serverDir: resolve(root, "app/dist/server") },
        rootDir: resolve(root, "app"),
      },
      routing: { sync },
      hooks: {
        hook: (name: string, callback: () => Promise<void>) => {
          callbacks.set(name, callback);
        },
      },
    };
    await fixture.runNitroConfigHook(instance.options);
    expect(instance.options).toMatchObject({ viteHubCloudflareAssets: true });
    for (const hook of fixture.nitroInitHooks) hook(instance);
    await callbacks.get("build:before")!();
    if (enabled) {
      expect(instance.options).toMatchObject({ cloudflare: { wrangler: { assets: { run_worker_first: ["/*", "!/_nuxt/*"] } } } });
      expect(instance.options.handlers).toHaveLength(2);
      expect(sync).not.toHaveBeenCalled();
      return;
    }

    expect(instance.options.handlers).toEqual([{ handler: "application.mjs", route: "/**", middleware: true }]);
    expect(sync).toHaveBeenCalledOnce();
  });

  it.each(["project", "init", "prerender", "disabled"])("scopes the Cloudflare assets middleware to run_worker_first patterns from %s", async (stage) => {
    mocks.vitehub.mockReturnValue([]);
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-assets-scoped-"));
    for (const [name, manifest] of Object.entries({
      nuxt: { name: "nuxt", dependencies: { "@nuxt/nitro-server": "5.0.0" } },
      "@nuxt/nitro-server": { name: "@nuxt/nitro-server", dependencies: { nitro: "3.0.0" } },
      nitro: { name: "nitro", version: "3.0.0" },
    })) {
      await writeSource(
        resolve(root, "node_modules", name, "package.json"),
        JSON.stringify(manifest),
      );
    }
    await mkdir(resolve(root, "docs"));
    const override = stage !== "project";
    const nitroRoot = stage === "init" ? resolve(root, "worker") : root;
    const assets = { run_worker_first: ["/", "/docs/*", "!/_nuxt/*", "!/docs/private/*"] };
    await writeSource(
      resolve(nitroRoot, "wrangler.jsonc"),
      JSON.stringify({ name: "fixture", assets: override ? { run_worker_first: ["/*"] } : assets }),
    );
    const fixture = createNuxt();
    Object.assign(fixture.nuxt.options, {
      rootDir: resolve(root, "docs"),
      buildDir: resolve(root, "docs/.nuxt"),
      serverDir: resolve(root, "docs/server"),
    });
    await viteHubNuxtModule({ host: "cloudflare", console: false }, fixture.nuxt);
    const callbacks = new Map<string, () => Promise<void>>();
    const instance = {
      options: {
        preset: "cloudflare-module",
        viteHubMarkdownPages: override && stage !== "disabled",
        runtimeConfig: { agentDiscovery: {} },
        handlers: [{ handler: "application.mjs", route: "/**", middleware: true }],
        output: { serverDir: resolve(root, "docs/dist/server") },
        rootDir: stage === "init" ? nitroRoot : resolve(root, "docs"),
      },
      hooks: {
        hook: (name: string, callback: () => Promise<void>) => {
          callbacks.set(name, callback);
        },
      },
    };
    await fixture.runNitroConfigHook(instance.options);
    if (stage === "init") fixture.nitroInitHooks.unshift(({ options }) => { Object.assign(options, { cloudflare: { wrangler: { assets } } }); });
    for (const hook of fixture.nitroInitHooks) hook(instance);
    if (stage === "prerender" || stage === "disabled") Object.assign(instance.options, { cloudflare: { wrangler: { assets } } });
    await callbacks.get("build:before")!();
    const generated = resolve(instance.options.output.serverDir, "wrangler.json");
    const rules = override ? [...assets.run_worker_first, "/*"] : assets.run_worker_first;
    await writeSource(generated, JSON.stringify({ assets: { binding: "ASSETS", run_worker_first: rules } }));
    await callbacks.get("compiled")!();
    expect(JSON.parse(await readFile(generated, "utf8"))).toEqual({ assets: { binding: "ASSETS", ...assets } });
    const handler = instance.options.handlers.at(-1)!.handler;
    expect(handler).toMatch(/cloudflare-assets\.mjs$/);
    const manifest = resolve(root, "public-assets.mjs");
    await writeSource(manifest, 'export const hasAsset = id => ["/index.html", "/docs/guide.html", "/docs/private/secret", "/api/hits"].includes(id)');
    const bundle = await build({
      entryPoints: [handler],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      alias: { nitro: fileURLToPath(import.meta.resolve("h3")), "#nitro/virtual/public-assets": manifest },
    });
    const { default: serve } = await import(
      `data:text/javascript;base64,${Buffer.from(bundle.outputFiles![0]!.text).toString("base64")}`
    );
    const fetch = vi.fn(async () => new Response("static page"));
    const call = (url: string) => {
      const request = new Request(url);
      Object.assign(request, { runtime: { cloudflare: { env: { ASSETS: { fetch } } } } });
      return serve({ req: request });
    };
    expect(await (await call("https://docs.test/")).text()).toBe("static page");
    expect(await (await call("https://docs.test/docs/guide?tab=1")).text()).toBe("static page");
    expect(await (await call("https://docs.test/docs/guide/index")).text()).toBe("static page");
    expect(await (await call("https://docs.test/docs/guide/index.html")).text()).toBe("static page");
    expect(fetch).toHaveBeenCalledTimes(4);
    fetch.mockClear();
    expect(await call("https://docs.test/api/hits")).toBeUndefined();
    expect(await call("https://docs.test/_vitehub/blob/x.jpg")).toBeUndefined();
    expect(await call("https://docs.test/_nuxt/entry.js")).toBeUndefined();
    expect(await call("https://docs.test/docs/private/secret")).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["auto-trailing-slash", "drop-trailing-slash", "none"])("checks redirect assets with html_handling %s", async (htmlHandling) => {
    mocks.vitehub.mockReturnValue([]);
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-assets-redirects-"));
    for (const [name, manifest] of Object.entries({
      nuxt: { name: "nuxt", dependencies: { "@nuxt/nitro-server": "5.0.0" } },
      "@nuxt/nitro-server": { name: "@nuxt/nitro-server", dependencies: { nitro: "3.0.0" } },
      nitro: { name: "nitro", version: "3.0.0" },
    })) {
      await writeSource(
        resolve(root, "node_modules", name, "package.json"),
        JSON.stringify(manifest),
      );
    }
    await mkdir(resolve(root, "app"));
    const fixture = createNuxt();
    Object.assign(fixture.nuxt.options, {
      rootDir: resolve(root, "app"),
      buildDir: resolve(root, "app/.nuxt"),
      serverDir: resolve(root, "app/server"),
    });
    await viteHubNuxtModule({ host: "cloudflare", console: false, redirects: { host: "example.com" } }, fixture.nuxt);
    const callbacks = new Map<string, () => Promise<void>>();
    const instance = {
      options: {
        baseURL: "/",
        cloudflare: { wrangler: { assets: { html_handling: htmlHandling } } },
        publicAssets: [{ baseURL: "/_nuxt", fallthrough: false }],
        handlers: [] as Array<{ handler: string, route: string, middleware?: boolean }>,
        output: { serverDir: resolve(root, "app/dist/server") },
        rootDir: resolve(root, "app"),
      },
      hooks: {
        hook: (name: string, callback: () => Promise<void>) => {
          callbacks.set(name, callback);
        },
      },
    };
    await fixture.runNitroConfigHook(instance.options);
    for (const hook of fixture.nitroInitHooks) hook(instance);
    await callbacks.get("build:before")!();
    const handler = instance.options.handlers.at(-1)!.handler;
    expect(handler).toMatch(/cloudflare-assets\.mjs$/);
    const manifest = resolve(root, "public-assets.mjs");
    await writeSource(manifest, 'export const hasAsset = id => ["/guide/index.html", "/_nuxt/app.js", "/_vitehub/blob/x.jpg"].includes(id)');
    const bundle = await build({
      entryPoints: [handler],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      alias: { nitro: fileURLToPath(import.meta.resolve("h3")), "#nitro/virtual/public-assets": manifest },
    });
    const { default: serve } = await import(
      `data:text/javascript;base64,${Buffer.from(bundle.outputFiles![0]!.text).toString("base64")}`
    );
    const fetch = vi.fn(async () => new Response("static"));
    const call = (url: string) => {
      const request = new Request(url);
      Object.assign(request, { runtime: { cloudflare: { env: { ASSETS: { fetch } } } } });
      return serve({ req: request });
    };
    if (htmlHandling === "none") {
      expect(await call("https://example.com/guide")).toBeUndefined();
      expect(await (await call("https://example.com/guide/index.html")).text()).toBe("static");
    }
    else {
      const path = htmlHandling === "drop-trailing-slash" ? "/guide.html" : "/guide";
      expect(await (await call(`https://example.com${path}`)).text()).toBe("static");
    }
    expect(fetch).toHaveBeenCalledOnce();
    fetch.mockClear();
    fetch.mockResolvedValue(new Response("<html>SPA</html>"));
    expect(await call("https://example.com/api/name")).toBeUndefined();
    expect(await call("https://example.com/_nuxt/app.js")).toBeUndefined();
    expect(await call("https://example.com/_vitehub/blob/x.jpg")).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("ignores builder:watch add/unlink events outside serverDirs while still restarting for server definition files", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-watch-filter-"))
    await mkdir(resolve(root, "server"), { recursive: true })
    await mkdir(resolve(root, "pages"), { recursive: true })
    const app = createNuxt(true)
    Object.assign(app.nuxt.options, {
      rootDir: root,
      serverDir: resolve(root, "server"),
      srcDir: resolve(root, "app"),
    })
    await viteHubNuxtModule({ console: false, database: false, env: false, host: "node" }, app.nuxt)

    const flagsFile = resolve(root, "server/flags.ts")
    await writeFile(flagsFile, "export default {}\n")
    await app.runBuilderWatchHook("pages/index.vue", "add")
    await app.runBuilderWatchHook(resolve(root, "pages/about.vue"), "unlink")
    await app.runBuilderWatchHook("server-other/flags.ts", "add")
    expect(app.nuxt.callHook).not.toHaveBeenCalledWith("restart")

    await app.runBuilderWatchHook("../server/flags.ts", "add")
    expect(app.nuxt.callHook).toHaveBeenCalledWith("restart")
  })

  it("refreshes Console operation types on the first Nitro replay", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-operations-"))
    await mkdir(resolve(root, "console"))
    const reports = resolve(root, "server/operations/reports")
    await mkdir(reports, { recursive: true })
    const prepareTypes = vi.fn(async () => {})
    mocks.vitehub.mockReturnValue([{ api: { prepareTypes }, name: "vite-hub/types" }])
    const app = createNuxt(false)
    Object.assign(app.nuxt.options, { rootDir: root, serverDir: resolve(root, "server") })
    await viteHubNuxtModule({ console: false, host: "node" }, app.nuxt)
    expect(prepareTypes).toHaveBeenCalledTimes(1)
    await writeFile(resolve(reports, "list.ts"), "export default {}")
    await app.runNitroConfigHook({})
    expect(prepareTypes).toHaveBeenCalledTimes(2)
  })

  it("deduplicates env and types preparation between module setup and nitro:config when unchanged, and reruns when changed", async () => {
    const root = await tempDirectory(resolve(tmpdir(), "vitehub-nuxt-dedup-"))
    await mkdir(resolve(root, "server"), { recursive: true })
    const prepareEnvTypes = vi.fn(async () => {})
    const prepareTypes = vi.fn(async () => {})
    let envDeclarations = { server: { API_KEY: { source: "API_KEY" } } }
    const resolveDeclarations = vi.fn(() => envDeclarations)
    mocks.vitehub.mockReturnValue([
      {
        api: { prepareTypes: prepareEnvTypes, resolveDeclarations, resolveProjectRoot: (r: string) => r },
        name: "@vite-hub/env/vite",
      },
      {
        api: { prepareTypes, setPrepareSources: vi.fn() },
        name: "vite-hub/types",
      },
    ])

    const unchanged = createNuxt(false)
    Object.assign(unchanged.nuxt.options, { rootDir: root, serverDir: resolve(root, "server") })
    await viteHubNuxtModule({ console: false, host: "node" }, unchanged.nuxt)
    expect(prepareEnvTypes).toHaveBeenCalledTimes(1)
    expect(prepareTypes).toHaveBeenCalledTimes(1)

    await unchanged.runNitroConfigHook({})
    expect(prepareEnvTypes).toHaveBeenCalledTimes(1)
    expect(prepareTypes).toHaveBeenCalledTimes(1)

    await unchanged.runNitroConfigHook({})
    expect(prepareEnvTypes).toHaveBeenCalledTimes(2)
    expect(prepareTypes).toHaveBeenCalledTimes(2)

    prepareEnvTypes.mockClear()
    prepareTypes.mockClear()
    mocks.vitehub.mockReturnValue([
      {
        api: { prepareTypes: prepareEnvTypes, resolveDeclarations, resolveProjectRoot: (r: string) => r },
        config() {
          const server = { ...envDeclarations.server, OTHER: { source: "OTHER" } }
          envDeclarations = { server }
        },
        name: "@vite-hub/env/vite",
      },
      {
        api: { prepareTypes, setPrepareSources: vi.fn() },
        name: "vite-hub/types",
      },
    ])
    const changed = createNuxt(false)
    Object.assign(changed.nuxt.options, { rootDir: root, serverDir: resolve(root, "server") })
    await viteHubNuxtModule({ console: false, host: "node" }, changed.nuxt)
    expect(prepareEnvTypes).toHaveBeenCalledTimes(1)
    expect(prepareTypes).toHaveBeenCalledTimes(1)
    await changed.runNitroConfigHook({})
    expect(prepareEnvTypes).toHaveBeenCalledTimes(2)
    expect(prepareTypes).toHaveBeenCalledTimes(2)
  })
})
