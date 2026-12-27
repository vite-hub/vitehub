import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useDatabaseRateLimit } from "../src/rate-limit.ts"
import { schemaDatabaseKey } from "../src/runtime/after-commit.ts"
import { queryRows } from "../src/runtime/idempotency.ts"
import { createDatabaseRateLimit } from "../src/runtime/rate-limit.ts"
import { sharedRuntimeKey } from "../src/runtime/shared-runtime.ts"

import type { SQL } from "drizzle-orm"
import type { IdempotencyDatabase } from "../src/runtime/idempotency.ts"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const request = new Request("https://example.test/")
const policy = { limit: 2, window: "1m" } as const

it("returns a failed result when no default Database can be selected", async () => {
  vi.stubGlobal(sharedRuntimeKey, () => ({ configured: new Set(["analytics", "reports"]), databases: {} }))

  await expect(useDatabaseRateLimit()(request, "forms", { key: "a", ...policy })).resolves.toEqual([
    expect.objectContaining({ code: "DATABASE_NAME_REQUIRED" }),
    undefined,
  ])
})

it("does not wait for another request's unfinished SQLite table creation", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const db = drizzleLibsql({ client: createClient({ url: ":memory:" }) })
  let finishFirstCreate!: () => void
  const firstCreate = new Promise<void>((resolve) => { finishFirstCreate = resolve })
  const all = vi.fn(async (statement: SQL) => db.all(statement)).mockImplementationOnce(async statement => {
    await firstCreate
    return db.all(statement)
  })
  const check = createDatabaseRateLimit({ all })
  const first = check(request, "forms", { key: "a", ...policy })
  const second = check(request, "forms", { key: "a", ...policy })
  try {
    expect(all).toHaveBeenCalledTimes(2)
    await expect(second).resolves.toEqual([undefined, { limit: policy.limit, windowMs: 60_000 }])
  }
  finally {
    finishFirstCreate()
    await Promise.all([first, second])
  }
  const [error, decision] = await check(request, "forms", { key: "a", ...policy })
  expect(decision).toBeUndefined()
  expect(error).toMatchObject({ code: "RATE_LIMIT_LIMITED", data: { limit: policy.limit, retryAfter: 60, windowMs: 60_000 }, status: 429 })
})

describe.each(["libSQL", "PGlite"])("Database rate limit on %s", (name) => {
  let db: IdempotencyDatabase

  beforeEach(async () => {
    if (name === "PGlite") {
      const client = new PGlite()
      await client.waitReady
      db = drizzlePglite({ client }) as unknown as IdempotencyDatabase
      return () => client.close()
    }
    const client = createClient({ url: ":memory:" })
    db = drizzleLibsql({ client }) as unknown as IdempotencyDatabase
    return () => client.close()
  })

  it("shares one budget between counters that have their own memory", async () => {
    const isolates = [createDatabaseRateLimit(db), createDatabaseRateLimit(db)]

    const results = []
    for (let index = 0; index < 4; index++) results.push(await isolates[index % 2]!(request, "forms", { key: "form:contact:1.2.3.4", ...policy }))

    expect(results.map(([error]) => error === undefined)).toEqual([true, true, false, false])
    expect(results[2]?.[0]).toMatchObject({ code: "RATE_LIMIT_LIMITED", data: { limit: 2, windowMs: 60_000, retryAfter: expect.any(Number) } })
  })

  it("counts each name and key apart, and opens a new window after the old one ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const check = createDatabaseRateLimit(db)
    await check(request, "forms", { key: "a", ...policy })
    await check(request, "forms", { key: "a", ...policy })

    expect((await check(request, "forms", { key: "a", ...policy }))[0]).toMatchObject({ code: "RATE_LIMIT_LIMITED" })
    expect((await check(request, "forms", { key: "b", ...policy }))[0]).toBeUndefined()
    expect((await check(request, "comments", { key: "a", ...policy }))[0]).toBeUndefined()

    vi.advanceTimersByTime(61_000)
    expect((await check(request, "forms", { key: "a", ...policy }))[0]).toBeUndefined()
  })

  it("returns the error when the Database fails, so the caller can count in memory", async () => {
    const failing = { ...db, all: async () => { throw new Error("down") }, execute: db.execute ? async () => { throw new Error("down") } : undefined } as unknown as IdempotencyDatabase
    const [error, decision] = await createDatabaseRateLimit(failing)(request, "forms", { key: "a", ...policy })

    expect(error).toBeInstanceOf(Error)
    expect(decision).toBeUndefined()
  })

  it("creates an expires_at index and sweeps expired rows in bounded batches of 1000", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const check = createDatabaseRateLimit(db)
    await check(request, "init", { key: "seed", limit: 2, window: "10m" })

    const expiredAt = Date.now() - 10_000
    for (let offset = 0; offset < 1200; offset += 200) {
      const rows = Array.from({ length: 200 }, (_, index) => sql`(${`exp:${offset + index}`}, 1, ${expiredAt})`)
      await queryRows(db, sql`INSERT INTO vitehub_rate_limit (id, count, expires_at) VALUES ${sql.join(rows, sql`, `)}`)
    }

    vi.advanceTimersByTime(61_000)
    await check(request, "live", { key: "k1", ...policy })
    const countExpired = async () => {
      const rows = await queryRows(db, sql`SELECT count(*) AS count FROM vitehub_rate_limit WHERE expires_at <= ${expiredAt}`)
      return Number(rows[0]?.count)
    }
    expect(await countExpired()).toBe(200)

    await check(request, "live", { key: "k2", ...policy })
    expect(await countExpired()).toBe(0)
  })
})

