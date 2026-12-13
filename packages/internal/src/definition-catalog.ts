import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"

import { basename, dirname, relative, resolve } from "pathe"

import { generatedDirSegments } from "./build/paths.ts"
import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { fileErrorCode, listSourceTreeFiles } from "./source-files.ts"

import type { FeatureDiscovery } from "./features.ts"

const sourceFilePattern = /\.(?:c|m)?[jt]sx?$/i
const declarationFilePattern = /\.d\.(?:c|m)?[jt]sx?$/i
const testFilePattern = /\.(?:test|spec)\.(?:c|m)?[jt]sx?$/i

export interface DiscoveredDefinition {
  handler: string
  name: string
  source?: string
}

interface BaseDefinitionCatalogSource<TDefinition extends DiscoveredDefinition> {
  createDefinition?: (context: { file: string, name: string }) => TDefinition
  source: string
}

export interface SuffixDefinitionCatalogSource<TDefinition extends DiscoveredDefinition> extends BaseDefinitionCatalogSource<TDefinition> {
  includeHidden?: boolean
  kind: "suffix"
  normalizeName: (rootDir: string, file: string) => string | undefined
  pattern: RegExp
  roots: string[]
}

export interface DirectoryDefinitionCatalogSource<TDefinition extends DiscoveredDefinition> extends BaseDefinitionCatalogSource<TDefinition> {
  includeHidden?: boolean
  kind: "directory"
  normalizeName?: (directory: string, file: string) => string | undefined
  scanDirs: string[]
  subdir: string
}

export type DefinitionCatalogSource<TDefinition extends DiscoveredDefinition> =
  | DirectoryDefinitionCatalogSource<TDefinition>
  | SuffixDefinitionCatalogSource<TDefinition>

export function resolveDefinitionScanRoots(rootDir: string, scanDirs: string[] | undefined = []): string[] {
  return [...new Set([rootDir, ...scanDirs].filter(Boolean))]
}

export function createDirectoryDefinitionSource<TDefinition extends DiscoveredDefinition>(
  source: string,
  scanDirs: string[],
  subdir: string,
  options: Pick<DirectoryDefinitionCatalogSource<TDefinition>, "createDefinition" | "includeHidden" | "normalizeName"> = {},
): DirectoryDefinitionCatalogSource<TDefinition> {
  return {
    ...options,
    kind: "directory",
    scanDirs,
    source,
    subdir,
  }
}

export function createSuffixDefinitionSource<TDefinition extends DiscoveredDefinition>(
  source: string,
  roots: string[],
  pattern: RegExp,
  normalizeName: SuffixDefinitionCatalogSource<TDefinition>["normalizeName"],
  options: Pick<SuffixDefinitionCatalogSource<TDefinition>, "createDefinition" | "includeHidden"> = {},
): SuffixDefinitionCatalogSource<TDefinition> {
  return {
    ...options,
    kind: "suffix",
    normalizeName,
    pattern,
    roots,
    source,
  }
}

export function isGitRepositoryDirectory(directory: string): boolean {
  return existsSync(resolve(directory, ".git"))
}

export function listMatchingFiles(root: string, predicate: (name: string) => boolean, options: { includeHidden?: boolean } = {}): string[] {
  return listSourceTreeFiles(root, predicate, options)
}

/** A module that a Definitions folder can hold: JavaScript or TypeScript, and not a declaration, test, or spec file. */
export function isDefinitionSourceFile(name: string): boolean {
  return sourceFilePattern.test(name) && !declarationFilePattern.test(name) && !testFilePattern.test(name)
}

export function listSourceFiles(root: string, options: { includeHidden?: boolean } = {}): string[] {
  return listMatchingFiles(root, isDefinitionSourceFile, options)
}

/**
 * Whether `path` is a file, or a folder that holds a Definition source file. A Definition file in a server directory,
 * such as `server/auth.ts` or a file in `server/queues/`, turns its feature on without a key. An empty folder, which
 * Git does not keep, turns nothing on.
 */
export function hasDefinitionFiles(path: string): boolean {
  if (!existsSync(path)) return false
  return statSync(path).isFile() || listSourceFiles(path).length > 0
}

const daemonSuffixPattern = /\.daemon\.(?:c|m)?[jt]s$/i

