import { createRequire } from "node:module"

import { PgDialect } from "drizzle-orm/pg-core"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createDatabaseConnectionStore } from "../src/store.ts"
import { activityEvent } from "./support/store.ts"

import type { EnvPostgresDatabase } from "@vite-hub/env/database"

interface PgliteClient {
  close(): Promise<void>
  exec(sql: string): Promise<unknown>
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>
}

const requireFromDatabase = createRequire(new URL("../../database/package.json", import.meta.url))
const { PGlite } = requireFromDatabase("@electric-sql/pglite") as { PGlite: new () => PgliteClient }

const encryptionKeys = [new Uint8Array(32).fill(4)]
const dialect = new PgDialect()

function openPglite() {
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  const prunes: Array<{ params: unknown[], sql: string }> = []
  const db: EnvPostgresDatabase = {
    async execute(query) {
      const built = dialect.sqlToQuery(query)
      if (built.sql.startsWith("DELETE FROM vitehub_env_activity")) prunes.push(built)
      return await pg.query(built.sql, built.params)
    },
  }
  return { db, pg, prunes }
}

async function seedConnectionsActivity(pg: PgliteClient, rows: number, timestamp: string, prefix: string) {
  await pg.query(
    `INSERT INTO vitehub_env_activity (namespace, key, id, payload)
     SELECT 'connections', 'connection/mail', $3::text || g,
            json_build_object(
              'id', $3::text || g,
              'timestamp', $1::text,
              'action', 'use',
              'outcome', 'succeeded',
              'key', 'connection/mail',
              'operationId', 'op-' || $3::text || g,
              'actor', json_build_object('id', 'agent', 'kind', 'agent')
            )::text
     FROM generate_series(1, $2::int) g`,
    [timestamp, rows, prefix],
  )
}

