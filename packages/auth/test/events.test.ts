import { join } from "node:path"
import { tempDir } from "./support/temp-dir.ts"
import { PgDialect } from "drizzle-orm/pg-core"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createDatabaseAuthEventStore, defaultAuthEventRetention } from "../src/events.ts"
import { authEventDevice } from "../src/event-plugin.ts"
import { managedEventDatabase as database } from "./support/http.ts"
import type { SQL } from "drizzle-orm"
import type { EnvPostgresDatabase } from "@vite-hub/env/database"
import type { AuthEvent } from "../src/events.ts"

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
function event(id: string, time = "2026-10-20T10:00:00.000Z", userId = "u1"): AuthEvent {
  return { id, type: "user.signed_in", time, actor: `user:${userId}`, userId, metadata: { method: "email-password" } }
}
const window = { from: "2026-10-20T00:00:00.000Z", to: "2026-10-23T00:00:00.000Z" }

describe("auth event SQLite store", () => {
  it("defers database binding access until the first operation", async () => {
    const { db } = database()
    let ready = false
    const store = createDatabaseAuthEventStore({ db: new Proxy(db, {
      get(target, key) {
        if (!ready) throw new Error("Missing request binding")
        return Reflect.get(target, key)
      },
    }) })
    ready = true
    expect((await store.list()).events).toEqual([])
  })
  it("persists safe fields, strips extra data, and survives a new store instance", async () => {
    const { db, sqlite } = database()
    const store = createDatabaseAuthEventStore({ db, retention: false })
    await store.append({ ...event("1"), token: "session-secret", metadata: { method: "email-password", password: "password-secret", ip: "192.0.2.42", userAgent: "full-agent" } } as AuthEvent)
    const reopened = createDatabaseAuthEventStore({ db, retention: false })
    expect((await reopened.list()).events).toEqual([event("1")])
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM vitehub_auth_events").all())).not.toMatch(/session-secret|password-secret|192\.0\.2|full-agent/)
  })
  it("filters in SQL and paginates equal timestamps without repeats, even if the cursor row is removed", async () => {
    const { db, sqlite, queries } = database()
    const store = createDatabaseAuthEventStore({ db, retention: false })
    for (const item of [event("a"), event("b"), event("c"), event("d", undefined, "u2")]) await store.append(item)
    const first = await store.list({ userId: "u1", actor: "user:u1", type: "user.signed_in", ...window, limit: 2 })
    expect(first.events.map(row => row.id)).toEqual(["c", "b"])
    sqlite.prepare("DELETE FROM vitehub_auth_events WHERE id = 'b'").run()
    queries.length = 0
    const second = await store.list({ userId: "u1", cursor: first.nextCursor, limit: 2 })
    expect(second.events.map(row => row.id)).toEqual(["a"])
    expect(second.nextCursor).toBeUndefined()
    expect(queries).toHaveLength(1)
    expect((await store.list({ to: "2026-10-20T10:00:00.000Z" })).events).toEqual([])
    expect((await store.list({ from: "2026-10-20T10:00:00.000Z" })).events).toHaveLength(3)
    expect((await store.list({ actor: "user:' OR 1=1 --" })).events).toEqual([])
  })
  it("aggregates daily and window-distinct users in one snapshot and zero-fills days", async () => {
    const { db, queries } = database()
    const store = createDatabaseAuthEventStore({ db, retention: false })
    for (const item of [
      { ...event("a"), type: "user.signed_up" as const }, event("b"), event("c"),
      { ...event("d", "2026-10-21T10:00:00.000Z"), metadata: { method: "oauth:github" } },
      event("e", "2026-10-21T10:00:00.000Z", "u2"),
      { ...event("f"), type: "impersonation.started" as const },
      event("outside", window.to),
    ]) await store.append(item)
    queries.length = 0
    const result = await store.aggregate(window)
    expect(queries).toHaveLength(1)
    expect(result.totals).toEqual({ signUps: 1, signIns: 4, activeUsers: 2, methods: { "email-password": 3, "oauth:github": 1 } })
    expect(result.days.map(day => day.activeUsers)).toEqual([1, 2, 0])
    expect(result.days[2]).toEqual({ day: "2026-10-22", signUps: 0, signIns: 0, activeUsers: 0, methods: {} })
  })
  it("filters a group of event types in SQL before its cursor limit", async () => {
    const { db, queries } = database()
    const store = createDatabaseAuthEventStore({ db, retention: false })
    for (const [id, type] of [["a", "user.banned"], ["b", "user.signed_in"], ["c", "user.unbanned"], ["d", "user.signed_in"]] as const)
      await store.append({ ...event(id), type })
    queries.length = 0
    const first = await store.list({ type: ["user.banned", "user.unbanned"], userId: "u1", limit: 1 })
    expect(first.events.map(event => event.id)).toEqual(["c"])
    expect(queries).toHaveLength(1)
    const second = await store.list({ type: ["user.banned", "user.unbanned"], userId: "u1", cursor: first.nextCursor, limit: 1 })
    expect(second.events.map(event => event.id)).toEqual(["a"])
    expect(second.nextCursor).toBeUndefined()
    await expect(store.list({ type: [] })).rejects.toThrow()
  })
  it("keeps method totals consistent when a write follows the aggregate read", async () => {
    const { db } = database()
    const store = createDatabaseAuthEventStore({ db, retention: false })
    await store.append(event("before"))
    const all = db.all.bind(db)
    vi.spyOn(db, "all").mockImplementation(async (query) => {
      const rows = await all(query)
      await store.append(event("during"))
      return rows
    })
    const result = await store.aggregate(window)
    expect(result.totals.signIns).toBe(1)
    expect(Object.values(result.totals.methods).reduce((sum, count) => sum + count, 0)).toBe(result.totals.signIns)
  })
  it("enforces retention by age and count on writes and hides expired rows on reads", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-21T10:00:00Z"))
    const { db, sqlite } = database()
    const store = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 2 } })
    for (const id of ["a", "b", "c"]) await store.append(event(id))
    expect((await store.list()).events.map(item => item.id)).toEqual(["c", "b"])
    vi.setSystemTime(new Date("2026-10-22T10:00:00Z"))
    expect((await store.list()).events).toEqual([])
    expect((await store.aggregate(window)).totals.activeUsers).toBe(0)
    await store.append(event("d", new Date().toISOString()))
    expect(sqlite.prepare("SELECT id FROM vitehub_auth_events").all()).toEqual([{ id: "d" }])
    expect(defaultAuthEventRetention).toEqual({ maxAgeMs: 90 * 86400_000, maxRecords: 100_000 })
  })
  it("rejects invalid filters and limits, deduplicates ids, and retries failed initialization", async () => {
    const { db } = database()
    let fail = true
    const store = createDatabaseAuthEventStore({ db: { ...db, run(query) { if (fail) { fail = false; throw new Error("offline") }; return db.run(query) } }, retention: false })
    await expect(store.list()).rejects.toThrow("offline")
    await store.append(event("a")); await store.append(event("a"))
    expect((await store.list()).events).toHaveLength(1)
    for (const limit of [0, -1, 201, NaN]) await expect(store.list({ limit })).rejects.toThrow()
    await expect(store.list({ cursor: "bad" })).rejects.toThrow()
    await expect(store.aggregate({ from: window.to, to: window.from })).rejects.toThrow()
    expect(() => createDatabaseAuthEventStore({ db, retention: { maxRecords: 0 } })).toThrow()
  })
  it("keeps the default of a retention limit set to undefined", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-21T10:00:00Z"))
    const { db } = database()
    const store = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: undefined, maxRecords: 1 } })
    await store.append(event("a")); await store.append(event("b", "2026-10-20T11:00:00.000Z"))
    expect((await store.list()).events.map(item => item.id)).toEqual(["b"])
  })
  it("reduces user agents to a coarse device", () => {
    expect(["Mozilla iPhone Mobile", "Mozilla iPad", "Android tablet", "Mozilla Macintosh", "Googlebot", "opaque", null].map(authEventDevice)).toEqual(["mobile", "tablet", "tablet", "desktop", "bot", "unknown", "unknown"])
  })
  it("throttles maxAge pruning independently of maxRecords, re-runs on clock rewind, and retries after failure", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-10-21T10:00:00.000Z"))
    vi.spyOn(Math, "random").mockReturnValue(0.99)
    const { db, queries } = database()
    const store = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 200 } })

    const deleteQueries = () => queries.filter(query => /^\s*DELETE\b/i.test(query))
    await store.append(event("a", "2026-10-21T10:00:00.000Z"))
    expect(deleteQueries()).toHaveLength(1)
    expect(deleteQueries()[0]).toContain("WHERE time <")
    expect(deleteQueries()[0]).not.toContain(" OR ")
    expect(deleteQueries()[0]).not.toContain("OFFSET")

    queries.length = 0
    vi.advanceTimersByTime(59_999)
    await store.append(event("b", new Date().toISOString()))
    expect(deleteQueries()).toHaveLength(0)

    vi.advanceTimersByTime(1)
    await store.append(event("c", new Date().toISOString()))
    expect(deleteQueries()).toHaveLength(1)

    queries.length = 0
    vi.setSystemTime(new Date("2026-10-21T10:00:30.000Z"))
    await store.append(event("d", new Date().toISOString()))
    expect(deleteQueries()).toHaveLength(1)

    vi.advanceTimersByTime(60_000)
    let failNextDelete = true
    const run = db.run.bind(db)
    const failingStore = createDatabaseAuthEventStore({
      db: {
        all: query => db.all(query),
        run(query) {
          const before = queries.length
          if (failNextDelete && before > 0) {
            const original = db.run(query)
            if (/^\s*DELETE\b/i.test(queries.at(-1) ?? "")) {
              failNextDelete = false
              throw new Error("prune failed")
            }
            return original
          }
          return run(query)
        },
      },
      retention: { maxAgeMs: 5_000, maxRecords: 200 },
    })
    queries.length = 0
    await expect(failingStore.append(event("e", new Date().toISOString()))).rejects.toThrow("prune failed")
    expect(deleteQueries()).toHaveLength(1)

    queries.length = 0
    await failingStore.append(event("f", new Date().toISOString()))
    expect(deleteQueries()).toHaveLength(1)

    queries.length = 0
    vi.advanceTimersByTime(4_999)
    await failingStore.append(event("g", new Date().toISOString()))
    expect(deleteQueries()).toHaveLength(0)

    vi.advanceTimersByTime(1)
    await failingStore.append(event("h", new Date().toISOString()))
    expect(deleteQueries()).toHaveLength(1)
  })
  it("shares age cleanup across concurrent appends", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99)
    const { db, queries } = database()
    const store = createDatabaseAuthEventStore({ db })
    await Promise.all(["a", "b", "c"].map(id => store.append(event(id))))
    expect(queries.filter(query => query.includes("WHERE time <"))).toHaveLength(1)
  })
  it("keeps the newest events when concurrent appends sample the same excess", async () => {
    const { db } = database()
    const store = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 2 } })
    const time = new Date().toISOString()
    await store.append(event("a", time))
    await Promise.all(["b", "c"].map(id => store.append(event(id, time))))
    expect((await store.list()).events.map(row => row.id)).toEqual(["c", "b"])
  })
  it("retries a failed count delete on the next append before resuming sampling", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99)
    const { db, queries } = database()
    let attempts = 0
    const store = createDatabaseAuthEventStore({
      db: {
        all(query) {
          const result = db.all(query)
          if (queries.at(-1)?.includes("vitehub_auth_events_meta") && ++attempts === 1) throw new Error("count prune failed")
          return result
        },
        run: query => db.run(query),
      },
    })
    random.mockReturnValueOnce(0)
    await expect(store.append(event("a"))).rejects.toThrow("count prune failed")
    await store.append(event("b"))
    expect(attempts).toBe(2)
    await store.append(event("c"))
    expect(attempts).toBe(2)
  })
  it("checks maxRecords on every append when <= 100 and samples at 1 in min(ceil(maxRecords/100), 250) when larger", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-10-21T10:00:00.000Z"))
    const random = vi.spyOn(Math, "random").mockReturnValue(0.9999)
    const { db, queries } = database()
    const countChecks = () => queries.filter(query => /SELECT count FROM vitehub_auth_events_meta/i.test(query))
    const smallCap = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 100 } })
    await smallCap.append(event("s1", new Date().toISOString()))
    queries.length = 0
    await smallCap.append(event("s2", new Date().toISOString()))
    expect(countChecks()).toHaveLength(1)
    expect(queries.filter(query => /OFFSET/i.test(query))).toHaveLength(0)

    const largeCap = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 100_000 } })
    await largeCap.append(event("l1", new Date().toISOString()))
    queries.length = 0
    random.mockReturnValue(1 / 250)
    await largeCap.append(event("l2", new Date().toISOString()))
    expect(countChecks()).toHaveLength(0)

    random.mockReturnValue(0.99 / 250)
    await largeCap.append(event("l3", new Date().toISOString()))
    expect(countChecks()).toHaveLength(1)
    expect(queries.filter(query => /OFFSET/i.test(query))).toHaveLength(0)
  })
  it("bounds both maxAge and maxRecords deletes to 500 rows per append and uses indexes without MULTI-INDEX OR", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-10-22T10:00:00.000Z"))
    const { db, sqlite, queries } = database()
    const store = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 50 } })
    await store.append(event("init", "2026-10-22T10:00:00.000Z"))

    sqlite.exec("BEGIN")
    const insert = sqlite.prepare("INSERT INTO vitehub_auth_events (id, type, time, actor, user_id, method, payload) VALUES (?, ?, ?, ?, ?, ?, ?)")
    const oldBase = Date.parse("2026-10-20T00:00:00.000Z")
    for (let i = 0; i < 650; i++) {
      const ev = event(`old-${String(i).padStart(4, "0")}`, new Date(oldBase + i * 1000).toISOString())
      insert.run(ev.id, ev.type, ev.time, ev.actor, ev.userId, ev.metadata.method ?? null, JSON.stringify(ev))
    }
    sqlite.exec("COMMIT")

    const ageStore = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 10_000 } })
    vi.spyOn(Math, "random").mockReturnValue(0.99)
    queries.length = 0
    await ageStore.append(event("fresh-1", "2026-10-22T10:00:01.000Z"))
    const ageDeleteSql = queries.find(query => /^\s*DELETE\b/i.test(query))!
    expect(ageDeleteSql).toBeDefined()
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM vitehub_auth_events WHERE time < '2026-10-21T10:00:00.000Z'").get() as { count: number }).count).toBe(150)
    expect((sqlite.prepare("SELECT id FROM vitehub_auth_events ORDER BY time ASC, id ASC LIMIT 1").get() as { id: string }).id).toBe("old-0500")

    const agePlan = sqlite.prepare(`EXPLAIN QUERY PLAN ${ageDeleteSql}`).all("2026-10-21T10:00:00.000Z", 500) as Array<{ detail: string }>
    const ageDetails = agePlan.map(row => row.detail).join("\n")
    expect(ageDetails).toContain("vitehub_auth_events_time")
    expect(ageDetails).not.toContain("MULTI-INDEX OR")
    expect(ageDetails).not.toContain("TEMP B-TREE")

    vi.advanceTimersByTime(60_000)
    await ageStore.append(event("fresh-2", "2026-10-22T10:01:01.000Z"))
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM vitehub_auth_events WHERE time < '2026-10-21T10:01:00.000Z'").get() as { count: number }).count).toBe(0)

    sqlite.exec("BEGIN")
    const freshBase = Date.parse("2026-10-22T09:00:00.000Z")
    for (let i = 0; i < 650; i++) {
      const ev = event(`cap-${String(i).padStart(4, "0")}`, new Date(freshBase + i * 1000).toISOString())
      insert.run(ev.id, ev.type, ev.time, ev.actor, ev.userId, ev.metadata.method ?? null, JSON.stringify(ev))
    }
    sqlite.exec("COMMIT")

    queries.length = 0
    await store.append(event("cap-new-1", "2026-10-22T10:02:00.000Z"))
    const countDeleteSql = queries.find(query => /^\s*DELETE\b/i.test(query) && !query.includes("WHERE time <"))!
    expect(countDeleteSql).toBeDefined()
    expect(countDeleteSql).not.toContain("OFFSET")
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM vitehub_auth_events").get() as { count: number }).count).toBe(154)
    expect((sqlite.prepare("SELECT id FROM vitehub_auth_events ORDER BY time ASC, id ASC LIMIT 1").get() as { id: string }).id).toBe("cap-0500")
    expect((await store.list({ limit: 200 })).events).toHaveLength(50)
    expect((await store.aggregate({ from: "2026-10-22T00:00:00.000Z", to: "2026-10-23T00:00:00.000Z" })).totals.signIns).toBe(50)

    const countPlan = sqlite.prepare(`EXPLAIN QUERY PLAN ${countDeleteSql}`).all(654, 500) as Array<{ detail: string }>
    const countDetails = countPlan.map(row => row.detail).join("\n")
    expect(countDetails).toContain("vitehub_auth_events_time")
    expect(countDetails).not.toContain("MULTI-INDEX OR")
    expect(countDetails).not.toContain("TEMP B-TREE")

    await store.append(event("cap-new-2", "2026-10-22T10:02:01.000Z"))
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM vitehub_auth_events").get() as { count: number }).count).toBe(50)
  })
  it("enforces the global maxRecords cap on list() and aggregate() even when sampled physical cleanup is skipped", async () => {
    vi.useFakeTimers()
    const baseMs = Date.parse("2026-10-21T10:00:00.000Z")
    vi.setSystemTime(baseMs + 102 * 1000)
    vi.spyOn(Math, "random").mockReturnValue(0.99)
    const { db, queries } = database()
    const store = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 101 } })

    for (let i = 0; i < 102; i++) {
      const userId = i === 0 ? "oldest-user" : "other-user"
      await store.append(event(`e-${String(i).padStart(3, "0")}`, new Date(baseMs + i * 1000).toISOString(), userId))
    }

    queries.length = 0
    const all = await store.list({ limit: 200 })
    expect(all.events).toHaveLength(101)
    expect(all.events.map(item => item.id)).not.toContain("e-000")
    expect(queries).toHaveLength(1)

    queries.length = 0
    const byOldestUser = await store.list({ userId: "oldest-user" })
    expect(byOldestUser.events).toEqual([])
    expect(queries).toHaveLength(1)

    queries.length = 0
    const metrics = await store.aggregate({ from: "2026-10-21T00:00:00.000Z", to: "2026-10-22T00:00:00.000Z" })
    expect(metrics.totals).toEqual({ signUps: 0, signIns: 101, activeUsers: 1, methods: { "email-password": 101 } })
    expect(queries).toHaveLength(1)
  })
  it("emits portable bounded deletes on Postgres without OR predicates or OFFSET", async () => {
    const dialect = new PgDialect()
    const executed: string[] = []
    let metaCount = "50"
    const pgDb: EnvPostgresDatabase = {
      async execute(query: SQL) {
        const text = dialect.sqlToQuery(query).sql
        executed.push(text)
        if (/SELECT count FROM vitehub_auth_events_meta/i.test(text)) return { rows: [{ count: metaCount }] }
        return { rows: [] }
      },
    }
    const store = createDatabaseAuthEventStore({ db: pgDb, retention: { maxAgeMs: 86400_000, maxRecords: 50 } })
    await store.append(event("pg-1", new Date().toISOString()))
    expect(executed.some(query => query.includes("AFTER TRUNCATE ON vitehub_auth_events"))).toBe(true)
    expect(executed.filter(query => /^\s*DELETE\b/i.test(query))).toHaveLength(1)

    executed.length = 0
    metaCount = "55"
    await store.append(event("pg-2", new Date().toISOString()))
    const deletes = executed.filter(query => /^\s*DELETE\b/i.test(query))
    expect(deletes).toHaveLength(1)
    expect(deletes[0]).toContain("WHERE id IN (SELECT id FROM vitehub_auth_events ORDER BY time ASC, id ASC LIMIT")
    expect(deletes[0]).not.toContain(" OR ")
    expect(deletes[0]).not.toContain("OFFSET")
  })
  it("uses SQLite order for filtered pages with equal timestamps", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-10-21"))
    const { db } = database()
    const store = createDatabaseAuthEventStore({ db })
    await store.append(event("😀"))
    await store.append(event("\uE000"))
    const first = await store.list({ userId: "u1", limit: 1 })
    expect(first.events).toEqual([event("😀")])
    expect(first.nextCursor).toBeDefined()
    const second = await store.list({ userId: "u1", limit: 1, cursor: first.nextCursor })
    expect(second.events).toEqual([event("\uE000")])
  })
  it("applies count retention to pages, filters and totals after another connection writes", async () => {
    vi.useFakeTimers()
    const baseMs = Date.parse("2026-10-21T10:00:00.000Z")
    vi.setSystemTime(baseMs + 200 * 1000)
    vi.spyOn(Math, "random").mockReturnValue(0.99)
    const path = join(await tempDir(), "events.sqlite")
    const { db, queries } = database(path)
    const store = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 105 } })
    const peer = createDatabaseAuthEventStore({ db: database(path).db, retention: { maxAgeMs: 86400_000, maxRecords: 105 } })

    for (let i = 0; i < 105; i++) {
      const userId = i < 3 ? "oldest-user" : i < 10 ? "mid-user" : "other-user"
      const type = i % 5 === 0 ? "user.signed_up" as const : "user.signed_in" as const
      await store.append({ ...event(`e-${String(i).padStart(3, "0")}`, new Date(baseMs + i * 1000).toISOString(), userId), type })
    }

    expect((await store.list({ userId: "oldest-user" })).events).toHaveLength(3)
    expect((await store.aggregate({ from: "2026-10-21T00:00:00.000Z", to: "2026-10-22T00:00:00.000Z" })).totals.signUps).toBe(21)

    for (let i = 105; i < 108; i++) {
      await peer.append({ ...event(`e-${String(i).padStart(3, "0")}`, new Date(baseMs + i * 1000).toISOString(), "other-user"), type: "user.signed_in" })
    }

    queries.length = 0
    expect((await store.list({ userId: "oldest-user" })).events).toEqual([])
    expect(queries).toHaveLength(1)

    queries.length = 0
    const mid = await store.list({ userId: "mid-user" })
    expect(mid.events).toHaveLength(7)
    expect(queries).toHaveLength(1)

    queries.length = 0
    const agg = await store.aggregate({ from: "2026-10-21T00:00:00.000Z", to: "2026-10-22T00:00:00.000Z" })
    expect(queries).toHaveLength(1)
    expect(agg.totals.signUps).toBe(20)
    expect(agg.totals.signIns).toBe(85)
    expect(agg.totals.signUps + agg.totals.signIns).toBe(105)
    expect(agg.days.reduce((sum, day) => sum + day.signUps, 0)).toBe(agg.totals.signUps)
    expect(agg.days.reduce((sum, day) => sum + day.signIns, 0)).toBe(agg.totals.signIns)

    const seen: string[] = []
    let cursor: string | undefined
    for (let pageIndex = 0; pageIndex < 5; pageIndex++) {
      const page = await store.list({ limit: 50, ...(cursor ? { cursor } : {}) })
      seen.push(...page.events.map(item => item.id))
      cursor = page.nextCursor
      if (!cursor) break
    }
    expect(cursor).toBeUndefined()
    expect(seen).toHaveLength(105)
    expect(seen[0]).toBe("e-107")
    expect(seen.at(-1)).toBe("e-003")
    expect(seen).not.toContain("e-000")
    expect(seen).not.toContain("e-001")
    expect(seen).not.toContain("e-002")

    const smallCap = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 3 } })
    await smallCap.list()
    queries.length = 0
    const exact = await smallCap.list({ limit: 3 })
    expect(queries).toHaveLength(1)
    expect(queries[0]).not.toContain("OFFSET")
    expect(exact.events.map(item => item.id)).toEqual(["e-107", "e-106", "e-105"])
    expect(exact.nextCursor).toBeUndefined()
    const page1 = await smallCap.list({ limit: 2 })
    expect(page1.events.map(item => item.id)).toEqual(["e-107", "e-106"])
    expect(page1.nextCursor).toBeDefined()
    const page2 = await smallCap.list({ limit: 2, cursor: page1.nextCursor })
    expect(page2.events.map(item => item.id)).toEqual(["e-105"])
    expect(page2.nextCursor).toBeUndefined()
  })

  it.each(["OFF", "ON"])("retains events after an ID replacement with recursive triggers %s", async (recursive) => {
    const { db, sqlite } = database()
    sqlite.exec(`PRAGMA recursive_triggers = ${recursive}`)
    const store = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 2 } })
    const time = new Date().toISOString()
    for (const id of ["a", "b"]) await store.append(event(id, time))
    sqlite.exec("UPDATE OR REPLACE vitehub_auth_events SET id = 'b' WHERE id = 'a'")
    await store.append(event("c", time))
    expect((await store.list()).events).toHaveLength(2)
  })

  it("keeps meta row count exact across raw SQL writes, duplicates, lowered caps, out-of-order timestamps, and concurrent init", async () => {
    vi.useFakeTimers()
    const baseMs = Date.parse("2026-10-21T10:00:00.000Z")
    vi.setSystemTime(baseMs + 500 * 1000)
    vi.spyOn(Math, "random").mockReturnValue(0.99)
    const { db, sqlite, queries } = database()

    const stores = Array.from({ length: 4 }, () => createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 100 } }))
    await Promise.all(stores.map(store => store.list({ limit: 1 })))

    const metaCount = () => (sqlite.prepare("SELECT count FROM vitehub_auth_events_meta WHERE id = 1").get() as { count: number }).count
    expect(metaCount()).toBe(0)

    await stores[0]!.append(event("new-2", new Date(baseMs + 20_000).toISOString(), "u2"))
    await stores[0]!.append(event("old-0", new Date(baseMs + 1_000).toISOString(), "u0"))
    await stores[0]!.append(event("mid-1", new Date(baseMs + 10_000).toISOString(), "u1"))
    await stores[0]!.append(event("mid-1", new Date(baseMs + 10_000).toISOString(), "u1"))
    expect(metaCount()).toBe(3)

    for (const recursive of ["OFF", "ON"]) {
      sqlite.exec(`PRAGMA recursive_triggers = ${recursive}`)
      sqlite.exec("INSERT OR REPLACE INTO vitehub_auth_events SELECT * FROM vitehub_auth_events WHERE id = 'mid-1'")
      expect(metaCount()).toBe(3)
    }
    const rawInsert = sqlite.prepare("INSERT INTO vitehub_auth_events (id, type, time, actor, user_id, method, payload) VALUES (?, ?, ?, ?, ?, ?, ?)")
    for (let i = 0; i < 17; i++) {
      const ev = event(`raw-${String(i).padStart(2, "0")}`, new Date(baseMs + (30 + i) * 1000).toISOString(), i % 2 === 0 ? "u1" : "u2")
      rawInsert.run(ev.id, ev.type, ev.time, ev.actor, ev.userId, ev.metadata.method ?? null, JSON.stringify(ev))
    }
    expect(metaCount()).toBe(20)
    sqlite.prepare("DELETE FROM vitehub_auth_events WHERE id IN ('raw-00', 'raw-01')").run()
    expect(metaCount()).toBe(18)

    const slightlyOver = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 12 } })
    const slightlyAll = await slightlyOver.list({ userId: "u0" })
    expect(slightlyAll.events).toEqual([])
    expect((await slightlyOver.list({ limit: 50 })).events).toHaveLength(12)
    expect((await slightlyOver.aggregate({ from: "2026-10-21T00:00:00.000Z", to: "2026-10-22T00:00:00.000Z" })).totals.signIns).toBe(12)

    const sharplyLowered = createDatabaseAuthEventStore({ db, retention: { maxAgeMs: 86400_000, maxRecords: 5 } })
    const sharpEvents = await sharplyLowered.list({ limit: 50 })
    expect(sharpEvents.events.map(item => item.id)).toEqual(["raw-16", "raw-15", "raw-14", "raw-13", "raw-12"])
    expect((await sharplyLowered.aggregate({ from: "2026-10-21T00:00:00.000Z", to: "2026-10-22T00:00:00.000Z" })).totals.signIns).toBe(5)

    queries.length = 0
    await stores[0]!.aggregate({ from: "2026-10-21T00:00:00.000Z", to: "2026-10-22T00:00:00.000Z" })
    const aggSql = queries.at(-1)!
    const placeholderCount = (aggSql.match(/\?/g) ?? []).length
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${aggSql}`).all(...Array.from({ length: placeholderCount }, () => "2026-10-21T00:00:00.000Z")) as Array<{ detail: string }>
    const coveringMatches = plan.filter(row => row.detail.includes("COVERING INDEX vitehub_auth_events_type_agg"))
    expect(coveringMatches).toHaveLength(3)
  })
})
