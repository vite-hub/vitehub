import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"

import { createServer as createViteServer } from "vite"
import { afterEach, describe, expect, it } from "vitest"

import { resolveDBViteConfig } from "../src/config.ts"
import { collectDatabaseContributions, resolveDatabaseContributionTargets, resolveDefaultDatabase } from "../src/contributions.ts"
import { inspectDatabaseDefinitions } from "../src/inspect.ts"
import { assertContributedTablesGenerated } from "../src/internal/contributed-tables-check.ts"
import { writeGeneratedDatabaseArtifacts } from "../src/internal/generated.ts"
import { DB_VIRTUAL_SCHEMA_ID, hubDatabase } from "../src/vite.ts"

import type { CollectedDatabaseContribution, DatabaseContribution } from "../src/contributions.ts"

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

const historyPackage = [
  "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'",
  "export const historyRefs = sqliteTable('history_refs', { workspace: text('workspace').primaryKey(), head: text('head') })",
  "export const historyRevisions = sqliteTable('history_revisions', { id: integer('id').primaryKey() })",
  "export const historySchema = { historyRefs, historyRevisions }",
  "export const legacySchema = { legacyRefs: sqliteTable('history_refs', { id: text('id') }) }",
  "",
].join("\n")

async function writeProjectFile(rootDir: string, path: string, contents: string) {
  const file = join(rootDir, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, contents)
  return file
}

async function createProject(definitions: Record<string, string[]> = { "server/databases/default.ts": ["export default defineDatabase({ schema: { notes } })"] }) {
  const rootDir = await mkdtemp(join(import.meta.dirname, ".contributed-tables-"))
  tempDirs.push(rootDir)
  await writeProjectFile(rootDir, "node_modules/history-tables/package.json", JSON.stringify({ exports: { "./schema": "./schema.mjs" }, name: "history-tables", type: "module" }))
  await writeProjectFile(rootDir, "node_modules/history-tables/schema.mjs", historyPackage)
  for (const [path, body] of Object.entries(definitions)) {
    const name = /server\/databases\/([^/]+)\/index\.ts$/.exec(path)?.[1]
    await writeProjectFile(rootDir, path, [
      "import { defineDatabase } from '@vite-hub/database'",
      "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      "const notes = sqliteTable('notes', { title: text('title') })",
      ...(name ? body.map(line => line.replace("defineDatabase({", `defineDatabase({ name: ${JSON.stringify(name)},`)) : body),
      "",
    ].join("\n"))
  }
  return rootDir
}

function contributions(...entries: Array<DatabaseContribution & { plugin?: string }>): CollectedDatabaseContribution[] {
  return entries.map(({ definition, plugin = "history-owner/vite", ...entry }) => ({ ...entry, definition: { export: definition.export ?? "default", module: definition.module }, plugin }))
}

const historyContribution: DatabaseContribution = { definition: { export: "historySchema", module: "history-tables/schema" }, name: "history" }

async function generate(rootDir: string, contributed = contributions(historyContribution)) {
  const config = resolveDBViteConfig(undefined, rootDir, { contributions: { tables: contributed } })!
  await writeGeneratedDatabaseArtifacts(config)
  return config
}

describe("resolveDefaultDatabase", () => {
  it("picks `default`, else the only Database", () => {
    expect(resolveDefaultDatabase(["analytics", "default"])).toEqual({ name: "default", reason: "default", status: "resolved" })
    expect(resolveDefaultDatabase(["analytics"])).toEqual({ name: "analytics", reason: "only", status: "resolved" })
    expect(resolveDefaultDatabase(["primary", "analytics"])).toEqual({ names: ["analytics", "primary"], status: "ambiguous" })
    expect(resolveDefaultDatabase([])).toEqual({ status: "none" })
  })
})

