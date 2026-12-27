import { afterEach, describe, expect, it, vi } from "vitest"

import type { AtomicAgentStateQueueAdapter } from "../src/internal/state-queue.ts"
import { isDurableAgentState } from "../src/internal/state-lock.ts"
import { createCloudflareAgentState } from "../src/state/providers/cloudflare.ts"
import { createFakeCloudflareStateNamespace } from "./support/cloudflare-state-namespace.ts"

import type { QueueEntry } from "chat"

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    protected ctx: unknown

    constructor(ctx: unknown) {
      this.ctx = ctx
    }
  },
}))

interface FakeSqlCursor {
  one(): Record<string, unknown>
  toArray(): Array<Record<string, unknown>>
}

interface FakeListRow {
  expires_at: number | null
  id: number
  key: string
  value: string
}

interface FakeQueueRow {
  expires_at: number
  id: number
  thread_id: string
  value: string
}

function sqlCursor(rows: Array<Record<string, unknown>> = []): FakeSqlCursor {
  return {
    one: () => rows[0] || {},
    toArray: () => rows,
  }
}

function queueEntry(text: string): QueueEntry {
  return {
    enqueuedAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    message: {
      author: { fullName: "User", isBot: false, isMe: false, userId: "u", userName: "user" },
      formatted: { children: [], type: "root" },
      id: text,
      raw: {},
      text,
      threadId: "thread",
    } as never,
  }
}

