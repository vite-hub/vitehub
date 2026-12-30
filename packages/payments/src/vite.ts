import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join, relative, resolve } from "node:path"

import { resolveViteHubProjectRoot, viteHubGeneratedCodeRoot, viteHubGeneratedOwner, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { addViteHubRouteBaseModule, viteHubPageToolsBase } from "@vite-hub/internal/build/page-tools"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"

import { paymentsErrors } from "./errors.ts"
import { paymentsTableNames } from "./table-names.ts"

import type { DatabaseContributionContext } from "@vite-hub/database/vite"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Plugin, UserConfig } from "vite"

export const PAYMENTS_VITE_PLUGIN_NAME = "@vite-hub/payments/vite"

/** The routes of Payments, below the app base: `/webhook`, and `/local/<session>` on a development server. */
export const paymentsRoute = "/_vitehub/payments"

const entryNames = ["payments.ts", "payments.mts", "payments.js", "payments.mjs"]

/** The `<serverDir>/payments.ts` of the app. Two such files are an error. */
export function findPaymentsEntry(projectRoot: string, serverDirs: readonly string[] = ["server"]): string | undefined {
  const files = serverDirs.flatMap(directory => entryNames.map(name => resolve(projectRoot, directory, name))).filter(file => existsSync(file))
  if (files.length > 1) throw paymentsErrors.PAYMENTS_DEFINITION_INVALID({ message: `two files define the payments: ${files.map(file => relative(projectRoot, file)).join(" and ")}. Keep one server/payments.ts.` })
  return files[0]
}

/** Whether the app has `server/payments.ts`. `vite-hub` uses it to turn the Database on. */
export function usesPayments(options: { projectRoot: string, serverDirs?: readonly string[] }): boolean {
  return findPaymentsEntry(options.projectRoot, options.serverDirs) !== undefined
}

/** The module specifiers that the generated handler imports. `vite-hub` passes its own subpaths. */
export interface PaymentsImports {
  runtime: string
  operations: string
  database: string
  databases: string
}

const defaultImports: PaymentsImports = {
  runtime: "@vite-hub/payments/runtime",
  operations: "@vite-hub/payments/operations",
  database: "@vite-hub/payments/database",
  databases: "@vite-hub/database/runtime/registry",
}

export interface HubPaymentsOptions {
  /** The app has a ViteHub Database. Without it, an app with `server/payments.ts` does not build. */
  database?: boolean
  imports?: Partial<PaymentsImports>
}

/** The generated module that installs Payments and answers its routes. */
export function renderPaymentsHandler(entry: string, options: { imports: PaymentsImports, route: string, local: boolean }): string {
  return [
    `import { installPayments } from ${JSON.stringify(options.imports.runtime)}`,
    `import { useDatabase } from ${JSON.stringify(options.imports.databases)}`,
    `import definition from ${JSON.stringify(entry)}`,
    "",
    `const runtime = installPayments({ definition, useDatabase, route: ${JSON.stringify(options.route)}${options.local ? ", local: true" : ""} })`,
    "export default { fetch: request => runtime.fetch(request), registerUserData: app => runtime.registerUserData(app) }",
    "",
  ].join("\n")
}

interface PaymentsDatabaseContext {
  database?: DatabaseContributionContext["database"]
  plugins?: readonly unknown[]
  projectRoot?: string
  root?: string
  rootDir?: string
  serverDirs?: readonly string[]
}

/**
 * Payments in a ViteHub app: `server/payments.ts` that default-exports `definePayments()` gets the route
 * `POST <base>_vitehub/payments/webhook`, and its orders go to the `vitehub_payments` table of the default Database.
 * A development server also serves the local pay page. A CLI command writes its files below `.vitehub/cli`, so it never changes the files of a running dev server.
 */
export function hubPayments(options: HubPaymentsOptions = {}): Plugin & { vitehub: { databaseTablesOnly: true, databases: (context: PaymentsDatabaseContext) => Promise<unknown[]>, operations: OperationContributions } } {
  const imports: PaymentsImports = { ...defaultImports, ...options.imports }
  let projectRoot: string | undefined
  let serverDirs: readonly string[] | undefined
  const project = () => ({ projectRoot: projectRoot ?? process.cwd(), ...(serverDirs ? { serverDirs } : {}) })
  return {
    name: PAYMENTS_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      databaseTablesOnly: true,
      operations: () => usesPayments(project())
        ? [{ export: "paymentsOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).paymentsOperations, module: imports.operations }]
        : [],
      async databases(context) {
        const root = projectRoot ?? context.projectRoot ?? context.rootDir ?? context.root ?? process.cwd()
        const dirs = context.serverDirs ?? serverDirs
        if (!options.database || !usesPayments({ projectRoot: root, ...(dirs ? { serverDirs: dirs } : {}) })) return []
        const { resolveDefaultDialect } = await import("@vite-hub/database/vite")
        const dialect = await resolveDefaultDialect(context, root, serverDirs)
        return [{
          definition: { export: dialect === "postgresql" ? "paymentsPostgresSchema" : "paymentsSchema", module: imports.database },
          dialect,
          tables: paymentsTableNames,
          name: "payments",
          reason: "Stores the orders of `server/payments.ts`.",
        }]
      },
    },
    config: {
      async handler(config: UserConfig, env) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const directory = resolve(viteHubGeneratedCodeRoot(projectRoot, viteHubGeneratedOwner(config)), "nitro/payments")
        const entry = findPaymentsEntry(projectRoot, serverDirs)
        if (!entry) {
          await rm(directory, { force: true, recursive: true })
          return
        }
        if (!options.database) throw paymentsErrors.PAYMENTS_DATABASE_OFF()
        const { mount } = viteHubPageToolsBase(config)
        const handler = join(directory, "handler.mjs")
        const plugin = join(directory, "plugin.mjs")
        await writeFileIfChanged(handler, renderPaymentsHandler(entry, { imports, route: `${mount}${paymentsRoute}`, local: env?.command === "serve" }))
        await writeFileIfChanged(plugin, 'import handler from "./handler.mjs"\nexport default app => handler.registerUserData(app)\n')
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        kit.addHandler({ handler, lazy: false, route: `${mount}${paymentsRoute}/**` })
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

export { paymentsConsoleSection } from "./console.ts"