describe("collectDatabaseContributions", () => {
  const context = { projectRoot: "/app", root: "/app", rootDir: "/app" }

  it("reads arrays and factories from Vite plugins and keeps one copy when one plugin is registered twice", async () => {
    const factory = {
      name: "factory/vite",
      vitehub: { databases: async (input: typeof context) => [{ database: "default", definition: { module: `${input.root}/tables.ts` }, dialect: "sqlite" as const, name: "audit", reason: "Audit log." }] },
    }
    const array = { name: "array/vite", vitehub: { databases: [historyContribution] } }

    await expect(collectDatabaseContributions([[array, factory], array, { name: "other" }, null], context)).resolves.toEqual({
      definitions: [],
      tables: [
        { database: "default", definition: { export: "default", module: "/app/tables.ts" }, dialect: "sqlite", name: "audit", plugin: "factory/vite", reason: "Audit log." },
        { definition: { export: "historySchema", module: "history-tables/schema" }, name: "history", plugin: "array/vite" },
      ],
      uses: [],
    })
  })

  it("deduplicates one plugin object but rejects conflicting uses from its factory", async () => {
    const use = { name: "same", database: "one", dialect: "sqlite" as const }
    const plugin = { name: "feature/vite", vitehub: { databases: () => [use] } }
    await expect(collectDatabaseContributions([plugin, plugin], context)).resolves.toMatchObject({ uses: [{ ...use, plugin: "feature/vite" }] })
    plugin.vitehub.databases = () => [use, { ...use, database: "two" }]
    await expect(collectDatabaseContributions([plugin], context)).rejects.toMatchObject({ code: "DATABASE_INVALID_CONTRIBUTION" })
  })

  it.each([false, true])("rejects a table and a use sharing a name (same plugin: %s)", async (samePlugin) => {
    const use = { name: historyContribution.name }
    const plugins = samePlugin
      ? [{ name: "feature/vite", vitehub: { databases: [historyContribution, use] } }]
      : [{ name: "tables/vite", vitehub: { databases: [historyContribution] } }, { name: "use/vite", vitehub: { databases: [use] } }]
    await expect(collectDatabaseContributions(plugins, context)).rejects.toMatchObject({ code: "DATABASE_INVALID_CONTRIBUTION", message: expect.stringContaining(historyContribution.name) })
  })

  it("separates Database Definition contributions from table contributions", async () => {
    const definition = { definition: "/app/.vitehub/content/database.ts", name: "default", reason: "Needed by the preset." }
    const plugin = { name: "content/vite", vitehub: { databases: [definition, historyContribution] } }

    await expect(collectDatabaseContributions([plugin, plugin], context)).resolves.toEqual({
      definitions: [{ ...definition, plugin: "content/vite" }],
      tables: [{ definition: { export: "historySchema", module: "history-tables/schema" }, name: "history", plugin: "content/vite" }],
      uses: [],
    })
    await expect(collectDatabaseContributions([plugin, { name: "other/vite", vitehub: { databases: [{ ...definition, definition: "/app/other.ts" }] } }], context))
      .rejects.toMatchObject({ code: "DATABASE_DUPLICATE_DEFINITION", message: expect.stringContaining("/app/other.ts (contributed by plugin \"other/vite\")") })
  })

  it("passes nested promised plugins to factories in order and deduplicates by identity", async () => {
    const sibling = { name: "sibling/vite" }
    const seen: Array<readonly unknown[] | undefined> = []
    const factory = { name: "factory/vite", vitehub: { databases: (input: { plugins?: readonly unknown[] }) => { seen.push(input.plugins); return [] } } }
    const otherFactory = { ...factory }
    const promised = Promise.resolve([factory, [sibling]])

    await collectDatabaseContributions([promised, [false, null, undefined, promised, factory, Promise.resolve(otherFactory)]], context)
    expect(seen).toHaveLength(2)
    expect(seen[0]).toEqual([factory, sibling, otherFactory])
    expect(seen[0]?.[0]).toBe(factory)
    expect(seen[0]?.[2]).toBe(otherFactory)
    expect(seen[1]).toBe(seen[0])
  })

  it("propagates a rejected plugin option before running contribution factories", async () => {
    const error = new Error("Plugin failed to load")
    const seen: string[] = []
    const factory = { vitehub: { databases: () => { seen.push("factory"); return [] } } }

    await expect(collectDatabaseContributions([factory, [Promise.reject(error)]], context)).rejects.toBe(error)
    expect(seen).toEqual([])
  })

  it("fails when two plugins contribute tables with one name and names both plugins", async () => {
    await expect(collectDatabaseContributions([
      { name: "first/vite", vitehub: { databases: [historyContribution] } },
      { name: "second/vite", vitehub: { databases: [{ ...historyContribution, database: "default" }] } },
    ], context)).rejects.toMatchObject({
      code: "DATABASE_INVALID_CONTRIBUTION",
      message: expect.stringMatching(/Database tables "history" is contributed more than once:[\s\S]*plugin "first\/vite"[\s\S]*plugin "second\/vite"/),
    })
  })

  it.each([
    [{ databases: {} }, "must be an array"],
    [{ databases: [{ definition: { module: "./tables.ts" }, name: "history" }] }, "is relative"],
    [{ databases: [{ definition: { module: "" }, name: "history" }] }, "`definition.module` of Database tables \"history\" must be a non-empty string"],
    [{ databases: [{ definition: { export: "", module: "pkg" }, name: "history" }] }, "`definition.export`"],
    [{ databases: [{ database: " default ", definition: { module: "pkg" }, name: "history" }] }, "`database`"],
    [{ databases: [{ definition: { module: "pkg" }, dialect: "mysql", name: "history" }] }, "`dialect` of \"history\" must be one of \"sqlite\", \"postgresql\""],
    [{ databases: [{ module: "pkg", name: "history" }] }, "needs `definition: { module, export? }`"],
    [{ databases: [{ name: "history", tables: { historyRefs: "history_refs" } }] }, "needs `definition: { module, export? }`"],
    [{ databases: [{ definition: "/app/db.ts", name: " default" }] }, "`name`"],
    [{ databases: [{ definition: "./db.ts", name: "default" }] }, "absolute path"],
    [{ databases: [{ database: "default", definition: "/app/db.ts", name: "default" }] }, "Contribute them as two entries"],
    [{ databases: [{ name: " " }] }, "invalid Database use: `name` must be a non-empty string"],
    [{ databases: [{ dialect: "mysql", name: "connections" }] }, "`dialect` of \"connections\" must be one of"],
    [{ databases: [{ definition: { module: "pkg" }, name: "history", tables: {} }] }, "`tables` of \"history\" must map each schema key"],
    [{ databases: [{ definition: { module: "pkg" }, name: "history", tables: { historyRefs: 1 } }] }, "`tables` of \"history\""],
  ])("rejects invalid contributions %#", async (vitehub, message) => {
    await expect(collectDatabaseContributions([{ name: "broken/vite", vitehub }], context)).rejects.toMatchObject({
      code: "DATABASE_INVALID_CONTRIBUTION",
      message: expect.stringContaining(message),
    })
  })
})

