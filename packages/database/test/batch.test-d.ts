import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expectTypeOf, it } from "vitest"

import { withSqliteBatch } from "../src/index.ts"

import type { BatchItem } from "drizzle-orm/batch"
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3"
import type { RuntimeDrizzleDatabase } from "../src/index.ts"

const events = sqliteTable("events", { name: text("name").notNull() })
declare const sqlite: BetterSQLite3Database
declare const db: RuntimeDrizzleDatabase<{ events: typeof events }>

describe("db.batch()", () => {
  it("adds typed batches to better-sqlite3 and leaves async drivers to their own batch", async () => {
    const local = withSqliteBatch(sqlite)
    const [names] = await local.batch([local.select().from(events)])
    expectTypeOf(names).toEqualTypeOf<Array<{ name: string }>>()
    expectTypeOf(db).not.toMatchTypeOf<Parameters<typeof withSqliteBatch>[0]>()
  })

  it("takes a list of queries that the app builds", async () => {
    const writes: BatchItem<"sqlite">[] = [db.delete(events)]
    writes.push(db.insert(events).values({ name: "signup" }))
    expectTypeOf(await db.batch(writes)).toMatchTypeOf<readonly unknown[]>()

    const reads: readonly BatchItem<"sqlite">[] = [db.select().from(events)]
    expectTypeOf(await db.batch(reads)).toMatchTypeOf<readonly unknown[]>()
  })

  it("types each result of a literal list", async () => {
    const [rows, names] = await db.batch([db.select().from(events), db.select({ name: events.name }).from(events)])
    expectTypeOf(rows).toEqualTypeOf<Array<{ name: string }>>()
    expectTypeOf(names).toEqualTypeOf<Array<{ name: string }>>()
  })
})

describe("db.$query()", () => {
  it("types the rows on SQLite, libSQL, and D1", async () => {
    expectTypeOf(await db.$query<{ name: string }>("select name from events where name = ?", ["signup"])).toEqualTypeOf<Array<{ name: string }>>()
    expectTypeOf(await db.$query("select 1")).toEqualTypeOf<Record<string, unknown>[]>()
    expectTypeOf(await db.transaction(async tx => await tx.$query<{ name: string }>("select name from events"))).toEqualTypeOf<Array<{ name: string }>>()
  })
})
