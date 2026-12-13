import { spawn as spawnProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

import type { PGlite } from "@electric-sql/pglite"
import { defineRelations, sql } from "drizzle-orm"
import { integer, pgSchema, pgTable, serial, text } from "drizzle-orm/pg-core"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { readMigrationPlan } from "../src/internal/migration-plan.ts"
import { migrateOnStart, migratePostgres, toPgliteMigrationClient } from "../src/runtime/migrate-on-start.ts"
import { defineDatabase } from "../src/definition.ts"
import { hubDatabase as hubDatabaseNuxt } from "../src/nuxt.ts"
import { withDevPglite } from "../src/runtime/pglite.ts"
import { createPostgresDatabase } from "../src/runtime/postgres.ts"
import { readPostgresConnectionUrl } from "../src/runtime/postgres-connection.ts"
import { postgresEnvNames } from "../src/runtime/postgres-env.ts"
import { runWithDatabaseRequestStats } from "../src/runtime/request-stats.ts"
import { hubDatabase } from "../src/vite.ts"

const createDevPostgresDatabase = withDevPglite(createPostgresDatabase)
const notes = pgTable("notes", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
})

const appNotes = pgSchema("app").table("notes", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
})

const notesSql = (table: string) => `CREATE TABLE ${table} (\n\t"id" serial PRIMARY KEY NOT NULL,\n\t"title" text NOT NULL\n);\n`
const appSchemaCases: { case: string, migrations: Record<string, string>, notes: typeof notes | typeof appNotes, table: string }[] = [
  { case: "no migration creates the schema", migrations: { "20260101000000_notes": notesSql("\"notes\"") }, notes, table: "public.notes" },
  { case: "the first migration creates the schema", migrations: { "20260101000000_notes": `CREATE SCHEMA "app";\n--> statement-breakpoint\n${notesSql("\"app\".\"notes\"")}` }, notes: appNotes, table: "app.notes" },
  { case: "a later migration creates the schema", migrations: { "20260101000000_drafts": "CREATE TABLE \"drafts\" (\"id\" serial PRIMARY KEY NOT NULL);\n", "20260101000001_notes": `CREATE SCHEMA "app";\n--> statement-breakpoint\n${notesSql("\"app\".\"notes\"")}` }, notes: appNotes, table: "app.notes" },
]

async function writeMigrationFolders(dir: string, migrations: Record<string, string>) {
  for (const [tag, migration] of Object.entries(migrations)) {
    await mkdir(join(dir, tag), { recursive: true })
    await writeFile(join(dir, tag, "migration.sql"), migration)
  }
}

const roots: string[] = []

async function createProject(definition: string[]) {
  const root = await mkdtemp(join(import.meta.dirname, ".pglite-"))
  roots.push(root)
  const file = join(root, "server/databases/default.ts")
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, [
    "import { defineDatabase } from '@vite-hub/database'",
    "import { pgTable, serial, text } from 'drizzle-orm/pg-core'",
    "export default defineDatabase({",
    "  dialect: 'postgresql',",
    ...definition,
    "  schema: { notes: pgTable('notes', { id: serial('id').primaryKey(), title: text('title').notNull() }) },",
    "})",
    "",
  ].join("\n"))
  return root
}

function serverlessEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const name of ["DATABASE_URL", ...postgresEnvNames]) delete env[name]
  return env
}

