import { beforeEach, describe, expect, it, vi } from "vitest"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { Miniflare } from "miniflare"

const useDatabase = vi.fn()
vi.mock("@vite-hub/database", () => ({ useDatabase }))

import type { AgentInvocationStoreCreateInput } from "@vite-hub/agent/server"

const input: AgentInvocationStoreCreateInput = {
  agentName: "reviewer",
  completedAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
  id: "invocation-1",
  observations: [],
  status: "completed",
  traceId: "trace-1",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

const probe = "SELECT 1 AS vitehub_probe"
const probes = (queries: string[]) => queries.filter(query => query === probe).length

function createDatabase(client: object, beforeQuery?: (text: string) => Promise<void>) {
  const dialect = new SQLiteDialect()
  const queries: string[] = []
  return {
    $client: client,
    all: vi.fn(async (query) => {
      const text = dialect.sqlToQuery(query).sql
      queries.push(text)
      await beforeQuery?.(text)
      if (/^INSERT\b/i.test(text)) return [{ vitehub_changed: 1 }]
      if (/^SELECT sequence, record, revision/i.test(text)) return [{ sequence: 1, record: JSON.stringify(input), revision: 0 }]
      return []
    }),
    batch: vi.fn(async (statements: Promise<unknown>[]) => Promise.all(statements)),
    queries,
  }
}

describe("createDatabaseAgentInvocationStore", () => {
  beforeEach(() => {
    vi.resetModules()
    useDatabase.mockReset()
  })

  it("rejects invalid retention limits when the store is created", async () => {
    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    expect(() => createDatabaseAgentInvocationStore({ maxRecords: -1 })).toThrow()
  })

  it("creates the journal schema once and adapts named database rows", async () => {
    const dialect = new SQLiteDialect()
    const queries: string[] = []
    const db = {
      all: vi.fn(async (query) => {
        const text = dialect.sqlToQuery(query).sql
        queries.push(text)
        if (/^INSERT\b/i.test(text)) return [{ vitehub_changed: 1 }]
        if (/^SELECT sequence, record, revision/i.test(text)) return [{ sequence: 1, record: JSON.stringify(input), revision: 0 }]
        return []
      }),
      batch: vi.fn(async (statements: Promise<unknown>[]) => Promise.all(statements)),
    }
    useDatabase.mockReturnValue({ db })

    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ database: "journal", maxAge: false, maxRecords: false })

    await expect(store.create(input)).resolves.toMatchObject({ created: true, record: { id: input.id, cursor: "1" } })
    expect(useDatabase).toHaveBeenCalledWith("journal")
    expect(queries).toHaveLength(17)
    expect(queries[0]).toBe(probe)
    expect(queries.slice(1, 9).every(query => /^CREATE (?:TABLE|INDEX)/i.test(query))).toBe(true)
  })

  it("rejects a proxy driver that returns row matrices for named rows on every operation, before schema creation or writes", async () => {
    const { drizzle } = await import("drizzle-orm/sqlite-proxy")
    const all = vi.fn(async () => [[1]])
    const batch = vi.fn(async (queries: unknown[]) => queries.map(() => [[1]]))
    useDatabase.mockReturnValue({ db: drizzle({ all, batch, get: async () => [1], run: async () => ({}) }) })
    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })

    await expect(store.create(input)).rejects.toThrow("Cloudflare D1 HTTP driver is not supported")
    await expect(store.create(input)).rejects.toThrow("Cloudflare D1 HTTP driver is not supported")
    expect(all).not.toHaveBeenCalled()
    expect(batch.mock.calls).toEqual([1, 2].map(() => [[{ method: "all", params: [], rowMode: "object", sql: probe }]]))
  })

  it("persists records through the async SQLite Drizzle adapter", async () => {
    const { createClient } = await import("@libsql/client")
    const { drizzle } = await import("drizzle-orm/libsql")
    const client = createClient({ url: "file::memory:" })
    const db = drizzle({ client: client })
    useDatabase.mockReturnValue({ db })

    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })

    await expect(store.create(input)).resolves.toMatchObject({ created: true, record: { id: input.id, cursor: "1" } })
    await expect(store.get(input.id)).resolves.toMatchObject({ id: input.id, status: input.status, cursor: "1" })
    client.close()
  })

  it("reads observations after a sequence through the SQLite Drizzle adapter", async () => {
    const { createClient } = await import("@libsql/client")
    const { drizzle } = await import("drizzle-orm/libsql")
    const client = createClient({ url: "file::memory:" })
    useDatabase.mockReturnValue({ db: drizzle({ client }) })

    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })
    const observations = ["agent.tool.call", "agent.invocation.finish", "agent.invocation.finish"]
      .map((name, index) => ({ name, sequence: index + 1, timestamp: input.createdAt, type: "run" as const }))
    await store.create({ ...input, observations })

    const sequences = async (options: { afterSequence: number, observationNames?: string[] }) =>
      (await store.get(input.id, options))?.observations.map(observation => observation.sequence)
    await expect(sequences({ afterSequence: 1 })).resolves.toEqual([2, 3])
    await expect(sequences({ afterSequence: 2, observationNames: ["agent.invocation.finish"] })).resolves.toEqual([3])
    client.close()
  })

  it("reinitializes when a runtime proxy switches its database client", async () => {
    const clients = [{}, {}]
    const databases = [createDatabase(clients[0]), createDatabase(clients[1])]
    let active = 0
    const runtime = {
      get $client() { return databases[active].$client },
      all: (query: unknown) => databases[active].all(query),
      batch: (statements: Promise<unknown>[]) => databases[active].batch(statements),
    }
    useDatabase.mockReturnValue({ db: runtime })

    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })
    await expect(store.create(input)).resolves.toMatchObject({ created: true })
    active = 1
    await expect(store.create({ ...input, id: "invocation-2" })).resolves.toMatchObject({ created: true })
    active = 0
    await expect(store.getSummary(input.id)).resolves.toBeUndefined()
    expect(databases[0].queries.filter(query => /^CREATE TABLE/i.test(query))).toHaveLength(3)
    expect(databases[1].queries.filter(query => /^CREATE TABLE/i.test(query))).toHaveLength(3)
    expect(databases.map(database => probes(database.queries))).toEqual([1, 1])
  })

  it("probes a database client once, not before every journal operation", async () => {
    const database = createDatabase({})
    useDatabase.mockReturnValue({ db: database })
    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })

    await store.create(input)
    await store.getSummary(input.id)
    await store.claim(input.id, "claim-1", 60_000)
    await store.getSummary(input.id)

    expect(probes(database.queries)).toBe(1)
    expect(database.queries[0]).toBe(probe)
  })

  it("probes again after a database that was down recovers", async () => {
    let down = true
    const database = createDatabase({}, async () => {
      if (down) throw new Error("database unavailable")
    })
    useDatabase.mockReturnValue({ db: database })
    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })

    await expect(store.create(input)).rejects.toThrow("database unavailable")
    await expect(store.create(input)).rejects.toThrow("database unavailable")
    expect(database.queries).toEqual([probe, probe])
    down = false
    await expect(store.create(input)).resolves.toMatchObject({ created: true })
    await store.getSummary(input.id)
    expect(probes(database.queries)).toBe(3)
  })

  it("serves concurrent first operations on a slow database, then stops probing", async () => {
    const database = createDatabase({}, () => new Promise<void>(resolve => setTimeout(resolve, 20)))
    useDatabase.mockReturnValue({ db: database })
    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })

    const created = await Promise.all([1, 2, 3, 4].map(index => store.create({ ...input, id: `invocation-${index}` })))
    expect(created.every(result => result.created)).toBe(true)
    const afterStart = probes(database.queries)
    expect(afterStart).toBeLessThanOrEqual(4)

    await Promise.all([store.getSummary(input.id), store.getSummary(input.id), store.claim(input.id, "claim-1", 60_000)])
    expect(probes(database.queries)).toBe(afterStart)
  })

  it("persists records through the native D1 Drizzle adapter", async () => {
    const miniflare = new Miniflare({
      compatibilityDate: "2026-07-14",
      d1Databases: ["DB"],
      modules: true,
      script: "export default { fetch() { return new Response('test') } }",
    })
    try {
      const d1 = await miniflare.getD1Database("DB")
      const { drizzle } = await import("drizzle-orm/d1")
      const drizzleDb = drizzle(d1)
      useDatabase.mockReturnValue({ db: drizzleDb })

      const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
      const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })

      await expect(store.create(input)).resolves.toMatchObject({ created: true, record: { id: input.id, cursor: "1" } })
      await expect(store.get(input.id)).resolves.toMatchObject({ id: input.id, status: input.status, cursor: "1" })
    }
    finally {
      await miniflare.dispose()
    }
  })

  it("counts direct D1 batches in the request's database stats", async () => {
    const batch = vi.fn(async () => [{ results: [{ vitehub_probe: 1 }] }])
    const d1 = { batch, prepare: () => ({ bind: () => ({}) }) }
    useDatabase.mockReturnValue({ db: { $client: d1, all: vi.fn(async () => []), batch: vi.fn() } })
    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const { runWithDatabaseRequestStats } = await import("@vite-hub/database/runtime/request-stats")
    const set = vi.fn()
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })

    await runWithDatabaseRequestStats({ req: { context: { log: { set, warn: vi.fn(), error: vi.fn() } } } }, () => store.get(input.id))

    expect(batch).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith({ database: expect.objectContaining({ calls: batch.mock.calls.length }) })
  })

  it("skips SELECT 1 AS vitehub_probe on native D1 bindings during cold start", async () => {
    const preparedSql: string[] = []
    const batch = vi.fn(async (statements: Array<{ sql: string }>) => statements.map(() => ({ results: [] })))
    const d1 = {
      batch,
      prepare: (sqlText: string) => {
        preparedSql.push(sqlText)
        return { bind: () => ({ sql: sqlText }) }
      },
    }
    const all = vi.fn(async () => [])
    useDatabase.mockReturnValue({ db: { $client: d1, all, batch: vi.fn() } })
    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false })

    await expect(store.get(input.id)).resolves.toBeUndefined()
    expect(preparedSql.some(sqlText => sqlText.includes("vitehub_probe"))).toBe(false)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(all).toHaveBeenCalledTimes(1)
  })

  it("detects Postgres databases via Drizzle entity kinds without importing drizzle-orm/pg-core", async () => {
    const { readFileSync } = await import("node:fs")
    const { fileURLToPath } = await import("node:url")
    const source = readFileSync(fileURLToPath(new URL("../src/invocations/database.ts", import.meta.url)), "utf8")
    expect(source).not.toContain("drizzle-orm/pg-core")

    const { withReplicas } = await import("drizzle-orm/pg-core")
    const { drizzle: drizzlePgProxy } = await import("drizzle-orm/pg-proxy")
    const pgPrimary = drizzlePgProxy(async () => ({ rows: [] }))
    const pgReplicated = withReplicas(pgPrimary, [pgPrimary])
    useDatabase.mockReturnValue({ db: pgReplicated })

    const { createDatabaseAgentInvocationStore, databaseChatStreamSql } = await import("../src/invocations/database.ts")
    const store = createDatabaseAgentInvocationStore({ database: "replicated", maxAge: false, maxRecords: false })
    await expect(store.create(input)).rejects.toMatchObject({ code: "AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED" })
    expect(() => databaseChatStreamSql("replicated")).toThrow(expect.objectContaining({ code: "AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED" }))
  })
})
