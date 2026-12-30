import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { addViteHubRouteBaseModule, viteHubPageToolsBase } from "@vite-hub/internal/build/page-tools"
import { contributeServerEnv, resolveViteHubProjectRoot, viteHubNitroCodeDir, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"
import { parseDuration } from "@vite-hub/runtime"

import { analyticsEngineBinding } from "./drivers/cloudflare.ts"
import { analyticsErrors } from "./errors.ts"
import { analyticsTableNames } from "./table-names.ts"

import type { DatabaseContributionContext } from "@vite-hub/database/vite"
import type { PackageServerEnvFields } from "@vite-hub/internal/build/vite"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Duration } from "@vite-hub/runtime"
import type { HtmlTagDescriptor, Plugin, UserConfig } from "vite"

export { analyticsConsoleSection } from "./console.ts"

export const ANALYTICS_VITE_PLUGIN_NAME = "@vite-hub/analytics/vite"

/** Where Analytics keeps its events. */
export type AnalyticsDriverName = "database" | "kv" | "cloudflare" | "plausible" | "posthog" | "umami"

/** The path of a module, from the project root, that default-exports `(env) => AnalyticsDriver`. */
export type AnalyticsDriverModulePath = `./${string}` | `../${string}`

export interface AnalyticsOptions {
  /**
   * Where events go: `database` and `kv` keep them in the app, and a hosted platform receives them.
   * @default "database"
   */
  driver?: AnalyticsDriverName | AnalyticsDriverModulePath
  /** How long `database` and `kv` keep events. Default `365d` for `database` and `90d` for `kv`. */
  retention?: Duration
  /**
   * Record a `pageview` when a page opens and when its path changes. With `false`, only `track()` records.
   * @default true
   */
  pageviews?: boolean
  /**
   * Send the events of `vite dev` to the hosted platform. Without it, `vite dev` keeps them in memory.
   * @default false
   */
  remote?: boolean
}

interface CloudflareAnalyticsTarget {
  cloudflare?: { wrangler?: { analytics_engine_datasets?: Array<{ binding: string, dataset?: string }> } }
}

/** The module specifiers that the generated files import. `vite-hub` passes its own subpaths. */
export interface AnalyticsImports {
  auth: string
  client: string
  database: string
  databases: string
  drivers: string
  kv: string
  operations: string
  runtime: string
}

export interface HubAnalyticsOptions extends AnalyticsOptions {
  imports?: Partial<AnalyticsImports>
  /** The app has ViteHub Auth: record the id of the signed-in user. */
  auth?: boolean
}

const defaultImports: AnalyticsImports = {
  auth: "#vitehub/auth/server",
  client: "@vite-hub/analytics/client",
  database: "@vite-hub/analytics/database",
  databases: "@vite-hub/database/runtime/registry",
  drivers: "@vite-hub/analytics/drivers",
  kv: "@vite-hub/kv",
  operations: "@vite-hub/analytics/operations",
  runtime: "@vite-hub/analytics/runtime",
}

const serverEnv = new Map<string, PackageServerEnvFields>([
  ["cloudflare", {
    accountId: { names: ["CLOUDFLARE_ACCOUNT_ID"], secret: false, description: "The Cloudflare account whose Analytics Engine keeps the events." },
    apiToken: { names: ["CLOUDFLARE_API_TOKEN"], secret: true, description: "The Cloudflare API token, with the permission Account Analytics: Read, that reads the events." },
  }],
  ["plausible", {
    domain: { names: ["PLAUSIBLE_DOMAIN"], secret: false, description: "The site in Plausible, such as shop.example." },
    apiKey: { names: ["PLAUSIBLE_API_KEY"], secret: true, description: "The Plausible Stats API key that reads the events." },
    endpoint: { names: ["PLAUSIBLE_HOST"], secret: false, description: "The URL of your own Plausible server." },
  }],
  ["posthog", {
    apiKey: { names: ["POSTHOG_API_KEY"], secret: true, description: "The PostHog project API key that records the events of this app." },
    personalApiKey: { names: ["POSTHOG_PERSONAL_API_KEY"], secret: true, description: "The PostHog personal API key, with the scope Query Read, that reads the events." },
    projectId: { names: ["POSTHOG_PROJECT_ID"], secret: false, description: "The number of the PostHog project." },
    endpoint: { names: ["POSTHOG_HOST"], secret: false, description: "The PostHog host where you log in, such as https://eu.posthog.com." },
  }],
  ["umami", {
    websiteId: { names: ["UMAMI_WEBSITE_ID"], secret: false, description: "The id of the website in Umami." },
    apiKey: { names: ["UMAMI_API_KEY"], secret: true, description: "The Umami API key that reads the events." },
    endpoint: { names: ["UMAMI_HOST"], secret: false, description: "The URL of your own Umami server." },
  }],
])

