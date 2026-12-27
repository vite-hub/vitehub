import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { acquireLockWith, acquireLockWithSeparateCalls, getManyCacheValues, releaseLockWith, requireAtomicAgentStateLock } from "../src/internal/state-lock.ts"
import { updateInterruptedChatIndex } from "../src/server/interrupted-chat.ts"
import { createCloudflareAgentState } from "../src/state/providers/cloudflare.ts"
import { createLibsqlAgentState, type LibsqlAgentStateClient } from "../src/state/sqlite.ts"
import { createClient } from "@libsql/client"
import { createFakeCloudflareStateNamespace } from "./support/cloudflare-state-namespace.ts"

vi.mock("cloudflare:workers", () => ({ DurableObject: class {
  protected ctx: unknown
  constructor(ctx: unknown) { this.ctx = ctx }
} }))

const databases: DatabaseSync[] = []
afterEach(() => databases.splice(0).forEach(database => database.close()))

async function durableState() {
  const database = new DatabaseSync(":memory:")
  databases.push(database)
  const sql = {
    exec(query: string, ...bindings: unknown[]) {
      let rows: Array<Record<string, unknown>> = []
      const inputs = bindings.map(value => {
        if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint" || value instanceof Uint8Array) return value
        throw new TypeError("Invalid SQLite test binding")
      })
      if (/^\s*(SELECT|WITH)/i.test(query)) rows = database.prepare(query).all(...inputs)
      else if (inputs.length === 0) database.exec(query)
      else database.prepare(query).run(...inputs)
      return { one: () => rows[0] ?? {}, toArray: () => rows }
    },
  }
  const storage = {
    setAlarm: async (_timestamp: number) => undefined,
    sql,
    transactionSync<T>(run: () => T): T {
      database.exec("BEGIN IMMEDIATE")
      try { const result = run(); database.exec("COMMIT"); return result }
      catch (error) { database.exec("ROLLBACK"); throw error }
    },
  }
  const { ViteHubAgentStateDO } = await import("../src/cloudflare/state.ts")
  const actor = new ViteHubAgentStateDO({ blockConcurrencyWhile: (run: () => Promise<void>) => { void run() }, storage } as never, {})
  return { actor, sql }
}

