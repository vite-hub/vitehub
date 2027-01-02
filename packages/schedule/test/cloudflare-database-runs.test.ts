import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/d1"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createDatabaseLeaseStore } from "../../database/src/runtime/leases.ts"
import { createDatabaseScheduleStorage } from "../../database/src/runtime/schedule-storage.ts"
import { createHostScheduleRunner, createScheduleRun, executeStaticSchedule, toRunId } from "../src/runtime/execute.ts"
import { createKVScheduleRunStore } from "../src/runtime/store.ts"
import { getScheduleRunStore, resetScheduleRuntime, setScheduleRunStore } from "../src/runtime/state.ts"
import { executeCloudflareStaticSchedules } from "../src/runtime/static.ts"

import type { ScheduleDefinitionRegistry } from "../src/types.ts"

let worker: Miniflare
let storage: ReturnType<typeof createDatabaseScheduleStorage>

beforeAll(async () => {
  worker = new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('schedule runs test') } }" })
  storage = createDatabaseScheduleStorage(drizzle(await worker.getD1Database("DB")))
})
afterAll(async () => { await worker?.dispose() })
beforeEach(() => {
  setScheduleRunStore(createKVScheduleRunStore({ kvStore: storage }))
})

const scheduledTime = Date.UTC(2026, 6, 1, 4, 0, 0)

