import { ensureGeneratedDir } from '@vite-hub/internal/build/paths'
import { contributeServerEnv, createNoExternalAddition, getResolvedFeatureOptions, hasNitroConfigContext, isServerEnvironment, resolveViteHubProjectRoot } from '@vite-hub/internal/build/vite'
import { reportViteHubHint, startViteHubHints } from '@vite-hub/internal/hints'
import { getHostingProvider } from '@vite-hub/internal/hosting'
import { isPlainObject, isPlainRecord } from '@vite-hub/internal/object'
import { loadAllEnv } from '@vite-hub/internal/vite-stage'
import { realpath } from 'node:fs/promises'
import { basename, normalize, relative, resolve } from 'pathe'

import { configureCloudflareSandboxNitro, defaultCloudflareSandboxClassName } from './cloudflare'
import { sandboxTaskErrorDiagnostics } from './error-diagnostics'
import {
  sandboxTaskProviderLoaderSpecifiers,
  sandboxTaskRuntimeDependencyByProvider,
  sandboxTaskRuntimeLocalProviderSpecifier,
  sandboxTaskRuntimeProviderSpecifiers,
  sandboxTaskRuntimeSpecifier,
  sandboxTaskRuntimeStateSpecifier,
} from './feature'
import { resolveFeatureRuntimePath } from './internal/shared/feature-runtime-path'
import { prepareSandboxTaskRuntime } from './internal/runtime-preparation'
import { readSandboxTaskRuntimeGeneration } from './internal/runtime-generation'
import { inspectSandboxTaskDefinitions, inspectSandboxTaskResources, type SandboxTaskResourceInspectionOptions } from './inspect'
import { sandboxDeploymentEnv } from './deployment-env'
import { lacksVercelCredentialsAtBuild } from './vercel-credentials'
import { sandboxServerEnv } from './server-env'
import type { DeploymentEnvContribution } from '@vite-hub/internal/build/deployment-plan-output'
import type { ViteHubInspectionPluginMetadata } from '@vite-hub/internal/inspect'
import type { Alias, ConfigEnv, DevEnvironment, Plugin, ResolvedConfig } from 'vite'
import type { DiscoveredSandboxTaskDefinition } from './discovery'
import type { AgentSandboxTaskConfig } from './module-types'

export { discoverSandboxTaskDefinitions } from './discovery'
export type { DiscoveredSandboxTaskDefinition } from './discovery'
export { inspectSandboxTaskDefinitions, type SandboxTaskInspectionOptions, sandboxTaskConsoleSection } from './inspect'

export type SandboxTaskOptions = AgentSandboxTaskConfig | false
type SandboxTaskNitroHost = {
  hooks: {
    hook(name: 'build:before', callback: () => void): void
  }
  options: { alias?: unknown, dev?: boolean, devServer?: unknown, noExternals?: unknown }
}
export type SandboxTaskVitePlugin = Plugin & {
  /** The variables that Sandbox Tasks read on the deployed host. See `sandboxDeploymentEnv()`. */
  api: { deploymentEnv: DeploymentEnvContribution }
  vitehub: ViteHubInspectionPluginMetadata
  nitro: {
    name: string
    setup: (nitro: SandboxTaskNitroHost) => void
  }
}

