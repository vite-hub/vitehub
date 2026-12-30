import { existsSync, realpathSync } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import { createRequire } from "node:module"
import { homedir } from "node:os"
import { delimiter, sep } from "node:path"
import process from "node:process"

import { findViteHubConfigFile } from "@vite-hub/internal/build/vite"
import { editViteHubConfig, locateViteHubConfig, staticViteHubConfigRoot } from "@vite-hub/internal/config-edit"
import { isRecord } from "@vite-hub/internal/object"
import { dirname, join, relative, resolve } from "pathe"
import { parse as parseRc } from "rc9"
import { minVersion, Range, subset, validRange } from "semver"
import { parseDocument } from "yaml"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"

import type { ConfigEdit, ConfigLayer, ConfigValue, JsonValue, LocateResult, ManualReason } from "@vite-hub/internal/config-edit"

export type SetupFramework = "vite" | "nuxt" | "none"
export type SetupPackageManager = "pnpm" | "npm" | "yarn" | "bun"

export interface SetupConfigLayer {
  file: string
  source: string
  config: LocateResult
}

/** A change to a config file. */
export interface SetupConfigPatch {
  path: string
  before: string
  after: string
}

export interface SetupProject {
  root: string
  framework: SetupFramework
  packageManager: SetupPackageManager
  /** Where `packageManager` comes from. `default` means npm, because nothing named one. */
  packageManagerSource: "manifest" | "lockfile" | "user-agent" | "default"
  /** The config file name in `root`, such as `vite.config.ts`. */
  configFile?: string
  /**
   * Where `vitehub()` options are in `configFile`, with the keys of `vitehubConfig` as the lowest layer.
   * `undefined` when there is no config file.
   */
  config: LocateResult | undefined
  /** The text of `configFile` that `config` was read from. */
  configSource?: string
  /** Root containing the optional standalone config, detected without running it. */
  viteHubConfigRoot?: string
  /** `vitehub.config.*` in `viteHubConfigRoot`, parsed and never run. `file` is relative to `root`. */
  vitehubConfig?: SetupConfigLayer
  /** True when the target manifest declares `name` for production, or for development when `dev` is true. */
  declared: (name: string, dev: boolean) => boolean
  /** The `nuxt` range from the manifest or its pnpm catalog. */
  nuxt?: string
  /** Static discovery directories; undefined when the root or Nuxt layers need evaluation. */
  serverDirs?: readonly string[]
  /** True when `name` is resolvable from the project or present in an ancestor's node_modules. */
  installed: (name: string) => boolean
}

/** The root for suffix Definitions, which can be outside Nuxt's server directory. */
export function setupDefinitionRoot(project: SetupProject): string {
  const site = project.config?.ok ? project.config.site : undefined
  if (typeof site?.viteRoot === "string") return resolve(project.root, site.viteRoot)
  const rootDir = site?.nuxt?.keys.rootDir
  return rootDir?.kind === "literal" && typeof rootDir.value === "string" ? resolve(project.root, rootDir.value) : project.root
}

/**
 * The Nuxt releases that a `nuxt` range allows, as a semver range. A Nuxt 5 nightly counts as its release, so
 * `npm:nuxt-nightly@5.0.0-2611071848-2d8337c` is `5.0.0`. The `5x` channel tag of `nuxt-nightly` is `5.x`.
 * `undefined` for another tag or a range without a version.
 */
export function nuxtReleases(nuxt: unknown): string | undefined {
  if (typeof nuxt !== "string") return undefined
  const range = validRange(nuxt.replace(/^npm:nuxt-nightly@(\d+)x$/u, "$1.x").replace(/^npm:nuxt(?:-nightly)?@/u, ""))
  if (!range || !minVersion(range)) return undefined
  return new Range(range).set.map(comparators => comparators.map(({ operator, semver, value }) =>
    typeof semver !== "symbol" && semver.major === 5 && semver.prerelease.length > 0
      ? `${operator}5.${semver.minor}.${semver.patch}`
      : value).join(" ")).join(" || ")
}

/** True when a `nuxt` range allows only Nuxt 5, so `vitehub init --nuxt-nightly` creates the same app. */
export function declaresNuxt5(nuxt: unknown): boolean {
  const releases = nuxtReleases(nuxt)
  return !!releases && subset(releases, ">=5.0.0 <6.0.0")
}

const nuxtConfigFiles = ["nuxt.config.ts", "nuxt.config.mts", "nuxt.config.js", "nuxt.config.mjs", "nuxt.config.cts", "nuxt.config.cjs"]
const viteConfigFiles = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cts", "vite.config.cjs"]

/** The lockfiles and workspace files that name a package manager, in the order that detection reads them. */
export const setupLockfiles: ReadonlyArray<readonly [string, SetupPackageManager]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["pnpm-workspace.yaml", "pnpm"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
]

