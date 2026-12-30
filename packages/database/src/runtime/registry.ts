import virtualSchema from "#vitehub/database/schema"
import { readPostgresConnectionUrl } from "./postgres-connection.ts"

import { createAgentDatabase, createDatabaseBindingLookup, pingDatabaseEntries } from "./agent.ts"
import { getRuntimeDatabases } from "./drizzle-runtime.ts"
import { createUseDatabase } from "./use-database.ts"

import type { DatabaseD1Binding } from "./agent.ts"
import type { DatabaseCapabilities } from "./capabilities.ts"
import type { AnyRelations } from "drizzle-orm"
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"
import type { DatabaseMigrationStatus } from "./migration-status.ts"
import type { DatabaseDialect, MergeDatabaseRelations, RuntimeDrizzleDatabase, RuntimePostgresDatabase, SchemaRelations } from "../types.ts"

type DrizzleRuntimeDatabase<TSchema extends Record<string, unknown>, TDialect extends DatabaseDialect, TRelations extends AnyRelations, TClient> = TDialect extends "postgresql"
  ? RuntimePostgresDatabase<TSchema, TRelations, TClient>
  : RuntimeDrizzleDatabase<TSchema, TRelations>

export interface RuntimeDatabaseEntry<
  TSchema extends Record<string, unknown>,
  TDialect extends DatabaseDialect = "sqlite",
  TRelations extends AnyRelations = SchemaRelations<TSchema>,
  TClient = unknown,
> {
  /** What the driver of this Database can do, such as `transaction: false` on Cloudflare D1. */
  readonly capabilities: DatabaseCapabilities
  db: DrizzleRuntimeDatabase<TSchema, TDialect, TRelations, TClient>
  /** Every table of the schema, with the relations of the Definition, its Nuxt layers, and contributed tables. */
  relations: TRelations
  schema: TSchema
}

/** The Databases of the app. ViteHub generates this registry from the Database Definitions. */
export interface DatabaseRegistry {}

type RegisteredDatabaseSchema<Name extends keyof DatabaseRegistry> = DatabaseRegistry[Name] extends {
  schema: infer TSchema extends Record<string, unknown>
} ? TSchema : never

type RegisteredDatabaseDialect<Name extends keyof DatabaseRegistry> = DatabaseRegistry[Name] extends {
  dialect: infer TDialect extends DatabaseDialect
} ? TDialect : "sqlite"

type RegisteredDatabaseClient<Name extends keyof DatabaseRegistry> = DatabaseRegistry[Name] extends { client: infer TClient } ? TClient : unknown

type RegisteredDatabaseRelations<Name extends keyof DatabaseRegistry> = DatabaseRegistry[Name] extends { relations: infer TRelations }
  ? TRelations extends readonly unknown[]
    ? MergeDatabaseRelations<RegisteredDatabaseSchema<Name>, TRelations>
    : TRelations extends AnyRelations ? TRelations : SchemaRelations<RegisteredDatabaseSchema<Name>>
  : SchemaRelations<RegisteredDatabaseSchema<Name>>

type RuntimeDatabaseRegistry = {
  [Name in keyof DatabaseRegistry]: RuntimeDatabaseEntry<RegisteredDatabaseSchema<Name>, RegisteredDatabaseDialect<Name>, RegisteredDatabaseRelations<Name>, RegisteredDatabaseClient<Name>>
}

type DefaultDatabaseEntry = RuntimeDatabaseRegistry extends { default: infer TEntry }
  ? TEntry
  : RuntimeDatabaseEntry<typeof virtualSchema>

type RuntimeDatabaseLookup = RuntimeDatabaseRegistry & {
  default: DefaultDatabaseEntry
} & Record<string, RuntimeDatabaseEntry<Record<string, unknown>>>

