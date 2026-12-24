import { existsSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"

import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { addViteHubRouteBaseModule, viteHubPageToolsBase } from "@vite-hub/internal/build/page-tools"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"

import { flagsErrors } from "./errors.ts"
import { flagsRoute, flagsTableNames } from "./table-names.ts"

import type { DatabaseContributionContext } from "@vite-hub/database/vite"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Plugin, UserConfig } from "vite"

export const FLAGS_VITE_PLUGIN_NAME = "@vite-hub/flags/vite"

export { flagsRoute }

const extensions = ["ts", "mts", "js", "mjs"]

/** The `flags.<ext>` file of the first server folder that has one, or `undefined`. */
export function findFlagsFile(projectRoot: string, serverDirs: readonly string[] = ["server"]): string | undefined {
  const files = serverDirs.flatMap(directory => extensions.map(extension => resolve(projectRoot, directory, `flags.${extension}`))).filter(file => existsSync(file))
  if (files.length > 1) throw flagsErrors.FLAGS_DEFINITION_INVALID({ message: `[vitehub] Two files define the flags: ${files.map(file => relative(projectRoot, file)).join(" and ")}. Keep one server/flags.ts.` })
  return files[0]
}

/** Whether the app has `server/flags.ts`. `vite-hub` uses it to turn the Database on. */
export function usesFlags(options: { projectRoot: string, serverDirs?: readonly string[] }): boolean {
  return findFlagsFile(options.projectRoot, options.serverDirs) !== undefined
}

/** The module specifiers that the generated files import. `vite-hub` passes its own subpaths. */
export interface FlagsImports {
  runtime: string
  operations: string
  database: string
  databases: string
  auth: string
  types: string
}

export interface HubFlagsOptions {
  imports?: Partial<FlagsImports>
  /** The app has a ViteHub Database. Flags needs it for the rules and the users' choices. */
  database?: boolean
  /** The app has ViteHub Auth: `useFlags(event)` reads its signed-in user. */
  auth?: boolean
}

const defaultImports: FlagsImports = {
  runtime: "@vite-hub/flags/runtime",
  operations: "@vite-hub/flags/operations",
  database: "@vite-hub/flags/database",
  databases: "@vite-hub/database/runtime/registry",
  auth: "#vitehub/auth/server",
  types: "@vite-hub/flags",
}

/** The generated module that installs the flags of `file` once, at server start. */
export function renderFlagsInstall(file: string, options: { imports: FlagsImports, auth?: boolean }): string {
  const { imports } = options
  return [
    `import { installFlags } from ${JSON.stringify(imports.runtime)}`,
    `import { useDatabase } from ${JSON.stringify(imports.databases)}`,
    ...options.auth ? [
      "import authDefinition from \"#vitehub/auth/definition\"",
      `import { withAnonymousAuthorization } from ${JSON.stringify(imports.auth)}`,
    ] : [],
    `import definition from ${JSON.stringify(file)}`,
    "",
    ...options.auth ? [
      "const session = authDefinition && withAnonymousAuthorization(() => true, (_, { user }) => user ?? null, authDefinition)",
      "const readUser = session && (async (request) => {",
      "  const user = await session(request)",
      "  if (user instanceof Response) throw new Error(`[vitehub] Auth answered ${user.status} when Flags read the session.`, { cause: user })",
      "  return user",
      "})",
    ] : [],
    "export const flags = installFlags({",
    "  definition,",
    "  useDatabase: () => useDatabase().db,",
    ...options.auth ? ["  ...readUser ? { readUser } : {},"] : [],
    "})",
    "",
  ].join("\n")
}

/** The generated `{ fetch }` route of the flags. */
export function renderFlagsRoute(options: { imports: FlagsImports, auth?: boolean }): string {
  const { imports } = options
  return [
    "import \"./install.mjs\"",
    `import { handleFlagsRequest } from ${JSON.stringify(imports.runtime)}`,
    ...options.auth ? [`import { sendSessionCookies } from ${JSON.stringify(imports.auth)}`] : [],
    "",
    "export default {",
    options.auth
      ? "  fetch: async request => sendSessionCookies(request, await handleFlagsRequest(request)),"
      : "  fetch: request => handleFlagsRequest(request),",
    "}",
    "",
  ].join("\n")
}

