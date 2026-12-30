import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"

import { migratePostgres } from "../src/runtime/migrate-on-start.ts"

import type { PostgresMigrationClient, StartMigration } from "../src/runtime/migrate-on-start.ts"

function migration(name: string, sql: string, when: number): StartMigration {
  return {
    dataLoss: [],
    hash: createHash("sha256").update(sql).digest("hex"),
    name,
    statements: [sql],
    when,
  }
}

function createFakePostgres(initialRows: Array<{ created_at: number, hash: string, id: number, name?: string | null }>, options: { hasTable?: boolean, named?: boolean } = {}) {
  let hasTable = options.hasTable ?? true
  let named = options.named ?? true
  const rows = [...initialRows]
  const executed: string[] = []
  let beginCalls = 0
  let lockCalls = 0

  const runQuery = async (query: string, parameters: Array<number | string> = []): Promise<Array<Record<string, unknown>>> => {
    executed.push(query)
    if (query.includes("pg_try_advisory_xact_lock")) {
      lockCalls++
      return [{ locked: true }]
    }
    if (query.includes("pg_namespace") && query.includes("can_use")) {
      return [{ can_create: true, can_create_schema: true, can_use: true, database: "app", found: true, role: "app" }]
    }
    if (query.includes("to_regclass")) {
      return [{ ledger: hasTable ? "drizzle.__drizzle_migrations" : null }]
    }
    if (query.includes("information_schema.columns")) {
      return named
        ? [{ column_name: "id" }, { column_name: "hash" }, { column_name: "created_at" }, { column_name: "name" }]
        : [{ column_name: "id" }, { column_name: "hash" }, { column_name: "created_at" }]
    }
    if (/^CREATE TABLE/i.test(query)) {
      hasTable = true
      named = true
      return []
    }
    if (/^ALTER TABLE/i.test(query)) {
      named = true
      return []
    }
    if (/^UPDATE/i.test(query) && query.includes("__drizzle_migrations")) {
      const target = rows.find(row => row.id === parameters[1])
      if (target) target.name = String(parameters[0])
      return []
    }
    if (/^insert into/i.test(query) && query.includes("__drizzle_migrations")) {
      rows.push({
        created_at: Number(parameters[1]),
        hash: String(parameters[0]),
        id: rows.length + 1,
        name: String(parameters[2]),
      })
      return []
    }
    if (query.toLowerCase().includes("from \"drizzle\".\"__drizzle_migrations\"")) {
      if (!hasTable) throw Object.assign(new Error('relation "drizzle.__drizzle_migrations" does not exist'), { code: "42P01" })
      if (!named && query.toLowerCase().includes("name")) throw Object.assign(new Error('column "name" does not exist'), { code: "42703" })
      return rows.map(row => ({ ...row }))
    }
    return []
  }

  const client: PostgresMigrationClient = {
    begin: async (run) => {
      beginCalls++
      return await run({ unsafe: runQuery })
    },
    unsafe: runQuery,
  }

  return {
    client,
    stats: () => ({ beginCalls, executed: [...executed], lockCalls, rows: [...rows] }),
  }
}

describe("migratePostgres lock-free fast path", () => {
  it("runs a single lock-free SELECT when 0 migrations are pending", async () => {
    const first = migration("0001_init", "CREATE TABLE items (id int);", 1000)
    const pg = createFakePostgres([{ created_at: 1000, hash: first.hash, id: 1, name: first.name }])

    const applied = await migratePostgres([{ client: pg.client, database: { migrations: [first], name: "default" } }])

    expect(applied).toEqual([])
    expect(pg.stats().beginCalls).toBe(0)
    expect(pg.stats().lockCalls).toBe(0)
    expect(pg.stats().executed).toEqual(['select hash, name from "drizzle"."__drizzle_migrations"'])
  })

  it("falls back to the locked path when a new migration is pending", async () => {
    const first = migration("0001_init", "CREATE TABLE items (id int);", 1000)
    const second = migration("0002_notes", "CREATE TABLE notes (id int);", 2000)
    const pg = createFakePostgres([{ created_at: 1000, hash: first.hash, id: 1, name: first.name }])

    const applied = await migratePostgres([{ client: pg.client, database: { migrations: [first, second], name: "default" } }])

    expect(applied).toEqual(["0002_notes"])
    expect(pg.stats().beginCalls).toBe(1)
    expect(pg.stats().lockCalls).toBe(1)
  })

  it("falls back to the locked path when a recorded hash mismatches or the ledger lacks a name column", async () => {
    const first = migration("0001_init", "CREATE TABLE items (id int);", 1000)
    const mismatched = createFakePostgres([{ created_at: 1000, hash: "other-hash", id: 1, name: first.name }])
    await migratePostgres([{ client: mismatched.client, database: { migrations: [first], name: "default" } }])
    expect(mismatched.stats().beginCalls).toBe(1)
    expect(mismatched.stats().lockCalls).toBe(1)

    const legacy = createFakePostgres([{ created_at: 1000, hash: first.hash, id: 1 }], { named: false })
    await migratePostgres([{ client: legacy.client, database: { migrations: [first], name: "default" } }])
    expect(legacy.stats().beginCalls).toBe(1)
    expect(legacy.stats().lockCalls).toBe(1)
    expect(legacy.stats().rows[0]?.name).toBe("0001_init")
  })
})
