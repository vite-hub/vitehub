/**
 * The tables of Flags and the Drizzle store on them. `vitehub_flags` holds one stored rule per flag; `vitehub_flag_users`
 * holds the users' own choices, keyed by user first. `read()` reads both in one query, with no join from the rules
 * table, so a choice counts also when the flag has no stored rule. The store keeps raw JSON: the runtime checks each
 * value against the flag, because a stored value can be older than the code.
 */
import { and, eq, inArray, is, sql } from "drizzle-orm"
import { bigint, PgAsyncDatabase, pgTable, primaryKey as pgPrimaryKey, text as pgText } from "drizzle-orm/pg-core"
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

import { parseCachedFlagRuleJson } from "./evaluate.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"
import type { FlagRule } from "./types.ts"

const flagRules = sqliteTable("vitehub_flags", {
  name: text("name").primaryKey(),
  rule: text("rule").notNull(),
  updatedAt: integer("updated_at").notNull(),
})

const flagChoices = sqliteTable("vitehub_flag_users", {
  userId: text("user_id").notNull(),
  flag: text("flag").notNull(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, table => [primaryKey({ columns: [table.userId, table.flag] })])

const flagRulesPostgres = pgTable("vitehub_flags", {
  name: pgText("name").primaryKey(),
  rule: pgText("rule").notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
})

const flagChoicesPostgres = pgTable("vitehub_flag_users", {
  userId: pgText("user_id").notNull(),
  flag: pgText("flag").notNull(),
  value: pgText("value").notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, table => [pgPrimaryKey({ columns: [table.userId, table.flag] })])

/** The tables of Flags, for a SQLite Database (libSQL, D1) or a Database contribution. */
export const flagsSchema = { flagRules, flagChoices }

/** The tables of Flags for a Postgres Database. */
export const flagsPostgresSchema = { flagRules: flagRulesPostgres, flagChoices: flagChoicesPostgres }

export { flagsTableNames } from "./table-names.ts"

/** The SQLite tables, as statements that are safe to run on every start. */
export const flagsTables: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS `vitehub_flags` (`name` text PRIMARY KEY NOT NULL, `rule` text NOT NULL, `updated_at` integer NOT NULL)",
  "CREATE TABLE IF NOT EXISTS `vitehub_flag_users` (`user_id` text NOT NULL, `flag` text NOT NULL, `value` text NOT NULL, `updated_at` integer NOT NULL, PRIMARY KEY(`user_id`, `flag`))",
]

/** The Postgres tables, as statements that are safe to run on every start. */
export const flagsPostgresTables: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS \"vitehub_flags\" (\"name\" text PRIMARY KEY NOT NULL, \"rule\" text NOT NULL, \"updated_at\" bigint NOT NULL)",
  "CREATE TABLE IF NOT EXISTS \"vitehub_flag_users\" (\"user_id\" text NOT NULL, \"flag\" text NOT NULL, \"value\" text NOT NULL, \"updated_at\" bigint NOT NULL, PRIMARY KEY(\"user_id\", \"flag\"))",
]

type FlagsSqliteDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations>

/** A Drizzle Database of a ViteHub app: SQLite (libSQL, D1) or Postgres. */
export type FlagsDatabase = FlagsSqliteDatabase | PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

/** A stored rule, as raw JSON. */
export interface StoredFlagRule {
  name: string
  rule: unknown
  updatedAt: number
}

/** What the store read for one request: the raw stored rules and the user's raw choices, by flag name. */
export interface FlagsSnapshot {
  rules: Map<string, unknown>
  choices: Map<string, unknown>
}

/** The storage of Flags. Each method throws the Database error. */
export interface FlagsStore {
  /** A store can limit the snapshot to one flag for an explanation. */
  read: (userId: string | null, name?: string) => Promise<FlagsSnapshot>
  listRules: () => Promise<StoredFlagRule[]>
  setRule: (name: string, rule: FlagRule) => Promise<void>
  clearRule: (name: string) => Promise<boolean>
  setChoice: (flag: string, userId: string, value: boolean | string | null) => Promise<void>
  /**
   * Delete the user's choices and remove the user from the `users` of each stored rule. An empty `users` stays, because a
   * rule without the condition applies to everyone. A rule that changes during the call keeps the change.
   */
  deleteUser: (userId: string) => Promise<void>
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value)
  }
  catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function view(db: FlagsDatabase): { db: FlagsSqliteDatabase, rules: typeof flagRules, choices: typeof flagChoices } {
  if (!is(db, PgAsyncDatabase)) return { db, rules: flagRules, choices: flagChoices }
  // SAFETY: Drizzle's SQLite and Postgres builders have the same select, insert, update, delete, and union calls that the
  // store uses, and the Postgres tables have the same columns, so one query text runs on both dialects.
  return { db, rules: flagRulesPostgres, choices: flagChoicesPostgres } as unknown as { db: FlagsSqliteDatabase, rules: typeof flagRules, choices: typeof flagChoices }
}

