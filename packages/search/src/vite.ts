import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { listFlatDefinitions } from "@vite-hub/internal/definition-catalog"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"

import { searchErrors } from "./errors.ts"

import type { DatabaseContributionContext, DatabaseUseContribution } from "@vite-hub/database/vite"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Plugin, UserConfig } from "vite"

export const SEARCH_VITE_PLUGIN_NAME = "@vite-hub/search/vite"

const namePattern = /^[a-z0-9][a-z0-9-]*$/

/** The folder of the SQL migrations of the search tables. `vitehub database generate` copies them to the app. */
export const searchMigrations: string = fileURLToPath(new URL("../migrations", import.meta.url))

/** One file of `server/search/`. */
export interface DiscoveredSearchIndex {
  name: string
  file: string
}

/** The indexes of `<serverDir>/search/<name>.ts`. A name is lowercase letters, digits, and dashes. */
export function discoverSearchIndexes(projectRoot: string, serverDirs: readonly string[] = ["server"]): DiscoveredSearchIndex[] {
  const found = new Map<string, DiscoveredSearchIndex>()
  for (const directory of serverDirs) {
    for (const { file, name } of listFlatDefinitions(resolve(projectRoot, directory, "search"))) {
      if (!namePattern.test(name)) {
        throw searchErrors.SEARCH_DEFINITION_INVALID({ message: `[vitehub] The search index ${relative(projectRoot, file)} needs a name of lowercase letters, digits, and dashes, such as posts or help-pages.` })
      }
      const other = found.get(name)
      if (other) {
        throw searchErrors.SEARCH_DEFINITION_INVALID({ message: `[vitehub] Two files define the search index ${JSON.stringify(name)}: ${relative(projectRoot, other.file)} and ${relative(projectRoot, file)}.` })
      }
      found.set(name, { name, file })
    }
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name))
}

/** Whether the app has a search index. `vite-hub` uses it to turn the Database on. */
export function usesSearch(options: { projectRoot: string, serverDirs?: readonly string[] }): boolean {
  return discoverSearchIndexes(options.projectRoot, options.serverDirs).length > 0
}

/** The module specifiers that the generated files import. `vite-hub` passes its own subpaths. */
export interface SearchImports {
  runtime: string
  operations: string
  databases: string
  types: string
}

export interface HubSearchOptions {
  imports?: Partial<SearchImports>
  /** The app has a ViteHub Database. Search keeps its index there. */
  database?: boolean
}

const defaultImports: SearchImports = {
  runtime: "@vite-hub/search/runtime",
  operations: "@vite-hub/search/operations",
  databases: "@vite-hub/database/runtime/registry",
  types: "@vite-hub/search",
}

/** The generated module that installs the indexes once, at server start. */
export function renderSearchInstall(indexes: readonly DiscoveredSearchIndex[], imports: SearchImports): string {
  return [
    `import { installSearch } from ${JSON.stringify(imports.runtime)}`,
    `import { useDatabase } from ${JSON.stringify(imports.databases)}`,
    ...indexes.map((index, position) => `import index${position} from ${JSON.stringify(index.file)}`),
    "",
    "installSearch({",
    `  indexes: { ${indexes.map((index, position) => `${JSON.stringify(index.name)}: index${position}`).join(", ")} },`,
    "  useDatabase: () => useDatabase().db,",
    "})",
    "",
  ].join("\n")
}

/** The declaration that types `useSearch()` with the indexes of the app and the dialect of its Database. */
export function renderSearchTypes(typesFile: string, indexes: readonly DiscoveredSearchIndex[], dialect: "postgresql" | "sqlite", typesImport: string): string {
  const specifier = (file: string) => {
    const path = relative(dirname(typesFile), file).replaceAll("\\", "/").replace(/\.[cm]?[jt]s$/, "")
    return JSON.stringify(path.startsWith(".") ? path : `./${path}`)
  }
  return [
    `import ${JSON.stringify(typesImport)}`,
    `declare module ${JSON.stringify(typesImport)} {`,
    "  interface SearchRegister {",
    `    dialect: ${JSON.stringify(dialect === "postgresql" ? "pg" : "sqlite")}`,
    "    indexes: {",
    ...indexes.map(index => `      ${JSON.stringify(index.name)}: typeof import(${specifier(index.file)}).default`),
    "    }",
    "  }",
    "}",
    "",
  ].join("\n")
}

