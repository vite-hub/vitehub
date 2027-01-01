import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { defineRelations, sql } from "drizzle-orm"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { emitHubEvent, hasHubEventListeners, installHubEventEmitter, registerHubEventListener, stageHubEvent } from "@vite-hub/runtime/internal/hub-events"

import { createCloudflareD1HttpResolver } from "../src/runtime/d1-http.ts"
import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"
import { createEvents, eventsNamespace, installEventListeners, installEventsSeam, on } from "../src/runtime/events.ts"
import { createLibsqlDrizzle } from "../src/runtime/libsql-drizzle.ts"
import { createOutbox } from "../src/runtime/outbox.ts"
import { trackPostgresTransactionScopes } from "../src/runtime/postgres-transaction.ts"

import type { HubEvent } from "../src/runtime/events.ts"
import type { IdempotencyDatabase } from "../src/runtime/idempotency.ts"
import type { RuntimeDrizzleDatabaseConfig } from "../src/types.ts"

declare module "../src/events.ts" {
  interface HubEvents {
    "note.saved": { note: string }
  }
}

type TestDatabase = IdempotencyDatabase & {
  batch?: (statements: readonly unknown[]) => Promise<unknown>
  transaction: <T>(callback: (tx: object) => Promise<T>) => Promise<T>
}

const pglite = new PGlite()
const url = process.env.VITEHUB_TEST_POSTGRES_URL
const schema = `events_${crypto.randomUUID().replaceAll("-", "")}`
const server = url ? postgres(url, { connection: { search_path: schema }, onnotice: () => {} }) : undefined
beforeAll(async () => {
  if (server) await server`CREATE SCHEMA ${server(schema)}`
})
afterAll(async () => {
  await pglite.close()
  if (server) {
    await server`DROP SCHEMA IF EXISTS ${server(schema)} CASCADE`
    await server.end()
  }
})

function sqlite(): TestDatabase {
  const config = { connection: { url: ":memory:" }, dialect: "sqlite", name: "default" } as RuntimeDrizzleDatabaseConfig
  return createDrizzleSqliteAdapter(config, {}, { libsql: { createClient, drizzle: createLibsqlDrizzle }, missingConnection: "a URL", requireRemoteUrl: false }) as unknown as TestDatabase
}

const databases: [string, () => TestDatabase][] = [
  ["libSQL", sqlite],
  ["PGlite", () => {
    const db = drizzlePglite({ client: pglite })
    trackPostgresTransactionScopes(db)
    return db as unknown as TestDatabase
  }],
  ...(server ? [["Postgres", () => {
    const db = drizzlePostgres({ client: server })
    trackPostgresTransactionScopes(db)
    return db as unknown as TestDatabase
  }] satisfies [string, () => TestDatabase]] : []),
]

async function open(make: () => TestDatabase) {
  const db = make()
  const run = (query: ReturnType<typeof sql>) => db.execute ? db.execute(query) : db.all(query)
  await run(sql`DROP TABLE IF EXISTS vitehub_outbox`)
  await run(sql`DROP TABLE IF EXISTS notes`)
  await run(sql`CREATE TABLE notes (title TEXT NOT NULL)`)
  const outbox = createOutbox(db)
  return { db, events: createEvents(db, outbox), outbox, run }
}

const later = Date.now() + 3_600_000

beforeEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.runtime.hubEventListeners"))
  installEventListeners({})
  installHubEventEmitter(undefined)
})

it("rejects listener names from the wrong namespace", () => {
  expect(() => installEventListeners({ "@webhooks": on("forms.submit", () => {}) })).toThrow(expect.objectContaining({ code: "DATABASE_EVENT_LISTENER_NAME_INVALID" }))
  expect(() => registerHubEventListener("@Bad", { matches: () => true, handler: () => {} })).toThrow(expect.objectContaining({ code: "RUNTIME_EVENT_LISTENER_NAME_INVALID" }))
})