const SANDBOX_PACKAGE_ID = '@vite-hub/sandbox/task'
const SANDBOX_PACKAGE_NAME = '@vite-hub/sandbox'
const SANDBOX_PROVIDER_LOADER_ID = 'vitehub-sandbox-task-provider-loader'
const SANDBOX_STATE_ID = '#vitehub/sandbox-task'
const RESOLVED_SANDBOX_STATE_ID = '\0vitehub:sandbox-task:state'
const SANDBOX_STATE_ID_PATTERN = /^(?:#vitehub\/sandbox-task|\0vitehub:sandbox-task:state)$/

type AliasMap = Record<string, string>
interface SandboxTaskViteInternalOptions {
  providerImportAliases?: AliasMap
  providerImportSpecifier?: string
}
type SandboxTaskAlias = Alias & { replacement: string }
type SandboxTaskHostingProvider = keyof typeof sandboxTaskRuntimeProviderSpecifiers

function mergeSandboxTaskNitroProviderAliases(
  nitro: SandboxTaskNitroHost['options'],
  aliases: AliasMap,
  entryFile: string | undefined,
  frameworkSpecifier: string | undefined,
) {
  const providerAliases = Object.fromEntries(
    sandboxTaskProviderLoaderSpecifiers.flatMap((specifier) => {
      const replacement = aliases[specifier]
      return replacement ? [[specifier, replacement]] : []
    }),
  )
  if (frameworkSpecifier && entryFile)
    providerAliases[frameworkSpecifier] = entryFile
  if (!Object.keys(providerAliases).length)
    return

  const existing = isPlainObject(nitro.alias) ? nitro.alias : {}
  nitro.alias = { ...existing, ...providerAliases }
}

function mergeSandboxTaskNitroNoExternals(
  nitro: SandboxTaskNitroHost['options'],
  provider: string | undefined,
) {
  if (provider !== 'cloudflare' && provider !== 'container' && provider !== 'vercel')
    return

  const existing = nitro.noExternals
  if (existing === true)
    return

  const existingEntries = Array.isArray(existing) ? existing : []
  const additions = provider === 'container'
    ? [SANDBOX_PACKAGE_NAME]
    : [SANDBOX_PACKAGE_NAME, sandboxTaskRuntimeDependencyByProvider[provider]]
  nitro.noExternals = [
    ...existingEntries,
    ...additions.filter(addition => !existingEntries.includes(addition)),
  ]
}

function sandboxTaskProviderLoaderFallback() {
  return resolveFeatureRuntimePath(import.meta.url, '@vite-hub/sandbox/task', './runtime/provider-loader', 'runtime/provider-loader.js')
}

/** The path of the Sandbox Task runtime state module. Generated code of other owners imports it by path. */
export const sandboxTaskRuntimeStateModule: string = resolveFeatureRuntimePath(import.meta.url, SANDBOX_PACKAGE_ID, './runtime/state', 'runtime/state.js')

const sandboxTaskRuntimePackageAliases: AliasMap = {
  [sandboxTaskRuntimeProviderSpecifiers.cloudflare]: resolveFeatureRuntimePath(import.meta.url, SANDBOX_PACKAGE_ID, './runtime/providers/cloudflare', 'runtime/providers/cloudflare.js'),
  [sandboxTaskRuntimeProviderSpecifiers.container]: resolveFeatureRuntimePath(import.meta.url, SANDBOX_PACKAGE_ID, './runtime/providers/container', 'runtime/providers/container.js'),
  [sandboxTaskRuntimeProviderSpecifiers.vercel]: resolveFeatureRuntimePath(import.meta.url, SANDBOX_PACKAGE_ID, './runtime/providers/vercel', 'runtime/providers/vercel.js'),
  [sandboxTaskRuntimeLocalProviderSpecifier]: resolveFeatureRuntimePath(import.meta.url, SANDBOX_PACKAGE_ID, './runtime/providers/local', 'runtime/providers/local.js'),
  [sandboxTaskRuntimeSpecifier]: resolveFeatureRuntimePath(import.meta.url, SANDBOX_PACKAGE_ID, './index', 'index.js'),
  [sandboxTaskRuntimeStateSpecifier]: sandboxTaskRuntimeStateModule,
}

function toSandboxTaskAliasEntries(aliases: AliasMap): SandboxTaskAlias[] {
  return Object.entries(aliases).map(([find, replacement]) => ({
    find: find === SANDBOX_PACKAGE_ID ? /^@vite-hub\/sandbox\/task$/ : find,
    replacement,
  }))
}

function withoutSandboxTaskPackageAlias(aliases: AliasMap): AliasMap {
  const { [SANDBOX_PACKAGE_ID]: _sandboxTaskAlias, ...rest } = aliases
  return rest
}

function isSandboxTaskSourceFile(file: string) {
  return /\.(?:c|m)?[jt]s$/i.test(file) && !/\.d\.(?:c|m)?[jt]s$/i.test(file)
}

function isLocalSourceFile(file: string, rootDir: string | undefined) {
  if (!rootDir)
    return false

  const path = normalize(relative(rootDir, file))
  return path !== ''
    && !path.startsWith('../')
    && !path.startsWith('/')
    && !path.startsWith('node_modules/')
    && !path.startsWith('.vitehub/')
}

function isSandboxTaskProjectManifestUpdate(
  file: string,
  rootDir: string | undefined,
) {
  if (basename(file) !== 'package.json' || !isLocalSourceFile(file, rootDir))
    return false
  const path = normalize(relative(rootDir!, file))
  return /(?:^|\/)(?:src\/)?server\/sandbox-tasks\//.test(path)
}

function isSandboxTaskProjectFileUpdate(file: string, rootDir: string | undefined) {
  if (!isLocalSourceFile(file, rootDir))
    return false
  const path = normalize(relative(rootDir!, file))
  return /(?:^|\/)(?:src\/)?server\/sandbox-tasks\//.test(path)
    || /^(?:pnpm-workspace\.yaml|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lock)$/.test(path)
}

function isSandboxTaskDefinitionUpdate(
  file: string,
  definitions: DiscoveredSandboxTaskDefinition[],
  generatedFiles: string[],
  watchFiles: string[],
  rootDir: string | undefined,
) {
  const changedFile = normalize(file)
  if (definitions.some(definition => normalize(definition.handler) === changedFile))
    return true
  if (generatedFiles.some(file => normalize(file) === changedFile))
    return false
  if (watchFiles.some(file => normalize(file) === changedFile))
    return true
  if (isSandboxTaskProjectManifestUpdate(changedFile, rootDir))
    return true
  if (isSandboxTaskProjectFileUpdate(changedFile, rootDir))
    return true
  if (isLocalSourceFile(changedFile, rootDir))
    return true
  if (!isSandboxTaskSourceFile(changedFile))
    return false
  return /\.sandbox-task\.(?:c|m)?[jt]s$/i.test(changedFile)
    || /(?:^|\/)(?:src\/)?server\/sandbox-tasks\//.test(changedFile)
    || isLocalSourceFile(changedFile, rootDir)
}

function invalidateGeneratedSandboxTaskModules(files: string[], moduleGraph: { getModuleById: (id: string) => unknown, invalidateModule: (module: never) => void }) {
  for (const file of new Set(files.map(file => normalize(file)))) {
    const module = moduleGraph.getModuleById(file)
    if (module) {
      // SAFETY: Vite returned this value from the same module graph that accepts it for invalidation.
      moduleGraph.invalidateModule(module as never)
    }
  }
}

async function reloadStaleSandboxTaskGenerations(
  environments: Record<string, DevEnvironment> | undefined,
  rootDir: string,
  facadeFile: string,
) {
  const generationsDir = await realpath(resolve(ensureGeneratedDir(rootDir, 'sandbox-task'), '.runtime-generations')).then(normalize).catch(() => undefined)
  const currentGeneration = generationsDir && await readSandboxTaskRuntimeGeneration(facadeFile, generationsDir)
  if (!generationsDir || !currentGeneration)
    return
  for (const environment of Object.values(environments ?? {})) {
    if (environment.config.consumer !== 'server')
      continue
    for (const module of environment.moduleGraph.idToModuleMap.values()) {
      const id = module.id
      if (!id?.startsWith(`${generationsDir}/`) || id.startsWith(`${currentGeneration}/`))
        continue
      environment.moduleGraph.invalidateModule(module)
      for (const importer of module.importers)
        environment.moduleGraph.invalidateModule(importer)
      environment.hot.send({ type: 'full-reload', triggeredBy: id })
    }
  }
}

async function resolveGeneratedSandboxTaskModuleIds(files: string[]) {
  return Promise.all(files.map(async file => normalize(await realpath(file).catch(() => file))))
}

function publicSandboxTaskOptions(options: AgentSandboxTaskConfig & SandboxTaskViteInternalOptions): SandboxTaskOptions {
  // SAFETY: Removing the two package-private integration fields leaves the declared public Sandbox options.
  return Object.fromEntries(Object.entries(options).filter(([key]) => key !== 'providerImportAliases' && key !== 'providerImportSpecifier')) as SandboxTaskOptions
}

function mutableSandboxTaskNitroTarget(value: unknown): Parameters<typeof configureCloudflareSandboxNitro>[0] {
  // SAFETY: The caller first establishes Vite's Nitro config context before passing its Nitro value.
  return value as Parameters<typeof configureCloudflareSandboxNitro>[0]
}

export function hubSandboxTask(options?: SandboxTaskOptions): SandboxTaskVitePlugin {
  // SAFETY: ViteHub adds these package-private integration fields before composing the Sandbox plugin.
  const internalOptions = options as SandboxTaskOptions & SandboxTaskViteInternalOptions | undefined
  const integrationOptions = internalOptions
    ? publicSandboxTaskOptions(internalOptions)
    : internalOptions
  const mergeSandboxTaskNoExternal = createNoExternalAddition(SANDBOX_PACKAGE_NAME)
  let generatedAliases: AliasMap = {}
  let generatedEntryFile: string | undefined
  let generatedFiles: string[] = []
  let watchFiles: string[] = []
  let definitions: DiscoveredSandboxTaskDefinition[] = []
  let rootDir: string | undefined
  let sandboxTaskStateModule: string | undefined
  let rawConfig: Record<string, unknown> = {}
  let rawEnv: ConfigEnv = { command: 'serve', mode: 'development' }
  let resolvedConfig: ResolvedConfig | undefined
  let sandboxTaskEnabled = integrationOptions !== false
  let localDev = false
  let nitroOptions: SandboxTaskNitroHost['options'] | undefined
  let selectedProvider: SandboxTaskHostingProvider | undefined
  let earlyNitroTarget: Record<string, unknown> | undefined
  let earlyNitroSnapshot: Record<string, unknown> | undefined
  let composedCloudflareEarly = false
  let cloudflareSandbox: SandboxTaskResourceInspectionOptions | undefined
  let sandboxTaskRuntimeRefresh = Promise.resolve()

  function assertLocalDevRunner() {
    const devServer = nitroOptions?.devServer
    const runner = (isPlainRecord(devServer) && devServer.runner) || process.env.NITRO_DEV_RUNNER
    if (localDev && nitroOptions?.dev && runner === 'miniflare')
      throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_LOCAL_NITRO_RUNNER()
  }

  const sandboxTaskNitroModule = (nitro: SandboxTaskNitroHost) => {
    const { options } = nitro
    nitroOptions = options
    assertLocalDevRunner()
    mergeSandboxTaskNitroNoExternals(options, selectedProvider)
    if (selectedProvider)
      mergeSandboxTaskNitroProviderAliases(options, generatedAliases, generatedEntryFile, internalOptions?.providerImportSpecifier)
    nitro.hooks.hook('build:before', () => {
      mergeSandboxTaskNitroNoExternals(options, selectedProvider)
      if (selectedProvider)
        mergeSandboxTaskNitroProviderAliases(options, generatedAliases, generatedEntryFile, internalOptions?.providerImportSpecifier)
    })
  }

  function cloneConfigValue<T>(value: T): T {
    if (Array.isArray(value)) {
      // SAFETY: Mapping an array recursively preserves the input array's generic structure.
      return value.map(cloneConfigValue) as T
    }
    if (isPlainRecord(value) && Object.getPrototypeOf(value) === Object.prototype) {
      // SAFETY: Reconstructing a plain record recursively preserves the input record's generic structure.
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, cloneConfigValue(entry)]),
      ) as T
    }
    return value
  }

  async function prepareCurrentSandboxTaskRuntime(writeArtifacts = true) {
    const prepared = await prepareSandboxTaskRuntime({
      integrationOptions,
      userConfig: rawConfig,
      env: rawEnv,
      resolvedConfig,
      writeArtifacts,
    })
    sandboxTaskStateModule = prepared.stateModule
    localDev = prepared.localDev
    assertLocalDevRunner()
    return prepared
  }

  async function activateCurrentSandboxTaskRuntime() {
    const prepared = await prepareCurrentSandboxTaskRuntime()
    generatedAliases = prepared.aliases
    generatedEntryFile = prepared.entryFile
    generatedFiles = prepared.files
    watchFiles = prepared.watchFiles
    definitions = prepared.definitions
    rootDir = prepared.rootDir
    if (internalOptions?.providerImportAliases && internalOptions.providerImportSpecifier) {
      const facade = generatedAliases[SANDBOX_PACKAGE_ID]
      if (facade) {
        internalOptions.providerImportAliases[internalOptions.providerImportSpecifier] = facade
        Object.assign(internalOptions.providerImportAliases, sandboxTaskRuntimePackageAliases)
      }
      else {
        delete internalOptions.providerImportAliases[internalOptions.providerImportSpecifier]
        for (const specifier of Object.keys(sandboxTaskRuntimePackageAliases))
          delete internalOptions.providerImportAliases[specifier]
      }
      for (const specifier of sandboxTaskProviderLoaderSpecifiers) {
        const providerLoader = generatedAliases[specifier]
        if (providerLoader)
          internalOptions.providerImportAliases[specifier] = providerLoader
        else
          delete internalOptions.providerImportAliases[specifier]
      }
    }
    return prepared
  }

  async function refreshSandboxTaskRuntime(
    transaction: (
      refresh: () => ReturnType<typeof activateCurrentSandboxTaskRuntime>,
    ) => ReturnType<typeof activateCurrentSandboxTaskRuntime> = refresh => refresh(),
  ) {
    const refresh = sandboxTaskRuntimeRefresh.then(() => transaction(activateCurrentSandboxTaskRuntime))
    sandboxTaskRuntimeRefresh = refresh.then(() => undefined, () => undefined)
    return await refresh
  }

  async function composeCloudflareSandbox(
    config: { nitro?: unknown, plugins?: unknown, root?: string },
    prepared: Awaited<ReturnType<typeof prepareCurrentSandboxTaskRuntime>>,
    finalizeWrangler = false,
  ) {
    if (!prepared.cloudflare || !hasNitroConfigContext(config) || getHostingProvider(prepared.hosting) !== 'cloudflare') {
      cloudflareSandbox = undefined
      return false
    }
    const nitro = await configureCloudflareSandboxNitro(
      mutableSandboxTaskNitroTarget(config.nitro),
      prepared.rootDir,
      prepared.cloudflare,
      finalizeWrangler,
    )
    config.nitro = nitro
    const className = prepared.cloudflare.className || defaultCloudflareSandboxClassName
    const container = nitro.cloudflare?.wrangler?.containers?.find(entry => entry.class_name === className)
    cloudflareSandbox = { ...prepared.cloudflare, name: container?.name, instanceType: container?.instance_type, maxInstances: container?.max_instances }
    return true
  }

  async function reportVercelCredentialsHint(config: ResolvedConfig, prepared: Awaited<ReturnType<typeof prepareCurrentSandboxTaskRuntime>>) {
    const command = config.command ?? rawEnv.command
    const driver = prepared.driverOptions
    if (command !== 'build' || !sandboxTaskEnabled || !prepared.definitions.length || driver?.driver !== 'vercel')
      return
    const env = config.envDir === false
      ? process.env
      : loadAllEnv((await import('vite')).loadEnv, config.mode ?? rawEnv.mode, resolve(config.root, config.envDir ?? '.'))
    if (lacksVercelCredentialsAtBuild(driver, env))
      reportViteHubHint({ ...config, command }, sandboxTaskErrorDiagnostics.SANDBOX_TASK_VERCEL_CREDENTIALS_NOT_AT_BUILD())
  }

  return {
    name: '@vite-hub/sandbox/task/vite',
    enforce: 'pre',
    nitro: { name: '@vite-hub/sandbox/task/provider-runtime', setup: sandboxTaskNitroModule },
    api: {
      deploymentEnv: context => sandboxTaskEnabled && definitions.length
        ? sandboxDeploymentEnv(integrationOptions, selectedProvider ?? (integrationOptions ? integrationOptions.driver : undefined), context)
        : [],
    },
    vitehub: {
      inspect: () => sandboxTaskEnabled ? ({
        definitions: [{
          kind: 'sandbox-task',
          label: 'Sandbox Tasks',
          list: () => {
            const sandboxTaskRoot = rootDir ?? resolvedConfig?.root ?? process.cwd()
            return inspectSandboxTaskDefinitions({ projectRoot: resolveViteHubProjectRoot(sandboxTaskRoot), rootDir: sandboxTaskRoot })
          },
        }],
        resources: () => cloudflareSandbox ? inspectSandboxTaskResources(cloudflareSandbox) : [],
      }) : undefined,
    },
    async config(config, env) {
      // SAFETY: Vite's config hook provides the mutable record stored for later Sandbox preparation.
      rawConfig = config as Record<string, unknown>
      rawEnv = env
      const prepared = await prepareCurrentSandboxTaskRuntime(false)
      sandboxTaskEnabled = getResolvedFeatureOptions<SandboxTaskOptions>(rawConfig, 'sandboxTask') !== false && integrationOptions !== false
      generatedAliases = prepared.aliases
      generatedEntryFile = prepared.entryFile
      generatedFiles = prepared.files
      watchFiles = prepared.watchFiles
      definitions = prepared.definitions
      rootDir = prepared.rootDir
      selectedProvider = prepared.provider
      if (sandboxTaskEnabled && definitions.length)
        contributeServerEnv(config, 'sandbox', sandboxServerEnv(integrationOptions, selectedProvider ?? (integrationOptions ? integrationOptions.driver : undefined), getHostingProvider(prepared.hosting)))
      // SAFETY: Vite integrations may contribute Nitro config outside Vite's public UserConfig type.
      const nitro = (config as { nitro?: unknown }).nitro
      if (isPlainObject(nitro)) {
        earlyNitroTarget = nitro
        earlyNitroSnapshot = cloneConfigValue(earlyNitroTarget)
      }
      composedCloudflareEarly = await composeCloudflareSandbox(config, prepared)
      return {
        resolve: {
          alias: toSandboxTaskAliasEntries({
            [SANDBOX_PROVIDER_LOADER_ID]: sandboxTaskProviderLoaderFallback(),
            ...withoutSandboxTaskPackageAlias(generatedAliases),
          }),
        },
      }
    },
    resolveId: {
      filter: { id: SANDBOX_STATE_ID_PATTERN },
      handler(id) {
        if (!sandboxTaskStateModule)
          return
        if (id === SANDBOX_STATE_ID)
          return RESOLVED_SANDBOX_STATE_ID
        if (id === RESOLVED_SANDBOX_STATE_ID)
          return id
      },
    },
    load: {
      filter: { id: SANDBOX_STATE_ID_PATTERN },
      handler(id) {
        if (id === SANDBOX_STATE_ID || id === RESOLVED_SANDBOX_STATE_ID)
          return sandboxTaskStateModule
      },
    },
    async configResolved(config) {
      resolvedConfig = config
      startViteHubHints(config)
      const prepared = await refreshSandboxTaskRuntime()
      sandboxTaskEnabled = getResolvedFeatureOptions<SandboxTaskOptions>(rawConfig, 'sandboxTask') !== false && integrationOptions !== false
      selectedProvider = prepared.provider
      await reportVercelCredentialsHint(config, prepared)
      const composed = await composeCloudflareSandbox(config, prepared, true)
      if (!composed && composedCloudflareEarly && earlyNitroTarget && earlyNitroSnapshot) {
        for (const key of ['cloudflare', 'rollupConfig']) {
          if (key in earlyNitroSnapshot)
            earlyNitroTarget[key] = earlyNitroSnapshot[key]
          else
            delete earlyNitroTarget[key]
        }
      }
    },
    async handleHotUpdate(context) {
      if (!isSandboxTaskDefinitionUpdate(context.file, definitions, generatedFiles, watchFiles, rootDir))
        return

      await refreshSandboxTaskRuntime(async (refresh) => {
        const previousFiles = [...generatedFiles, ...Object.values(generatedAliases)]
        const previousResolvedFiles = await resolveGeneratedSandboxTaskModuleIds(previousFiles)
        const prepared = await refresh()
        selectedProvider = prepared.provider
        if (resolvedConfig)
          await composeCloudflareSandbox(resolvedConfig, prepared, true)
        const currentFiles = [...generatedFiles, ...Object.values(generatedAliases)]
        const currentResolvedFiles = await resolveGeneratedSandboxTaskModuleIds(currentFiles)
        invalidateGeneratedSandboxTaskModules([...previousFiles, ...previousResolvedFiles, ...currentFiles, ...currentResolvedFiles], context.server.moduleGraph)
        const facadeFile = generatedAliases[SANDBOX_PACKAGE_ID]
        if (facadeFile)
          await reloadStaleSandboxTaskGenerations(context.server.environments, prepared.rootDir, facadeFile)
        return prepared
      })
    },
    configEnvironment(name, config) {
      const result = config.consumer === 'server'
        ? {
            define: {
              __VITEHUB_ENVIRONMENT_SANDBOX__: JSON.stringify(name),
            },
          }
        : undefined
      if (!isServerEnvironment(name, config)) {
        return result
      }
      return {
        ...result,
        resolve: {
          alias: toSandboxTaskAliasEntries({
            [SANDBOX_PROVIDER_LOADER_ID]: sandboxTaskProviderLoaderFallback(),
            ...generatedAliases,
          }),
          noExternal: mergeSandboxTaskNoExternal(config.resolve?.noExternal),
        },
      }
    },
  }
}
