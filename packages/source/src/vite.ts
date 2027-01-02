import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import {
  resolveViteHubProjectRoot,
  viteHubGeneratedCodeRoot,
  viteHubGeneratedOwner,
  VITEHUB_APP_BASE_URL,
  VITEHUB_NITRO_CONFIG_CONTEXT,
  VITEHUB_PROJECT_ROOT,
  VITEHUB_SERVER_DIRS,
} from "@vite-hub/internal/build/vite"
import { exportNames } from "@vite-hub/internal/build/scan-module"
import type { ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { ContributionContext } from "@vite-hub/internal/contributions"
import { reportViteHubHint, startViteHubHints, VITEHUB_NUXT_HINTS, type ViteHubHintsConfig } from "@vite-hub/internal/hints"
import { createNitroServerKit, ownAccessRouteMeta } from "@vite-hub/internal/nitro-kit"
import { ownModule } from "@vite-hub/internal/build/paths"
import { typeModuleSpecifier, writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { isRecord } from "@vite-hub/internal/object"
import { fileErrorCode } from "@vite-hub/internal/source-files"

import type { Plugin, ResolvedConfig, UserConfig } from "vite"
import { installContentTypesWriter } from "./internal/content-types-writer.ts"
import { renderContentTypesPlugin } from "./internal/content-types-plugin.injected.ts"
import { inspectCollectionDefinitions } from "./inspect.ts"
import { BUNDLED_GLOB_ID_PATTERN, createDevGlobReload, findGlobCalls, loadBundledGlob, rewriteGlobCalls } from "./internal/bundle-glob.ts"
import { collectCollectionFiles, discoverCollections, inspectCollectionSource } from "./internal/collection-discovery.ts"
import type { DiscoveredCollection } from "./internal/collection-discovery.ts"
import { discoverSources } from "./internal/source-discovery.ts"
import type { DiscoveredSource } from "./internal/source-discovery.ts"
import { collectionRoutePath } from "./internal/collection-route.ts"
import { sourceErrorDiagnostics } from "./error-diagnostics.ts"

export { inspectCollectionDefinitions, type CollectionInspectionOptions } from "./inspect.ts"

const collectionTypesEntry = "types/source/collections.d.ts"
const sourceTypesEntry = "types/source/sources.d.ts"
const sourceRegistryEntry = "source/registry.mjs"
const collectionRoutesDirectory = "source/routes"
const contentRouteEntry = "content/route.mjs"
const contentPreviewEntry = "content/preview.mjs"
const contentSitemapEntry = "content/sitemap.mjs"
const contentRobotsEntry = "content/robots.mjs"
const contentMarkdownEntry = "content/markdown.mjs"
const contentRssEntry = "content/rss.mjs"
const contentMcpEntry = "content/mcp.mjs"
const contentLlmsEntry = "content/llms.mjs"
const contentSqliteEntry = "content/sqlite.mjs"
const contentGitHubWebhookEntry = "content/github-webhook.mjs"
const contentPrewarmQueueEntry = "content/prewarm-queue.mjs"
const contentPrewarmQueue = "vitehub-content-prewarm"
const contentPreviewRoutesEntry = "content/preview-routes.mjs"
const contentTypesPluginEntry = "content/types.mjs"
const contentTypesEntry = "types/content.d.ts"
const contentSnapshotEntries = [contentRouteEntry, contentPreviewEntry, contentSitemapEntry, contentRobotsEntry, contentMarkdownEntry, contentRssEntry, contentLlmsEntry, contentSqliteEntry, contentTypesPluginEntry, contentTypesEntry] as const
const snapshotFixedEntries = [collectionTypesEntry, sourceTypesEntry, sourceRegistryEntry, ...contentSnapshotEntries] as const
const contentArtifactEntries = [...contentSnapshotEntries, contentMcpEntry, contentGitHubWebhookEntry, contentPrewarmQueueEntry, contentPreviewRoutesEntry] as const
const contentOwnedRoutes = new Set(["/api/content/**", "/_vitehub/content/github", "/sitemap.xml", "/robots.txt", "/rss.xml", "/mcp"])
const authServerModuleId = "#vitehub/auth/server"
const initialHostRefreshRetryDelay = 25
const maximumHostRefreshRetryDelay = 1_000
const hostRestartOwnerSettlementTimeout = 30_000

/** A file ViteHub generates for Nitro: a route handler, or a Nitro plugin such as the Content preview scope. */
export type GeneratedSourceHandler = GeneratedSourceRoute | GeneratedSourcePlugin

export interface GeneratedSourceRoute {
  handler: string
  method?: "get" | "post"
  /** Runs for every request and passes through when it does not answer, as Content's `<url>.md` copies do. */
  middleware?: true
  /**
   * `false` loads the handler when the server starts. Middleware that reads the response of later handlers needs it,
   * because a lazy handler does not receive `next`. Such a handler must load heavy modules itself, on demand.
   */
  lazy?: false
  /** The Nitro route meta, such as `ownAccessRouteMeta` for a route that checks its own access. */
  meta?: object
  plugin?: never
  route: string
}

/** A generated Nitro plugin. It registers no route, so it never conflicts with one. */
export interface GeneratedSourcePlugin {
  handler: string
  method?: never
  plugin: true
  /** Install request interception before an async plugin can let the server accept requests. */
  position?: "start" | "end"
  route?: never
}

type SourceOutputOptions = SourceGenerationOptions & { generatedRoot: string, vitest: boolean }

export interface SourceGenerationOptions {
  /** Pass Auth's `withAuthorization` to generated Collection routes. Requires the Auth Vite plugin. */
  auth?: boolean
  /** The routes that the app serves for the whole site, with the Content pages, so Content does not add them. */
  appSeo?: { sitemap?: boolean, robots?: boolean }
  contentImportBase?: string
  importBase?: string
  projectRoot: string
  serverDirs?: string[]
  /**
   * The app has ViteHub Queue: the GitHub push webhook of Content sends the pages that a push changed to the
   * `vitehub-content-prewarm` Queue. Without it, the webhook prewarms them itself.
   */
  queue?: boolean
  /** The import of `defineQueue` and `useQueue`, such as `vite-hub/queue`. */
  queueImport?: string
}

export interface SourceVitePluginOptions {
  /** Pass Auth's `withAuthorization` to generated Collection routes when the Auth Vite plugin has a Definition. */
  auth?: boolean | ((input: { projectRoot: string, serverDirs?: string[] }) => boolean)
  /** The routes that the app serves for the whole site, with the Content pages, so Content does not add them. */
  appSeo?: { sitemap?: boolean, robots?: boolean }
  contentImportBase?: string
  importBase?: string
  /** The app has ViteHub Queue, so Content prewarms the pages of a GitHub push through it. */
  queue?: boolean
  /** The import of `defineQueue` and `useQueue`. Defaults to `@vite-hub/queue`. */
  queueImport?: string
}

/** The discovered `server/content.ts` file. Its default export is the Content runtime. */
export interface ContentDefinitionFile {
  handler: string
}

export type GeneratedSourceHandlersListener = (handlers: GeneratedSourceHandler[]) => Promise<void> | void

export interface GeneratedSourceHandlersListenerOptions {
  handlesHostRestart?: boolean
  projectRoot?: string
}

interface NitroGeneratedConfig {
  handlers?: Array<{ handler: string, method?: string, middleware?: boolean, route?: string }>
  modules?: unknown[]
  plugins?: unknown[]
}

interface SourceNitroHost extends NitroRouteGuard {
  options: NitroGeneratedConfig & NonNullable<NitroRouteGuard["options"]>
  routing: { sync(): void }
}

interface NitroRouteGuard {
  options?: { dev?: boolean, runtimeConfig?: Record<string, unknown> }
  hooks: { hook(name: "build:before" | "close", callback: () => void | Promise<void>): void }
  scannedHandlers: Array<{ method?: string, middleware?: boolean, route?: string }>
}

interface SourcePluginConfig {
  base?: string
  define?: Record<string, string>
  nitro?: unknown
  root?: string
  [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean
  [VITEHUB_PROJECT_ROOT]?: string
  [VITEHUB_SERVER_DIRS]?: string[]
}

interface GeneratedSourceArtifactsSnapshot {
  files: Map<string, string>
}

function isEnoent(error: unknown): boolean {
  return fileErrorCode(error) === "ENOENT"
}

function copyNitroConfig(value: unknown): NitroGeneratedConfig {
  const nitro: NitroGeneratedConfig = {}
  if (Object(value) === value && !Array.isArray(value)) Object.assign(nitro, value)
  return nitro
}

function findContentTypesPlugin(handlers: GeneratedSourceHandler[]): GeneratedSourcePlugin | undefined {
  return handlers.find((handler): handler is GeneratedSourcePlugin =>
    Boolean(handler.plugin) && handler.handler.replaceAll("\\", "/").endsWith(`/.vitehub/${contentTypesPluginEntry}`))
}

function enqueueByRoot<T>(queues: Map<string, Promise<unknown>>, root: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(root) ?? Promise.resolve()
  const next = previous.then(task, task)
  queues.set(root, next)
  void next.finally(() => {
    if (queues.get(root) === next) queues.delete(root)
  }).catch(() => {})
  return next
}

async function snapshotDirectoryFiles(directory: string, files: Map<string, string>): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) await snapshotDirectoryFiles(path, files)
    else if (entry.isFile()) files.set(path, await readFile(path, "utf8"))
  }
}

