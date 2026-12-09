import { execFile } from "node:child_process"
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, expect, it } from "vitest"

import { readMigrations, readPendingMigration } from "../src/internal/migration-journal.ts"
import { readMigrationPlan } from "../src/internal/migration-plan.ts"
import { ensureDatabaseMigrations, migrateOnStart, resolveDataLossApproval } from "../src/runtime/migrate-on-start.ts"

import type { StartMigrationDatabase } from "../src/runtime/migrate-on-start.ts"
import type { ResolvedDrizzleDatabaseConfig } from "../src/types.ts"

const execFileAsync = promisify(execFile)
const kit = join(dirname(createRequire(import.meta.url).resolve("drizzle-kit")), "bin.js")
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function project() {
  const root = await mkdtemp(join(import.meta.dirname, ".migration-upgrade-"))
  roots.push(root)
  const url = `file:${join(root, "app.sqlite")}`
  const migrationsDir = join(root, "migrations")
  await writeFile(join(root, "drizzle.config.ts"), `export default ${JSON.stringify({ dbCredentials: { url }, dialect: "sqlite", out: migrationsDir })}`)
  const database = { connection: { url }, dialect: "sqlite", generatedSchemaFile: "", migrationsDir, mode: "default", name: "default", orm: "drizzle" } satisfies ResolvedDrizzleDatabaseConfig
  return { database, root, url }
}

async function folder(dir: string, tag: string, sql: string) {
  await mkdir(join(dir, tag), { recursive: true })
  await writeFile(join(dir, tag, "migration.sql"), sql)
}

function startupMigrations(dir: string) {
  const entries = readMigrations(dir)
  return entries.map(entry => ({ ...readPendingMigration(dir, entry.tag, entries, "sqlite"), hash: entry.hash, when: entry.when }))
}

it.each([false, true])("checks the execution order for shared-file migrations of the same second (reverse: %s)", async (reverse) => {
  const { database, root, url } = await project()
  const replacementDir = join(root, "replacement")
  await folder(database.migrationsDir, "20251201000000_init", "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);")
  const first = createClient({ url })
  const second = createClient({ url })
  try {
    await migrateOnStart([{ db: drizzle({ client: first }), dialect: "sqlite", migrations: startupMigrations(database.migrationsDir), name: "original" }], { log: () => {} })
    await first.execute("INSERT INTO notes VALUES (1, 'customer data')")
    await folder(database.migrationsDir, "20260101000000_a_drop", "DROP TABLE notes;")
    await folder(replacementDir, "20260101000000_z_recreate", "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);")
    const databases = [
      { db: drizzle({ client: second }), dialect: "sqlite", migrations: startupMigrations(replacementDir), name: "replacement" },
      { db: drizzle({ client: first }), dialect: "sqlite", migrations: startupMigrations(database.migrationsDir), name: "original" },
    ] satisfies StartMigrationDatabase[]
    if (reverse) databases.reverse()
    await expect(migrateOnStart(databases, { log: () => {} })).rejects.toMatchObject({ code: "DATABASE_MIGRATION_DATA_LOSS" })
    expect((await first.execute("SELECT title FROM notes")).rows.map(row => row[0])).toEqual(["customer data"])
    expect((await first.execute("SELECT count(*) FROM __drizzle_migrations")).rows[0]?.[0]).toBe(1)

    await migrateOnStart(databases, { allowDataLoss: true, log: () => {} })
    expect((await first.execute("SELECT * FROM notes")).rows).toEqual([])
  }
  finally {
    first.close()
    second.close()
  }
})

it("applies only the migrations that allowDataLoss names", async () => {
  const { database, url } = await project()
  await folder(database.migrationsDir, "20251201000000_init", "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT); CREATE TABLE tags (id INTEGER PRIMARY KEY, label TEXT);")
  const client = createClient({ url })
  try {
    const run = (allowDataLoss: string[]) => migrateOnStart([{ db: drizzle({ client }), dialect: "sqlite", migrations: startupMigrations(database.migrationsDir), name: "default" }], { allowDataLoss, log: () => {} })
    await run([])
    await folder(database.migrationsDir, "20251202000000_drop_notes", "DROP TABLE notes;")
    await folder(database.migrationsDir, "20251203000000_drop_tags", "DROP TABLE tags;")

    await expect(run(["20251202000000_drop_notes"])).rejects.toMatchObject({ code: "DATABASE_MIGRATION_DATA_LOSS", why: expect.stringContaining("20251203000000_drop_tags") })
    expect((await client.execute("SELECT name FROM sqlite_master WHERE name IN ('notes', 'tags') ORDER BY name")).rows.map(row => row[0])).toEqual(["notes", "tags"])

    await run(["20251202000000_drop_notes", "20251203000000_drop_tags"])
    expect((await client.execute("SELECT name FROM sqlite_master WHERE name IN ('notes', 'tags')")).rows).toEqual([])
  }
  finally {
    client.close()
  }
})

