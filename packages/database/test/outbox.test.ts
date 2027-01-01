import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle as drizzleNodePostgres } from "drizzle-orm/node-postgres"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import pg from "pg"
import postgres from "postgres"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { afterCommit, joinTransaction } from "../src/runtime/after-commit.ts"
import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"
import { createLibsqlDrizzle } from "../src/runtime/libsql-drizzle.ts"
import { createOutbox, defaultOutboxMaxAttempts } from "../src/runtime/outbox.ts"
import { createDriverPostgresDatabase } from "../src/runtime/postgres-database.ts"
import { trackPostgresTransactionScopes } from "../src/runtime/postgres-transaction.ts"
import { stubWorkerRuntime } from "./support/worker.ts"

import type { RuntimeDrizzleDatabaseConfig } from "../src/types.ts"

interface TestDatabase {
  all?: (query: ReturnType<typeof sql>) => Promise<unknown>
  batch: (statements: readonly unknown[]) => Promise<unknown>
  execute?: (query: ReturnType<typeof sql>) => Promise<unknown>
  transaction: <T>(callback: (tx: TestTransaction) => Promise<T>) => Promise<T>
}

interface TestTransaction {
  all?: (query: ReturnType<typeof sql>) => Promise<unknown>
  execute?: (query: ReturnType<typeof sql>) => Promise<unknown>
  transaction: <T>(callback: (tx: TestTransaction) => Promise<T>) => Promise<T>
}

const pglite = new PGlite()
const url = process.env.VITEHUB_TEST_POSTGRES_URL
const server = url ? postgres(url, { onnotice: () => {} }) : undefined
const pool = url ? new pg.Pool({ connectionString: url }) : undefined
afterAll(async () => {
  await pglite.close()
  await server?.end()
  await pool?.end()
})

function sqlite(): TestDatabase {
  const config = { connection: { url: ":memory:" }, dialect: "sqlite", name: "default" } as RuntimeDrizzleDatabaseConfig
  const db = createDrizzleSqliteAdapter(config, {}, { libsql: { createClient, drizzle: createLibsqlDrizzle }, missingConnection: "a URL", requireRemoteUrl: false })
  return db as unknown as TestDatabase
}

async function reset(db: TestDatabase) {
  const run = (query: ReturnType<typeof sql>) => db.execute ? db.execute(query) : db.all!(query)
  await run(sql`DROP TABLE IF EXISTS vitehub_outbox`)
  await run(sql`DROP TABLE IF EXISTS notes`)
  await run(sql`CREATE TABLE notes (title TEXT NOT NULL)`)
  return run
}

const databases: [string, () => Promise<TestDatabase>][] = [
  ["libSQL", async () => sqlite()],
  ["PGlite", async () => {
    const db = drizzlePglite({ client: pglite })
    trackPostgresTransactionScopes(db)
    return db as unknown as TestDatabase
  }],
  ...(server ? [["Postgres", async () => {
    const db = drizzlePostgres({ client: server })
    trackPostgresTransactionScopes(db)
    return db as unknown as TestDatabase
  }] satisfies [string, () => Promise<TestDatabase>]] : []),
]

describe.each(databases)("afterCommit on %s", (_, open) => {
  it("runs after the outermost commit, and not after a rollback", async () => {
    const db = await open()
    const run = await reset(db)
    const ran: string[] = []
    await db.transaction(async (tx) => {
      afterCommit(tx, () => ran.push("outer"))
      await tx.transaction(async (nested) => {
        afterCommit(nested, () => ran.push("nested"))
      })
      await tx.transaction(async (nested) => {
        afterCommit(nested, () => ran.push("rolled back savepoint"))
        throw new Error("nested")
      }).catch(() => {})
      expect(ran).toEqual([])
    })
    expect(ran).toEqual(["outer", "nested"])

    await expect(db.transaction(async (tx) => {
      afterCommit(tx, () => ran.push("rolled back"))
      throw new Error("abort")
    })).rejects.toThrow("abort")
    expect(ran).toEqual(["outer", "nested"])
    await run(sql`SELECT 1`)
  })

  it("rejects a value that is not a transaction, and a transaction that ended", async () => {
    const db = await open()
    expect(() => afterCommit(db, () => {})).toThrow(expect.objectContaining({ code: "DATABASE_AFTER_COMMIT_NO_TRANSACTION" }))
    let kept: object | undefined
    await db.transaction(async (tx) => { kept = tx })
    expect(() => afterCommit(kept!, () => {})).toThrow(expect.objectContaining({ code: "DATABASE_TRANSACTION_ENDED" }))
    expect(() => joinTransaction(db, kept)).toThrow(expect.objectContaining({ code: "DATABASE_TRANSACTION_ENDED" }))
  })

  it("joins an open transaction of its Database only", async () => {
    const db = await open()
    const other = sqlite()
    await db.transaction(async (tx) => {
      expect(() => joinTransaction(db, tx)).not.toThrow()
      await tx.transaction(async nested => expect(() => joinTransaction(db, nested)).not.toThrow())
      expect(() => joinTransaction(other, tx)).toThrow(expect.objectContaining({ code: "DATABASE_AFTER_COMMIT_WRONG_DATABASE" }))
    })
    expect(() => joinTransaction(db, db)).toThrow(expect.objectContaining({ code: "DATABASE_AFTER_COMMIT_NO_TRANSACTION" }))
  })
})

