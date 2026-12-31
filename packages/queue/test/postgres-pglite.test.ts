import { PGlite } from "@electric-sql/pglite"
import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { trackPostgresTransactionScopes } from "../../database/src/runtime/postgres-transaction.ts"
import { createPostgresQueueClient, createPostgresQueueEngine } from "../src/drivers/postgres.ts"
import { PGlitePool } from "./support/pglite-pool.ts"

import type { RunFailedEvent } from "@vite-hub/runtime/internal/run-failed"
import type { PostgresQueueEngine } from "../src/drivers/postgres.ts"
import type { QueueDefinition, QueueTransaction } from "../src/types.ts"

const pglite = new PGlite()
let events: RunFailedEvent[]
let stop: () => void
let engine: PostgresQueueEngine | undefined
let tables = 0

beforeAll(() => pglite.waitReady, 30_000)
afterAll(() => pglite.close())

beforeEach(() => {
  events = []
  stop = onRunFailed(event => { events.push(event) })
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(async () => {
  stop()
  await engine?.close()
  engine = undefined
  vi.restoreAllMocks()
})

function start(definition: QueueDefinition) {
  const table = `jobs_${++tables}`
  engine = createPostgresQueueEngine({
    connection: { client: new PGlitePool({ pglite }) },
    load: async () => definition,
    missing: queue => new Error(`No Queue Definition ${queue}`),
    pollIntervalMs: 50,
    queues: () => ["welcome"],
    retryDelayMs: () => 0,
    table,
  })
  return { engine, table }
}

describe("postgres queue.failed", () => {
  it("sends queue.failed once, after the last attempt", async () => {
    const run = vi.fn(async () => { throw new Error("SMTP down") })
    const { engine } = start({ retries: { limit: 1 }, run })
    await engine.start()
    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 20_000 })
    expect(run).toHaveBeenCalledTimes(2)
    expect(events).toEqual([{ error: { message: "[vitehub] Queue Delivery failed." }, event: "queue.failed", failedAt: expect.any(String), jobId: "job-1", queue: "welcome" }])
  })

  it("sends queue.failed when the process stopped during the last attempt", async () => {
    const run = vi.fn(async () => {})
    const { engine, table } = start({ retries: { limit: 1 }, run })
    await engine.start()
    await engine.enqueue("welcome", [{ delaySeconds: 3600, id: "job-1", payload: {} }])
    await pglite.query(`update ${table} set attempts = 2, run_at = now()`)

    await vi.waitFor(() => expect(events).toMatchObject([{ error: { message: "[vitehub] The process stopped during the last attempt of this job." }, jobId: "job-1" }]), { timeout: 20_000 })
    expect(run).not.toHaveBeenCalled()
  })
})

function createTrackedPGliteDatabase(target: PGlite, onQuery?: (text: string) => void) {
  const client = {
    query: async (text: string, params?: unknown[]) => {
      onQuery?.(text)
      return await target.query(text, params)
    },
  }
  const db = {
    async transaction<T>(callback: (tx: QueueTransaction) => Promise<T>): Promise<T> {
      await target.query("begin")
      const tx = {
        _: { session: { client } },
        rollback(): never { throw new Error("rollback") },
      } as unknown as QueueTransaction
      try {
        const result = await callback(tx)
        await target.query("commit")
        return result
      }
      catch (error) {
        await target.query("rollback")
        throw error
      }
    },
  }
  trackPostgresTransactionScopes(db)
  return db
}