interface PackageManifest {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  packageManager?: string
}

function parentFolders(root: string): string[] {
  const folders = [root]
  for (let folder = dirname(root); folder !== folders.at(-1); folder = dirname(folder)) folders.push(folder)
  return folders
}

export function pnpmWorkspaceFile(root: string): string | undefined {
  return parentFolders(root).map(folder => join(folder, "pnpm-workspace.yaml")).find(existsSync)
}

export type PnpmCatalogResolver = (name: string, specifier: string) => string | undefined

/** Parses `pnpm-workspace.yaml` once so catalog lookups do not re-read or re-parse the file per dependency. */
export function createPnpmCatalogResolver(yamlText: string): PnpmCatalogResolver {
  const workspace = parseDocument(yamlText)
  if (workspace.errors.length) return () => undefined
  return (name, specifier) => {
    const catalog = specifier.slice("catalog:".length)
    const entry: unknown = workspace.getIn(catalog && catalog !== "default" ? ["catalogs", catalog, name] : ["catalog", name])
    return typeof entry === "string" ? entry : undefined
  }
}

export async function resolveDependencySpecifier(root: string, name: string, specifier: unknown, catalogResolver?: PnpmCatalogResolver): Promise<string | undefined> {
  if (typeof specifier !== "string") return undefined
  if (!specifier.startsWith("catalog:")) return specifier
  if (catalogResolver) return catalogResolver(name, specifier)
  const file = pnpmWorkspaceFile(root)
  if (!file) return undefined
  return createPnpmCatalogResolver(await readFile(file, "utf8"))(name, specifier)
}

async function readManifest(root: string): Promise<PackageManifest | undefined> {
  const file = join(root, "package.json")
  if (!existsSync(file)) return
  const value: unknown = JSON.parse(await readFile(file, "utf8"))
  return value && typeof value === "object" ? value : {}
}

function packageManagerName(value: string | undefined): SetupPackageManager | undefined {
  const name = value?.trim().split(/[@/ ]/u)[0]
  return name === "pnpm" || name === "npm" || name === "yarn" || name === "bun" ? name : undefined
}

/** `packageManager` in package.json, then a lockfile in `root` or a parent folder, then the user agent, then npm. */
export function detectPackageManager(root: string, manifest: PackageManifest | undefined, env: NodeJS.ProcessEnv): Pick<SetupProject, "packageManager" | "packageManagerSource"> {
  const declared = packageManagerName(manifest?.packageManager)
  if (declared) return { packageManager: declared, packageManagerSource: "manifest" }
  for (const folder of parentFolders(root)) {
    const found = setupLockfiles.find(([file]) => existsSync(join(folder, file)))
    if (found) return { packageManager: found[1], packageManagerSource: "lockfile" }
  }
  const agent = packageManagerName(env.npm_config_user_agent)
  return agent ? { packageManager: agent, packageManagerSource: "user-agent" } : { packageManager: "npm", packageManagerSource: "default" }
}

const nuxtLayerKeys = ["extends", "_extends", "theme", "_layers"]

function nuxtDirectoryOverride(value: unknown): boolean {
  return value !== null && typeof value === "object"
    && ["rootDir", "serverDir", ...nuxtLayerKeys].some(key => Object.hasOwn(value, key))
}

async function nuxtRcAllowsStaticDiscovery(folder: string): Promise<boolean> {
  const file = join(folder, ".nuxtrc")
  try {
    if (!(await stat(file)).isFile()) return false
    return !nuxtDirectoryOverride(parseRc(await readFile(file, "utf8")))
  }
  catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT"
  }
}

export async function setupServerDirs(root: string, framework: SetupFramework, config: LocateResult | undefined, env: NodeJS.ProcessEnv): Promise<string[] | undefined> {
  if (framework !== "nuxt") {
    const viteRoot = config?.ok ? config.site.viteRoot : undefined
    return viteRoot === false ? undefined : [resolve(root, viteRoot ?? ".", "server")]
  }
  const nuxt = config?.ok ? config.site.nuxt : undefined
  if (!nuxt || nuxt.spread) return
  for (const key of nuxtLayerKeys) {
    const layer = nuxt.keys[key]
    if (layer && !(layer.kind === "literal" && Array.isArray(layer.value) && layer.value.length === 0)) return
  }
  for (const [key, override] of Object.entries(nuxt.keys)) {
    if (!key.startsWith("$") || key === "$meta") continue
    if (override.kind === "expression") return
    if (key === "$env") {
      if (override.value !== null && typeof override.value === "object" && Object.values(override.value).some(nuxtDirectoryOverride)) return
    }
    else if (nuxtDirectoryOverride(override.value)) return
  }
  if (existsSync(join(root, "layers"))) return
  const rootDir = nuxt.keys.rootDir
  const serverDir = nuxt.keys.serverDir
  if (rootDir && (rootDir.kind !== "literal" || typeof rootDir.value !== "string")) return
  if (serverDir && (serverDir.kind !== "literal" || typeof serverDir.value !== "string")) return
  const appRoot = rootDir?.kind === "literal" && typeof rootDir.value === "string" ? resolve(root, rootDir.value) : root
  if (existsSync(join(appRoot, "layers"))) return
  const home = homedir()
  for (const folder of new Set([...parentFolders(root), home, env.XDG_CONFIG_HOME || join(home, ".config")])) {
    if (!await nuxtRcAllowsStaticDiscovery(folder)) return
  }
  return [resolve(appRoot, serverDir?.kind === "literal" && typeof serverDir.value === "string" ? serverDir.value || "server" : "server")]
}