describe("caught statement error on node-postgres", () => {
  it.skipIf(!pool)("does not run hooks when the database rolls back", async () => {
    const raw = drizzleNodePostgres({ client: pool! })
    trackPostgresTransactionScopes(raw, { queryMode: "extended", checkForAbortedCommit: true })
    const db = raw as unknown as TestDatabase
    const run = await reset(db)
    const ran: string[] = []
    await expect(db.transaction(async (tx) => {
      await tx.execute!(sql`INSERT INTO notes (title) VALUES ('before error')`)
      afterCommit(tx, () => ran.push("rolled back"))
      await expect(tx.execute!(sql`SELECT 1 / 0`)).rejects.toThrow()
      return "caught"
    })).resolves.toBe("caught")
    const result = await run(sql`SELECT title FROM notes`)
    expect(result).toMatchObject({ rows: [] })
    expect(ran).toEqual([])
  })
})

async function openOutbox(open: () => Promise<TestDatabase> = async () => sqlite()) {
  const db = await open()
  await reset(db)
  const outbox = createOutbox(db as never)
  const stage = (input: Parameters<typeof outbox.stage>[1], onCommit: Parameters<typeof outbox.stage>[2] = () => {}) =>
    db.transaction(tx => outbox.stage(tx, input, onCommit))
  return { db, outbox, stage }
}