describe("postgres transactional enqueue identity caching", () => {
  it("caches own identity across transactions and checks the transaction on each send", async () => {
    const table = `jobs_${++tables}`
    let ownIdentityQueries = 0
    let txIdentityQueries = 0

    class CountingPGlitePool extends PGlitePool {
      override async query(text: string, params?: unknown[]) {
        if (text.includes("pg_postmaster_start_time")) ownIdentityQueries++
        return await super.query(text, params)
      }
    }

    const db = createTrackedPGliteDatabase(pglite, (text) => {
      if (text.includes("pg_postmaster_start_time")) txIdentityQueries++
    })
    engine = createPostgresQueueEngine({
      connection: { client: new CountingPGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    const client = createPostgresQueueClient(engine, "jobs")

    await db.transaction(async (tx) => {
      expect((await client.send({ n: 1 }, { transaction: tx }))[0]).toBeUndefined()
    })
    expect(ownIdentityQueries).toBe(1)
    expect(txIdentityQueries).toBe(1)

    ownIdentityQueries = 0
    txIdentityQueries = 0
    await db.transaction(async (tx) => {
      const results = await Promise.all([
        client.send({ n: 2 }, { transaction: tx }),
        client.send({ n: 3 }, { transaction: tx }),
        client.send({ n: 4 }, { transaction: tx }),
      ])
      for (const [error] of results) expect(error).toBeUndefined()
      for (let n = 5; n <= 11; n++) {
        expect((await client.send({ n }, { transaction: tx }))[0]).toBeUndefined()
      }
    })
    expect(ownIdentityQueries).toBe(0)
    expect(txIdentityQueries).toBe(10)

    ownIdentityQueries = 0
    txIdentityQueries = 0
    await db.transaction(async (tx) => {
      expect((await client.send({ n: 12 }, { transaction: tx }))[0]).toBeUndefined()
    })
    expect(ownIdentityQueries).toBe(0)
    expect(txIdentityQueries).toBe(1)
    expect(await engine.jobs()).toHaveLength(12)
  })

  it("rejects mismatched databases and refreshes cached own identity when relation OID changes", async () => {
    const table = `jobs_${++tables}`
    const other = new PGlite()
    await other.waitReady
    onTestFinished(() => other.close())

    let ownIdentityQueries = 0
    class CountingPGlitePool extends PGlitePool {
      override async query(text: string, params?: unknown[]) {
        if (text.includes("pg_postmaster_start_time")) ownIdentityQueries++
        return await super.query(text, params)
      }
    }

    const db = createTrackedPGliteDatabase(pglite)
    const otherDb = createTrackedPGliteDatabase(other)
    engine = createPostgresQueueEngine({
      connection: { client: new CountingPGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    const client = createPostgresQueueClient(engine, "jobs")

    await db.transaction(async (tx) => {
      expect((await client.send({ ok: true }, { transaction: tx }))[0]).toBeUndefined()
    })
    expect(ownIdentityQueries).toBe(1)

    await otherDb.transaction(async (tx) => {
      const [error] = await client.send({ wrong: true }, { transaction: tx })
      expect(error).toMatchObject({ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH" })
    })
    expect(ownIdentityQueries).toBe(2)

    await pglite.query(`create table "${table}_replacement" (like "${table}" including all)`)
    await pglite.query(`drop table "${table}"`)
    await pglite.query(`alter table "${table}_replacement" rename to "${table}"`)

    await db.transaction(async (tx) => {
      expect((await client.send({ afterRecreate: true }, { transaction: tx }))[0]).toBeUndefined()
    })
    expect(ownIdentityQueries).toBe(3)
    expect(await engine.jobs()).toHaveLength(1)
  })

  it("still rejects a retained transaction after it has ended", async () => {
    const table = `jobs_${++tables}`
    const db = createTrackedPGliteDatabase(pglite)
    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    const client = createPostgresQueueClient(engine, "jobs")

    let retained!: QueueTransaction
    await db.transaction(async (tx) => {
      retained = tx
      expect((await client.send({ first: true }, { transaction: tx }))[0]).toBeUndefined()
    })

    const [error] = await client.send({ afterEnd: true }, { transaction: retained })
    expect(error).toMatchObject({ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH", why: expect.stringContaining("already ended") })
    await expect(engine.enqueue("jobs", [], retained)).rejects.toMatchObject({ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH" })
  })

  it("rejects a second send in the same transaction when a temporary table shadows the jobs table", async () => {
    const table = `jobs_${++tables}`
    class PublicSchemaPool extends PGlitePool {
      override async query(text: string, params?: unknown[]) {
        const rewritten = text.includes("pg_postmaster_start_time")
          ? text.replace(`to_regclass('${table}')`, `to_regclass('public."${table}"')`)
          : text
        return await super.query(rewritten, params)
      }
    }

    const db = createTrackedPGliteDatabase(pglite)
    engine = createPostgresQueueEngine({
      connection: { client: new PublicSchemaPool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    const client = createPostgresQueueClient(engine, "jobs")
    await engine.status()

    await db.transaction(async (tx) => {
      expect((await client.send({ first: true }, { transaction: tx }))[0]).toBeUndefined()
      await tx.$query!(`create temp table "${table}" (like public."${table}") on commit drop`, [])
      const [error] = await client.send({ shadowed: true }, { transaction: tx })
      expect(error).toMatchObject({ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH" })
    })
    expect(await engine.jobs()).toHaveLength(1)
  })
})

describe("postgres dedupe expiry index and bounded prune", () => {
  it("creates the until index on new and pre-existing dedupe tables and bounds each prune to 500 rows", async () => {
    const table = `jobs_${++tables}`
    const dedupeTable = `${table}_dedupe`
    const indexName = `${table}_dedupe_until`

    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()

    const indexes = await pglite.query<{ indexname: string, indexdef: string }>(`select indexname, indexdef from pg_indexes where tablename = '${dedupeTable}'`)
    expect(indexes.rows).toContainEqual(expect.objectContaining({
      indexdef: expect.stringContaining("(until)"),
      indexname: indexName,
    }))

    await pglite.query(`drop index "${indexName}"`)
    await engine.close()
    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()
    const recreated = await pglite.query<{ indexname: string }>(`select indexname from pg_indexes where tablename = '${dedupeTable}' and indexname = '${indexName}'`)
    expect(recreated.rows).toHaveLength(1)

    await pglite.query(`insert into "${dedupeTable}" (queue, idempotency_key, message_id, until)
      select 'jobs', 'k-' || n, 'm-' || n,
        case when n <= 1200 then now() - interval '1 minute' else now() + interval '1 hour' end
      from generate_series(1, 1300) as n`)
    await pglite.query(`analyze "${dedupeTable}"`)

    const client = createPostgresQueueClient(engine, "jobs")
    const [error] = await client.send({ trigger: true }, { dedupeFor: "1h", idempotencyKey: "fresh-key" })
    expect(error).toBeUndefined()

    const remaining = await pglite.query<{ active: string, expired: string }>(`select
      count(*) filter (where until <= now()) as expired,
      count(*) filter (where until > now()) as active
      from "${dedupeTable}"`)
    expect(Number(remaining.rows[0]?.expired)).toBe(700)
    expect(Number(remaining.rows[0]?.active)).toBe(101)
    for (const expired of [200, 0]) {
      expect((await client.send({}, { dedupeFor: "1h", idempotencyKey: `next-${expired}` }))[0]).toBeUndefined()
      const backlog = await pglite.query(`select count(*)::int as expired from "${dedupeTable}" where until <= now()`)
      expect(backlog.rows).toEqual([{ expired }])
    }
  })
})

describe("postgres dead-job partial indexes and retryDead 23505 race", () => {
  it("creates dead-job partial indexes on new and pre-existing tables", async () => {
    const table = `jobs_${++tables}`
    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()

    const indexes = await pglite.query<{ indexname: string }>(`select indexname from pg_indexes where tablename = '${table}'`)
    expect(indexes.rows.map(row => row.indexname)).toEqual(expect.arrayContaining([`${table}_dead`, `${table}_dead_key`]))

    await pglite.query(`drop index "${table}_dead", "${table}_dead_key"`)
    await engine.close()
    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()
    const recreated = await pglite.query<{ indexname: string }>(`select indexname from pg_indexes where tablename = '${table}'`)
    expect(recreated.rows.map(row => row.indexname)).toEqual(expect.arrayContaining([`${table}_dead`, `${table}_dead_key`]))
  })

  it("recovers from a concurrent 23505 duplicate-key race during retryDead", async () => {
    const table = `jobs_${++tables}`
    let raceInjected = false
    class RacingPGlitePool extends PGlitePool {
      override async query(text: string, params?: unknown[]) {
        if (!raceInjected && text.includes("set status = 'pending'") && text.includes("where job.id = any(")) {
          raceInjected = true
          await pglite.query(`insert into "${table}" (id, message_id, queue, payload, status, idempotency_key)
            values (gen_random_uuid(), 'live-race', 'emails', '{}'::jsonb, 'pending', 'key-1')`)
          throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" })
        }
        return await super.query(text, params)
      }
    }

    engine = createPostgresQueueEngine({
      connection: { client: new RacingPGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()
    await pglite.query(`insert into "${table}" (id, message_id, queue, payload, status, attempts, idempotency_key, failed_at) values
      (gen_random_uuid(), 'dead-1', 'emails', '{}'::jsonb, 'dead', 3, 'key-1', now() - interval '1 minute'),
      (gen_random_uuid(), 'dead-2', 'emails', '{}'::jsonb, 'dead', 3, 'key-2', now() - interval '1 minute'),
      (gen_random_uuid(), 'dead-3', 'emails', '{}'::jsonb, 'dead', 3, 'key-3', now() - interval '1 minute')`)

    const result = await engine.retryDead("emails")
    expect(raceInjected).toBe(true)
    expect(result.retried).toBe(2)
    expect(result.skipped).toEqual(["dead-1"])
  })
})

describe("postgres per-queue listing index and single-statement non-idempotent enqueue", () => {
  it("creates queue_listing index on new and pre-existing tables and uses it in jobsPage({ queue })", async () => {
    const table = `jobs_${++tables}`
    const indexName = `${table}_queue_listing`
    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()

    const indexes = await pglite.query<{ indexname: string }>(`select indexname from pg_indexes where tablename = '${table}'`)
    expect(indexes.rows.map(row => row.indexname)).toContain(indexName)

    await pglite.query(`drop index "${indexName}"`)
    await engine.close()
    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()
    const recreated = await pglite.query<{ indexname: string }>(`select indexname from pg_indexes where tablename = '${table}' and indexname = '${indexName}'`)
    expect(recreated.rows).toHaveLength(1)

    await pglite.query(`insert into "${table}" (id, message_id, queue, payload, status, run_at, created_at)
      select gen_random_uuid(), 'busy-' || n, 'busy', '{}'::jsonb, 'pending', now(), now() - n * interval '1 second'
      from generate_series(1, 500) as n`)
    await pglite.query(`insert into "${table}" (id, message_id, queue, payload, status, run_at, created_at)
      select gen_random_uuid(), 'rare-' || n, 'rare', '{}'::jsonb, 'pending', now(), now() - n * interval '1 second'
      from generate_series(1, 5) as n`)
    await pglite.query(`analyze "${table}"`)

    const plan = await pglite.query<{ "QUERY PLAN": string }>(`explain select id from "${table}" where queue = 'rare' order by created_at desc, id desc limit 20`)
    expect(plan.rows.some(row => row["QUERY PLAN"].includes(indexName))).toBe(true)

    const page = await engine.jobsPage({ queue: "rare", limit: 3 })
    expect(page.jobs.map(job => job.id)).toEqual(["rare-1", "rare-2", "rare-3"])
    expect(page.cursor).toBeDefined()
  })

  it("skips BEGIN/COMMIT for non-idempotent enqueue while keeping transactions for idempotent enqueue", async () => {
    const table = `jobs_${++tables}`
    const statements: string[] = []
    let recording = false
    class RecordingPGlitePool extends PGlitePool {
      override async query(text: string, params?: unknown[]) {
        if (recording) statements.push(text.trim().split(/\s+/)[0]!.toLowerCase())
        return await super.query(text, params)
      }
      override async connect() {
        const client = await super.connect()
        const original = client.query.bind(client)
        client.query = async (text: string, params?: unknown[]) => {
          if (recording) statements.push(text.trim().split(/\s+/)[0]!.toLowerCase())
          return await original(text, params)
        }
        return client
      }
    }

    engine = createPostgresQueueEngine({
      connection: { client: new RecordingPGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()

    recording = true
    expect(await engine.enqueue("jobs", [])).toEqual([])
    expect(statements).toEqual([])

    expect(await engine.enqueue("jobs", [{ id: "plain-1", payload: { ok: true } }])).toEqual(["plain-1"])
    expect(statements).toEqual(["with"])

    statements.length = 0
    expect(await engine.enqueue("jobs", [{ id: "keyed-1", idempotencyKey: "k-1", payload: { ok: true } }])).toEqual(["keyed-1"])
    expect(statements[0]).toBe("begin")
    expect(statements.at(-1)).toBe("commit")

    expect(await engine.enqueue("jobs", [{ id: "keyed-2", idempotencyKey: "k-1", payload: { ok: true } }])).toEqual(["keyed-1"])
    recording = false
  })
})

describe("postgres running partial index", () => {
  it("creates the running partial index on new and pre-existing tables and uses it for running lock lookups", async () => {
    const table = `jobs_${++tables}`
    const indexName = `${table}_running`
    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()

    const indexes = await pglite.query<{ indexdef: string, indexname: string }>(`select indexname, indexdef from pg_indexes where tablename = '${table}'`)
    expect(indexes.rows).toContainEqual(expect.objectContaining({
      indexdef: expect.stringContaining("WHERE (status = 'running'::text)"),
      indexname: indexName,
    }))

    await pglite.query(`drop index "${indexName}"`)
    await engine.close()
    engine = createPostgresQueueEngine({
      connection: { client: new PGlitePool({ pglite }) },
      load: async () => ({ run: () => {} }),
      missing: queue => new Error(`No Queue Definition ${queue}`),
      queues: () => [],
      table,
    })
    await engine.status()
    const recreated = await pglite.query<{ indexname: string }>(`select indexname from pg_indexes where tablename = '${table}' and indexname = '${indexName}'`)
    expect(recreated.rows).toHaveLength(1)

    await pglite.query(`insert into "${table}" (id, message_id, queue, payload, status, run_at)
      select gen_random_uuid(), 'p-' || n, 'emails', '{}'::jsonb, 'pending', now() - interval '5 seconds'
      from generate_series(1, 500) as n`)
    await pglite.query(`insert into "${table}" (id, message_id, queue, payload, status, attempts, run_at, locked_by, locked_until)
      select gen_random_uuid(), 'r-' || n, 'emails', '{}'::jsonb, 'running', 1, now() - interval '5 seconds', 'w1', now() + (n || ' seconds')::interval
      from generate_series(1, 3) as n`)
    await pglite.query(`analyze "${table}"`)

    const plan = await pglite.query<{ "QUERY PLAN": string }>(
      `explain select min(locked_until) from "${table}" where queue = 'emails' and run_at <= now() and status = 'running' and locked_until >= now()`,
    )
    expect(plan.rows.some(row => row["QUERY PLAN"].includes(indexName))).toBe(true)
  })
})
