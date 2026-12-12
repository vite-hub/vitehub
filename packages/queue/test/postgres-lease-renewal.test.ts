import { randomUUID } from "node:crypto"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createPostgresQueueEngine } from "../src/drivers/postgres.ts"

import type { PostgresQueueEngine } from "../src/drivers/postgres.ts"
import type { QueueJob } from "../src/types.ts"

interface FakeJobRow {
  attempts: number
  created_at: string
  failed_at: string | null
  id: string
  idempotency_key: string | null
  last_error: unknown
  locked_by: string | null
  locked_until: number | null
  message_id: string
  payload: unknown
  queue: string
  run_at: string
  status: "dead" | "pending" | "running"
}

interface FakeStore {
  jobs: FakeJobRow[]
  onRenew?: (params: readonly unknown[]) => Promise<{ rowCount: number, rows: Record<string, unknown>[] }> | undefined
  settlementQueries: Array<{ params: readonly unknown[], text: string }>
}

function createFakePool(store: FakeStore) {
  class FakeClient {
    database = "queue"
    host = "127.0.0.1"
    port = 5432
    async connect() {}
    async end() {}
    on() {}
    async query() {
      return { rowCount: 0, rows: [] as Record<string, unknown>[] }
    }
  }

  class FakePool {
    Client = FakeClient
    options: Record<string, unknown>

    constructor(options: Record<string, unknown> = {}) {
      this.options = options
    }

    async connect() {
      return {
        query: (text: string, params: unknown[] = []) => this.query(text, params),
        release() {},
      }
    }

    async end() {}
    on() {}

    async query(text: string, params: unknown[] = []): Promise<{ rowCount: number | null, rows: Record<string, unknown>[] }> {
      const normalized = text.replace(/\s+/g, " ").trim().toLowerCase()
      if (normalized.includes("to_regclass")) {
        return { rowCount: 1, rows: [{ dedupe: true, jobs: true }] }
      }
      if (normalized.startsWith("with next_jobs as materialized")) {
        const queue = String(params[0])
        const runningIds = new Set(String(params[1]).replace(/^\{|\}$/g, "").split(",").filter(Boolean))
        const limit = Number(params[2])
        const workerId = String(params[3])
        const lockSeconds = Number(params[4])
        const now = Date.now()
        const claimed: Record<string, unknown>[] = []
        for (const row of store.jobs) {
          if (claimed.length >= limit) break
          if (row.queue !== queue || runningIds.has(row.id)) continue
          const due = row.status === "pending" || (row.status === "running" && row.locked_until !== null && row.locked_until < now)
          if (!due) continue
          row.status = "running"
          row.attempts += 1
          row.locked_by = workerId
          row.locked_until = now + lockSeconds * 1000
          claimed.push({
            attempts: row.attempts,
            created_at: row.created_at,
            failed_at: row.failed_at,
            id: row.id,
            idempotency_key: row.idempotency_key,
            last_error: row.last_error,
            locked: true,
            message_id: row.message_id,
            no_payload: row.payload === undefined,
            payload: row.payload,
            queue: row.queue,
            run_at: row.run_at,
            status: row.status,
          })
        }
        return { rowCount: claimed.length, rows: claimed }
      }
      if (normalized.startsWith("update ") && normalized.includes("set locked_until = now() + make_interval")) {
        const overridden = store.onRenew?.(params)
        if (overridden) return await overridden
        const lockSeconds = Number(params[0])
        const id = String(params[1])
        const workerId = String(params[2])
        const attempts = Number(params[3])
        const row = store.jobs.find(entry => entry.id === id && entry.locked_by === workerId && entry.attempts === attempts)
        if (!row) return { rowCount: 0, rows: [] }
        row.locked_until = Date.now() + lockSeconds * 1000
        return { rowCount: 1, rows: [] }
      }
      if (normalized.startsWith("delete from ")) {
        store.settlementQueries.push({ params, text })
        const id = String(params[0])
        const workerId = String(params[1])
        const attempts = Number(params[2])
        const index = store.jobs.findIndex(entry => entry.id === id && entry.locked_by === workerId && entry.attempts === attempts)
        if (index === -1) return { rowCount: 0, rows: [] }
        store.jobs.splice(index, 1)
        return { rowCount: 1, rows: [] }
      }
      if (normalized.startsWith("update ") && (normalized.includes("set status = 'pending'") || normalized.includes("set status = 'dead'"))) {
        store.settlementQueries.push({ params, text })
        const id = String(params.at(-3))
        const workerId = String(params.at(-2))
        const attempts = Number(params.at(-1))
        const row = store.jobs.find(entry => entry.id === id && entry.locked_by === workerId && entry.attempts === attempts)
        if (!row) return { rowCount: 0, rows: [] }
        row.status = normalized.includes("set status = 'dead'") ? "dead" : "pending"
        row.locked_by = null
        row.locked_until = null
        return { rowCount: 1, rows: [] }
      }
      return { rowCount: 0, rows: [] }
    }
  }

  return new FakePool()
}

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function makeJob(queue = "jobs"): FakeJobRow {
  const now = new Date().toISOString()
  return {
    attempts: 0,
    created_at: now,
    failed_at: null,
    id: randomUUID(),
    idempotency_key: null,
    last_error: null,
    locked_by: null,
    locked_until: null,
    message_id: randomUUID(),
    payload: { ok: true },
    queue,
    run_at: now,
    status: "pending",
  }
}

