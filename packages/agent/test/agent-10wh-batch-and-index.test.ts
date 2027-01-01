import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createClient } from "@libsql/client"
import { ViteHubError } from "@vite-hub/runtime"
import { defineWorkspace } from "@vite-hub/workspace"
import { useWorkspaceFacade } from "@vite-hub/workspace/internal/workspace"
import * as workspaceRuntime from "@vite-hub/workspace/runtime"
import { registerWorkspace } from "@vite-hub/workspace/test"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import { describe, expect, it, vi } from "vitest"

import { defineDatabase } from "../../database/src/definition.ts"
import { withDevPglite } from "../../database/src/runtime/pglite.ts"
import { createPostgresDatabase } from "../../database/src/runtime/postgres.ts"
import { defineCapability, resolveAgentCapabilities, workspacePersistencePathsSymbol } from "../src/capability-runtime.ts"
import {
  assertResolvedWorkspaceContributionSources,
  assertWorkspaceContribution,
  findContributedSourceConflictIndices,
  findOverlappingSourceKeys,
  workspacePathsConflict,
} from "../src/internal/capability-workspace-conflicts.ts"
import { createD1AgentInvocationStore, d1AgentInvocationSchema } from "../src/invocations/d1.ts"
import { postgresAgentInvocationTables } from "../src/invocations/postgres.ts"
import { agentInvocationPostgresClient } from "../src/invocations/postgres-clients.ts"
import { createPostgresAgentInvocationStore } from "../src/invocations/postgres-store.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { hasCurrentJournalSchema } from "../src/invocations/sqlite-schema.ts"
import { readChannelConversation } from "../src/server/chat-routes.ts"
import { channelTranscriptAdmissionKey, channelTranscriptParticipantsKey } from "../src/server/chat-transcripts.ts"
import { createPostgresAgentState } from "../src/state/postgres.ts"
import { createSqliteAgentState } from "../src/state/sqlite.ts"

import type { AgentInvocationD1Database } from "../src/invocations/d1.ts"

const createDevPostgresDatabase = withDevPglite(createPostgresDatabase)

function makeD1Adapter(sqlite: DatabaseSync): AgentInvocationD1Database {
  const specs = new WeakMap<object, { sql: string, params: unknown[] }>()
  const run = (sql: string, params: unknown[]) => {
    const stmt = sqlite.prepare(sql)
    const bound = params.map(v => v === undefined ? null : v) as Array<string | number | null>
    if (/^\s*SELECT\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
      return { results: stmt.all(...bound) as Record<string, unknown>[], meta: { changes: 0 } }
    }
    const info = stmt.run(...bound)
    return { results: [], meta: { changes: Number(info.changes) } }
  }
  const makeStmt = (sql: string, params: unknown[] = []) => {
    const obj = {
      bind: (...next: unknown[]) => makeStmt(sql, next),
      all: async <T = Record<string, unknown>>() => run(sql, params) as { results: T[], meta: { changes: number } },
    }
    specs.set(obj, { sql, params })
    return obj
  }
  return {
    prepare: sql => makeStmt(sql),
    batch: async stmts => stmts.map(s => { const spec = specs.get(s)!; return run(spec.sql, spec.params) }) as never,
  }
}