describe("contribution targets", () => {
  it("targets the default or only Database when `database` is omitted", () => {
    expect(resolveDatabaseContributionTargets(["analytics", "default"], contributions(historyContribution)).default).toHaveLength(1)
    expect(resolveDatabaseContributionTargets(["analytics"], contributions(historyContribution)).analytics?.[0]?.database).toBe("analytics")
    expect(resolveDatabaseContributionTargets(["analytics", "primary"], contributions({ ...historyContribution, database: "primary" })).primary).toHaveLength(1)
  })

  it("fails when the target Database uses another dialect", () => {
    expect(() => resolveDatabaseContributionTargets(["default"], contributions({ ...historyContribution, dialect: "postgresql" }), { default: "sqlite" })).toThrow(expect.objectContaining({
      code: "DATABASE_INVALID_CONTRIBUTION_TARGET",
      message: expect.stringContaining("use the \"postgresql\" dialect, but the Database \"default\" uses \"sqlite\""),
    }))
    expect(resolveDatabaseContributionTargets(["default"], contributions({ ...historyContribution, dialect: "sqlite" }), { default: "sqlite" }).default).toHaveLength(1)
    expect(resolveDatabaseContributionTargets(["default"], contributions({ ...historyContribution, dialect: "postgresql" }), { default: "postgresql" }).default).toHaveLength(1)
  })

  it.each([
    [["analytics", "primary"], undefined, "none is named \"default\": \"analytics\", \"primary\""],
    [["default"], "primary", "target the Database \"primary\", which has no Database Definition. Database Definitions: \"default\""],
    [[], undefined, "the app has no Database Definition"],
  ])("fails for %j with database %j", (names, database, message) => {
    expect(() => resolveDatabaseContributionTargets(names, contributions({ ...historyContribution, database }))).toThrow(expect.objectContaining({
      code: "DATABASE_INVALID_CONTRIBUTION_TARGET",
      message: expect.stringContaining(message),
    }))
  })

  it("adds the implicit default Database for contributions without a Database Definition, and fails for a named target", async () => {
    const rootDir = await createProject({})

    expect(resolveDBViteConfig(undefined, rootDir, { contributions: { tables: contributions(historyContribution) } })?.databaseNames).toEqual(["default"])
    expect(() => resolveDBViteConfig(undefined, rootDir, { contributions: { tables: contributions({ ...historyContribution, database: "history" }) } })).toThrow(expect.objectContaining({ code: "DATABASE_INVALID_CONTRIBUTION_TARGET" }))
    expect(resolveDBViteConfig(false, rootDir, { contributions: { tables: contributions(historyContribution) } })).toBeUndefined()
  })

  it("targets the implicit default Database when the app has no Database Definition", async () => {
    const rootDir = await createProject({})

    const config = resolveDBViteConfig(undefined, rootDir, { contributions: { tables: contributions(historyContribution) }, implicitDefault: true })

    expect(config?.databaseNames).toEqual(["default"])
    expect(config?.tableContributionsByDatabase.default).toEqual([expect.objectContaining({ database: "default", name: historyContribution.name })])

    await writeGeneratedDatabaseArtifacts(config!)
    await execFileAsync(process.execPath, [
      join(import.meta.dirname, "../node_modules/drizzle-kit/bin.js"),
      "generate",
      "--config",
      config!.generatedDrizzleConfigFile,
    ], { cwd: rootDir })
    const migrationsDir = join(rootDir, "server/databases/default/migrations")
    const [migration] = await readdir(migrationsDir)
    const sql = await readFile(join(migrationsDir, migration!, "migration.sql"), "utf8")
    expect(sql.match(/CREATE TABLE `\w+`/g)?.toSorted()).toEqual(["CREATE TABLE `history_refs`", "CREATE TABLE `history_revisions`"])
  }, 60_000)
})

describe("the implicit default Database for contributions", () => {
  const connectionsPlugin = { name: "@vite-hub/connections/vite", vitehub: { databases: () => [{ database: "default", dialect: "sqlite", name: "connections", reason: "Stores Connection grants." }] } }
  const commentsPlugin = (dialect?: "postgresql") => ({ name: "@vite-hub/comments/vite", vitehub: { databases: [{ ...historyContribution, ...(dialect ? { dialect } : {}), name: "comments", reason: "Stores comments." }] } })

  it("collects a use without tables, and fails a use whose Database does not exist", async () => {
    const collected = await collectDatabaseContributions([connectionsPlugin, connectionsPlugin], { projectRoot: "/app", root: "/app", rootDir: "/app" })
    expect(collected).toEqual({ definitions: [], tables: [], uses: [{ database: "default", dialect: "sqlite", name: "connections", plugin: "@vite-hub/connections/vite", reason: "Stores Connection grants." }] })

    const rootDir = await createProject({ "server/databases/main/index.ts": ["export default defineDatabase({ schema: { notes } })"] })
    expect(() => resolveDBViteConfig(undefined, rootDir, { contributions: collected, implicitDefault: true })).toThrow(expect.objectContaining({
      code: "DATABASE_INVALID_CONTRIBUTION_TARGET",
      message: expect.stringContaining("Data \"connections\" (from plugin \"@vite-hub/connections/vite\") target the Database \"default\", which has no Database Definition. Database Definitions: \"main\"."),
    }))
  })

  it("adds one default Database for every plugin that needs it, and inspection names them", async () => {
    const rootDir = await createProject({})
    const plugins = [commentsPlugin(), connectionsPlugin]
    const collected = await collectDatabaseContributions(plugins, { projectRoot: rootDir, root: rootDir, rootDir })
    const config = resolveDBViteConfig(undefined, rootDir, { contributions: collected, implicitDefault: true })!

    expect(config.databaseNames).toEqual(["default"])
    expect(config.definitions[0]?.source).toBe("implicit-default")
    expect(config.databases.default?.migrationsDir).toBe("server/databases/default/migrations")
    expect(config.tableContributionsByDatabase.default).toEqual([expect.objectContaining({ name: "comments" })])

    const [summary] = await inspectDatabaseDefinitions({ implicitDefault: true, plugins, projectRoot: rootDir, rootDir })
    expect(summary?.fields).toEqual(expect.arrayContaining([
      { label: "Definition", value: "Implicit. The app has no Database Definition, so ViteHub adds an empty default Database for plugin \"@vite-hub/comments/vite\", plugin \"@vite-hub/connections/vite\". Add `server/databases/default.ts` to define it yourself." },
      { label: "Used by", value: "\"connections\" (from plugin \"@vite-hub/connections/vite\"). Stores Connection grants." },
      expect.objectContaining({ label: "Contributed tables", value: expect.stringContaining("Stores comments.") }),
    ]))
  })

  it("inspects the Postgres default Database that the database option describes", async () => {
    const rootDir = await createProject({})

    const [summary] = await inspectDatabaseDefinitions({ implicitDefault: true, options: { dialect: "postgresql", driver: "node-postgres" }, projectRoot: rootDir, rootDir })

    expect(summary?.fields).toEqual(expect.arrayContaining([
      { label: "Dialect", value: "PostgreSQL" },
      { label: "Definition", value: "Implicit. The app has no Database Definition, so the `database` option describes an empty default Database. Add `server/databases/default.ts` to define it yourself." },
      { label: "Driver", value: "node-postgres. Queries use a `pg` Pool." },
    ]))
  })

  it("gives the default Database the dialect of its contributions, and fails on two dialects", async () => {
    const rootDir = await createProject({})
    const postgres = await collectDatabaseContributions([commentsPlugin("postgresql")], { projectRoot: rootDir, root: rootDir, rootDir })
    const config = resolveDBViteConfig(undefined, rootDir, { contributions: postgres, implicitDefault: true })!
    expect(config.databases.default?.dialect).toBe("postgresql")
    expect(config.definitions[0]?.handler).toMatch(/[\\/]runtime[\\/]default-database-postgresql\.(?:js|ts)$/)

    const mixed = await collectDatabaseContributions([commentsPlugin("postgresql"), connectionsPlugin], { projectRoot: rootDir, root: rootDir, rootDir })
    expect(() => resolveDBViteConfig(undefined, rootDir, { contributions: mixed, implicitDefault: true })).toThrow(expect.objectContaining({
      code: "DATABASE_INVALID_CONTRIBUTION_TARGET",
      message: expect.stringContaining("its contributions need different dialects: Tables \"comments\""),
    }))
  })

  it("moves the contributions to the app Definition once the app adds one", async () => {
    const rootDir = await createProject()
    const collected = await collectDatabaseContributions([commentsPlugin(), connectionsPlugin], { projectRoot: rootDir, root: rootDir, rootDir })
    const config = resolveDBViteConfig(undefined, rootDir, { contributions: collected, implicitDefault: true })!
    expect(config.definitions).toEqual([expect.objectContaining({ handler: join(rootDir, "server/databases/default.ts"), name: "default" })])
    expect(config.databases.default?.migrationsDir).toBe("server/databases/default/migrations")
  })
})

