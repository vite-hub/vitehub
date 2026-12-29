import { getActiveCloudflareBinding } from "@vite-hub/internal/runtime/cloudflare-env"
import { NoopLogger } from "drizzle-orm"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { d1Codecs } from "drizzle-orm/d1/codecs"
import { SQLiteAsyncDatabase, SQLiteAsyncPreparedQuery, SQLiteAsyncSession, SQLiteDialect } from "drizzle-orm/sqlite-core"

import { resolveConfigValue } from "../config-value.ts"
import { runBatchWithCommitHooks, schemaDatabaseKey, transactionDatabaseKey } from "./after-commit.ts"
import { d1DatabaseCapabilities, d1HttpDatabaseCapabilities, databaseCapabilitiesKey, libsqlDatabaseCapabilities, sqliteDatabaseCapabilities, unsupportedDatabaseOperation } from "./capabilities.ts"
import { type ResolvedD1HttpConnection, resolveCloudflareD1HttpConnection } from "./d1-http-config.ts"
import { checkD1Limits, checkLibsqlD1Limits } from "./d1-limits.ts"
import { useD1Session } from "./d1-sessions.ts"
import { keepOwnClient, trackD1Database, trackLibsqlClient } from "./request-stats.ts"
import { postgresConnectionUrl } from "./postgres-connection.ts"
import { addSqliteQuery, withSqliteQuery } from "./sqlite-query.ts"

import type { Client } from "@libsql/client"
import type { AnyRelations } from "drizzle-orm"
import type { SQLiteAsyncPreparedQueryConfig, SQLiteAsyncTransaction } from "drizzle-orm/sqlite-core"
import type { DatabaseCapabilities } from "./capabilities.ts"
import type { D1HttpClient } from "./d1-http.ts"
import type { RuntimeDrizzleDatabase, RuntimeDrizzleDatabaseConfig, SchemaRelations } from "../types.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

type PrepareQueryArgs<TRelations extends AnyRelations> = Parameters<SQLiteAsyncSession<"async", unknown, TRelations>["prepareQuery"]>

interface RemoteSessionClient {
  all: (sql: string, params: unknown[], rowMode?: "array" | "object") => Promise<unknown>
  get: (sql: string, params: unknown[], rowMode?: "array" | "object") => Promise<unknown>
  run: (sql: string, params: unknown[]) => Promise<unknown>
}

class DeferredD1HttpSession<TRelations extends AnyRelations> extends SQLiteAsyncSession<"async", unknown, TRelations> {
  private readonly loadDb: () => Promise<RuntimeDrizzleDatabase<Record<string, unknown>, TRelations>>
  private readonly logger = new NoopLogger()

  constructor(dialect: SQLiteDialect, loadDb: () => Promise<RuntimeDrizzleDatabase<Record<string, unknown>, TRelations>>) {
    super(dialect, "async")
    this.loadDb = loadDb
  }

  private async remoteClient(): Promise<RemoteSessionClient> {
    const db = await this.loadDb()
    const session: unknown = Reflect.get(db, "session")
    // SAFETY: `createCloudflareD1HttpResolver()` returns a Drizzle `SqliteRemoteDatabase` whose `session.client` holds the proxy executors.
    return Reflect.get(Object(session), "client") as RemoteSessionClient
  }

  prepareQuery(
    query: PrepareQueryArgs<TRelations>[0],
    mode: PrepareQueryArgs<TRelations>[1],
    _prepare: PrepareQueryArgs<TRelations>[2],
    executeMethod?: PrepareQueryArgs<TRelations>[3],
    mapper?: PrepareQueryArgs<TRelations>[4],
  ) {
    const rowMode = mode === "arrays" ? "array" : "object"
    return new SQLiteAsyncPreparedQuery<SQLiteAsyncPreparedQueryConfig & { type: "async" }>("async", executeMethod, {
      all: async params => await (await this.remoteClient()).all(query.sql, params, rowMode),
      get: async params => await (await this.remoteClient()).get(query.sql, params, rowMode),
      run: async params => await (await this.remoteClient()).run(query.sql, params),
    }, query, mapper, mode, this.logger, false)
  }

  async batch(queries: readonly unknown[]) {
    const db = await this.loadDb()
    const batchMethod: unknown = Reflect.get(db, "batch")
    if (typeof batchMethod !== "function") throw unsupportedDatabaseOperation(d1HttpDatabaseCapabilities, "batch")
    return await Reflect.apply(batchMethod, db, [queries])
  }

  transaction<T>(_transaction: (tx: SQLiteAsyncTransaction<"async", unknown, TRelations>) => Promise<T>): Promise<T> {
    return Promise.reject(unsupportedDatabaseOperation(d1HttpDatabaseCapabilities, "transaction"))
  }
}

