import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { PGlite } from "@electric-sql/pglite"
import { defineRelations, eq } from "drizzle-orm"
import { index, integer, pgTable, snakeCase, text } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/pglite"
import { afterEach, describe, expect, it } from "vitest"

import { resolveDBViteConfig } from "../src/config.ts"
import { defineDatabase } from "../src/definition.ts"
import { writeGeneratedDatabaseArtifacts } from "../src/internal/generated.ts"
import { applyDatabaseCasing } from "../src/runtime/casing.ts"

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function generateMigration(dialect: "postgresql" | "sqlite", definition: string[]) {
  const rootDir = await mkdtemp(join(import.meta.dirname, ".casing-"))
  tempDirs.push(rootDir)
  await mkdir(join(rootDir, "server/databases"), { recursive: true })
  await writeFile(join(rootDir, "server/databases/default.ts"), ["import { defineDatabase } from '@vite-hub/database'", ...definition, ""].join("\n"))
  const config = resolveDBViteConfig(undefined, rootDir)!
  await writeGeneratedDatabaseArtifacts(config)
  await execFileAsync(process.execPath, [join(import.meta.dirname, "../node_modules/drizzle-kit/bin.js"), "generate", "--config", config.generatedDrizzleConfigFile], { cwd: rootDir })
  const migrationsDir = join(rootDir, "server/databases/default/migrations")
  const [migration] = await readdir(migrationsDir)
  expect(dialect === "postgresql" ? config.databases.default?.dialect : "sqlite").toBe(dialect)
  return readFile(join(migrationsDir, migration!, "migration.sql"), "utf8")
}

describe("defineDatabase() casing", () => {
  it("generates snake_case columns for plain Postgres tables, and keeps explicit names", async () => {
    const sql = await generateMigration("postgresql", [
      "import { camelCase, index, integer, pgTable, text } from 'drizzle-orm/pg-core'",
      "const users = pgTable('users', { id: integer().primaryKey(), displayName: text().notNull(), legacyId: text('legacyId') })",
      "const posts = pgTable('posts', { id: integer().primaryKey(), authorId: integer().references(() => users.id), createdAt: text() }, table => [index('posts_author_idx').on(table.authorId)])",
      "const events = camelCase.table('events', { event_kind: text() })",
      "export default defineDatabase({ dialect: 'postgresql', casing: 'snake_case', schema: { users, posts, events } })",
    ])

    expect(sql).toContain("\"display_name\" text NOT NULL")
    expect(sql).toContain("\"legacyId\" text")
    expect(sql).toContain("\"author_id\" integer")
    expect(sql).toContain("\"created_at\" text")
    expect(sql).toContain("\"eventKind\" text")
    expect(sql).toMatch(/CREATE INDEX "posts_author_idx" ON "posts" \("author_id"\)/)
    expect(sql).toMatch(/FOREIGN KEY \("author_id"\) REFERENCES "users"\("id"\)/)
    expect(sql).not.toMatch(/"displayName"|"authorId"|"createdAt"/)
  }, 60_000)

  it("generates snake_case columns for plain SQLite tables", async () => {
    const sql = await generateMigration("sqlite", [
      "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      "const notes = sqliteTable('notes', { id: integer().primaryKey(), authorName: text().notNull().unique() })",
      "export default defineDatabase({ casing: 'snake_case', schema: { notes } })",
    ])

    expect(sql).toContain("`author_name` text NOT NULL")
    expect(sql).not.toContain("authorName")
  }, 60_000)

  it("queries the renamed columns and returns rows by key", async () => {
    const users = pgTable("users", { id: integer().primaryKey(), displayName: text().notNull() })
    const posts = pgTable("posts", { id: integer().primaryKey(), authorId: integer().notNull(), postTitle: text() }, table => [index().on(table.authorId)])
    const schema = applyDatabaseCasing("snake_case", { posts, users })
    const client = new PGlite()
    try {
      await client.exec("CREATE TABLE users (id integer PRIMARY KEY, display_name text NOT NULL); CREATE TABLE posts (id integer PRIMARY KEY, author_id integer NOT NULL, post_title text);")
      const relations = defineRelations(schema, r => ({ users: { posts: r.many.posts({ from: r.users.id, to: r.posts.authorId }) } }))
      const db = drizzle({ client, relations })
      await db.insert(users).values({ displayName: "Ada", id: 1 })
      await db.insert(posts).values({ authorId: 1, id: 1, postTitle: "Notes" })

      expect(await db.select().from(users).where(eq(users.displayName, "Ada"))).toEqual([{ displayName: "Ada", id: 1 }])
      expect(await db.query.users.findMany({ with: { posts: true } })).toEqual([{ displayName: "Ada", id: 1, posts: [{ authorId: 1, id: 1, postTitle: "Notes" }] }])
    }
    finally {
      await client.close()
    }
  })

  it("keeps a table that sets its own casing, and renames once", () => {
    const declared = snakeCase.table("declared", { userId: text() })
    const plain = pgTable("plain", { userId: text() })
    applyDatabaseCasing("snake_case", { declared, plain })
    applyDatabaseCasing("camelCase", { declared, plain })

    expect([declared.userId.name, plain.userId.name]).toEqual(["user_id", "user_id"])
  })

  it("keeps the casing on the Definition and rejects other values", () => {
    expect(defineDatabase({ casing: "snake_case", dialect: "postgresql", schema: {} }).casing).toBe("snake_case")
    expect(defineDatabase({ casing: "camelCase", schema: {} }).casing).toBe("camelCase")
    expect(() => defineDatabase({ casing: "kebab-case" as "snake_case", schema: {} })).toThrow(expect.objectContaining({ name: "DATABASE_INVALID_CASING" }))
  })
})
