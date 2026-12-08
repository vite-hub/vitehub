import { invariant } from "@vite-hub/internal/invariant"
import { sql } from "drizzle-orm"

import { envSqlRunner } from "./database.ts"

import type { EnvSqlRunner, EnvStoreDatabase } from "./database.ts"

/**
 * A SQLite, libSQL, D1, or Postgres Drizzle database, such as `db` from `vite-hub/database`. The uses of a sealed value
 * live there, because every instance of the app must see the same count. KV cannot take a use atomically.
 */
export type SealUsesDatabase = EnvStoreDatabase

declare const sealUseCount: unique symbol

/** A positive safe integer: the number of times a sealed value can be read. */
export type SealUseCount = number & { readonly [sealUseCount]: true }

export function isSealUseCount(value: unknown): value is SealUseCount {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
}

const ready = new WeakMap<SealUsesDatabase, Promise<EnvSqlRunner>>()

function checkId(id: string): string {
  invariant(/^[\da-f]{32}$/.test(id), "a seal id must be 32 lowercase hex characters")
  return id
}

function initialize(db: SealUsesDatabase): Promise<EnvSqlRunner> {
  let promise = ready.get(db)
  if (!promise) {
    promise = (async () => {
      const runner = envSqlRunner(db)
      await runner.define(sql`CREATE TABLE IF NOT EXISTS vitehub_env_seal_uses (id TEXT PRIMARY KEY, uses INTEGER NOT NULL, expires_at BIGINT)`)
      await runner.define(sql`CREATE INDEX IF NOT EXISTS vitehub_env_seal_uses_expires_at ON vitehub_env_seal_uses (expires_at)`)
      return runner
    })()
    promise.catch(() => ready.delete(db))
    ready.set(db, promise)
  }
  return promise
}

/** Keeps `uses` for a new id. The row holds no part of the value. */
export async function createSealUses(db: SealUsesDatabase, id: string, uses: SealUseCount, expiresAt: number | undefined): Promise<void> {
  const runner = await initialize(db)
  await runner.run(sql`DELETE FROM vitehub_env_seal_uses WHERE expires_at IS NOT NULL AND expires_at <= ${Date.now()}`)
  await runner.run(sql`INSERT INTO vitehub_env_seal_uses (id, uses, expires_at) VALUES (${checkId(id)}, ${uses}, ${expiresAt === undefined ? null : Math.ceil(expiresAt)})`)
}

/** Takes one use in one statement, so of two calls on the last use, one gets it. Returns false when no use is left. */
export async function takeSealUse(db: SealUsesDatabase, id: string): Promise<boolean> {
  const runner = await initialize(db)
  const key = checkId(id)
  const rows = await runner.all(sql`UPDATE vitehub_env_seal_uses SET uses = uses - 1 WHERE id = ${key} AND uses > 0 RETURNING uses`)
  if (!rows.length) return false
  await runner.run(sql`DELETE FROM vitehub_env_seal_uses WHERE id = ${key} AND uses <= 0`)
  return true
}

/** Deletes the uses of an id, such as one whose value expired. */
export async function deleteSealUses(db: SealUsesDatabase, id: string): Promise<void> {
  const runner = await initialize(db)
  await runner.run(sql`DELETE FROM vitehub_env_seal_uses WHERE id = ${checkId(id)}`)
}