describe("Cloudflare cron runs in a Default Database", () => {
  it("lists one run for one scheduled event", async () => {
    let calls = 0
    const registry: ScheduleDefinitionRegistry = {
      cleanup: async () => ({ cron: "0 4 * * *", run: async () => { calls++; return "done" } }),
    }

    await executeCloudflareStaticSchedules({ cron: "0 4 * * *", scheduledTime }, { registry, run: executeStaticSchedule })

    const runs = await getScheduleRunStore().listRuns()
    expect(calls).toBe(1)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ scheduleId: "cleanup", status: "completed", target: "cleanup" })
    expect(runs[0]!.scheduledAt.getTime()).toBe(scheduledTime)
  })

  it.each(["queued", "running"] as const)("recovers a %s run once on redelivery after its Worker stops", async (status) => {
    const name = `recover-${status}`
    const cron = "0 4 * * *"
    const scheduledAt = new Date(scheduledTime)
    const id = toRunId("static", name, scheduledAt)
    const db = drizzle(await worker.getD1Database("DB"))
    const leases = createDatabaseLeaseStore(db)
    const [, owner] = await leases.acquire(`vitehub:schedule/schedule/${id}`, { ttl: "1m" })
    expect(owner).toBeTruthy()
    await createScheduleRun({ scheduleId: name, scheduledAt, source: "static", target: name })
    if (status === "running") {
      await getScheduleRunStore().updateRun(id, { attemptCount: 1, startedAt: scheduledAt, status, updatedAt: scheduledAt })
    }
    let calls = 0
    const registry = { [name]: async () => ({ cron, run: () => { calls++ } }) }
    const deliver = () => executeCloudflareStaticSchedules({ cron, scheduledTime }, { registry, run: createHostScheduleRunner(createDatabaseLeaseStore(db)) })
    await deliver()
    expect(calls).toBe(0)
    await db.run(sql`UPDATE vitehub_leases SET expires_at = 0 WHERE id = ${owner!.id}`)
    setScheduleRunStore(createKVScheduleRunStore({ kvStore: storage }))
    await Promise.all([deliver(), deliver()])
    await deliver()
    expect(calls).toBe(1)
    expect(await getScheduleRunStore().getRun(id)).toMatchObject({ status: "completed", attemptCount: status === "queued" ? 1 : 2 })
  })

  it("keeps the run after the Worker restarts", async () => {
    const registry: ScheduleDefinitionRegistry = {
      cleanup: async () => ({ cron: "0 4 * * *", run: async () => {} }),
    }
    await executeCloudflareStaticSchedules({ cron: "0 4 * * *", scheduledTime: scheduledTime + 86_400_000 }, { registry, run: executeStaticSchedule })

    resetScheduleRuntime()
    const restarted = createKVScheduleRunStore({ kvStore: storage })
    expect((await restarted.listRuns()).map(run => run.scheduleId)).toContain("cleanup")
  })

  it("records a failed run and still throws the failure", async () => {
    const registry: ScheduleDefinitionRegistry = {
      broken: async () => ({ cron: "0 5 * * *", run: async () => { throw new Error("boom") } }),
    }

    await expect(executeCloudflareStaticSchedules({ cron: "0 5 * * *", scheduledTime }, { registry, run: executeStaticSchedule })).rejects.toThrow("boom")

    const runs = await createKVScheduleRunStore({ kvStore: storage }).listRuns({ scheduleId: "broken" })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ status: "failed" })
  })

  it("leaves D1 queries for handlers when two recurring schedules share a cold wake", async () => {
    const cron = "0 6 * * *"
    const scheduledTime = Date.UTC(2026, 6, 1, 6)
    const handler = async () => "done"
    const registry: ScheduleDefinitionRegistry = {
      first: async () => ({ cron, run: handler }),
      second: async () => ({ cron, run: handler }),
    }
    const options = { registry, run: executeStaticSchedule }
    await executeCloudflareStaticSchedules({ cron, scheduledTime }, options)

    let queries = 0
    const db = drizzle(await worker.getD1Database("DB"))
    resetScheduleRuntime()
    const coldStorage = createDatabaseScheduleStorage({ all: async statement => { queries++; return await db.all(statement) } })
    const restarted = createKVScheduleRunStore({ kvStore: coldStorage })
    setScheduleRunStore(restarted)
    await executeCloudflareStaticSchedules({ cron, scheduledTime: scheduledTime + 86_400_000 }, options)

    expect(queries).toBeGreaterThan(0)
    expect(queries).toBeLessThanOrEqual(16)
    for (const scheduleId of ["first", "second"]) {
      const runs = await restarted.listRuns({ scheduleId })
      expect(runs.map(run => run.status)).toEqual(["completed", "completed"])
      expect(await restarted.listAttempts(runs[0]!.id)).toMatchObject([{ status: "completed" }])
    }
  })

  it("records a steady-state recurring run and retires the previous run in at most 6 D1 queries", async () => {
    const cron = "*/5 * * * *"
    const baseTime = Date.UTC(2026, 6, 2, 0, 0, 0)
    const registry: ScheduleDefinitionRegistry = {
      poll: async () => ({ cron, run: async () => "ok" }),
    }
    const db = drizzle(await worker.getD1Database("DB"))
    let queries = 0
    const countedStorage = createDatabaseScheduleStorage({ all: async statement => { queries++; return await db.all(statement) } })
    const store = createKVScheduleRunStore({ kvStore: countedStorage })
    setScheduleRunStore(store)

    await executeCloudflareStaticSchedules({ cron, scheduledTime: baseTime }, { registry, run: executeStaticSchedule })
    queries = 0
    await executeCloudflareStaticSchedules({ cron, scheduledTime: baseTime + 5 * 60_000 }, { registry, run: executeStaticSchedule })

    expect(queries).toBeLessThanOrEqual(6)
    const runs = await store.listRuns({ scheduleId: "poll" })
    expect(runs).toHaveLength(2)
    expect(runs.every(run => run.status === "completed")).toBe(true)
  })

  it("records failed and recovered attempts when a handler succeeds on retry", async () => {
    const cron = "*/5 * * * *"
    let attempts = 0
    const registry: ScheduleDefinitionRegistry = {
      flaky: async () => ({
        cron,
        retries: { delay: "0s", limit: 1 },
        run: async () => {
          attempts++
          if (attempts === 1) throw new Error("transient")
          return "recovered"
        },
      }),
    }

    await executeCloudflareStaticSchedules({ cron, scheduledTime: Date.UTC(2026, 6, 3, 0, 0, 0) }, { registry, run: executeStaticSchedule })

    const [run] = await getScheduleRunStore().listRuns({ scheduleId: "flaky" })
    expect(run).toMatchObject({ attemptCount: 2, status: "completed" })
    const recorded = await getScheduleRunStore().listAttempts(run!.id)
    expect(recorded.map(entry => entry.status).sort()).toEqual(["completed", "failed"])
  })
})