describe.each(databases)("events on %s", (_, make) => {
  it("lists deliveries without creating an outbox and propagates other database errors", async () => {
    const { events, run } = await open(make)
    expect(await events.deliveries()).toEqual([])
    await run(sql`CREATE TABLE vitehub_outbox (id TEXT PRIMARY KEY)`)
    await expect(events.deliveries()).rejects.toThrow()
  })

  it("runs each listener after the commit, and saves nothing after a rollback", async () => {
    const { db, events, outbox } = await open(make)
    const seen: HubEvent<"note.saved">[] = []
    installEventListeners({ audit: on("note.saved", (event) => { seen.push(event) }) })

    await expect(db.transaction(async (tx) => {
      await events.emit("note.saved", { note: "n1" }, { transaction: tx })
      throw new Error("abort")
    })).rejects.toThrow("abort")
    expect(seen).toEqual([])
    expect(await outbox.list({ namespace: eventsNamespace })).toEqual([])

    const emitted = await db.transaction(async (tx) => {
      const result = await events.emit("note.saved", { note: "n2" }, { transaction: tx })
      expect(seen).toEqual([])
      return result
    })
    expect(emitted).toEqual({ duplicate: false, id: expect.stringMatching(/^evt_[0-9a-f]{32}$/), listeners: ["audit"] })
    expect(seen).toEqual([expect.objectContaining({ attempt: 1, data: { note: "n2" }, id: emitted.id, listener: "audit", name: "note.saved" })])
  })

  it("keeps one event for two emits with the same key", async () => {
    const { db, events } = await open(make)
    const seen: string[] = []
    installEventListeners({ audit: on("note.saved", ({ id }) => { seen.push(id) }) })
    const first = await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { key: "n1", transaction: tx }))
    installEventListeners({ later: on("note.saved", ({ id }) => { seen.push(id) }) })
    const second = await db.transaction(async tx => await events.emit("note.saved", { note: "different" }, { key: "n1", transaction: tx }))
    expect(second).toMatchObject({ duplicate: true, id: first.id })
    expect(seen).toEqual([first.id])
    expect(await events.deliveries()).toHaveLength(1)
    expect(await events.sweep({ now: Date.now() + 8 * 86_400_000 })).toMatchObject({ pruned: 1 })
    const fresh = await events.emit("note.saved", { note: "different" }, { key: "n1" })
    expect(fresh).toMatchObject({ duplicate: false, listeners: ["later"] })
    expect(fresh.id).not.toBe(first.id)
    expect(seen).toEqual([first.id, fresh.id])
  })

  it("retries a failed listener alone, and does not run the others again", async () => {
    const { db, events } = await open(make)
    const runs: string[] = []
    let fail = true
    installEventListeners({
      "fails-once": on("note.saved", () => {
        runs.push("fails-once")
        if (fail) throw new Error("receiver down")
      }),
      "works": on("note.saved", () => { runs.push("works") }),
    })
    await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { transaction: tx }))
    expect(runs.sort()).toEqual(["fails-once", "works"])
    const deliveries = await events.deliveries()
    expect(deliveries.find(item => item.listener === "fails-once")).toMatchObject({ attempts: 1, lastError: expect.not.stringContaining("receiver down"), state: "pending" })
    expect(deliveries.find(item => item.listener === "works")).toMatchObject({ state: "sent" })
    expect(deliveries[0]).not.toHaveProperty("data")

    fail = false
    expect(await events.sweep({ now: later })).toMatchObject({ failed: 0, pending: 0, sent: 1 })
    expect(runs.sort()).toEqual(["fails-once", "fails-once", "works"])
    expect(await events.deliveries({ listener: "fails-once" })).toEqual([expect.objectContaining({ attempts: 2, state: "sent" })])
  })

  it("runs a delivery again after the process that claimed it stopped", async () => {
    const { db, events, outbox } = await open(make)
    const seen: number[] = []
    installEventListeners({ audit: on("note.saved", ({ attempt }) => { seen.push(attempt) }) })
    const event = { data: { note: "n1" }, emittedAt: Date.now(), id: "evt_crash", name: "note.saved" }
    await db.transaction(async tx => await outbox.stage(tx, { idempotencyKey: event.id, payload: event, topic: `${eventsNamespace}:audit` }, () => {}))
    expect(await outbox.claim({ namespace: eventsNamespace, now: later })).toHaveLength(1)

    expect(await events.sweep({ now: later + 1 })).toMatchObject({ sent: 0 })
    expect(seen).toEqual([])
    expect(await events.sweep({ now: later + 300_001 })).toMatchObject({ sent: 1 })
    expect(seen).toEqual([2])
  })

  it("backs off from the sweep clock after a failed retry", async () => {
    const { events } = await open(make)
    const attempts: number[] = []
    installEventListeners({ audit: on("note.saved", ({ attempt }) => {
      attempts.push(attempt)
      if (attempt < 3) throw new Error("receiver down")
    }) })
    await events.emit("note.saved", { note: "n1" })

    expect(await events.sweep({ now: later })).toMatchObject({ failed: 0, pending: 1, sent: 0 })
    expect(attempts).toEqual([1, 2])
    const [delivery] = await events.deliveries()
    expect(delivery?.state).toBe("pending")
    const next = delivery!.nextAttemptAt
    expect(next).toBeGreaterThan(later)
    expect(await events.sweep({ now: next - 1 })).toMatchObject({ pending: 0, sent: 0 })
    expect(await events.sweep({ now: next })).toMatchObject({ pending: 0, sent: 1 })
    expect(attempts).toEqual([1, 2, 3])
  })

  it("keeps an old event away from a listener that now takes a different event", async () => {
    const { db, events } = await open(make)
    installEventListeners({ audit: on("note.saved", () => {}) })
    await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { transaction: tx }))
    const [delivery] = await events.deliveries()
    const runs: string[] = []
    installEventListeners({ audit: on("forms.submit", ({ data }) => { runs.push(data.form) }) })
    await events.replay(delivery!.id)
    expect(runs).toEqual([])
    expect(await events.deliveries({ state: "pending" })).toMatchObject([{ listener: "audit", name: "note.saved" }])
    installEventListeners({ audit: on("note.saved", ({ data }) => { runs.push(data.note) }) })
    await events.sweep({ now: later })
    expect(runs).toEqual(["n1"])
  })

  it("replays one listener of an event with the same event id", async () => {
    const { db, events } = await open(make)
    const runs: [string, string][] = []
    installEventListeners({
      first: on("note.saved", ({ id }) => { runs.push(["first", id]) }),
      second: on("note.saved", ({ id }) => { runs.push(["second", id]) }),
    })
    const { id } = await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { key: "replay", transaction: tx }))
    runs.length = 0
    const delivery = (await events.deliveries({ listener: "second" }))[0]!
    const replayed = await events.replay(delivery.id)
    expect(replayed).toBeDefined()
    expect(replayed).not.toBe(delivery.id)
    expect(runs).toEqual([["second", id]])
    expect(await events.replay("missing")).toBeUndefined()
  })

  it("emits without a transaction", async () => {
    const { events } = await open(make)
    const seen: string[] = []
    installEventListeners({ audit: on("note.saved", ({ data }) => { seen.push(data.note) }) })
    expect(await events.emit("note.saved", { note: "n1" })).toMatchObject({ duplicate: false, listeners: ["audit"] })
    expect(seen).toEqual(["n1"])
    expect(await events.emit("forms.submit", { form: "contact", submission: "s1" })).toMatchObject({ listeners: [] })
  })

  it("keeps its messages away from the Queue sweep", async () => {
    const { db, events, outbox } = await open(make)
    installEventListeners({ audit: on("note.saved", () => { throw new Error("down") }) })
    await db.transaction(async (tx) => {
      await events.emit("note.saved", { note: "n1" }, { transaction: tx })
      await outbox.stage(tx, { payload: { job: 1 }, topic: "send-receipt" }, () => {})
    })
    expect((await outbox.claim({ now: later })).map(entry => entry.topic)).toEqual(["send-receipt"])
    expect((await outbox.list()).map(entry => entry.topic)).toEqual(["send-receipt"])
    const [delivery] = await outbox.list({ namespace: eventsNamespace })
    expect(await outbox.retry(delivery!.id)).toBe(false)
    expect(await outbox.prune(later)).toBe(0)
    expect(await outbox.list({ namespace: eventsNamespace })).toHaveLength(1)
  })

  it("leaves app-owned outbox topics alone", async () => {
    const { db, events, outbox } = await open(make)
    const { id } = await db.transaction(async tx => await outbox.stage(tx, { payload: null, topic: "events:notify" }, () => {}))
    expect(await events.deliveries()).toEqual([])
    expect(await events.sweep({ now: later })).toMatchObject({ sent: 0 })
    expect(await events.retry(id)).toBe(false)
    const [row] = await outbox.claim({ id, namespace: "events" })
    expect(row).toMatchObject({ attempts: 1 })
    await outbox.settle(row!, { now: 0 })
    expect(await events.replay(id)).toBeUndefined()
    expect(await events.sweep({ now: later })).toMatchObject({ pruned: 0 })
    expect(await outbox.list({ id, namespace: "events" })).toMatchObject([{ payload: null, state: "sent" }])
  })

  it("recovers orphan markers when delivery pruning fails after deleting rows", async () => {
    const { db, outbox } = await open(make)
    const events = createEvents(db, outbox)
    installEventListeners({ audit: on("note.saved", () => {}) })
    await events.emit("note.saved", { note: "n1" }, { key: "k1" })
    const now = Date.now()
    await events.sweep({ now })

    const prune = outbox.pruneSweep!
    outbox.pruneSweep = async (options) => {
      expect(await prune(options)).toBe(1)
      throw new Error("partial prune")
    }
    await expect(events.sweep({ now: now + 8 * 86_400_000 })).rejects.toThrow("partial prune")
    outbox.pruneSweep = prune
    expect(await events.sweep({ now: now + 9 * 86_400_000 })).toMatchObject({ pruned: 0 })
    expect(await outbox.list({ namespace: "vitehub-event-keys" })).toEqual([])
  })

  it("recovers markers left by a stopped worker within 60 prune cycles", async () => {
    const { db, outbox } = await open(make)
    const worker = createEvents(db, outbox)
    const survivor = createEvents(db, outbox)
    installEventListeners({ audit: on("note.saved", () => {}) })
    await worker.emit("note.saved", { note: "n1" }, { key: "k1" })
    const now = Date.now()
    await worker.sweep({ now })
    await survivor.sweep({ now })

    const prune = outbox.pruneSweep!
    outbox.pruneSweep = async (options) => {
      expect(await prune(options)).toBe(1)
      throw new Error("worker stopped")
    }
    const expired = now + 8 * 86_400_000
    await expect(worker.sweep({ now: expired })).rejects.toThrow("worker stopped")
    outbox.pruneSweep = prune
    expect(await outbox.list({ namespace: "vitehub-event-keys" })).toHaveLength(1)
    for (let cycle = 1; cycle <= 60; cycle++) {
      await survivor.sweep({ now: expired + cycle * 60_000 })
    }
    expect(await outbox.list({ namespace: "vitehub-event-keys" })).toEqual([])
  })

  it("cleans orphan markers on startup, skips idle pruneGroups cycles, and prunes targeted markers on active cycles", async () => {
    const { db, outbox } = await open(make)
    const calls: Array<readonly string[] | undefined> = []
    const originalPruneGroups = outbox.pruneGroups
    outbox.pruneGroups = async (topic, namespace, candidateIds) => {
      calls.push(candidateIds)
      return await originalPruneGroups(topic, namespace, candidateIds)
    }
    const events = createEvents(db, outbox)
    installEventListeners({ audit: on("note.saved", () => {}) })

    const emitted = await events.emit("note.saved", { note: "n1" }, { key: "k1" })
    const [delivery] = await events.deliveries({ event: emitted.id })
    await events.replay(delivery!.id)
    await db.transaction(async (tx) => {
      await outbox.stage(tx, { idempotencyKey: "hash-orphan", payload: null, topic: "vitehub-event-keys:key" }, () => {}, { id: "evt_orphan" })
      await outbox.stage(tx, { idempotencyKey: "hash-neighbor", payload: null, topic: "vitehub-event-keys:key" }, () => {}, { id: `${emitted.id}0` })
      await outbox.stage(tx, { idempotencyKey: `${emitted.id}0`, payload: { data: { note: "keep" }, emittedAt: Date.now() + 9 * 86_400_000, id: `${emitted.id}0`, name: "note.saved" }, topic: `${eventsNamespace}:audit` }, () => {})
    })
    const [neighborClaim] = await outbox.claim({ namespace: eventsNamespace })
    await outbox.settle(neighborClaim!, { now: Date.now() + 9 * 86_400_000 })

    const t0 = Date.now()
    expect(await events.sweep({ now: t0 })).toMatchObject({ pruned: 0 })
    expect(calls).toEqual([undefined])
    expect((await outbox.list({ namespace: "vitehub-event-keys" })).map(entry => entry.id).sort()).toEqual([emitted.id, `${emitted.id}0`].sort())

    expect(await events.sweep({ now: t0 + 120_000 })).toMatchObject({ pruned: 0 })
    expect(calls).toHaveLength(1)

    expect(await events.sweep({ now: t0 + 8 * 86_400_000 })).toMatchObject({ pruned: 2 })
    expect(calls).toHaveLength(2)
    expect(calls[1]).toContain(emitted.id)
    expect((await outbox.list({ namespace: "vitehub-event-keys" })).map(entry => entry.id)).toEqual([`${emitted.id}0`])

    const second = await events.emit("note.saved", { note: "n2" }, { key: "k2" })
    const failOnce = outbox.pruneGroups
    let shouldFail = true
    outbox.pruneGroups = async (topic, namespace, candidateIds) => {
      if (shouldFail) {
        shouldFail = false
        calls.push(candidateIds)
        throw new Error("transient failure")
      }
      return await failOnce(topic, namespace, candidateIds)
    }
    await expect(events.sweep({ now: t0 + 20 * 86_400_000 })).rejects.toThrow("transient failure")
    expect(calls).toHaveLength(3)
    expect(calls[2]).toContain(second.id)
    expect(await events.sweep({ now: t0 + 21 * 86_400_000 })).toMatchObject({ pruned: 0 })
    expect(calls).toHaveLength(4)
    expect(calls[3]).toBeUndefined()
    expect(await outbox.list({ namespace: "vitehub-event-keys" })).toEqual([])
  })

  it("lets ViteHub packages emit through the seam only when a listener takes the event", async () => {
    const { db, events } = await open(make)
    expect(hasHubEventListeners("forms.submit")).toBe(false)
    await emitHubEvent("forms.submit", { form: "contact", submission: "s1" })

    const seen: string[] = []
    installEventListeners({ "notify-team": on("forms.submit", ({ data }) => { seen.push(data.submission) }) })
    installEventsSeam(() => events)
    expect(hasHubEventListeners("forms.submit")).toBe(true)
    expect(hasHubEventListeners("blob.upload")).toBe(false)
    await db.transaction(async tx => await emitHubEvent("forms.submit", { form: "contact", submission: "s2" }, { transaction: tx }))
    expect(seen).toEqual(["s2"])
  })
})

