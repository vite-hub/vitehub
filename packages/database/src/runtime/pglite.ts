import { existsSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"

import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { resolveConfigValue } from "../config-value.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { readStartMigrations } from "../internal/migrate-on-start.ts"
import { migratePostgres, toPgliteMigrationClient } from "./migrate-on-start.ts"
import { runsOnPglite } from "./postgres-env.ts"
import { keepOwnClient, trackPgliteClient } from "./request-stats.ts"

import type { PGlite as PgliteClient } from "@electric-sql/pglite"
import type { AnyRelations } from "drizzle-orm"
import type { LocalPostgresDatabase, PostgresDatabaseDefaults, PostgresDrizzle } from "./postgres-database.ts"
import type { DatabaseConfigValue, PostgresDatabaseDefinition, RuntimePostgresDatabase } from "../types.ts"

export interface PgliteOptions {
  /** Absolute folder of the PGlite data. */
  dataDir: string
  /** Absolute migrations folder. App tests apply its migrations to an in-memory PGlite. */
  migrationsDir: string
}

/** Methods that wait for the migrations of an app test database. */
const queryMethods = new Set<PropertyKey>(["exec", "query", "sql", "transaction"])

// PGlite must open a folder only once per process. `vite dev` evaluates the databases module again after a Definition
// changes, so the open clients stay in the process and the new module uses them.
const folderClientsKey = Symbol.for("vitehub.database.pglite")
const runtimeGlobal = globalThis as typeof globalThis & Record<symbol, unknown>
const folderClients = (runtimeGlobal[folderClientsKey] ||= new Map<string, PgliteClient>()) as Map<string, PgliteClient>

type PgliteModules =
  | { drizzle: typeof import("drizzle-orm/pglite").drizzle, PGlite: typeof PgliteClient }
  | { error: unknown }

async function loadPgliteModules(): Promise<PgliteModules> {
  try {
    const [{ PGlite }, { drizzle }] = await Promise.all([import("@electric-sql/pglite"), import("drizzle-orm/pglite")])
    return { drizzle, PGlite }
  }
  catch (error) {
    return { error }
  }
}

function createPgliteDatabase<TSchema extends Record<string, unknown>, TRelations extends AnyRelations>(
  modules: PgliteModules,
  definition: PostgresDatabaseDefinition<TSchema, TRelations>,
  url: DatabaseConfigValue | undefined,
  options: PgliteOptions,
): LocalPostgresDatabase<TRelations> | undefined {
  if (!runsOnPglite(definition.driver, resolveConfigValue(definition.connection?.url ?? url))) return
  const always = definition.driver === "pglite"

  if ("error" in modules) {
    const { error } = modules
    return {
      always,
      get() {
        throw databaseErrorDiagnostics.DATABASE_PGLITE_NOT_INSTALLED({ cause: error, database: definition.name, reason: always ? "driver" : "no-connection" })
      },
    }
  }
  const { drizzle, PGlite } = modules
  // The same relations as the postgres.js client, so `db.query.<table>` works.
  const { relations } = definition

  // Drizzle's queries count in the request stats. `db.$client` stays the client that Drizzle got.
  function open(client: PgliteClient): PostgresDrizzle<TRelations> {
    return keepOwnClient(drizzle({ client: trackPgliteClient(client), relations }), client)
  }

  // In app tests, each reset gives an empty in-memory database with the migrations of the Definition.
  function openTestDatabase() {
    const client = new PGlite("memory://")
    // The migrator of `vitehub database migrate`. The database is new, so no migration can lose data.
    const ready = existsSync(options.migrationsDir)
      ? Promise.resolve().then(() => migratePostgres(
          [{ client: toPgliteMigrationClient(client), createSchema: true, database: { migrations: readStartMigrations(options.migrationsDir, "postgresql", definition.name), migrationsSchema: definition.migrationsSchema, name: definition.name } }],
          { allowDataLoss: true, log: () => {} },
        ))
      : Promise.resolve()
    // A failed migration rejects each query. Without a query, it is not an unhandled rejection.
    ready.catch(() => {})
    // Drizzle gets the client with query methods that wait for the migrations. PGlite has private fields, so each
    // method runs on the client itself.
    const db = open(new Proxy(client, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target)
        if (typeof value !== "function") return value
        return queryMethods.has(property)
          ? async (...args: unknown[]) => { await ready; return Reflect.apply(value, target, args) }
          : value.bind(target)
      },
    }))
    return { client, db }
  }

  let folderDatabase: PostgresDrizzle<TRelations> | undefined
  return {
    always,
    get() {
      const test = getViteHubTestMode()
      if (test) return test.backend(`database:${definition.name}`, openTestDatabase, ({ client }) => client.close()).db
      if (!folderDatabase) {
        let client = folderClients.get(options.dataDir)
        if (!client || client.closed) {
          mkdirSync(dirname(options.dataDir), { recursive: true })
          client = new PGlite(options.dataDir)
          folderClients.set(options.dataDir, client)
          const replicas = definition.connection?.replicas?.length ? " It ignores `connection.replicas`, so `db.$replica` queries PGlite too." : ""
          console.info(`[vitehub] Database "${definition.name}" runs on PGlite in ${options.dataDir}${always ? "" : ", because it has no `connection.url` or PG* variables"}.${replicas}`)
        }
        folderDatabase = open(client)
      }
      return folderDatabase
    },
  }
}

export type DevPostgresDriver = "node-postgres" | "postgres"

export type CreateDevPostgresDatabase = <TSchema extends Record<string, unknown>, TRelations extends AnyRelations>(
  definition: PostgresDatabaseDefinition<TSchema, TRelations>,
  defaults: PostgresDatabaseDefaults,
  options: PgliteOptions,
) => RuntimePostgresDatabase<TSchema, TRelations>

/**
 * Loads one Postgres driver and PGlite for development, and returns the function that creates each Database of that
 * driver, with PGlite when the Database has no server. The generated development module awaits this at the top level
 * and reads no Definition there: the Definitions import the module, so they can still be unevaluated. The module then
 * creates each Database synchronously on the first access. It loads only the driver that it gets, so an app with
 * `driver: "node-postgres"` needs no postgres.js, and the reverse. PGlite is optional: a Database that needs it and
 * cannot load it throws on its first query.
 */
export async function loadDevPostgresDatabase(driver: DevPostgresDriver): Promise<CreateDevPostgresDatabase> {
  const [create, pglite] = await Promise.all([
    driver === "node-postgres"
      ? import("./node-postgres.ts").then(module => module.createNodePostgresDatabase)
      : import("./postgres.ts").then(module => module.createPostgresDatabase),
    loadPgliteModules(),
  ])
  return (definition, defaults, options) => create(definition, defaults, createPgliteDatabase(pglite, definition, defaults.url, options))
}
