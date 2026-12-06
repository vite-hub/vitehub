import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createDatabaseRateLimit } from "../src/runtime/rate-limit.ts"

import type { IdempotencyDatabase } from "../src/runtime/idempotency.ts"

afterEach(() => {
  vi.useRealTimers()
})

const request = new Request("https://example.test/")
const policy = { limit: 2, window: "1m" } as const

describe.each([
  ["libSQL", () => drizzleLibsql({ client: createClient({ url: ":memory:" }) }) as unknown as IdempotencyDatabase],
  ["PGlite", () => drizzlePglite({ client: new PGlite() }) as unknown as IdempotencyDatabase],
])("Database rate limit on %s", (_name, create) => {
  it("shares one budget between counters that have their own memory", async () => {
    const db = create()
    const isolates = [createDatabaseRateLimit(db), createDatabaseRateLimit(db)]

    const decisions = []
    for (let index = 0; index < 4; index++) decisions.push((await isolates[index % 2]!(request, "forms", { key: "form:contact:1.2.3.4", ...policy }))[1])

    expect(decisions.map(decision => decision?.allowed)).toEqual([true, true, false, false])
    expect(decisions[2]?.retryAfter).toBeGreaterThan(0)
    expect(decisions[2]?.retryAfter).toBeLessThanOrEqual(60)
  })

  it("counts each name and key apart, and opens a new window after the old one ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const check = createDatabaseRateLimit(create())
    await check(request, "forms", { key: "a", ...policy })
    await check(request, "forms", { key: "a", ...policy })

    expect((await check(request, "forms", { key: "a", ...policy }))[1]?.allowed).toBe(false)
    expect((await check(request, "forms", { key: "b", ...policy }))[1]?.allowed).toBe(true)
    expect((await check(request, "comments", { key: "a", ...policy }))[1]?.allowed).toBe(true)

    vi.advanceTimersByTime(61_000)
    expect((await check(request, "forms", { key: "a", ...policy }))[1]?.allowed).toBe(true)
  })

  it("returns the error when the Database fails, so the caller can count in memory", async () => {
    const db = create()
    const failing = { ...db, all: async () => { throw new Error("down") }, execute: db.execute ? async () => { throw new Error("down") } : undefined } as unknown as IdempotencyDatabase
    const [error, decision] = await createDatabaseRateLimit(failing)(request, "forms", { key: "a", ...policy })

    expect(error).toBeInstanceOf(Error)
    expect(decision).toBeUndefined()
  })
})
