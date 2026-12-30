import { existsSync, readFileSync } from "node:fs"
import { parse } from "@babel/parser"
import { cmsStoreSync } from "@vite-hub/cms/store-discovery"
import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { findDefinitionActivations } from "@vite-hub/internal/definition-catalog"
import { hostFromNitroPreset, detectHost } from "@vite-hub/internal/deployment"
import { featureDiscovery, featureIds, featurePackages, features, featureSupport, formatInstallArgument, impliedFeatures, installSpecifier } from "@vite-hub/internal/features"
import { isRecord } from "@vite-hub/internal/object"
import { join } from "pathe"

import { setupDefinitionRoot } from "./project.ts"

import type { ConfigForm, JsonValue, ManualReason } from "@vite-hub/internal/config-edit"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { FeatureId, HostSupport } from "@vite-hub/internal/features"
import type { SetupPackageManager, SetupProject } from "./project.ts"

export interface SetupFeatureStatus {
  id: FeatureId
  enabled: "on" | "off" | "unknown"
  /** `config` when the config sets the key, `default` when it does not, `implied` when another feature turns it on. */
  reason: "config" | "default" | "implied"
  support: HostSupport | { level: "unknown", detail: string }
  /** Packages and development packages of an enabled feature that are not installed. */
  missingPackages: readonly string[]
  /** The next step, such as the install command of `missingPackages`. */
  fix?: string
}

export interface SetupStatus {
  schemaVersion: 1
  root: string
  framework: SetupProject["framework"]
  /** `vitehubConfig` is the `vitehub.config.*` file whose keys are the lowest layer. */
  config: { file: string, form: ConfigForm, vitehubConfig?: string } | { file?: string, manual: ManualReason, line?: number }
  host: { name: ViteHubHost | "unknown", source: "config" | "env" | "default" }
  packageManager: SetupPackageManager
  features: readonly SetupFeatureStatus[]
}

type Enabled = Pick<SetupFeatureStatus, "enabled" | "reason">

/** Memoized disk-derived discovery results shared across repeated `setupStatus` simulations of one project. */
export interface SetupStatusCache {
  activations: Map<string, string[]>
  contentStore: Map<string, ReturnType<typeof cmsStoreSync>>
  installed: WeakMap<SetupProject["installed"], Map<string, boolean>>
  nitroPreset: Map<string, string | undefined>
}

export function createSetupStatusCache(): SetupStatusCache {
  return {
    activations: new Map(),
    contentStore: new Map(),
    installed: new WeakMap(),
    nitroPreset: new Map(),
  }
}

function isInstalledCached(project: SetupProject, name: string, cache?: SetupStatusCache): boolean {
  if (!cache) return project.installed(name)
  let byName = cache.installed.get(project.installed)
  if (!byName) {
    byName = new Map()
    cache.installed.set(project.installed, byName)
  }
  let found = byName.get(name)
  if (found === undefined) {
    found = project.installed(name)
    byName.set(name, found)
  }
  return found
}

const addArgs: Record<SetupPackageManager, { dev: readonly string[], prod: readonly string[] }> = {
  bun: { dev: ["add", "-d"], prod: ["add"] },
  npm: { dev: ["install", "-D"], prod: ["install"] },
  pnpm: { dev: ["add", "-D"], prod: ["add"] },
  yarn: { dev: ["add", "-D"], prod: ["add"] },
}

/** The arguments of the `packageManager` command that installs `packages`, such as `["add", "-D", "drizzle-kit"]`. */
export function installArgs(packageManager: SetupPackageManager, packages: readonly string[], dev: boolean): string[] {
  return [...addArgs[packageManager][dev ? "dev" : "prod"], ...packages]
}

const removeArgs: Record<SetupPackageManager, readonly string[]> = { bun: ["remove"], npm: ["uninstall"], pnpm: ["remove"], yarn: ["remove"] }