function deferred<T extends object>(resolve: () => T, bindMethods = false): T {
  let cachedTarget: T | undefined
  let boundCache: Map<PropertyKey, { bound: Function, raw: Function }> | undefined
  // SAFETY: Every trap forwards to the resolved object, so the proxy behaves as that object.
  return new Proxy({} as T, {
    get: (_, property) => {
      const target = resolve()
      const value: unknown = Reflect.get(target, property, target)
      if (!bindMethods || property === "$client" || typeof value !== "function") return value
      if (target !== cachedTarget) {
        cachedTarget = target
        boundCache = new Map()
      }
      const cached = boundCache!.get(property)
      if (cached && cached.raw === value) return cached.bound
      const bound = value.bind(target)
      boundCache!.set(property, { bound, raw: value })
      return bound
    },
    getOwnPropertyDescriptor: (_, property) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(resolve(), property)
      return descriptor && { ...descriptor, configurable: true }
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(resolve()),
    has: (_, property) => Reflect.has(resolve(), property),
    ownKeys: () => Reflect.ownKeys(resolve()),
  })
}

// SAFETY: generated registry declarations specialize the runtime database lookup by name.
export const databases = deferred(() => getRuntimeDatabases().databases) as RuntimeDatabaseLookup

/** The default Database, as a Drizzle database. Each query connects on first use. */
// SAFETY: generated schema declarations specialize the default runtime database schema.
export const db = deferred(() => getRuntimeDatabases().databases.default.db, true) as DefaultDatabaseEntry["db"]

/**
 * The schema of the default Database.
 *
 * The generated registry types the default database, and the virtual schema is that database's schema. The package
 * resolves `#vitehub/database/schema` through its own `imports` field, so an app cannot augment that module for this
 * file. The registry is the one type source.
 */
// SAFETY: the generated registry gives the schema type of the default database.
export const schema = deferred(() => virtualSchema) as DefaultDatabaseEntry["schema"]

/**
 * The `tx` of `db.transaction()` on a Database, by name: `DatabaseTransaction` for the default Database, or
 * `DatabaseTransaction<"analytics">`. It has `tx.$query()`.
 */
export type DatabaseTransaction<Name extends keyof RuntimeDatabaseLookup = "default"> = Parameters<Parameters<RuntimeDatabaseLookup[Name]["db"]["transaction"]>[0]>[0]

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never

type DefaultDatabaseName = "default" extends keyof RuntimeDatabaseRegistry
  ? "default"
  : true extends IsUnion<keyof RuntimeDatabaseRegistry> ? never : keyof RuntimeDatabaseRegistry

type SeedDatabase<TDatabase extends { _: { relations: AnyRelations } }> = TDatabase extends { readonly $client: unknown }
  ? Omit<TDatabase, "$client" | "$query" | "transaction"> & Pick<PgAsyncDatabase<PgQueryResultHKT, TDatabase["_"]["relations"]>, "transaction"> & { readonly $client: unknown }
  : Omit<TDatabase, "$query" | "transaction"> & Pick<SQLiteAsyncDatabase<"async", unknown, TDatabase["_"]["relations"]>, "transaction">

/**
 * The default export of a seed file, which `vitehub seed` runs. Name the database for its tables:
 * `export default (async ({ db, schema }) => { ... }) satisfies DatabaseSeed<"analytics">`.
 * A Postgres seed's raw client is `unknown` because the seed target, not the server driver, selects it.
 * `db.$query()` is only on the server database. Use `db.execute()` in a Postgres seed, and `db.run()` or `db.all()` in
 * a SQLite seed.
 */
export type DatabaseSeed<Name extends keyof RuntimeDatabaseLookup = "default"> = (
  context: { db: SeedDatabase<RuntimeDatabaseLookup[Name]["db"]>, schema: RuntimeDatabaseLookup[Name]["schema"] },
) => Promise<void> | void

let cachedRuntime: ReturnType<typeof getRuntimeDatabases> | undefined
let cachedDatabases: ReturnType<typeof getRuntimeDatabases>["databases"] | undefined
let cachedConfigured: ReturnType<typeof getRuntimeDatabases>["configured"] | undefined
let cachedUseDatabase: ReturnType<typeof createUseDatabase<RuntimeDatabaseEntry<Record<string, unknown>>>> | undefined

