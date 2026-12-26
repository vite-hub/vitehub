import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { afterEach, expect, it, onTestFinished, vi } from "vitest"

import { queryRows } from "../src/runtime/idempotency.ts"
import { createDatabaseScheduleStorage } from "../src/runtime/schedule-storage.ts"

afterEach(() => {
  vi.useRealTimers()
})

it("uses the key index to list live Schedule history under a literal prefix", async () => {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  const db = drizzleLibsql({ client })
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

it("uses an indexable literal prefix scan on Postgres even with wildcard characters", async () => {
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  const db = drizzlePglite({ client: pg })
  const storage = createDatabaseScheduleStorage(db)
  const base = "history/📅*?[%]_/"
  await storage.setMany([
    [`${base}z`, 1],
    [`${base}a`, 2],
    [`${base}expired`, 3, { ttl: 0 }],
    ["history/📅*?[%]_0", 4],
    ["history/📅*?[%]./other", 5],
  ])
  await pg.exec(`
    INSERT INTO vitehub_schedule_kv (id, value, expires_at)
    SELECT 'other/' || lpad(g::text, 5, '0'), '1', NULL
    FROM generate_series(1, 2000) AS g
  `)
  await pg.exec("ANALYZE vitehub_schedule_kv")

  const execute = vi.spyOn(db, "execute")
  await expect(storage.keys(base)).resolves.toEqual([`${base}a`, `${base}z`])
  const query = execute.mock.calls[0]?.[0]
  expect(query).toBeDefined()
  if (!query) return
  const plan = await queryRows(db, sql`EXPLAIN ${query}`)
  const text = plan.map(row => String(row["QUERY PLAN"])).join("\n")
  expect(text).toContain("vitehub_schedule_kv_id_c")
  expect(text).not.toContain("Seq Scan")
})

it("sweeps expired Schedule rows in bounded batches with an expires_at index", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  const db = drizzlePglite({ client: pg })
  const storage = createDatabaseScheduleStorage(db)
  await storage.set("seed", 1)

  const indexes = await queryRows(db, sql`SELECT indexname FROM pg_indexes WHERE tablename = 'vitehub_schedule_kv'`)
  expect(indexes.map(row => String(row.indexname))).toContain("vitehub_schedule_kv_expires_at")

  const past = Date.now() - 10_000
  await pg.exec(`
    INSERT INTO vitehub_schedule_kv (id, value, expires_at)
    SELECT 'exp/' || g, '1', ${past}
    FROM generate_series(1, 1200) AS g
  `)

  vi.advanceTimersByTime(61_000)
  await storage.set("live-1", 1)
  const countRemaining = async () => Number((await queryRows(db, sql`SELECT count(*) AS count FROM vitehub_schedule_kv WHERE expires_at IS NOT NULL`))[0]?.count)
  expect(await countRemaining()).toBe(200)

  await storage.set("live-2", 2)
  expect(await countRemaining()).toBe(0)
})
