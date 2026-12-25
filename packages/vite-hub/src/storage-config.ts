import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { cloudflareResourceScope } from "@vite-hub/internal/build/vite"
import { isRecord } from "@vite-hub/internal/object"
import type { BlobStoreConfig } from "@vite-hub/blob/types"
import type { DatabaseOptions } from "@vite-hub/database"
import type { KVStoreConfig } from "@vite-hub/kv/config"
import type { ViteHubOptions } from "./plugins.ts"
import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { requireOptionalOwner } from "./internal/optional-owners.ts"
import { ownerModules } from "./internal/owner-modules.ts"
import { isDefaultAgentJournal } from "./agent-invocations-setting.ts"

/** An explicit Node data directory selects local storage; the host owns durability. */
export function withDataDir(options: ViteHubOptions): ViteHubOptions {
  if (options.dataDir === undefined) return options
  if (typeof options.dataDir !== "string" || !options.dataDir.trim()) throw viteHubErrorDiagnostics.VITE_HUB_R0121({ message: "[vitehub] dataDir must be a non-empty directory path." })
  if (options.host !== "node") throw viteHubErrorDiagnostics.VITE_HUB_R0120({ message: "[vitehub] dataDir requires the node host and a persistent filesystem. Configure remote stores for other hosts." })
  const root = resolve(options.dataDir)
  const file = (name: string) => pathToFileURL(join(root, name)).href
  const kvStore = (store: KVStoreConfig, name?: string): KVStoreConfig => store.driver === "fs-lite"
    ? { ...store, base: store.base ?? join(root, "kv", ...(name ? [name] : [])) }
    : store
  const blobStore = (store: BlobStoreConfig, name?: string): BlobStoreConfig => store.driver === "fs"
    ? { ...store, base: store.base ?? join(root, "blob", ...(name ? [name] : [])) }
    : store
  const kv = options.kv === true ? { driver: "fs-lite" as const } : options.kv
  const cache = options.cache === true || (options.cache && options.cache.driver === "fs-lite" && !options.cache.base)
    ? { driver: "fs-lite" as const, base: join(root, "cache") }
    : options.cache
  const blob = options.blob === true ? { driver: "fs" as const } : options.blob
  const agent = options.agent === true ? {} : options.agent
  const state = agent ? agent.providers?.state ?? {} : undefined
  const sqlState = state && state.driver !== "cloudflare" && state.driver !== "memory" ? state : undefined
  return {
    ...options,
    ...(cache ? { cache } : {}),
    dataDir: root,
    ...(kv ? { kv: Object.hasOwn(kv, "stores")
      ? { ...kv, stores: Object.fromEntries(Object.entries((kv as { stores: Record<string, KVStoreConfig> }).stores).map(([name, store]) => [name, kvStore(store, name)])) }
      : kvStore(kv as KVStoreConfig) } : {}),
    ...(blob ? { blob: Object.hasOwn(blob, "stores")
      ? { ...blob, stores: Object.fromEntries(Object.entries((blob as { stores: Record<string, BlobStoreConfig> }).stores).map(([name, store]) => [name, blobStore(store, name)])) }
      : !(blob as { driver?: string }).driver || (blob as { driver?: string }).driver === "fs" ? { ...blob, driver: "fs" as const, base: Object.hasOwn(blob, "base") ? (blob as { base?: string }).base ?? join(root, "blob") : join(root, "blob") } : blob } : {}),
    ...(agent ? {
      agent: {
        ...agent,
        ...(sqlState ? {
          providers: { ...agent.providers, state: { ...sqlState, driver: sqlState.driver ?? "libsql", url: sqlState.url ?? file("agent-state.sqlite") } },
        } : {}),
        ...(isDefaultAgentJournal(agent.invocations) ? {
          invocations: { ...agent.invocations, databaseUrl: agent.invocations?.databaseUrl ?? file("agent-invocations.sqlite") },
        } : {}),
      },
    } : {}),
    ...(options.workspace ? { workspace: {
      ...(options.workspace === true ? {} : options.workspace),
      root: (options.workspace === true ? undefined : options.workspace.root) ?? join(root, "workspaces"),
    } } : {}),
  }
}

