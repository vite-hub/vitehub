import { mkdir, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { addViteHubRouteBaseModule, viteHubPageToolsBase } from "@vite-hub/internal/build/page-tools"
import { resolveViteHubProjectRoot, viteHubNitroCodeDir, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"

import { webPushTableNames } from "./table-names.ts"

import type { DatabaseContributionContext } from "@vite-hub/database/vite"
import type { Plugin, UserConfig } from "vite"

export const WEB_PUSH_VITE_PLUGIN_NAME = "@vite-hub/web-push/vite"

/** The module specifiers that the generated files import. `vite-hub` passes its own subpaths. */
export interface WebPushImports {
  auth: string
  database: string
  databases: string
  env: string
  runtime: string
}

export interface HubWebPushOptions {
  imports?: Partial<WebPushImports>
  /** The app has ViteHub Auth: add the routes of the browser client, and end a subscription with its session. */
  auth?: boolean
}

const defaultImports: WebPushImports = {
  auth: "#vitehub/auth/server",
  database: "@vite-hub/web-push/database",
  databases: "@vite-hub/database/runtime/registry",
  env: "#vitehub/env/server",
  runtime: "@vite-hub/web-push/runtime",
}

function renderWebPushPlugin(auth: boolean, imports: WebPushImports): string {
  return [
    `import { installAppWebPush } from ${JSON.stringify(imports.runtime)}`,
    `import { useDatabase } from ${JSON.stringify(imports.databases)}`,
    `import { seal, unseal } from ${JSON.stringify(imports.env)}`,
    ...auth ? [`import { useAuth } from ${JSON.stringify(imports.auth)}`] : [],
    "",
    ...auth ? ["const sessions = async (user, event) => (await (await useAuth(event).$context).internalAdapter.listSessions(user, { onlyActiveSessions: true })).map(session => session.id)", ""] : [],
    `export default app => installAppWebPush(app, { database: () => useDatabase().db, seal, unseal${auth ? ", sessions" : ""} })`,
    "",
  ].join("\n")
}

function renderWebPushHandler(imports: WebPushImports): string {
  return [
    `import { createWebPushHandler } from ${JSON.stringify(imports.runtime)}`,
    'import definition from "#vitehub/auth/definition"',
    `import { sendSessionCookies, withAnonymousAuthorization } from ${JSON.stringify(imports.auth)}`,
    "",
    "const session = definition ? withAnonymousAuthorization(() => true, (_, { session, user }) => user && session ? { user: user.id, session: session.id } : null, definition) : async () => null",
    "const handler = createWebPushHandler({ session })",
    "export default { fetch: async request => sendSessionCookies(request, await handler.fetch(request)) }",
    "",
  ].join("\n")
}

type HubWebPushPlugin = Plugin & {
  vitehub: { databaseTablesOnly: true, databases: (context: DatabaseContributionContext) => Promise<unknown[]> }
}

/**
 * Web Push in a ViteHub app: its tables in the default Database, a Nitro plugin that installs `webPush`, and, with Auth, the
 * service worker and the routes of the browser client below `<base>/_vitehub/web-push/`.
 */
export function hubWebPush(options: HubWebPushOptions = {}): HubWebPushPlugin {
  const imports: WebPushImports = { ...defaultImports, ...options.imports }
  const auth = options.auth ?? false
  let projectRoot = process.cwd()
  let serverDirs: readonly string[] | undefined
  return {
    name: WEB_PUSH_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      databaseTablesOnly: true,
      async databases(context) {
        const { resolveDefaultDialect } = await import("@vite-hub/database/vite")
        const dialect = await resolveDefaultDialect(context, projectRoot, serverDirs)
        return [{
          definition: { export: dialect === "postgresql" ? "webPushPostgresSchema" : "webPushSchema", module: imports.database },
          dialect,
          tables: webPushTableNames,
          name: "webPush",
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
        const directory = resolve(projectRoot, viteHubNitroCodeDir(config), "nitro/web-push")
        await rm(directory, { force: true, recursive: true })
        await mkdir(directory, { recursive: true })
        const plugin = join(directory, "plugin.mjs")
        await writeFile(plugin, renderWebPushPlugin(auth, imports))
        const { base, mount } = viteHubPageToolsBase(config)
        config.define = { ...config.define, __VITEHUB_APP_BASE_URL__: JSON.stringify(`${base}/`) }
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        if (auth) {
          const handler = join(directory, "handler.mjs")
          await writeFile(handler, renderWebPushHandler(imports))
          for (const path of ["status", "subscription", "worker.js"]) kit.addHandler({ handler, route: `${mount}/_vitehub/web-push/${path}` })
          addViteHubRouteBaseModule(kit, config)
        }
        kit.addPlugin(plugin)
        Reflect.set(config, "nitro", kit.config)
      },
    },
  }
}