it("merges the build's data loss approval with VITEHUB_DATABASE_ALLOW_DATA_LOSS", () => {
  expect(resolveDataLossApproval(false, undefined)).toBe(false)
  expect(resolveDataLossApproval(false, "1")).toBe(true)
  expect(resolveDataLossApproval(true, "a")).toBe(true)
  expect(resolveDataLossApproval(["a"], "b, c,")).toEqual(["a", "b", "c"])
  expect(resolveDataLossApproval(false, "b")).toEqual(["b"])
})

it("keeps qualified approvals independent of the order of Definitions sharing a ledger", async () => {
  const { database, url } = await project()
  const client = createClient({ url })
  const migration = "20251202000000_cleanup"
  const targets = () => ["main", "alias"].map(name => ({ db: drizzle({ client }), dialect: "sqlite" as const, migrations: startupMigrations(database.migrationsDir), name }))
  try {
    await folder(database.migrationsDir, "20251201000000_init", "CREATE TABLE notes (id INTEGER PRIMARY KEY);")
    await migrateOnStart(targets(), { log: () => {} })
    await client.execute("INSERT INTO notes VALUES (1)")
    await folder(database.migrationsDir, migration, "DROP TABLE notes;")

    await expect(migrateOnStart(targets(), { allowDataLoss: [migration], log: () => {} })).rejects.toMatchObject({ code: "DATABASE_MIGRATION_DATA_LOSS" })
    await migrateOnStart(targets(), { allowDataLoss: [`alias:${migration}`], log: () => {} })
    expect((await client.execute("SELECT name FROM sqlite_master WHERE name = 'notes'")).rows).toEqual([])
  }
  finally {
    client.close()
  }
})

it.skipIf(process.platform === "win32")("refuses an ambiguous qualified name even when only one Database is selected", async () => {
  const { database, root, url } = await project()
  const client = createClient({ url })
  const migration = "20251202000000_cleanup"
  const suffix = "20251203000000_cleanup"
  const otherDir = join(root, "other")
  const name = "collision"
  try {
    await folder(database.migrationsDir, "20251201000000_init", "CREATE TABLE notes (id INTEGER PRIMARY KEY);")
    const db = drizzle({ client })
    await migrateOnStart([{ db, dialect: "sqlite", migrations: startupMigrations(database.migrationsDir), name }], { log: () => {} })
    await client.execute("INSERT INTO notes VALUES (1)")
    await folder(database.migrationsDir, `${migration}:${suffix}`, "DROP TABLE notes;")
    await folder(otherDir, suffix, "DROP TABLE other;")

    const databases = {
      [name]: { dialect: "sqlite" as const, migrations: startupMigrations(database.migrationsDir) },
      [`${name}:${migration}`]: { dialect: "sqlite" as const, migrations: startupMigrations(otherDir) },
    }
    const load = async () => ({ allowDataLoss: [`${name}:${migration}:${suffix}`], databases })
    await expect(ensureDatabaseMigrations({ databases: { [name]: { db } }, load }, [name])).rejects.toMatchObject({ code: "DATABASE_MIGRATION_DATA_LOSS" })
    expect((await client.execute("SELECT id FROM notes")).rows.map(row => row[0])).toEqual([1])
  }
  finally {
    client.close()
  }
})

