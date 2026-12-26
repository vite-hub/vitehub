import { DatabaseSync } from "node:sqlite"

import { PGlite } from "@electric-sql/pglite"
import { createSqlLeaseStore } from "@vite-hub/runtime"
import { drizzle } from "drizzle-orm/pglite"
import { SQLiteDialect } from "drizzle-orm/sqlite-core/dialect"
import { afterAll, describe, expect, it } from "vitest"

import { createDatabaseDaemonStore } from "../src/database.ts"

import type { SQL } from "drizzle-orm"

it("reports a diagnostic when the Database adapter returns no rows array", async () => {
  const store = createDatabaseDaemonStore(() => ({ all: async () => ({ changes: 0 }) }))

  await expect(store.read("reader")).rejects.toMatchObject({ code: "DAEMON_DATABASE_RESULT_INVALID" })
})

describe("createDatabaseDaemonStore heartbeat and metadata", () => {
  const pglite = new PGlite()
  const queries: string[] = []
  const trackedPglite = new Proxy(pglite, {
    get(target, prop, receiver) {
      if (prop === "query") {
        return async (...args: Parameters<PGlite["query"]>) => {
          queries.push(args[0])
          return await target.query(...args)
        }
      }
      const value: unknown = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const db = drizzle({ client: trackedPglite })
  const leases = createSqlLeaseStore({
    dialect: "postgresql",
    query: async (text, params) => (await pglite.query<Record<string, unknown>>(text, params ? [...params] : [])).rows,
  })

  afterAll(async () => {
    await pglite.close()
  })

  it("writes heartbeat_at and returns restartRequestedAt in one query without reading state", async () => {
    const store = createDatabaseDaemonStore(() => db)
    const [acquireError, lease] = await leases.acquire("daemon:reader", { owner: "a", ttl: "30s" })
    expect(acquireError).toBeUndefined()
    expect(lease).not.toBeNull()

    const payload = JSON.stringify({ blob: "x".repeat(64_000) })
    expect(await store.writeHeld!("reader", { status: "running", holder: "a", startedAt: 1_000, heartbeatAt: 1_000, restarts: 2, state: payload }, lease!)).toBe(true)

    queries.length = 0
    const firstBeat = await store.heartbeat!("reader", 2_000, lease!)
    expect(firstBeat).toEqual({ written: true, restartRequestedAt: undefined })
    expect(queries).toHaveLength(1)
    expect(queries[0]).toContain("returning restart_requested_at")
    expect(queries[0]).not.toMatch(/select \*/i)

    await store.write("reader", { restartRequestedAt: 2_500 })
    queries.length = 0
    const secondBeat = await store.heartbeat!("reader", 3_000, lease!)
    expect(secondBeat).toEqual({ written: true, restartRequestedAt: 2_500 })
    expect(queries).toHaveLength(1)

    queries.length = 0
    const metadata = await store.readMetadata!("reader")
    expect(queries).toHaveLength(1)
    expect(queries[0]).not.toMatch(/select \*/i)
    expect(queries[0]).not.toMatch(/\bstate\b/i)
    expect(metadata).toEqual({
      holder: "a",
      status: "running",
      startedAt: 1_000,
      heartbeatAt: 3_000,
      restarts: 2,
      lastError: undefined,
      restartRequestedAt: 2_500,
    })

    const full = await store.read("reader")
    expect(full?.state).toBe(payload)

    await lease!.release()
    const lostBeat = await store.heartbeat!("reader", 4_000, lease!)
    expect(lostBeat).toEqual({ written: false })
    expect((await store.readMetadata!("reader"))?.heartbeatAt).toBe(3_000)
  })

  it("supports SQLite adapter heartbeat and readMetadata via all()", async () => {
    const sqlite = new DatabaseSync(":memory:")
    try {
      const dialect = new SQLiteDialect()
      const statements: string[] = []
      const sqliteDb = {
        async all(statement: SQL) {
          const built = dialect.sqlToQuery(statement)
          statements.push(built.sql)
          const params = built.params.map(param => typeof param === "string" || typeof param === "number" || param === null ? param : String(param))
          return sqlite.prepare(built.sql).all(...params)
        },
      }
      const sqliteLeases = createSqlLeaseStore({
        dialect: "sqlite",
        query: async (text, params) => sqlite.prepare(text).all(...params),
      })
      const store = createDatabaseDaemonStore(() => sqliteDb)
      const [acquireError, lease] = await sqliteLeases.acquire("daemon:sqlite-reader", { owner: "sqlite-a", ttl: "30s" })
      expect(acquireError).toBeUndefined()
      expect(lease).not.toBeNull()

      const payload = JSON.stringify({ blob: "y".repeat(64_000) })
      expect(await store.writeHeld!("sqlite-reader", { status: "running", holder: "sqlite-a", startedAt: 100, heartbeatAt: 200, restarts: 1, state: payload }, lease!)).toBe(true)
      await store.write("sqlite-reader", { restartRequestedAt: 9_999 })

      statements.length = 0
      expect(await store.heartbeat!("sqlite-reader", 500, lease!)).toEqual({ written: true, restartRequestedAt: 9_999 })
      expect(statements).toHaveLength(1)
      expect(statements[0]).toContain("where exists")
      expect(statements[0]).toContain("returning restart_requested_at")

      statements.length = 0
      const meta = await store.readMetadata!("sqlite-reader")
      expect(statements).toHaveLength(1)
      expect(statements[0]).not.toMatch(/select \*/i)
      expect(statements[0]).not.toMatch(/\bstate\b/i)
      expect(meta).toEqual({
        holder: "sqlite-a",
        status: "running",
        startedAt: 100,
        heartbeatAt: 500,
        restarts: 1,
        lastError: undefined,
        restartRequestedAt: 9_999,
      })
      expect((await store.read("sqlite-reader"))?.state).toBe(payload)

      await lease!.release()
      expect(await store.heartbeat!("sqlite-reader", 600, lease!)).toEqual({ written: false })
      expect((await store.readMetadata!("sqlite-reader"))?.heartbeatAt).toBe(500)
    }
    finally {
      sqlite.close()
    }
  })
})
