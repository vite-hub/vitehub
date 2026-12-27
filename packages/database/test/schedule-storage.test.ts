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
  const db = drizzle({ client })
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
  onTestFinished(() => { vi.useRealTimers() })
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  const db = drizzle({ client })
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

  const plan = await db.all(sql`EXPLAIN QUERY PLAN SELECT id FROM vitehub_schedule_kv WHERE expires_at IS NOT NULL AND expires_at <= ${Date.now()} LIMIT 1000`)
  expect(plan).toContainEqual(expect.objectContaining({ detail: expect.stringContaining("vitehub_schedule_kv_expires_at") }))

  const countExpired = async () => {
    const [row] = await db.all(sql`SELECT COUNT(*) AS count FROM vitehub_schedule_kv WHERE expires_at IS NOT NULL AND expires_at <= ${Date.now()}`) as Array<{ count: number }>
    return Number(row!.count)
  }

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