function spawn(command: string, args: string[], options: { cwd?: string, env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<{ exitCode: number | null }>((resolve, reject) => {
    const child = spawnProcess(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout.resume()
    child.stderr.resume()
    child.on("error", reject)
    child.on("close", exitCode => resolve({ exitCode }))
  })
}

type Hook<T> = { handler: (...args: never[]) => T } | ((...args: never[]) => T)

function callHook<T>(hook: unknown, ...args: unknown[]): T {
  const value = hook as Hook<T>
  return (typeof value === "function" ? value : value.handler)(...(args as never[]))
}

async function startVite(root: string, command: "build" | "serve") {
  const plugin = hubDatabase()
  await callHook(plugin.configResolved, { command, plugins: [], root })
  return plugin
}

async function runCli(plugin: ReturnType<typeof hubDatabase>, root: string, feature: "generate" | "migrate" | "reset", args: string[] = []) {
  const cli = await plugin.vitehub!.cli!()
  const command = cli!.namespaces[0]!.features.find(candidate => candidate.name === feature)!
  const stdout = { write: vi.fn() }
  const stderr = { write: vi.fn() }
  const exitCode = await command.run(args, { env: serverlessEnv(), rootDir: root, spawn, stderr, stdout } as never)
  const text = (write: ReturnType<typeof vi.fn>) => write.mock.calls.map(([chunk]) => String(chunk)).join("")
  return { exitCode, stderr: text(stderr.write), stdout: text(stdout.write) }
}

async function importDevDatabases(plugin: ReturnType<typeof hubDatabase>, root: string) {
  const id = await callHook<string>(plugin.resolveId, "#vitehub/database/databases")
  const code = await callHook<string>(plugin.load, id)
  const file = join(root, ".vitehub/databases.dev.mjs")
  await writeFile(file, code)
  const module = await import(pathToFileURL(file).href) as { default: Record<string, { db: Record<string, unknown> }> }
  return { code, db: module.default.default!.db }
}

beforeEach(() => {
  for (const name of ["DATABASE_URL", ...postgresEnvNames]) vi.stubEnv(name, "")
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

describe("a Postgres Database without a server in development", () => {
  it.each([
    ["a schema-only spread", "  ...{ schema: {} },"],
    ["an unset connection", "  connection: undefined,"],
    ["an unrelated connection spread", "  connection: { ...{ authToken: 'unused' } },"],
  ])("allows local CLI migrations with %s and no URL", async (_, definition) => {
    const root = await createProject([definition])
    const plugin = await startVite(root, "serve")
    await writeMigrationFolders(join(root, "server/databases/default/migrations"), { "20260101000000_notes": notesSql('"notes"') })
    await expect(runCli(plugin, root, "migrate", ["--local", "--dry-run"])).resolves.toMatchObject({
      exitCode: 0,
      stderr: "",
      stdout: expect.stringContaining("(PGlite .vitehub/data/database/pglite): 1 pending migration."),
    })
    expect(existsSync(join(root, ".vitehub/data/database/pglite"))).toBe(false)
  }, 120_000)

  it.each([
    ["a literal spread with a URL", "  ...{ connection: { url: process.env.DATABASE_URL } },"],
    ["an unreadable connection", "  connection: Object.assign({}, { url: process.env.DATABASE_URL }),"],
  ])("refuses local CLI migrations with %s", async (_, definition) => {
    const root = await createProject([definition])
    const plugin = await startVite(root, "serve")
    await expect(runCli(plugin, root, "migrate", ["--local", "--dry-run"])).resolves.toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("DATABASE_MISSING_CONNECTION"),
    })
  }, 120_000)

  it("keeps the dev fallback but refuses to migrate a missing DATABASE_URL", async () => {
    const root = await createProject(["  connection: { url: process.env.DATABASE_URL },"])
    const plugin = await startVite(root, "serve")
    await writeMigrationFolders(join(root, "server/databases/default/migrations"), { "20260101000000_notes": notesSql('"notes"') })
    for (const args of [["--dry-run"], [], ["--allow-data-loss"]]) {
      const result = await runCli(plugin, root, "migrate", args)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain("DATABASE_MISSING_CONNECTION")
      expect(result.stderr).toContain("DATABASE_URL")
    }
    expect(existsSync(join(root, ".vitehub/data/database/pglite"))).toBe(false)
    const { db } = await importDevDatabases(plugin, root)
    await (db.$client as PGlite).close()
  }, 120_000)

  it("generates and applies migrations to PGlite, and `vite dev` queries the same folder", async () => {
    const root = await createProject([])
    const plugin = await startVite(root, "serve")

    await expect(runCli(plugin, root, "generate", ["--name", "init"])).resolves.toMatchObject({ exitCode: 0, stderr: "" })
    const dryRun = await runCli(plugin, root, "migrate", ["--dry-run"])
    expect(dryRun).toMatchObject({ exitCode: 0, stderr: "" })
    expect(dryRun.stdout).toContain("[vitehub] Database \"default\" (PGlite .vitehub/data/database/pglite): 1 pending migration.")
    expect(dryRun.stdout).toContain("CREATE TABLE \"notes\"")
    expect(existsSync(join(root, ".vitehub/data/database/pglite"))).toBe(false)
    await expect(runCli(plugin, root, "migrate")).resolves.toMatchObject({ exitCode: 0, stderr: "" })

    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    const { code, db } = await importDevDatabases(plugin, root)
    expect(code).toContain("const createDevPostgresDatabase = withDevPglite(createPostgresDatabase,")
    expect(code).toContain("db: createDevPostgresDatabase(")
    expect(info).not.toHaveBeenCalled()
    const database = db as unknown as ReturnType<typeof import("drizzle-orm/pglite").drizzle>
    await database.insert(notes).values({ title: "first" })
    expect(await database.select().from(notes)).toEqual([{ id: 1, title: "first" }])
    expect(info).toHaveBeenCalledWith(`[vitehub] Database "default" runs on PGlite in ${join(root, ".vitehub/data/database/pglite")}, because it has no \`connection.url\` or PG* variables.`)
    await database.$client.close()

    const done = await runCli(plugin, root, "migrate", ["--dry-run"])
    expect(done).toMatchObject({ exitCode: 0, stderr: "" })
    expect(done.stdout).toContain("[vitehub] Database \"default\" (PGlite .vitehub/data/database/pglite): no pending migrations.")
  }, 120_000)

  it.each([
    ["a URL", { url: "postgres://localhost:5432/app" }, {}],
    ["PG* variables", {}, { PGHOST: "localhost" }],
  ])("connects with postgres.js and does not open PGlite for %s", async (_, connection, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
    const root = await mkdtemp(join(import.meta.dirname, ".pglite-"))
    roots.push(root)
    const db = createDevPostgresDatabase({ connection, dialect: "postgresql", name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, "pglite"),
      migrationsDir: join(root, "migrations"),
    })
    expect(Reflect.get(db, "$client")).toEqual(expect.any(Function))
    expect(existsSync(join(root, "pglite"))).toBe(false)
  })

  it("runs on PGlite with `driver: \"pglite\"`, even with a URL", async () => {
    const root = await mkdtemp(join(import.meta.dirname, ".pglite-"))
    roots.push(root)
    vi.spyOn(console, "info").mockImplementation(() => {})
    const db = createDevPostgresDatabase({ connection: { url: "postgres://localhost:5432/app" }, dialect: "postgresql", driver: "pglite", name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, "pglite"),
      migrationsDir: join(root, "migrations"),
    })
    expect(await db.execute(sql`select 1 as one, count(*) as count`)).toMatchObject({ rows: [{ one: 1, count: "1" }] })
    expect(existsSync(join(root, "pglite/PG_VERSION"))).toBe(true)
    await (db.$client as PGlite).close()
  }, 60_000)

  it("counts the Drizzle queries on PGlite in the request stats, also in transactions and when they fail", async () => {
    const root = await mkdtemp(join(import.meta.dirname, ".pglite-"))
    roots.push(root)
    vi.spyOn(console, "info").mockImplementation(() => {})
    const db = createDevPostgresDatabase({ dialect: "postgresql", name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, "pglite"),
      migrationsDir: join(root, "migrations"),
    })
    const client = Reflect.get(db, "$client") as { close: () => Promise<void>, query: (query: string) => Promise<unknown> }
    const set = vi.fn()
    await runWithDatabaseRequestStats({ req: { context: { log: { set, warn: vi.fn(), error: vi.fn() } } } }, async () => {
      await db.execute(sql`create table notes (id serial primary key, title text not null)`)
      await db.transaction(async (tx) => {
        await tx.insert(notes).values({ title: "first" })
        await tx.transaction(async nested => nested.select().from(notes))
      })
      await expect(db.execute(sql`select * from missing_table`)).rejects.toThrow()
      await client.query("select 1")
    })

    expect(set).toHaveBeenCalledExactlyOnceWith({ database: { calls: 6, ms: expect.any(Number), maxConcurrent: 1 } })
    await client.close()
  }, 60_000)

  it("keeps one PGlite client per folder when `vite dev` evaluates the databases module again", async () => {
    const root = await mkdtemp(join(import.meta.dirname, ".pglite-"))
    roots.push(root)
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    const options = { dataDir: join(root, "pglite"), migrationsDir: join(root, "migrations") }
    const definition = { dialect: "postgresql" as const, name: "default", relations: defineRelations({ notes }), schema: { notes } }
    const before = createDevPostgresDatabase(definition, { binding: "HYPERDRIVE" }, options)
    await before.execute(sql`create table notes (id serial primary key, title text not null)`)
    await before.insert(notes).values({ title: "before the change" })
    const after = createDevPostgresDatabase(definition, { binding: "HYPERDRIVE" }, options)

    expect(await after.select().from(notes)).toEqual([{ id: 1, title: "before the change" }])
    expect(Reflect.get(after, "$client")).toBe(Reflect.get(before, "$client"))
    expect(info).toHaveBeenCalledTimes(1)
    await (after.$client as PGlite).close()
  }, 60_000)

  it.each([false, true])("queries Definition relations on PGlite (app test mode: %s)", async (inMemory) => {
    const root = await mkdtemp(join(import.meta.dirname, ".pglite-"))
    roots.push(root)
    vi.spyOn(console, "info").mockImplementation(() => {})
    const authors = pgTable("authors", { id: serial("id").primaryKey(), name: text("name").notNull() })
    const books = pgTable("books", { id: serial("id").primaryKey(), authorId: integer("author_id").notNull() })
    const schema = { authors, books }
    const definition = defineDatabase({
      dialect: "postgresql",
      relations: defineRelations(schema, r => ({ books: { author: r.one.authors({ from: r.books.authorId, to: r.authors.id }) } })),
      schema,
    })
    const mode = inMemory ? enableViteHubTestMode({ root }) : undefined
    const db = createDevPostgresDatabase(definition, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, "pglite"),
      migrationsDir: join(root, "migrations"),
    })
    try {
      await db.execute(sql`create table authors (id serial primary key, name text not null)`)
      await db.execute(sql`create table books (id serial primary key, author_id integer not null)`)
      await db.insert(authors).values({ name: "Ada" })
      await db.insert(books).values({ authorId: 1 })

      expect(await db.query.books.findMany({ with: { author: true } })).toEqual([
        { id: 1, authorId: 1, author: { id: 1, name: "Ada" } },
      ])
      expect(existsSync(join(root, "pglite"))).toBe(!inMemory)
    }
    finally {
      if (mode) {
        await mode.reset()
        Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
      }
      else await (db.$client as PGlite).close()
    }
  }, 60_000)

  it.each([
    [undefined, "Set `connection.url`"],
    ["pglite", 'Remove `driver: "pglite"` and set `connection.url`'],
  ] as const)("names the fix when `vitehub database migrate` cannot load PGlite with driver %s", async (driver, serverFix) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-pglite-"))
    roots.push(root)
    await mkdir(join(root, "node_modules/@electric-sql/pglite"), { recursive: true })
    await writeFile(join(root, "node_modules/@electric-sql/pglite/package.json"), "{\"name\":\"@electric-sql/pglite\",\"main\":\"missing.js\"}")
    await mkdir(join(root, "migrations/20260101000000_notes"), { recursive: true })
    await writeFile(join(root, "migrations/20260101000000_notes/migration.sql"), "CREATE TABLE \"notes\" (\"id\" serial PRIMARY KEY NOT NULL);\n")
    const database = { dialect: "postgresql" as const, driver, generatedSchemaFile: "", migrationsDir: join(root, "migrations"), mode: "default" as const, name: "default", orm: "drizzle" as const }

    const [error] = await readMigrationPlan(database, { env: serverlessEnv(), projectRoot: root })

    expect(error).toMatchObject({
      code: "DATABASE_MIGRATION_CHECK_FAILED",
      message: expect.stringContaining(`${serverFix} to migrate a Postgres server, or install PGlite with \`pnpm add -D @electric-sql/pglite\`.`),
    })
    expect(existsSync(join(root, ".vitehub"))).toBe(false)
  })

  it("names the fix on the first query when `vite dev` cannot load PGlite", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-no-pglite-"))
    roots.push(root)
    const createDatabase = withDevPglite(createPostgresDatabase, join(root, "runtime.js"))
    const options = { dataDir: join(root, "pglite"), migrationsDir: join(root, "migrations") }
    const db = createDatabase({ dialect: "postgresql", name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, options)

    expect(() => db.select().from(notes)).toThrow(expect.objectContaining({
      code: "DATABASE_PGLITE_NOT_INSTALLED",
      fix: expect.stringContaining("pnpm add -D @electric-sql/pglite"),
      message: expect.stringContaining("has no `connection.url` or PG* variables, so development runs it on PGlite"),
    }))
    expect(existsSync(join(root, "pglite"))).toBe(false)
  })

  it.each(["postgres-js", "drizzle-postgres", "node-postgres"] as const)("has no PGlite fallback with `driver: \"%s\"`, and the first query names the missing connection", async (driver) => {
    const root = await mkdtemp(join(import.meta.dirname, ".pglite-"))
    roots.push(root)
    const options = { dataDir: join(root, "pglite"), migrationsDir: join(root, "migrations") }
    const db = createDevPostgresDatabase({ dialect: "postgresql", driver, name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, options)

    expect(() => db.select().from(notes)).toThrow(expect.objectContaining({ code: "DATABASE_MISSING_CONNECTION" }))
    expect(existsSync(join(root, "pglite"))).toBe(false)
  })
})