function daemonSources(options: { rootDir: string, serverDirs?: readonly string[] }): DefinitionCatalogSource<DiscoveredDefinition>[] {
  const serverDirs = [...new Set((options.serverDirs ?? ["server"]).map(dir => resolve(options.rootDir, dir)))]
  return [
    createSuffixDefinitionSource("vite-suffix", [options.rootDir], daemonSuffixPattern, (root, file) => normalizeSuffixDefinitionName(root, file, daemonSuffixPattern, { stripPrefix: "src/" })),
    createDirectoryDefinitionSource("server-daemons", serverDirs, "daemons"),
  ]
}

/** Finds Daemon definitions, even when the optional Daemon package is not installed. */
export function discoverDaemons(options: { rootDir: string, serverDirs?: readonly string[] }): DiscoveredDefinition[] {
  return discoverDefinitions("daemon", daemonSources(options))
}

/** The module names that Forms, Sync, and Webhooks accept directly in their server folder. */
export function isFlatDefinitionSourceFile(name: string): boolean {
  return /\.m?[jt]s$/.test(name) && isDefinitionSourceFile(name)
}

export function listFlatDefinitions(folder: string): Array<{ file: string, name: string }> {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) return []
  return readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isFile() && isFlatDefinitionSourceFile(entry.name))
    .map(({ name }) => ({ file: resolve(folder, name), name: name.slice(0, name.lastIndexOf(".")) }))
}

function hasFlatDefinitionFiles(folder: string): boolean {
  return listFlatDefinitions(folder).length > 0
}

/** Files or folders that enable a feature, even when its optional package is absent. */
export function findDefinitionActivations(discovery: FeatureDiscovery | undefined, rootDir: string, serverDirs: readonly string[]): string[] {
  if (!discovery) return []
  if (discovery.layout === "daemon") {
    return [...new Set(daemonSources({ rootDir, serverDirs }).flatMap(source => Array.from(scanDefinitions(source), definition => definition.handler)))].sort()
  }
  const has = discovery.layout === "database" ? hasServerDatabaseDefinitions : discovery.layout === "flat" ? hasFlatDefinitionFiles : hasDefinitionFiles
  return serverDirs.flatMap(directory => discovery.entries.map(name => resolve(rootDir, directory, name))).filter(has)
}

const databaseExtension = /\.(?:c|m)?[jt]s$/i
const databaseIndexFiles = ["index.ts", "index.mts", "index.cts", "index.js", "index.mjs", "index.cjs"]

export function serverDatabaseDefinitionName(directory: string, file: string): string | undefined {
  const path = relative(directory, file).replace(/\\/g, "/")
  if (!databaseExtension.test(path) || declarationFilePattern.test(path)) return
  const parts = path.split("/")
  const fileName = parts.at(-1)!
  for (let depth = 1; depth < parts.length; depth++) {
    const folder = resolve(directory, ...parts.slice(0, depth))
    if (!databaseIndexFiles.some(name => existsSync(resolve(folder, name)))) continue
    return depth === parts.length - 1 && /^index\.(?:c|m)?[jt]s$/i.test(fileName) ? parts.slice(0, depth).join("/") : undefined
  }
  if (parts.includes("migrations") || (parts.length > 1 && /^seed\.m?[jt]s$/i.test(fileName))) return
  return path.replace(databaseExtension, "")
}

export function hasServerDatabaseDefinitions(directory: string): boolean {
  return listSourceFiles(directory).some(file => serverDatabaseDefinitionName(directory, file) !== undefined)
}

export function normalizePathDefinitionName(rootDir: string, file: string): string {
  const relativePath = relative(rootDir, file)
  return relativePath.replace(sourceFilePattern, "").replace(/\/index$/i, "")
}

export function normalizeSuffixDefinitionName(
  rootDir: string,
  file: string,
  pattern: RegExp,
  options: { stripPrefix?: string } = {},
): string {
  const relativePath = relative(rootDir, file)
  const normalized = relativePath.replace(pattern, "")
  if (options.stripPrefix && normalized.startsWith(options.stripPrefix)) {
    return normalized.slice(options.stripPrefix.length)
  }
  return normalized
}

export function sanitizeDefinitionFilename(name: string): string {
  let result = ""
  for (const char of name) {
    if (/[a-z0-9-]/i.test(char)) {
      result += char
    }
    else if (char === "_") {
      result += "__"
    }
    else if (char === "/") {
      result += "_s"
    }
    else if (char === ":") {
      result += "_c"
    }
    else {
      result += `_x${char.charCodeAt(0).toString(16).padStart(4, "0")}`
    }
  }
  return result
}