describe("atomic State cache lease mutations", () => {
  it.each(["get", "mutateWithLock"] as const)("releases a fallback lease when %s rejects", async method => {
    const state = createLibsqlAgentState({ url: ":memory:" })
    await state.connect()
    try {
      const error = new Error("Temporary State error")
      vi.spyOn(state, method).mockRejectedValueOnce(error)
      await expect(acquireLockWithSeparateCalls(state, "mail", 60_000, [{ key: "pending", type: "delete" }], ["cursor"])).rejects.toBe(error)
      await expect(state.acquireLock("mail", 60_000)).resolves.toMatchObject({ threadId: "mail" })
    } finally { await state.disconnect() }
  })

  it("releases the lease when a batched mutation cannot be serialized", async () => {
    const state = createLibsqlAgentState({ url: ":memory:" })
    await state.connect()
    try {
      const lock = await state.acquireLock("mail", 60_000)
      await expect(state.releaseLockWith(lock!, [{ key: "cursor", type: "set", value: 1n }], [])).rejects.toThrow(TypeError)
      await expect(state.acquireLock("mail", 60_000)).resolves.toMatchObject({ threadId: "mail" })
    } finally { await state.disconnect() }
  })

  it("executes libSQL acquireLockWith, releaseLockWith, getMany, and single writes in one round trip each", async () => {
    const inner = createClient({ url: ":memory:" })
    const calls = { batch: 0, execute: 0, transaction: 0 }
    const reset = () => {
      calls.batch = 0
      calls.execute = 0
      calls.transaction = 0
    }
    const client: LibsqlAgentStateClient = {
      async batch(statements, mode) {
        calls.batch++
        return await inner.batch(statements as never, mode)
      },
      close: () => inner.close(),
      async execute(statement) {
        calls.execute++
        return await inner.execute(statement as never)
      },
      async transaction(mode) {
        calls.transaction++
        const tx = await inner.transaction(mode)
        return {
          close: () => tx.close(),
          commit: () => tx.commit(),
          execute: statement => tx.execute(statement as never),
          rollback: () => tx.rollback(),
        }
      },
    }
    const state = createLibsqlAgentState({ client, durable: true })
    try {
      await state.connect()
      expect(calls).toEqual({ batch: 2, execute: 1, transaction: 0 })

      const warm = createLibsqlAgentState({ client, durable: true })
      reset()
      await warm.connect()
      expect(calls).toEqual({ batch: 1, execute: 1, transaction: 0 })
      await warm.disconnect()

      reset()
      await state.set("cursor", "100")
      await state.set("pending", true)
      await state.set("skipped", ["m1"])
      expect(calls).toEqual({ batch: 0, execute: 3, transaction: 0 })

      const atomic = requireAtomicAgentStateLock(state)
      reset()
      const acquired = await acquireLockWith(atomic, "mail", 60_000, [{ key: "pending", type: "delete" }], ["cursor", "pending", "missing"])
      expect(calls).toEqual({ batch: 1, execute: 0, transaction: 0 })
      expect(acquired.lock).toMatchObject({ threadId: "mail" })
      expect(acquired.values).toEqual(["100", null, null])

      reset()
      const contended = await acquireLockWith(atomic, "mail", 60_000, [{ key: "cursor", type: "set", value: "999" }], ["cursor"])
      expect(calls).toEqual({ batch: 1, execute: 0, transaction: 0 })
      expect(contended).toEqual({ lock: null, values: [] })
      await expect(state.get("cursor")).resolves.toBe("100")

      reset()
      const contendedWithPending = await acquireLockWith(
        atomic,
        "mail",
        60_000,
        [{ key: "cursor", type: "set", value: "999" }],
        ["cursor"],
        [{ key: "pending", type: "set", value: true }],
      )
      expect(calls).toEqual({ batch: 1, execute: 0, transaction: 0 })
      expect(contendedWithPending).toEqual({ contentionApplied: true, lock: null, values: [] })
      await expect(state.get("cursor")).resolves.toBe("100")
      await expect(state.get("pending")).resolves.toBe(true)
      await state.delete("pending")

      reset()
      const released = await releaseLockWith(atomic, acquired.lock!, [{ key: "cursor", type: "set", value: "105" }], ["cursor", "pending"])
      expect(calls).toEqual({ batch: 1, execute: 0, transaction: 0 })
      expect(released).toEqual({ committed: true, values: ["105", null] })

      reset()
      await expect(getManyCacheValues(atomic, ["cursor", "skipped", "cursor", "missing"])).resolves.toEqual(["105", ["m1"], "105", null])
      expect(calls).toEqual({ batch: 0, execute: 1, transaction: 0 })

      reset()
      const lock = (await state.acquireLock("single", 60_000))!
      await expect(state.extendLock(lock, 60_000)).resolves.toBe(true)
      await state.releaseLock(lock)
      await state.forceReleaseLock("single")
      await state.setIfNotExists("once", 1, 60_000)
      await state.subscribe("single")
      await state.unsubscribe("single")
      expect(calls).toEqual({ batch: 0, execute: 7, transaction: 0 })

      const shortLock = (await state.acquireLock("expire", 15))!
      await new Promise(resolve => setTimeout(resolve, 35))
      const takeover = await acquireLockWith(atomic, "expire", 60_000, [{ key: "owner", type: "set", value: "second" }], ["owner"])
      expect(takeover.lock).toMatchObject({ threadId: "expire" })
      expect(takeover.values).toEqual(["second"])

      const staleRelease = await releaseLockWith(atomic, shortLock, [{ key: "owner", type: "set", value: "stale" }], ["owner"])
      expect(staleRelease).toEqual({ committed: false, values: ["second"] })
      await expect(state.extendLock(takeover.lock!, 60_000)).resolves.toBe(true)
      await state.releaseLock(takeover.lock!)

      await inner.execute("UPDATE vitehub_agent_state_cache SET value = '{' WHERE key = 'owner'")
      await expect(acquireLockWith(atomic, "decode", 60_000, [], ["owner"])).rejects.toBeInstanceOf(SyntaxError)
      await expect(state.acquireLock("decode", 60_000)).resolves.toMatchObject({ threadId: "decode" })
    } finally {
      await state.disconnect()
      inner.close()
    }
  })

  it("reads and commits the interrupted chat index in two Cloudflare requests", async () => {
    const namespace = createFakeCloudflareStateNamespace()
    const actor = namespace.get(namespace.idFromName("default"))
    const state = createCloudflareAgentState({ namespace })
    await state.connect()
    const acquire = vi.spyOn(actor, "acquireLockWith")
    const release = vi.spyOn(actor, "releaseLockWith")
    await state.set("vitehub:interrupted-chat", { turn: { runId: "turn" } })
    await updateInterruptedChatIndex(state, "", records => {
      expect(records.turn?.runId).toBe("turn")
      delete records.turn
    })
    expect(acquire).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
    await expect(state.get("vitehub:interrupted-chat")).resolves.toBeNull()
  })

  it("releases the recovery lock when the index update fails", async () => {
    const state = createCloudflareAgentState({ namespace: createFakeCloudflareStateNamespace() })
    await state.connect()
    const failure = new Error("update failed")
    await expect(updateInterruptedChatIndex(state, "", () => { throw failure })).rejects.toBe(failure)
    const lock = await state.acquireLock("vitehub:interrupted-chat:lock", 10_000)
    expect(lock).not.toBeNull()
  })

  it("releases the recovery lock when the batched commit fails", async () => {
    const namespace = createFakeCloudflareStateNamespace()
    const actor = namespace.get(namespace.idFromName("default"))
    const state = createCloudflareAgentState({ namespace })
    await state.connect()
    const failure = new Error("RPC disconnected")
    vi.spyOn(actor, "releaseLockWith").mockImplementationOnce(() => { throw failure })
    await expect(updateInterruptedChatIndex(state, "", () => {})).rejects.toBe(failure)
    const lock = await state.acquireLock("vitehub:interrupted-chat:lock", 10_000)
    expect(lock).not.toBeNull()
  })

  it("falls back to old Cloudflare RPCs only when the batch method is missing", async () => {
    const namespace = createFakeCloudflareStateNamespace()
    const actor = namespace.get(namespace.idFromName("default"))
    const acquireBatch = vi.spyOn(actor, "acquireLockWith").mockImplementation(() => { throw new TypeError('The RPC receiver does not implement the method "acquireLockWith".') })
    const releaseBatch = vi.spyOn(actor, "releaseLockWith").mockImplementation(() => { throw new TypeError('The RPC receiver does not implement the method "releaseLockWith".') })
    const state = requireAtomicAgentStateLock(createCloudflareAgentState({ namespace }))
    await state.connect()
    await state.set("pending", true)
    const { lock, values } = await acquireLockWith(state, "mail", 60_000, [{ key: "pending", type: "delete" }], ["pending"])
    expect(lock).toMatchObject({ threadId: "mail" })
    expect(values).toEqual([null])
    await expect(releaseLockWith(state, lock!, [{ key: "cursor", type: "set", value: "105" }], ["cursor"])).resolves.toEqual({ committed: true, values: ["105"] })

    const ambiguous = new Error("RPC disconnected")
    acquireBatch.mockImplementationOnce(() => { throw ambiguous })
    const acquire = vi.spyOn(actor, "acquireLock")
    await expect(acquireLockWith(state, "mail", 60_000, [], [])).rejects.toBe(ambiguous)
    expect(acquire).not.toHaveBeenCalled()
    const next = (await state.acquireLock("mail", 60_000))!
    releaseBatch.mockImplementationOnce(() => { throw ambiguous })
    const release = vi.spyOn(actor, "releaseLock")
    await expect(releaseLockWith(state, next, [], [])).rejects.toBe(ambiguous)
    expect(release).not.toHaveBeenCalled()
  })

  it("checks token and expiry in the same Durable Object transaction as cursor/pending writes", async () => {
    const { actor, sql } = await durableState()
    actor.cacheSet("cursor", JSON.stringify("100"))
    actor.cacheSet("pending", JSON.stringify(true))
    const old = actor.acquireLock("mail", 60_000)!
    actor.forceReleaseLock("mail")
    const successor = actor.acquireLock("mail", 60_000)!
    expect(actor.cacheMutateWithLock(old.threadId, old.token, [{ key: "cursor", type: "set", value: "105" }, { key: "pending", type: "delete" }])).toBe(false)
    expect(actor.cacheGet("cursor")).toBe(JSON.stringify("100"))
    expect(actor.cacheGet("pending")).toBe(JSON.stringify(true))
    expect(actor.cacheMutateWithLock(successor.threadId, successor.token, [{ key: "cursor", type: "set", value: "200" }, { key: "pending", type: "delete" }])).toBe(true)
    expect(actor.cacheGet("cursor")).toBe(JSON.stringify("200"))
    expect(actor.cacheGet("pending")).toBeNull()
    sql.exec("UPDATE locks SET expires_at = 1 WHERE thread_id = ?", "mail")
    expect(actor.cacheMutateWithLock(successor.threadId, successor.token, [{ key: "cursor", type: "set", value: "300" }])).toBe(false)
    expect(actor.cacheGet("cursor")).toBe(JSON.stringify("200"))
  })

  it("keeps existing Cloudflare cache identity while colocating mailbox locks on the default actor", async () => {
    const { actor } = await durableState()
    const names: string[] = []
    const namespace = {
      idFromName: (name: string) => name,
      get: (id: unknown) => { names.push(String(id)); return actor },
    }
    const state = createCloudflareAgentState({ name: "existing-cache", namespace, shardKey: key => `thread:${key}` })
    await state.connect()
    await state.set("mail:history-id", "100")
    const atomic = requireAtomicAgentStateLock(state)
    const scoped = atomic.forCacheLocks!()
    await expect(scoped.get("mail:history-id")).resolves.toBe("100")
    const held = (await scoped.acquireLock("mail:sync", 60_000))!
    await expect(scoped.mutateWithLock(held, [{ key: "mail:history-id", type: "set", value: "200" }])).resolves.toBe(true)
    await expect(state.get("mail:history-id")).resolves.toBe("200")
    expect(new Set(names)).toEqual(new Set(["existing-cache"]))
    await state.acquireLock("ordinary-thread", 60_000)
    expect(names.at(-1)).toBe("thread:ordinary-thread")
  })

  it("applies onContentionMutations atomically on Cloudflare DO and reports contentionApplied", async () => {
    const { actor } = await durableState()
    const namespace = { idFromName: (name: string) => name, get: () => actor }
    const state = requireAtomicAgentStateLock(createCloudflareAgentState({ namespace }))
    await state.connect()
    const first = await acquireLockWith(state, "mail", 60_000, [], [], [{ key: "pending", type: "set", value: true }])
    expect(first.lock).not.toBeNull()
    expect(first.contentionApplied).toBeUndefined()
    await expect(state.get("pending")).resolves.toBeNull()

    const contended = await acquireLockWith(state, "mail", 60_000, [], [], [{ key: "pending", type: "set", value: true }])
    expect(contended).toEqual({ contentionApplied: true, lock: null, values: [] })
    await expect(state.get("pending")).resolves.toBe(true)
  })
})
