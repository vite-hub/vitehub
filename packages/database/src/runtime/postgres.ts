import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"

import { createDriverPostgresDatabase, printPostgresWarning } from "./postgres-database.ts"
import { postgresPrepareOptions } from "./postgres-env.ts"
import { keepOwnClient, trackPostgresClient } from "./request-stats.ts"
import { supabasePassword } from "./supabase.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PostgresDatabaseDefinition, RuntimePostgresDatabase } from "../types.ts"
import type { LocalPostgresDatabase, PostgresDatabaseDefaults, PostgresDriverConnect } from "./postgres-database.ts"

export type { LocalPostgresDatabase, PostgresDatabaseDefaults, PostgresDrizzle } from "./postgres-database.ts"

const connectPostgresJs: PostgresDriverConnect = ({ max, relations, supabase, url }) => {
  const options = { ...postgresPrepareOptions(url), onnotice: printPostgresWarning, ...max === undefined ? {} : { max } }
  const client = url ? postgres(url, { ...options, ...supabase && { password: supabasePassword(url, options) } }) : postgres(options)
  return { db: keepOwnClient(drizzle({ client: trackPostgresClient(client), relations }), client), end: () => client.end() }
}

/**
 * Creates the Drizzle client for a Postgres Database Definition with postgres.js, the default driver.
 *
 * A Cloudflare Hyperdrive binding takes precedence over `connection.url`. With `connection.replicas`, `db.$replica`
 * reads from one replica. On Cloudflare Workers, each request gets its own client because Workers cannot reuse
 * a socket across requests. Node shares pools across requests and keeps Hyperdrive separate from the configured connection. Without any connection,
 * `local` serves the queries.
 */
export function createPostgresDatabase<TSchema extends Record<string, unknown>, TRelations extends AnyRelations>(
  definition: PostgresDatabaseDefinition<TSchema, TRelations>,
  defaults: PostgresDatabaseDefaults,
  local?: LocalPostgresDatabase<TRelations>,
): RuntimePostgresDatabase<TSchema, TRelations> {
  return createDriverPostgresDatabase(connectPostgresJs, definition, defaults, local)
}