describe("1. Invocation journal updatedSince filtering and (updated_at, sequence DESC) index", () => {
  it("filters updatedSince on D1 with cursor pagination across timestamp ties and uses updated_at_sequence index", async () => {
    const sqlite = new DatabaseSync(":memory:")
    try {
      for (const ddl of d1AgentInvocationSchema({ tablePrefix: "d1_" })) sqlite.exec(ddl)
      const oldTs = "2026-01-01T00:00:00.000Z"
      const tieTs = "2026-12-31T10:00:00.000Z"
      sqlite.exec(`
        WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM cnt WHERE i < 300)
        INSERT INTO d1_invocations (id, status, agent_name, search, summary, updated_at, record)
        SELECT
          'inv-' || i,
          CASE i % 3 WHEN 0 THEN 'completed' WHEN 1 THEN 'failed' ELSE 'running' END,
          CASE i % 2 WHEN 0 THEN 'alpha' ELSE 'beta' END,
          'search ' || i,
          json_object('id', 'inv-' || i, 'status', CASE i % 3 WHEN 0 THEN 'completed' WHEN 1 THEN 'failed' ELSE 'running' END,
            'agentName', CASE i % 2 WHEN 0 THEN 'alpha' ELSE 'beta' END, 'traceId', 't-' || i,
            'createdAt', '${oldTs}', 'updatedAt', CASE WHEN i > 220 THEN '${tieTs}' ELSE '${oldTs}' END),
          CASE WHEN i > 220 THEN '${tieTs}' ELSE '${oldTs}' END,
          json_object('id', 'inv-' || i, 'status', CASE i % 3 WHEN 0 THEN 'completed' WHEN 1 THEN 'failed' ELSE 'running' END,
            'agentName', CASE i % 2 WHEN 0 THEN 'alpha' ELSE 'beta' END, 'traceId', 't-' || i,
            'createdAt', '${oldTs}', 'updatedAt', CASE WHEN i > 220 THEN '${tieTs}' ELSE '${oldTs}' END,
            'observations', json('[]'))
        FROM cnt
      `)

      const executedQueries: Array<{ sql: string, params: unknown[] }> = []
      const base = makeD1Adapter(sqlite)
      const tracked: AgentInvocationD1Database = {
        prepare(sql) {
          const wrap = (stmt: ReturnType<AgentInvocationD1Database["prepare"]>, params: unknown[]): ReturnType<AgentInvocationD1Database["prepare"]> => ({
            bind: (...next) => wrap(stmt.bind(...next), next),
            all: <T>() => {
              executedQueries.push({ sql, params })
              return stmt.all<T>()
            },
          })
          return wrap(base.prepare(sql), [])
        },
        batch: stmts => base.batch(stmts),
      }

      const store = createD1AgentInvocationStore({ database: tracked, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "d1_" })
      const collected: string[] = []
      let cursor: string | undefined
      let pages = 0
      do {
        const page = await store.list({ updatedSince: tieTs, cursor, limit: 30 })
        pages++
        collected.push(...page.invocations.map(inv => inv.id))
        cursor = page.cursor
      } while (cursor)

      expect(pages).toBe(3)
      expect(collected).toEqual(Array.from({ length: 80 }, (_, idx) => `inv-${300 - idx}`))

      for (const query of executedQueries) {
        const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...(query.params as Array<string | number | null>)).map(r => String(Reflect.get(r, "detail"))).join("\n")
        expect(plan).toContain("USING COVERING INDEX d1_invocations_updated_at_sequence")
      }

      const emptySince = await store.list({ updatedSince: "", limit: 5 })
      expect(emptySince.invocations.map(inv => inv.id)).toEqual(["inv-300", "inv-299", "inv-298", "inv-297", "inv-296"])

      const future = await store.list({ updatedSince: "2027-01-01T00:00:00.000Z", limit: 10 })
      expect(future.invocations).toEqual([])
      expect(future.cursor).toBeUndefined()
    }
    finally {
      sqlite.close()
    }
  })

  it("uses updated_at_sequence covering index on SQLite with and without cursor and remains compatible with older read-only schemas", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vh-sqlite-idx-"))
    const client = createClient({ url: `file:${join(dir, "journal.sqlite")}` })
    try {
      const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
      await store.open()
      const oldTs = "2026-01-01T00:00:00.000Z"
      const tieTs = "2026-12-31T10:00:00.000Z"
      await client.execute(`
        WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM cnt WHERE i < 1000)
        INSERT INTO vitehub_agent_invocations (id, status, agent_name, search, search_version, summary, updated_at, record)
        SELECT
          'inv-' || i, 'completed', 'support', 'search ' || i, 3,
          json_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 't-' || i,
            'createdAt', '${oldTs}', 'updatedAt', CASE WHEN i > 990 THEN '${tieTs}' ELSE '${oldTs}' END),
          CASE WHEN i > 990 THEN '${tieTs}' ELSE '${oldTs}' END,
          json_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 't-' || i,
            'createdAt', '${oldTs}', 'updatedAt', CASE WHEN i > 990 THEN '${tieTs}' ELSE '${oldTs}' END, 'observations', json('[]'))
        FROM cnt
      `)

      const captured: Array<{ sql: string, args: unknown[] }> = []
      const origExecute = client.execute.bind(client)
      const tracked = new Proxy(client, {
        get(target, prop) {
          if (prop === "execute") {
            return (stmt: unknown) => {
              if (typeof stmt === "object" && stmt !== null && "sql" in stmt) {
                const sql = String((stmt as { sql: string }).sql)
                if (sql.includes("SELECT sequence, summary")) {
                  captured.push({ sql, args: ((stmt as { args?: unknown[] }).args ?? []) as unknown[] })
                }
              }
              return origExecute(stmt as never)
            }
          }
          const value = Reflect.get(target, prop)
          return typeof value === "function" ? value.bind(target) : value
        },
      })
      const trackedStore = createLibsqlAgentInvocationStore({ client: tracked, maxAge: false, maxRecords: false })

      const page1 = await trackedStore.list({ updatedSince: tieTs, limit: 4 })
      const page2 = await trackedStore.list({ updatedSince: tieTs, cursor: page1.cursor, limit: 4 })
      const page3 = await trackedStore.list({ updatedSince: tieTs, cursor: page2.cursor, limit: 4 })
      expect([...page1.invocations, ...page2.invocations, ...page3.invocations].map(inv => inv.id))
        .toEqual(Array.from({ length: 10 }, (_, idx) => `inv-${1000 - idx}`))
      expect(page3.cursor).toBeUndefined()

      expect(captured).toHaveLength(3)
      for (const query of captured) {
        const plan = (await origExecute({ sql: `EXPLAIN QUERY PLAN ${query.sql}`, args: query.args as never })).rows.map(r => String(r.detail)).join("\n")
        expect(plan).toContain("USING COVERING INDEX vitehub_agent_invocations_updated_at_sequence")
      }

      const migrator = createClient({ url: `file:${join(dir, "journal.sqlite")}` })
      try {
        await migrator.execute("DROP INDEX vitehub_agent_invocations_updated_at_sequence")
        expect(await hasCurrentJournalSchema(migrator, "vitehub_agent_invocations")).toBe(true)
        const fallbackStore = createLibsqlAgentInvocationStore({ client: migrator, maxAge: false, maxRecords: false })
        const fallbackPage = await fallbackStore.list({ updatedSince: tieTs, limit: 10 })
        expect(fallbackPage.invocations).toHaveLength(10)
      }
      finally {
        migrator.close()
      }
    }
    finally {
      client.close()
      rmSync(dir, { force: true, recursive: true })
    }
  })

  it("uses updated_at_sequence index on Postgres (PGlite) with and without cursor and paginates ties cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vh-pg-idx-"))
    const def = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
    const db = createDevPostgresDatabase(def, { binding: "DB" }, { dataDir: dir, migrationsDir: join(dir, "migrations") })
    const pglite = db.$client as {
      close(): Promise<void>
      exec(sql: string): Promise<unknown>
      query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
      transaction<T>(fn: (tx: { query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }) => Promise<T>): Promise<T>
    }
    try {
      const tables = postgresAgentInvocationTables({ tablePrefix: "u_" })
      const statements = await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...tables }))
      for (const stmt of statements) await pglite.exec(stmt.replaceAll('"public".', ""))

      const oldTs = "2026-01-01T00:00:00.000Z"
      const tieTs = "2026-12-31T10:00:00.000Z"
      await pglite.exec(`
        INSERT INTO u_invocations (id, status, agent_name, trace_id, search, summary, capability_ids, updated_at, record)
        SELECT
          'inv-' || i,
          CASE i % 5 WHEN 0 THEN 'completed' WHEN 1 THEN 'failed' WHEN 2 THEN 'cancelled' WHEN 3 THEN 'running' ELSE 'pending' END,
          'support', 't-' || i, 'search ' || i,
          json_build_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 't-' || i,
            'createdAt', '${oldTs}', 'updatedAt', CASE WHEN i > 4990 THEN '${tieTs}' ELSE '${oldTs}' END)::text,
          '[]'::jsonb,
          CASE WHEN i > 4990 THEN '${tieTs}' ELSE '${oldTs}' END,
          json_build_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 't-' || i,
            'createdAt', '${oldTs}', 'updatedAt', CASE WHEN i > 4990 THEN '${tieTs}' ELSE '${oldTs}' END, 'observations', '[]'::json)::text
        FROM generate_series(1, 5000) AS s(i)
      `)
      await pglite.exec("ANALYZE u_invocations")

      const base = agentInvocationPostgresClient(pglite, "test")
      const captured: Array<{ sql: string, params: unknown[] }> = []
      const tracked = {
        unsafe(sql: string, params?: unknown[]) {
          if (sql.includes("ORDER BY u_invocations.sequence DESC")) captured.push({ sql, params: params ?? [] })
          return base.unsafe(sql, params as never)
        },
        begin: base.begin.bind(base),
      }
      const store = createPostgresAgentInvocationStore({ client: () => tracked as never, maxAge: false, maxRecords: false, tablePrefix: "u_" })
      const p1 = await store.list({ updatedSince: tieTs, limit: 4 })
      const p2 = await store.list({ updatedSince: tieTs, cursor: p1.cursor, limit: 4 })
      const p3 = await store.list({ updatedSince: tieTs, cursor: p2.cursor, limit: 4 })
      expect([...p1.invocations, ...p2.invocations, ...p3.invocations].map(inv => inv.id))
        .toEqual(Array.from({ length: 10 }, (_, idx) => `inv-${5000 - idx}`))
      expect(p3.cursor).toBeUndefined()

      for (const query of captured) {
        const plan = (await pglite.query(`EXPLAIN (ANALYZE, BUFFERS) ${query.sql}`, query.params)).rows.map(r => String(r["QUERY PLAN"])).join("\n")
        expect(plan).toContain("u_invocations_updated_at_sequence")
        expect(plan).toContain("Index Searches: 1")
      }
    }
    finally {
      await pglite.close()
      rmSync(dir, { force: true, recursive: true })
    }
  }, 30_000)
})

