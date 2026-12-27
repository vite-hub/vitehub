import { DatabaseSync } from "node:sqlite"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createCloudflareRateLimitCounter } from "../src/internal/cloudflare-counter.ts"

import type { SqlValue } from "../src/internal/cloudflare-counter.ts"

function createSqliteCounterState(db: DatabaseSync) {
  const queries: Array<{ bindings: SqlValue[], query: string }> = []
  const alarms: number[] = []
  let failNextWrite = false

  return {
    alarms,
    failNextWriteOnce() {
      failNextWrite = true
    },
    queries,
    resetQueries() {
      queries.length = 0
    },
    state: {
      storage: {
        deleteAll: async () => {
          const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
          for (const row of tables) db.exec(`DROP TABLE IF EXISTS "${String(row.name)}"`)
        },
        setAlarm: async (time: number) => {
          alarms.push(time)
        },
        sql: {
          exec(query: string, ...bindings: SqlValue[]) {
            queries.push({ bindings, query })
            const upper = query.trim().toUpperCase()
            if (failNextWrite && !upper.startsWith("SELECT") && !upper.startsWith("CREATE")) {
              failNextWrite = false
              throw new Error("simulated sqlite write failure")
            }
            if (upper.startsWith("SELECT")) {
              const rows = db.prepare(query).all(...bindings) as Record<string, SqlValue>[]
              return { toArray: () => rows }
            }
            if (bindings.length === 0) db.exec(query)
            else db.prepare(query).run(...bindings)
            return { toArray: () => [] }
          },
        },
      },
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("ViteHubRateLimit SQLite persistence", () => {
  it("caches state in memory and writes one sliding_hits row per consume without rewriting tables", () => {
    let clock = 100_000
    vi.spyOn(Date, "now").mockImplementation(() => clock)
    const db = new DatabaseSync(":memory:")
    const harness = createSqliteCounterState(db)
    const counter = createCloudflareRateLimitCounter(harness.state)
    harness.resetQueries()

    const first = counter.consume(100, 60_000, 1, "sliding-window")
    expect(first).toMatchObject({ allowed: true, remaining: 99, used: 1 })
    harness.resetQueries()

    for (let index = 0; index < 20; index++) {
      clock += 10
      expect(counter.consume(100, 60_000, 1, "sliding-window")).toMatchObject({ allowed: true, used: index + 2 })
    }

    expect(harness.queries).toHaveLength(20)
    expect(harness.queries.every(entry => entry.query.startsWith("INSERT INTO sliding_hits"))).toBe(true)

    harness.resetQueries()
    expect(counter.consume(100, 60_000, 1, "fixed-window")).toMatchObject({ allowed: true, used: 1 })
    expect(harness.queries.some(entry => entry.query.includes("sliding_windows") || entry.query.includes("sliding_hits"))).toBe(false)
  })

  it("restores fixed and sliding windows across hibernation and handles expiry, refund, and reset", () => {
    let clock = 200_000
    vi.spyOn(Date, "now").mockImplementation(() => clock)
    const db = new DatabaseSync(":memory:")
    const harness = createSqliteCounterState(db)
    const first = createCloudflareRateLimitCounter(harness.state)

    expect(first.consume(5, 60_000, 1, "fixed-window")).toMatchObject({ allowed: true, used: 1 })
    const hit1 = first.consume(5, 60_000, 1, "sliding-window")
    clock += 1_000
    const hit2 = first.consume(5, 60_000, 2, "sliding-window")
    expect(hit1.allowed && hit2.allowed).toBe(true)

    const reloaded = createCloudflareRateLimitCounter(harness.state)
    expect(reloaded.peek(60_000, "fixed-window")).toMatchObject({ admitted: 1, used: 1 })
    expect(reloaded.peek(60_000, "sliding-window")).toMatchObject({ admitted: 3, used: 3 })

    reloaded.refund(60_000, hit1.refundToken!, 1, "sliding-window")
    expect(reloaded.peek(60_000, "sliding-window")).toMatchObject({ admitted: 2, used: 2 })

    clock += 60_000
    expect(reloaded.consume(5, 60_000, 1, "sliding-window")).toMatchObject({ allowed: true, remaining: 4, used: 1 })

    const reloadedAgain = createCloudflareRateLimitCounter(harness.state)
    expect(reloadedAgain.peek(60_000, "sliding-window")).toMatchObject({ admitted: 1, used: 1 })
    expect(db.prepare("SELECT count(*) AS count FROM sliding_hits").get()).toEqual({ count: 1 })

    reloadedAgain.reset()
    const afterReset = createCloudflareRateLimitCounter(harness.state)
    expect(afterReset.windows()).toEqual([])
  })

  it("migrates legacy JSON sliding_windows hits on write and preserves refunds", () => {
    const clock = 50_000
    vi.spyOn(Date, "now").mockImplementation(() => clock)
    const db = new DatabaseSync(":memory:")
    db.exec("CREATE TABLE sliding_windows (window_ms INTEGER PRIMARY KEY, id TEXT NOT NULL, rate_limit INTEGER NOT NULL, rejected INTEGER NOT NULL, hits TEXT NOT NULL)")
    db.prepare("INSERT INTO sliding_windows VALUES (?, ?, ?, ?, ?)").run(
      60_000,
      "legacy-win",
      5,
      1,
      JSON.stringify([[49_000, 1, "h1"], [49_500, 2, "h2"]]),
    )

    const harness = createSqliteCounterState(db)
    const counter = createCloudflareRateLimitCounter(harness.state)
    expect(counter.peek(60_000, "sliding-window")).toMatchObject({ admitted: 3, used: 4 })

    counter.refund(60_000, "legacy-win:h1", 1, "sliding-window")
    expect(counter.peek(60_000, "sliding-window")).toMatchObject({ admitted: 2, used: 3 })
    expect(db.prepare("SELECT hits FROM sliding_windows WHERE window_ms = 60000").get()).toEqual({ hits: "[]" })
    expect(db.prepare("SELECT id, cost FROM sliding_hits WHERE window_ms = 60000").all()).toEqual([{ cost: 2, id: "h2" }])

    const reloaded = createCloudflareRateLimitCounter(harness.state)
    expect(reloaded.peek(60_000, "sliding-window")).toMatchObject({ admitted: 2, used: 3 })
  })

  it("reloads from SQLite after a failed write so memory never diverges from storage", () => {
    const clock = 10_000
    vi.spyOn(Date, "now").mockImplementation(() => clock)
    const db = new DatabaseSync(":memory:")
    const harness = createSqliteCounterState(db)
    const counter = createCloudflareRateLimitCounter(harness.state)

    expect(counter.consume(5, 60_000, 1, "fixed-window")).toMatchObject({ allowed: true, used: 1 })
    harness.failNextWriteOnce()
    expect(() => counter.consume(5, 60_000, 1, "fixed-window")).toThrow("simulated sqlite write failure")

    expect(counter.peek(60_000, "fixed-window")).toMatchObject({ admitted: 1, used: 1 })
    expect(counter.consume(5, 60_000, 1, "fixed-window")).toMatchObject({ allowed: true, used: 2 })
  })

  it("uses the (window_ms, at) index for single-hit expiry and refund deletes", () => {
    let clock = 100_000
    vi.spyOn(Date, "now").mockImplementation(() => clock)
    const db = new DatabaseSync(":memory:")
    const harness = createSqliteCounterState(db)
    const counter = createCloudflareRateLimitCounter(harness.state)

    const tokens: string[] = []
    for (let index = 0; index < 10; index++) {
      clock = 100_000 + index * 1_000
      const res = counter.consume(10, 10_000, 1, "sliding-window")
      expect(res.allowed).toBe(true)
      tokens.push(res.refundToken!)
    }

    harness.resetQueries()
    clock = 110_000
    const steady = counter.consume(10, 10_000, 1, "sliding-window")
    expect(steady).toMatchObject({ allowed: true, remaining: 0, used: 10 })
    const expiryDelete = harness.queries.find(entry => entry.query.startsWith("DELETE FROM sliding_hits"))
    expect(expiryDelete?.query).toBe("DELETE FROM sliding_hits WHERE window_ms = ? AND at <= ?")
    const expiryPlan = db.prepare(`EXPLAIN QUERY PLAN ${expiryDelete!.query}`).all(...expiryDelete!.bindings) as Array<{ detail: string }>
    expect(expiryPlan.map(row => row.detail).join(" ")).toContain("sliding_hits_window_at (window_ms=? AND at<?)")

    harness.resetQueries()
    counter.refund(10_000, steady.refundToken!, 1, "sliding-window")
    const refundDelete = harness.queries.find(entry => entry.query.startsWith("DELETE FROM sliding_hits"))
    expect(refundDelete?.query).toBe("DELETE FROM sliding_hits WHERE window_ms = ? AND at = ? AND id = ?")
    const refundPlan = db.prepare(`EXPLAIN QUERY PLAN ${refundDelete!.query}`).all(...refundDelete!.bindings) as Array<{ detail: string }>
    expect(refundPlan.map(row => row.detail).join(" ")).toContain("sliding_hits_window_at (window_ms=? AND at=?)")
  })

  it("handles out-of-order timestamps, head/middle/tail refunds, and reset/clear after reload", () => {
    let clock = 10_000
    vi.spyOn(Date, "now").mockImplementation(() => clock)
    const db = new DatabaseSync(":memory:")
    const harness = createSqliteCounterState(db)
    const counter = createCloudflareRateLimitCounter(harness.state)

    const t2 = counter.consume(10, 20_000, 2, "sliding-window")
    clock = 15_000
    const t4 = counter.consume(10, 20_000, 1, "sliding-window")
    clock = 8_000
    const t1 = counter.consume(10, 20_000, 3, "sliding-window")
    clock = 12_000
    const t3 = counter.consume(10, 20_000, 2, "sliding-window")

    expect(t1).toMatchObject({ allowed: true, remaining: 4, resetAt: 28_000 })
    expect(t3).toMatchObject({ allowed: true, remaining: 2, resetAt: 28_000 })

    counter.refund(20_000, t3.refundToken!, 2, "sliding-window")
    expect(counter.peek(20_000, "sliding-window")).toMatchObject({ admitted: 6, resetAt: 28_000 })

    counter.refund(20_000, t1.refundToken!, 3, "sliding-window")
    expect(counter.peek(20_000, "sliding-window")).toMatchObject({ admitted: 3, resetAt: 30_000 })

    counter.refund(20_000, t4.refundToken!, 1, "sliding-window")
    expect(counter.peek(20_000, "sliding-window")).toMatchObject({ admitted: 2, resetAt: 30_000 })

    const reloaded = createCloudflareRateLimitCounter(harness.state)
    expect(reloaded.peek(20_000, "sliding-window")).toMatchObject({ admitted: 2, resetAt: 30_000 })

    reloaded.refund(20_000, t2.refundToken!, 2, "sliding-window")
    expect(reloaded.peek(20_000, "sliding-window")).toEqual({ admitted: 0, resetAt: undefined, used: 0 })
    expect(db.prepare("SELECT count(*) AS count FROM sliding_hits").get()).toEqual({ count: 0 })
    expect(db.prepare("SELECT count(*) AS count FROM sliding_windows").get()).toEqual({ count: 0 })

    clock = 40_000
    reloaded.consume(5, 20_000, 1, "sliding-window")
    reloaded.consume(5, 20_000, 1, "fixed-window")
    const reloadedBeforeReset = createCloudflareRateLimitCounter(harness.state)
    reloadedBeforeReset.reset()
    expect(createCloudflareRateLimitCounter(harness.state).windows()).toEqual([])

    reloadedBeforeReset.consume(5, 20_000, 1, "sliding-window")
    clock = 70_000
    reloadedBeforeReset.alarm()
    expect(createCloudflareRateLimitCounter(harness.state).windows()).toEqual([])
  })
})
