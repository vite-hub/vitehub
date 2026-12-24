import { and, eq, inArray, is } from "drizzle-orm"
import { PgAsyncDatabase } from "drizzle-orm/pg-core"

import { pushKeys, pushKeysPostgres, pushSubscriptions, pushSubscriptionsPostgres } from "./database.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"
import type { PushTarget } from "./types.ts"

type PushSqliteDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations>

/** A Drizzle Database of a ViteHub app: SQLite (libSQL, D1) or Postgres. */
export type PushDatabase = PushSqliteDatabase | PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

export type StoredSubscription = typeof pushSubscriptions.$inferSelect
export type StoredKeys = Omit<typeof pushKeys.$inferSelect, "id">

const keyId = "vapid"
const maxParameters = 90

function chunks<T>(values: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(values.length / maxParameters) }, (_, index) => values.slice(index * maxParameters, (index + 1) * maxParameters))
}

export function isMissingPushTable(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    // provider-message-match: SQLite, D1 and Postgres error codes do not identify which Push table is missing.
    if (/no such table:?\s*[`"']?vitehub_push_|relation "vitehub_push_\w+" does not exist/i.test(current.message)) return true
  }
  return false
}

export function createPushStore(connect: () => PushDatabase) {
  const postgres = () => is(connect(), PgAsyncDatabase)
  // SAFETY: The tables of both dialects have the same columns and query builder methods, so one store serves both.
  const subscriptions = () => (postgres() ? pushSubscriptionsPostgres : pushSubscriptions) as typeof pushSubscriptions
  // SAFETY: As for the subscriptions table.
  const keys = () => (postgres() ? pushKeysPostgres : pushKeys) as typeof pushKeys
  // SAFETY: The Database of a dialect runs the builder calls of the table of the same dialect.
  const db = () => connect() as PushSqliteDatabase

  const matching = (target: PushTarget) => "user" in target
    ? [eq(subscriptions().user, target.user)]
    : chunks([target.device].flat()).map(devices => inArray(subscriptions().device, devices))

  return {
    async find(target: PushTarget): Promise<StoredSubscription[]> {
      return (await Promise.all(matching(target).map(where => db().select().from(subscriptions()).where(where)))).flat()
    },
    async has(endpoint: string, user: string): Promise<boolean> {
      const table = subscriptions()
      return (await db().select({ endpoint: table.endpoint }).from(table).where(and(eq(table.endpoint, endpoint), eq(table.user, user)))).length > 0
    },
    async save({ endpoint, ...values }: StoredSubscription): Promise<void> {
      await db().insert(subscriptions()).values({ endpoint, ...values }).onConflictDoUpdate({ target: subscriptions().endpoint, set: values })
    },
    async remove(target: PushTarget): Promise<void> {
      await Promise.all(matching(target).map(where => db().delete(subscriptions()).where(where)))
    },
    async removeEndpoint(endpoint: string, user: string): Promise<void> {
      await db().delete(subscriptions()).where(and(eq(subscriptions().endpoint, endpoint), eq(subscriptions().user, user)))
    },
    async readKeys(): Promise<StoredKeys | undefined> {
      const { privateKey, publicKey } = keys()
      return (await db().select({ privateKey, publicKey }).from(keys()).where(eq(keys().id, keyId)))[0]
    },
    async addKeys(added: StoredKeys): Promise<void> {
      await db().insert(keys()).values({ id: keyId, ...added }).onConflictDoNothing()
    },
    async sealKeys(plain: string, sealed: string): Promise<void> {
      await db().update(keys()).set({ privateKey: sealed }).where(and(eq(keys().id, keyId), eq(keys().privateKey, plain)))
    },
  }
}

export type PushStore = ReturnType<typeof createPushStore>
