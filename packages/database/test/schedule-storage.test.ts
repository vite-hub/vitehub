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

  await storage.setMany([
    ["runs:daily:1", 1],
    ["runs:daily:2", 2],
    ["runs;other", 3],
    ["schedule:daily", 4],
    ["schedule;other", 5],
  ])
  all.mockClear()
  await expect(storage.keys("runs:")).resolves.toEqual(["runs:daily:1", "runs:daily:2"])
  const [runsQuery] = all.mock.calls[0]!
  const runsPlan = await db.all(sql`EXPLAIN QUERY PLAN ${runsQuery}`)
  expect(runsPlan).toContainEqual(expect.objectContaining({ detail: expect.stringContaining("SEARCH vitehub_schedule_kv") }))
  await expect(storage.keys("schedule:")).resolves.toEqual(["schedule:daily"])
})

it("reads keys in input order with getMany, skips expired rows, and chunks over 99 keys", async () => {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  const db = drizzleLibsql({ client })
  const storage = createDatabaseScheduleStorage(db)

  await expect(storage.getMany([])).resolves.toEqual([])

  const entries: Array<readonly [string, unknown, { ttl?: number }?]> = []
  for (let index = 0; index < 120; index++) {
    entries.push([`batch/key-${index}`, { index }])
  }
  entries.push(["batch/expired", { dead: true }, { ttl: 0 }])
  await storage.setMany(entries)

  const requested = ["batch/key-119", "batch/missing", "batch/expired", "batch/key-0", "batch/key-119"]
  await expect(storage.getMany(requested)).resolves.toEqual([{ index: 119 }, null, null, { index: 0 }, { index: 119 }])

  const allKeys = Array.from({ length: 120 }, (_, index) => `batch/key-${index}`)
  const values = await storage.getMany(allKeys)
  expect(values).toHaveLength(120)
  expect(values[0]).toEqual({ index: 0 })
  expect(values[119]).toEqual({ index: 119 })
})

it("sweeps expired rows in bounded throttled batches using the expires_at index without failing writes", async () => {
  vi.useFakeTimers({ now: new Date("2026-07-01T00:00:00Z") })
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  const db = drizzleLibsql({ client })
  let failDeletes = false
  const storage = createDatabaseScheduleStorage({
    all: async (statement) => {
      if (failDeletes && JSON.stringify(statement).includes("DELETE FROM")) throw new Error("sweep failed")
      return await db.all(statement)
    },
  })
  await storage.set("live/keep", { ok: true })

  const expiredAt = Date.now() - 60_000
  for (let offset = 0; offset < 1_500; offset += 30) {
    const chunk = Array.from({ length: Math.min(30, 1_500 - offset) }, (_, i) => {
      const id = `expired/row-${offset + i}`
      return sql`(${id}, ${JSON.stringify({ id })}, ${expiredAt})`
    })
    await db.all(sql`INSERT INTO vitehub_schedule_kv (id, value, expires_at) VALUES ${sql.join(chunk, sql`, `)}`)
  }

  const plan = await db.all(sql`EXPLAIN QUERY PLAN SELECT rowid FROM vitehub_schedule_kv WHERE expires_at IS NOT NULL AND expires_at <= ${Date.now()} LIMIT 1000`)
  expect(plan).toContainEqual(expect.objectContaining({ detail: expect.stringContaining("vitehub_schedule_kv_expires_at") }))

  const countExpired = async () => Number((await queryRows(db, sql`SELECT COUNT(*) AS count FROM vitehub_schedule_kv WHERE expires_at IS NOT NULL AND expires_at <= ${Date.now()}`))[0]?.count)

  await storage.set("live/within-throttle", { ok: true })
  expect(await countExpired()).toBe(1_500)

  vi.advanceTimersByTime(10 * 60_000)
  await storage.set("live/sweep-1", { ok: true })
  expect(await countExpired()).toBe(500)

  vi.advanceTimersByTime(10 * 60_000)
  await storage.set("live/sweep-2", { ok: true })
  expect(await countExpired()).toBe(0)
  await expect(storage.get("live/keep")).resolves.toEqual({ ok: true })

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  onTestFinished(() => warn.mockRestore())
  failDeletes = true
  vi.advanceTimersByTime(10 * 60_000)
  await expect(storage.set("live/after-sweep-error", { ok: true })).resolves.toBeUndefined()
  await expect(storage.get("live/after-sweep-error")).resolves.toEqual({ ok: true })
})

it("uses an indexable literal prefix scan on Postgres even with wildcard characters", async () => {
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  const db = drizzlePglite({ client: pg })
  const storage = createDatabaseScheduleStorage(db)
  await pg.exec("CREATE TABLE vitehub_schedule_kv (id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, expires_at BIGINT)")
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

it("sweeps expired Schedule rows in bounded batches on Postgres with an expires_at index", async () => {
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

  vi.advanceTimersByTime(10 * 60_000)
  await storage.set("live-1", 1)
  const countRemaining = async () => Number((await queryRows(db, sql`SELECT count(*) AS count FROM vitehub_schedule_kv WHERE expires_at IS NOT NULL`))[0]?.count)
  expect(await countRemaining()).toBe(200)

  vi.advanceTimersByTime(10 * 60_000)
  await storage.set("live-2", 2)
  expect(await countRemaining()).toBe(0)
})
