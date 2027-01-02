import { rm, stat } from "node:fs/promises"
import { dirname, resolve } from "node:path"

import { resolveViteHubProjectRoot, viteHubGeneratedCodeRoot, viteHubGeneratedOwner, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { contentStoreDefaultWorkspace, contentStoreTypeOf } from "@vite-hub/content/store"
import { findContentEntry } from "@vite-hub/source/vite"
import { parseAst } from "vite"

import {
  cmsRequirementError,
  cmsStoreSync,
  cmsWorkspaceExport,
  readCmsStoreUsageFile,
  renderCmsWorkspaceModule,
  resolveCmsStorePlan,
  usesCmsStoreSync,
} from "./build.ts"
import { createCmsCliContributor } from "./cli.ts"

import type { CollectedDatabaseContributions, DatabaseContributionContext, DatabaseContributionFactory, DBVitePlugin } from "@vite-hub/database/vite"
import type { ViteHubCliPluginMetadata } from "@vite-hub/internal/cli"
import type { ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { WorkspaceContributionContext, WorkspaceContributionFactory } from "@vite-hub/workspace/vite"
import type { Plugin, ResolvedConfig, UserConfig } from "vite"
import type { CmsStorePlan, CmsWorkspaceImports } from "./build.ts"

export { readCmsStoreUsage, renderCmsWorkspaceModule, resolveCmsStorePlan } from "./build.ts"
export type { CmsDatabaseChoices, CmsGitHubPlan, CmsStorePlan, CmsStoreUsage, CmsWorkspaceImports } from "./build.ts"

export { createCmsCliContributor } from "./cli.ts"

export const CMS_VITE_PLUGIN_NAME = "@vite-hub/cms/vite"

/** Generated Workspace Definition module of the default store, relative to the project root. */
export const cmsWorkspaceModulePath = ".vitehub/content/workspace.mjs"

/**
 * Whether `server/content.ts` selects the default store: `defineContent()` has `collections` and no `workspace`.
 * `vitehub()` reads it while Vite filters plugins, so the store turns on Workspace, Database, and Blob without
 * settings. Reads the file without running it.
 */
export function usesCms(input: { projectRoot: string, serverDirs?: readonly string[] }): boolean {
  return usesCmsStoreSync(input, parseAst)
}

/** The selected CMS store, so framework integrations enable only the services it needs. */
export function cmsStore(input: { projectRoot: string, serverDirs?: readonly string[] }): "blob-database" | "github" | undefined {
  return cmsStoreSync(input, parseAst)
}

export interface CmsVitePluginOptions {
  /**
   * Import paths for the generated Workspace module of the default store. Defaults to the `@vite-hub/*` packages. The `vite-hub`
   * integration passes its own subpaths, so the module resolves from the app.
   */
  imports?: Partial<CmsWorkspaceImports>
}

export interface CmsVitePluginAPI {
  /** The resources that the default store uses, or undefined when `server/content.ts` does not select it. */
  resolvePlan(input: CmsPlanInput): Promise<CmsStorePlan | undefined>
}

export interface CmsPlanInput {
  projectRoot: string
  serverDirs?: readonly string[]
  databaseRoot?: string
  databaseServerDirs?: readonly string[]
  database: DatabaseContributionContext["database"]
  contributions?: Partial<CollectedDatabaseContributions>
}

export type CmsVitePlugin = Plugin & {
  api: CmsVitePluginAPI
  /**
   * Contributions that the Workspace and Database plugins collect, both empty without the default store. With
   * `server/content.ts`, the `vitehub cms roles` command. With the store, a `cms` inspector that says whether the
   * app's `authorize` decides access.
   */
  vitehub: { databaseTablesOnly: true, databases: DatabaseContributionFactory, workspaces: WorkspaceContributionFactory } & ViteHubCliPluginMetadata & ViteHubInspectionPluginMetadata
}

type CmsPluginConfig = UserConfig & {
  [VITEHUB_PROJECT_ROOT]?: string
  [VITEHUB_SERVER_DIRS]?: string[]
  [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean
}

const defaultImports = {
  blobDatabase: "@vite-hub/workspace/blob-database",
  blobDatabasePostgres: "@vite-hub/workspace/blob-database/postgres",
  contentDatabase: "@vite-hub/content/database",
  contentDatabasePostgres: "@vite-hub/content/database/postgres",
  database: "@vite-hub/database",
  workspace: "@vite-hub/workspace",
} satisfies CmsWorkspaceImports

const tenantsLabel = new Map([
  ["id", "By id, with content.tenant(id)"],
  ["request", "From each request, with tenants.resolve"],
  ["unknown", "Indeterminate (object spread may supply tenants)"],
])

const workspacePluginName = "@vite-hub/workspace/vite"
const databasePluginName = "@vite-hub/database/vite"
const blobPluginName = "@vite-hub/blob/vite"

const objectIds = new WeakMap<object, number>()
let nextObjectId = 1

function objectId(value: object): number {
  let id = objectIds.get(value)
  if (id === undefined) {
    id = nextObjectId++
    objectIds.set(value, id)
  }
  return id
}

function valueKey(value: unknown): string {
  if (value === undefined) return "u"
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value)
  if (typeof value === "function") return `fn:${objectId(value)}`
  if (typeof value === "symbol") return `sym:${String(value)}`
  if (Array.isArray(value)) return `[${value.map(valueKey).join(",")}]`
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== null && Object.getPrototypeOf(prototype) !== null) return `obj:${objectId(value)}`
    const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${valueKey(item)}`).join(",")}}`
  }
  return String(value)
}