class DeferredD1HttpDatabase<TRelations extends AnyRelations> extends SQLiteAsyncDatabase<"async", unknown, TRelations> {
  private readonly deferredSession: DeferredD1HttpSession<TRelations>

  constructor(dialect: SQLiteDialect, session: DeferredD1HttpSession<TRelations>, relations: TRelations) {
    super("async", dialect, session, relations)
    this.deferredSession = session
  }

  batch(queries: readonly unknown[]) {
    return this.deferredSession.batch(queries)
  }
}

function createDeferredD1HttpDatabase<TSchema extends Record<string, unknown>, TRelations extends AnyRelations>(
  config: RuntimeDrizzleDatabaseConfig,
  relations: TRelations,
  target: string,
  loadDb: () => Promise<RuntimeDrizzleDatabase<TSchema, TRelations>>,
): RuntimeDrizzleDatabase<TSchema, TRelations> {
  const dialect = new SQLiteDialect({ codecs: d1Codecs })
  const session = new DeferredD1HttpSession<TRelations>(dialect, loadDb)
  const database = new DeferredD1HttpDatabase(dialect, session, relations)
  const deferredClient: D1HttpClient = {
    migrationsTable: config.cloudflare?.migrationsTable ?? "d1_migrations",
    protocol: "d1-http",
    query: async (sql, params, mode) => {
      const db = await loadDb()
      // SAFETY: `createCloudflareD1HttpResolver()` sets `$client` to a `D1HttpClient`.
      const client = Reflect.get(db, "$client") as D1HttpClient
      return await client.query(sql, params, mode)
    },
    target,
  }
  // SAFETY: `DeferredD1HttpDatabase` implements the async SQLite Drizzle surface and delegates execution to the loaded D1 HTTP database.
  return keepOwnClient(addSqliteQuery(database, async (text, params) => await (await loadDb()).$query(text, params)), deferredClient) as unknown as RuntimeDrizzleDatabase<TSchema, TRelations>
}

interface D1PreparedStatement {
  bind: (...params: unknown[]) => {
    all: () => Promise<{ results: Record<string, unknown>[] }>
    raw: () => Promise<unknown[][]>
    run: () => Promise<unknown>
  }
}

interface D1DatabaseLike {
  batch: (statements: unknown[]) => Promise<Array<{ results: Record<string, unknown>[] }>>
  prepare: (query: string) => D1PreparedStatement
  withSession?: (constraint: string) => D1DatabaseLike & { getBookmark: () => string | null }
}

export interface LibsqlClientFactory {
  createClient: (options: { authToken?: string, url: string }) => Client
  /** Builds Drizzle's libSQL database on the client, as `createLibsqlDrizzle()` does. It must import no libSQL client. */
  drizzle: (client: Client, config: { relations: AnyRelations }) => unknown
}

/**
 * libSQL for a local SQLite database, from `#vitehub/database/libsql`. A Cloudflare build without a remote libSQL URL
 * resolves that import to `undefined`, so the Worker ships no libSQL client.
 */
export interface LocalSqlite extends LibsqlClientFactory {
  /** The in-memory database of app tests. See `createTestDatabaseClient()`. */
  createTestClient: (root: string, migrationsDir: string) => Client
  resolveLocalUrl: (url: string) => string
}

interface DrizzleSqliteAdapterOptions {
  libsql?: LibsqlClientFactory
  requireRemoteUrl: boolean
  resolveLocalUrl?: (url: string) => string
  missingConnection: string
}

export function isRemoteSqliteUrl(url: string) {
  return /^(?:libsql:|https?:\/\/)/i.test(url)
}

const boundMethodCache = new WeakMap<object, Map<PropertyKey, { bound: Function, raw: Function }>>()

function getBoundMethod<TInstance extends object>(instance: TInstance, prop: PropertyKey, value: Function): Function {
  let methods = boundMethodCache.get(instance)
  if (!methods) {
    methods = new Map()
    boundMethodCache.set(instance, methods)
  }
  const cached = methods.get(prop)
  if (cached && cached.raw === value) return cached.bound
  const bound = value.bind(instance)
  methods.set(prop, { bound, raw: value })
  return bound
}