describe.each(databases)("outbox on %s", (_, open) => {
  it.each([
    ["events:billing:notify", "events", "events:billing"],
    ["📬:notify", "📬", "events"],
  ])("matches the first topic segment of %s", async (topic, namespace, otherNamespace) => {
    const { outbox, stage } = await openOutbox(open)
    const { id } = await stage({ payload: 1, topic })

    expect(await outbox.claim({ id, namespace: otherNamespace })).toEqual([])
    expect(await outbox.list({ namespace })).toMatchObject([{ id, topic }])
    expect(await outbox.claim({ id, namespace })).toMatchObject([{ id, topic }])
  })

  it("isolates claims, inspection, retries and cleanup by topic namespace", async () => {
    const { outbox, stage } = await openOutbox(open)
    const queue = await stage({ idempotencyKey: "same", payload: 1, topic: "mail" })
    const event = await stage({ idempotencyKey: "same", payload: 1, topic: "events:mail" })
    await stage({ idempotencyKey: "same", payload: 1, topic: "events-extra:mail" })
    const events = { namespace: "events" }

    expect(await outbox.list({ id: event.id })).toEqual([])
    expect(await outbox.claim({ id: event.id })).toEqual([])
    expect(await outbox.claim()).toMatchObject([{ id: queue.id }])
    expect(await outbox.claim({ namespace: "event_" })).toEqual([])
    const [claimed] = await outbox.claim(events)
    expect(claimed?.id).toBe(event.id)
    await outbox.settle(claimed!, { error: "timeout", maxAttempts: 1 })
    expect(await outbox.retry(event.id)).toBe(false)
    expect(await outbox.retry(event.id, events)).toBe(true)
    const [retry] = await outbox.claim({ ...events, id: event.id })
    await outbox.settle(retry!)
    const before = Date.now() + 1
    expect(await outbox.prune(before)).toBe(0)
    expect(await outbox.list({ ...events, id: event.id })).toMatchObject([{ id: event.id, state: "sent" }])
    expect(await outbox.prune(before, events)).toBe(1)
    expect(await outbox.list(events)).toEqual([])
    expect(await outbox.list({ namespace: "events-extra" })).toHaveLength(1)
  })

  it("prunes a group marker only when no delivery of its namespace has its ID, with or without a suffix", async () => {
    const { db, outbox } = await openOutbox(open)
    const put = async (topic: string, idempotencyKey: string, id?: string) => {
      await db.transaction(tx => outbox.stage(tx, { idempotencyKey, payload: null, topic }, () => {}, id === undefined ? {} : { id }))
    }
    const groups = ["evt_a", "evt_b", "evt_c", "evt_d", "evt_e", "x:y", "x:z", "x:w"]
    for (const id of groups) await put("keys:key", `hash-${id}`, id)
    await put("events:one", "evt_a")
    await put("events:two", "evt_b:replay:7f")
    await put("events:one", "evt_cc")
    await put("events-extra:one", "evt_d")
    await put("events:one", ":evt_e")
    await put("events:one", "x:y:replay:1")
    await put("events:two", "x:w")

    await outbox.pruneGroups("keys:key", "events")

    expect((await outbox.list({ namespace: "keys" })).map(entry => entry.id).sort()).toEqual(["evt_a", "evt_b", "x:w", "x:y"])
    expect(await outbox.list({ namespace: "events" })).toHaveLength(6)
    expect(await outbox.list({ namespace: "events-extra" })).toHaveLength(1)
  })

  it.runIf(_ === "libSQL")("reads the deliveries once to prune group markers", async () => {
    const { db, outbox: seeded } = await openOutbox(open)
    await db.transaction(tx => seeded.stage(tx, { payload: null, topic: "events:one" }, () => {}))
    const statements: unknown[] = []
    const all = db.all!.bind(db)
    const outbox = createOutbox(new Proxy(db, { get: (target, key) => key === "all" ? (statement: unknown) => (statements.push(statement), all(statement as never)) : Reflect.get(target, key) }) as never)
    await outbox.pruneGroups("keys:key", "events")
    const { dialect } = db as unknown as { dialect: { sqlToQuery: (query: unknown) => { sql: string, params: string[] } } }
    const plans = await Promise.all(statements.map(async (statement) => {
      const { sql: text, params } = dialect.sqlToQuery(statement)
      return await all(sql.raw(`EXPLAIN QUERY PLAN ${text.replace(/\?/g, () => `'${params.shift()}'`)}`))
    }))
    expect(plans).toHaveLength(2)
    expect(JSON.stringify(plans[0])).not.toContain("CORRELATED")
  })

  it("handles namespace edge cases, colon markers, and prefix non-collisions", async () => {
    const { db, outbox, stage } = await openOutbox(open)
    await stage({ idempotencyKey: "k-plain", payload: 1, topic: "mail" })
    await stage({ idempotencyKey: "k-leading", payload: 2, topic: ":leading" })
    await stage({ idempotencyKey: "k-multi", payload: 3, topic: "a:b:c" })

    expect((await outbox.list()).map(entry => entry.topic)).toEqual(["mail"])
    expect((await outbox.list({ namespace: "" })).map(entry => entry.topic)).toEqual([":leading"])
    expect((await outbox.list({ namespace: "a" })).map(entry => entry.topic)).toEqual(["a:b:c"])
    expect(await outbox.list({ namespace: ":" })).toEqual([])
    expect(await outbox.list({ namespace: "a:b" })).toEqual([])

    const put = async (topic: string, idempotencyKey: string, id?: string) => {
      await db.transaction(tx => outbox.stage(tx, { idempotencyKey, payload: null, topic }, () => {}, id === undefined ? {} : { id }))
    }
    await put("keys:key", "h-1", "evt_1")
    await put("keys:key", "h-10", "evt_10")
    await put("keys:key", "h-colon-used", "x:y")
    await put("keys:key", "h-colon-orphan", "x:z")
    await put("events:one", "evt_10")
    await put("events:one", "x:y:replay:1")

    await outbox.pruneGroups("keys:key", "events", ["evt_1", "evt_10", "x:y", "x:z"])
    expect((await outbox.list({ namespace: "keys" })).map(entry => entry.id).sort()).toEqual(["evt_10", "x:y"])
  })

  it("keeps a staged message only when the transaction commits", async () => {
    const { db, outbox, stage } = await openOutbox(open)
    const committed: string[] = []
    await expect(db.transaction(async (tx) => {
      await outbox.stage(tx, { payload: { n: 1 }, topic: "jobs" }, id => committed.push(id))
      throw new Error("abort")
    })).rejects.toThrow("abort")
    expect(committed).toEqual([])

    const staged = await stage({ options: { delay: 5 }, payload: { n: 2 }, topic: "jobs" }, id => committed.push(id))
    expect(committed).toEqual([staged.id])
    expect(await outbox.list()).toEqual([expect.objectContaining({ attempts: 0, id: staged.id, idempotencyKey: staged.id, options: { delay: 5 }, payload: { n: 2 }, state: "pending", topic: "jobs" })])
  })

  it("suppresses a second message with the same key", async () => {
    const { stage } = await openOutbox(open)
    const committed: string[] = []
    const first = await stage({ idempotencyKey: "k", payload: 1, topic: "jobs" }, id => committed.push(id))
    const second = await stage({ idempotencyKey: "k", payload: 2, topic: "jobs" }, id => committed.push(id))
    expect(second).toEqual({ duplicate: true, id: first.id })
    expect(committed).toEqual([first.id])
    const other = await stage({ idempotencyKey: "k", payload: 3, topic: "other" })
    expect(other.duplicate).toBe(false)
  })

  it("holds a sent key until its dedupeUntil, then lets a new message replace it", async () => {
    const { outbox, stage } = await openOutbox(open)
    const now = Date.now()
    const stageJob = (payload: number, dedupeUntil?: number) => stage({ idempotencyKey: "k", ...(dedupeUntil === undefined ? {} : { options: { dedupeUntil } }), payload, topic: "jobs" })
    const first = await stageJob(1, now + 60_000)
    await outbox.settle((await outbox.claim({ id: first.id }))[0]!)
    expect(await outbox.prune(now + 1_000)).toBe(0)
    expect(await stageJob(2)).toEqual({ duplicate: true, id: first.id })

    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000)
    try {
      expect(await outbox.prune(now + 1_000)).toBe(1)
      const second = await stageJob(3, now + 120_000)
      expect(second.duplicate).toBe(false)
      expect(second.id).not.toBe(first.id)
      expect(await outbox.list()).toEqual([expect.objectContaining({ id: second.id, payload: 3, state: "pending" })])
      await outbox.settle((await outbox.claim({ id: second.id }))[0]!)
      clock.mockReturnValue(now + 121_000)
      expect((await stageJob(4)).duplicate).toBe(false)
    }
    finally {
      clock.mockRestore()
    }
  })

  it("prunes sent rows without a valid top-level dedupe deadline", async () => {
    const { outbox, stage } = await openOutbox(open)
    const now = Date.now()
    const options = [{ label: "dedupeUntil" }, { nested: { dedupeUntil: now + 60_000 } }, { dedupeUntil: "later" }, { dedupeUntil: now - 1 }, { dedupeUntil: now + 60_000 }]
    for (const value of options) {
      const { id } = await stage({ options: value, payload: {}, topic: "jobs" })
      await outbox.settle((await outbox.claim({ id }))[0]!, { now })
    }
    expect(await outbox.prune(now + 1)).toBe(4)
    expect(await outbox.list()).toMatchObject([{ options: options.at(-1), state: "sent" }])
  })

  it("prunes expired held rows in batched DELETE statements instead of one query per row", async () => {
    const { db, stage } = await openOutbox(open)
    const now = Date.now()
    const run = (query: ReturnType<typeof sql>) => db.execute ? db.execute(query) : db.all?.(query)
    await stage({ payload: 1, topic: "init" })
    const expiredOptions = JSON.stringify({ dedupeUntil: now - 10_000 })
    const activeOptions = JSON.stringify({ dedupeUntil: now + 60_000 })
    const values = Array.from({ length: 150 }, (_, index) =>
      sql`(${`held-${index}`}, 'jobs', ${`k-${index}`}, '{}', ${expiredOptions}, 'sent', 1, ${now - 60_000}, ${now - 60_000}, ${now - 60_000})`)
    values.push(sql`('kept', 'jobs', 'k-kept', '{}', ${activeOptions}, 'sent', 1, ${now - 60_000}, ${now - 60_000}, ${now - 60_000})`)
    await run(sql`INSERT INTO vitehub_outbox (id, topic, idempotency_key, payload, options, state, attempts, next_attempt_at, created_at, sent_at) VALUES ${sql.join(values, sql`, `)}`)

    let calls = 0
    const execute = db.execute?.bind(db)
    const all = db.all?.bind(db)
    const tracked = execute
      ? {
          execute: (statement: ReturnType<typeof sql>) => {
            calls++
            return execute(statement)
          },
        }
      : {
          all: (statement: ReturnType<typeof sql>) => {
            calls++
            return all ? all(statement) : Promise.resolve([])
          },
        }
    const trackedOutbox = createOutbox(tracked)
    await trackedOutbox.list({ limit: 1 })
    calls = 0

    expect(await trackedOutbox.prune(now)).toBe(150)
    expect(calls).toBeLessThanOrEqual(db.execute ? 4 : 5)
    expect(await trackedOutbox.list({ topic: "jobs" })).toMatchObject([{ id: "kept", state: "sent" }])
  })

  it("claims a message once, retries with backoff, and stops at the attempt cap", async () => {
    const { outbox, stage } = await openOutbox(open)
    const { id } = await stage({ payload: "x", topic: "jobs" })
    const now = Date.now()
    const [claimed] = await outbox.claim({ id, now })
    expect(claimed).toMatchObject({ attempts: 1, id })
    expect(await outbox.claim({ now })).toEqual([])
    expect(await outbox.settle(claimed!, { error: "down", now })).toBe("pending")
    expect(await outbox.claim({ now: now + 29_000 })).toEqual([])
    let entry = (await outbox.claim({ now: now + 30_000 }))[0]!
    expect(entry.attempts).toBe(2)
    let at = now + 30_000
    while (entry.attempts < defaultOutboxMaxAttempts) {
      expect(await outbox.settle(entry, { error: "down", now: at })).toBe("pending")
      at += 3_600_000
      entry = (await outbox.claim({ now: at }))[0]!
    }
    expect(await outbox.settle(entry, { error: "down", now: at })).toBe("failed")
    expect(await outbox.claim({ now: at + 86_400_000 })).toEqual([])
    expect(await outbox.list({ state: "failed" })).toEqual([expect.objectContaining({ attempts: defaultOutboxMaxAttempts, id, lastError: "down" })])

    expect(await outbox.retry(id)).toBe(true)
    const [again] = await outbox.claim({ id })
    expect(await outbox.settle(again!)).toBe("sent")
    expect(await outbox.list({ state: "sent" })).toHaveLength(1)
    expect(await outbox.prune(Date.now() + 1)).toBe(1)
  })

  it("takes a claimed message again after the claim of a dead process expires", async () => {
    const { outbox, stage } = await openOutbox(open)
    const { id } = await stage({ payload: "x", topic: "jobs" })
    const now = Date.now()
    const [expired] = await outbox.claim({ now })
    expect(expired).toBeDefined()
    expect(await outbox.claim({ now: now + 299_000 })).toEqual([])
    const [current] = await outbox.claim({ now: now + 300_000 })
    expect(current).toMatchObject({ attempts: 2, id })
    expect(await outbox.settle(current!)).toBe("sent")
    expect(await outbox.settle(expired!, { error: "stale failure" })).toBeUndefined()
    expect(await outbox.list()).toEqual([expect.objectContaining({ id, state: "sent" })])
  })
})

