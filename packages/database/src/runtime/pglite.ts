import { existsSync, mkdirSync } from "node:fs"
import { createRequire } from "node:module"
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

function loadPgliteModules(runtimeUrl: string | URL): PgliteModules {
  try {
    const require = createRequire(runtimeUrl)
    const { PGlite } = require("@electric-sql/pglite") as typeof import("@electric-sql/pglite")
    const { drizzle } = require("drizzle-orm/pglite") as typeof import("drizzle-orm/pglite")
    return { drizzle, PGlite }
  }
  catch (error) {
    return { error }
  }
}

function createPgliteDatabase<TSchema extends Record<string, unknown>, TRelations extends AnyRelations>(
  loadModules: () => PgliteModules,
  definition: PostgresDatabaseDefinition<TSchema, TRelations>,
  url: DatabaseConfigValue | undefined,
  options: PgliteOptions,
): LocalPostgresDatabase<TRelations> | undefined {
  if (!runsOnPglite(definition.driver, resolveConfigValue(definition.connection?.url ?? url))) return
  const always = definition.driver === "pglite"

  // The same relations as the postgres.js client, so `db.query.<table>` works.
  const { relations } = definition

  // Drizzle's queries count in the request stats. `db.$client` stays the client that Drizzle got.
  function open(drizzle: typeof import("drizzle-orm/pglite").drizzle, client: PgliteClient): PostgresDrizzle<TRelations> {
    return keepOwnClient(drizzle({ client: trackPgliteClient(client), relations }), client)
  }

  // In app tests, each reset gives an empty in-memory database with the migrations of the Definition.
  function openTestDatabase({ drizzle, PGlite }: Exclude<PgliteModules, { error: unknown }>) {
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
    const db = open(drizzle, new Proxy(client, {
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
      const modules = loadModules()
      if ("error" in modules) {
        throw databaseErrorDiagnostics.DATABASE_PGLITE_NOT_INSTALLED({ cause: modules.error, database: definition.name, reason: always ? "driver" : "no-connection" })
      }
      const test = getViteHubTestMode()
      if (test) return test.backend(`database:${definition.name}`, () => openTestDatabase(modules), ({ client }) => client.close()).db
      if (!folderDatabase) {
        let client = folderClients.get(options.dataDir)
        if (!client || client.closed) {
          mkdirSync(dirname(options.dataDir), { recursive: true })
          client = new modules.PGlite(options.dataDir)
          folderClients.set(options.dataDir, client)
          const replicas = definition.connection?.replicas?.length ? " It ignores `connection.replicas`, so `db.$replica` queries PGlite too." : ""
          console.info(`[vitehub] Database "${definition.name}" runs on PGlite in ${options.dataDir}${always ? "" : ", because it has no `connection.url` or PG* variables"}.${replicas}`)
        }
        folderDatabase = open(modules.drizzle, client)
      }
      return folderDatabase
    },
  }
}

export type DevPostgresDriver = "drizzle-postgres" | "node-postgres" | "postgres"

export type CreateDevPostgresDatabase = <TSchema extends Record<string, unknown>, TRelations extends AnyRelations>(
  definition: PostgresDatabaseDefinition<TSchema, TRelations>,
  defaults: PostgresDatabaseDefaults,
  options: PgliteOptions,
) => RuntimePostgresDatabase<TSchema, TRelations>

/** Adds the optional PGlite fallback. Resolve it from the Database package, not the bundled dev server. */
export function withDevPglite(create: typeof import("./postgres.ts").createPostgresDatabase, runtimeLocation: string = import.meta.url): CreateDevPostgresDatabase {
  const runtimeUrl = runtimeLocation.startsWith("file:") ? new URL(runtimeLocation) : runtimeLocation
  let modules: PgliteModules | undefined
  const loadModules = () => modules ??= loadPgliteModules(runtimeUrl)
  return (definition, defaults, options) => create(definition, defaults, createPgliteDatabase(loadModules, definition, defaults.url, options))
}
