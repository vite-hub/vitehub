import { createClient } from "@libsql/client"
import { PGlite } from "@electric-sql/pglite"
import { defineRelations, sql } from "drizzle-orm"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { Miniflare } from "miniflare"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { afterBatchCommit, runBatchWithCommitHooks } from "../../database/src/runtime/after-commit.ts"
import { createDrizzleSqliteAdapter } from "../../database/src/runtime/drizzle-adapter.ts"
import { localLibsql } from "../../database/src/runtime/local-client.ts"
import { withPostgresBatch } from "../../database/src/runtime/postgres-batch.ts"

import { quotasPostgresTables, quotasTables } from "../src/database.ts"
import { defineQuotas } from "../src/define.ts"
import { createQuotas, deleteQuotaSubject, quotaHoldTtlMs } from "../src/quotas.ts"

import type { SQL } from "drizzle-orm"
import type { QuotasDatabase } from "../src/quotas.ts"

const drops = {
  sqlite: "CREATE TABLE drops (id text PRIMARY KEY, owner text NOT NULL, size integer NOT NULL, version integer NOT NULL, writer text)",
  postgres: "CREATE TABLE drops (id text PRIMARY KEY, owner text NOT NULL, size bigint NOT NULL, version integer NOT NULL, writer text)",
}

interface Harness {
  db: QuotasDatabase
  exec: (text: string) => Promise<void>
  batch: (statements: unknown[]) => Promise<unknown>
  rows: (query: ReturnType<typeof sql>) => Promise<Record<string, unknown>[]>
  statement: (query: ReturnType<typeof sql>) => unknown
}

