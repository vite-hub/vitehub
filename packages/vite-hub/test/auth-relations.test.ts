import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { createClient } from "@libsql/client"
import { runViteHubCli } from "@vite-hub/cli"
import { drizzle } from "drizzle-orm/libsql"
import { createServer, resolveConfig, type InlineConfig } from "vite"
import { afterEach, describe, expect, it } from "vitest"

import { vitehub } from "vite-hub"

import type { hubDatabase } from "@vite-hub/database/vite"
import type { AnyRelations } from "drizzle-orm"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

const databaseDefinition = `import { defineRelationsPart } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { defineDatabase } from "vite-hub/database"

const { user } = authSqliteSchema
export const order = sqliteTable("order", {
  id: integer("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
})

export default defineDatabase({
  schema: { order },
  relations: defineRelationsPart({ order, user }, r => ({
    order: { user: r.one.user({ from: r.order.userId, to: r.user.id }) },
    user: { orders: r.many.order() },
  })),
})
`

const uuidDatabaseDefinition = `import { defineRelationsPart } from "drizzle-orm"
import { integer, pgTable, uuid } from "drizzle-orm/pg-core"
import { authPostgresSchema } from "vite-hub/auth/schema"
import { defineDatabase } from "vite-hub/database"

const { user } = authPostgresSchema
export const order = pgTable("order", {
  id: integer("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
})

export default defineDatabase({
  dialect: "postgresql",
  schema: { order },
  relations: defineRelationsPart({ order, user }, r => ({
    order: { user: r.one.user({ from: r.order.userId, to: r.user.id }) },
    user: { orders: r.many.order() },
  })),
})
`

function authDefinition(options: string[]) {
  return `import { admin } from "better-auth/plugins"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
export default defineAuth({ database: authDatabase(), emailAndPassword: { enabled: true }, ${options.join(", ")} })
`
}

async function createProject(auth: string, database = databaseDefinition) {
  const root = await mkdtemp(join(import.meta.dirname, ".auth-relations-"))
  roots.push(root)
  const files = { "package.json": JSON.stringify({ private: true, type: "module" }), "server/auth.ts": auth, "server/databases/default.ts": database }
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true })
    await writeFile(join(root, file), content)
  }
  return root
}

function viteConfig(root: string): InlineConfig {
  return { appType: "custom", configFile: false, logLevel: "silent", plugins: vitehub({ host: "node", env: false }), root, server: { watch: null } }
}

async function generate(root: string) {
  let output = ""
  const exitCode = await runViteHubCli({
    args: ["database", "generate"],
    cwd: root,
    loadConfig: async (directory, command) => {
      const config = await resolveConfig(viteConfig(directory), command)
      const database = config.plugins.find(plugin => plugin.name === "@vite-hub/database/vite")
      await (database?.api as ReturnType<typeof hubDatabase>["api"] | undefined)?.refresh()
      return { ...config, vitehubConfigResolved: true }
    },
    stderr: { write: chunk => (output += String(chunk), true) },
    stdout: { write: chunk => (output += String(chunk), true) },
  })
  return { exitCode, output }
}

const admin = "plugins: [admin()]"
const language = "user: { additionalFields: { language: { type: \"string\", required: false } } }"