async function snapshotGeneratedSourceArtifacts(projectRoot: string): Promise<GeneratedSourceArtifactsSnapshot> {
  const files = new Map<string, string>()
  for (const entry of snapshotFixedEntries) {
    const path = resolve(projectRoot, entry)
    try {
      files.set(path, await readFile(path, "utf8"))
    }
    catch (error) {
      if (!isEnoent(error)) throw error
    }
  }
  try {
    await snapshotDirectoryFiles(resolve(projectRoot, collectionRoutesDirectory), files)
  }
  catch (error) {
    if (!isEnoent(error)) throw error
  }
  return { files }
}

async function restoreGeneratedSourceArtifacts(
  projectRoot: string,
  snapshot: GeneratedSourceArtifactsSnapshot,
): Promise<void> {
  await rm(resolve(projectRoot, collectionRoutesDirectory), { force: true, recursive: true })
  for (const entry of snapshotFixedEntries) {
    const path = resolve(projectRoot, entry)
    if (!snapshot.files.has(path)) await rm(path, { force: true })
  }
  for (const [path, contents] of snapshot.files) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, contents)
  }
}

function methodsOverlap(left: string | undefined, right: string | undefined): boolean {
  return !left || !right || left.toLowerCase() === right.toLowerCase()
}

function generatedRouteOwner(handler: GeneratedSourceRoute): "Collection" | "Content" {
  return handler.middleware || contentOwnedRoutes.has(handler.route) ? "Content" : "Collection"
}

function generatedRouteDescription(handler: GeneratedSourceRoute): string {
  return handler.method ? `${handler.method.toUpperCase()} handler` : "handler"
}

function assertGeneratedRoutes(nitro: NitroRouteGuard, generatedHandlers: GeneratedSourceHandler[]): void {
  for (const generatedHandler of generatedHandlers) {
    if (generatedHandler.plugin || generatedHandler.middleware) continue
    const duplicate = nitro.scannedHandlers.some(candidate =>
      !candidate.middleware
      && candidate.route === generatedHandler.route
      && methodsOverlap(candidate.method, generatedHandler.method))
    if (duplicate) {
      throw sourceErrorDiagnostics.SOURCE_B0001({ message: `[vitehub] Generated ${generatedRouteOwner(generatedHandler)} route ${JSON.stringify(generatedHandler.route)} conflicts with an existing ${generatedRouteDescription(generatedHandler)}. Remove the matching server route.` })
    }
  }
}

function generatedRouteGuard(generatedHandlers: GeneratedSourceHandler[]) {
  return {
    name: "vite-hub/generated-route-guard",
    async setup(nitro: NitroRouteGuard) {
      nitro.hooks.hook("build:before", () => assertGeneratedRoutes(nitro, generatedHandlers))
      const typesPlugin = findContentTypesPlugin(generatedHandlers)
      if (typesPlugin) await installContentTypesWriter(nitro, typesPlugin.handler)
    },
  }
}

export function mergeGeneratedSourceNitroConfig(
  value: unknown,
  generatedHandlers: GeneratedSourceHandler[],
): NitroGeneratedConfig {
  const nitro = copyNitroConfig(value)
  if (generatedHandlers.length === 0) return nitro
  const kit = createNitroServerKit(nitro)
  // SAFETY: The kit materializes Nitro handler entries as the generated route shape, plus Nitro's middleware flag.
  const handlers = kit.config.handlers as Array<GeneratedSourceRoute & { middleware?: boolean }>

  for (const handler of generatedHandlers) {
    if (handler.plugin) {
      kit.addPlugin(handler.handler, handler.position)
      continue
    }
    const exact = handlers.some(candidate =>
      candidate.handler === handler.handler
      && candidate.route === handler.route
      && candidate.method?.toLowerCase() === handler.method?.toLowerCase())
    if (exact) continue
    const duplicate = handler.middleware ? undefined : handlers.find(candidate =>
      !candidate.middleware && candidate.route === handler.route && methodsOverlap(candidate.method, handler.method))
    if (duplicate && handler.route === "/mcp") {
      const other = duplicate.handler.replaceAll("\\", "/").includes("/.vitehub/nitro/mcp/") ? "the app MCP server of vitehub({ mcp })" : `the handler ${duplicate.handler}`
      throw sourceErrorDiagnostics.SOURCE_B0010({ route: handler.route, other })
    }
    if (duplicate) {
      throw sourceErrorDiagnostics.SOURCE_B0002({ message: `[vitehub] Generated ${generatedRouteOwner(handler)} route ${JSON.stringify(handler.route)} conflicts with an existing ${generatedRouteDescription(handler)}. Remove the matching server route.` })
    }
    kit.addHandler({ ...handler, lazy: handler.lazy ?? true })
  }

  const modules = Array.isArray(nitro.modules) ? [...nitro.modules] : []
  if (!modules.some(module =>
    Object(module) === module && Reflect.get(Object(module), "name") === "vite-hub/generated-route-guard")) {
    modules.push(generatedRouteGuard(generatedHandlers))
  }
  kit.config.modules = modules
  // SAFETY: The kit preserves the Nitro config object shape while adding generated route modules.
  return kit.config as NitroGeneratedConfig
}

export function toRuntimeModuleSpecifier(file: string): string {
  return pathToFileURL(file, { windows: /^[A-Z]:[\\/]/i.test(file) }).href
}

/** Inspects the named Collection export without running application code. The docs snippet check calls it. */
export function inspectCollectionModule(file: string, source: string, exportName: string): { exported: boolean, routeEnabled: boolean } {
  return inspectCollectionSource(file, source, exportName)
}

async function writeCollectionArtifacts(
  options: SourceOutputOptions,
  collections: DiscoveredCollection[],
): Promise<GeneratedSourceHandler[]> {
  const output = resolve(options.generatedRoot, collectionTypesEntry)
  const routesDirectory = resolve(options.generatedRoot, collectionRoutesDirectory)
  if (collections.length === 0) {
    await Promise.all([
      rm(output, { force: true }),
      rm(routesDirectory, { force: true, recursive: true }),
    ])
    return []
  }

  const routedCollections = collections.filter(collection => collection.route)
  await writeFileIfChanged(output, [
    "declare global {",
    "  interface ViteHubCollectionMap {",
    ...routedCollections.map(({ exportName, file, name }) =>
      `    ${JSON.stringify(name)}: typeof import(${JSON.stringify(typeModuleSpecifier(output, file))})[${JSON.stringify(exportName)}]`),
    "  }",
    "}",
    "",
    "export {}",
    "",
  ].join("\n"))

  const expectedRoutes = new Set(routedCollections.map(({ name }) => resolve(routesDirectory, `${name}.mjs`)))
  const existingRoutes = await collectCollectionFiles(routesDirectory)
  await Promise.all(existingRoutes.filter(file => !expectedRoutes.has(file)).map(file => rm(file, { force: true })))
  return await Promise.all(routedCollections.map(async ({ exportName, file, name }) => {
    const handler = resolve(routesDirectory, `${name}.mjs`)
    await writeFileIfChanged(handler, [
      `import { defineCollectionHandler } from ${JSON.stringify(`${options.importBase ?? "@vite-hub/source"}/server`)}`,
      ...(options.auth ? [`import { withAuthorization } from ${JSON.stringify(authServerModuleId)}`] : []),
      `import { ${exportName} as collection } from ${JSON.stringify(toRuntimeModuleSpecifier(file))}`,
      "",
      options.auth
        ? "export default defineCollectionHandler(collection, { withAuthorization })"
        : "export default defineCollectionHandler(collection)",
      "",
    ].join("\n"))
    return {
      handler,
      method: "get" as const,
      route: collectionRoutePath(name),
    }
  }))
}

