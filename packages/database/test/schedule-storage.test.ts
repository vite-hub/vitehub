import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { expect, it, onTestFinished, vi } from "vitest"

import { createDatabaseScheduleStorage } from "../src/runtime/schedule-storage.ts"

it("uses the key index to list live Schedule history under a literal prefix", async () => {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  const db = drizzle({ client })
  const storage = createDatabaseScheduleStorage(db)
  const base = "history/📅*?[%]_/"
  await storage.setMany([
    [`${base}z`, 1],
    [`${base}a`, 2],
    [`${base}expired`, 3, { ttl: 0 }],
    ["history/📅*?[%]_0", 4],
    ["history/📅*?[%]./other", 5],
  ])

  const all = vi.spyOn(db, "all")
  await expect(storage.keys(base)).resolves.toEqual([`${base}a`, `${base}z`])
  const [query] = all.mock.calls[0]!
  const plan = await db.all(sql`EXPLAIN QUERY PLAN ${query}`)
  expect(plan).toContainEqual(expect.objectContaining({ detail: expect.stringContaining("SEARCH vitehub_schedule_kv") }))
})