/** The arguments of the `packageManager` command that uninstalls `packages`, such as `["remove", "@vite-hub/queue"]`. */
export function uninstallArgs(packageManager: SetupPackageManager, packages: readonly string[]): string[] {
  return [...removeArgs[packageManager], ...packages]
}

export function formatInstallCommand(command: string, args: readonly string[]): string {
  return [command, ...args].map(formatInstallArgument).join(" ")
}

/** The command that runs the app's own `vitehub` binary, such as `pnpm exec vitehub status`. A new user has no global `vitehub`. */
export function vitehubCommand(packageManager: SetupPackageManager, args: string): string {
  const runner = packageManager === "npm" ? "npx" : packageManager === "bun" ? "bunx" : `${packageManager} exec`
  return `${runner} vitehub ${args}`
}

export function installCommand(packageManager: SetupPackageManager, prod: readonly string[], dev: readonly string[]): string | undefined {
  const commands = [
    ...(prod.length ? [formatInstallCommand(packageManager, installArgs(packageManager, prod, false))] : []),
    ...(dev.length ? [formatInstallCommand(packageManager, installArgs(packageManager, dev, true))] : []),
  ]
  return commands.length ? commands.join(" && ") : undefined
}

function parseOrUndefined(source: string, typescript = true) {
  try {
    return parse(source, { plugins: typescript ? ["typescript"] : [], sourceType: "module" }).program
  }
  catch {
    return undefined
  }
}

function readNitroConfigPreset(root: string, cache?: SetupStatusCache): string | undefined {
  if (cache?.nitroPreset.has(root)) return cache.nitroPreset.get(root)
  let preset: string | undefined
  const file = ["ts", "mts", "cts", "js", "mjs", "cjs"].map(extension => join(root, `nitro.config.${extension}`)).find(path => existsSync(path))
  if (file) {
    const program = parseOrUndefined(readFileSync(file, "utf8"))
    for (const node of program?.body ?? []) {
      if (node.type !== "ExportDefaultDeclaration") continue
      const declaration = node.declaration
      const config = declaration.type === "CallExpression" ? declaration.arguments[0] : declaration
      if (config?.type !== "ObjectExpression") break
      for (const property of config.properties) {
        if (property.type !== "ObjectProperty" || property.computed) continue
        const key = property.key.type === "Identifier" ? property.key.name : property.key.type === "StringLiteral" ? property.key.value : undefined
        if (key === "preset" && property.value.type === "StringLiteral") {
          preset = property.value.value
          break
        }
      }
      if (preset !== undefined) break
    }
  }
  cache?.nitroPreset.set(root, preset)
  return preset
}

export function readSetupHost(project: SetupProject, env: NodeJS.ProcessEnv, fileOptions?: { host?: unknown }, cache?: SetupStatusCache): SetupStatus["host"] {
  const config = project.config
  if (config && !config.ok && config.reason !== "no-vitehub") return { name: "unknown", source: "config" }
  const site = config?.ok ? config.site : undefined
  const host = site?.keys.host
  const fromConfig = host?.kind === "literal" && typeof host.value === "string" ? hostFromNitroPreset(host.value) : undefined
  if (fromConfig) return { name: fromConfig, source: "config" }
  if (host || site?.spread) return { name: "unknown", source: "config" }
  if (project.viteHubConfigRoot && !fileOptions && !(config?.ok && project.vitehubConfig?.config.ok)) return { name: "unknown", source: "config" }
  if (fileOptions?.host !== undefined) {
    const fromFile = typeof fileOptions.host === "string" ? hostFromNitroPreset(fileOptions.host) : undefined
    return { name: fromFile ?? "unknown", source: "config" }
  }
  const fromNitroConfig = hostFromNitroPreset(readNitroConfigPreset(project.viteHubConfigRoot ?? project.root, cache))
  if (fromNitroConfig) return { name: fromNitroConfig, source: "config" }
  const fromEnv = detectHost(env)
  return fromEnv ? { name: fromEnv, source: "env" } : { name: "node", source: "default" }
}

