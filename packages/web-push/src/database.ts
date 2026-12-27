export { webPushPostgresSchema } from "./database-postgres.ts"
export { webPushKeys, webPushSchema, webPushSubscriptions } from "./database-sqlite.ts"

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