describe("outbox batch statement", () => {
  it("runs its hook after a libSQL batch commits, as on D1", async () => {
    const { db, outbox } = await openOutbox()
    const committed: string[] = []
    const { id, statement } = await outbox.statement({ payload: "batched", topic: "jobs" }, id => committed.push(id))
    const insert: unknown = Reflect.apply(Reflect.get(db, "run"), db, [sql`INSERT INTO notes (title) VALUES ('a')`])
    await db.batch([insert, statement])
    expect(committed).toEqual([id])
    expect(await outbox.list()).toEqual([expect.objectContaining({ id, payload: "batched" })])
  })

  it("keeps the first row when two provisional batch IDs share a key", async () => {
    const { db, outbox } = await openOutbox()
    const message = { idempotencyKey: "same-job", payload: "first", topic: "jobs" }
    const first = await outbox.statement(message, () => {})
    const second = await outbox.statement({ ...message, payload: "second" }, () => {})
    await db.batch([first.statement, second.statement])
    expect(second.id).not.toBe(first.id)
    expect(await outbox.list()).toEqual([expect.objectContaining({ id: first.id, payload: "first" })])
  })

  it("prunes more than 100 expired held rows in chunked DELETE statements and batches DDL", async () => {
    const baseClient = createClient({ url: ":memory:" })
    let roundTrips = 0
    const instrumentedClient = new Proxy(baseClient, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target)
        if ((prop === "execute" || prop === "batch") && typeof value === "function") {
          return (...args: unknown[]) => {
            roundTrips++
            return Reflect.apply(value, target, args)
          }
        }
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    const config = { cloudflare: { binding: "DB" }, connection: { url: ":memory:" }, dialect: "sqlite", localLimits: "d1", name: "default" } as RuntimeDrizzleDatabaseConfig
    const db = createDrizzleSqliteAdapter(config, {}, {
      libsql: { createClient: () => instrumentedClient, drizzle: createLibsqlDrizzle },
      missingConnection: "a URL",
      requireRemoteUrl: false,
    }) as unknown as TestDatabase
    const outbox = createOutbox(db as never)

    roundTrips = 0
    await outbox.statement({ payload: "init", topic: "jobs" }, () => {})
    expect(roundTrips).toBe(1)

    const now = Date.now()
    const expiredAt = now - 60_000
    const stagedStatements: unknown[] = []
    for (let index = 0; index < 105; index++) {
      const staged = await outbox.statement({
        idempotencyKey: `expired-${index}`,
        options: { dedupeUntil: expiredAt },
        payload: index,
        topic: "jobs",
      }, () => {}, { createdAt: expiredAt })
      stagedStatements.push(staged.statement)
    }
    const kept = await outbox.statement({
      idempotencyKey: "still-held",
      options: { dedupeUntil: now + 60_000 },
      payload: "keep",
      topic: "jobs",
    }, () => {}, { createdAt: expiredAt })
    stagedStatements.push(kept.statement)
    await db.batch(stagedStatements)
    for (let batch = 0; batch < 3; batch++) {
      const claimed = await outbox.claim({ limit: 50, now: expiredAt })
      if (claimed.length) await outbox.settleMany!(claimed.map(entry => ({ entry, options: { now: expiredAt } })))
    }

    roundTrips = 0
    expect(await outbox.prune(now)).toBe(105)
    expect(roundTrips).toBe(3)
    expect(await outbox.list()).toMatchObject([{ idempotencyKey: "still-held", state: "sent" }])

    const sentPlan = await baseClient.execute({
      sql: "EXPLAIN QUERY PLAN SELECT id FROM vitehub_outbox WHERE state = 'sent' AND sent_at < ? AND topic >= ? AND topic < ?",
      args: [now, "events:", "events;"],
    })
    expect(sentPlan.rows.map(row => String(row.detail)).join(" ")).toContain("vitehub_outbox_state_sent_at")
    const failedPlan = await baseClient.execute({
      sql: "EXPLAIN QUERY PLAN SELECT id FROM vitehub_outbox WHERE state = 'failed' AND created_at < ? AND topic >= ? AND topic < ?",
      args: [now, "events:", "events;"],
    })
    expect(failedPlan.rows.map(row => String(row.detail)).join(" ")).toContain("vitehub_outbox_created_at")
    baseClient.close()
  })
})

