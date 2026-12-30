import { describe, expect, it } from "vitest"

import { createScheduleRun, executeSchedule } from "../src/runtime/execute.ts"
import { createScheduleKVStorage } from "../src/runtime/kv-storage.ts"
import { createKVScheduleRunStore } from "../src/runtime/store.ts"

import type { Duration } from "@vite-hub/runtime"
import type { ScheduleKVStorage } from "../src/runtime/kv-storage.ts"

function createCountedViteHubKV() {
  const data = new Map<string, { ttl?: string, value: unknown }>()
  const counts = { delete: 0, get: 0, getMany: 0, has: 0, list: 0, set: 0, setIfAbsent: 0, setMany: 0 }
  const kv = {
    capabilities: { setIfAbsent: true },
    async delete(key: string): Promise<readonly [unknown, unknown]> {
      counts.delete++
      data.delete(key)
      return [undefined, undefined]
    },
    async get<T = unknown>(key: string): Promise<readonly [unknown, T | null | undefined]> {
      counts.get++
      return [undefined, (data.get(key)?.value ?? null) as T | null]
    },
    async getMany(keys: readonly string[]): Promise<readonly [unknown, readonly unknown[] | undefined]> {
      counts.getMany++
      return [undefined, keys.map(key => data.get(key)?.value ?? null)]
    },
    async has(key: string): Promise<readonly [unknown, boolean | undefined]> {
      counts.has++
      return [undefined, data.has(key)]
    },
    async list(options: { prefix?: string }): Promise<readonly [unknown, { items: Array<{ key: string }> } | undefined]> {
      counts.list++
      const prefix = options.prefix ?? ""
      const items = [...data.keys()].filter(key => key.startsWith(prefix)).sort().map(key => ({ key }))
      return [undefined, { items }]
    },
    async set(key: string, value: unknown, options?: { ttl?: Duration }): Promise<readonly [unknown, unknown]> {
      counts.set++
      data.set(key, { ttl: options?.ttl, value })
      return [undefined, undefined]
    },
    async setIfAbsent(key: string, value: unknown, options?: { ttl?: Duration }): Promise<readonly [unknown, boolean | undefined]> {
      counts.setIfAbsent++
      if (data.has(key)) return [undefined, false]
      data.set(key, { ttl: options?.ttl, value })
      return [undefined, true]
    },
    async setMany(entries: readonly { key: string, value: unknown }[], options?: { ttl?: Duration }): Promise<readonly [unknown, unknown]> {
      counts.setMany++
      for (const { key, value } of entries) data.set(key, { ttl: options?.ttl, value })
      return [undefined, undefined]
    },
  }
  const resetCounts = () => {
    for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] = 0
  }
  return { counts, data, kv, resetCounts }
}