async function explainPlan(pg: PgliteClient, prune: { params: unknown[], sql: string }): Promise<string> {
  const result = await pg.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${prune.sql}`, prune.params)
  return result.rows.map(row => row["QUERY PLAN"]).join("\n")
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Connection activity retention on Postgres (PGlite)", { timeout: 60_000 }, () => {
  it("prunes and lists activity for each owner separately", async () => {
    const { db } = openPglite()
    const open = (owner: string) => createDatabaseConnectionStore({ activityRetention: { maxRecords: 1 }, db, encryptionKeys, owner })
    const first = open("first")
    const second = open("second")
    const lease = { expiresAt: 20, name: "mail", now: 1, owner: "worker", revision: "r1" }
    expect(await first.refreshLeases.claim(lease)).toBe("acquired")
    expect(await second.refreshLeases.claim(lease)).toBe("acquired")
    await first.access.append(activityEvent({ id: "a" }))
    await second.access.append(activityEvent({ id: "b" }))
    await second.access.append(activityEvent({ id: "c" }))
    const page = { key: "connection/mail", limit: 10 }
    expect(await first.access.activity(page)).toMatchObject([{ id: "a" }])
    expect(await second.access.activity(page)).toMatchObject([{ id: "c" }])
  })

  it("creates the partial expression index and plans age-only and maxRecords prunes without JSONB full scans", async () => {
    const { db, pg, prunes } = openPglite()
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5)
    const store = createDatabaseConnectionStore({ db, encryptionKeys })
    await store.access.append(activityEvent({ id: "bootstrap" }))
    await pg.exec(`DELETE FROM vitehub_env_activity`)

    const indexRows = await pg.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'vitehub_env_activity' ORDER BY indexname`,
    )
    expect(indexRows.rows.map(row => row.indexname)).toContain("vitehub_connections_activity_time")
    expect(indexRows.rows.map(row => row.indexname)).toContain("vitehub_connections_activity_sequence")

    const freshTs = new Date(Date.now() - 60_000).toISOString()
    await seedConnectionsActivity(pg, 3_000, freshTs, "fresh-")
    await pg.query(
      `INSERT INTO vitehub_env_activity (namespace, key, id, payload) VALUES ('other', 'secret', 'other-malformed', '{')`,
    )
    await pg.exec(`ANALYZE vitehub_env_activity`)

    prunes.length = 0
    const ageOnlyStore = createDatabaseConnectionStore({ db, encryptionKeys })
    await ageOnlyStore.access.append(activityEvent({ id: "age-only" }))
    expect(prunes).toHaveLength(1)
    const agePlan = await explainPlan(pg, prunes[0]!)
    expect(agePlan).toContain("Index Scan using vitehub_connections_activity_time")
    expect(agePlan).not.toContain("Filter:")

    prunes.length = 0
    random.mockReturnValue(0)
    const maxRecordsStore = createDatabaseConnectionStore({ db, encryptionKeys })
    await maxRecordsStore.access.append(activityEvent({ id: "with-max-records" }))
    expect(prunes).toHaveLength(1)
    expect(prunes[0]!.sql).toContain("OFFSET")
    const maxRecordsPlan = await explainPlan(pg, prunes[0]!)
    expect(maxRecordsPlan).toContain("Index Scan using vitehub_connections_activity_time")
    expect(maxRecordsPlan).not.toMatch(/Filter:.*jsonb/)
  })

  it("throttles consecutive appends and bounds each Postgres prune to 500 rows", async () => {
    const { db, pg, prunes } = openPglite()
    let now = Date.now()
    vi.spyOn(Date, "now").mockImplementation(() => now)
    vi.spyOn(Math, "random").mockReturnValue(0.5)

    const store = createDatabaseConnectionStore({ db, encryptionKeys })
    await store.access.append(activityEvent({ id: "bootstrap", timestamp: new Date(now).toISOString() }))
    await pg.exec(`DELETE FROM vitehub_env_activity`)

    const expiredTs = new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString()
    await seedConnectionsActivity(pg, 1_200, expiredTs, "expired-")
    await pg.query(
      `INSERT INTO vitehub_env_activity (namespace, key, id, payload) VALUES ('other', 'secret', 'other-malformed', '{')`,
    )
    await pg.exec(`ANALYZE vitehub_env_activity`)

    prunes.length = 0
    for (let index = 0; index < 50; index += 1) {
      now += 500
      await store.access.append(activityEvent({ id: `burst-${index}`, timestamp: new Date(now).toISOString() }))
    }
    expect(prunes).toHaveLength(0)

    now += 60_000
    await store.access.append(activityEvent({ id: "after-window", timestamp: new Date(now).toISOString() }))
    expect(prunes).toHaveLength(1)
    const remaining = await pg.query<{ count: string }>(
      `SELECT count(*) AS count FROM vitehub_env_activity WHERE namespace = 'connections'`,
    )
    expect(Number(remaining.rows[0]!.count)).toBe(751)

    const otherCount = await pg.query<{ count: string }>(
      `SELECT count(*) AS count FROM vitehub_env_activity WHERE namespace = 'other'`,
    )
    expect(Number(otherCount.rows[0]!.count)).toBe(1)
  })

  it("keeps sampled maxRecords prunes independent of the maxAge cooldown on Postgres", async () => {
    const { db, pg, prunes } = openPglite()
    let now = Date.now()
    vi.spyOn(Date, "now").mockImplementation(() => now)
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5)

    const store = createDatabaseConnectionStore({ activityRetention: { maxAge: "14d", maxRecords: 101 }, db, encryptionKeys })
    await store.access.append(activityEvent({ id: "pg-first", timestamp: new Date(now).toISOString() }))
    expect(prunes).toHaveLength(1)
    expect(prunes[0]!.sql).toContain("jsonb")
    expect(prunes[0]!.sql).not.toContain("OFFSET")

    const expiredTs = new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString()
    await seedConnectionsActivity(pg, 1, expiredTs, "pg-expired-")

    now += 30_000
    random.mockReturnValue(0.49)
    await store.access.append(activityEvent({ id: "pg-second", timestamp: new Date(now).toISOString() }))
    expect(prunes).toHaveLength(2)
    expect(prunes[1]!.sql).toContain("OFFSET")
    expect(prunes[1]!.sql).not.toContain("jsonb")
    expect(prunes[1]!.sql).not.toContain("UNION")
    const afterCountOnly = await pg.query<{ id: string }>(
      `SELECT id FROM vitehub_env_activity WHERE namespace = 'connections' ORDER BY sequence`,
    )
    expect(afterCountOnly.rows.map(row => row.id)).toEqual(["pg-first", "pg-expired-1", "pg-second"])

    now += 30_000
    random.mockReturnValue(0.5)
    await store.access.append(activityEvent({ id: "pg-third", timestamp: new Date(now).toISOString() }))
    expect(prunes).toHaveLength(3)
    expect(prunes[2]!.sql).toContain("jsonb")
    expect(prunes[2]!.sql).not.toContain("OFFSET")
    const afterAgePrune = await pg.query<{ id: string }>(
      `SELECT id FROM vitehub_env_activity WHERE namespace = 'connections' ORDER BY sequence`,
    )
    expect(afterAgePrune.rows.map(row => row.id)).toEqual(["pg-first", "pg-second", "pg-third"])
  })
})
