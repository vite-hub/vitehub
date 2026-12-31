import { randomUUID } from "node:crypto"

import { PGlite } from "@electric-sql/pglite"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { createPostgresQueueEngine } from "../src/drivers/postgres.ts"
import { postgresQueueDriver } from "../src/internal/postgres-driver.ts"
import { deferred } from "./support/deferred.ts"
import { PGlitePool } from "./support/pglite-pool.ts"

import type { PostgresQueueEngine } from "../src/drivers/postgres.ts"
import type { PostgresJsSql } from "../src/internal/postgres-driver.ts"
import type { QueueDefinition } from "../src/types.ts"

type Notification = { channel?: string, payload?: string }

interface TrackedPoolOptions {
  onListenClient?: (client: DroppablePGliteClient) => void
  pglite: PGlite
}

class DroppablePGliteClient {
  readonly database = "pglite"
  readonly host = "memory"
  readonly port = 0
  private notify?: (event: Notification) => void
  private onError?: (error: Error) => void
  private onEnd?: () => void
  private unlisten?: () => Promise<void>
  private dropped = false

  constructor(private readonly options: TrackedPoolOptions) {}

  async connect() {}

  async end() {
    await this.unlisten?.()
    this.unlisten = undefined
  }

  on(event: "end" | "error" | "notification", listener: (...args: unknown[]) => void) {
    if (event === "notification") this.notify = listener as (event: Notification) => void
    if (event === "error") this.onError = listener as (error: Error) => void
    if (event === "end") this.onEnd = listener as () => void
  }

  async query(text: string) {
    const channel = /^listen "(.+)"$/.exec(text)?.[1]
    if (channel) {
      this.options.onListenClient?.(this)
      this.unlisten = await this.options.pglite.listen(channel, (message) => {
        if (!this.dropped) this.notify?.({ channel, payload: message })
      })
    }
    return { rowCount: 0, rows: [] }
  }

  async drop(error?: Error) {
    this.dropped = true
    await this.unlisten?.()
    this.unlisten = undefined
    if (error) this.onError?.(error)
    this.onEnd?.()
  }
}

class TrackedPool extends PGlitePool {
  claims: string[] = []
  pollReads = 0

  override readonly Client = DroppablePGliteClient as unknown as PGlitePool["Client"]

  constructor(options: TrackedPoolOptions) {
    super(options)
  }

  resetCounts() {
    this.claims = []
    this.pollReads = 0
  }

  override async query(text: string, params?: unknown[]) {
    const normalized = text.replace(/\s+/g, " ").trim().toLowerCase()
    if (normalized.includes("next_jobs")) {
      if (normalized.includes("jsonb_to_recordset")) {
        const entries = JSON.parse(String(params?.[0] ?? "[]")) as { queue: string }[]
        for (const entry of entries) this.claims.push(entry.queue)
      }
      else {
        this.claims.push(String(params?.[0]))
      }
    }
    else if (normalized.startsWith("select") && !normalized.includes("to_regclass") && !normalized.includes("pg_advisory") && !normalized.includes("pg_notify")) {
      this.pollReads++
    }
    return await super.query(text, params)
  }
}

const pglite = new PGlite()
const engines: PostgresQueueEngine[] = []
let tableSeq = 0

beforeAll(() => pglite.waitReady, 30_000)
afterAll(() => pglite.close())

afterEach(async () => {
  await Promise.all(engines.splice(0).map(engine => engine.close()))
  vi.restoreAllMocks()
})

function createEngine(
  definitions: Record<string, QueueDefinition>,
  pool: TrackedPool,
  extra: Partial<Parameters<typeof createPostgresQueueEngine>[0]> = {},
) {
  const table = extra.table ?? `listen_backoff_${++tableSeq}`
  const engine = createPostgresQueueEngine({
    connection: { client: pool },
    load: async queue => definitions[queue],
    missing: queue => new Error(`Missing queue ${queue}`),
    queues: () => Object.keys(definitions),
    table,
    ...extra,
  })
  engines.push(engine)
  return { engine, table }
}

