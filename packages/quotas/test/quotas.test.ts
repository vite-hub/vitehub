import { createClient } from "@libsql/client"
import { PGlite } from "@electric-sql/pglite"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { withPostgresBatch } from "../../database/src/runtime/postgres-batch.ts"

import { quotasPostgresTables, quotasTables } from "../src/database.ts"
import { createQuotas, defineQuotas, quotaHoldTtlMs } from "../src/index.ts"

import type { QuotasDatabase } from "../src/index.ts"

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
    batch: async statements => await Reflect.apply(db.batch, db, [statements]),
    rows: async query => await db.all(query),
    statement: query => db.run(query),
  }
}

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

afterEach(() => {
  vi.useRealTimers()
})

describe.each([["SQLite", sqlite], ["Postgres", postgres]] as const)("%s", (_, open) => {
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
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-23T10:00:00Z"))
    const harness = await open()
    const quotas = createQuotas(definition, { db: harness.db })
    const [, slow] = await quotas.reserve("user", { publishes: 3 })
    vi.setSystemTime(Date.now() + quotaHoldTtlMs + 1)
    const [, other] = await quotas.reserve("user", { publishes: 2 })
    expect(other).toBeDefined()
    expect(await harness.rows(sql`SELECT count(*) AS n FROM vitehub_quota_holds WHERE id = ${slow!.id}`)).toEqual([{ n: 0 }])
    expect(await slow!.commit()).toEqual([undefined, undefined])
    const [, state] = await quotas.read("user")
    expect(state?.meters.publishes?.used).toBe(5)
    const [error] = await quotas.reserve("user", { publishes: 1 })
    expect(error).toMatchObject({ code: "QUOTAS_EXCEEDED", status: 429, data: { meter: "publishes", used: 5, limit: 5 } })
  })

  it("refuses a second pending hold with the same key", async () => {
    const { db } = await open()
    const quotas = createQuotas(definition, { db })
    const [, first] = await quotas.reserve("user", { publishes: 1 }, { key: "d1" })
    const [error] = await quotas.reserve("user", { publishes: 1 }, { key: "d1" })
    expect(error).toMatchObject({ code: "QUOTAS_BUSY", status: 409 })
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
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-23T10:30:00Z"))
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
    vi.setSystemTime(new Date("2026-12-23T11:00:00Z"))
    expect((await quotas.read("b"))[1]?.meters.runs?.used).toBe(0)
  })

  it("refuses unknown meters and negative amounts", async () => {
    const { db } = await open()
    const quotas = createQuotas(definition, { db })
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