describe("migrations on start on PGlite", () => {
  it("applies the migrations of each PGlite client to that client, with Drizzle's ledger rows", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const clients = [new PGlite("memory://"), new PGlite("memory://")]
    const migration = (name: string, when: number) => ({ dataLoss: [], hash: name, name, statements: [`CREATE TABLE "${name}" ("id" serial PRIMARY KEY)`], when })
    const log = vi.fn()
    try {
      await migrateOnStart([
        { db: drizzle({ client: clients[0]! }), dialect: "postgresql", migrations: [migration("one", 1)], name: "one" },
        { db: drizzle({ client: clients[1]! }), dialect: "postgresql", migrations: [migration("two", 2)], name: "two" },
      ], { log })

      for (const [index, name] of ["one", "two"].entries()) {
        const { rows } = await clients[index]!.query("select hash, created_at::text, name from drizzle.__drizzle_migrations")
        expect(rows).toEqual([{ created_at: String(index + 1), hash: name, name }])
        await expect(clients[index]!.query(`select count(*)::int as count from "${name}"`)).resolves.toMatchObject({ rows: [{ count: 0 }] })
      }
      expect(log.mock.calls.map(([message]) => message).sort()).toEqual(["[vitehub] Database \"one\": applied one.", "[vitehub] Database \"two\": applied two."])
    }
    finally {
      await Promise.all(clients.map(client => client.close()))
    }
  }, 60_000)
})

