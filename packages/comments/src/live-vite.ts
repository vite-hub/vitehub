import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { addViteHubPageToolRoutes, viteHubPageToolsBase, viteHubPageToolsIndexHtml } from "@vite-hub/internal/build/page-tools"
import { argumentExpression, objectProperties, scanModule, staticValue, unwrapExpression } from "@vite-hub/internal/build/scan-module"
import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS, workerdDependencyConfig } from "@vite-hub/internal/build/vite"
import { reportViteHubHint, startViteHubHints } from "@vite-hub/internal/hints"
import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { includedNitro } from "@vite-hub/internal/build/included-nitro"
import { ownModule } from "@vite-hub/internal/build/paths"
import { createNitroServerKit, ownAccessRouteMeta } from "@vite-hub/internal/nitro-kit"
import { viteHubPageToolsCookie, viteHubPageToolsQuery } from "@vite-hub/internal/runtime/page-tools-shared"
import { parseDatabaseLocation } from "@vite-hub/database/config"
import { readForgeBuild } from "@vite-hub/forge/build/node"
import { parseJSONC, parseTOML } from "confbox"

import { commentsDeploymentEnv } from "./deployment-env.ts"
import { commentsConsoleSection } from "./console.ts"
import { findCommentsEntry, findContentEntry } from "./entry.ts"
import { commentsErrorDiagnostics } from "./operations-core/errors.ts"
import { commentsNoticeDefinition, commentsRealtimeDefinition, commentsRoute, mountedCommentsRoute } from "./page.ts"
import { commentSendsTableNames, commentsTableNames } from "./table-names.ts"

import type { DatabaseContributionContext, DatabaseContributionEntry } from "@vite-hub/database/vite"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { NitroModule, NitroOptions } from "nitro/types"
import type { Plugin, PluginOption, UserConfig } from "vite"
import type { CommentBuild } from "./types.ts"

export { commentsConsoleSection }
export { mountedCommentsRoute } from "./page.ts"
export { findCommentsEntry } from "./entry.ts"

/** Module paths that generated files import. The `vite-hub` distribution passes its own subpaths. */
export interface CommentsImports {
  /** Exports `defineCommentsPlugin`, `createCommentsHandler`, and `viteHubPageSessionHandler`. */
  runtime: string
  siteVisitor?: string
  /** Exports `commentsRealtime`. */
  realtime: string
  /** Exports `commentsAuthSession`. */
  auth: string
  /** Exports `commentsSchema`. */
  database: string
  /** Exports `databases`, the runtime Database registry. */
  databases: string
  /** Exports `parseContentField`. */
  contentClient: string
  /** Exports `connectDatabase`, for Workers. Its `/node` subpath also opens SQLite files. */
  connect: string
  /** Exports `blob`, the Blob store that attachments go to when the app has Blob. */
  blob: string
  /** Exports `checkRateLimit`, which counts guest writes when Rate Limit counts in a shared KV store. */
  rateLimit: string
  /** `@vite-hub/webhooks`: the member endpoints that `defineComments({ send })` delivers to. */
  webhooks: string
}

/** Options of `comments()`, for apps that use Comments without `vite-hub`. */
export interface CommentsOptions {
  /**
   * Where threads are stored. Comments creates its tables there on first use, so there is no migration.
   *
   * - Not set: `DATABASE_URL`, else `TURSO_DATABASE_URL`, else the Cloudflare D1 binding `DB`, read at runtime.
   * - `"d1:COMMENTS"`: the Cloudflare D1 binding `COMMENTS`. Comments adds it to the Wrangler config.
   * - `"env:COMMENTS_DATABASE_URL"`: the libSQL URL in that variable, with its token in `COMMENTS_AUTH_TOKEN`.
   * - `"file:./data/comments.sqlite"`: a SQLite file on Node, relative to the server's working directory.
   *
   * The development server uses `.vitehub/data/comments.sqlite`, unless `database` is a file or a set variable. Under a
   * Nitro Cloudflare preset, it runs in workerd, which cannot open that file, so it uses a local D1 binding `COMMENTS`
   * instead, unless `database` names another location. An unset `env:` variable falls back to that local D1 database.
   */
  database?: string
}

/** The storage of a `comments()` build: where to connect, the file to use without a connection, and whether it needs Node. */
export interface StandaloneDatabase {
  where?: string
  fallback?: string
  node: boolean
}

