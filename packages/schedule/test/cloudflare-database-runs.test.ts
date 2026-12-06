import { drizzle } from "drizzle-orm/d1"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createDatabaseScheduleStorage } from "../../database/src/runtime/schedule-storage.ts"
import { executeStaticSchedule } from "../src/runtime/execute.ts"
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
      cleanup: async () => ({ cron: "0 4 * * *", handler: async () => { calls++; return "done" } }),
    }

    await executeCloudflareStaticSchedules({ cron: "0 4 * * *", scheduledTime }, { registry, run: executeStaticSchedule })

    const runs = await getScheduleRunStore().listRuns()
    expect(calls).toBe(1)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ scheduleId: "cleanup", status: "succeeded", target: "cleanup" })
    expect(runs[0]!.scheduledAt.getTime()).toBe(scheduledTime)
  })

  it("keeps the run after the Worker restarts", async () => {
    const registry: ScheduleDefinitionRegistry = {
      cleanup: async () => ({ cron: "0 4 * * *", handler: async () => {} }),
    }
    await executeCloudflareStaticSchedules({ cron: "0 4 * * *", scheduledTime: scheduledTime + 86_400_000 }, { registry, run: executeStaticSchedule })

    resetScheduleRuntime()
    const restarted = createKVScheduleRunStore({ kvStore: storage })
    expect((await restarted.listRuns()).map(run => run.scheduleId)).toContain("cleanup")
  })

  it("records a failed run and still throws the failure", async () => {
    const registry: ScheduleDefinitionRegistry = {
      broken: async () => ({ cron: "0 5 * * *", handler: async () => { throw new Error("boom") } }),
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
      first: async () => ({ cron, handler }),
      second: async () => ({ cron, handler }),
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
    expect(queries).toBeLessThanOrEqual(42)
    for (const scheduleId of ["first", "second"]) {
      const runs = await restarted.listRuns({ scheduleId })
      expect(runs.map(run => run.status)).toEqual(["succeeded", "succeeded"])
      expect(await restarted.listAttempts(runs[0]!.id)).toMatchObject([{ status: "succeeded" }])
    }
  })
})