describe.each(databases)("event deliveries on %s", (_, make) => {
  it("does not retry a failed delivery when another event is emitted", async () => {
    const { db, events } = await open(make)
    let runs = 0
    installEventListeners({ audit: on("note.saved", () => { runs++; throw new Error("down") }) })
    await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { transaction: tx }))
    expect(runs).toBe(1)
    await db.transaction(async tx => await events.emit("note.saved", { note: "n2" }, { transaction: tx }))
    expect(runs).toBe(2)
    expect((await events.deliveries()).map(item => item.attempts)).toEqual([1, 1])
  })

  it("keeps the message of a thrown error out of the deliveries", async () => {
    const { db, events } = await open(make)
    installEventListeners({ audit: on("note.saved", () => { throw new TypeError("token sk_live_secret") }) })
    await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { transaction: tx }))
    const [delivery] = await events.deliveries()
    expect(delivery?.lastError).toContain("TypeError")
    expect(JSON.stringify(delivery)).not.toContain("sk_live_secret")
  })

  it("fails a listener that runs too long, and retries it", async () => {
    const { db, outbox } = await open(make)
    const events = createEvents(db, outbox, { listenerTimeoutMs: 20 })
    installEventListeners({ slow: on("note.saved", async () => { await new Promise(resolve => setTimeout(resolve, 200)) }) })
    await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { transaction: tx }))
    expect(await events.deliveries()).toMatchObject([{ attempts: 1, lastError: expect.stringContaining("did not finish"), state: "pending" }])
  })

  it("does not replay a pending delivery", async () => {
    const { db, events } = await open(make)
    let runs = 0
    installEventListeners({ audit: on("note.saved", () => { runs++; throw new Error("down") }) })
    await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { transaction: tx }))
    const [pending] = await events.deliveries()
    expect(pending?.state).toBe("pending")
    expect(await events.replay(pending!.id)).toBeUndefined()
    expect(runs).toBe(1)
    expect(await events.deliveries()).toHaveLength(1)
  })

  it("filters deliveries by the exact event id before the limit", async () => {
    const { db, events } = await open(make)
    installEventListeners({ first: on("note.saved", () => {}), second: on("note.saved", () => {}) })
    const old = await db.transaction(async tx => await events.emit("note.saved", { note: "old" }, { transaction: tx }))
    for (const note of ["n1", "n2", "n3"]) await db.transaction(async tx => await events.emit("note.saved", { note }, { transaction: tx }))
    const [delivery] = await events.deliveries({ event: old.id, listener: "first" })
    await events.replay(delivery!.id)
    const found = await events.deliveries({ event: old.id, limit: 1 })
    expect(found).toHaveLength(1)
    expect(found[0]?.event).toBe(old.id)
    expect(await events.deliveries({ event: old.id })).toHaveLength(3)
    expect(await events.deliveries({ event: old.id.slice(0, -1) })).toEqual([])
    expect(await events.deliveries({ event: "evt_missing" })).toEqual([])
  })

  it("deletes failed deliveries after 30 days, and leaves the Queue rows alone", async () => {
    const { db, events, outbox } = await open(make)
    installEventListeners({ audit: on("note.saved", () => { throw new Error("down") }) })
    await db.transaction(async (tx) => {
      await events.emit("note.saved", { note: "n1" }, { transaction: tx })
      await outbox.stage(tx, { payload: { job: 1 }, topic: "send-receipt" }, () => {})
    })
    const [delivery] = await events.deliveries()
    let now = Date.now()
    for (let attempt = 1; attempt < 10; attempt++) {
      now += 3_700_000
      await events.sweep({ now })
    }
    expect((await events.deliveries())[0]).toMatchObject({ attempts: 10, state: "failed" })
    expect((await events.sweep({ now: delivery!.createdAt + 29 * 86_400_000 })).pruned).toBe(0)
    expect(await events.deliveries()).toHaveLength(1)
    expect((await events.sweep({ now: delivery!.createdAt + 31 * 86_400_000 })).pruned).toBe(1)
    expect(await events.deliveries()).toEqual([])
    expect(await outbox.list()).toHaveLength(1)
  })

  it("runs a package listener without a file, whatever the install order", async () => {
    const { db, events } = await open(make)
    const seen: string[] = []
    registerHubEventListener("@webhooks", { handler: ({ id, listener }) => { seen.push(`${listener}:${id}`) }, matches: name => name.startsWith("note.") })
    installEventListeners({})
    installEventListeners({ audit: on("note.saved", () => {}) })
    const { id, listeners } = await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { transaction: tx }))
    expect(listeners).toEqual(["@webhooks", "audit"])
    expect(seen).toEqual([`@webhooks:${id}`])
    expect(await events.emit("forms.submit", { form: "contact", submission: "s1" })).toMatchObject({ listeners: [] })
    expect(await events.deliveries({ listener: "@webhooks" })).toMatchObject([{ listener: "@webhooks", state: "sent" }])
  })

  it("stages a built-in event for a D1 batch, and stages nothing when Events are off", async () => {
    const { events } = await open(make)
    expect(await stageHubEvent("forms.submit", { form: "contact", submission: "s1" })).toEqual({ statements: [] })
    installEventsSeam(() => events)
    expect(await stageHubEvent("forms.submit", { form: "contact", submission: "s1" })).toEqual({ statements: [] })
    registerHubEventListener("@webhooks", { handler: () => {}, matches: name => name === "forms.submit" })
    expect((await stageHubEvent("forms.submit", { form: "contact", submission: "s1" })).statements).toHaveLength(1)
  })
})

