import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"

import { resolveViteHubProjectRoot, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"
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

const workspacePluginName = "@vite-hub/workspace/vite"
const databasePluginName = "@vite-hub/database/vite"
const blobPluginName = "@vite-hub/blob/vite"

async function writeFileIfChanged(file: string, contents: string): Promise<void> {
  const current = await readFile(file, "utf8").catch(() => undefined)
  if (current === contents) return
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, contents, "utf8")
}

function absoluteDirs(root: string, directories: readonly string[] | undefined): string[] | undefined {
  return directories?.map(directory => resolve(root, directory))
}

function pluginByName(config: ResolvedConfig, name: string): Plugin | undefined {
  return config.plugins.find(plugin => plugin.name === name)
}

function databaseDiscoveryRoot(plugins: readonly unknown[] | undefined, fallback: string): string {
  const database = plugins?.find(plugin => Reflect.get(Object(plugin), "name") === databasePluginName)
  const api = Reflect.get(Object(database), "api")
  const getProjectRoot = Reflect.get(Object(api), "getProjectRoot")
  if (typeof getProjectRoot === "function") {
    const rootDir = Reflect.apply(getProjectRoot, undefined, [])
    if (typeof rootDir === "string") return rootDir
  }
  const getConfig = Reflect.get(Object(api), "getConfig")
  if (typeof getConfig === "function") {
    const rootDir = Reflect.get(Object(Reflect.apply(getConfig, database, [])), "rootDir")
    if (typeof rootDir === "string") return rootDir
  }
  return fallback
}

async function pluginsWithoutCms(plugins: readonly unknown[] | undefined): Promise<object[]> {
  return (await flattenPluginOptions(plugins)).filter(plugin => Reflect.get(plugin, "name") !== CMS_VITE_PLUGIN_NAME)
}

function databaseOptions(plugins: readonly unknown[] | undefined): DatabaseContributionContext["database"] {
  const database = plugins?.find((plugin): plugin is DBVitePlugin => Reflect.get(Object(plugin), "name") === databasePluginName
    && typeof Reflect.get(Object(Reflect.get(Object(plugin), "api")), "getOptions") === "function")
  return database?.api.getOptions()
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
  let projectRoot: string | undefined
  let serverDirs: string[] | undefined
  let resolvedPlugins: readonly unknown[] | undefined

  async function resolvePlan(input: CmsPlanInput): Promise<CmsStorePlan | undefined> {
    const root = resolve(input.projectRoot)
    const file = await findContentEntry({ projectRoot: root, serverDirs: input.serverDirs?.slice() })
    if (!file) return
    const usage = await readCmsStoreUsageFile(file, root, parseAst)
    if (!usage) return
    const { discoverAppDatabases, resolveDefaultDatabase } = await import("@vite-hub/database/config")
    const databases = discoverAppDatabases(resolve(input.databaseRoot ?? root), { contributions: input.contributions, database: input.database, serverDirs: absoluteDirs(root, input.serverDirs) })
    const names = [...databases.keys()]
    return resolveCmsStorePlan(usage, { names, resolveDefault: resolveDefaultDatabase }, root)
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
        const otherPlugins = await pluginsWithoutCms(context.plugins)
        const databaseRoot = databaseDiscoveryRoot(otherPlugins, projectRoot)
        const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
        const contributed = await collectDatabaseContributions(otherPlugins, { root: context.root, rootDir: databaseRoot, projectRoot, serverDirs: context.serverDirs ?? serverDirs }, { skipTableFactories: true })
        const plan = await resolvePlan({ contributions: contributed, database: databaseOptions(otherPlugins), databaseRoot, projectRoot, serverDirs: context.serverDirs ?? serverDirs })
        const module = resolve(projectRoot, cmsWorkspaceModulePath)
        if (!plan) {
          await rm(module, { force: true })
          return []
        }
        await writeFileIfChanged(module, renderCmsWorkspaceModule(plan, imports))
        return [{ definition: { export: cmsWorkspaceExport, module }, name: plan.workspace, reason: "Stores the documents of the Content default store." }]
      },
      async databases(context: DatabaseContributionContext) {
        const root = projectRoot ?? context.projectRoot ?? context.rootDir ?? context.root ?? process.cwd()
        const dirs = context.serverDirs ?? serverDirs
        const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
        const contributed = await collectDatabaseContributions(context.plugins ?? resolvedPlugins, { ...context, rootDir: context.rootDir ?? root, projectRoot: context.projectRoot ?? root }, { skipTableFactories: true })
        const plan = await resolvePlan({ contributions: contributed, database: context.database, databaseRoot: context.rootDir ?? root, projectRoot: root, serverDirs: dirs })
        if (!plan) return []
        const { discoverAppDatabases } = await import("@vite-hub/database/config")
        const postgres = discoverAppDatabases(context.rootDir ?? root, {
          contributions: contributed,
          database: context.database,
          serverDirs: absoluteDirs(root, dirs),
        }).get(plan.database)?.dialect === "postgresql"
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
        // SAFETY: Vite passes its user config with ViteHub's shared keys attached.
        const viteConfig = config as CmsPluginConfig
        projectRoot = viteConfig[VITEHUB_PROJECT_ROOT]
          ? resolve(viteConfig[VITEHUB_PROJECT_ROOT])
          : resolveViteHubProjectRoot(viteConfig.root || process.cwd())
        serverDirs = viteConfig[VITEHUB_SERVER_DIRS]?.slice()
      },
    },
    async configResolved(config) {
      // SAFETY: The resolved config keeps ViteHub's shared keys from the config hook.
      const viteConfig = config as ResolvedConfig & CmsPluginConfig
      resolvedPlugins = config.plugins
      projectRoot = viteConfig[VITEHUB_PROJECT_ROOT] ? resolve(viteConfig[VITEHUB_PROJECT_ROOT]) : resolveViteHubProjectRoot(config.root)
      serverDirs = viteConfig[VITEHUB_SERVER_DIRS]?.slice() ?? serverDirs
      const plan = await resolvePlan({ database: databaseOptions(config.plugins), databaseRoot: config.root, projectRoot, serverDirs })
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
          return JSON.stringify(await resolvePlan({ database: databaseOptions(server.config.plugins), databaseRoot: server.config.root, projectRoot: root!, serverDirs }) ?? null)
        }
        catch (error) {
          return `error:${error instanceof Error ? error.message : String(error)}`
        }
      }
      const onChange = (file: string) => {
        const path = resolve(file)
        if (!directories.some(directory => dirname(path) === directory) || !/[\\/]content\.[cm]?[jt]s$/.test(path)) return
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