describe("contributed Database Definitions", () => {
  async function contributedDefinition(rootDir: string, name = "default") {
    const file = await writeProjectFile(rootDir, ".vitehub/content/database.ts", [
      "import { defineDatabase } from '@vite-hub/database'",
      `export default defineDatabase({ ${name === "default" ? "" : `name: ${JSON.stringify(name)}, `}schema: {} })`,
      "",
    ].join("\n"))
    return { definition: file, name, plugin: "content/vite", reason: "The preset needs a Database." }
  }

  it("adds a Database with the app's migrations directory, and tables can target it", async () => {
    const rootDir = await createProject({})
    const definition = await contributedDefinition(rootDir)
    const config = resolveDBViteConfig(undefined, rootDir, { contributions: { definitions: [definition], tables: contributions(historyContribution) }, implicitDefault: true })!

    expect(config.databaseNames).toEqual(["default"])
    expect(config.definitions[0]).toMatchObject({ contributor: "content/vite", handler: definition.definition, mode: "default", reason: "The preset needs a Database.", source: "vite-plugin-contribution" })
    expect(config.databases.default?.migrationsDir).toBe("server/databases/default/migrations")
    expect(config.databases.default?.connection?.url).toBe("file:.vitehub/data/database/sqlite.db")
    expect(config.tableContributionsByDatabase.default).toHaveLength(1)

    await writeGeneratedDatabaseArtifacts(config)
    await execFileAsync(process.execPath, [join(import.meta.dirname, "../node_modules/drizzle-kit/bin.js"), "generate", "--config", config.generatedDrizzleConfigFile], { cwd: rootDir })
    const migrations = join(rootDir, "server/databases/default/migrations")
    const sql = await readFile(join(migrations, (await readdir(migrations))[0]!, "migration.sql"), "utf8")
    expect(sql).toContain("CREATE TABLE `history_refs`")
  }, 60_000)

  it("keeps named migrations where the app would define the Database", async () => {
    const rootDir = await createProject({})
    const definition = await contributedDefinition(rootDir, "content")
    const config = resolveDBViteConfig(undefined, rootDir, { contributions: { definitions: [definition] } })!

    expect(config.databases.content?.migrationsDir).toBe("server/databases/content/migrations")
  })

  it("fails when the app already defines the contributed Database", async () => {
    const rootDir = await createProject()
    const definition = await contributedDefinition(rootDir)

    expect(() => resolveDBViteConfig(undefined, rootDir, { contributions: { definitions: [definition] } })).toThrow(expect.objectContaining({
      code: "DATABASE_DUPLICATE_DEFINITION",
      message: expect.stringContaining("(contributed by plugin \"content/vite\")"),
    }))
  })

  it("fails when the contributed Definition module does not exist", async () => {
    const rootDir = await createProject({})

    expect(() => resolveDBViteConfig(undefined, rootDir, { contributions: { definitions: [{ definition: join(rootDir, "missing.ts"), name: "default", plugin: "content/vite" }] } }))
      .toThrow(expect.objectContaining({ code: "DATABASE_INVALID_CONTRIBUTION", message: expect.stringContaining("which does not exist") }))
  })

  it("shows the contributor, reason, and migrations in inspection", async () => {
    const rootDir = await createProject({})
    const definition = await contributedDefinition(rootDir)
    const plugin = { name: "content/vite", vitehub: { databases: [{ definition: definition.definition, name: "default", reason: definition.reason }] } }

    const [summary] = await inspectDatabaseDefinitions({ plugins: [plugin], projectRoot: rootDir, rootDir })
    expect(summary).toMatchObject({ file: ".vitehub/content/database.ts", name: "default" })
    expect(summary?.fields).toEqual(expect.arrayContaining([
      { label: "Contributed by", value: "content/vite" },
      { label: "Reason", value: "The preset needs a Database." },
      { label: "Migrations", value: "server/databases/default/migrations" },
    ]))
  })
})