describe("events in a D1 batch", () => {
  it("can stage after rowless D1 HTTP setup responses", async () => {
    const request: typeof fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { batch?: unknown[] }
      const count = Array.isArray(payload.batch) ? payload.batch.length : 1
      return Response.json({ success: true, result: Array.from({ length: count }, () => ({ success: true })) })
    }
    const db = createCloudflareD1HttpResolver({
      cloudflare: { databaseId: "notes-id", http: { authToken: "token", url: "https://d1.example.com/raw" } },
      name: "default",
    }, defineRelations({}), request)()
    const events = createEvents(db, createOutbox(db))
    installEventListeners({ audit: on("note.saved", () => {}) })
    expect((await events.stage("note.saved", { note: "original" }, { key: "key" })).statements).toHaveLength(2)
  })

  it("runs the listeners after the batch commits, and not after a failed batch", async () => {
    const { db, events, outbox, run } = await open(sqlite)
    const seen: string[] = []
    installEventListeners({ audit: on("note.saved", ({ data }) => { seen.push(data.note) }) })

    const raw = db as unknown as { run: (query: ReturnType<typeof sql>) => unknown }
    const failed = await events.stage("note.saved", { note: "n1" })
    await expect(db.batch!([raw.run(sql`INSERT INTO missing VALUES (1)`), ...failed.statements])).rejects.toThrow()
    expect(seen).toEqual([])
    expect(await outbox.list({ namespace: eventsNamespace })).toEqual([])

    const staged = await events.stage("note.saved", { note: "n2" })
    expect(staged.statements).toHaveLength(1)
    await db.batch!([raw.run(sql`INSERT INTO notes (title) VALUES ('n2')`), ...staged.statements])
    expect(seen).toEqual(["n2"])
    expect(await run(sql`SELECT title FROM notes`)).toEqual([{ title: "n2" }])
  })

  it("guards the whole listener set with a single key in the batch", async () => {
    const { db, events } = await open(sqlite)
    const seen: string[] = []
    installEventListeners({ first: on("note.saved", ({ data }) => { seen.push(data.note) }) })
    const first = await events.stage("note.saved", { note: "original" }, { key: "key" })
    installEventListeners({
      first: on("note.saved", ({ data }) => { seen.push(data.note) }),
      second: on("note.saved", ({ data }) => { seen.push(data.note) }),
    })
    const second = await events.stage("note.saved", { note: "replacement" }, { key: "key" })
    await db.batch!([...first.statements, ...second.statements])
    expect(seen).toEqual(["original"])
    expect(await events.deliveries()).toMatchObject([{ event: first.id, listener: "first" }])
    expect(await events.emit("note.saved", { note: "duplicate" }, { key: "key" })).toMatchObject({ duplicate: true, id: first.id })
  })
})

