import { getActiveCloudflareBinding, getActiveCloudflareRequestScope } from "@vite-hub/internal/runtime/cloudflare-env"
import { withReplicas } from "drizzle-orm/pg-core/async/db"

import { resolveConfigValue } from "../config-value.ts"
import { schemaDatabaseKey } from "./after-commit.ts"
import { databaseCapabilitiesKey, pgliteDatabaseCapabilities, postgresDatabaseCapabilities } from "./capabilities.ts"
import { runPostgresBatch } from "./postgres-batch.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { postgresConnectionUrl } from "./postgres-connection.ts"
import { readPostgresEnvKey } from "./postgres-env.ts"
import { addPostgresQuery, trackPostgresTransactionScopes } from "./postgres-transaction.ts"
import { keepOwnClient } from "./request-stats.ts"

import type { AnyRelations } from "drizzle-orm"
import type { BatchItem } from "drizzle-orm/batch"
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { DatabaseConfigValue, PostgresDatabaseDefinition, RuntimePostgresDatabase } from "../types.ts"
import type { PostgresTransactionQueryOptions } from "./postgres-transaction.ts"

/** A Drizzle database without `$replica`. The client proxy adds it. */
export type PostgresDrizzle<TRelations extends AnyRelations> = PgAsyncDatabase<PgQueryResultHKT, TRelations>

/** Build-time values that apply when the evaluated Definition omits them. */
export interface PostgresDatabaseDefaults {
  binding: string
  url?: DatabaseConfigValue
}

/** One open client of a Postgres driver, with the Drizzle database on it. */
export interface PostgresDriverClient<TRelations extends AnyRelations> {
  db: PostgresDrizzle<TRelations>
  transactionQueryOptions?: PostgresTransactionQueryOptions
  /** Lets queries that already started finish, then closes the client. */
  end: () => unknown
}

/**
 * Opens a client of one Postgres driver: postgres.js or node-postgres. Without `url`, the driver reads the PG*
 * environment variables. Without `max`, the driver opens at most 10 connections. `supabase` marks the primary of a
 * `driver: "supabase"` Definition.
 */
export type PostgresDriverConnect = <TRelations extends AnyRelations>(
  options: { max?: number, relations: TRelations, supabase?: boolean, url?: string },
) => PostgresDriverClient<TRelations>

interface PostgresInstance<TRelations extends AnyRelations> {
  clients: Array<PostgresDriverClient<TRelations>>
  db: PostgresDrizzle<TRelations>
  key: string
}

interface PostgresConnection {
  hyperdrive?: boolean
  key: string
  replicas: string[]
  url?: string
}

/** A database that serves a Postgres Definition without a server. The development runtime passes PGlite. */
export interface LocalPostgresDatabase<TRelations extends AnyRelations> {
  /** Reports whether the local database serves every query, even with a URL or PG* variables: with `driver: "pglite"`, and in app tests. */
  always: () => boolean
  /** True when the local database serves the queries of a Definition without a connection. */
  fallback: boolean
  /** Returns the database for the current query. In app tests, it changes after each reset. */
  get: () => PostgresDrizzle<TRelations>
}

type OpenClient = Pick<PostgresDriverClient<AnyRelations>, "end">

const sharedClients = new Set<OpenClient>()
const closingClients = new WeakMap<OpenClient, Promise<void>>()
const emptyReplicas: string[] = []
const boundMethods = new WeakMap<object, Map<PropertyKey, { bound: unknown, raw: unknown }>>()

function bindMethod<TInstance extends PostgresDrizzle<AnyRelations>>(instance: TInstance, property: PropertyKey, value: { bind(thisArg: TInstance): unknown }): unknown {
  let cache = boundMethods.get(instance)
  if (!cache) {
    cache = new Map()
    boundMethods.set(instance, cache)
  }
  const entry = cache.get(property)
  if (entry?.raw === value) return entry.bound
  const bound = value.bind(instance)
  cache.set(property, { bound, raw: value })
  return bound
}

function endSharedClient(client: OpenClient): Promise<void> {
  let closing = closingClients.get(client)
  if (!closing) {
    closing = (async () => client.end())()
      .then(() => {}, (error: unknown) => console.error("[vitehub] Failed to close a Postgres client.", error))
      .finally(() => sharedClients.delete(client))
    closingClients.set(client, closing)
  }
  return closing
}

/**
 * Ends every Postgres client that this process opened outside a Worker request: the Default and Named Databases,
 * their read replicas, and clients that a new URL replaced. It opens no client. The Node server calls it when it stops.
 */
