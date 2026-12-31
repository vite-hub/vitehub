import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import * as fc from "fast-check"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { defineErrors } from "@vite-hub/runtime"

import { orderGroupedRows } from "../src/aggregate.ts"
import { analyticsPostgresTables, analyticsTables } from "../src/database.ts"
import { createDatabaseAnalyticsDriver } from "../src/drivers/database.ts"
import { createKVAnalyticsDriver } from "../src/drivers/kv.ts"
import { createMemoryAnalyticsDriver } from "../src/drivers/memory.ts"
import { createPlausibleAnalyticsDriver } from "../src/drivers/plausible.ts"
import { createUmamiAnalyticsDriver } from "../src/drivers/umami.ts"
import { memoryKV } from "./memory-kv.ts"

import type { AnalyticsDriver, AnalyticsEvent, AnalyticsField, AnalyticsInterval, AnalyticsMetric, ResolvedAnalyticsQuery } from "../src/types.ts"
import type { InArgs, InStatement } from "@libsql/client"

const now = Date.parse("2026-12-22T12:00:00Z")
const day = 86_400_000
const since = Date.parse("2026-12-01T00:00:00Z")
const range = { since, until: now }

let id = 0
function event(fields: Partial<AnalyticsEvent> & { time: number }): AnalyticsEvent {
  return { id: String(id++).padStart(8, "0"), name: "pageview", visitor: null, user: null, path: null, referrer: null, country: null, device: null, browser: null, os: null, source: null, medium: null, campaign: null, props: {}, ...fields }
}

function query(fields: Partial<ResolvedAnalyticsQuery> = {}): ResolvedAnalyticsQuery {
  return { ...range, metric: "events", where: [], limit: 10, ...fields }
}

const drivers: Record<string, () => Promise<{ driver: AnalyticsDriver, clear: () => Promise<void>, close?: () => Promise<void> }>> = {
  async libsql() {
    const client = createClient({ url: ":memory:" })
    await client.executeMultiple(analyticsTables.join(";\n"))
    return { driver: createDatabaseAnalyticsDriver(drizzle({ client })), clear: async () => { await client.execute("delete from vitehub_analytics_events") }, close: async () => client.close() }
  },
  async postgres() {
    const client = new PGlite()
    await client.exec(analyticsPostgresTables.join(";\n"))
    return { driver: createDatabaseAnalyticsDriver(drizzlePostgres({ client })), clear: async () => { await client.exec("delete from vitehub_analytics_events") }, close: () => client.close() }
  },
  async kv() {
    const kv = memoryKV()
    return { driver: createKVAnalyticsDriver(kv), clear: async () => kv.values.clear() }
  },
  async memory() {
    let driver = createMemoryAnalyticsDriver()
    const forward: AnalyticsDriver = { ...driver, write: events => driver.write(events), query: value => driver.query!(value), funnel: value => driver.funnel!(value), deleteUser: user => driver.deleteUser!(user) }
    return { driver: forward, clear: async () => { driver = createMemoryAnalyticsDriver() } }
  },
}

describe("memory retention", () => {
  it("keeps write order and visitor history across the storage boundary", async () => {
    const driver = createMemoryAnalyticsDriver()
    const first = event({ time: since, visitor: "a", user: "alice" })
    const last = event({ time: since + day, name: "signup", visitor: "a", user: "alice" })
    await driver.write([event({ time: since, name: "expired" }), first, ...Array.from({ length: 9997 }, () => event({ time: since }))])
    await driver.write([event({ time: since, user: "bob" }), last])
    await driver.deleteUser!("alice")
    expect(await driver.query!(query({ every: "day" }))).toEqual([
      { time: new Date(since).toISOString(), value: 9999 },
      { time: new Date(since + day).toISOString(), value: 1 },
    ])
    expect(await driver.query!(query({ by: "user" }))).toEqual([{ group: null, value: 9999 }, { group: "bob", value: 1 }])
    expect(await driver.funnel!({ ...range, steps: ["pageview", "signup"] })).toEqual([
      { event: "pageview", visitors: 1 },
      { event: "signup", visitors: 1 },
    ])
    expect([first.user, last.user]).toEqual(["alice", "alice"])
    await driver.write([event({ time: since })])
    expect(await driver.query!(query({ metric: "visitors" }))).toEqual([{ value: 1 }])
    expect(await driver.query!(query({ event: "pageview", metric: "visitors" }))).toEqual([{ value: 0 }])
  })

  it("keeps only the tail of a large batch and evicts its oldest event next", async () => {
    const driver = createMemoryAnalyticsDriver()
    await driver.write(Array.from({ length: 9999 }, () => event({ time: since })))
    await driver.write([event({ time: since }), event({ time: since })])
    await driver.write(Array.from({ length: 20_001 }, (_, index) => event({ time: since + index })))
    await driver.write([])
    expect(await driver.query!(query())).toEqual([{ value: 10_000 }])
    expect(await driver.query!(query({ until: since + 10_002 }))).toEqual([{ value: 1 }])
    await driver.write([event({ time: now - 1 })])
    expect(await driver.query!(query({ until: since + 10_002 }))).toEqual([{ value: 0 }])
  })
})