describe("Cloudflare Postgres outbox", () => {
  let primaryBackend: PGlite
  let secondaryBackend: PGlite

  beforeAll(async () => {
    primaryBackend = new PGlite()
    secondaryBackend = new PGlite()
    await Promise.all([primaryBackend.waitReady, secondaryBackend.waitReady])
  }, 30_000)

  afterAll(async () => {
    await Promise.all([primaryBackend.close(), secondaryBackend.close()])
  })

  it("reuses outbox schema readiness across Cloudflare Postgres requests on the same connection", async () => {
    stubWorkerRuntime()
    const counts = { advisory: 0, ddl: 0 }
    const wrapBackend = (backend: PGlite) => {
      const origTransaction = backend.transaction.bind(backend)
      backend.transaction = (async (callback: Parameters<PGlite["transaction"]>[0]) =>
        await origTransaction(async (tx) => {
          const origTxQuery = tx.query.bind(tx)
          tx.query = (async (query: string, params?: unknown[], options?: unknown) => {
            if (query.includes("pg_advisory_xact_lock")) counts.advisory++
            if (/^\s*CREATE\s+(?:TABLE|UNIQUE\s+INDEX|INDEX)/i.test(query)) counts.ddl++
            return await origTxQuery(query, params, options as never)
          }) as typeof tx.query
          return await callback(tx)
        })) as typeof backend.transaction
    }
    wrapBackend(primaryBackend)
    wrapBackend(secondaryBackend)

    const db = createDriverPostgresDatabase(
      ({ url }) => ({
        db: drizzlePglite({ client: url === "postgres://hyperdrive/secondary" ? secondaryBackend : primaryBackend }) as never,
        end: async () => {},
      }),
      { dialect: "postgresql", name: "default", relations: {} as never, schema: {} },
      { binding: "HYPERDRIVE" },
    )
    const outbox = createOutbox(db as never)
    const primaryEnv = { HYPERDRIVE: { connectionString: "postgres://hyperdrive/primary" } }
    const secondaryEnv = { HYPERDRIVE: { connectionString: "postgres://hyperdrive/secondary" } }

    for (let index = 0; index < 10; index++) {
      await runWithActiveCloudflareEnv(primaryEnv, async () => {
        await db.transaction(tx => outbox.stage(tx, { payload: { index }, topic: "jobs" }, () => {}))
      })
    }
    expect(counts).toEqual({ advisory: 1, ddl: 9 })
    await runWithActiveCloudflareEnv(primaryEnv, async () => {
      expect(await outbox.list()).toHaveLength(10)
    })

    await runWithActiveCloudflareEnv(secondaryEnv, async () => {
      await db.transaction(tx => outbox.stage(tx, { payload: { secondary: true }, topic: "jobs" }, () => {}))
    })
    expect(counts).toEqual({ advisory: 2, ddl: 18 })
  })
})