export interface CommentsVitePluginOptions {
  /**
   * `true` turns Comments on without `server/comments.ts`, with the default `defineComments()`. `vitehub({ comments })`
   * sets it. Default: Comments is on when the app has the file.
   */
  enabled?: boolean
  /** Whether the app configures ViteHub Auth, so Comments reads its session. Default `false`. */
  auth?: boolean
  imports?: Partial<CommentsImports>
  /**
   * Comments without `vite-hub`, as `comments()` sets it: it turns on without `server/comments.ts`, keeps threads in a
   * SQLite file that it opens itself, and signs people in with GitHub.
   */
  standalone?: CommentsOptions
  /** The Database Definition that receives the tables. Default: `defineComments({ database })`, else the default or only Database. */
  database?: string
  /** SQL dialect of that Database. `postgresql` uses the Postgres tables. Default `sqlite`: SQLite, libSQL, and D1. */
  dialect?: "postgresql" | "sqlite"
  /** Store attachments in the app's Blob store. Default `false`: uploads need `defineComments({ storeAttachment })`. */
  blob?: boolean
  /**
   * `false` leaves the overlay out: no `comments` page tool. The API, the operations, and the Console stay.
   * `{ presence: false }` keeps the overlay without its faces and cursors, for an app that shows its own presence.
   */
  overlay?: false | { presence?: false }
  /**
   * ViteHub Rate Limit counts in a KV store that every server process shares: count the guest writes of
   * `defineComments({ rateLimit })` there too. Default `false`: each process counts in its memory.
   */
  rateLimit?: boolean
  /**
   * More segments of the Comments pill, such as the **Console** segment of `vite-hub`. The generated Nitro plugin
   * imports `export` from `module` and calls it with the Nitro app and `{ base, development, ...options }`, before it
   * installs the pill. With `overlay: false`, the app has no pill and calls none of them.
   */
  pillSegments?: readonly CommentsPillSegment[]
}

/** A segment of the Comments pill that another package adds. See `CommentsVitePluginOptions.pillSegments`. */
export interface CommentsPillSegment {
  /** The file or package path of the module that exports the install function. */
  module: string
  /** The name of the install function. */
  export: string
  /** JSON options that the install function gets with `base` and `development`. */
  options?: Readonly<Record<string, string | number | boolean>>
}

export interface CommentsRealtimeContributionContext {
  driver: "cloudflare" | "memory"
  directory: string
  projectRoot: string
  serverDirs?: string[]
}

/** The names and source files resolved by Nuxt's component scanner. */
export interface CommentsComponent {
  pascalName: string
  filePath: string
}

export type CommentsVitePlugin = Plugin & {
  nitro?: NitroModule
  api: {
    /** The variables that Comments reads on the deployed host. See `commentsDeploymentEnv()`. */
    deploymentEnv: DeploymentEnvContribution
    /** Supplies Nuxt's effective component names, and refreshes the generated map after a rescan. */
    setComponents(components: readonly CommentsComponent[]): Promise<void>
    /**
     * The `comments` Realtime Definition of the page presence rooms, for `hubRealtime({ contribute })`. Realtime calls
     * it only when the host has a room authority; without one, pages show comments without presence.
     */
    contributeRealtime(context: CommentsRealtimeContributionContext): Promise<{ definitions: Array<{ handler: string, name: string }> } | undefined>
  }
  vitehub: ViteHubInspectionPluginMetadata & {
    databases: (context: DatabaseContributionContext) => Promise<DatabaseContributionEntry[]>
    /** Turns on the member endpoints of Webhooks while `defineComments({ send })` is on. */
    webhooks: (context: { root?: string, projectRoot?: string, serverDirs?: readonly string[] }) => Promise<{ memberEndpoints: true, reason: string } | undefined>
  }
}

const defaultImports: CommentsImports = {
  runtime: "@vite-hub/comments/runtime",
  realtime: "@vite-hub/comments/realtime",
  auth: "@vite-hub/comments/runtime/auth",
  database: "@vite-hub/comments/database",
  databases: "@vite-hub/database/runtime/registry",
  contentClient: "@vite-hub/content/client",
  connect: "@vite-hub/comments/runtime/connect",
  blob: "@vite-hub/blob",
  rateLimit: "@vite-hub/rate-limit",
  webhooks: "@vite-hub/webhooks",
}

type DefinitionProperties = ReturnType<typeof objectProperties>

function literalProperties(options: Parameters<typeof objectProperties>[0]): DefinitionProperties {
  return objectProperties(options).flatMap((property) => {
    if (property.node.type !== "SpreadElement") return [property]
    const spread = unwrapExpression(property.node.argument)
    return spread.type === "ObjectExpression" ? literalProperties(spread) : [property]
  })
}

async function readDefinitionProperties(file: string): Promise<DefinitionProperties | undefined> {
  const source = await readFile(file, "utf8").catch(() => "")
  const module = scanModule(source, file)
  if (module.errors.length) return
  const bindings = new Set<string>()
  const factories = new Set(["defineComments"])
  let defaultCall: ReturnType<typeof unwrapExpression> | undefined
  let hasNamedExport = false
  for (const statement of module.program.body) {
    if (statement.type === "ImportDeclaration" && statement.importKind !== "type" && ["vite-hub/comments", "@vite-hub/comments"].includes(statement.source.value)) {
      for (const specifier of statement.specifiers) {
        if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
        const name = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
        if (name === "defineComments") factories.add(specifier.local.name)
      }
    }
    // `export default defineComments({ … })`, or `export default comments`.
    if (statement.type === "ExportDefaultDeclaration") {
      const value = unwrapExpression(statement.declaration as Parameters<typeof unwrapExpression>[0])
      defaultCall = value
      continue
    }
    if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue
    if (statement.declaration?.type === "VariableDeclaration") {
      for (const declaration of statement.declaration.declarations) {
        if (declaration.id.type === "Identifier" && declaration.id.name === "comments") {
          hasNamedExport = true
          bindings.add(declaration.id.name)
        }
      }
    }
    for (const specifier of statement.specifiers) {
      const name = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value
      if (name === "comments" && specifier.exportKind !== "type") {
        hasNamedExport = true
        if (!statement.source && specifier.local.type === "Identifier") bindings.add(specifier.local.name)
      }
    }
  }
  const propertiesOf = (call: ReturnType<typeof unwrapExpression>): DefinitionProperties | undefined => {
    if (call.type !== "CallExpression" || call.callee.type !== "Identifier" || !factories.has(call.callee.name)) return
    if (call.arguments.length === 0) return []
    const options = argumentExpression(call.arguments[0])
    return options?.type === "ObjectExpression" ? literalProperties(options) : undefined
  }
  if (!hasNamedExport && defaultCall) {
    if (defaultCall.type !== "Identifier") return propertiesOf(defaultCall)
    bindings.add(defaultCall.name)
  }
  for (const statement of module.program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type !== "VariableDeclaration") continue
    for (const binding of declaration.declarations) {
      if (binding.id.type !== "Identifier" || !bindings.has(binding.id.name) || !binding.init) continue
      return propertiesOf(unwrapExpression(binding.init))
    }
  }
}