describe("NuxtHub's _hub_migrations on PGlite", () => {
  const nuxtHubHistory = [
    "CREATE TABLE \"notes\" (\"id\" serial PRIMARY KEY, \"title\" text NOT NULL);",
    "CREATE TABLE _hub_migrations (id SERIAL PRIMARY KEY, name VARCHAR(255) UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);",
    "INSERT INTO _hub_migrations (name) VALUES ('0000_init');",
  ].join("\n")

  it.each(["preserved", "ambiguous", "normalized collision", "fallback", "read-only", "missing drizzle schema"])("handles %s history without skipping pending SQL", async (scenario) => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const makeDatabase = (name: string, tag: string, statement: string) => ({
      db: drizzle({ client }), dialect: "postgresql" as const,
      migrations: [{ dataLoss: [], hash: `hash-${tag}`, name: tag, statements: [statement], when: 1 }], name,
    })
    const options = { log: () => {} }
    try {
      await client.exec(nuxtHubHistory)
      if (scenario === "preserved") {
        await client.exec("update _hub_migrations set name = '0001_seed'")
        const database = makeDatabase("default", "20260101000000_0001_seed", "create table notes (id int)")
        database.migrations.push(...makeDatabase("default", "20260102000000_seed", "create table next_seed (id int)").migrations)
        await migrateOnStart([database], options)
        expect((await client.query("select to_regclass('next_seed')::text as name")).rows).toEqual([{ name: "next_seed" }])
      }
      else if (scenario === "ambiguous" || scenario === "normalized collision") {
        const firstTag = scenario === "ambiguous" ? "20260101000000_init" : "20260101000000_0000_init"
        const secondTag = scenario === "ambiguous" ? "20260102000000_init" : "20260102000000_0000_init.postgresql"
        const first = makeDatabase("first", firstTag, "create table notes (id int)")
        const second = makeDatabase("second", secondTag, "create table widgets (id int)")
        await expect(migrateOnStart([first, second], options)).rejects.toMatchObject({ code: "DATABASE_MIGRATION_CHECK_FAILED" })
        expect((await client.query("select to_regclass('drizzle.__drizzle_migrations') as ledger")).rows).toEqual([{ ledger: null }])
      }
      else if (scenario === "fallback") {
        await client.exec("create schema app; set search_path to app, public")
        await migrateOnStart([makeDatabase("default", "20260101000000_init", "create table widgets (id int)")], options)
        expect((await client.query("select to_regclass('app.widgets')::text as name")).rows).toEqual([{ name: "widgets" }])
      }
      else if (scenario === "missing drizzle schema") {
        await client.exec("set search_path to drizzle, public")
        await migrateOnStart([makeDatabase("default", "20260101000000_init", "create table notes (id int)")], options)
        expect((await client.query("select name from drizzle.__drizzle_migrations")).rows).toEqual([{ name: "20260101000000_init" }])
        expect((await client.query("select to_regclass('drizzle.notes') as name")).rows).toEqual([{ name: null }])
      }
      else {
        const database = makeDatabase("default", "20260101000000_init", "create table notes (id int)")
        await migrateOnStart([database], options)
        await client.exec("create role app; grant usage on schema drizzle to app; grant select on drizzle.__drizzle_migrations to app; set role app")
        await migrateOnStart([database], options)
        const pending = makeDatabase("default", "20260102000000_more", "create table more (id int)")
        await expect(migrateOnStart([pending], options)).rejects.toMatchObject({ code: "42501" })
      }
    }
    finally {
      await client.close()
    }
  }, 30_000)

  it.each([
    ["20260101000000_bootstrap", "bootstrap"],
    ["20260101000000_0001_create-users.postgresql", "0001_create-users"],
  ])("does not replay the PGlite folder %s on start", async (tag, name) => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const log = vi.fn()
    try {
      await client.exec(nuxtHubHistory)
      await client.query("update _hub_migrations set name = $1", [name])
      await migrateOnStart([{ db: drizzle({ client }), dialect: "postgresql", migrations: [
        { dataLoss: [], hash: `hash-${tag}`, name: tag, statements: ["CREATE TABLE \"notes\" (\"id\" serial PRIMARY KEY, \"title\" text NOT NULL);"], when: 1_767_225_600_000 },
      ], name: "default" }], { log })

      expect(log.mock.calls.map(([message]) => message)).toEqual([`[vitehub] Database "default": recorded ${tag} as applied, as _hub_migrations lists it.`])
      expect((await client.query("select name from drizzle.__drizzle_migrations")).rows).toEqual([{ name: tag }])
    }
    finally {
      await client.close()
    }
  })

  it("adopts on PGlite", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const migration = (name: string, when: number, statement: string) => ({ dataLoss: [], hash: `hash-${name}`, name, statements: [statement], when })
    const log = vi.fn()
    try {
      await client.exec(nuxtHubHistory)
      await migrateOnStart([{ db: drizzle({ client }), dialect: "postgresql", migrations: [
        migration("20260101000000_init", 1_767_225_600_000, "CREATE TABLE \"notes\" (\"id\" serial PRIMARY KEY, \"title\" text NOT NULL);"),
        migration("20260102000000_add_body", 1_767_312_000_000, "ALTER TABLE \"notes\" ADD COLUMN \"body\" text;"),
      ], name: "default" }], { log })

      expect(log.mock.calls.map(([message]) => message)).toEqual([
        "[vitehub] Database \"default\": recorded 20260101000000_init as applied, as _hub_migrations lists it.",
        "[vitehub] Database \"default\": applied 20260102000000_add_body.",
      ])
      const { rows } = await client.query("select hash, created_at::text, name from drizzle.__drizzle_migrations order by id")
      expect(rows).toEqual([
        { created_at: "1767225600000", hash: "hash-20260101000000_init", name: "20260101000000_init" },
        { created_at: "1767312000000", hash: "hash-20260102000000_add_body", name: "20260102000000_add_body" },
      ])
    }
    finally {
      await client.close()
    }
  })

  it.each([
    { case: "the marked file comes first", order: ["index", "body"] },
    { case: "a stretch comes before the marked file", order: ["body", "index"] },
  ])("writes the queued migrationsSchema ledger rows before a marked file on PGlite when $case", async ({ order }) => {
    const { PGlite } = await import("@electric-sql/pglite")
    const client = new PGlite("memory://")
    const log = vi.fn()
    const files = {
      body: { dataLoss: [], hash: "hash-body", name: "", statements: ["ALTER TABLE \"notes\" ADD COLUMN \"body\" text;"], when: 0 },
      index: { dataLoss: [], hash: "hash-index", name: "", noTransaction: true as const, statements: ["CREATE INDEX CONCURRENTLY IF NOT EXISTS \"notes_title\" ON \"notes\" (\"title\");"], when: 0 },
    }
    const pending = order.map((key, index) => ({ ...files[key as keyof typeof files], name: `2026010${index + 2}000000_${key}`, when: 1_767_312_000_000 + index * 86_400_000 }))
    try {
      await client.exec(nuxtHubHistory)
      await migratePostgres([{ client: toPgliteMigrationClient(client), createSchema: true, database: { migrations: [
        { dataLoss: [], hash: "hash-init", name: "20260101000000_init", statements: ["CREATE TABLE \"notes\" (\"id\" serial PRIMARY KEY, \"title\" text NOT NULL);"], when: 1_767_225_600_000 },
        ...pending,
      ], migrationsSchema: "app", name: "default" } }], { log })

      expect(log.mock.calls.map(([message]) => message)).toEqual([
        "[vitehub] Database \"default\": recorded 20260101000000_init as applied, as _hub_migrations lists it.",
        ...pending.map(migration => `[vitehub] Database "default": applied ${migration.name}.`),
      ])
      await expect(client.query("select name from app.__drizzle_migrations order by id")).resolves.toMatchObject({ rows: [{ name: "20260101000000_init" }, ...pending.map(migration => ({ name: migration.name }))] })
      await expect(client.query("select to_regclass('drizzle.__drizzle_migrations') as ledger")).resolves.toMatchObject({ rows: [{ ledger: null }] })
    }
    finally {
      await client.close()
    }
  })

  it("adopts on PGlite, then runs only the pending marked file outside the transaction", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const log = vi.fn()
    try {
      await client.exec(nuxtHubHistory)
      await migrateOnStart([{ db: drizzle({ client }), dialect: "postgresql", migrations: [
        { dataLoss: [], hash: "hash-init", name: "20260101000000_init", statements: ["CREATE TABLE \"notes\" (\"id\" serial PRIMARY KEY, \"title\" text NOT NULL);"], when: 1_767_225_600_000 },
        { dataLoss: [], hash: "hash-index", name: "20260102000000_index", noTransaction: true, statements: ["CREATE INDEX CONCURRENTLY IF NOT EXISTS \"notes_title\" ON \"notes\" (\"title\");", "VACUUM \"notes\";"], when: 1_767_312_000_000 },
      ], name: "default" }], { log })

      expect(log.mock.calls.map(([message]) => message)).toEqual([
        "[vitehub] Database \"default\": recorded 20260101000000_init as applied, as _hub_migrations lists it.",
        "[vitehub] Database \"default\": applied 20260102000000_index.",
      ])
      await expect(client.query("select name from drizzle.__drizzle_migrations order by id")).resolves.toMatchObject({ rows: [{ name: "20260101000000_init" }, { name: "20260102000000_index" }] })
      await expect(client.query("select indisvalid from pg_index where indexrelid = 'notes_title'::regclass")).resolves.toMatchObject({ rows: [{ indisvalid: true }] })
    }
    finally {
      await client.close()
    }
  })

  it.each([
    ["20260101000000_init", "0000_init"],
    ["20260101000000_bootstrap", "bootstrap"],
    ["20260101000000_0001_create-users.postgresql", "0001_create-users"],
  ])("previews and adopts the PGlite folder %s", async (tag, name) => {
    const root = await createProject([])
    const migrations = join(root, "server/databases/default/migrations")
    await mkdir(join(migrations, tag), { recursive: true })
    await writeFile(join(migrations, tag, "migration.sql"), "CREATE TABLE \"notes\" (\"id\" serial PRIMARY KEY, \"title\" text NOT NULL);\n")
    await mkdir(join(migrations, "20260102000000_add_body"), { recursive: true })
    await writeFile(join(migrations, "20260102000000_add_body/migration.sql"), "ALTER TABLE \"notes\" ADD COLUMN \"body\" text;\n")
    const { PGlite } = await import("@electric-sql/pglite")
    await mkdir(join(root, ".vitehub/data/database"), { recursive: true })
    const seeded = new PGlite(join(root, ".vitehub/data/database/pglite"))
    await seeded.exec(nuxtHubHistory)
    await seeded.query("update _hub_migrations set name = $1", [name])
    await seeded.close()
    const plugin = await startVite(root, "serve")

    const dryRun = await runCli(plugin, root, "migrate", ["--dry-run"])
    expect(dryRun).toMatchObject({ exitCode: 0, stderr: "" })
    expect(dryRun.stdout).toContain(`1 pending migration.\n  Applied before, as _hub_migrations lists: ${tag}\n`)
    const applied = await runCli(plugin, root, "migrate")
    expect(applied).toMatchObject({ exitCode: 0, stderr: "" })
    expect(applied.stdout).toContain(`recorded ${tag} as applied, as _hub_migrations lists it.`)
    expect(applied.stdout).toContain("applied 20260102000000_add_body.")
    const done = await runCli(plugin, root, "migrate", ["--dry-run"])
    expect(done.stdout).toContain("(PGlite .vitehub/data/database/pglite): no pending migrations.\n")
  }, 60_000)

  it("reports a migration check failure when opening and closing the PGlite store both fail", async () => {
    const root = await createProject([])
    const migration = join(root, "server/databases/default/migrations/20260101000000_init")
    await mkdir(migration, { recursive: true })
    await writeFile(join(migration, "migration.sql"), "CREATE TABLE notes (id int);")
    const path = join(root, ".vitehub/data/database/pglite")
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, "not a directory")
    const plugin = await startVite(root, "serve")

    const dryRun = await runCli(plugin, root, "migrate", ["--dry-run"])
    expect(dryRun.exitCode).toBe(1)
    expect(dryRun.stderr).toContain("DATABASE_MIGRATION_CHECK_FAILED")
    expect(dryRun.stderr).toContain("ViteHub cannot read the pending migrations of the database \"default\".")
  }, 30_000)
})

