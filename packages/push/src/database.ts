import { bigint, index as pgIndex, pgTable, text as pgText } from "drizzle-orm/pg-core"
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

/** The VAPID key pair of the app, in the row `vapid`. `private_key` holds a sealed value. */
export const pushKeys = sqliteTable("vitehub_push_keys", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
})

/** One row for each browser or app that gets notifications. `created_at` is milliseconds since the epoch. */
export const pushSubscriptions = sqliteTable("vitehub_push_subscriptions", {
  endpoint: text("endpoint").primaryKey(),
  user: text("user_id").notNull(),
  session: text("session_id"),
  device: text("device"),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: integer("created_at").notNull(),
}, table => [
  index("vitehub_push_subscriptions_device").on(table.device),
  index("vitehub_push_subscriptions_user").on(table.user),
])

/** The same table for a Postgres Database. */
export const pushKeysPostgres = pgTable("vitehub_push_keys", {
  id: pgText("id").primaryKey(),
  publicKey: pgText("public_key").notNull(),
  privateKey: pgText("private_key").notNull(),
})

/** The same table for a Postgres Database. `created_at` is a `bigint` column that reads as a number. */
export const pushSubscriptionsPostgres = pgTable("vitehub_push_subscriptions", {
  endpoint: pgText("endpoint").primaryKey(),
  user: pgText("user_id").notNull(),
  session: pgText("session_id"),
  device: pgText("device"),
  p256dh: pgText("p256dh").notNull(),
  auth: pgText("auth").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
}, table => [
  pgIndex("vitehub_push_subscriptions_device").on(table.device),
  pgIndex("vitehub_push_subscriptions_user").on(table.user),
])

/** The Drizzle tables of Push for a SQLite Database. `vitehub database generate` adds them. */
export const pushSchema: { pushKeys: typeof pushKeys, pushSubscriptions: typeof pushSubscriptions } = { pushKeys, pushSubscriptions }

/** The Drizzle tables of Push for a Postgres Database. */
export const pushPostgresSchema: { pushKeys: typeof pushKeysPostgres, pushSubscriptions: typeof pushSubscriptionsPostgres } = { pushKeys: pushKeysPostgres, pushSubscriptions: pushSubscriptionsPostgres }

function statements(time: "bigint" | "integer"): readonly string[] {
  return [
    "CREATE TABLE IF NOT EXISTS \"vitehub_push_keys\" (\"id\" text PRIMARY KEY NOT NULL, \"public_key\" text NOT NULL, \"private_key\" text NOT NULL)",
    `CREATE TABLE IF NOT EXISTS "vitehub_push_subscriptions" ("endpoint" text PRIMARY KEY NOT NULL, "user_id" text NOT NULL, "session_id" text, "device" text, "p256dh" text NOT NULL, "auth" text NOT NULL, "created_at" ${time} NOT NULL)`,
    "CREATE INDEX IF NOT EXISTS \"vitehub_push_subscriptions_device\" ON \"vitehub_push_subscriptions\" (\"device\")",
    "CREATE INDEX IF NOT EXISTS \"vitehub_push_subscriptions_user\" ON \"vitehub_push_subscriptions\" (\"user_id\")",
  ]
}

/** The tables of `pushSchema` as SQLite statements that are safe to run on every start. */
export const pushTables: readonly string[] = statements("integer")

/** The tables of `pushPostgresSchema` as Postgres statements that are safe to run on every start. */
export const pushPostgresTables: readonly string[] = statements("bigint")
