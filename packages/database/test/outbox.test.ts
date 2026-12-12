import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle as drizzleNodePostgres } from "drizzle-orm/node-postgres"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import pg from "pg"
import postgres from "postgres"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import { afterAll, describe, expect, it, vi } from "vitest"

import { afterCommit, joinTransaction } from "../src/runtime/after-commit.ts"
import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"
import { createLibsqlDrizzle } from "../src/runtime/libsql-drizzle.ts"
import { createOutbox, defaultOutboxMaxAttempts } from "../src/runtime/outbox.ts"
import { trackPostgresTransactionScopes } from "../src/runtime/postgres-transaction.ts"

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

describe.each(databases)("outbox on %s", (_, open) => {
  it.each([
    ["events:billing:notify", "events", "events:billing"],
    ["📬:notify", "📬", "events"],
  ])("matches the first topic segment of %s", async (topic, namespace, otherNamespace) => {
    const db = await open()
    await reset(db)
    const outbox = createOutbox(db as never)
    const { id } = await db.transaction(tx => outbox.stage(tx, { payload: 1, topic }, () => {}))

    expect(await outbox.claim({ id, namespace: otherNamespace })).toEqual([])
    expect(await outbox.list({ namespace })).toMatchObject([{ id, topic }])
    expect(await outbox.claim({ id, namespace })).toMatchObject([{ id, topic }])
  })

  it("isolates claims, inspection, retries and cleanup by topic namespace", async () => {
    const db = await open()
    await reset(db)
    const outbox = createOutbox(db as never)
    const stage = (topic: string) => db.transaction(tx => outbox.stage(tx, { idempotencyKey: "same", payload: 1, topic }, () => {}))
    const queue = await stage("mail")
    const event = await stage("events:mail")
    await stage("events-extra:mail")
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

  it("keeps a staged message only when the transaction commits", async () => {
    const db = await open()
    await reset(db)
    const outbox = createOutbox(db as never)
    const committed: string[] = []
    await expect(db.transaction(async (tx) => {
      await outbox.stage(tx, { payload: { n: 1 }, topic: "jobs" }, id => committed.push(id))
      throw new Error("abort")
    })).rejects.toThrow("abort")
    expect(committed).toEqual([])

    const staged = await db.transaction(async tx => await outbox.stage(tx, { options: { delay: 5 }, payload: { n: 2 }, topic: "jobs" }, id => committed.push(id)))
    expect(committed).toEqual([staged.id])
    expect(await outbox.list()).toEqual([expect.objectContaining({ attempts: 0, id: staged.id, idempotencyKey: staged.id, options: { delay: 5 }, payload: { n: 2 }, state: "pending", topic: "jobs" })])
  })

  it("suppresses a second message with the same key", async () => {
    const db = await open()
    await reset(db)
    const outbox = createOutbox(db as never)
    const committed: string[] = []
    const first = await db.transaction(async tx => await outbox.stage(tx, { idempotencyKey: "k", payload: 1, topic: "jobs" }, id => committed.push(id)))
    const second = await db.transaction(async tx => await outbox.stage(tx, { idempotencyKey: "k", payload: 2, topic: "jobs" }, id => committed.push(id)))
    expect(second).toEqual({ duplicate: true, id: first.id })
    expect(committed).toEqual([first.id])
    const other = await db.transaction(async tx => await outbox.stage(tx, { idempotencyKey: "k", payload: 3, topic: "other" }, () => {}))
    expect(other.duplicate).toBe(false)
  })

  it("holds a sent key until its dedupeUntil, then lets a new message replace it", async () => {
    const db = await open()
    await reset(db)
    const outbox = createOutbox(db as never)
    const now = Date.now()
    const stage = async (payload: number, dedupeUntil?: number) => await db.transaction(async tx => await outbox.stage(tx, { idempotencyKey: "k", ...(dedupeUntil === undefined ? {} : { options: { dedupeUntil } }), payload, topic: "jobs" }, () => {}))
    const first = await stage(1, now + 60_000)
    await outbox.settle((await outbox.claim({ id: first.id }))[0]!)
    expect(await outbox.prune(now + 1_000)).toBe(0)
    expect(await stage(2)).toEqual({ duplicate: true, id: first.id })

    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000)
    try {
      expect(await outbox.prune(now + 1_000)).toBe(1)
      const second = await stage(3, now + 120_000)
      expect(second.duplicate).toBe(false)
      expect(second.id).not.toBe(first.id)
      expect(await outbox.list()).toEqual([expect.objectContaining({ id: second.id, payload: 3, state: "pending" })])
      await outbox.settle((await outbox.claim({ id: second.id }))[0]!)
      clock.mockReturnValue(now + 121_000)
      expect((await stage(4)).duplicate).toBe(false)
    }
    finally {
      clock.mockRestore()
    }
  })

  it("prunes sent rows without a valid top-level dedupe deadline", async () => {
    const db = await open()
    await reset(db)
    const outbox = createOutbox(db as never)
    const now = Date.now()
    const options = [{ label: "dedupeUntil" }, { nested: { dedupeUntil: now + 60_000 } }, { dedupeUntil: "later" }, { dedupeUntil: now - 1 }, { dedupeUntil: now + 60_000 }]
    for (const value of options) {
      const { id } = await db.transaction(tx => outbox.stage(tx, { options: value, payload: {}, topic: "jobs" }, () => {}))
      await outbox.settle((await outbox.claim({ id }))[0]!, { now })
    }
    expect(await outbox.prune(now + 1)).toBe(4)
    expect(await outbox.list()).toMatchObject([{ options: options.at(-1), state: "sent" }])
  })

  it("claims a message once, retries with backoff, and stops at the attempt cap", async () => {
    const db = await open()
    await reset(db)
    const outbox = createOutbox(db as never)
    const { id } = await db.transaction(async tx => await outbox.stage(tx, { payload: "x", topic: "jobs" }, () => {}))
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
    const db = await open()
    await reset(db)
    const outbox = createOutbox(db as never)
    const { id } = await db.transaction(async tx => await outbox.stage(tx, { payload: "x", topic: "jobs" }, () => {}))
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
    const db = sqlite()
    await reset(db)
    const outbox = createOutbox(db as never)
    const committed: string[] = []
    const { id, statement } = await outbox.statement({ payload: "batched", topic: "jobs" }, id => committed.push(id))
    const insert: unknown = Reflect.apply(Reflect.get(db, "run"), db, [sql`INSERT INTO notes (title) VALUES ('a')`])
    await db.batch([insert, statement])
    expect(committed).toEqual([id])
    expect(await outbox.list()).toEqual([expect.objectContaining({ id, payload: "batched" })])
  })

  it("keeps the first row when two provisional batch IDs share a key", async () => {
    const db = sqlite()
    await reset(db)
    const outbox = createOutbox(db as never)
    const message = { idempotencyKey: "same-job", payload: "first", topic: "jobs" }
    const first = await outbox.statement(message, () => {})
    const second = await outbox.statement({ ...message, payload: "second" }, () => {})
    await db.batch([first.statement, second.statement])
    expect(second.id).not.toBe(first.id)
    expect(await outbox.list()).toEqual([expect.objectContaining({ id: first.id, payload: "first" })])
  })
})