async function writeSourceArtifacts(options: SourceOutputOptions, sources: DiscoveredSource[]): Promise<GeneratedSourceHandler[]> {
  const types = resolve(options.generatedRoot, sourceTypesEntry)
  const registry = resolve(options.generatedRoot, sourceRegistryEntry)
  if (sources.length === 0) {
    await Promise.all([types, registry].map(path => rm(path, { force: true })))
    return []
  }
  await writeFileIfChanged(types, [
    "declare global {",
    "  interface ViteHubSourceMap {",
    ...sources.map(({ file, name }) => `    ${JSON.stringify(name)}: typeof import(${JSON.stringify(typeModuleSpecifier(types, file))})["default"]`),
    "  }",
    "}",
    "",
    "export {}",
    "",
  ].join("\n"))
  await writeFileIfChanged(registry, [
    `import { registerSourceLoaders } from ${JSON.stringify(toRuntimeModuleSpecifier(ownModule(import.meta.url, "internal/registry")))}`,
    "",
    "registerSourceLoaders({",
    ...sources.map(({ file, name }) => `  [${JSON.stringify(name)}]: () => import(${JSON.stringify(toRuntimeModuleSpecifier(file))}),`),
    "})",
    "",
    "export default () => {}",
    "",
  ].join("\n"))
  return [{ handler: registry, plugin: true, position: "start" }]
}

/**
 * Find the `server/content.{ts,js}` file whose default export is the application Content runtime. Returns undefined when
 * the project has none. The generated `/api/content/**` route and the Console content editor import the same file.
 */
export async function findContentEntry(options: Pick<SourceGenerationOptions, "projectRoot" | "serverDirs">): Promise<string | undefined> {
  const serverDirs = options.serverDirs === undefined
    ? [resolve(options.projectRoot, "server")]
    : options.serverDirs.map(directory => resolve(options.projectRoot, directory))
  const candidates: string[] = []
  for (const serverDir of serverDirs) {
    let entries
    try {
      entries = await readdir(serverDir, { withFileTypes: true })
    }
    catch (error) {
      if (isEnoent(error)) continue
      throw error
    }
    candidates.push(...entries
      .filter(entry => entry.isFile() && /^content\.(?:[cm]?[jt]s)$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name))
      .map(entry => join(serverDir, entry.name)))
  }
  candidates.sort()
  if (candidates.length > 1) throw sourceErrorDiagnostics.SOURCE_B0007({ message: "[vitehub] Content is defined in more than one server directory." })
  const file = candidates[0]
  if (!file) return
  const exports = exportNames(await readFile(file, "utf8"), file)
  if (!exports.includes("default")) {
    const name = JSON.stringify(relative(options.projectRoot, file))
    throw sourceErrorDiagnostics.SOURCE_B0008({ message: `[vitehub] Content file ${name} must default-export the result of defineContent(): \`export default defineContent({ ... })\`.` })
  }
  return file
}

/** What a Content module's `defineContent()` call may define, as far as reading the file without running it can tell. */
export interface ContentEntryFeatures {
  /** Public HTTP route. True unless `route` is literally false. */
  route: boolean
  /** Editable `collections`. True when discovery cannot follow the options. */
  collections: boolean
  /** `seo: { sitemap }` that is not literally false. */
  sitemap: boolean
  /** `seo: { robots }` that is not literally false. */
  robots: boolean
  /** `seo: { markdown }` that is not literally false, or `seo: { llms }` on, whose links need the Markdown copies. */
  markdown: boolean
  /** Default Markdown negotiation with no Content page URLs or tenant resolver. */
  markdownRoutesOnly?: true
  /** `seo: { rss }` that is not literally false. */
  rss: boolean
  /** Whether `seo.mcp` is enabled, or unknown when discovery cannot follow its value. */
  mcp: boolean | "unknown"
  /** `seo: { llms }` that is not literally false. */
  llms: boolean
  /** `live` that is not literally false: Content edits Markdown documents live where Realtime has a room authority. */
  live: boolean
  /** `previews` that is set and not literally false: Content serves refs of its `github()` Source at `/tree`, `/blob`, and `/pr` URLs. */
  previews: boolean
  /** `tenants` set to an object, such as `{ resolve }`: every request runs in the tenant scope of Content. */
  tenants?: true
  /** The module imports `sqlite` from `vite-hub/content/sqlite`, so SQLite WASM must load when a Worker starts. */
  sqlite: boolean
  /** The module imports `github` from `vite-hub/source`, so a push webhook route can move the head of its Sources. */
  github: boolean
}

type AstNode = Record<string, unknown> & { type?: unknown }

const contentModules: ReadonlySet<string> = new Set(["vite-hub/content", "@vite-hub/content"])

function isAstNode(value: unknown): value is AstNode {
  return value !== null && Object(value) === value && !Array.isArray(value)
}

function astNodes(value: unknown): AstNode[] {
  return Array.isArray(value) ? value.filter(isAstNode) : []
}

function astName(node: unknown): string | undefined {
  if (!isAstNode(node)) return
  if (node.type === "Identifier" && String(node.name) === node.name) return node.name
  if (node.type === "Literal" && String(node.value) === node.value) return node.value
}

function unwrapAst(node: unknown): unknown {
  let current = node
  while (isAstNode(current) && ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "ParenthesizedExpression"].includes(String(current.type))) {
    current = current.expression
  }
  return current
}

/**
 * Read the `defineContent()` call that the default export holds. Collections count as present unless the call
 * provably has no non-empty `collections` object. SEO routes count only when the call has a `seo` option: a literal
 * `sitemap`, `robots`, `markdown`, `rss`, `mcp`, or `llms` that is not `false`, or a `seo` value that discovery cannot follow.
 */
export function inspectContentModule(program: unknown, contentImportBase?: string): ContentEntryFeatures {
  return { ...inspectContentOptions(program, contentImportBase), sqlite: importsContentSqlite(program, contentImportBase), github: importsGitHubSource(program) }
}

const sourceModules: ReadonlySet<string> = new Set(["vite-hub/source", "@vite-hub/source"])

function importsGitHubSource(program: unknown): boolean {
  return (isAstNode(program) ? astNodes(program.body) : []).some(statement => statement.type === "ImportDeclaration"
    && isAstNode(statement.source) && sourceModules.has(String(statement.source.value))
    && astNodes(statement.specifiers).some(specifier => specifier.type === "ImportSpecifier" && astName(specifier.imported) === "github"))
}

function importsContentSqlite(program: unknown, contentImportBase?: string): boolean {
  const bases = contentImportBase ? new Set([...contentModules, contentImportBase]) : contentModules
  const modules = new Set([...bases].map(base => `${base}/sqlite`))
  return (isAstNode(program) ? astNodes(program.body) : [])
    .some(statement => statement.type === "ImportDeclaration" && isAstNode(statement.source) && modules.has(String(statement.source.value)))
}

function plainObject(node: unknown): node is AstNode {
  return isAstNode(node) && node.type === "ObjectExpression" && astNodes(node.properties).every(property =>
    property.type === "Property" && property.kind === "init" && !property.computed && astName(property.key) !== "__proto__")
}

function isFalseLiteral(node: unknown): boolean {
  return isAstNode(node) && node.type === "Literal" && node.value === false
}

