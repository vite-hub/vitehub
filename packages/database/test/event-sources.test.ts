import { createClient } from "@libsql/client"
import { defineRelations, sql } from "drizzle-orm"
import { afterEach, expect, it } from "vitest"
import { canStageHubEvent, emitHubEvent, installHubEventEmitter, stageHubEvent } from "@vite-hub/runtime/internal/hub-events"
import { db as deferred } from "@vite-hub/database/runtime/registry"

import { installEvents, on, useEvents } from "../src/events.ts"
import { createCloudflareD1HttpResolver } from "../src/runtime/d1-http.ts"
import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"
import { createLibsqlDrizzle } from "../src/runtime/libsql-drizzle.ts"
import { sharedRuntimeKey } from "../src/runtime/shared-runtime.ts"
import { shareRuntimeDatabases } from "../src/runtime/use-database.ts"

import type { EventBatchStatement } from "../src/events.ts"
import type { HubEventStaged } from "@vite-hub/runtime/internal/hub-events"
import type { RuntimeDrizzleDatabaseConfig } from "../src/types.ts"

function batchItems(staged: HubEventStaged) {
  return staged.statements as readonly EventBatchStatement[]
}

function sqlite(name: string) {
  const config = { connection: { url: ":memory:" }, dialect: "sqlite", name } as RuntimeDrizzleDatabaseConfig
  return createDrizzleSqliteAdapter(config, {}, { libsql: { createClient, drizzle: createLibsqlDrizzle }, missingConnection: "a URL", requireRemoteUrl: false })
}

function register(databases: Record<string, object>) {
  shareRuntimeDatabases(() => ({
    configured: new Set(Object.keys(databases)),
    databases: Object.fromEntries(Object.entries(databases).map(([name, db]) => [name, { db }])),
  }))
}

afterEach(() => {
  installHubEventEmitter(undefined)
  Reflect.deleteProperty(globalThis, sharedRuntimeKey)
})

it("recovers a committed write from a named Database before its next request (#6874)", async () => {
  const primary = sqlite("default")
  const source = sqlite("reviews")
  let connections = 0
  const unused = new Proxy({}, { get: () => { connections++; throw new Error("offline") } })
  register({ default: primary, reviews: source, unused })
  const seen: string[] = []
  const audit = on("comments.comment", ({ id }) => { seen.push(id) })
  installEvents({ audit })
  expect(canStageHubEvent("comments.comment", deferred)).toBe(true)
  expect(canStageHubEvent("comments.comment", source)).toBe(true)
  expect(canStageHubEvent("comments.comment", sqlite("external"))).toBe(false)
  const data = { thread: "t1", message: "m1" }
  const stage = () => stageHubEvent("comments.comment", data, { database: source, ifChanged: true, key: "m1" })
  await source.run(sql`CREATE TABLE comments (id TEXT PRIMARY KEY)`)
  const write = async (statement: ReturnType<typeof sql>) => {
    const statements = batchItems(await stage())
    for (const item of statements) Reflect.deleteProperty(item, Symbol.for("vitehub.database.batch-after-commit"))
    await source.batch([source.run(statement), ...statements])
  }
  await write(sql`UPDATE comments SET id = 'ignored' WHERE id = 'absent'`)
  await write(sql`INSERT INTO comments VALUES ('m1') RETURNING id`)
  expect(seen).toEqual([])
  expect(await useEvents().deliveries()).toEqual([])
  const [record] = await source.all<{ id: string }>(sql`SELECT id FROM vitehub_outbox`)
  expect(record).toBeDefined()
  register({ default: new Proxy(primary, {}), reviews: source, unused })
  installEvents({ audit, newer: on("comments.comment", () => { seen.push("newer") }) })
  const events = useEvents()
  await Promise.all([events.sweep(), events.sweep()])
  expect(seen).toEqual([record!.id])
  const deliveries = await events.deliveries()
  expect(deliveries).toMatchObject([{ listener: "audit", state: "sent", event: record!.id }])
  await source.run(sql`UPDATE vitehub_outbox SET state = 'pending', sent_at = null`)
  await events.sweep()
  expect(seen).toEqual([record!.id])
  expect(await events.deliveries()).toHaveLength(1)
  await events.replay(deliveries[0]!.id)
  expect(seen).toEqual([record!.id, record!.id])
  expect(connections).toBe(0)
})

it("relays a transaction only after commit and isolates broken or removed sources", async () => {
  const primary = sqlite("default")
  const source = sqlite("reviews")
  const retired = sqlite("retired")
  register({ default: primary, reviews: source, retired })
  const seen: string[] = []
  installEvents({ audit: on("auth.event", ({ data }) => { seen.push(data.type) }) })
  const commit = (database: typeof source, type: string, rollback = false) => database.transaction(async (transaction) => {
    await emitHubEvent("auth.event", { type }, { database, key: type, transaction })
    if (rollback) throw new Error("rollback")
  })
  await expect(commit(source, "abort", true)).rejects.toThrow("rollback")
  expect(seen).toEqual([])
  await commit(source, "created")
  await commit(source, "created")
  await commit(retired, "removed")
  expect(seen).toEqual(["created", "removed"])
  register({ default: primary, reviews: new Proxy({}, { get: () => { throw new Error("offline") } }) })
  await useEvents().sweep()
  expect(await useEvents().deliveries()).toHaveLength(2)
})