describe("2. Single-query readLists and readManyCacheKeys on SQLite and Postgres", () => {
  it("executes 250-key getMany and getLists in 1 query each on SQLite without driver.batch", async () => {
    const db = new DatabaseSync(":memory:")
    let queryCount = 0
    let counting = false
    const state = createSqliteAgentState({
      driver: {
        execute(sql, args = []) {
          if (counting) queryCount++
          const trimmed = sql.trim()
          if (/^(BEGIN|COMMIT|ROLLBACK|CREATE|DROP)\b/i.test(trimmed) && args.length === 0) {
            db.exec(sql)
            return { rows: [] }
          }
          const stmt = db.prepare(sql)
          if (/^(SELECT|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed)) {
            return { rows: stmt.all(...(args as Array<string | number | null>)) as Array<Record<string, unknown>> }
          }
          stmt.run(...(args as Array<string | number | null>))
          return { rows: [] }
        },
      },
    })
    try {
      await state.connect()
      db.exec("BEGIN")
      const insC = db.prepare("INSERT INTO vitehub_agent_state_cache (key, value, expires_at) VALUES (?, ?, NULL)")
      const insL = db.prepare("INSERT INTO vitehub_agent_state_lists (key, value, expires_at) VALUES (?, ?, NULL)")
      for (let i = 0; i < 250; i++) {
        insC.run(`c:${i}`, JSON.stringify(i))
        insL.run(`l:${i}`, JSON.stringify(i))
      }
      db.exec("COMMIT")

      counting = true
      queryCount = 0
      expect(await state.getMany([])).toEqual([])
      expect(await state.getLists([])).toEqual([])
      expect(queryCount).toBe(0)

      const cacheKeys = [...Array.from({ length: 250 }, (_, i) => `c:${i}`), "c:0", "missing"]
      const cacheRes = await state.getMany(cacheKeys)
      expect(queryCount).toBe(1)
      expect(cacheRes[0]).toBe(0)
      expect(cacheRes[249]).toBe(249)
      expect(cacheRes[250]).toBe(0)
      expect(cacheRes[251]).toBeNull()

      queryCount = 0
      const listKeys = [...Array.from({ length: 250 }, (_, i) => `l:${i}`), "l:0", "missing"]
      const listRes = await state.getLists(listKeys)
      expect(queryCount).toBe(1)
      expect(listRes[0]).toEqual([0])
      expect(listRes[249]).toEqual([249])
      expect(listRes[250]).toEqual([0])
      expect(listRes[0]).not.toBe(listRes[250])
      expect(listRes[251]).toEqual([])
    }
    finally {
      await state.disconnect()
      db.close()
    }
  })

  it("executes 250-key getMany and getLists in 1 query on Postgres and filters U+0000 and lone surrogates safely", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vh-pg-state-10wh-"))
    const def = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
    const db = createDevPostgresDatabase(def, { binding: "DB" }, { dataDir: dir, migrationsDir: join(dir, "migrations") })
    const pglite = db.$client as {
      close(): Promise<void>
      exec(sql: string): Promise<unknown>
      query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
      transaction<T>(fn: (tx: { query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }) => Promise<T>): Promise<T>
    }
    let queryCount = 0
    let counting = false
    const wrapped = {
      exec: pglite.exec.bind(pglite),
      query: async (sql: string, params?: unknown[]) => {
        if (counting) queryCount++
        return pglite.query(sql, params)
      },
      transaction: pglite.transaction.bind(pglite),
    }
    try {
      const state = createPostgresAgentState({ client: wrapped, tablePrefix: "s10_" })
      await state.connect()
      await pglite.exec(`
        INSERT INTO s10_cache (key, value, expires_at)
        SELECT 'c:' || i, to_json(i)::text, NULL FROM generate_series(0, 249) AS s(i);
        INSERT INTO s10_lists (key, value, expires_at)
        SELECT 'l:' || i, to_json(i)::text, NULL FROM generate_series(0, 249) AS s(i);
      `)

      counting = true
      queryCount = 0
      expect(await state.getMany(["bad\u0000key", "bad\ud800key"])).toEqual([null, null])
      expect(await state.getLists(["bad\u0000key", "bad\ud800key"])).toEqual([[], []])
      expect(queryCount).toBe(0)

      const cacheKeys = [...Array.from({ length: 250 }, (_, i) => `c:${i}`), "bad\u0000key", "c:7", "missing"]
      const cacheRes = await state.getMany(cacheKeys)
      expect(queryCount).toBe(1)
      expect(cacheRes[0]).toBe(0)
      expect(cacheRes[249]).toBe(249)
      expect(cacheRes[250]).toBeNull()
      expect(cacheRes[251]).toBe(7)
      expect(cacheRes[252]).toBeNull()

      queryCount = 0
      const listKeys = [...Array.from({ length: 250 }, (_, i) => `l:${i}`), "bad\u0000key", "l:7", "missing"]
      const listRes = await state.getLists(listKeys)
      expect(queryCount).toBe(1)
      expect(listRes[0]).toEqual([0])
      expect(listRes[249]).toEqual([249])
      expect(listRes[250]).toEqual([])
      expect(listRes[251]).toEqual([7])
      expect(listRes[7]).not.toBe(listRes[251])
      expect(listRes[252]).toEqual([])
    }
    finally {
      await pglite.close()
      rmSync(dir, { force: true, recursive: true })
    }
  }, 30_000)
})