it("does not approve a folder name shared by independent databases, even when only one is selected", async () => {
  const { root, url } = await project()
  const migration = "20251202000000_cleanup"
  const clients = { main: createClient({ url }), analytics: createClient({ url: `file:${join(root, "analytics.sqlite")}` }) }
  try {
    const databases = { main: { db: drizzle({ client: clients.main }) }, analytics: { db: drizzle({ client: clients.analytics }) } }
    const targets = await Promise.all(Object.entries(clients).map(async ([name, client]) => {
      const dir = join(root, name)
      await folder(dir, "20251201000000_init", `CREATE TABLE ${name} (id INTEGER PRIMARY KEY);`)
      const target = { db: drizzle({ client }), dialect: "sqlite" as const, migrations: startupMigrations(dir), name }
      await migrateOnStart([target], { log: () => {} })
      await client.execute(`INSERT INTO ${name} VALUES (1)`)
      await folder(dir, migration, `DROP TABLE ${name};`)
      return { ...target, migrations: startupMigrations(dir) }
    }))

    const shipped = Object.fromEntries(targets.map(({ name, dialect, migrations }) => [name, { dialect, migrations }]))
    const blocked = { code: "DATABASE_MIGRATION_DATA_LOSS", why: expect.stringContaining(migration) }
    await expect(migrateOnStart(targets, { allowDataLoss: [migration], log: () => {} })).rejects.toMatchObject(blocked)
    await expect(ensureDatabaseMigrations({ databases, load: async () => ({ allowDataLoss: [migration], databases: shipped }) }, ["main"])).rejects.toMatchObject(blocked)
    await expect(migrateOnStart(targets, { allowDataLoss: resolveDataLossApproval(false, `main:${migration}`), log: () => {} })).rejects.toMatchObject({ ...blocked, why: expect.stringContaining('database "analytics"') })
    expect((await clients.main.execute("SELECT id FROM main")).rows.map(row => row[0])).toEqual([1])
    expect((await clients.analytics.execute("SELECT id FROM analytics")).rows.map(row => row[0])).toEqual([1])

    await ensureDatabaseMigrations({ databases, load: async () => ({ allowDataLoss: [`main:${migration}`], databases: shipped }) }, ["main"])
    expect((await clients.main.execute("SELECT name FROM sqlite_master WHERE name = 'main'")).rows).toEqual([])
    expect((await clients.analytics.execute("SELECT id FROM analytics")).rows.map(row => row[0])).toEqual([1])
  }
  finally {
    for (const client of Object.values(clients)) client.close()
  }
}, 30_000)

it.each([[false, false], [true, false], [true, true]])("backfills distinct NULL-ID legacy rows and remains compatible with Kit (pending: %s, hash fallback: %s)", async (pending, hashFallback) => {
  const { database, root, url } = await project()
  await folder(database.migrationsDir, "20231114221319_init", "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);")
  await folder(database.migrationsDir, "20231114221320_seed", "INSERT INTO notes VALUES (1, 'customer data');")
  const applied = startupMigrations(database.migrationsDir)
  const first = createClient({ url })
  const second = createClient({ url })
  try {
    await first.migrate([
      "CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)",
      ...applied.flatMap(migration => [
        ...migration.statements,
        { args: [migration.hash, migration.when + (hashFallback ? 100_000 : 417)], sql: "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)" },
      ]),
    ])
    expect((await first.execute("SELECT id FROM __drizzle_migrations")).rows.map(row => row[0])).toEqual([null, null])
    if (pending) await folder(database.migrationsDir, "20231114221321_body", "ALTER TABLE notes ADD COLUMN body TEXT;")
    const migrations = startupMigrations(database.migrationsDir)
    const databases = [
      { db: drizzle({ client: first }), dialect: "sqlite", migrations: migrations.slice(0, 1), name: "original" },
      { db: drizzle({ client: second }), dialect: "sqlite", migrations: migrations.slice(1), name: "rest" },
    ] satisfies StartMigrationDatabase[]
    await migrateOnStart(databases, { log: () => {} })
    expect((await first.execute("SELECT name FROM __drizzle_migrations ORDER BY name")).rows.map(row => row[0])).toEqual(migrations.map(migration => migration.name))
    await migrateOnStart(databases, { log: () => {} })
    await execFileAsync(process.execPath, [kit, "migrate", "--config", join(root, "drizzle.config.ts")], { cwd: root })
    expect((await first.execute("SELECT title FROM notes")).rows.map(row => row[0])).toEqual(["customer data"])
    expect((await first.execute("SELECT count(*) FROM __drizzle_migrations")).rows[0]?.[0]).toBe(migrations.length)
    await expect(readMigrationPlan(database, { env: {}, projectRoot: root })).resolves.toMatchObject([undefined, { pending: [] }])
  }
  finally {
    first.close()
    second.close()
  }
})