export function usesViteDefinitionServerDir(id: FeatureId): boolean {
  return id === "agent" || id === "auth" || id === "database" || id === "queue" || id === "workflow"
}

export function setupDefinitionLocation(project: SetupProject, id: FeatureId) {
  if (!project.serverDirs?.length) return
  const root = setupDefinitionRoot(project)
  if (project.framework === "nuxt" || usesViteDefinitionServerDir(id)) {
    return { root: id === "daemon" ? resolveViteHubProjectRoot(root) : root, serverDirs: project.serverDirs }
  }
  const projectRoot = root === project.root && id !== "daemon" ? root : resolveViteHubProjectRoot(root)
  return { root: id === "schedule" ? root : projectRoot, serverDirs: [join(projectRoot, "server")] }
}

function hasNamedExportsOnly(file: string): boolean {
  const program = parseOrUndefined(readFileSync(file, "utf8"), /\.(?:c|m)?ts$/i.test(file))
  if (!program) return false
  let named = false
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") return false
    if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue
    const declaration = statement.declaration
    if (declaration && declaration.type !== "TSInterfaceDeclaration" && declaration.type !== "TSTypeAliasDeclaration") named = true
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ExportSpecifier" && specifier.exportKind === "type") continue
      const name = specifier.exported
      if ((name.type === "Identifier" ? name.name : name.value) === "default") return false
      named = true
    }
  }
  return named
}

export function setupDefinitionActivations(project: SetupProject, id: FeatureId, cache?: SetupStatusCache): string[] | undefined {
  const location = setupDefinitionLocation(project, id)
  if (!location) return
  const key = `${id}\0${location.root}\0${location.serverDirs.join("\0")}`
  if (cache?.activations.has(key)) return cache.activations.get(key)
  const found = findDefinitionActivations(featureDiscovery(id), location.root, location.serverDirs, hasNamedExportsOnly)
  cache?.activations.set(key, found)
  return found
}

function readEnabled(project: SetupProject, id: FeatureId, withoutDefinitions: ReadonlySet<FeatureId> | undefined, cache?: SetupStatusCache): Enabled {
  const config = project.config
  if (!config || (!config.ok && config.reason === "no-vitehub")) return { enabled: "off", reason: "default" }
  if (!config.ok) return { enabled: "unknown", reason: "config" }
  const hasKey = features[id].configKey !== false
  if (id === "device" && project.framework === "nuxt" && project.declared("@vite-hub/device", true)) {
    const device = config.site.keys.device
    if (device?.kind === "literal" && device.value === false) return { enabled: "off", reason: "config" }
    if (device?.kind === "expression" || (!device && config.site.spread)) return { enabled: "unknown", reason: "config" }
  }
  const value = hasKey ? config.site.keys[id] : undefined
  if (value?.kind === "expression") return { enabled: "unknown", reason: "config" }
  if (value) return { enabled: value.value === false || (id === "sandbox" && isRecord(value.value) && !value.value.tasks) ? "off" : "on", reason: "config" }
  if (hasKey && config.site.spread) return { enabled: "unknown", reason: "config" }
  if (features[id].enabledByDefault) return { enabled: "on", reason: "default" }
  if (withoutDefinitions?.has(id)) return { enabled: "off", reason: "default" }
  if (id === "cms") return { enabled: setupContentStore(project, cache) !== undefined ? "on" : "off", reason: "default" }
  const discovery = features[id].enabledByDiscovery
  if (!hasKey && !discovery && features[id].packages.length > 0) {
    return { enabled: project.declared(features[id].packages[0]!, true) ? "on" : "off", reason: "default" }
  }
  if (!discovery) return { enabled: "off", reason: "default" }
  const activations = setupDefinitionActivations(project, id, cache)
  return { enabled: activations ? activations.length ? "on" : "off" : "unknown", reason: "default" }
}