function lastProperty(properties: DefinitionProperties, key: string): { value: unknown } | null | undefined {
  const last = properties.findLastIndex(property => property.key === key)
  if (last === -1) return undefined
  const property = properties[last]!
  if (properties.slice(last + 1).some(later => later.key === undefined)) return null
  if (property.node.type !== "Property" || property.node.kind !== "init" || property.node.method || !property.value) return null
  return { value: staticValue(property.value) }
}

/**
 * The Database name in `defineComments({ database: "name" })`, read without running the file. Undefined means the
 * default or only Database.
 */
export async function readCommentsDatabase(file: string): Promise<string | undefined> {
  const properties = await readDefinitionProperties(file)
  if (!properties) return
  const found = lastProperty(properties, "database")
  if (found === undefined) return
  if (found === null || (found.value !== undefined && typeof found.value !== "string")) throw commentsErrorDiagnostics.COMMENTS_B0004({ file })
  return typeof found.value === "string" ? found.value : undefined
}

/**
 * Whether `defineComments({ send })` turns Send on, read without running the file: Send is on unless `send` is missing
 * or `false`. A value known only at runtime counts as on, so the build adds the tables and the member endpoints.
 */
export async function readCommentsSend(file: string): Promise<boolean> {
  const properties = await readDefinitionProperties(file)
  if (!properties) return true
  const found = lastProperty(properties, "send")
  if (found === undefined) return properties.some(property => property.key === undefined)
  return found === null || (found.value !== false && found.value !== undefined && found.value !== null)
}

/** A directory of prebuilt browser scripts in this package. */
function builtDirectory(name: "overlay" | "page"): string {
  const here = dirname(fileURLToPath(import.meta.url))
  // Built: dist/vite.js next to dist/<name>. From source in tests, use the built copy.
  return here.endsWith("src") ? resolve(here, `../dist/${name}`) : resolve(here, name)
}

/** The directory of the prebuilt overlay script in this package. */
export function commentsOverlayDirectory(): string {
  return builtDirectory("overlay")
}

export { githubRepository } from "@vite-hub/forge/build/node"

/**
 * The build of the app, from the CI or host, else from Git: the commit and branch, the GitHub repository, and the pull
 * request when the host names it. Empty outside a Git checkout. Forge's `readForgeBuild` reads it.
 */
export function readCommentsBuild(root: string, env: Record<string, string | undefined> = process.env): Promise<CommentBuild> {
  return readForgeBuild(root, env)
}

const skippedDirectories = new Set(["node_modules", "dist", "coverage", "public"])

/**
 * The names that a production build may give the component of a `.vue` file: its file name, which `<script setup>`
 * uses; under `pages/`, the Nuxt route name, such as `blog-id` for `pages/blog/[id].vue`.
 * Nuxt component names come from its resolved registry rather than a path heuristic.
 */
export function componentNames(file: string): string[] {
  const names = new Set([basename(file, ".vue")])
  const parts = file.replace(/\.vue$/, "").split("/")
  const pages = parts.lastIndexOf("pages")
  if (pages !== -1) {
    const route = parts.slice(pages + 1).filter(part => part !== "index" && !/^\(.*\)$/.test(part)).map(part => part.replace(/[[\].]/g, "")).join("-")
    names.add(route || "index")
  }
  return [...names]
}

/**
 * The Vue files of a project by component name, relative to the project root. `<script setup>` components carry the
 * name of their file in production builds, so the name finds the file. It skips dot directories and build output.
 */
