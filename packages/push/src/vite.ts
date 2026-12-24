import { mkdir, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { addViteHubRouteBaseModule, viteHubPageToolsBase } from "@vite-hub/internal/build/page-tools"
import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"

import { pushTableNames } from "./table-names.ts"

import type { DatabaseContributionContext } from "@vite-hub/database/vite"
import type { Plugin, UserConfig } from "vite"

export const PUSH_VITE_PLUGIN_NAME = "@vite-hub/push/vite"

/** The module specifiers that the generated files import. `vite-hub` passes its own subpaths. */
export interface PushImports {
  auth: string
  database: string
  databases: string
  env: string
  runtime: string
}

export interface HubPushOptions {
  imports?: Partial<PushImports>
  /** The app has ViteHub Auth: add the routes of the browser client, and end a subscription with its session. */
  auth?: boolean
}

const defaultImports: PushImports = {
  auth: "#vitehub/auth/server",
  database: "@vite-hub/push/database",
  databases: "@vite-hub/database/runtime/registry",
  env: "#vitehub/env/server",
  runtime: "@vite-hub/push/runtime",
}

function renderPushPlugin(auth: boolean, imports: PushImports): string {
  return [
    `import { installAppPush } from ${JSON.stringify(imports.runtime)}`,
    `import { useDatabase } from ${JSON.stringify(imports.databases)}`,
    `import { seal, unseal } from ${JSON.stringify(imports.env)}`,
    ...auth ? [`import { useAuth } from ${JSON.stringify(imports.auth)}`] : [],
    "",
    ...auth ? ["const sessions = async (user, event) => (await (await useAuth(event).$context).internalAdapter.listSessions(user, { onlyActiveSessions: true })).map(session => session.id)", ""] : [],
    `export default app => installAppPush(app, { database: () => useDatabase().db, seal, unseal${auth ? ", sessions" : ""} })`,
    "",
  ].join("\n")
}

function renderPushHandler(imports: PushImports): string {
  return [
    `import { createPushHandler } from ${JSON.stringify(imports.runtime)}`,
    'import definition from "#vitehub/auth/definition"',
    `import { sendSessionCookies, withAnonymousAuthorization } from ${JSON.stringify(imports.auth)}`,
    "",
    "const session = definition ? withAnonymousAuthorization(() => true, (_, { session, user }) => user && session ? { user: user.id, session: session.id } : null, definition) : async () => null",
    "const handler = createPushHandler({ session })",
    "export default { fetch: async request => sendSessionCookies(request, await handler.fetch(request)) }",
    "",
  ].join("\n")
}

type HubPushPlugin = Plugin & {
  vitehub: { databaseTablesOnly: true, databases: (context: DatabaseContributionContext) => Promise<unknown[]> }
}

/**
 * Push in a ViteHub app: its tables in the default Database, a Nitro plugin that installs `push`, and, with Auth, the
 * service worker and the routes of the browser client below `<base>/_vitehub/push/`.
 */
export function hubPush(options: HubPushOptions = {}): HubPushPlugin {
  const imports: PushImports = { ...defaultImports, ...options.imports }
  const auth = options.auth ?? false
  let projectRoot = process.cwd()
  let serverDirs: readonly string[] | undefined
  return {
    name: PUSH_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      databaseTablesOnly: true,
      async databases(context) {
        const { resolveDefaultDialect } = await import("@vite-hub/database/vite")
        const dialect = await resolveDefaultDialect(context, projectRoot, serverDirs)
        return [{
          definition: { export: dialect === "postgresql" ? "pushPostgresSchema" : "pushSchema", module: imports.database },
          dialect,
          tables: pushTableNames,
          name: "push",
          reason: "Stores the devices that get notifications.",
        }]
      },
    },
    config: {
      async handler(config: UserConfig) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const directory = resolve(projectRoot, ".vitehub/nitro/push")
        await rm(directory, { force: true, recursive: true })
        await mkdir(directory, { recursive: true })
        const plugin = join(directory, "plugin.mjs")
        await writeFile(plugin, renderPushPlugin(auth, imports))
        const { base, mount } = viteHubPageToolsBase(config)
        config.define = { ...config.define, __VITEHUB_APP_BASE_URL__: JSON.stringify(`${base}/`) }
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        if (auth) {
          const handler = join(directory, "handler.mjs")
          await writeFile(handler, renderPushHandler(imports))
          for (const path of ["status", "subscription", "worker.js"]) kit.addHandler({ handler, route: `${mount}/_vitehub/push/${path}` })
          addViteHubRouteBaseModule(kit, config)
        }
        kit.addPlugin(plugin)
        Reflect.set(config, "nitro", kit.config)
      },
    },
  }
}