const defaultContentOptions: Omit<ContentEntryFeatures, "github" | "sqlite"> = { route: true, collections: false, sitemap: false, robots: false, markdown: false, rss: false, mcp: false, llms: false, live: true, previews: false }
const allSeoFeatures: Pick<ContentEntryFeatures, "sitemap" | "robots" | "markdown" | "rss" | "mcp" | "llms"> = { sitemap: true, robots: true, markdown: true, rss: true, mcp: "unknown", llms: true }
const allContentOptions: Omit<ContentEntryFeatures, "github" | "sqlite"> = { ...defaultContentOptions, ...allSeoFeatures, collections: true, previews: true }

function inspectContentOptions(program: unknown, contentImportBase?: string): Omit<ContentEntryFeatures, "github" | "sqlite"> {
  const maybe: Omit<ContentEntryFeatures, "github" | "sqlite"> = { ...defaultContentOptions, collections: true }
  const body = isAstNode(program) ? astNodes(program.body) : []
  const constants = new Map<string, unknown>()
  const globNames = new Set<string>()
  const defineContentNames = new Set<string>()
  const defineContentNamespaces = new Set<string>()
  const modules = contentImportBase ? new Set([...contentModules, contentImportBase]) : contentModules
  let contentInit: unknown
  let contentLocal: string | undefined
  for (const statement of body) {
    if (statement.type === "ImportDeclaration" && isAstNode(statement.source) && sourceModules.has(String(statement.source.value))) {
      for (const specifier of astNodes(statement.specifiers)) {
        const name = astName(specifier.local)
        if (name && specifier.type === "ImportSpecifier" && astName(specifier.imported) === "glob") globNames.add(name)
      }
    }
    if (statement.type === "ImportDeclaration" && isAstNode(statement.source) && modules.has(String(statement.source.value))) {
      for (const specifier of astNodes(statement.specifiers)) {
        if (specifier.type === "ImportSpecifier" && astName(specifier.imported) === "defineContent") {
          const local = astName(specifier.local)
          if (local) defineContentNames.add(local)
        }
        if (specifier.type === "ImportNamespaceSpecifier") {
          const local = astName(specifier.local)
          if (local) defineContentNamespaces.add(local)
        }
      }
    }
    const exported = statement.type === "ExportNamedDeclaration"
    const declaration = exported ? statement.declaration : statement
    if (isAstNode(declaration) && declaration.type === "VariableDeclaration") {
      for (const declarator of astNodes(declaration.declarations)) {
        const local = astName(declarator.id)
        if (local && declaration.kind === "const") constants.set(local, declarator.init)
      }
    }
    if (statement.type === "ExportDefaultDeclaration") {
      const value = unwrapAst(statement.declaration)
      if (isAstNode(value) && value.type === "Identifier") contentLocal = astName(value)
      else contentInit = statement.declaration
    }
    if (exported && !statement.source) {
      for (const specifier of astNodes(statement.specifiers)) {
        if (astName(specifier.exported) === "default") contentLocal = astName(specifier.local)
      }
    }
  }
  if (contentInit === undefined && contentLocal) contentInit = constants.get(contentLocal)
  const resolveNode = (node: unknown): unknown => {
    const value = unwrapAst(node)
    const local = isAstNode(value) && value.type === "Identifier" ? astName(value) : undefined
    return local && constants.has(local) ? unwrapAst(constants.get(local)) : value
  }
  const properties = (node: unknown): Map<string, unknown> | undefined => {
    if (!isAstNode(node) || node.type !== "ObjectExpression") return
    const result = new Map<string, unknown>()
    for (const property of Array.isArray(node.properties) ? node.properties : []) {
      if (!isAstNode(property)) return
      if (property.type === "SpreadElement") {
        const spread = properties(resolveNode(property.argument))
        if (!spread) return
        for (const [key, value] of spread) result.set(key, value)
        continue
      }
      if (property.type !== "Property" || property.computed) return
      const key = astName(property.key)
      if (key) result.set(key, property.value)
    }
    return result
  }

  const call = unwrapAst(contentInit)
  if (!isAstNode(call) || call.type !== "CallExpression") return maybe
  const calleeNode = unwrapAst(call.callee)
  const callee = astName(calleeNode)
  const namespaceCall = isAstNode(calleeNode)
    && calleeNode.type === "MemberExpression"
    && !calleeNode.computed
    && defineContentNamespaces.has(astName(calleeNode.object) ?? "")
    && astName(calleeNode.property) === "defineContent"
  if ((!callee || !defineContentNames.has(callee)) && !namespaceCall) return maybe
  const [argument, ...rest] = Array.isArray(call.arguments) ? call.arguments : []
  if (argument === undefined) return { ...defaultContentOptions }
  const options = rest.length ? undefined : properties(resolveNode(argument))
  if (!options) return { ...allContentOptions }

  const route = resolveNode(options.get("route"))
  const live = unwrapAst(options.get("live"))
  const previews = resolveNode(options.get("previews"))
  const tenants = resolveNode(options.get("tenants"))
  const features: Omit<ContentEntryFeatures, "github" | "sqlite"> = {
    ...defaultContentOptions,
    route: !isFalseLiteral(route),
    live: !isFalseLiteral(live),
    previews: options.has("previews") && !isFalseLiteral(previews),
    ...options.has("tenants") && !(isAstNode(tenants) && tenants.type === "Literal") ? { tenants: true } : {},
  }
  if (options.has("collections")) {
    const value = resolveNode(options.get("collections"))
    features.collections = !isAstNode(value) || value.type !== "ObjectExpression" || (Array.isArray(value.properties) && value.properties.length > 0)
  }
  if (options.has("seo")) {
    const seo = properties(resolveNode(options.get("seo")))
    if (!seo) return { ...features, ...allSeoFeatures }
    for (const key of ["sitemap", "robots", "markdown", "rss", "mcp", "llms"] as const) {
      if (!seo.has(key)) continue
      const value = key === "mcp" ? resolveNode(seo.get(key)) : unwrapAst(seo.get(key))
      if (key === "mcp" && (!isAstNode(value) || (value.type !== "Literal" && value.type !== "ObjectExpression"))) features.mcp = "unknown"
      else features[key] = !isFalseLiteral(value)
    }
    if (features.llms) features.markdown = true
    const markdown = seo.get("markdown")
    const sources = options.get("sources")
    if (isAstNode(markdown) && markdown.type === "Literal" && markdown.value === true
      && !options.has("tenants") && !options.has("collections") && !options.has("source")
      && plainObject(argument) && plainObject(options.get("seo")) && plainObject(sources)
      && astNodes(sources.properties).every(({ value }) => isAstNode(value) && value.type === "CallExpression" && globNames.has(astName(value.callee) ?? ""))) {
      features.markdownRoutesOnly = true
    }
  }
  return features
}

async function inspectContentEntryForGeneration(file: string, contentImportBase?: string): Promise<ContentEntryFeatures> {
  const { parseAst } = await import("vite")
  const code = await readFile(file, "utf8")
  return inspectContentModule(parseAst(code, { lang: /\.[cm]?ts$/.test(file) ? "ts" : "js" }), contentImportBase)
}

/** Read what the Content module defines without running it. A file that does not parse counts as defining everything. */
export async function inspectContentEntry(file: string, contentImportBase?: string): Promise<ContentEntryFeatures> {
  try {
    return await inspectContentEntryForGeneration(file, contentImportBase)
  }
  catch (error) {
    if (!isRecord(error) || error.code !== "PARSE_ERROR") throw error
    return { ...allContentOptions, sqlite: false, github: false }
  }
}

async function writeOptionalArtifact(path: string, enabled: boolean, lines: () => string[]): Promise<boolean> {
  if (!enabled) {
    await rm(path, { force: true })
    return false
  }
  await writeFileIfChanged(path, `${lines().join("\n")}\n`)
  return true
}