export function closePostgresClients(): Promise<void> {
  return Promise.all([...sharedClients].map(endSharedClient)).then(() => {})
}

function readHyperdriveConnectionString(binding: unknown) {
  if (!binding || Object(binding) !== binding) return
  const connectionString: unknown = Reflect.get(Object(binding), "connectionString")
  return typeof connectionString === "string" && connectionString ? connectionString : undefined
}

/**
 * Receives the notices of the server. postgres.js prints each one on stdout by default, so every `CREATE ... IF NOT
 * EXISTS` that KV, leases or Queue run at boot printed a NOTICE object. This drops notices and keeps warnings visible.
 * Errors are not notices: they reject the query.
 */
export function printPostgresWarning(notice: { message?: string, severity?: string }) {
  if (notice.severity === "WARNING") console.warn(`[vitehub] Postgres warning: ${notice.message}`)
}

/**
 * Creates the Drizzle client for a Postgres Database Definition with the client of one driver.
 *
 * A Cloudflare Hyperdrive binding takes precedence over `connection.url`. With `connection.replicas`, the database
 * comes from Drizzle's `withReplicas()`, and `db.$replica` reads from one replica. Hyperdrive has one origin, so it
 * skips the replicas, and so does the local database. Then `db.$replica` is the database itself. On Cloudflare
 * Workers, each request gets its own client because Workers cannot reuse a socket across requests. Cloudflare limits
 * concurrent connections per request, so that client opens at most 5, and Hyperdrive pools the origin connections.
 * Node keeps separate pools for Hyperdrive and the configured connection, and `connection.max` limits each of its clients. Without any connection, `local` serves the queries.
 */