export function setupContentStore(project: SetupProject, cache?: SetupStatusCache): ReturnType<typeof cmsStoreSync> {
  const location = setupDefinitionLocation(project, "content")
  if (!location) return
  const projectRoot = project.framework === "nuxt" ? project.root : location.root
  const key = `${projectRoot}\0${location.serverDirs.join("\0")}`
  if (cache?.contentStore.has(key)) return cache.contentStore.get(key)
  let store: ReturnType<typeof cmsStoreSync>
  try {
    store = cmsStoreSync({ projectRoot, serverDirs: location.serverDirs }, (source, { lang }) => parse(source, {
      sourceType: "unambiguous",
      plugins: ["estree", ...(lang === "ts" || lang === "tsx" ? ["typescript" as const] : []), ...(lang === "jsx" || lang === "tsx" ? ["jsx" as const] : [])],
    }).program)
  }
  catch {
    store = undefined
  }
  cache?.contentStore.set(key, store)
  return store
}

export function setupContentRequirements(store: ReturnType<typeof setupContentStore>): FeatureId[] {
  if (store === "blob-database") return ["database", "workspace", "blob"]
  return store === "github" ? ["database", "workspace"] : []
}

export function setupImpliedFeatures(on: readonly FeatureId[], keep: readonly FeatureId[], store: ReturnType<typeof setupContentStore>): FeatureId[] {
  const content = on.includes("content") || on.includes("cms") ? setupContentRequirements(store).filter(id => !keep.includes(id)) : []
  return [...new Set([...content, ...impliedFeatures([...on, ...content], keep)])].filter(id => !on.includes(id))
}

const kvDefaultStoreOption = "kv.stores.default.driver"

function kvStores(value: unknown) {
  return isRecord(value) && isRecord(value.stores) ? value.stores : undefined
}

export function missingProviderOption(project: SetupProject, option: string, value?: unknown): string | undefined {
  const [id = "", ...path] = option.split(".")
  const configured = project.config?.ok ? project.config.site.keys[id] : undefined
  if (configured?.kind === "expression") return
  const options = value ?? configured?.value
  const stores = option === "kv.driver" ? kvStores(options) : undefined
  if (stores) {
    const store = stores.default
    const driver = isRecord(store) ? store.driver : undefined
    if (driver !== "upstash" && driver !== "redis" && driver !== "database") return kvDefaultStoreOption
    return
  }
  const found = path.reduce<unknown>((current, key) => isRecord(current) ? current[key] : undefined, options)
  if (found === undefined) return option
}

export function rateLimitUsesVercelKV(host: ViteHubHost | "unknown", value: JsonValue | undefined): boolean {
  const driver = isRecord(value) ? value.driver : undefined
  return host === "vercel" && (driver === undefined || driver === "auto" || driver === "kv")
}

function vercelKVPackages(value: JsonValue | undefined): string[] {
  const options = isRecord(value) && (value.driver !== undefined || value.stores !== undefined) ? value : { driver: "upstash" }
  return featurePackages("kv", options, "vercel")
}

export function setupFeaturePackages(id: FeatureId, valueOf: (id: FeatureId) => JsonValue | undefined, host: ViteHubHost | "unknown", enabled: readonly FeatureId[]): string[] {
  const value = valueOf(id)
  if (id === "kv" && host === "vercel" && value !== false) return vercelKVPackages(value)
  const packages = featurePackages(id, value, host, enabled)
  if (id !== "rateLimit" || !rateLimitUsesVercelKV(host, value)) return packages
  const kv = valueOf("kv")
  return kv === false ? packages : [...new Set([...packages, ...vercelKVPackages(kv)])]
}

function featureFix(project: SetupProject, id: FeatureId, support: SetupFeatureStatus["support"], host: SetupStatus["host"]["name"], missing: { dev: string[], prod: string[] }, providerChosen: boolean): string | undefined {
  const install = installCommand(project.packageManager, missing.prod.map(installSpecifier), missing.dev.map(installSpecifier))
  if (install) return install
  if (support.level === "unsupported") return `Set \`${id}: false\`, or build for another host than ${host}.`
  if (support.level === "explicit" && !providerChosen) {
    const option = missingProviderOption(project, support.option)
    if (option) return `Set \`${option}\` in vitehub() to choose a provider on ${host}.`
  }
}

