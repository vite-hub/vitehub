import { durabilityModuleFile } from "@vite-hub/internal/durability"
import { invariant } from "@vite-hub/internal/invariant"
import { workflowDurabilityUrl } from "./durability.ts"
import { ownModule } from "@vite-hub/internal/build/paths"
import { workflowRuntimeModule } from "./internal/runtime-modules.ts"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { resolve } from "node:path"

import { encodeProviderOutputAliases, resolveViteHubBundleDefines } from "@vite-hub/internal/build/bundle-options"
import { contributeProviderDeploymentOutput, createDefaultCloudflareOutputRoot, createDefaultVercelOutputRoot, createProviderDeploymentOutputGenerationState, finalizeProviderDeploymentOutputs, getProviderOutputCatalog, getProviderRuntimeModule, getVercelRuntimePackages, shouldSkipViteProviderBuild, useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import { providerOutputAliasSources, removeProviderOutputArtifactDir, retainProviderOutputAliases, retainProviderOutputSources } from "@vite-hub/internal/build/provider-output-sources"
import { collectViteHubProviderImportAliases, contributeServerEnv, createNoExternalAddition, createProviderOutputEnvironmentOwner, isServerEnvironment, resolveNitroVercelFunctionName, resolveViteHubProjectRoot, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS, viteHubGeneratedOwner } from "@vite-hub/internal/build/vite"
import { normalizeHosting } from "@vite-hub/internal/hosting"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { errorCode } from "@vite-hub/internal/runtime/request-log"

import { normalizeWorkflowOptions } from "./config.ts"
import { workflowDeploymentEnv } from "./deployment-env.ts"
import { workflowServerEnv } from "./server-env.ts"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { OperationContributionEntry } from "@vite-hub/internal/operations"
import { collectWorkflowContributions } from "./contributions.ts"
import { inspectWorkflowDefinitions, inspectWorkflowResources } from "./inspect.ts"
import { discoverWorkflowDevDefinitions, registersAgentWorkflows, workflowDevGeneratedDirectory, workflowTestSetupFile, writeWorkflowDevRegistryFiles } from "./internal/dev-registry.ts"
import { writeWorkflowTypes } from "./internal/registry-types.ts"
import { addVercelWorkflowNitroRoutes, assertVercelWorkflowsRunNatively, createCloudflareWorkflowNitroConfig, createOptionalPackagesPlugin, createVercelWorkflowModuleTransform, createVercelWorkflowTransformPlugin, discoverWorkflowProviderSources, generateWorkflowProviderOutputs, hasVercelNativeWorkflowEntry, resolveVercelNativeWorkflowAliases, resolveVercelWorkflowWorld, resolveWorkflowProviderOutputs, workflowPackageName, writeNitroVercelNativeWorkflowOutput, writeProviderEntries } from "./internal/vite-build.ts"

import type { CollectedWorkflowContribution } from "./contributions.ts"
import type { WorkflowVercelNitroRegistry } from "./internal/dev-registry.ts"
import type { AgentWorkflowModules, VercelWorkflowModuleTransform } from "./internal/vite-build.ts"
import type { ResolvedWorkflowOptions, WorkflowOptions } from "./types.ts"
import type { ProviderDeploymentOutputGeneration, ProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import type { ProviderOutputEnvironmentOwner, ViteHubGeneratedOwner, ViteHubProviderImportContributor } from "@vite-hub/internal/build/vite"
import type { ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { Plugin, ResolvedConfig, Rolldown, UserConfig } from "vite"
import { workflowErrorDiagnostics } from "./error-diagnostics.ts"

export { discoverWorkflowDefinitions } from "./discovery.ts"
export {
  collectWorkflowContributions,
  describeWorkflowContribution,
  type CollectedWorkflowContribution,
  type WorkflowContributingPlugin,
  type WorkflowContribution,
  type WorkflowContributionContext,
  type WorkflowContributionFactory,
} from "./contributions.ts"
export { createWorkflowTypes } from "./internal/registry-types.ts"
export { inspectWorkflowDefinitions, inspectWorkflowResources, type WorkflowInspectionOptions, workflowConsoleSection } from "./inspect.ts"

interface WorkflowNitroConfigOptions {
  nitro: Record<string, unknown>
  projectRoot: string
  serverDirs?: string[]
  transformRegistry?: (code: string, id: string) => string | Promise<string>
  viteConfig?: UserConfig
}

/** Other owners write Workflow runtime paths into their generated code with this. */
export { workflowRuntimeModule }

type WorkflowNitro = Parameters<ProviderOutputEnvironmentOwner["nitro"]["setup"]>[0] & {
  options: { alias?: Record<string, string> }
  hooks?: { hook: (name: "compiled", callback: () => Promise<void>) => unknown }
}

export type WorkflowVitePlugin = Plugin & { nitro?: { name: string, setup: (nitro: WorkflowNitro) => void } } & {
  /** The variables that Workflow reads on the deployed host. See `workflowDeploymentEnv()`. */
  api: { deploymentEnv: DeploymentEnvContribution }
  vitehub?: ViteHubInspectionPluginMetadata & DurabilityPluginMetadata & {
    operations?: readonly OperationContributionEntry[]
    workflow?: {
      createNitroConfig?: (options: WorkflowNitroConfigOptions) => Promise<Record<string, unknown>>
      prepareSeparateNitroBuild?: (config: ResolvedConfig) => void
      prepareScheduleRuntime?: (artifactDir?: string, config?: ResolvedConfig) => Promise<{
        bundleAlias: Record<string, string>
        bundlePlugins?: Rolldown.Plugin[]
        native: boolean
        registryFile: string
        runtimeModules: { state: string, vercelVite: string }
      } | undefined>
    }
  }
}

interface AgentWorkflowRegistryPlugin extends Plugin {
  vitehub?: {
    agent?: {
      transformWorkflowRegistry?: (code: string, id: string) => string | Promise<string>
      workflowModules?: AgentWorkflowModules
    }
  }
}

function agentWorkflowModules(plugins: unknown): AgentWorkflowModules | undefined {
  for (const plugin of [plugins].flat(Infinity)) {
    // SAFETY: Vite plugin objects may expose ViteHub's optional agent extension, which this reads defensively.
    const modules = (plugin as AgentWorkflowRegistryPlugin | null | undefined)?.vitehub?.agent?.workflowModules
    if (modules) return modules
  }
}

function agentWorkflowRegistryTransform(plugins: unknown): ((code: string, id: string) => string | Promise<string>) | undefined {
  for (const plugin of [plugins].flat(Infinity)) {
    // SAFETY: Vite plugin objects may expose this optional ViteHub Agent extension.
    const transform = (plugin as AgentWorkflowRegistryPlugin | null | undefined)?.vitehub?.agent?.transformWorkflowRegistry
    if (transform) return transform
  }
}

const noExternalAddition = createNoExternalAddition(workflowPackageName)
const workflowBuildAssociation = Symbol("vitehubWorkflowBuildAssociation")
const workflowEnvironmentAssociation = Symbol("vitehubWorkflowEnvironmentAssociation")

interface ScheduledWorkflowBuildConfig {
  config: ResolvedConfig
  providerOutput: ProviderOutputCatalog | undefined
  workflow: WorkflowOptions | undefined
  serverDirs: string[] | undefined
  environmentNames: Set<string>
  environmentAssociation?: object
}

interface InternalWorkflowModuleOptions {
  databaseImport?: string
  hosting?: string
  importBase?: string
  providerImportAliases?: Record<string, string>
  includeUserAppEntry?: boolean | string
  workspaceDependencyRuntimeImports?: {
    shellWorkspace?: string
  }
  workspaceRuntimeModule?: string
}

function retainContributions(contributions: readonly CollectedWorkflowContribution[], retainedSources: { resolve: (path: string) => string } | undefined): CollectedWorkflowContribution[] {
  return contributions.map(contribution => ({ ...contribution, definition: { ...contribution.definition, module: retainedSources?.resolve(contribution.definition.module) ?? contribution.definition.module } }))
}

function workflowProjectRoot(config: ResolvedConfig): string {
  const configured: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
  return resolveViteHubProjectRoot(config.root, { projectRoot: typeof configured === "string" ? configured : undefined })
}

function resolveStringAliases(config: ResolvedConfig): Record<string, string> {
  return encodeProviderOutputAliases(config.resolve.alias)
}

const databaseVitePluginName = "@vite-hub/database/vite"

interface DatabaseVitePlugin {
  api?: { getConfig?: () => { databases: Record<string, { dialect?: string } | undefined> } | undefined }
}

function findDatabasePlugin(plugins: readonly unknown[] | undefined): DatabaseVitePlugin | undefined {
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

function readPostgresDefaultDatabase(plugin: DatabaseVitePlugin | undefined): boolean | undefined {
  if (!plugin) return false
  const config = plugin.api?.getConfig?.()
  return config ? config.databases.default?.dialect === "postgresql" : undefined
}

export function hubWorkflow(workflow?: WorkflowOptions, internalOptions: InternalWorkflowModuleOptions = {}): WorkflowVitePlugin {
  let providerOutput: ProviderOutputCatalog | undefined
  const providerOutputGenerations = createProviderDeploymentOutputGenerationState()
  const providerOutputEnvironment = createProviderOutputEnvironmentOwner("@vite-hub/workflow/vite")
  let resolved: ResolvedConfig | undefined
  let startupBuild = false
  const allowsInline = () => !startupBuild
  const resolveWorkflow = (workflowOptions: WorkflowOptions | undefined) => normalizeWorkflowOptions(workflowOptions, { hosting: internalOptions.hosting, inline: allowsInline() })
  const resolveOutputs = (workflowOptions: WorkflowOptions | undefined, hosting = internalOptions.hosting) => resolveWorkflowProviderOutputs(workflowOptions, hosting, allowsInline())
  const scheduleBuildConfigs = new WeakMap<ResolvedConfig, {
    config: ResolvedConfig
    providerOutput: ProviderOutputCatalog | undefined
    workflow: WorkflowOptions | undefined
    serverDirs: string[] | undefined
    environmentNames: Set<string>
    environmentAssociation?: object
  }>()
  const scheduledBuildConfigsByRoot = new Map<string, ScheduledWorkflowBuildConfig[]>()
  const buildConfigs = new WeakMap<object, {
    config: ResolvedConfig
    providerOutput: ProviderOutputCatalog | undefined
    serverDirs: string[] | undefined
    workflow: WorkflowOptions | undefined
  }>()
  let serverDirs: string[] | undefined
  let contributions: CollectedWorkflowContribution[] = []
  async function collectPluginWorkflowContributions(plugins: readonly unknown[] | undefined, root: string, dirs = serverDirs): Promise<CollectedWorkflowContribution[]> {
    return await collectWorkflowContributions(plugins, { projectRoot: resolveViteHubProjectRoot(root), root, serverDirs: dirs })
  }
  const stagedArtifactDirs = new WeakMap<object, string>()
  const rejectedBuilds = new WeakSet<object>()
  const fallbackEnvironment = {}
  const buildEnvironment = (context: { environment?: object } | undefined): object =>
    context?.environment ?? context ?? fallbackEnvironment
  const shouldSkipProviderOutputEnvironment = (context: { environment?: { name?: string, config?: ResolvedConfig } } | undefined): boolean => {
    const environmentName = context?.environment?.name
    const config = context?.environment?.config ?? resolved
    const viteHubNitroContext = config && Reflect.get(config, VITEHUB_NITRO_CONFIG_CONTEXT) === true
    const ownerEnvironment = config?.environments?.nitro ? "nitro" : "ssr"
    return Boolean(environmentName && environmentName !== ownerEnvironment && viteHubNitroContext) || providerOutputEnvironment.defers(context)
  }

  function scheduledBuildConfig(config: ResolvedConfig, environmentName?: string): ScheduledWorkflowBuildConfig | undefined {
    const direct = scheduleBuildConfigs.get(config)
    if (direct) return direct
    const candidates = scheduledBuildConfigsByRoot.get(config.root) ?? []
    const catalog = getProviderOutputCatalog(config)
    // SAFETY: configResolved installs this private token on build options so Vite clones retain their owner.
    const association = config.build && (config.build as typeof config.build & { [workflowBuildAssociation]?: object })[workflowBuildAssociation]
    // SAFETY: configResolved installs this private token on Vite environment config objects.
    const environmentAssociation = (config as typeof config & { [workflowEnvironmentAssociation]?: object })[workflowEnvironmentAssociation]
    const publicDefine = JSON.stringify({
      publicUrl: config.define?.__VITEHUB_PUBLIC_URL__,
      base: config.define?.__VITEHUB_APP_BASE_URL__,
    })
    const matches = candidates.filter(candidate => {
      if (environmentAssociation && candidate.environmentAssociation === environmentAssociation) return true
      if (environmentName && candidate.environmentNames.size > 0 && !candidate.environmentNames.has(environmentName)) return false
      // SAFETY: buildStart exposes the resolved environment options object, which is the same object held by the owning config.
      if (environmentName && (candidate.config.environments?.[environmentName] as unknown) === (config as unknown)) return true
      if (catalog && candidate.providerOutput !== catalog) return false
      if (candidate.config.build.outDir !== config.build.outDir) return false
      const candidatePublicDefine = JSON.stringify({
        publicUrl: candidate.config.define?.__VITEHUB_PUBLIC_URL__,
        base: candidate.config.define?.__VITEHUB_APP_BASE_URL__,
      })
      if (candidatePublicDefine !== publicDefine) return false
      if (!association) return candidate.config.build === config.build
      // SAFETY: configResolved installs this private token on registered build options.
      return (candidate.config.build as typeof candidate.config.build & { [workflowBuildAssociation]?: object })[workflowBuildAssociation] === association
    })
    if (matches.length !== 1) throw workflowErrorDiagnostics.WORKFLOW_B0002({ root: config.root })
    const match = matches[0]!
    scheduleBuildConfigs.set(config, match)
    return match
  }

  function providerRuntimeImportAliases(provider: "cloudflare" | "vercel", generation?: ProviderDeploymentOutputGeneration, catalog = providerOutput): Record<string, string> {
    const database = getProviderRuntimeModule(catalog, "database", provider, generation)
    const blob = getProviderRuntimeModule(catalog, "blob", provider, generation)
    return {
      ...(database ? { "@vite-hub/database/runtime/registry": database } : {}),
      ...(blob ? { "@vite-hub/blob": blob } : {}),
    }
  }

  async function providerImportAliases(config = resolved): Promise<Record<string, string>> {
    if (!config) return { ...internalOptions?.providerImportAliases }
    const contributedAliases = await collectViteHubProviderImportAliases(config.plugins as Array<Plugin & ViteHubProviderImportContributor>)
    return {
      ...resolveStringAliases(config),
      ...contributedAliases,
      ...internalOptions?.providerImportAliases,
    }
  }

  async function prepareScheduleRuntime(artifactDir?: string, config = resolved) {
    invariant(config, "the Schedule plugin prepares the Workflow runtime during the build, after configResolved() sets the Vite config")
    const build = scheduledBuildConfig(config)
    const workflowOptions = build?.workflow ?? workflow
    if (resolveWorkflow(workflowOptions)?.driver !== "vercel") return
    const rootDir = workflowProjectRoot(config)
    const aliases = await providerImportAliases(config)
    // SAFETY: The framework adds optional forwarded server directories to the active Vite configuration.
    const workflowServerDirs = (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS] ?? build?.serverDirs
    const scheduleContributions = await collectPluginWorkflowContributions(config.plugins, config.root, workflowServerDirs)
    const providerSources = discoverWorkflowProviderSources(config.root, workflowServerDirs, scheduleContributions)
    const retainedSources = artifactDir
      ? await retainProviderOutputSources({
          aliases,
          artifactDir: resolve(artifactDir, ".vitehub", "workflow", "sources"),
          paths: [
            ...providerOutputAliasSources(aliases, [config.root]),
            ...providerSources.paths,
          ],
          roots: [config.root],
        })
      : undefined
    const definitionRootDir = retainedSources?.resolve(config.root) ?? config.root
    const retainedServerDirs = workflowServerDirs?.map(directory => retainedSources?.resolve(directory) ?? directory)
    const retainedAgentInstructions = new Map([...providerSources.agentInstructions]
      .map(([handler, instructions]) => [retainedSources?.resolve(handler) ?? handler, instructions]))
    const artifacts = await writeProviderEntries(rootDir, workflowOptions, {
      agent: agentWorkflowModules(config.plugins),
      workflow: internalOptions?.importBase,
      workspaceRuntime: internalOptions?.workspaceRuntimeModule,
      workspaceDependencies: internalOptions?.workspaceDependencyRuntimeImports,
    }, retainedServerDirs, internalOptions?.includeUserAppEntry, (config.plugins as AgentWorkflowRegistryPlugin[])
      .find(plugin => plugin.vitehub?.agent?.transformWorkflowRegistry)
      ?.vitehub?.agent?.transformWorkflowRegistry, definitionRootDir, artifactDir ? resolve(artifactDir, "output") : undefined, retainedAgentInstructions, true, retainedSources?.resolve(rootDir) ?? rootDir, artifactDir ? { projectRoot: rootDir, sourcesDir: resolve(artifactDir, ".vitehub", "workflow", "sources") } : undefined, retainContributions(scheduleContributions, retainedSources))
    assertVercelWorkflowsRunNatively(artifacts.providerDefinitions)
    const retainedAliases = retainedSources ? retainProviderOutputAliases(aliases, retainedSources) : aliases
    const native = hasVercelNativeWorkflowEntry(artifacts.vercelNativeFiles)
    const workflowRequire = native ? createRequire(import.meta.url) : undefined
    const workflowApi = workflowRequire?.resolve("workflow/api")
    return {
      bundleAlias: {
        ...retainedAliases,
        ...(workflowApi && workflowRequire
          ? {
              "@workflow/core/runtime/world-target": resolveVercelWorkflowWorld(workflowApi),
              "workflow/api": workflowApi,
              "workflow/runtime": workflowRequire.resolve("workflow/runtime"),
            }
          : {}),
      },
      bundlePlugins: [
        createOptionalPackagesPlugin(rootDir),
        ...(native ? [await createVercelWorkflowTransformPlugin(rootDir, artifactDir)] : []),
      ].filter((plugin): plugin is Rolldown.Plugin => Boolean(plugin)),
      native,
      registryFile: artifacts.registryFile,
      runtimeModules: { state: workflowRuntimeModule("state"), vercelVite: workflowRuntimeModule("vercel-vite") },
    }
  }

  function buildNeedsStartupRegistry(): boolean {
    if (!internalOptions.hosting) return false
    const outputs = resolveOutputs(workflow)
    return !outputs.cloudflare && !outputs.vercel
  }

  let devRootDir: string | undefined
  let nitroOptions: WorkflowNitro["options"] | undefined
  let vercelNativeEntry = false
  let separateNitroConfig: ResolvedConfig | undefined

  function addVercelWorkflowWebhookRoute(): void {
    if (startupBuild && vercelNativeEntry && nitroOptions) addVercelWorkflowNitroRoutes(nitroOptions)
  }
  let databasePlugin: DatabaseVitePlugin | undefined
  let postgresDatabaseImport: string | undefined

  function startupWorkflow(): false | ResolvedWorkflowOptions | undefined {
    return startupBuild
      ? devWorkflow && buildNeedsStartupRegistry() ? devWorkflow : undefined
      : devWorkflow ?? false
  }

  function postgresDatabaseImportFor(postgres: boolean | undefined): string | undefined {
    return devWorkflow?.driver === "openworkflow" && postgres ? internalOptions.databaseImport ?? "@vite-hub/database/postgres" : undefined
  }
  let devStartupPlugin: string | undefined
  let devWorkflow: ResolvedWorkflowOptions | undefined

  let reportedDevWorkflowError: string | undefined

  function resolveDevWorkflow(): ResolvedWorkflowOptions | undefined {
    try {
      const resolved = resolveWorkflow(workflow)
      reportedDevWorkflowError = undefined
      return resolved
    }
    catch (error) {
      if (!startupBuild) reportDevWorkflowError(error)
      return undefined
    }
  }

  function reportDevWorkflowError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    const code = errorCode(error)
    const report = code ? `${code}: ${message}` : message
    if (report === reportedDevWorkflowError) return
    reportedDevWorkflowError = report
    console.warn(`[vitehub:workflow] ${report} The dev server runs without Workflows until you fix the Workflow configuration.`)
  }

  let configPlugins: unknown
  let generatedOwner: ViteHubGeneratedOwner = "app"

  async function writeDevRegistry(rootDir: string, workflow: false | ResolvedWorkflowOptions | undefined, vercel?: WorkflowVercelNitroRegistry) {
    return await writeWorkflowDevRegistryFiles({
      agentModules: agentWorkflowModules(configPlugins),
      transformRegistry: agentWorkflowRegistryTransform(configPlugins),
      databaseImport: postgresDatabaseImport,
      definitions: workflow ? discoverWorkflowDevDefinitions(rootDir, serverDirs, registersAgentWorkflows(workflow), contributions) : [],
      dev: !startupBuild,
      importBase: internalOptions.importBase,
      projectRoot: rootDir,
      pluginPath: devStartupPlugin,
      owner: generatedOwner,
      vercel,
      workflow,
    })
  }

  function nitroOwnsVercelServer(config: ResolvedConfig, workflowOptions: WorkflowOptions | undefined): boolean {
    return Boolean(resolveOutputs(workflowOptions).vercel) && resolveNitroVercelFunctionName(config, "workflow") !== undefined
  }

  let vercelModuleTransform: VercelWorkflowModuleTransform | undefined

  async function prepareVercelNitroRegistry(config: ResolvedConfig): Promise<WorkflowVercelNitroRegistry> {
    const rootDir = workflowProjectRoot(config)
    const artifacts = await writeProviderEntries(rootDir, workflow, {
      agent: agentWorkflowModules(config.plugins),
      workflow: internalOptions.importBase,
      workspaceRuntime: internalOptions.workspaceRuntimeModule,
      workspaceDependencies: internalOptions.workspaceDependencyRuntimeImports,
    }, serverDirs, internalOptions.includeUserAppEntry, (config.plugins as AgentWorkflowRegistryPlugin[])
      .find(plugin => plugin.vitehub?.agent?.transformWorkflowRegistry)
      ?.vitehub?.agent?.transformWorkflowRegistry, config.root, undefined, undefined, true, rootDir, undefined, contributions)
    assertVercelWorkflowsRunNatively(artifacts.providerDefinitions)
    const native = hasVercelNativeWorkflowEntry(artifacts.vercelNativeFiles)
    vercelModuleTransform = native ? await createVercelWorkflowModuleTransform(rootDir) : undefined
    return { native, registryFile: artifacts.registryFile }
  }


  return {
    name: "@vite-hub/workflow/vite",
    api: {
      deploymentEnv: context => workflowDeploymentEnv(normalizeWorkflowOptions(workflow, { hosting: internalOptions.hosting ?? context.host, inline: allowsInline() })),
    },
    enforce: "pre",
    config: {
      order: "pre",
      async handler(config, env) {
        // SAFETY: ViteHub supplies this optional string-array extension during framework configuration.
        serverDirs = (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS]
        // SAFETY: This private fallback field is written before Vite resolves the config.
        const buildConfig = config as typeof config & { __vitehubWorkflowServerDirs?: string[] }
        buildConfig.__vitehubWorkflowServerDirs = serverDirs
        startupBuild = env.command === "build"
        generatedOwner = viteHubGeneratedOwner(config)
        configPlugins = config.plugins
        contributions = await collectPluginWorkflowContributions(config.plugins, resolve(config.root || process.cwd()))
        if (startupBuild && internalOptions.hosting) resolveWorkflow(workflow)
        devWorkflow = resolveDevWorkflow()
        contributeServerEnv(config, "workflow", workflowServerEnv(devWorkflow))
        if (startupBuild && !internalOptions.hosting && !resolveNitroVercelFunctionName(config, "workflow")) return
        const projectRoot = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        devRootDir = resolveViteHubProjectRoot(resolve(config.root || process.cwd()), { projectRoot: typeof projectRoot === "string" ? projectRoot : undefined })
        const { middleware, plugin } = await writeDevRegistry(devRootDir, startupBuild ? undefined : devWorkflow ?? false)
        devStartupPlugin = plugin
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        kit.addPlugin(plugin, "start")
        if (devWorkflow) kit.addHandler({ handler: middleware, middleware: true, route: "/**" }, "start")
        Reflect.set(config, "nitro", kit.config)
        if (process.env.VITEST) {
          const testConfig: UserConfig & { test: { setupFiles: string[] } } = {
            test: { setupFiles: [resolve(workflowDevGeneratedDirectory(devRootDir, generatedOwner), workflowTestSetupFile)] },
          }
          return testConfig
        }
      },
    },
    configureServer(server) {
      const rootDir = devRootDir
      const workflowConfig = devWorkflow
      if (!rootDir || !workflowConfig) return
      const watchedDirectories = (serverDirs ?? [resolve(rootDir, "server")]).map(directory => resolve(rootDir, directory))
      server.watcher.add([...watchedDirectories, rootDir])
      const refresh = async (path: string) => {
        const file = path.replace(/\\/g, "/")
        if (file.startsWith(`${workflowDevGeneratedDirectory(rootDir, generatedOwner).replace(/\\/g, "/")}/`)) return
        const environment = server.environments.nitro ?? server.environments.ssr
        const registryPath = resolve(workflowDevGeneratedDirectory(rootDir, generatedOwner), "dev-registry.mjs").replace(/\\/g, "/")
        const modules = [...(environment?.moduleGraph.getModulesByFile(file) ?? [])]
        const visited = new Set<typeof modules[number]>()
        let registryDependency = false
        while (modules.length) {
          const module = modules.pop()
          if (!module) continue
          if (visited.has(module)) continue
          visited.add(module)
          if (module.file?.replace(/\\/g, "/") === registryPath) {
            registryDependency = true
            break
          }
          modules.push(...module.importers)
        }
        const definitionFile = /\.(?:c|m)?[jt]s$/i.test(file) && /(?:\/workflows\/|\.workflow\.|\/agents\/|\.agent\.)/i.test(file)
        if (!definitionFile && !registryDependency) return
        const { changed } = await writeDevRegistry(rootDir, workflowConfig)
        await writeWorkflowTypes(rootDir, discoverWorkflowDevDefinitions(rootDir, serverDirs, registersAgentWorkflows(workflowConfig), contributions), internalOptions.importBase)
        const filesToInvalidate = new Set([
          ...changed,
          resolve(workflowDevGeneratedDirectory(rootDir, generatedOwner), "dev-registry.mjs"),
        ].map(file => file.replace(/\\/g, "/")))
        let invalidated = false
        for (const changedFile of filesToInvalidate) {
          for (const module of environment?.moduleGraph.getModulesByFile(changedFile) ?? []) {
            environment.moduleGraph.invalidateModule(module)
            invalidated = true
          }
        }
        if (invalidated) environment?.hot.send({ type: "full-reload", triggeredBy: path })
      }
      let pendingRefresh = Promise.resolve()
      for (const event of ["add", "change", "unlink"] as const) {
        server.watcher.on(event, path => {
          pendingRefresh = pendingRefresh.then(() => refresh(path)).catch(error => {
            server.config.logger.error(`[vitehub] Workflow dev registry update failed: ${error instanceof Error ? error.message : String(error)}`)
          })
        })
      }
    },
    async configResolved(config) {
      resolved = config
      configPlugins = config.plugins
      providerOutput = useProviderOutputCatalog(config)
      // SAFETY: The framework adds optional forwarded server directories to resolved Vite configuration.
      const buildConfig = config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[], __vitehubWorkflowServerDirs?: string[] }
      // SAFETY: This plugin owns the private association token on resolved build options.
      const buildWithAssociation = config.build as typeof config.build & { [workflowBuildAssociation]?: object }
      if (buildWithAssociation && !buildWithAssociation[workflowBuildAssociation]) {
        Object.defineProperty(buildWithAssociation, workflowBuildAssociation, {
          configurable: false,
          enumerable: true,
          value: {},
          writable: false,
        })
      }
      const environmentAssociation = {}
      for (const environment of Object.values(config.environments ?? {})) {
        Object.defineProperty(environment, workflowEnvironmentAssociation, {
          configurable: false,
          enumerable: false,
          value: environmentAssociation,
          writable: false,
        })
      }
      const buildServerDirs = buildConfig[VITEHUB_SERVER_DIRS] ?? buildConfig.__vitehubWorkflowServerDirs
      serverDirs = buildServerDirs
      contributions = await collectPluginWorkflowContributions(config.plugins, config.root)
      const scheduled = { config, providerOutput, workflow, serverDirs: buildServerDirs, environmentNames: new Set<string>(), environmentAssociation }
      scheduleBuildConfigs.set(config, scheduled)
      const configs = (scheduledBuildConfigsByRoot.get(config.root) ?? []).filter(previous => previous.config !== config)
      configs.push(scheduled)
      scheduledBuildConfigsByRoot.set(config.root, configs)
      if (devRootDir) {
        const projectRoot = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        devRootDir = resolveViteHubProjectRoot(config.root, { projectRoot: typeof projectRoot === "string" ? projectRoot : undefined })
        devWorkflow = resolveDevWorkflow()
        databasePlugin = findDatabasePlugin(config.plugins)
        postgresDatabaseImport = postgresDatabaseImportFor(readPostgresDefaultDatabase(databasePlugin))
        const vercel = startupBuild && devWorkflow && nitroOwnsVercelServer(config, workflow)
          ? await prepareVercelNitroRegistry(config)
          : undefined
        vercelNativeEntry = vercel?.native === true
        addVercelWorkflowWebhookRoute()
        await writeDevRegistry(devRootDir, startupBuild
          ? devWorkflow && (buildNeedsStartupRegistry() || vercel) ? devWorkflow : undefined
          : devWorkflow ?? false, vercel)
      }
      const typesRoot = devRootDir ?? resolveViteHubProjectRoot(config.root)
      const typesWorkflow = devRootDir ? devWorkflow : resolveDevWorkflow()
      await writeWorkflowTypes(typesRoot, workflow === false ? [] : discoverWorkflowDevDefinitions(typesRoot, buildServerDirs, registersAgentWorkflows(typesWorkflow), contributions), internalOptions.importBase)
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) {
        return
      }
      return {
        resolve: { noExternal: noExternalAddition(config.resolve?.noExternal) },
      }
    },
    transform: {
      filter: { code: /use (?:step|workflow)/, id: /\.(?:c|m)?[jt]sx?$/ },
      async handler(code, id, options) {
        if (!vercelModuleTransform || id.startsWith("\0") || id.includes("?") || (this.environment?.config.consumer !== "server" && !options?.ssr)) return
        return await vercelModuleTransform(code, id)
      },
    },
    vitehub: {
      durability: () => {
        const options = resolveWorkflow(workflow)
        if (!options) return []
        const input = {
          driver: options.driver,
          ...(options.driver === "vercel" && resolveOutputs(workflow).vercel ? { native: true } : {}),
          defaultDatabase: options.driver === "openworkflow" && readPostgresDefaultDatabase(databasePlugin) === true,
          ...(options.driver === "openworkflow" && options.postgres?.url !== undefined ? { postgresUrl: workflowDurabilityUrl(options.postgres.url) } : {}),
          ...(options.driver === "openworkflow" && options.sqlite?.path !== undefined ? { sqlitePath: options.sqlite.path } : {}),
        }
        return [{ export: "workflowDurability", input, module: durabilityModuleFile(import.meta.url), primitive: "workflow" }]
      },
      operations: [{ export: "workflowOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).workflowOperations, module: ownModule(import.meta.url, "operations") }],
      inspect: () => {
        const options = resolveWorkflow(workflow)
        const outputs = resolveOutputs(workflow, internalOptions.hosting ?? "vercel")
        return {
          definitions: options ? [{
            kind: "workflow",
            label: "Workflows",
            list: () => {
              const rootDir = resolved?.root ?? process.cwd()
              return inspectWorkflowDefinitions({ contributions, projectRoot: resolveViteHubProjectRoot(rootDir), rootDir, serverDirs })
            },
          }] : [],
          providerOutput: (() => {
          const rootDir = resolveViteHubProjectRoot(resolved?.root ?? process.cwd())
          const nitro = Reflect.get(resolved ?? {}, "nitro") as { rollupConfig?: { plugins?: Array<{ name?: string }> } } | undefined
          const cloudflareInNitro = nitro?.rollupConfig?.plugins?.some(plugin => plugin?.name === "vitehub-workflow-cloudflare-exports") ?? false
          if (outputs.cloudflare && cloudflareInNitro) return [{ description: "Cloudflare Workflow bindings in Nitro's Wrangler config", owner: "workflow", path: resolve(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json") }]
          if (outputs.cloudflare) return [{ description: "Generated Cloudflare Workflow worker", owner: "workflow", path: resolve(createDefaultCloudflareOutputRoot(rootDir), "worker.mjs") }]
          if (outputs.vercel && resolveNitroVercelFunctionName(resolved ?? {}, "workflow")) return [{ description: "Workflow registry in Nitro's Vercel server function", owner: "workflow", path: resolve(createDefaultVercelOutputRoot(rootDir), "functions", "__server.func", "index.mjs") }]
          if (outputs.vercel) return [{ description: "Generated Vercel Workflow function", owner: "workflow", path: resolve(createDefaultVercelOutputRoot(rootDir), "functions", "__server.func", "index.mjs") }]
          return []
          })(),
          resources: () => {
            const cloudflare = resolveOutputs(workflow).cloudflare
            if (!cloudflare) return []
            const viteRoot = resolved?.root ?? process.cwd()
            const projectRoot = resolveViteHubProjectRoot(viteRoot)
            const nitro = Reflect.get(resolved ?? {}, "nitro") as { rollupConfig?: { plugins?: Array<{ name?: string }> } } | undefined
            const inNitro = nitro?.rollupConfig?.plugins?.some(plugin => plugin?.name === "vitehub-workflow-cloudflare-exports") ?? false
            const resources = inspectWorkflowResources({ binding: cloudflare.binding, contributions, name: cloudflare.name, projectRoot, rootDir: inNitro ? projectRoot : viteRoot, serverDirs })
            return inNitro ? resources : resources.map(resource => ({ ...resource, standalone: true }))
          },
        }
      },
      workflow: {
        prepareSeparateNitroBuild(config) {
          if (resolveOutputs(workflow).vercel) separateNitroConfig = config
        },
        async createNitroConfig({ nitro, projectRoot, serverDirs: nitroServerDirs, transformRegistry, viteConfig }: WorkflowNitroConfigOptions) {
          if (viteConfig && (Reflect.get(viteConfig, VITEHUB_NITRO_CONFIG_CONTEXT) === true || !normalizeHosting(internalOptions.hosting).includes("cloudflare"))) return nitro
          const input = viteConfig ? { ...nitro, preset: nitro.preset ?? internalOptions.hosting } : nitro
          const configured = await createCloudflareWorkflowNitroConfig({
            agentModules: agentWorkflowModules(viteConfig?.plugins),
            contributions: viteConfig ? await collectPluginWorkflowContributions(viteConfig.plugins, projectRoot, nitroServerDirs) : contributions,
            nitro: input,
            rootDir: projectRoot,
            serverDirs: nitroServerDirs,
            includeUserAppEntry: internalOptions?.includeUserAppEntry,
            workflow,
            workflowImportBase: internalOptions?.importBase,
            workspaceDependencyRuntimeImports: internalOptions?.workspaceDependencyRuntimeImports,
            workspaceRuntimeModule: internalOptions?.workspaceRuntimeModule,
            transformRegistry,
          })
          if (configured === input) return nitro
          if (viteConfig && nitro.preset === undefined) delete configured.preset
          return configured
        },
        prepareScheduleRuntime,
      },
    },
    buildApp: providerOutputEnvironment.buildApp,
    nitro: {
      name: providerOutputEnvironment.nitro.name,
      setup(nitro) {
        providerOutputEnvironment.nitro.setup(nitro)
        nitroOptions = nitro.options
        addVercelWorkflowWebhookRoute()
        const config = separateNitroConfig
        if (!config) return
        const nitroServerDirs = serverDirs
        const nitroContributions = contributions
        nitro.hooks?.hook("compiled", async () => {
          const rootDir = resolveViteHubProjectRoot(config.root)
          const artifacts = await writeProviderEntries(rootDir, workflow, {
            agent: agentWorkflowModules(config.plugins),
            workflow: internalOptions.importBase,
            workspaceRuntime: internalOptions.workspaceRuntimeModule,
            workspaceDependencies: internalOptions.workspaceDependencyRuntimeImports,
          }, nitroServerDirs, internalOptions.includeUserAppEntry, agentWorkflowRegistryTransform(config.plugins), config.root, undefined, undefined, true, undefined, undefined, nitroContributions)
          const aliases = resolveVercelNativeWorkflowAliases({
            ...await providerImportAliases(config),
            ...providerRuntimeImportAliases("vercel", undefined, getProviderOutputCatalog(config)),
          }, nitro.options.alias)
          await writeNitroVercelNativeWorkflowOutput(rootDir, artifacts, aliases, resolveViteHubBundleDefines(config))
        })
      },
    },
    async buildStart() {
      if (devRootDir) {
        const postgres = readPostgresDefaultDatabase(databasePlugin)
        const next = postgres === undefined ? postgresDatabaseImport : postgresDatabaseImportFor(postgres)
        if (next !== postgresDatabaseImport) {
          postgresDatabaseImport = next
          await writeDevRegistry(devRootDir, startupWorkflow())
        }
      }
      if (shouldSkipProviderOutputEnvironment(this)) return
      const context = buildEnvironment(this)
      rejectedBuilds.delete(context)
      const environmentConfig = this?.environment?.config
      if (environmentConfig) {
        // SAFETY: This private fallback field is copied from the plugin's config hook by Vite.
        // Vite exposes the resolved environment options here, which are the same object stored in the owning resolved config's environments map.
        // SAFETY: Vite exposes the resolved environment configuration through this hook.
        const config = environmentConfig as ResolvedConfig & { [VITEHUB_SERVER_DIRS]?: string[], __vitehubWorkflowServerDirs?: string[] }
        let scheduled = scheduleBuildConfigs.get(config)
        try {
          scheduled ??= scheduledBuildConfig(config, this.environment?.name)
        } catch (error) {
          rejectedBuilds.add(context)
          throw error
        }
        scheduled ??= {
          config,
          providerOutput: useProviderOutputCatalog(config),
          serverDirs: config[VITEHUB_SERVER_DIRS] ?? config.__vitehubWorkflowServerDirs,
          workflow,
          environmentNames: new Set<string>(),
        }
        if (this.environment?.name) scheduled.environmentNames.add(this.environment.name)
        buildConfigs.set(context, {
          config: environmentConfig,
          providerOutput: scheduled.providerOutput,
          serverDirs: scheduled.serverDirs,
          workflow: scheduled.workflow,
        })
      }
      else if (resolved) {
        buildConfigs.set(context, { config: resolved, providerOutput, serverDirs, workflow })
      }
      providerOutputGenerations.capture(this, buildConfigs.get(context)?.providerOutput ?? providerOutput)
    },
    async buildEnd(error) {
      if (rejectedBuilds.has(buildEnvironment(this)) || shouldSkipProviderOutputEnvironment(this)) return
      const build = buildConfigs.get(buildEnvironment(this))
      if (error) {
        await providerOutputGenerations.reset(this, build?.providerOutput ?? providerOutput, error)
        return
      }
      const config = build?.config ?? resolved
      const buildProviderOutput = build?.providerOutput ?? providerOutput
      if (!config || shouldSkipViteProviderBuild(config.command)) {
        return
      }
      const rootDir = workflowProjectRoot(config)
      // SAFETY: Vite plugin objects may expose ViteHub's optional agent extension, which the predicate reads defensively.
      const plugins = config.plugins as AgentWorkflowRegistryPlugin[]
      const generation = providerOutputGenerations.get(this)
      const environment = generation ?? buildEnvironment(this)
      const artifactDir = resolve(rootDir, ".vitehub/workflow-generations", randomUUID())
      const workflowOptions = build ? build.workflow : workflow
      const workflowServerDirs = build ? build.serverDirs : serverDirs
      const transformRegistry = plugins
        .find(plugin => plugin.vitehub?.agent?.transformWorkflowRegistry)
        ?.vitehub?.agent?.transformWorkflowRegistry
      try {
        const importAliases = await providerImportAliases(config)
        const runtimeImportAliases = {
          cloudflare: providerRuntimeImportAliases("cloudflare", generation, buildProviderOutput),
          vercel: providerRuntimeImportAliases("vercel", generation, buildProviderOutput),
        }
        const buildContributions = await collectPluginWorkflowContributions(config.plugins, config.root, workflowServerDirs)
        const providerSources = discoverWorkflowProviderSources(config.root, workflowServerDirs, buildContributions)
        const outputs = resolveOutputs(workflowOptions)
        const nativeOutputInNitro = Boolean(separateNitroConfig && outputs.vercel)
        const nitroServer = nitroOwnsVercelServer(config, workflowOptions) || nativeOutputInNitro
        // SAFETY: createNitroConfig installs the named Rollup plugin when Nitro owns the Workflow classes.
        const nitro = Reflect.get(config, "nitro") as { rollupConfig?: { plugins?: Array<{ name?: string }> } } | undefined
        const cloudflareInNitro = nitro?.rollupConfig?.plugins?.some(plugin => plugin?.name === "vitehub-workflow-cloudflare-exports") ?? false
        const retainsSources = Boolean(outputs.cloudflare || outputs.vercel) && !nitroServer
        const retainedSources = !retainsSources ? { resolve: (path: string) => path } : await retainProviderOutputSources({
          aliases: importAliases,
          artifactDir: resolve(artifactDir, "sources"),
          paths: [
            ...providerOutputAliasSources(importAliases, [config.root]),
            ...providerOutputAliasSources(runtimeImportAliases.cloudflare, [config.root]),
            ...providerOutputAliasSources(runtimeImportAliases.vercel, [config.root]),
            ...providerSources.paths,
          ],
          roots: [config.root],
        })
        const retainedImportAliases = retainProviderOutputAliases(importAliases, retainedSources)
        const retainedRuntimeImportAliases = {
          cloudflare: retainProviderOutputAliases(runtimeImportAliases.cloudflare, retainedSources),
          vercel: retainProviderOutputAliases(runtimeImportAliases.vercel, retainedSources),
        }
        const retainedDefinitionRoot = retainedSources.resolve(config.root)
        const retainedServerDirs = workflowServerDirs?.map(directory => retainedSources.resolve(directory))
        const retainedAgentInstructions = new Map([...providerSources.agentInstructions]
          .map(([handler, instructions]) => [retainedSources.resolve(handler), instructions]))
        const artifacts = await writeProviderEntries(rootDir, workflowOptions, {
          agent: agentWorkflowModules(config.plugins),
          workflow: internalOptions?.importBase,
          workspaceRuntime: internalOptions?.workspaceRuntimeModule,
          workspaceDependencies: internalOptions?.workspaceDependencyRuntimeImports,
        }, retainedServerDirs, internalOptions?.includeUserAppEntry, transformRegistry, retainedDefinitionRoot, resolve(artifactDir, "output"), retainedAgentInstructions, Boolean(outputs.vercel && outputs.vercel.driver === "vercel"), retainedSources.resolve(rootDir), retainsSources ? { projectRoot: rootDir, sourcesDir: resolve(artifactDir, "sources") } : undefined, retainContributions(buildContributions, retainedSources))
        stagedArtifactDirs.set(environment, artifactDir)
        contributeProviderDeploymentOutput(buildProviderOutput, {
          discard: async (failure) => {
            await removeProviderOutputArtifactDir(artifactDir, failure)
            if (stagedArtifactDirs.get(environment) === artifactDir) stagedArtifactDirs.delete(environment)
          },
          owner: "workflow",
          rootDir,
          write: async ({ addVercelRuntimePackages, write }) => {
            await generateWorkflowProviderOutputs({
              addVercelRuntimePackages,
              agentModules: agentWorkflowModules(config.plugins),
              artifacts,
              clientOutDir: resolve(config.root, config.build.outDir),
              bundleDefines: resolveViteHubBundleDefines(config),
              cloudflareInNitro,
              hosting: internalOptions?.hosting,
              inline: allowsInline(),
              importBase: internalOptions?.importBase,
              providerImportAliases: retainedImportAliases,
              providerRuntimeImportAliases: retainedRuntimeImportAliases,
              vercelRuntimePackages: getVercelRuntimePackages(buildProviderOutput, "blob", generation),
              rootDir,
              definitionRootDir: retainedDefinitionRoot,
              serverDirs: retainedServerDirs,
              nitroServer,
              nitroAliases: nitroServer ? nitroOptions?.alias : undefined,
              nativeOutputInNitro,
              sourceRootDir: retainedSources.resolve(rootDir),
              includeUserAppEntry: internalOptions?.includeUserAppEntry,
              workflow: workflowOptions,
              workspaceDependencyRuntimeImports: internalOptions?.workspaceDependencyRuntimeImports,
              workspaceRuntimeModule: internalOptions?.workspaceRuntimeModule,
              transformRegistry,
            }, write)
          },
        }, generation)
      }
      catch (error) {
        await removeProviderOutputArtifactDir(artifactDir, error)
        if (stagedArtifactDirs.get(environment) === artifactDir) stagedArtifactDirs.delete(environment)
        await providerOutputGenerations.reset(this, buildProviderOutput, error)
        throw error
      }
    },
    async renderError(error) {
      if (rejectedBuilds.has(buildEnvironment(this)) || shouldSkipProviderOutputEnvironment(this)) return
      const environment = providerOutputGenerations.get(this) ?? buildEnvironment(this)
      const build = buildConfigs.get(buildEnvironment(this))
      await providerOutputGenerations.reset(this, build?.providerOutput ?? providerOutput, error)
      const artifactDir = stagedArtifactDirs.get(environment)
      if (artifactDir) {
        await removeProviderOutputArtifactDir(artifactDir, error)
        if (stagedArtifactDirs.get(environment) === artifactDir) stagedArtifactDirs.delete(environment)
      }
    },
    closeBundle: {
      order: "post",
      sequential: true,
      async handler() {
        if (rejectedBuilds.has(buildEnvironment(this)) || shouldSkipProviderOutputEnvironment(this)) return
        const build = buildConfigs.get(buildEnvironment(this))
        const config = build?.config ?? resolved
        if (!config || shouldSkipViteProviderBuild(config.command)) return
        await finalizeProviderDeploymentOutputs(build?.providerOutput ?? providerOutput)
      },
    },
  }
}