describe("migrationsSchema on PGlite", () => {
  it.each(appSchemaCases)("creates migrationsSchema in a fresh PGlite folder after the migrations when $case, and after a reset", async ({ migrations, table }) => {
    const root = await createProject(["  migrationsSchema: 'app',"])
    await writeMigrationFolders(join(root, "server/databases/default/migrations"), migrations)
    const { PGlite } = await import("@electric-sql/pglite")
    const folder = join(root, ".vitehub/data/database/pglite")
    const plugin = await startVite(root, "serve")
    const readFolder = async () => {
      const client = new PGlite(folder)
      try {
        return (await client.query(`select to_regclass('app.__drizzle_migrations')::text as ledger, (select count(*)::int from app.__drizzle_migrations) as rows, to_regclass('${table}')::text as notes, exists (select 1 from pg_namespace where nspname = 'drizzle') as drizzle`)).rows
      }
      finally {
        await client.close()
      }
    }
    const ready = [{ drizzle: false, ledger: "app.__drizzle_migrations", notes: table.replace("public.", ""), rows: Object.keys(migrations).length }]

    const dryRun = await runCli(plugin, root, "migrate", ["--dry-run"])
    expect(dryRun).toMatchObject({ exitCode: 0, stderr: "" })
    expect(existsSync(folder)).toBe(false)
    const applied = await runCli(plugin, root, "migrate")
    expect(applied).toMatchObject({ exitCode: 0, stderr: "" })
    for (const tag of Object.keys(migrations)) expect(applied.stdout).toContain(`applied ${tag}.`)
    const again = await runCli(plugin, root, "migrate", ["--dry-run"])
    expect(again).toMatchObject({ exitCode: 0, stderr: "" })
    expect(again.stdout).toContain(": no pending migrations.")
    expect(await readFolder()).toEqual(ready)

    const reset = await runCli(plugin, root, "reset", ["--yes"])
    expect(reset).toMatchObject({ exitCode: 0, stderr: "" })
    expect(await readFolder()).toEqual(ready)
  }, 60_000)
})

