import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { describe, expect, it, onTestFinished } from "vitest"

import { PGlite } from "@electric-sql/pglite"

import { findDataLoss, migrationParts } from "../src/internal/migration-sql.ts"
import { migrateOnStart, readMigrationStatus } from "../src/runtime/migrate-on-start.ts"
import { tempDir } from "./support/temp.ts"

import type { StartMigration } from "../src/runtime/migrate-on-start.ts"

function migration(tag: string, when: number, sql: string, before = new Map<string, string[]>()): StartMigration {
  const statements = migrationParts(sql, "sqlite")
  return { dataLoss: findDataLoss(statements, before), hash: tag, name: tag, statements, when }
}

const init = migration("20231114221320_init", 1_700_000_000_000, "CREATE TABLE `users` (`id` integer PRIMARY KEY NOT NULL, `nickname` text);")
const addPosts = migration("20231114221321_posts", 1_700_000_001_000, "CREATE TABLE `posts` (`id` integer PRIMARY KEY NOT NULL);")
const dropNickname = migration("20231114221322_drop_nickname", 1_700_000_002_000, "ALTER TABLE `users` DROP COLUMN `nickname`;", new Map([["users", ["id", "nickname"]]]))

async function openFile() {
  const root = await tempDir("vitehub-migration-status-")
  const client = createClient({ url: `file:${join(root, "app.sqlite")}` })
  onTestFinished(() => client.close())
  return { client, db: drizzle({ client }) }
}

function context(db: unknown, migrations: StartMigration[], options: { allowDataLoss?: boolean } = {}) {
  return {
    databases: { default: { db } },
    load: async () => ({ allowDataLoss: options.allowDataLoss ?? false, databases: { default: { dialect: "sqlite" as const, migrations } } }),
  }
}

describe("readMigrationStatus on SQLite", () => {
  it("lists applied and pending migrations, and the data loss of a pending one", async () => {
    const { db } = await openFile()
    await migrateOnStart([{ db, dialect: "sqlite", migrations: [init, addPosts], name: "default" }])
    const status = await readMigrationStatus(context(db, [init, addPosts, dropNickname]))
    expect(status).toEqual([{
      allowDataLoss: false,
      database: "default",
      dialect: "sqlite",
      migrations: [
        { name: init.name, state: "applied" },
        { name: addPosts.name, state: "applied" },
        { dataLoss: [expect.objectContaining({ reason: expect.stringContaining("nickname"), statement: "ALTER TABLE `users` DROP COLUMN `nickname`;" })], name: dropNickname.name, state: "pending" },
      ],
    }])
  })

  it("lists every migration as pending on a database that has no migrations table, without creating one", async () => {
    const { client, db } = await openFile()
    const [status] = await readMigrationStatus(context(db, [init, addPosts]))
    expect(status!.migrations).toEqual([{ name: init.name, state: "pending" }, { name: addPosts.name, state: "pending" }])
    expect((await client.execute("SELECT name FROM sqlite_master WHERE type = 'table'")).rows).toEqual([])
  })

  it("does not confuse different named migrations from the same second in a shared file", async () => {
    const { client, db } = await openFile()
    const posts = { ...addPosts, name: "20231114221320_posts", when: init.when }
    await migrateOnStart([{ db, dialect: "sqlite", migrations: [init], name: "users" }])
    const [status] = await readMigrationStatus(context(db, [posts]))
    expect(status!.migrations).toEqual([{ name: posts.name, state: "pending" }])
    expect((await client.execute("SELECT name FROM __drizzle_migrations")).rows).toEqual([{ name: init.name }])
  })

  it("prefers an exact NuxtHub folder over another folder preserving the same name", async () => {
    const { client, db } = await openFile()
    const preserved = { ...addPosts, name: `20231114221321_${init.name}.sqlite` }
    await client.execute("CREATE TABLE _hub_migrations (name TEXT)")
    await client.execute({ sql: "INSERT INTO _hub_migrations VALUES (?)", args: [`${init.name}.sql`] })
    const [status] = await readMigrationStatus(context(db, [init, preserved]))
    expect(status!.migrations).toEqual([{ name: init.name, state: "applied" }, { name: preserved.name, state: "pending" }])
  })

  it("reads Wrangler's table for a D1 database", async () => {
    const { client, db } = await openFile()
    await client.execute("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)")
    await client.execute("INSERT INTO d1_migrations (name) VALUES ('0000_init.sql')")
    const files = [init, addPosts].map((entry, index) => ({ dataLoss: entry.dataLoss, name: `000${index}_${entry.name.split("_")[1]}.sql`, sql: "", statements: entry.statements, tag: entry.name }))
    const load = async () => ({ allowDataLoss: true, databases: { default: { d1: { files }, dialect: "sqlite" as const, migrations: [init, addPosts] } } })
    const [status] = await readMigrationStatus({ databases: { default: { db } }, load })
    expect(status).toMatchObject({ allowDataLoss: true, migrations: [{ name: init.name, state: "applied" }, { name: addPosts.name, state: "pending" }] })
  })

  it("reports a problem for one database and still reads the others", async () => {
    const { db } = await openFile()
    const load = async () => ({ allowDataLoss: false, databases: { default: { dialect: "sqlite" as const, migrations: [init] }, broken: { problem: "The migrations folder cannot be read." } } })
    const status = await readMigrationStatus({ databases: { broken: { db: {} }, default: { db }, empty: { db: {} } }, load })
    expect(status.map(entry => [entry.database, entry.migrations.length, entry.problem])).toEqual([
      ["broken", 0, "The migrations folder cannot be read."],
      ["default", 1, undefined],
      ["empty", 0, undefined],
    ])
  })

  it("rejects a database that is not configured", async () => {
    await expect(readMigrationStatus({ databases: {}, load: async () => ({ allowDataLoss: false, databases: {} }) }, ["missing"])).rejects.toMatchObject({ code: "DATABASE_NOT_FOUND" })
  })
})

describe("readMigrationStatus on Postgres", () => {
  it.each(["NuxtHub", "Drizzle Kit 0.x"])("reads a %s ledger without upgrading it", { timeout: 30_000 }, async (kind) => {
    const client = new PGlite()
    onTestFinished(() => client.close())
    if (kind === "NuxtHub") await client.exec(`CREATE TABLE _hub_migrations (name text); INSERT INTO _hub_migrations VALUES ('${init.name}');`)
    else await client.exec(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (id integer, hash text, created_at bigint); INSERT INTO drizzle.__drizzle_migrations VALUES (1, '${init.hash}', ${init.when});`)
    const before = await client.query("select table_schema, table_name, column_name from information_schema.columns where table_schema in ('public', 'drizzle') order by 1, 2, 3")
    const load = async () => ({ allowDataLoss: false, databases: { default: { dialect: "postgresql" as const, migrations: [init, addPosts] } } })
    const [status] = await readMigrationStatus({ databases: { default: { db: { $client: client } } }, load })
    expect(status).toEqual({ allowDataLoss: false, database: "default", dialect: "postgresql", migrations: [{ name: init.name, state: "applied" }, { name: addPosts.name, state: "pending" }] })
    expect(await client.query("select table_schema, table_name, column_name from information_schema.columns where table_schema in ('public', 'drizzle') order by 1, 2, 3")).toEqual(before)
  })
})