export async function readCommentsComponents(root: string, limit = 5000, resolvedComponents: readonly CommentsComponent[] = []): Promise<Record<string, string[]>> {
  const components: Record<string, string[]> = Object.create(null)
  let count = 0
  async function walk(directory: string, depth: number): Promise<void> {
    if (depth > 12 || count >= limit) return
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith(".") || skippedDirectories.has(entry.name)) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await walk(path, depth + 1)
      else if (entry.isFile() && entry.name.endsWith(".vue") && count < limit) {
        count++
        const file = relative(root, path).split(sep).join("/")
        for (const name of componentNames(file)) {
          const files = components[name] ??= []
          if (!files.includes(file)) files.push(file)
        }
      }
    }
  }
  await walk(root, 0)
  const resolvedNames: Record<string, string[]> = Object.create(null)
  for (const component of resolvedComponents) {
    const file = relative(root, component.filePath).split(sep).join("/")
    // Nuxt's registry also includes library components and generated placeholders, which are not project sources.
    if (!file.endsWith(".vue") || file.split("/").some(part => part !== ".." && (part.startsWith(".") || skippedDirectories.has(part)))) continue
    const files = resolvedNames[component.pascalName] ??= []
    if (!files.includes(file)) files.push(file)
  }
  // A resolved name wins over ambiguous filename fallbacks.
  Object.assign(components, resolvedNames)
  return components
}

const version = "4"

/** Generated lines that read the definition of `server/comments.ts`: its `comments` export, else its default export. */
function definitionLines(definition: string, runtime: string): string[] {
  return [
    `import * as definitionModule from ${JSON.stringify(pathToFileURL(definition).href)}`,
    `import { commentsDefinitionOf } from ${JSON.stringify(runtime)}`,
    `const comments = commentsDefinitionOf(definitionModule, ${JSON.stringify(definition)})`,
  ]
}

/** Generated session reader: the ViteHub Auth user of a request. */
function sessionLines(options: CommentsVitePluginOptions, imports: CommentsImports): { imports: string[], value: string } {
  return options.auth
    ? { imports: [`import { commentsAuthSession } from ${JSON.stringify(imports.auth)}`], value: "commentsAuthSession" }
    : { imports: [], value: "undefined" }
}

/** The session reader of presence and MCP: the Auth user, else `githubLogin`, the person signed in with GitHub. */
function sessionWithGitHubLines(options: CommentsVitePluginOptions, imports: CommentsImports, repository?: string, base?: string): { imports: string[], value: string, githubLogin?: true } {
  if (options.auth) return sessionLines(options, imports)
  const route = mountedCommentsRoute(base)
  return {
    imports: [
      `import { createCommentsGitHubLogin } from ${JSON.stringify(imports.runtime)}`,
      `const githubLogin = createCommentsGitHubLogin(${JSON.stringify({ ...(repository ? { repository } : {}), ...(route !== commentsRoute ? { basePath: `${route}/auth` } : {}) })})`,
    ],
    value: "undefined",
    githubLogin: true,
  }
}

export function renderCommentsHandler(input: { definition: string, content?: string, session: CommentsVitePluginOptions, realtime: boolean, imports: CommentsImports, build?: CommentBuild, base?: string }): string {
  const session = sessionLines(input.session, input.imports)
  const route = mountedCommentsRoute(input.base)
  // An app without Auth gets Sign in with GitHub, which works once the server has an OAuth client.
  const githubLogin = !input.session.auth
  return [
    `import { createCommentsHandler${githubLogin ? ", createCommentsGitHubLogin" : ""} } from ${JSON.stringify(input.imports.runtime)}`,
    `import components from "./components.mjs"`,
    ...definitionLines(input.definition, input.imports.runtime),
    ...session.imports,
    ...(input.content
      ? [
          `import * as contentModule from ${JSON.stringify(pathToFileURL(input.content).href)}`,
          `import { parseContentField } from ${JSON.stringify(input.imports.contentClient)}`,
        ]
      : []),
    "",
    "export default createCommentsHandler({",
    "  comments,",
    `  session: ${session.value},`,
    ...(githubLogin ? [`  githubLogin: createCommentsGitHubLogin(${JSON.stringify({ ...(input.build?.repository ? { repository: input.build.repository } : {}), ...(route !== commentsRoute ? { basePath: `${route}/auth` } : {}) })}),`] : []),
    ...(input.content ? ["  content: contentModule.default ? { runtime: contentModule.default, parseField: parseContentField } : undefined,"] : []),
    `  realtime: ${input.realtime},`,
    ...(input.session.overlay && input.session.overlay.presence === false ? ["  presence: false,"] : []),
    `  build: ${JSON.stringify(input.build ?? {})},`,
    "  components,",
    "})",
    "",
  ].join("\n")
}

