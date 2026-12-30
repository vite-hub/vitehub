import { PGlite } from "@electric-sql/pglite"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { protectSupabaseTables } from "../src/internal/supabase-tables.ts"
import { migratePostgres, toPgliteMigrationClient } from "../src/runtime/migrate-on-start.ts"

let db: PGlite

beforeEach(async () => {
  db = new PGlite()
})
afterEach(() => db.close())

async function rowSecurity() {
  const { rows } = await db.query<{ name: string, protected: boolean }>("select relname as name, relrowsecurity as protected from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'")
  return Object.fromEntries(rows.map(row => [row.name, row.protected]))
}

const migration = (name: string, statement: string, noTransaction?: true) => ({ dataLoss: [], hash: name, name, ...noTransaction && { noTransaction }, statements: [statement], when: 1_700_000_000_000 + Number(name) * 1000 })

describe("Supabase table protection", () => {
  it("turns on row level security for ViteHub's tables only", async () => {
    await db.exec("create role anon; create role authenticated; create table vitehub_old (id int)")
    await db.exec(protectSupabaseTables)
    await db.exec(protectSupabaseTables)
    await db.exec("create table vitehub_new (id int); create table notes (id int)")
    expect(await rowSecurity()).toEqual({ notes: false, vitehub_new: true, vitehub_old: true })
  })

  it.each([undefined, true] as const)("protects what a migration creates and leaves other tables alone (no transaction: %s)", async (noTransaction) => {
    await db.exec("create role anon; create role authenticated; create table existing (id int)")
    const migrations = [migration("1", "create table account (id int)"), migration("2", "alter table existing add column name text", noTransaction), migration("3", "create view names as select name from existing")]
    await migratePostgres([{ client: toPgliteMigrationClient(db), createSchema: true, database: { migrations, name: "default", supabase: true }, key: "test" }], { log: () => {} })
    await db.exec("create table later (id int)")
    expect(await rowSecurity()).toEqual({ account: true, existing: false, later: false })
    expect((await db.query("select reloptions from pg_class where relname = 'names'")).rows).toEqual([{ reloptions: ["security_invoker=true"] }])
  })

  it("does nothing on a Postgres server without Supabase's roles", async () => {
    await db.exec(protectSupabaseTables)
    expect((await db.query("select from pg_event_trigger")).rows).toEqual([])
  })
})
