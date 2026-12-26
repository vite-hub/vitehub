import { and, eq, inArray, isNull, or, sql } from "drizzle-orm"

import { webPushSchema } from "./database-sqlite.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"
import type { WebPushTarget } from "./types.ts"

type WebPushSchema = typeof webPushSchema
type WebPushSqliteDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations>

/** A Drizzle Database of a ViteHub app: SQLite (libSQL, D1) or Postgres. */
export type WebPushDatabase = WebPushSqliteDatabase | PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

export type StoredSubscription = WebPushSchema["webPushSubscriptions"]["$inferSelect"]
export type StoredKeys = Omit<WebPushSchema["webPushKeys"]["$inferSelect"], "id">

const keyId = "vapid"
const maxInParams = 90

export function isMissingWebPushTable(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    // provider-message-match: SQLite, D1 and Postgres error codes do not identify which Web Push table is missing.
    if (/no such table:?\s*[`"']?vitehub_web_push_|relation "vitehub_web_push_\w+" does not exist/i.test(current.message)) return true
  }
  return false
}

export function createWebPushStore(connect: () => WebPushDatabase) {
  async function open(): Promise<{ db: WebPushSqliteDatabase, keys: WebPushSchema["webPushKeys"], subscriptions: WebPushSchema["webPushSubscriptions"] }> {
    const connected = connect()
    const isPostgres = typeof Reflect.get(connected, "execute") === "function"
    // SAFETY: The tables of both dialects have the same columns and query builder methods, so one store serves both.
    const schema = isPostgres ? (await import("./database-postgres.ts")).webPushPostgresSchema as unknown as WebPushSchema : webPushSchema
    // SAFETY: The Database of a dialect runs the builder calls of the tables of the same dialect.
    return { db: connected as WebPushSqliteDatabase, keys: schema.webPushKeys, subscriptions: schema.webPushSubscriptions }
  }

  const matching = (table: WebPushSchema["webPushSubscriptions"], { device, user }: WebPushTarget) => and(
    eq(table.user, user),
    device === undefined ? undefined : eq(table.device, device),
  )

  const unchanged = (table: WebPushSchema["webPushSubscriptions"], { createdAt, endpoint, session, user }: StoredSubscription) => and(
    eq(table.endpoint, endpoint),
    eq(table.user, user),
    eq(table.createdAt, createdAt),
    session === null ? isNull(table.session) : eq(table.session, session),
  )

  return {
    async find(target: WebPushTarget): Promise<StoredSubscription[]> {
      const { db, subscriptions } = await open()
      return await db.select().from(subscriptions).where(matching(subscriptions, target))
    },
    async has(endpoint: string, user: string, session: string): Promise<boolean> {
      const { db, subscriptions } = await open()
      const ownSession = or(isNull(subscriptions.session), eq(subscriptions.session, session))
      return await db.$count(subscriptions, and(eq(subscriptions.endpoint, endpoint), eq(subscriptions.user, user), ownSession)) > 0
    },
    async save(row: StoredSubscription): Promise<void> {
      const { db, subscriptions } = await open()
      const previous = subscriptions.createdAt
      const createdAt = sql`case when ${previous} >= excluded.created_at then ${previous} + 1 else excluded.created_at end`
      await db.insert(subscriptions).values(row).onConflictDoUpdate({ target: subscriptions.endpoint, set: { ...row, createdAt } })
    },
    async remove(target: WebPushTarget): Promise<void> {
      const { db, subscriptions } = await open()
      await db.delete(subscriptions).where(matching(subscriptions, target))
    },
    async removeEndpoint(endpoint: string, user: string): Promise<void> {
      const { db, subscriptions } = await open()
      await db.delete(subscriptions).where(and(eq(subscriptions.endpoint, endpoint), eq(subscriptions.user, user)))
    },
    async unchanged(row: StoredSubscription): Promise<boolean> {
      const { db, subscriptions } = await open()
      return await db.$count(subscriptions, unchanged(subscriptions, row)) > 0
    },
    async unchangedBatch(rows: readonly StoredSubscription[]): Promise<Set<string>> {
      const matched = new Set<string>()
      if (!rows.length) return matched
      const { db, subscriptions } = await open()
      if (rows.length === 1) {
        const row = rows[0]!
        if (await db.$count(subscriptions, unchanged(subscriptions, row)) > 0) matched.add(row.endpoint)
        return matched
      }
      for (let start = 0; start < rows.length; start += maxInParams) {
        const chunk = rows.slice(start, start + maxInParams)
        const expected = new Map(chunk.map(row => [row.endpoint, row]))
        const found = await db.select({
          endpoint: subscriptions.endpoint,
          user: subscriptions.user,
          session: subscriptions.session,
          createdAt: subscriptions.createdAt,
        }).from(subscriptions).where(inArray(subscriptions.endpoint, [...expected.keys()]))
        for (const current of found) {
          const row = expected.get(current.endpoint)
          if (row && current.user === row.user && current.session === row.session && Number(current.createdAt) === Number(row.createdAt)) {
            matched.add(current.endpoint)
          }
        }
      }
      return matched
    },
    async removeUnchanged(row: StoredSubscription): Promise<void> {
      const { db, subscriptions } = await open()
      await db.delete(subscriptions).where(unchanged(subscriptions, row))
    },
    async readKeys(): Promise<StoredKeys | undefined> {
      const { db, keys } = await open()
      return (await db.select({ privateKey: keys.privateKey, publicKey: keys.publicKey }).from(keys).where(eq(keys.id, keyId)))[0]
    },
    async addKeys(added: StoredKeys): Promise<void> {
      const { db, keys } = await open()
      await db.insert(keys).values({ id: keyId, ...added }).onConflictDoNothing()
    },
    async sealKeys(plain: string, sealed: string): Promise<void> {
      const { db, keys } = await open()
      await db.update(keys).set({ privateKey: sealed }).where(and(eq(keys.id, keyId), eq(keys.privateKey, plain)))
    },
  }
}

export type WebPushStore = ReturnType<typeof createWebPushStore>