export function renderCommentsPlugin(input: { definition: string, database?: string, session?: CommentsVitePluginOptions, imports: CommentsImports, standalone?: StandaloneDatabase, development?: boolean, build?: CommentBuild, base?: string, send?: boolean, realtime?: boolean }): string {
  const session = sessionWithGitHubLines(input.session ?? {}, input.imports, input.build?.repository, input.base)
  const postgres = input.session?.dialect === "postgresql"
  const overlay = input.session?.overlay === false ? "false" : JSON.stringify(`${commentsRoute}/assets/overlay.js?v=${version}`)
  const segments = pillSegmentLines(input.session?.overlay === false ? [] : input.session?.pillSegments ?? [])
  const realtime = input.realtime ? `realtime: () => import(${JSON.stringify(input.imports.realtime)})` : undefined
  const siteVisitor = input.session?.overlay === false && input.imports.siteVisitor
    ? `siteVisitor: async (request) => (await import(${JSON.stringify(input.imports.siteVisitor)})).readConsoleSiteVisitor(request, ${JSON.stringify(input.base ?? "")}, ${input.development === true})`
    : undefined
  if (input.standalone) {
    const { where, fallback, node } = input.standalone
    const options = [`name: "comments"`, ...(fallback ? [`fallback: ${JSON.stringify(fallback)}`] : [])]

    return [
      `import { defineCommentsPlugin } from ${JSON.stringify(input.imports.runtime)}`,
      // A Worker build imports no node:sqlite.
      `import { connectDatabase } from ${JSON.stringify(node ? `${input.imports.connect}/node` : input.imports.connect)}`,
      ...definitionLines(input.definition, input.imports.runtime),
      ...session.imports,
      ...segments.imports,
      "",
      `const database = () => connectDatabase(${where === undefined ? "undefined" : JSON.stringify(where)}, { ${options.join(", ")} })`,
      "",
      // Comments opened this database itself, so it creates and migrates its tables before the first query.
      `export default defineCommentsPlugin({ comments, database, schema: "comments", session: ${session.value}, ${session.githubLogin ? "githubLogin, " : ""}development: ${input.development === true}, overlay: ${overlay}, base: ${JSON.stringify(input.base ?? "")}${realtime ? `, ${realtime}` : ""}${segments.value ? `, pillSegments: ${segments.value}` : ""} })`,
      "",
    ].join("\n")
  }

  return [
    `import { defineCommentsPlugin, selectCommentsDatabase } from ${JSON.stringify(input.imports.runtime)}`,
    ...definitionLines(input.definition, input.imports.runtime),
    ...session.imports,
    ...segments.imports,
    "",
    // The Database registry imports the app's schema and drizzle-orm, so it loads on the first Comments call.
    `const database = async () => selectCommentsDatabase((await import(${JSON.stringify(input.imports.databases)})).databases${input.database ? `, ${JSON.stringify(input.database)}` : ""})`,
    "",
    // With Auth, `@` suggests the users of Auth.
    ...(input.session?.auth ? [`import { commentsAuthUsers } from ${JSON.stringify(input.imports.auth)}`] : []),
    ...(input.session?.blob ? [`import { blob } from ${JSON.stringify(input.imports.blob)}`] : []),
    ...(input.session?.rateLimit ? [`import { checkRateLimit } from ${JSON.stringify(input.imports.rateLimit)}`] : []),
    ...(postgres ? [`import { commentsPostgresSchema as schema } from ${JSON.stringify(`${input.imports.database}/postgres`)}`] : []),
    `export default defineCommentsPlugin({ ${[
      "comments",
      "database",
      `session: ${session.value}`,
      ...(session.githubLogin ? ["githubLogin"] : []),
      ...(input.session?.auth ? ["users: commentsAuthUsers"] : []),
      ...(input.session?.blob ? ["attachments: blob"] : []),
      ...(input.session?.rateLimit ? ["rateLimit: checkRateLimit"] : []),
      ...(postgres ? ["dialect: \"postgresql\"", "tables: { commentCounters: schema.vitehubCommentCounters, commentMessages: schema.vitehubCommentMessages, commentThreads: schema.vitehubCommentThreads, commentForge: schema.vitehubCommentForge }"] : []),
      ...(input.send ? [`webhooks: () => import(${JSON.stringify(input.imports.webhooks)})`] : []),
      ...(realtime ? [realtime] : []),
      `development: ${input.development === true}`,
      `overlay: ${overlay}`,
      `base: ${JSON.stringify(input.base ?? "")}`,
      ...(siteVisitor ? [siteVisitor] : []),
      ...(segments.value ? [`pillSegments: ${segments.value}`] : []),
    ].join(", ")} })`,
    "",
  ].join("\n")
}

function pillSegmentLines(segments: readonly CommentsPillSegment[]): { imports: string[], value?: string } {
  if (!segments.length) return { imports: [] }
  return {
    imports: segments.map((segment, index) => `import { ${segment.export} as pillSegment${index} } from ${JSON.stringify(segment.module)}`),
    value: `[${segments.map((segment, index) => `(nitroApp, context) => pillSegment${index}(nitroApp, { ...context, ...${JSON.stringify(segment.options ?? {})} })`).join(", ")}]`,
  }
}

/** The generated directory of Comments in a project. */
function generatedDirectory(projectRoot: string): string {
  return resolve(projectRoot, ".vitehub/nitro/comments")
}

/** `server/comments.ts` for an app without one: Comments with its defaults. */
async function writeDefaultDefinition(directory: string, imports: CommentsImports): Promise<string> {
  const file = join(directory, "definition.mjs")
  const index = imports.runtime.replace(/\/runtime$/, "")
  await mkdir(directory, { recursive: true })
  await writeFile(file, [
    `import { defineComments } from ${JSON.stringify(index)}`,
    "",
    "// Add `server/comments.ts` to choose who may comment, notify people, or post to pull requests.",
    "export const comments = defineComments()",
    "",
  ].join("\n"))
  return file
}

/**
 * The storage of `comments()`. A build connects to the `database` option, else to what it finds at runtime. The
 * development server uses `.vitehub/data/comments.sqlite`, unless the option is a file, or a variable that is set. In
 * workerd, which cannot open files, it uses the option, else a D1 binding that Miniflare keeps in `.wrangler/state`.
 */