describe("contributed tables in generated artifacts", () => {
  it("lists the tables of a contribution that names them without loading its module", async () => {
    const rootDir = await createProject()
    await writeProjectFile(rootDir, "node_modules/listed-tables/package.json", JSON.stringify({ exports: { "./schema": "./schema.mjs" }, name: "listed-tables", type: "module" }))
    await writeProjectFile(rootDir, "node_modules/listed-tables/schema.mjs", "throw new Error('loaded at config time')\n")
    const config = await generate(rootDir, contributions({ definition: { export: "listedSchema", module: "listed-tables/schema" }, name: "listed", tables: { listedRefs: "listed_refs" } }))
    const generated = await readFile(config.generatedSchemaFilesByDatabase.default!, "utf8")
    expect(generated).toContain("import { listedSchema as contributedSchema_0 } from \"listed-tables/schema\"")
    expect(generated).toMatch(/export \{ table_\d+ as listedRefs \}/)
    expect(generated).toContain("export const schema = { ...databaseDefinition.schema, ...contributedSchema_0 }")
  })

  it("adds contributed tables to the generated schema, types, and a real drizzle-kit migration", async () => {
    const rootDir = await createProject()
    const absolute = await writeProjectFile(rootDir, "vendor/audit.ts", [
      "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      "export default { auditLog: sqliteTable('audit_log', { id: text('id').primaryKey() }) }",
      "",
    ].join("\n"))
    const config = await generate(rootDir, contributions(historyContribution, { definition: { module: absolute }, name: "audit", plugin: "audit/vite" }))

    const generated = await readFile(config.generatedSchemaFilesByDatabase.default!, "utf8")
    expect(generated).toContain("import { historySchema as contributedSchema_0 } from \"history-tables/schema\"")
    expect(generated).toContain("import contributedSchema_1 from \"../../../vendor/audit.ts\"")
    expect(generated).toContain("export { table_1 as historyRefs }")
    expect(generated).toContain("export { table_3 as auditLog }")
    expect(generated).toContain("export const schema = { ...databaseDefinition.schema, ...contributedSchema_0, ...contributedSchema_1 }")

    const types = await readFile(join(rootDir, ".vitehub/types/database.d.ts"), "utf8")
    expect(types).toContain("import type { historySchema as contribution_0_0 } from \"history-tables/schema\"")
    expect(types).toContain("schema: typeof database_0.schema & typeof contribution_0_0 & typeof contribution_0_1")

    await execFileAsync(process.execPath, [
      join(import.meta.dirname, "../node_modules/drizzle-kit/bin.js"),
      "generate",
      "--config",
      config.generatedDrizzleConfigFile,
    ], { cwd: rootDir })
    const migrationsDir = join(rootDir, "server/databases/default/migrations")
    const [migration] = await readdir(migrationsDir)
    const sql = await readFile(join(migrationsDir, migration!, "migration.sql"), "utf8")
    expect(sql.match(/CREATE TABLE `\w+`/g)?.toSorted()).toEqual([
      "CREATE TABLE `audit_log`",
      "CREATE TABLE `history_refs`",
      "CREATE TABLE `history_revisions`",
      "CREATE TABLE `notes`",
    ])
  }, 60_000)

  it("keeps the Definition schema object when nothing is contributed", async () => {
    const rootDir = await createProject()
    const config = await generate(rootDir, [])

    await expect(readFile(config.generatedSchemaFilesByDatabase.default!, "utf8")).resolves.toContain("export const schema = databaseDefinition.schema\n")
  })

  it("adds tables only to the targeted named Database", async () => {
    const rootDir = await createProject({
      "server/databases/analytics/index.ts": ["export default defineDatabase({ schema: { notes } })"],
      "server/databases/history/index.ts": ["export default defineDatabase({ schema: {} })"],
    })
    const config = await generate(rootDir, contributions({ ...historyContribution, database: "history" }))

    await expect(readFile(config.generatedSchemaFilesByDatabase.history!, "utf8")).resolves.toContain("contributedSchema_0")
    await expect(readFile(config.generatedSchemaFilesByDatabase.analytics!, "utf8")).resolves.not.toContain("contributedSchema_0")
  })

  it.each([
    ["a key of the app schema", ["const historyRefs = sqliteTable('app_refs', { id: text('id') })", "export default defineDatabase({ schema: { notes, historyRefs } })"], [historyContribution], "schema keys named \"historyRefs\""],
    ["a SQL table name of the app schema", ["const refs = sqliteTable('history_refs', { id: text('id') })", "export default defineDatabase({ schema: { notes, refs } })"], [historyContribution], "named \"history_refs\""],
    ["another contribution", ["export default defineDatabase({ schema: { notes } })"], [historyContribution, { definition: { export: "legacySchema", module: "history-tables/schema" }, name: "legacy" }], "named \"history_refs\""],
  ])("fails when contributed tables collide with %s", async (_, definition, entries, message) => {
    const rootDir = await createProject({ "server/databases/default.ts": definition })

    await expect(generate(rootDir, contributions(...entries))).rejects.toMatchObject({
      code: "DATABASE_DUPLICATE_TABLE",
      message: expect.stringMatching(new RegExp(`${message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*from plugin "history-owner/vite"`)),
    })
  })

  it("fails when the contributed export is missing or the module cannot load", async () => {
    const rootDir = await createProject()

    await expect(generate(rootDir, contributions({ definition: { export: "missing", module: "history-tables/schema" }, name: "history" }))).rejects.toMatchObject({ code: "DATABASE_INVALID_CONTRIBUTION" })
    await expect(generate(rootDir, contributions({ definition: { export: "historyRefs", module: "history-tables/schema" }, name: "history" }))).rejects.toMatchObject({ code: "DATABASE_INVALID_CONTRIBUTION" })
    await expect(generate(rootDir, contributions({ definition: { module: "history-tables/missing" }, name: "history" }))).rejects.toMatchObject({ code: "DATABASE_SCHEMA_LOAD_FAILED" })
  })

  it("marks contributed tables and their plugin in inspection", async () => {
    const rootDir = await createProject()
    const plugin = { name: "history-owner/vite", vitehub: { databases: [{ ...historyContribution, reason: "Stores Workspace history." }] } }

    const [definition] = await inspectDatabaseDefinitions({ plugins: [plugin], projectRoot: rootDir, rootDir })
    expect(definition!.fields).toEqual([
      { label: "Mode", value: "Default" },
      { label: "Tables", value: "notes" },
      { label: "Contributed tables", value: "historyRefs, historyRevisions from \"history\" (history-tables/schema#historySchema from plugin \"history-owner/vite\"). Stores Workspace history." },
    ])
  })
})

