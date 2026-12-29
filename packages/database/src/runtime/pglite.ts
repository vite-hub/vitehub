import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname } from "node:path"

import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { resolveConfigValue } from "../config-value.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { readStartMigrations } from "../internal/migrate-on-start.ts"
import { migrationsFolderSignature } from "../internal/migrations-layout.ts"
import { migratePostgres, toPgliteMigrationClient } from "./migrate-on-start.ts"
import { runsOnPglite } from "./postgres-env.ts"
import { addPostgresQuery, trackPostgresTransactionScopes } from "./postgres-transaction.ts"
import { keepOwnClient, trackPgliteClient } from "./request-stats.ts"

import type { PGlite as PgliteClient } from "@electric-sql/pglite"
import type { AnyRelations } from "drizzle-orm"
import type { StartMigration } from "./migrate-on-start.ts"
import type { LocalPostgresDatabase, PostgresDatabaseDefaults, PostgresDrizzle } from "./postgres-database.ts"
import type { DatabaseConfigValue, PostgresDatabaseDefinition, RuntimePostgresDatabase } from "../types.ts"

export interface PgliteOptions {
  /** Absolute folder of the PGlite data. */
  dataDir: string
  /** Absolute migrations folder. App tests apply its migrations to an in-memory PGlite. */
  migrationsDir: string
}

const queryMethods = new Set<PropertyKey>(["exec", "query", "sql", "transaction"])

const int8Oid = 20
const int8AsString = { [int8Oid]: (value: string) => value }
const int8AsBigint = { [int8Oid]: (value: string) => BigInt(value) }

const folderClientsKey = Symbol.for("vitehub.database.pglite")
const runtimeGlobal = globalThis as typeof globalThis & Record<symbol, unknown>
const folderClients = (runtimeGlobal[folderClientsKey] ||= new Map<string, PgliteClient>()) as Map<string, PgliteClient>
const cachedPgliteTestMigrations = new Map<string, { migrations: StartMigration[], signature: string }>()
const fsStatOps = { existsSync, readdirSync, statSync }

function readCachedPgliteTestMigrations(migrationsDir: string, database: string): StartMigration[] {
  const signature = migrationsFolderSignature(migrationsDir, fsStatOps)
  const cached = cachedPgliteTestMigrations.get(migrationsDir)
  if (cached && cached.signature === signature) return cached.migrations
  const migrations = readStartMigrations(migrationsDir, "postgresql", database, { skipDataLoss: true })
  cachedPgliteTestMigrations.set(migrationsDir, { migrations, signature })
  return migrations
}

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
): LocalPostgresDatabase<TRelations> {
  const fallback = runsOnPglite(definition.driver, resolveConfigValue(definition.connection?.url ?? url))
  const always = definition.driver === "pglite"

  const { relations } = definition
  const parsers = definition.driver === "drizzle-postgres" ? int8AsBigint : int8AsString

  function open(drizzle: typeof import("drizzle-orm/pglite").drizzle, client: PgliteClient): PostgresDrizzle<TRelations> {
    const db = drizzle({ client: trackPgliteClient(client), relations })
    trackPostgresTransactionScopes(db)
    addPostgresQuery(db, db)
    return keepOwnClient(db, client)
  }

  function openTestDatabase({ drizzle, PGlite }: Exclude<PgliteModules, { error: unknown }>) {
    const client = new PGlite("memory://", { parsers })
    const ready = existsSync(options.migrationsDir)
      ? Promise.resolve().then(() => migratePostgres(
          [{ client: toPgliteMigrationClient(client), createSchema: true, database: { migrations: readCachedPgliteTestMigrations(options.migrationsDir, definition.name), migrationsSchema: definition.migrationsSchema, name: definition.name } }],
          { allowDataLoss: true, log: () => {} },
        ))
      : Promise.resolve()
    ready.catch(() => {})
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
    always: () => always || Boolean(getViteHubTestMode()),
    fallback,
    get() {
      const test = getViteHubTestMode()
      const modules = loadModules()
      if ("error" in modules) {
        throw databaseErrorDiagnostics.DATABASE_PGLITE_NOT_INSTALLED({ cause: modules.error, database: definition.name, reason: test ? "test" : always ? "driver" : "no-connection" })
      }
      if (test) return test.backend(`database:${definition.name}`, () => openTestDatabase(modules), ({ client }) => client.close()).db
      if (!folderDatabase) {
        let client = folderClients.get(options.dataDir)
        if (!client || client.closed) {
          mkdirSync(dirname(options.dataDir), { recursive: true })
          client = new modules.PGlite(options.dataDir, { parsers })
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
