import { readdir } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { createProject, runCli } from "./support/content-cms.ts"

const handWritten = "server/databases/default/migrations/20260101000000_notes/migration.sql"

const files = {
  "package.json": JSON.stringify({ name: "auth-postgres-migrate", private: true, type: "module" }),
  "server/auth.ts": "import { defineAuth } from 'vite-hub/auth'\nimport { authDatabase } from 'vite-hub/auth/database'\nexport default defineAuth({ database: authDatabase() })\n",
  [handWritten]: "CREATE TABLE notes (id text PRIMARY KEY);\n",
}

describe("Auth tables in a Postgres default Database without a Definition", { timeout: 300_000 }, () => {
  it("generates and migrates the Postgres Auth tables after hand-written migrations", async () => {
    const root = await createProject(files)
    const plugins = vitehub({ auth: true, database: { dialect: "postgresql", driver: "pglite" }, host: "node" })
    const generate = await runCli(root, plugins, ["database", "generate"])
    expect(generate.exitCode, generate.stderr).toBe(0)
    const migrations = await readdir(join(root, "server/databases/default/migrations"))
    expect(migrations).toEqual(["20260101000000_notes", expect.stringMatching(/^\d{14}_/)])
    const migrate = await runCli(root, plugins, ["database", "migrate"])
    expect(migrate.exitCode, migrate.stderr).toBe(0)
    const { PGlite } = await import("@electric-sql/pglite")
    const database = new PGlite(join(root, ".vitehub/data/database/pglite"))
    try {
      const { rows } = await database.query<{ table_name: string, data_type: string }>("SELECT table_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'created_at' AND table_name IN ('user', 'session')")
      expect(rows).toEqual(expect.arrayContaining([{ table_name: "user", data_type: "timestamp without time zone" }, { table_name: "session", data_type: "timestamp without time zone" }]))
      const tables = await database.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
      expect(tables.rows.map(row => row.table_name)).toEqual(expect.arrayContaining(["notes", "user", "session", "account", "verification"]))
    }
    finally {
      await database.close()
    }
  })
})