it("indexes expires_at and batches table setup and due sweeps on SQLite/D1", async () => {
  const client = createClient({ url: ":memory:" })
  let batchCalls = 0
  const proxy = new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      if (prop === "batch" && typeof value === "function") {
        return (...args: unknown[]) => {
          batchCalls++
          return Reflect.apply(value, target, args)
        }
      }
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const db = drizzleLibsql({ client: proxy })
  const check = createDatabaseRateLimit(db)

  expect((await check(request, "forms", { key: "a", ...policy }))[0]).toBeUndefined()
  expect(batchCalls).toBe(2)

  const plan = await db.all(sql`EXPLAIN QUERY PLAN DELETE FROM vitehub_rate_limit WHERE expires_at <= ${Date.now()}`)
  expect(plan).toContainEqual(expect.objectContaining({ detail: expect.stringContaining("vitehub_rate_limit_expires_at") }))
  client.close()
})

it("reports a missing batch count without repeating the upsert", async () => {
  const all = vi.fn(async () => [])
  const db = { all, batch: async () => [[], []], run: async () => [] }
  const check = createDatabaseRateLimit(db)
  const [error] = await check(request, "forms", { key: "a", ...policy })
  expect(error).toMatchObject({ code: "DATABASE_D1_INVALID_RESPONSE" })
  expect(all).toHaveBeenCalledTimes(2)
})

it("shares schema readiness across per-request wrappers via schemaDatabase", async () => {
  const client = createClient({ url: ":memory:" })
  let ddlCalls = 0
  const base = drizzleLibsql({ client })
  const wrap = () => {
    const wrapper = {
      all: (statement: SQL) => {
        const text = (base as unknown as { dialect: { sqlToQuery: (q: SQL) => { sql: string } } }).dialect.sqlToQuery(statement).sql
        if (/^\s*CREATE\s+(?:TABLE|INDEX)/i.test(text)) ddlCalls++
        return base.all(statement)
      },
    }
    Object.defineProperty(wrapper, schemaDatabaseKey, { value: client })
    return wrapper as unknown as IdempotencyDatabase
  }

  for (let index = 0; index < 5; index++) {
    const [error] = await createDatabaseRateLimit(wrap())(request, "forms", { key: `k-${index}`, ...policy })
    expect(error).toBeUndefined()
  }
  expect(ddlCalls).toBe(2)
  client.close()
})