const drivers = ["database", "kv", ...serverEnv.keys()]

interface RenderPluginOptions {
  dataset?: string
  imports: AnalyticsImports
  projectRoot: string
  retention?: Duration
}

async function configureAnalyticsEngine(target: CloudflareAnalyticsTarget, projectRoot: string): Promise<string> {
  const wrangler = (target.cloudflare ??= {}).wrangler ??= {}
  const datasets = wrangler.analytics_engine_datasets ??= []
  const existing = datasets.find(entry => entry.binding === analyticsEngineBinding)
  if (existing) return existing.dataset ?? existing.binding
  const manifest = await readFile(join(projectRoot, "package.json"), "utf8").catch(() => "{}")
  const name: unknown = Reflect.get(Object(JSON.parse(manifest)), "name")
  const app = String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+/, "")
  const dataset = `${app || "app"}_analytics`
  datasets.push({ binding: analyticsEngineBinding, dataset })
  return dataset
}

function renderDriver(driver: string, { dataset, imports, projectRoot, retention }: RenderPluginOptions): { imports: string[], create: string } {
  const options = retention ? `, ${JSON.stringify({ retention })}` : ""
  if (driver === "database") {
    return {
      imports: [`import createDriver from ${JSON.stringify(`${imports.drivers}/database`)}`, `import { useDatabase } from ${JSON.stringify(imports.databases)}`],
      create: `() => createDriver(() => useDatabase().db${options})`,
    }
  }
  if (driver === "kv") {
    return {
      imports: [`import createDriver from ${JSON.stringify(`${imports.drivers}/kv`)}`, `import { kv } from ${JSON.stringify(imports.kv)}`],
      create: `() => createDriver(kv${options})`,
    }
  }
  if (driver === "cloudflare") {
    return { imports: [`import createDriver from ${JSON.stringify(`${imports.drivers}/cloudflare`)}`], create: `env => createDriver(env, ${JSON.stringify({ dataset })})` }
  }
  const module = driver.startsWith(".") ? resolve(projectRoot, driver) : `${imports.drivers}/${driver}`
  return { imports: [`import createDriver from ${JSON.stringify(module)}`], create: "createDriver" }
}

/** The Nitro plugin that puts Analytics in place when the server starts. */
export function renderAnalyticsPlugin(driver: string, options: RenderPluginOptions): string {
  const rendered = renderDriver(driver, options)
  return [
    `import { installAppAnalytics } from ${JSON.stringify(options.imports.runtime)}`,
    ...rendered.imports,
    "",
    `export default app => installAppAnalytics(app, { name: ${JSON.stringify(driver)}, create: ${rendered.create} })`,
    "",
  ].join("\n")
}

/** The `{ fetch }` route that receives the events of the browser. */
export function renderAnalyticsHandler(options: { auth?: boolean, imports: AnalyticsImports }): string {
  const { auth, imports } = options
  const runtime = `import { createAnalyticsHandler } from ${JSON.stringify(imports.runtime)}`
  if (!auth) return `${runtime}\n\nexport default createAnalyticsHandler()\n`
  return [
    runtime,
    'import definition from "#vitehub/auth/definition"',
    `import { sendSessionCookies, withAnonymousAuthorization } from ${JSON.stringify(imports.auth)}`,
    "",
    "const session = definition && withAnonymousAuthorization(() => true, (_, { user }) => user ? { user } : null, definition)",
    "const handler = createAnalyticsHandler(session ? { session } : {})",
    "export default { fetch: async request => sendSessionCookies(request, await handler.fetch(request)) }",
    "",
  ].join("\n")
}

