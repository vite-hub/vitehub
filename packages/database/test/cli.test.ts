import { execFile, spawn as spawnProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { pathToFileURL } from "node:url"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { DatabaseSync } from "node:sqlite"

import { PGlite } from "@electric-sql/pglite"
import { citext } from "@electric-sql/pglite/contrib/citext"
import { hstore } from "@electric-sql/pglite/contrib/hstore"
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createDbCliContributor } from "../src/cli.ts"
import { resolveDBViteConfig } from "../src/config.ts"
import { writeGeneratedDatabaseArtifacts } from "../src/internal/generated.ts"

import type { ResolvedDatabaseMigrations } from "../src/contributions.ts"
import type { ResolvedDBViteConfig } from "../src/types.ts"

const nodeMajor = Number(process.versions.node.split(".")[0])

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

const projectRoot = resolve(import.meta.dirname, "..")

async function nextSecond() {
  await new Promise(resolve => setTimeout(resolve, 1_010 - Date.now() % 1_000))
}

async function migrationFolders(migrationsDir: string) {
  return (await readdir(migrationsDir).catch(() => [])).filter(name => existsSync(join(migrationsDir, name, "migration.sql"))).sort()
}
const drizzleKitBin = join(projectRoot, "node_modules", "drizzle-kit", "bin.js")

function cliContext(spawn: ReturnType<typeof vi.fn>, env?: NodeJS.ProcessEnv) {
  return {
    env,
    rootDir: projectRoot,
    spawn,
    stderr: { write: vi.fn() },
    stdout: { write: vi.fn() },
  } as never
}