/** What the project enables, on which host, and what each enabled feature still needs. Reads the config without running it. */
export function setupStatus(project: SetupProject, env: NodeJS.ProcessEnv, withoutDefinitions?: ReadonlySet<FeatureId>, cache: SetupStatusCache = createSetupStatusCache()): SetupStatus {
  const host = readSetupHost(project, env, undefined, cache)
  const enabled = new Map(featureIds.map(id => [id, readEnabled(project, id, withoutDefinitions, cache)]))
  const on = featureIds.filter(id => enabled.get(id)!.enabled === "on")
  const keep = featureIds.filter(id => enabled.get(id)!.enabled !== "on" && enabled.get(id)!.reason === "config")
  const maybeOn = featureIds.filter(id => enabled.get(id)!.enabled !== "off")
  const disabled = keep.filter(id => enabled.get(id)!.enabled === "off")
  const contentStore = maybeOn.includes("content") || maybeOn.includes("cms") ? setupContentStore(project, cache) : undefined
  const definite = setupImpliedFeatures(on, keep, contentStore)
  for (const id of setupImpliedFeatures(maybeOn, disabled, contentStore)) {
    const state = enabled.get(id)!
    if (state.enabled === "off" && state.reason === "default") {
      enabled.set(id, { enabled: definite.includes(id) ? "on" : "unknown", reason: "implied" })
    }
  }

  const config: SetupStatus["config"] = !project.config
    ? { manual: "no-vitehub" }
    : project.config.ok
      ? { file: project.configFile!, form: project.config.site.form, ...(project.vitehubConfig ? { vitehubConfig: project.vitehubConfig.file } : {}) }
      : { file: project.configFile!, manual: project.config.reason, ...(project.config.line === undefined ? {} : { line: project.config.line }) }

  const literalValue = (id: FeatureId): JsonValue | undefined => {
    const value = project.config?.ok ? project.config.site.keys[id] : undefined
    return value?.kind === "literal" ? value.value : undefined
  }
  const activeFeatures = featureIds.filter(feature => enabled.get(feature)?.enabled === "on")

  return {
    config,
    features: featureIds.map((id) => {
      const state = enabled.get(id)!
      const support: SetupFeatureStatus["support"] = host.name === "unknown"
        ? { level: "unknown", detail: "The config does not statically identify the deployment host." }
        : (id === "content" || id === "cms") && state.enabled === "on" && contentStore !== "blob-database"
          ? { level: "unknown", detail: "The editable Blob and Database starter is not selected." }
          : id === "workspace" && state.reason === "implied" && contentStore
            ? { level: "native", driver: contentStore, display: "CMS Workspace", detail: "The Content store selects its own Workspace store.", guarantee: "native" }
            : featureSupport(id, host.name)
      const definition = features[id]
      const literal = literalValue(id)
      const packages = setupFeaturePackages(id, literalValue, host.name, activeFeatures)
      const missing = state.enabled === "on"
        ? { dev: definition.devPackages.filter(name => !isInstalledCached(project, name, cache)), prod: packages.filter(name => !isInstalledCached(project, name, cache)) }
        : { dev: [], prod: [] }
      const providerChosen = id === "workflow" && host.name !== "netlify" && packages.includes("openworkflow")
      const fix = state.enabled === "on" ? featureFix(project, id, support, host.name, missing, providerChosen) : undefined
      const resolvedSupport: SetupFeatureStatus["support"] = support.level === "explicit" && support.option === "kv.driver" && kvStores(literal)
        ? { ...support, option: kvDefaultStoreOption }
        : support
      return { id, ...state, missingPackages: [...missing.prod, ...missing.dev], support: resolvedSupport, ...(fix ? { fix } : {}) }
    }),
    framework: project.framework,
    host,
    packageManager: project.packageManager,
    root: project.root,
    schemaVersion: 1,
  }
}
