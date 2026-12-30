import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { clearActiveCloudflareEnv, runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { integer, pgTable, text } from "drizzle-orm/pg-core"
import pg from "pg"
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { defineDatabase } from "../src/definition.ts"
import { migratePostgresDatabases, readMigrationPlan } from "../src/internal/migration-plan.ts"
import { migrateOnStart } from "../src/runtime/migrate-on-start.ts"
import { createNodePostgresDatabase } from "../src/runtime/node-postgres.ts"
import { closePostgresClients } from "../src/runtime/postgres-database.ts"
import { runWithDatabaseRequestStats } from "../src/runtime/request-stats.ts"
import { tempDir, testDir, writeMigrations, writeProjectFile } from "./support/temp.ts"
import { stubWorkerRuntime } from "./support/worker.ts"

import type { Pool } from "pg"
import type { ResolvedDrizzleDatabaseConfig } from "../src/types.ts"

const fake = vi.hoisted(() => ({ enabled: true, pools: [] as Array<{ end: ReturnType<typeof vi.fn>, listeners: Record<string, (...args: unknown[]) => void>, options: Record<string, unknown> }> }))
const postgresJs = vi.hoisted(() => ({ loaded: false }))

vi.mock("pg", async (importOriginal) => {
  const real = await importOriginal<typeof import("pg")>()
  class Pool extends real.default.Pool {
    constructor(options: Record<string, unknown>) {
      super(options)
      if (!fake.enabled) return
      const listeners: Record<string, (...args: unknown[]) => void> = {}
      const on = this.on.bind(this)
      this.on = ((event: string, listener: (...args: unknown[]) => void) => {
        listeners[event] = listener
        return on(event as "error", listener)
      }) as typeof this.on
      const end = vi.fn(async () => {})
      this.end = end as unknown as typeof this.end
      fake.pools.push({ end, listeners, options })
    }
  }
  return { ...real, default: { ...real.default, Pool } }
})

vi.mock("postgres", async (importOriginal) => {
  postgresJs.loaded = true
  return await importOriginal()
})

const notes = pgTable("notes", { id: integer("id").primaryKey(), title: text("title").notNull() })
const definition = defineDatabase({ dialect: "postgresql", driver: "node-postgres", schema: { notes } })

beforeEach(() => {
  fake.enabled = true
  fake.pools.length = 0
  clearActiveCloudflareEnv()
})

afterEach(() => {
  clearActiveCloudflareEnv()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("driver: \"node-postgres\"", () => {
  it("opens a pg Pool with the URL, keeps it as `db.$client`, and never loads postgres.js", () => {
    const db = createNodePostgresDatabase({ ...definition, connection: { url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })

    const client: unknown = Reflect.get(db, "$client")
    expect(fake.pools).toHaveLength(1)
    expect(fake.pools[0]!.options).toEqual({ connectionString: "postgres://primary/app" })
    expect(client).toBeInstanceOf(pg.Pool)
    expect(Reflect.get(db, "$client")).toBe(client)
    expect(postgresJs.loaded).toBe(false)
  })

  it("prefers Hyperdrive with five connections per Cloudflare request, and reads PG* variables without a URL", () => {
    stubWorkerRuntime()
    const db = createNodePostgresDatabase({ ...definition, connection: { url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })
    runWithActiveCloudflareEnv({ HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" } }, () => Reflect.get(db, "$client"))
    expect(fake.pools.at(-1)!.options).toEqual({ connectionString: "postgres://hyperdrive/app", max: 5 })

    vi.stubEnv("PGHOST", "db.internal")
    const fromEnv = createNodePostgresDatabase(definition, { binding: "HYPERDRIVE" })
    Reflect.get(fromEnv, "$client")
    expect(fake.pools.at(-1)!.options).toEqual({})
  })

  it("passes `connection.max` to the pool and to each replica pool, and keeps five per Cloudflare request", () => {
    stubWorkerRuntime()
    const db = createNodePostgresDatabase({ ...definition, connection: { max: 3, replicas: ["postgres://replica/app"], url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })
    Reflect.get(db, "$client")
    expect(fake.pools.map(pool => pool.options)).toEqual([
      { connectionString: "postgres://primary/app", max: 3 },
      { connectionString: "postgres://replica/app", max: 3 },
    ])

    runWithActiveCloudflareEnv({ HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" } }, () => Reflect.get(db, "$client"))
    expect(fake.pools.at(-1)!.options).toEqual({ connectionString: "postgres://hyperdrive/app", max: 5 })
  })

  it.each([
    { username: "app_role", user: undefined, expected: "app_role" },
    { username: "app_role", user: "other_role", expected: "app_role" },
    { username: undefined, user: "pg_role", expected: "pg_role" },
  ])("resolves PGUSERNAME=$username and PGUSER=$user consistently with the CLI", ({ username, user, expected }) => {
    vi.stubEnv("PGHOST", "db.internal")
    vi.stubEnv("PGDATABASE", "app")
    vi.stubEnv("PGUSERNAME", username)
    vi.stubEnv("PGUSER", user)
    const db = createNodePostgresDatabase(definition, { binding: "HYPERDRIVE" })
    const pool = Reflect.get(db, "$client") as InstanceType<typeof pg.Pool>
    expect(new pg.Client(pool.options).user).toBe(expected)

    const withUrl = createNodePostgresDatabase({ ...definition, connection: { url: "postgres://url_role:secret@primary/app" } }, { binding: "HYPERDRIVE" })
    const urlPool = Reflect.get(withUrl, "$client") as InstanceType<typeof pg.Pool>
    expect(new pg.Client(urlPool.options).user).toBe("url_role")
  })

  it("prints server warnings, drops notices, and keeps the process alive on an idle connection error", () => {
    Reflect.get(createNodePostgresDatabase({ ...definition, connection: { url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" }), "$client")
    const { listeners } = fake.pools[0]!
    const clientListeners: Record<string, (notice: unknown) => void> = {}
    listeners.connect!({ on: (event: string, listener: (notice: unknown) => void) => { clientListeners[event] = listener } })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    clientListeners.notice!({ message: "relation \"kv\" already exists, skipping", severity: "NOTICE" })
    clientListeners.notice!({ message: "disk almost full", severity: "WARNING" })
    listeners.error!(new Error("Connection terminated unexpectedly"))
    expect(warn.mock.calls).toEqual([["[vitehub] Postgres warning: disk almost full"]])
    expect(error.mock.calls).toEqual([["[vitehub] Postgres connection error: Connection terminated unexpectedly"]])
  })

  it("ends the superseded pool when the URL changes", () => {
    vi.stubEnv("VITEHUB_TEST_DATABASE_URL", "postgres://first/app")
    const db = createNodePostgresDatabase(definition, { binding: "HYPERDRIVE", url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_DATABASE_URL" } } })
    Reflect.get(db, "$client")
    vi.stubEnv("VITEHUB_TEST_DATABASE_URL", "postgres://second/app")
    Reflect.get(db, "$client")
    expect(fake.pools.map(pool => pool.options.connectionString)).toEqual(["postgres://first/app", "postgres://second/app"])
    expect(fake.pools[0]!.end).toHaveBeenCalledOnce()
  })

  it("ends every shared pool once when the server stops, replicas included, and opens none for an unused Database", async () => {
    const db = createNodePostgresDatabase({ ...definition, connection: { replicas: ["postgres://replica/app"], url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })
    createNodePostgresDatabase({ ...definition, connection: { url: "postgres://unused/app" }, name: "unused" }, { binding: "HYPERDRIVE" })
    Reflect.get(db, "$client")

    await closePostgresClients()
    await closePostgresClients()
    expect(fake.pools.map(pool => pool.options.connectionString)).toEqual(["postgres://primary/app", "postgres://replica/app"])
    for (const pool of fake.pools) expect(pool.end).toHaveBeenCalledOnce()
  })

  it("opens one pg Pool per read replica, and `db.$replica` reads from one of them", () => {
    const db = createNodePostgresDatabase({ ...definition, connection: { replicas: ["postgres://replica/app"], url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })

    const primary: unknown = Reflect.get(db, "$client")
    expect(fake.pools.map(pool => pool.options.connectionString)).toEqual(["postgres://primary/app", "postgres://replica/app"])
    expect(Reflect.get(primary as object, "options")).toMatchObject({ connectionString: "postgres://primary/app" })
    expect(Reflect.get(Reflect.get(db.$replica, "$client") as object, "options")).toMatchObject({ connectionString: "postgres://replica/app" })
    expect(postgresJs.loaded).toBe(false)
  })
})

const adminUrl = process.env.VITEHUB_TEST_POSTGRES_URL

describe.skipIf(!adminUrl)("driver: \"node-postgres\" on Postgres", () => {
  async function createDatabase() {
    const admin = new pg.Client({ connectionString: adminUrl })
    await admin.connect()
    const name = `vitehub_pg_${randomUUID().replaceAll("-", "").slice(0, 12)}`
    await admin.query(`create database ${name}`)
    onTestFinished(async () => {
      try {
        await admin.query(`drop database if exists ${name}`)
      }
      finally {
        await admin.end()
      }
    })
    const url = new URL(adminUrl!)
    url.pathname = `/${name}`
    return url.href
  }

  it("migrates on start through the Pool, then queries, counts, and runs transactions with Drizzle", { timeout: 30_000 }, async () => {
    fake.enabled = false
    const url = await createDatabase()
    const db = createNodePostgresDatabase({ ...definition, connection: { url } }, { binding: "HYPERDRIVE" })
    onTestFinished(() => (db.$client as Pool).end())

    const migration = { dataLoss: [], hash: "h1", name: "20260101000000_init", statements: ["CREATE TABLE \"notes\" (\"id\" integer PRIMARY KEY, \"title\" text NOT NULL);"], when: 1_767_225_600_000 }
    const log = vi.fn()
    await migrateOnStart([{ db, dialect: "postgresql", migrations: [migration], name: "default" }], { log })
    await migrateOnStart([{ db, dialect: "postgresql", migrations: [migration], name: "default" }], { log })
    expect(log.mock.calls.flat().filter(line => String(line).includes("applied"))).toEqual(["[vitehub] Database \"default\": applied 20260101000000_init."])

    let stats: unknown
    await runWithDatabaseRequestStats({ req: { context: { log: { set: (fields: Record<string, unknown>) => { stats = fields.database }, warn: vi.fn(), error: vi.fn() } } } }, async () => {
      await db.insert(notes).values({ id: 1, title: "Ada" })
      await db.transaction(async (transaction) => {
        await transaction.insert(notes).values({ id: 2, title: "Grace" })
      })
    })
    expect(stats).toMatchObject({ calls: expect.any(Number) })
    expect((stats as { calls: number }).calls).toBeGreaterThanOrEqual(4)
    await expect(db.transaction(async (transaction) => {
      await transaction.insert(notes).values({ id: 3, title: "Linus" })
      throw new Error("roll back")
    })).rejects.toThrow("roll back")
    expect(await db.select().from(notes).orderBy(notes.id)).toEqual([{ id: 1, title: "Ada" }, { id: 2, title: "Grace" }])
    expect(await db.query.notes.findFirst({ where: { id: 2 } })).toEqual({ id: 2, title: "Grace" })
  })

  it("runs a `-- vitehub:no-transaction` migration on one Pool client, names the invalid index of a failed statement, and applies on the next run", { timeout: 30_000 }, async () => {
    fake.enabled = false
    const url = await createDatabase()
    const db = createNodePostgresDatabase({ ...definition, connection: { url } }, { binding: "HYPERDRIVE" })
    const pool = Reflect.get(db, "$client") as Pool
    onTestFinished(() => pool.end())

    const init = { dataLoss: [], hash: "h1", name: "20260101000000_init", statements: ["CREATE TABLE \"notes\" (\"id\" integer PRIMARY KEY, \"title\" text NOT NULL);", "INSERT INTO \"notes\" VALUES (1, 'Ada'), (2, 'Ada');"], when: 1_767_225_600_000 }
    const unique = { dataLoss: [], hash: "h2", name: "20260102000000_unique_title", noTransaction: true as const, statements: ["CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS \"notes_title\" ON \"notes\" (\"title\");", "VACUUM \"notes\";"], when: 1_767_312_000_000 }
    const migrate = () => migrateOnStart([{ db, dialect: "postgresql", migrations: [init, unique], name: "default" }], { log: () => {} })

    await expect(migrate()).rejects.toMatchObject({
      code: "DATABASE_MIGRATION_PARTLY_APPLIED",
      why: expect.stringMatching(/statement 1 failed: could not create unique index "notes_title"[\s\S]*Invalid indexes:[\s\S]*public\.notes_title/),
    })
    const ledger = async () => (await pool.query("select name from drizzle.__drizzle_migrations order by id")).rows
    expect(await ledger()).toEqual([{ name: init.name }])
    expect((await pool.query("select count(*)::int as count from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())")).rows).toEqual([{ count: 0 }])

    await pool.query("delete from notes where id = 2")
    await pool.query("drop index concurrently if exists notes_title")
    await expect(migrate()).resolves.toBeUndefined()
    expect(await ledger()).toEqual([{ name: init.name }, { name: unique.name }])
    expect((await pool.query("select indisvalid from pg_index where indexrelid = 'notes_title'::regclass")).rows).toEqual([{ indisvalid: true }])
  })

  it("applies `vitehub database migrate` with node-postgres when the project has no postgres.js", { timeout: 30_000 }, async () => {
    fake.enabled = false
    const url = await createDatabase()
    const root = await tempDir(".node-postgres-migrate-", testDir)
    await writeProjectFile(join(root, "node_modules/postgres/package.json"), JSON.stringify({ main: "index.js", name: "postgres" }))
    await writeFile(join(root, "node_modules/postgres/index.js"), "throw new Error('postgres.js must not load')\n")
    await writeFile(join(root, "package.json"), "{\"private\":true}")
    const migrationsDir = join(root, "migrations")
    await writeMigrations(migrationsDir, { "20260101000000_init": "CREATE TABLE \"notes\" (\"id\" integer PRIMARY KEY, \"title\" text NOT NULL);\n" })
    const database = { connection: { url }, dialect: "postgresql", driver: "node-postgres", migrationsDir, name: "default" } as ResolvedDrizzleDatabaseConfig

    const [planError, plan] = await readMigrationPlan(database, { env: {}, projectRoot: root })
    expect(planError).toBeUndefined()
    expect(plan?.pending.map(migration => migration.name)).toEqual(["20260101000000_init"])
    expect(await migratePostgresDatabases([database], { allowDataLoss: false, env: {}, projectRoot: root }, () => {})).toBeUndefined()
    const [, after] = await readMigrationPlan(database, { env: {}, projectRoot: root })
    expect(after).toMatchObject({ applied: 1, pending: [] })
  })
})
