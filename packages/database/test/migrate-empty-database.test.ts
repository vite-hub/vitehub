import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { describe, expect, it, onTestFinished } from "vitest"

import { listD1Migrations } from "../src/internal/d1-migrations.ts"
import { readStartMigrations } from "../src/internal/migrate-on-start.ts"
import { migrateSplitSqlite, readMigrationPlan } from "../src/internal/migration-plan.ts"
import { emptySqliteGuard, isEmptySqlite } from "../src/internal/sqlite-ledger.ts"
import { migrateOnStart, readMigrationStatus } from "../src/runtime/migrate-on-start.ts"
import { tempDir, writeMigrations } from "./support/temp.ts"

import type { Client, InStatement } from "@libsql/client"
import type { StartMigrationDatabase } from "../src/runtime/migrate-on-start.ts"
import type { ResolvedDrizzleDatabaseConfig } from "../src/types.ts"

const createNotes = "CREATE TABLE notes (id integer, tags text);"
const dropTags = "ALTER TABLE notes DROP COLUMN tags;"

const historiesWithUnprovenLoss = {
  "a table function": [createNotes, "UPDATE notes SET tags = (SELECT json_group_array(value) FROM json_each(notes.tags));", dropTags],
  "an UPDATE after WITH": [createNotes, "WITH kept AS (SELECT id FROM notes) UPDATE notes SET tags = NULL WHERE id IN (SELECT id FROM kept);", dropTags],
  "a dropped trigger": [
    `${createNotes}\n--> statement-breakpoint\nCREATE TABLE log (id integer);`,
    "CREATE TRIGGER log_notes AFTER INSERT ON notes BEGIN INSERT INTO log VALUES (NEW.id); END;\n--> statement-breakpoint\nDROP TRIGGER log_notes;",
    "DROP TABLE log;",
  ],
}

const createLedger = "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);"

interface Project {
  client: Client
  migrationsDir: string
  beforeQuery: (sql: string) => void
  root: string
}

async function createProject(history: readonly string[], setup: string): Promise<Project> {
  const root = await tempDir("vitehub-migrate-empty-")
  const migrationsDir = join(root, "migrations")
  await writeMigrations(migrationsDir, Object.fromEntries(history.map((sql, index) => [`2026010${index + 1}000000_step_${index}`, sql])))
  const client = createClient({ url: `file:${join(root, "app.sqlite")}` })
  onTestFinished(() => client.close())
  if (setup) await client.executeMultiple(setup)
  return { client, migrationsDir, beforeQuery: () => {}, root }
}

function d1Query({ client, beforeQuery }: Project) {
  return async (sql: string, params: unknown[] = []) => {
    beforeQuery(sql)
    if (/^(?:SELECT|PRAGMA)/.test(sql)) return [...(await client.execute({ args: params as string[], sql })).rows]
    await client.executeMultiple(`BEGIN;\n${sql}\nCOMMIT;`)
    return []
  }
}