/** The Flags store on a Drizzle Database. `database()` runs for each call, so the store opens the Database late. */
export function createDrizzleFlagsStore(database: FlagsDatabase | (() => FlagsDatabase)): FlagsStore {
  const open = () => view(typeof database === "function" ? database() : database)
  return {
    async read(userId, name) {
      const { db, rules, choices } = open()
      const ruleRows = db.select({ kind: sql<string>`'rule'`.as("kind"), name: rules.name, value: rules.rule }).from(rules)
        .where(name === undefined ? undefined : eq(rules.name, name))
      const rows = userId === null
        ? await ruleRows
        : await ruleRows.unionAll(db.select({ kind: sql<string>`'choice'`.as("kind"), name: choices.flag, value: choices.value }).from(choices)
            .where(and(eq(choices.userId, userId), name === undefined ? undefined : eq(choices.flag, name))))
      const snapshot: FlagsSnapshot = { rules: new Map(), choices: new Map() }
      for (const row of rows) {
        if (row.kind === "rule") {
          snapshot.rules.set(row.name, parseCachedFlagRuleJson(row.value).raw)
        }
        else {
          snapshot.choices.set(row.name, parseJson(row.value))
        }
      }
      return snapshot
    },
    async listRules() {
      const { db, rules } = open()
      const rows = await db.select().from(rules).orderBy(rules.name)
      return rows.map(row => ({ name: row.name, rule: parseJson(row.rule), updatedAt: Number(row.updatedAt) }))
    },
    async setRule(name, rule) {
      const { db, rules } = open()
      const values = { name, rule: JSON.stringify(rule), updatedAt: Date.now() }
      await db.insert(rules).values(values).onConflictDoUpdate({ target: rules.name, set: { rule: values.rule, updatedAt: values.updatedAt } })
    },
    async clearRule(name) {
      const { db, rules } = open()
      const removed = await db.delete(rules).where(eq(rules.name, name)).returning({ name: rules.name })
      return removed.length > 0
    },
    async setChoice(flag, userId, value) {
      const { db, choices } = open()
      const key = sql`${choices.userId} = ${userId} and ${choices.flag} = ${flag}`
      if (value === null) {
        await db.delete(choices).where(key)
        return
      }
      const row = { userId, flag, value: JSON.stringify(value), updatedAt: Date.now() }
      await db.insert(choices).values(row).onConflictDoUpdate({ target: [choices.userId, choices.flag], set: { value: row.value, updatedAt: row.updatedAt } })
    },
    async deleteUser(userId) {
      const { db, rules, choices } = open()
      await db.delete(choices).where(eq(choices.userId, userId))
      let rows = await db.select().from(rules)
      while (rows.length) {
        const changed: string[] = []
        for (const row of rows) {
          const rule = parseJson(row.rule)
          if (typeof rule !== "object" || rule === null) continue
          const users: unknown = Reflect.get(rule, "users")
          if (!Array.isArray(users) || !users.includes(userId)) continue
          const next = JSON.stringify({ ...rule, users: users.filter(id => id !== userId) })
          const updated = await db.update(rules).set({ rule: next, updatedAt: Date.now() }).where(and(eq(rules.name, row.name), eq(rules.rule, row.rule))).returning({ name: rules.name })
          if (!updated.length) changed.push(row.name)
        }
        rows = changed.length ? await db.select().from(rules).where(inArray(rules.name, changed)) : []
      }
    },
  }
}
