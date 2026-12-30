import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { runIdempotent } from "../src/runtime/idempotency.ts"
import { deferred, tempDir } from "./support/temp.ts"

import type { IdempotencyDatabase } from "../src/runtime/idempotency.ts"

vi.mock("@vite-hub/database/runtime/registry", () => import("../src/runtime/registry.ts"))
vi.mock("#vitehub/database/databases", () => ({
  default: {
    default: {
      config: {
        connection: { url: "file:unused.sqlite" },
        dialect: "sqlite",
        generatedSchemaFile: ".vitehub/database/schema/default.ts",
        migrationsDir: "server/databases/default/migrations",
        mode: "default",
        name: "default",
        orm: "drizzle",
      },
      relations: {},
      schema: {},
    },
  },
}))

afterEach(() => {
  vi.restoreAllMocks()
})

const pglite = new PGlite()
const server = process.env.VITEHUB_TEST_POSTGRES_URL ? postgres(process.env.VITEHUB_TEST_POSTGRES_URL, { onnotice: () => {} }) : undefined
afterAll(async () => {
  await pglite.close()
  await server?.end()
})

const dialects: [string, () => Promise<IdempotencyDatabase>][] = [
  ["SQLite", async () => drizzleLibsql({ client: createClient({ url: ":memory:" }) })],
  ["PGlite", async () => {
    await pglite.exec("DROP TABLE IF EXISTS vitehub_idempotency_keys")
    return drizzlePglite({ client: pglite })
  }],
  ...server ? [["Postgres", async () => {
    await server`DROP TABLE IF EXISTS vitehub_idempotency_keys`
    return drizzlePostgres({ client: server })
  }] satisfies [string, () => Promise<IdempotencyDatabase>]] : [],
]

