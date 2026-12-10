import { readdir } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { createProject, runCli } from "./support/content-cms.ts"

const handWritten = "server/databases/default/migrations/20260101000000_notes/migration.sql"

const files = {
  "package.json": JSON.stringify({ name: "agent-postgres-migrate", private: true, type: "module" }),
  "server/agents/helper.ts": "import { defineAgent } from 'vite-hub/agent'\nexport default defineAgent({ driver: { run: () => 'ok' } })\n",
  [handWritten]: "CREATE TABLE notes (id text PRIMARY KEY);\n",
}

describe("Agent tables in a Postgres default Database without a Definition", { timeout: 300_000 }, () => {
  it("does not generate duplicate Agent tables from SQL-only history", async () => {
    const root = await createProject({ ...files, [handWritten]: `${files[handWritten]}CREATE TABLE "public"."vitehub_agent_chat_stream_chunks" (stream bigint, position integer, data text);\n` })
    const plugins = vitehub({ agent: true, database: { dialect: "postgresql", driver: "pglite" }, host: "node" })
    const migrate = await runCli(root, plugins, ["database", "migrate"])
    expect(migrate.exitCode, migrate.stderr).toBe(0)
    const generate = await runCli(root, plugins, ["database", "generate"])
    expect(generate.exitCode, generate.stderr).toBe(1)
    expect(generate.stderr).toContain("SQL-only migrations create contributed tables not recorded in the schema snapshot: vitehub_agent_chat_stream_chunks")
    expect(generate.stderr).toContain("vitehub database generate --custom --schema-snapshot --name baseline")
    expect(await readdir(join(root, "server/databases/default/migrations"))).toEqual(["20260101000000_notes"])
  })

  it("generates and migrates the Agent journal tables after hand-written migrations", async () => {
    const root = await createProject(files)
    const plugins = vitehub({ agent: true, database: { dialect: "postgresql", driver: "pglite" }, host: "node" })
    const generate = await runCli(root, plugins, ["database", "generate"])
    expect(generate.exitCode, generate.stderr).toBe(0)
    expect((await readdir(join(root, "server/databases/default/migrations"))).sort()).toEqual(["20260101000000_notes", expect.stringMatching(/^\d{14}_/)])
    const migrate = await runCli(root, plugins, ["database", "migrate"])
    expect(migrate.exitCode, migrate.stderr).toBe(0)
    const { PGlite } = await import("@electric-sql/pglite")
    const database = new PGlite(join(root, ".vitehub/data/database/pglite"))
    try {
      const { rows } = await database.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
      expect(rows.map(row => row.table_name)).toEqual(expect.arrayContaining(["notes", "vitehub_agent_invocations", "vitehub_default_agent_invocations", "vitehub_default_agent_invocations_observations"]))
    }
    finally {
      await database.close()
    }
  })
})