const arbitraryEvent = fc.record({
  name: fc.constantFrom("pageview", "signup", "order_paid"),
  time: fc.integer({ min: since - day, max: now + day }),
  visitor: fc.option(fc.constantFrom("a", "b", "c"), { nil: null }),
  user: fc.option(fc.constantFrom("u1", "u2"), { nil: null }),
  path: fc.option(fc.constantFrom("/", "/pricing", "/docs/it's"), { nil: null }),
  props: fc.constantFrom<AnalyticsEvent["props"][]>({}, { plan: "pro" }, { plan: "free", total: 42 }, { total: 1.5, paid: true }, { "a.b": false, plan: null }),
})

const arbitraryQuery = fc.record({
  metric: fc.constantFrom<AnalyticsMetric[]>("events", "visitors", "sessions", "users"),
  event: fc.option(fc.constantFrom("pageview", "signup"), { nil: undefined }),
  every: fc.option(fc.constantFrom<AnalyticsInterval[]>("hour", "day", "week", "month"), { nil: undefined }),
  by: fc.option(fc.constantFrom<AnalyticsField[]>("path", "name", "user", "props.plan", "props.total", "props.paid", "props.a.b"), { nil: undefined }),
  where: fc.constantFrom<ResolvedAnalyticsQuery["where"][]>([], [["path", "/docs/it's"]], [["props.plan", "pro"]], [["props.paid", true]], [["path", null]]),
  limit: fc.constantFrom(1, 2, 10),
})

function sorted(rows: Awaited<ReturnType<NonNullable<AnalyticsDriver["query"]>>>, keepOrder: boolean) {
  const text = rows.map(row => JSON.stringify([row.group, row.time, row.value]))
  return keepOrder ? text : text.sort()
}

describe.each(Object.keys(drivers))("%s driver", (name) => {
  let target: Awaited<ReturnType<(typeof drivers)[string]>>
  beforeAll(async () => {
    vi.useFakeTimers({ now, toFake: ["Date"] })
    target = await drivers[name]!()
  })
  beforeEach(() => target.clear())
  afterAll(async () => {
    await target.close?.()
    vi.useRealTimers()
  })

  it("counts events, visitors, users, and sessions that end after 30 minutes", async () => {
    const at = now - 5 * 3_600_000
    await target.driver.write([
      event({ time: at, visitor: "a", user: "u1" }),
      event({ time: at + 29 * 60_000, visitor: "a" }),
      event({ time: at + 59 * 60_000, visitor: "a" }),
      event({ time: at, visitor: "b" }),
      event({ time: at }),
      event({ time: since - 1, visitor: "c" }),
    ])
    const values = await Promise.all((["events", "visitors", "users", "sessions"] as const).map(metric => target.driver.query!(query({ metric }))))
    expect(values).toEqual([[{ value: 5 }], [{ value: 2 }], [{ value: 1 }], [{ value: 3 }]])
  })

  it("keeps the whole visitor session when filtering by user", async () => {
    const minute = 60_000
    await target.driver.write([
      event({ time: since, visitor: "a", user: "u1", path: "/" }),
      event({ time: since + 20 * minute, visitor: "a", name: "click" }),
      event({ time: since + 40 * minute, visitor: "a", user: "u1", path: "/" }),
      event({ time: since + 70 * minute, visitor: "a", user: "u1", path: "/" }),
      event({ time: since, visitor: "b", user: "u1", path: "/" }),
      event({ time: since, visitor: "c", user: "u2", path: "/other" }),
      event({ time: since, user: "u1", path: "/" }),
      event({ time: since + 120 * minute, user: "u1", path: "/" }),
    ])
    const total = query({ metric: "sessions", event: "pageview", where: [["user", "u1"]] })
    expect(await target.driver.query!(total)).toEqual([{ value: 3 }])
    expect(await target.driver.query!({ ...total, event: "click" })).toEqual([{ value: 0 }])
    const rows = await target.driver.query!({ ...total, by: "path", every: "hour" })
    expect(rows.toSorted((left, right) => String(left.time).localeCompare(String(right.time)))).toEqual([
      { group: "/", time: new Date(since).toISOString(), value: 2 },
      { group: "/", time: new Date(since + 60 * minute).toISOString(), value: 1 },
      { group: "/", time: new Date(since + 120 * minute).toISOString(), value: 0 },
    ])
  })

  it("starts weeks on Monday in UTC", async () => {
    await target.driver.write([event({ time: Date.parse("2026-12-20T23:59:59Z") }), event({ time: Date.parse("2026-12-21T00:00:00Z") })])
    const rows = await target.driver.query!(query({ every: "week" }))
    expect(rows.map(row => row.time).sort()).toEqual(["2026-12-14T00:00:00.000Z", "2026-12-21T00:00:00.000Z"])
  })

  it("answers every query as the reference does", async () => {
    await fc.assert(fc.asyncProperty(fc.array(arbitraryEvent, { maxLength: 25 }), fc.array(arbitraryQuery, { minLength: 1, maxLength: 6 }), async (list, queries) => {
      await target.clear()
      const reference = createMemoryAnalyticsDriver()
      const events = list.map(event)
      if (events.length) await target.driver.write(events)
      await reference.write(events)
      for (const fields of queries) {
        const input = query(fields)
        const keepOrder = !input.every
        expect(sorted(await target.driver.query!(input), keepOrder)).toEqual(sorted(await reference.query!(input), keepOrder))
      }
      const steps = ["pageview", "signup", "order_paid"]
      expect(await target.driver.funnel!({ ...range, steps })).toEqual(await reference.funnel!({ ...range, steps }))
    }), { numRuns: name === "memory" ? 1 : 40 })
  })

  it("removes a deleted user and keeps the counts", async () => {
    await target.driver.write([event({ time: now - day, user: "u1" }), event({ time: now - day, user: "u2" })])
    await target.driver.deleteUser!("u1")
    expect(await target.driver.query!(query({ metric: "users" }))).toEqual([{ value: 1 }])
    expect(await target.driver.query!(query())).toEqual([{ value: 2 }])
  })

  it("keeps one salt for a day and changes it the next day", async () => {
    const today = await target.driver.salt("2026-12-22")
    expect(today.length).toBeGreaterThan(20)
    expect(await target.driver.salt("2026-12-22")).toBe(today)
    expect(await target.driver.salt("2026-12-23")).not.toBe(today)
  })
})

