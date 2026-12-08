import { existsSync, readdirSync, readFileSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join, relative, resolve } from "node:path"

import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { addViteHubRouteBaseModule, viteHubPageToolsBase } from "@vite-hub/internal/build/page-tools"
import { findDefaultExportCall, objectProperties, scanModule, staticValue } from "@vite-hub/internal/build/scan-module"
import { isDefinitionSourceFile } from "@vite-hub/internal/definition-catalog"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"

import { formsDiagnostics } from "./errors.ts"
import { formsTableNames } from "./table-names.ts"

import type { DatabaseContributionContext } from "@vite-hub/database/vite"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Plugin, UserConfig } from "vite"

export const FORMS_VITE_PLUGIN_NAME = "@vite-hub/forms/vite"

/** The route of every form, below the app base. */
export const formsRoute = "/_vitehub/forms"

const extensions = [".ts", ".mts", ".js", ".mjs"]
const namePattern = /^[a-z0-9][a-z0-9-]*$/

/** One file of `server/forms/`. */
export interface DiscoveredForm {
  name: string
  file: string
}

/** The forms of `<serverDir>/forms/<name>.ts`. A name is lowercase letters, digits, and dashes. */
export function discoverForms(projectRoot: string, serverDirs: readonly string[] = ["server"]): DiscoveredForm[] {
  const found = new Map<string, DiscoveredForm>()
  for (const directory of serverDirs) {
    const folder = resolve(projectRoot, directory, "forms")
    if (!existsSync(folder)) continue
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const extension = extensions.find(candidate => entry.name.endsWith(candidate))
      if (!entry.isFile() || !extension || !isDefinitionSourceFile(entry.name)) continue
      const name = entry.name.slice(0, -extension.length)
      const file = join(folder, entry.name)
      if (!namePattern.test(name)) {
        throw formsDiagnostics.FORMS_B0001({ message: `[vitehub] The form ${relative(projectRoot, file)} needs a name of lowercase letters, digits, and dashes, such as contact or bug-report.` })
      }
      if (found.has(name)) {
        throw formsDiagnostics.FORMS_B0001({ message: `[vitehub] Two files define the form ${JSON.stringify(name)}: ${relative(projectRoot, found.get(name)!.file)} and ${relative(projectRoot, file)}.` })
      }
      found.set(name, { name, file })
    }
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name))
}

/** The forms that store submissions: each form that does not set `store: false` inline in `defineForm()`. */
export function storingForms(forms: readonly DiscoveredForm[]): DiscoveredForm[] {
  return forms.filter((form) => {
    const options = findDefaultExportCall(scanModule(readFileSync(form.file, "utf8"), form.file), ["defineForm"])?.options
    const store = options && objectProperties(options).findLast(property => property.key === "store" || property.key === undefined)
    return store?.key !== "store" || !store.value || staticValue(store.value) !== false
  })
}

/** Whether the app has a form. `vite-hub` uses it to turn the Database on. */
export function usesForms(options: { projectRoot: string, serverDirs?: readonly string[] }): boolean {
  return discoverForms(options.projectRoot, options.serverDirs).length > 0
}

/** The module specifiers that the generated handler imports. `vite-hub` passes its own subpaths. */
export interface FormsImports {
  runtime: string
  operations: string
  database: string
  databases?: string
  /** The module that exports `useDatabaseRateLimit`. */
  databaseRateLimit?: string
  email?: string
  auth?: string
  standard?: string
  rateLimit?: string
}

export interface HubFormsOptions {
  imports?: Partial<FormsImports>
  /**
   * The app has a ViteHub Database: store submissions there. Without it, a development server keeps them in memory, and a
   * build fails when a form stores submissions.
   */
  database?: boolean
  /** The app has ViteHub Email: send `notify.email` with it. */
  email?: boolean
  /** The app has ViteHub Auth: pass the signed-in user to `authorize`. */
  auth?: boolean
  /**
   * ViteHub Rate Limit counts in a KV store that every server process shares: count form messages there too. Without it,
   * an app with a Database counts form messages in the Database, so every instance shares one budget.
   */
  rateLimit?: boolean
}

const defaultImports: FormsImports = {
  runtime: "@vite-hub/forms/runtime",
  operations: "@vite-hub/forms/operations",
  database: "@vite-hub/forms/database",
  databases: "@vite-hub/database/runtime/registry",
  databaseRateLimit: "@vite-hub/database",
  email: "@vite-hub/email",
  auth: "#vitehub/auth/server",
  standard: "@vite-hub/runtime",
  rateLimit: "@vite-hub/rate-limit",
}

