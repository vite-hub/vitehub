import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { reportViteHubHint, startViteHubHints } from "@vite-hub/internal/hints"
import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"
import { durabilityModuleFile } from "@vite-hub/internal/durability"
import { ownModule } from "@vite-hub/internal/build/paths"
import { resolve } from "node:path"

import {
  composeNitroCloudflareProviderOutput,
  contributeCloudflareProviderOutput,
  shouldSkipViteProviderBuild,
  useProviderOutputCatalog,
} from "@vite-hub/internal/build/deployment-output"
import { createNoExternalAddition, getDeploymentHost, getResolvedFeatureOptions, isServerEnvironment, resolveViteHubProjectRoot, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_NITRO_SCAN_DIRS, viteHubNitroCodeDir } from "@vite-hub/internal/build/vite"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { getHostingProvider, resolveHost } from "@vite-hub/internal/hosting"
import { cloneRecord as cloneNitroConfig } from "@vite-hub/internal/object"

import { cloudflareRateLimitCapabilities, durableObjectRateLimitCapabilities, kvRateLimitCapabilities, memoryRateLimitCapabilities } from "./capabilities.ts"
import { createRateLimitCatalogDiscovery } from "./discovery.ts"
import { inspectRateLimitDefinitions, type RateLimitInspectionOptions } from "./inspect.ts"
import { writeRateLimitManifest } from "./internal/manifest.ts"
import { resolveKVRateLimitDriver } from "./internal/kv-provider.ts"
import { assertCloudflareRateLimitPolicies, createCloudflareRateLimitBindings, usesCloudflareBinding } from "./internal/cloudflare-bindings.ts"
import { addRateLimitDurableObject, rateLimitDurableObjectResource } from "./internal/cloudflare-durable-object.ts"

