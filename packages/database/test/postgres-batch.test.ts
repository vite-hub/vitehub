import { PGlite } from "@electric-sql/pglite"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pglite"
import { afterAll, describe, expect, it } from "vitest"

import { runPostgresBatch, withPostgresBatch } from "../src/runtime/postgres-batch.ts"

const client = new PGlite()
const db = drizzle({ client })

afterAll(async () => {
  await client.close()
})

describe("runPostgresBatch()", () => {
  it("keeps the result mode of db.execute()", async () => {
    const [raw, arrays, objects] = await runPostgresBatch(db, [db.execute(sql`select 1 as n`), db.execute(sql`select 2 as n`, "arrays"), db.execute(sql`select 3 as n`, "objects")])
    expect(raw).toEqual(await db.execute(sql`select 1 as n`))
    expect(arrays).toEqual(await db.execute(sql`select 2 as n`, "arrays"))
    expect(objects).toEqual(await db.execute(sql`select 3 as n`, "objects"))
    expect(arrays).toEqual([[2]])
  }, 30_000)

  it("gives a plain Drizzle database the batch of the runtime database", async () => {
    const seeded = withPostgresBatch(drizzle({ client }))
    const [first, second] = await seeded.batch([seeded.execute(sql`select 1 as n`, "arrays"), seeded.execute(sql`select 2 as n`, "arrays")])
    expect([first, second]).toEqual([[[1]], [[2]]])
  }, 30_000)
})