describe("3. readChannelConversation batched getLists, requireKnown cache reuse, and fallback", () => {
  const makeConversationFixture = (options: { includeGetLists: boolean, extraProviderAuthor?: boolean }) => {
    const threadId = "slack:C1:T1"
    const prefix = "chat:bot:slack:"
    const lists = new Map<string, unknown[]>()
    const participants = Array.from({ length: 20 }, (_, i) => `slack:U${i}`)
    lists.set(channelTranscriptParticipantsKey(prefix, threadId), participants)
    for (let i = 0; i < 20; i++) {
      lists.set(`transcripts:user:slack:U${i}`, [
        { __chatSdkTombstone: true },
        { id: `other-${i}`, platform: "slack", role: "user", text: "other thread", threadId: "slack:C1:OTHER", timestamp: 1_700_000_000_000 + i, userKey: `slack:U${i}` },
        { id: `m-${i}-a`, platform: "slack", role: "user", text: `msg a ${i}`, threadId, timestamp: 1_700_000_001_000 + i * 10, userKey: `slack:U${i}` },
        { id: `m-${i}-b`, platform: "slack", role: "assistant", text: `msg b ${i}`, threadId, timestamp: 1_700_000_002_000 + i * 10, userKey: `slack:U${i}` },
      ])
    }
    if (options.extraProviderAuthor) {
      lists.set("transcripts:user:slack:U_EXTRA", [
        { id: "m-extra", platform: "slack", role: "user", text: "discovered via history", threadId, timestamp: 1_700_000_009_000, userKey: "slack:U_EXTRA" },
      ])
    }
    const cache = new Map<string, unknown>([[channelTranscriptAdmissionKey(prefix, threadId), true]])
    const getListCalls: string[] = []
    const getListsCalls: string[][] = []
    const state: Record<string, unknown> = {
      durable: true,
      connect: async () => {},
      disconnect: async () => {},
      get: async (key: string) => cache.get(key) ?? null,
      set: async () => {},
      setIfNotExists: async () => true,
      delete: async () => {},
      acquireLock: async () => null,
      releaseLock: async () => {},
      extendLock: async () => false,
      forceReleaseLock: async () => {},
      subscribe: async () => {},
      unsubscribe: async () => {},
      isSubscribed: async () => false,
      enqueue: async () => 0,
      dequeue: async () => null,
      queueDepth: async () => 0,
      appendToList: async () => {},
      getList: async (key: string) => {
        if (key.includes("transcripts:user:")) getListCalls.push(key)
        return [...(lists.get(key) ?? [])]
      },
      ...(options.includeGetLists ? {
        getLists: async (keys: readonly string[]) => {
          getListsCalls.push([...keys])
          return keys.map(k => [...(lists.get(k) ?? [])])
        },
      } : {}),
    }
    const providerMessages = options.extraProviderAuthor ? [{
      attachments: [],
      author: { fullName: "Extra", isBot: false, isMe: false, userId: "U_EXTRA", userName: "extra" },
      formatted: { type: "root", children: [] },
      id: "p-extra",
      links: [],
      metadata: { dateSent: new Date(1_700_000_008_000), edited: false },
      raw: {},
      text: "provider msg",
      threadId,
    }] : []
    const fakeAdapter = {
      name: "slack",
      channelIdFromThreadId: () => "C1",
      isDM: () => false,
      fetchMessages: async () => ({ messages: providerMessages, nextCursor: undefined }),
    }
    const agent = { name: "bot", chat: { platforms: { slack: fakeAdapter }, state, transcripts: true } }
    const context = {
      agentIdentity: { name: "bot" },
      capabilities: {},
      memo: (_k: string, fn: () => unknown) => fn(),
      runtime: "unknown" as const,
      runtimeConfig: {},
      waitUntil: () => {},
    }
    const registration = { adapter: "slack", channelId: "slack", id: "slack", provider: "slack" }
    return { agent, context, getListCalls, getListsCalls, registration, threadId }
  }

  it("batches transcript reads in 1 getLists call, reuses requireKnown transcripts, and fetches only newly discovered authors", async () => {
    const fixture = makeConversationFixture({ includeGetLists: true, extraProviderAuthor: true })
    const conv = await readChannelConversation(fixture.agent as never, fixture.context as never, fixture.registration as never, { agentName: "bot" }, {
      attachmentBytes: 1024 * 1024,
      requireKnown: true,
      signal: new AbortController().signal,
      threadId: fixture.threadId,
    })

    expect(fixture.getListCalls).toEqual([])
    expect(fixture.getListsCalls).toHaveLength(2)
    expect(fixture.getListsCalls[0]).toHaveLength(20)
    expect(fixture.getListsCalls[1]).toEqual(["transcripts:user:slack:U_EXTRA"])
    expect(conv.messages.some(m => m.text === "other thread")).toBe(false)
    expect(conv.messages.some(m => m.text === "discovered via history")).toBe(true)
    expect(conv.messages.filter(m => m.text.startsWith("msg a "))).toHaveLength(20)
    expect(conv.messages.filter(m => m.text.startsWith("msg b "))).toHaveLength(20)
  })

  it("falls back to history.list when state lacks getLists and produces identical conversation results", async () => {
    const batched = makeConversationFixture({ includeGetLists: true, extraProviderAuthor: true })
    const fallback = makeConversationFixture({ includeGetLists: false, extraProviderAuthor: true })
    const [convBatched, convFallback] = await Promise.all([
      readChannelConversation(batched.agent as never, batched.context as never, batched.registration as never, { agentName: "bot" }, {
        attachmentBytes: 1024 * 1024,
        requireKnown: true,
        signal: new AbortController().signal,
        threadId: batched.threadId,
      }),
      readChannelConversation(fallback.agent as never, fallback.context as never, fallback.registration as never, { agentName: "bot" }, {
        attachmentBytes: 1024 * 1024,
        requireKnown: true,
        signal: new AbortController().signal,
        threadId: fallback.threadId,
      }),
    ])
    expect(fallback.getListCalls.length).toBeGreaterThan(0)
    expect(convBatched.messages).toEqual(convFallback.messages)
    expect(convBatched.truncated).toBe(convFallback.truncated)
  })
})