function createSessionDispatchingD1(bindingName: string, binding: D1DatabaseLike): D1DatabaseLike {
  const active = (): D1DatabaseLike => useD1Session(bindingName, binding) ?? binding
  const wrapper: object = Object.create(binding)
  Reflect.set(wrapper, "prepare", (query: string) => active().prepare(query))
  Reflect.set(wrapper, "batch", (statements: unknown[]) => active().batch(statements))
  const rawExec: unknown = Reflect.get(binding, "exec", binding)
  if (typeof rawExec === "function") {
    Reflect.set(wrapper, "exec", (query: string) => {
      const current = active()
      const exec: unknown = Reflect.get(current, "exec", current)
      return typeof exec === "function" ? Reflect.apply(exec, current, [query]) : Reflect.apply(rawExec, binding, [query])
    })
  }
  for (const name of ["dump", "withSession"]) {
    const value: unknown = Reflect.get(binding, name, binding)
    if (typeof value === "function") Reflect.set(wrapper, name, value.bind(binding))
  }
  Reflect.set(wrapper, "getBookmark", () => {
    const current = active()
    const fn: unknown = Reflect.get(current, "getBookmark", current)
    return typeof fn === "function" ? Reflect.apply(fn, current, []) : null
  })
  // SAFETY: `wrapper` inherits from `binding` and dispatches D1 methods to the active request session when present.
  return wrapper as D1DatabaseLike
}