async function standaloneDatabase(projectRoot: string, options: CommentsOptions, command: "build" | "serve", workerd: boolean): Promise<StandaloneDatabase> {
  const where = options.database || undefined
  // Reject static SQLite locations before generating a Node connector for workerd development.
  const location = parseDatabaseLocation(where, "comments", { node: command !== "serve" || !workerd })
  if (command !== "serve") return { ...(where ? { where } : {}), node: location.kind === "file" }
  if (location.kind === "file") return { where, node: true }
  if (workerd) return { where: where ?? "d1:COMMENTS", ...(location.kind === "env" ? { fallback: "d1:COMMENTS" } : {}), node: false }
  const data = resolve(projectRoot, ".vitehub/data")
  await mkdir(data, { recursive: true })
  // Threads written on this computer stay out of Git.
  await writeFile(join(data, ".gitignore"), "*\n", { flag: "wx" }).catch(() => {})
  const file = `file:${join(data, "comments.sqlite")}`
  // Without a location, the development server keeps threads local instead of writing to the app's database.
  return where?.startsWith("env:") ? { where, fallback: file, node: true } : { where: file, node: true }
}

/**
 * Adds the D1 binding of `database: "d1:NAME"` to the Wrangler config of the build, unless the app's Wrangler file has
 * it. Without an id, `wrangler deploy` creates the database.
 */
async function addD1Binding(projectRoot: string, nitro: NitroOptions, where: string | undefined): Promise<void> {
  if (!where?.startsWith("d1:")) return
  const binding = where.slice(3)
  for (const file of ["wrangler.jsonc", "wrangler.json", "wrangler.toml"]) {
    const source = await readFile(join(projectRoot, file), "utf8").catch(() => "")
    if (!source) continue
    const config = file.endsWith(".toml") ? parseTOML(source) : parseJSONC(source, { allowTrailingComma: true })
    if (config === null || typeof config !== "object") continue
    const entries: unknown = Reflect.get(config, "d1_databases")
    if (Array.isArray(entries) && entries.some(entry => entry !== null && typeof entry === "object" && Reflect.get(entry, "binding") === binding)) return
  }
  const cloudflare = nitro.cloudflare ?? {}
  const wrangler = cloudflare.wrangler ?? {}
  const bindings = wrangler.d1_databases ?? []
  if (bindings.some(entry => entry.binding === binding)) return
  nitro.cloudflare = { ...cloudflare, wrangler: { ...wrangler, d1_databases: [...bindings, { binding, database_name: "comments" }] } }
}

/** Whether `vite-hub` is in the app, so Comments runs through `vitehub()` and not `comments()`. */
function hasViteHubComments(config: UserConfig): boolean {
  const find = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(find)
    if (value === null || typeof value !== "object") return false
    const name = Reflect.get(value, "name")
    return name === "@vite-hub/comments/vite" || name === "vite-hub/comments-off"
  }
  return find(config.plugins)
}

/**
 * Comments for any Vite app, without `vite-hub`: the comment overlay on every page with `?vitehub`, threads in a
 * SQLite file, and Sign in with GitHub. It adds Nitro, the server, unless the app has it. Next to `vitehub()` it fails
 * with `COMMENTS_B0003`, because `vitehub({ comments })` and `server/comments.ts` turn Comments on there.
 */
export function comments(options: CommentsOptions = {}): PluginOption[] {
  const plugin = hubComments({ standalone: options })
  plugin.apply = (config) => {
    if (hasViteHubComments(config)) throw commentsErrorDiagnostics.COMMENTS_B0003()
    return true
  }
  return [plugin, ...includedNitro({ unless: hasViteHubComments })]
}

export default comments

/**
 * Comments build integration. When the app has `server/comments.ts`, it serves the Comments API at
 * `/_vitehub/comments/**`, installs the runtime with its Database, adds the tables to that Database, serves the
 * overlay script, and adds it to pages in comment mode. `enabled: true` does the same without the file, with the default
 * `defineComments()`. Other apps without the file are unaffected.
 */