function realSpawn(command: string, args: string[], options: { cwd?: string, env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<{ exitCode: number | null }>((resolve, reject) => {
    const child = spawnProcess(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout.resume()
    child.stderr.resume()
    child.on("error", reject)
    child.on("close", exitCode => resolve({ exitCode }))
  })
}

async function writeDrizzleProject(schema: string[], dialect = "sqlite") {
  const rootDir = await mkdtemp(join(import.meta.dirname, ".drizzle-generate-"))
  tempDirs.push(rootDir)
  await writeFile(join(rootDir, "schema.ts"), schema.join("\n"))
  await writeFile(join(rootDir, "drizzle.config.ts"), [
    "export default {",
    `  dialect: '${dialect}',`,
    "  out: './migrations',",
    "  schema: './schema.ts',",
    "  dbCredentials: { url: 'file:.vitehub/data/database/sqlite.db' },",
    "}",
    "",
  ].join("\n"))
  return rootDir
}

const pathWithProjectBin = [join(projectRoot, "node_modules", ".bin"), process.env.PATH].join(delimiter)
const pathWithoutProjectBin = dirname(process.execPath)

async function runRealDrizzleKit(rootDir: string, feature: "generate" | "migrate" = "generate", options: { args?: string[], contributions?: ResolvedDatabaseMigrations[], dialect?: "sqlite" | "postgresql", path?: string, viteRoot?: string } = {}) {
  const stderr = { write: vi.fn() }
  const contributor = createDbCliContributor(undefined, () => ({
    databaseNames: ["default"],
    databases: { default: { connection: { url: "file:.vitehub/data/database/sqlite.db" }, dialect: options.dialect ?? "sqlite", migrationsDir: join(rootDir, "migrations"), name: "default" } },
    generatedDrizzleConfigFile: join(rootDir, "drizzle.config.ts"),
    migrationContributionsByDatabase: { default: options.contributions ?? [] },
    rootDir,
    tableContributionsByDatabase: {},
  }) as unknown as ResolvedDBViteConfig)!
  const command = contributor.namespaces[0]!.features.find(candidate => candidate.name === feature)!
  const exitCode = await command.run(options.args ?? [], {
    env: { ...process.env, PATH: options.path ?? pathWithProjectBin },
    rootDir: options.viteRoot ?? rootDir,
    spawn: realSpawn,
    stderr,
    stdout: { write: vi.fn() },
  } as never)
  return { exitCode, stderr: stderr.write.mock.calls.map(([chunk]) => String(chunk)).join("") }
}

describe("DB CLI contributor", () => {
  it("prints the help of every command without the project config", async () => {
    const getConfig = vi.fn(() => {
      throw new Error("loaded the project")
    })
    const spawn = vi.fn()
    for (const feature of createDbCliContributor(undefined, getConfig)!.namespaces[0]!.features) {
      const stdout = { write: vi.fn() }
      await expect(feature.run(["--help"], { env: {}, rootDir: "/app", spawn, stderr: process.stderr, stdout } as never)).resolves.toBe(0)
      expect(stdout.write.mock.calls.join("")).toContain(`Usage: vitehub database ${feature.name}`)
    }
    expect(getConfig).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it.each([
    { viteRoot: ".", databaseFile: ".vitehub/data/database/sqlite.db", connection: "" },
    { viteRoot: "app", databaseFile: ".vitehub/data/database/sqlite.db", connection: "" },
    { viteRoot: "app", databaseFile: ".data/custom/sqlite.db", connection: "connection: { url }," },
    { viteRoot: "app", databaseFile: ".data/object/sqlite.db", connection: "connection," },
    { viteRoot: "app", databaseFile: ".data/runtime/sqlite.db", connection: "connection: { url: process.env.VITEHUB_TEST_LOCAL_SQLITE_URL }," },
  ])("generates and migrates $databaseFile from Vite root $viteRoot before a runtime connection", async ({ viteRoot, databaseFile, connection }) => {
    const rootDir = await mkdtemp(join(import.meta.dirname, ".drizzle-generate-"))
    tempDirs.push(rootDir)
    const definitionDir = join(rootDir, "server/databases")
    await mkdir(definitionDir, { recursive: true })
    await writeFile(join(definitionDir, "default.ts"), [
      "import { defineDatabase } from '@vite-hub/database'",
      "import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'",
      `const url = ${JSON.stringify(`file:${databaseFile}`)}`,
      "const connection = { url }",
      `export default defineDatabase({ ${connection} schema: {`,
      "  users: sqliteTable('users', { id: integer('id').primaryKey() }),",
      "} })",
    ].join("\n"))
    const config = resolveDBViteConfig(undefined, rootDir)!
    await writeGeneratedDatabaseArtifacts(config)
    const contextRoot = join(rootDir, viteRoot)
    await mkdir(contextRoot, { recursive: true })
    const contributor = createDbCliContributor(undefined, () => config)!
    const context = {
      env: { ...process.env, PATH: "/usr/bin", VITEHUB_TEST_LOCAL_SQLITE_URL: `file:${databaseFile}` },
      rootDir: contextRoot,
      spawn: async (command: string, args: string[], options?: { cwd?: string, env?: NodeJS.ProcessEnv }) => {
        try {
          await execFileAsync(command, args, { cwd: options?.cwd, env: options?.env })
        }
        catch (error) {
          throw new Error(String((error as { stderr?: string }).stderr || error).split("\n")[0])
        }
        return { exitCode: 0 }
      },
      stderr: process.stderr,
      stdout: { write: vi.fn() },
    }
    const generate = contributor.namespaces[0]!.features.find(feature => feature.name === "generate")!
    const migrate = contributor.namespaces[0]!.features.find(feature => feature.name === "migrate")!
    await generate.run([], context)
    expect(await migrationFolders(join(definitionDir, "default", "migrations"))).toHaveLength(1)
    const databasePath = join(rootDir, databaseFile)
    expect(existsSync(databasePath)).toBe(false)
    await expect(migrate.run(["--dry-run"], context)).resolves.toBe(0)
    const plan = context.stdout.write.mock.calls.map(([chunk]) => String(chunk)).join("")
    expect(plan).toContain("1 pending migration")
    expect(plan).toContain("CREATE TABLE `users`")
    expect(existsSync(dirname(databasePath))).toBe(false)
    await migrate.run([], context)
    await migrate.run([], context)
    if (viteRoot !== ".") expect(existsSync(join(contextRoot, databaseFile))).toBe(false)
    if (connection) expect(existsSync(join(rootDir, ".vitehub/data"))).toBe(false)
    const database = new DatabaseSync(databasePath)
    try {
      expect(database.prepare("SELECT COUNT(*) AS count FROM users").get()).toMatchObject({ count: 0 })
      expect(database.prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations").get()).toMatchObject({ count: 1 })
    }
    finally {
      database.close()
    }
  }, 30_000)


  it("fails generate when drizzle-kit cannot load the schema", async () => {
    const rootDir = await writeDrizzleProject([
      "import { notExported } from 'drizzle-orm/not-an-exported-path'",
      "export const notes = notExported",
      "",
    ])

    const result = await runRealDrizzleKit(rootDir)

    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain("drizzle-kit generate failed for drizzle.config.ts")
  }, 60_000)

  it("keeps generate successful when drizzle-kit loads the schema", async () => {
    const rootDir = await writeDrizzleProject([
      "import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'",
      "export const notes = sqliteTable('notes', { id: integer('id').primaryKey() })",
      "",
    ])

    const result = await runRealDrizzleKit(rootDir)

    expect(result).toEqual({ exitCode: 0, stderr: "" })
    expect((await migrationFolders(join(rootDir, "migrations"))).length > 0).toBe(true)
  }, 60_000)

  it("puts contributed Postgres extensions before the tables that use them, and other contributed SQL after", async () => {
    const columns = ["id: integer().primaryKey()", "email: customType({ dataType: () => 'citext' })()"]
    const schema = (extra: string[] = []) => [
      "import { customType, integer, pgTable } from 'drizzle-orm/pg-core'",
      `export const users = pgTable('users', { ${[...columns, ...extra].join(", ")} })`,
    ]
    const rootDir = await writeDrizzleProject(schema(), "postgresql")
    const migrationsDir = join(rootDir, "migrations")
    const source = join(rootDir, "package")
    await mkdir(source)
    await writeFile(join(source, "0001_index.sql"), "CREATE INDEX users_email ON users (email);")
    await writeFile(join(source, "0002_citext.sql"), "/* setup /* nested */ done */\nCREATE SCHEMA IF NOT EXISTS extensions AUTHORIZATION CURRENT_USER;\nCREATE EXTENSION IF NOT EXISTS citext;")
    await writeFile(join(source, "0003_rename.sql"), "ALTER SCHEMA extensions RENAME TO archive;")
    await writeFile(join(source, "0004_schema.sql"), "CREATE SCHEMA extensions;")
    const generate = () => runRealDrizzleKit(rootDir, "generate", {
      args: ["--name", "schema"],
      contributions: [{ database: "default", migrations: source, name: "rag", plugin: "rag/vite" }],
      dialect: "postgresql",
    })
    const folderNames = async () => (await readdir(migrationsDir)).sort().map(folder => folder.slice(15))

    expect((await generate()).exitCode).toBe(0)
    const first = ["rag_0002_citext", "schema", "rag_0001_index", "rag_0003_rename", "rag_0004_schema"]
    expect(await folderNames()).toEqual(first)
    expect((await generate()).exitCode).toBe(0)
    expect(await folderNames()).toEqual(first)

    await writeFile(join(rootDir, "schema.ts"), schema(["tags: customType({ dataType: () => 'addons.hstore' })()"]).join("\n"))
    await writeFile(join(source, "0005_addons.sql"), "CREATE SCHEMA addons;")
    await writeFile(join(source, "0006_hstore.sql"), "CREATE EXTENSION hstore SCHEMA addons;")
    await writeFile(join(source, "0007_mixed.sql"), "CREATE EXTENSION pg_trgm; CREATE INDEX users_trgm ON users USING gin ((email::text) gin_trgm_ops);")
    expect((await generate()).exitCode).toBe(0)
    expect(await folderNames()).toEqual([...first, "rag_0005_addons", "rag_0006_hstore", "schema", "rag_0007_mixed"])

    const client = new PGlite({ extensions: { citext, hstore, pg_trgm } })
    onTestFinished(() => client.close())
    for (const folder of (await readdir(migrationsDir)).sort()) await client.exec(await readFile(join(migrationsDir, folder, "migration.sql"), "utf8"))
    await client.exec("INSERT INTO users VALUES (1, 'Ada@Example.com', 'a=>1')")
    expect((await client.query("SELECT id FROM users WHERE email = 'ada@example.com'")).rows).toEqual([{ id: 1 }])
  }, 60_000)

  it("orders a later schema generate after future SQL-only contributions", async () => {
    const imports = "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'"
    const rootDir = await writeDrizzleProject([imports, "export const users = sqliteTable('users', { id: integer('id') })"])
    await expect(runRealDrizzleKit(rootDir)).resolves.toEqual({ exitCode: 0, stderr: "" })
    const migrationsDir = join(rootDir, "migrations")
    const contributed = "20990101000000_insert_users"
    await mkdir(join(migrationsDir, contributed))
    await writeFile(join(migrationsDir, contributed, "migration.sql"), "INSERT INTO users VALUES (1);")
    await writeFile(join(rootDir, "schema.ts"), [imports, "export const users = sqliteTable('users', { id: integer('id'), name: text('name') })"].join("\n"))

    await expect(runRealDrizzleKit(rootDir)).resolves.toEqual({ exitCode: 0, stderr: "" })
    const folders = await migrationFolders(migrationsDir)
    expect(folders).toHaveLength(3)
    expect(folders[1]).toBe(contributed)
    expect(folders[2]).toMatch(/^20990101000001_/)
    const database = new DatabaseSync(":memory:")
    try {
      for (const folder of folders) database.exec(await readFile(join(migrationsDir, folder, "migration.sql"), "utf8"))
      expect(database.prepare("SELECT id, name FROM users").get()).toMatchObject({ id: 1, name: null })
    }
    finally {
      database.close()
    }
  }, 60_000)

  it.each([
    { args: ["--custom", "--name", "move", "--schema-snapshot"], migrations: 2 },
    { args: ["--custom", "--name", "move"], migrations: 3 },
  ])("leaves $migrations migrations after generate $args and a plain generate", async ({ args, migrations }) => {
    const notes = "export const notes = sqliteTable('notes', { id: integer('id').primaryKey() })"
    const rootDir = await writeDrizzleProject(["import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'", notes, ""])
    await expect(runRealDrizzleKit(rootDir)).resolves.toEqual({ exitCode: 0, stderr: "" })
    await writeFile(join(rootDir, "schema.ts"), [
      "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      notes,
      "export const threads = sqliteTable('threads', { id: text('id').primaryKey() })",
      "",
    ].join("\n"))

    await nextSecond()
    await expect(runRealDrizzleKit(rootDir, "generate", { args })).resolves.toEqual({ exitCode: 0, stderr: "" })
    await nextSecond()
    await expect(runRealDrizzleKit(rootDir)).resolves.toEqual({ exitCode: 0, stderr: "" })

    const folders = await migrationFolders(join(rootDir, "migrations"))
    expect(folders).toHaveLength(migrations)
    const snapshots = await Promise.all(folders.map(async folder => JSON.parse(await readFile(join(rootDir, "migrations", folder, "snapshot.json"), "utf8")) as { ddl: Array<{ entityType: string, name: string }>, id: string, prevIds: string[] }))
    const first = snapshots.find(snapshot => snapshot.prevIds.every(id => /^0+(?:-0+)*$/.test(id)))
    const second = snapshots.find(snapshot => snapshot.prevIds.includes(first!.id))
    expect(second).toBeDefined()
    expect(second!.ddl.filter(entity => entity.entityType === "tables").map(entity => entity.name).toSorted()).toEqual(args.includes("--schema-snapshot") ? ["notes", "threads"] : ["notes"])
    expect(existsSync(join(rootDir, ".vitehub/database")) && (await readdir(join(rootDir, ".vitehub/database"))).some(name => name.startsWith("schema-snapshot-"))).toBe(false)
  }, 120_000)

  it("keeps vitehub_ tables that the current Definitions do not declare out of the next migration", async () => {
    const imports = "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'"
    const notes = "export const notes = sqliteTable('notes', { id: integer('id').primaryKey() })"
    const threads = "export const threads = sqliteTable('vitehub_comment_threads', { id: text('id').primaryKey(), scope: text('scope').notNull() })"
    const deliveries = (columns: string) => `export const deliveries = sqliteTable('vitehub_webhook_deliveries', { id: text('id').primaryKey()${columns} })`
    const rootDir = await writeDrizzleProject([imports, notes, threads, deliveries(""), ""])
    await expect(runRealDrizzleKit(rootDir)).resolves.toEqual({ exitCode: 0, stderr: "" })
    await writeFile(join(rootDir, "schema.ts"), [
      imports,
      notes,
      deliveries(", status: text('status')"),
      "export const bookmarks = sqliteTable('bookmarks', { id: text('id').primaryKey(), url: text('url').notNull() })",
      "",
    ].join("\n"))

    await nextSecond()
    await expect(runRealDrizzleKit(rootDir)).resolves.toEqual({ exitCode: 0, stderr: "" })

    const migrationsDir = join(rootDir, "migrations")
    const folders = await migrationFolders(migrationsDir)
    expect(folders).toHaveLength(2)
    const sql = await readFile(join(migrationsDir, folders[1]!, "migration.sql"), "utf8")
    expect(sql).toContain("CREATE TABLE `bookmarks`")
    expect(sql).toContain("ALTER TABLE `vitehub_webhook_deliveries` ADD `status`")
    expect(sql).not.toContain("vitehub_comment_threads")
    const snapshot = JSON.parse(await readFile(join(migrationsDir, folders[1]!, "snapshot.json"), "utf8")) as { ddl: Array<{ entityType: string, name: string, table?: string }> }
    expect(snapshot.ddl.filter(entity => entity.entityType === "tables").map(entity => entity.name).toSorted()).toEqual(["bookmarks", "notes", "vitehub_comment_threads", "vitehub_webhook_deliveries"])
    expect(snapshot.ddl.filter(entity => entity.table === "vitehub_comment_threads").map(entity => entity.name).toSorted()).toContain("scope")

    await nextSecond()
    await expect(runRealDrizzleKit(rootDir)).resolves.toEqual({ exitCode: 0, stderr: "" })
    expect(await migrationFolders(migrationsDir)).toHaveLength(2)
    expect(existsSync(join(rootDir, ".vitehub/database")) && (await readdir(join(rootDir, ".vitehub/database"))).length).toBeFalsy()
  }, 120_000)

  it("keeps ViteHub tables added by an earlier SQLite sibling", async () => {
    const imports = "import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'"
    const table = (name: string) => `export const ${name} = sqliteTable('${name}', { id: integer().primaryKey() })`
    const rootDir = await writeDrizzleProject([imports, table("notes")])
    const migrationsDir = join(rootDir, "migrations")
    const generate = (name: string) => runRealDrizzleKit(rootDir, "generate", { args: ["--name", name] })
    await expect(generate("base")).resolves.toEqual({ exitCode: 0, stderr: "" })
    await writeFile(join(rootDir, "schema.ts"), [imports, table("notes"), table("vitehub_comment_threads")].join("\n"))
    await nextSecond()
    await expect(generate("threads")).resolves.toEqual({ exitCode: 0, stderr: "" })
    const sibling = (await migrationFolders(migrationsDir))[1]!
    await rename(join(migrationsDir, sibling), join(rootDir, sibling))
    await writeFile(join(rootDir, "schema.ts"), [imports, table("notes"), table("groups")].join("\n"))
    await nextSecond()
    await expect(generate("groups")).resolves.toEqual({ exitCode: 0, stderr: "" })
    await rename(join(rootDir, sibling), join(migrationsDir, sibling))
    await nextSecond()
    await expect(generate("unchanged")).resolves.toEqual({ exitCode: 0, stderr: "" })
    expect(await migrationFolders(migrationsDir)).toHaveLength(3)
    await writeFile(join(rootDir, "schema.ts"), [imports, table("notes"), table("groups"), table("bookmarks")].join("\n"))
    await expect(generate("merge")).resolves.toEqual({ exitCode: 0, stderr: "" })
    const merge = join(migrationsDir, (await migrationFolders(migrationsDir))[3]!)
    expect(await readFile(join(merge, "migration.sql"), "utf8")).toMatch(/^CREATE TABLE `bookmarks`[^]*;\s*$/)
    const snapshot = JSON.parse(await readFile(join(merge, "snapshot.json"), "utf8")) as { prevIds: string[], ddl: unknown[] }
    expect(snapshot.prevIds).toHaveLength(2)
    expect(snapshot.ddl).toContainEqual({ entityType: "tables", name: "vitehub_comment_threads" })
    await expect(generate("unchanged")).resolves.toEqual({ exitCode: 0, stderr: "" })
    expect(await migrationFolders(migrationsDir)).toHaveLength(4)
  }, 60_000)

  it("keeps ViteHub tables and their enums across PostgreSQL delta snapshots", async () => {
    const imports = "import { integer, pgEnum, pgTable } from 'drizzle-orm/pg-core'"
    const table = (name: string) => `export const ${name} = pgTable('${name}', { id: integer().primaryKey() })`
    const enumDefinition = "export const status = pgEnum('delivery_status', ['pending', 'sent'])"
    const deliveries = "export const deliveries = pgTable('vitehub_webhook_deliveries', { status: status().notNull() })"
    const rootDir = await writeDrizzleProject([imports, table("notes"), enumDefinition, deliveries], "postgresql")
    const migrationsDir = join(rootDir, "migrations")
    const generate = (name: string) => runRealDrizzleKit(rootDir, "generate", { dialect: "postgresql", args: ["--name", name] })
    await expect(generate("base")).resolves.toEqual({ exitCode: 0, stderr: "" })
    for (const [index, names] of [["notes", "bookmarks"], ["notes", "bookmarks", "groups"]].entries()) {
      await writeFile(join(rootDir, "schema.ts"), [imports, ...names.map(table)].join("\n"))
      await expect(generate(names.at(-1)!)).resolves.toEqual({ exitCode: 0, stderr: "" })
      const folder = join(migrationsDir, (await migrationFolders(migrationsDir))[index + 1]!)
      const sql = await readFile(join(folder, "migration.sql"), "utf8")
      expect(sql).toContain(`CREATE TABLE "${names.at(-1)}"`)
      expect(sql).not.toMatch(/DROP|delivery_status|vitehub_webhook_deliveries/)
      expect(JSON.parse(await readFile(join(folder, "snapshot.json"), "utf8"))).toMatchObject({ type: "diff" })
    }
    await writeFile(join(rootDir, "schema.ts"), [imports, ...["notes", "bookmarks", "groups"].map(table), enumDefinition, deliveries].join("\n"))
    await expect(generate("unchanged")).resolves.toEqual({ exitCode: 0, stderr: "" })
    expect(await migrationFolders(migrationsDir)).toHaveLength(3)
  }, 60_000)

  it.each(["sqlite", "postgresql"] as const)("records an intentional ViteHub table drop in a %s custom snapshot", async (dialect) => {
    const tableFactory = dialect === "sqlite" ? "sqliteTable" : "pgTable"
    const imports = `import { integer, ${tableFactory} } from 'drizzle-orm/${dialect === "sqlite" ? "sqlite" : "pg"}-core'`
    const table = `export const threads = ${tableFactory}('vitehub_comment_threads', { id: integer().primaryKey() })`
    const rootDir = await writeDrizzleProject([imports, table], dialect)
    const migrationsDir = join(rootDir, "migrations")
    const generate = (...args: string[]) => runRealDrizzleKit(rootDir, "generate", { args, dialect })
    await expect(generate()).resolves.toEqual({ exitCode: 0, stderr: "" })
    await writeFile(join(rootDir, "schema.ts"), "export {}\n")
    await nextSecond()
    await expect(generate("--custom", "--schema-snapshot", "--name", "drop_threads")).resolves.toEqual({ exitCode: 0, stderr: "" })
    const custom = join(migrationsDir, (await migrationFolders(migrationsDir))[1]!)
    await writeFile(join(custom, "migration.sql"), "DROP TABLE vitehub_comment_threads;\n")
    await writeFile(join(rootDir, "schema.ts"), [imports, table].join("\n"))
    await nextSecond()
    await expect(generate()).resolves.toEqual({ exitCode: 0, stderr: "" })
    const recreate = join(migrationsDir, (await migrationFolders(migrationsDir))[2]!)
    expect(await readFile(join(recreate, "migration.sql"), "utf8")).toMatch(/CREATE TABLE ["`]vitehub_comment_threads["`]/)
  }, 60_000)

  it("rejects --schema-snapshot without --custom", async () => {
    const rootDir = await writeDrizzleProject(["export {}", ""])

    const result = await runRealDrizzleKit(rootDir, "generate", { args: ["--schema-snapshot"] })

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("--schema-snapshot works only with --custom")
  })

  it.each([
    ["with", pathWithProjectBin],
    ["without", pathWithoutProjectBin],
  ])("generates in the Database root when the Vite root is app/, %s node_modules/.bin on PATH", async (_, path) => {
    const rootDir = await writeDrizzleProject([
      "import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'",
      "export const notes = sqliteTable('notes', { id: integer('id').primaryKey() })",
    ])
    const config = await readFile(join(rootDir, "drizzle.config.ts"), "utf8")
    await writeFile(join(rootDir, "drizzle.config.ts"), config.replace("'./schema.ts'", JSON.stringify(join(rootDir, "schema.ts"))))
    const viteRoot = join(rootDir, "app")
    await mkdir(viteRoot)

    await expect(runRealDrizzleKit(rootDir, "generate", { path, viteRoot })).resolves.toEqual({ exitCode: 0, stderr: "" })

    expect((await migrationFolders(join(rootDir, "migrations"))).length > 0).toBe(true)
    expect(existsSync(join(viteRoot, "migrations"))).toBe(false)
  })

  it.each(["nested", "pnpm"])("resolves Kit from the %s facade layout without a direct Kit dependency", async (layout) => {
    const rootDir = await mkdtemp(resolve(import.meta.dirname, "../../../../.database-facade-"))
    tempDirs.push(rootDir)
    const facade = join(rootDir, layout === "pnpm" ? "node_modules/.pnpm/vite-hub/node_modules/vite-hub" : "node_modules/vite-hub")
    const kit = layout === "pnpm" ? join(dirname(facade), "drizzle-kit") : join(facade, "node_modules/drizzle-kit")
    await mkdir(facade, { recursive: true })
    await mkdir(kit, { recursive: true })
    if (layout === "pnpm") await symlink(facade, join(rootDir, "node_modules/vite-hub"), "dir")
    await writeFile(join(rootDir, "package.json"), '{"type":"module"}')
    await writeFile(join(facade, "package.json"), '{"name":"vite-hub","main":"index.js"}')
    await writeFile(join(facade, "index.js"), "")
    await writeFile(join(kit, "package.json"), '{"name":"drizzle-kit","main":"bin.cjs","bin":{"drizzle-kit":"bin.cjs"}}')
    await writeFile(join(kit, "bin.cjs"), "")
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const contributor = createDbCliContributor()!
    const generate = contributor.namespaces[0]!.features.find(feature => feature.name === "generate")!

    await expect(generate.run([], { rootDir, spawn, stderr: process.stderr, stdout: process.stdout })).resolves.toBe(0)
    expect(spawn).toHaveBeenCalledWith(process.execPath, [join(kit, "bin.cjs"), "generate", "--config", ".vitehub/database/drizzle.config.ts"], expect.objectContaining({ cwd: rootDir }))
  })

  it.skipIf(nodeMajor < 24)("resolves facade-owned Kit through active resolver hooks without node_modules", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-db-resolver-"))
    tempDirs.push(rootDir)
    const facade = join(rootDir, "store/facade")
    const kit = join(rootDir, "store/kit")
    await mkdir(facade, { recursive: true })
    await mkdir(kit, { recursive: true })
    await writeFile(join(facade, "package.json"), '{"name":"vite-hub"}')
    await writeFile(join(kit, "package.json"), '{"name":"drizzle-kit","bin":"bin.cjs"}')
    await writeFile(join(kit, "bin.cjs"), "")
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "vite-hub/package.json" && context.parentURL === pathToFileURL(join(rootDir, "package.json")).href) {
          return { shortCircuit: true, url: pathToFileURL(join(facade, "package.json")).href }
        }
        if (specifier === "drizzle-kit/package.json" && context.parentURL === pathToFileURL(join(facade, "package.json")).href) {
          return { shortCircuit: true, url: pathToFileURL(join(kit, "package.json")).href }
        }
        return nextResolve(specifier, context)
      },
    })
    try {
      const spawn = vi.fn(async () => ({ exitCode: 0 }))
      const generate = createDbCliContributor()!.namespaces[0]!.features.find(feature => feature.name === "generate")!
      await expect(generate.run([], { rootDir, spawn, stderr: process.stderr, stdout: process.stdout })).resolves.toBe(0)
      expect(spawn).toHaveBeenCalledWith(process.execPath, [join(kit, "bin.cjs"), "generate", "--config", ".vitehub/database/drizzle.config.ts"], expect.objectContaining({ cwd: rootDir }))
    }
    finally {
      hooks.deregister()
    }
  })

  it("fails with an install hint when the project does not have drizzle-kit", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-db-cli-"))
    tempDirs.push(rootDir)
    await expect(execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import { createDbCliContributor } from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, "../src/cli.ts")).href)};
      const rootDir = ${JSON.stringify(rootDir)};
      const contributor = createDbCliContributor(undefined, () => ({
        databaseNames: ["default"],
        generatedDrizzleConfigFile: rootDir + "/.vitehub/database/drizzle.config.ts",
        rootDir,
      }));
      const generate = contributor.namespaces[0].features.find(feature => feature.name === "generate");
      process.exitCode = await generate.run([], {
        rootDir,
        spawn() { throw new Error("Drizzle Kit must not run in an empty project"); },
        stderr: process.stderr,
        stdout: process.stdout,
      });
    `], { env: { ...process.env, NODE_PATH: "" } })).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(`Cannot find drizzle-kit in the dependencies of ${rootDir}. Install it, for example with \`pnpm add -D "drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"\`.`),
    })
  })

  it("creates the local libSQL data directory before the first migrate", async () => {
    const rootDir = await writeDrizzleProject([
      "import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'",
      "export const notes = sqliteTable('notes', { id: integer('id').primaryKey() })",
      "",
    ])
    await expect(runRealDrizzleKit(rootDir)).resolves.toMatchObject({ exitCode: 0 })

    await expect(runRealDrizzleKit(rootDir, "migrate")).resolves.toEqual({ exitCode: 0, stderr: "" })
    await expect(readdir(join(rootDir, ".vitehub/data/database"))).resolves.toContain("sqlite.db")
  }, 60_000)

  it("generates a D1 HTTP migration with the supported Drizzle ORM", async () => {
    const rootDir = await mkdtemp(join(import.meta.dirname, ".drizzle-generate-"))
    const schemaFile = join(rootDir, "schema.ts")
    const configFile = join(rootDir, "drizzle.config.ts")
    const outputDir = join(rootDir, "migrations")
    tempDirs.push(rootDir)

    await writeFile(schemaFile, [
      "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      "export const notes = sqliteTable('notes', {",
      "  id: integer('id').primaryKey({ autoIncrement: true }),",
      "  title: text('title').notNull(),",
      "})",
      "",
    ].join("\n"))
    await writeFile(configFile, [
      "export default {",
      "  dialect: 'sqlite',",
      "  driver: 'd1-http',",
      "  dbCredentials: {",
      "    accountId: 'account-id',",
      "    databaseId: 'database-id',",
      "    token: 'api-token',",
      "  },",
      `  out: ${JSON.stringify(outputDir)},`,
      `  schema: ${JSON.stringify(schemaFile)},`,
      "}",
      "",
    ].join("\n"))

    await execFileAsync(process.execPath, [
      join(import.meta.dirname, "../node_modules/drizzle-kit/bin.js"),
      "generate",
      "--config",
      configFile,
    ], { cwd: rootDir })

    const [migration] = await migrationFolders(outputDir)
    expect(migration).toBeDefined()
    await expect(readFile(join(outputDir, migration!, "migration.sql"), "utf8")).resolves.toContain("CREATE TABLE `notes`")
  })

  it("runs Drizzle Kit once per named database config", async () => {
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const config = {
      databaseNames: ["analytics", "primary"],
      generatedDrizzleConfigFile: join(projectRoot, ".vitehub/database/drizzle.config.ts"),
      generatedDrizzleConfigFilesByDatabase: {
        analytics: join(projectRoot, ".vitehub/database/drizzle/analytics.config.ts"),
        primary: join(projectRoot, ".vitehub/database/drizzle/primary.config.ts"),
      },
      rootDir: projectRoot,
    } as unknown as ResolvedDBViteConfig
    const contributor = createDbCliContributor(undefined, () => config)!
    const generate = contributor.namespaces[0]!.features.find(feature => feature.name === "generate")!

    await expect(generate.run(["--name", "init"], cliContext(spawn))).resolves.toBe(0)

    expect(spawn).toHaveBeenNthCalledWith(1, process.execPath, [
      drizzleKitBin,
      "generate",
      "--config",
      ".vitehub/database/drizzle/analytics.config.ts",
      "--name",
      "init",
    ], expect.objectContaining({ cwd: projectRoot }))
    expect(spawn).toHaveBeenNthCalledWith(2, process.execPath, [
      drizzleKitBin,
      "generate",
      "--config",
      ".vitehub/database/drizzle/primary.config.ts",
      "--name",
      "init",
    ], expect.objectContaining({ cwd: projectRoot }))
  })

  it("keeps the aggregate Drizzle config for a single database", async () => {
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const config = {
      databaseNames: ["default"],
      generatedDrizzleConfigFile: join(projectRoot, ".vitehub/database/drizzle.config.ts"),
      generatedDrizzleConfigFilesByDatabase: {
        default: join(projectRoot, ".vitehub/database/drizzle/default.config.ts"),
      },
      rootDir: projectRoot,
    } as unknown as ResolvedDBViteConfig
    const contributor = createDbCliContributor(undefined, () => config)!
    const migrate = contributor.namespaces[0]!.features.find(feature => feature.name === "migrate")!

    await expect(migrate.run(["--allow-data-loss"], cliContext(spawn))).resolves.toBe(0)

    expect(spawn).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledWith(process.execPath, [
      drizzleKitBin,
      "migrate",
      "--config",
      ".vitehub/database/drizzle.config.ts",
    ], expect.objectContaining({ cwd: projectRoot }))
  })

  it("runs Drizzle Kit from the Database root with paths relative to it", async () => {
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const config = {
      databaseNames: ["default"],
      generatedDrizzleConfigFile: join(projectRoot, ".vitehub/database/drizzle.config.ts"),
      rootDir: projectRoot,
    } as unknown as ResolvedDBViteConfig
    const contributor = createDbCliContributor(undefined, () => config)!
    const generate = contributor.namespaces[0]!.features.find(feature => feature.name === "generate")!

    await expect(generate.run([], { ...(cliContext(spawn) as object), rootDir: join(projectRoot, "app") } as never)).resolves.toBe(0)

    expect(spawn).toHaveBeenCalledWith(process.execPath, [
      drizzleKitBin,
      "generate",
      "--config",
      ".vitehub/database/drizzle.config.ts",
    ], expect.objectContaining({ cwd: projectRoot }))
  })

  it("prefers the Drizzle Kit dependency from the Database root", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-db-root-"))
    tempDirs.push(rootDir)
    const viteRoot = join(rootDir, "app")
    const databaseBin = join(rootDir, "node_modules/drizzle-kit/bin.cjs")
    const viteBin = join(viteRoot, "node_modules/drizzle-kit/bin.cjs")
    await mkdir(dirname(databaseBin), { recursive: true })
    await mkdir(dirname(viteBin), { recursive: true })
    await writeFile(join(rootDir, "node_modules/drizzle-kit/package.json"), JSON.stringify({ bin: "bin.cjs" }))
    await writeFile(join(viteRoot, "node_modules/drizzle-kit/package.json"), JSON.stringify({ bin: "bin.cjs" }))
    await writeFile(databaseBin, "")
    await writeFile(viteBin, "")

    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const contributor = createDbCliContributor(undefined, () => ({
      databaseNames: ["default"],
      generatedDrizzleConfigFile: join(rootDir, ".vitehub/database/drizzle.config.ts"),
      rootDir,
    }) as unknown as ResolvedDBViteConfig)!
    const generate = contributor.namespaces[0]!.features.find(feature => feature.name === "generate")!

    await expect(generate.run([], { ...(cliContext(spawn) as object), rootDir: viteRoot } as never)).resolves.toBe(0)

    expect(spawn).toHaveBeenCalledWith(process.execPath, [
      databaseBin,
      "generate",
      "--config",
      ".vitehub/database/drizzle.config.ts",
    ], expect.objectContaining({ cwd: rootDir }))
  })

  it("passes the CLI env to Drizzle Kit", async () => {
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const contributor = createDbCliContributor()!
    const migrate = contributor.namespaces[0]!.features.find(feature => feature.name === "migrate")!

    await expect(migrate.run(["--allow-data-loss"], cliContext(spawn, { DATABASE_URL: "file:dev.db", PATH: "/usr/bin" }))).resolves.toBe(0)

    expect(spawn).toHaveBeenCalledWith(process.execPath, [
      drizzleKitBin,
      "migrate",
      "--config",
      ".vitehub/database/drizzle.config.ts",
    ], expect.objectContaining({
      cwd: projectRoot,
      env: { DATABASE_URL: "file:dev.db", PATH: "/usr/bin" },
    }))
  })
})