import type { RateLimitCapabilities } from "./capabilities.ts"
import type { DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { ViteHubCliPluginMetadata } from "@vite-hub/internal/cli"
import type { ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { OperationContributionEntry } from "@vite-hub/internal/operations"
import type { Plugin, ResolvedConfig, UserConfig } from "vite"
import type { RateLimitDeclaration, RateLimitOptions, RateLimitRuntimeConfig } from "./types.ts"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"
import { normalizeRateLimitPolicy } from "./policy.ts"

const operationsModule = ownModule(import.meta.url, "operations")
const runtimeModule = ownModule(import.meta.url, "runtime")
const durableObjectModule = ownModule(import.meta.url, "runtime/cloudflare-counter")

export { discoverRateLimitDeclarations } from "./discovery.ts"
export { inspectRateLimitDefinitions, type RateLimitInspectionOptions, rateLimitConsoleSection } from "./inspect.ts"

const packageName = "@vite-hub/rate-limit"
const pluginName = "@vite-hub/rate-limit/vite"
function generatedNitroPlugin(config: RateLimitConfig) {
  return `${viteHubNitroCodeDir(config)}/nitro/rate-limit/plugin.ts`
}
const mergeNoExternal = createNoExternalAddition(packageName)

interface InternalRateLimitOptions extends RateLimitOptions {
  kvImport?: string
  memoryFallback?: boolean
}

type ResolvedRateLimitDriver = RateLimitRuntimeConfig["driver"]

export type RateLimitVitePluginOptions = RateLimitOptions
export type RateLimitVitePlugin = Plugin & {
  api: {
    getInspectionOptions: (config: ResolvedConfig) => Promise<Omit<RateLimitInspectionOptions, "projectRoot">>
    validateNitroBuild: (config: ResolvedConfig) => Promise<void>
  }
  nitro: { name: string, setup: (nitro: { options: { dev?: boolean, preset?: string } }) => void }
  vitehub: ViteHubCliPluginMetadata & ViteHubInspectionPluginMetadata & DurabilityPluginMetadata & { operations: readonly OperationContributionEntry[] }
}
type RateLimitConfig = UserConfig | ResolvedConfig

function nitroConfigSlot(config: RateLimitConfig) {
  // SAFETY: Nitro can extend either Vite config with an optional field whose value stays unknown until the plugin reads it.
  return config as { nitro?: unknown }
}

type KVConfigReader = () => { kv: false | { store: { driver: string } } }
interface KVVitePlugin {
  api?: { getBuildConfig?: KVConfigReader, getConfig?: KVConfigReader, whenConfigResolved?: () => Promise<void> | undefined }
}

function kvConfigApi(config: ResolvedConfig) {
  // SAFETY: The plugin name identifies KV, which owns driver selection and this configuration API.
  const kvPlugin = config.plugins?.find(plugin => plugin.name === "@vite-hub/kv/vite") as KVVitePlugin | undefined
  return kvPlugin?.api
}

function kvStoreDriver(config: ResolvedConfig, build = false): string | undefined {
  const api = kvConfigApi(config)
  const kv = (build ? api?.getBuildConfig?.() : undefined)?.kv ?? api?.getConfig?.().kv
  return kv ? kv.store.driver : undefined
}

function effectiveDriver(driver: ResolvedRateLimitDriver, config: ResolvedConfig): ResolvedRateLimitDriver {
  return driver === "kv" ? resolveKVRateLimitDriver(kvStoreDriver(config)) : driver
}

function mergeNitroConfig(
  config: RateLimitConfig,
  value: unknown,
  declarations: RateLimitDeclaration[],
  namespace: string | undefined,
  driver: ResolvedRateLimitDriver | undefined,
  nitroCloudflare: boolean,
  projectRoot: string,
): Record<string, unknown> {
  const providerOutput = useProviderOutputCatalog(config)
  const nitro = cloneNitroConfig(value)
  const kit = createNitroServerKit(nitro)
  kit.addPlugin(resolve(projectRoot, generatedNitroPlugin(config)), "start")
  const baseNitro = kit.config
  if (nitroCloudflare && countsInCloudflare(driver)) addRateLimitDurableObject(baseNitro, durableObjectModule)
  if (!nitroCloudflare || driver !== "cloudflare-binding" || declarations.length === 0) {
    contributeCloudflareProviderOutput(providerOutput, { owner: "rate-limit" })
    return composeNitroCloudflareProviderOutput(providerOutput, baseNitro, value)
  }
  if (!namespace) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_B0001({ message: "[vitehub] The cloudflare-binding Rate Limit driver requires rateLimit.namespace to isolate the binding counters between deployments." })
  }
  contributeCloudflareProviderOutput(providerOutput, {
    owner: "rate-limit",
    rateLimits: createCloudflareRateLimitBindings(declarations, namespace),
  })
  return composeNitroCloudflareProviderOutput(providerOutput, baseNitro, value)
}

const driverCapabilities: Record<ResolvedRateLimitDriver, RateLimitCapabilities> = {
  "cloudflare-binding": cloudflareRateLimitCapabilities,
  "durable-object": durableObjectRateLimitCapabilities,
  kv: kvRateLimitCapabilities,
  memory: memoryRateLimitCapabilities,
}

function assertDriverAlgorithms(declarations: RateLimitDeclaration[], driver: ResolvedRateLimitDriver): void {
  for (const declaration of declarations) {
    const effective = driver === "cloudflare-binding" && !usesCloudflareBinding(declaration) ? "durable-object" : driver
    const capabilities = driverCapabilities[effective]
    const { algorithm } = normalizeRateLimitPolicy(declaration.policy)
    if (capabilities[algorithm]) continue
    const reason = inspectCapabilities(capabilities)?.reasons[algorithm]
    throw rateLimitErrorDiagnostics.RATE_LIMIT_ALGORITHM_UNSUPPORTED({ message: `[vitehub] Rate Limit "${declaration.name}" counts with the ${algorithm} algorithm, but the ${effective} driver cannot.${reason ? ` ${reason}` : ""}` })
  }
}

function countsInCloudflare(driver: ResolvedRateLimitDriver | undefined): boolean {
  return driver === "durable-object" || driver === "cloudflare-binding"
}

function renderRuntimeInstaller(runtimeConfig: RateLimitRuntimeConfig, kvImport: string): string {
  if (runtimeConfig.driver !== "kv") {
    return [
      "import { definePlugin } from 'nitro'",
      `import { setRateLimitRuntimeConfig } from ${JSON.stringify(runtimeModule)}`,
      "",
      `const config = ${JSON.stringify(runtimeConfig)}`,
      "export default definePlugin(() => {",
      "  setRateLimitRuntimeConfig(config)",
      "})",
      "",
    ].join("\n")
  }
  return [
    "import { definePlugin } from 'nitro'",
    `import { resolveRateLimitDriver, setRateLimitRuntimeConfig } from ${JSON.stringify(runtimeModule)}`,
    `import { getKVStoreDriver, kv } from ${JSON.stringify(kvImport)}`,
    "",
    `const config = ${JSON.stringify(runtimeConfig)}`,
    "export default definePlugin(() => {",
    "  if (import.meta.prerender) return setRateLimitRuntimeConfig({ driver: 'memory', policies: config.policies }, undefined, true)",
    "  setRateLimitRuntimeConfig(config, { driver: () => getKVStoreDriver(), storage: kv, store: 'default' })",
    "  void resolveRateLimitDriver().catch(error => console.error('[vitehub] Rate Limit could not read the KV store. Each request tries again.', error))",
    "})",
    "",
  ].join("\n")
}

function resolveRateLimitNamespace(configured?: string): string | undefined {
  return configured?.trim() || undefined
}

function resolveDriver(options: RateLimitOptions, command: "build" | "serve", nitro: unknown, deferUnknown = false): ResolvedRateLimitDriver | undefined {
  const { driver } = options
  if (driver === "durable-object" || driver === "cloudflare-binding" || driver === "kv" || driver === "memory") return driver
  if (driver !== undefined && driver !== "auto") {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_B0003({ message: `[vitehub] Unknown Rate Limit driver ${JSON.stringify(driver)}.` })
  }
  if (command === "serve") return "memory"
  const hosting = getHostingProvider(resolveHost({ nitro }))
  if (hosting === "cloudflare") return "durable-object"
  if (hosting === "vercel") return "kv"
  if (deferUnknown) return
  if (hosting) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_B0002({ message: `[vitehub] Rate Limit has no native ${hosting} driver. Configure a custom Rate Limiter instead of falling back to per-instance memory.` })
  }
  throw rateLimitErrorDiagnostics.RATE_LIMIT_B0003({ message: "[vitehub] Rate Limit driver cannot be inferred for a production build. Set rateLimit.driver to \"durable-object\" on Cloudflare, \"kv\", or explicitly choose \"memory\" for a known single-process deployment." })
}