/** The generated `{ fetch }` route of every form. */
export function renderFormsHandler(forms: readonly DiscoveredForm[], options: HubFormsOptions & { imports: FormsImports, memory?: boolean }): string {
  const { imports } = options
  const auth = options.auth && imports.auth
  const databaseRateLimit = options.database && imports.databaseRateLimit && !(options.rateLimit && imports.rateLimit) ? imports.databaseRateLimit : undefined
  const lines = [
    `import { createFormsHandler } from ${JSON.stringify(imports.runtime)}`,
    ...imports.standard ? [`import { getStandardContext } from ${JSON.stringify(imports.standard)}`] : [],
    ...options.database && imports.databases ? [`import { useDatabase } from ${JSON.stringify(imports.databases)}`] : [],
    ...options.email && imports.email ? [`import { email } from ${JSON.stringify(imports.email)}`] : [],
    ...auth ? [
      'import definition from "#vitehub/auth/definition"',
      `import { sendSessionCookies, withAnonymousAuthorization } from ${JSON.stringify(auth)}`,
    ] : [],
    ...databaseRateLimit ? [`import { useDatabaseRateLimit } from ${JSON.stringify(databaseRateLimit)}`] : [],
    ...options.rateLimit && imports.rateLimit ? [`import { checkRateLimit } from ${JSON.stringify(imports.rateLimit)}`] : [],
    ...forms.map((form, index) => `import form${index} from ${JSON.stringify(form.file)}`),
    "",
    ...auth ? [
      "const session = definition && withAnonymousAuthorization(() => true, (_, { user, session }) => user ? { user, session } : null, definition)",
      "const handler = createFormsHandler({",
    ] : ["export default createFormsHandler({"],
    `  forms: { ${forms.map((form, index) => `${JSON.stringify(form.name)}: form${index}`).join(", ")} },`,
    ...options.database && imports.databases ? ["  useDatabase,"] : [],
    ...options.memory ? ["  memory: true,"] : [],
    ...options.email && imports.email ? ["  sendEmail: message => email.send(message),"] : [],
    ...auth ? ["  ...definition ? { session } : {},"] : [],
    ...imports.standard ? ["  context: (request) => getStandardContext(request),"] : [],
    ...options.rateLimit && imports.rateLimit ? ["  rateLimit: checkRateLimit,"] : [],
    ...databaseRateLimit ? ["  rateLimit: useDatabaseRateLimit(),"] : [],
    "})",
    ...auth ? [
      "export default {",
      "  ...handler,",
      "  async fetch(request) {",
      "    return sendSessionCookies(request, await handler.fetch(request))",
      "  },",
      "}",
    ] : [],
    "",
  ]
  return lines.join("\n")
}

interface FormsDatabaseContext {
  database?: DatabaseContributionContext["database"]
  plugins?: readonly unknown[]
  projectRoot?: string
  root?: string
  rootDir?: string
  serverDirs?: readonly string[]
}

async function readDefaultDialect(context: FormsDatabaseContext, root: string, serverDirs: readonly string[] | undefined): Promise<"postgresql" | "sqlite"> {
  const { discoverDatabaseDefinitions, readDatabaseDefinitionDialect, resolveDefaultDatabase } = await import("@vite-hub/database/config")
  const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
  const rootDir = context.rootDir ?? root
  const contributions = await collectDatabaseContributions(context.plugins, { ...context, projectRoot: context.projectRoot ?? root, root: context.root ?? root, rootDir }, { skipTableFactories: true })
  const dirs = (context.serverDirs ?? serverDirs)?.slice()
  const definitions = discoverDatabaseDefinitions(rootDir, { contributions, options: context.database, serverDirs: dirs })
  const resolution = resolveDefaultDatabase(definitions.map(definition => definition.name))
  const target = resolution.status === "resolved" ? definitions.find(definition => definition.name === resolution.name) : undefined
  return target ? readDatabaseDefinitionDialect(target.handler) : "sqlite"
}

/**
 * Forms in a ViteHub app: each `server/forms/<name>.ts` that default-exports `defineForm()` gets the route
 * `POST <base>_vitehub/forms/<name>`, and its submissions go to the `vitehub_form_submissions` table of the
 * default Database. The table is added only when a form stores submissions.
 */
export function hubForms(options: HubFormsOptions = {}): Plugin & { vitehub: { databaseTablesOnly: true, databases: (context: FormsDatabaseContext) => Promise<unknown[]>, operations: OperationContributions } } {
  const imports: FormsImports = { ...defaultImports, ...options.imports }
  let projectRoot: string | undefined
  let serverDirs: readonly string[] | undefined
  return {
    name: FORMS_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      databaseTablesOnly: true,
      operations: () => usesForms({ projectRoot: projectRoot ?? process.cwd(), ...(serverDirs ? { serverDirs } : {}) })
        ? [{ export: "formsOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).formsOperations, module: imports.operations }]
        : [],
      async databases(context) {
        const root = projectRoot ?? context.projectRoot ?? context.rootDir ?? context.root ?? process.cwd()
        if (!options.database || !storingForms(discoverForms(root, serverDirs)).length) return []
        const dialect = await readDefaultDialect(context, root, serverDirs)
        return [{
          definition: { export: dialect === "postgresql" ? "formsPostgresSchema" : "formsSchema", module: imports.database },
          dialect,
          tables: formsTableNames,
          name: "forms",
          reason: "Stores the submissions of `server/forms/`.",
        }]
      },
    },
    config: {
      async handler(config: UserConfig, env) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const directory = resolve(projectRoot, ".vitehub/nitro/forms")
        const forms = discoverForms(projectRoot, serverDirs)
        if (!forms.length) {
          await rm(directory, { force: true, recursive: true })
          return
        }
        const dev = env?.command === "serve"
        if (!options.database && !dev) {
          const root = projectRoot
          const storing = storingForms(forms).map(form => relative(root, form.file))
          if (storing.length) {
            throw formsDiagnostics.FORMS_B0002({ message: `[vitehub] Forms keeps submissions in the Database, but the app has no Database, so a build would lose them. These forms store submissions: ${storing.join(", ")}. Turn on \`database\` in \`vitehub()\`, or set \`store: false\` with \`notify\` or \`onSubmit\` in each form.` })
          }
        }
        await mkdir(directory, { recursive: true })
        const handler = join(directory, "handler.mjs")
        const plugin = join(directory, "plugin.mjs")
        await writeFile(handler, renderFormsHandler(forms, { ...options, imports, memory: !options.database && dev }))
        await writeFile(plugin, 'import handler from "./handler.mjs"\nexport default app => handler.registerUserData(app)\n')
        const { mount } = viteHubPageToolsBase(config)
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        kit.addHandler({ handler, lazy: false, route: `${mount}${formsRoute}/**` })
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
export { formsConsoleSection } from "./console.ts"
