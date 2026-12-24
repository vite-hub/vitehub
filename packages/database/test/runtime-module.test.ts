import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { expect, it, onTestFinished, vi } from "vitest"

import { resolveDBViteConfig } from "../src/config.ts"
import { renderShippedMigrationsModule } from "../src/internal/migrate-on-start.ts"
import { writeHostedDatabaseRuntimeModules } from "../src/internal/vite-build.ts"
import { createDatabaseBindingLookup } from "../src/runtime/agent.ts"
import { readMigrationStatus } from "../src/runtime/migrate-on-start.ts"
import { createUseDatabase } from "../src/runtime/use-database.ts"
import { tempDir, writeProjectFile } from "./support/temp.ts"

import type { ShippedMigrations } from "../src/runtime/migrate-on-start.ts"

it("keeps prototype-named databases addressable in hosted modules", async () => {
  const root = await tempDir("vitehub-db-runtime-proto-")
  await writeProjectFile(join(root, "src/__proto__.database.ts"), 'export default defineDatabase({ name: "__proto__", schema: {} })\n')
  const config = resolveDBViteConfig(undefined, root)!
  const output = join(root, ".vitehub/database")
  await writeHostedDatabaseRuntimeModules(output, config)

  const defaultsCode = await readFile(join(output, "definition-defaults.mjs"), "utf8")
  const defaults = new Function(`${defaultsCode.replace(/^export default /, "return ")}\n`)() as {
    cloudflareProjections: Record<string, unknown>
  }
  expect(Object.hasOwn(defaults.cloudflareProjections, "__proto__")).toBe(true)

  for (const provider of ["cloudflare", "vercel"]) {
    const binding = { prepare: () => ({}), batch: async () => [] }
    const createHostedDrizzleDb = vi.fn(() => ({ marker: "database", $client: binding }))
    const code = await readFile(join(output, `${provider}-runtime.mjs`), "utf8")
    const evaluable = code.replace(/^(?:import .+|export .+ from .+)$/gm, "").replace(/^export /gm, "") + "\nreturn { databases, useDatabase, useDatabaseBinding }"
    const runtime = new Function("definition_0", "schema_0", "relations_0", "createHostedDrizzleDb", "createAgentDatabase", "createDatabaseBindingLookup", "defaultDatabaseNotConfiguredError", "resolveRuntimeCloudflareConfig", "createUseDatabase", evaluable)(
      { name: "__proto__", drizzle: {}, schema: {} },
      { marker: "schema" },
      { marker: "relations" },
      createHostedDrizzleDb,
      () => ({}),
      createDatabaseBindingLookup,
      () => new Error("missing"),
      (value: unknown) => value,
      createUseDatabase,
    ) as { databases: Record<string, unknown>, useDatabase: (name?: string) => unknown, useDatabaseBinding: (name: string) => unknown }

    expect(createHostedDrizzleDb).not.toHaveBeenCalled()
    expect(runtime.useDatabaseBinding("__proto__")).toBe(binding)
    expect(Object.hasOwn(runtime.databases, "__proto__")).toBe(true)
    expect(runtime.useDatabase("__proto__")).toEqual({ db: { marker: "database", $client: binding }, relations: { marker: "relations" }, schema: { marker: "schema" } })
    expect(runtime.useDatabase()).toBe(runtime.useDatabase("__proto__"))
    expect(() => runtime.useDatabase("default")).toThrow(expect.objectContaining({ code: "DATABASE_NOT_FOUND", why: "The database \"default\" is not configured. Database Definitions: \"__proto__\"." }))
  }
})

