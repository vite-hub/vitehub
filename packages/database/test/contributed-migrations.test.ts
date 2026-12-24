import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"

import { describe, expect, it } from "vitest"

import { collectDatabaseContributions } from "../src/contributions.ts"
import { extensionMigrations, orderGeneratedMigrations, planContributedMigrations, toMigrationSql, writeContributedMigrations, writeExtensionMigrations } from "../src/internal/contributed-migrations.ts"
import { readMigrations, readPendingMigration } from "../src/internal/migration-journal.ts"
import { tempDir, writeProjectFile } from "./support/temp.ts"

import type { ResolvedDatabaseMigrations } from "../src/contributions.ts"

async function createDirs() {
  const root = await tempDir("vitehub-contributed-migrations-")
  const source = join(root, "module/migrations")
  const migrationsDir = join(root, "server/databases/default/migrations")
  await mkdir(source, { recursive: true })
  await writeProjectFile(join(migrationsDir, "20990101000000_init/migration.sql"), "CREATE TABLE `users` (`id` integer);\n")
  const contribution: ResolvedDatabaseMigrations = { database: "default", migrations: source, name: "feedback", plugin: "feedback/vite" }
  return { contribution, migrationsDir, source }
}

describe("contributed migrations", () => {
  it("creates a generated target schema before its extension and table", async () => {
    const { contribution, migrationsDir, source } = await createDirs()
    const before = await readdir(migrationsDir)
    const generated = "20990101000001_schema"
    const file = join(migrationsDir, generated, "migration.sql")
    await writeProjectFile(file, 'CREATE SCHEMA "addons";--> statement-breakpoint\nCREATE TABLE items (tags addons.hstore);')
    await writeFile(join(source, "0001_hstore.sql"), "CREATE EXTENSION hstore SCHEMA addons;")
    const { pending } = planContributedMigrations(migrationsDir, [contribution], "postgresql")
    const early = writeExtensionMigrations(migrationsDir, pending, "postgresql", before)
    orderGeneratedMigrations(migrationsDir, [...before, ...early])
    const folders = (await readdir(migrationsDir)).sort()
    expect(folders).toEqual([...before, ...early, "20990101000003_schema"])
    expect(await readFile(join(migrationsDir, early[0]!, "migration.sql"), "utf8")).toMatch(/CREATE SCHEMA "addons";.*CREATE EXTENSION hstore/s)
    expect((await readFile(join(migrationsDir, folders[2]!, "migration.sql"), "utf8")).trim()).toBe("CREATE TABLE items (tags addons.hstore);")
  })

  it("keeps extensions behind schema renames", async () => {
    const { contribution, migrationsDir, source } = await createDirs()
    await writeFile(join(source, "0001_setup.sql"), "CREATE SCHEMA addons;")
    await writeFile(join(source, "0002_rename.sql"), "ALTER SCHEMA addons RENAME TO archive;")
    await writeFile(join(source, "0003_hstore.sql"), "CREATE EXTENSION hstore SCHEMA archive;")
    await writeFile(join(source, "0004_recreate.sql"), "CREATE SCHEMA addons;")
    await writeFile(join(source, "0005_other.sql"), "CREATE EXTENSION citext SCHEMA addons;")
    const { pending } = planContributedMigrations(migrationsDir, [contribution], "postgresql")
    expect(extensionMigrations(pending, "postgresql")).toEqual([])
  })

  it.each([
    "CREATE SCHEMA addons; GRANT USAGE ON SCHEMA addons TO PUBLIC;",
    "CREATE SCHEMA addons CREATE TABLE metadata (id integer);",
  ])("keeps an extension after mixed schema setup %s", async (setup) => {
    const { contribution, migrationsDir, source } = await createDirs()
    await writeFile(join(source, "0001_setup.sql"), setup)
    await writeFile(join(source, "0002_hstore.sql"), "CREATE EXTENSION hstore SCHEMA addons;")
    const { pending } = planContributedMigrations(migrationsDir, [contribution], "postgresql")
    expect(extensionMigrations(pending, "postgresql")).toEqual([])
  })

  it("keeps later generation after future SQL folders", async () => {
    const { migrationsDir } = await createDirs()
    const before = await readdir(migrationsDir)
    const generated = "20260101000000_schema"
    await mkdir(join(migrationsDir, generated))
    await writeFile(join(migrationsDir, generated, "migration.sql"), "ALTER TABLE users ADD COLUMN name text;")
    orderGeneratedMigrations(migrationsDir, before)
    expect((await readdir(migrationsDir)).sort()).toEqual([...before, "20990101000001_schema"])
  })

  it("rejects colliding identities even when the first migration was already added", async () => {
    const { contribution, migrationsDir, source } = await createDirs()
    await writeFile(join(source, "0001_init.sql"), "SELECT 1;")
    const first = { ...contribution, name: "foo-bar" }
    writeContributedMigrations(migrationsDir, planContributedMigrations(migrationsDir, [first], "sqlite").pending, "sqlite")
    expect(() => planContributedMigrations(migrationsDir, [first, { ...contribution, name: "foo_bar" }], "sqlite")).toThrow("identity collision")
  })

  it("preserves column evidence across index SQL but distrusts arbitrary DDL", async () => {
    const { migrationsDir } = await createDirs()
    await writeFile(join(migrationsDir, "20990101000000_init/snapshot.json"), JSON.stringify({ ddl: [
      { entityType: "tables", name: "users" },
      { entityType: "columns", table: "users", name: "id" },
    ] }))
    const middle = join(migrationsDir, "20990101000001_contribution")
    const rebuild = join(migrationsDir, "20990101000002_rebuild")
    await mkdir(middle)
    await mkdir(rebuild)
    await writeFile(join(middle, "migration.sql"), "CREATE INDEX users_id ON users(id);")
    await writeFile(join(rebuild, "migration.sql"), "CREATE TABLE __new_users (id integer NOT NULL);\n--> statement-breakpoint\nINSERT INTO __new_users (id) SELECT id FROM users;\n--> statement-breakpoint\nDROP TABLE users;\n--> statement-breakpoint\nALTER TABLE __new_users RENAME TO users;")
    const entries = readMigrations(migrationsDir)
    expect(readPendingMigration(migrationsDir, "20990101000002_rebuild", entries, "sqlite").dataLoss).toEqual([])
    await writeFile(join(middle, "migration.sql"), "ALTER TABLE users ADD COLUMN secret text;")
    expect(readPendingMigration(migrationsDir, "20990101000002_rebuild", entries, "sqlite").dataLoss.length).toBeGreaterThan(0)
  })

  it("reads the foreign keys that reference a rebuilt table from the previous snapshot", async () => {
    const { migrationsDir } = await createDirs()
    await writeFile(join(migrationsDir, "20990101000000_init/snapshot.json"), JSON.stringify({ ddl: [
      { entityType: "tables", name: "organization" },
      { entityType: "columns", table: "organization", name: "id" },
      { entityType: "tables", name: "member" },
      { entityType: "columns", table: "member", name: "organization_id" },
      { entityType: "fks", table: "member", name: "member_organization_id_organization_id_fk", columns: ["organization_id"], tableTo: "organization", columnsTo: ["id"], onDelete: "CASCADE", onUpdate: "NO ACTION" },
    ] }))
    const rebuild = join(migrationsDir, "20990101000001_rebuild")
    await mkdir(rebuild)
    await writeFile(join(rebuild, "migration.sql"), "CREATE TABLE __new_organization (id text PRIMARY KEY);\n--> statement-breakpoint\nINSERT INTO __new_organization (id) SELECT id FROM organization;\n--> statement-breakpoint\nDROP TABLE organization;\n--> statement-breakpoint\nALTER TABLE __new_organization RENAME TO organization;")
    expect(readPendingMigration(migrationsDir, "20990101000001_rebuild", readMigrations(migrationsDir), "sqlite").dataLoss).toEqual([expect.objectContaining({
      reason: "rebuilds table \"organization\", and dropping the old table deletes the rows of \"member\".\"organization_id\" (ON DELETE CASCADE)",
      tables: ["member"],
    })])
  })

  it("validates `migrations` as an absolute folder on table contributions and uses", async () => {
    const plugin = (migrations: unknown) => ({ name: "feedback/vite", vitehub: { databases: [{ migrations, name: "feedback" }] } })
    await expect(collectDatabaseContributions([plugin("/srv/feedback/migrations")], { projectRoot: "/app", root: "/app", rootDir: "/app" })).resolves.toMatchObject({
      uses: [{ migrations: "/srv/feedback/migrations", name: "feedback", plugin: "feedback/vite" }],
    })
    await expect(collectDatabaseContributions([plugin("migrations")], { projectRoot: "/app", root: "/app", rootDir: "/app" })).rejects.toThrow("`migrations` of \"feedback\" must be the absolute path of a folder of `.sql` files.")
  })

  it("adds new files after the newest migration folder, once, and skips files of another dialect", async () => {
    const { contribution, migrationsDir, source } = await createDirs()
    await writeFile(join(source, "0002_votes.sql"), "CREATE TABLE votes (id integer); CREATE INDEX votes_id ON votes (id);")
    await writeFile(join(source, "0001_feedback.sqlite.sql"), "CREATE TABLE feedback (id integer);")
    await writeFile(join(source, "0001_feedback.postgresql.sql"), "CREATE TABLE feedback (id serial);")
    await writeFile(join(source, "README.md"), "not SQL")

    const plan = planContributedMigrations(migrationsDir, [contribution], "sqlite")
    expect(plan.pending.map(migration => migration.key)).toEqual(["feedback_0001_feedback", "feedback_0002_votes"])
    expect(writeContributedMigrations(migrationsDir, plan.pending, "sqlite", Date.UTC(2026, 10, 13))).toEqual([
      "20990101000001_feedback_0001_feedback",
      "20990101000002_feedback_0002_votes",
    ])
    expect(await readFile(join(migrationsDir, "20990101000002_feedback_0002_votes/migration.sql"), "utf8"))
      .toBe("CREATE TABLE votes (id integer);\n--> statement-breakpoint\nCREATE INDEX votes_id ON votes (id);\n")

    const again = planContributedMigrations(migrationsDir, [contribution], "sqlite")
    expect(again.pending).toEqual([])
    expect(again.added.map(migration => migration.folder)).toEqual(["20990101000001_feedback_0001_feedback", "20990101000002_feedback_0002_votes"])
    expect(planContributedMigrations("/missing", [contribution], "postgresql").pending.map(migration => basename(migration.file))).toEqual(["0001_feedback.postgresql.sql", "0002_votes.sql"])
    expect((await readdir(migrationsDir)).sort()).toEqual(["20990101000000_init", "20990101000001_feedback_0001_feedback", "20990101000002_feedback_0002_votes"])
  })

  it("keeps a file with statement breakpoints as written, and fails for a missing folder", async () => {
    const sql = "CREATE TRIGGER t AFTER INSERT ON votes BEGIN UPDATE votes SET id = id; END;\n--> statement-breakpoint\nSELECT 1;\n"
    expect(toMigrationSql(sql)).toBe(sql)
    const { contribution } = await createDirs()
    expect(() => planContributedMigrations("/missing", [{ ...contribution, migrations: "/missing/migrations" }], "sqlite"))
      .toThrow("The migrations folder /missing/migrations of \"feedback\" (from plugin \"feedback/vite\") does not exist.")
  })
})
