import type { PostgresDatabaseDriver } from "../types.ts"

export function isPostgresDriver(driver: unknown): driver is PostgresDatabaseDriver {
  return driver === "pglite" || driver === "node-postgres" || driver === "drizzle-postgres" || driver === "postgres-js" || driver === "supabase"
}

/** Supabase transaction poolers cannot keep prepared statements across transactions. */
export function postgresPrepareOptions(url: string | undefined) {
  if (!url || !URL.canParse(url)) return {}
  const { hostname, port } = new URL(url)
  return port === "6543" && (hostname.endsWith(".pooler.supabase.com") || /^db\.[a-z0-9-]+\.supabase\.co$/.test(hostname))
    ? { prepare: false }
    : {}
}

export const postgresEnvNames = [
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSERNAME",
  "PGUSER",
  "PGPASSWORD",
  "PGSSL",
  "PGSSLNEGOTIATION",
  "PGIDLE_TIMEOUT",
  "PGCONNECT_TIMEOUT",
  "PGMAX_LIFETIME",
  "PGMAX_PIPELINE",
  "PGBACKOFF",
  "PGKEEP_ALIVE",
  "PGPREPARE",
  "PGDEBUG",
  "PGFETCH_TYPES",
  "PGPUBLICATIONS",
  "PGAPPNAME",
  "PGTARGETSESSIONATTRS",
] as const

/** A cache key of the PG* variables, or `undefined` when none is set. */
export function readPostgresEnvKey(env: NodeJS.ProcessEnv | undefined = globalThis.process?.env) {
  const values = postgresEnvNames.map(name => env?.[name] ?? "")
  return values.some(value => value.trim().length > 0) ? JSON.stringify(values) : undefined
}

/**
 * Reports whether a Postgres Database runs on PGlite in development and in `vitehub database migrate`: it sets
 * `driver: "pglite"`, or it sets no `driver` and has no URL and no PG* variables. Any other `driver`, such as
 * `postgres-js`, turns the fallback off.
 */
export function runsOnPglite(driver: string | undefined, url: string | undefined, env?: NodeJS.ProcessEnv) {
  return driver === "pglite" || (driver === undefined && !url?.trim() && !readPostgresEnvKey(env))
}