export function createDriverPostgresDatabase<TSchema extends Record<string, unknown>, TRelations extends AnyRelations>(
  connect: PostgresDriverConnect,
  definition: PostgresDatabaseDefinition<TSchema, TRelations>,
  defaults: PostgresDatabaseDefaults,
  local?: LocalPostgresDatabase<TRelations>,
): RuntimePostgresDatabase<TSchema, TRelations> {
  const bindingName = definition.cloudflare?.binding?.trim() || defaults.binding
  const requestInstances = new WeakMap<object, PostgresInstance<TRelations>>()
  const schemaIdentities = new Map<string, object>()
  let hyperdriveInstance: PostgresInstance<TRelations> | undefined
  let sharedInstance: PostgresInstance<TRelations> | undefined
  let warnedHyperdriveReplicas = false
  const { relations } = definition
  const configuredReplicas = definition.connection?.replicas
  const rawUrl = definition.connection?.url ?? defaults.url
  const staticUrl = typeof rawUrl === "string" ? rawUrl.trim() : undefined

  function schemaIdentity(key: string): object {
    let identity = schemaIdentities.get(key)
    if (!identity) {
      identity = {}
      schemaIdentities.set(key, identity)
    }
    return identity
  }

  function resolveReplicas(): string[] {
    if (!configuredReplicas?.length) return emptyReplicas
    const urls: string[] = []
    for (const replica of configuredReplicas) {
      const url = resolveConfigValue(replica)?.trim()
      if (url) urls.push(url)
    }
    return urls
  }

  function missingConnection(requestScoped: boolean) {
    if (definition.driver === "supabase") return databaseErrorDiagnostics.DATABASE_MISSING_CONNECTION({ database: definition.name, needs: "`SUPABASE_DB_URL` or `connection.url`" })
    const needs = requestScoped
      ? `the Cloudflare Hyperdrive binding "${bindingName}" or \`connection.url\``
      : `the Cloudflare Hyperdrive binding "${bindingName}", \`connection.url\`, or PG* environment variables such as \`PGHOST\``
    return databaseErrorDiagnostics.DATABASE_MISSING_CONNECTION({ database: definition.name, needs })
  }

  function resolveConnection(requestScoped: boolean): PostgresConnection | undefined {
    const hyperdriveUrl = readHyperdriveConnectionString(getActiveCloudflareBinding<unknown>(bindingName))
    if (hyperdriveUrl) {
      if (!warnedHyperdriveReplicas && resolveReplicas().length) {
        warnedHyperdriveReplicas = true
        console.warn(`[vitehub] Database "${definition.name}" uses the Hyperdrive binding "${bindingName}", which has one origin, so it ignores \`connection.replicas\`. \`db.$replica\` queries the Hyperdrive origin.`)
      }
      return { hyperdrive: true, key: hyperdriveUrl, replicas: emptyReplicas, url: hyperdriveUrl }
    }
    const replicas = resolveReplicas()
    const url = resolveConfigValue(rawUrl)?.trim()
    if (url) return { key: replicas.length ? `${url}\n${replicas.join("\n")}` : url, replicas, url }
    const envKey = requestScoped || definition.driver === "supabase" ? undefined : readPostgresEnvKey()
    if (envKey) return { key: replicas.length ? `${envKey}\n${replicas.join("\n")}` : envKey, replicas }
  }

  function createInstance(connection: PostgresConnection, requestScoped: boolean): PostgresInstance<TRelations> {
    const max = requestScoped ? 5 : definition.connection?.max
    const options = { relations, ...max === undefined ? {} : { max } }
    const primary = connect<TRelations>({ ...options, ...connection.url ? { url: connection.url } : {}, ...definition.driver === "supabase" && { supabase: true } })
    const replicas = connection.replicas.map(url => connect<TRelations>({ ...options, url }))
    for (const { db, transactionQueryOptions } of [primary, ...replicas]) trackPostgresTransactionScopes(db, transactionQueryOptions)
    Object.defineProperty(primary.db, schemaDatabaseKey, { configurable: true, value: schemaIdentity(connection.key) })
    const [first, ...rest] = replicas.map(replica => replica.db)
    const db = first ? keepOwnClient(withReplicas(primary.db, [first, ...rest]), Reflect.get(primary.db, "$client")) : primary.db
    addPostgresQuery(db, primary.db, primary.transactionQueryOptions)
    return { clients: [primary, ...replicas], db, key: connection.key }
  }

  function workerRequestScope() {
    const scope = getActiveCloudflareRequestScope()
    return scope && (globalThis.navigator?.userAgent === "Cloudflare-Workers" || typeof Reflect.get(globalThis, "WebSocketPair") === "function") ? scope : undefined
  }

  function getDb() {
    if (local?.always()) return local.get()
    const scope = workerRequestScope()
    if (!scope && sharedInstance && !configuredReplicas?.length && !getActiveCloudflareBinding<unknown>(bindingName)) {
      const url = staticUrl !== undefined ? staticUrl : resolveConfigValue(rawUrl)?.trim()
      if (url) {
        if (sharedInstance.key === url) return sharedInstance.db
      }
      else if (definition.driver !== "supabase") {
        const envKey = readPostgresEnvKey()
        if (envKey && sharedInstance.key === envKey) return sharedInstance.db
      }
    }
    const connection = resolveConnection(Boolean(scope))
    if (!connection) {
      if (local?.fallback) return local.get()
      throw missingConnection(Boolean(scope))
    }
    if (scope) {
      const cached = requestInstances.get(scope)
      if (cached?.key === connection.key) return cached.db
      const instance = createInstance(connection, true)
      requestInstances.set(scope, instance)
      return instance.db
    }

    const previous = connection.hyperdrive ? hyperdriveInstance : sharedInstance
    if (previous?.key === connection.key) return previous.db
    const instance = createInstance(connection, false)
    if (connection.hyperdrive) hyperdriveInstance = instance
    else sharedInstance = instance
    for (const client of instance.clients) sharedClients.add(client)
    for (const client of previous?.clients ?? []) void endSharedClient(client)
    return instance.db
  }

  const readConnectionUrl = () => {
    if (local?.always()) throw databaseErrorDiagnostics.DATABASE_CONNECTION_URL_ON_PGLITE({ database: definition.name })
    const requestScoped = Boolean(workerRequestScope())
    const connection = resolveConnection(requestScoped)
    if (!connection) throw missingConnection(requestScoped)
    return connection.url
  }
  const runBatch = async (queries: readonly BatchItem<"pg">[]) => await runPostgresBatch(getDb(), queries)

  // SAFETY: Every property read forwards to the Drizzle database for the active request or process.
  return new Proxy({} as RuntimePostgresDatabase<TSchema, TRelations>, {
    get(_, property) {
      if (property === postgresConnectionUrl) return readConnectionUrl
      if (property === "then") return
      if (property === databaseCapabilitiesKey) {
        const onPglite = local && (local.always() || (local.fallback && !resolveConnection(Boolean(workerRequestScope()))))
        return onPglite ? pgliteDatabaseCapabilities : postgresDatabaseCapabilities
      }
      if (property === "batch") return runBatch
      const instance = getDb()
      if (property === "$replica" && !Reflect.has(instance, "$replica")) return instance
      const value: unknown = Reflect.get(instance, property)
      return typeof value === "function" && !Object.hasOwn(instance, property) ? bindMethod(instance, property, value) : value
    },
    getPrototypeOf: () => Object.getPrototypeOf(getDb()),
  })
}