describe("a relation from an app table to the Auth user table", () => {
  it("generates a Postgres relation to the contributed UUID user table with the Admin columns", async () => {
    const root = await createProject(authDefinition([admin, 'advanced: { database: { generateId: "uuid" } }']), uuidDatabaseDefinition)
    const generated = await generate(root)
    expect(generated.exitCode, generated.output).toBe(0)

    const migrations = join(root, "server/databases/default/migrations")
    const [folder] = await readdir(migrations)
    const sql = await readFile(join(migrations, folder!, "migration.sql"), "utf8")
    expect(sql).toMatch(/CREATE TABLE "user" \([^;]*"id" uuid PRIMARY KEY DEFAULT gen_random_uuid\(\)[^;]*"role" text/)
    expect(sql).toMatch(/CREATE TABLE "order" \([^;]*"user_id" uuid NOT NULL/)
    expect(sql).toMatch(/ALTER TABLE "order" [^;]*FOREIGN KEY \("user_id"\) REFERENCES "user"\("id"\)/)
  }, 120_000)

  it("loads the same Auth tables in a clean Nuxt production build with separate Vite and source roots", async () => {
    const root = await createProject(authDefinition([admin, language]))
    const files = {
      "nuxt.config.ts": `export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  srcDir: "app/",
  vite: { root: ${JSON.stringify(root)} },
  vitehub: { auth: true, database: true, env: false, host: "node" },
  nitro: { preset: "node-server", entry: "./server/entry.ts" },
})`,
      "app/app.vue": "<template><div>Orders</div></template>",
      "server/entry.ts": `import { useNitroApp } from "nitro/app"
export default { fetch: useNitroApp().fetch }`,
      "server/api/orders.get.ts": `import { defineHandler } from "nitro"
import { db } from "vite-hub/database"
export default defineHandler(() => db.query.order.findMany({ with: { user: true } }))`,
      "probe.mjs": `import assert from "node:assert/strict"
import server from "./.output/server/index.mjs"
const response = await server.fetch(new Request("http://localhost/api/orders"))
assert.equal(response.status, 200, await response.clone().text())
assert.deepEqual(await response.json(), [])`,
    }
    for (const [file, content] of Object.entries(files)) {
      await mkdir(join(root, file, ".."), { recursive: true })
      await writeFile(join(root, file), content)
    }

    let output = ""
    const exitCode = await runViteHubCli({
      args: ["database", "generate"],
      cwd: root,
      stderr: { write: chunk => (output += String(chunk), true) },
      stdout: { write: chunk => (output += String(chunk), true) },
    })
    expect(exitCode, output).toBe(0)
    for (const dir of [".vitehub", "app/.vitehub", ".nuxt"]) await rm(join(root, dir), { force: true, recursive: true })

    const { build, loadNuxt } = await import("nuxt")
    const nuxt = await loadNuxt({ cwd: root, overrides: { dev: false, logLevel: "silent" } })
    try {
      await build(nuxt)
    }
    finally {
      await nuxt.close()
    }

    await promisify(execFile)(process.execPath, ["probe.mjs"], { cwd: root, timeout: 15_000 })
  }, 240_000)

  it.each([
    ["admin()", [admin], { role: "user" }],
    ["additionalFields", [language], { language: "en" }],
    ["admin() and additionalFields", [admin, language], { language: "en", role: "user" }],
    ["the core tables", [], {}],
  ])("generates and reads the user of an order with %s", async (_, options, columns) => {
    const root = await createProject(authDefinition(options))
    const generated = await generate(root)
    expect(generated.exitCode, generated.output).toBe(0)

    const migrations = join(root, "server/databases/default/migrations")
    const [folder] = await readdir(migrations)
    const client = createClient({ url: `file:${join(root, "app.db")}` })
    const server = await createServer(viteConfig(root))
    try {
      for (const statement of (await readFile(join(migrations, folder!, "migration.sql"), "utf8")).split("--> statement-breakpoint")) await client.execute(statement)
      const names = Object.keys(columns)
      await client.execute({
        sql: `insert into user (id, name, email, email_verified, created_at, updated_at${names.map(name => `, ${name}`).join("")}) values ('u1', 'Ada', 'ada@example.com', 0, 0, 0${names.map(() => ", ?").join("")})`,
        args: Object.values(columns),
      })
      await client.execute("insert into \"order\" (id, user_id) values (1, 'u1')")

      const { relations } = await server.ssrLoadModule("#vitehub/database/schema") as { relations: AnyRelations }
      const db = drizzle({ client, relations })
      const orders = Reflect.get(db.query, "order") as { findMany: (config: unknown) => Promise<unknown> }
      await expect(orders.findMany({ with: { user: true } })).resolves.toEqual([
        { id: 1, user: expect.objectContaining({ email: "ada@example.com", id: "u1", ...columns }), userId: "u1" },
      ])
    }
    finally {
      await server.close()
      client.close()
    }
  }, 120_000)
})