/** Returns the default or only Database without a name; unknown or ambiguous names throw with the available choices. */
export function useDatabase<Name extends DefaultDatabaseName = DefaultDatabaseName>(
  ...name: [DefaultDatabaseName] extends [never] ? [name: never] : []
): RuntimeDatabaseRegistry[Name]
export function useDatabase<Name extends keyof RuntimeDatabaseRegistry>(name: Name): RuntimeDatabaseRegistry[Name]
export function useDatabase(name?: string): RuntimeDatabaseEntry<Record<string, unknown>> {
  const runtime = getRuntimeDatabases()
  if (
    !cachedUseDatabase
    || runtime !== cachedRuntime
    || runtime.databases !== cachedDatabases
    || runtime.configured !== cachedConfigured
  ) {
    cachedRuntime = runtime
    cachedDatabases = runtime.databases
    cachedConfigured = runtime.configured
    cachedUseDatabase = createUseDatabase(runtime.databases, [...runtime.configured])
  }
  return cachedUseDatabase(name)
}

const lookupDatabaseBinding = createDatabaseBindingLookup(databases)

/**
 * Return the Cloudflare D1 binding of a Database, or the request's D1 session with read replication. Exposes the shared
 * prepare/batch API for consumers such as the D1 Agent Invocation store. Throws `DATABASE_NO_D1_BINDING` when the Database
 * does not run on a D1 binding here, and `DATABASE_NOT_FOUND` for an unknown name.
 */
export function useDatabaseBinding(name: "default" | keyof RuntimeDatabaseRegistry): DatabaseD1Binding {
  return lookupDatabaseBinding(name)
}

/**
 * Runs `SELECT 1` on every Database of the app and returns whether each one answered, by name. It does not throw: a
 * Database that fails is `false`, and its error goes to the server log.
 */
export function pingDatabases(): Promise<Record<string, boolean>> {
  const runtime = getRuntimeDatabases()
  return pingDatabaseEntries(runtime.databases, [...runtime.configured])
}

/** The Database Agent Capability handle. Generated Agent routes pass it to the Capability. */
export const agentDb = createAgentDatabase(databases)

/**
 * The connection URL of the Postgres Database `name`, as its client resolves it outside a request: the Hyperdrive
 * binding, then `connection.url`. It is `undefined` for a Database that is not Postgres, and for a Postgres Database
 * that connects through PG* environment variables. It throws `DATABASE_MISSING_CONNECTION` when a Postgres Database
 * has none of these, and `DATABASE_CONNECTION_URL_ON_PGLITE` when the Database runs on PGlite, as in app tests. Use it in a package that opens its own Postgres client, so that it uses the same database.
 */
export function getPostgresConnectionUrl(name = "default"): string | undefined {
  return readPostgresConnectionUrl(databases, name)
}

const loadMigrations = () => import("#vitehub/database/migrations").then(module => module.default)

/**
 * Applies the pending migrations of the Database `name`, or of every Database, once in this process. It runs the same
 * path as the server start: a Postgres database migrates under the advisory lock, so other processes apply nothing
 * twice. Parallel calls share one run, and the server start shares it too. A failed run is forgotten, so the next call
 * tries again.
 *
 * @example
 * await ensureMigrations()
 */
export async function ensureMigrations(name?: keyof RuntimeDatabaseRegistry & string): Promise<void> {
  const { ensureDatabaseMigrations } = await import("./migrate-on-start.ts")
  return ensureDatabaseMigrations({ databases, load: loadMigrations }, name === undefined ? undefined : [name])
}

/**
 * Reads which migrations of the Database `name`, or of every Database, the live database has applied, and which are
 * pending, with the data loss that a migration run would refuse. It changes nothing. The Console uses it.
 */
export async function getMigrationStatus(name?: keyof RuntimeDatabaseRegistry & string): Promise<DatabaseMigrationStatus[]> {
  const { readMigrationStatus } = await import("./migrate-on-start.ts")
  return readMigrationStatus({ databases, load: loadMigrations }, name === undefined ? undefined : [name])
}
