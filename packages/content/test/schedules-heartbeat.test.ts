import { afterEach, describe, expect, it, vi } from "vitest"

import { contentScheduleCancelled, contentScheduleClaimLeaseMs, createContentSchedules } from "../src/schedules.ts"

import type { ContentSchedulesHost } from "../src/schedules.ts"

afterEach(() => {
  vi.useRealTimers()
})

const flush = async () => {
  for (let index = 0; index < 500; index++) await Promise.resolve()
}

function memoryHistory(hold: (message: string) => Promise<void>, beforeCommit: (message: string) => Promise<void> = async () => {}) {
  const files = new Map<string, string>()
  let head = 1
  const history = {
    async head() {
      return head ? { id: String(head) } : null
    },
    async commit(input: { ifHead: string | null, changes: { put: Record<string, { content: string }>, delete: string[] }, message: string }) {
      await beforeCommit(input.message)
      if ((input.ifHead ?? null) !== (head ? String(head) : null)) throw Object.assign(new Error("conflict"), { code: "WORKSPACE_CONFLICT", name: "ViteHubError" })
      for (const [path, file] of Object.entries(input.changes.put)) files.set(path, file.content)
      for (const path of input.changes.delete) files.delete(path)
      head++
      await hold(input.message)
      return { id: String(head) }
    },
  }
  const open = async () => {
    const snapshot = new Map(files)
    return { files: new Map([...snapshot.keys()].map(path => [path, "digest"])), read: async (path: string) => snapshot.get(path)! }
  }
  return { files, history, open }
}

describe("schedule claim heartbeat", () => {
  it("removes a published schedule when a heartbeat commit lands before its answer", async () => {
    vi.useFakeTimers()
    let releaseHeartbeat: () => void = () => {}
    const heartbeatAnswer = new Promise<void>(resolve => (releaseHeartbeat = resolve))
    let releasePublish: () => void = () => {}
    const publishGate = new Promise<void>(resolve => (releasePublish = resolve))
    const memory = memoryHistory(message => message.startsWith("Renew") ? heartbeatAnswer : Promise.resolve())
    const host = {
      history: async () => memory.history,
      open: memory.open,
      metadata: (_metadata: unknown, content: string) => content,
      publish: async (_schedule: unknown, beforeCommit: () => Promise<boolean>) => {
        await publishGate
        if (!await beforeCommit()) throw contentScheduleCancelled()
        return { revision: { id: "r1" }, documents: [] }
      },
    } as unknown as ContentSchedulesHost
    const at = new Date(Date.now() - 1000).toISOString()
    memory.files.set("s1", JSON.stringify({ id: "s1", at, createdAt: at, expect: [{ collection: "posts", id: "a", digest: "d" }] }))
    const schedules = createContentSchedules(host)

    const run = schedules.publishDue()
    await flush()
    await vi.advanceTimersByTimeAsync(contentScheduleClaimLeaseMs / 3)
    await flush()
    releasePublish()
    await flush()
    releaseHeartbeat()
    const result = await run

    expect(result.published.map(entry => entry.schedule)).toEqual(["s1"])
    expect([...memory.files.keys()]).toEqual([])
  })

  it("keeps the newest renewal when an older heartbeat retries after a conflict", async () => {
    vi.useFakeTimers()
    let releaseFirst: () => void = () => {}
    const firstRenewal = new Promise<void>(resolve => (releaseFirst = resolve))
    let releasePublish: () => void = () => {}
    const publishGate = new Promise<void>(resolve => (releasePublish = resolve))
    let renewals = 0
    const memory = memoryHistory(async () => {}, async (message) => {
      if (message.startsWith("Renew") && ++renewals === 1) await firstRenewal
    })
    const host = {
      history: async () => memory.history,
      open: memory.open,
      metadata: (_metadata: unknown, content: string) => content,
      publish: async () => {
        await publishGate
        return { revision: { id: "r1" }, documents: [] }
      },
    } as unknown as ContentSchedulesHost
    const at = new Date(Date.now() - 1000).toISOString()
    memory.files.set("s1", JSON.stringify({ id: "s1", at, createdAt: at, expect: [{ collection: "posts", id: "a", digest: "d" }] }))
    const schedules = createContentSchedules(host)

    const run = schedules.publishDue()
    await flush()
    await vi.advanceTimersByTimeAsync(contentScheduleClaimLeaseMs / 3)
    await flush()
    await vi.advanceTimersByTimeAsync(contentScheduleClaimLeaseMs / 3)
    await flush()
    const newest = memory.files.get("s1")
    expect(newest).toContain(`"running": "${Date.now()}:`)
    releaseFirst()
    await flush()
    expect(memory.files.get("s1")).toBe(newest)

    vi.setSystemTime(Date.now() + contentScheduleClaimLeaseMs * 2)
    await expect(schedules.unschedule("s1")).rejects.toThrow("is currently publishing")
    releasePublish()
    expect((await run).published.map(entry => entry.schedule)).toEqual(["s1"])
  })
})