describe.each(dialects)("runIdempotent() on %s", (_dialect, fresh) => {

  it("runs fn once and gives a repeat the stored result", async () => {
    const db = await fresh()
    const fn = vi.fn(async () => ({ order: 42, paid: true }))

    expect(await runIdempotent(db, "stripe:evt_1", fn)).toEqual([undefined, { order: 42, paid: true }])
    expect(await runIdempotent(db, "stripe:evt_1", fn)).toEqual([undefined, { order: 42, paid: true }])
    expect(await runIdempotent(db, "stripe:evt_2", fn)).toEqual([undefined, { order: 42, paid: true }])
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it("replays a result of undefined and of null", async () => {
    const db = await fresh()
    expect(await runIdempotent(db, "none", () => undefined)).toEqual([undefined, undefined])
    expect(await runIdempotent(db, "none", () => "ran again")).toEqual([undefined, undefined])
    expect(await runIdempotent(db, "null", () => null)).toEqual([undefined, null])
    expect(await runIdempotent(db, "null", () => "ran again")).toEqual([undefined, null])
  })

  it("refuses a repeat while the first call runs, then replays its result", async () => {
    const db = await fresh()
    const started = deferred()
    const gate = deferred()
    const first = runIdempotent(db, "mail:rsvp-7", async () => {
      started.resolve()
      await gate.promise
      return "sent"
    })
    await started.promise
    const [error] = await runIdempotent(db, "mail:rsvp-7", () => "duplicate")
    expect(error?.code).toBe("DATABASE_IDEMPOTENCY_IN_PROGRESS")
    expect(error?.why).toBe("Another call with the key \"mail:rsvp-7\" is running.")
    gate.resolve()
    expect(await first).toEqual([undefined, "sent"])
    expect(await runIdempotent(db, "mail:rsvp-7", () => "duplicate")).toEqual([undefined, "sent"])
  })

  it("lets exactly one of many parallel calls run fn", async () => {
    const db = await fresh()
    const fn = vi.fn(async () => "charged")
    const results = await Promise.all(Array.from({ length: 8 }, () => runIdempotent(db, "charge:1", fn)))

    expect(fn).toHaveBeenCalledTimes(1)
    for (const [error, value] of results) {
      if (error) expect(error.code).toBe("DATABASE_IDEMPOTENCY_IN_PROGRESS")
      else expect(value).toBe("charged")
    }
  })

  it("frees the key when fn throws, so a retry runs fn again", async () => {
    const db = await fresh()
    const failure = new Error("provider down")
    await expect(runIdempotent(db, "mail:1", () => { throw failure })).rejects.toBe(failure)
    expect(await runIdempotent(db, "mail:1", () => "sent")).toEqual([undefined, "sent"])
  })

  it("runs fn again after the result ttl ends, and after a crashed call's timeout ends", async () => {
    const db = await fresh()
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)

    await runIdempotent(db, "lesson:day-1", () => "first", { ttl: "10s" })
    clock.mockReturnValue(now + 9_000)
    expect(await runIdempotent(db, "lesson:day-1", () => "second")).toEqual([undefined, "first"])
    clock.mockReturnValue(now + 10_000)
    expect(await runIdempotent(db, "lesson:day-1", () => "second")).toEqual([undefined, "second"])

    const started = deferred()
    void runIdempotent(db, "crashed", () => {
      started.resolve()
      return new Promise<never>(() => {})
    }, { timeout: "5s" })
    await started.promise
    const [error] = await runIdempotent(db, "crashed", () => "retry")
    expect(error?.code).toBe("DATABASE_IDEMPOTENCY_IN_PROGRESS")
    clock.mockReturnValue(now + 15_000)
    expect(await runIdempotent(db, "crashed", () => "retry")).toEqual([undefined, "retry"])
  })

  it("keeps the result of the call that holds the key when an expired call finishes late", async () => {
    const db = await fresh()
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const started = deferred()
    const gate = deferred()
    const slow = runIdempotent(db, "webhook:1", async () => {
      started.resolve()
      await gate.promise
      return "slow"
    }, { timeout: "1s" })
    await started.promise
    clock.mockReturnValue(now + 2_000)
    expect(await runIdempotent(db, "webhook:1", () => "fast")).toEqual([undefined, "fast"])
    gate.resolve()
    expect(await slow).toEqual([undefined, "slow"])
    expect(await runIdempotent(db, "webhook:1", () => "again")).toEqual([undefined, "fast"])
  })

  it("returns DATABASE_IDEMPOTENCY_INVALID_OPTIONS for an empty key or a ttl or timeout of 0", async () => {
    const db = await fresh()
    const fn = vi.fn()
    const [key] = await runIdempotent(db, "", fn)
    const [ttl] = await runIdempotent(db, "k", fn, { ttl: "0s" })
    const [timeout] = await runIdempotent(db, "k", fn, { timeout: "0m" })

    expect([key?.code, ttl?.code, timeout?.code]).toEqual(Array.from({ length: 3 }, () => "DATABASE_IDEMPOTENCY_INVALID_OPTIONS"))
    expect(key?.why).toBe("`withIdempotency()` needs a key that is a non-empty string.")
    expect(ttl?.why).toBe("`ttl` of `withIdempotency()` must be a duration longer than 0.")
    expect(fn).not.toHaveBeenCalled()
  })

  it("refuses a bare number for ttl or timeout with RUNTIME_DURATION_INVALID", async () => {
    const db = await fresh()
    const fn = vi.fn()
    const [ttl] = await runIdempotent(db, "k", fn, { ttl: 1000 as never })
    const [timeout] = await runIdempotent(db, "k", fn, { timeout: Number.NaN as never })
    const [word] = await runIdempotent(db, "k", fn, { ttl: "soon" as never })

    expect([ttl?.code, timeout?.code, word?.code]).toEqual(Array.from({ length: 3 }, () => "RUNTIME_DURATION_INVALID"))
    expect(ttl?.fix).toContain('"1s"')
    expect(fn).not.toHaveBeenCalled()
  })
})

it("recovers when table and index creation each encounter Postgres catalog contention", async () => {
  const backend = new PGlite()
  onTestFinished(() => backend.close())
  const db = drizzlePglite({ client: backend })
  let calls = 0
  const contended: IdempotencyDatabase = {
    async execute(statement) {
      calls++
      if (calls === 1 || calls === 3) throw Object.assign(new Error("catalog contention"), { code: "23505" })
      return await db.execute(statement)
    },
  }
  expect(await runIdempotent(contended, "first-use", () => "done")).toEqual([undefined, "done"])
})

it("runs fn and keeps the result when the delete of expired keys fails", async () => {
  const backend = new PGlite()
  onTestFinished(() => backend.close())
  const db = drizzlePglite({ client: backend })
  const dialect = new PgDialect()
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const sweepFails: IdempotencyDatabase = {
    async execute(statement) {
      const query = dialect.sqlToQuery(statement).sql
      if (query.startsWith("DELETE FROM vitehub_idempotency_keys WHERE") && query.includes("expires_at")) {
        throw new Error("database is locked")
      }
      return await db.execute(statement)
    },
  }
  const fn = vi.fn(() => "sent")
  expect(await runIdempotent(sweepFails, "mail:welcome", fn)).toEqual([undefined, "sent"])
  expect(await runIdempotent(sweepFails, "mail:welcome", fn)).toEqual([undefined, "sent"])
  expect(fn).toHaveBeenCalledTimes(1)
  expect(warn).toHaveBeenCalledOnce()
})

describe.runIf(server)("runIdempotent() on Postgres with several processes", () => {
  it("creates the table once when the first calls of many clients race", async () => {
    await server!`DROP TABLE IF EXISTS vitehub_idempotency_keys`
    const clients = Array.from({ length: 12 }, () => postgres(process.env.VITEHUB_TEST_POSTGRES_URL!, { max: 1, onnotice: () => {} }))
    onTestFinished(async () => { await Promise.all(clients.map(client => client.end())) })
    await Promise.all(clients.map(client => client`SELECT 1`))
    const fn = vi.fn(async () => "done")
    const results = await Promise.all(clients.map(client => runIdempotent(drizzlePostgres({ client }), "same-key", fn)))

    expect(fn).toHaveBeenCalledTimes(1)
    for (const [error, value] of results) {
      if (error) expect(error.code).toBe("DATABASE_IDEMPOTENCY_IN_PROGRESS")
      else expect(value).toBe("done")
    }
  })
})

describe("withIdempotency()", () => {
  it("stores the keys in the default Database of the app", async () => {
    const root = await tempDir("vitehub-idempotency-")
    const mode = enableViteHubTestMode({ root })
    onTestFinished(async () => {
      await mode.reset()
      Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
    })
    const { db, withIdempotency } = await import("../src/index.ts")
    const fn = vi.fn(() => ({ sent: true }))

    expect(await withIdempotency("mail:welcome:ada@example.com", fn)).toEqual([undefined, { sent: true }])
    expect(await withIdempotency("mail:welcome:ada@example.com", fn)).toEqual([undefined, { sent: true }])
    expect(fn).toHaveBeenCalledTimes(1)
    expect(await db.all(sql`SELECT id, claim, result FROM vitehub_idempotency_keys`)).toEqual([
      { id: "mail:welcome:ada@example.com", claim: null, result: "{\"sent\":true}" },
    ])

    await mode.reset()
    expect(await withIdempotency("mail:welcome:ada@example.com", fn)).toEqual([undefined, { sent: true }])
    expect(fn).toHaveBeenCalledTimes(2)
    expect(() => withIdempotency("k", fn, { database: "analytics" })).toThrow(expect.objectContaining({ code: "DATABASE_NOT_FOUND" }))
  })
})

it("batches idempotency table and index creation into one round trip when db.batch() is available", async () => {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  const batchCalls: number[] = []
  const instrumented = new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      if (prop === "batch" && typeof value === "function") {
        return (statements: unknown[], ...rest: unknown[]) => {
          batchCalls.push(statements.length)
          return Reflect.apply(value, target, [statements, ...rest])
        }
      }
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const db = drizzleLibsql({ client: instrumented })
  expect(await runIdempotent(db, "batched-ddl", () => "ok")).toEqual([undefined, "ok"])
  expect(batchCalls).toEqual([2])
})

describe.each(dialects)("runIdempotent() bounded sweep on %s", (_dialect, fresh) => {
  it("bounds expired key sweeps to 500 rows per 60-second window while expiring keys at read time", async () => {
    const db = await fresh()
    const now = 1_800_000_000_000
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const run = (statement: ReturnType<typeof sql>) => db.execute ? db.execute(statement) : db.all!(statement)

    await runIdempotent(db, "init-key", () => "init")

    const expiredAt = now - 10_000
    for (let offset = 0; offset < 1_200; offset += 200) {
      const values = Array.from({ length: 200 }, (_, index) =>
        sql`(${`expired-${offset + index}`}, NULL, '"old"', ${expiredAt})`)
      await run(sql`INSERT INTO vitehub_idempotency_keys (id, claim, result, expires_at) VALUES ${sql.join(values, sql`, `)}`)
    }

    clock.mockReturnValue(now + 60_000)
    expect(await runIdempotent(db, "expired-1199", () => "refreshed")).toEqual([undefined, "refreshed"])
    for (let index = 0; index < 10; index++) {
      expect(await runIdempotent(db, `fresh-${index}`, () => index)).toEqual([undefined, index])
    }

    const countRows = async () => {
      const result = await run(sql`SELECT count(*) AS count FROM vitehub_idempotency_keys WHERE expires_at <= ${now + 60_000}`)
      const rows = Array.isArray(result) ? result : (result as { rows: Record<string, unknown>[] }).rows
      return Number(rows[0]!.count)
    }
    expect(await countRows()).toBe(699)

    clock.mockReturnValue(now + 120_000)
    expect(await runIdempotent(db, "fresh-after-minute", () => "ok")).toEqual([undefined, "ok"])
    expect(await countRows()).toBe(199)
  })
})

it("sweeps once when a later claim finishes first", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000)
  const dialect = new PgDialect()
  let deletes = 0
  const db: IdempotencyDatabase = {
    async execute(statement) {
      const query = dialect.sqlToQuery(statement)
      if (query.sql.startsWith("DELETE")) deletes++
      if (query.sql.startsWith("INSERT") && query.params[0] === "slow") {
        clock.mockReturnValue(100_001)
        await runIdempotent(db, "fast", () => "fast")
      }
      return [{ claim: null, result: null }]
    },
  }
  await runIdempotent(db, "slow", () => "slow")
  expect(deletes).toBe(1)
})
