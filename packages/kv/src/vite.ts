import { ownModule } from "@vite-hub/internal/build/paths"
import { resolve } from "node:path"

import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"
import { durabilityModuleFile } from "@vite-hub/internal/durability"

import {
  KV_VIRTUAL_CONFIG_ID,
  KV_VITE_PLUGIN_NAME,
  resolveKVViteConfig,
} from "./vite-config.ts"

import {
  contributeProviderDeploymentOutput,
  createProviderDeploymentOutputGenerationState,
  finalizeProviderDeploymentOutputs,
  isProviderJsonRecord,
  useProviderOutputCatalog,
} from "@vite-hub/internal/build/deployment-output"
import { VITEHUB_NITRO_CONFIG_CONTEXT, contributeServerEnv, findDatabasePlugin, createNoExternalAddition, hasNitroConfigContext, isServerEnvironment, markViteConfigPlugin, resolveViteHubProjectRoot, shouldSkipViteProviderBuild, type DatabaseVitePlugin } from "@vite-hub/internal/build/vite"
import { reportViteHubHint, startViteHubHints, VITEHUB_NUXT_HINTS, type ViteHubHintsConfig } from "@vite-hub/internal/hints"
import { isPlainObject } from "@vite-hub/internal/object"
import { resolveHostPreset } from "@vite-hub/internal/hosting"
import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { readProvisionStateSync } from "@vite-hub/internal/provision-state"
import { loadAllEnv } from "@vite-hub/internal/vite-stage"

import { configureCloudflareKV } from "./integrations/cloudflare.ts"
import { inspectKVResources, inspectKVStores } from "./inspect.ts"
import { createKVCloudflareProvisionStep } from "./provision.ts"
import { resolveUpstashRuntimeValues } from "./runtime/upstash.ts"
import { kvRedisEnvHint } from "./store-options.ts"
import { kvDeploymentEnv } from "./deployment-env.ts"
import { kvErrorDiagnostics } from "./error-diagnostics.ts"
import { kvServerEnv } from "./server-env.ts"

