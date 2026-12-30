import { DatabaseSync } from "node:sqlite"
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
    const { d1AgentInvocationSchema } = await import("../src/invocations/d1.ts")
    const schema = d1AgentInvocationSchema()
    expect(queries).toHaveLength(schema.length + 3)
    expect(queries[0]).toBe(probe)
    expect(queries.slice(1, 1 + schema.length)).toEqual(schema)
    expect(queries).toContainEqual(expect.stringContaining("CREATE INDEX IF NOT EXISTS vitehub_agent_invocations_conversation_sequence"))
    expect(queries).toContainEqual(expect.stringContaining("CREATE INDEX IF NOT EXISTS vitehub_agent_invocations_auth_user_id"))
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

  it("removes drizzle-orm/sqlite-core runtime import and falls back cleanly in databaseChatStreamSql when mock D1 omits .all()", async () => {
    const { readFileSync } = await import("node:fs")
    const { fileURLToPath } = await import("node:url")
    const source = readFileSync(fileURLToPath(new URL("../src/invocations/database.ts", import.meta.url)), "utf8")
    expect(source).not.toContain('import("drizzle-orm/sqlite-core")')
    expect(source).not.toContain("SQLiteDialect")

    const fallbackAll = vi.fn(async () => [{ ok: 1 }])
    const mockD1WithoutAll = {
      batch: vi.fn(async (stmts: unknown[]) => stmts.map(() => ({ results: [] }))),
      prepare: (sqlText: string) => ({ bind: (...params: unknown[]) => ({ params, sql: sqlText }) }),
    }
    useDatabase.mockReturnValue({ db: { $client: mockD1WithoutAll, all: fallbackAll, batch: vi.fn() } })

    const { databaseChatStreamSql } = await import("../src/invocations/database.ts")
    const streamFallback = databaseChatStreamSql("no-all")
    await expect(streamFallback.query("SELECT 1 AS ok WHERE ? = ?", [1, 1])).resolves.toEqual([{ ok: 1 }])
    expect(fallbackAll).toHaveBeenCalledTimes(1)

    const nativeAll = vi.fn(async () => ({ meta: { changes: 0 }, results: [{ ok: 2 }] }))
    const drizzleAll = vi.fn(async () => [{ ok: 99 }])
    const mockD1WithAll = {
      batch: vi.fn(async () => []),
      prepare: () => ({ bind: () => ({ all: nativeAll }) }),
    }
    useDatabase.mockReturnValue({ db: { $client: mockD1WithAll, all: drizzleAll, batch: vi.fn() } })
    const streamNative = databaseChatStreamSql("with-all")
    await expect(streamNative.query("SELECT 2 AS ok")).resolves.toEqual([{ ok: 2 }])
    expect(nativeAll).toHaveBeenCalledTimes(1)
    expect(drizzleAll).not.toHaveBeenCalled()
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

describe("schema identity across per-request sessions", () => {
  const schemaDatabaseKey = Symbol.for("vitehub.database.schema-database")

  beforeEach(() => {
    vi.resetModules()
    useDatabase.mockReset()
  })

  function createD1BindingHarness() {
    const sqlite = new DatabaseSync(":memory:")
    const binding = { kind: "d1-binding" }

    function execSql(sqlText: string, params: unknown[]) {
      const statement = sqlite.prepare(sqlText)
      const bound = params.map(value => (value === undefined || value === null ? null : typeof value === "string" || typeof value === "number" || value instanceof Uint8Array ? value : String(value)))
      const returnsRows = /^\s*SELECT\b/i.test(sqlText) || /\bRETURNING\b/i.test(sqlText)
      if (returnsRows) {
        const results = statement.all(...bound) as Record<string, unknown>[]
        return { meta: { changes: /^\s*SELECT\b/i.test(sqlText) ? 0 : results.length }, results, success: true }
      }
      const info = statement.run(...bound)
      return { meta: { changes: Number(info.changes) }, results: [], success: true }
    }

    async function createSession() {
      const { drizzle } = await import("drizzle-orm/d1")
      const queries: string[] = []
      const specs = new WeakMap<object, { params: unknown[], sql: string }>()

      const makeStatement = (sqlText: string, params: unknown[] = []) => {
        const statement = {
          bind: (...next: unknown[]) => makeStatement(sqlText, next),
          all: async () => {
            queries.push(sqlText)
            return execSql(sqlText, params)
          },
          raw: async () => {
            queries.push(sqlText)
            return execSql(sqlText, params).results.map(row => Object.values(row))
          },
          run: async () => {
            queries.push(sqlText)
            return execSql(sqlText, params)
          },
          first: async (column?: string) => {
            queries.push(sqlText)
            const row = execSql(sqlText, params).results[0]
            if (!row) return null
            return column ? row[column] : row
          },
        }
        specs.set(statement, { params, sql: sqlText })
        return statement
      }

      const session = {
        getBookmark: () => "bookmark",
        prepare: (sqlText: string) => makeStatement(sqlText),
        async batch(statements: object[]) {
          const resolved = statements.map(statement => specs.get(statement)!)
          sqlite.exec("BEGIN")
          try {
            const results = resolved.map((spec) => {
              queries.push(spec.sql)
              return execSql(spec.sql, spec.params)
            })
            sqlite.exec("COMMIT")
            return results
          }
          catch (error) {
            sqlite.exec("ROLLBACK")
            throw error
          }
        },
      }

      const db = drizzle(session as never)
      Object.defineProperty(db, schemaDatabaseKey, { value: binding })
      return { db, queries, session }
    }

    return { binding, close: () => sqlite.close(), createSession, sqlite }
  }

  it("skips probes and shares DDL, retention throttle, and optimistic cache across D1 readReplication sessions while executing on each request's own session", async () => {
    const harness = createD1BindingHarness()
    try {
      let activeDb: unknown
      useDatabase.mockImplementation(() => ({ db: activeDb }))

      const { createDatabaseAgentInvocationStore, databaseChatStreamSql } = await import("../src/invocations/database.ts")
      const { d1AgentInvocationSchema } = await import("../src/invocations/d1.ts")
      const { registerChatStreamSql } = await import("../src/internal/chat-stream-sql.ts")
      const { createSharedChatStreams } = await import("../src/internal/resumable-chat-shared.ts")

      const store = createDatabaseAgentInvocationStore({ database: "default", maxAge: "30d", maxRecords: false })
      const journal = {}
      registerChatStreamSql(journal, async () => databaseChatStreamSql("default"))
      const sharedStreams = createSharedChatStreams({ journal: () => journal, ttlMs: 60_000 })
      const schemaLength = d1AgentInvocationSchema().length
      const now = new Date().toISOString()

      const req1 = await harness.createSession()
      activeDb = req1.db
      await expect(store.create({ ...input, createdAt: now, id: "rr-1", status: "pending", updatedAt: now })).resolves.toMatchObject({ created: true })
      const stream1 = await sharedStreams.session("chat-1")
      await stream1.claim("msg-1")

      expect(probes(req1.queries)).toBe(0)
      expect(req1.queries.filter(q => /^CREATE /i.test(q) && !q.includes("vitehub_agent_chat_stream"))).toHaveLength(schemaLength)
      expect(req1.queries.filter(q => /^CREATE /i.test(q) && q.includes("vitehub_agent_chat_stream"))).toHaveLength(5)
      expect(req1.queries.filter(q => /^DELETE FROM vitehub_agent_invocations WHERE status IN/i.test(q))).toHaveLength(1)
      const req1CountAfterReq1 = req1.queries.length

      const req2 = await harness.createSession()
      activeDb = req2.db
      const updated = await store.update("rr-1", { status: "running", timestamp: now })
      expect(updated).toMatchObject({ id: "rr-1", status: "running" })
      await expect(store.getSummary("rr-1")).resolves.toMatchObject({ id: "rr-1", status: "running" })
      const stream2 = await sharedStreams.session("chat-2")
      await stream2.claim("msg-2")

      expect(req1.queries).toHaveLength(req1CountAfterReq1)
      expect(probes(req2.queries)).toBe(0)
      expect(req2.queries.filter(q => /^CREATE /i.test(q))).toHaveLength(0)
      expect(req2.queries.filter(q => /^SELECT sequence, record, revision/i.test(q))).toHaveLength(0)
      expect(req2.queries.some(q => /^UPDATE vitehub_agent_invocations SET status = \?/i.test(q))).toBe(true)
      expect(req2.queries.some(q => /^SELECT sequence, summary FROM vitehub_agent_invocations/i.test(q))).toBe(true)
      expect(req2.queries.some(q => /INSERT INTO vitehub_agent_chat_streams/i.test(q))).toBe(true)
      const req2CountAfterReq2 = req2.queries.length

      const req3 = await harness.createSession()
      activeDb = req3.db
      await expect(store.update("rr-1", { status: "completed", timestamp: now })).resolves.toMatchObject({ id: "rr-1", status: "completed" })

      expect(req1.queries).toHaveLength(req1CountAfterReq1)
      expect(req2.queries).toHaveLength(req2CountAfterReq2)
      expect(probes(req3.queries)).toBe(0)
      expect(req3.queries.filter(q => /^CREATE /i.test(q))).toHaveLength(0)
      expect(req3.queries.filter(q => /^DELETE FROM vitehub_agent_invocations WHERE status IN/i.test(q))).toHaveLength(0)
      expect(req3.queries.filter(q => /^SELECT sequence, record, revision/i.test(q))).toHaveLength(0)
      expect(req3.queries.some(q => /^UPDATE vitehub_agent_invocations SET status = \?/i.test(q))).toBe(true)

      const req4 = await harness.createSession()
      activeDb = req4.db
      await store.create({ ...input, createdAt: now, id: "rr-cas", status: "pending", updatedAt: now })
      harness.sqlite.prepare("UPDATE vitehub_agent_invocations SET revision = revision + 1 WHERE id = ?").run("rr-cas")

      const req5 = await harness.createSession()
      activeDb = req5.db
      await expect(store.update("rr-cas", { status: "running", timestamp: now })).resolves.toMatchObject({ id: "rr-cas", status: "running" })
      expect(req5.queries.filter(q => /^SELECT sequence, record, revision/i.test(q))).toHaveLength(1)
    }
    finally {
      harness.close()
    }
  })

  it("isolates distinct D1 bindings with different [schemaDatabaseKey] objects", async () => {
    const bindingA = createD1BindingHarness()
    const bindingB = createD1BindingHarness()
    try {
      let activeDb: unknown
      useDatabase.mockImplementation(() => ({ db: activeDb }))

      const { createDatabaseAgentInvocationStore, databaseChatStreamSql } = await import("../src/invocations/database.ts")
      const { d1AgentInvocationSchema } = await import("../src/invocations/d1.ts")
      const { registerChatStreamSql } = await import("../src/internal/chat-stream-sql.ts")
      const { createSharedChatStreams } = await import("../src/internal/resumable-chat-shared.ts")

      const store = createDatabaseAgentInvocationStore({ database: "default", maxAge: "30d", maxRecords: false })
      const journal = {}
      registerChatStreamSql(journal, async () => databaseChatStreamSql("default"))
      const sharedStreams = createSharedChatStreams({ journal: () => journal, ttlMs: 60_000 })
      const schemaLength = d1AgentInvocationSchema().length
      const now = new Date().toISOString()

      const a1 = await bindingA.createSession()
      activeDb = a1.db
      await store.create({ ...input, createdAt: now, id: "same-id", status: "pending", traceId: "trace-a", updatedAt: now })
      await sharedStreams.session("chat-a")

      const b1 = await bindingB.createSession()
      activeDb = b1.db
      await store.create({ ...input, createdAt: now, id: "same-id", status: "pending", traceId: "trace-b", updatedAt: now })
      await sharedStreams.session("chat-b")

      for (const session of [a1, b1]) {
        expect(probes(session.queries)).toBe(0)
        expect(session.queries.filter(q => /^CREATE /i.test(q) && !q.includes("vitehub_agent_chat_stream"))).toHaveLength(schemaLength)
        expect(session.queries.filter(q => /^CREATE /i.test(q) && q.includes("vitehub_agent_chat_stream"))).toHaveLength(5)
        expect(session.queries.filter(q => /^DELETE FROM vitehub_agent_invocations WHERE status IN/i.test(q))).toHaveLength(1)
      }

      const b2 = await bindingB.createSession()
      activeDb = b2.db
      const updatedB = await store.update("same-id", { status: "running", timestamp: now })
      expect(updatedB).toMatchObject({ id: "same-id", status: "running", traceId: "trace-b" })
      expect(probes(b2.queries)).toBe(0)
      expect(b2.queries.filter(q => /^SELECT sequence, record, revision/i.test(q))).toHaveLength(0)

      const a2 = await bindingA.createSession()
      activeDb = a2.db
      await expect(store.getSummary("same-id")).resolves.toMatchObject({ id: "same-id", status: "pending", traceId: "trace-a" })
      expect(probes(a2.queries)).toBe(0)
    }
    finally {
      bindingA.close()
      bindingB.close()
    }
  })

  it("shares Postgres table checks across per-request pools with the same [schemaDatabaseKey] while executing on each pool", async () => {
    const { drizzle } = await import("drizzle-orm/pg-proxy")
    const schemaA = { key: "pg-schema-a" }
    const schemaB = { key: "pg-schema-b" }

    function createPgRequest(schemaId: object) {
      const queries: string[] = []
      const pool = {
        totalCount: 1,
        connect: vi.fn(),
        query: vi.fn(async (text: string) => {
          queries.push(text)
          if (text.includes("to_regclass")) {
            return { rows: [{ chunks: true, fenced: true, invocations: true, observations: true, steps: true, streams: true }] }
          }
          return { rows: [] }
        }),
      }
      const db = drizzle(async () => ({ rows: [] }))
      Object.defineProperty(db, "$client", { configurable: true, value: pool })
      Object.defineProperty(db, schemaDatabaseKey, { configurable: true, value: schemaId })
      return { db, pool, queries }
    }

    let activeDb: unknown
    useDatabase.mockImplementation(() => ({ db: activeDb }))

    const { createDatabaseAgentInvocationStore, databaseChatStreamSql } = await import("../src/invocations/database.ts")
    const { registerChatStreamSql } = await import("../src/internal/chat-stream-sql.ts")
    const { createSharedChatStreams } = await import("../src/internal/resumable-chat-shared.ts")

    const store = createDatabaseAgentInvocationStore({ database: "pg", maxAge: false, maxRecords: false })
    const journal = {}
    registerChatStreamSql(journal, async () => databaseChatStreamSql("pg"))
    const sharedStreams = createSharedChatStreams({ journal: () => journal, ttlMs: 60_000 })

    const pg1 = createPgRequest(schemaA)
    activeDb = pg1.db
    await store.getSummary("missing")
    await sharedStreams.session("chat-1")
    expect(pg1.queries.filter(q => q.includes("to_regclass"))).toHaveLength(2)
    const pg1Count = pg1.queries.length

    const pg2 = createPgRequest(schemaA)
    activeDb = pg2.db
    await store.getSummary("missing")
    await sharedStreams.session("chat-2")
    expect(pg1.queries).toHaveLength(pg1Count)
    expect(pg2.queries.filter(q => q.includes("to_regclass"))).toHaveLength(0)
    expect(pg2.queries.some(q => q.includes("SELECT sequence::text AS sequence, summary"))).toBe(true)

    const pg3 = createPgRequest(schemaB)
    activeDb = pg3.db
    await store.getSummary("missing")
    await sharedStreams.session("chat-3")
    expect(pg3.queries.filter(q => q.includes("to_regclass"))).toHaveLength(2)
  })
})