function pageviewsSource(client: string): string {
  return `import { trackPageviews } from ${JSON.stringify(client)}\ntrackPageviews()\n`
}

type HubAnalyticsPlugin = Plugin & {
  transformIndexHtml: { order: "pre", handler: () => HtmlTagDescriptor[] }
  vitehub: { databaseTablesOnly: true, databases: (context: DatabaseContributionContext) => Promise<unknown[]>, operations: OperationContributions }
}

/**
 * Analytics in a ViteHub app: a Nitro plugin that makes the driver, the route `POST <base>/_vitehub/analytics` for the
 * browser, and page views in `index.html`. The `database` driver adds its tables to the default Database.
 */
export function hubAnalytics(options: HubAnalyticsOptions = {}): HubAnalyticsPlugin {
  const imports: AnalyticsImports = { ...defaultImports, ...options.imports }
  const { auth, driver = "database", pageviews = true, remote = false, retention } = options
  if (!drivers.includes(driver) && !driver.startsWith("./") && !driver.startsWith("../")) throw analyticsErrors.ANALYTICS_DRIVER_UNKNOWN({ driver })
  if (retention !== undefined) parseDuration(retention, "analytics.retention")
  let projectRoot = process.cwd()
  let serverDirs: readonly string[] | undefined
  return {
    name: ANALYTICS_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      databaseTablesOnly: true,
      operations: () => [{ export: "analyticsOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).analyticsOperations, module: imports.operations }],
      async databases(context) {
        if (driver !== "database") return []
        const { resolveDefaultDialect } = await import("@vite-hub/database/vite")
        const dialect = await resolveDefaultDialect(context, projectRoot, serverDirs)
        return [{
          definition: { export: dialect === "postgresql" ? "analyticsPostgresSchema" : "analyticsSchema", module: imports.database },
          dialect,
          tables: analyticsTableNames,
          name: "analytics",
          reason: "Stores the events of Analytics.",
        }]
      },
    },
    config: {
      async handler(config: UserConfig, env) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const local = env?.command === "serve" && !remote && serverEnv.has(driver)
        const directory = resolve(projectRoot, viteHubNitroCodeDir(config), "nitro/analytics")
        await rm(directory, { force: true, recursive: true })
        await mkdir(directory, { recursive: true })
        const handler = join(directory, "handler.mjs")
        const plugin = join(directory, "plugin.mjs")
        await writeFile(handler, renderAnalyticsHandler({ imports, ...auth ? { auth } : {} }))
        const { base, mount } = viteHubPageToolsBase(config)
        config.define = { ...config.define, __VITEHUB_APP_BASE_URL__: JSON.stringify(`${base}/`) }
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        kit.addHandler({ handler, method: "POST", route: `${mount}/_vitehub/analytics` })
        addViteHubRouteBaseModule(kit, config)
        const dataset = driver === "cloudflare" && !local ? await configureAnalyticsEngine(kit.config, projectRoot) : undefined
        await writeFile(plugin, renderAnalyticsPlugin(local ? "memory" : driver, { imports, projectRoot, ...retention ? { retention } : {}, ...dataset ? { dataset } : {} }))
        kit.addPlugin(plugin)
        Reflect.set(config, "nitro", kit.config)
        const fields = local ? undefined : serverEnv.get(driver)
        if (fields) contributeServerEnv(config, "analytics", fields)
        await installStandaloneOperationRpc(config, env?.command ?? "build", imports.operations)
      },
    },
    transformIndexHtml: {
      order: "pre",
      handler: (): HtmlTagDescriptor[] => pageviews ? [{ tag: "script", attrs: { type: "module" }, children: pageviewsSource(imports.client), injectTo: "head" }] : [],
    },
    configureServer(server) {
      publishStandaloneOperationServer(server)
    },
  }
}