async function writeContentArtifact(
  options: SourceOutputOptions,
  file: string | undefined,
): Promise<GeneratedSourceHandler[]> {
  const artifact = (entry: string) => resolve(options.generatedRoot, entry)
  if (!file) {
    await Promise.all(contentArtifactEntries.map(entry => rm(artifact(entry), { force: true })))
    return []
  }
  const contentImport = options.contentImportBase ?? "@vite-hub/content"
  const importBase = JSON.stringify(contentImport)
  const previewImport = JSON.stringify(`${contentImport}/preview`)
  const contentModule = JSON.stringify(toRuntimeModuleSpecifier(file))
  const lazyContent = `() => import(${contentModule}).then(module => module.default)`
  const inspected = await inspectContentEntryForGeneration(file, contentImport)
  const features = { ...inspected, ...options.appSeo?.sitemap ? { sitemap: false } : {}, ...options.appSeo?.robots ? { robots: false } : {} }
  const sessionUser = (useAuth: string) => `async request => (await ${useAuth}(request).api.getSession({ headers: request.headers }))?.user ?? null`
  const authImport = options.auth ? [`import { useAuth } from ${JSON.stringify(authServerModuleId)}`] : []
  const readerOptions = options.auth ? `, { user: ${sessionUser("useAuth")} }` : ""
  const lazyUser = options.auth ? `, user: ${sessionUser(`(await import(${JSON.stringify(authServerModuleId)})).useAuth`)}` : ""

  const output = artifact(contentRouteEntry)
  const preview = artifact(contentPreviewEntry)
  const sqlite = artifact(contentSqliteEntry)
  const typesPlugin = artifact(contentTypesPluginEntry)
  const types = artifact(contentTypesEntry)
  const githubWebhook = artifact(contentGitHubWebhookEntry)
  const previewRoutes = artifact(contentPreviewRoutesEntry)
  const markdown = artifact(contentMarkdownEntry)

  await writeOptionalArtifact(output, features.route, () => [
    `import { defineContentHandler } from ${importBase}`,
    ...authImport,
    `import content from ${contentModule}`,
    "",
    `export default defineContentHandler(content${readerOptions})`,
  ])
  const handlers: GeneratedSourceHandler[] = []
  await writeFileIfChanged(preview, `${(features.tenants
    ? [
        `import { defineContentPreviewPlugin, defineContentTenantsPlugin } from ${previewImport}`,
        "",
        `const content = ${lazyContent}`,
        "const preview = defineContentPreviewPlugin(content)",
        "const tenants = defineContentTenantsPlugin(content)",
        "",
        "export default (nitroApp) => {",
        "  preview(nitroApp)",
        "  tenants(nitroApp)",
        "}",
      ]
    : [
        `import { defineContentPreviewPlugin } from ${previewImport}`,
        "",
        `export default defineContentPreviewPlugin(${lazyContent})`,
      ]).join("\n")}\n`)
  handlers.push({ handler: preview, plugin: true, position: "start" })
  if (await writeOptionalArtifact(sqlite, features.sqlite, () => [
    `import { sqlite } from ${JSON.stringify(`${contentImport}/sqlite`)}`,
    "",
    "// Returning the import keeps it in the bundle. A bare import is dropped, because the packages have no side effects.",
    "export default () => sqlite",
  ])) {
    handlers.push({ handler: sqlite, plugin: true })
  }
  if (!options.vitest) {
    await writeFileIfChanged(typesPlugin, renderContentTypesPlugin(importBase, contentModule))
    handlers.push({ handler: typesPlugin, plugin: true })
    if (!await readFile(types, "utf8").then(() => true, () => false)) await writeFileIfChanged(types, "export {}\n")
  }
  if (features.route) handlers.push({ handler: output, route: "/api/content/**" })
  if (await writeOptionalArtifact(githubWebhook, features.github, () => [
    `import { defineContentGitHubWebhookHandler } from ${importBase}`,
    ...options.queue ? [`import { useQueue } from ${JSON.stringify(options.queueImport ?? "@vite-hub/queue")}`] : [],
    `import content from ${contentModule}`,
    "",
    options.queue
      ? `export default defineContentGitHubWebhookHandler(content, { prewarm: job => useQueue(${JSON.stringify(contentPrewarmQueue)}).send(job) })`
      : "export default defineContentGitHubWebhookHandler(content)",
  ])) {
    handlers.push({ handler: githubWebhook, meta: { ...ownAccessRouteMeta }, method: "post", route: "/_vitehub/content/github" })
  }
  if (!features.github || !options.queue) await rm(artifact(contentPrewarmQueueEntry), { force: true })
  if (await writeOptionalArtifact(previewRoutes, features.previews, () => [
    `import { defineContentPreviewRoutesPlugin } from ${previewImport}`,
    'import { useRuntimeConfig } from "nitro/runtime-config"',
    "",
    `export default defineContentPreviewRoutesPlugin(${lazyContent}, { app: useRuntimeConfig().app${lazyUser} })`,
  ])) {
    handlers.push({ handler: previewRoutes, plugin: true, position: "start" })
  }
  for (const [enabled, entry, helper, routes] of [
    [features.sitemap, contentSitemapEntry, "defineContentSitemapHandler", ["/sitemap.xml"]],
    [features.robots, contentRobotsEntry, "defineContentRobotsHandler", ["/robots.txt"]],
    [features.rss, contentRssEntry, "defineContentRssHandler", ["/rss.xml"]],
    [features.mcp, contentMcpEntry, "defineContentMcpHandler", ["/mcp"]],
    [features.llms, contentLlmsEntry, "defineContentLlmsHandler", ["/llms.txt", "/llms-full.txt", "/:locale/llms-full.txt", "/sitemap.md"]],
  ] as const) {
    const path = artifact(entry)
    const conditionalMcp = routes[0] === "/mcp" && enabled === "unknown"
    const helperOptions = helper === "defineContentRobotsHandler" ? "" : readerOptions
    if (!await writeOptionalArtifact(path, Boolean(enabled), () => [
      `import { ${helper} } from ${importBase}`,
      ...helperOptions ? authImport : [],
      `import content from ${contentModule}`,
      "",
      ...conditionalMcp ? [
        `const handler = ${helper}(content${helperOptions})`,
        "export default async event => {",
        "  if (!content.seo?.mcp) return",
        "  return await handler.fetch(event.req)",
        "}",
      ] : [`export default ${helper}(content${helperOptions})`],
    ])) continue
    for (const route of routes) handlers.push(conditionalMcp ? { handler: path, middleware: true, route } : route === "/mcp" ? { handler: path, route } : { handler: path, method: "get", route })
  }
  const routesOnly = features.markdownRoutesOnly ? ", routesOnly: true" : ""
  if (await writeOptionalArtifact(markdown, features.markdown, () => [
    `import { defineContentMarkdownHandler } from ${JSON.stringify(`${contentImport}/markdown`)}`,
    `import { serverFetch } from "nitro"`,
    "",
    `export default defineContentMarkdownHandler(${lazyContent}, { render: request => serverFetch(request)${routesOnly}${lazyUser} })`,
  ])) {
    handlers.push({ handler: markdown, middleware: true, lazy: false, route: "/**" })
  }
  return handlers
}

async function prepareSourceArtifacts(options: SourceGenerationOptions, vitest = false): Promise<{ content?: ContentDefinitionFile, handlers: GeneratedSourceHandler[] }> {
  const [collections, content, sources] = await Promise.all([
    discoverCollections(options),
    findContentEntry(options),
    discoverSources(options),
  ])
  const output = { ...options, generatedRoot: viteHubGeneratedCodeRoot(options.projectRoot, vitest ? "vitest" : "app"), vitest }
  const handlers = [
    ...await writeSourceArtifacts(output, sources),
    ...await writeCollectionArtifacts(output, collections),
    ...await writeContentArtifact(output, content),
  ].sort((left, right) => (left.route ?? "").localeCompare(right.route ?? ""))
  return { handlers, ...(content ? { content: { handler: content } } : {}) }
}

export async function prepareSourceGeneration(options: SourceGenerationOptions): Promise<GeneratedSourceHandler[]> {
  return (await prepareSourceArtifacts(options)).handlers
}