function targetsCloudflare(config: ResolvedConfig, nitro: unknown): boolean {
  return getDeploymentHost(config) === "cloudflare" || getHostingProvider(resolveHost({ nitro })) === "cloudflare"
}

function bindingInProduction(config: ResolvedConfig, pluginOptions: RateLimitOptions, featureOptions: RateLimitOptions): boolean {
  const productionDriver = (getDeploymentHost(config) ? pluginOptions.driver : featureOptions.driver) ?? "auto"
  return productionDriver === "cloudflare-binding"
}

function discoveryOptions(config: RateLimitConfig & { [VITEHUB_NITRO_SCAN_DIRS]?: string[] }, feature: RateLimitOptions) {
  return {
    rootDir: resolveViteHubProjectRoot(config.root || process.cwd(), feature),
    scanDirs: feature.scanDirs,
    serverDirs: feature.projectRoot === undefined ? config[VITEHUB_NITRO_SCAN_DIRS] : undefined,
  }
}

export function hubRateLimit(options: RateLimitVitePluginOptions = {}): RateLimitVitePlugin {
  const kvImport = (options as InternalRateLimitOptions).kvImport ?? "@vite-hub/kv"
  let rateLimit: RateLimitOptions = options
  let declarations: RateLimitDeclaration[] = []
  let cloudflareBindings = false
  let checkCloudflarePolicies = false
  let driver: ResolvedRateLimitDriver = "memory"
  let discovery: ReturnType<typeof discoveryOptions> | undefined
  let resolved: ResolvedConfig | undefined
  let resolvedNitroOptions: { preset?: string } | undefined
  let warnedAboutMemory = false

  const discoverRateLimitCatalog = createRateLimitCatalogDiscovery()

  const collectDeclarations = (): void => {
    if (discovery) declarations = discoverRateLimitCatalog(discovery).declarations
  }

  const refreshDeclarations = async (): Promise<void> => {
    if (!discovery || !resolved) return
    collectDeclarations()
    if (checkCloudflarePolicies) assertCloudflareRateLimitPolicies(declarations)
    await writeRateLimitManifest(discovery.rootDir, declarations, effectiveDriver(driver, resolved))
  }

  const assertBuildDriver = (): void => {
    if (!resolved || resolved.command !== "build") return
    const effective = effectiveDriver(driver, resolved)
    assertDriverAlgorithms(declarations, effective)
    if (effective === "cloudflare-binding") {
      assertCloudflareRateLimitPolicies(declarations)
      return
    }
    if (effective !== "memory") return
    if (driver === "kv" && !(rateLimit as InternalRateLimitOptions).memoryFallback) {
      const kv = kvStoreDriver(resolved)
      const store = kv ? `the default KV store uses ${kv}, which has no shared atomic increment` : "the app has no KV store"
      const subject = rateLimit.driver === "kv" ? "rateLimit.driver is \"kv\"" : "Rate Limit on this host counts in KV"
      throw rateLimitErrorDiagnostics.RATE_LIMIT_KV_STORE_UNSUPPORTED({ message: `[vitehub] ${subject}, but ${store}. Each server process or Worker isolate would count in its own memory.` })
    }
    const strict = declarations.find(declaration => normalizeRateLimitPolicy(declaration.policy).enforcement === "strict")
    if (strict) {
      throw rateLimitErrorDiagnostics.RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED({ message: `[vitehub] Rate Limit "${strict.name}" requires strict enforcement, but this build counts in the memory of each server process, so several instances each allow the full limit.` })
    }
  }

  const warnAboutMemory = (): void => {
    if (!resolved || warnedAboutMemory || resolved.command !== "build" || declarations.length === 0 || effectiveDriver(driver, resolved) !== "memory") return
    reportViteHubHint(resolved, rateLimitErrorDiagnostics.RATE_LIMIT_MEMORY_PER_PROCESS({ store: driver === "kv" ? kvStoreDriver(resolved) : undefined }))
    warnedAboutMemory = true
  }

  const syncDiscovery = (config: RateLimitConfig) => {
    rateLimit = getResolvedFeatureOptions<RateLimitOptions>(config, "rateLimit") ?? rateLimit
    discovery = discoveryOptions(config, rateLimit)
    return discovery
  }

  const applyNitroConfig = (config: RateLimitConfig, configuredNitro: unknown, selectedDriver: ResolvedRateLimitDriver | undefined, nitroCloudflare: boolean) => {
    nitroConfigSlot(config).nitro = mergeNitroConfig(
      config,
      configuredNitro,
      declarations,
      resolveRateLimitNamespace(rateLimit.namespace),
      selectedDriver,
      nitroCloudflare,
      discovery!.rootDir,
    )
  }

  const inspectionOptions = () => discovery ?? discoveryOptions({}, rateLimit)

  async function writeRuntimeOutput(config: ResolvedConfig, root: string): Promise<void> {
    const runtimeConfig: RateLimitRuntimeConfig = { driver }
    if (declarations.length > 0) {
      runtimeConfig.policies = Object.fromEntries(declarations.map(declaration => [declaration.name, declaration.policy]))
    }
    if (driver === "cloudflare-binding") {
      runtimeConfig.durableObjectPolicies = declarations.filter(declaration => !usesCloudflareBinding(declaration)).map(declaration => declaration.name).sort()
    }
    if (driver === "kv" && ((rateLimit as InternalRateLimitOptions).memoryFallback === true || config.command === "serve")) {
      runtimeConfig.memoryFallback = true
    }
    const namespace = resolveRateLimitNamespace(rateLimit.namespace)
    const cloudflare = countsInCloudflare(driver) || (driver === "kv" && targetsCloudflare(config, resolvedNitroOptions ?? ("nitro" in config ? config.nitro : undefined)))
    if (cloudflare && namespace) runtimeConfig.namespace = namespace
    await writeRateLimitManifest(root, declarations, effectiveDriver(driver, config))
    await writeFileIfChanged(resolve(root, generatedNitroPlugin(config)), renderRuntimeInstaller(runtimeConfig, kvImport))
  }

  return {
    api: {
      async getInspectionOptions(config) {
        const feature = getResolvedFeatureOptions<RateLimitOptions>(config, "rateLimit") ?? rateLimit
        const selected = resolveDriver(feature, config.command, resolvedNitroOptions ?? ("nitro" in config ? config.nitro : undefined))!
        if (selected === "kv") await kvConfigApi(config)?.whenConfigResolved?.()
        return {
          counterDriver: effectiveDriver(selected, config),
          ...discoveryOptions(config, feature),
        }
      },
      async validateNitroBuild(config: ResolvedConfig) {
        resolved = config
        const { rootDir } = syncDiscovery(config)
        driver = resolveDriver(rateLimit, config.command, nitroConfigSlot(config).nitro)!
        collectDeclarations()
        assertBuildDriver()
        await writeRuntimeOutput(config, rootDir)
      },
    },
    name: pluginName,
    enforce: "pre",
    nitro: {
      name: "@vite-hub/rate-limit/host",
      setup({ options }) {
        if (!options.dev && options.preset && options.preset !== "nitro-prerender") resolvedNitroOptions = options
      },
    },
    vitehub: {
      durability: () => [{ export: "rateLimitDurability", input: { driver }, module: durabilityModuleFile(import.meta.url), primitive: "rate-limit" }],
      operations: [{ export: "rateLimitOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).rateLimitOperations, module: operationsModule }],
      cli: async () => {
        const { createRateLimitCliContributor } = await import(/* @vite-ignore */ "./cli.js")
        return createRateLimitCliContributor({}, inspectionOptions().rootDir)
      },
      inspect: () => ({
        definitions: [{
          kind: "rate-limit",
          label: "Rate limits",
          list: () => inspectRateLimitDefinitions({ projectRoot: inspectionOptions().rootDir, ...inspectionOptions() }),
        }],
        resources: () => countsInCloudflare(driver) ? [rateLimitDurableObjectResource()] : [],
        providerOutput: [{
          description: "Rate Limit manifest with driver and capabilities",
          owner: "rate-limit",
          path: resolve(inspectionOptions().rootDir, ".vitehub/rate-limit/manifest.json"),
        }],
      }),
    },
    config: {
      order: "pre",
      handler(config, env) {
        resolvedNitroOptions = undefined
        syncDiscovery(config)
        const configuredNitro = nitroConfigSlot(config).nitro
        const configuredDriver = resolveDriver(rateLimit, env?.command ?? "serve", configuredNitro, true)
        if (configuredDriver) driver = configuredDriver
        collectDeclarations()
        applyNitroConfig(config, configuredNitro, configuredDriver, resolveHost({ nitro: configuredNitro }) === "cloudflare")
        return installStandaloneOperationRpc(config, env?.command ?? "build", operationsModule)
      },
    },
    async configResolved(config) {
      startViteHubHints(config)
      resolved = config
      warnedAboutMemory = false
      const { rootDir } = syncDiscovery(config)
      const configuredNitro = nitroConfigSlot(config).nitro
      const nitroCloudflare = resolveHost({ nitro: configuredNitro }) === "cloudflare"
      driver = resolveDriver(rateLimit, config.command, resolvedNitroOptions ?? configuredNitro)!
      cloudflareBindings = nitroCloudflare && driver === "cloudflare-binding"
      checkCloudflarePolicies = config.command === "serve" && bindingInProduction(config, options, rateLimit)
      const nuxtCliDiscovery = Reflect.get(config, VITEHUB_NITRO_CONFIG_CONTEXT) === true && Reflect.get(config, "vitehubCliDiscovery") === true
      if (nuxtCliDiscovery) await kvConfigApi(config)?.whenConfigResolved?.()
      collectDeclarations()
      if (checkCloudflarePolicies) assertCloudflareRateLimitPolicies(declarations)
      applyNitroConfig(config, configuredNitro, driver, nitroCloudflare)
      await writeRuntimeOutput(config, rootDir)
      if (driver !== "kv" || nuxtCliDiscovery) {
        assertBuildDriver()
        warnAboutMemory()
      }
    },
    async buildStart() {
      if (driver !== "kv") return
      await refreshDeclarations()
      assertBuildDriver()
      warnAboutMemory()
    },
    configureServer(server) {
      publishStandaloneOperationServer(server)
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return { resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) } }
    },
    async handleHotUpdate(context) {
      if (!/\.(?:c|m)?[jt]sx?$/i.test(context.file)) return
      resolved = context.server.config
      try {
        await refreshDeclarations()
      }
      catch (error) {
        context.server.config.logger.error(String(error), { error: error instanceof Error ? error : undefined })
      }
    },
    buildEnd(error) {
      if (error || !cloudflareBindings || !resolved || shouldSkipViteProviderBuild(resolved.command)) return
      const configuredDeclarations = declarations
      collectDeclarations()
      if (JSON.stringify(declarations) !== JSON.stringify(configuredDeclarations)) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_B0004({ message: "[vitehub] Nitro Cloudflare Rate Limit declarations changed after config resolution. Generate Rate Limit source files before Vite config resolves." })
      }
    },
  }
}
