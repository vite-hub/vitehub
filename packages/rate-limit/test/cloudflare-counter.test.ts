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
})