function captureSqliteStatements(client: ReturnType<typeof createClient>, onStatement: (sql: string, args: InArgs) => void): () => void {
  const original = client.execute.bind(client)
  const wrapped: typeof client.execute = (statement: InStatement | string, args?: InArgs) => {
    if (typeof statement === "string") {
      onStatement(statement, args ?? [])
      return original(statement, args)
    }
    onStatement(statement.sql, statement.args ?? [])
    return original(statement)
  }
  client.execute = wrapped
  return () => { client.execute = original }
}

describe("database indexes and bounded retention", () => {
  it("keeps a 50-group session series within D1's 100-parameter limit", async () => {
    const client = createClient({ url: ":memory:" })
    try {
      await client.executeMultiple(analyticsTables.join(";\n"))
      const driver = createDatabaseAnalyticsDriver(drizzle({ client }))
      await driver.write(Array.from({ length: 50 }, (_, index) => event({ time: since, visitor: "v", user: "alice", path: `/${index}` })))
      const bindings: number[] = []
      const restore = captureSqliteStatements(client, (_, args) => bindings.push(Object.keys(args).length))
      const rows = await driver.query!(query({ metric: "sessions", where: [["user", "alice"]], by: "path", every: "hour", limit: 50 }))
      restore()
      expect(rows).toHaveLength(50)
      expect(bindings).toHaveLength(2)
      expect(Math.max(...bindings)).toBeLessThanOrEqual(100)
    }
    finally {
      client.close()
    }
  })

  it("uses the partial user index for deleteUser on SQLite", async () => {
    const client = createClient({ url: ":memory:" })
    try {
      await client.executeMultiple(analyticsTables.join(";\n"))
      const driver = createDatabaseAnalyticsDriver(drizzle({ client }))
      await driver.write(Array.from({ length: 200 }, (_, index) => event({ time: now - day, user: index === 0 ? "alice" : index === 1 ? "bob" : null })))
      let deleteSql = ""
      let deleteArgs: InArgs = []
      const restore = captureSqliteStatements(client, (text, args) => {
        deleteSql = text
        deleteArgs = args
      })
      await driver.deleteUser!("alice")
      restore()
      const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${deleteSql}`, args: deleteArgs })
      const details = plan.rows.map(row => String(row.detail)).join("\n")
      expect(details).toContain("USING INDEX vitehub_analytics_events_user")
      expect(details).not.toContain("SCAN vitehub_analytics_events")
      expect(await driver.query!(query({ metric: "users" }))).toEqual([{ value: 1 }])
    }
    finally {
      client.close()
    }
  })

  it("uses the partial user index for deleteUser on Postgres", async () => {
    const client = new PGlite()
    try {
      await client.exec(analyticsPostgresTables.join(";\n"))
      const driver = createDatabaseAnalyticsDriver(drizzlePostgres({ client }))
      await driver.write(Array.from({ length: 500 }, (_, index) => event({ time: now - day, user: index === 0 ? "alice" : index === 1 ? "bob" : null })))
      await client.exec("ANALYZE vitehub_analytics_events")
      let deleteSql = ""
      let deleteParams: unknown[] = []
      const original = client.query.bind(client)
      vi.spyOn(client, "query").mockImplementation(async (text, params, options) => {
        deleteSql = text
        deleteParams = params ?? []
        return original(text, params, options)
      })
      await driver.deleteUser!("alice")
      vi.restoreAllMocks()
      const explained = await client.query<Record<string, string>>(`EXPLAIN ${deleteSql}`, deleteParams)
      const plan = explained.rows.map(row => Object.values(row)[0]).join("\n")
      expect(plan).toContain("vitehub_analytics_events_user")
      expect(plan).not.toContain("Seq Scan")
      expect(await driver.query!(query({ metric: "users" }))).toEqual([{ value: 1 }])
    }
    finally {
      await client.close()
    }
  })

  it("resumes retention on a new driver and retries failed cleanup before storing the event", async () => {
    const client = createClient({ url: ":memory:" })
    try {
      await client.executeMultiple(analyticsTables.join(";\n"))
      const create = () => createDatabaseAnalyticsDriver(drizzle({ client }), { retention: "30d" })
      const first = create()
      for (let batch = 0; batch < 5; batch++) await first.write(Array.from({ length: 250 }, () => event({ time: 1 })))
      const salt = await first.salt("2026-12-22")
      const next = create()
      expect(await next.salt("2026-12-22")).toBe(salt)
      await client.execute("CREATE TRIGGER fail_cleanup BEFORE DELETE ON vitehub_analytics_events BEGIN SELECT RAISE(ABORT, 'cleanup failed'); END")
      await expect(next.write([event({ time: now })])).rejects.toThrow()
      const count = async () => Number((await client.execute("SELECT count(*) AS total FROM vitehub_analytics_events")).rows[0]?.total)
      expect(await count()).toBe(250)
      await client.execute("DROP TRIGGER fail_cleanup")
      await next.write([event({ time: now })])
      expect(await count()).toBe(1)
    }
    finally {
      client.close()
    }
  })

  it("bounds daily retention deletes to 1,000 rows per batch and drains across writes and consecutive days on SQLite", async () => {
    const client = createClient({ url: ":memory:" })
    try {
      await client.executeMultiple(analyticsTables.join(";\n"))
      const driver = createDatabaseAnalyticsDriver(drizzle({ client }), { retention: "30d" })
      const dayOneExpired = Date.parse("2026-11-21T12:00:00Z")
      const dayTwoExpired = Date.parse("2026-11-22T12:00:00Z")
      const freshTime = Date.parse("2026-12-20T00:00:00Z")
      const rows = [
        ...Array.from({ length: 1_250 }, (_, index) => event({ time: dayOneExpired + index, visitor: "expired" })),
        ...Array.from({ length: 1_250 }, (_, index) => event({ time: dayTwoExpired + index })),
        ...Array.from({ length: 5 }, (_, index) => event({ time: freshTime + index })),
      ]
      for (let offset = 0; offset < rows.length; offset += 250) await driver.write(rows.slice(offset, offset + 250))

      let retentionSql = ""
      let retentionArgs: InArgs = []
      let deleteCount = 0
      const restore = captureSqliteStatements(client, (text, args) => {
        if (text.toLowerCase().includes('delete from "vitehub_analytics_events"')) {
          retentionSql = text
          retentionArgs = args
          deleteCount++
        }
      })
      await driver.salt("2026-12-22")
      const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${retentionSql}`, args: retentionArgs })
      const details = plan.rows.map(row => String(row.detail)).join("\n")
      expect(details).toContain("USING COVERING INDEX vitehub_analytics_events_time")
      expect(details).toContain("USING INTEGER PRIMARY KEY (rowid=?)")

      const afterDayOneSalt = await client.execute("SELECT count(*) AS total FROM vitehub_analytics_events")
      expect(Number(afterDayOneSalt.rows[0]?.total)).toBe(1_505)
      expect(await driver.query!(query({ since: 0 }))).toEqual([{ value: 1_255 }])
      expect(await driver.funnel!({ since: 0, until: now, steps: ["pageview", "pageview"] })).toEqual([
        { event: "pageview", visitors: 0 },
        { event: "pageview", visitors: 0 },
      ])

      await driver.write([event({ time: freshTime + 100 })])
      const afterDayOneDrain = await client.execute("SELECT count(*) AS total FROM vitehub_analytics_events")
      expect(Number(afterDayOneDrain.rows[0]?.total)).toBe(1_256)

      const deletesBeforeIdleWrite = deleteCount
      await driver.write([event({ time: freshTime + 101 })])
      expect(deleteCount).toBe(deletesBeforeIdleWrite)

      await driver.salt("2026-12-23")
      const afterDayTwoSalt = await client.execute("SELECT count(*) AS total FROM vitehub_analytics_events")
      expect(Number(afterDayTwoSalt.rows[0]?.total)).toBe(257)

      await driver.write([event({ time: freshTime + 102 })])
      restore()
      const afterDayTwoDrain = await client.execute("SELECT count(*) AS total FROM vitehub_analytics_events")
      expect(Number(afterDayTwoDrain.rows[0]?.total)).toBe(8)
    }
    finally {
      client.close()
    }
  })

  it("bounds daily retention deletes to 1,000 rows per batch with a Tid Scan and drains across writes and consecutive days on Postgres", async () => {
    const client = new PGlite()
    try {
      await client.exec(analyticsPostgresTables.join(";\n"))
      const driver = createDatabaseAnalyticsDriver(drizzlePostgres({ client }), { retention: "30d" })
      const dayOneExpired = Date.parse("2026-11-21T12:00:00Z")
      const dayTwoExpired = Date.parse("2026-11-22T12:00:00Z")
      const freshTime = Date.parse("2026-12-20T00:00:00Z")
      const rows = [
        ...Array.from({ length: 1_250 }, (_, index) => event({ time: dayOneExpired + index, visitor: "expired" })),
        ...Array.from({ length: 1_250 }, (_, index) => event({ time: dayTwoExpired + index })),
        ...Array.from({ length: 2_500 }, (_, index) => event({ time: freshTime + index })),
      ]
      for (let offset = 0; offset < rows.length; offset += 500) await driver.write(rows.slice(offset, offset + 500))
      await client.exec("ANALYZE vitehub_analytics_events")

      let retentionSql = ""
      let retentionParams: unknown[] = []
      let simulateOverlap = false
      let deleteCount = 0
      const original = client.query.bind(client)
      vi.spyOn(client, "query").mockImplementation(async (text, params, options) => {
        if (text.toLowerCase().includes('delete from "vitehub_analytics_events"')) {
          retentionSql = text
          if (simulateOverlap) return original(text.replace("where ctid", "where false and ctid"), params, options)
          retentionParams = params ?? []
          deleteCount++
        }
        return original(text, params, options)
      })
      await driver.salt("2026-12-22")

      const explained = await original<Record<string, string>>(`EXPLAIN ${retentionSql}`, retentionParams)
      const plan = explained.rows.map(row => Object.values(row)[0]).join("\n")
      expect(plan).toContain("Tid Scan")

      const afterDayOneSalt = await original<{ total: string }>("SELECT count(*) AS total FROM vitehub_analytics_events")
      expect(Number(afterDayOneSalt.rows[0]?.total)).toBe(4_000)
      expect(await driver.query!(query({ since: 0 }))).toEqual([{ value: 3_750 }])
      expect(await driver.funnel!({ since: 0, until: now, steps: ["pageview", "pageview"] })).toEqual([
        { event: "pageview", visitors: 0 },
        { event: "pageview", visitors: 0 },
      ])

      const fresh = event({ time: freshTime + 5_000 })
      simulateOverlap = true
      await driver.write([fresh])
      simulateOverlap = false
      await driver.write([fresh])
      const afterDayOneDrain = await original<{ total: string }>("SELECT count(*) AS total FROM vitehub_analytics_events")
      expect(Number(afterDayOneDrain.rows[0]?.total)).toBe(3_751)

      const deletesBeforeIdleWrite = deleteCount
      await driver.write([event({ time: freshTime + 5_001 })])
      expect(deleteCount).toBe(deletesBeforeIdleWrite)

      simulateOverlap = true
      await driver.salt("2026-12-23")
      simulateOverlap = false
      const afterDayTwoSalt = await original<{ total: string }>("SELECT count(*) AS total FROM vitehub_analytics_events")
      expect(Number(afterDayTwoSalt.rows[0]?.total)).toBe(3_752)

      await driver.write([event({ time: freshTime + 5_002 })])
      await driver.write([fresh])
      vi.restoreAllMocks()
      const afterDayTwoDrain = await client.query<{ total: string }>("SELECT count(*) AS total FROM vitehub_analytics_events")
      expect(Number(afterDayTwoDrain.rows[0]?.total)).toBe(2_503)
    }
    finally {
      await client.close()
    }
  })
})