describe("-- vitehub:no-transaction migrations on PGlite", () => {
  const migration = (name: string, when: number, statements: string[], noTransaction?: true) => ({ dataLoss: [], hash: name, name, statements, when, ...noTransaction && { noTransaction } })
  const init = migration("init", 1, ["CREATE TABLE \"notes\" (\"id\" serial PRIMARY KEY, \"title\" text)", "INSERT INTO \"notes\" (\"title\") VALUES ('a'), ('b')"])

  it("runs a marked migration outside the transaction, statement by statement, and records it after its last statement", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const log = vi.fn()
    try {
      await migrateOnStart([{ db: drizzle({ client }), dialect: "postgresql", migrations: [
        init,
        migration("index", 2, ["CREATE INDEX CONCURRENTLY IF NOT EXISTS \"notes_title\" ON \"notes\" (\"title\")", "VACUUM \"notes\""], true),
        migration("body", 3, ["ALTER TABLE \"notes\" ADD COLUMN \"body\" text"]),
      ], name: "default" }], { log })

      const { rows } = await client.query("select name from drizzle.__drizzle_migrations order by id")
      expect(rows).toEqual([{ name: "init" }, { name: "index" }, { name: "body" }])
      await expect(client.query("select indisvalid from pg_index where indexrelid = 'notes_title'::regclass")).resolves.toMatchObject({ rows: [{ indisvalid: true }] })
      expect(log.mock.calls.map(([message]) => message)).toEqual(["init", "index", "body"].map(name => `[vitehub] Database "default": applied ${name}.`))
    }
    finally {
      await client.close()
    }
  })

  it("names the marker when Postgres refuses a statement in the transaction", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    try {
      await expect(migrateOnStart([{ db: drizzle({ client }), dialect: "postgresql", migrations: [init, migration("index", 2, ["CREATE INDEX CONCURRENTLY \"notes_title\" ON \"notes\" (\"title\")"])], name: "default" }], { log: () => {} }))
        .rejects.toMatchObject({ code: "DATABASE_MIGRATION_FAILED", fix: expect.stringContaining("first line is `-- vitehub:no-transaction`"), why: expect.stringContaining("cannot run inside a transaction block") })
      await expect(client.query("select to_regclass('drizzle.__drizzle_migrations') as ledger")).resolves.toMatchObject({ rows: [{ ledger: null }] })
    }
    finally {
      await client.close()
    }
  })

  it("runs BEGIN, COMMIT, and an unnamed CREATE INDEX CONCURRENTLY in a marked migration", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    try {
      await migrateOnStart([{ db: drizzle({ client }), dialect: "postgresql", migrations: [
        init,
        migration("marked", 2, ["BEGIN", "INSERT INTO \"notes\" (\"title\") VALUES ('c')", "COMMIT", "CREATE INDEX CONCURRENTLY ON \"notes\" (\"title\")"], true),
      ], name: "default" }], { log: () => {} })

      await expect(client.query("select count(*)::int as count from notes")).resolves.toMatchObject({ rows: [{ count: 3 }] })
      await expect(client.query("select indisvalid from pg_index where indrelid = 'notes'::regclass and not indisprimary")).resolves.toMatchObject({ rows: [{ indisvalid: true }] })
      await expect(client.query("select name from drizzle.__drizzle_migrations order by id")).resolves.toMatchObject({ rows: [{ name: "init" }, { name: "marked" }] })
    }
    finally {
      await client.close()
    }
  })

  it("lists only the invalid index that a marked file left, and keeps the file pending while that index is invalid", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const run = () => migrateOnStart([{ db: drizzle({ client }), dialect: "postgresql", migrations: [
      init,
      migration("unique", 2, ["INSERT INTO \"notes\" (\"title\") VALUES ('a')", "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS \"notes_title\" ON \"notes\" (\"title\")"], true),
    ], name: "default" }], { log: () => {} })
    try {
      await client.exec("create table other (id integer); insert into other values (1), (1)")
      await expect(client.exec("create unique index concurrently other_id on other (id)")).rejects.toThrow()

      const failed = run()
      await expect(failed).rejects.toMatchObject({ code: "DATABASE_MIGRATION_PARTLY_APPLIED", why: expect.stringMatching(/statement 2 failed[\s\S]*Invalid indexes:\n {2}- public\.notes_title$/) })
      await client.exec("delete from notes where title = 'a'")
      const retried = run()
      await expect(retried).rejects.toMatchObject({ code: "DATABASE_MIGRATION_PARTLY_APPLIED", why: expect.stringMatching(/The index "public\.notes_title" is invalid[\s\S]*Invalid indexes:\n {2}- public\.notes_title$/) })
      await expect(client.query("select name from drizzle.__drizzle_migrations order by id")).resolves.toMatchObject({ rows: [{ name: "init" }] })

      await client.exec("delete from notes where title = 'a'")
      await client.exec("drop index concurrently notes_title")
      await expect(run()).resolves.toBeUndefined()
      await expect(client.query("select indisvalid from pg_index where indexrelid = 'notes_title'::regclass")).resolves.toMatchObject({ rows: [{ indisvalid: true }] })
    }
    finally {
      await client.close()
    }
  })

  it("rolls back a failed BEGIN block of a marked file, so the next run on the same client applies the fixed file", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const db = drizzle({ client })
    const run = (statement: string) => migrateOnStart([{ db, dialect: "postgresql", migrations: [init, migration("marked", 2, ["BEGIN", "INSERT INTO \"notes\" (\"title\") VALUES ('c')", statement, "COMMIT"], true)], name: "default" }], { log: () => {} })
    try {
      await expect(run("INSERT INTO \"missing_table\" VALUES (1)")).rejects.toMatchObject({ code: "DATABASE_MIGRATION_PARTLY_APPLIED", why: expect.stringContaining("ViteHub rolled back the transaction that the file opened with BEGIN.") })
      await expect(client.query("select count(*)::int as count from notes")).resolves.toMatchObject({ rows: [{ count: 2 }] })
      await expect(run("INSERT INTO \"notes\" (\"title\") VALUES ('d')")).resolves.toBeUndefined()
      await expect(client.query("select count(*)::int as count from notes")).resolves.toMatchObject({ rows: [{ count: 4 }] })
      await expect(client.query("select name from drizzle.__drizzle_migrations order by id")).resolves.toMatchObject({ rows: [{ name: "init" }, { name: "marked" }] })
    }
    finally {
      await client.close()
    }
  }, 15_000)

  it("does not record a marked file that ends inside an open transaction", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const db = drizzle({ client })
    const run = (statements: string[]) => migrateOnStart([{ db, dialect: "postgresql", migrations: [init, migration("marked", 2, statements, true)], name: "default" }], { log: () => {} })
    try {
      await expect(run(["BEGIN", "INSERT INTO \"notes\" (\"title\") VALUES ('c')"])).rejects.toMatchObject({ code: "DATABASE_MIGRATION_PARTLY_APPLIED", why: expect.stringContaining("ends inside a transaction that it opened with BEGIN") })
      await expect(client.query("select count(*)::int as count from notes")).resolves.toMatchObject({ rows: [{ count: 2 }] })
      await expect(client.query("select name from drizzle.__drizzle_migrations order by id")).resolves.toMatchObject({ rows: [{ name: "init" }] })
      await expect(run(["BEGIN", "INSERT INTO \"notes\" (\"title\") VALUES ('c')", "COMMIT"])).resolves.toBeUndefined()
      await expect(client.query("select count(*)::int as count from notes")).resolves.toMatchObject({ rows: [{ count: 3 }] })
    }
    finally {
      await client.close()
    }
  }, 15_000)

  it("reports that marked SQL stays applied when its ledger write fails", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite("memory://")
    const db = drizzle({ client })
    const run = (migrations: ReturnType<typeof migration>[]) => migrateOnStart([{ db, dialect: "postgresql", migrations, name: "default" }], { log: () => {} })
    try {
      await run([init])
      await client.exec("alter table drizzle.__drizzle_migrations add constraint only_init check (name = 'init')")
      await expect(run([init, migration("body", 2, ["ALTER TABLE notes ADD COLUMN body text"], true)]))
        .rejects.toMatchObject({ code: "DATABASE_MIGRATION_PARTLY_APPLIED", why: expect.stringContaining("the ledger write failed after all its statements ran") })
      await expect(client.query("select body from notes")).resolves.toMatchObject({ rows: [{ body: null }, { body: null }] })
      await expect(client.query("select name from drizzle.__drizzle_migrations")).resolves.toMatchObject({ rows: [{ name: "init" }] })
    }
    finally {
      await client.close()
    }
  })
})