describe("contributed tables at runtime", () => {
  it("finishes writing generated configs before closing the dev server", async () => {
    const rootDir = await createProject()
    const plugin = hubDatabase()
    const contributor = { name: "history-owner/vite", vitehub: { databases: [historyContribution] } }
    const server = await createViteServer({ configFile: false, logLevel: "silent", plugins: [plugin, contributor], root: rootDir, server: { middlewareMode: true, watch: null } })
    await server.close()

    const config = plugin.api.getConfig()!
    await expect(readFile(config.generatedDrizzleConfigFilesByDatabase.default!, "utf8")).resolves.toContain("export default")
  })

  it.each([false, true])("refreshes a linked workspace schema only outside CLI discovery (discovery: %s)", async (discovery) => {
    const rootDir = await createProject()
    const workspace = join(rootDir, "packages/audit-tables")
    await writeProjectFile(rootDir, "packages/audit-tables/package.json", JSON.stringify({ exports: "./index.ts", type: "module" }))
    await writeProjectFile(rootDir, "packages/audit-tables/index.ts", "export * from './tables.ts'\n")
    const tablesSource = [
      "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      "export const audits = sqliteTable('audits', { id: text('id') })",
      "",
    ].join("\n")
    const tables = await writeProjectFile(rootDir, "packages/audit-tables/tables.ts", tablesSource)
    await symlink(workspace, join(rootDir, "node_modules/audit-tables"), "dir")
    const entry = await writeProjectFile(rootDir, "node_modules/audit-adapter/schema.ts", "import * as schema from 'audit-tables'\nexport default schema\n")
    const contributor = { name: "audit-adapter/vite", vitehub: { databases: [{ definition: { module: entry }, name: "audit" }] } }
    const plugin = hubDatabase()
    const server = await createViteServer({
      configFile: false,
      logLevel: "silent",
      plugins: [plugin, contributor],
      root: rootDir,
      server: { middlewareMode: true, watch: null },
      ...(discovery ? { vitehubCliDiscovery: true } : {}),
    })
    try {
      await server.environments.ssr.pluginContainer.load(`\0${DB_VIRTUAL_SCHEMA_ID}`)
      const schema = plugin.api.getConfig()!.generatedSchemaFilesByDatabase.default!
      expect(await readFile(schema, "utf8")).toContain(" as audits }")
      expect(server.moduleGraph.getModuleById(entry)).toBeUndefined()
      await writeFile(tables, `${tablesSource}export const auditEvents = sqliteTable('audit_events', { id: text('id') })\n`)

      const hotUpdate = plugin.handleHotUpdate
      if (typeof hotUpdate !== "function") throw new Error("Expected a handleHotUpdate hook handler.")
      await Reflect.apply(hotUpdate, undefined, [{ file: tables, modules: [], server }])

      const generated = await readFile(schema, "utf8")
      expect(generated.includes(" as auditEvents }")).toBe(!discovery)
    }
    finally {
      await server.close()
    }
  }, 30_000)

  it("adds contributed tables to `useDatabase().schema` and the Drizzle relational API", async () => {
    const rootDir = await mkdtemp(join(import.meta.dirname, ".contributed-tables-runtime-"))
    tempDirs.push(rootDir)
    await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(rootDir, "node_modules"), "dir")
    const tables = await writeProjectFile(rootDir, "vendor/history.ts", historyPackage)
    await writeProjectFile(rootDir, "server/databases/default.ts", [
      "import { defineDatabase } from '@vite-hub/database'",
      "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      "const notes = sqliteTable('notes', { title: text('title') })",
      `export default defineDatabase({ connection: { url: ${JSON.stringify(`file:${join(rootDir, "runtime.db")}`)} }, schema: { notes } })`,
      "",
    ].join("\n"))
    const queryFile = await writeProjectFile(rootDir, "server/query.ts", [
      "import { sql } from 'drizzle-orm'",
      "import { useDatabase } from '@vite-hub/database'",
      "export async function query() {",
      "  const { db, schema } = useDatabase('default')",
      "  await db.run(sql`create table if not exists history_refs (workspace text primary key, head text)`)",
      "  await db.insert(schema.historyRefs).values({ workspace: 'docs', head: 'r1' })",
      "  return { keys: Object.keys(schema).sort(), refs: await db.query.historyRefs.findMany() }",
      "}",
      "",
    ].join("\n"))
    const contributor = { name: "history-owner/vite", vitehub: { databases: [{ definition: { export: "historySchema", module: tables }, name: "history" }] } }
    const server = await createViteServer({ configFile: false, logLevel: "silent", plugins: [hubDatabase(), contributor], root: rootDir, server: { middlewareMode: true, watch: null } })
    try {
      const module = await server.ssrLoadModule(queryFile) as { query: () => Promise<{ keys: string[], refs: unknown[] }> }
      await expect(module.query()).resolves.toEqual({
        keys: ["historyRefs", "historyRevisions", "notes"],
        refs: [{ head: "r1", workspace: "docs" }],
      })
    }
    finally {
      await server.close()
    }
  }, 30_000)
})