describe("KV Schedule Run Store batching", () => {
  it("batches steady-state tick writes and multi-attempt retirement via kv.setMany", async () => {
    const { counts, data, kv, resetCounts } = createCountedViteHubKV()
    const store = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const prevAt = new Date("2026-06-01T00:00:00.000Z")
    const prevRun = await store.createRun({
      attemptCount: 15,
      createdAt: prevAt,
      id: "srun_static_flaky_prev",
      scheduleId: "flaky",
      scheduledAt: prevAt,
      status: "completed",
      target: "flaky",
      updatedAt: prevAt,
    })
    for (let index = 0; index < 15; index++) {
      await store.createAttempt({
        createdAt: prevAt,
        id: `satt_prev_${index}`,
        runId: prevRun.id,
        startedAt: prevAt,
        status: index < 14 ? "failed" : "completed",
        updatedAt: prevAt,
      })
    }

    resetCounts()
    const nextRun = await executeSchedule({
      definition: { cron: "*/5 * * * *", run: async () => "ok" },
      runStore: store,
      scheduleId: "flaky",
      scheduledAt: new Date("2026-06-01T00:05:00.000Z"),
      source: "static",
      target: "flaky",
    })

    expect(nextRun.status).toBe("completed")
    expect(counts.set).toBe(2)
    expect(counts.setMany).toBe(3)

    for (let index = 0; index < 15; index++) {
      const entry = [...data.entries()].find(([key]) => key.endsWith(`/satt_prev_${index}`))?.[1]
      expect(entry?.ttl).toMatch(/^\d+s$/)
    }
    const newestEntry = [...data.entries()].find(([key]) => key.includes("/newest-run/"))?.[1]
    expect(newestEntry?.ttl).toBeUndefined()
    expect(newestEntry?.value).toMatchObject({ id: nextRun.id })
  })

  it.each(["create", "execute"])("indexes the run when KV loses the reply to %s", async (action) => {
    const { kv } = createCountedViteHubKV()
    const setIfAbsent = kv.setIfAbsent
    kv.setIfAbsent = async (...args) => {
      await setIfAbsent(...args)
      return [new Error("Connection closed"), undefined]
    }
    const runStore = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const options = { runStore, scheduleId: "job", source: "static" as const, target: "job" }
    const run = action === "create"
      ? await createScheduleRun(options)
      : await executeSchedule({ ...options, definition: { cron: "*/5 * * * *", run: async () => "ok" } })

    expect(await runStore.listRuns({ scheduleId: "job" })).toEqual([run])
    expect(await runStore.listRuns({ idPrefix: "srun_static_", limit: 1, scheduleId: "job" })).toEqual([run])
  })

  it("does not claim another worker's run after a lost reply", async () => {
    const { kv } = createCountedViteHubKV()
    kv.setIfAbsent = async (key, value) => {
      if (value && typeof value === "object") await kv.set(key, { ...value, creationId: "other" })
      return [new Error("Connection closed"), undefined]
    }
    const runStore = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    await expect(executeSchedule({
      definition: { cron: "*/5 * * * *", run: async () => "ok" },
      runStore,
      scheduleId: "job",
      source: "static",
      target: "job",
    })).rejects.toThrow("Connection closed")
    expect(await runStore.listRuns({ scheduleId: "job" })).toEqual([])
  })

  it("keeps the running run as newest when a batch writes everything except the attempt", async () => {
    const { kv } = createCountedViteHubKV()
    const store = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const at = new Date("2026-06-01T00:00:00.000Z")
    const previous = await store.createRun({
      attemptCount: 1,
      createdAt: at,
      id: "srun_static_previous",
      scheduleId: "job",
      scheduledAt: at,
      status: "running",
      target: "job",
      updatedAt: at,
    })
    const setMany = kv.setMany.bind(kv)
    kv.setMany = async (entries, options) => {
      const completed = entries.filter(entry => !entry.key.includes("/schedule-run-attempts/"))
      await setMany(completed, options)
      return [completed.length === entries.length ? undefined : new Error("attempt failed"), undefined]
    }

    await expect(executeSchedule({
      definition: { cron: "*/5 * * * *", run: async () => "ok" },
      runStore: store,
      scheduleId: "job",
      scheduledAt: new Date("2026-06-01T00:05:00.000Z"),
      source: "static",
      target: "job",
    })).rejects.toThrow("attempt failed")

    expect(await store.listRuns({ idPrefix: "srun_static_", limit: 1, scheduleId: "job" })).toEqual([previous])
  })

  it("keeps the run non-terminal when finishRun fails to persist the attempt", async () => {
    const { kv } = createCountedViteHubKV()
    const store = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const at = new Date("2026-06-01T00:00:00.000Z")
    const originalSetMany = kv.setMany.bind(kv)
    let finishing = false
    kv.setMany = async (entries, options) => {
      if (finishing && entries.some(entry => entry.key.includes("/schedule-run-attempts/"))) {
        return [new Error("attempt finish failed"), undefined]
      }
      return await originalSetMany(entries, options)
    }

    await expect(executeSchedule({
      definition: { cron: "*/5 * * * *", run: async () => { finishing = true; return "ok" } },
      runStore: store,
      scheduleId: "finish-guard",
      scheduledAt: at,
      source: "static",
      target: "finish-guard",
    })).rejects.toThrow("attempt finish failed")

    const [run] = await store.listRuns({ scheduleId: "finish-guard" })
    expect(run?.status).toBe("running")
    expect((await store.listAttempts(run!.id))[0]?.status).toBe("running")
  })

  it("preserves checkpoint and previous run state when setMany fails during retirement", async () => {
    const { data, kv } = createCountedViteHubKV()
    const store = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const def = { cron: "*/5 * * * *", run: async () => "ok" }
    await executeSchedule({
      definition: def,
      runStore: store,
      scheduleId: "guarded",
      scheduledAt: new Date("2026-06-01T00:00:00.000Z"),
      source: "static",
      target: "guarded",
    })
    const snapshotBefore = new Map([...data.entries()].map(([key, value]) => [key, structuredClone(value)]))
    const originalSetMany = kv.setMany.bind(kv)
    kv.setMany = async (entries, options) => {
      if (options?.ttl !== undefined) return [new Error("retirement failed"), undefined] as const
      return await originalSetMany(entries, options)
    }

    await expect(executeSchedule({
      definition: def,
      runStore: store,
      scheduleId: "guarded",
      scheduledAt: new Date("2026-06-01T00:05:00.000Z"),
      source: "static",
      target: "guarded",
    })).rejects.toThrow("retirement failed")

    expect(data).toEqual(snapshotBefore)
  })

  it("expires a superseded run with 15 attempts in one setMany call", async () => {
    const { counts, kv, resetCounts } = createCountedViteHubKV()
    const store = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const t1 = new Date("2026-06-01T00:00:00.000Z")
    const t2 = new Date("2026-06-01T00:05:00.000Z")
    const older = await store.createRun({
      attemptCount: 15,
      createdAt: t1,
      id: "srun_static_old",
      scheduleId: "job",
      scheduledAt: t1,
      status: "running",
      target: "job",
      updatedAt: t1,
    })
    for (let index = 0; index < 15; index++) {
      await store.createAttempt({
        createdAt: t1,
        id: `satt_old_${index}`,
        runId: older.id,
        startedAt: t1,
        status: "failed",
        updatedAt: t1,
      })
    }
    await store.createRun({
      attemptCount: 1,
      createdAt: t2,
      id: "srun_static_new",
      scheduleId: "job",
      scheduledAt: t2,
      status: "completed",
      target: "job",
      updatedAt: t2,
    })

    resetCounts()
    const updated = await store.updateRun(older.id, { completedAt: t2, status: "completed", updatedAt: t2 })
    expect(updated?.status).toBe("completed")
    expect(counts.set).toBe(0)
    expect(counts.setMany).toBe(1)
    expect(counts.get).toBe(1)
    expect(counts.getMany).toBe(2)
  })

  it("parallelizes fallback writes when kvStore lacks setMany while preserving checkpoint order", async () => {
    const data = new Map<string, unknown>()
    let activeWrites = 0
    let maxConcurrentWrites = 0
    const writeOrder: string[] = []
    const kvStore: ScheduleKVStorage = {
      async delete(key) { data.delete(key) },
      async get(key) { return (data.get(key) ?? null) as never },
      async has(key) { return data.has(key) },
      async keys(base = "") { return [...data.keys()].filter(key => key.startsWith(base)).sort() },
      async set(key, value) {
        activeWrites++
        maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites)
        await new Promise(resolve => setTimeout(resolve, 2))
        data.set(key, value)
        writeOrder.push(key)
        activeWrites--
      },
    }
    const store = createKVScheduleRunStore({ kvStore })
    const t1 = new Date("2026-06-01T00:00:00.000Z")
    const prev = await store.createRun({
      attemptCount: 10,
      createdAt: t1,
      id: "srun_static_plain_prev",
      scheduleId: "plain",
      scheduledAt: t1,
      status: "completed",
      target: "plain",
      updatedAt: t1,
    })
    for (let index = 0; index < 10; index++) {
      await store.createAttempt({
        createdAt: t1,
        id: `satt_plain_${index}`,
        runId: prev.id,
        startedAt: t1,
        status: "failed",
        updatedAt: t1,
      })
    }

    maxConcurrentWrites = 0
    writeOrder.length = 0
    await store.createRun({
      attemptCount: 1,
      createdAt: new Date("2026-06-01T00:05:00.000Z"),
      id: "srun_static_plain_next",
      scheduleId: "plain",
      scheduledAt: new Date("2026-06-01T00:05:00.000Z"),
      status: "completed",
      target: "plain",
      updatedAt: new Date("2026-06-01T00:05:00.000Z"),
    })

    expect(maxConcurrentWrites).toBeGreaterThan(1)
    expect(maxConcurrentWrites).toBeLessThanOrEqual(16)
    expect(writeOrder.at(-1)).toContain("/newest-run/")
  })

  it("batches stale running attempt recovery into one getMany and one setMany", async () => {
    const { counts, kv, resetCounts } = createCountedViteHubKV()
    const store = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const at = new Date("2026-06-01T00:00:00.000Z")
    const runId = `srun_static_stale_${at.toISOString()}`
    await store.createRun({
      attemptCount: 15,
      createdAt: at,
      id: runId,
      scheduleId: "stale",
      scheduledAt: at,
      status: "running",
      target: "stale",
      updatedAt: at,
    })
    for (let index = 0; index < 15; index++) {
      await store.createAttempt({
        createdAt: at,
        id: `satt_stale_${index}`,
        runId,
        startedAt: at,
        status: "running",
        updatedAt: at,
      })
    }

    resetCounts()
    const run = await executeSchedule({
      claimed: true,
      definition: { cron: "*/5 * * * *", run: async () => "recovered" },
      runStore: store,
      scheduleId: "stale",
      scheduledAt: at,
      source: "static",
      target: "stale",
    })

    expect(run).toMatchObject({ attemptCount: 16, status: "completed" })
    expect(counts.set).toBe(2)
    expect(counts.setMany).toBe(3)
    const attempts = await store.listAttempts(runId)
    expect(attempts).toHaveLength(16)
    expect(attempts.filter(attempt => attempt.status === "failed")).toHaveLength(15)
    expect(attempts.filter(attempt => attempt.status === "completed")).toHaveLength(1)
  })

  it("batches listRuns({ limit: 100 }) and listRunsBatch across 20 schedules in 2 getMany calls", async () => {
    const { counts, kv, resetCounts } = createCountedViteHubKV()
    const store = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const base = Date.UTC(2026, 5, 1)
    for (let index = 0; index < 100; index++) {
      const scheduledAt = new Date(base + index * 60_000)
      const scheduleId = `sched_${index % 20}`
      await store.createRun({
        attemptCount: 1,
        createdAt: scheduledAt,
        id: `srun_static_${scheduleId}_${index}`,
        scheduleId,
        scheduledAt,
        status: "completed",
        target: scheduleId,
        updatedAt: scheduledAt,
      })
    }

    resetCounts()
    const listed = await store.listRuns({ limit: 100 })
    expect(listed).toHaveLength(100)
    expect(listed[0]!.scheduledAt.getTime()).toBe(base + 99 * 60_000)
    expect(counts.list).toBe(1)
    expect(counts.getMany).toBe(2)

    resetCounts()
    const queries = [
      ...Array.from({ length: 20 }, (_, index) => ({ limit: 1, scheduleId: `sched_${index}` })),
      { idPrefix: "absent_", limit: 1, scheduleId: "sched_0" },
      { limit: 0, scheduleId: "sched_1" },
    ]
    const batches = await store.listRunsBatch!(queries)
    expect(batches.slice(0, 20).every(runs => runs.length === 1)).toBe(true)
    expect(batches[20]).toEqual([])
    expect(batches[21]).toEqual([])
    expect(counts.list).toBe(1)
    expect(counts.getMany).toBeLessThanOrEqual(6)
    expect(counts.get).toBe(0)
  })

  it("fast-paths static newest queries in listRunsBatch without listing history keys", async () => {
    const { counts, kv, resetCounts } = createCountedViteHubKV()
    const store = createKVScheduleRunStore({ kvStore: createScheduleKVStorage(kv) })
    const base = Date.UTC(2026, 5, 1)
    for (let index = 0; index < 20; index++) {
      const scheduleId = `sched_${index}`
      for (let step = 0; step < 3; step++) {
        const scheduledAt = new Date(base + (index * 10 + step) * 60_000)
        await store.createRun({
          attemptCount: 1,
          createdAt: scheduledAt,
          id: `srun_static_${scheduleId}_${step}`,
          scheduleId,
          scheduledAt,
          status: "completed",
          target: scheduleId,
          updatedAt: scheduledAt,
        })
      }
    }

    resetCounts()
    const staticQueries = [
      ...Array.from({ length: 20 }, (_, index) => ({ idPrefix: "srun_static_", limit: 1, scheduleId: `sched_${index}` })),
      { idPrefix: "srun_static_", limit: 1, scheduleId: "sched_0" },
      { idPrefix: "srun_static_", limit: 1, scheduleId: "missing" },
      { idPrefix: "srun_static_", limit: 1, scheduleId: "sched_0", since: new Date(base + 100 * 60_000) },
    ]
    const results = await store.listRunsBatch!(staticQueries)
    expect(counts.list).toBe(0)
    expect(counts.get).toBe(0)
    expect(counts.getMany).toBe(2)
    expect(results.slice(0, 20).map(runs => runs[0]?.id)).toEqual(
      Array.from({ length: 20 }, (_, index) => `srun_static_sched_${index}_2`),
    )
    expect(results[20]?.[0]?.id).toBe("srun_static_sched_0_2")
    expect(results[21]).toEqual([])
    expect(results[22]).toEqual([])
  })
})