it("refuses overlapping legacy backfills before Kit can replay destructive SQL", async () => {
  const { database, root, url } = await project()
  await folder(database.migrationsDir, "20231114221319_init", "CREATE TABLE cache (value TEXT);")
  await folder(database.migrationsDir, "20231114221320_clear_cache", "DELETE FROM cache;")
  await folder(database.migrationsDir, "20231114221321_clear_cache_again", "DELETE FROM cache;")
  const applied = startupMigrations(database.migrationsDir)
  const client = createClient({ url })
  try {
    await client.migrate([
      "CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)",
      ...applied.flatMap(migration => [
        ...migration.statements,
        { args: [migration.hash, migration.when], sql: "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)" },
      ]),
      "INSERT INTO cache VALUES ('customer data')",
    ])
    await folder(database.migrationsDir, "20231114221321_index_cache", "CREATE INDEX cache_value_idx ON cache(value);")
    const [error, plan] = await readMigrationPlan(database, { env: {}, projectRoot: root })
    expect(error).toMatchObject({ code: "DATABASE_MIGRATION_CHECK_FAILED", why: expect.stringContaining("overlapping") })
    expect(plan).toBeUndefined()
    await expect(migrateOnStart([{ db: drizzle({ client }), dialect: "sqlite", migrations: startupMigrations(database.migrationsDir), name: "default" }])).rejects.toThrow("overlapping")
    expect((await client.execute("SELECT value FROM cache")).rows.map(row => row[0])).toEqual(["customer data"])
    expect((await client.execute("PRAGMA table_info(__drizzle_migrations)")).rows.map(row => row.name)).not.toContain("name")

    const copy = join(root, "kit.sqlite")
    await cp(join(root, "app.sqlite"), copy)
    const config = join(root, "kit.config.ts")
    await writeFile(config, `export default ${JSON.stringify({ dbCredentials: { url: `file:${copy}` }, dialect: "sqlite", out: database.migrationsDir })}`)
    await execFileAsync(process.execPath, [kit, "migrate", "--config", config], { cwd: root })
    const migrated = createClient({ url: `file:${copy}` })
    try {
      expect((await migrated.execute("SELECT * FROM cache")).rows).toEqual([])
      expect((await migrated.execute("SELECT name FROM __drizzle_migrations ORDER BY name")).rows.map(row => row[0])).toEqual([
        "20231114221319_init", "20231114221320_clear_cache", "20231114221321_clear_cache_again", "20231114221321_clear_cache_again", "20231114221321_index_cache",
      ])
    }
    finally {
      migrated.close()
    }
  }
  finally {
    client.close()
  }
})

it("predicts Kit's last-folder hash fallback and checks the SQL it will replay", async () => {
  const { database, root, url } = await project()
  await folder(database.migrationsDir, "20231114221319_init", "CREATE TABLE cache (value TEXT);")
  await folder(database.migrationsDir, "20231114221320_clear_cache", "DELETE FROM cache;")
  await folder(database.migrationsDir, "20231114221321_clear_cache_again", "DELETE FROM cache;")
  const migrations = startupMigrations(database.migrationsDir)
  const client = createClient({ url })
  try {
    await client.migrate([
      "CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)",
      ...migrations[0]!.statements,
      { args: [migrations[0]!.hash, migrations[0]!.when], sql: "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)" },
      { args: [migrations[1]!.hash, 1_600_000_000_000], sql: "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)" },
      "INSERT INTO cache VALUES ('customer data')",
    ])
    const [error, plan] = await readMigrationPlan(database, { env: {}, projectRoot: root })
    expect(error).toBeUndefined()
    expect(plan?.pending.map(migration => migration.name)).toEqual(["20231114221320_clear_cache"])
    expect(plan?.pending[0]?.dataLoss).toHaveLength(1)
    await execFileAsync(process.execPath, [kit, "migrate", "--config", join(root, "drizzle.config.ts")], { cwd: root })
    expect((await client.execute("SELECT * FROM cache")).rows).toEqual([])
    expect((await client.execute("SELECT name FROM __drizzle_migrations ORDER BY name")).rows.map(row => row[0])).toEqual(migrations.map(migration => migration.name))
  }
  finally {
    client.close()
  }
})