function applicationBaseURL(config: { base?: string }): string {
  const configured: unknown = Reflect.get(config, VITEHUB_APP_BASE_URL)
  const base = typeof configured === "string" ? configured : config.base
  return base?.startsWith("/") && !base.startsWith("//") ? base : "/"
}

async function generatedHandlerKey(handlers: GeneratedSourceHandler[]): Promise<string> {
  return JSON.stringify(await Promise.all(handlers.map(async handler => ({
    ...handler,
    contents: await readFile(handler.handler, "utf8"),
  }))))
}

function generatedSourceNitroContribution(
  value: unknown,
  generatedHandlers: GeneratedSourceHandler[],
): NitroGeneratedConfig | undefined {
  const existing = copyNitroConfig(value)
  const merged = mergeGeneratedSourceNitroConfig(existing, generatedHandlers)
  const handlers = merged.handlers?.slice(Array.isArray(existing.handlers) ? existing.handlers.length : 0)
  const modules = merged.modules?.slice(Array.isArray(existing.modules) ? existing.modules.length : 0)
  const plugins = merged.plugins?.filter(plugin => !existing.plugins?.includes(plugin))
  if (!handlers?.length && !modules?.length && !plugins?.length) return
  return {
    ...(handlers?.length ? { handlers } : {}),
    ...(modules?.length ? { modules } : {}),
    ...(plugins?.length ? { plugins } : {}),
  }
}

function sourceDefinitionPath(file: string, projectRoot: string, serverDirs: string[] | undefined): boolean {
  const projectRelativePath = relative(resolve(projectRoot), resolve(file)).replaceAll("\\", "/")
  if (/^server\.auth\.(?:[cm]?[jt]s)$/.test(projectRelativePath)) return true
  const directories = serverDirs === undefined ? [resolve(projectRoot, "server")] : serverDirs
  return directories.some((directory) => {
    const path = relative(resolve(projectRoot, directory), resolve(file)).replaceAll("\\", "/")
    if (path.startsWith("../") || isAbsolute(path)) return false
    return /^content\.(?:[cm]?[jt]s)$/.test(path)
      || /^auth\.(?:[cm]?[jt]s)$/.test(path)
      || (/^(?:collections|sources)\/.+\.(?:[cm]?[jt]s)$/.test(path) && !/\.d\.[cm]?ts$/.test(path))
  })
}

