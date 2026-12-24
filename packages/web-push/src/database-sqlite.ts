import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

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