import type { KVResolutionInput } from "./store-options.ts"
import type { KVViteRuntimeConfig } from "./vite-config.ts"
import type { KVOptions, ResolvedKVModuleOptions, ResolvedKVStoreConfig } from "./types.ts"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { ProviderJsonRecord } from "@vite-hub/internal/build/deployment-output"
import type { ViteHubCliContributor, ViteHubCliPluginMetadata } from "@vite-hub/internal/cli"
import type { ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { OperationContributionEntry } from "@vite-hub/internal/operations"
import type { Plugin, ResolvedConfig } from "vite"

const operationsModule = ownModule(import.meta.url, "operations")

const RESOLVED_KV_VIRTUAL_CONFIG_ID = `\0${KV_VIRTUAL_CONFIG_ID}`
const KV_RUNTIME_ID = "#vitehub/kv/runtime"
const RESOLVED_KV_RUNTIME_ID = `\0${KV_RUNTIME_ID}`
const KV_ERRORS_IMPORT_ID = ownModule(import.meta.url, "errors")
const UPSTASH_DRIVER_IMPORT_ID = "@vite-hub/kv/runtime/upstash-driver"
const REDIS_DRIVER_IMPORT_ID = "@vite-hub/kv/runtime/redis-driver"
const CLOUDFLARE_KV_RUNTIME_IMPORT_ID = ownModule(import.meta.url, "runtime/cloudflare-kv")
const KV_CLOUDFLARE_REQUEST_ENV_MIDDLEWARE = ownModule(import.meta.url, "runtime/cloudflare-request-env")
/**
 * File path of the unstorage driver over a KV store. Options: `store` (default: the default store) and `base` (a key prefix).
 * ViteHub mounts it at `kv`, `kv-<store>`, and, with `cache: { driver: "kv" }`, at `cache`.
 */
export const kvStorageDriver: string = ownModule(import.meta.url, "runtime/unstorage-driver")
const KV_NITRO_PLUGIN = ownModule(import.meta.url, "runtime/nitro-plugin")
const mergeNoExternal = createNoExternalAddition("@vite-hub/kv")
const KV_CLOUDFLARE_BINDINGS_FILE = ".vitehub-kv-bindings.json"
const OPTIONAL_PEER_ID_PATTERN = /^(?:@vite-hub\/kv\/runtime\/(?:redis|upstash)-driver|cloudflare:workers)$/
const RESOLVE_ID_PATTERN = /^(?:@vite-hub\/kv(?:\/runtime\/(?:redis|upstash)-driver)?|cloudflare:workers|#vitehub\/kv\/config)$/
const LOAD_ID_PATTERN = /^\0#vitehub\/kv\/(?:runtime|config)$/

export { KV_VIRTUAL_CONFIG_ID, KV_VITE_PLUGIN_NAME, resolveKVViteConfig }
export type { KVViteRuntimeConfig } from "./vite-config.ts"

export interface KVVitePluginAPI {
  /** The variables that the KV stores read on the deployed host. See `kvDeploymentEnv()`. */
  deploymentEnv: DeploymentEnvContribution
  getConfig: () => KVViteRuntimeConfig
  getBuildConfig: () => KVViteRuntimeConfig
  whenConfigResolved: () => Promise<void> | undefined
}

export type KVVitePlugin = Plugin & {
  api: KVVitePluginAPI
  nitro: {
    name: string
    setup: (nitro: KVNitroBuild) => void
  }
  vitehub: ViteHubCliPluginMetadata & ViteHubInspectionPluginMetadata & DurabilityPluginMetadata & {
    operations: readonly OperationContributionEntry[]
    /**
     * The process environment for a framework that prerenders in plain Node, outside Nitro. `VITEHUB_PRERENDER_KV`
     * holds the stores as Nitro's prerender resolves them, and the KV runtime reads it when it has no generated config.
     */
    frameworkPrerenderEnv: () => Record<string, string>
  }
}

export function hubKVOptionalPeerResolver(): Plugin {
  return {
    name: "@vite-hub/kv/optional-peers",
    enforce: "pre",
    resolveId: {
      filter: { id: OPTIONAL_PEER_ID_PATTERN },
      handler(id, importer, resolveOptions) {
        if (!resolveOptions?.ssr) return
        if (isKVOptionalDriverImport(UPSTASH_DRIVER_IMPORT_ID, id, importer) || isKVOptionalDriverImport(REDIS_DRIVER_IMPORT_ID, id, importer) || isUnstorageCloudflareWorkersImport(id, importer)) return { external: true, id }
      },
    },
  }
}

function kvStores(kv: KVViteRuntimeConfig["kv"]): ResolvedKVStoreConfig[] {
  return kv ? Object.values(kv.stores || { default: kv.store }) : []
}

function hasRedisStore(kv: KVViteRuntimeConfig["kv"]): boolean {
  return kvStores(kv).some(store => store.driver === "redis")
}

function hasDatabaseStore(kv: KVViteRuntimeConfig["kv"]): boolean {
  return kvStores(kv).some(store => store.driver === "database")
}

function serializeVirtualConfig(config: KVViteRuntimeConfig, databaseImport: string, durabilityReportsStores: boolean, env?: Record<string, string | undefined>): string {
  const resolveStore = (store: ResolvedKVStoreConfig) => env && store.driver === "upstash" ? resolveUpstashRuntimeValues(store, env) : store
  const kv = config.kv && env ? {
    ...config.kv,
    store: resolveStore(config.kv.store),
    ...(config.kv.stores ? { stores: Object.fromEntries(Object.entries(config.kv.stores).map(([name, store]) => [name, resolveStore(store)])) } : {}),
  } : config.kv
  return [
    `export const hosting = ${JSON.stringify(config.hosting)};`,
    `export const kv = ${JSON.stringify(kv)};`,
    `export const durabilityReportsStores = ${durabilityReportsStores};`,
    hasDatabaseStore(config.kv)
      ? `export const loadDatabases = () => import(${JSON.stringify(databaseImport)}).then(module => module.databases);`
      : "export const loadDatabases = undefined;",
    "export default { hosting, kv };",
  ].join("\n")
}

function isCloudflareKVConfig(kv: KVViteRuntimeConfig["kv"]): kv is ResolvedKVModuleOptions {
  if (!kv) return false
  return Object.values(kv.stores || { default: kv.store })
    .every(store => store.driver === "cloudflare")
}

function hasCloudflareKVStore(kv: KVViteRuntimeConfig["kv"]): boolean {
  if (!kv) return false
  return Object.values(kv.stores || { default: kv.store }).some(store => store.driver === "cloudflare")
}

function configureNitroPlugin(nitro: NitroCloudflareKVTarget, kv: KVViteRuntimeConfig["kv"]): void {
  const plugins = (nitro.plugins ?? []).filter(plugin => plugin !== KV_NITRO_PLUGIN)
  if (hasRedisStore(kv) || kvStores(kv).some(store => "inferred" in store && store.inferred)) plugins.push(KV_NITRO_PLUGIN)
  if (plugins.length || nitro.plugins) nitro.plugins = plugins
}

function kvStorageMountName(store: string): string {
  const segment = store.replace(/[%:/\\?]/g, character => encodeURIComponent(character)) || "%"
  return store === "default" ? "kv" : `kv-${segment}`
}

function configureNitroStorage(nitro: NitroCloudflareKVTarget, kv: KVViteRuntimeConfig["kv"]): void {
  if (!kv) return
  const deps = nitro.deps ??= {}
  const paths = deps.paths ??= {}
  paths.unstorage ??= import.meta.resolve("unstorage")

  const names = Object.keys({ default: kv.store, ...kv.stores })
  const mounts = isPlainObject(nitro.kv) ? nitro.kv : {}
  const legacy = isPlainObject(nitro.storage) ? nitro.storage : {}
  for (const store of names) {
    const mount = kvStorageMountName(store)
    if (Object.hasOwn(mounts, mount) || Object.hasOwn(legacy, mount)) continue
    mounts[mount] = store === "default" ? { driver: kvStorageDriver } : { driver: kvStorageDriver, store }
  }
  if (Object.keys(mounts).length || nitro.kv) nitro.kv = mounts
}

function configureNitroCloudflareRequestEnv(nitro: NitroCloudflareKVTarget, kv: KVViteRuntimeConfig["kv"]): void {
  const handlers: unknown[] = Array.isArray(nitro.handlers)
    ? nitro.handlers.filter(handler => !(isPlainObject(handler) && handler.handler === KV_CLOUDFLARE_REQUEST_ENV_MIDDLEWARE))
    : []
  if (hasCloudflareKVStore(kv)) handlers.unshift({ handler: KV_CLOUDFLARE_REQUEST_ENV_MIDDLEWARE, middleware: true, route: "/**" })
  if (handlers.length || Array.isArray(nitro.handlers)) nitro.handlers = handlers
}

function hasUpstashStore(kv: KVViteRuntimeConfig["kv"]): boolean {
  return kvStores(kv).some(store => store.driver === "upstash")
}

function isKVOptionalDriverImport(driver: string, id: string, importer: string | undefined): boolean {
  if (id !== driver || !importer) return false
  const normalizedImporter = importer.replace(/\\/g, "/").split("?", 1)[0]!
  return normalizedImporter.endsWith("/packages/kv/src/runtime/driver.ts")
    || normalizedImporter.includes("/packages/kv/dist/")
    || normalizedImporter.includes("/@vite-hub/kv/dist/")
}

function isUnstorageCloudflareWorkersImport(id: string, importer: string | undefined): boolean {
  if (id !== "cloudflare:workers" || !importer) return false
  return /[/\\]unstorage[/\\]dist[/\\]/.test(importer)
}

function createCloudflareKVWranglerConfig(kv: KVViteRuntimeConfig["kv"], provisionState: ReturnType<typeof readProvisionStateSync>) {
  if (!kv) return
  const target: { cloudflare?: { wrangler?: { kv_namespaces?: Array<{ binding: string, id?: string }> } } } = {}
  configureCloudflareKV(target, kv, provisionState)
  return target.cloudflare?.wrangler?.kv_namespaces?.length ? target.cloudflare.wrangler : undefined
}

function serializeCloudflareRuntime(config: ResolvedKVModuleOptions): string {
  return [
    `import { createCloudflareKVStorage } from ${JSON.stringify(CLOUDFLARE_KV_RUNTIME_IMPORT_ID)};`,
    `import { kvClearOptionsError, kvKeyError, kvInvalidPrefixError, kvInvalidLimitError, kvKeyLimitCodes, kvListLimitInvalid, kvListPage, kvReadValue, kvReadValues, kvExpiryOf, kvWriteOptions, kvResult, kvSetCodes, kvStoreNotFoundError, kvStoreWithMode, kvDriverCapabilities, kvUnsupportedOperationError } from ${JSON.stringify(KV_ERRORS_IMPORT_ID)};`,
    "",
    `const kvConfig = ${JSON.stringify(config, null, 2)}`,
    "const storages = new Map();",
    "export async function disposeKVStores() { storages.clear(); }",
    "",
    "function resolveStoreConfig(name) {",
    "  const stores = kvConfig.stores || { default: kvConfig.store };",
    "  if (!Object.prototype.hasOwnProperty.call(stores, name)) throw kvStoreNotFoundError(name);",
    "  const store = stores[name];",
    "  return store;",
    "}",
    "",
    "export async function getKVStoreDriver(name = \"default\") {",
    "  return resolveStoreConfig(name).driver;",
    "}",
    "",
    "function resolveStorage(name = \"default\") {",
    "  const store = resolveStoreConfig(name);",
    "  const existing = storages.get(name);",
    "  if (existing) return existing;",
    "  const storage = createCloudflareKVStorage(store);",
    "  storages.set(name, storage);",
    "  return storage;",
    "}",
    "",
    "async function keyedKVResult(operation, name, keys, run, codes) {",
    "  const error = kvKeyError(keys);",
    "  if (error) return [error, undefined];",
    "  return kvResult(operation, name, run, codes);",
    "}",
    "",
    "function unsupported(operation, name, key) {",
    "  return [kvKeyError([key]) ?? kvUnsupportedOperationError(resolveStoreConfig(name).driver, operation), undefined];",
    "}",
    "",
    "// kvResult throws config errors, for example an unknown store, and returns the other errors.",
    "function createKVStorage(name = \"default\") {",
    "  return {",
    "    get capabilities() { return kvDriverCapabilities(resolveStoreConfig(name).driver); },",
    "    async clear(options) {",
    "      const error = kvClearOptionsError(options) ?? kvInvalidPrefixError(options);",
    "      if (error) return [error, undefined];",
    "      return kvResult(\"clear\", name, async () => { await resolveStorage(name).clear(options?.prefix); });",
    "    },",
    "    async delete(key) { return keyedKVResult(\"delete\", name, [key], async () => { await resolveStorage(name).removeItem(key); }, kvKeyLimitCodes); },",
    "    async deleteIfEquals(key) { return unsupported(\"deleteIfEquals\", name, key); },",
    "    async get(key, options) { return keyedKVResult(\"get\", name, [key], () => kvReadValue(resolveStorage(name), key, options), [...kvKeyLimitCodes, \"KV_INVALID_VALUE\"]); },",
    "    async getAndDelete(key) { return unsupported(\"getAndDelete\", name, key); },",
    "    async getMany(keys, options) { return keyedKVResult(\"getMany\", name, keys, () => kvReadValues(resolveStorage(name), keys, options), [...kvKeyLimitCodes, \"KV_INVALID_VALUE\"]); },",
    "    async has(key) { return keyedKVResult(\"has\", name, [key], () => resolveStorage(name).hasItem(key), kvKeyLimitCodes); },",
    "    async increment(key) { return unsupported(\"increment\", name, key); },",
    "    lock(key) { return { async acquire() { return unsupported(\"lock\", name, key); }, async run() { return unsupported(\"lock\", name, key); } }; },",
    "    async list(options = {}) { const keyError = kvInvalidPrefixError(options); if (keyError) return [keyError, undefined]; if (kvListLimitInvalid(options)) return [kvInvalidLimitError(), undefined]; return kvResult(\"list\", name, () => kvListPage(resolveStorage(name), options), [\"KV_INVALID_CURSOR\"]); },",
    "    async set(key, value, options) { return keyedKVResult(\"set\", name, [key], async () => { const storage = resolveStorage(name); const write = kvWriteOptions(\"set\", options); await storage.setItem(key, value, Object.keys(write).length === 0 ? undefined : write); }, kvSetCodes); },",
    "    async setMany(entries, options) { return keyedKVResult(\"setMany\", name, Array.isArray(entries) ? entries.map(entry => Reflect.get(Object(entry), \"key\")) : entries, async () => { const storage = resolveStorage(name); const write = kvWriteOptions(\"setMany\", options); await storage.setMany(entries, Object.keys(write).length === 0 ? undefined : write); }, kvSetCodes); },",
    "    async setIfAbsent(key) { return unsupported(\"setIfAbsent\", name, key); },",
    "    async ttl(key) { return keyedKVResult(\"ttl\", name, [key], () => kvExpiryOf(resolveStorage(name).expiryItem, key), kvKeyLimitCodes); },",
    "    store(storeName, options) { return kvStoreWithMode(createKVStorage(storeName), options); },",
    "  };",
    "}",
    "",
    "export const kv = createKVStorage();",
    "",
  ].join("\n")
}

interface KVPrerenderConfig {
  virtual?: Record<string, string | (() => string)>
}

interface KVNitroBuild {
  hooks?: { hook: (name: "prerender:config", callback: (config: KVPrerenderConfig) => void) => unknown }
  options: NitroCloudflareKVTarget & { dev?: boolean, preset?: string }
}

interface NitroCloudflareKVTarget {
  deps?: { paths?: Record<string, string> }
  handlers?: unknown[]
  kv?: Record<string, unknown>
  storage?: Record<string, unknown>
  plugins?: string[]
  cloudflare?: {
    wrangler?: {
      kv_namespaces?: Array<{ binding: string, id?: string }>
    }
  }
}

function getNitroCloudflareKVNamespaces(target: unknown): ProviderJsonRecord[] {
  if (!isPlainObject(target)) return []
  const cloudflare = target.cloudflare
  if (!isPlainObject(cloudflare)) return []
  const wrangler = cloudflare.wrangler
  if (!isPlainObject(wrangler)) return []
  const namespaces = wrangler.kv_namespaces
  if (!Array.isArray(namespaces)) return []
  return namespaces.flatMap((namespace) => {
    let normalized: unknown
    try {
      normalized = JSON.parse(JSON.stringify(namespace))
    }
    catch {
      return []
    }
    if (!isProviderJsonRecord(normalized)) return []
    const { binding, id, preview_id: previewId, experimental_remote: experimentalRemote, remote } = normalized
    if (typeof binding !== "string") return []
    if (id !== undefined && typeof id !== "string") return []
    if (previewId !== undefined && typeof previewId !== "string") return []
    if (experimentalRemote !== undefined && typeof experimentalRemote !== "boolean") return []
    if (remote !== undefined && typeof remote !== "boolean") return []
    return [normalized]
  })
}

function getResolvedNitroConfig(config: ResolvedConfig): unknown {
  return "nitro" in config ? config.nitro : undefined
}

function reconcileNitroCloudflareKV(
  target: NitroCloudflareKVTarget,
  kv: KVViteRuntimeConfig["kv"],
  ownedNamespaces: Set<{ binding: string, id?: string }>,
  provisionState: ReturnType<typeof readProvisionStateSync>,
): void {
  configureNitroCloudflareRequestEnv(target, kv)
  configureNitroPlugin(target, kv)
  configureNitroStorage(target, kv)
  const namespaces = target.cloudflare?.wrangler?.kv_namespaces
  if (namespaces?.length && ownedNamespaces.size) {
    for (const owned of ownedNamespaces) {
      const ownedIndex = namespaces.findIndex(namespace => namespace.binding === owned.binding && namespace.id === owned.id)
      if (ownedIndex !== -1) namespaces.splice(ownedIndex, 1)
    }
  }
  if (kv) configureCloudflareKV(target, kv, provisionState)
}

function configureNitroCloudflareKV(
  config: object,
  options: KVOptions | undefined,
  input: KVResolutionInput,
  ownedNamespaces: Set<{ binding: string, id?: string }>,
  provisionState: ReturnType<typeof readProvisionStateSync>,
): boolean {
  const nitro: unknown = "nitro" in config ? config.nitro : undefined
  if (!isPlainObject(nitro)) return false

  // SAFETY: Vite's Nitro config is an open plain object; this function owns only the optional Cloudflare Wrangler fields below.
  const target = nitro as NitroCloudflareKVTarget
  const namespaces = target.cloudflare?.wrangler?.kv_namespaces
  if (namespaces && ownedNamespaces.size) {
    target.cloudflare!.wrangler!.kv_namespaces = namespaces.filter(namespace => !ownedNamespaces.has(namespace))
  }
  ownedNamespaces.clear()

  const kv = resolveKVViteConfig(options, input).kv
  configureNitroCloudflareRequestEnv(target, kv)
  configureNitroPlugin(target, kv)
  if (VITEHUB_NITRO_CONFIG_CONTEXT in config && config[VITEHUB_NITRO_CONFIG_CONTEXT] === true) configureNitroStorage(target, kv)
  if (kv) {
    const existingNamespaces = new Set(target.cloudflare?.wrangler?.kv_namespaces)
    configureCloudflareKV(target, kv, provisionState)
    for (const namespace of target.cloudflare?.wrangler?.kv_namespaces ?? []) {
      if (!existingNamespaces.has(namespace)) ownedNamespaces.add(namespace)
    }
  }
  return true
}

export interface KVViteInput extends Pick<KVResolutionInput, "hosting"> {
  /** The module that exports the app's `databases`, for the `database` driver. Default `@vite-hub/database/runtime/registry`. */
  databaseImport?: string
}

/** KV infers its driver from Nitro's preset, the supplied host, or the host environment. */
export function hubKV(options?: KVOptions, input: KVViteInput = {}): KVVitePlugin {
  let command: "build" | "serve" = "build"
  let mode = "development"
  let viteEnv: Record<string, string> | undefined
  let databasePlugin: DatabaseVitePlugin | undefined
  const databaseImport = input.databaseImport ?? "@vite-hub/database/runtime/registry"
  const databaseConfig = (name: string) => databasePlugin?.api?.getConfig?.()?.databases[name]
  const postgresDatabase = () => databaseConfig("default")?.dialect === "postgresql" && databaseConfig("default")?.driver !== "drizzle-postgres"
  let configuredHosting = input.hosting
  const hosting = () => resolvedNitroPreset ?? configuredHosting
  const resolutionInput = (): KVResolutionInput => ({ dev: command === "serve", env: command === "serve" ? viteEnv : undefined, hosting: hosting(), postgresDatabase: postgresDatabase() })
  let nitroOwned = false
  let resolvedNitroPreset: string | undefined
  let nitroOptions: NitroCloudflareKVTarget | undefined
  const ownedNitroNamespaces = new Set<{ binding: string, id?: string }>()
  let resolved: ResolvedConfig | undefined
  let providerOutput: ReturnType<typeof useProviderOutputCatalog> | undefined
  let runtimeConfig: KVViteRuntimeConfig | undefined
  let configReady: Promise<void> | undefined
  let projectRoot = process.cwd()
  const getConfig = () => runtimeConfig ??= resolveKVViteConfig(options, resolutionInput())
  const providerOutputGenerations = createProviderDeploymentOutputGenerationState()
  function reportRedisEnvHint(config: ViteHubHintsConfig): void {
    const hint = kvRedisEnvHint(options, { ...resolutionInput(), env: { ...viteEnv, ...process.env }, hosting: getConfig().hosting })
    if (hint) reportViteHubHint(config, hint)
  }

  async function resolveRuntimeConfig(config: ResolvedConfig) {
    resolved = config
    startViteHubHints(config)
    if (config.command) command = config.command
    mode = config.mode ?? mode
    projectRoot = resolveViteHubProjectRoot(config.root || process.cwd())
    viteEnv = loadAllEnv((await import("vite")).loadEnv, mode, config.envDir === false ? false : resolve(config.root || process.cwd(), config.envDir ?? "."))
    databasePlugin = findDatabasePlugin(config.plugins)
    await databasePlugin?.api?.whenConfigResolved?.()
    providerOutput = useProviderOutputCatalog(config)
    runtimeConfig = resolveKVViteConfig(options, resolutionInput())
    const provisionState = readProvisionStateSync(projectRoot)
    if (nitroOptions) reconcileNitroCloudflareKV(nitroOptions, runtimeConfig.kv, ownedNitroNamespaces, provisionState)
    if (hasNitroConfigContext(config) || isPlainObject(getResolvedNitroConfig(config))) {
      nitroOwned = configureNitroCloudflareKV(config, options, resolutionInput(), ownedNitroNamespaces, provisionState)
    }
    if (!config.command && command === "build" && Reflect.get(config, VITEHUB_NUXT_HINTS)) reportRedisEnvHint({ ...config, command })
  }

  return {
    name: KV_VITE_PLUGIN_NAME,
    enforce: "post",
    api: {
      deploymentEnv: () => kvDeploymentEnv(getConfig().kv),
      getBuildConfig: () => resolveKVViteConfig(options, { hosting: hosting(), postgresDatabase: postgresDatabase() }),
      getConfig,
      whenConfigResolved: () => configReady,
    },
    nitro: {
      name: "@vite-hub/kv/cloudflare-bindings",
      setup(nitro) {
        if (nitro.options.preset === "nitro-prerender") {
          configureNitroStorage(nitro.options, resolveKVViteConfig(options, { hosting: hosting(), prerender: true }).kv)
          return
        }
        nitroOptions = nitro.options
        if (!nitro.options.dev && nitro.options.preset !== resolvedNitroPreset) {
          resolvedNitroPreset = nitro.options.preset
          runtimeConfig = undefined
        }
        if (runtimeConfig) reconcileNitroCloudflareKV(nitroOptions, runtimeConfig.kv, ownedNitroNamespaces, readProvisionStateSync(projectRoot))
        else configureNitroStorage(nitroOptions, resolveKVViteConfig(options, resolutionInput()).kv)
        nitro.hooks?.hook("prerender:config", (config: KVPrerenderConfig) => {
          const prerender = resolveKVViteConfig(options, { hosting: hosting(), prerender: true })
          if (prerender.kv && Object.values({ ...prerender.kv.stores, default: prerender.kv.store }).some(store => store.driver === "deno-kv")) return
          config.virtual = { ...config.virtual, [KV_VIRTUAL_CONFIG_ID]: () => serializeVirtualConfig(prerender, databaseImport, true) }
        })
      },
    },
    vitehub: {
      frameworkPrerenderEnv: () => ({ VITEHUB_PRERENDER_KV: JSON.stringify(resolveKVViteConfig(options, { hosting: hosting(), prerender: true }).kv) }),
      durability: () => {
        const kv = getConfig().kv
        if (!kv) return []
        const stores = Object.fromEntries(Object.entries({ default: kv.store, ...kv.stores }).map(([name, store]) => {
          const database = "database" in store ? store.database : undefined
          return [name, {
            driver: store.driver,
            ...("base" in store && store.base ? { base: store.base } : {}),
            ...(typeof database === "string" ? { database } : {}),
          }]
        }))
        return [{ export: "kvDurability", input: { stores }, module: durabilityModuleFile(import.meta.url), primitive: "kv" }]
      },
      inspect: () => {
        const build = resolveKVViteConfig(options, { hosting: hosting(), postgresDatabase: postgresDatabase() }).kv
        const dev = resolveKVViteConfig(options, { dev: true, env: viteEnv, hosting: hosting() }).kv
        if (!build || !dev) return
        const file = resolved?.configFile ? relativeDefinitionFile(projectRoot, resolved.configFile) : "vite.config.ts"
        return {
          definitions: [{ kind: "kv", label: "KV stores", list: () => inspectKVStores(build, dev, file) }],
          resources: () => inspectKVResources(options, projectRoot, process.env, input.hosting),
        }
      },
      operations: [{ export: "kvOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).kvOperations, module: operationsModule }],
      cli: async () => {
        const { createKVCliContributor } = await import(/* @vite-ignore */ "./cli.js")
        return {
          ...createKVCliContributor({ projectRoot: () => projectRoot }),
          provision: [createKVCloudflareProvisionStep(() => options)],
        } satisfies ViteHubCliContributor
      },
    },
    config: {
      order: "pre",
      async handler(config, env) {
        if (env) markViteConfigPlugin(env, KV_VITE_PLUGIN_NAME)
        command = env?.command ?? "build"
        configuredHosting = resolveHostPreset({ hosting: input.hosting, nitro: "nitro" in config ? config.nitro : undefined, env: {} })
        resolvedNitroPreset = undefined
        mode = env?.mode ?? config.mode ?? (command === "serve" ? "development" : "production")
        runtimeConfig = undefined
        projectRoot = resolveViteHubProjectRoot(config.root || process.cwd())
        viteEnv = loadAllEnv((await import("vite")).loadEnv, mode, config.envDir === false ? false : resolve(config.root || process.cwd(), config.envDir ?? "."))
        nitroOwned = configureNitroCloudflareKV(config, options, resolutionInput(), ownedNitroNamespaces, readProvisionStateSync(projectRoot))
        const inspectedKV = "vitehubCliDiscovery" in config && config.vitehubCliDiscovery === true && mode !== "development"
          ? resolveKVViteConfig(options, { hosting: hosting(), postgresDatabase: postgresDatabase() }).kv
          : getConfig().kv
        contributeServerEnv(config, "kv", kvServerEnv(inspectedKV))
        return installStandaloneOperationRpc(config, env?.command ?? "build", operationsModule)
      },
    },
    configResolved: {
      order: "pre",
      handler(config) {
        return configReady = resolveRuntimeConfig(config)
      },
    },
    configureServer(server) {
      publishStandaloneOperationServer(server)
    },
    configEnvironment: {
      order: "pre",
      handler(name, config) {
        if (!isServerEnvironment(name, config)) return

        return {
          resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) },
        }
      },
    },
    resolveId: {
      order: "pre",
      filter: { id: RESOLVE_ID_PATTERN },
      handler(id, importer, resolveOptions) {
        if (id === UPSTASH_DRIVER_IMPORT_ID && resolveOptions?.ssr && !hasUpstashStore(getConfig().kv) && isKVOptionalDriverImport(UPSTASH_DRIVER_IMPORT_ID, id, importer)) {
          return { external: true, id }
        }
        if (id === REDIS_DRIVER_IMPORT_ID && resolveOptions?.ssr && !hasRedisStore(getConfig().kv) && isKVOptionalDriverImport(REDIS_DRIVER_IMPORT_ID, id, importer)) {
          return { external: true, id }
        }
        if (resolveOptions?.ssr && isUnstorageCloudflareWorkersImport(id, importer)) return { external: true, id }
        if (id === "@vite-hub/kv" && command === "build" && isCloudflareKVConfig(getConfig().kv)) return RESOLVED_KV_RUNTIME_ID
        if (id === KV_VIRTUAL_CONFIG_ID) return RESOLVED_KV_VIRTUAL_CONFIG_ID
      },
    },
    load: {
      order: "pre",
      filter: { id: LOAD_ID_PATTERN },
      handler(id, options) {
        if (id === RESOLVED_KV_RUNTIME_ID) {
          const kv = getConfig().kv
          if (command === "build" && isCloudflareKVConfig(kv)) return serializeCloudflareRuntime(kv)
        }
        if (id === RESOLVED_KV_VIRTUAL_CONFIG_ID) {
          const durabilityReportsStores = command === "build" && (resolved?.plugins?.some(plugin => plugin.name === "vite-hub/durability/nitro") ?? false)
          return serializeVirtualConfig(getConfig(), databaseImport, durabilityReportsStores, command === "serve" && options?.ssr ? viteEnv : undefined)
        }
      },
    },
    buildStart: {
      order: "pre",
      handler() {
        runtimeConfig = undefined
        providerOutputGenerations.capture(this, providerOutput)
        if (command !== "build" || !resolved) return
        for (const store of kvStores(getConfig().kv)) {
          if (store.driver === "database" && databaseConfig(store.database)?.driver === "drizzle-postgres") {
            throw kvErrorDiagnostics.KV_DATABASE_UNAVAILABLE({ database: store.database, problem: "driver" })
          }
        }
        reportRedisEnvHint(resolved)
      },
    },
    buildEnd: {
      order: "pre",
      async handler(error) {
        if (error) {
          await providerOutputGenerations.reset(this, providerOutput, error)
          return
        }
        if (!resolved || shouldSkipViteProviderBuild(resolved.command)) return

        const rootDir = resolved.root
        const clientOutDir = resolved.build.outDir
        const wranglerConfig = nitroOwned ? undefined : createCloudflareKVWranglerConfig(getConfig().kv, readProvisionStateSync(projectRoot))
        const nextBindings = wranglerConfig?.kv_namespaces?.map(binding => binding.binding) ?? []
        const nitroNamespaces = nitroOwned
          ? [...new Map([
              ...getNitroCloudflareKVNamespaces(nitroOptions),
              ...getNitroCloudflareKVNamespaces(getResolvedNitroConfig(resolved)),
            ].map(namespace => [namespace.binding, namespace])).values()]
          : []
        const wranglerConfigOwnership = {
          arrays: {
            kv_namespaces: {
              key: "binding",
              retainOnCleanup: nitroNamespaces,
              values: nextBindings,
            },
          },
        }
        const wranglerConfigOwnershipFiles = {
          kv_namespaces: KV_CLOUDFLARE_BINDINGS_FILE,
        }
        contributeProviderDeploymentOutput(providerOutput, {
          owner: "kv",
          rootDir,
          write: async ({ write }) => await write({
            clientOutDir,
            rootDir,
            ...(wranglerConfig
              ? {
                  cloudflare: {
                    wranglerConfig,
                    wranglerConfigOwnership,
                    wranglerConfigOwnershipFiles,
                  },
                }
              : {
                  cleanup: {
                    cloudflare: {
                      requirePersistedOwnership: true,
                      wranglerConfigOwnership,
                      wranglerConfigOwnershipFiles,
                    },
                  },
                }),
          }),
        }, providerOutputGenerations.get(this))
      },
    },
    renderError: {
      order: "pre",
      async handler(error) {
        await providerOutputGenerations.reset(this, providerOutput, error)
      },
    },
    closeBundle: {
      order: "post",
      sequential: true,
      async handler() {
        if (!resolved || shouldSkipViteProviderBuild(resolved.command)) return
        await finalizeProviderDeploymentOutputs(providerOutput)
      },
    },
  }
}
