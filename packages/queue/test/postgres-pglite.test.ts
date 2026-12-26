import { PGlite } from "@electric-sql/pglite"
import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { createPostgresQueueEngine } from "../src/drivers/postgres.ts"
import { PGlitePool } from "./support/pglite-pool.ts"

import type { RunFailedEvent } from "@vite-hub/runtime/internal/run-failed"
import type { PostgresQueueEngine } from "../src/drivers/postgres.ts"
import type { QueueDefinition } from "../src/types.ts"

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