interface SearchDatabaseContext {
  database?: DatabaseContributionContext["database"]
  plugins?: readonly unknown[]
  projectRoot?: string
  root?: string
  rootDir?: string
  serverDirs?: readonly string[]
}

async function readDefaultDialect(context: SearchDatabaseContext, root: string, serverDirs: readonly string[] | undefined): Promise<"postgresql" | "sqlite"> {
  const { discoverAppDatabases, resolveDefaultDatabase } = await import("@vite-hub/database/config")
  const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
  const rootDir = context.rootDir ?? root
  const contributions = await collectDatabaseContributions(context.plugins, { ...context, projectRoot: context.projectRoot ?? root, root: context.root ?? root, rootDir }, { skipTableFactories: true })
  const databases = discoverAppDatabases(rootDir, { contributions, database: context.database, serverDirs: (context.serverDirs ?? serverDirs)?.slice() })
  const resolution = resolveDefaultDatabase([...databases.keys()])
  return (resolution.status === "resolved" ? databases.get(resolution.name)?.dialect : undefined) ?? "sqlite"
}

/**
 * Search in a ViteHub app: each `server/search/<name>.ts` default-exports `defineSearch()`. The plugin installs the
 * indexes at server start, adds the migrations of the search tables to the default Database, and writes
 * `.vitehub/search.d.ts`, which types `useSearch()`.
 */
export function hubSearch(options: HubSearchOptions = {}): Plugin & { vitehub: { databaseTablesOnly: true, databases: (context: SearchDatabaseContext) => Promise<DatabaseUseContribution[]>, operations: OperationContributions } } {
  const imports: SearchImports = { ...defaultImports, ...options.imports }
  let projectRoot: string | undefined
  let serverDirs: readonly string[] | undefined
  return {
    name: SEARCH_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      databaseTablesOnly: true,
      operations: () => usesSearch({ projectRoot: projectRoot ?? process.cwd(), ...(serverDirs ? { serverDirs } : {}) })
        ? [{ export: "searchOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).searchOperations, module: imports.operations }]
        : [],
      async databases(context) {
        const root = projectRoot ?? context.projectRoot ?? context.rootDir ?? context.root ?? process.cwd()
        const indexes = options.database ? discoverSearchIndexes(root, context.serverDirs ?? serverDirs) : []
        if (!indexes.length) return []
        const typesFile = resolve(root, ".vitehub/search.d.ts")
        await mkdir(dirname(typesFile), { recursive: true })
        await writeFile(typesFile, renderSearchTypes(typesFile, indexes, await readDefaultDialect(context, root, context.serverDirs ?? serverDirs), imports.types))
        return [{ migrations: searchMigrations, name: "search", reason: "Stores the text of the indexes of `server/search/`." }]
      },
    },
    config: {
      async handler(config: UserConfig, env) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const directory = resolve(projectRoot, ".vitehub/nitro/search")
        const typesFile = resolve(projectRoot, ".vitehub/search.d.ts")
        const indexes = discoverSearchIndexes(projectRoot, serverDirs)
        if (!indexes.length) {
          await rm(directory, { force: true, recursive: true })
          await rm(typesFile, { force: true })
          return
        }
        if (!options.database) throw searchErrors.SEARCH_DATABASE_OFF()
        await mkdir(directory, { recursive: true })
        const plugin = join(directory, "plugin.mjs")
        await writeFile(join(directory, "install.mjs"), renderSearchInstall(indexes, imports))
        await writeFile(plugin, "import \"./install.mjs\"\nexport default () => {}\n")
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        kit.addPlugin(plugin)
        Reflect.set(config, "nitro", kit.config)
        await installStandaloneOperationRpc(config, env?.command ?? "build", imports.operations)
      },
    },
    configureServer(server) {
      publishStandaloneOperationServer(server)
    },
  }
}

export { searchConsoleSection } from "./console.ts"
