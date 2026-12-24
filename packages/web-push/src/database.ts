import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export { webPushPostgresSchema } from "./database-postgres.ts"

/** The VAPID key pair of the app, in the row `vapid`. `private_key` holds a sealed value. */
export const webPushKeys = sqliteTable("vitehub_web_push_keys", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
})

/** One row for each browser or app that gets notifications. `created_at` is milliseconds since the epoch. */
export const webPushSubscriptions = sqliteTable("vitehub_web_push_subscriptions", {
  endpoint: text("endpoint").primaryKey(),
  user: text("user_id").notNull(),
  session: text("session_id"),
  device: text("device"),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: integer("created_at").notNull(),
}, table => [
  index("vitehub_web_push_subscriptions_user").on(table.user),
])

/** The Drizzle tables of Web Push for a SQLite Database. `vitehub database generate` adds them. */
export const webPushSchema: { webPushKeys: typeof webPushKeys, webPushSubscriptions: typeof webPushSubscriptions } = { webPushKeys, webPushSubscriptions }

function statements(time: "bigint" | "integer"): readonly string[] {
  return [
    "CREATE TABLE IF NOT EXISTS \"vitehub_web_push_keys\" (\"id\" text PRIMARY KEY NOT NULL, \"public_key\" text NOT NULL, \"private_key\" text NOT NULL)",
    `CREATE TABLE IF NOT EXISTS "vitehub_web_push_subscriptions" ("endpoint" text PRIMARY KEY NOT NULL, "user_id" text NOT NULL, "session_id" text, "device" text, "p256dh" text NOT NULL, "auth" text NOT NULL, "created_at" ${time} NOT NULL)`,
    "CREATE INDEX IF NOT EXISTS \"vitehub_web_push_subscriptions_user\" ON \"vitehub_web_push_subscriptions\" (\"user_id\")",
  ]
}

/** The tables of `webPushSchema` as SQLite statements that are safe to run on every start. */
export const webPushTables: readonly string[] = statements("integer")

/** The tables of `webPushPostgresSchema` as Postgres statements that are safe to run on every start. */
export const webPushPostgresTables: readonly string[] = statements("bigint")