async function fileFingerprint(path: string): Promise<string> {
  try {
    const info = await stat(path, { bigint: true })
    return `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
  }
  catch {
    return "missing"
  }
}

interface ResolvedCmsPlan {
  plan: CmsStorePlan | undefined
  dialect: string | undefined
}

interface CachedCmsPlan {
  handlers?: readonly string[]
  watchedPaths: readonly string[]
  stamps: readonly string[]
  result: ResolvedCmsPlan
}

function absoluteDirs(root: string, directories: readonly string[] | undefined): string[] | undefined {
  return directories?.map(directory => resolve(root, directory))
}

function pluginByName(config: ResolvedConfig, name: string): Plugin | undefined {
  return config.plugins.find(plugin => plugin.name === name)
}

function databaseDiscoveryScope(plugins: readonly unknown[] | undefined, viteRoot: string, projectRoot: string, serverDirs: readonly string[] | undefined) {
  const database = plugins?.find((plugin): plugin is DBVitePlugin => Reflect.get(Object(plugin), "name") === databasePluginName
    && typeof Reflect.get(Object(Reflect.get(Object(plugin), "api")), "getDiscoveryScope") === "function")
  return database?.api.getDiscoveryScope(viteRoot) ?? { database: undefined, rootDir: projectRoot, serverDirs: absoluteDirs(projectRoot, serverDirs) }
}

async function pluginsWithoutCms(plugins: readonly unknown[] | undefined): Promise<object[]> {
  return (await flattenPluginOptions(plugins)).filter(plugin => Reflect.get(plugin, "name") !== CMS_VITE_PLUGIN_NAME)
}

function blobStoreNames(plugin: Plugin | undefined): string[] | false {
  if (!plugin) return false
  const getConfig: unknown = Reflect.get(Object(Reflect.get(plugin, "api")), "getConfig")
  if (!(getConfig instanceof Function)) return false
  const blob: unknown = Reflect.get(Object(Reflect.apply(getConfig, undefined, [])), "blob")
  if (blob === null || Object(blob) !== blob) return false
  const stores: unknown = Reflect.get(Object(blob), "stores")
  return stores !== null && Object(stores) === stores ? Object.keys(Object(stores)) : ["default"]
}

/**
 * CMS build integration. When `server/content.ts` selects the default store, it contributes the store's Workspace
 * through `vitehub.workspaces`, and the Workspace history tables through `vitehub.databases`. When the app has no
 * Database Definition, the tables go to the implicit `default` Database of `@vite-hub/database`. It checks that Workspace, Database, and Blob are enabled, and restarts the
 * dev server when the selection changes. Apps that set `workspace` are unaffected.
 */
export function hubCms(options: CmsVitePluginOptions = {}): CmsVitePlugin {
  const imports: CmsWorkspaceImports = { ...defaultImports, ...options.imports }
  let vitest = false
  let projectRoot: string | undefined
  let serverDirs: string[] | undefined
  let resolvedPlugins: readonly unknown[] | undefined
  const planCache = new Map<string, CachedCmsPlan>()

  async function resolvePlanWithDialect(input: CmsPlanInput): Promise<ResolvedCmsPlan> {
    const root = resolve(input.projectRoot)
    const contentDirs = absoluteDirs(root, input.serverDirs) ?? [resolve(root, "server")]
    const databaseRoot = resolve(input.databaseRoot ?? root)
    const rawDatabaseServerDirs = input.databaseRoot === undefined ? input.databaseServerDirs ?? input.serverDirs : input.databaseServerDirs
    const databaseServerDirs = absoluteDirs(databaseRoot, rawDatabaseServerDirs)
    const definitionsKey = (input.contributions?.definitions ?? [])
      .map(item => `${item.name}\0${item.definition}`)
      .join("\n")
    const targets = [...input.contributions?.tables ?? [], ...input.contributions?.uses ?? []]
      .map(({ database, dialect }) => [database, dialect])
    const cacheKey = `${root}\0${contentDirs.join("\0")}\0${databaseRoot}\0${(databaseServerDirs ?? []).join("\0")}\0${valueKey(input.database)}\0${definitionsKey}\0${JSON.stringify(targets)}`
    const cached = planCache.get(cacheKey)
    if (cached) {
      const stamps = await Promise.all(cached.watchedPaths.map(fileFingerprint))
      if (stamps.every((stamp, index) => stamp === cached.stamps[index])) {
        const handlers = cached.handlers
        if (!handlers) return cached.result
        const { discoverAppDatabases } = await import("@vite-hub/database/config")
        const definitions = [...discoverAppDatabases(databaseRoot, { contributions: input.contributions, database: input.database, serverDirs: databaseServerDirs }).values()]
        if (definitions.length === handlers.length && definitions.every(({ handler }, index) => handler === handlers[index])) return cached.result
      }
    }
    const file = await findContentEntry({ projectRoot: root, serverDirs: input.serverDirs?.slice() })
    if (!file) {
      const result: ResolvedCmsPlan = { dialect: undefined, plan: undefined }
      planCache.set(cacheKey, {
        result,
        stamps: await Promise.all(contentDirs.map(fileFingerprint)),
        watchedPaths: contentDirs,
      })
      return result
    }
    const usage = await readCmsStoreUsageFile(file, root, parseAst)
    if (!usage) {
      const watchedPaths = [...new Set([...contentDirs, file])]
      const result: ResolvedCmsPlan = { dialect: undefined, plan: undefined }
      planCache.set(cacheKey, {
        result,
        stamps: await Promise.all(watchedPaths.map(fileFingerprint)),
        watchedPaths,
      })
      return result
    }
    const { discoverAppDatabases, resolveDefaultDatabase } = await import("@vite-hub/database/config")
    const databases = discoverAppDatabases(databaseRoot, { contributions: input.contributions, database: input.database, serverDirs: databaseServerDirs })
    const names = [...databases.keys()]
    const plan = resolveCmsStorePlan(usage, { names, resolveDefault: resolveDefaultDatabase }, root)
    const dialect = databases.get(plan.database)?.dialect
    const handlers = [...databases.values()].map(database => database.handler)
    const dbDirs = (databaseServerDirs ?? [resolve(databaseRoot, "server")]).map(directory => resolve(directory, "databases"))
    const watchedPaths = [...new Set([
      ...contentDirs,
      file,
      plan.file,
      databaseRoot,
      ...dbDirs,
      ...handlers,
    ])]
    const result: ResolvedCmsPlan = { dialect, plan }
    planCache.set(cacheKey, {
      handlers,
      result,
      stamps: await Promise.all(watchedPaths.map(fileFingerprint)),
      watchedPaths,
    })
    return result
  }

  async function resolvePlan(input: CmsPlanInput): Promise<CmsStorePlan | undefined> {
    return (await resolvePlanWithDialect(input)).plan
  }

  return {
    name: CMS_VITE_PLUGIN_NAME,
    enforce: "post",
    api: { resolvePlan },
    vitehub: {
      databaseTablesOnly: true,
      cli: async () => {
        if (!await findContentEntry({ projectRoot: projectRoot ?? process.cwd(), serverDirs })) return
        return createCmsCliContributor()
      },
      inspect: async () => {
        const root = projectRoot ?? process.cwd()
        const file = await findContentEntry({ projectRoot: root, serverDirs })
        const usage = file ? await readCmsStoreUsageFile(file, root, parseAst) : undefined
        if (!usage) return
        return {
          definitions: [{
            kind: "cms",
            label: "CMS",
            list: () => [{
              fields: [
                { label: "Store", value: contentStoreTypeOf(usage.options) },
                { label: "Workspace", value: usage.options.workspace ?? contentStoreDefaultWorkspace },
                { label: "Access", value: usage.authorize === "unknown" ? "Indeterminate (object spread may supply authorize)" : usage.authorize ? "The app's defineContent({ authorize })" : "No policy (all actions denied)" },
                { label: "Tenants", value: (usage.tenants && tenantsLabel.get(usage.tenants)) ?? "None" },
              ],
              file: relativeDefinitionFile(root, usage.file),
              name: usage.options.workspace ?? contentStoreDefaultWorkspace,
              source: "server-content",
            }],
          }],
        }
      },
      async workspaces(context: WorkspaceContributionContext) {
        const projectRoot = context.projectRoot
        const contentServerDirs = context.serverDirs ?? serverDirs
        const otherPlugins = await pluginsWithoutCms(context.plugins)
        const scope = databaseDiscoveryScope(otherPlugins, context.root, projectRoot, contentServerDirs)
        const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
        const contributed = await collectDatabaseContributions(otherPlugins, { ...scope, root: context.root, projectRoot }, { skipTableFactories: true })
        const plan = await resolvePlan({ contributions: contributed, database: scope.database, databaseRoot: scope.rootDir, databaseServerDirs: scope.serverDirs, projectRoot, serverDirs: contentServerDirs })
        const module = vitest ? resolve(viteHubGeneratedCodeRoot(projectRoot, "vitest"), "content/workspace.mjs") : resolve(projectRoot, cmsWorkspaceModulePath)
        if (!plan) {
          await rm(module, { force: true })
          return []
        }
        await writeFileIfChanged(module, renderCmsWorkspaceModule(plan, imports))
        return [{ definition: { export: cmsWorkspaceExport, module }, name: plan.workspace, reason: "Stores the documents of the Content default store." }]
      },
      async databases(context: DatabaseContributionContext) {
        const root = projectRoot ?? context.projectRoot ?? context.rootDir ?? context.root ?? process.cwd()
        const contentServerDirs = projectRoot ? serverDirs : context.serverDirs
        const databaseRoot = context.rootDir ?? root
        const databaseServerDirs = absoluteDirs(databaseRoot, context.serverDirs)
        const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
        const contributed = await collectDatabaseContributions(context.plugins ?? resolvedPlugins, { ...context, rootDir: databaseRoot, projectRoot: context.projectRoot ?? root }, { skipTableFactories: true })
        const { plan, dialect } = await resolvePlanWithDialect({ contributions: contributed, database: context.database, databaseRoot, databaseServerDirs, projectRoot: root, serverDirs: contentServerDirs })
        if (!plan) return []
        const postgres = dialect === "postgresql"
        const historyModule = postgres ? imports.blobDatabasePostgres ?? defaultImports.blobDatabasePostgres : imports.blobDatabase
        const sessionsModule = imports.contentDatabase && (postgres ? imports.contentDatabasePostgres : imports.contentDatabase)
        return [
          ...(plan.store === "github"
            ? []
            : [{ database: plan.database, definition: { export: "workspaceHistorySchema", module: historyModule }, name: "content-history", reason: "Stores the history of Content documents." }]),
          ...(sessionsModule
            ? [{ database: plan.database, definition: { export: "contentSessionsSchema", module: sessionsModule }, name: "content-sessions", reason: "Stores presence and edit leases of Content documents." }]
            : []),
        ]
      },
    },
    config: {
      order: "pre",
      handler(config) {
        vitest = viteHubGeneratedOwner(config) === "vitest"
        // SAFETY: Vite passes its user config with ViteHub's shared keys attached.
        const viteConfig = config as CmsPluginConfig
        projectRoot = viteConfig[VITEHUB_PROJECT_ROOT]
          ? resolve(viteConfig[VITEHUB_PROJECT_ROOT])
          : resolveViteHubProjectRoot(viteConfig.root || process.cwd())
        serverDirs = viteConfig[VITEHUB_SERVER_DIRS]?.slice()
      },
    },
    async configResolved(config) {
      vitest = viteHubGeneratedOwner(config) === "vitest"
      // SAFETY: The resolved config keeps ViteHub's shared keys from the config hook.
      const viteConfig = config as ResolvedConfig & CmsPluginConfig
      resolvedPlugins = config.plugins
      projectRoot = viteConfig[VITEHUB_PROJECT_ROOT] ? resolve(viteConfig[VITEHUB_PROJECT_ROOT]) : resolveViteHubProjectRoot(config.root)
      serverDirs = viteConfig[VITEHUB_SERVER_DIRS]?.slice() ?? serverDirs
      const scope = databaseDiscoveryScope(config.plugins, config.root, projectRoot, serverDirs)
      const plan = await resolvePlan({ database: scope.database, databaseRoot: scope.rootDir, databaseServerDirs: scope.serverDirs, projectRoot, serverDirs })
      if (!plan) return
      const missing = [
        pluginByName(config, workspacePluginName) ? undefined : "workspace",
        pluginByName(config, databasePluginName) || viteConfig[VITEHUB_NITRO_CONFIG_CONTEXT] ? undefined : "database",
        plan.store === "github" || blobStoreNames(pluginByName(config, blobPluginName)) ? undefined : "blob",
      ].filter(Boolean)
      if (missing.length) {
        const setting = missing.map(name => `${name}: true`).join(", ")
        throw cmsRequirementError(plan.file, projectRoot, `it needs ${missing.join(", ")} enabled. Set vitehub({ ${setting} }) in your Vite config.`)
      }
      if (plan.store === "github" || plan.blob === undefined) return
      const stores = blobStoreNames(pluginByName(config, blobPluginName)) || []
      if (!stores.includes(plan.blob)) {
        throw cmsRequirementError(plan.file, projectRoot, `it stores files in Blob store ${JSON.stringify(plan.blob)}, which is not configured. Blob stores: ${stores.map(name => JSON.stringify(name)).join(", ")}. Choose one with store: { blob: ${JSON.stringify(stores[0])} } or add the store to vitehub({ blob }).`)
      }
    },
    configureServer(server) {
      const root = projectRoot
      if (!root) return
      const directories = absoluteDirs(root, serverDirs) ?? [resolve(root, "server")]
      let current: Promise<string> = describePlan()
      async function describePlan(): Promise<string> {
        try {
          const scope = databaseDiscoveryScope(server.config.plugins, server.config.root, root!, serverDirs)
          return JSON.stringify(await resolvePlan({ database: scope.database, databaseRoot: scope.rootDir, databaseServerDirs: scope.serverDirs, projectRoot: root!, serverDirs }) ?? null)
        }
        catch (error) {
          return `error:${error instanceof Error ? error.message : String(error)}`
        }
      }
      const onChange = (file: string) => {
        const path = resolve(file)
        if (!directories.some(directory => dirname(path) === directory) || !/[\\/]content\.[cm]?[jt]s$/.test(path)) return
        planCache.clear()
        const previous = current
        current = describePlan()
        void Promise.all([previous, current]).then(async ([before, after]) => {
          if (before !== after) await server.restart()
        }).catch(error => server.config.logger.error(String(error)))
      }
      server.watcher.on("add", onChange)
      server.watcher.on("change", onChange)
      server.watcher.on("unlink", onChange)
    },
  }
}

export default hubCms