function createFakeDurableObjectState() {
  const lists: FakeListRow[] = []
  const queues: FakeQueueRow[] = []
  let nextId = 0
  const sql = {
    exec(query: string, ...bindings: unknown[]): FakeSqlCursor {
      const normalized = query.replace(/\s+/g, " ").trim()
      if (normalized.startsWith("CREATE ") || normalized.startsWith("CREATE INDEX ")) return sqlCursor()
      if (normalized.startsWith("INSERT INTO _schema_version")) return sqlCursor()
      if (normalized.startsWith("SELECT COALESCE(MAX(version)")) return sqlCursor([{ version: 2 }])
      if (normalized.startsWith("INSERT INTO lists")) {
        const [key, value, expiresAt] = bindings
        lists.push({ expires_at: expiresAt as number | null, id: ++nextId, key: String(key), value: String(value) })
        return sqlCursor()
      }
      if (normalized.startsWith("DELETE FROM lists WHERE key = ? AND (SELECT expires_at FROM lists WHERE key = ? ORDER BY id DESC LIMIT 1) <= ?")) {
        const [key, , now] = bindings
        const matching = lists.filter(row => row.key === key).sort((a, b) => b.id - a.id)
        const newestExpiry = matching[0]?.expires_at
        if (typeof newestExpiry === "number" && newestExpiry <= Number(now)) {
          for (let index = lists.length - 1; index >= 0; index--) {
            if (lists[index]!.key === key) lists.splice(index, 1)
          }
        }
        return sqlCursor()
      }
      if (normalized.startsWith("DELETE FROM lists WHERE key = ? AND id < ( SELECT id FROM lists WHERE key = ? ORDER BY id DESC LIMIT 1 OFFSET ? )")) {
        const [key, , offset] = bindings
        const matching = lists.filter(row => row.key === key).sort((a, b) => b.id - a.id)
        const cutoff = matching[Number(offset)]?.id
        if (cutoff !== undefined) {
          for (let index = lists.length - 1; index >= 0; index--) {
            if (lists[index]!.key === key && lists[index]!.id < cutoff) lists.splice(index, 1)
          }
        }
        return sqlCursor()
      }
      if (normalized.startsWith("SELECT value FROM lists WHERE key = ? ORDER BY id ASC")) {
        const [key] = bindings
        return sqlCursor(
          lists
            .filter((row) => row.key === key)
            .sort((a, b) => a.id - b.id)
            .map((row) => ({ value: row.value })),
        )
      }
      if (normalized.startsWith("SELECT MIN(expires_at) as next_expiry")) {
        const now = Number(bindings[0] || Date.now())
        const next =
          lists
            .map((row) => row.expires_at)
            .filter((expiresAt): expiresAt is number => typeof expiresAt === "number" && expiresAt > now)
            .sort((a, b) => a - b)[0] ?? null
        return sqlCursor([{ next_expiry: next }])
      }
      if (normalized.startsWith("DELETE FROM queue WHERE thread_id = ? AND expires_at <= ?")) {
        const [threadId, now] = bindings
        for (let index = queues.length - 1; index >= 0; index--) {
          if (queues[index]!.thread_id === threadId && queues[index]!.expires_at <= Number(now)) queues.splice(index, 1)
        }
        return sqlCursor()
      }
      if (normalized.startsWith("SELECT value FROM queue WHERE thread_id = ? ORDER BY id ASC")) {
        const [threadId] = bindings
        const matches = queues.filter((row) => row.thread_id === threadId).sort((a, b) => a.id - b.id)
        const selected = normalized.endsWith("LIMIT 1") ? matches.slice(0, 1) : matches
        return sqlCursor(selected.map((row) => ({ value: row.value })))
      }
      if (normalized.startsWith("SELECT id, value FROM queue WHERE thread_id = ? ORDER BY id ASC LIMIT 1")) {
        const [threadId] = bindings
        return sqlCursor(
          queues
            .filter((row) => row.thread_id === threadId)
            .sort((a, b) => a.id - b.id)
            .slice(0, 1)
            .map((row) => ({ ...row })),
        )
      }
      if (normalized.startsWith("DELETE FROM queue WHERE thread_id = ? AND id NOT IN")) {
        const [threadId, , maxLength] = bindings
        const keepIds = new Set(
          queues
            .filter((row) => row.thread_id === threadId)
            .sort((a, b) => b.id - a.id)
            .slice(0, Number(maxLength))
            .map((row) => row.id),
        )
        for (let index = queues.length - 1; index >= 0; index--) {
          if (queues[index]!.thread_id === threadId && !keepIds.has(queues[index]!.id)) queues.splice(index, 1)
        }
        return sqlCursor()
      }
      if (normalized.startsWith("DELETE FROM queue WHERE thread_id = ?")) {
        const [threadId] = bindings
        for (let index = queues.length - 1; index >= 0; index--) {
          if (queues[index]!.thread_id === threadId) queues.splice(index, 1)
        }
        return sqlCursor()
      }
      if (normalized.startsWith("DELETE FROM queue WHERE id = ?")) {
        const [id] = bindings
        const index = queues.findIndex((row) => row.id === id)
        if (index >= 0) queues.splice(index, 1)
        return sqlCursor()
      }
      if (normalized.startsWith("SELECT COUNT(*) as cnt FROM queue WHERE thread_id = ?")) {
        const [threadId, now] = bindings
        return sqlCursor([{
          cnt: queues.filter((row) => row.thread_id === threadId && row.expires_at > Number(now)).length,
        }])
      }
      if (normalized.startsWith("INSERT INTO queue")) {
        const [threadId, value, , expiresAt] = bindings
        queues.push({ expires_at: Number(expiresAt), id: ++nextId, thread_id: String(threadId), value: String(value) })
        return sqlCursor()
      }
      throw new Error(`Unhandled fake SQL query: ${normalized}`)
    },
  }
  const storage = {
    setAlarm: vi.fn(async () => {}),
    sql,
    transactionSync<T>(callback: () => T): T {
      return callback()
    },
  }
  return {
    ctx: {
      blockConcurrencyWhile(callback: () => Promise<void>) {
        void callback()
      },
      storage,
    },
    lists,
  }
}

