import { useDatabase } from "@vite-hub/database"
import { pgTable, text } from "drizzle-orm/pg-core"
import { sqliteTable, text as sqliteText } from "drizzle-orm/sqlite-core"
import { describe, expectTypeOf, it } from "vitest"

import type { DatabaseSeed, DatabaseTransaction, PostgresTransaction, RuntimeDrizzleDatabase, RuntimePostgresDatabase, SqliteTransaction } from "@vite-hub/database"

const ledgerSchema = {
  entries: pgTable("entries", { id: text("id").primaryKey() }),
}

const notesSchema = {
  notes: sqliteTable("notes", { id: sqliteText("id").primaryKey() }),
}

declare module "@vite-hub/database" {
  interface DatabaseRegistry {
    ledger: {
      dialect: "postgresql"
      schema: typeof ledgerSchema
    }
    notes: {
      dialect: "sqlite"
      schema: typeof notesSchema
    }
  }
}

declare const db: RuntimePostgresDatabase<typeof ledgerSchema>

type Entry = { id: string }

describe("db.transaction()", () => {
  it("types the rows of tx.$query() in an inferred callback", async () => {
    const rows = await db.transaction(async tx => await tx.$query<Entry>("select id from entries where id = $1", ["a"]))
    expectTypeOf(rows).toEqualTypeOf<Entry[]>()
  })

  it("returns objects without a row type", async () => {
    const rows = await db.transaction(async tx => await tx.$query("select 1"))
    expectTypeOf(rows).toEqualTypeOf<Record<string, unknown>[]>()
  })

  it("takes a callback whose tx type the app names", async () => {
    type Tx = DatabaseTransaction<"ledger">
    async function save(tx: Tx): Promise<Entry[]> {
      await tx.insert(ledgerSchema.entries).values({ id: "a" })
      return await tx.$query<Entry>("select id from entries")
    }
    expectTypeOf(await useDatabase("ledger").db.transaction(save)).toEqualTypeOf<Entry[]>()
    expectTypeOf(await useDatabase("ledger").db.transaction(async tx => await tx.transaction(save))).toEqualTypeOf<Entry[]>()
  })

  it("gives the tx of the Database when the app reads it from the method", () => {
    type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
    expectTypeOf<Tx>().toEqualTypeOf<PostgresTransaction<RuntimePostgresDatabase<typeof ledgerSchema>["_"]["relations"]>>()
    expectTypeOf<Tx["$query"]>().toBeFunction()
    expectTypeOf<DatabaseTransaction<"ledger">>().toEqualTypeOf<PostgresTransaction<RuntimePostgresDatabase<typeof ledgerSchema>["_"]["relations"]>>()
  })

  it("types the rows of db.$query()", async () => {
    expectTypeOf(await db.$query<Entry>("select id from entries")).toEqualTypeOf<Entry[]>()
  })

  it("does not expose the server's db.$query() in a Postgres seed", () => {
    type Seed = Parameters<DatabaseSeed<"ledger">>[0]["db"]
    expectTypeOf<Seed>().not.toHaveProperty("$query")
    expectTypeOf<Parameters<Parameters<Seed["transaction"]>[0]>[0]>().not.toHaveProperty("$query")
  })
})

describe("db.transaction() on SQLite", () => {
  it("names the tx of a SQLite Database, with tx.$query()", async () => {
    type Tx = DatabaseTransaction<"notes">
    expectTypeOf<Tx>().toEqualTypeOf<SqliteTransaction<RuntimeDrizzleDatabase<typeof notesSchema>["_"]["relations"]>>()
    async function save(tx: Tx): Promise<Entry[]> {
      await tx.insert(notesSchema.notes).values({ id: "a" })
      return await tx.$query<Entry>("select id from notes where id = ?", ["a"])
    }
    expectTypeOf(await useDatabase("notes").db.transaction(save)).toEqualTypeOf<Entry[]>()
    expectTypeOf(await useDatabase("notes").db.transaction(async tx => await tx.transaction(save))).toEqualTypeOf<Entry[]>()
  })

  it("does not expose $query() on the SQLite seed database or its transactions", () => {
    type Seed = Parameters<DatabaseSeed<"notes">>[0]["db"]
    type SeedTx = Parameters<Parameters<Seed["transaction"]>[0]>[0]
    expectTypeOf<Seed>().not.toHaveProperty("$query")
    expectTypeOf<SeedTx>().not.toHaveProperty("$query")
    expectTypeOf<Parameters<Parameters<SeedTx["transaction"]>[0]>[0]>().not.toHaveProperty("$query")
  })
})