describe("outbox marker state and list query plans", () => {
  it("isolates marker rows from claim and stays compatible with legacy pending marker rows", async () => {
    const { db, outbox } = await openOutbox()
    const now = Date.now()
    const freshMarker = await db.transaction(tx =>
      outbox.stage(tx, { idempotencyKey: "hash-new", payload: null, topic: "vitehub-event-keys:key" }, () => {}, { id: "evt_new" }),
    )
    await db.all!(sql`INSERT INTO vitehub_outbox (id, topic, idempotency_key, payload, options, state, attempts, next_attempt_at, created_at)
      VALUES ('evt_legacy', 'vitehub-event-keys:key', 'hash-legacy', 'null', NULL, 'pending', 0, ${now}, ${now})`)
    await db.all!(sql`INSERT INTO vitehub_outbox (id, topic, idempotency_key, payload, options, state, attempts, next_attempt_at, created_at)
      VALUES ('evt_legacy_used', 'vitehub-event-keys:key', 'hash-legacy-used', 'null', NULL, 'pending', 0, ${now}, ${now})`)
    await db.transaction(tx =>
      outbox.stage(tx, { idempotencyKey: "evt_legacy_used", payload: { ok: true }, topic: "vitehub-events:audit" }, () => {}),
    )

    const states = await db.all!(sql`SELECT id, state FROM vitehub_outbox WHERE topic = 'vitehub-event-keys:key' ORDER BY id`)
    expect(states).toEqual([
      { id: "evt_legacy", state: "pending" },
      { id: "evt_legacy_used", state: "pending" },
      { id: freshMarker.id, state: "marker" },
    ])

    const filter = { namespace: "vitehub-event-keys", id: freshMarker.id }
    expect(await outbox.list(filter)).toMatchObject([{ state: "pending" }])
    expect(await outbox.list({ ...filter, state: "pending" })).toMatchObject([{ id: freshMarker.id }])

    expect(await outbox.claim({ namespace: "vitehub-event-keys", now: now + 1000 })).toEqual([
      expect.objectContaining({ id: "evt_legacy" }),
      expect.objectContaining({ id: "evt_legacy_used" }),
    ])

    const dupFresh = await db.transaction(tx =>
      outbox.stage(tx, { idempotencyKey: "hash-new", payload: null, topic: "vitehub-event-keys:key" }, () => {}),
    )
    const dupLegacy = await db.transaction(tx =>
      outbox.stage(tx, { idempotencyKey: "hash-legacy", payload: null, topic: "vitehub-event-keys:key" }, () => {}),
    )
    expect(dupFresh).toEqual({ duplicate: true, id: "evt_new" })
    expect(dupLegacy).toEqual({ duplicate: true, id: "evt_legacy" })

    await outbox.pruneGroups("vitehub-event-keys:key", "vitehub-events")
    expect((await outbox.list({ namespace: "vitehub-event-keys" })).map(entry => entry.id)).toEqual(["evt_legacy_used"])
  })

  it("uses topic_created and idempotency_key indexes for topic and keyFamily queries on SQLite", async () => {
    const client = createClient({ url: ":memory:" })
    const config = { connection: { url: ":memory:" }, dialect: "sqlite", name: "default" } as RuntimeDrizzleDatabaseConfig
    const db = createDrizzleSqliteAdapter(config, {}, {
      libsql: { createClient: () => client, drizzle: createLibsqlDrizzle },
      missingConnection: "a URL",
      requireRemoteUrl: false,
    }) as unknown as TestDatabase
    const outbox = createOutbox(db as never)
    const staged = await db.transaction(tx => outbox.stage(tx, { idempotencyKey: "evt_1", payload: 1, topic: "vitehub-events:audit" }, () => {}))
    await db.transaction(tx => outbox.stage(tx, { idempotencyKey: "evt_1:replay:1", payload: 2, topic: "vitehub-events:audit" }, () => {}))
    await db.transaction(tx => outbox.stage(tx, { idempotencyKey: "evt_10", payload: 3, topic: "vitehub-events:audit" }, () => {}))
    expect(staged.duplicate).toBe(false)

    const statements: Array<{ label: string, statement: unknown }> = []
    let label = ""
    const origAll = db.all!.bind(db)
    const traced = createOutbox(new Proxy(db, {
      get: (target, key) => key === "all"
        ? (statement: unknown) => {
            if (label) statements.push({ label, statement })
            return origAll(statement as never)
          }
        : Reflect.get(target, key),
    }) as never)
    await traced.list({ limit: 1 })
    label = "topic"
    expect(await traced.list({ namespace: "vitehub-events", topic: "vitehub-events:audit", limit: 10 })).toHaveLength(3)
    label = "keyFamily"
    expect((await traced.list({ namespace: "vitehub-events", keyFamily: "evt_1", limit: 10 })).map(entry => entry.idempotencyKey).sort()).toEqual(["evt_1", "evt_1:replay:1"])
    label = ""

    const { dialect } = db as unknown as { dialect: { sqlToQuery: (query: unknown) => { sql: string, params: unknown[] } } }
    for (const item of statements) {
      const { sql: text, params } = dialect.sqlToQuery(item.statement)
      const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${text}`, args: params as never })
      const details = plan.rows.map(row => String(row.detail)).join(" | ")
      if (item.label === "topic") {
        expect(details).toContain("vitehub_outbox_topic_created")
        expect(details).not.toContain("TEMP B-TREE")
      }
      else {
        expect(details).toContain("vitehub_outbox_idempotency_key")
        expect(details).not.toContain("vitehub_outbox_topic_key")
      }
    }
    client.close()
  })

  it("uses namespace expression and idempotency_key indexes without temp B-tree sorts on SQLite", async () => {
    const client = createClient({ url: ":memory:" })
    const config = { connection: { url: ":memory:" }, dialect: "sqlite", name: "default" } as RuntimeDrizzleDatabaseConfig
    const db = createDrizzleSqliteAdapter(config, {}, {
      libsql: { createClient: () => client, drizzle: createLibsqlDrizzle },
      missingConnection: "a URL",
      requireRemoteUrl: false,
    }) as unknown as TestDatabase
    const outbox = createOutbox(db as never)
    await db.transaction(tx => outbox.stage(tx, { idempotencyKey: "evt_1", payload: 1, topic: "vitehub-events:audit" }, () => {}))
    await db.transaction(tx => outbox.stage(tx, { idempotencyKey: "h-colon", payload: null, topic: "vitehub-event-keys:key" }, () => {}, { id: "x:y" }))
    await db.transaction(tx => outbox.stage(tx, { idempotencyKey: "x:y:replay:1", payload: 2, topic: "vitehub-events:audit" }, () => {}))
    await db.transaction(tx => outbox.stage(tx, { idempotencyKey: "q1", payload: 3, topic: "mail" }, () => {}))

    const captured: Array<{ label: string, statement: unknown }> = []
    let label = ""
    const origAll = db.all!.bind(db)
    const traced = createOutbox(new Proxy(db, {
      get: (target, key) => key === "all"
        ? (statement: unknown) => {
            if (label) captured.push({ label, statement })
            return origAll(statement as never)
          }
        : Reflect.get(target, key),
    }) as never)
    await traced.list({ limit: 1 })

    label = "ns"
    await traced.list({ namespace: "vitehub-events", limit: 100 })
    label = "default-ns"
    await traced.list({ limit: 100 })
    label = "ns-failed"
    await traced.list({ namespace: "vitehub-events", state: "failed", limit: 100 })
    label = "ns-pending"
    await traced.list({ namespace: "vitehub-events", state: "pending", limit: 100 })
    label = "prune-targeted"
    await traced.pruneGroups("vitehub-event-keys:key", "vitehub-events", ["x:y"])
    label = ""

    const { dialect } = db as unknown as { dialect: { sqlToQuery: (query: unknown) => { sql: string, params: unknown[] } } }
    for (const item of captured) {
      const { sql: text, params } = dialect.sqlToQuery(item.statement)
      const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${text}`, args: params as never })
      const details = plan.rows.map(row => String(row.detail)).join(" | ")
      if (item.label === "ns" || item.label === "default-ns") {
        expect(details).toContain("vitehub_outbox_ns_created")
        expect(details).not.toContain("TEMP B-TREE")
        expect(details).not.toContain("SCAN vitehub_outbox")
      }
      else if (item.label === "ns-failed") {
        expect(details).toContain("vitehub_outbox_ns_state_created")
        expect(details).not.toContain("TEMP B-TREE")
      }
      else if (item.label === "ns-pending") {
        expect(details).toContain("vitehub_outbox_ns_state_created")
      }
      else if (item.label === "prune-targeted") {
        expect(details).toContain("sqlite_autoindex_vitehub_outbox_1")
        expect(details).toContain("vitehub_outbox_idempotency_key")
      }
    }
    client.close()
  })

  it("uses namespace expression and idempotency_key indexes without sorts on PGlite", async () => {
    const db = drizzlePglite({ client: pglite }) as unknown as TestDatabase
    trackPostgresTransactionScopes(db as never)
    await reset(db)
    const outbox = createOutbox(db as never)
    await db.transaction(tx => outbox.stage(tx, { idempotencyKey: "init", payload: 1, topic: "mail" }, () => {}))

    const baseTime = 1_700_000_000_000
    await pglite.exec(`
      INSERT INTO vitehub_outbox (id, topic, idempotency_key, payload, options, state, attempts, next_attempt_at, claimed_until, last_error, created_at, sent_at)
      SELECT
        'row_' || lpad(i::text, 5, '0'),
        CASE WHEN i % 2 = 0 THEN 'vitehub-events:listener-' || (i % 4) ELSE 'queue-' || (i % 4) END,
        CASE WHEN i % 2 = 0 THEN 'evt_' || i ELSE 'row_' || lpad(i::text, 5, '0') END,
        '{"i":' || i || '}',
        NULL,
        CASE WHEN i % 2 = 1 AND i % 3 = 0 THEN 'failed' WHEN i % 2 = 0 AND i % 15 = 0 THEN 'failed' ELSE 'sent' END,
        1,
        ${baseTime} + i,
        NULL,
        NULL,
        ${baseTime} + i,
        ${baseTime} + i
      FROM generate_series(0, 2999) AS s(i);
      INSERT INTO vitehub_outbox (id, topic, idempotency_key, payload, options, state, attempts, next_attempt_at, claimed_until, last_error, created_at, sent_at)
      VALUES ('x:y', 'vitehub-event-keys:key', 'hash-xy', 'null', NULL, 'marker', 0, ${baseTime}, NULL, NULL, ${baseTime}, NULL),
             ('del_xy', 'vitehub-events:audit', 'x:y:replay:1', '{}', NULL, 'sent', 1, ${baseTime}, NULL, NULL, ${baseTime}, ${baseTime});
      ANALYZE vitehub_outbox;
    `)

    const captured: Array<{ label: string, statement: unknown }> = []
    let label = ""
    const origExecute = db.execute!.bind(db)
    const traced = createOutbox(new Proxy(db, {
      get: (target, key) => key === "execute"
        ? (statement: unknown) => {
            if (label) captured.push({ label, statement })
            return origExecute(statement as never)
          }
        : Reflect.get(target, key),
    }) as never)
    await traced.list({ limit: 1 })

    label = "ns"
    expect(await traced.list({ namespace: "vitehub-events", limit: 50 })).toHaveLength(50)
    label = "default-ns"
    expect(await traced.list({ limit: 50 })).toHaveLength(50)
    label = "ns-failed"
    expect(await traced.list({ namespace: "vitehub-events", state: "failed", limit: 50 })).toHaveLength(50)
    label = "prune-targeted"
    await traced.pruneGroups("vitehub-event-keys:key", "vitehub-events", ["x:y"])
    label = ""

    const { dialect } = db as unknown as { dialect: { sqlToQuery: (query: unknown) => { sql: string, params: unknown[] } } }
    for (const item of captured) {
      const { sql: text, params } = dialect.sqlToQuery(item.statement)
      const plan = await pglite.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${text}`, params)
      const planText = plan.rows.map(row => row["QUERY PLAN"]).join("\n")
      if (item.label === "ns" || item.label === "default-ns") {
        expect(planText).toContain("vitehub_outbox_ns_created")
        expect(planText).not.toContain("Sort ")
      }
      else if (item.label === "ns-failed") {
        expect(planText).toContain("vitehub_outbox_ns_state_created")
        expect(planText).not.toContain("Sort ")
      }
      else if (item.label === "prune-targeted") {
        expect(planText).toContain("Index Scan using vitehub_outbox_idempotency_key")
        expect(planText).not.toContain("Seq Scan")
      }
    }
  })
})
