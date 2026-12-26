import { PGlite } from "@electric-sql/pglite"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { createPostgresQueueEngine } from "../src/drivers/postgres.ts"
import { deferred } from "./support/deferred.ts"
import { PGlitePool } from "./support/pglite-pool.ts"

import type { PostgresQueueEngine } from "../src/drivers/postgres.ts"
import type { QueueDefinition } from "../src/types.ts"

const pglite = new PGlite()
let engine: PostgresQueueEngine | undefined
let tables = 0

beforeAll(() => pglite.waitReady, 30_000)
afterAll(() => pglite.close())

afterEach(async () => {
  await engine?.close()
  engine = undefined
  vi.restoreAllMocks()
})

class CountingPool extends PGlitePool {
  claims: string[] = []
  onClaim?: () => Promise<void>

  override async query(text: string, params?: unknown[]) {
    if (text.includes("next_jobs")) {
      this.claims.push(String(params?.[0]))
      await this.onClaim?.()
    }
    return await super.query(text, params)
  }

  claimsOf(queue: string) {
    return this.claims.filter(name => name === queue).length
  }
}

class NoListenPool extends CountingPool {
  override Client = class {
    database = "pglite"
    host = "memory"
    port = 0
    async connect() {
      throw new Error("LISTEN connection lost")
    }

    on() {}
  } as unknown as PGlitePool["Client"]
}

function start(definitions: Record<string, QueueDefinition>, pool: CountingPool, pollIntervalMs = 60_000) {
  engine = createPostgresQueueEngine({
    connection: { client: pool },
    load: async queue => definitions[queue],
    missing: queue => new Error(`No Queue Definition ${queue}`),
    pollIntervalMs,
    queues: () => Object.keys(definitions),
    table: `pump_${++tables}`,
  })
  return engine
}

const jobs = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `job-${index}`, payload: {} }))
const eventually = { timeout: 10_000 }

describe("postgres queue pump", () => {
  it("makes the whole immediate batch due together in send order", async () => {
    const pool = new CountingPool({ pglite })
    const engine = start({ busy: { run: async () => {} } }, pool)
    await engine.enqueue("busy", jobs(3))

    const { rows } = await pool.query(`select count(distinct run_at)::int as deadlines,
      array_agg(message_id order by created_at) as ids from pump_${tables}`)
    expect(rows).toEqual([{ deadlines: 1, ids: ["job-0", "job-1", "job-2"] }])
  })

  it("claims again only the queue whose job ended", async () => {
    const pool = new CountingPool({ pglite })
    const run = vi.fn(async () => {})
    const idle = { run: vi.fn(async () => {}) }
    const engine = start({ busy: { run }, one: idle, two: idle, three: idle }, pool)
    await engine.start()
    await engine.enqueue("busy", jobs(6))

    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(6), eventually)
    await vi.waitFor(() => expect(pool.claimsOf("busy")).toBeGreaterThanOrEqual(7))

    expect(pool.claimsOf("one")).toBeLessThanOrEqual(2)
    expect(pool.claimsOf("two")).toBeLessThanOrEqual(2)
    expect(pool.claimsOf("three")).toBeLessThanOrEqual(2)
  })

  it("runs a job that arrives in another queue while one queue is busy", async () => {
    const pool = new CountingPool({ pglite })
    const gate = deferred()
    const busy = vi.fn(async () => { await gate.promise })
    const other = vi.fn(async () => {})
    const engine = start({ busy: { run: busy }, other: { run: other } }, pool)
    await engine.start()
    await engine.enqueue("busy", jobs(2))
    await vi.waitFor(() => expect(busy).toHaveBeenCalledTimes(1), eventually)

    await engine.enqueue("other", jobs(1))

    await vi.waitFor(() => expect(other).toHaveBeenCalledTimes(1), eventually)
    gate.resolve()
    await vi.waitFor(() => expect(busy).toHaveBeenCalledTimes(2), eventually)
  })

  it("serves a wake that lands during a running pass", async () => {
    const pool = new CountingPool({ pglite })
    const other = vi.fn(async () => {})
    const engine = start({ other: { run: other }, busy: { run: async () => {} } }, pool)
    const claiming = deferred()
    const release = deferred()
    pool.onClaim = async () => {
      if (pool.claims.length < 2) return
      pool.onClaim = undefined
      claiming.resolve()
      await release.promise
    }
    const started = engine.start()
    await claiming.promise
    await engine.enqueue("other", jobs(1))
    release.resolve()
    await started

    await vi.waitFor(() => expect(other).toHaveBeenCalledTimes(1), eventually)
  })

  it("polls every queue when a named notification arrives during every claim", async () => {
    const pool = new CountingPool({ pglite })
    const idle = { run: async () => {} }
    const engine = start({ busy: idle, other: idle }, pool, 50)
    pool.onClaim = async () => {
      await pool.query("select pg_notify($1, $2)", [`pump_${tables}`, "busy"])
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    await engine.start()

    await vi.waitFor(() => expect(pool.claimsOf("other")).toBeGreaterThanOrEqual(3), { timeout: 2000 })
  })

  it("keeps the poll running while one queue stays busy", async () => {
    const pool = new CountingPool({ pglite })
    const other = vi.fn(async () => {})
    const busy = vi.fn(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    const engine = start({ busy: { run: busy }, other: { run: other } }, pool, 100)
    await engine.start()
    await engine.enqueue("other", [{ delaySeconds: 1, id: "later", payload: {} }])
    await engine.enqueue("busy", jobs(400))

    await vi.waitFor(() => expect(other).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(busy.mock.calls.length).toBeLessThan(400)
  })

  it("finds jobs on the poll when the LISTEN connection is lost", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const pool = new NoListenPool({ pglite })
    const gate = deferred()
    const busy = vi.fn(async () => { await gate.promise })
    const other = vi.fn(async () => {})
    const engine = start({ busy: { run: busy }, other: { run: other } }, pool, 100)
    await engine.start()
    await engine.enqueue("busy", jobs(2))
    await vi.waitFor(() => expect(busy).toHaveBeenCalledTimes(1), eventually)

    await engine.enqueue("other", jobs(1))

    await vi.waitFor(() => expect(other).toHaveBeenCalledTimes(1), eventually)
    gate.resolve()
  })
})