it("lazy-loads migrate-on-start in rendered runtime modules instead of a top-level static import", async () => {
  const root = await tempDir("vitehub-db-runtime-lazy-migrate-")
  await writeProjectFile(join(root, "server/databases/default.ts"), 'export default defineDatabase({ cloudflare: { binding: "DB", databaseId: "db-id", databaseName: "app" }, schema: {} })\n')
  const config = resolveDBViteConfig(undefined, root)!
  const output = join(root, ".vitehub/database")
  await writeHostedDatabaseRuntimeModules(output, config, ["cloudflare"])

  const code = await readFile(join(output, "cloudflare-runtime.mjs"), "utf8")
  expect(code).not.toMatch(/^import\b.*migrate-on-start/m)
  expect(code).toMatch(/export async function ensureMigrations\(name\)\s*\{\s*const \{ ensureDatabaseMigrations \} = await import\([^)]*migrate-on-start/)
  expect(code).toMatch(/export async function getMigrationStatus\(name\)\s*\{\s*const \{ readMigrationStatus \} = await import\([^)]*migrate-on-start/)
})

it("keeps only the DDL needed to report hosted migration risks", async () => {
  const root = await tempDir("vitehub-db-hosted-migrations-strip-")
  await writeProjectFile(join(root, "server/databases/default.ts"), 'export default defineDatabase({ cloudflare: { binding: "DB", databaseId: "db-id", databaseName: "app" }, schema: {} })\n')
  await writeProjectFile(
    join(root, "server/databases/default/migrations/20260101000000_init/migration.sql"),
    "CREATE TABLE `users` (`id` integer PRIMARY KEY NOT NULL, `email` text NOT NULL, `nickname` text);\n",
  )
  await writeProjectFile(
    join(root, "server/databases/default/migrations/20260101000000_init/snapshot.json"),
    JSON.stringify({
      ddl: [
        { entityType: "tables", name: "users" },
        { entityType: "columns", name: "id", table: "users" },
        { entityType: "columns", name: "email", table: "users" },
        { entityType: "columns", name: "nickname", table: "users" },
      ],
    }),
  )
  const config = resolveDBViteConfig(undefined, root)!
  const safeSource = renderShippedMigrationsModule(config, undefined, "The build targets cloudflare.")
  expect(safeSource).not.toContain("CREATE TABLE")
  expect(safeSource).not.toContain("dataLoss")
  await writeProjectFile(
    join(root, "server/databases/default/migrations/20260102000000_drop_nickname/migration.sql"),
    "ALTER TABLE `users` DROP COLUMN `nickname`;\n",
  )

  const supportedSource = renderShippedMigrationsModule(config, undefined)
  const hostedSource = renderShippedMigrationsModule(config, undefined, "The build targets cloudflare.")
  expect(hostedSource.length).toBeLessThan(supportedSource.length)

  const hosted = JSON.parse(hostedSource.replace(/^export default /, "")) as ShippedMigrations
  expect(hosted.unsupported).toBe("The build targets cloudflare.")
  const database = hosted.databases.default
  expect(database && !("problem" in database)).toBe(true)
  if (!database || "problem" in database) return

  expect(database.migrations).toEqual([
    { hash: expect.stringMatching(/^[a-f0-9]{64}$/), name: "20260101000000_init", when: Date.UTC(2026, 0, 1, 0, 0, 0) },
    { hash: expect.stringMatching(/^[a-f0-9]{64}$/), name: "20260102000000_drop_nickname", when: Date.UTC(2026, 0, 2, 0, 0, 0) },
  ])
  expect(database.d1?.files).toMatchObject([
    { name: "0000_init.sql", tag: "20260101000000_init" },
    { name: "0001_drop_nickname.sql", tag: "20260102000000_drop_nickname" },
  ])
  for (const migration of database.migrations) {
    expect("statements" in migration).toBe(false)
    expect("dataLoss" in migration).toBe(false)
  }
  for (const file of database.d1!.files) {
    expect("sql" in file).toBe(false)
  }

  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  await client.execute("CREATE TABLE d1_migrations (name text)")
  const db = drizzle({ client })
  const context = { databases: { default: { db: { all: db.all.bind(db) } } }, load: async () => hosted }
  expect((await readMigrationStatus(context))[0]?.migrations).toEqual([
    { name: "20260101000000_init", state: "pending" },
    { name: "20260102000000_drop_nickname", state: "pending" },
  ])
  await client.execute("INSERT INTO d1_migrations VALUES ('0000_init.sql')")
  await expect(readMigrationStatus(context)).resolves.toEqual([{
    allowDataLoss: false,
    database: "default",
    dialect: "sqlite",
    migrations: [
      { name: "20260101000000_init", state: "applied" },
      { dataLoss: [expect.objectContaining({ reason: expect.stringContaining("nickname") })], name: "20260102000000_drop_nickname", state: "pending" },
    ],
  }])
})
