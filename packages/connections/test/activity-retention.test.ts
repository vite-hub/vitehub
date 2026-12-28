import { createDatabaseEnvStore } from "@vite-hub/env/database"
import { sql } from "drizzle-orm"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createDatabaseConnectionStore } from "../src/store.ts"
import { connect, createTestRuntime, mailConnection } from "./helpers.ts"
import { activityEvent, openSqliteStore, recordSqlitePrunes } from "./support/store.ts"

import type { EnvDatabase } from "@vite-hub/env/database"
import type { ConnectionActivityRetention } from "../src/types.ts"

const encryptionKeys = [new Uint8Array(32).fill(4)]
const day = 24 * 60 * 60 * 1000

afterEach(() => {
  vi.restoreAllMocks()
})

function setup(activityRetention?: ConnectionActivityRetention | false) {
  return openSqliteStore({ activityRetention, encryptionKeys })
}

async function ids(db: ReturnType<typeof setup>["db"], namespace = "connections"): Promise<string[]> {
  const rows = await db.all<{ id: string }>(sql`SELECT id FROM vitehub_env_activity WHERE namespace = ${namespace} ORDER BY sequence`)
  return rows.map(row => row.id)
}

describe("Connection activity retention", () => {
  it("drops events older than 14 days by default", async () => {
    const { db, store } = setup()
    const envStore = createDatabaseEnvStore({ db, encryptionKeys, namespace: "connections" })
    const old = activityEvent({ ageMs: 15 * day })
    const recent = activityEvent({ ageMs: 13 * day })
    await envStore.access.append(old)
    await envStore.access.append(recent)
    const current = activityEvent()
    await store.access.append(current)
    expect(await ids(db)).toEqual([recent.id, current.id])
  })

  it("keeps the newest maxRecords events", async () => {
    const { db, store } = setup({ maxRecords: 2 })
    const envStore = createDatabaseEnvStore({ db, encryptionKeys, namespace: "connections" })
    const events = [activityEvent(), activityEvent(), activityEvent()]
    for (const item of events) await envStore.access.append(item)
    const current = activityEvent()
    await store.access.append(current)
    expect(await ids(db)).toEqual([events[2]!.id, current.id])
  })

  it("drops events older than maxAge", async () => {
    const { db, store } = setup({ maxAge: "1m" })
    const envStore = createDatabaseEnvStore({ db, encryptionKeys, namespace: "connections" })
    await envStore.access.append(activityEvent({ ageMs: 120_000 }))
    const recent = activityEvent({ ageMs: 30_000 })
    await envStore.access.append(recent)
    const current = activityEvent()
    await store.access.append(current)
    expect(await ids(db)).toEqual([recent.id, current.id])
  })

  it("keeps all activity when retention is false", async () => {
    const { db, store } = setup(false)
    const old = activityEvent({ ageMs: 365 * day })
    await store.access.append(old)
    const current = activityEvent()
    await store.access.append(current)
    expect(await ids(db)).toEqual([old.id, current.id])
  })

  it.each<ConnectionActivityRetention>([{ maxRecords: 0 }, { maxRecords: 2.5 }, { maxAge: "0s" }])("rejects %j", (activityRetention) => {
    expect(() => setup(activityRetention)).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_CONFIG", fix: expect.stringContaining('activityRetention: { maxAge: "14d", maxRecords: 10_000 }'), message: expect.stringMatching(/activityRetention\.max(Age|Records) must be positive/) }))
  })

  it.each<[unknown, string]>([[60_000, '"1m"'], [-1, "one unit"], [Number.NaN, "one unit"]])("rejects the maxAge %j with RUNTIME_DURATION_INVALID", (maxAge, fix) => {
    const activityRetention = { maxAge } as ConnectionActivityRetention
    expect(() => setup(activityRetention)).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID", fix: expect.stringContaining(fix) }))
  })

  it("rejects the legacy age limit before the store can prune activity", () => {
    const activityRetention = { maxAgeMs: 30 * day } as unknown as ConnectionActivityRetention
    expect(() => setup(activityRetention)).toThrow(expect.objectContaining({
      code: "CONNECTIONS_INVALID_CONFIG",
      fix: expect.stringContaining('maxAge: "30d"'),
    }))
  })

  it("runs one age prune for concurrent completions and still samples count prunes", async () => {
    const { db } = setup(false)
    const { recording, prunes } = recordSqlitePrunes(db)
    const store = createDatabaseConnectionStore({ db: recording, encryptionKeys })
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5)
    await Promise.all(Array.from({ length: 5 }, () => store.access.append(activityEvent())))
    expect(prunes).toHaveLength(1)
    random.mockReturnValue(0)
    await Promise.all([store.access.append(activityEvent()), store.access.append(activityEvent())])
    expect(prunes).toHaveLength(3)
  })

  it("prunes after every event", async () => {
    const { db, store } = setup({ maxRecords: 1 })
    await store.access.append(activityEvent())
    expect(await ids(db)).toHaveLength(1)
    for (let index = 0; index < 99; index += 1) {
      await store.access.append(activityEvent())
      expect(await ids(db)).toHaveLength(1)
    }
  })

  it("prunes the activity that provider requests write", async () => {
    const { db, store } = setup({ maxRecords: 1 })
    const test = createTestRuntime(mailConnection(), store)
    test.now.value = Date.now()
    await connect(test)
    const client = test.runtime.client("mail", {})
    await client.call("mail.labels.list", { userId: "me" })
    expect(await ids(db)).toHaveLength(1)
    for (let index = 0; index < 150; index += 1) await client.call("mail.labels.list", { userId: "me" })
    expect((await ids(db)).length).toBe(1)
  })

  it("logs a warning and keeps the event when pruning fails", async () => {
    const { db } = setup(false)
    const dialect = new SQLiteDialect()
    const failingPrune: EnvDatabase = {
      all: query => db.all(query),
      run: query => dialect.sqlToQuery(query).sql.startsWith("DELETE FROM vitehub_env_activity") ? Promise.reject(new Error("database is locked")) : db.run(query),
    }
    const store = createDatabaseConnectionStore({ db: failingPrune, encryptionKeys })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const current = activityEvent()
    await expect(store.access.append(current)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("could not prune old activity"), expect.objectContaining({ message: "database is locked" }))
    expect(await ids(db)).toEqual([current.id])
  })

  it("prunes old events around a malformed payload and keeps the payload until the count cap drops it", async () => {
    const { db, store } = setup({ maxAge: "1m", maxRecords: 3 })
    const envStore = createDatabaseEnvStore({ db, encryptionKeys, namespace: "connections" })
    const old = activityEvent({ ageMs: 120_000 })
    const broken = activityEvent()
    await envStore.access.append(old)
    await envStore.access.append(broken)
    await db.run(sql`UPDATE vitehub_env_activity SET payload = '{' WHERE id = ${broken.id}`)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const current = activityEvent()
    await store.access.append(current)
    expect(warn).not.toHaveBeenCalled()
    expect(await ids(db)).toEqual([broken.id, current.id])
    const later = [activityEvent(), activityEvent()]
    for (const item of later) await store.access.append(item)
    expect(await ids(db)).toEqual([current.id, ...later.map(item => item.id)])
  })

  it("prunes an event written after a newer one by its own timestamp", async () => {
    const { db, store } = setup({ maxAge: "1m" })
    const envStore = createDatabaseEnvStore({ db, encryptionKeys, namespace: "connections" })
    const live = activityEvent()
    await envStore.access.append(live)
    await envStore.access.append(activityEvent({ ageMs: 120_000 }))
    const current = activityEvent()
    await store.access.append(current)
    expect(await ids(db)).toEqual([live.id, current.id])
  })

  it.each([[true, 0.0099], [false, 0.01]])("finds the events to prune through indexes, with the maxRecords cutoff: %s", async (count, random) => {
    const { db } = setup()
    const { prunes, recording } = recordSqlitePrunes(db)
    vi.spyOn(Math, "random").mockReturnValue(random)
    await createDatabaseConnectionStore({ db: recording, encryptionKeys }).access.append(activityEvent())
    expect(prunes).toHaveLength(1)
    expect(prunes[0]!.sql.includes("OFFSET")).toBe(count)
    const plan = await db.$client.execute({ args: prunes[0]!.params as Array<string | number>, sql: `EXPLAIN QUERY PLAN ${prunes[0]!.sql}` })
    const details = plan.rows.map(row => String(row.detail))
    expect(details.some(detail => detail.includes("vitehub_connections_activity_sequence"))).toBe(count)
    expect(details.some(detail => detail.includes("vitehub_connections_activity_time"))).toBe(true)
    expect(details.filter(detail => /^SCAN vitehub_env_activity\b/.test(detail))).toEqual([])
  })

  it("applies maxRecords above 100 on the event that reads the cutoff", async () => {
    const { db, store } = setup({ maxRecords: 101 })
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5)
    const events = Array.from({ length: 150 }, () => activityEvent())
    for (const item of events) await store.access.append(item)
    expect(await ids(db)).toHaveLength(150)
    random.mockReturnValue(0.49)
    const current = activityEvent()
    await store.access.append(current)
    expect(await ids(db)).toEqual([...events.slice(-100).map(item => item.id), current.id])
  })

  it("never deletes activity of other namespaces", async () => {
    const { db, store } = setup({ maxAge: "1ms", maxRecords: 1 })
    const other = createDatabaseEnvStore({ db, encryptionKeys, namespace: "default" })
    const otherEvents = [activityEvent({ ageMs: 365 * day }), activityEvent(), activityEvent()]
    for (const item of otherEvents) await other.access.append(item)
    await store.access.append(activityEvent())
    expect(await ids(db, "default")).toEqual(otherEvents.map(item => item.id))
  })

  it("throttles maxAge pruning to once per minute while still retrying after a failed prune", async () => {
    const { db } = setup(false)
    let now = Date.now()
    vi.spyOn(Date, "now").mockImplementation(() => now)
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    let failNextDelete = true
    const dialect = new SQLiteDialect()
    const prunes: string[] = []
    const recording: EnvDatabase = {
      all: query => db.all(query),
      run(query) {
        const built = dialect.sqlToQuery(query)
        if (built.sql.startsWith("DELETE FROM vitehub_env_activity")) {
          prunes.push(built.sql)
          if (failNextDelete) {
            failNextDelete = false
            return Promise.reject(new Error("transient lock"))
          }
        }
        return db.run(query)
      },
    }
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const store = createDatabaseConnectionStore({ db: recording, encryptionKeys })
    await store.access.append(activityEvent())
    expect(prunes).toHaveLength(1)
    await store.access.append(activityEvent())
    expect(prunes).toHaveLength(2)
    for (let index = 0; index < 10; index += 1) {
      now += 1_000
      await store.access.append(activityEvent())
    }
    expect(prunes).toHaveLength(2)
    now += 60_000
    await store.access.append(activityEvent())
    expect(prunes).toHaveLength(3)
  })

  it("bounds each prune DELETE to 500 rows", async () => {
    const { db, store } = setup({ maxAge: "14d", maxRecords: 10_000 })
    let now = Date.now()
    vi.spyOn(Date, "now").mockImplementation(() => now)
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    await store.access.append(activityEvent({ id: "bootstrap" }))
    await db.run(sql`DELETE FROM vitehub_env_activity`)
    const expiredTs = new Date(now - 20 * day).toISOString()
    await db.run(sql`WITH RECURSIVE seed(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seed WHERE i < 1200)
      INSERT INTO vitehub_env_activity (namespace, key, id, payload)
      SELECT 'connections', 'connection/mail', 'expired-' || i, json_object('timestamp', ${expiredTs}) FROM seed`)
    now += 60_000
    await store.access.append(activityEvent({ id: "fresh-1", timestamp: new Date(now).toISOString() }))
    expect(await ids(db)).toHaveLength(701)
    now += 60_000
    await store.access.append(activityEvent({ id: "fresh-2", timestamp: new Date(now).toISOString() }))
    expect(await ids(db)).toHaveLength(202)
    now += 60_000
    await store.access.append(activityEvent({ id: "fresh-3", timestamp: new Date(now).toISOString() }))
    expect(await ids(db)).toEqual(["fresh-1", "fresh-2", "fresh-3"])
  })

  it("runs sampled maxRecords prunes without bypassing or resetting the maxAge cooldown", async () => {
    const { db } = setup(false)
    let now = Date.now()
    vi.spyOn(Date, "now").mockImplementation(() => now)
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5)
    const { prunes, recording } = recordSqlitePrunes(db)
    const envStore = createDatabaseEnvStore({ db, encryptionKeys, namespace: "connections" })
    const store = createDatabaseConnectionStore({ activityRetention: { maxAge: "14d", maxRecords: 101 }, db: recording, encryptionKeys })

    const first = activityEvent({ timestamp: new Date(now).toISOString() })
    await store.access.append(first)
    expect(prunes).toHaveLength(1)
    expect(prunes[0]!.sql).toContain("json_extract")
    expect(prunes[0]!.sql).not.toContain("OFFSET")

    const expired = activityEvent({ timestamp: new Date(now - 20 * day).toISOString() })
    await envStore.access.append(expired)
    now += 30_000
    random.mockReturnValue(0.49)
    const second = activityEvent({ timestamp: new Date(now).toISOString() })
    await store.access.append(second)
    expect(prunes).toHaveLength(2)
    expect(prunes[1]!.sql).toContain("OFFSET")
    expect(prunes[1]!.sql).not.toContain("json_extract")
    expect(await ids(db)).toEqual([first.id, expired.id, second.id])

    now += 30_000
    random.mockReturnValue(0.5)
    const third = activityEvent({ timestamp: new Date(now).toISOString() })
    await store.access.append(third)
    expect(prunes).toHaveLength(3)
    expect(prunes[2]!.sql).toContain("json_extract")
    expect(prunes[2]!.sql).not.toContain("OFFSET")
    expect(await ids(db)).toEqual([first.id, second.id, third.id])
  })

  it("checks age once and count on every overlapping append for small limits", async () => {
    const { db } = setup(false)
    const { prunes, recording } = recordSqlitePrunes(db)
    const store = createDatabaseConnectionStore({ activityRetention: { maxRecords: 10 }, db: recording, encryptionKeys })

    await Promise.all(Array.from({ length: 5 }, () => store.access.append(activityEvent())))

    expect(prunes.filter(query => query.sql.includes("json_extract"))).toHaveLength(1)
    expect(prunes.filter(query => query.sql.includes("OFFSET"))).toHaveLength(5)
  })

  it("caps the maxRecords sampling interval at 125 for large limits", async () => {
    const { db } = setup(false)
    const now = Date.now()
    vi.spyOn(Date, "now").mockReturnValue(now)
    const random = vi.spyOn(Math, "random").mockReturnValue(0.0079)
    const { prunes, recording } = recordSqlitePrunes(db)
    const store = createDatabaseConnectionStore({ activityRetention: { maxRecords: 100_000 }, db: recording, encryptionKeys })

    await store.access.append(activityEvent())
    expect(prunes).toHaveLength(1)
    expect(prunes[0]!.sql).toContain("OFFSET")
    expect(prunes[0]!.sql).toContain("json_extract")

    await store.access.append(activityEvent())
    expect(prunes).toHaveLength(2)
    expect(prunes[1]!.sql).toContain("OFFSET")
    expect(prunes[1]!.sql).not.toContain("json_extract")

    random.mockReturnValue(0.008)
    await store.access.append(activityEvent())
    expect(prunes).toHaveLength(2)
  })

  it("skips pruning on started events and throttles maxAge deletes within one minute", async () => {
    const { db } = setup()
    const { prunes, recording } = recordSqlitePrunes(db)
    let now = Date.parse("2026-10-01T00:00:00.000Z")
    vi.spyOn(Date, "now").mockImplementation(() => now)
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    const store = createDatabaseConnectionStore({ db: recording, encryptionKeys })
    await store.access.append(activityEvent({ outcome: "started" }))
    expect(prunes).toHaveLength(0)
    await store.access.append(activityEvent({ outcome: "succeeded" }))
    expect(prunes).toHaveLength(1)
    for (let index = 0; index < 10; index += 1) {
      await store.access.append(activityEvent({ outcome: "started" }))
      await store.access.append(activityEvent({ outcome: "succeeded" }))
    }
    expect(prunes).toHaveLength(1)
    now += 60_000
    await store.access.append(activityEvent({ outcome: "succeeded" }))
    expect(prunes).toHaveLength(2)
  })
})
