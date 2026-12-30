import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"

import { resolveViteHubProjectRoot, viteHubGeneratedOwner, viteHubNitroCodeDir, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"

import { quotasErrors } from "./errors.ts"
import { quotasTableNames } from "./table-names.ts"

import type { DatabaseContributionContext } from "@vite-hub/database/vite"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Plugin, UserConfig } from "vite"

export const QUOTAS_VITE_PLUGIN_NAME = "@vite-hub/quotas/vite"

const extensions = ["ts", "mts", "js", "mjs", "cts", "cjs"]

/** The Quotas Definition file of the app: `<serverDir>/quotas.ts`. Two of them fail the build. */
export function findQuotasFile(projectRoot: string, serverDirs: readonly string[] = ["server"]): string | undefined {
  const found = serverDirs.flatMap(dir => extensions.map(extension => resolve(projectRoot, dir, `quotas.${extension}`))).filter(file => existsSync(file))
  if (found.length > 1) throw quotasErrors.QUOTAS_FILE_INVALID({ message: `[vitehub] Two files define the quotas: ${found.map(file => relative(projectRoot, file)).join(" and ")}. Keep one.` })
  return found[0]
}

/** The module specifiers that the generated plugin imports. `vite-hub` passes its own subpaths. */
export interface QuotasImports {
  runtime: string
  operations: string
  database: string
  /** The module that exports `useDatabase` and `afterBatchCommit`. */
  databases: string
  /** The module that `.vitehub/quotas.d.ts` augments with the dialect of the app's Database. */
  types: string
}

export interface HubQuotasOptions {
  imports?: Partial<QuotasImports>
  /** The app has a ViteHub Database. Quotas keeps its counters there, so a quotas file without it fails. */
  database?: boolean
}

const defaultImports: QuotasImports = {
  runtime: "@vite-hub/quotas/runtime",
  operations: "@vite-hub/quotas/operations",
  database: "@vite-hub/quotas/database",
  databases: "@vite-hub/database",
  types: "@vite-hub/quotas",
}

/** The generated Nitro plugin that installs `server/quotas.ts`. */
export function renderQuotasPlugin(file: string, imports: QuotasImports): string {
  return [
    `import { installQuotas } from ${JSON.stringify(imports.runtime)}`,
    `import { afterBatchCommit, useDatabase } from ${JSON.stringify(imports.databases)}`,
    `import definition from ${JSON.stringify(file)}`,
    "",
    "const installed = installQuotas(definition, { useDatabase, afterBatchCommit })",
    "export default app => installed.registerUserData(app)",
    "",
  ].join("\n")
}

/** The declaration that types `hold.statements()` with the dialect of the app's Database, and meters with `file`. */
export function renderQuotasTypes(typesFile: string, file: string, dialect: "postgresql" | "sqlite", typesImport: string): string {
  const path = relative(dirname(typesFile), file).replaceAll("\\", "/").replace(/\.[cm]?[jt]s$/, "")
  return [
    `import ${JSON.stringify(typesImport)}`,
    `declare module ${JSON.stringify(typesImport)} {`,
    "  interface QuotasRegister {",
    `    dialect: ${JSON.stringify(dialect === "postgresql" ? "pg" : "sqlite")}`,
    `    definition: typeof import(${JSON.stringify(path.startsWith(".") ? path : `./${path}`)}).default`,
    "  }",
    "}",
    "",
  ].join("\n")
}

interface QuotasDatabaseContext {
  database?: DatabaseContributionContext["database"]
  plugins?: readonly unknown[]
  projectRoot?: string
  root?: string
  rootDir?: string
  serverDirs?: readonly string[]
}

/**
 * Quotas in a ViteHub app: `server/quotas.ts` default-exports `defineQuotas()`. A Nitro plugin installs it at startup,
 * its tables go to the default Database, and `.vitehub/quotas.d.ts` types `hold.statements()` with its dialect.
 */
export function hubQuotas(options: HubQuotasOptions = {}): Plugin & { vitehub: { databaseTablesOnly: true, databases: (context: QuotasDatabaseContext) => Promise<unknown[]>, operations: OperationContributions } } {
  const imports: QuotasImports = { ...defaultImports, ...options.imports }
  let vitest = false
  let projectRoot: string | undefined
  let serverDirs: readonly string[] | undefined
  return {
    name: QUOTAS_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      databaseTablesOnly: true,
      operations: () => findQuotasFile(projectRoot ?? process.cwd(), serverDirs)
        ? [{ export: "quotasOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).quotasOperations, module: imports.operations }]
        : [],
      async databases(context) {
        const root = projectRoot ?? context.projectRoot ?? context.rootDir ?? context.root ?? process.cwd()
        const file = options.database ? findQuotasFile(root, context.serverDirs ?? serverDirs) : undefined
        if (!file) return []
        const { resolveDefaultDialect } = await import("@vite-hub/database/vite")
        const dialect = await resolveDefaultDialect(context, root, serverDirs)
        const typesFile = resolve(root, ".vitehub/quotas.d.ts")
        if (!vitest && viteHubGeneratedOwner(context) !== "vitest") await writeFileIfChanged(typesFile, renderQuotasTypes(typesFile, file, dialect, imports.types))
        return [{
          definition: { export: dialect === "postgresql" ? "quotasPostgresSchema" : "quotasSchema", module: imports.database },
          dialect,
          tables: quotasTableNames,
          name: "quotas",
          reason: "Stores the counters and pending holds of `server/quotas.ts`.",
        }]
      },
    },
    config: {
      async handler(config: UserConfig, env) {
        vitest = viteHubGeneratedOwner(config) === "vitest"
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const directory = resolve(projectRoot, viteHubNitroCodeDir(config), "nitro/quotas")
        const file = findQuotasFile(projectRoot, serverDirs)
        if (!file) {
          await rm(directory, { force: true, recursive: true })
          if (!vitest) await rm(resolve(projectRoot, ".vitehub/quotas.d.ts"), { force: true })
          return
        }
        if (!options.database) throw quotasErrors.QUOTAS_DATABASE_MISSING()
        const plugin = join(directory, "plugin.mjs")
        await writeFileIfChanged(plugin, renderQuotasPlugin(file, imports))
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
export { quotasConsoleSection } from "./console.ts"