/** The declaration that types `useFlags()` with the flags of `file`. */
export function renderFlagsTypes(typesFile: string, file: string, typesImport: string): string {
  const path = relative(dirname(typesFile), file).replaceAll("\\", "/").replace(/\.[cm]?[jt]s$/, "")
  return [
    `import ${JSON.stringify(typesImport)}`,
    `declare module ${JSON.stringify(typesImport)} {`,
    "  interface FlagsRegister {",
    `    definition: typeof import(${JSON.stringify(path.startsWith(".") ? path : `./${path}`)}).default`,
    "  }",
    "}",
    "",
  ].join("\n")
}

interface FlagsDatabaseContext {
  database?: DatabaseContributionContext["database"]
  plugins?: readonly unknown[]
  projectRoot?: string
  root?: string
  rootDir?: string
  serverDirs?: readonly string[]
}

async function readDefaultDialect(context: FlagsDatabaseContext, root: string, serverDirs: readonly string[] | undefined): Promise<"postgresql" | "sqlite"> {
  const { discoverAppDatabases, resolveDefaultDatabase } = await import("@vite-hub/database/config")
  const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
  const rootDir = context.rootDir ?? root
  const contributions = await collectDatabaseContributions(context.plugins, { ...context, projectRoot: context.projectRoot ?? root, root: context.root ?? root, rootDir }, { skipTableFactories: true })
  const databases = discoverAppDatabases(rootDir, { contributions, database: context.database, serverDirs: (context.serverDirs ?? serverDirs)?.slice() })
  const resolution = resolveDefaultDatabase([...databases.keys()])
  return (resolution.status === "resolved" ? databases.get(resolution.name)?.dialect : undefined) ?? "sqlite"
}

/**
 * Flags in a ViteHub app: `server/flags.ts` default-exports `defineFlags()`. The plugin installs the flags at server
 * start, adds the route `<base>_vitehub/flags`, adds the Flags tables to the default Database, and writes
 * `.vitehub/flags.d.ts`, which types `useFlags()`.
 */
export function hubFlags(options: HubFlagsOptions = {}): Plugin & { vitehub: { databaseTablesOnly: true, databases: (context: FlagsDatabaseContext) => Promise<unknown[]>, operations: OperationContributions } } {
  const imports: FlagsImports = { ...defaultImports, ...options.imports }
  let projectRoot: string | undefined
  let serverDirs: readonly string[] | undefined
  return {
    name: FLAGS_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      databaseTablesOnly: true,
      operations: () => usesFlags({ projectRoot: projectRoot ?? process.cwd(), ...(serverDirs ? { serverDirs } : {}) })
        ? [{ export: "flagsOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).flagsOperations, module: imports.operations }]
        : [],
      async databases(context) {
        const root = projectRoot ?? context.projectRoot ?? context.rootDir ?? context.root ?? process.cwd()
        const dirs = context.serverDirs ?? serverDirs
        if (!options.database || !usesFlags({ projectRoot: root, ...(dirs ? { serverDirs: dirs } : {}) })) return []
        const dialect = await readDefaultDialect(context, root, serverDirs)
        return [{
          definition: { export: dialect === "postgresql" ? "flagsPostgresSchema" : "flagsSchema", module: imports.database },
          dialect,
          tables: flagsTableNames,
          name: "flags",
          reason: "Stores the rules of `server/flags.ts` and the users' own choices.",
        }]
      },
    },
    config: {
      async handler(config: UserConfig, env) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const directory = resolve(projectRoot, ".vitehub/nitro/flags")
        const typesFile = resolve(projectRoot, ".vitehub/flags.d.ts")
        const file = findFlagsFile(projectRoot, serverDirs)
        if (!file) {
          await rm(directory, { force: true, recursive: true })
          await rm(typesFile, { force: true })
          return
        }
        if (!options.database) throw flagsErrors.FLAGS_DATABASE_OFF()
        await mkdir(directory, { recursive: true })
        const route = join(directory, "route.mjs")
        const plugin = join(directory, "plugin.mjs")
        await writeFile(join(directory, "install.mjs"), renderFlagsInstall(file, { imports, auth: options.auth }))
        await writeFile(route, renderFlagsRoute({ imports, auth: options.auth }))
        await writeFile(plugin, "import { flags } from \"./install.mjs\"\nexport default app => flags.registerUserData(app)\n")
        await writeFile(typesFile, renderFlagsTypes(typesFile, file, imports.types))
        const { mount } = viteHubPageToolsBase(config)
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        kit.addHandler({ handler: route, lazy: false, route: `${mount}${flagsRoute}/**` })
        kit.addHandler({ handler: route, lazy: false, route: `${mount}${flagsRoute}` })
        addViteHubRouteBaseModule(kit, config)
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

export { flagsConsoleSection } from "./console.ts"
