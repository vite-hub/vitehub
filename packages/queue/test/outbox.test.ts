import { PGlite } from "@electric-sql/pglite"
import { sql } from "drizzle-orm"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createOutbox } from "../../database/src/runtime/outbox.ts"
import { trackPostgresTransactionScopes } from "../../database/src/runtime/postgres-transaction.ts"
import { defineQueue } from "../src/definition.ts"
import { createCloudflareQueueClient } from "../src/drivers/cloudflare.ts"
import { createLocalQueueClient, localQueueDeliveryRules } from "../src/drivers/local.ts"
import { createVercelQueueClient } from "../src/drivers/vercel.ts"
import { setQueueRuntimeConfig, setQueueRuntimeOutbox, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { queueCapabilities } from "../src/internal/capabilities.ts"
import { namedQueueHandle, useQueueOutbox } from "../src/runtime/client.ts"
import { sweepQueueOutbox } from "../src/runtime/outbox.ts"

import type { LocalQueueEngine } from "../src/drivers/local.ts"
import type { QueueOutboxEntry, QueueOutboxStore, QueueTransaction, VercelQueueBatchSendResult } from "../src/types.ts"

interface TestDatabase {
  execute: (query: ReturnType<typeof sql>) => Promise<unknown>
  transaction: <T>(callback: (tx: QueueTransaction & { execute: TestDatabase["execute"] }) => Promise<T>) => Promise<T>
}

const pglite = new PGlite()
const url = process.env.VITEHUB_TEST_POSTGRES_URL
const server = url ? postgres(url, { onnotice: () => {} }) : undefined
beforeAll(() => pglite.waitReady, 30_000)
afterAll(async () => {
  await pglite.close()
  await server?.end()
})

function tracked(db: object): TestDatabase {
  trackPostgresTransactionScopes(db)
  return db as TestDatabase
}

const databases: Array<[string, () => TestDatabase]> = [
  ["PGlite", () => tracked(drizzlePglite({ client: pglite }))],
  ...(server ? [["Postgres", () => tracked(drizzlePostgres({ client: server }))] as [string, () => TestDatabase]] : []),
]

const rollback = new Error("rollback")

describe.each(databases)("transactional send on %s", (_name, open) => {
  const db = open()
  const send = vi.fn(async (_topic: string, _payload: unknown, _options?: { delaySeconds?: number, idempotencyKey?: string }) => ({ messageId: "provider-id" }))
  const audit = namedQueueHandle("audit")

  beforeEach(async () => {
    const outbox = createOutbox(db)
    await db.execute(sql`DO $$ BEGIN
      IF to_regclass('vitehub_outbox') IS NOT NULL THEN
        DELETE FROM vitehub_outbox;
      END IF;
    END $$`)
    send.mockClear()
    send.mockImplementation(async () => ({ messageId: "provider-id" }))
    setQueueRuntimeOutbox(() => outbox)
    setQueueRuntimeConfig({ driver: "vercel" }, async () => await createVercelQueueClient({ client: { handleCallback: vi.fn(), send }, driver: "vercel", topic: "audit" }))
    setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {} }) })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    setQueueRuntimeConfig(undefined)
    setQueueRuntimeOutbox(undefined)
    setQueueRuntimeRegistry(undefined)
  })

  it("sends the job after the commit, with the outbox key", async () => {
    expect(audit.capabilities.transaction).toBe(true)
    const outboxId = await db.transaction(async (tx) => {
      const [error, result] = await audit.send({ order: 1 }, { delay: "1m", transaction: tx })
      expect(error).toBeUndefined()
      expect(send).not.toHaveBeenCalled()
      return result?.outboxId
    })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[1]).toEqual({ order: 1 })
    expect(send.mock.calls[0]?.[2]).toMatchObject({ idempotencyKey: outboxId })
    expect(send.mock.calls[0]?.[2]?.delaySeconds).toBeGreaterThan(50)
    expect(await useQueueOutbox().list()).toMatchObject([undefined, [{ id: outboxId, state: "sent", topic: "audit" }]])
  })

  it("sends nothing when the transaction rolls back", async () => {
    await expect(db.transaction(async (tx) => {
      await audit.send({ order: 2 }, { transaction: tx })
      throw rollback
    })).rejects.toBe(rollback)
    expect(send).not.toHaveBeenCalled()
    expect(await useQueueOutbox().list()).toEqual([undefined, []])
  })

  it("sends a job once for one idempotency key", async () => {
    const first = await db.transaction(async tx => (await audit.send({ order: 3 }, { idempotencyKey: "order-3", transaction: tx }))[1]?.outboxId)
    const second = await db.transaction(async tx => (await audit.send({ order: 3 }, { idempotencyKey: "order-3", transaction: tx }))[1]?.outboxId)
    expect(second).toBe(first)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[2]).toMatchObject({ idempotencyKey: "order-3" })
  })

  it("sweeps a job whose process died after the commit", async () => {
    const outbox = createOutbox(db)
    const { id } = await db.transaction(tx => outbox.stage(tx, { payload: { order: 4 }, topic: "audit" }, () => {}))
    expect(send).not.toHaveBeenCalled()
    expect(await useQueueOutbox().sweep()).toEqual([undefined, { failed: 0, pending: 0, pruned: 0, sent: 1 }])
    expect(send).toHaveBeenCalledWith("audit", { order: 4 }, expect.objectContaining({ idempotencyKey: id }))
  })

  it("sweeps a job whose send failed, and stops after 10 attempts", async () => {
    send.mockRejectedValue(new Error("provider down"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const outboxId = await db.transaction(async tx => (await audit.send({ order: 5 }, { transaction: tx }))[1]?.outboxId)
    expect(send).toHaveBeenCalledTimes(1)
    const start = Date.now()
    for (let hour = 1; hour <= 12; hour++) {
      vi.spyOn(Date, "now").mockReturnValue(start + hour * 3_600_000)
      await useQueueOutbox().sweep()
    }
    expect(send).toHaveBeenCalledTimes(10)
    const [, entries] = await useQueueOutbox().list()
    expect(entries?.[0]).toMatchObject({ attempts: 10, state: "failed" })
    expect(entries?.[0]?.lastError).toContain("vercel")

    send.mockResolvedValue({ messageId: "provider-id" })
    expect(await useQueueOutbox().retry(outboxId!)).toEqual([undefined, { retried: true }])
    expect(await useQueueOutbox().sweep()).toMatchObject([undefined, { sent: 1 }])
    expect(await useQueueOutbox().retry(outboxId!)).toEqual([undefined, { retried: false }])
  })

  it("returns QUEUE_TRANSACTION_DATABASE_MISMATCH for a value that is not a transaction or a transaction that ended", async () => {
    const fake: QueueTransaction = { rollback: () => { throw rollback } }
    expect(await audit.send({}, { transaction: fake })).toMatchObject([{ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH", why: expect.stringContaining("`db.transaction()`") }, undefined])
    const ended = await db.transaction(async tx => tx)
    expect(await audit.send({}, { transaction: ended })).toMatchObject([{ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH", why: expect.stringContaining("already ended") }, undefined])
    expect(send).not.toHaveBeenCalled()
  })

  it("rejects an option that the driver lacks before it saves the job", async () => {
    await db.transaction(async (tx) => {
      expect(await audit.send({}, { contentType: "json", transaction: tx })).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
    })
    expect(await useQueueOutbox().list()).toEqual([undefined, []])
  })

  it("rejects a transaction from another Database before writing", async () => {
    const billing = new PGlite()
    onTestFinished(() => billing.close())
    const named = tracked(drizzlePglite({ client: billing }))
    const outbox = createOutbox(named)
    await named.transaction(async (tx) => {
      expect(await audit.send({}, { transaction: tx })).toMatchObject([{ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH", why: expect.stringContaining("another database") }, undefined])
    })
    expect(await outbox.list()).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })

  it("rejects Cloudflare binary and v8 payloads on both outbox paths", async () => {
    setQueueRuntimeConfig({ driver: "cloudflare" }, async () => createCloudflareQueueClient({ binding: { send: vi.fn(), sendBatch: vi.fn() }, driver: "cloudflare" }))
    for (const [contentType, payload] of [["bytes", new Uint8Array([1, 2])], ["v8", new Map([["key", 1]])], ["json", { value: undefined }]] as const) {
      await db.transaction(async (tx) => {
        expect(await audit.send(payload, { contentType, transaction: tx })).toMatchObject([{ code: "QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED" }, undefined])
      })
      expect(await audit.stage(payload, { contentType })).toMatchObject([{ code: "QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED" }, undefined])
    }
    expect(await useQueueOutbox().list()).toEqual([undefined, []])
  })

  it("holds the key for dedupeFor and frees it when the window ends", async () => {
    const options = { dedupeFor: "1m", idempotencyKey: "audit-1" } as const
    const sendOnce = async () => await db.transaction(async tx => (await audit.send({ order: 1 }, { ...options, transaction: tx }))[1])
    const first = await sendOnce()
    expect(first).toMatchObject({ status: "queued" })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[2]).toMatchObject({ idempotencyKey: first?.outboxId })

    expect(await sendOnce()).toEqual({ outboxId: first?.outboxId, status: "duplicate" })
    expect(send).toHaveBeenCalledTimes(1)

    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000)
    const third = await sendOnce()
    clock.mockRestore()
    expect(third).toMatchObject({ status: "queued" })
    expect(third?.outboxId).not.toBe(first?.outboxId)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]?.[2]).toMatchObject({ idempotencyKey: third?.outboxId })
  })

  it("retries a published row with the same provider key after expiry", async () => {
    const published = new Set<string>()
    send.mockImplementation(async (_topic, _payload, options) => {
      const key = options?.idempotencyKey ?? ""
      if (published.has(key)) return { messageId: "provider-id" }
      published.add(key)
      if (published.size === 1) throw new Error("response lost")
      return { messageId: "replacement-id" }
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const options = { dedupeFor: "1m", idempotencyKey: "audit-1" } as const
    const stage = async () => await db.transaction(async tx => (await audit.send({}, { ...options, transaction: tx }))[1])
    const first = await stage()
    expect(await useQueueOutbox().list()).toMatchObject([undefined, [{ id: first?.outboxId, state: "pending" }]])
    clock.mockReturnValue(now + 61_000)
    expect(await useQueueOutbox().sweep()).toMatchObject([undefined, { sent: 1 }])
    expect(published.size).toBe(1)

    const replacement = await stage()
    expect(replacement).toMatchObject({ status: "queued" })
    expect(published.size).toBe(2)
    expect(send.mock.calls[1]?.[2]?.idempotencyKey).toBe(send.mock.calls[0]?.[2]?.idempotencyKey)
  })

  it("checks dedupeFor as a plain send does, before it saves the job", async () => {
    await db.transaction(async (tx) => {
      expect(await audit.send({}, { dedupeFor: "1h", transaction: tx })).toMatchObject([{ code: "QUEUE_DEDUPE_NEEDS_KEY" }, undefined])
      expect(await audit.send({}, { dedupeFor: "25h", idempotencyKey: "audit", retention: "48h", transaction: tx })).toMatchObject([{ code: "QUEUE_DEDUPE_WINDOW_TOO_LONG" }, undefined])
      expect(await audit.send({}, { dedupeFor: "soon" as never, idempotencyKey: "audit", transaction: tx })).toMatchObject([{ code: "RUNTIME_DURATION_INVALID" }, undefined])
    })
    expect(await useQueueOutbox().list()).toEqual([undefined, []])
    expect(send).not.toHaveBeenCalled()
  })

  it("applies Vercel dedupe limits with a local driver before staging", async () => {
    const enqueue = vi.fn<LocalQueueEngine["enqueue"]>(async (_name, jobs) => jobs.map(job => job.id))
    const engine = { enqueue, rules: localQueueDeliveryRules.vercel } as unknown as LocalQueueEngine
    setQueueRuntimeConfig({ driver: "local", rules: "vercel" }, async () => createLocalQueueClient(engine, "audit"))
    const options = { dedupeFor: "25h", idempotencyKey: "audit" } as const
    const rejected = [{ code: "QUEUE_DEDUPE_WINDOW_TOO_LONG" }, undefined]
    expect(await audit.send({}, options)).toMatchObject(rejected)
    await db.transaction(async (tx) => {
      expect(await audit.send({}, { ...options, transaction: tx })).toMatchObject(rejected)
    })
    expect(await useQueueOutbox().list()).toEqual([undefined, []])
    expect(enqueue).not.toHaveBeenCalled()

    const fractional = { dedupeFor: "1500ms", idempotencyKey: "audit", retention: "1200ms" } as const
    expect(await audit.send({}, fractional)).toMatchObject([undefined, { status: "queued" }])
    await db.transaction(async (tx) => {
      expect(await audit.send({}, { ...fractional, transaction: tx })).toMatchObject([undefined, { status: "queued" }])
    })
    expect(enqueue).toHaveBeenCalledTimes(2)
  })

  it("does not take dedupeFor in stage()", async () => {
    expect(await audit.stage({}, { dedupeFor: "1h", idempotencyKey: "audit" })).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
    expect(await useQueueOutbox().list()).toEqual([undefined, []])
  })
})

describe("without a Default Database", () => {
  afterEach(() => {
    setQueueRuntimeConfig(undefined)
    setQueueRuntimeRegistry(undefined)
  })

  it("keeps `transaction` unsupported and the outbox unavailable", async () => {
    setQueueRuntimeConfig({ driver: "vercel" }, async () => await createVercelQueueClient({ client: { handleCallback: vi.fn(), send: vi.fn() }, driver: "vercel", topic: "audit" }))
    setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {} }) })
    const audit = namedQueueHandle("audit")
    expect(audit.capabilities.transaction).toBe(false)
    expect(await audit.send({}, { transaction: { rollback: () => { throw rollback } } })).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
    expect(await audit.stage({})).toMatchObject([{ code: "QUEUE_OUTBOX_UNAVAILABLE" }, undefined])
    expect(await useQueueOutbox().sweep()).toMatchObject([{ code: "QUEUE_OUTBOX_UNAVAILABLE" }, undefined])
  })
})

describe("sweepQueueOutbox batching and concurrency", () => {
  function pendingEntries(count: number, customize?: (index: number) => Partial<QueueOutboxEntry>): QueueOutboxEntry[] {
    const now = Date.now()
    return Array.from({ length: count }, (_, index) => ({
      attempts: 1,
      claimedUntil: now + 300_000,
      createdAt: now - (count - index),
      id: `outbox-${index}`,
      idempotencyKey: `key-${index}`,
      nextAttemptAt: now,
      payload: { index },
      state: "pending" as const,
      topic: "audit",
      ...customize?.(index),
    }))
  }

  function memoryStore(entries: QueueOutboxEntry[], onSettle?: (entry: QueueOutboxEntry, options?: { error?: string }) => Promise<QueueOutboxEntry["state"] | undefined> | QueueOutboxEntry["state"] | undefined): {
    settled: Array<{ error?: string, id: string, state: QueueOutboxEntry["state"] | undefined }>
    store: QueueOutboxStore
  } {
    const settled: Array<{ error?: string, id: string, state: QueueOutboxEntry["state"] | undefined }> = []
    const store: QueueOutboxStore = {
      claim: async () => entries,
      list: async () => [],
      prune: async () => 0,
      retry: async () => false,
      settle: async (entry, options) => {
        const state = onSettle
          ? await onSettle(entry, options)
          : options?.error === undefined ? "sent" : entry.attempts >= 10 ? "failed" : "pending"
        settled.push({ error: options?.error, id: entry.id, state })
        return state
      },
      stage: async () => ({ duplicate: false, id: "" }),
      statement: async () => ({ id: "", statement: {} }),
    }
    return { settled, store }
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("sends per-entry drivers with bounded concurrency and caches client lookups per topic", async () => {
    const entries = pendingEntries(25, index => ({ topic: index % 2 === 0 ? "audit" : "emails" }))
    const { settled, store } = memoryStore(entries)
    let active = 0
    let peak = 0
    const send = vi.fn(async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 10))
      active--
      return { messageId: "provider-id" }
    })
    const clientFactory = vi.fn(async (topic: string) => await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send },
      driver: "vercel",
      topic,
    }))
    const result = await sweepQueueOutbox(store, {
      capabilities: () => queueCapabilities("vercel"),
      client: clientFactory,
      context: () => ({ driver: "vercel", rules: "vercel" }),
    })
    expect(result).toEqual({ failed: 0, pending: 0, pruned: 0, sent: 25 })
    expect(settled).toHaveLength(25)
    expect(clientFactory).toHaveBeenCalledTimes(2)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(10)
  })

  it("batches eligible Vercel entries per topic and isolates special options and unsafe header values", async () => {
    const now = Date.now()
    const entries = [
      ...pendingEntries(4, index => ({
        options: index === 0 ? { deliverAt: now + 60_000, retention: "2h" } : undefined,
      })),
      ...pendingEntries(2, index => ({
        id: `header-${index}`,
        idempotencyKey: index === 0 ? "order-💥" : "bad\nkey",
      })),
      ...pendingEntries(2, index => ({
        id: `special-${index}`,
        idempotencyKey: `special-key-${index}`,
        options: index === 0 ? { dedupeUntil: now + 60_000 } : { region: "sfo1" },
      })),
    ]
    const { settled, store } = memoryStore(entries)
    const send = vi.fn(async () => ({ messageId: "single-id" }))
    const sendBatch = vi.fn(async (_topic: string, messages: readonly unknown[]): Promise<readonly VercelQueueBatchSendResult[]> =>
      messages.map((_, index) => ({ messageId: `batch-${index}`, status: "sent" })))
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send, sendBatch },
      driver: "vercel",
      topic: "audit",
    })
    const result = await sweepQueueOutbox(store, {
      capabilities: () => queueCapabilities("vercel"),
      client: async () => client,
      context: () => ({ driver: "vercel", rules: "vercel" }),
    })
    expect(result).toEqual({ failed: 0, pending: 0, pruned: 0, sent: 8 })
    expect(sendBatch).toHaveBeenCalledTimes(1)
    expect(sendBatch.mock.calls[0]?.[1]).toHaveLength(4)
    expect(sendBatch.mock.calls[0]?.[1]?.[0]).toMatchObject({ idempotencyKey: "key-0", retentionSeconds: 7200 })
    expect(send).toHaveBeenCalledTimes(4)
    expect(settled.every(item => item.state === "sent")).toBe(true)
  })

  it("attempts every settlement after a delivered batch has a store failure", async () => {
    const { store } = memoryStore(pendingEntries(25))
    const settle = vi.spyOn(store, "settle").mockRejectedValueOnce(new Error("store unavailable"))
    const sendBatch = async (_topic: string, messages: readonly unknown[]): Promise<readonly VercelQueueBatchSendResult[]> =>
      messages.map((_, index) => ({ messageId: `batch-${index}`, status: "sent" }))
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send: vi.fn(), sendBatch },
      driver: "vercel",
      topic: "audit",
    })
    await expect(sweepQueueOutbox(store, {
      capabilities: () => queueCapabilities("vercel"),
      client: async () => client,
      context: () => ({ driver: "vercel", rules: "vercel" }),
    })).rejects.toThrow("store unavailable")
    expect(settle).toHaveBeenCalledTimes(25)
  })

  it("handles partial and whole-batch failures from Vercel sendBatch so failed entries retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const entries = pendingEntries(4, index => ({ attempts: index === 2 ? 10 : 1 }))
    const { settled, store } = memoryStore(entries)
    const sendBatch = vi.fn(async (): Promise<readonly VercelQueueBatchSendResult[]> => [
      { messageId: "m-0", status: "sent" },
      { messageId: null, status: "deferred" },
      { error: "rate limited", retryable: true, status: "failed", statusCode: 429 },
      { error: "bad gateway", retryable: true, status: "failed", statusCode: 502 },
    ])
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send: vi.fn(), sendBatch },
      driver: "vercel",
      topic: "audit",
    })
    const result = await sweepQueueOutbox(store, {
      capabilities: () => queueCapabilities("vercel"),
      client: async () => client,
      context: () => ({ driver: "vercel", rules: "vercel" }),
    })
    expect(result).toEqual({ failed: 1, pending: 1, pruned: 0, sent: 2 })
    expect(settled).toEqual([
      { error: undefined, id: "outbox-0", state: "sent" },
      { error: undefined, id: "outbox-1", state: "sent" },
      { error: "rate limited", id: "outbox-2", state: "failed" },
      { error: "bad gateway", id: "outbox-3", state: "pending" },
    ])

    const transportEntries = pendingEntries(3)
    const transport = memoryStore(transportEntries)
    sendBatch.mockRejectedValueOnce(new Error("connection reset"))
    const failedResult = await sweepQueueOutbox(transport.store, {
      capabilities: () => queueCapabilities("vercel"),
      client: async () => client,
      context: () => ({ driver: "vercel", rules: "vercel" }),
    })
    expect(failedResult).toEqual({ failed: 0, pending: 3, pruned: 0, sent: 0 })
    expect(transport.settled.every(item => item.state === "pending" && item.error?.includes("vercel"))).toBe(true)
  })

  it("isolates partial send failures and propagates settle failures cleanly", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const entries = pendingEntries(12, index => ({ attempts: index === 3 ? 10 : 1 }))
    const { settled, store } = memoryStore(entries)
    const send = vi.fn(async (_topic: string, payload: unknown) => {
      const { index } = payload as { index: number }
      if (index === 3 || index === 7) throw new Error(`provider-${index}`)
      return { messageId: `m-${index}` }
    })
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send },
      driver: "vercel",
      topic: "audit",
    })
    const result = await sweepQueueOutbox(store, {
      capabilities: () => queueCapabilities("vercel"),
      client: async () => client,
      context: () => ({ driver: "vercel", rules: "vercel" }),
    })
    expect(result).toEqual({ failed: 1, pending: 1, pruned: 0, sent: 10 })
    expect(settled.find(item => item.id === "outbox-3")?.state).toBe("failed")
    expect(settled.find(item => item.id === "outbox-7")?.state).toBe("pending")

    const dbError = new Error("connection terminated")
    const dropEntries = pendingEntries(25)
    let startedSends = 0
    const dropClient = await createVercelQueueClient({
      client: {
        handleCallback: vi.fn(),
        send: async () => {
          startedSends++
          await new Promise(resolve => setTimeout(resolve, 5))
          return { messageId: "m" }
        },
      },
      driver: "vercel",
      topic: "audit",
    })
    const { store: dropStore } = memoryStore(dropEntries, async (entry) => {
      if (entry.id === "outbox-0") throw dbError
      return "sent" as const
    })
    await expect(sweepQueueOutbox(dropStore, {
      capabilities: () => queueCapabilities("vercel"),
      client: async () => dropClient,
      context: () => ({ driver: "vercel", rules: "vercel" }),
    })).rejects.toBe(dbError)
    expect(startedSends).toBeLessThan(25)
  })

  it("uses settleMany when available and batches local and postgres sends without dedupeFor", async () => {
    const now = Date.now()
    const entries = [
      ...pendingEntries(5),
      ...pendingEntries(1, () => ({
        id: "deduped-0",
        idempotencyKey: "deduped-key",
        options: { dedupeUntil: now + 60_000 },
      })),
    ]
    const settleCalls: string[] = []
    const settleManyBatches: number[] = []
    const store: QueueOutboxStore = {
      claim: async () => entries,
      list: async () => [],
      prune: async () => 0,
      retry: async () => false,
      settle: async (entry) => {
        settleCalls.push(entry.id)
        return "sent"
      },
      settleMany: async (items) => {
        settleManyBatches.push(items.length)
        return items.map(({ options }) => options?.error === undefined ? "sent" : "pending")
      },
      stage: async () => ({ duplicate: false, id: "" }),
      statement: async () => ({ id: "", statement: {} }),
    }
    const enqueue = vi.fn<LocalQueueEngine["enqueue"]>(async (_queue, jobs) => jobs.map(job => job.id))
    const engine = { enqueue, rules: localQueueDeliveryRules.local } as unknown as LocalQueueEngine
    const localClient = createLocalQueueClient(engine, "audit")

    const result = await sweepQueueOutbox(store, {
      capabilities: () => queueCapabilities("local"),
      client: async () => localClient,
      context: () => ({ driver: "local", rules: "local" }),
    })

    expect(result).toEqual({ failed: 0, pending: 0, pruned: 0, sent: 6 })
    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(enqueue.mock.calls[0]?.[1]).toHaveLength(5)
    expect(enqueue.mock.calls[1]?.[1]).toHaveLength(1)
    expect(settleCalls).toEqual([])
    expect(settleManyBatches).toEqual([5, 1])
  })
})