describe("contributed tables at build time", () => {
  const drizzleKit = join(import.meta.dirname, "../node_modules/drizzle-kit/bin.js")
  const migrationsPath = "server/databases/default/migrations"

  async function kitGenerate(config: Awaited<ReturnType<typeof generate>>, name: string, ...options: string[]) {
    await execFileAsync(process.execPath, [drizzleKit, "generate", "--config", config.generatedDrizzleConfigFile, "--name", name, ...options], { cwd: config.rootDir })
    const dir = join(config.rootDir, migrationsPath)
    const folder = (await readdir(dir)).find(folder => folder.endsWith(`_${name}`))
    if (!folder) throw new Error(`Drizzle Kit did not generate ${name}`)
    return folder
  }
  async function failure(check: Promise<void>) {
    const error: unknown = await check.then(() => undefined, (rejection: unknown) => rejection)
    return { code: Reflect.get(Object(error), "code"), fix: String(Reflect.get(Object(error), "fix")), why: String(Reflect.get(Object(error), "why")) }
  }

  it("fails the build until a migration adds a table or column that the package added", async () => {
    const rootDir = await createProject()
    const audit = (columns: string) => writeProjectFile(rootDir, "vendor/audit.ts", [
      "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      `export default { auditLog: sqliteTable('audit_log', { ${columns} }) }`,
      "",
    ].join("\n"))
    const module = await audit("id: text('id').primaryKey()")
    const config = await generate(rootDir, contributions({ definition: { module }, name: "audit", plugin: "audit/vite" }))
    expect(await failure(assertContributedTablesGenerated(config))).toMatchObject({
      code: "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED",
      why: expect.stringContaining("the table \"audit_log\" from \"audit\""),
    })
    await execFileAsync(process.execPath, [drizzleKit, "generate", "--config", config.generatedDrizzleConfigFile], { cwd: rootDir })
    await expect(assertContributedTablesGenerated(config)).resolves.toBeUndefined()

    await audit("id: text('id').primaryKey(), requestId: text('request_id')")
    expect(await failure(assertContributedTablesGenerated(config))).toMatchObject({
      code: "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED",
      why: expect.stringContaining("the column \"request_id\" of the table \"audit_log\""),
      fix: expect.stringContaining("vitehub database generate"),
    })
    await execFileAsync(process.execPath, [drizzleKit, "generate", "--config", config.generatedDrizzleConfigFile], { cwd: rootDir })
    await expect(assertContributedTablesGenerated(config)).resolves.toBeUndefined()

    const dir = join(rootDir, migrationsPath)
    const oldest = (await readdir(dir)).sort()[0]!
    await rm(join(dir, oldest, "migration.sql"))
    expect(await failure(assertContributedTablesGenerated(config))).toMatchObject({
      code: "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED",
      why: expect.stringContaining(`${oldest}/migration.sql`),
      fix: expect.stringContaining("Restore the missing `migration.sql`"),
    })
  }, 60_000)

  it("reconstructs Postgres deltas and preserves exact schema, table and column names", async () => {
    const rootDir = await createProject({ "server/databases/default.ts": ["export default defineDatabase({ dialect: 'postgresql', schema: {} })"] })
    const audit = (table: string, request = "") => writeProjectFile(rootDir, "vendor/audit.ts", [
      "import { pgSchema, pgTable, text } from 'drizzle-orm/pg-core'",
      "const feature = pgSchema('feature')",
      `export default { auditLog: ${table}, notes: pgTable('notes', { id: text('id'), ${request} }) }`,
    ].join("\n"))
    const module = await audit("pgTable('AuditLog', { id: text('id') })")
    const config = await generate(rootDir, contributions({ definition: { module }, dialect: "postgresql", name: "audit" }))
    await kitGenerate(config, "baseline")
    await audit("pgTable('AuditLog', { id: text('id') })", "title: text('title')")
    const update = await kitGenerate(config, "update")
    expect(JSON.parse(await readFile(join(rootDir, migrationsPath, update, "snapshot.json"), "utf8"))).toMatchObject({ type: "diff" })
    await expect(assertContributedTablesGenerated(config)).resolves.toBeUndefined()

    await audit("pgTable('AuditLog', { id: text('id'), requestId: text('request_id') })", "title: text('Title')")
    const missingColumns = await failure(assertContributedTablesGenerated(config))
    expect(missingColumns.why).toContain("the column \"request_id\" of the table \"AuditLog\"")
    expect(missingColumns.why).toContain("the column \"Title\" of the table \"notes\"")
    for (const [declaration, name] of [["feature.table('AuditLog', { id: text('id') })", "feature.AuditLog"], ["pgTable('auditlog', { id: text('id') })", "auditlog"]]) {
      await audit(declaration!, "title: text('title')")
      expect((await failure(assertContributedTablesGenerated(config))).why).toContain(`the table "${name}"`)
    }
  }, 60_000)

  it("combines independent SQLite migrations and stops asserting schema after custom SQL", async () => {
    const rootDir = await createProject()
    const audit = (column: string, notesColumn: string) => writeProjectFile(rootDir, "vendor/audit.ts", [
      "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      `export default { auditLog: sqliteTable('audit_log', { id: text('id'), ${column} }), events: sqliteTable('events', { id: text('id'), ${notesColumn} }) }`,
    ].join("\n"))
    const module = await audit("", "")
    const config = await generate(rootDir, contributions({ definition: { module }, name: "audit" }))
    await kitGenerate(config, "baseline")

    const dir = join(rootDir, migrationsPath)
    const requestId = "requestId: text('request_id')"
    const title = "title: text('title')"
    await audit(requestId, "")
    const first = await kitGenerate(config, "request")
    await rename(join(dir, first), join(rootDir, first))
    await audit("", title)
    const second = await kitGenerate(config, "title")
    await rename(join(dir, second), join(dir, "20991230235900_title"))
    await rename(join(rootDir, first), join(dir, first))
    await audit(requestId, title)
    await expect(assertContributedTablesGenerated(config)).resolves.toBeUndefined()

    await rm(join(dir, "20991230235900_title"), { recursive: true })
    const custom = await kitGenerate(config, "custom", "--custom")
    await writeFile(join(dir, custom, "migration.sql"), "ALTER TABLE events ADD COLUMN title text;\n")
    await expect(assertContributedTablesGenerated(config)).resolves.toBeUndefined()
  }, 60_000)

  it("uses Wrangler order to distinguish earlier and later flat D1 migrations", async () => {
    const rootDir = await createProject()
    const config = await generate(rootDir, [])
    const baseline = await kitGenerate(config, "baseline")
    const d1 = resolveDBViteConfig({ driver: "cloudflare" }, rootDir, { contributions: { tables: contributions(historyContribution) } })!
    await writeProjectFile(rootDir, `${migrationsPath}/d1-migrations.json`, JSON.stringify({ [baseline]: "0001_baseline.sql" }))
    const flat = await writeProjectFile(rootDir, `${migrationsPath}/0000_legacy.sql`, "CREATE TABLE history_refs (workspace text);\nCREATE TABLE history_revisions (id integer);\n")
    expect((await failure(assertContributedTablesGenerated(d1))).why).toContain("the table \"history_refs\"")
    await rename(flat, join(rootDir, migrationsPath, "0002_custom.sql"))
    await expect(assertContributedTablesGenerated(d1)).resolves.toBeUndefined()
  }, 60_000)

  it("checks quoted table names in hand-written D1 migrations, not comments or strings", async () => {
    const rootDir = await createProject()
    const config = resolveDBViteConfig({ driver: "cloudflare" }, rootDir, { contributions: { tables: contributions(historyContribution) } })!
    await writeProjectFile(rootDir, `${migrationsPath}/0001_history.sql`, "CREATE TABLE history_refs (workspace text PRIMARY KEY, head text DEFAULT '/*');\n-- CREATE TABLE history_revisions (id integer);\nSELECT 'CREATE TABLE history_revisions (id integer)';\n")
    expect(await failure(assertContributedTablesGenerated(config))).toMatchObject({
      code: "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED",
      fix: expect.stringContaining("vitehub database generate"),
      why: expect.stringMatching(/the table "history_revisions" from "history" \(history-tables\/schema#historySchema from plugin "history-owner\/vite"\)/),
    })
    await writeProjectFile(rootDir, `${migrationsPath}/0002_revisions.sql`, "create table if not exists 'History_Revisions' (id integer);\nCREATE TABLE tail (value text DEFAULT '*/');\n")
    await expect(assertContributedTablesGenerated(config)).resolves.toBeUndefined()
  })

  it("ignores flat SQLite files outside D1 and checks surviving tables in folder order", async () => {
    const rootDir = await createProject()
    const config = await generate(rootDir)
    await writeProjectFile(rootDir, `${migrationsPath}/0003_revisions/migration.sql`, "ALTER TABLE revisions RENAME TO [History_Revisions];\n")
    await writeProjectFile(rootDir, `${migrationsPath}/0001_history/migration.sql`, "CREATE TABLE history_refs (workspace text);\nCREATE TABLE revisions (id integer);\n")
    await writeProjectFile(rootDir, `${migrationsPath}/0004_ignored.sql`, "CREATE TABLE history_revisions (id integer);\n")
    await expect(assertContributedTablesGenerated(config)).resolves.toBeUndefined()
    await writeProjectFile(rootDir, `${migrationsPath}/0003_revisions/migration.sql`, "CREATE TEMP TABLE history_revisions (id integer);\n")
    expect((await failure(assertContributedTablesGenerated(config))).why).toContain('the table "history_revisions"')
  })

  it("fails while hand-written Postgres migrations lack a table that a package added to the implicit Database", async () => {
    const rootDir = await createProject({})
    await writeProjectFile(rootDir, "vendor/submissions.ts", [
      "import { pgTable, text } from 'drizzle-orm/pg-core'",
      "export default { formSubmissions: pgTable('vitehub_form_submissions', { id: text('id').primaryKey() }) }",
    ].join("\n"))
    const tables = contributions({ definition: { module: join(rootDir, "vendor/submissions.ts") }, dialect: "postgresql", name: "forms", plugin: "vitehub:forms" })
    const config = resolveDBViteConfig({ dialect: "postgresql" }, rootDir, { contributions: { tables }, implicitDefault: true })!
    await writeProjectFile(rootDir, `${migrationsPath}/0001_init/migration.sql`, "CREATE TABLE \"Users\" (id text PRIMARY KEY);\n")
    await writeProjectFile(rootDir, `${migrationsPath}/0002_ignored.sql`, "CREATE TABLE vitehub_form_submissions (id text);\n")
    expect(await failure(assertContributedTablesGenerated(config))).toMatchObject({
      code: "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED",
      why: expect.stringContaining("the table \"vitehub_form_submissions\" from \"forms\""),
    })
    for (const sql of [
      "CREATE TABLE \"VITEHUB_FORM_SUBMISSIONS\" (id text);",
      "CREATE TABLE other.vitehub_form_submissions (id text);",
      "CREATE TABLE other.submissions (id text); ALTER TABLE other.submissions RENAME TO vitehub_form_submissions;",
      "CREATE TABLE public.vitehub_form_submissions (id text); ALTER TABLE public.vitehub_form_submissions RENAME TO submissions;",
      "CREATE TABLE public.vitehub_form_submissions (id text); DROP TABLE IF EXISTS missing, public.vitehub_form_submissions;",
      "DO $$ BEGIN RAISE NOTICE 'CREATE TABLE vitehub_form_submissions (id text);'; END $$;",
    ]) {
      await writeProjectFile(rootDir, `${migrationsPath}/0002_forms/migration.sql`, `${sql}\n`)
      expect((await failure(assertContributedTablesGenerated(config))).code).toBe("DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED")
    }
    for (const sql of [
      "CREATE TABLE IF NOT EXISTS Vitehub_Form_Submissions (id text);",
      "CREATE UNLOGGED TABLE \"public\".\"vitehub_form_submissions\" (id text);",
      "CREATE TABLE public.submissions (id text); ALTER TABLE IF EXISTS public.submissions RENAME TO Vitehub_Form_Submissions;",
    ]) {
      await writeProjectFile(rootDir, `${migrationsPath}/0002_forms/migration.sql`, `${sql}\n`)
      await expect(assertContributedTablesGenerated(config)).resolves.toBeUndefined()
    }
  })

  it("fails while a contributed SQL migration is not in the migrations folder", async () => {
    const rootDir = await createProject()
    await writeProjectFile(rootDir, "vendor/migrations/0001_backfill.sql", "UPDATE notes SET title = 'untitled' WHERE title IS NULL;\n")
    const config = resolveDBViteConfig(undefined, rootDir, { contributions: { tables: [], uses: [{ migrations: join(rootDir, "vendor/migrations"), name: "backfill", plugin: "backfill/vite" }] } })!
    expect(await failure(assertContributedTablesGenerated(config))).toMatchObject({
      code: "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED",
      why: expect.stringContaining("the migration 0001_backfill.sql from \"backfill\""),
    })
    const folder = "20261120000000_backfill_0001_backfill"
    await mkdir(join(rootDir, migrationsPath, folder), { recursive: true })
    expect(await failure(assertContributedTablesGenerated(config))).toMatchObject({
      code: "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED",
      why: expect.stringContaining(`${folder}/migration.sql`),
      fix: expect.stringContaining("Restore the missing `migration.sql`"),
    })
  })

  it("runs the check from the Vite build", async () => {
    const rootDir = await createProject()
    await generate(rootDir)
    const plugin = hubDatabase()
    const contributor = { name: "history-owner/vite", vitehub: { databases: [historyContribution] } }
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ build: { outDir: "dist" }, command: "build", plugins: [contributor], resolve: { alias: [] }, root: rootDir })
    await expect(Reflect.apply(plugin.buildStart as () => Promise<void>, { environment: {} }, [])).rejects.toMatchObject({ code: "DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED" })
  })
})