it("reads a finished day of any size from KV, and refuses a running day of more than 2,000 keys", async () => {
  vi.useFakeTimers({ now, toFake: ["Date"] })
  const kv = memoryKV()
  const driver = createKVAnalyticsDriver(kv)
  await Promise.all(Array.from({ length: 2001 }, () => driver.write([event({ time: now })])))
  await expect(driver.query!(query({ until: now + 1 }))).rejects.toMatchObject({ code: "ANALYTICS_RANGE_TOO_LARGE" })
  vi.setSystemTime(now + day)
  expect(await driver.query!(query({ until: now + 1 }))).toEqual([{ value: 2001 }])
  const list = vi.spyOn(kv, "list")
  expect(await driver.query!(query({ since: now, until: now + 1 }))).toEqual([{ value: 2001 }])
  expect(list.mock.calls.map(([options]) => options?.prefix)).toEqual(["vitehub:analytics:user:2026-12-22:"])
  list.mockRestore()
  await kv.delete("vitehub:analytics:day:2026-12-22")
  const errors = defineErrors({
    docs: "https://vitehub.dev/docs/kv/diagnostics",
    codes: { KV_VALUE_TOO_LARGE: { why: "The joined key exceeds the store limit.", fix: "Read the event keys." } },
  })
  vi.spyOn(kv, "set").mockResolvedValue([errors.KV_VALUE_TOO_LARGE(), undefined])
  expect(await driver.query!(query({ until: now + 1 }))).toEqual([{ value: 2001 }])
  vi.useRealTimers()
})

