import { describe, expect, it, vi } from "vitest"

import { createScheduleKVStorage } from "../src/runtime/kv-storage.ts"

import type { ScheduleKVStorage } from "../src/runtime/kv-storage.ts"
import type { ScheduleRunStore } from "../src/types.ts"

function sharedKV(atomic: boolean) {
  const data = new Map<string, unknown>()
  const tick = () => new Promise<void>(resolve => setTimeout(resolve, 5))
  const kv: ScheduleKVStorage = {
    async delete(key) { await tick(); data.delete(key) },
    async get<T>(key: string) { await tick(); return data.get(key) as T | undefined },
    async has(key) { await tick(); return data.has(key) },
    async keys(base) { await tick(); return [...data.keys()].filter(key => !base || key.startsWith(base)) },
    async set(key, value) { await tick(); data.set(key, value) },
    ...(atomic && { setIfAbsent: (key: string, value: unknown) => {
      if (data.has(key)) return false
      data.set(key, value)
      return true
    } }),
  }
  return kv
}

async function otherProcessStore(kvStore: ScheduleKVStorage): Promise<ScheduleRunStore> {
  vi.resetModules()
  const { createKVScheduleRunStore } = await import("../src/runtime/store.ts")
  return createKVScheduleRunStore({ kvStore })
}