describe("postgres Queue lease renewal failure", () => {
  const engines: PostgresQueueEngine[] = []

  afterEach(async () => {
    await Promise.all(engines.splice(0).map(engine => engine.close()))
    vi.restoreAllMocks()
  })

  it.each(["resolve", "reject"] as const)("aborts the handler signal when renewals fail past lease expiry and does not settle a replacement claim (%s)", async (outcome) => {
    const store: FakeStore = {
      jobs: [makeJob()],
      onRenew: () => Promise.reject(new Error("postgres renewal unavailable")),
      settlementQueries: [],
    }
    const pool = createFakePool(store)
    const queries = vi.spyOn(pool, "query")
    const releaseW1 = deferred()
    const startedW1 = deferred<QueueJob>()
    const releaseW2 = deferred()
    const startedW2 = deferred<QueueJob>()
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})

    let startsW1 = 0
    const w1 = createPostgresQueueEngine({
      connection: { client: pool },
      drainTimeoutMs: 500,
      load: async () => ({
        concurrency: 2,
        run: async (job) => {
          startsW1++
          startedW1.resolve(job)
          await releaseW1.promise
          if (outcome === "reject") throw new Error("stale worker failed")
        },
      }),
      lockSeconds: 0.15,
      missing: name => new Error(`Missing ${name}`),
      pollIntervalMs: 25,
      queues: () => ["jobs"],
      table: "test_queue_jobs",
      workerId: "w1",
    })
    engines.push(w1)

    await w1.start()
    const firstJob = await startedW1.promise

    await vi.waitFor(() => {
      expect(firstJob.signal.aborted).toBe(true)
    }, { timeout: 1_500 })
    expect(firstJob.signal.reason).toMatchObject({ code: "QUEUE_CLAIM_LOST" })
    const callsAtAbort = queries.mock.calls.length
    await vi.waitFor(() => {
      expect(queries.mock.calls.slice(callsAtAbort).some(([text]) => text.trimStart().startsWith("with next_jobs"))).toBe(true)
    })
    expect(startsW1).toBe(1)
    expect(store.jobs[0]?.attempts).toBe(1)

    store.onRenew = undefined
    const w2 = createPostgresQueueEngine({
      connection: { client: pool },
      drainTimeoutMs: 500,
      load: async () => ({
        run: async (job) => {
          startedW2.resolve(job)
          await releaseW2.promise
        },
      }),
      lockSeconds: 5,
      missing: name => new Error(`Missing ${name}`),
      pollIntervalMs: 25,
      queues: () => ["jobs"],
      table: "test_queue_jobs",
      workerId: "w2",
    })
    engines.push(w2)

    await w2.start()
    const secondJob = await startedW2.promise
    expect(secondJob.attempts).toBe(2)

    releaseW1.resolve()
    await w1.close()

    expect(store.settlementQueries).toEqual([])
    expect(store.jobs).toHaveLength(1)
    expect(store.jobs[0]).toMatchObject({ attempts: 2, locked_by: "w2", status: "running" })
    expect(secondJob.signal.aborted).toBe(false)

    releaseW2.resolve()
    await w2.close()
    expect(store.jobs).toEqual([])
    expect(errors).toHaveBeenCalled()
  })

  it("does not settle when the handler returns after expiry but before the timer runs", async () => {
    const store: FakeStore = { jobs: [makeJob()], settlementQueries: [] }
    const finished = deferred<QueueJob>()
    const now = performance.now.bind(performance)
    let elapsed = 0
    vi.spyOn(performance, "now").mockImplementation(() => now() + elapsed)
    vi.spyOn(console, "error").mockImplementation(() => {})

    const worker = createPostgresQueueEngine({
      connection: { client: createFakePool(store) },
      drainTimeoutMs: 500,
      load: async () => ({
        run: (job) => {
          elapsed = 6_000
          finished.resolve(job)
        },
      }),
      lockSeconds: 5,
      missing: name => new Error(`Missing ${name}`),
      queues: () => ["jobs"],
      table: "test_queue_jobs",
      workerId: "w1",
    })
    engines.push(worker)

    await worker.start()
    const job = await finished.promise
    await worker.close()

    expect(job.signal).toMatchObject({ aborted: true, reason: { code: "QUEUE_CLAIM_LOST" } })
    expect(store.settlementQueries).toEqual([])
  })

  it("aborts the handler signal when a renewal query hangs past lease expiry", async () => {
    const store: FakeStore = {
      jobs: [makeJob()],
      onRenew: () => new Promise(() => {}),
      settlementQueries: [],
    }
    const pool = createFakePool(store)
    const release = deferred()
    const started = deferred<QueueJob>()
    vi.spyOn(console, "error").mockImplementation(() => {})

    let claimed = false
    const worker = createPostgresQueueEngine({
      connection: { client: pool },
      drainTimeoutMs: 500,
      load: async () => ({
        run: async (job) => {
          claimed = true
          started.resolve(job)
          await release.promise
        },
      }),
      lockSeconds: 0.15,
      missing: name => new Error(`Missing ${name}`),
      pollIntervalMs: 25,
      queues: () => claimed ? [] : ["jobs"],
      table: "test_queue_jobs",
      workerId: "w1",
    })
    engines.push(worker)

    await worker.start()
    const job = await started.promise

    await vi.waitFor(() => {
      expect(job.signal.aborted).toBe(true)
    }, { timeout: 1_500 })
    expect(job.signal.reason).toMatchObject({ code: "QUEUE_CLAIM_LOST" })

    release.resolve()
    await worker.close()
    expect(store.settlementQueries).toEqual([])
  })

  it("keeps the handler signal live when a renewal recovers before lease expiry", async () => {
    let renewCalls = 0
    const store: FakeStore = {
      jobs: [makeJob()],
      onRenew: () => {
        renewCalls += 1
        if (renewCalls === 1) return Promise.reject(new Error("transient blip"))
        return undefined
      },
      settlementQueries: [],
    }
    const pool = createFakePool(store)
    const release = deferred()
    const started = deferred<QueueJob>()
    vi.spyOn(console, "error").mockImplementation(() => {})

    const worker = createPostgresQueueEngine({
      connection: { client: pool },
      drainTimeoutMs: 500,
      load: async () => ({
        run: async (job) => {
          started.resolve(job)
          await release.promise
        },
      }),
      lockSeconds: 0.3,
      missing: name => new Error(`Missing ${name}`),
      pollIntervalMs: 25,
      queues: () => ["jobs"],
      table: "test_queue_jobs",
      workerId: "w1",
    })
    engines.push(worker)

    await worker.start()
    const job = await started.promise

    await vi.waitFor(() => {
      expect(renewCalls).toBeGreaterThanOrEqual(2)
    }, { timeout: 1_500 })
    expect(job.signal.aborted).toBe(false)

    release.resolve()
    await worker.close()
    expect(store.jobs).toEqual([])
  })
})