function globalPackageDirs(name: string): string[] {
  return (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean).flatMap((dir) => {
    try {
      return [realpathSync(join(dir, name))]
    }
    catch {
      return []
    }
  })
}

type JsonObject = { readonly [key: string]: JsonValue }
const isJsonObject = (value: JsonValue | undefined): value is JsonObject => isRecord(value)

function layerValue(lower: ConfigValue, higher: ConfigValue): ConfigValue {
  if (higher.kind === "expression") return higher
  if (higher.value === true && lower.kind === "literal" && isJsonObject(lower.value)) return lower
  if (!isJsonObject(higher.value)) return higher
  if (lower.kind === "expression") return lower
  return isJsonObject(lower.value) ? { kind: "literal", value: mergeLeaves(lower.value, higher.value) } : higher
}

function mergeLeaves(lower: JsonObject, higher: JsonObject): JsonObject {
  const merged = new Map(Object.entries(lower))
  for (const [key, value] of Object.entries(higher)) {
    const current = merged.get(key)
    merged.set(key, isJsonObject(value) && isJsonObject(current) ? mergeLeaves(current, value) : value)
  }
  return Object.fromEntries(merged)
}

/**
 * Puts the keys of `vitehub.config.*` under the keys of the framework config, as the build does. Objects merge key by
 * key, and `true` keeps the object of the file. A file that cannot be read statically makes every other key unknown.
 */
export function layerSetupConfig(config: LocateResult | undefined, file?: LocateResult): LocateResult | undefined {
  if (!config?.ok) return config
  const layers: readonly ConfigLayer[] = [...(file?.ok ? file.site.layers : []), ...config.site.layers]
  let spread = Boolean(file && !file.ok)
  let keys = new Map<string, ConfigValue>()
  for (const layer of layers) {
    const next = layer.spread ? new Map<string, ConfigValue>() : new Map(keys)
    for (const key of layer.passthrough ?? []) {
      const lower = keys.get(key)
      if (lower) next.set(key, lower)
    }
    for (const [key, value] of Object.entries(layer.keys)) {
      const lower = keys.get(key)
      next.set(key, lower ? layerValue(lower, value) : value)
    }
    keys = next
    spread ||= layer.spread
  }
  const consoleUrl = config.site.consoleUrl ?? (file?.ok ? file.site.consoleUrl : undefined)
  return { ok: true, site: { ...config.site, keys: Object.fromEntries(keys), spread, ...(consoleUrl ? { consoleUrl } : {}) } }
}

/**
 * Applies `edits` to the config files. A key that only `vitehub.config.*` sets changes there, a new key goes to the
 * framework config, and a deleted key leaves every file that sets it. `config` is the layered result.
 */
export function editSetupConfig(project: SetupProject, edits: readonly ConfigEdit[]): { ok: true, patches: SetupConfigPatch[], config: LocateResult | undefined } | { ok: false, file: string, reason: ManualReason } {
  const file = project.configFile ?? (project.framework === "nuxt" ? "nuxt.config.ts" : "vite.config.ts")
  const own = project.configFile && project.configSource !== undefined ? locateViteHubConfig(project.configFile, project.configSource) : undefined
  const layer = project.vitehubConfig
  if (edits.length && layer && !layer.config.ok) return { file: layer.file, ok: false, reason: layer.config.reason }
  if (edits.length && layer && !own?.ok) return { file, ok: false, reason: own?.reason ?? "no-vitehub" }
  const sets = (config: LocateResult | undefined, key: string) => Boolean(config?.ok && Object.hasOwn(config.site.keys, key))
  const inFile = (key: string) => sets(layer?.config, key)
  const useMain = (key: string) => !inFile(key) || Boolean(own?.ok && own.site.layers.some(layer => Object.hasOwn(layer.keys, key) || (layer.spread && !layer.passthrough?.has(key))))
  const toMain = edits.filter(edit => useMain(edit.key) || (edit.op === "delete" && sets(own, edit.key)))
  const toFile = edits.filter(edit => layer && (edit.op === "delete" ? inFile(edit.key) || (layer.config.ok && layer.config.site.spread) : !useMain(edit.key)))
  const patches: SetupConfigPatch[] = []
  let main = own
  let lower = layer?.config
  if (toMain.length) {
    if (!own?.ok || !project.configFile || project.configSource === undefined) return { file, ok: false, reason: own && !own.ok ? own.reason : "no-vitehub" }
    const result = editViteHubConfig(project.configFile, project.configSource, toMain)
    if (!result.ok) return { file, ok: false, reason: result.reason }
    patches.push({ after: result.code, before: project.configSource, path: project.configFile })
    main = locateViteHubConfig(project.configFile, result.code)
  }
  if (layer && toFile.length) {
    const result = editViteHubConfig(layer.file, layer.source, toFile)
    if (!result.ok) return { file: layer.file, ok: false, reason: result.reason }
    patches.push({ after: result.code, before: layer.source, path: layer.file })
    lower = locateViteHubConfig(layer.file, result.code)
  }
  return { config: layerSetupConfig(main, lower), ok: true, patches: patches.filter(patch => patch.after !== patch.before) }
}

