import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/d1"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, expect, it } from "vitest"
import { appendAuthEvent, createDatabaseAuthEventStore } from "../src/events.ts"
import { recordSignUp } from "./event-helpers.ts"
import type { AuthEventStore } from "../src/events.ts"

let worker: Miniflare
let store: AuthEventStore
beforeAll(async () => {
  worker = new Miniflare({ host: "127.0.0.1", port: 17843, compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('auth events test') } }" })
  store = createDatabaseAuthEventStore({ db: drizzle(await worker.getD1Database("DB")), retention: { maxRecords: 3 } })
})
afterAll(async () => { await worker?.dispose() })

it("records, filters, paginates, aggregates and prunes on real local D1", async () => {
  const time = new Date().toISOString()
  for (const id of ["a", "b", "c", "d"]) await store.append({ id, time, type: "user.signed_in", actor: "user:u1", userId: "u1", metadata: { method: "email-password" } })
  const first = await store.list({ actor: "user:u1", userId: "u1", type: "user.signed_in", limit: 2 })
  expect(first.events.map(event => event.id)).toEqual(["d", "c"])
  expect((await store.list({ cursor: first.nextCursor })).events.map(event => event.id)).toEqual(["b"])
  const window = { from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() }
  expect((await store.aggregate(window)).totals).toEqual({ signUps: 0, signIns: 3, activeUsers: 1, methods: { "email-password": 3 } })
  const restarted = createDatabaseAuthEventStore({ db: drizzle(await worker.getD1Database("DB")) })
  expect((await restarted.list()).events).toHaveLength(3)
  expect((await restarted.list({ type: ["user.signed_in", "user.banned"], limit: 2 })).events.map(event => event.id)).toEqual(["d", "c"])
})

it("keeps D1 aggregates consistent when a write follows the first read", async () => {
  const db = drizzle(await worker.getD1Database("DB"))
  const all = db.all.bind(db)
  let reads = 0
  const concurrent: AuthEventStore = createDatabaseAuthEventStore({ db: {
    run: query => db.run(query),
    async all(query) {
      const rows = await all(query)
      if (++reads === 1) await concurrent.append({ ...event, id: "during", userId: "u2" })
      return rows
    },
  }, retention: false })
  const event = { id: "before", time: "2025-01-01T12:00:00.000Z", type: "user.signed_in" as const, actor: "user:u1" as const, userId: "u1", metadata: { method: "email-password" } }
  await concurrent.append(event)
  const window = { from: "2025-01-01T00:00:00.000Z", to: "2025-01-02T00:00:00.000Z" }
  const result = await concurrent.aggregate(window)
  expect(result.totals).toEqual({ signUps: 0, signIns: 1, activeUsers: 1, methods: { "email-password": 1 } })
  expect(result.days[0]?.methods).toEqual(result.totals.methods)
  expect(reads).toBe(1)
  expect((await concurrent.aggregate(window)).totals.signIns).toBe(2)
})

it("stores the auth event and its guarded delivery in the same D1 batch", async ({ onTestFinished }) => {
  const db = drizzle(await worker.getD1Database("DB"))
  const audit = createDatabaseAuthEventStore({ db, retention: false })
  await db.run(sql`CREATE TABLE deliveries (id TEXT, data TEXT)`)
  const callbacks: string[] = []
  const emitted: unknown[] = []
  installHubEventEmitter({
    listens: name => name === "auth.event",
    ownsDatabase: value => value === db,
    stage: async (_name, data, options) => {
      expect(options.database).toBe(db)
      expect(options.ifChanged).toBe(true)
      return { statements: [db.run(sql`INSERT INTO deliveries SELECT ${options.key}, ${JSON.stringify(data)} WHERE changes() = 1`)] }
    },
    emit: async (_name, data) => { emitted.push(data) },
  })
  onTestFinished(() => installHubEventEmitter(undefined))
  await recordSignUp({ store: audit, onEvent: event => { callbacks.push(event.id) } })
  const { events: [first] } = await audit.list({ type: "user.signed_up" })
  expect(callbacks).toEqual([first!.id])
  await appendAuthEvent(audit, first!)
  await audit.append({ ...first!, id: "manual" })
  const reopened = drizzle(await worker.getD1Database("DB"))
  expect(await reopened.all(sql`SELECT id, data FROM deliveries`)).toEqual([{ id: first!.id, data: JSON.stringify({ type: "user.signed_up", user: "user-1" }) }])
  expect(emitted).toEqual([])
})

it("does not emit through Default after a named audit batch loses its acknowledgement", async ({ onTestFinished }) => {
  const db = drizzle(await worker.getD1Database("DB"))
  const audit = createDatabaseAuthEventStore({ db, retention: false })
  await db.run(sql`CREATE TABLE named_deliveries (id TEXT)`)
  const batch = db.batch.bind(db)
  db.batch = async (queries) => {
    await batch(queries)
    throw new Error("lost acknowledgement after commit")
  }
  const callbacks: string[] = []
  const emitted: unknown[] = []
  installHubEventEmitter({
    listens: name => name === "auth.event",
    ownsDatabase: value => value === db,
    stage: async (_name, _data, { key }) => ({ statements: [db.run(sql`INSERT INTO named_deliveries SELECT ${key} WHERE changes() = 1`)] }),
    emit: async (_name, _data, { key }) => { emitted.push(key) },
  })
  onTestFinished(() => installHubEventEmitter(undefined))
  await recordSignUp({ store: audit, onEvent: event => { callbacks.push(event.id) } })
  expect(callbacks).toHaveLength(1)
  expect(await db.all(sql`SELECT id FROM named_deliveries JOIN vitehub_auth_events USING (id)`)).toEqual([{ id: callbacks[0] }])
  expect(emitted).toEqual([])
})

it("batches cold-start DDL into one D1 batch round-trip", async () => {
  const d1 = await worker.getD1Database("DB")
  const db = drizzle(d1)
  const origBatch = db.batch.bind(db)
  const origD1Prepare = d1.prepare.bind(d1)
  let batchCalls = 0
  let batchSize = 0
  let standaloneDdlRuns = 0
  d1.prepare = ((query: string) => {
    const stmt = origD1Prepare(query)
    const origStmtRun = stmt.run.bind(stmt)
    stmt.run = () => {
      if (/^\s*CREATE\b/i.test(query)) standaloneDdlRuns++
      return origStmtRun()
    }
    return stmt
  }) as typeof d1.prepare
  const instrumented = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return (queries: Parameters<typeof db.batch>[0]) => {
          batchCalls++
          batchSize = queries.length
          return origBatch(queries)
        }
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  const coldStore = createDatabaseAuthEventStore({ db: instrumented, retention: { maxRecords: 3 } })
  await coldStore.list({ limit: 2 })
  expect(batchCalls).toBe(1)
  expect(batchSize).toBe(5)
  expect(standaloneDdlRuns).toBe(0)
})