describe("Cloudflare Agent State Provider", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("adapts a Durable Object namespace to Chat SDK state", async () => {
    const state = createCloudflareAgentState({ namespace: createFakeCloudflareStateNamespace() })
    expect(isDurableAgentState(state)).toBe(true)
    await state.connect()

    expect(await state.setIfNotExists("seen", { id: 1 })).toBe(true)
    expect(await state.setIfNotExists("seen", { id: 2 })).toBe(false)
    await expect(state.get("seen")).resolves.toEqual({ id: 1 })

    await state.appendToList("history", "one")
    await state.appendToList("history", "two", { maxLength: 1 })
    await expect(state.getList("history")).resolves.toEqual(["two"])
    await state.delete("history")
    await expect(state.getList("history")).resolves.toEqual([])

    const entry: QueueEntry = {
      enqueuedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      message: {
        author: { fullName: "User", isBot: false, isMe: false, userId: "u", userName: "user" },
        formatted: { children: [], type: "root" },
        id: "m",
        raw: {},
        text: "hello",
        threadId: "thread",
      } as never,
    }
    await expect(state.enqueue("thread", entry, 10)).resolves.toBe(1)
    await expect(state.dequeue("thread")).resolves.toEqual(entry)

    const original = { ...entry, message: { ...entry.message, text: "original" } } as QueueEntry
    const tail = { ...entry, message: { ...entry.message, text: "tail" } } as QueueEntry
    const restored = { ...entry, message: { ...entry.message, text: "restored" } } as QueueEntry
    await state.enqueue("thread", original, 10)
    await state.enqueue("thread", tail, 10)
    const atomicQueue = state as AtomicAgentStateQueueAdapter
    await expect(atomicQueue.queuePeek("thread")).resolves.toEqual(original)
    await expect(atomicQueue.queueReplaceHead("thread", original, [restored], 10)).resolves.toBe(true)
    await expect(state.dequeue("thread")).resolves.toEqual(restored)
    await expect(state.dequeue("thread")).resolves.toEqual(tail)

    const lock = await state.acquireLock("thread", 30_000)
    expect(lock).toMatchObject({ threadId: "thread" })
    await expect(state.acquireLock("thread", 30_000)).resolves.toBeNull()
    await state.releaseLock(lock!)
    await expect(state.acquireLock("thread", 30_000)).resolves.toMatchObject({ threadId: "thread" })
  })

  it("requires connect before using the state adapter", async () => {
    const state = createCloudflareAgentState({ namespace: createFakeCloudflareStateNamespace() })
    await expect(state.get("seen")).rejects.toThrow("not connected")
  })

  it("clears list expiry when appending without ttlMs", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-05-31T10:00:00.000Z"))
    const { ViteHubAgentStateDO } = await import("../src/cloudflare/state.ts")
    const { ctx } = createFakeDurableObjectState()
    const state = new ViteHubAgentStateDO(ctx as never, {})

    state.listAppend("history", "one", undefined, 100)
    vi.setSystemTime(new Date("2026-05-31T10:00:00.050Z"))
    state.listAppend("history", "two")
    vi.setSystemTime(new Date("2026-05-31T10:00:00.200Z"))

    expect(state.listGet("history")).toEqual(["one", "two"])
  })

  it("takes a lock with mutations and reads, and commits, releases and reads in one request each", async () => {
    const { ViteHubAgentStateDO } = await import("../src/cloudflare/state.ts")
    const { DatabaseSync } = await import("node:sqlite")
    const database = new DatabaseSync(":memory:")
    const sql = {
      exec(query: string, ...bindings: Array<string | number | null>) {
        if (!bindings.length && !/^\s*SELECT/i.test(query)) {
          database.exec(query)
          return sqlCursor()
        }
        const statement = database.prepare(query)
        const rows = /^\s*SELECT/i.test(query) ? statement.all(...bindings) as Array<Record<string, unknown>> : (statement.run(...bindings), [])
        return sqlCursor(rows)
      },
    }
    const ctx = {
      blockConcurrencyWhile: (callback: () => Promise<void>) => void callback(),
      storage: {
        setAlarm: async () => {},
        sql,
        transactionSync: <T>(callback: () => T): T => {
          database.exec("BEGIN")
          try {
            const result = callback()
            database.exec("COMMIT")
            return result
          }
          catch (error) {
            database.exec("ROLLBACK")
            throw error
          }
        },
      },
    }
    const state = new ViteHubAgentStateDO(ctx as never, {})
    state.cacheSet("pending", "true")
    state.cacheSet("record", JSON.stringify({ cursor: 1 }))

    const first = state.acquireLockWith("sync", 60_000, [{ key: "pending", type: "delete" }], ["record", "pending"])
    expect(first.lock).toMatchObject({ threadId: "sync" })
    expect(first.values).toEqual([JSON.stringify({ cursor: 1 }), null])
    state.cacheSet("pending", "true")
    expect(state.acquireLockWith("sync", 60_000, [{ key: "pending", type: "delete" }], ["record"])).toEqual({ lock: null, values: [] })
    expect(state.cacheGet("pending")).toBe("true")

    state.cacheDelete("pending")
    expect(state.acquireLockWith("sync", 60_000, [{ key: "record", type: "delete" }], ["record"], [{ key: "pending", type: "set", value: true }]))
      .toEqual({ contentionApplied: true, lock: null, values: [] })
    expect(state.cacheGet("pending")).toBe("true")
    expect(state.cacheGet("record")).toBe(JSON.stringify({ cursor: 1 }))

    expect(state.releaseLockWith("sync", "stale", [{ key: "record", type: "set", value: { cursor: 3 } }], [])).toEqual({ committed: false, values: [] })
    expect(state.releaseLockWith("sync", first.lock!.token, [{ key: "record", type: "set", value: { cursor: 2 } }], ["pending", "record"]))
      .toEqual({ committed: true, values: ["true", JSON.stringify({ cursor: 2 })] })
    const reacquired = state.acquireLockWith("sync", 60_000, [{ key: "pending", type: "delete" }], ["pending"], [{ key: "should-not-run", type: "set", value: true }])
    expect(reacquired.lock).toMatchObject({ threadId: "sync" })
    expect(reacquired.contentionApplied).toBeUndefined()
    expect(reacquired.values).toEqual([null])
    expect(state.cacheGet("should-not-run")).toBeNull()
  })

  it("atomically replaces a durable queue head", async () => {
    const { ViteHubAgentStateDO } = await import("../src/cloudflare/state.ts")
    const { ctx } = createFakeDurableObjectState()
    const state = new ViteHubAgentStateDO(ctx as never, {})
    const original = JSON.stringify(queueEntry("original"))
    const tail = JSON.stringify(queueEntry("tail"))
    const restored = JSON.stringify(queueEntry("restored"))

    expect(state.queueReplaceHead("thread", null, [original, tail], 10)).toBe(true)
    expect(state.queuePeek("thread")).toBe(original)
    expect(state.queueReplaceHead("thread", tail, [restored], 10)).toBe(false)
    expect(state.queuePeek("thread")).toBe(original)
    expect(state.queueReplaceHead("thread", original, [restored], 10)).toBe(true)
    expect(state.dequeue("thread")).toBe(restored)
    expect(state.dequeue("thread")).toBe(tail)
  })

  it("removes expired rows before applying the queue limit", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-08-04T09:00:00.000Z"))
    const { ViteHubAgentStateDO } = await import("../src/cloudflare/state.ts")
    const { ctx } = createFakeDurableObjectState()
    const state = new ViteHubAgentStateDO(ctx as never, {})
    const expired = { ...queueEntry("expired"), expiresAt: Date.now() - 1 }

    state.enqueue("thread", JSON.stringify(queueEntry("first")), 2)
    state.enqueue("thread", JSON.stringify(expired), 2)
    state.enqueue("thread", JSON.stringify(queueEntry("last")), 2)

    expect(JSON.parse(state.dequeue("thread")!).message.text).toBe("first")
    expect(JSON.parse(state.dequeue("thread")!).message.text).toBe("last")
    expect(state.dequeue("thread")).toBeNull()
  })

  it("dedupes DO cleanup alarms until an earlier expiry arrives or the alarm fires", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-08-04T09:00:00.000Z"))
    const { ViteHubAgentStateDO } = await import("../src/cloudflare/state.ts")
    const { DatabaseSync } = await import("node:sqlite")
    const database = new DatabaseSync(":memory:")
    let nextExpiryQueries = 0
    const sql = {
      exec(query: string, ...bindings: Array<string | number | null>) {
        if (query.includes("next_expiry")) nextExpiryQueries++
        if (!bindings.length && !/^\s*SELECT/i.test(query)) {
          database.exec(query)
          return sqlCursor()
        }
        const statement = database.prepare(query)
        const rows = /^\s*SELECT/i.test(query) ? statement.all(...bindings) as Array<Record<string, unknown>> : (statement.run(...bindings), [])
        return sqlCursor(rows)
      },
    }
    const setAlarm = vi.fn(async () => {})
    const ctx = {
      blockConcurrencyWhile: (callback: () => Promise<void>) => void callback(),
      storage: {
        setAlarm,
        sql,
        transactionSync: <T>(callback: () => T): T => {
          database.exec("BEGIN")
          try {
            const result = callback()
            database.exec("COMMIT")
            return result
          }
          catch (error) {
            database.exec("ROLLBACK")
            throw error
          }
        },
      },
    }
    const state = new ViteHubAgentStateDO(ctx as never, {})

    const first = state.acquireLockWith("sync", 60_000, [], [])
    expect(first.lock).not.toBeNull()
    expect(setAlarm).toHaveBeenCalledTimes(1)
    expect(nextExpiryQueries).toBe(1)

    state.releaseLockWith("sync", first.lock!.token, [], [])
    vi.setSystemTime(Date.now() + 5_000)
    const second = state.acquireLockWith("sync", 60_000, [], [])
    expect(second.lock).not.toBeNull()
    expect(setAlarm).toHaveBeenCalledTimes(1)
    expect(nextExpiryQueries).toBe(1)

    state.cacheSet("short", JSON.stringify("x"), 10_000)
    expect(setAlarm).toHaveBeenCalledTimes(2)
    expect(setAlarm).toHaveBeenLastCalledWith(Date.now() + 10_000)
    expect(nextExpiryQueries).toBe(1)

    expect(state.cacheGetMany(["short", "missing"])).toEqual([JSON.stringify("x"), null])

    vi.setSystemTime(Date.now() + 10_000)
    await state.alarm()
    expect(state.cacheGet("short")).toBeNull()
    expect(setAlarm).toHaveBeenCalledTimes(3)
    expect(setAlarm).toHaveBeenLastCalledWith(second.lock!.expiresAt)

    state.releaseLock("sync", second.lock!.token)
    vi.setSystemTime(second.lock!.expiresAt)
    await state.alarm()
    expect(setAlarm).toHaveBeenCalledTimes(3)
  })

  it("uses index seeks in nextExpiry, O(1) newest-row list expiry semantics, and batched cacheGetMany chunks", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-08-04T09:00:00.000Z"))
    const { ViteHubAgentStateDO } = await import("../src/cloudflare/state.ts")
    const { DatabaseSync } = await import("node:sqlite")
    const database = new DatabaseSync(":memory:")
    let cacheQueries = 0
    let listBatchQueries = 0
    let lastNextExpiryQuery = ""
    const sql = {
      exec(query: string, ...bindings: Array<string | number | null>) {
        if (query.includes("FROM cache WHERE key IN")) cacheQueries += 1
        if (query.includes("FROM lists WHERE key IN")) listBatchQueries += 1
        if (query.includes("next_expiry")) lastNextExpiryQuery = query
        if (!bindings.length && !/^\s*(?:SELECT|WITH)\b/i.test(query)) {
          database.exec(query)
          return sqlCursor()
        }
        const statement = database.prepare(query)
        const rows = /^\s*(?:SELECT|WITH)\b/i.test(query) ? statement.all(...bindings) as Array<Record<string, unknown>> : (statement.run(...bindings), [])
        return sqlCursor(rows)
      },
    }
    const setAlarm = vi.fn(async () => {})
    const ctx = {
      blockConcurrencyWhile: (callback: () => Promise<void>) => void callback(),
      storage: {
        setAlarm,
        sql,
        transactionSync: <T>(callback: () => T): T => {
          database.exec("BEGIN")
          try {
            const result = callback()
            database.exec("COMMIT")
            return result
          }
          catch (error) {
            database.exec("ROLLBACK")
            throw error
          }
        },
      },
    }
    const state = new ViteHubAgentStateDO(ctx as never, {})

    const startChanges = Number((database.prepare("SELECT total_changes() AS c").get() as { c: number }).c)
    for (let index = 0; index < 40; index++) {
      state.listAppend("capped", JSON.stringify(index), 20, 10_000)
    }
    const endChanges = Number((database.prepare("SELECT total_changes() AS c").get() as { c: number }).c)
    expect(endChanges - startChanges).toBe(60)
    expect(state.listGet("capped").map(v => JSON.parse(v))).toEqual(Array.from({ length: 20 }, (_, i) => i + 20))

    state.listAppend("extended", "one", undefined, 1_000)
    vi.setSystemTime(Date.now() + 500)
    state.listAppend("extended", "two", undefined, 5_000)
    vi.setSystemTime(Date.now() + 600)
    await state.alarm()
    expect(state.listGet("extended")).toEqual(["one", "two"])
    vi.setSystemTime(Date.now() + 5_000)
    await state.alarm()
    expect(state.listGet("extended")).toEqual([])

    state.listAppend("shortened", "first", undefined, 10_000)
    state.listAppend("shortened", "second", undefined, 1_000)
    vi.setSystemTime(Date.now() + 1_500)
    await state.alarm()
    expect(state.listGet("shortened")).toEqual([])

    state.listAppend("resurrect", "stale", undefined, 1_000)
    vi.setSystemTime(Date.now() + 2_000)
    state.listAppend("resurrect", "fresh", undefined, 5_000)
    expect(state.listGet("resurrect")).toEqual(["fresh"])

    for (let index = 0; index < 120; index++) {
      state.cacheSet(`k:${index}`, JSON.stringify(index), index === 5 ? 100 : 60_000)
    }
    vi.setSystemTime(Date.now() + 200)
    cacheQueries = 0
    const requested = [...Array.from({ length: 120 }, (_, i) => `k:${i}`), "k:0", "missing"]
    const values = state.cacheGetMany(requested)
    expect(cacheQueries).toBe(2)
    expect(values[0]).toBe("0")
    expect(values[5]).toBeNull()
    expect(values[119]).toBe("119")
    expect(values[120]).toBe("0")
    expect(values[121]).toBeNull()

    for (let index = 0; index < 120; index++) {
      state.listAppend(`l:${index}`, JSON.stringify(index), undefined, index === 7 ? 100 : 60_000)
    }
    vi.setSystemTime(Date.now() + 200)
    listBatchQueries = 0
    const listKeys = [...Array.from({ length: 120 }, (_, i) => `l:${i}`), "l:0", "missing-list"]
    const listValues = state.listGetMany(listKeys)
    expect(listBatchQueries).toBe(2)
    expect(listValues[0]).toEqual(["0"])
    expect(listValues[7]).toEqual([])
    expect(listValues[119]).toEqual(["119"])
    expect(listValues[120]).toEqual(["0"])
    expect(listValues[120]).not.toBe(listValues[0])
    expect(listValues[121]).toEqual([])

    await state.alarm()
    const now = Date.now()
    const plan = database.prepare(`EXPLAIN QUERY PLAN ${lastNextExpiryQuery}`).all(now, now, now, now) as Array<{ detail: string }>
    expect(plan.some(row => /SCAN\s+(locks|cache|queue|lists)\b/i.test(row.detail))).toBe(false)
    expect(plan.filter(row => /SEARCH\s+(locks|cache|queue|lists)\b/i.test(row.detail))).toHaveLength(4)
  })

  it("batches getLists over listGetMany RPC and falls back to listGet on older Durable Objects", async () => {
    const namespace = createFakeCloudflareStateNamespace()
    const state = createCloudflareAgentState({ namespace }) as ReturnType<typeof createCloudflareAgentState> & {
      getLists(keys: readonly string[]): Promise<unknown[][]>
    }
    await state.connect()
    await state.appendToList("a", { n: 1 })
    await state.appendToList("a", { n: 2 })
    await state.appendToList("b", { n: 3 })
    const stub = namespace.get(namespace.idFromName("default"))
    const listGetManySpy = vi.spyOn(stub, "listGetMany")
    const listGetSpy = vi.spyOn(stub, "listGet")

    await expect(state.getLists(["a", "missing", "b"])).resolves.toEqual([[{ n: 1 }, { n: 2 }], [], [{ n: 3 }]])
    expect(listGetManySpy).toHaveBeenCalledOnce()
    expect(listGetSpy).not.toHaveBeenCalled()

    listGetManySpy.mockImplementation(() => {
      throw new Error('The RPC receiver does not implement the method "listGetMany".')
    })
    await expect(state.getLists(["a", "b"])).resolves.toEqual([[{ n: 1 }, { n: 2 }], [{ n: 3 }]])
    expect(listGetSpy).toHaveBeenCalledTimes(2)
    let active = 0
    let peak = 0
    listGetSpy.mockImplementation(async () => {
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
      return []
    })
    await state.getLists(Array.from({ length: 100 }, (_, index) => String(index)))
    expect(peak).toBe(8)
  })
})