export function hubComments(options: CommentsVitePluginOptions = {}): CommentsVitePlugin {
  const imports: CommentsImports = { ...defaultImports, ...options.imports }
  let projectRoot: string | undefined
  let serverDirs: string[] | undefined
  let realtime = false
  let resolvedComponents: readonly CommentsComponent[] = []
  let componentsFile: string | undefined
  let route = commentsRoute
  let appBase = ""
  let development = false
  const discover = () => findCommentsEntry(projectRoot ?? process.cwd(), serverDirs)
  // Without `vite-hub`, or with `vitehub({ comments })`, Comments is on without `server/comments.ts`.
  const onWithoutFile = Boolean(options.standalone || options.enabled)
  const enabled = () => onWithoutFile || Boolean(discover())
  /** `server/comments.ts`, else the default definition when Comments is on without it. */
  const definitionOf = async (root: string, dirs: readonly string[] | undefined): Promise<string | undefined> =>
    findCommentsEntry(root, dirs?.slice()) ?? (onWithoutFile ? await writeDefaultDefinition(generatedDirectory(root), imports) : undefined)
  async function writeComponents(): Promise<void> {
    if (!projectRoot || !componentsFile) return
    const components = await readCommentsComponents(projectRoot, 5000, resolvedComponents)
    await writeFile(componentsFile, `export default JSON.parse(${JSON.stringify(JSON.stringify(components))})\n`)
  }

  const integration: CommentsVitePlugin = {
    name: options.standalone ? "@vite-hub/comments" : "@vite-hub/comments/vite",
    configEnvironment: options.standalone ? { order: "post", handler: workerdDependencyConfig } : undefined,
    // Nitro installs modules in Vite's `config` hook, before the hints of the build start, so the hint is reported here.
    configResolved: options.standalone ? (config) => {
      startViteHubHints(config)
      if (/[?&]authToken=/.test(options.standalone?.database ?? "")) reportViteHubHint(config, commentsErrorDiagnostics.COMMENTS_DATABASE_TOKEN_IN_BUILD())
    } : undefined,
    nitro: options.standalone ? {
      async setup(nitro) {
        if (!projectRoot || !options.standalone) return
        // Nitro has resolved plugin options, config files and preset defaults before installing modules.
        const runner = nitro.options.devServer.runner || process.env.NITRO_DEV_RUNNER || "node-worker"
        const standalone = await standaloneDatabase(projectRoot, options.standalone, nitro.options.dev ? "serve" : "build", runner === "miniflare")
        // Production variables may name files, so the resolved runtime selects the connector.
        if (!nitro.options.dev) {
          parseDatabaseLocation(standalone.where, "comments", { node: nitro.options.node })
          standalone.node = nitro.options.node
        }
        const directory = generatedDirectory(projectRoot)
        const definition = discover() ?? join(directory, "definition.mjs")
        const build = await readCommentsBuild(projectRoot)
        await writeFile(join(directory, "plugin.mjs"), renderCommentsPlugin({ definition, session: options, imports, build, base: appBase, standalone, development, realtime }))
        await addD1Binding(projectRoot, nitro.options, standalone.where)
        await addD1Binding(projectRoot, nitro.options, standalone.fallback)
      },
    } : undefined,
    api: {
      deploymentEnv: context => enabled() ? commentsDeploymentEnv(options, context) : [],
      async setComponents(components) {
        resolvedComponents = components
        await writeComponents()
      },
      async contributeRealtime(context) {
        const definition = await definitionOf(context.projectRoot, context.serverDirs)
        if (!definition) return
        realtime = true
        const file = join(context.directory, "comments.mjs")
        const notices = join(context.directory, "comments-notices.mjs")
        const { repository } = await readCommentsBuild(context.projectRoot)
        const session = sessionWithGitHubLines(options, imports, repository, appBase)
        await mkdir(context.directory, { recursive: true })
        const importsAndDefinition = [
          `import { commentsRealtime } from ${JSON.stringify(imports.realtime)}`,
          ...definitionLines(definition, imports.runtime),
          ...session.imports,
          "",
        ]
        const sessionOptions = `{ session: ${session.value}${session.githubLogin ? ", githubLogin" : ""} }`
        await Promise.all([
          writeFile(file, [...importsAndDefinition, `export default commentsRealtime(comments, ${sessionOptions})`, ""].join("\n")),
          writeFile(notices, [...importsAndDefinition, `export default commentsRealtime(comments, ${sessionOptions}, "notices")`, ""].join("\n")),
        ])
        return { definitions: [{ handler: file, name: commentsRealtimeDefinition }, { handler: notices, name: commentsNoticeDefinition }] }
      },
    },
    vitehub: {
      inspect: () => ({
        definitions: [{
          kind: "comments",
          label: "Comments",
          list: () => {
            if (!enabled()) return []
            const definition = discover() ?? join(generatedDirectory(projectRoot ?? process.cwd()), "definition.mjs")
            return [{
              fields: [
                { label: "Route", value: `${route}/**` },
                { label: "Presence", value: realtime ? `Realtime Definition "${commentsRealtimeDefinition}"` : "off: the host has no Realtime authority" },
                { label: "Page tool", value: `?${viteHubPageToolsQuery} or the ${viteHubPageToolsCookie} cookie, for people that authorize allows to read` },
              ],
              file: relativeDefinitionFile(projectRoot ?? process.cwd(), definition),
              name: "comments",
              source: "server-comments",
            }]
          },
        }],
      }),
      async databases(context) {
        if (options.standalone) return []
        const root = projectRoot ?? context.projectRoot ?? context.rootDir ?? context.root ?? process.cwd()
        const definition = findCommentsEntry(root, serverDirs ?? context.serverDirs?.slice())
        if (!definition && !options.enabled) return []
        const database = options.database ?? (definition ? await readCommentsDatabase(definition) : undefined)
        const postgres = options.dialect === "postgresql"
        const send = !postgres && definition !== undefined && await readCommentsSend(definition)
        return [{
          ...(database ? { database } : {}),
          definition: postgres ? { export: "commentsPostgresSchema", module: `${imports.database}/postgres` } : { export: "commentsSchema", module: imports.database },
          dialect: postgres ? "postgresql" : "sqlite",
          tables: commentsTableNames,
          name: "comments",
          reason: definition ? "Stores the comment threads of `server/comments.ts`." : "Stores the comment threads of `vitehub({ comments })`.",
        }, ...send
          ? [{
              ...(database ? { database } : {}),
              definition: { export: "commentSendsSchema", module: imports.database },
              dialect: "sqlite" as const,
              tables: commentSendsTableNames,
              name: "comment-sends",
              reason: "Keeps the sends and setup codes of `defineComments({ send })`.",
            }]
          : []]
      },
      async webhooks(context) {
        if (options.standalone) return undefined
        const root = projectRoot ?? context.projectRoot ?? context.root ?? process.cwd()
        const definition = findCommentsEntry(root, serverDirs ?? context.serverDirs?.slice())
        return definition && await readCommentsSend(definition) ? { memberEndpoints: true, reason: "Send hands each member's waiting comments to their own agent." } : undefined
      },
    },
    // `vitehub()` adds this plugin after Realtime, so Realtime's contribution says whether presence runs.
    enforce: "pre",
    config: {
      async handler(config, env) {
        development = env.command === "serve" && !env.isPreview
        // SAFETY: Vite passes its user config with ViteHub's shared keys attached.
        const viteConfig = config as UserConfig & { [VITEHUB_PROJECT_ROOT]?: string, [VITEHUB_SERVER_DIRS]?: string[] }
        const { base, mount } = viteHubPageToolsBase(config)
        appBase = base
        route = mountedCommentsRoute(base)
        projectRoot = viteConfig[VITEHUB_PROJECT_ROOT] ? resolve(viteConfig[VITEHUB_PROJECT_ROOT]) : resolveViteHubProjectRoot(resolve(config.root || process.cwd()))
        serverDirs = viteConfig[VITEHUB_SERVER_DIRS]?.slice()
        const directory = generatedDirectory(projectRoot)
        if (!enabled()) {
          componentsFile = undefined
          await rm(directory, { force: true, recursive: true })
          return
        }
        config.define = { ...config.define, __VITEHUB_APP_BASE_URL__: JSON.stringify(`${base}/`) }
        await mkdir(directory, { recursive: true })
        const definition = discover() ?? await writeDefaultDefinition(directory, imports)
        const handler = join(directory, "handler.mjs")
        const plugin = join(directory, "plugin.mjs")
        const pageToolsRoute = join(directory, "page-tools-route.mjs")
        componentsFile = join(directory, "components.mjs")
        const build = await readCommentsBuild(projectRoot)
        const pluginInput = { definition, database: options.database ?? await readCommentsDatabase(definition), session: options, imports, build, base, development, realtime, send: !options.standalone && await readCommentsSend(definition) }
        await Promise.all([
          writeFile(handler, renderCommentsHandler({ definition, content: findContentEntry(projectRoot, serverDirs), session: options, realtime, imports, build, base })),
          writeComponents(),
          // Standalone storage waits for Nitro's resolved dev runner in the module setup above.
          options.standalone ? undefined : writeFile(plugin, renderCommentsPlugin(pluginInput)),
          writeFile(pageToolsRoute, `export { viteHubPageSessionHandler as default } from ${JSON.stringify(imports.runtime)}\n`),
        ])
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        // The handler imports server/content.ts and its Markdown renderer, so load it on the first Comments request.
        // Every Comments route checks the `authorize` policy of `defineComments()`.
        kit.addHandler({ handler, lazy: true, meta: { ...ownAccessRouteMeta }, route: `${mount}${commentsRoute}/**` })
        kit.addPlugin(ownModule(import.meta.url, "runtime/client-request-plugin"), "start")
        kit.addPlugin(plugin)
        addViteHubPageToolRoutes(kit, { handler: pageToolsRoute, loader: builtDirectory("page"), mount })
        const nitro = kit.config
        // Nuxt forwards Nitro config without loading Vite's plugin.nitro convention.
        if (integration.nitro) {
          const modules = Array.isArray(nitro.modules) ? [...nitro.modules] : []
          if (!modules.includes(configNitroModule)) modules.push(configNitroModule)
          nitro.modules = modules
        }
        const assets = Array.isArray(nitro.publicAssets) ? [...nitro.publicAssets] : []
        const overlay = commentsOverlayDirectory()
        if (!assets.some(asset => Object(asset) === asset && Reflect.get(Object(asset), "dir") === overlay)) {
          assets.push({ baseURL: `${mount}${commentsRoute}/assets`, dir: overlay, maxAge: 300 })
        }
        nitro.publicAssets = assets
        Reflect.set(config, "nitro", nitro)
      },
    },
    // The shared marker lets Comments and the Console add one SPA loader together.
    transformIndexHtml(html) {
      return enabled() ? viteHubPageToolsIndexHtml(html, appBase) : undefined
    },
  }
  const configNitroModule: NitroModule = {
    setup(nitro) {
      const setup = integration.nitro?.setup
      if (!setup) return
      // Nitro's Vite plugin appends this module in plugin order. Let it run there, after preceding plugin modules.
      // Nitro copies module objects during config resolution and identifies them by their setup function.
      const discovered = nitro.options.modules?.some(module => typeof module === "object" && "setup" in module && module.setup === setup)
      if (!discovered) return setup(nitro)
    },
  }
  return integration
}
