/**
 * The two Quotas tables. `vitehub_quota_usage` holds one counter row for each subject, `per` meter, and window: it is
 * not a ledger, so a reserve reads one row for each meter, and a count deletes the older windows. `vitehub_quota_holds` holds pending holds only, one row for
 * each hold, with the amounts as JSON. The `vitehub_quota_holds_when` CHECK makes the `when` statement of a hold fail,
 * because a statement that changes no row does not roll back a D1 batch.
 */
import { desc, sql } from "drizzle-orm"
import { bigint, check as pgCheck, index as pgIndex, pgTable, primaryKey as pgPrimaryKey, text as pgText, uniqueIndex as pgUniqueIndex } from "drizzle-orm/pg-core"
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

export { quotasTableNames } from "./table-names.ts"

export const quotaUsage = sqliteTable("vitehub_quota_usage", {
  subject: text("subject").notNull(),
  meter: text("meter").notNull(),
  window: text("window").notNull(),
  used: integer("used").notNull(),
}, table => [
  primaryKey({ columns: [table.subject, table.meter, table.window] }),
  index("vitehub_quota_usage_meter_window").on(table.meter, table.window, desc(table.used), table.subject),
])

export const quotaHolds = sqliteTable("vitehub_quota_holds", {
  id: text("id").primaryKey(),
  subject: text("subject").notNull(),
  key: text("key"),
  amounts: text("amounts").notNull(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
}, table => [
  uniqueIndex("vitehub_quota_holds_key").on(table.subject, table.key),
  index("vitehub_quota_holds_subject").on(table.subject, table.expiresAt),
  check("vitehub_quota_holds_when", sql`${table.expiresAt} >= 0`),
])

export const quotaUsagePostgres = pgTable("vitehub_quota_usage", {
  subject: pgText("subject").notNull(),
  meter: pgText("meter").notNull(),
  window: pgText("window").notNull(),
  used: bigint("used", { mode: "number" }).notNull(),
}, table => [
  pgPrimaryKey({ columns: [table.subject, table.meter, table.window] }),
  pgIndex("vitehub_quota_usage_meter_window").on(table.meter, table.window, table.used.desc(), table.subject.asc()),
])

export const quotaHoldsPostgres = pgTable("vitehub_quota_holds", {
  id: pgText("id").primaryKey(),
  subject: pgText("subject").notNull(),
  key: pgText("key"),
  amounts: pgText("amounts").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
}, table => [
  pgUniqueIndex("vitehub_quota_holds_key").on(table.subject, table.key),
  pgIndex("vitehub_quota_holds_subject").on(table.subject, table.expiresAt),
  pgCheck("vitehub_quota_holds_when", sql`${table.expiresAt} >= 0`),
])

/** The tables of Quotas, for `defineDatabase({ schema })` or a Database contribution. */
export const quotasSchema = { quotaUsage, quotaHolds }

/** The tables of Quotas for a Postgres Database. */
export const quotasPostgresSchema = { quotaUsage: quotaUsagePostgres, quotaHolds: quotaHoldsPostgres }

/** The tables of `quotasSchema` as SQLite statements that are safe to run on every start. */
export const quotasTables: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS `vitehub_quota_usage` (`subject` text NOT NULL, `meter` text NOT NULL, `window` text NOT NULL, `used` integer NOT NULL, PRIMARY KEY(`subject`, `meter`, `window`))",
  "CREATE INDEX IF NOT EXISTS `vitehub_quota_usage_meter_window` ON `vitehub_quota_usage` (`meter`,`window`,`used` DESC,`subject` ASC)",
  "CREATE TABLE IF NOT EXISTS `vitehub_quota_holds` (`id` text PRIMARY KEY NOT NULL, `subject` text NOT NULL, `key` text, `amounts` text NOT NULL, `created_at` integer NOT NULL, `expires_at` integer NOT NULL, CONSTRAINT \"vitehub_quota_holds_when\" CHECK(\"expires_at\" >= 0))",
  "CREATE UNIQUE INDEX IF NOT EXISTS `vitehub_quota_holds_key` ON `vitehub_quota_holds` (`subject`,`key`)",
  "CREATE INDEX IF NOT EXISTS `vitehub_quota_holds_subject` ON `vitehub_quota_holds` (`subject`,`expires_at`)",
]

/** The tables of `quotasPostgresSchema` as Postgres statements that are safe to run on every start. */
export const quotasPostgresTables: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS \"vitehub_quota_usage\" (\"subject\" text NOT NULL, \"meter\" text NOT NULL, \"window\" text NOT NULL, \"used\" bigint NOT NULL, PRIMARY KEY(\"subject\", \"meter\", \"window\"))",
  "CREATE INDEX IF NOT EXISTS \"vitehub_quota_usage_meter_window\" ON \"vitehub_quota_usage\" (\"meter\",\"window\",\"used\" DESC,\"subject\" ASC)",
  "CREATE TABLE IF NOT EXISTS \"vitehub_quota_holds\" (\"id\" text PRIMARY KEY NOT NULL, \"subject\" text NOT NULL, \"key\" text, \"amounts\" text NOT NULL, \"created_at\" bigint NOT NULL, \"expires_at\" bigint NOT NULL, CONSTRAINT \"vitehub_quota_holds_when\" CHECK (\"expires_at\" >= 0))",
  "CREATE UNIQUE INDEX IF NOT EXISTS \"vitehub_quota_holds_key\" ON \"vitehub_quota_holds\" (\"subject\",\"key\")",
  "CREATE INDEX IF NOT EXISTS \"vitehub_quota_holds_subject\" ON \"vitehub_quota_holds\" (\"subject\",\"expires_at\")",
]