describe("postgres queue LISTEN idle backoff", () => {
  it("avoids 1s idle claim transactions across multiple queues when LISTEN is live", async () => {
    const pool = new TrackedPool({ pglite })
    const idle = { run: async () => {} }
    const { engine } = createEngine({ emails: idle, sync: idle, webhooks: idle }, pool)

    await engine.start()
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(pool.claims).toEqual([])

    pool.resetCounts()
    await new Promise(resolve => setTimeout(resolve, 2500))

    expect(pool.claims).toEqual([])
    expect(pool.pollReads).toBe(0)
  })

  it("delivers jobs immediately via NOTIFY while sleeping in idle backoff", async () => {
    const pool = new TrackedPool({ pglite })
    const done = deferred<number>()
    const { engine } = createEngine({
      emails: { run: async () => {} },
      sync: { run: async () => {} },
      webhooks: { run: async () => { done.resolve(performance.now()) } },
    }, pool)

    await engine.start()
    await new Promise(resolve => setTimeout(resolve, 150))
    pool.resetCounts()

    const sentAt = performance.now()
    await engine.enqueue("webhooks", [{ id: "instant-1", payload: { ok: true } }])
    const ranAt = await done.promise

    expect(ranAt - sentAt).toBeLessThan(250)
    expect(pool.claims.filter(queue => queue === "emails" || queue === "sync")).toEqual([])
  })

  it("wakes up on time for delayed jobs while sleeping in idle backoff", async () => {
    const pool = new TrackedPool({ pglite })
    const done = deferred<number>()
    const { engine } = createEngine({
      emails: { run: async () => { done.resolve(performance.now()) } },
      webhooks: { run: async () => {} },
    }, pool)

    await engine.start()
    await new Promise(resolve => setTimeout(resolve, 150))

    const sentAt = performance.now()
    await engine.enqueue("emails", [{ delaySeconds: 0.2, id: "delayed-1", payload: {} }])
    const ranAt = await done.promise

    expect(ranAt - sentAt).toBeGreaterThanOrEqual(180)
    expect(ranAt - sentAt).toBeLessThan(800)
  })

  it.each(["startup", "notification"])("keeps the delayed job deadline after a partial claim on %s", async (trigger) => {
    const pool = new TrackedPool({ pglite })
    const release = deferred()
    const ran: string[] = []
    const { engine } = createEngine({
      jobs: {
        concurrency: 2,
        run: async (job) => {
          ran.push(job.id)
          if (job.id === "busy") await release.promise
        },
      },
    }, pool)

    try {
      if (trigger === "notification") {
        await engine.start()
        await vi.waitFor(() => expect(pool.pollReads).toBeGreaterThan(0))
      }
      await engine.enqueue("jobs", [
        { id: "busy", payload: {} },
        { delaySeconds: 0.3, id: "later", payload: {} },
      ])
      if (trigger === "startup") await engine.start()
      await vi.waitFor(() => expect(ran).toEqual(["busy", "later"]), { timeout: 1500 })
    }
    finally {
      release.resolve()
    }
  })

  it("keeps a delayed queue's deadline when another claim fails during startup", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const pool = new TrackedPool({ pglite })
    const run = vi.fn(async () => {})
    const { engine } = createEngine({ later: { run }, other: { run: async () => {} } }, pool)
    await engine.enqueue("other", [{ id: "now", payload: {} }])
    await engine.enqueue("later", [{ delaySeconds: 0.3, id: "later", payload: {} }])
    const query = pool.query.bind(pool)
    let failed = false
    vi.spyOn(pool, "query").mockImplementation(async (text, params) => {
      if (!failed && text.includes("next_jobs") && params?.[0] === "other") {
        failed = true
        throw new Error("Claim failed")
      }
      return await query(text, params)
    })

    await engine.start()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1), { timeout: 1500 })
    expect(failed).toBe(true)
  })

  it("shortens the idle timer when a notification claim fails", async () => {
    const pool = new TrackedPool({ pglite })
    const { engine } = createEngine({ jobs: { run: async () => {} } }, pool)
    const timer = vi.spyOn(globalThis, "setTimeout")
    vi.spyOn(console, "error").mockImplementation(() => {})
    await engine.start()
    await vi.waitFor(() => expect(timer.mock.calls.some(call => call[1] === 30_000)).toBe(true))

    const query = pool.query.bind(pool)
    vi.spyOn(pool, "query").mockImplementation(async (text, params) => {
      if (text.includes("next_jobs")) throw new Error("Claim failed")
      return await query(text, params)
    })
    await engine.enqueue("jobs", [{ id: "retry", payload: {} }])
    await vi.waitFor(() => expect(timer.mock.calls.some(call => call[1] === 5000)).toBe(true))
  })

  it("wakes up on time for retries with backoff and job.retry() while sleeping in idle backoff", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const pool = new TrackedPool({ pglite })
    const failureTimes: number[] = []
    const failureDone = deferred()
    const deferTimes: number[] = []
    const deferDone = deferred()

    const { engine } = createEngine({
      failing: {
        retries: { limit: 2 },
        run: async (job) => {
          failureTimes.push(performance.now())
          if (job.attempts === 1) throw new Error("transient")
          failureDone.resolve()
        },
      },
      deferred: {
        retries: { limit: 2 },
        run: async (job) => {
          deferTimes.push(performance.now())
          if (job.attempts === 1) return job.retry({ delay: "1s" })
          deferDone.resolve()
        },
      },
    }, pool, { retryDelayMs: () => 200 })

    await engine.start()
    await new Promise(resolve => setTimeout(resolve, 150))

    await engine.enqueue("failing", [{ id: "retry-fail", payload: {} }])
    await failureDone.promise
    expect(failureTimes).toHaveLength(2)
    expect(failureTimes[1]! - failureTimes[0]!).toBeGreaterThanOrEqual(180)
    expect(failureTimes[1]! - failureTimes[0]!).toBeLessThan(800)

    await engine.enqueue("deferred", [{ id: "retry-defer", payload: {} }])
    await deferDone.promise
    expect(deferTimes).toHaveLength(2)
    expect(deferTimes[1]! - deferTimes[0]!).toBeGreaterThanOrEqual(950)
    expect(deferTimes[1]! - deferTimes[0]!).toBeLessThan(1500)
  })

  it.each(["failure", "job.retry"])("wakes another worker for a retry during shutdown after %s", async (mode) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const started = deferred()
    const release = deferred()
    const { engine, table } = createEngine({
      jobs: {
        retries: { limit: 2 },
        run: async (job) => {
          started.resolve()
          await release.promise
          if (mode === "failure") throw new Error("transient")
          return job.retry({ delay: "1s" })
        },
      },
    }, new TrackedPool({ pglite }), { retryDelayMs: () => 200, workerId: "owner" })
    const peerPool = new TrackedPool({ pglite })
    const attempts: number[] = []
    const { engine: peer } = createEngine({
      jobs: { retries: { limit: 2 }, run: async (job) => { attempts.push(job.attempts) } },
    }, peerPool, { table, workerId: "peer" })

    try {
      await engine.enqueue("jobs", [{ id: "handoff", payload: {} }])
      await engine.start()
      await started.promise
      await peer.start()
      await vi.waitFor(() => expect(peerPool.pollReads).toBeGreaterThan(0))
    }
    finally {
      const closing = engine.close()
      release.resolve()
      await closing
    }
    await vi.waitFor(() => expect(attempts).toEqual([2]), { timeout: 2000 })
  })

  it("reclaims an expired lock on time while sleeping in idle backoff", async () => {
    const pool = new TrackedPool({ pglite })
    const reclaimed = deferred<{ attempts: number, at: number }>()
    const table = `listen_backoff_${++tableSeq}`
    const { engine } = createEngine({
      jobs: {
        run: async (job) => {
          reclaimed.resolve({ attempts: job.attempts, at: performance.now() })
        },
      },
    }, pool, { table, workerId: "worker-2" })

    await engine.status()
    const insertedAt = performance.now()
    await pglite.query(
      `insert into "${table}" (id, message_id, queue, payload, status, attempts, run_at, locked_by, locked_until)
       values ($1, $2, 'jobs', '{"reclaim":true}'::jsonb, 'running', 1, now() - interval '1 second', 'dead-worker', now() + interval '250 milliseconds')`,
      [randomUUID(), "stuck-1"],
    )

    await engine.start()
    const result = await reclaimed.promise

    expect(result.attempts).toBe(2)
    expect(result.at - insertedAt).toBeGreaterThanOrEqual(200)
    expect(result.at - insertedAt).toBeLessThan(1200)
  })

  it("reclaims an expired lock when another worker claimed the job while this worker was idle", async () => {
    const pool = new TrackedPool({ pglite })
    const reclaimed = deferred<{ attempts: number, at: number }>()
    const table = `listen_backoff_${++tableSeq}`
    const { engine } = createEngine({
      jobs: {
        run: async (job) => {
          reclaimed.resolve({ attempts: job.attempts, at: performance.now() })
        },
      },
    }, pool, { table, workerId: "worker-2" })

    await engine.start()
    await new Promise(resolve => setTimeout(resolve, 150))

    const insertedAt = performance.now()
    await pglite.query(
      `insert into "${table}" (id, message_id, queue, payload, status, attempts, run_at, locked_by, locked_until)
       values ($1, $2, 'jobs', '{"reclaim":true}'::jsonb, 'running', 1, now() - interval '1 second', 'crashed-worker', now() + interval '250 milliseconds')`,
      [randomUUID(), "stuck-2"],
    )
    await pglite.query(`select pg_notify($1, $2)`, [table, "jobs"])

    const result = await reclaimed.promise

    expect(result.attempts).toBe(2)
    expect(result.at - insertedAt).toBeGreaterThanOrEqual(200)
    expect(result.at - insertedAt).toBeLessThan(1200)
  })

  it("immediately falls back to 1s polling when the LISTEN connection drops", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    let listenClient: DroppablePGliteClient | undefined
    const pool = new TrackedPool({
      onListenClient: (client) => { listenClient = client },
      pglite,
    })
    const ran = deferred<number>()
    const { engine } = createEngine({
      emails: { run: async () => {} },
      webhooks: { run: async () => { ran.resolve(performance.now()) } },
    }, pool)

    await engine.start()
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(listenClient).toBeDefined()

    await listenClient!.drop(new Error("connection terminated"))
    await new Promise(resolve => setTimeout(resolve, 100))

    const sentAt = performance.now()
    await engine.enqueue("webhooks", [{ id: "after-drop", payload: {} }])
    const ranAt = await ran.promise

    expect(ranAt - sentAt).toBeLessThan(1800)
  })

  it("respects an explicit pollIntervalMs even when LISTEN is live", async () => {
    const pool = new TrackedPool({ pglite })
    const { engine } = createEngine({ jobs: { run: async () => {} } }, pool, { pollIntervalMs: 60 })

    await engine.start()
    await new Promise(resolve => setTimeout(resolve, 350))

    expect(pool.claims.length).toBeGreaterThanOrEqual(3)
    expect(pool.pollReads).toBe(0)
  })

  it("tracks disconnect and reconnect callbacks on postgres.js LISTEN connections", async () => {
    let activeOnListen: (() => void) | undefined
    let activeUnlistenCalled = 0
    const listenOptions: { onclose?: (id?: number) => void } = {}
    const listenFn = Object.assign(
      async (_channel: string, _onNotify: (payload?: string) => void, onListen?: () => void) => {
        activeOnListen = onListen
        onListen?.()
        return {
          unlisten: async () => {
            activeUnlistenCalled++
          },
        }
      },
      { sql: { options: listenOptions } },
    )
    const fakeSql = Object.assign(
      () => Promise.resolve([]),
      {
        begin: async <T>(run: (tx: Pick<PostgresJsSql, "unsafe">) => Promise<T>) => await run(fakeSql),
        end: async () => {},
        listen: listenFn,
        options: { database: "app", host: ["localhost"], max: 2, port: [5432], prepare: false },
        unsafe: async () => Object.assign([], { count: 0 }),
      },
    ) as unknown as PostgresJsSql

    const driver = postgresQueueDriver(fakeSql)
    expect(driver).toBeDefined()

    const events: string[] = []
    const unlisten = await driver!.listen("queue_jobs", () => {}, {
      onDisconnect: () => { events.push("disconnect") },
      onReconnect: () => { events.push("reconnect") },
    })

    expect(events).toEqual([])

    listenOptions.onclose?.(1)
    listenOptions.onclose?.(1)
    expect(events).toEqual(["disconnect"])

    activeOnListen?.()
    activeOnListen?.()
    expect(events).toEqual(["disconnect", "reconnect"])

    await unlisten()
    expect(activeUnlistenCalled).toBe(1)
    listenOptions.onclose?.(1)
    activeOnListen?.()
    expect(events).toEqual(["disconnect", "reconnect"])
  })
})
