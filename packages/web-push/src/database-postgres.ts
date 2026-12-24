import { bigint, index, pgTable, text } from "drizzle-orm/pg-core"

// Its own module, so an app on SQLite, libSQL or D1 does not load the Postgres column builders of Drizzle at startup.

/** `webPushKeys` for a Postgres Database. */
export const webPushKeysPostgres = pgTable("vitehub_web_push_keys", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
})

/** `webPushSubscriptions` for a Postgres Database. `created_at` is a `bigint` column that reads as a number. */
export const webPushSubscriptionsPostgres = pgTable("vitehub_web_push_subscriptions", {
  endpoint: text("endpoint").primaryKey(),
  user: text("user_id").notNull(),
  session: text("session_id"),
  device: text("device"),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
}, table => [
  index("vitehub_web_push_subscriptions_user").on(table.user),
])

/** The Drizzle tables of Web Push for a Postgres Database. */
export const webPushPostgresSchema: { webPushKeys: typeof webPushKeysPostgres, webPushSubscriptions: typeof webPushSubscriptionsPostgres } = { webPushKeys: webPushKeysPostgres, webPushSubscriptions: webPushSubscriptionsPostgres }
