import { sql } from "drizzle-orm"
import { bigint, index as pgIndex, pgTable, text as pgText } from "drizzle-orm/pg-core"
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

/**
 * One row for each event. `props` holds JSON, so a new property needs no migration. `created_at` is milliseconds since
 * the epoch.
 */
export const analyticsEvents = sqliteTable("vitehub_analytics_events", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  time: integer("created_at").notNull(),
  visitor: text("visitor"),
  user: text("user"),
  path: text("path"),
  referrer: text("referrer"),
  country: text("country"),
  device: text("device", { enum: ["desktop", "mobile", "tablet"] }),
  browser: text("browser"),
  os: text("os"),
  source: text("source"),
  medium: text("medium"),
  campaign: text("campaign"),
  props: text("props").notNull(),
}, table => [
  index("vitehub_analytics_events_name").on(table.name, table.time),
  index("vitehub_analytics_events_time").on(table.time),
  index("vitehub_analytics_events_user").on(table.user).where(sql`"user" IS NOT NULL`),
  index("vitehub_analytics_events_name_time_visitor").on(table.name, table.time, table.visitor),
  index("vitehub_analytics_events_name_visitor_time").on(table.name, table.visitor, table.time),
])

/** The secret that hashes the visitors of one UTC day. ViteHub deletes it after the day. */
export const analyticsSalts = sqliteTable("vitehub_analytics_salts", {
  day: text("day").primaryKey(),
  salt: text("salt").notNull(),
})

/** The same table for a Postgres Database. Times are `bigint` columns that read as numbers. */
export const analyticsEventsPostgres = pgTable("vitehub_analytics_events", {
  id: pgText("id").primaryKey(),
  name: pgText("name").notNull(),
  time: bigint("created_at", { mode: "number" }).notNull(),
  visitor: pgText("visitor"),
  user: pgText("user"),
  path: pgText("path"),
  referrer: pgText("referrer"),
  country: pgText("country"),
  device: pgText("device", { enum: ["desktop", "mobile", "tablet"] }),
  browser: pgText("browser"),
  os: pgText("os"),
  source: pgText("source"),
  medium: pgText("medium"),
  campaign: pgText("campaign"),
  props: pgText("props").notNull(),
}, table => [
  pgIndex("vitehub_analytics_events_name").on(table.name, table.time),
  pgIndex("vitehub_analytics_events_time").on(table.time),
  pgIndex("vitehub_analytics_events_user").on(table.user).where(sql`"user" IS NOT NULL`),
  pgIndex("vitehub_analytics_events_name_time_visitor").on(table.name, table.time, table.visitor),
  pgIndex("vitehub_analytics_events_name_visitor_time").on(table.name, table.visitor, table.time),
])

/** The same table for a Postgres Database. */
export const analyticsSaltsPostgres = pgTable("vitehub_analytics_salts", {
  day: pgText("day").primaryKey(),
  salt: pgText("salt").notNull(),
})

/** The Drizzle tables of Analytics for a SQLite Database. `vitehub database generate` adds them. */
export const analyticsSchema: { analyticsEvents: typeof analyticsEvents, analyticsSalts: typeof analyticsSalts } = { analyticsEvents, analyticsSalts }

/** The Drizzle tables of Analytics for a Postgres Database. */
export const analyticsPostgresSchema: { analyticsEvents: typeof analyticsEventsPostgres, analyticsSalts: typeof analyticsSaltsPostgres } = { analyticsEvents: analyticsEventsPostgres, analyticsSalts: analyticsSaltsPostgres }

const columns = "\"id\" text PRIMARY KEY NOT NULL, \"name\" text NOT NULL, \"created_at\" TIME NOT NULL, \"visitor\" text, \"user\" text, \"path\" text, \"referrer\" text, \"country\" text, \"device\" text, \"browser\" text, \"os\" text, \"source\" text, \"medium\" text, \"campaign\" text, \"props\" text NOT NULL"

function statements(time: "bigint" | "integer"): readonly string[] {
  return [
    `CREATE TABLE IF NOT EXISTS "vitehub_analytics_events" (${columns.replace("TIME", time)})`,
    "CREATE INDEX IF NOT EXISTS \"vitehub_analytics_events_name\" ON \"vitehub_analytics_events\" (\"name\",\"created_at\")",
    "CREATE INDEX IF NOT EXISTS \"vitehub_analytics_events_time\" ON \"vitehub_analytics_events\" (\"created_at\")",
    "CREATE INDEX IF NOT EXISTS \"vitehub_analytics_events_user\" ON \"vitehub_analytics_events\" (\"user\") WHERE \"user\" IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS \"vitehub_analytics_events_name_time_visitor\" ON \"vitehub_analytics_events\" (\"name\",\"created_at\",\"visitor\")",
    "CREATE INDEX IF NOT EXISTS \"vitehub_analytics_events_name_visitor_time\" ON \"vitehub_analytics_events\" (\"name\",\"visitor\",\"created_at\")",
    "CREATE TABLE IF NOT EXISTS \"vitehub_analytics_salts\" (\"day\" text PRIMARY KEY NOT NULL, \"salt\" text NOT NULL)",
  ]
}

/** The tables of `analyticsSchema` as SQLite statements that are safe to run on every start. */
export const analyticsTables: readonly string[] = statements("integer")

/** The tables of `analyticsPostgresSchema` as Postgres statements that are safe to run on every start. */
export const analyticsPostgresTables: readonly string[] = statements("bigint")