async function sqlite(): Promise<Harness> {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${[...quotasTables, drops.sqlite].join(";\n")};`)
  const db = drizzle({ client })
  return {
    db,
    exec: async text => void await client.execute(text),
    batch: async statements => await runBatchWithCommitHooks(statements, () => Reflect.apply(db.batch, db, [statements])),
    rows: async query => await db.all(query),
    statement: query => db.run(query),
  }
}

let worker: Miniflare

beforeAll(async () => {
  worker = new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('quotas d1 test') } }" })
  await worker.ready
}, 120_000)

async function d1(): Promise<Harness> {
  const database = await worker.getD1Database("DB")
  const reset = ["DROP TABLE IF EXISTS drops", "DROP TABLE IF EXISTS vitehub_quota_usage", "DROP TABLE IF EXISTS vitehub_quota_holds", ...quotasTables, drops.sqlite]
  await database.batch(reset.map(statement => database.prepare(statement)))
  const db = drizzleD1(database)
  return {
    db,
    exec: async text => void await database.prepare(text).run(),
    batch: async statements => await runBatchWithCommitHooks(statements, () => Reflect.apply(db.batch, db, [statements])),
    rows: async query => await db.all(query),
    statement: query => db.run(query),
  }
}

afterAll(async () => {
  await worker?.dispose()
})

async function postgres(): Promise<Harness> {
  const client = new PGlite()
  await client.exec(`${[...quotasPostgresTables, drops.postgres].join(";\n")};`)
  const db = withPostgresBatch(drizzlePostgres({ client }))
  return {
    db,
    exec: async text => void await client.exec(text),
    batch: async statements => await Reflect.apply(db.batch, db, [statements]),
    rows: async query => (await db.execute(query)).rows as Record<string, unknown>[],
    statement: query => db.execute(query),
  }
}

const definition = defineQuotas({
  meters: {
    publishes: { per: "month" },
    runs: { per: "hour" },
    bytes: { current: id => sql`(SELECT coalesce(sum(size), 0) FROM drops WHERE owner = ${id})` },
  },
  plans: {
    free: { publishes: 5, runs: 2, bytes: 100 },
    pro: { publishes: 50, runs: null, bytes: 1000 },
  },
  plan: id => id.startsWith("pro-") ? "pro" : "free",
})

function setNow(time: number) {
  vi.spyOn(Date, "now").mockReturnValue(time)
}

afterEach(() => {
  vi.restoreAllMocks()
})

it("counts the meters in one order, whatever the key order of the amounts", async () => {
  const quotas = createQuotas(definition, { db: (await sqlite()).db })
  const meters = async (amounts: Record<string, number>) => {
    const [, hold] = await quotas.reserve("user", amounts)
    return hold!.statements().flatMap(statement => (statement as unknown as { getQuery: () => { params: unknown[] } }).getQuery().params.filter(param => param === "runs" || param === "publishes"))
  }
  const forward = await meters({ runs: 1, publishes: 1 })
  expect(forward).toEqual(["publishes", "publishes", "runs", "runs"])
  expect(await meters({ publishes: 1, runs: 1 })).toEqual(forward)
})

describe.each([["SQLite", sqlite], ["D1", d1], ["Postgres", postgres]] as const)("%s", (name, open) => {
  it("never lets concurrent reserves pass the limit", async () => {
    const { db } = await open()
    const quotas = createQuotas(definition, { db })
    const results = await Promise.all(Array.from({ length: 20 }, () => quotas.reserve("user", { publishes: 1 })))
    const holds = results.flatMap(([, hold]) => hold ? [hold] : [])
    expect(holds).toHaveLength(5)
    expect(results.filter(([error]) => error?.code === "QUOTAS_EXCEEDED")).toHaveLength(15)
    await Promise.all(holds.map(hold => hold.commit()))
    const [, state] = await quotas.read("user")
    expect(state?.meters.publishes).toMatchObject({ used: 5, limit: 5, remaining: 0 })
  })

  it("never lets two engines on one Database pass the limit", async () => {
    const { db } = await open()
    const first = createQuotas(definition, { db })
    const second = createQuotas(definition, { db })
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => (index % 2 ? first : second).reserve("user", { runs: 1 })))
    expect(results.filter(([, hold]) => hold)).toHaveLength(2)
  })

  it("aborts the whole batch of a lost update race through `when`", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    await harness.exec("INSERT INTO drops (id, owner, size, version, writer) VALUES ('d1', 'user', 10, 1, NULL)")
    const [, a] = await quotas.reserve("user", { publishes: 1, bytes: 20 })
    const [, b] = await quotas.reserve("user", { publishes: 1, bytes: 30 })
    const write = (writer: string, size: number) => harness.statement(sql`UPDATE drops SET version = version + 1, size = ${size}, writer = ${writer} WHERE id = 'd1' AND version = 1`)
    const won = (writer: string) => sql`EXISTS (SELECT 1 FROM drops WHERE id = 'd1' AND writer = ${writer})`
    await harness.batch([write("a", 30), ...a!.statements({ when: won("a") })])
    const error = await harness.batch([write("b", 40), ...b!.statements({ when: won("b") })]).then(() => undefined, (cause: unknown) => cause)
    expect(quotas.aborted(error)).toMatchObject({ code: "QUOTAS_ABORTED", status: 409 })
    expect(await harness.rows(sql`SELECT size, version, writer FROM drops`)).toEqual([{ size: 30, version: 2, writer: "a" }])
    await b![Symbol.asyncDispose]()
    const [, state] = await quotas.read("user")
    expect(state?.meters.publishes?.used).toBe(1)
    expect(state?.meters.bytes?.used).toBe(30)
    expect(await harness.rows(sql`SELECT id FROM vitehub_quota_holds`)).toEqual([])
  })

  it("counts an expired hold on commit", async () => {
    setNow(Date.parse("2026-12-23T10:00:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, slow] = await quotas.reserve("user", { publishes: 3 })
    setNow(Date.now() + quotaHoldTtlMs + 1)
    const [, other] = await quotas.reserve("user", { publishes: 2 })
    expect(other).toBeDefined()
    expect(await slow!.commit()).toEqual([undefined, undefined])
    const [, state] = await quotas.read("user")
    expect(state?.meters.publishes?.used).toBe(5)
    const [error] = await quotas.reserve("user", { publishes: 1 })
    expect(error).toMatchObject({ code: "QUOTAS_EXCEEDED", status: 429, data: { meter: "publishes", used: 5, limit: 5 } })
  })

  it("counts statements built before expiry and run after it once, beside a new reserve", async () => {
    setNow(Date.parse("2026-12-23T10:00:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, slow] = await quotas.reserve("user", { publishes: 3 })
    const statements = slow!.statements()
    setNow(Date.now() + quotaHoldTtlMs + 1)
    const [, other] = await quotas.reserve("user", { publishes: 2 })
    expect(other).toBeDefined()
    await harness.batch(statements)
    await harness.batch(statements)
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(5)
  })

  it("counts the statements of an expired hold once when the app runs them twice", async () => {
    setNow(Date.parse("2026-12-23T10:00:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { publishes: 2 })
    setNow(Date.now() + quotaHoldTtlMs + 1)
    const statements = hold!.statements()
    await harness.batch(statements)
    await harness.batch(statements)
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(2)
  })

  it("frees the key of an expired hold and still counts its commit", async () => {
    setNow(Date.parse("2026-12-23T10:00:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, slow] = await quotas.reserve("user", { publishes: 1 }, { key: "d1" })
    setNow(Date.now() + quotaHoldTtlMs + 1)
    const [, again] = await quotas.reserve("user", { publishes: 1 }, { key: "d1" })
    expect(again).toBeDefined()
    expect(await slow!.commit()).toEqual([undefined, undefined])
    expect(await again!.commit()).toEqual([undefined, undefined])
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(2)
  })

  it("counts nothing when an expired hold commits after the user was deleted", async () => {
    setNow(Date.parse("2026-12-23T10:00:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { publishes: 1 })
    setNow(Date.now() + quotaHoldTtlMs + 1)
    await deleteQuotaSubject(harness.db, "user")
    expect(await hold!.commit()).toEqual([undefined, undefined])
    expect(await harness.rows(sql`SELECT subject FROM vitehub_quota_usage`)).toEqual([])
  })

  it("counts nothing when a hold commits more than 24 hours after it expired", async () => {
    setNow(Date.parse("2026-12-23T10:00:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, late] = await quotas.reserve("user", { publishes: 3 })
    setNow(Date.now() + quotaHoldTtlMs + 24 * 60 * 60 * 1000 + 1)
    const [, other] = await quotas.reserve("user", { publishes: 1 })
    expect(other).toBeDefined()
    expect(await late!.commit()).toEqual([undefined, undefined])
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(1)
  })

  it("refuses a second pending hold with the same key", async () => {
    const { db } = await open()
    const quotas = createQuotas(definition, { db })
    const [, first] = await quotas.reserve("user", { publishes: 1 }, { key: "d1" })
    const [error] = await quotas.reserve("user", { publishes: 1 }, { key: "d1" })
    expect(error).toMatchObject({ code: "QUOTAS_BUSY", status: 409 })
    const [full] = await quotas.reserve("user", { publishes: 5 }, { key: "d1" })
    expect(full).toMatchObject({ code: "QUOTAS_BUSY", status: 409 })
    await first!.release()
    const [, again] = await quotas.reserve("user", { publishes: 1 }, { key: "d1" })
    expect(again).toBeDefined()
  })

  it("lets an amount of 0 pass over the limit after a downgrade", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    await harness.exec("INSERT INTO drops (id, owner, size, version) VALUES ('big', 'user', 500, 1)")
    const [, zero] = await quotas.reserve("user", { bytes: 0, publishes: 1 })
    expect(zero).toBeDefined()
    const [error] = await quotas.reserve("user", { bytes: 1 })
    expect(error).toMatchObject({ code: "QUOTAS_EXCEEDED", status: 403, data: { meter: "bytes", used: 500, limit: 100, resetAt: null } })
    expect(Reflect.get(error!, "headers")).toBeUndefined()
  })

  it("counts a stock meter only while the hold is pending", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { bytes: 60 })
    expect((await quotas.read("user"))[1]?.meters.bytes?.used).toBe(60)
    const [error] = await quotas.reserve("user", { bytes: 60 })
    expect(error?.code).toBe("QUOTAS_EXCEEDED")
    await hold!.commit()
    expect((await quotas.read("user"))[1]?.meters.bytes?.used).toBe(0)
  })

  it("commits the actual amounts of reserved meters only", async () => {
    const { db } = await open()
    const quotas = createQuotas(definition, { db })
    const [, hold] = await quotas.reserve("pro-user", { publishes: 10 })
    expect((await hold!.commit({ runs: 1 }))[0]?.code).toBe("QUOTAS_INPUT_INVALID")
    expect(await hold!.commit({ publishes: 3 })).toEqual([undefined, undefined])
    expect((await hold!.commit())[0]?.code).toBe("QUOTAS_HOLD_SETTLED")
    const [, state] = await quotas.read("pro-user")
    expect(state).toMatchObject({ plan: "pro", meters: { publishes: { used: 3, limit: 50 }, runs: { limit: null, remaining: null } } })
  })

  it("counts once when two commits of one hold run at the same time", async () => {
    const { db } = await open()
    const quotas = createQuotas(definition, { db })
    const [, hold] = await quotas.reserve("user", { publishes: 1 })
    const [first, second] = await Promise.all([hold!.commit(), hold!.commit(), hold!.release()])
    expect([first[0]?.code, second[0]?.code]).toEqual([undefined, "QUOTAS_HOLD_SETTLED"])
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(1)
  })

  it("keeps a hold pending when its commit fails, so a retry counts it", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { publishes: 1 })
    await harness.exec("ALTER TABLE vitehub_quota_usage RENAME TO vitehub_quota_usage_moved")
    expect((await hold!.commit())[0]?.code).toBe("QUOTAS_DATABASE_FAILED")
    await harness.exec("ALTER TABLE vitehub_quota_usage_moved RENAME TO vitehub_quota_usage")
    expect(await hold!.commit()).toEqual([undefined, undefined])
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(1)
  })

  it("marks a hold committed when its `db.batch()` commits", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db, afterBatchCommit })
    {
      await using hold = (await quotas.reserve("user", { publishes: 2 }))[1]!
      await harness.batch([...hold.statements()])
      expect((await hold.commit())[0]?.code).toBe("QUOTAS_HOLD_SETTLED")
    }
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(2)
    expect(await harness.rows(sql`SELECT id FROM vitehub_quota_holds`)).toEqual([])
  })

  it("sends no query when `await using` ends after a commit", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    {
      const [error, hold] = await quotas.reserve("user", { publishes: 1 })
      if (error) throw error
      await using _ = hold
      expect(await hold.commit()).toEqual([undefined, undefined])
      await harness.exec("ALTER TABLE vitehub_quota_holds RENAME TO vitehub_quota_holds_moved")
    }
    await harness.exec("ALTER TABLE vitehub_quota_holds_moved RENAME TO vitehub_quota_holds")
    expect(logged).not.toHaveBeenCalled()
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(1)
  })

  it("deletes the older windows of a counter when it counts", async () => {
    setNow(Date.parse("2026-12-23T09:30:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    await quotas.record("user", { runs: 1, publishes: 1 })
    await quotas.record("other", { runs: 1 })
    setNow(Date.parse("2026-12-23T10:30:00Z"))
    await quotas.record("user", { runs: 1 })
    expect(await harness.rows(sql`SELECT subject, meter, "window", used FROM vitehub_quota_usage ORDER BY subject, meter`)).toEqual([
      { subject: "other", meter: "runs", window: "2026-12-23T09", used: 1 },
      { subject: "user", meter: "publishes", window: "2026-12", used: 1 },
      { subject: "user", meter: "runs", window: "2026-12-23T10", used: 1 },
    ])
  })

  it("keeps the current counter when a late commit counts into an old window", async () => {
    setNow(Date.parse("2026-12-23T09:59:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, late] = await quotas.reserve("user", { runs: 1 })
    setNow(Date.parse("2026-12-23T10:05:00Z"))
    await quotas.record("user", { runs: 1 })
    expect(await late!.commit()).toEqual([undefined, undefined])
    expect(await harness.rows(sql`SELECT "window", used FROM vitehub_quota_usage ORDER BY "window"`)).toEqual([
      { window: "2026-12-23T09", used: 1 },
      { window: "2026-12-23T10", used: 1 },
    ])
    expect((await quotas.read("user"))[1]?.meters.runs?.used).toBe(1)
  })

  it("releases on dispose unless committed", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    {
      await using hold = (await quotas.reserve("user", { publishes: 2 }))[1]!
      expect(hold.subject).toBe("user")
    }
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(0)
    {
      await using hold = (await quotas.reserve("user", { publishes: 2 }))[1]!
      await hold.commit()
    }
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(2)
  })

  it("records, lists, and resets `per` meters", async () => {
    setNow(Date.parse("2026-12-23T10:30:00Z"))
    const { db } = await open()
    const quotas = createQuotas(definition, { db })
    expect(await quotas.record("a", { runs: 4 })).toEqual([undefined, undefined])
    await quotas.record("b", { runs: 1 })
    expect((await quotas.record("a", { bytes: 1 }))[0]?.code).toBe("QUOTAS_INPUT_INVALID")
    const [error] = await quotas.reserve("a", { runs: 1 })
    expect(error).toMatchObject({ code: "QUOTAS_EXCEEDED", data: { retryAfter: 1800, resetAt: new Date("2026-12-23T11:00:00Z") } })
    expect(Reflect.get(error!, "headers")).toEqual({ "Retry-After": "1800" })
    expect((await quotas.list({ meter: "runs" }))[1]).toEqual([
      { subject: "a", meter: "runs", window: "2026-12-23T10", used: 4 },
      { subject: "b", meter: "runs", window: "2026-12-23T10", used: 1 },
    ])
    await quotas.reset("a", "runs")
    expect((await quotas.read("a"))[1]?.meters.runs?.used).toBe(0)
    setNow(Date.parse("2026-12-23T11:00:00Z"))
    expect((await quotas.read("b"))[1]?.meters.runs?.used).toBe(0)
  })

  it("lists usage across multiple `per` meters with ties, custom limits, and empty windows", async () => {
    const threeMeters = defineQuotas({
      meters: {
        publishes: { per: "month" },
        exports: { per: "day" },
        runs: { per: "hour" },
        bytes: { current: id => sql`(SELECT coalesce(sum(size), 0) FROM drops WHERE owner = ${id})` },
      },
      plans: { free: { publishes: 100, exports: 100, runs: 100, bytes: 100 } },
      plan: () => "free",
    })
    const stockOnly = defineQuotas({
      meters: { bytes: { current: id => sql`(SELECT coalesce(sum(size), 0) FROM drops WHERE owner = ${id})` } },
      plans: { free: { bytes: 100 } },
      plan: () => "free",
    })
    const { db } = await open()
    const quotas = createQuotas(threeMeters, { db })

    setNow(Date.parse("2026-11-15T08:00:00Z"))
    await quotas.record("stale", { publishes: 99, exports: 99, runs: 99 })

    setNow(Date.parse("2026-12-23T10:30:00Z"))
    expect(await quotas.list()).toEqual([undefined, []])
    expect(await createQuotas(stockOnly, { db }).list()).toEqual([undefined, []])
    expect((await quotas.list({ meter: "bytes" }))[0]?.code).toBe("QUOTAS_INPUT_INVALID")

    await quotas.record("carol", { runs: 5 })
    await quotas.record("alice", { publishes: 5 })
    await quotas.record("bob", { exports: 5 })
    await quotas.record("dave", { publishes: 10, runs: 10 })
    await quotas.record("erin", { exports: 8 })
    await quotas.record("frank", { runs: 1 })

    const [allError, all] = await quotas.list()
    expect(allError).toBeUndefined()
    expect(all?.slice(0, 2)).toEqual(expect.arrayContaining([
      { subject: "dave", meter: "publishes", window: "2026-12", used: 10 },
      { subject: "dave", meter: "runs", window: "2026-12-23T10", used: 10 },
    ]))
    expect(all?.slice(2)).toEqual([
      { subject: "erin", meter: "exports", window: "2026-12-23", used: 8 },
      { subject: "alice", meter: "publishes", window: "2026-12", used: 5 },
      { subject: "bob", meter: "exports", window: "2026-12-23", used: 5 },
      { subject: "carol", meter: "runs", window: "2026-12-23T10", used: 5 },
      { subject: "frank", meter: "runs", window: "2026-12-23T10", used: 1 },
    ])

    expect((await quotas.list({ limit: 5 }))[1]?.slice(2)).toEqual([
      { subject: "erin", meter: "exports", window: "2026-12-23", used: 8 },
      { subject: "alice", meter: "publishes", window: "2026-12", used: 5 },
      { subject: "bob", meter: "exports", window: "2026-12-23", used: 5 },
    ])
    expect((await quotas.list({ limit: 1 }))[1]).toHaveLength(1)
    expect((await quotas.list({ limit: 1 }))[1]?.[0]).toMatchObject({ subject: "dave", used: 10 })
    expect((await quotas.list({ meter: "publishes", limit: 1 }))[1]).toEqual([
      { subject: "dave", meter: "publishes", window: "2026-12", used: 10 },
    ])

    setNow(Date.parse("2026-12-23T11:00:00Z"))
    expect((await quotas.list({ limit: 3 }))[1]).toEqual([
      { subject: "dave", meter: "publishes", window: "2026-12", used: 10 },
      { subject: "erin", meter: "exports", window: "2026-12-23", used: 8 },
      { subject: "alice", meter: "publishes", window: "2026-12", used: 5 },
    ])
    expect((await quotas.list({ meter: "runs" }))[1]).toEqual([])

    await quotas.record("zoe", { publishes: 50 })
    await quotas.record("yan", { publishes: 40 })
    expect((await quotas.list({ limit: 2 }))[1]).toEqual([
      { subject: "zoe", meter: "publishes", window: "2026-12", used: 50 },
      { subject: "yan", meter: "publishes", window: "2026-12", used: 40 },
    ])
  })

  it("counts the statements of a hold once when the app runs them twice", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { publishes: 2 })
    const statements = hold!.statements()
    await harness.batch(statements)
    await harness.batch(statements)
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(2)
  })

  it("counts once when a batch and a commit of one hold run at the same time", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { publishes: 1 })
    const results = await Promise.allSettled([harness.batch(hold!.statements()), hold!.commit()])
    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"])
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(1)
  })

  it("counts nothing when the user was deleted before the commit", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { publishes: 1 })
    await deleteQuotaSubject(harness.db, "user")
    expect(await hold!.commit()).toEqual([undefined, undefined])
    expect(await harness.rows(sql`SELECT subject FROM vitehub_quota_usage`)).toEqual([])
  })

  it("user deletion races a pending commit", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { publishes: 1 })
    const results = await Promise.allSettled([deleteQuotaSubject(harness.db, "user"), hold!.commit()])
    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"])
    expect(await harness.rows(sql`SELECT subject FROM vitehub_quota_usage`)).toEqual([])
    expect(await harness.rows(sql`SELECT id FROM vitehub_quota_holds`)).toEqual([])
  })

  it("counts a pending hold in a `per` window only when the hold was created in it", async () => {
    setNow(Date.parse("2026-12-23T09:59:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, hold] = await quotas.reserve("user", { runs: 2, bytes: 60 })
    setNow(Date.parse("2026-12-23T10:00:00Z"))
    expect((await quotas.read("user"))[1]?.meters).toMatchObject({ runs: { used: 0 }, bytes: { used: 60 } })
    const [error, next] = await quotas.reserve("user", { runs: 2, bytes: 60 })
    expect(next).toBeUndefined()
    expect(error).toMatchObject({ code: "QUOTAS_EXCEEDED", data: { meter: "bytes" } })
    expect((await quotas.reserve("user", { runs: 2 }))[1]).toBeDefined()
    await hold!.release()
  })

  it("keeps the amounts of the reserve when the caller changes its object later", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const amounts = { publishes: 1 }
    const reserved = quotas.reserve("user", amounts)
    amounts.publishes = 4
    const [, hold] = await reserved
    amounts.publishes = 5
    expect(hold!.amounts).toEqual({ publishes: 1 })
    await hold!.commit()
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(1)
  })

  it("refuses a subject that is empty or not a string before it calls `plan()`", async () => {
    const harness = await open()
    const plan = vi.fn(() => "free" as const)
    const quotas = createQuotas({ ...definition, plan }, { db: harness.db })
    for (const subject of ["", undefined, 1]) {
      // @ts-expect-error The test passes subjects that are not strings.
      const results = await Promise.all([quotas.reserve(subject, { publishes: 1 }), quotas.record(subject, { runs: 1 }), quotas.read(subject), quotas.reset(subject, "runs")])
      expect(results.map(([error]) => error)).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ code: "QUOTAS_INPUT_INVALID", status: 400 })))
    }
    expect(plan).not.toHaveBeenCalled()
    expect(await harness.rows(sql`SELECT subject FROM vitehub_quota_usage`)).toEqual([])
  })

  it("answers 500 with the plan name when `plans` does not have the plan", async () => {
    const { db } = await open()
    const quotas = createQuotas({ ...definition, plan: () => "team" }, { db })
    const [error] = await quotas.reserve("user", { publishes: 1 })
    expect(error).toMatchObject({ code: "QUOTAS_PLAN_UNKNOWN", status: 500, data: { plan: "team" }, docs: "https://vitehub.dev/docs/quotas/diagnostics/quotas_plan_unknown" })
    expect(error?.why).toContain("\"team\"")
  })

  it("answers 503 with the cause when `plan()` throws", async () => {
    const { db } = await open()
    const cause = new Error("billing is down")
    const quotas = createQuotas({ ...definition, plan: () => { throw cause } }, { db })
    const [error] = await quotas.read("user")
    expect(error).toMatchObject({ code: "QUOTAS_PLAN_FAILED", status: 503, cause, docs: "https://vitehub.dev/docs/quotas/diagnostics/quotas_plan_failed" })
    expect(error?.fix).toContain("plan()")
  })

  it.skipIf(name === "D1")("counts a hold in a transaction of the app only when the transaction commits", async () => {
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db, afterBatchCommit })
    const transaction = (run: (tx: object) => Promise<void>) => Reflect.apply(Reflect.get(harness.db, "transaction"), harness.db, [run]) as Promise<void>
    {
      await using hold = (await quotas.reserve("user", { publishes: 2 }))[1]!
      const failed = await transaction(async (tx) => {
        for (const statement of hold.statements({ transaction: tx })) await statement
        throw new Error("the app write failed")
      }).catch((error: unknown) => error)
      expect(failed).toMatchObject({ message: "the app write failed" })
    }
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(0)
    {
      await using hold = (await quotas.reserve("user", { publishes: 3 }))[1]!
      await transaction(async (tx) => {
        for (const statement of hold.statements({ transaction: tx })) await statement
      })
    }
    expect((await quotas.read("user"))[1]?.meters.publishes?.used).toBe(3)
    expect(await harness.rows(sql`SELECT id FROM vitehub_quota_holds`)).toEqual([])
  })

  it("refuses unknown meters and negative amounts", async () => {
    const { db } = await open()
    const quotas = createQuotas(definition, { db })
    expect((await quotas.reset("user", "constructor"))[0]?.code).toBe("QUOTAS_INPUT_INVALID")
    expect((await quotas.reserve("user", { other: 1 }))[0]?.code).toBe("QUOTAS_INPUT_INVALID")
    expect((await quotas.reserve("user", { publishes: -1 }))[0]?.code).toBe("QUOTAS_INPUT_INVALID")
  })
})

describe("defineQuotas", () => {
  it("refuses a plan without a limit for each meter", () => {
    // @ts-expect-error The plan has no limit for `runs`.
    expect(() => defineQuotas({ meters: { publishes: { per: "month" }, runs: { per: "hour" } }, plans: { free: { publishes: 1 } }, plan: () => "free" })).toThrow(/no limit for the meter `runs`/)
  })

  it("refuses a meter without `per` or `current`", () => {
    // @ts-expect-error A meter needs `per` or `current`.
    expect(() => defineQuotas({ meters: { publishes: {} }, plans: { free: { publishes: 1 } }, plan: () => "free" })).toThrow(/one of `per` or `current`/)
  })
})

describe("quotas query plan and dialect writes", () => {
  it("lists six periodic meters within D1's five-term compound SELECT limit", async () => {
    const { db } = await d1()
    if (!("all" in db)) throw new TypeError("Expected a D1 database")
    const daily = { per: "day" } as const
    const sixMeters = defineQuotas({
      meters: { a: daily, b: daily, c: daily, d: daily, e: daily, f: daily },
      plans: { free: { a: 10, b: 10, c: 10, d: 10, e: 10, f: 10 } },
      plan: () => "free",
    })
    const quotas = createQuotas(sixMeters, { db })
    await quotas.record("user", { a: 1, f: 5 })
    const all = vi.spyOn(db, "all")
    const [error, rows] = await quotas.list({ limit: 1 })
    expect(error).toBeUndefined()
    expect(rows).toEqual([expect.objectContaining({ meter: "f", used: 5 })])
    const query = new SQLiteDialect().sqlToQuery(all.mock.calls[0]![0] as SQL)
    expect(all).toHaveBeenCalledTimes(1)
    expect(query.sql.match(/ORDER BY used DESC, subject ASC LIMIT/g)).toHaveLength(7)

    const url = "https://d1.example.com/query"
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
      success: true,
      result: [{ success: true, results: { columns: [], rows: [] } }],
    }))
    const remote = createDrizzleSqliteAdapter({
      name: "quotas",
      cloudflare: { databaseId: "quotas", http: { url, authToken: "test" } },
    }, defineRelations({}), { missingConnection: "a URL", requireRemoteUrl: true })
    expect(await createQuotas(sixMeters, { db: remote }).list()).toEqual([undefined, []])
    expect(request).toHaveBeenCalledTimes(1)
    expect(String(request.mock.calls[0]![1]?.body)).toContain("UNION ALL")
  })

  it("merges nested D1 groups at the 100-parameter limit in global usage order", async () => {
    const { db } = await d1()
    const names = Array.from({ length: 33 }, (_, index) => `meter${index}`)
    const quotas = createQuotas(defineQuotas({
      meters: Object.fromEntries(names.map(name => [name, { per: "day" } as const])),
      plans: { free: Object.fromEntries(names.map(name => [name, 10])) },
      plan: () => "free",
    }), { db })
    await quotas.record("b", { meter0: 8, meter32: 9 })
    await quotas.record("a", { meter16: 8, meter31: 7 })
    const [error, rows] = await quotas.list({ limit: 3 })
    expect(error).toBeUndefined()
    expect(rows?.map(row => row.meter)).toEqual(["meter32", "meter16", "meter0"])
  })

  it("lists 34 meters within the local D1 parameter limit", async () => {
    const db = createDrizzleSqliteAdapter({
      name: "quotas",
      connection: { url: ":memory:" },
      cloudflare: { binding: "DB" },
      localLimits: "d1",
    }, defineRelations({}), { libsql: localLibsql, missingConnection: "a URL", requireRemoteUrl: false })
    for (const statement of quotasTables) await db.run(sql.raw(statement))
    const names = Array.from({ length: 34 }, (_, index) => `meter${index}`)
    const quotas = createQuotas(defineQuotas({
      meters: Object.fromEntries(names.map(name => [name, { per: "day" } as const])),
      plans: { free: Object.fromEntries(names.map(name => [name, 10])) },
      plan: () => "free",
    }), { db })
    expect(await quotas.list()).toEqual([undefined, []])
  })

  it("uses the covering meter/window index for single- and multi-meter list() on SQLite and Postgres", async () => {
    setNow(Date.parse("2026-12-23T10:30:00Z"))
    const lite = await sqlite()
    if (!("all" in lite.db)) throw new TypeError("Expected a SQLite database")
    const liteAll = vi.spyOn(lite.db, "all")
    const liteQuotas = createQuotas(definition, { db: lite.db })
    await liteQuotas.list({ meter: "publishes", limit: 20 })
    await liteQuotas.list({ limit: 20 })
    const [singleQuery, multiQuery] = liteAll.mock.calls.map(([query]) => query as SQL)
    liteAll.mockRestore()

    const singlePlan = (await lite.rows(sql`EXPLAIN QUERY PLAN ${singleQuery!}`)).map(row => String(row.detail))
    expect(singlePlan.some(detail => detail.includes("vitehub_quota_usage_meter_window"))).toBe(true)
    expect(singlePlan.some(detail => detail.includes("TEMP B-TREE"))).toBe(false)
    expect(singlePlan.some(detail => detail.includes("MULTI-INDEX OR"))).toBe(false)

    const multiPlan = (await lite.rows(sql`EXPLAIN QUERY PLAN ${multiQuery!}`)).map(row => String(row.detail))
    expect(multiPlan.filter(detail => detail.includes("vitehub_quota_usage_meter_window"))).toHaveLength(2)
    expect(multiPlan.some(detail => detail.includes("UNION ALL"))).toBe(true)
    expect(multiPlan.some(detail => detail.includes("MULTI-INDEX OR"))).toBe(false)

    const pg = await postgres()
    const values = Array.from({ length: 500 }, (_, index) => {
      const subject = `u${String(index).padStart(4, "0")}`
      return `('${subject}','publishes','2026-12',${index}),('${subject}','runs','2026-12-23T10',${500 - index})`
    }).join(",")
    await pg.exec(`INSERT INTO vitehub_quota_usage (subject, meter, "window", used) VALUES ${values}`)
    await pg.exec("VACUUM ANALYZE vitehub_quota_usage")
    if (!("execute" in pg.db)) throw new TypeError("Expected a Postgres database")
    const pgExecute = vi.spyOn(pg.db, "execute")
    const pgQuotas = createQuotas(definition, { db: pg.db })
    await pgQuotas.list({ limit: 20 })
    const [pgMultiQuery] = pgExecute.mock.calls.map(([query]) => query as SQL)
    pgExecute.mockRestore()

    const pgPlan = (await pg.rows(sql`EXPLAIN ${pgMultiQuery!}`)).map(row => String(row["QUERY PLAN"])).join("\n")
    expect(pgPlan).toContain("Merge Append")
    expect(pgPlan).toContain("vitehub_quota_usage_meter_window")
    expect(pgPlan).not.toContain("Seq Scan")
  })

  it("skips the Postgres row-lock UPDATE on SQLite statements and keeps it on Postgres", async () => {
    const lite = await sqlite()
    const liteQuotas = createQuotas(definition, { db: lite.db })
    const [, liteHold] = await liteQuotas.reserve("user", { publishes: 1 })
    const liteSql = liteHold!.statements().map(statement => (statement as unknown as { getQuery: () => { sql: string } }).getQuery().sql)
    expect(liteSql.some(text => text.includes("UPDATE vitehub_quota_holds SET expires_at = expires_at"))).toBe(false)
    expect(liteSql).toHaveLength(3)

    const pg = await postgres()
    const pgQuotas = createQuotas(definition, { db: pg.db })
    const [, pgHold] = await pgQuotas.reserve("user", { publishes: 1 })
    expect(pgHold!.statements()).toHaveLength(4)
  })
})