/**
 * The `file:` Agent State URL that the default journal goes next to on the node host, so one writable directory holds
 * both. Undefined for other hosts, remote or memory State, and a journal with its own `databaseUrl`.
 */
export function agentJournalStateUrl(options: ViteHubOptions): string | undefined {
  const agent = options.agent
  if (options.host !== "node" || !agent || agent === true || !isDefaultAgentJournal(agent.invocations) || agent.invocations?.databaseUrl) return
  const state = agent.providers?.state
  if (!state || (state.driver === "memory" || state.driver === "cloudflare") || typeof state.url !== "string") return
  const url = state.url.trim()
  return /^file:/i.test(url) ? url : undefined
}

/** True when the app has Database Definitions and every one of them uses PostgreSQL. */
export function usesOnlyPostgresDatabases(rootDir: string, serverDirs: string[] | undefined, database: DatabaseOptions | undefined): boolean {
  const databases = [...requireOptionalOwner(ownerModules.databaseConfig, "database").discoverAppDatabases(rootDir, { database, serverDirs }).values()]
  return databases.length > 0 && databases.every(entry => entry.dialect === "postgresql")
}

type CloudflareDatabaseOptions = Exclude<DatabaseOptions, false> & { defaultD1?: { name: string, externalBindings: string[] } }

export function explicitWranglerD1Bindings(nitro: unknown, projectWrangler: unknown): string[] {
  const cloudflare = isRecord(nitro) && isRecord(nitro.cloudflare) ? nitro.cloudflare : undefined
  const inline = cloudflare?.wrangler
  return [inline, projectWrangler].flatMap((wrangler) => {
    const entries = isRecord(wrangler) ? wrangler.d1_databases : undefined
    return Array.isArray(entries) ? entries.flatMap((entry: unknown) => isRecord(entry)
      && typeof entry.binding === "string"
      && typeof entry.database_name === "string" && entry.database_name.trim() ? [entry.binding] : []) : []
  })
}

export function withCloudflareD1Default(
  database: CloudflareDatabaseOptions,
  deploymentName: string,
  onlyPostgres: () => boolean,
  externalBindings: string[],
  nuxtHostResource = false,
): CloudflareDatabaseOptions {
  if (database.driver !== undefined && database.driver !== "cloudflare") return database
  if (database.driver === undefined && (database.dialect === "postgresql" || database.connection !== undefined || onlyPostgres())) return database
  const named = database.databaseId !== undefined || database.databaseName !== undefined || database.cloudflare?.http !== undefined
  if (named || database.defaultD1) return { ...database, driver: "cloudflare" }
  const name = `${cloudflareResourceScope(deploymentName) || "app"}-db`
  if (nuxtHostResource) return {
    ...database,
    driver: "cloudflare",
    ...(externalBindings.includes(database.binding?.trim() || "DB") ? { binding: database.binding ?? "DB" } : { databaseName: name }),
  }
  return {
    ...database,
    driver: "cloudflare",
    defaultD1: { name, externalBindings },
  }
}

/**
 * The D1 binding of the Database primitive on Cloudflare, where the default Agent Invocation journal lives.
 * Read the binding of the default or only Database Definition before integration defaults.
 */