function startDatabase(project: Project, d1: boolean): StartMigrationDatabase {
  const migrations = readStartMigrations(project.migrationsDir, "sqlite")
  const files = listD1Migrations(project.migrationsDir).map(({ name, tag }) => {
    const { dataLoss, statements } = migrations.find(migration => migration.name === tag)!
    return { dataLoss, name, sql: statements.join("\n"), statements, tag }
  })
  if (d1) return { d1: { files }, db: { $client: { migrationsTable: "d1_migrations", protocol: "d1-http", query: d1Query(project), target: project.root } }, dialect: "sqlite", migrations, name: "default" }
  const client = new Proxy(project.client, {
    get(target, key) {
      if (key === "execute") {
        return (statement: InStatement) => {
          project.beforeQuery(typeof statement === "string" ? statement : statement.sql)
          return target.execute(statement)
        }
      }
      const value: unknown = Reflect.get(target, key)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  return { db: drizzle({ client }), dialect: "sqlite", migrations, name: "default" }
}

async function planLosses(project: Project, d1: boolean) {
  const { migrationsDir } = project
  const query = d1Query(project)
  const database = {
    connection: { url: `file:${join(project.root, "app.sqlite")}` },
    dialect: "sqlite",
    ...d1 && { cloudflare: { binding: "DB", databaseId: "database-id", http: true, migrationsDir } },
    migrationsDir,
    name: "default",
  } as ResolvedDrizzleDatabaseConfig
  const [error, plan] = await readMigrationPlan(database, {
    env: { CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_API_TOKEN: "token" },
    fetch: async (_url, init) => {
      const { params, sql } = JSON.parse(String(init?.body)) as { params: unknown[], sql: string }
      try {
        return Response.json({ result: [{ results: (await query(sql, params)).map(row => ({ ...row })), success: true }], success: true })
      }
      catch (error) {
        return Response.json({ errors: [{ message: String(error) }], success: false }, { status: 400 })
      }
    },
    projectRoot: project.root,
  })
  if (error) throw error
  return plan.pending.flatMap(migration => migration.dataLoss.map(loss => loss.reason))
}

async function startLosses(project: Project, d1: boolean) {
  const database = startDatabase(project, d1)
  const load = async () => ({ allowDataLoss: false, databases: { default: database } })
  const [status] = await readMigrationStatus({ databases: { default: { db: database.db } }, load })
  expect(status!.problem).toBeUndefined()
  const listed = status!.migrations.flatMap(migration => migration.dataLoss?.map(loss => loss.reason) ?? [])
  try {
    await migrateOnStart([database], { log: () => {} })
  }
  catch (error) {
    expect(error).toMatchObject({ code: "DATABASE_MIGRATION_DATA_LOSS" })
    expect(listed).toHaveLength(1)
    return listed
  }
  const tables = await project.client.execute("SELECT name FROM sqlite_master WHERE name = 'notes'")
  expect(tables.rows).toHaveLength(1)
  return listed
}

describe.each([
  { d1: false, losses: planLosses, path: "vitehub database migrate on SQLite" },
  { d1: true, losses: planLosses, path: "vitehub database migrate on D1 over HTTP" },
  { d1: false, losses: startLosses, path: "migrateOnStart on SQLite" },
  { d1: true, losses: startLosses, path: "migrateOnStart on D1 over HTTP" },
])("$path", ({ d1, losses }) => {
  it.each(Object.entries(historiesWithUnprovenLoss))("accepts the loss after %s only when the database was empty", async (_name, history) => {
    await expect(losses(await createProject(history, ""), d1)).resolves.toEqual([])

    const existing = await createProject(history, `${history[0]}\n${createLedger}\nINSERT INTO d1_migrations (name) VALUES ('0000_step_0.sql');`)
    await expect(losses(existing, d1)).resolves.toEqual([expect.stringMatching(/^drops (?:column|table)/)])
  })

  const history = historiesWithUnprovenLoss["a table function"]

  it("ignores the _cf_ prefix only on D1", async () => {
    const project = await createProject(history, "CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB); INSERT INTO _cf_KV VALUES ('a', 'b');")
    await expect(losses(project, d1)).resolves.toEqual(d1 ? [] : [expect.stringContaining("drops column")])
  })

  it.each([
    ["a migrations table without rows", createLedger],
    ["a table that SQLite reserves", "CREATE TABLE gone (id INTEGER PRIMARY KEY AUTOINCREMENT); DROP TABLE gone;"],
  ])("accepts the loss on a database with only %s", async (_name, setup) => {
    await expect(losses(await createProject(history, setup), d1)).resolves.toEqual([])
  })

  it.each([
    ["a recorded migration and no tables", `${createLedger} INSERT INTO d1_migrations (name) VALUES ('0000_other_app.sql');`],
    ["a table of another app", "CREATE TABLE other (id integer);"],
    ["a table whose name only looks reserved", "CREATE TABLE xcf_data (id integer);"],
    ["a view", "CREATE VIEW one AS SELECT 1;"],
  ])("refuses the loss on a database with %s", async (_name, setup) => {
    await expect(losses(await createProject(history, setup), d1)).resolves.toEqual([expect.stringContaining("drops column")])
  })
})

it("stops a SQLite batch if the database changes during the CLI check", async () => {
  const project = await createProject(historiesWithUnprovenLoss["a table function"], "")
  const database = { connection: { url: `file:${join(project.root, "app.sqlite")}` }, dialect: "sqlite", migrationsDir: project.migrationsDir, name: "default" } as ResolvedDrizzleDatabaseConfig
  const options = { env: {}, projectRoot: project.root }
  const [, plan] = await readMigrationPlan(database, options)
  expect(plan?.requiresEmptySqlite).toBe(true)
  await expect(migrateSplitSqlite(database, options, async () => {
    await project.client.execute("CREATE TABLE other (id INTEGER)")
    return true
  }, () => {}, plan?.requiresEmptySqlite)).rejects.toMatchObject({ code: "DATABASE_MIGRATION_CHECK_FAILED" })
})

it.each([true, false])("stops startup when the second catalog read fails (D1 over HTTP: %s)", async (d1) => {
  const project = await createProject(historiesWithUnprovenLoss["a table function"], "")
  let reads = 0
  project.beforeQuery = (sql) => {
    if (sql.includes("json_group_array(name)") && ++reads === 2) throw new Error("not authorized")
  }
  await expect(migrateOnStart([startDatabase(project, d1)], { log: () => {} })).rejects.toMatchObject({ code: "DATABASE_MIGRATION_CHECK_FAILED" })
})

it.each([true, false])("protects rows written after the last catalog read (D1 over HTTP: %s)", async (d1) => {
  const { client } = await createProject([], "")
  const guard = await emptySqliteGuard(async sql => (await client.execute(sql)).rows, [], d1, d1 ? "d1_migrations" : undefined)
  if (d1) await client.execute(createLedger)
  await client.executeMultiple(`${createNotes} INSERT INTO notes VALUES (1, 'keep');`)
  await expect(client.migrate([guard!, "DROP TABLE IF EXISTS notes"])).rejects.toThrow("integer overflow")
  expect((await client.execute("SELECT tags FROM notes")).rows[0]?.[0]).toBe("keep")
})

it.each([null, "", false])("rejects an invalid D1 ledger count of %j", async (count) => {
  const query = async (sql: string) => sql.includes("count(*)") ? [{ count }] : [{ names: '["d1_migrations"]' }]
  await expect(isEmptySqlite(query, [], true)).resolves.toBe(false)
})

it.each([true, false])("refuses the loss when it cannot read what the database holds (D1 over HTTP: %s)", async (d1) => {
  const project = await createProject(historiesWithUnprovenLoss["a table function"], "")
  project.beforeQuery = (sql) => {
    if (sql.includes("json_group_array")) throw new Error("not authorized")
  }
  await expect(migrateOnStart([startDatabase(project, d1)], { log: () => {} })).rejects.toMatchObject({ code: "DATABASE_MIGRATION_DATA_LOSS" })
})

it("plans the loss of a SQLite file that does not exist, and does not create it", async () => {
  const project = await createProject(historiesWithUnprovenLoss["a table function"], "")
  const database = { connection: { url: "file:missing.sqlite" }, dialect: "sqlite", migrationsDir: project.migrationsDir, name: "default" } as ResolvedDrizzleDatabaseConfig
  const [error, plan] = await readMigrationPlan(database, { env: {}, projectRoot: project.root })
  expect(error).toBeUndefined()
  expect(plan!.pending.map(migration => migration.dataLoss)).toEqual([[], [], []])
})

it("keeps the data loss check when a migration attaches another database", async () => {
  const project = await createProject(["ATTACH DATABASE ':memory:' AS other;", "DROP TABLE other.notes;"], "")
  await expect(planLosses(project, false)).resolves.toEqual([expect.stringContaining("drops table")])
  await expect(startLosses(project, false)).resolves.toEqual([expect.stringContaining("drops table")])
})

it("keeps the data loss check for a database already attached to the client", async () => {
  const project = await createProject(["DROP TABLE other.notes;"], "ATTACH DATABASE ':memory:' AS other; CREATE TABLE other.notes (id INTEGER);")
  await expect(startLosses(project, false)).resolves.toEqual([expect.stringContaining("drops table")])
  await expect(project.client.execute("SELECT id FROM other.notes")).resolves.toMatchObject({ rows: [] })
})

it("checks local SQLite tables when the build also ships D1 files", async () => {
  const project = await createProject(historiesWithUnprovenLoss["a table function"], "CREATE TABLE _cf_notes (id INTEGER);")
  const local = startDatabase(project, false)
  const database = { ...local, d1: startDatabase(project, true).d1 }
  const load = async () => ({ allowDataLoss: false, databases: { default: database } })
  const [status] = await readMigrationStatus({ databases: { default: { db: database.db } }, load })
  expect(status!.migrations.at(-1)?.dataLoss).toHaveLength(1)
})

it("retries an empty D1 history after the request with the drop fails", async () => {
  const project = await createProject(historiesWithUnprovenLoss["a table function"], "")
  project.beforeQuery = (sql) => {
    if (sql.includes(dropTags)) throw new Error("request failed")
  }
  await expect(migrateOnStart([startDatabase(project, true)], { log: () => {} })).rejects.toThrow()
  await expect(project.client.execute("SELECT name FROM sqlite_master WHERE name = 'notes'")).resolves.toMatchObject({ rows: [] })
  project.beforeQuery = () => {}
  await expect(startLosses(project, true)).resolves.toEqual([])
})