describe("KV user deletion", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ["Date"] })
    return () => { vi.useRealTimers() }
  })

  it("cannot put a deleted user back when a reader finishes joining yesterday", async () => {
    const kv = memoryKV()
    const writer = createKVAnalyticsDriver(kv)
    const anonymous = event({ time: now - day })
    await writer.write([anonymous, event({ time: now - day, user: "forgotten" }), event({ time: now - day, user: "kept" })])
    const reader = createKVAnalyticsDriver({
      ...kv,
      async list(options) {
        const page = await kv.list(options)
        if (options?.prefix === "vitehub:analytics:user:2026-12-21:") await writer.deleteUser!("forgotten")
        return page
      },
    })
    await reader.query!(query({ since: now - day }))
    expect(kv.values.get("vitehub:analytics:day:2026-12-21")).toEqual([anonymous])
    expect(JSON.stringify([...kv.values])).not.toContain("forgotten")
    expect(await writer.query!(query({ metric: "users" }))).toEqual([{ value: 1 }])
    expect(await writer.query!(query())).toEqual([{ value: 3 }])
  })

  it("caches anonymous events on a mixed day and scans only signed-in keys for deletion", async () => {
    const kv = memoryKV()
    const driver = createKVAnalyticsDriver(kv)
    await driver.write([event({ time: now - day }), event({ time: now - day, user: "alice" })])
    expect(await driver.query!(query())).toEqual([{ value: 2 }])
    const list = vi.spyOn(kv, "list")
    await driver.deleteUser!("alice")
    expect(list.mock.calls.every(([options]) => options?.prefix?.startsWith("vitehub:analytics:user:"))).toBe(true)
    expect(await driver.query!(query({ since: now - day, until: now - day + 1 }))).toEqual([{ value: 2 }])
    expect(JSON.stringify([...kv.values])).not.toContain("alice")
    expect(kv.values.get("vitehub:analytics:day:2026-12-21")).toHaveLength(1)
  })

  it("limits signed-in keys across finished days", async () => {
    const kv = memoryKV()
    const driver = createKVAnalyticsDriver(kv)
    await Promise.all(Array.from({ length: 2001 }, (_, index) => driver.write([event({ time: now - (index % 2 + 1) * day, user: "alice" })])))
    await expect(driver.query!(query())).rejects.toMatchObject({ code: "ANALYTICS_RANGE_TOO_LARGE" })
  })

  it("keeps both deletions when two servers forget users from the same batch", async () => {
    const kv = memoryKV()
    const first = createKVAnalyticsDriver(kv)
    const second = createKVAnalyticsDriver(kv)
    await first.write([event({ time: now - day, user: "alice" }), event({ time: now - day, user: "bob" })])
    expect(kv.values.size).toBe(2)
    await first.query!(query())
    await Promise.all([first.deleteUser!("alice"), second.deleteUser!("bob")])
    expect(JSON.stringify([...kv.values])).not.toMatch(/alice|bob/)
    expect(await first.query!(query({ metric: "users" }))).toEqual([{ value: 0 }])
    expect(await first.query!(query())).toEqual([{ value: 2 }])
  })

  it("deletes a user across retention days in parallel batches and reads day parts concurrently", async () => {
    const kv = memoryKV()
    const seeder = createKVAnalyticsDriver(kv)
    for (let d = 0; d < 40; d++) {
      await seeder.write([event({ time: now - d * day, user: "alice" })])
      await seeder.write([event({ time: now - d * day, user: d % 4 === 0 ? "alice" : "bob" }), event({ time: now - d * day })])
    }
    let inFlight = 0
    let peak = 0
    const slow: typeof kv = {
      ...kv,
      async list(options) {
        peak = Math.max(peak, ++inFlight)
        await new Promise(resolve => setTimeout(resolve, 2))
        inFlight--
        return kv.list(options)
      },
      async set(key, value, options) {
        peak = Math.max(peak, ++inFlight)
        await new Promise(resolve => setTimeout(resolve, 2))
        inFlight--
        return kv.set(key, value, options)
      },
    }
    const driver = createKVAnalyticsDriver(slow)
    await driver.deleteUser!("alice")
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(16)
    expect(JSON.stringify([...kv.values])).not.toContain("alice")
    expect(await seeder.query!(query({ since: now - 45 * day, metric: "users" }))).toEqual([{ value: 1 }])

    peak = 0
    await driver.query!(query({ since: now, until: now + 1 }))
    expect(peak).toBe(2)
  })
})

