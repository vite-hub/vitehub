import { drizzle } from "drizzle-orm/postgres"
import { createPool } from "drizzle-orm/postgres/client/node"

import { drizzlePostgresPoolOptions } from "./drizzle-postgres-options.ts"
import { createDriverPostgresDatabase } from "./postgres-database.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PostgresDatabaseDefinition, RuntimePostgresDatabase } from "../types.ts"
import type { LocalPostgresDatabase, PostgresDatabaseDefaults, PostgresDriverConnect } from "./postgres-database.ts"

const connectDrizzlePostgres: PostgresDriverConnect = ({ relations, url }) => {
  const pool = createPool(drizzlePostgresPoolOptions(url, globalThis.process?.env ?? {}))
  return { db: drizzle({ client: pool, relations }), transactionQueryOptions: { mode: "object" }, end: () => pool.end() }
}

/**
 * Creates the Drizzle client for a Postgres Database Definition with Drizzle's own driver, for
 * `driver: "drizzle-postgres"`. It follows the same rules as postgres.js: `connection.url`, then the PG* variables,
 * with the same TLS setting.
 * It runs on Node only. A Cloudflare build fails with it, because of drizzle-orm#6735.
 */
export function createDrizzlePostgresDatabase<TSchema extends Record<string, unknown>, TRelations extends AnyRelations>(
  definition: PostgresDatabaseDefinition<TSchema, TRelations>,
  defaults: PostgresDatabaseDefaults,
  local?: LocalPostgresDatabase<TRelations>,
): RuntimePostgresDatabase<TSchema, TRelations> {
  return createDriverPostgresDatabase(connectDrizzlePostgres, definition, defaults, local)
}
