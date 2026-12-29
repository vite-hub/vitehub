import { isSupabaseTransactionPooler } from "@vite-hub/internal/supabase"

import type { PostgresDatabaseDriver } from "../types.ts"

export function isPostgresDriver(driver: unknown): driver is PostgresDatabaseDriver {
  return driver === "pglite" || driver === "node-postgres" || driver === "drizzle-postgres" || driver === "postgres-js" || driver === "supabase"
}

/** Supabase transaction poolers cannot keep prepared statements across transactions. */
export function postgresPrepareOptions(url: string | undefined) {
  return isSupabaseTransactionPooler(url) ? { prepare: false } : {}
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

let cachedEnv: NodeJS.ProcessEnv | undefined
let cachedEnvValues: Array<string | undefined> | undefined
let cachedEnvKey: string | undefined

/** A cache key of the PG* variables, or `undefined` when none is set. */
export function readPostgresEnvKey(env: NodeJS.ProcessEnv | undefined = globalThis.process?.env): string | undefined {
  if (!env) return undefined
  if (env === cachedEnv && cachedEnvValues) {
    let changed = false
    for (let index = 0; index < postgresEnvNames.length; index++) {
      if (env[postgresEnvNames[index]!] !== cachedEnvValues[index]) {
        changed = true
        break
      }
    }
    if (!changed) return cachedEnvKey
  }
  const rawValues: Array<string | undefined> = []
  const keyValues: string[] = []
  let hasValue = false
  for (let index = 0; index < postgresEnvNames.length; index++) {
    const raw = env[postgresEnvNames[index]!]
    rawValues.push(raw)
    const value = raw ?? ""
    keyValues.push(value)
    if (!hasValue && value.trim().length > 0) hasValue = true
  }
  const key = hasValue ? JSON.stringify(keyValues) : undefined
  cachedEnv = env
  cachedEnvValues = rawValues
  cachedEnvKey = key
  return key
}

/**
 * Reports whether a Postgres Database runs on PGlite in development and in `vitehub database migrate`: it sets
 * `driver: "pglite"`, or it sets no `driver` and has no URL and no PG* variables. Any other `driver`, such as
 * `postgres-js`, turns the fallback off.
 */
export function runsOnPglite(driver: string | undefined, url: string | undefined, env?: NodeJS.ProcessEnv) {
  return driver === "pglite" || (driver === undefined && !url?.trim() && !readPostgresEnvKey(env))
}