/**
 * Reads the project in `root` without loading its config: the config file is parsed, never run.
 * Throws `SETUP_NOT_A_PROJECT` when `root` has no package.json and no Vite or Nuxt config.
 */
export async function readSetupProject(root: string, env: NodeJS.ProcessEnv): Promise<SetupProject> {
  root = resolve(root)
  const manifest = await readManifest(root)
  const dependencies = { ...manifest?.devDependencies, ...manifest?.dependencies }
  const nuxtConfig = nuxtConfigFiles.find(file => existsSync(join(root, file)))
  const viteConfig = viteConfigFiles.find(file => existsSync(join(root, file)))
  if (!manifest && !nuxtConfig && !viteConfig) throw cliErrorDiagnostics.SETUP_NOT_A_PROJECT({ root })

  const framework: SetupFramework = nuxtConfig || dependencies.nuxt ? "nuxt" : viteConfig || dependencies.vite ? "vite" : "none"
  const configFile = framework === "nuxt" ? nuxtConfig : viteConfig
  const configSource = configFile ? await readFile(join(root, configFile), "utf8") : undefined
  let config = configFile && configSource !== undefined ? locateViteHubConfig(configFile, configSource) : undefined
  if (framework === "nuxt" && (!config || (!config.ok && config.reason === "no-vitehub")) && existsSync(join(root, "layers"))) config = { ok: false, reason: "dynamic-options" }
  const configuredRoot = configFile && configSource !== undefined ? staticViteHubConfigRoot(configFile, configSource) : "."
  const viteHubConfigRoot = configuredRoot === false ? undefined : resolve(root, configuredRoot)
  const vitehubConfigPath = viteHubConfigRoot && findViteHubConfigFile(viteHubConfigRoot)
  const vitehubConfigSource = vitehubConfigPath ? await readFile(vitehubConfigPath, "utf8") : undefined
  const vitehubConfigFile = vitehubConfigPath ? relative(root, vitehubConfigPath) : undefined
  const vitehubConfig = vitehubConfigFile && vitehubConfigSource !== undefined
    ? { config: locateViteHubConfig(vitehubConfigFile, vitehubConfigSource), file: vitehubConfigFile, source: vitehubConfigSource }
    : undefined
  const folders = parentFolders(root)
  const require = createRequire(join(root, "package.json"))
  const nuxt = await resolveDependencySpecifier(root, "nuxt", dependencies.nuxt)
  return {
    config: layerSetupConfig(config, vitehubConfig?.config),
    ...(viteHubConfigRoot && vitehubConfigPath ? { viteHubConfigRoot } : {}),
    ...(configFile ? { configFile, configSource } : {}),
    ...(vitehubConfig ? { vitehubConfig } : {}),
    framework,
    declared: (name, dev) => Object.hasOwn(manifest?.dependencies ?? {}, name) || (dev && Object.hasOwn(manifest?.devDependencies ?? {}, name)),
    installed: (name) => {
      if (folders.some(folder => existsSync(join(folder, "node_modules", name, "package.json")))) return true
      const globalCopies = globalPackageDirs(name)
      for (const specifier of [`${name}/package.json`, name]) {
        try {
          const file = realpathSync(require.resolve(specifier))
          if (!globalCopies.some(dir => file.startsWith(`${dir}${sep}`))) return true
        }
        catch {
          // Package is absent from this project; continue checking other specifiers.
        }
      }
      return false
    },
    ...detectPackageManager(root, manifest, env),
    ...(nuxt === undefined ? {} : { nuxt }),
    root,
    serverDirs: await setupServerDirs(root, framework, config, env),
  }
}
