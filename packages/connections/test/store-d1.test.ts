import { createDatabaseEnvStore } from "@vite-hub/env/database"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/d1"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest"

import { createDatabaseConnectionStore } from "../src/store.ts"
import { createTestRuntime, mailConnection } from "./helpers.ts"
import { activityEvent, createD1Worker, recordSqlitePrunes } from "./support/store.ts"

import type { EnvDatabase } from "@vite-hub/env/database"
import type { Miniflare } from "miniflare"
import type { ConnectionStore } from "../src/store.ts"

const encryptionKeys = [new Uint8Array(32).fill(3)]
const gmailEvent = (id: string, ageMs = 0) => activityEvent({ ageMs, id, key: "connection/gmail", operationId: id })

describe("Connections store on D1", () => {
  let worker: Miniflare
  let store: ConnectionStore
  beforeAll(async () => {
    worker = createD1Worker()
    store = createDatabaseConnectionStore({ db: drizzle(await worker.getD1Database("DB")), encryptionKeys })
  })
  afterAll(async () => { await worker?.dispose() })

  it("returns token replacements and keeps revision checks atomic", async () => {
    const key = "connection/gmail"
    const first = await store.secrets.replace({ key, value: "first-token", expectedRevision: null })
    expect(await store.secrets.read(key)).toMatchObject({ value: "first-token", revision: first.revision })
    const leases = await Promise.all(["one", "two"].map(owner => store.refreshLeases.claim({ name: "gmail", owner, revision: first.revision, now: 1000, expiresAt: 31000 })))
    onTestFinished(() => store.refreshLeases.release("gmail", leases[0] === "acquired" ? "one" : "two"))
    expect(leases.filter(result => result === "acquired")).toHaveLength(1)
    expect(leases.filter(result => result === "busy")).toHaveLength(1)
    const replacements = await Promise.allSettled(["second-token", "third-token"].map(value => store.secrets.replace({ key, value, expectedRevision: first.revision })))
    expect(replacements.filter(result => result.status === "fulfilled")).toHaveLength(1)
    expect(replacements.filter(result => result.status === "rejected")).toHaveLength(1)
    const current = await store.secrets.inspect(key)
    expect(current?.revision).not.toBe(first.revision)
    const metadata = { name: "gmail", scopes: ["mail.read"], status: "connected" as const, updatedAt: "2026-09-30T00:00:00Z" }
    expect(await store.state.putForToken(metadata, first.revision)).toBe(false)
    expect(await store.state.get("gmail")).toBeUndefined()
    expect(await store.state.putForToken(metadata, current!.revision)).toBe(true)
    expect(await store.state.get("gmail")).toEqual(metadata)
    await store.refreshLeases.release("gmail", "wrong-owner")
    expect(await store.refreshLeases.claim({ name: "gmail", owner: "other", revision: current!.revision, now: 32000, expiresAt: 62000 })).toBe("expired")
  })

  it("takes over an expired repeatable refresh and refuses its late token", async () => {
    const key = "connection/google"
    const { revision } = await store.secrets.replace({ key, value: "token", expectedRevision: null })
    const claim = (owner: string, now: number) => store.refreshLeases.claim({ name: "google", owner, revision, now, expiresAt: now + 30 })
    expect(await claim("repeatable:stopped", 0)).toBe("acquired")
    expect(await claim("early", 20)).toBe("busy")
    expect(await Promise.all([claim("next-0", 40), claim("next-1", 40)])).not.toContain("expired")
    await expect(store.secrets.replace({ key, value: "late-token", expectedRevision: revision })).rejects.toMatchObject({ code: "ENV_BRIDGE_CONFLICT" })
    expect(await store.secrets.read(key)).toMatchObject({ value: "token" })
  })

  it("consumes each pending authorization once through mutation RETURNING", async () => {
    const authorization = { actor: "user:admin", expiresAt: 10000, name: "mail", redirectUri: "https://app.example/callback", state: "state-1", verifier: "verifier-1" }
    await store.authorizations.put(authorization)
    const consumes = await Promise.all([store.authorizations.take(authorization.state), store.authorizations.take(authorization.state)])
    expect(consumes.filter(Boolean)).toEqual([authorization])
    expect(await store.authorizations.take(authorization.state)).toBeUndefined()
    await store.authorizations.put({ ...authorization, state: "expired" })
    const test = createTestRuntime(mailConnection(), store)
    await expect(test.runtime.complete({ actor: "user:owner", code: "code", state: "expired" })).rejects.toMatchObject({ code: "CONNECTIONS_AUTHORIZATION_EXPIRED" })
    expect(test.provider.calls).toEqual([])
    expect(await store.authorizations.take("expired")).toBeUndefined()
  })

  it("prunes activity with one D1 DELETE", async () => {
    const db = drizzle(await worker.getD1Database("DB"))
    const retained = createDatabaseConnectionStore({ activityRetention: { maxAge: "1m", maxRecords: 2 }, db, encryptionKeys })
    const other = createDatabaseEnvStore({ db, encryptionKeys, namespace: "default" })
    await other.access.append(gmailEvent("other-old", 120_000))
    await store.access.append(gmailEvent("old", 120_000))
    for (const id of ["one", "two", "three"]) await store.access.append(gmailEvent(id))
    await retained.access.append(gmailEvent("four"))
    const rows = await db.all<{ id: string, namespace: string }>(sql`SELECT id, namespace FROM vitehub_env_activity ORDER BY sequence`)
    expect(rows).toEqual([{ id: "other-old", namespace: "default" }, { id: "three", namespace: "connections" }, { id: "four", namespace: "connections" }])
  })

  it("prunes old activity past a malformed payload on D1", async () => {
    const db = drizzle(await worker.getD1Database("DB"))
    await db.run(sql`DELETE FROM vitehub_env_activity`)
    const retained = createDatabaseConnectionStore({ activityRetention: { maxAge: "1m", maxRecords: 10 }, db, encryptionKeys })
    await store.access.append(gmailEvent("old", 120_000))
    await store.access.append(gmailEvent("broken"))
    await db.run(sql`UPDATE vitehub_env_activity SET payload = '{' WHERE id = 'broken'`)
    await retained.access.append(gmailEvent("current"))
    const rows = await db.all<{ id: string }>(sql`SELECT id FROM vitehub_env_activity ORDER BY sequence`)
    expect(rows.map(row => row.id)).toEqual(["broken", "current"])
    const indexes = await db.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'vitehub_env_activity' AND sql IS NOT NULL ORDER BY name`)
    expect(indexes.map(index => index.name)).toEqual(["vitehub_connections_activity_sequence", "vitehub_connections_activity_time", "vitehub_env_activity_key"])
  })

  it("finds the events to prune through the Connections indexes on D1", async () => {
    const d1 = await worker.getD1Database("DB")
    const { prunes, recording } = recordSqlitePrunes(drizzle(d1))
    const random = vi.spyOn(Math, "random").mockReturnValue(0)
    onTestFinished(() => random.mockRestore())
    await createDatabaseConnectionStore({ db: recording, encryptionKeys }).access.append(gmailEvent("planned"))
    expect(prunes).toHaveLength(1)
    const plan = await d1.prepare(`EXPLAIN QUERY PLAN ${prunes[0]!.sql}`).bind(...prunes[0]!.params).all<{ detail: string }>()
    const details = plan.results.map(row => row.detail)
    expect(details.some(detail => detail.includes("vitehub_connections_activity_sequence"))).toBe(true)
    expect(details.some(detail => detail.includes("vitehub_connections_activity_time"))).toBe(true)
    expect(details.filter(detail => /^SCAN vitehub_env_activity\b/.test(detail))).toEqual([])
  })

  it("reads no kept activity on an event that skips the maxRecords cutoff", async () => {
    const d1 = await worker.getD1Database("DB")
    const db = drizzle(d1)
    await createDatabaseConnectionStore({ db, encryptionKeys }).access.append(gmailEvent("creates-tables"))
    await d1.prepare(`WITH RECURSIVE seed(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seed WHERE i < 10000)
      INSERT INTO vitehub_env_activity (namespace, key, id, payload) SELECT 'connections', 'connection/gmail', 'seed-' || i, json_object('timestamp', ?) FROM seed`).bind(new Date().toISOString()).run()
    const rowsRead: number[] = []
    const recording: EnvDatabase = {
      all: query => db.all(query),
      async run(query) {
        const result: unknown = await db.run(query)
        if (new SQLiteDialect().sqlToQuery(query).sql.startsWith("DELETE FROM vitehub_env_activity")) rowsRead.push(metaCount(result, "rows_read"))
        return result
      },
    }
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5)
    onTestFinished(() => random.mockRestore())
    await createDatabaseConnectionStore({ db: recording, encryptionKeys }).access.append(gmailEvent("skips-cutoff"))
    expect(rowsRead).toHaveLength(1)
    expect(rowsRead[0]).toBeGreaterThanOrEqual(0)
    expect(rowsRead[0]).toBeLessThan(10)
    await db.run(sql`DELETE FROM vitehub_env_activity`)
  })

  it("adds no index writes to the activity of other namespaces", async () => {
    const db = drizzle(await worker.getD1Database("DB"))
    const rowsWritten: number[] = []
    const recording: EnvDatabase = {
      all: query => db.all(query),
      async run(query) {
        const result: unknown = await db.run(query)
        if (new SQLiteDialect().sqlToQuery(query).sql.startsWith("INSERT INTO vitehub_env_activity")) rowsWritten.push(metaCount(result, "rows_written"))
        return result
      },
    }
    const other = createDatabaseEnvStore({ db: recording, encryptionKeys, namespace: "project:production" })
    const event = (id: string) => activityEvent({ id, key: "API_TOKEN", operationId: id })
    await createDatabaseConnectionStore({ db, encryptionKeys }).access.append(event("connections-event"))
    await other.access.append(event("with-connections-indexes"))
    await db.run(sql`DROP INDEX vitehub_connections_activity_sequence`)
    await db.run(sql`DROP INDEX vitehub_connections_activity_time`)
    await other.access.append(event("without-connections-indexes"))
    expect(rowsWritten[0]).toBeGreaterThan(0)
    expect(rowsWritten[0]).toBe(rowsWritten[1])
  })
})

function metaCount(result: unknown, name: "rows_read" | "rows_written"): number {
  if (typeof result !== "object" || result === null || !("meta" in result)) return -1
  const meta: unknown = result.meta
  if (typeof meta !== "object" || meta === null || !(name in meta)) return -1
  const value: unknown = Reflect.get(meta, name)
  return typeof value === "number" ? value : -1
}
