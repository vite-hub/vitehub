import { durabilityModuleFile } from "@vite-hub/internal/durability"
import { ownModule } from "@vite-hub/internal/build/paths"
import { composeNitroCloudflareProviderOutput, contributeCloudflareProviderOutput, finalizeCloudflareQueueConsumers, shouldSkipViteProviderBuild, useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import { createNoExternalAddition, getDeploymentHost, getResolvedFeatureOptions, hasNitroConfigContext, isServerEnvironment, resolveViteHubProjectRoot, viteHubGeneratedOwner, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import type { ViteHubGeneratedOwner } from "@vite-hub/internal/build/vite"
import { createNitroServerKit, mergeNitroExternal, ownAccessHandlerMeta } from "@vite-hub/internal/nitro-kit"
import { getHostingProvider, resolveHost, resolveHostPreset } from "@vite-hub/internal/hosting"
import { cloneRecord as cloneNitroConfig } from "@vite-hub/internal/object"
import { parseTOML } from "confbox/toml"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { dirname, relative, resolve } from "pathe"

import { normalizeQueueOptions } from "./config.ts"
import { collectQueueContributions } from "./contributions.ts"
import { queueDeploymentEnv } from "./deployment-env.ts"
import { discoverQueueDefinitions } from "./discovery.ts"
import { createCloudflareQueueBindings, createNetlifyQueueWorkloads, createVercelQueueConsumerRoutes, createVercelQueueTrigger, netlifyQueueConsumerRoute, netlifyQueueFunctionsDir, queueGeneratedPaths, queuePackageName, readQueueDefinitionsBuildOptions, renderNetlifyQueueWorkload, vercelQueueFunctionEnv, writeQueueNitroIntegration } from "./internal/vite-build.ts"
import type { CloudflareQueueBindings, NormalizedQueueOptions, QueueBuildOptions } from "./internal/vite-build.ts"
import { inspectQueueDefinitions, inspectQueueResources } from "./inspect.ts"
import { createQueueProvisionStep } from "./provision.ts"

import type { CollectedQueueContribution } from "./contributions.ts"
import type { DiscoveredQueueDefinition, QueueOptions } from "./types.ts"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { ViteHubCliContributor } from "@vite-hub/internal/cli"
import type { ViteHubInspectionContributor } from "@vite-hub/internal/inspect"
import type { OperationContributionEntry } from "@vite-hub/internal/operations"
import type { Plugin, PluginOption, ResolvedConfig, UserConfig } from "vite"
import { queueErrorDiagnostics } from "./error-diagnostics.ts"

const operationsModule = ownModule(import.meta.url, "operations")

export { collectQueueContributions } from "./contributions.ts"
export type {
  CollectedQueueContribution,
  QueueContributingPlugin,
  QueueContribution,
  QueueContributionContext,
  QueueContributionFactory,
} from "./contributions.ts"
export { contributedQueueSource, discoverQueueDefinitions } from "./discovery.ts"
export { inspectQueueDefinitions, type QueueInspectionOptions, queueConsoleSection } from "./inspect.ts"

interface QueueProvisionContributingPlugin {
  vitehub?: {
    cli?: () => Promise<ViteHubCliContributor>
    durability?: DurabilityPluginMetadata["durability"]
    inspect?: () => ViteHubInspectionContributor | undefined
    operations?: readonly OperationContributionEntry[]
    queue?: {
      createNitroConfig: (options: QueueNitroConfigOptions) => Promise<Record<string, unknown>>
    }
  }
}
export type QueueVitePlugin = Plugin & QueueProvisionContributingPlugin & {
  /** The variables that Queue reads on the deployed host. See `queueDeploymentEnv()`. */
  api: { deploymentEnv: DeploymentEnvContribution }
}

export interface QueueNitroConfigOptions {
  development?: boolean
  nitro: Record<string, unknown>
  projectRoot: string
  root: string
  serverDirs?: string[]
  /**
   * The Vite config that a framework replays to make its Nitro config.
   * Queue reads `queue` from it and adds its Cloudflare entries to the provider output of this config, so the final Nitro config keeps them.
   */
  viteConfig?: UserConfig
}

/** Options that a framework distribution passes to `hubQueue()`. */
export interface QueueVitePluginInternalOptions {
  /** Module that exports the app's `databases`, for the postgres driver. Defaults to `@vite-hub/database/runtime/registry`. */
  databaseImport?: string
  /** Module that the generated Queue types augment, for example `vite-hub/queue`. Defaults to `@vite-hub/queue`. */
  importBase?: string
}

const mergeNoExternal = createNoExternalAddition(queuePackageName)
const databaseVitePluginName = "@vite-hub/database/vite"

interface DatabaseVitePlugin {
  api?: {
    getConfig?: () => { databases: Record<string, { dialect?: string } | undefined> } | undefined
    whenConfigResolved?: () => Promise<void> | undefined
  }
}

function findDatabasePlugin(plugins: readonly PluginOption[] | undefined): DatabaseVitePlugin | undefined {
  for (const plugin of plugins ?? []) {
    if (Array.isArray(plugin)) {
      const found = findDatabasePlugin(plugin)
      if (found) return found
    }
    // SAFETY: The plugin name identifies the Database integration, whose `api` has this shape.
    else if (plugin && typeof plugin === "object" && "name" in plugin && plugin.name === databaseVitePluginName) return plugin as DatabaseVitePlugin
  }
  return undefined
}

function hasPostgresDefaultDatabase(plugin: DatabaseVitePlugin | undefined): boolean {
  return plugin?.api?.getConfig?.()?.databases.default?.dialect === "postgresql"
}

export async function createQueueNitroConfig(plugin: QueueVitePlugin, options: QueueNitroConfigOptions): Promise<Record<string, unknown>> {
  const createNitroConfig = plugin.vitehub?.queue?.createNitroConfig
  if (!createNitroConfig) {
    throw queueErrorDiagnostics.QUEUE_PLUGIN_INCOMPATIBLE()
  }
  return createNitroConfig(options)
}

function resolveStableQueueDefinitions(resolveDefinitions: () => DiscoveredQueueDefinition[], snapshot: DiscoveredQueueDefinition[], context: string) {
  const definitions = resolveDefinitions()
  if (JSON.stringify(definitions) !== JSON.stringify(snapshot)) {
    throw queueErrorDiagnostics.QUEUE_DEFINITIONS_CHANGED({ context })
  }
  return definitions
}

function normalizeQueueForHosting(queue: QueueOptions | undefined, hosting: string | undefined) {
  if (queue && typeof queue === "object" && Object.hasOwn(queue, "driver")) {
    const driver = (queue as Record<string, unknown>).driver
    const driverOnly = normalizeQueueOptions({ driver } as QueueOptions, { hosting })
    if (driverOnly?.driver && hosting && driverOnly.driver !== hosting) return undefined
  }
  return normalizeQueueOptions(queue, { hosting })
}

function frameworkProjectRoot(config: object): string | undefined {
  const configured: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
  return typeof configured === "string" && configured ? resolve(configured) : undefined
}

function resolveQueueHost(config: object, nitro: Record<string, unknown>): ViteHubHost | undefined {
  return resolveHost({ nitro, hosting: getDeploymentHost(config) })
}

function resolveQueueHosting(queue: QueueOptions | undefined, host: ViteHubHost | undefined, postgresDatabase = false): string {
  const hosting = getHostingProvider(host)
  if (hosting) return hosting
  if (host === "node") return normalizeQueueOptions(queue, { hosting: "node-server", postgresDatabase })?.driver ?? "local"
  return normalizeQueueForHosting(queue, hosting)?.driver || "vercel"
}

function supportsCloudflareQueues(nitro: Record<string, unknown>): boolean {
  return !(resolveHostPreset({ nitro }) ?? "").replaceAll("-", "_").includes("cloudflare_pages")
}

function isGeneratedNitroRegistration(value: unknown, generatedPath: string): boolean {
  return typeof value === "string"
    && (value === generatedPath || value.replaceAll("\\", "/").endsWith(`/${generatedPath}`))
}

function isGeneratedNetlifyConsumer(value: unknown, netlifyConsumer: string): boolean {
  return typeof value === "string" && value.replaceAll("\\", "/").endsWith(netlifyConsumer)
}

function isGeneratedVercelConsumer(value: unknown, vercelConsumerDir: string): boolean {
  return typeof value === "string" && value.replaceAll("\\", "/").includes(`${vercelConsumerDir}/`)
}

function hostsVercelQueueConsumers(nitro: Record<string, unknown>): boolean {
  const hosting = getHostingProvider(resolveHost({ nitro }))
  return hosting === "vercel" || (hosting === undefined && Boolean(process.env.VERCEL))
}

async function addVercelQueueConsumers(kit: ReturnType<typeof createNitroServerKit>, definitions: DiscoveredQueueDefinition[], root: string | undefined, owner: ViteHubGeneratedOwner) {
  const vercel = cloneNitroConfig(kit.config.vercel)
  const functionRules = cloneNitroConfig(vercel.functionRules)
  const options = await readQueueDefinitionsBuildOptions(definitions)
  for (const [index, consumer] of createVercelQueueConsumerRoutes(definitions, owner).entries()) {
    const rule = cloneNitroConfig(functionRules[consumer.route])
    kit.addHandler({ handler: root ? resolve(root, consumer.handler) : consumer.handler, lazy: false, meta: { ...ownAccessHandlerMeta }, route: consumer.route })
    functionRules[consumer.route] = {
      ...rule,
      environment: { ...cloneNitroConfig(rule.environment), [vercelQueueFunctionEnv]: consumer.consumer },
      experimentalTriggers: [createVercelQueueTrigger(consumer.consumer, consumer.topic, options[index]!)],
    }
  }
  kit.config.vercel = { ...vercel, functionRules }
}

function hostsNetlifyQueueWorkloads(nitro: Record<string, unknown>): boolean {
  return getHostingProvider(resolveHost({ nitro })) === "netlify"
}

function netlifyQueueBuildPath(rootDir: string, directory: string, frameworkFunctions: unknown): string {
  const ancestors = [rootDir]
  while (!existsSync(resolve(ancestors.at(-1)!, ".git"))) {
    const parent = dirname(ancestors.at(-1)!)
    if (parent === ancestors.at(-1)) break
    ancestors.push(parent)
  }
  const repo = existsSync(resolve(ancestors.at(-1)!, ".git")) ? ancestors.at(-1)! : rootDir
  const configs = ancestors.slice(0, ancestors.indexOf(repo) + 1).filter(parent => existsSync(resolve(parent, "netlify.toml")))
  const readConfig = (parent: string) => cloneNitroConfig(parseTOML(readFileSync(resolve(parent, "netlify.toml"), "utf8")))
  const repoConfig = configs.includes(repo) ? readConfig(repo) : {}
  const siteConfig = configs.length ? readConfig(configs[0]!) : {}
  const base = cloneNitroConfig(repoConfig.build).base
  const baseDir = typeof base === "string" ? resolve(repo, base) : repo
  const functions = relative(baseDir, directory)
  const refuse = (directory: string) => queueErrorDiagnostics.QUEUE_NETLIFY_FUNCTIONS_DIRECTORY_TAKEN({ directory, functions })

  for (const parent of new Set([rootDir, baseDir])) {
    for (const name of ["netlify/functions", "netlify-automatic-functions"]) {
      if (existsSync(resolve(parent, name))) throw refuse(name)
    }
  }

  const matches = (path: unknown) => typeof path === "string" && resolve(baseDir, path) === directory
  const configuredFunctions = (config: Record<string, unknown>) => [cloneNitroConfig(config.build).functions, cloneNitroConfig(config.functions).directory]
  for (const config of [repoConfig, siteConfig]) {
    for (const settings of [config, ...Object.values(cloneNitroConfig(config.context)).map(cloneNitroConfig)]) {
      const build = cloneNitroConfig(settings.build)
      if (build.base !== undefined && (typeof build.base !== "string" || resolve(repo, build.base) !== baseDir)) throw refuse("Netlify base override")
      for (const path of configuredFunctions(settings)) {
        if (path !== undefined && !matches(path)) throw refuse(String(path))
      }
    }
  }
  if (frameworkFunctions !== undefined && !matches(frameworkFunctions)) throw refuse(String(frameworkFunctions))
  if (process.env.NETLIFY || process.env.NETLIFY_LOCAL) {
    if (typeof base !== "string") throw refuse('no explicit [build].base in the repository netlify.toml')
    if (!configuredFunctions(siteConfig).some(matches)) throw refuse("no explicit functions directory in netlify.toml")
  }
  return functions
}

const queueNetlifyModules = new WeakSet<object>()

interface NetlifyNitro {
  hooks: { hook: (name: "compiled", callback: () => Promise<void>) => void }
  logger?: { info: (message: string) => void }
  options: { baseURL?: string, netlify?: { config?: Record<string, unknown> }, preset?: string, rootDir: string }
}

function queueNetlifyModule(workloads: { options: QueueBuildOptions, workload: ReturnType<typeof createNetlifyQueueWorkloads>[number] }[]) {
  const module = (nitro: NetlifyNitro) => {
    if (nitro.options.preset !== "netlify") return
    const directory = resolve(nitro.options.rootDir, netlifyQueueFunctionsDir)
    const netlify = nitro.options.netlify ??= {}
    const config = netlify.config ??= {}
    const build = cloneNitroConfig(config.build)
    config.build = { ...build, functions: netlifyQueueBuildPath(nitro.options.rootDir, directory, build.functions) }
    const route = `${(nitro.options.baseURL ?? "/").replace(/\/+$/, "")}${netlifyQueueConsumerRoute}`
    nitro.hooks.hook("compiled", async () => {
      await mkdir(directory, { recursive: true })
      const files = new Set(workloads.map(({ workload }) => workload.file))
      await Promise.all((await readdir(directory)).filter(file => !files.has(file)).map(file => rm(resolve(directory, file), { force: true, recursive: true })))
      await Promise.all(workloads.map(({ options, workload }) => writeFile(resolve(directory, workload.file), renderNetlifyQueueWorkload(workload, route, options))))
      const log = nitro.logger?.info.bind(nitro.logger) ?? console.info
      log(`[vitehub:queue] Netlify runs ${workloads.length === 1 ? "the Queue Definition" : `${workloads.length} Queue Definitions`} with Async Workloads. Turn on the Async Workloads extension for the site in the Netlify UI: the build cannot check it, and a send fails with QUEUE_NETLIFY_SEND_REFUSED without it.`)
      const unlimited = workloads.filter(({ options }) => options.concurrency !== undefined || options.maxBatchSize !== undefined).map(({ workload }) => `"${workload.name}"`)
      if (unlimited.length) log(`[vitehub:queue] Netlify runs each event alone, so \`concurrency\` and \`maxBatchSize\` of ${unlimited.join(", ")} have no effect.`)
      if (!process.env.NETLIFY) log("[vitehub:queue] The Async Workloads build step finds no workload when the Netlify CLI runs on Node 24 or newer. For `netlify deploy --build` on this computer, run the Netlify CLI on Node 22.")
    })
  }
  queueNetlifyModules.add(module)
  return module
}

async function addNetlifyQueueWorkloads(kit: ReturnType<typeof createNitroServerKit>, definitions: DiscoveredQueueDefinition[], handler: string) {
  if (!definitions.length) return
  const options = await readQueueDefinitionsBuildOptions(definitions)
  kit.addHandler({ handler, lazy: false, meta: { ...ownAccessHandlerMeta }, route: netlifyQueueConsumerRoute })
  const workloads = createNetlifyQueueWorkloads(definitions).map((workload, index) => ({ options: options[index]!, workload }))
  kit.config.modules = [queueNetlifyModule(workloads), ...(Array.isArray(kit.config.modules) ? kit.config.modules : [])]
}

const queueWranglerModules = new WeakSet<object>()

function queueWranglerModule(consumers: CloudflareQueueBindings["consumers"]) {
  const module = (nitro: {
    hooks: { hook: (name: "compiled", callback: () => Promise<void>) => void }
    options: { cloudflare?: { deployConfig?: boolean }, output: { serverDir: string } }
  }) => {
    nitro.hooks.hook("compiled", async () => {
      if (nitro.options.cloudflare?.deployConfig === false) return
      await finalizeCloudflareQueueConsumers(nitro.options.output.serverDir, consumers)
    })
  }
  queueWranglerModules.add(module)
  return module
}

async function mergeNitroConfig(config: object, value: unknown, queue: QueueOptions | undefined, root: string, definitions: DiscoveredQueueDefinition[]): Promise<Record<string, unknown>> {
  const providerOutput = useProviderOutputCatalog(config)
  const nitro = cloneNitroConfig(value)
  if (Array.isArray(nitro.modules)) nitro.modules = nitro.modules.filter(module => !queueWranglerModules.has(module) && !queueNetlifyModules.has(module))
  const nitroHosting = getHostingProvider(resolveHost({ nitro }))
  const normalizedQueue = normalizeQueueForHosting(queue, nitroHosting)
  const providerMismatch = queue !== false && nitroHosting && queue && normalizedQueue === undefined
  const runtimeEnabled = queue !== false && !providerMismatch
  const nitroOwnsPaths = hasNitroConfigContext(config)
  const owner = viteHubGeneratedOwner(config)
  const paths = queueGeneratedPaths(owner)
  const plugin = nitroOwnsPaths ? resolve(root, paths.plugin) : paths.plugin
  const middleware = nitroOwnsPaths ? resolve(root, paths.middleware) : paths.middleware
  nitro.plugins = Array.isArray(nitro.plugins)
    ? nitro.plugins.filter(entry => !isGeneratedNitroRegistration(entry, paths.plugin))
    : []
  nitro.handlers = Array.isArray(nitro.handlers)
    ? nitro.handlers.filter(handler => !isGeneratedNitroRegistration(handler?.handler, paths.middleware) && !isGeneratedNetlifyConsumer(handler?.handler, paths.netlifyConsumer) && !isGeneratedVercelConsumer(handler?.handler, paths.vercelConsumerDir))
    : []
  const kit = createNitroServerKit(nitro)
  if (!runtimeEnabled) {
    contributeCloudflareProviderOutput(providerOutput, { owner: "queue" })
    return composeNitroCloudflareProviderOutput(providerOutput, kit.config, value)
  }
  kit.addPlugin(plugin, "start")
  kit.addHandler({ handler: middleware, middleware: true, route: "/**" }, "start")
  const queueHosting = resolveQueueHosting(queue, resolveQueueHost(config, nitro))
  const resolvedVercelQueue = queueHosting === "vercel" ? normalizeQueueOptions(queue, { hosting: queueHosting }) : undefined
  if (resolvedVercelQueue && resolvedVercelQueue.driver === "vercel" && hostsVercelQueueConsumers(nitro)) {
    await addVercelQueueConsumers(kit, definitions, nitroOwnsPaths ? root : undefined, owner)
  }
  if (queueHosting === "netlify" && hostsNetlifyQueueWorkloads(nitro) && normalizeQueueOptions(queue, { hosting: queueHosting })?.driver === "netlify") {
    await addNetlifyQueueWorkloads(kit, definitions, nitroOwnsPaths ? resolve(root, paths.netlifyConsumer) : paths.netlifyConsumer)
  }
  if (queueHosting !== "cloudflare") {
    contributeCloudflareProviderOutput(providerOutput, { owner: "queue" })
    return composeNitroCloudflareProviderOutput(providerOutput, kit.config, value)
  }
  const cloudflare = cloneNitroConfig(nitro.cloudflare)
  const wrangler = cloneNitroConfig(cloudflare.wrangler)
  const compatibilityFlags = Array.isArray(wrangler.compatibility_flags) ? [...wrangler.compatibility_flags] : []
  if (!compatibilityFlags.includes("nodejs_compat")) compatibilityFlags.push("nodejs_compat")
  const cloudflareQueues = supportsCloudflareQueues(nitro)
  const rollupConfig = cloneNitroConfig(nitro.rollupConfig)
  const resolvedQueue = normalizeQueueOptions(queue, { hosting: queueHosting })
  const generated = await createCloudflareQueueBindings(definitions, resolvedQueue?.driver === "cloudflare" ? resolvedQueue.namePrefix : undefined)
  const baseNitro = {
    ...nitro,
    ...(cloudflareQueues ? { rollupConfig: { ...rollupConfig, external: mergeNitroExternal(rollupConfig.external, "cloudflare:workers") } } : {}),
    cloudflare: { ...cloudflare, wrangler: { ...wrangler, compatibility_flags: compatibilityFlags } },
    handlers: kit.config.handlers,
    plugins: kit.config.plugins,
  }
  if (!generated) {
    contributeCloudflareProviderOutput(providerOutput, { owner: "queue" })
    return composeNitroCloudflareProviderOutput(providerOutput, baseNitro, value)
  }
  const binding = resolvedQueue?.driver === "cloudflare" && typeof resolvedQueue.binding === "string" ? resolvedQueue.binding : undefined
  if (binding && generated.producers.length > 1) {
    throw queueErrorDiagnostics.QUEUE_BINDING_CONFLICT()
  }
  const generatedProducers = binding ? generated.producers.map(producer => ({ ...producer, binding })) : generated.producers
  contributeCloudflareProviderOutput(providerOutput, {
    owner: "queue",
    queues: {
      ...(cloudflareQueues ? { consumers: generated.consumers } : {}),
      producers: generatedProducers,
    },
  })
  if (cloudflareQueues && generated.consumers.some(consumer => consumer.max_retries !== undefined || consumer.max_concurrency !== undefined || consumer.dead_letter_queue !== undefined || consumer.max_batch_timeout !== undefined || consumer.retry_delay !== undefined)) {
    const modules = Array.isArray(nitro.modules) ? nitro.modules : []
    nitro.modules = [queueWranglerModule(generated.consumers), ...modules]
  }
  return composeNitroCloudflareProviderOutput(providerOutput, { ...baseNitro, modules: nitro.modules }, value)
}

export function hubQueue(options?: QueueOptions, internalOptions: QueueVitePluginInternalOptions = {}): QueueVitePlugin {
  let resolved: ResolvedConfig | undefined
  let queue: QueueOptions | undefined = options
  let hosting = "vercel"
  let cloudflareQueues = true
  let configuredDefinitions: DiscoveredQueueDefinition[] = []
  let contributions: CollectedQueueContribution[] = []
  let localDevelopment = false
  let preview = false
  let nitroQueue: QueueOptions | undefined = queue
  let writtenQueue: NormalizedQueueOptions | undefined
  let nuxtConfiguredDefinitions: DiscoveredQueueDefinition[] | undefined
  let nuxtProjectRoot: string | undefined
  let resolveNuxtDefinitions: (() => DiscoveredQueueDefinition[]) | undefined
  let nuxtServerQueueDirs: string[] = []
  const resolvedConfigs = new Map<string, ResolvedConfig>()
  const queueOptions = new Map<string, QueueOptions | undefined>()
  const nuxtStates = new Map<string, {
    nuxtConfiguredDefinitions: DiscoveredQueueDefinition[]
    nuxtProjectRoot: string
    resolveNuxtDefinitions: () => DiscoveredQueueDefinition[]
  }>()
  const buildStates = new WeakMap<ResolvedConfig, {
    configuredDefinitions: DiscoveredQueueDefinition[]
    contributions: CollectedQueueContribution[]
    nuxtConfiguredDefinitions: DiscoveredQueueDefinition[] | undefined
    queue: QueueOptions | undefined
    resolveDefinitions: () => DiscoveredQueueDefinition[]
    resolveNuxtDefinitions: (() => DiscoveredQueueDefinition[]) | undefined
    resolved: ResolvedConfig
    validatesNitroDefinitions: boolean
  }>()
  let validatesNitroDefinitions = false
  let serverDirs: string[] | undefined
  async function collectPluginQueueContributions(plugins: readonly unknown[] | undefined, root: string, projectRoot = resolveViteHubProjectRoot(root), dirs = serverDirs) {
    return await collectQueueContributions(plugins, { projectRoot, root, serverDirs: dirs })
  }
  function discoverViteQueueDefinitions(viteRoot: string, outputRoot: string, found: CollectedQueueContribution[]): DiscoveredQueueDefinition[] {
    return resolve(viteRoot) === outputRoot && !serverDirs
      ? discoverQueueDefinitions({ contributions: found, rootDir: viteRoot })
      : discoverQueueDefinitions({ contributions: found, rootDir: outputRoot, serverDirs })
  }
  function discoverCurrentQueueDefinitions(): DiscoveredQueueDefinition[] {
    return resolveNuxtDefinitions?.() ?? (resolved && buildStates.get(resolved)?.resolveDefinitions())
      ?? discoverQueueDefinitions({ contributions, rootDir: resolved?.root ?? process.cwd() })
  }
  let databasePlugin: DatabaseVitePlugin | undefined
  let postgresDatabase = false
  const database = () => ({ default: databasePlugin?.api?.getConfig?.()?.databases.default !== undefined, import: internalOptions.databaseImport, postgres: postgresDatabase })
  let generatedOwner: ViteHubGeneratedOwner = "app"
  const nodeWrites = new Map<string, {
    cloudflareQueues: boolean
    definitions: DiscoveredQueueDefinition[] | undefined
    development: boolean
    nitroQueue: QueueOptions | undefined
    owner: ViteHubGeneratedOwner
    postgres: boolean
    queue: QueueOptions | undefined
  }>()
  function recordNodeWrite(rootDir: string, queue: QueueOptions | undefined, host: ViteHubHost | undefined, definitions: DiscoveredQueueDefinition[] | undefined) {
    if (host !== "node") return
    nodeWrites.set(rootDir, { cloudflareQueues, definitions, development: localDevelopment, nitroQueue, owner: generatedOwner, postgres: postgresDatabase, queue })
  }

  return {
    name: "@vite-hub/queue/vite",
    api: {
      deploymentEnv: context => queueDeploymentEnv(writtenQueue ?? normalizeQueueOptions(nitroQueue === false ? false : queue, { hosting: context.host, postgresDatabase })),
    },
    vitehub: {
      durability: () => {
        const resolvedQueue = writtenQueue ?? (nitroQueue === false ? undefined : normalizeQueueOptions(queue, { hosting }))
        if (!resolvedQueue || !resolvedQueue.driver) return []
        const base: unknown = Reflect.get(resolvedQueue, "base")
        const database: unknown = Reflect.get(resolvedQueue, "database")
        const input = { driver: resolvedQueue.driver, ...(typeof base === "string" ? { base } : {}), ...(typeof database === "string" ? { database } : {}) }
        return [{ export: "queueDurability", input, module: durabilityModuleFile(import.meta.url), primitive: "queue" }]
      },
      operations: [{ export: "queueOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).queueOperations, module: operationsModule }],
      inspect: () => {
        const resolvedQueue = normalizeQueueOptions(queue, { hosting })
        if (!resolvedQueue?.driver) return
        const rootDir = resolved?.root ?? process.cwd()
        const projectRoot = nuxtProjectRoot ?? (resolved && frameworkProjectRoot(resolved)) ?? resolveViteHubProjectRoot(rootDir)
        return {
          definitions: [{
            kind: "queue",
            label: "Queues",
            list: () => inspectQueueDefinitions({ projectRoot, rootDir }, discoverCurrentQueueDefinitions()),
          }],
          resources: () => resolvedQueue.driver === "cloudflare"
            ? inspectQueueResources({ binding: resolvedQueue.binding, namePrefix: resolvedQueue.namePrefix, projectRoot, rootDir }, discoverCurrentQueueDefinitions())
            : [],
        }
      },
      cli: async () => {
        return {
          namespaces: [],
          provision: [createQueueProvisionStep(
            discoverCurrentQueueDefinitions,
            () => {
              const resolvedQueue = normalizeQueueOptions(queue, { hosting: "cloudflare" })
              return resolvedQueue?.driver === "cloudflare" ? resolvedQueue.namePrefix : undefined
            },
          )],
        }
      },
      queue: {
        async createNitroConfig({ development = false, nitro, projectRoot, root, serverDirs, viteConfig }) {
          const config = viteConfig ?? { [VITEHUB_NITRO_CONFIG_CONTEXT]: true, nitro }
          if (viteConfig) generatedOwner = viteHubGeneratedOwner(viteConfig)
          const resolvedConfig = resolvedConfigs.get(root)
          const state = resolvedConfig ? buildStates.get(resolvedConfig) : undefined
          const projectQueue = viteConfig
            ? getResolvedFeatureOptions<QueueOptions>(viteConfig, "queue") ?? options
            : state ? state.queue : queueOptions.has(root) ? queueOptions.get(root) : options
          nuxtProjectRoot = projectRoot
          if (viteConfig) contributions = await collectPluginQueueContributions(viteConfig.plugins, root, projectRoot, serverDirs)
          const nuxtContributions = contributions
          nuxtServerQueueDirs = [...new Set(serverDirs || [resolve(projectRoot, "server"), resolve(root, "server")])]
            .map(dir => `${resolve(dir, "queues").replace(/\\/g, "/")}/`)
          resolveNuxtDefinitions = () => discoverQueueDefinitions({ contributions: nuxtContributions, rootDir: root, serverDirs, serverRootDirs: [projectRoot, root] })
          const definitions = resolveNuxtDefinitions()
          nuxtConfiguredDefinitions = definitions
          const configuredNitro = await mergeNitroConfig(config, nitro, projectQueue, projectRoot, definitions)
          databasePlugin = findDatabasePlugin(viteConfig?.plugins) ?? databasePlugin
          const host = resolveQueueHost(config, configuredNitro)
          postgresDatabase = host === "node" && hasPostgresDefaultDatabase(databasePlugin)
          hosting = resolveQueueHosting(projectQueue, host, postgresDatabase)
          const nitroHosting = getHostingProvider(resolveHost({ nitro: configuredNitro }))
          const resolvedQueue = normalizeQueueOptions(projectQueue, { hosting: nitroHosting })
          nitroQueue = resolvedQueue?.driver && nitroHosting && resolvedQueue.driver !== nitroHosting ? false : projectQueue
          cloudflareQueues = supportsCloudflareQueues(configuredNitro)
          localDevelopment = development
          const nuxtState = { nuxtConfiguredDefinitions, nuxtProjectRoot, resolveNuxtDefinitions }
          nuxtStates.set(root, nuxtState)
          if (state) Object.assign(state, nuxtState)
          writtenQueue = await writeQueueNitroIntegration(projectRoot, nitroQueue, hosting, cloudflareQueues, definitions, localDevelopment, internalOptions.importBase, database(), generatedOwner)
          recordNodeWrite(projectRoot, projectQueue, host, definitions)
          return configuredNitro
        },
      },
    },
    async config(config, env) {
      preview = env?.isPreview === true
      generatedOwner = viteHubGeneratedOwner(config)
      queue = getResolvedFeatureOptions<QueueOptions>(config, "queue") ?? options
      queueOptions.set(resolve(config.root || process.cwd()), queue)
      // SAFETY: Vite preserves this ViteHub server directory field on config, while UserConfig omits framework extensions.
      serverDirs = (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS] ?? serverDirs
      const root = config.root || process.cwd()
      const configuredRoot = frameworkProjectRoot(config)
      const outputRoot = configuredRoot ?? resolve(root)
      contributions = await collectPluginQueueContributions(config.plugins, root, configuredRoot)
      const nitro = (config as { nitro?: unknown }).nitro
      ;(config as { nitro?: unknown }).nitro = await mergeNitroConfig(config, nitro, queue, outputRoot, discoverViteQueueDefinitions(root, outputRoot, contributions))
      if (process.env.VITEST) {
        const testConfig: UserConfig & { test: { setupFiles: string[] } } = {
          test: { setupFiles: [resolve(outputRoot, queueGeneratedPaths(generatedOwner).testSetup)] },
        }
        return testConfig
      }
    },
    async configResolved(config) {
      resolved = config
      generatedOwner = viteHubGeneratedOwner(config)
      const configuredRoot = frameworkProjectRoot(config)
      const nuxtState = nuxtStates.get(config.root) ?? (configuredRoot ? nuxtStates.get(configuredRoot) : undefined)
      nuxtConfiguredDefinitions = nuxtState?.nuxtConfiguredDefinitions
      nuxtProjectRoot = nuxtState?.nuxtProjectRoot
      resolveNuxtDefinitions = nuxtState?.resolveNuxtDefinitions
      const outputRoot = nuxtProjectRoot ?? configuredRoot ?? resolve(config.root)
      for (const root of new Set([config.root, outputRoot])) resolvedConfigs.set(root, config)
      queue = getResolvedFeatureOptions<QueueOptions>(config, "queue") ?? options
      for (const root of new Set([config.root, outputRoot])) queueOptions.set(root, queue)
      const configuredNitro = (config as { nitro?: unknown }).nitro
      contributions = await collectPluginQueueContributions(config.plugins, config.root, nuxtProjectRoot ?? configuredRoot)
      const resolveContributions = contributions
      const resolveDefinitions = resolveNuxtDefinitions ?? (() => discoverViteQueueDefinitions(config.root, outputRoot, resolveContributions))
      configuredDefinitions = resolveDefinitions()
      const nitro = await mergeNitroConfig(config, configuredNitro, queue, outputRoot, configuredDefinitions)
      ;(config as { nitro?: unknown }).nitro = nitro
      databasePlugin = findDatabasePlugin(config.plugins) ?? databasePlugin
      await databasePlugin?.api?.whenConfigResolved?.()
      const host = resolveQueueHost(config, nitro)
      postgresDatabase = host === "node" && hasPostgresDefaultDatabase(databasePlugin)
      hosting = resolveQueueHosting(queue, host, postgresDatabase)
      cloudflareQueues = supportsCloudflareQueues(nitro)
      const nitroHosting = getHostingProvider(resolveHost({ nitro }))
      const resolvedQueue = normalizeQueueOptions(queue, { hosting: nitroHosting })
      nitroQueue = resolvedQueue?.driver && nitroHosting && resolvedQueue.driver !== nitroHosting ? false : queue
      validatesNitroDefinitions = hasNitroConfigContext(config) && nitroQueue !== false
      localDevelopment = config.command === "serve" && !preview
      writtenQueue = await writeQueueNitroIntegration(outputRoot, nitroQueue, hosting, cloudflareQueues, configuredDefinitions, localDevelopment, internalOptions.importBase, database(), generatedOwner)
      recordNodeWrite(outputRoot, queue, host, configuredDefinitions)
      buildStates.set(config, {
        configuredDefinitions,
        contributions,
        nuxtConfiguredDefinitions,
        queue,
        resolveDefinitions,
        resolveNuxtDefinitions,
        resolved: config,
        validatesNitroDefinitions,
      })
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) {
        return
      }
      return {
        resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) },
      }
    },
    async handleHotUpdate(context) {
      const file = context.file.replace(/\\/g, "/")
      const isDirectoryDefinition = /\.(?:c|m)?[jt]s$/i.test(file)
        && (/\/server\/queues\//.test(file) || nuxtServerQueueDirs.some(dir => file.startsWith(dir)))
      if (!/\.queue\.(?:c|m)?[jt]s$/i.test(file) && !isDirectoryDefinition) return
      resolved = context.server.config
      const outputRoot = nuxtProjectRoot || frameworkProjectRoot(resolved) || resolve(resolved.root)
      const definitions = resolveNuxtDefinitions?.() ?? discoverViteQueueDefinitions(resolved.root, outputRoot, contributions)
      writtenQueue = await writeQueueNitroIntegration(outputRoot, nitroQueue, hosting, cloudflareQueues, definitions, localDevelopment, internalOptions.importBase, database(), generatedOwner)
    },
    async buildStart() {
      const databaseConfig = databasePlugin?.api?.getConfig?.()
      if (!databaseConfig) return
      postgresDatabase = databaseConfig.databases.default?.dialect === "postgresql"
      for (const [rootDir, write] of nodeWrites) {
        if (write.postgres === postgresDatabase) continue
        write.postgres = postgresDatabase
        hosting = resolveQueueHosting(write.queue, "node", postgresDatabase)
        writtenQueue = await writeQueueNitroIntegration(rootDir, write.nitroQueue, hosting, write.cloudflareQueues, write.definitions, write.development, internalOptions.importBase, database(), write.owner)
      }
    },
    buildEnd(error) {
      // SAFETY: Vite's environment config has the resolved config used to record this build state.
      const config = (this.environment?.config as ResolvedConfig | undefined) ?? resolved
      const state = config ? buildStates.get(config) : undefined
      if (error || !state || shouldSkipViteProviderBuild(state.resolved.command)) return
      if (state.resolveNuxtDefinitions && state.nuxtConfiguredDefinitions) {
        resolveStableQueueDefinitions(state.resolveNuxtDefinitions, state.nuxtConfiguredDefinitions, "Nuxt")
      }
      else if (state.validatesNitroDefinitions) {
        resolveStableQueueDefinitions(state.resolveDefinitions, state.configuredDefinitions, "Nitro")
      }
    },
  }
}