it("stages all listeners only when the previous SQLite write changed one row (#6874)", async () => {
  const { db, events, outbox, run } = await open(sqlite)
  const raw = db as unknown as { run: (query: ReturnType<typeof sql>) => unknown }
  const seen: string[] = []
  installEventListeners({
    first: on("forms.submit", ({ listener }) => { seen.push(listener) }),
    second: on("forms.submit", ({ listener }) => { seen.push(listener) }),
  })
  installEventsSeam(() => events, database => database === db)
  const stage = () => stageHubEvent("forms.submit", { form: "contact", submission: "s1" }, { key: "s1", database: db, ifChanged: true })
  const batch = async (write: ReturnType<typeof sql>) => db.batch!([raw.run(write), ...(await stage()).statements])
  await batch(sql`UPDATE notes SET title = 'sent' WHERE title = 'reserved' RETURNING title`)
  expect(seen).toEqual([])
  expect(await outbox.list({ namespace: "vitehub-event-keys" })).toEqual([])
  await run(sql`CREATE UNIQUE INDEX unique_title ON notes (title)`)
  await run(sql`INSERT INTO notes VALUES ('reserved')`)
  await expect(db.batch!([
    raw.run(sql`UPDATE notes SET title = 'sent' RETURNING title`),
    ...(await stage()).statements,
    raw.run(sql`INSERT INTO missing VALUES ('fail')`),
  ])).rejects.toThrow()
  expect(await run(sql`SELECT title FROM notes`)).toEqual([{ title: "reserved" }])
  expect(await events.deliveries()).toEqual([])
  await batch(sql`UPDATE notes SET title = 'sent' WHERE title = 'reserved' RETURNING title`)
  expect(seen.sort()).toEqual(["first", "second"])
  await events.sweep({ now: Date.now() + 8 * 86_400_000 })
  await batch(sql`INSERT INTO notes VALUES ('sent') ON CONFLICT DO NOTHING RETURNING title`)
  expect(await events.deliveries()).toEqual([])
  expect(await outbox.list({ namespace: "vitehub-event-keys" })).toEqual([])
})

