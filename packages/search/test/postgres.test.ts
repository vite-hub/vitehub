import { readFileSync } from "node:fs"

import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { toMigrationSql } from "../../database/src/internal/contributed-migrations.ts"
import { defineSearch, useSearch } from "../src/index.ts"
import { installSearch, testSearch } from "../src/runtime.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const schema = `vitehub_search_test_${process.pid}`

describe.skipIf(!url)("search on a Postgres server", () => {
  const admin = url ? postgres(url, { max: 1, onnotice: () => {} }) : undefined
  const client = url ? postgres(url, { connection: { search_path: schema }, max: 4, onnotice: () => {} }) : undefined

  beforeAll(async () => {
    await admin!.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema}`)
    const file = readFileSync(new URL("../migrations/0001_search.postgresql.sql", import.meta.url), "utf8")
    for (const statement of toMigrationSql(file).split("--> statement-breakpoint").map(part => part.trim()).filter(Boolean)) await client!.unsafe(statement)
    installSearch({ indexes: { notes: defineSearch({ fields: ["title"], rows: async () => [] }) }, useDatabase: () => drizzle({ client: client! }) })
  })

  afterAll(async () => {
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await client?.end()
    await admin?.end()
  })

  it("lets two transactions write the same id at the same time, and keeps the last one", async () => {
    const db = drizzle({ client: client! })
    for (const [id, existing] of [["first", false], ["again", true]] as const) {
      if (existing) await db.transaction(async tx => {
        for (const statement of useSearch("notes").put({ id, title: "Old title" }, { transaction: tx })) await statement
      })
      let firstWrote: () => void = () => {}
      const wrote = new Promise<void>((resolve) => {
        firstWrote = resolve
      })
      const first = db.transaction(async (tx) => {
        for (const statement of useSearch("notes").put({ id, title: "First title" }, { transaction: tx })) await statement
        firstWrote()
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      await wrote
      const second = db.transaction(async (tx) => {
        for (const statement of useSearch("notes").put({ id, title: "Second title" }, { transaction: tx })) await statement
      })
      expect(await Promise.allSettled([first, second])).toEqual([{ status: "fulfilled", value: undefined }, { status: "fulfilled", value: undefined }])
      expect((await testSearch("notes", "second"))[1]?.map(row => row.id)).toContain(id)
      expect((await testSearch("notes", "first"))[1]?.map(row => row.id)).not.toContain(id)
    }
  })
})