describe("4. capability-runtime O(P log P) conflict sweep, memoized parent stats, and bounded concurrency", () => {
  it("matches naive O(N^2) conflict detection across tricky segment-boundary paths, roots, and multi-path sources", () => {
    const pathPool = ["", "a", "a-b", "a.txt", "a/c", "a/c/d", "a/c-e", "a/c/d/e", "b", "b/x", ".agents/skills/s1/SKILL.md", ".agents/skills/s2/SKILL.md"]
    let seed = 1337
    const nextInt = (max: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % max
    }

    for (let trial = 0; trial < 200; trial++) {
      const cCount = nextInt(6)
      const eCount = nextInt(6)
      const contributed = Array.from({ length: cCount }, () =>
        Array.from({ length: 1 + nextInt(3) }, () => pathPool[nextInt(pathPool.length)]!),
      )
      const existing = Array.from({ length: eCount }, () =>
        Array.from({ length: 1 + nextInt(3) }, () => pathPool[nextInt(pathPool.length)]!),
      )

      const expectedContrib = new Set<number>()
      for (let i = 0; i < contributed.length; i++) {
        let hit = false
        for (let j = 0; j < i && !hit; j++) {
          if (contributed[j]!.some(l => contributed[i]!.some(r => workspacePathsConflict(l, r)))) hit = true
        }
        for (let k = 0; k < existing.length && !hit; k++) {
          if (existing[k]!.some(l => contributed[i]!.some(r => workspacePathsConflict(l, r)))) hit = true
        }
        if (hit) expectedContrib.add(i)
      }
      expect(findContributedSourceConflictIndices(contributed, existing)).toEqual(expectedContrib)

      const allMap = new Map<string, readonly string[]>()
      contributed.forEach((p, idx) => allMap.set(`c${idx}`, p))
      existing.forEach((p, idx) => allMap.set(`e${idx}`, p))
      const expectedOverlap = new Set<string>()
      for (const [k1, p1] of allMap) {
        for (const [k2, p2] of allMap) {
          if (k1 === k2) continue
          if (p1.some(l => p2.some(r => workspacePathsConflict(l, r)))) {
            expectedOverlap.add(k1)
            break
          }
        }
      }
      expect(findOverlappingSourceKeys(allMap)).toEqual(expectedOverlap)
    }
  })

  it("skips provider reads when no pair of Sources needs comparison", async () => {
    const listWorkspaceSourceKeys = vi.fn(async () => ["guide.md"])
    const runtime = { ...workspaceRuntime, listWorkspaceSourceKeys }
    const sources = { docs: { mount: { path: "" }, getKeys: async () => ["guide.md"], getItem: async () => null } }
    await assertWorkspaceContribution("docs", { sources } as never, { name: "test" } as never, runtime)
    await assertWorkspaceContribution("rules", { rules: {} }, { name: "test", sources } as never, runtime)
    expect(listWorkspaceSourceKeys).not.toHaveBeenCalled()
  })

  it("checks the entire mount for existing files even with probe keys", async () => {
    const docs = { mount: { path: "docs" }, probeKeys: ["guide.md"], getKeys: async () => ["guide.md"], getItem: async () => null }
    const fs = { exists: async () => false, list: async (path: string) => path === "docs" ? ["private.md"] : [] }
    await expect(assertResolvedWorkspaceContributionSources(
      [{ capabilityId: "docs", rules: [], sources: ["docs"] }],
      { name: "test", sources: { docs } } as never,
      undefined,
      { fs } as never,
      workspaceRuntime,
    )).rejects.toThrow("conflicts with an existing Workspace path")
  })

  it("preserves deterministic conflict error selection in configured order including dash-vs-slash prefixes", async () => {
    const rt = { capabilities: {}, memo: () => {}, runtime: "unknown" as const, runtimeConfig: {}, waitUntil: () => {} }
    const emptyWs = {
      history: {},
      fs: {
        exists: async () => false,
        glob: async () => [],
        list: async () => [],
        materializeSources: async () => ({ bytes: 0, directories: 0, durationMs: 0, files: 0, path: "", sources: [] }),
        readFile: async () => { throw new Error("missing") },
        search: async () => [],
        stat: async () => { throw new ViteHubError("WORKSPACE_NOT_FOUND", "missing") },
      },
      tools: { inspect: () => ({}), none: () => ({}) },
    }
    const makeSrc = (mount: string) => ({
      mount: { path: mount },
      getKeys: async () => [""],
      getItem: async () => ({ key: "", content: "ok" }),
    })

    const cap = defineCapability({
      id: "ordered",
      workspace: {
        sources: {
          first: makeSrc("a"),
          dashBetween: makeSrc("a-b"),
          secondChild: makeSrc("a/c"),
          thirdChild: makeSrc("a/d"),
        } as never,
      },
    })
    await expect(resolveAgentCapabilities({ capabilities: [cap] }, rt as never, {}, emptyWs as never, "read", {
      workspaceDefinition: { name: "test", sources: {} },
    })).rejects.toThrow('workspace contribution source "secondChild" conflicts with contributed Workspace Source "first"')

    const capExisting = defineCapability({
      id: "existing-order",
      workspace: {
        sources: {
          ok: makeSrc("z/ok"),
          firstConflict: makeSrc("a/sub"),
          secondConflict: makeSrc("b/sub"),
          existingB: makeSrc("duplicate"),
        } as never,
      },
    })
    await expect(resolveAgentCapabilities({ capabilities: [capExisting] }, rt as never, {}, emptyWs as never, "read", {
      workspaceDefinition: {
        name: "test",
        sources: {
          existingB: makeSrc("b"),
          existingA: makeSrc("a"),
        } as never,
      },
    })).rejects.toThrow('workspace contribution source "firstConflict" conflicts with Workspace Source "existingA"')
  })

  it("memoizes shared parentPaths stats and bounds FS concurrency across 64 skill sources", async () => {
    const statByPath = new Map<string, number>()
    let inFlight = 0
    let maxInFlight = 0
    const track = async <T>(fn: () => Promise<T>): Promise<T> => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 2))
      try { return await fn() }
      finally { inFlight-- }
    }
    const workspace = {
      history: {},
      fs: {
        exists: vi.fn((_path: string) => track(async () => false)),
        glob: vi.fn(async () => []),
        list: vi.fn((_path = "") => track(async () => [])),
        materializeSources: vi.fn(async () => ({ bytes: 0, directories: 0, durationMs: 0, files: 0, path: "", sources: [] })),
        readFile: vi.fn(async () => { throw new Error("missing") }),
        search: vi.fn(async () => []),
        stat: vi.fn((path: string) => track(async () => {
          statByPath.set(path, (statByPath.get(path) ?? 0) + 1)
          throw new ViteHubError("WORKSPACE_NOT_FOUND", "missing")
        })),
      },
      tools: { inspect: () => ({}), none: () => ({}) },
    }
    const sources: Record<string, unknown> = {}
    for (let i = 0; i < 64; i++) {
      const slug = String(i).padStart(2, "0")
      sources[`skill_${slug}`] = {
        mount: { path: `.agents/skills/mcp-${slug}/SKILL.md` },
        getKeys: async () => [""],
        getItem: async () => ({ key: "", content: `# Skill ${slug}` }),
      }
    }
    const cap = defineCapability({ id: "mcp", workspace: { sources: sources as never } })
    const rt = { capabilities: {}, memo: () => {}, runtime: "unknown" as const, runtimeConfig: {}, waitUntil: () => {} }
    const resolved = await resolveAgentCapabilities({ capabilities: [cap] }, rt as never, {}, workspace as never, "read", {
      workspaceDefinition: { name: "memo-test", sources: {} },
    })
    await resolved.close()

    expect(statByPath.get(".agents")).toBe(1)
    expect(statByPath.get(".agents/skills")).toBe(1)
    expect(workspace.fs.stat).toHaveBeenCalledTimes(66)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(16)
  })

  it("runs conditionalWorkspacePersistence checks and writes with bounded concurrency", async () => {
    const wsName = `persist-10wh-${crypto.randomUUID()}`
    const wsDef = defineWorkspace({ store: { driver: "memory" } })
    registerWorkspace(wsName, wsDef)
    const realWorkspace = useWorkspaceFacade(wsName, { mode: "write" })
    let inFlight = 0
    let maxInFlight = 0
    const track = async <T>(fn: () => Promise<T>): Promise<T> => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 4))
      try { return await fn() }
      finally { inFlight-- }
    }
    const trackedFs = new Proxy(realWorkspace.fs, {
      get(target, prop) {
        const value = Reflect.get(target, prop)
        if (typeof value !== "function") return value
        if (prop === "exists" || prop === "writeFile") {
          return (...args: unknown[]) => track(() => Reflect.apply(value, target, args) as Promise<unknown>)
        }
        return value.bind(target)
      },
    })
    const baseWorkspace = new Proxy(realWorkspace, {
      get(target, prop) {
        if (prop === "fs") return trackedFs
        const value = Reflect.get(target, prop)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    const sources: Record<string, unknown> = {}
    const persistencePaths: string[] = []
    for (let i = 0; i < 24; i++) {
      const slug = String(i).padStart(2, "0")
      const dirPath = `.agents/skills/persist-${slug}`
      const path = `${dirPath}/SKILL.md`
      persistencePaths.push(path)
      sources[`persist_${slug}`] = {
        mount: { path: dirPath },
        getKeys: async () => ["SKILL.md"],
        getItem: async (key: string) => ({ key, content: `# Persisted ${slug}` }),
      }
    }
    const cap = Object.assign(
      defineCapability({ id: "persist-mcp", workspace: { sources: sources as never } }),
      { [workspacePersistencePathsSymbol]: persistencePaths },
    )
    const rt = { capabilities: {}, memo: () => {}, runtime: "unknown" as const, runtimeConfig: {}, waitUntil: () => {} }
    const resolved = await resolveAgentCapabilities({ capabilities: [cap] }, rt as never, {}, baseWorkspace as never, "write", {
      driverKind: "provider",
      invocationKind: "run",
      workspaceDefinition: { ...wsDef, name: wsName },
    })
    await resolved.close()

    for (const path of persistencePaths) {
      expect(await realWorkspace.fs.exists(path as never)).toBe(true)
    }
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(16)
  })
})