/** `relations` holds every table of the schema, so `db.query.<table>` reads each one. */
export function createDrizzleSqliteAdapter<TSchema extends Record<string, unknown>, TRelations extends AnyRelations = SchemaRelations<TSchema>>(
  config: RuntimeDrizzleDatabaseConfig,
  relations: TRelations,
  options: DrizzleSqliteAdapterOptions,
) {
  const d1Instances = new WeakMap<D1DatabaseLike, RuntimeDrizzleDatabase<TSchema, TRelations>>()
  type HttpDatabase = RuntimeDrizzleDatabase<TSchema, TRelations>
  type HttpResolver = (snapshot?: ResolvedD1HttpConnection) => HttpDatabase
  const rawUrl = config.connection?.url
  const rawAuthToken = config.connection?.authToken
  const hasStaticUrl = typeof rawUrl === "string"
  const hasStaticAuthToken = rawAuthToken === undefined || typeof rawAuthToken === "string"
  const bindingName = config.cloudflare?.binding
  let d1HttpResolver: HttpResolver | undefined
  let d1HttpLoading: Promise<HttpResolver> | undefined
  let deferred: { database: HttpDatabase, snapshot: ResolvedD1HttpConnection } | undefined
  let libsqlInstance: RuntimeDrizzleDatabase<TSchema, TRelations> | undefined
  let libsqlInstanceToken: string | undefined
  let libsqlInstanceUrl: string | undefined
  let libsqlClient: Client | undefined
  let remoteNoticeShown = false

  function loadD1HttpResolver(): Promise<HttpResolver> {
    if (d1HttpResolver) return Promise.resolve(d1HttpResolver)
    return d1HttpLoading ??= import("./d1-http.ts").then(({ createCloudflareD1HttpResolver }) => {
      d1HttpResolver = createCloudflareD1HttpResolver<TSchema, TRelations>(config, relations)
      deferred = undefined
      return d1HttpResolver
    }).catch((error: unknown) => {
      d1HttpLoading = undefined
      throw error
    })
  }

  function getD1HttpDb(): RuntimeDrizzleDatabase<TSchema, TRelations> {
    if (d1HttpResolver) return d1HttpResolver()
    const snapshot = resolveCloudflareD1HttpConnection(config)
    const { target, token, url } = snapshot
    if (deferred?.snapshot.url === url && deferred.snapshot.token === token) return deferred.database
    const identity = {}
    const database = createDeferredD1HttpDatabase<TSchema, TRelations>(config, relations, target, () => loadD1HttpResolver().then((resolve) => {
      const loaded = resolve(snapshot)
      if (!Reflect.has(loaded, schemaDatabaseKey)) Object.defineProperty(loaded, schemaDatabaseKey, { value: identity })
      return loaded
    }))
    Object.defineProperty(database, schemaDatabaseKey, { value: identity })
    deferred = { database, snapshot }
    return database
  }

  function getDb() {
    if (config.remote) {
      if (!remoteNoticeShown) {
        remoteNoticeShown = true
        const databaseId = resolveConfigValue(config.cloudflare?.databaseId)?.trim()
        console.warn(`[vitehub] Database "${config.name}" is remote: \`vite dev\` queries the real D1 database${databaseId ? ` ${databaseId}` : ""} over HTTP. Writes change real data.`)
      }
      return getD1HttpDb()
    }

    const d1Binding = bindingName
      ? getActiveCloudflareBinding<D1DatabaseLike>(bindingName)
      : undefined

    if (d1Binding) {
      const cached = d1Instances.get(d1Binding)
      if (cached) return cached

      const replicated = Boolean(config.cloudflare?.readReplication && bindingName)
      const target = replicated && bindingName ? createSessionDispatchingD1(bindingName, d1Binding) : d1Binding
      // SAFETY: Drizzle's D1 database with `$query()` is the runtime type of a D1 Database; D1 rejects `transaction()` before it runs.
      const instance = withSqliteQuery(drizzleD1(checkD1Limits(trackD1Database(target)), { relations })) as unknown as RuntimeDrizzleDatabase<TSchema, TRelations>
      if (replicated && bindingName) {
        Object.defineProperty(instance, "$client", {
          configurable: true,
          enumerable: true,
          get: () => useD1Session(bindingName, d1Binding) ?? d1Binding,
        })
      }
      else {
        keepOwnClient(instance, d1Binding)
      }
      Object.defineProperty(instance, schemaDatabaseKey, { value: d1Binding })
      d1Instances.set(d1Binding, instance)
      return instance
    }

    if (config.cloudflare?.http) return getD1HttpDb()

    if (libsqlInstance && hasStaticUrl && hasStaticAuthToken) return libsqlInstance

    const url = hasStaticUrl ? rawUrl : resolveConfigValue(rawUrl)
    const authToken = hasStaticAuthToken ? rawAuthToken : resolveConfigValue(rawAuthToken)
    if (libsqlInstance && libsqlInstanceUrl === url && libsqlInstanceToken === authToken) {
      return libsqlInstance
    }
    if (!url || !options.libsql || (options.requireRemoteUrl && !isRemoteSqliteUrl(url))) {
      throw databaseErrorDiagnostics.DATABASE_MISSING_CONNECTION({ database: config.name, needs: options.missingConnection })
    }

    const client = options.libsql.createClient({
      authToken,
      url: options.resolveLocalUrl ? options.resolveLocalUrl(url) : url,
    })
    let instance: RuntimeDrizzleDatabase<TSchema, TRelations>
    try {
      // SAFETY: The injected libSQL adapters expose the same Drizzle database contract as the runtime schema generic.
      // Local SQLite stands in for the D1 binding in a dev server for Cloudflare, so it rejects what D1 rejects.
      instance = keepOwnClient(withSqliteQuery(Object(options.libsql.drizzle(
        trackLibsqlClient(config.cloudflare && config.localLimits === "d1" ? checkLibsqlD1Limits(client) : client),
        { relations },
      ))), client) as RuntimeDrizzleDatabase<TSchema, TRelations>
    }
    catch (error) {
      client.close()
      throw error
    }

    libsqlClient?.close()
    libsqlClient = client
    libsqlInstance = instance
    libsqlInstanceToken = authToken
    libsqlInstanceUrl = url

    return libsqlInstance
  }

  function capabilities(): DatabaseCapabilities {
    if (config.remote) return d1HttpDatabaseCapabilities
    const bindingName = config.cloudflare?.binding
    if (bindingName && getActiveCloudflareBinding<D1DatabaseLike>(bindingName)) return d1DatabaseCapabilities
    if (config.cloudflare?.http) return d1HttpDatabaseCapabilities
    if (config.cloudflare && config.localLimits === "d1") return d1DatabaseCapabilities
    const url = resolveConfigValue(config.connection?.url)
    return url && isRemoteSqliteUrl(url) ? libsqlDatabaseCapabilities : sqliteDatabaseCapabilities
  }

  function batch(this: HttpDatabase, statements: readonly unknown[]) {
    return runBatchWithCommitHooks(statements, () => Reflect.apply(Reflect.get(this, "batch"), this, [statements]))
  }

  // SAFETY: the get trap reads each property from the active Drizzle database, so the proxy has its full shape.
  return new Proxy({} as RuntimeDrizzleDatabase<TSchema, TRelations>, {
    get(_, prop) {
      if (prop === postgresConnectionUrl) return undefined
      if (prop === databaseCapabilitiesKey) return capabilities()
      if (prop === "transaction") {
        const active = capabilities()
        if (!active.transaction) return async () => { throw unsupportedDatabaseOperation(active, "transaction") }
      }
      const instance = getDb()
      if (prop === "batch") return getBoundMethod(instance, prop, batch)
      if (prop === transactionDatabaseKey) return instance
      const value = instance[prop as keyof RuntimeDrizzleDatabase<TSchema, TRelations>]
      return typeof value === "function" ? getBoundMethod(instance, prop, value) : value
    },
    getPrototypeOf: () => Object.getPrototypeOf(getDb()),
  }) as RuntimeDrizzleDatabase<TSchema, TRelations>
}