describe("a Postgres Database on PGlite in app tests", () => {
  const root = join(import.meta.dirname, ".pglite-test-mode")

  afterAll(async () => {
    await enableViteHubTestMode({ root }).reset()
    Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
    await rm(root, { force: true, recursive: true })
  })

  it("uses an in-memory PGlite with the migrations, empty after each reset", async () => {
    const migrations = join(root, "server/databases/default/migrations")
    await mkdir(join(migrations, "20260101000000_notes"), { recursive: true })
    await writeFile(join(migrations, "20260101000000_notes/migration.sql"), "CREATE TABLE \"notes\" (\n\t\"id\" serial PRIMARY KEY NOT NULL,\n\t\"title\" text NOT NULL\n);\n")
    const db = createDevPostgresDatabase({ dialect: "postgresql", name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, ".vitehub/data/database/pglite"),
      migrationsDir: migrations,
    })
    const mode = enableViteHubTestMode({ root })

    await db.insert(notes).values({ title: "first" })
    expect(await db.select().from(notes)).toEqual([{ id: 1, title: "first" }])

    await mode.reset()

    expect(await db.select().from(notes)).toEqual([])
    expect(existsSync(join(root, ".vitehub/data/database/pglite"))).toBe(false)
  }, 60_000)

  it.each(["postgres-js", "drizzle-postgres", "node-postgres", undefined] as const)("uses the in-memory PGlite with a URL and `driver: %s`, and never connects to the server", async (driver) => {
    const name = `server${driver ?? "default"}`.replaceAll("-", "")
    const migrations = join(root, `server/databases/${name}/migrations`)
    await writeMigrationFolders(migrations, { "20260101000000_notes": notesSql("\"notes\"") })
    const db = createDevPostgresDatabase({ connection: { url: "postgres://vitehub:unused@127.0.0.1:9/unreachable" }, dialect: "postgresql", ...driver ? { driver } : {}, name, relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, `.vitehub/data/database/${name}`),
      migrationsDir: migrations,
    })
    const mode = enableViteHubTestMode({ root })
    expect(() => readPostgresConnectionUrl({ [name]: { db } }, name)).toThrowError(expect.objectContaining({ code: "DATABASE_CONNECTION_URL_ON_PGLITE" }))

    await db.insert(notes).values({ title: "first" })
    expect(await db.select({ title: sql<string>`jsonb_build_object('title', ${notes.title})->>'title'` }).from(notes).where(sql`jsonb_build_array(${notes.title}) @> '["first"]'::jsonb`)).toEqual([{ title: "first" }])
    expect(await db.transaction(tx => tx.$query("select jsonb_build_object('title', $1::text) as value", ["first"]))).toEqual([{ value: { title: "first" } }])
    expect(await db.$query("select count(*) as count, 9007199254740993::int8 as big, array[1, 2]::int8[] as ids from notes")).toEqual([driver === "drizzle-postgres"
      ? { count: 1n, big: 9007199254740993n, ids: [1n, 2n] }
      : { count: "1", big: "9007199254740993", ids: ["1", "2"] }])

    await mode.reset()
    expect(await db.select().from(notes)).toEqual([])
  }, 60_000)

  it.each(appSchemaCases.map((value, index) => ({ ...value, index })))("creates migrationsSchema in the in-memory PGlite when $case, on the first query and after each reset", async ({ index, migrations, notes }) => {
    const name = `ledger${index}`
    const dir = join(root, `server/databases/${name}/migrations`)
    await writeMigrationFolders(dir, migrations)
    const db = createDevPostgresDatabase({ dialect: "postgresql", migrationsSchema: "app", name, relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, `.vitehub/data/database/${name}`),
      migrationsDir: dir,
    })
    const mode = enableViteHubTestMode({ root })

    await db.insert(notes).values({ title: "first" })
    expect(await db.select().from(notes)).toEqual([{ id: 1, title: "first" }])
    expect(await db.execute(sql`select count(*)::int as count from app.__drizzle_migrations`)).toMatchObject({ rows: [{ count: Object.keys(migrations).length }] })

    await mode.reset()

    expect(await db.select().from(notes)).toEqual([])
    expect(await db.execute(sql`select count(*)::int as count from app.__drizzle_migrations`)).toMatchObject({ rows: [{ count: Object.keys(migrations).length }] })
  }, 60_000)
})