export function defaultDatabaseD1Binding(
  host: string,
  database: boolean | CloudflareDatabaseOptions | undefined,
  definitions?: {
    /** Use the implicit default Database when the app has no Database Definition, as the Vite Database plugin does. */
    implicitDefault?: boolean
    /** The directory of `.vitehub/provision.json`, when it is not `root`. A Nuxt app keeps it in the Vite root. */
    provisionRoot?: string
    root: string
    serverDirs?: string[]
  },
): string | undefined {
  if (host !== "cloudflare" || !database) return
  if (!definitions) return
  const { isImplicitDefaultDatabase, resolveDBViteConfig, resolveDefaultDatabase } = requireOptionalOwner(ownerModules.databaseConfig, "database")
  const options = database === true ? undefined : database
  const root = resolve(definitions.root, options?.projectRoot ?? ".")
  const serverDirs = options?.projectRoot !== undefined ? [resolve(root, "server")] : definitions.serverDirs
  const config = resolveDBViteConfig(options, root, { implicitDefault: definitions.implicitDefault, provisionRoot: definitions.provisionRoot, serverDirs })
  const target = resolveDefaultDatabase(config?.databaseNames ?? [])
  if (target.status !== "resolved") return
  const definition = config?.definitions.find(item => item.name === target.name)
  if (options?.defaultD1) return config?.definitionDefaults.cloudflareProjections[target.name]?.binding
  if (definition && isImplicitDefaultDatabase(definition)) return config?.definitionDefaults.cloudflareProjections[target.name]?.binding
  return config?.databases[target.name]?.cloudflare?.binding
    ?? (options?.driver === "cloudflare" ? options.binding?.trim() || "DB" : undefined)
}

/**
 * The `comments` option turns Comments on. It keeps threads in the Database, so it enables `database` when it is unset.
 * `database: false` with Comments on fails. The Console does not turn Comments on.
 *
 * When nothing changes, it returns the same object. `vitehub()` calls it again on the options that the Nuxt module
 * passed to `markCmsStoreFeaturesResolved()`, and a copy would lose that mark.
 */
export function withComments(options: ViteHubOptions): ViteHubOptions {
  if (!options.comments) return options
  if (options.database === false) {
    throw viteHubErrorDiagnostics.VITE_HUB_B0018({ message: "[vitehub] Comments keeps its threads in the Database, and the `comments` option turns Comments on, but `database` is false. Remove `database: false`, or set `comments: false`." })
  }
  return options.database === undefined ? { ...options, database: true } : options
}

/** Analytics turns on the store of its driver: `database`, the default, or `kv`. The store set to `false` fails. */
export function withAnalytics(options: ViteHubOptions): ViteHubOptions {
  if (!options.analytics) return options
  const driver = options.analytics === true ? "database" : options.analytics.driver ?? "database"
  if (driver !== "database" && driver !== "kv") return options
  if (options[driver] === false) throw viteHubErrorDiagnostics.VITE_HUB_ANALYTICS_STORE_OFF({ driver })
  return options[driver] === undefined ? { ...options, [driver]: true } : options
}

/** Web Push keeps subscriptions and keys in the default Database, so it turns on `database`. `database: false` fails. */
export function withWebPush(options: ViteHubOptions): ViteHubOptions {
  if (!options.webPush) return options
  if (options.database === false) throw viteHubErrorDiagnostics.VITE_HUB_WEB_PUSH_DATABASE_OFF()
  return options.database === undefined ? { ...options, database: true } : options
}

/** What `hubWebPush()` needs to know of the app: whether it has Auth, and the `vite-hub` subpaths to import. */
export function webPushPluginOptions({ auth, env }: ViteHubOptions) {
  return {
    auth: Boolean(auth),
    imports: {
      database: "vite-hub/web-push/database",
      env: env === false ? "vite-hub/env/server" : "#vitehub/env/server",
      runtime: "vite-hub/web-push/runtime",
    },
  }
}

/**
 * Connections store grants and activity in the default Database, so they enable `database` when it is unset.
 * `database: false` with `connections` fails.
 */
export function withConnectionsDatabase(options: ViteHubOptions): ViteHubOptions {
  if (!options.connections) return options
  if (options.database === false) {
    throw viteHubErrorDiagnostics.VITE_HUB_R0124({ message: "[vitehub] connections requires database because grants and activity are stored in the app database. Remove `database: false`." })
  }
  return options.database ? options : { ...options, database: true }
}