export function sortDefinitions<TDefinition extends DiscoveredDefinition>(definitions: Map<string, TDefinition>): TDefinition[] {
  return [...definitions.values()].sort((left, right) => left.name.localeCompare(right.name))
}

export function registerDefinition<TDefinition extends DiscoveredDefinition>(
  definitions: Map<string, TDefinition>,
  definition: TDefinition,
  sourceLabel: string,
): void {
  const existing = definitions.get(definition.name)
  if (existing) {
    throw internalErrorDiagnostics.INTERNAL_C0001({ message: `Duplicate ${sourceLabel} name "${definition.name}":\n  - ${existing.handler}\n  - ${definition.handler}` })
  }

  definitions.set(definition.name, definition)
}

export function mergeDefinitions<TDefinition extends DiscoveredDefinition>(
  feature: string,
  ...sources: Array<TDefinition[] | undefined>
): TDefinition[] {
  const definitions = new Map<string, TDefinition>()

  for (const source of sources) {
    if (!source) {
      continue
    }

    for (const definition of source) {
      const existing = definitions.get(definition.name)
      if (existing && existing.handler !== definition.handler) {
        throw internalErrorDiagnostics.INTERNAL_C0002({ message: `Duplicate ${feature} name "${definition.name}" from multiple discovery sources:\n  - ${existing.handler} (${existing.source ?? "unknown"})\n  - ${definition.handler} (${definition.source ?? "unknown"})` })
      }

      if (!existing) {
        definitions.set(definition.name, definition)
      }
    }
  }

  return sortDefinitions(definitions)
}

function createDefinition<TDefinition extends DiscoveredDefinition>(
  source: BaseDefinitionCatalogSource<TDefinition>,
  file: string,
  name: string,
): TDefinition {
  if (source.createDefinition) {
    return source.createDefinition({ file, name })
  }

  // SAFETY: Catalog sources may refine DiscoveredDefinition without supplying a custom factory.
  return {
    handler: file,
    name,
    source: source.source,
  } as TDefinition
}

function* scanSuffixDefinitions<TDefinition extends DiscoveredDefinition>(
  source: SuffixDefinitionCatalogSource<TDefinition>,
) {
  for (const root of source.roots) {
    for (const file of listMatchingFiles(root, name => {
      source.pattern.lastIndex = 0
      return source.pattern.test(name)
    }, { includeHidden: source.includeHidden })) {
      const name = source.normalizeName(root, file)
      if (!name) {
        continue
      }

      yield createDefinition(source, file, name)
    }
  }
}

function* scanDirectoryDefinitions<TDefinition extends DiscoveredDefinition>(
  source: DirectoryDefinitionCatalogSource<TDefinition>,
) {
  for (const scanDir of source.scanDirs) {
    const directory = resolve(scanDir, source.subdir)
    for (const file of listSourceFiles(directory, { includeHidden: source.includeHidden })) {
      const name = source.normalizeName
        ? source.normalizeName(directory, file)
        : normalizePathDefinitionName(directory, file)
      if (!name) {
        continue
      }

      yield createDefinition(source, file, name)
    }
  }
}

function scanDefinitions<TDefinition extends DiscoveredDefinition>(source: DefinitionCatalogSource<TDefinition>) {
  return source.kind === "suffix" ? scanSuffixDefinitions(source) : scanDirectoryDefinitions(source)
}

export function discoverDefinitions<TDefinition extends DiscoveredDefinition>(
  feature: string,
  sources: DefinitionCatalogSource<TDefinition>[],
): TDefinition[] {
  return mergeDefinitions(
    feature,
    ...sources.map((source) => {
      const definitions = new Map<string, TDefinition>()
      for (const definition of scanDefinitions(source)) registerDefinition(definitions, definition, feature)
      return sortDefinitions(definitions)
    }),
  )
}

const channelIndexPattern = /^index\.(?:c|m)?[jt]sx?$/i

/**
 * Lists the Channel modules below each `<server dir>/channels`. A file is one Channel named after its path, without
 * the extension or a `.channel` suffix. A folder with an `index` module is one Channel named after the folder; its
 * other files are helpers. Outbound and inbound Channel discovery both read this list, so one folder can be both.
 */
