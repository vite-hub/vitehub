import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { spawn } from "node:child_process"

import { describe, expect, it, vi } from "vitest"

import { createDbCliContributor } from "../src/cli.ts"
import { resolveDBViteConfig } from "../src/config.ts"
import { writeGeneratedDatabaseArtifacts } from "../src/internal/generated.ts"
import { tablesCreatedBySql } from "../src/internal/migration-sql.ts"
import { findMissingForeignKeys } from "../src/internal/missing-foreign-keys.ts"
import { tempDir, testDir, writeProjectFile } from "./support/temp.ts"

import type { CollectedDatabaseContribution } from "../src/contributions.ts"
import type { DatabaseDialect } from "../src/types.ts"

const dialects: DatabaseDialect[] = ["sqlite", "postgresql"]

const spawnQuietly = (command: string, args: string[], options: { cwd?: string, env?: NodeJS.ProcessEnv }) =>
  new Promise<{ exitCode: number | null }>((resolve, reject) => {
    spawn(command, args, { cwd: options.cwd, env: options.env, stdio: "ignore" }).on("error", reject).on("close", exitCode => resolve({ exitCode }))
  })

async function createProject(dialect: DatabaseDialect, { alias, beforeSpawn, tables }: { beforeSpawn?: () => Promise<void>, alias?: Record<string, string>, tables?: CollectedDatabaseContribution[] } = {}) {
  const rootDir = await tempDir(".missing-foreign-keys-", testDir)
  const table = dialect === "sqlite" ? "sqliteTable" : "pgTable"
  const head = `import { ${table} as table, text, primaryKey } from 'drizzle-orm/${dialect === "sqlite" ? "sqlite" : "pg"}-core'`
  const migrations = join(rootDir, "server/databases/default/migrations")
  return {
    rootDir,
    write: (file: string, lines: string[]) => writeProjectFile(join(rootDir, file), [head, ...lines, ""].join("\n")),
    define: (lines: string[], schema: string) => writeProjectFile(join(rootDir, "server/databases/default/index.ts"), [
      "import { defineDatabase } from '@vite-hub/database'",
      head,
      ...lines,
      `export default defineDatabase({ dialect: '${dialect}', schema: { ${schema} } })`,
      "",
    ].join("\n")),
    folders: async () => (await readdir(migrations, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => entry.name),
    migrations,
    generate: async (...args: string[]) => {
      const config = resolveDBViteConfig(undefined, rootDir, { contributions: { tables } })!
      await writeGeneratedDatabaseArtifacts(config, { alias })
      const stderr = { write: vi.fn() }
      const command = createDbCliContributor(undefined, () => config, () => alias)!.namespaces[0]!.features.find(feature => feature.name === "generate")!
      const spawn = async (...params: Parameters<typeof spawnQuietly>) => {
        await beforeSpawn?.()
        return spawnQuietly(...params)
      }
      const exitCode = await command.run(args, { env: process.env, rootDir, spawn, stderr, stdout: { write: vi.fn() } } as never)
      return { exitCode, stderr: stderr.write.mock.calls.join("") }
    },
  }
}

const customers = "const customers = table('customers', { id: text('id').primaryKey() })"

describe("links without a foreign key in new tables", { timeout: 60_000 }, () => {
  it.each(dialects)("refuses an unexplained link, then accepts it with a reason on %s", async (dialect) => {
    const project = await createProject(dialect)
    const define = (comment: string) => project.define([
      customers,
      "const feedback = table('feedback', {",
      "  id: text('id').primaryKey(),",
      `  customerId: text('customer_id').notNull(),${comment}`,
      "})",
    ], "customers, feedback")
    await define("")
    const result = await project.generate()
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("DATABASE_GENERATE_FOREIGN_KEY_MISSING")
    expect(result.stderr).toContain("server/databases/default/index.ts:6 feedback.customer_id, which looks like a link to customers")
    expect(await project.folders()).toEqual([])
    await define(" // No foreign key: 顧客削除後も履歴を保持する。")
    await expect(project.generate()).resolves.toEqual({ exitCode: 0, stderr: "" })
    expect(await project.folders()).toHaveLength(1)
  })

  it("reads table names, columns and reasons from local constants", async () => {
    const project = await createProject("sqlite")
    const define = (comment: string) => project.define([
      customers,
      "const columns = {",
      `  customerId: text('customer_id'),${comment}`,
      "}",
      "const feedbackName = 'feedback'",
      "const feedback = table(feedbackName, columns)",
    ], "customers, feedback")
    await define("")
    expect((await project.generate()).stderr).toContain("index.ts:5 feedback.customer_id")
    await define(" // No foreign key: keep feedback after customer deletion")
    expect((await project.generate()).exitCode).toBe(0)
  })

  it("resolves constants declared between the factory and its call", async () => {
    const project = await createProject("sqlite")
    await project.define([
      customers,
      "function makeFeedback() { return table('feedback', columns) }",
      "const columns = { customerId: text('customer_id') }",
      "const feedback = makeFeedback()",
    ], "customers, feedback")
    expect((await project.generate()).stderr).toContain("index.ts:5 feedback.customer_id")
  })

  it("checks columns passed to a local factory that shadows a module constant", async () => {
    const project = await createProject("sqlite")
    await project.define([
      customers,
      "const columns = { id: text('id') }",
      "function makeFeedback(columns) { return table('feedback', columns) }",
      "const feedback = makeFeedback({ customerId: text('customer_id') })",
    ], "customers, feedback")
    const result = await project.generate()
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("index.ts:6 feedback.customer_id")
    expect(await project.folders()).toEqual([])
  })

  it("uses the columns in the schema factory when they shadow a module constant", async () => {
    const project = await createProject("sqlite")
    await project.define([
      customers,
      "const columns = { id: text('id') }",
      "function makeFeedback() {",
      "  const columns = { customerId: text('customer_id') }",
      "  return table('feedback', columns)",
      "}",
      "const feedback = makeFeedback()",
    ], "customers, feedback")
    expect((await project.generate()).stderr).toContain("index.ts:6 feedback.customer_id")
  })

  it("accepts foreign keys, primary keys, external ids, and reasons in comments", async () => {
    const project = await createProject("sqlite")
    await project.define([
      customers,
      "const orders = table('orders', { customerId: text('customer_id').references(() => customers.id) })",
      "const profiles = table('profiles', { customerId: text('customer_id').primaryKey() })",
      "const members = table('members', {",
      "  customerId: text('customer_id').references(() => customers.id),",
      "  role: text('role'),",
      "}, t => [primaryKey({ columns: [t.customerId, t.role] })])",
      "const prices = table('prices', { stripePriceId: text('stripe_price_id'), ownerId: text('owner_id') })",
      "const audits = table('audits', {",
      "  // No foreign key: an audit outlives",
      "  // its customer.",
      "  customerId: text('customer_id'),",
      "  /** No foreign key because the order can come from another shop. */",
      "  orderId: text('order_id'),",
      "})",
    ], "customers, orders, profiles, members, prices, audits")
    await expect(project.generate()).resolves.toEqual({ exitCode: 0, stderr: "" })
    expect(await project.folders()).toHaveLength(1)
  })

  it("refuses a comment that gives no reason for that column", async () => {
    const project = await createProject("sqlite")
    await project.define([
      customers,
      "const orders = table('orders', {",
      "  // The customer who paid.",
      "  customerId: text('customer_id'),",
      "})",
      "const notes = table('notes', {",
      "  // No foreign key",
      "  customerId: text('customer_id'),",
      "})",
      "const members = table('members', {",
      "  customerId: text('customer_id'), // No foreign key: a member outlives its customer.",
      "  orderId: text('order_id'),",
      "}, t => [primaryKey({ columns: [t.customerId, t.orderId] })])",
    ], "customers, orders, notes, members")
    const { stderr } = await project.generate()
    expect(stderr.match(/\w+\.\w+(?=, which looks like)/g)?.sort()).toEqual(["members.order_id", "notes.customer_id", "orders.customer_id"])
  })

  it.each(dialects)("leaves tables of an earlier migration alone on %s", async (dialect) => {
    const project = await createProject(dialect)
    const feedback = (columns: string) => `const feedback = table('feedback', { id: text('id').primaryKey(), customerId: text('customer_id'), ${columns} })`
    await project.define([feedback("")], "feedback")
    await expect(project.generate()).resolves.toMatchObject({ exitCode: 0 })
    await project.define([customers, feedback("topic: text('topic').unique()")], "customers, feedback")
    await expect(project.generate()).resolves.toEqual({ exitCode: 0, stderr: "" })
    const orders = "const orders = table('orders', { customerId: text('customer_id') })"
    await project.define([customers, feedback("topic: text('topic').unique()"), orders], "customers, feedback, orders")
    const result = await project.generate()
    expect(result.stderr).toContain("orders.customer_id, which looks like a link to customers")
    expect(result.stderr).not.toContain("feedback.customer_id")
    expect(await project.folders()).toHaveLength(2)
  })

  it("checks aliased builders for links to another table with the same suffix", async () => {
    const project = await createProject("sqlite")
    await project.define([
      "const makeTable = table",
      "const catalog = table('catalog_items', { id: text('id').primaryKey() })",
      "const orders = makeTable('order_items', { itemId: text('item_id') })",
    ], "catalog, orders")
    expect((await project.generate()).stderr).toContain("order_items.item_id, which looks like a link to catalog_items")
  })

  it("checks links to plural table names whose singular ends in se", async () => {
    const project = await createProject("sqlite")
    await project.define([
      "const courses = table('courses', { id: text('id').primaryKey() })",
      "const purchases = table('purchases', { id: text('id').primaryKey() })",
      "const notes = table('notes', { courseId: text('course_id'), purchaseId: text('purchase_id') })",
    ], "courses, purchases, notes")
    const result = await project.generate()
    expect(result.stderr).toContain("notes.course_id")
    expect(result.stderr).toContain("notes.purchase_id")
  })

  it("checks each column separately through an exact schema alias", async () => {
    const alias: Record<string, string> = {}
    const project = await createProject("sqlite", { alias })
    alias["#db-schema"] = join(project.rootDir, "schema.ts")
    await project.write("schema.ts", [
      `export ${customers}`,
      "export const orders = table('orders', { id: text('id').primaryKey() })",
      "export const notes = table('notes', {",
      "  customerId: text('customer_id'), orderId: text('order_id'), // No foreign key: orders are external.",
      "})",
    ])
    await project.define(["import * as schema from '#db-schema'"], "...schema")
    const result = await project.generate()
    expect(result.stderr).toContain("schema.ts:5 notes.customer_id")
    expect(result.stderr).not.toContain("notes.order_id")
  })

  it("stops publication when another migration appeared during generation", async () => {
    let concurrent = ""
    const project = await createProject("sqlite", { beforeSpawn: async () => {
      await writeProjectFile(join(concurrent, "migration.sql"), "CREATE TABLE other (id TEXT);")
    } })
    concurrent = join(project.migrations, "20990101000000_other")
    await project.define([customers], "customers")
    await expect(project.generate()).rejects.toThrow("Migration folders changed")
    expect(await project.folders()).toEqual(["20990101000000_other"])
  })

  it("leaves a concurrent migration alone when generation writes nothing", async () => {
    let concurrent = ""
    const project = await createProject("sqlite", { beforeSpawn: async () => {
      if (!concurrent) return
      await writeProjectFile(join(concurrent, "migration.sql"), "CREATE TABLE other (id TEXT);")
      await writeProjectFile(join(concurrent, "snapshot.json"), "{}")
    } })
    await project.define([customers], "customers")
    expect((await project.generate()).exitCode).toBe(0)
    concurrent = join(project.migrations, "20990101000000_other")
    expect((await project.generate()).exitCode).toBe(0)
    expect(await readFile(join(concurrent, "snapshot.json"), "utf8")).toBe("{}")
  })

  it("removes new migrations from earlier databases when a later link fails", async () => {
    const project = await createProject("sqlite")
    await project.define([customers], "customers")
    await project.write("server/databases/second/index.ts", [
      "import { defineDatabase } from '@vite-hub/database'",
      customers,
      "const notes = table('notes', { customerId: text('customer_id') })",
      "export default defineDatabase({ name: 'second', schema: { customers, notes } })",
    ])
    const result = await project.generate()
    expect(result.stderr).toContain("notes.customer_id")
    expect(await project.folders()).toEqual([])
  })

  it.each([
    "export const makeTable = (name, columns) => table(name, columns)",
    "export function makeTable(name, columns) { return table(name, columns) }",
  ])("checks imported columns and the factory %s", async (factory) => {
    const project = await createProject("sqlite")
    await project.write("server/schema/names.ts", ["export const customerColumn = 'customer_id'"])
    await project.write("server/schema/fields.ts", [
      "import { customerColumn } from './names'",
      "export const columns = { customer: text(customerColumn) }",
      factory,
    ])
    await project.define([
      "import { columns, makeTable } from '../../schema/fields'",
      customers,
      "const feedback = makeTable('feedback', { customerId: text('customer_id') })",
      "const orders = table('orders', columns)",
    ], "customers, feedback, orders")
    const result = await project.generate()
    expect(result.stderr).toContain("server/databases/default/index.ts:5 feedback.customer_id")
    expect(result.stderr).toContain("server/schema/fields.ts:3 orders.customer_id")
  })

  it("keeps reasons separate for distinct SQL names with the same normalized name", async () => {
    const project = await createProject("sqlite")
    await project.define([
      customers,
      "const feedback = table('feedback', {",
      "  first: text('customer_id'),",
      "  second: text('customerId'), // No foreign key: external customer",
      "})",
    ], "customers, feedback")
    const result = await project.generate()
    expect(result.stderr).toContain("feedback.customer_id")
    expect(result.stderr).not.toContain("feedback.customerId")
  })

  it("follows re-exported builders and default arrow factories", async () => {
    const project = await createProject("sqlite")
    await project.write("server/schema/builders.ts", [
      "export { sqliteTable as makeTable } from 'drizzle-orm/sqlite-core'",
      "export default (name, columns) => table(name, columns)",
    ])
    await project.define([
      "import make, { makeTable } from '../../schema/builders'",
      customers,
      "const feedback = makeTable('feedback', { customer: text('customer_id') })",
      "const orders = make('orders', { customer: text('customer_id') })",
    ], "customers, feedback, orders")
    const { stderr } = await project.generate()
    expect(stderr).toContain("feedback.customer_id")
    expect(stderr).toContain("orders.customer_id")
  })

  it("uses the imported builder's own column name constant", async () => {
    const project = await createProject("sqlite")
    await project.write("server/schema/columns.ts", ["const name = 'customer_id'", "export const field = text(name)"])
    await project.define([
      "import { field } from '../../schema/columns'",
      customers,
      "const feedback = table('feedback', { customer: field.notNull() })",
    ], "customers, feedback")
    expect((await project.generate()).stderr).toContain("feedback.customer_id")
  })

  it("keeps new tables, constraints and reasons separate across Postgres schemas", async () => {
    const project = await createProject("postgresql")
    await project.write("orders.ts", [
      "import { pgSchema } from 'drizzle-orm/pg-core'",
      "const archive = pgSchema('archive')",
      "const archived = archive.table('orders', { customerId: text('customer_id') })",
      "const current = table('orders', { customerId: text('customer_id') /* No foreign key: external */ })",
    ])
    const options = {
      configDir: project.rootDir,
      schemaFiles: [join(project.rootDir, "orders.ts")],
      ddl: [
        { entityType: "tables", name: "customers" },
        { entityType: "columns", schema: "public", table: "orders", name: "customer_id" },
        { entityType: "columns", schema: "archive", table: "orders", name: "customer_id" },
        { entityType: "fks", schema: "public", table: "orders", columns: ["customer_id"] },
      ],
    }
    const check = (sql: string) => findMissingForeignKeys({ ...options, newTables: tablesCreatedBySql(sql, "postgresql") })
    expect(check('CREATE TABLE "archive"."orders" (customer_id text)')).toMatchObject([{ column: "customer_id", line: 4 }])
    expect(check('CREATE TABLE "orders" (customer_id text)')).toEqual([])
  })

  it("checks namespace members re-exported from local imports", async () => {
    const project = await createProject("sqlite")
    await project.write("server/schema/columns.ts", ["export const columns = { customerId: text('customer_id') }"])
    await project.write("server/schema/index.ts", ["import { columns } from './columns'", "export { columns as feedbackColumns }"])
    await project.define([
      "import * as fields from '../../schema/index'",
      customers,
      "const feedback = table('feedback', fields.feedbackColumns)",
    ], "customers, feedback")
    expect((await project.generate()).stderr).toContain("server/schema/columns.ts:2 feedback.customer_id")
    expect(await project.folders()).toEqual([])
  })

  it("checks imported columns and reads the reason in their source file", async () => {
    const project = await createProject("sqlite")
    const write = (comment: string) => project.write("server/schema/columns.ts", [
      "export const feedbackColumns = {",
      `  customerId: text('customer_id'),${comment}`,
      "}",
    ])
    await write("")
    await project.write("server/schema/fields.ts", ["export * from './columns'"])
    await project.write("server/schema/index.ts", ["export { feedbackColumns } from './fields'"])
    await project.define([
      "import { feedbackColumns as columns } from '../../schema/index'",
      customers,
      "const feedback = table('feedback', columns)",
      "function registerDefaults() {}",
      "registerDefaults('feedback', { customerId: null })",
    ], "customers, feedback")
    expect((await project.generate()).stderr).toContain("server/schema/columns.ts:3 feedback.customer_id")
    await write(" // No foreign key: feedback survives account deletion.")
    expect((await project.generate()).exitCode).toBe(0)
  })

  it("reads tables that the Definition imports by path or alias", async () => {
    const alias: Record<string, string> = {}
    const project = await createProject("sqlite", { alias })
    alias["~~"] = join(project.migrations, "../../../..")
    await project.write("server/schema/customers.ts", [`export ${customers}`])
    await project.write("server/schema/index.ts", ["export * from './customers'", "export const feedback = table('feedback', { customerId: text('customer_id') })"])
    await writeProjectFile(join(alias["~~"], "server/databases/default/index.ts"), "import { defineDatabase } from '@vite-hub/database'\nimport * as schema from '~~/server/schema'\nexport default defineDatabase({ schema })\n")
    const result = await project.generate()
    expect(result.stderr).toContain("server/schema/index.ts:3 feedback.customer_id")
  })

  it.each([
    ["the Definition imports", "import { workspaceHistorySchema } from '@vite-hub/workspace/blob-database'", "parents, ...workspaceHistorySchema", []],
    ["a package contributes", "", "parents", [{ name: "workspace", definition: { export: "workspaceHistorySchema", module: "@vite-hub/workspace/blob-database" }, plugin: "@vite-hub/workspace/vite" }]],
  ])("does not ask about ViteHub tables that %s", async (_, line, schema, tables) => {
    const project = await createProject("sqlite", { tables })
    await project.define([line, "const parents = table('parents', { id: text('id').primaryKey() })"], schema)
    await expect(project.generate()).resolves.toEqual({ exitCode: 0, stderr: "" })
    const [folder] = await project.folders()
    expect(await readFile(join(project.migrations, folder!, "migration.sql"), "utf8")).toContain("`parent_id` text")
  })
})