describe("database funnel and indexes", () => {
  it("runs a multi-step funnel in one SQL query and enforces range, order, and zero matches", async () => {
    const client = createClient({ url: ":memory:" })
    await client.executeMultiple(analyticsTables.join(";\n"))
    const indexRows = (await client.execute("select name from sqlite_master where type = 'index' and tbl_name = 'vitehub_analytics_events'")).rows
    expect(indexRows.map(row => row.name)).toEqual(expect.arrayContaining([
      "vitehub_analytics_events_user",
      "vitehub_analytics_events_name_time_visitor",
      "vitehub_analytics_events_name_visitor_time",
    ]))

    let queries = 0
    const tracked = Object.assign(Object.create(client), {
      execute: async (stmt: Parameters<typeof client.execute>[0]) => {
        queries++
        return client.execute(stmt)
      },
    })
    const driver = createDatabaseAnalyticsDriver(drizzle({ client: tracked }))

    queries = 0
    expect(await driver.funnel!({ since, until: now, steps: ["s1", "s2", "s3", "s4"] })).toEqual([
      { event: "s1", visitors: 0 },
      { event: "s2", visitors: 0 },
      { event: "s3", visitors: 0 },
      { event: "s4", visitors: 0 },
    ])
    expect(queries).toBe(1)

    await driver.write([
      event({ time: since - 1, name: "s1", visitor: "early" }),
      event({ time: since + 10, name: "s2", visitor: "early" }),
      event({ time: since + 10, name: "s1", visitor: "same-ts" }),
      event({ time: since + 10, name: "s2", visitor: "same-ts" }),
      event({ time: since + 20, name: "s3", visitor: "same-ts" }),
      event({ time: now, name: "s4", visitor: "same-ts" }),
      event({ time: since + 50, name: "s1", visitor: "reversed" }),
      event({ time: since + 40, name: "s2", visitor: "reversed" }),
      event({ time: since + 10, name: "s1", visitor: null }),
      event({ time: since + 20, name: "s2", visitor: null }),
    ])

    queries = 0
    expect(await driver.funnel!({ since, until: now, steps: ["s1", "s2", "s3", "s4"] })).toEqual([
      { event: "s1", visitors: 2 },
      { event: "s2", visitors: 1 },
      { event: "s3", visitors: 1 },
      { event: "s4", visitors: 0 },
    ])
    expect(queries).toBe(1)
    client.close()
  })

  it("creates user and funnel covering indexes in Postgres", async () => {
    const pg = new PGlite()
    await pg.exec(analyticsPostgresTables.join(";\n"))
    const result = await pg.query<{ indexname: string }>("select indexname from pg_indexes where tablename = 'vitehub_analytics_events'")
    expect(result.rows.map(row => row.indexname)).toEqual(expect.arrayContaining([
      "vitehub_analytics_events_user",
      "vitehub_analytics_events_name_time_visitor",
      "vitehub_analytics_events_name_visitor_time",
    ]))
    await pg.close()
  })

  it("uses the time-ordered covering index and previous-driven funnel joins on SQLite", async () => {
    const client = createClient({ url: ":memory:" })
    try {
      await client.executeMultiple(analyticsTables.join(";\n"))
      const driver = createDatabaseAnalyticsDriver(drizzle({ client }), { retention: "30d" })
      const cutoff = Date.parse("2026-11-22T00:00:00Z")
      const recent = now - 6 * 3_600_000
      const seed = [
        ...Array.from({ length: 400 }, (_, index) => event({ time: cutoff + (index % 25) * day, name: "pageview", visitor: index % 5 === 0 ? null : `old-${index}` })),
        event({ time: recent, name: "pageview", visitor: "v1" }),
        event({ time: recent, name: "signup", visitor: "v1" }),
        event({ time: recent, name: "checkout", visitor: "v1" }),
        event({ time: recent + 10, name: "pageview", visitor: "v2" }),
        event({ time: recent + 5, name: "signup", visitor: "v2" }),
        event({ time: recent + 20, name: "signup", visitor: "v2" }),
        event({ time: recent + 15, name: "checkout", visitor: "v2" }),
        event({ time: recent, name: "pageview", visitor: null }),
        event({ time: recent, name: "signup", visitor: null }),
        event({ time: recent + 1, name: "signup", visitor: "v3" }),
        event({ time: recent + 1, name: "pageview", visitor: "v3" }),
      ]
      for (let offset = 0; offset < seed.length; offset += 200) await driver.write(seed.slice(offset, offset + 200))
      await driver.salt("2026-12-22")
      await driver.write([
        event({ time: cutoff - 1_000, name: "pageview", visitor: "expired" }),
        event({ time: cutoff + 1_000, name: "signup", visitor: "expired" }),
      ])

      let lastSql = ""
      let lastArgs: InArgs = []
      const restore = captureSqliteStatements(client, (text, args) => {
        lastSql = text
        lastArgs = args
      })

      expect(await driver.query!(query({ event: "pageview", metric: "visitors", since: now - day, until: now }))).toEqual([{ value: 3 }])
      const visitorsPlan = (await client.execute({ sql: `EXPLAIN QUERY PLAN ${lastSql}`, args: lastArgs })).rows.map(row => String(row.detail)).join("\n")
      expect(visitorsPlan).toContain("USING COVERING INDEX vitehub_analytics_events_name_time_visitor")

      expect(await driver.funnel!({ since: now - day, until: now, steps: ["pageview", "signup", "checkout"] })).toEqual([
        { event: "pageview", visitors: 3 },
        { event: "signup", visitors: 3 },
        { event: "checkout", visitors: 1 },
      ])
      const funnelPlan = (await client.execute({ sql: `EXPLAIN QUERY PLAN ${lastSql}`, args: lastArgs })).rows.map(row => String(row.detail)).join("\n")
      restore()
      expect(funnelPlan).toContain("USING COVERING INDEX vitehub_analytics_events_name_time_visitor")
      expect(funnelPlan).toContain("SCAN step0")
      expect(funnelPlan).toContain("SCAN step1")
      expect(funnelPlan).toContain("USING COVERING INDEX vitehub_analytics_events_name_visitor_time (name=? AND visitor=? AND created_at>? AND created_at<?)")
      expect(funnelPlan).not.toContain("visitor>?)")

      expect(await driver.funnel!({ since: recent, until: recent + 1, steps: ["pageview", "signup", "checkout"] })).toEqual([
        { event: "pageview", visitors: 1 },
        { event: "signup", visitors: 1 },
        { event: "checkout", visitors: 1 },
      ])

      expect(await driver.funnel!({ since: 0, until: now, steps: ["pageview", "signup", "checkout"] })).toEqual([
        { event: "pageview", visitors: 323 },
        { event: "signup", visitors: 3 },
        { event: "checkout", visitors: 1 },
      ])
    }
    finally {
      client.close()
    }
  })

  it("uses index-only scans on Postgres for visitors and funnels while enforcing retention cutoff", async () => {
    const client = new PGlite()
    try {
      await client.exec(analyticsPostgresTables.join(";\n"))
      const driver = createDatabaseAnalyticsDriver(drizzlePostgres({ client }), { retention: "30d" })
      const cutoff = Date.parse("2026-11-22T00:00:00Z")
      const recent = now - 6 * 3_600_000
      const seed = [
        ...Array.from({ length: 1_000 }, (_, index) => event({ time: cutoff + (index % 28) * day + index, name: "pageview", visitor: index % 5 === 0 ? null : `old-${index}` })),
        ...Array.from({ length: 100 }, (_, index) => event({ time: cutoff + (index % 28) * day + index + 10, name: "signup", visitor: `old-${index * 5 + 1}` })),
        event({ time: recent, name: "pageview", visitor: "v1" }),
        event({ time: recent, name: "signup", visitor: "v1" }),
        event({ time: recent, name: "checkout", visitor: "v1" }),
        event({ time: recent + 10, name: "pageview", visitor: "v2" }),
        event({ time: recent + 5, name: "signup", visitor: "v2" }),
        event({ time: recent + 20, name: "signup", visitor: "v2" }),
        event({ time: recent + 15, name: "checkout", visitor: "v2" }),
        event({ time: recent, name: "pageview", visitor: null }),
        event({ time: recent, name: "signup", visitor: null }),
      ]
      for (let offset = 0; offset < seed.length; offset += 250) await driver.write(seed.slice(offset, offset + 250))
      await driver.salt("2026-12-22")
      await driver.write([
        event({ time: cutoff - 1_000, name: "pageview", visitor: "expired" }),
        event({ time: cutoff + 1_000, name: "signup", visitor: "expired" }),
      ])
      await client.exec("VACUUM ANALYZE vitehub_analytics_events")

      let lastSql = ""
      let lastParams: unknown[] = []
      const original = client.query.bind(client)
      vi.spyOn(client, "query").mockImplementation(async (text, params, options) => {
        lastSql = text
        lastParams = params ?? []
        return original(text, params, options)
      })

      expect(await driver.query!(query({ event: "pageview", metric: "visitors", since: now - day, until: now }))).toEqual([{ value: 2 }])
      const visitorsPlan = (await original<Record<string, string>>(`EXPLAIN ${lastSql}`, lastParams)).rows.map(row => Object.values(row)[0]).join("\n")
      expect(visitorsPlan).toContain("Index Only Scan")
      expect(visitorsPlan).toContain("vitehub_analytics_events_name_time_visitor")

      expect(await driver.funnel!({ since: now - day, until: now, steps: ["pageview", "signup", "checkout"] })).toEqual([
        { event: "pageview", visitors: 2 },
        { event: "signup", visitors: 2 },
        { event: "checkout", visitors: 1 },
      ])
      const funnelPlan = (await original<Record<string, string>>(`EXPLAIN ${lastSql}`, lastParams)).rows.map(row => Object.values(row)[0]).join("\n")
      vi.restoreAllMocks()
      expect(funnelPlan).toContain("Index Only Scan")
      expect(funnelPlan).toContain("vitehub_analytics_events_name_time_visitor")

      expect(await driver.funnel!({ since: recent, until: recent + 1, steps: ["pageview", "signup", "checkout"] })).toEqual([
        { event: "pageview", visitors: 1 },
        { event: "signup", visitors: 1 },
        { event: "checkout", visitors: 1 },
      ])

      const all = await driver.funnel!({ since: 0, until: now, steps: ["pageview", "signup", "checkout"] })
      expect(all[0]).toEqual({ event: "pageview", visitors: 802 })
      expect(all[2]).toEqual({ event: "checkout", visitors: 1 })
    }
    finally {
      await client.close()
    }
  })
})