it("batches claims and settles in sweep() with ordering and partial-failure isolation", async () => {
  const baseClient = createClient({ url: ":memory:" })
  let roundTrips = 0
  const instrumentedClient = new Proxy(baseClient, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      if ((prop === "execute" || prop === "batch") && typeof value === "function") {
        return (...args: unknown[]) => {
          roundTrips++
          return Reflect.apply(value, target, args)
        }
      }
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const config = { connection: { url: ":memory:" }, dialect: "sqlite", name: "default" } as RuntimeDrizzleDatabaseConfig
  const db = createDrizzleSqliteAdapter(config, {}, {
    libsql: { createClient: () => instrumentedClient, drizzle: createLibsqlDrizzle },
    missingConnection: "a URL",
    requireRemoteUrl: false,
  }) as unknown as TestDatabase
  const outbox = createOutbox(db)
  const events = createEvents(db, outbox)

  const seen: string[] = []
  installEventListeners({
    audit: on("note.saved", ({ data }) => {
      seen.push(data.note)
      if (data.note === "n5") throw new Error("boom")
    }),
  })
  const now = Date.now()
  await db.transaction(async (tx) => {
    for (let index = 0; index < 12; index++) {
      await outbox.stage(tx, {
        idempotencyKey: `evt_batch_${index}`,
        payload: { data: { note: `n${index}` }, emittedAt: now - 10_000 + index, id: `evt_batch_${index}`, name: "note.saved" },
        topic: `${eventsNamespace}:audit`,
      }, () => {}, { createdAt: now - 10_000 + index })
    }
  })

  roundTrips = 0
  const claim = outbox.claim
  const sizes: number[] = []
  outbox.claim = async (options) => {
    const entries = await claim(options)
    sizes.push(entries.length)
    return entries
  }
  const result = await events.sweep({ limit: 50, now: now + 1000 })
  expect(sizes).toEqual([9, 3])
  expect(result).toEqual({ failed: 0, pending: 1, pruned: 0, sent: 11 })
  expect(seen).toEqual(Array.from({ length: 12 }, (_, index) => `n${index}`))
  expect(roundTrips).toBeLessThanOrEqual(8)

  const deliveries = await events.deliveries()
  expect(deliveries.filter(item => item.state === "sent")).toHaveLength(11)
  expect(deliveries.filter(item => item.state === "pending")).toMatchObject([{ event: "evt_batch_5", attempts: 1, state: "pending" }])

  let pruneGroupsCalls = 0
  const originalPruneGroups = outbox.pruneGroups
  outbox.pruneGroups = async (markerTopic, deliveryNamespace, candidateIds) => {
    pruneGroupsCalls++
    return await originalPruneGroups(markerTopic, deliveryNamespace, candidateIds)
  }
  roundTrips = 0
  for (let index = 0; index < 5; index++) {
    expect(await events.sweep({ now: now + 10_000 + index * 1000 })).toMatchObject({ pruned: 0 })
  }
  expect(pruneGroupsCalls).toBe(0)
  expect(roundTrips).toBe(5)
  expect(await events.sweep({ now: now + 8 * 86_400_000 })).toMatchObject({ pruned: 11 })
  expect(pruneGroupsCalls).toBe(1)
  expect(await events.sweep({ now: now + 9 * 86_400_000 })).toMatchObject({ pruned: 0 })
  expect(pruneGroupsCalls).toBe(1)
  baseClient.close()
})
