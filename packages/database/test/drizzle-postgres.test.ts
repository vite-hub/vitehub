import { readFileSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { integer, pgTable, text } from "drizzle-orm/pg-core"
import { createPool } from "drizzle-orm/postgres/client/node"
import { build } from "vite"
import { afterEach, describe, expect, it } from "vitest"

import { defineDatabase } from "../src/definition.ts"
import { assertDrizzlePostgresHost, drizzlePostgresTransport, installDrizzlePostgresTransport } from "../src/internal/drizzle-postgres.ts"
import { renderPostgresDatabaseExpression, renderPostgresRuntimeImports } from "../src/internal/runtime-config-expression.ts"

import type { ResolvedDBViteConfig, ResolvedDrizzleDatabaseConfig } from "../src/types.ts"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const clientDir = dirname(createRequire(import.meta.url).resolve("drizzle-orm/postgres/client/node"))
const drizzleRoot = resolve(clientDir, "../../..")
const adminUrl = process.env.VITEHUB_TEST_POSTGRES_URL
const cleanups: Array<() => Promise<unknown>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function config(driver: ResolvedDrizzleDatabaseConfig["driver"]): ResolvedDBViteConfig {
  const database: ResolvedDrizzleDatabaseConfig = { dialect: "postgresql", driver, generatedSchemaFile: "", migrationsDir: "server/databases/default/migrations", mode: "default", name: "default", orm: "drizzle" }
  return {
    databaseNames: ["default"],
    databases: { default: database },
    definitionDefaults: { cloudflareProjections: {} },
    definitions: [],
    generatedDrizzleConfigFile: "",
    generatedDrizzleConfigFilesByDatabase: {},
    generatedSchemaFilesByDatabase: {},
    migrationContributionsByDatabase: {},
    rootDir: packageRoot,
    tableContributionsByDatabase: {},
  }
}

async function bundleDriverEntry(plugins: ReturnType<typeof drizzlePostgresTransport>[]) {
  const root = await mkdtemp(join(packageRoot, ".vitest-drizzle-postgres-"))
  cleanups.push(() => rm(root, { force: true, recursive: true }))
  await writeFile(join(root, "entry.mjs"), 'export { createPool } from "drizzle-orm/postgres/client/node"\n')
  const result = await build({
    build: { minify: false, rollupOptions: { input: join(root, "entry.mjs") }, ssr: true, write: false },
    configFile: false,
    logLevel: "silent",
    plugins,
    root,
    ssr: { noExternal: true },
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(item => "output" in item ? item.output : [])
  return outputs.map(chunk => chunk.type === "chunk" ? chunk.code : "").join("\n")
}

describe("drizzle-orm upstream canaries: when one fails, upstream shipped a fix, so remove its workaround and update #5885", () => {
  it("drizzle-orm#6715: the package marks the Node transport registration as free of side effects", () => {
    const manifest = JSON.parse(readFileSync(join(drizzleRoot, "package.json"), "utf8")) as { sideEffects?: unknown }
    expect(manifest.sideEffects).toBe(false)
    expect(readFileSync(join(clientDir, "node.js"), "utf8")).toContain('import "./index.js";')
    expect(readFileSync(join(clientDir, "index.js"), "utf8")).toContain("registerDefaultTransport(nodeTransport, nodeCancel)")
  })

  it("drizzle-orm#6735: Cloudflare stays unsupported on the tested version, so check the issue before a bump", () => {
    const manifest = JSON.parse(readFileSync(join(drizzleRoot, "package.json"), "utf8")) as { version?: unknown }
    expect(manifest.version).toBe("1.0.0-rc.6")
  })
})

describe("drizzlePostgresTransport()", () => {
  it("keeps the Node transport in a bundle, which drops it without the plugin", async () => {
    expect(await bundleDriverEntry([])).not.toContain("registerDefaultTransport(nodeTransport")
    expect(await bundleDriverEntry([drizzlePostgresTransport()])).toContain("registerDefaultTransport(nodeTransport")
  }, 60_000)

  it("adds the plugin to a Nitro Rolldown config once, and only for Drizzle's own driver", () => {
    const options: { rollupConfig?: unknown } = {}
    installDrizzlePostgresTransport(options, config("drizzle-postgres"))
    installDrizzlePostgresTransport(options, config("drizzle-postgres"))
    expect(options.rollupConfig).toEqual({ plugins: [expect.objectContaining({ name: "vitehub:database-drizzle-postgres-transport" })] })
    const postgresJs: { rollupConfig?: unknown } = {}
    installDrizzlePostgresTransport(postgresJs, config(undefined))
    expect(postgresJs.rollupConfig).toBeUndefined()
  })
})

describe("driver: \"drizzle-postgres\"", () => {
  it("is a valid Postgres driver", () => {
    const schema = { notes: pgTable("notes", { id: integer("id").primaryKey(), title: text("title").notNull() }) }
    expect(defineDatabase({ dialect: "postgresql", driver: "drizzle-postgres", schema }).driver).toBe("drizzle-postgres")
  })

  it("renders its own factory and imports only its runtime module", () => {
    const resolved = config("drizzle-postgres")
    expect(renderPostgresDatabaseExpression("default", resolved, "definition", "schema", "relations")).toMatch(/^createDrizzlePostgresDatabase\(/)
    expect(renderPostgresRuntimeImports(resolved, module => module)).toEqual(['import { createDrizzlePostgresDatabase } from "runtime/drizzle-postgres"'])
  })

  it("fails a Cloudflare build with a coded error that names drizzle-orm#6735", () => {
    expect(() => assertDrizzlePostgresHost(config("drizzle-postgres"), "cloudflare")).toThrow(expect.objectContaining({
      code: "DATABASE_DRIVER_HOST_UNSUPPORTED",
      message: expect.stringContaining("drizzle-orm/issues/6735"),
    }))
    expect(() => assertDrizzlePostgresHost(config("drizzle-postgres"), "vercel")).not.toThrow()
    expect(() => assertDrizzlePostgresHost(config("drizzle-postgres"), undefined)).not.toThrow()
    expect(() => assertDrizzlePostgresHost(config(undefined), "cloudflare")).not.toThrow()
    expect(() => assertDrizzlePostgresHost(config("postgres-js"), "cloudflare")).not.toThrow()
  })
})

describe.skipIf(!adminUrl)("driver: \"drizzle-postgres\" on Postgres", () => {
  it("queries, rolls back transactions, and migrates through Drizzle's Pool", async () => {
    const { createDrizzlePostgresDatabase } = await import("../src/runtime/drizzle-postgres.ts")
    const { migratePostgres, toDrizzlePostgresMigrationClient } = await import("../src/runtime/migrate-on-start.ts")
    const pool = createPool({ url: adminUrl })
    const notes = pgTable("drizzle_driver_notes", { id: integer("id").primaryKey(), title: text("title").notNull() })
    const db = createDrizzlePostgresDatabase({ ...defineDatabase({ dialect: "postgresql", driver: "drizzle-postgres", schema: { notes } }), connection: { url: adminUrl } }, { binding: "HYPERDRIVE" })
    cleanups.push(async () => {
      await pool.query("drop table if exists drizzle_driver_notes")
      await pool.query("drop schema if exists drizzle_driver_test cascade")
      await pool.end()
    })
    await pool.query("drop table if exists drizzle_driver_notes")
    await pool.query("create schema if not exists drizzle_driver_test")
    const entry = (name: string, statements: string[]) => ({ dataLoss: [], hash: name, name, statements, when: 1_000 })
    const initial = entry("init", ["CREATE TABLE drizzle_driver_notes (id integer PRIMARY KEY, title text NOT NULL)", "INSERT INTO drizzle_driver_notes VALUES (1, 'Ada')"])
    await expect(migratePostgres([{ client: toDrizzlePostgresMigrationClient(pool), database: { migrations: [initial], migrationsSchema: "drizzle_driver_test", name: "default" } }], { log: () => {} })).resolves.toEqual(["init"])
    await expect(db.transaction(async (tx) => {
      await tx.insert(notes).values({ id: 2, title: "rolled back" })
      throw new Error("rollback")
    })).rejects.toThrow("rollback")
    await db.insert(notes).values({ id: 3, title: "Grace" })
    expect(await db.select().from(notes).orderBy(notes.id)).toEqual([{ id: 1, title: "Ada" }, { id: 3, title: "Grace" }])
  }, 30_000)

  it("applies a migration file with several statements in one part, in a transaction and outside one", async () => {
    const { readStartMigrations } = await import("../src/internal/migrate-on-start.ts")
    const { migratePostgres, toDrizzlePostgresMigrationClient } = await import("../src/runtime/migrate-on-start.ts")
    const root = await mkdtemp(join(packageRoot, ".vitest-drizzle-postgres-"))
    const pool = createPool({ url: adminUrl })
    cleanups.push(async () => {
      await pool.query("drop table if exists drizzle_driver_parts")
      await pool.query("drop schema if exists drizzle_driver_parts_ledger cascade")
      await pool.end()
      await rm(root, { force: true, recursive: true })
    })
    await pool.query("drop table if exists drizzle_driver_parts")
    await pool.query("create schema if not exists drizzle_driver_parts_ledger")
    const files = {
      "20260101000000_init": "CREATE TABLE drizzle_driver_parts (id integer PRIMARY KEY, title text NOT NULL);\nINSERT INTO drizzle_driver_parts VALUES (1, 'semi;colon');\n",
      "20260102000000_index": "-- vitehub:no-transaction\nCREATE INDEX CONCURRENTLY drizzle_driver_parts_title ON drizzle_driver_parts (title);\nINSERT INTO drizzle_driver_parts VALUES (2, $$Grace;$$);\n",
    }
    for (const [tag, sql] of Object.entries(files)) {
      await mkdir(join(root, tag), { recursive: true })
      await writeFile(join(root, tag, "migration.sql"), sql)
    }
    const migrations = readStartMigrations(root, "postgresql", "default")
    expect(migrations[0]!.statements).toHaveLength(1)
    await expect(migratePostgres([{ client: toDrizzlePostgresMigrationClient(pool), database: { migrations, migrationsSchema: "drizzle_driver_parts_ledger", name: "default" } }], { log: () => {} }))
      .resolves.toEqual(Object.keys(files))
    expect((await pool.query("select id, title from drizzle_driver_parts order by id", [], { mode: "object" })).rows).toEqual([{ id: 1, title: "semi;colon" }, { id: 2, title: "Grace;" }])
  }, 30_000)
})