export function discoverServerChannelModules(scanDirs: string[]): DiscoveredDefinition[] {
  const definitions = discoverDefinitions("channel", [
    createDirectoryDefinitionSource("server-channels", scanDirs, "channels", {
      normalizeName: (directory, file) => normalizePathDefinitionName(directory, file).replace(/\.channel$/i, ""),
    }),
  ])
  const roots = new Set(scanDirs.map(directory => resolve(directory, "channels")))
  const folders = definitions
    .map(definition => resolve(definition.handler))
    .filter(handler => channelIndexPattern.test(basename(handler)) && !roots.has(dirname(handler)))
    .map(handler => dirname(handler))
  return definitions.filter((definition) => {
    const handler = resolve(definition.handler)
    return !folders.some((folder) => {
      if (handler === resolve(folder, basename(handler)) && channelIndexPattern.test(basename(handler))) return false
      const path = relative(folder, handler)
      return !!path && !path.startsWith("..")
    })
  })
}

function createImportExpression(registryFile: string, file: string): string {
  const importPath = relative(resolve(registryFile, ".."), file)
  return `import(${JSON.stringify(importPath.startsWith(".") ? importPath : `./${importPath}`)})`
}

export function createRuntimeRegistryContents(registryFile: string, definitions: Array<Pick<DiscoveredDefinition, "handler" | "name">>): string {
  return [
    "",
    "const registry = {",
    ...definitions.map(definition => `  [${JSON.stringify(definition.name)}]: async () => ${createImportExpression(registryFile, definition.handler)},`),
    "}",
    "",
    "export default registry",
    "",
  ].join("\n")
}

export async function writeRuntimeRegistryFile<TDefinition extends Pick<DiscoveredDefinition, "handler" | "name">>(
  registryFile: string,
  definitions: TDefinition[],
): Promise<void> {
  await writeFileIfChanged(registryFile, createRuntimeRegistryContents(registryFile, definitions))
}

export function createGeneratedDefinitionPath(
  rootDir: string,
  options: {
    buildDir?: string
    fileName: string
    productName?: string
    segments?: readonly string[]
  },
): string {
  const segments = options.segments ?? generatedDirSegments(options.productName!)
  const pathSegments = options.buildDir
    ? [rootDir, options.buildDir, ...segments, options.fileName]
    : [rootDir, ...segments, options.fileName]
  return resolve(...pathSegments)
}

export interface RuntimeRegistryFiles<TDefinition extends Pick<DiscoveredDefinition, "handler" | "name">> {
  definitions: TDefinition[]
  pluginFile: string
  registryFile: string
}

export async function writeRuntimeRegistryFiles<TDefinition extends Pick<DiscoveredDefinition, "handler" | "name">>(
  options: {
    createPluginContents: (pluginFile: string, registryFile: string) => string
    definitions: TDefinition[]
    pluginFile: string
    registryFile: string
  },
): Promise<RuntimeRegistryFiles<TDefinition>> {
  await Promise.all([
    writeRuntimeRegistryFile(options.registryFile, options.definitions),
    writeFileIfChanged(options.pluginFile, options.createPluginContents(options.pluginFile, options.registryFile)),
  ])

  return {
    definitions: options.definitions,
    pluginFile: options.pluginFile,
    registryFile: options.registryFile,
  }
}

/**
 * The specifier of `file` for an `import()` type in the generated declaration `typesFile`. It is relative to that
 * file, like the types of `.nuxt`, so the types stay valid when the project is checked out at another path.
 */
export function typeModuleSpecifier(typesFile: string, file: string): string {
  const path = relative(dirname(typesFile), file).replaceAll("\\", "/")
  return path.startsWith("../") ? path : `./${path}`
}

/** Returns true after a write. Rewriting identical output would trigger a dev server rebuild. */
export function writeFileIfChangedSync(file: string, contents: string): boolean {
  try {
    if (readFileSync(file, "utf8") === contents) return false
  }
  catch (error) {
    if (fileErrorCode(error) !== "ENOENT") throw error
    mkdirSync(dirname(file), { recursive: true })
  }
  writeFileSync(file, contents, "utf8")
  return true
}

/** `writeFileIfChangedSync` for async callers. */
export async function writeFileIfChanged(file: string, contents: string): Promise<boolean> {
  try {
    if (await readFile(file, "utf8") === contents) return false
  }
  catch (error) {
    if (fileErrorCode(error) !== "ENOENT") throw error
    await mkdir(dirname(file), { recursive: true })
  }
  await writeFile(file, contents, "utf8")
  return true
}
