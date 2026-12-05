import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, describe, expect, it } from "vitest"

import { findDataLoss } from "../src/internal/migration-sql.ts"
import { migrateOnStart, readMigrationStatus } from "../src/runtime/migrate-on-start.ts"

import type { StartMigration } from "../src/runtime/migrate-on-start.ts"

const clients: Array<ReturnType<typeof createClient>> = []
const roots: string[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

function migration(tag: string, when: number, sql: string, before = new Map<string, string[]>()): StartMigration {
  const statements = [sql]
  return { dataLoss: findDataLoss(statements, before), hash: tag, name: tag, statements, when }
}

const init = migration("20231114221320_init", 1_700_000_000_000, "CREATE TABLE `users` (`id` integer PRIMARY KEY NOT NULL, `nickname` text);")
const addPosts = migration("20231114221321_posts", 1_700_000_001_000, "CREATE TABLE `posts` (`id` integer PRIMARY KEY NOT NULL);")
const dropNickname = migration("20231114221322_drop_nickname", 1_700_000_002_000, "ALTER TABLE `users` DROP COLUMN `nickname`;", new Map([["users", ["id", "nickname"]]]))

async function openFile() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-migration-status-"))
  roots.push(root)
  const client = createClient({ url: `file:${join(root, "app.sqlite")}` })
  clients.push(client)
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
