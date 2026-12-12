import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { emitHubEvent, hasHubEventListeners, installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"

import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"
import { createEvents, installEventListeners, installEventsSeam, on } from "../src/runtime/events.ts"
import { createLibsqlDrizzle } from "../src/runtime/libsql-drizzle.ts"
import { createOutbox } from "../src/runtime/outbox.ts"
import { trackPostgresTransactionScopes } from "../src/runtime/postgres-transaction.ts"

import type { HubEvent } from "../src/runtime/events.ts"
import type { RuntimeDrizzleDatabaseConfig } from "../src/types.ts"

declare module "../src/events.ts" {
  interface HubEvents {
    "note.saved": { note: string }
  }
}

interface TestDatabase {
  all?: (query: ReturnType<typeof sql>) => Promise<unknown>
  batch?: (statements: readonly unknown[]) => Promise<unknown>
  execute?: (query: ReturnType<typeof sql>) => Promise<unknown>
  transaction: <T>(callback: (tx: object) => Promise<T>) => Promise<T>
}

const pglite = new PGlite()
const url = process.env.VITEHUB_TEST_POSTGRES_URL
const server = url ? postgres(url, { onnotice: () => {} }) : undefined
afterAll(async () => {
  await pglite.close()
  await server?.end()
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
  const run = (query: ReturnType<typeof sql>) => db.execute ? db.execute(query) : db.all!(query)
  await run(sql`DROP TABLE IF EXISTS vitehub_outbox`)
  await run(sql`DROP TABLE IF EXISTS notes`)
  await run(sql`CREATE TABLE notes (title TEXT NOT NULL)`)
  const outbox = createOutbox(db as never)
  return { db, events: createEvents(db, outbox), outbox, run }
}

const later = Date.now() + 3_600_000

beforeEach(() => {
  installEventListeners({})
  installHubEventEmitter(undefined)
})

describe.each(databases)("events on %s", (_, make) => {
  it("runs each listener after the commit, and saves nothing after a rollback", async () => {
    const { db, events, outbox } = await open(make)
    const seen: HubEvent<"note.saved">[] = []
    installEventListeners({ audit: on("note.saved", (event) => { seen.push(event) }) })

    await expect(db.transaction(async (tx) => {
      await events.emit("note.saved", { note: "n1" }, { transaction: tx })
      throw new Error("abort")
    })).rejects.toThrow("abort")
    expect(seen).toEqual([])
    expect(await outbox.list({ namespace: "events" })).toEqual([])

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
    const second = await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { key: "n1", transaction: tx }))
    expect(second).toEqual({ ...first, duplicate: true })
    expect(seen).toEqual([first.id])
    expect(await events.deliveries()).toHaveLength(1)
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
    expect(deliveries.find(item => item.listener === "fails-once")).toMatchObject({ attempts: 1, lastError: "receiver down", state: "pending" })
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
    await db.transaction(async tx => await outbox.stage(tx, { idempotencyKey: event.id, payload: event, topic: "events:audit" }, () => {}))
    expect(await outbox.claim({ namespace: "events", now: later })).toHaveLength(1)

    expect(await events.sweep({ now: later + 1 })).toMatchObject({ sent: 0 })
    expect(seen).toEqual([])
    expect(await events.sweep({ now: later + 300_001 })).toMatchObject({ sent: 1 })
    expect(seen).toEqual([2])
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
    const { id } = await db.transaction(async tx => await events.emit("note.saved", { note: "n1" }, { transaction: tx }))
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
    const [delivery] = await outbox.list({ namespace: "events" })
    expect(await outbox.retry(delivery!.id)).toBe(false)
    expect(await outbox.prune(later)).toBe(0)
    expect(await outbox.list({ namespace: "events" })).toHaveLength(1)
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

describe("events in a D1 batch", () => {
  it("runs the listeners after the batch commits, and not after a failed batch", async () => {
    const { db, events, outbox, run } = await open(sqlite)
    const seen: string[] = []
    installEventListeners({ audit: on("note.saved", ({ data }) => { seen.push(data.note) }) })

    const raw = db as unknown as { run: (query: ReturnType<typeof sql>) => unknown }
    const failed = await events.stage("note.saved", { note: "n1" })
    await expect(db.batch!([raw.run(sql`INSERT INTO missing VALUES (1)`), ...failed.statements])).rejects.toThrow()
    expect(seen).toEqual([])
    expect(await outbox.list({ namespace: "events" })).toEqual([])

    const staged = await events.stage("note.saved", { note: "n2" })
    expect(staged.statements).toHaveLength(1)
    await db.batch!([raw.run(sql`INSERT INTO notes (title) VALUES ('n2')`), ...staged.statements])
    expect(seen).toEqual(["n2"])
    expect(await run(sql`SELECT title FROM notes`)).toEqual([{ title: "n2" }])
  })
})