export function hubSource(options: SourceVitePluginOptions = {}): Plugin & {
  api: {
    /** The `server/content.ts` file found by the last preparation of `projectRoot` (default: the latest root). */
    getContentDefinition: (projectRoot?: string) => ContentDefinitionFile | undefined
    onGeneratedHandlersChanged: (
      listener: GeneratedSourceHandlersListener,
      options?: GeneratedSourceHandlersListenerOptions,
    ) => () => void
    prepareSources: (options: Omit<SourceGenerationOptions, "appSeo" | "auth" | "contentImportBase" | "importBase" | "queue" | "queueImport">) => Promise<GeneratedSourceHandler[]>
  }
  nitro: { name: string, setup(nitro: SourceNitroHost): Promise<void> }
  vitehub: ViteHubInspectionPluginMetadata & {
    queues: (context: ContributionContext) => Promise<Array<{ name: string, definition: { module: string }, reason: string }>>
  }
} {
  const refreshAuthByRoot = new Map<string, () => unknown>()
  let nitroHost: SourceNitroHost | undefined
  let nitroHostContribution: NitroGeneratedConfig | undefined
  const nitroHandlers: GeneratedSourceHandler[] = []
  let vitest = false
  const generatedRoot = (root: string) => viteHubGeneratedCodeRoot(root, vitest ? "vitest" : "app")
  let latestProjectRoot: string | undefined
  const configuredStateByRoot = new Map<string, {
    handlerKey: string
    nitroContribution?: NitroGeneratedConfig
    serverDirs?: string[]
  }>()
  const closeHostRefreshByEnvironment = new WeakMap<object, () => void>()
  const hostRefreshLifecycleByRoot = new Map<string, {
    close: () => void
    pause: () => void
    resume: () => void
  }>()
  const sourcePreparationByRoot = new Map<string, Promise<unknown>>()
  const contentDefinitionByRoot = new Map<string, ContentDefinitionFile>()
  let devGlobReload: ReturnType<typeof createDevGlobReload> | undefined
  const getContentDefinition = (projectRoot?: string) => {
    const root = projectRoot ? resolve(projectRoot) : latestProjectRoot
    return root ? contentDefinitionByRoot.get(root) : undefined
  }
  const configurationTransitionByRoot = new Map<string, Promise<unknown>>()
  let legacyServerBuild = false
  let nitroBuildHints: ViteHubHintsConfig | undefined
  let resolvedConfig: ResolvedConfig | undefined
  const generatedHandlersListeners = new Set<{
    handlesHostRestart?: boolean
    listener: GeneratedSourceHandlersListener
    projectRoot?: string
  }>()
  const resolveProjectRoot = (viteConfig: SourcePluginConfig, fallback: string) =>
    viteConfig[VITEHUB_PROJECT_ROOT]
      ? resolve(viteConfig[VITEHUB_PROJECT_ROOT])
      : resolveViteHubProjectRoot(viteConfig.root || fallback)
  const prepareSources = (
    input: Omit<SourceGenerationOptions, "appSeo" | "auth" | "contentImportBase" | "importBase" | "queue" | "queueImport">,
  ) => {
    const root = resolve(input.projectRoot)
    return enqueueByRoot(sourcePreparationByRoot, root, async () => {
      const auth = typeof options.auth === "function"
        ? options.auth({ projectRoot: root, serverDirs: input.serverDirs })
        : options.auth && Boolean(refreshAuthByRoot.get(root)?.())
      const { content, handlers } = await prepareSourceArtifacts({
        ...input,
        auth,
        ...options.appSeo ? { appSeo: options.appSeo } : {},
        importBase: options.importBase,
        contentImportBase: options.contentImportBase,
        ...options.queue ? { queue: true, ...options.queueImport ? { queueImport: options.queueImport } : {} } : {},
      }, vitest)
      if (content) contentDefinitionByRoot.set(root, content)
      else contentDefinitionByRoot.delete(root)
      return handlers
    })
  }
  const refresh = async (viteConfig?: SourcePluginConfig) => {
    const projectRoot = viteConfig?.[VITEHUB_PROJECT_ROOT] || viteConfig?.root
      ? resolveProjectRoot(viteConfig, process.cwd())
      : latestProjectRoot
    if (!projectRoot) return
    await prepareSources({
      projectRoot,
      serverDirs: configuredStateByRoot.get(projectRoot)?.serverDirs,
    })
  }
  const onGeneratedHandlersChanged = (
    listener: GeneratedSourceHandlersListener,
    listenerOptions: GeneratedSourceHandlersListenerOptions = {},
  ) => {
    const registration = {
      ...listenerOptions,
      listener,
      projectRoot: listenerOptions.projectRoot
        ? resolve(listenerOptions.projectRoot)
        : latestProjectRoot,
    }
    generatedHandlersListeners.add(registration)
    return () => generatedHandlersListeners.delete(registration)
  }
  const bindUnresolvedListenerRoots = (root: string) => {
    for (const listenerOptions of generatedHandlersListeners.values()) {
      listenerOptions.projectRoot ??= root
    }
  }
  const replaceConfiguredNitroContribution = (
    value: unknown,
    handlers: GeneratedSourceHandler[],
    configuredNitroContribution: NitroGeneratedConfig | undefined,
  ): NitroGeneratedConfig => {
    const nitro = copyNitroConfig(value)
    if (Array.isArray(nitro.handlers) && configuredNitroContribution?.handlers?.length) {
      nitro.handlers = nitro.handlers.filter(handler => !configuredNitroContribution.handlers!.includes(handler))
    }
    if (Array.isArray(nitro.modules) && configuredNitroContribution?.modules?.length) {
      nitro.modules = nitro.modules.filter(module => !configuredNitroContribution.modules!.includes(module))
    }
    if (Array.isArray(nitro.plugins) && configuredNitroContribution?.plugins?.length) {
      nitro.plugins = nitro.plugins.filter(plugin => !configuredNitroContribution.plugins!.includes(plugin))
    }
    return mergeGeneratedSourceNitroConfig(nitro, handlers)
  }
  return {
    name: "@vite-hub/source/vite",
    enforce: "post",
    api: { getContentDefinition, onGeneratedHandlersChanged, prepareSources },
    resolveId: {
      filter: { id: BUNDLED_GLOB_ID_PATTERN },
      handler(id) {
        return id
      },
    },
    load: {
      filter: { id: BUNDLED_GLOB_ID_PATTERN },
      async handler(id) {
        const { code, watched } = await loadBundledGlob(id, latestProjectRoot ?? resolveViteHubProjectRoot(process.cwd()))
        for (const file of watched) this.addWatchFile(file)
        return code
      },
    },
    transform: {
      filter: { id: { exclude: /\/node_modules\// }, code: /\bvite-hub\/source["'`]/ },
      handler(code, id, options) {
        const environment = this.environment?.config
        const nitroBuild = environment ? undefined : nitroBuildHints
        const server = environment
          ? environment.consumer === "server"
          : options?.ssr === true && (legacyServerBuild || nitroBuild)
        if (!server) return
        const file = id.split(/[?#]/, 1)[0] ?? id
        const lang = /\.[cm]?tsx$/.test(file) ? "tsx" : /\.[cm]?jsx$/.test(file) ? "jsx" : /\.[cm]?ts$/.test(file) ? "ts" : "js"
        const ast = this.parse(code, nitroBuild ? { lang } : undefined)
        // SAFETY: Rolldown's ESTree program is a plain node with type, start, end and a body of child nodes.
        const calls = findGlobCalls(ast as unknown as Parameters<typeof findGlobCalls>[0])
        if (environment && environment.command !== "build") return devGlobReload?.track(this.environment.name, file, calls)
        for (const call of calls.filter(call => call.input === undefined)) {
          const hint = sourceErrorDiagnostics.SOURCE_GLOB_OPTIONS_NOT_LITERAL()
          const config = environment ?? nitroBuild ?? resolvedConfig
          if (!config) {
            this.warn({ message: `[vitehub] ${hint.why}`, pos: call.start })
            continue
          }
          const lines = code.slice(0, call.start).split("\n")
          hint.sources = [`${relative(config.root, file)}:${lines.length}:${lines.at(-1)!.length + 1}`]
          reportViteHubHint(config, hint)
        }
        if (calls.some(call => call.input !== undefined)) return { code: rewriteGlobCalls(code, calls), map: null }
      },
    },
    vitehub: {
      async queues(context) {
        if (!options.queue) return []
        const projectRoot = resolve(context.projectRoot)
        const file = await findContentEntry({ projectRoot, ...context.serverDirs ? { serverDirs: [...context.serverDirs] } : {} })
        if (!file || !(await inspectContentEntry(file, options.contentImportBase)).github) return []
        const module = resolve(generatedRoot(projectRoot), contentPrewarmQueueEntry)
        await writeFileIfChanged(module, [
          `import { defineQueue } from ${JSON.stringify(options.queueImport ?? "@vite-hub/queue")}`,
          `import { prewarmContentPage } from ${JSON.stringify(options.contentImportBase ?? "@vite-hub/content")}`,
          `import content from ${JSON.stringify(toRuntimeModuleSpecifier(file))}`,
          "",
          "export default defineQueue({ run: job => prewarmContentPage(content, job.payload) })",
          "",
        ].join("\n"))
        return [{ name: contentPrewarmQueue, definition: { module }, reason: "Prewarms the pages that a GitHub push changed, for the `github()` Sources of `server/content.ts`." }]
      },
      inspect: () => ({
        definitions: [{
          kind: "collection",
          label: "Collections",
          list: () => {
            const projectRoot = latestProjectRoot ?? resolveViteHubProjectRoot(process.cwd())
            return inspectCollectionDefinitions({ projectRoot, serverDirs: configuredStateByRoot.get(projectRoot)?.serverDirs })
          },
        }],
      }),
    },
    nitro: {
      name: "@vite-hub/source/generated-routes",
      async setup(nitro) {
        nitroHost = nitro
        nitroHostContribution = undefined
        await generatedRouteGuard(nitroHandlers).setup(nitro)
      },
    },
    async config(config, env) {
      vitest = viteHubGeneratedOwner(config) === "vitest"
      // SAFETY: Vite passes its user config with ViteHub's shared symbols attached.
      const viteConfig = config as SourcePluginConfig
      if (viteConfig[VITEHUB_NITRO_CONFIG_CONTEXT]) {
        nitroBuildHints = env.command === "build" ? {
          ...config,
          command: env.command,
          root: viteConfig[VITEHUB_PROJECT_ROOT] ?? config.root ?? process.cwd(),
          [VITEHUB_NUXT_HINTS]: true,
        } : undefined
        return
      }
      legacyServerBuild = env.command === "build" && config.build?.ssr === true
      const projectRoot = resolveProjectRoot(viteConfig, process.cwd())
      latestProjectRoot = projectRoot
      bindUnresolvedListenerRoots(projectRoot)
      const serverDirs = viteConfig[VITEHUB_SERVER_DIRS]
      const transition = enqueueByRoot(configurationTransitionByRoot, projectRoot, async () => {
        const previousLifecycle = hostRefreshLifecycleByRoot.get(projectRoot)
        const previousConfiguredState = configuredStateByRoot.get(projectRoot)
        previousLifecycle?.pause()
        try {
          const handlers = await prepareSources({ projectRoot, serverDirs })
          const handlerKey = await generatedHandlerKey(handlers)
          const nitro = generatedSourceNitroContribution(viteConfig.nitro, handlers)
          configuredStateByRoot.set(projectRoot, {
            handlerKey,
            nitroContribution: nitro,
            serverDirs: serverDirs?.slice(),
          })
          previousLifecycle?.close()
          return {
            define: { __VITEHUB_APP_BASE_URL__: JSON.stringify(applicationBaseURL(viteConfig)) },
            ...(nitro ? { nitro } : {}),
          }
        }
        catch (error) {
          try {
            if (previousConfiguredState) {
              await prepareSources({
                projectRoot,
                serverDirs: previousConfiguredState.serverDirs,
              })
            }
          }
          finally {
            previousLifecycle?.resume()
          }
          throw error
        }
      })
      // SAFETY: Vite merges the contribution into its user config. Its `nitro` key is Nitro's own config shape, which
      // this package types loosely so it does not depend on Nitro's types.
      return transition as Promise<Omit<UserConfig, "plugins"> | undefined>
    },
    async configResolved(config) {
      vitest = viteHubGeneratedOwner(config) === "vitest"
      startViteHubHints(config)
      resolvedConfig = config
      // SAFETY: Vite's resolved config retains the ViteHub symbols added during the config hook.
      const viteConfig = config as SourcePluginConfig
      const projectRoot = resolveProjectRoot(viteConfig, config.root)
      latestProjectRoot = projectRoot
      bindUnresolvedListenerRoots(projectRoot)
      const authPlugin = (config.plugins ?? []).flat(Infinity).find(plugin => plugin.name === "@vite-hub/auth/vite")
      const refreshAuth: unknown = Reflect.get(Object(Reflect.get(Object(authPlugin), "api")), "refresh")
      if (refreshAuth instanceof Function) refreshAuthByRoot.set(projectRoot, () => refreshAuth())
      else refreshAuthByRoot.delete(projectRoot)
      viteConfig.define ??= {}
      viteConfig.define.__VITEHUB_APP_BASE_URL__ = JSON.stringify(applicationBaseURL(config))
      return enqueueByRoot(configurationTransitionByRoot, projectRoot, async () => {
        const configuredState = configuredStateByRoot.get(projectRoot)
        const serverDirs = viteConfig[VITEHUB_SERVER_DIRS] ?? configuredState?.serverDirs
        const handlers = await prepareSources({ projectRoot, serverDirs })
        const handlerKey = await generatedHandlerKey(handlers)
        if (nitroHost && !viteConfig[VITEHUB_NITRO_CONFIG_CONTEXT]) {
          assertGeneratedRoutes(nitroHost, handlers)
          const nitro = replaceConfiguredNitroContribution(nitroHost.options, handlers, nitroHostContribution)
          nitroHostContribution = {
            handlers: nitro.handlers?.filter(handler => handlers.some(generated =>
              !generated.plugin && handler.handler === generated.handler && handler.route === generated.route && handler.method === generated.method)),
            plugins: handlers.flatMap(generated => generated.plugin ? [generated.handler] : []),
          }
          nitroHost.options.handlers = nitro.handlers
          nitroHost.options.plugins = nitro.plugins
          nitroHandlers.splice(0, nitroHandlers.length, ...handlers)
          const typesPlugin = findContentTypesPlugin(handlers)
          if (typesPlugin) await installContentTypesWriter(nitroHost, typesPlugin.handler)
          nitroHost.routing.sync()
        }
        configuredStateByRoot.set(projectRoot, {
          handlerKey,
          nitroContribution: configuredState?.nitroContribution,
          serverDirs: serverDirs?.slice(),
        })
        if (!viteConfig[VITEHUB_NITRO_CONFIG_CONTEXT]) {
          viteConfig.nitro = replaceConfiguredNitroContribution(
            viteConfig.nitro,
            handlers,
            configuredState?.nitroContribution,
          )
        }
      })
    },
    configureServer(server) {
      // SAFETY: SourcePluginConfig only adds ViteHub's symbol-keyed metadata to Vite's resolved config.
      const viteConfig = server.config as SourcePluginConfig
      const root = resolveProjectRoot(viteConfig, latestProjectRoot ?? process.cwd())
      const configuredState = configuredStateByRoot.get(root)
      const lifecycleServerDirs = configuredState?.serverDirs?.slice()
      let activeHandlerKey = configuredState?.handlerKey ?? "[]"
      const effectiveServerDirs = lifecycleServerDirs === undefined
        ? root ? [resolve(root, "server")] : []
        : root ? lifecycleServerDirs.map(directory => resolve(root, directory)) : []
      server.watcher.add(effectiveServerDirs)
      const globReload = createDevGlobReload(root, server.watcher)
      devGlobReload = globReload
      let hostRefreshRetry: ReturnType<typeof setTimeout> | undefined
      let pausedHostRefreshRetryFile: string | undefined
      let hostRefreshRetryDelay = initialHostRefreshRetryDelay
      let refreshQueue = Promise.resolve()
      let serverClosed = false
      let serverPaused = false
      const clearHostRefreshRetry = () => {
        if (hostRefreshRetry) clearTimeout(hostRefreshRetry)
        hostRefreshRetry = undefined
      }
      const closeHostRefresh = () => {
        serverClosed = true
        clearHostRefreshRetry()
        if (root && hostRefreshLifecycleByRoot.get(root)?.close === closeHostRefresh) {
          hostRefreshLifecycleByRoot.delete(root)
        }
      }
      if (root) {
        hostRefreshLifecycleByRoot.get(root)?.close()
        hostRefreshLifecycleByRoot.set(root, {
          close: closeHostRefresh,
          pause: () => { serverPaused = true },
          resume: () => {
            serverPaused = false
            if (pausedHostRefreshRetryFile) {
              const file = pausedHostRefreshRetryFile
              pausedHostRefreshRetryFile = undefined
              scheduleHostRefreshRetry(file)
            }
          },
        })
      }
      for (const environment of Object.values(server.environments)) {
        closeHostRefreshByEnvironment.set(environment, closeHostRefresh)
      }
      const haltRefresh = (file: string) => {
        if (serverClosed) return true
        if (serverPaused) {
          pausedHostRefreshRetryFile = file
          return true
        }
        return false
      }
      const scheduleHostRefreshRetry = (file: string) => {
        if (hostRefreshRetry) return
        hostRefreshRetry = setTimeout(() => {
          hostRefreshRetry = undefined
          if (haltRefresh(file)) return
          void queueHostRefresh(file)
        }, hostRefreshRetryDelay)
        hostRefreshRetry.unref?.()
        hostRefreshRetryDelay = Math.min(hostRefreshRetryDelay * 2, maximumHostRefreshRetryDelay)
      }
      const rollbackAndRetry = async (file: string, previousArtifacts: GeneratedSourceArtifactsSnapshot) => {
        await restoreGeneratedSourceArtifacts(generatedRoot(root), previousArtifacts)
        scheduleHostRefreshRetry(file)
      }
      function queueHostRefresh(file: string) {
        if (!root || !sourceDefinitionPath(file, root, lifecycleServerDirs) || haltRefresh(file)) return
        const result = refreshQueue.then(async () => {
          if (haltRefresh(file)) return
          const previousArtifacts = await snapshotGeneratedSourceArtifacts(generatedRoot(root))
          const handlers = await prepareSources({ projectRoot: root, serverDirs: lifecycleServerDirs })
          if (haltRefresh(file)) return
          const handlerKey = await generatedHandlerKey(handlers)
          if (haltRefresh(file) || handlerKey === activeHandlerKey) return
          const listeners = [...generatedHandlersListeners].filter(listenerOptions => listenerOptions.projectRoot === root)
          for (const { listener } of listeners.filter(listenerOptions => !listenerOptions.handlesHostRestart)) {
            void Promise.resolve()
              .then(() => listener(handlers))
              .catch(error => server.config.logger.error(String(error)))
          }
          const hostRestartOwners = listeners.filter(listenerOptions => listenerOptions.handlesHostRestart)
          const listenerResults = hostRestartOwners.map(async ({ listener }) => {
            try {
              await listener(handlers)
              return true
            }
            catch (error) {
              server.config.logger.error(String(error))
              return false
            }
          })
          let ownerSettlementTimeout: ReturnType<typeof setTimeout> | undefined
          const hostRestartHandled = await Promise.race([
            Promise.all(listenerResults).then(results => results.some(Boolean)),
            Promise.any(listenerResults.map(async result => (await result) || Promise.reject())).then(() => true, () => false),
            new Promise<false>((resolve) => {
              ownerSettlementTimeout = setTimeout(() => resolve(false), hostRestartOwnerSettlementTimeout)
              ownerSettlementTimeout.unref?.()
            }),
          ])
          if (ownerSettlementTimeout) clearTimeout(ownerSettlementTimeout)
          if (serverClosed) return
          if (hostRestartOwners.length > 0 && !hostRestartHandled) {
            await rollbackAndRetry(file, previousArtifacts)
            return
          }
          if (hostRestartOwners.length === 0) {
            const previousEnvironments = server.environments
            try {
              await server.restart()
            }
            catch (error) {
              if (serverClosed) return
              await rollbackAndRetry(file, previousArtifacts)
              throw error
            }
            if (serverClosed) return
            if (server.environments === previousEnvironments) {
              await rollbackAndRetry(file, previousArtifacts)
              return
            }
          }
          activeHandlerKey = handlerKey
          clearHostRefreshRetry()
          hostRefreshRetryDelay = initialHostRefreshRetryDelay
        })
        refreshQueue = result.catch(() => {})
        void result.catch(error => server.config.logger.error(String(error)))
        return result
      }
      const refreshHost = (file: string) => {
        if (serverClosed) return
        globReload.reload(server, file)
        if (!root || !sourceDefinitionPath(file, root, lifecycleServerDirs)) return
        clearHostRefreshRetry()
        hostRefreshRetryDelay = initialHostRefreshRetryDelay
        return queueHostRefresh(file)
      }
      for (const event of ["add", "change", "unlink"] as const) server.watcher.on(event, refreshHost)
    },
    buildStart() {
      // SAFETY: SourcePluginConfig only adds ViteHub's symbol-keyed metadata to the hook config.
      return refresh(this.environment?.config as SourcePluginConfig | undefined)
    },
    buildEnd() {
      // SAFETY: buildEnd passes the Vite environment config carrying ViteHub's symbol-keyed SourcePluginConfig metadata.
      return refresh(this.environment?.config as SourcePluginConfig | undefined)
    },
    closeBundle() {
      closeHostRefreshByEnvironment.get(this.environment)?.()
      closeHostRefreshByEnvironment.delete(this.environment)
    },
  }
}