describe("run creation across processes", () => {
  it("runs the handler once when two processes create the same run", { timeout: 30000 }, async () => {
    const { executeSchedule } = await import("../src/runtime/execute.ts")
    const kv = sharedKV(true)
    const stores = [await otherProcessStore(kv), await otherProcessStore(kv)]
    const run = vi.fn()
    const scheduledAt = new Date("2026-12-18T09:00:00.000Z")

    await Promise.all(stores.map(runStore => executeSchedule({
      definition: { cron: "0 9 * * *", run },
      runStore,
      scheduleId: "report",
      scheduledAt,
      source: "static",
      target: "report",
    })))

    expect(run).toHaveBeenCalledTimes(1)
  })

  it("keeps the previous checkpoint and allows a retry after a failed read or write", async () => {
    const kv = sharedKV(true)
    const runStore = await otherProcessStore(kv)
    const { executeSchedule } = await import("../src/runtime/execute.ts")
    const run = vi.fn()
    const execute = (scheduledAt: Date) => executeSchedule({
      definition: { cron: "0 9 * * *", run },
      runStore,
      scheduleId: "report",
      scheduledAt,
      source: "static",
      target: "report",
    })
    await execute(new Date("2026-12-18T09:00:00Z"))
    const next = new Date("2026-12-19T09:00:00Z")
    const get = kv.get
    kv.get = <T>(key: string) => {
      if (key.includes("run-attempt-index")) throw new Error("Cannot read attempts")
      return get<T>(key)
    }
    await expect(execute(next)).rejects.toThrow("Cannot read attempts")
    kv.get = get
    const checkpoint = (await kv.keys()).find(key => key.includes("newest-run"))!
    const previous = await kv.get(checkpoint)
    const set = kv.set
    kv.set = (key, value, options) => {
      if (key.includes("schedule-run-attempts")) throw new Error("Cannot write attempt")
      return set(key, value, options)
    }
    await expect(execute(next)).rejects.toThrow("Cannot write attempt")
    expect(await kv.get(checkpoint)).toEqual(previous)
    const snapshot = async () => Promise.all((await kv.keys()).sort().map(async key => [key, await kv.get(key)]))
    const before = await snapshot()
    kv.set = (key, value, options) => {
      if (key === checkpoint) throw new Error("Cannot publish checkpoint")
      return set(key, value, options)
    }
    await expect(execute(next)).rejects.toThrow("Cannot publish checkpoint")
    expect(await snapshot()).toEqual(before)
    kv.set = set
    await execute(next)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it("retires a run that finishes in another process during checkpoint publication", async () => {
    const kv = sharedKV(true)
    const first = await otherProcessStore(kv)
    const second = await otherProcessStore(kv)
    const now = new Date()
    const run = await first.createRun({
      attemptCount: 0, createdAt: now, id: "srun_static_first", scheduleId: "report",
      scheduledAt: now, status: "running", target: "report", updatedAt: now,
    })
    const set = kv.set
    kv.set = async (key, value, options) => {
      if (key.includes("newest-run")) {
        await first.updateRun(run.id, { status: "completed", completedAt: now, updatedAt: now })
      }
      await set(key, value, options)
    }
    await second.createRun({ ...run, id: "srun_static_second", scheduledAt: new Date(now.getTime() + 1000) })
    const key = (await kv.keys()).find(key => key.endsWith(run.id))!
    expect(await kv.get(key)).toMatchObject({ expiresAt: expect.any(Number), status: "completed" })
  })

  it("uses the atomic write of the storage that the KV package offers", async () => {
    const setIfAbsent = vi.fn(async () => [undefined, true] as const)
    const wrapped = createScheduleKVStorage({
      capabilities: { setIfAbsent: true },
      delete: vi.fn(),
      get: vi.fn(),
      has: vi.fn(),
      list: vi.fn(),
      set: vi.fn(),
      setIfAbsent,
    } as unknown as Parameters<typeof createScheduleKVStorage>[0])

    expect(await wrapped.setIfAbsent?.("a", 1, { ttl: 30 })).toBe(true)
    expect(setIfAbsent).toHaveBeenCalledWith("a", 1, { ttl: "30s" })
  })

  it("leaves setIfAbsent out when the driver cannot do it", () => {
    const wrapped = createScheduleKVStorage({ capabilities: { setIfAbsent: false }, setIfAbsent: vi.fn() } as unknown as Parameters<typeof createScheduleKVStorage>[0])
    expect(wrapped.setIfAbsent).toBeUndefined()
  })

  it("forwards setMany in consecutive TTL batches while preserving order", async () => {
    const setMany = vi.fn(async () => [undefined, undefined] as const)
    const wrapped = createScheduleKVStorage({
      delete: vi.fn(),
      get: vi.fn(),
      has: vi.fn(),
      list: vi.fn(),
      set: vi.fn(),
      setMany,
    } as unknown as Parameters<typeof createScheduleKVStorage>[0])

    await wrapped.setMany?.([])
    expect(setMany).not.toHaveBeenCalled()

    await wrapped.setMany?.([
      ["run:new", { id: "new" }],
      ["att:new", { id: "a1" }],
      ["att:old", { id: "a0" }, { ttl: 60 }],
      ["run:old", { id: "old" }, { ttl: 60 }],
      ["newest", { id: "new" }],
    ])

    expect(setMany.mock.calls).toEqual([
      [[{ key: "run:new", value: { id: "new" } }, { key: "att:new", value: { id: "a1" } }], undefined],
      [[{ key: "att:old", value: { id: "a0" } }, { key: "run:old", value: { id: "old" } }], { ttl: "60s" }],
      [[{ key: "newest", value: { id: "new" } }], undefined],
    ])
  })

  it("propagates setMany errors and omits setMany when unsupported", async () => {
    const error = new Error("batch write failed")
    const wrapped = createScheduleKVStorage({
      delete: vi.fn(),
      get: vi.fn(),
      has: vi.fn(),
      list: vi.fn(),
      set: vi.fn(),
      setMany: vi.fn(async () => [error, undefined] as const),
    } as unknown as Parameters<typeof createScheduleKVStorage>[0])
    await expect(wrapped.setMany?.([["a", 1]])).rejects.toBe(error)

    const withoutSetMany = createScheduleKVStorage({
      delete: vi.fn(),
      get: vi.fn(),
      has: vi.fn(),
      list: vi.fn(),
      set: vi.fn(),
    } as unknown as Parameters<typeof createScheduleKVStorage>[0])
    expect(withoutSetMany.setMany).toBeUndefined()
  })
})