describe("PGlite in a production build", () => {
  it("fails a Vite build of a Database with `driver: \"pglite\"`, and names the fix", async () => {
    const root = await createProject(["  driver: 'pglite',"])
    const plugin = await startVite(root, "build")

    expect(() => callHook(plugin.buildStart)).toThrow(expect.objectContaining({
      code: "DATABASE_PGLITE_IN_BUILD",
      fix: expect.stringContaining("set `connection.url` to your Postgres server"),
    }))
  })

  it("fails a Nuxt build of a Database with `driver: \"pglite\"`", async () => {
    const root = await createProject(["  driver: 'pglite',"])
    await writeFile(join(root, "package.json"), "{\"private\":true,\"type\":\"module\"}")
    const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
    await hubDatabaseNuxt()(undefined, {
      hook: (event: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
        if (event === "nitro:config") hooks.push(callback)
      },
      options: { buildDir: join(root, ".nuxt"), dev: false, nitro: { preset: "node-server" }, rootDir: root, vite: {} },
    })

    await expect((async () => { for (const hook of hooks) await hook({ alias: {} }) })()).rejects.toMatchObject({ code: "DATABASE_PGLITE_IN_BUILD" })
  })

  it("keeps PGlite out of the production module of a Database without a URL", async () => {
    const root = await createProject([])
    const plugin = await startVite(root, "build")

    expect(() => callHook(plugin.buildStart)).not.toThrow()
    const code = await callHook<string>(plugin.load, await callHook<string>(plugin.resolveId, "#vitehub/database/databases"))
    expect(code).toContain("createPostgresDatabase(")
    expect(code).not.toContain("DevPostgresDatabase")
    expect(code).not.toContain("runtime/pglite")
  })
})