it("retries a failed transfer without retrying its business write or changing its time", async () => {
  const primary = sqlite("default")
  const source = sqlite("sales")
  register({ default: primary, sales: source })
  const seen: { id: string, emittedAt: number, attempt: number }[] = []
  installEvents({ audit: on("forms.submit", ({ id, emittedAt, attempt }) => { seen.push({ id, emittedAt, attempt }) }) })
  const data = { form: "contact", submission: "s1" }
  const staged = await stageHubEvent("forms.submit", data, { database: source, ifChanged: true, key: "s1" })
  await primary.run(sql`CREATE TRIGGER reject_deliveries BEFORE INSERT ON vitehub_outbox
    WHEN NEW.topic = 'vitehub-events:audit' BEGIN SELECT RAISE(ABORT, 'temporarily offline'); END`)
  await source.run(sql`CREATE TABLE forms (id TEXT PRIMARY KEY)`)
  await source.batch([source.run(sql`INSERT INTO forms VALUES ('s1')`), ...batchItems(staged)])
  expect(await source.all(sql`SELECT id FROM forms`)).toEqual([{ id: "s1" }])
  expect(await useEvents().deliveries()).toEqual([])
  expect(await primary.all(sql`SELECT id FROM vitehub_outbox WHERE topic = 'vitehub-event-keys:key'`)).toEqual([])
  const [pending] = await source.all<{ id: string, at: number, next: number }>(sql`SELECT id, json_extract(payload, '$.event.emittedAt') AS at, next_attempt_at AS next FROM vitehub_outbox WHERE state = 'pending'`)
  await primary.run(sql`DROP TRIGGER reject_deliveries`)
  register({ default: new Proxy(primary, {}), sales: source })
  await useEvents().sweep({ now: pending!.next - 1 })
  expect(seen).toEqual([])
  expect(await useEvents().sweep({ now: pending!.next })).toMatchObject({ sent: 1 })
  expect(seen).toEqual([{ id: pending!.id, emittedAt: pending!.at, attempt: 1 }])
  expect(await source.all(sql`SELECT state, attempts FROM vitehub_outbox`)).toEqual([{ state: "sent", attempts: 2 }])
})

it("guards and resumes D1 HTTP batches with one source registration on the Default Database", async () => {
  function d1(name: string) {
    const client = createClient({ url: ":memory:" })
    const request: typeof fetch = async (_, init) => {
      type Query = { sql: string, params: (string | number | null)[] }
      const body = JSON.parse(String(init?.body)) as Query | { batch: Query[] }
      const results = await client.batch(("batch" in body ? body.batch : [body]).map(({ sql, params }) => ({ sql, args: params })))
      return Response.json({ success: true, result: results.map(({ columns, rows }) => ({
        success: true, results: { columns, rows: rows.map(row => Array.from(row)) },
      })) })
    }
    const db = createCloudflareD1HttpResolver({
      cloudflare: { databaseId: name, http: { authToken: "token", url: "https://d1.example.com/raw" } },
      name,
    }, defineRelations({}), request)()
    return { client, db }
  }

  const primary = d1("default")
  const source = d1("comments")
  try {
    const seen: string[] = []
    installEvents({ audit: on("comments.comment", ({ data }) => { seen.push(data.message) }) })
    await source.db.run(sql`CREATE TABLE messages (id TEXT PRIMARY KEY)`)
    for (const id of ["m1", "m2"]) {
      register({ default: new Proxy(primary.db, {}), comments: source.db })
      const stage = () => stageHubEvent("comments.comment", { thread: "1", message: id }, { database: source.db, ifChanged: true, key: id })
      await source.db.batch([source.db.run(sql`UPDATE messages SET id = 'ignored' WHERE id = 'absent'`), ...batchItems(await stage())])
      expect(await source.db.all(sql`SELECT id FROM vitehub_outbox WHERE state = 'pending'`)).toEqual([])
      await source.db.batch([source.db.run(sql`INSERT INTO messages VALUES (${id}) RETURNING id`), ...batchItems(await stage())])
      await useEvents().sweep()
    }
    expect(seen).toEqual(["m1", "m2"])
    expect(await primary.db.all(sql`SELECT id FROM vitehub_outbox WHERE topic = 'vitehub-event-sources:database'`)).toHaveLength(1)
  }
  finally {
    primary.client.close()
    source.client.close()
  }
})