it("orders grouped rows in one pass while preserving null groups and skipping unranked rows", () => {
  const rows = [
    { group: "b", time: "t1", value: 1 },
    { group: null, time: "t1", value: 2 },
    { group: "dropped", time: "t1", value: 9 },
    { group: "a", time: "t1", value: 3 },
    { group: "b", time: "t2", value: 4 },
  ]
  expect(orderGroupedRows(["a", null, "missing", "b"], rows, row => row.group)).toEqual([
    { group: "a", time: "t1", value: 3 },
    { group: null, time: "t1", value: 2 },
    { group: "b", time: "t1", value: 1 },
    { group: "b", time: "t2", value: 4 },
  ])
})

it("parallelizes event flushes and KV deleteUser rewrites with bounded concurrency of 10", async () => {
  const batch = Array.from({ length: 25 }, (_, index) => event({ time: now - day, user: `u-${index}` }))
  const measure = async (run: (tick: () => Promise<void>) => Promise<void>) => {
    let active = 0
    let peak = 0
    await run(async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 10))
      active--
    })
    return peak
  }

  const kvPeak = await measure(async (tick) => {
    const base = memoryKV()
    const driver = createKVAnalyticsDriver({
      ...base,
      set: async (key, value, options) => {
        await tick()
        return await base.set(key, value, options)
      },
    })
    await driver.write(batch)
  })
  expect(kvPeak).toBeGreaterThan(1)
  expect(kvPeak).toBeLessThanOrEqual(10)

  const deletePeak = await measure(async (tick) => {
    const base = memoryKV()
    const seedDriver = createKVAnalyticsDriver(base)
    for (let index = 0; index < 15; index++) {
      await seedDriver.write([event({ time: now - day, user: "victim" })])
    }
    const driver = createKVAnalyticsDriver({
      ...base,
      set: async (key, value, options) => {
        await tick()
        return await base.set(key, value, options)
      },
    })
    await driver.deleteUser!("victim")
  })
  expect(deletePeak).toBeGreaterThan(1)
  expect(deletePeak).toBeLessThanOrEqual(10)

  for (const make of [
    (fetchImpl: typeof fetch) => createPlausibleAnalyticsDriver({ domain: "example.com", fetch: fetchImpl }),
    (fetchImpl: typeof fetch) => createUmamiAnalyticsDriver({ websiteId: "site-1", fetch: fetchImpl }),
  ]) {
    const peak = await measure(async (tick) => {
      const driver = make(async () => {
        await tick()
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      })
      await driver.write(batch)
    })
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(10)
  }
})
