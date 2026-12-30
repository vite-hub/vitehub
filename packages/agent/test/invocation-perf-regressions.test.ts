import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createClient } from "@libsql/client"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineDatabase } from "../../database/src/definition.ts"
import { withDevPglite } from "../../database/src/runtime/pglite.ts"
import { createPostgresDatabase } from "../../database/src/runtime/postgres.ts"
import { openAgentInvocationJournalFile } from "../src/internal/agent-invocations-journal-file.ts"
import { chatStreamSqlSource } from "../src/internal/chat-stream-sql.ts"
import {
  agentInvocationsAreInstanceLocal,
  bindAgentInvocations,
  defineAgentInvocations,
  storeSupportsAtomicTerminalRelease,
  storeSupportsBatchObservationUpdates,
} from "../src/invocations.ts"
import { installAgentInvocations, resolveAgentInvocationsSetting } from "../src/invocations/app.ts"
import { createD1AgentInvocationStore, d1AgentInvocationSchema } from "../src/invocations/d1.ts"
import { postgresAgentInvocationTables } from "../src/invocations/postgres.ts"
import { agentInvocationPostgresClient } from "../src/invocations/postgres-clients.ts"
import { createPostgresAgentInvocationStore } from "../src/invocations/postgres-store.ts"
import { searchableAgentInvocationText } from "../src/invocations/search.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { createPostgresAgentState } from "../src/state/postgres.ts"
import { createLibsqlAgentState } from "../src/state/sqlite.ts"
import { webhookDelivery } from "./support/agent-state-suite.ts"
import { tempDir } from "./support/temp-dir-g.ts"

import type { AgentInvocationPostgresClient } from "../src/invocations/postgres-store.ts"
import type { AgentInvocationStoreCreateInput } from "../src/invocations.ts"

const createDevPostgresDatabase = withDevPglite(createPostgresDatabase)
const ts = "2026-10-01T00:00:00.000Z"
const runtime = () => ({ memo: <T>(_key: string, create: () => T) => create(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: () => {} })

const makeInvocation = (id: string, input: Partial<AgentInvocationStoreCreateInput> = {}): AgentInvocationStoreCreateInput => ({
  agentName: "support",
  createdAt: ts,
  id,
  observations: [],
  status: "running",
  traceId: `trace-${id}`,
  updatedAt: ts,
  ...input,
})

interface PgliteHandle {
  close: () => Promise<void>
  exec: (sql: string) => Promise<unknown>
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
  transaction: <T>(run: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }) => Promise<T>) => Promise<T>
}

async function openPglite(prefix: string): Promise<PgliteHandle> {
  const dir = await tempDir(prefix)
  const definition = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
  const db = createDevPostgresDatabase(definition, { binding: "DB" }, { dataDir: dir, migrationsDir: join(dir, "migrations") })
  return db.$client as PgliteHandle
}

async function migratePgInvocations(pglite: PgliteHandle, tablePrefix: string): Promise<void> {
  const tables = postgresAgentInvocationTables({ tablePrefix })
  const statements = await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...tables }))
  for (const statement of statements) await pglite.exec(statement.replaceAll('"public".', ""))
}

afterEach(() => {
  installAgentInvocations({})
})

describe("batch observation updates, atomic terminal release, and deferredDatabaseStore", () => {
  it("batches observations and releases claims atomically on SQLite", async () => {
    const dir = await tempDir("vh-sqlite-batch-")
    const raw = createClient({ url: `file:${join(dir, "journal.sqlite")}` })
    let txns = 0
    let standaloneDeletes = 0
    const tracked = new Proxy(raw, {
      get(target, property) {
        const value = Reflect.get(target, property)
        if (property === "transaction") {
          return async (mode?: "read" | "write" | "deferred") => {
            txns++
            return await target.transaction(mode)
          }
        }
        if (property === "execute") {
          return (stmt: string | { sql: string, args?: unknown[] }) => {
            const sql = typeof stmt === "string" ? stmt : stmt.sql
            if (sql.includes("DELETE FROM vitehub_agent_invocations_claims")) standaloneDeletes++
            return target.execute(stmt as never)
          }
        }
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    try {
      const store = createLibsqlAgentInvocationStore({ client: tracked, maxAge: false, maxRecords: false })
      expect(storeSupportsBatchObservationUpdates(store)).toBe(true)
      expect(storeSupportsAtomicTerminalRelease(store)).toBe(true)
      await store.open()

      txns = 0
      standaloneDeletes = 0
      const invocations = defineAgentInvocations({ store })
      const journal = await bindAgentInvocations(invocations, { ...runtime(), run: { runId: "sq-batch" } }, { agentName: "support" })
      await journal!.running()
      for (let i = 0; i < 40; i++) {
        await journal!.context.traceLog!.append({ attributes: { step: i }, name: "agent.tool.call", type: "run" })
      }
      await journal!.finish("completed")

      expect(txns).toBeLessThan(15)
      expect(standaloneDeletes).toBe(0)
      expect(await store.getClaimToken(journal!.id)).toBeUndefined()
      expect((await store.get(journal!.id))?.observations).toHaveLength(40)

      await store.create(makeInvocation("non-term"))
      expect(await store.claim("non-term", "owner-1", 60_000)).toBe(true)
      await Promise.all([
        store.update("non-term", { annotations: { step: 1 }, releaseClaim: true, timestamp: ts }, "owner-1"),
        store.update("non-term", { status: "completed", timestamp: ts }, "owner-1"),
      ])
      expect(await store.getClaimToken("non-term")).toBeDefined()
      await store.update("non-term", { releaseClaim: true, status: "completed", timestamp: ts }, "owner-1")
      expect(await store.getClaimToken("non-term")).toBeUndefined()

      await store.create(makeInvocation("retry"))
      expect(await store.claim("retry", "owner-2", 60_000)).toBe(true)
      const [failed, reopened] = await Promise.all([
        store.update("retry", { releaseClaim: true, status: "failed", timestamp: ts }, "owner-2"),
        store.update("retry", { reopen: true, timestamp: ts }, "owner-2"),
      ])
      expect(failed?.status).toBe("failed")
      expect(reopened).toBeUndefined()
      expect((await store.get("retry"))?.status).toBe("failed")
      expect(await store.getClaimToken("retry")).toBeUndefined()
    }
    finally {
      raw.close()
    }
  })

  it("batches observations and releases claims atomically on Postgres", async () => {
    const pglite = await openPglite("vh-pg-batch-")
    try {
      await migratePgInvocations(pglite, "b1_")
      const base = agentInvocationPostgresClient(pglite, "test")
      let txns = 0
      let standaloneRelease = 0
      let atomicTerminalRelease = 0
      const tracked: AgentInvocationPostgresClient = {
        unsafe(query, params) {
          if (/UPDATE b1_invocations SET revision = revision \+ 1, claim_id = NULL/.test(query)) standaloneRelease++
          return base.unsafe(query, params)
        },
        begin(run) {
          txns++
          return base.begin(tx => run({
            unsafe(query, params) {
              if (/UPDATE b1_invocations SET status =/.test(query) && query.includes("claim_id = NULL")) atomicTerminalRelease++
              return tx.unsafe(query, params)
            },
          }))
        },
      }
      const store = createPostgresAgentInvocationStore({ client: () => tracked, maxAge: false, maxRecords: false, tablePrefix: "b1_" })
      expect(storeSupportsBatchObservationUpdates(store)).toBe(true)
      expect(storeSupportsAtomicTerminalRelease(store)).toBe(true)
      await store.get("warmup")

      txns = 0
      standaloneRelease = 0
      atomicTerminalRelease = 0
      const invocations = defineAgentInvocations({ store })
      const journal = await bindAgentInvocations(invocations, { ...runtime(), run: { runId: "pg-batch" } }, { agentName: "support" })
      await journal!.running()
      for (let i = 0; i < 40; i++) {
        await journal!.context.traceLog!.append({ attributes: { step: i }, name: "agent.tool.call", type: "run" })
      }
      await journal!.finish("completed")

      expect(txns).toBeLessThanOrEqual(6)
      expect(standaloneRelease).toBe(0)
      expect(atomicTerminalRelease).toBe(1)
      expect(await store.getClaimToken(journal!.id)).toBeUndefined()
      expect((await store.get(journal!.id))?.observations).toHaveLength(40)

      await store.create(makeInvocation("pg-non-term"))
      expect(await store.claim("pg-non-term", "owner-1", 60_000)).toBe(true)
      await store.update("pg-non-term", { annotations: { step: 1 }, releaseClaim: true, timestamp: ts }, "owner-1")
      expect(await store.getClaimToken("pg-non-term")).toBeDefined()
      await store.update("pg-non-term", { releaseClaim: true, status: "completed", timestamp: ts }, "owner-1")
      expect(await store.getClaimToken("pg-non-term")).toBeUndefined()
    }
    finally {
      await pglite.close()
    }
  })

  it("preserves getMany, getSummaries, open, capability markers, chatStreamSql, and error retry in deferredDatabaseStore", async () => {
    const client = createClient({ url: "file::memory:" })
    const backing = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const getManySpy = vi.spyOn(backing, "getMany")
    const getSummariesSpy = vi.spyOn(backing, "getSummaries")
    const releaseSpy = vi.spyOn(backing, "release")
    let sawBatchObservations = false
    let sawAtomicRelease = false
    const origUpdate = backing.update.bind(backing)
    vi.spyOn(backing, "update").mockImplementation(async (id, input, claimId) => {
      if (input.observations && input.observations.length > 1) sawBatchObservations = true
      if (input.releaseClaim) sawAtomicRelease = true
      return await origUpdate(id, input, claimId)
    })
    let failOnce = true
    const chatSql = vi.fn(() => ({ dialect: "sqlite" as const, query: vi.fn(async () => []) }))
    installAgentInvocations({
      database: async () => {
        if (failOnce) {
          failOnce = false
          throw new Error("transient load failure")
        }
        return {
          createDatabaseAgentInvocationStore: () => backing,
          databaseChatStreamSql: chatSql,
        }
      },
    })
    try {
      const invocations = resolveAgentInvocationsSetting("database")!
      expect(chatStreamSqlSource(invocations)).toBeTypeOf("function")

      await expect(invocations.get("d1")).rejects.toThrow("transient load failure")
      await expect(invocations.get("d1")).resolves.toBeUndefined()
      expect(await agentInvocationsAreInstanceLocal(invocations)).toBe(true)

      await backing.create(makeInvocation("d1", { status: "completed" }))
      await backing.create(makeInvocation("d2", { status: "completed" }))
      expect((await invocations.getMany(["d1", "d2"])).map(r => r.id)).toEqual(["d1", "d2"])
      expect((await invocations.getSummaries(["d1", "d2"])).map(r => r.id)).toEqual(["d1", "d2"])
      expect(getManySpy).toHaveBeenCalledOnce()
      expect(getSummariesSpy).toHaveBeenCalledOnce()

      const journal = await bindAgentInvocations(invocations, { ...runtime(), run: { runId: "def-batch" } }, { agentName: "support" })
      await journal!.running()
      for (let i = 0; i < 15; i++) {
        await journal!.context.traceLog!.append({ attributes: { step: i }, name: "agent.tool.call", type: "run" })
      }
      await journal!.finish("completed")
      expect(sawBatchObservations).toBe(true)
      expect(sawAtomicRelease).toBe(true)
      expect(releaseSpy).not.toHaveBeenCalled()
      expect(await backing.getClaimToken(journal!.id)).toBeUndefined()
    }
    finally {
      client.close()
    }
  })
})

describe("Postgres incremental search/capabilityIds and SQL-side observation projection", () => {
  it("omits unchanged search and capability_ids updates while keeping exact parity and rollback safety", async () => {
    const pglite = await openPglite("vh-pg-inc-")
    try {
      await migratePgInvocations(pglite, "inc_")
      const base = agentInvocationPostgresClient(pglite, "test")
      let searchUpdates = 0
      let capUpdates = 0
      let failNextCommit = false
      const wrapped: AgentInvocationPostgresClient = {
        unsafe: (query, params) => base.unsafe(query, params),
        begin: run => base.begin(async (tx) => {
          const out = await run({
            unsafe(query, params) {
              if (query.startsWith("UPDATE inc_invocations SET")) {
                if (query.includes("search =")) searchUpdates++
                if (query.includes("capability_ids =")) capUpdates++
              }
              return tx.unsafe(query, params)
            },
          })
          if (failNextCommit) {
            failNextCommit = false
            throw new Error("forced rollback")
          }
          return out
        }),
      }
      const store = createPostgresAgentInvocationStore({ client: () => wrapped, maxAge: false, maxRecords: false, tablePrefix: "inc_" })
      await store.create(makeInvocation("inc-1", { capabilityIds: ["cap-a"] }))
      searchUpdates = 0
      capUpdates = 0

      for (const seq of [1, 2]) {
        await store.update("inc-1", {
          observation: { attributes: { "capability.id": "cap-a", "message.content": "hello", "tool.output": `ignored-${seq}` }, name: "agent.tool.call", sequence: seq, timestamp: ts, type: "run" },
          timestamp: ts,
        })
      }
      searchUpdates = 0
      capUpdates = 0
      for (let seq = 3; seq <= 15; seq++) {
        await store.update("inc-1", {
          observation: { attributes: { "capability.id": "cap-a", "message.content": "hello", "tool.output": `ignored-${seq}` }, name: "agent.tool.call", sequence: seq, timestamp: ts, type: "run" },
          timestamp: ts,
        })
      }
      expect(searchUpdates).toBe(0)
      expect(capUpdates).toBe(0)

      failNextCommit = true
      await expect(store.update("inc-1", {
        observation: { attributes: { "capability.id": "cap-rolled-back", "message.content": "rolled-back-token" }, name: "agent.tool.call", sequence: 16, timestamp: ts, type: "run" },
        timestamp: ts,
      })).rejects.toThrow("forced rollback")

      searchUpdates = 0
      capUpdates = 0
      await store.update("inc-1", {
        observation: { attributes: { "capability.id": "cap-b", "message.content": "rolled-back-token" }, name: "agent.tool.call", sequence: 16, timestamp: ts, type: "run" },
        timestamp: ts,
      })
      expect(searchUpdates).toBe(1)
      expect(capUpdates).toBe(1)

      const [dbRow] = (await pglite.query("SELECT search, capability_ids FROM inc_invocations WHERE id = 'inc-1'")).rows
      const record = (await store.get("inc-1"))!
      expect(dbRow!.search).toBe(searchableAgentInvocationText(record))
      expect(dbRow!.capability_ids).toEqual(["cap-a", "cap-b"])
      expect((await store.list({ search: "rolled-back-token" })).invocations.map(i => i.id)).toEqual(["inc-1"])
      expect((await store.list({ capabilityId: "cap-b" })).invocations.map(i => i.id)).toEqual(["inc-1"])
      expect((await store.list({ capabilityId: "cap-rolled-back" })).invocations).toEqual([])
    }
    finally {
      await pglite.close()
    }
  })

  it("projects observations in Postgres SQL for get() and getMany(), forwards afterSequence, handles U+0000, and indexes observations by name", async () => {
    const pglite = await openPglite("vh-pg-proj-")
    try {
      await migratePgInvocations(pglite, "proj_")
      const base = agentInvocationPostgresClient(pglite, "test")
      let lastRawRecordLen = 0
      const measured: AgentInvocationPostgresClient = {
        async unsafe(query, params) {
          const rows = await base.unsafe(query, params)
          if (query.includes("FROM proj_invocations r")) {
            for (const row of rows) {
              if (typeof row.record === "string") lastRawRecordLen = row.record.length
            }
          }
          return rows
        },
        begin: base.begin.bind(base),
      }
      const store = createPostgresAgentInvocationStore({ client: () => measured, maxAge: false, maxRecords: false, tablePrefix: "proj_" })
      const observations = Array.from({ length: 500 }, (_, idx) => ({
        attributes: { "tool.output": "z".repeat(400), step: idx + 1 },
        name: idx === 499 ? "agent.invocation.finish" : "agent.tool.call",
        sequence: idx + 1,
        timestamp: ts,
        type: "run" as const,
      }))
      await store.create(makeInvocation("done", { observations, status: "completed" }))
      await store.create(makeInvocation("live", { observations: [observations[0]!] }))
      await store.update("live", { observations: observations.slice(1), timestamp: ts })
      await store.create(makeInvocation("nul", {
        observations: [
          { attributes: { "message.content": "zero\u0000byte" }, name: "agent.tool.call", sequence: 1, timestamp: ts, type: "run" },
          { attributes: { "message.content": "done\u0000ok" }, name: "agent.invocation.finish", sequence: 2, timestamp: ts, type: "run" },
        ],
        status: "completed",
      }))
      await pglite.exec("ANALYZE proj_invocations; ANALYZE proj_invocations_observations;")

      const filteredDone = await store.get("done", { observationNames: ["agent.invocation.finish"] })
      expect(filteredDone?.observations.map(o => o.sequence)).toEqual([500])
      expect(lastRawRecordLen).toBeLessThan(2000)

      expect((await store.get("done", { afterSequence: 497 }))?.observations.map(o => o.sequence)).toEqual([498, 499, 500])
      expect((await store.get("done", { afterSequence: 497, observationNames: ["agent.invocation.finish"] }))?.observations.map(o => o.sequence)).toEqual([500])
      expect((await store.get("done", { observationNames: [] }))?.observations).toEqual([])
      expect((await store.get("live", { afterSequence: 497 }))?.observations.map(o => o.sequence)).toEqual([498, 499, 500])
      expect((await store.get("live", { afterSequence: 497, observationNames: ["agent.invocation.finish"] }))?.observations.map(o => o.sequence)).toEqual([500])

      const many = await store.getMany(["done", "live"], { afterSequence: 498, observationNames: ["agent.invocation.finish"] })
      expect(many.map(r => ({ id: r.id, seqs: r.observations.map(o => o.sequence) }))).toEqual([
        { id: "done", seqs: [500] },
        { id: "live", seqs: [500] },
      ])

      await store.create(makeInvocation("live-nul", { observations: [] }))
      await store.update("live-nul", {
        observations: [1, 2].map(sequence => ({
          attributes: { "message.content": "zero\u0000byte" },
          name: "agent.tool.call",
          sequence,
          timestamp: ts,
          type: "run" as const,
        })),
        timestamp: ts,
      })
      expect((await store.get("live-nul", { afterSequence: 1 }))?.observations.map(o => o.sequence)).toEqual([2])
      expect((await store.getMany(["live-nul"], { afterSequence: 1 }))[0]?.observations.map(o => o.sequence)).toEqual([2])

      const nulRes = await store.get("nul", { afterSequence: 1, observationNames: ["agent.invocation.finish"] })
      expect(nulRes?.observations).toMatchObject([{ attributes: { "message.content": "done\u0000ok" }, name: "agent.invocation.finish", sequence: 2 }])

      const plan = (await pglite.query(
        `EXPLAIN SELECT string_agg(o.observation, ',' ORDER BY o.position) FROM proj_invocations_observations o WHERE o.invocation_sequence = 2 AND md5(o.name) = md5($1) AND o.name = $1`,
        ["agent.invocation.finish"],
      )).rows.map(r => String(r["QUERY PLAN"])).join("\n")
      expect(plan).toContain("proj_invocations_observations_name")

      const longName = randomBytes(4000).toString("base64")
      await store.create(makeInvocation("long-name"))
      const longSequence = (await pglite.query("SELECT sequence::text AS sequence FROM proj_invocations WHERE id = 'long-name'")).rows[0]!.sequence
      await pglite.query(
        "INSERT INTO proj_invocations_observations (invocation_sequence, name, observation) VALUES ($1::bigint, $2, $3)",
        [longSequence, longName, JSON.stringify({ name: longName, sequence: 1, timestamp: ts, type: "run" })],
      )
      expect((await store.get("long-name", { observationNames: [longName] }))?.observations.map(o => o.sequence)).toEqual([1])
      expect((await store.getMany(["long-name"], { observationNames: [longName, "agent.invocation.finish"] }))[0]?.observations.map(o => o.sequence)).toEqual([1])
    }
    finally {
      await pglite.close()
    }
  })
})

describe("sargable triggeredBy indexes and journal-file prepared statements", () => {
  it("uses triggered_by_trimmed index on SQLite, D1, and Postgres while preserving raw listTriggeredBy", async () => {
    const dir = await tempDir("vh-trig-sq-")
    const sqliteFile = join(dir, "journal.sqlite")
    const client = createClient({ url: `file:${sqliteFile}` })
    try {
      const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
      await store.open()
      await client.execute(`
        WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM cnt WHERE i < 1000)
        INSERT INTO vitehub_agent_invocations (id, status, agent_name, search, search_version, summary, updated_at, record)
        SELECT 'inv-' || i, CASE WHEN i % 100 = 0 THEN 'running' ELSE 'completed' END, 'support', '', 3,
          json_object('id', 'inv-' || i, 'status', CASE WHEN i % 100 = 0 THEN 'running' ELSE 'completed' END, 'agentName', 'support', 'traceId', 't-' || i,
            'annotations', CASE WHEN i % 250 = 0 THEN json_object('triggeredBy', ' Alice ') ELSE json_object('triggeredBy', 'user-' || (i % 100)) END,
            'createdAt', '${ts}', 'updatedAt', '${ts}'),
          '${ts}',
          json_object('id', 'inv-' || i, 'status', CASE WHEN i % 100 = 0 THEN 'running' ELSE 'completed' END, 'agentName', 'support', 'traceId', 't-' || i,
            'createdAt', '${ts}', 'updatedAt', '${ts}', 'observations', json('[]'))
        FROM cnt
      `)
      await client.execute("ANALYZE")

      let capturedSql: { args: unknown[], sql: string } | undefined
      const origExec = client.execute.bind(client)
      const spied = new Proxy(client, {
        get(target, prop) {
          if (prop === "execute") {
            return (stmt: string | { args?: unknown[], sql: string }) => {
              if (typeof stmt === "object" && stmt.sql.includes("annotations.triggeredBy")) {
                capturedSql = { args: stmt.args ?? [], sql: stmt.sql }
              }
              return origExec(stmt as never)
            }
          }
          const value = Reflect.get(target, prop)
          return typeof value === "function" ? value.bind(target) : value
        },
      })
      const listResult = await createLibsqlAgentInvocationStore({ client: spied, maxAge: false, maxRecords: false }).list({ triggeredBy: "Alice" })
      expect(listResult.invocations.map(i => i.id)).toEqual(["inv-1000", "inv-750", "inv-500", "inv-250"])
      expect(await store.listTriggeredBy("support")).toContain(" Alice ")

      const sqPlan = (await origExec({ args: capturedSql!.args as never, sql: `EXPLAIN QUERY PLAN ${capturedSql!.sql}` }))
        .rows.map(r => String(r.detail)).join("\n")
      expect(sqPlan).toContain("USING INDEX vitehub_agent_invocations_triggered_by_trimmed")
      expect(sqPlan).not.toContain("TEMP B-TREE")

      const jf = await openAgentInvocationJournalFile(sqliteFile)
      try {
        const allPage = jf.list({ limit: 3 })
        expect(allPage.invocations.map(r => r.id)).toEqual(["inv-1000", "inv-999", "inv-998"])
        const beforePage = jf.list({ cursor: allPage.cursor, limit: 3 })
        expect(beforePage.invocations.map(r => r.id)).toEqual(["inv-997", "inv-996", "inv-995"])
        const runningPage = jf.list({ limit: 3, status: "running" })
        expect(runningPage.invocations.map(r => r.id)).toEqual(["inv-1000", "inv-900", "inv-800"])
        const runningBefore = jf.list({ cursor: runningPage.cursor, limit: 3, status: "running" })
        expect(runningBefore.invocations.map(r => r.id)).toEqual(["inv-700", "inv-600", "inv-500"])
      }
      finally {
        jf.close()
      }
    }
    finally {
      client.close()
    }

    const d1db = new DatabaseSync(":memory:")
    try {
      for (const ddl of d1AgentInvocationSchema({ tablePrefix: "d1_" })) d1db.exec(ddl)
      let capturedD1: { args: unknown[], sql: string } | undefined
      const d1Adapter = {
        prepare(sql: string) {
          const mk = (args: unknown[] = []) => ({
            bind: (...next: unknown[]) => mk(next),
            all: async <T>() => {
              if (sql.includes("annotations.triggeredBy")) capturedD1 = { args, sql }
              return { meta: { changes: 0 }, results: d1db.prepare(sql).all(...(args as Array<string | number | null>)) as T[] }
            },
          })
          return mk()
        },
        batch: async <T>(stmts: Array<{ all: <U>() => Promise<{ meta: { changes: number }, results: U[] }> }>) => await Promise.all(stmts.map(s => s.all<T>())),
      }
      const d1Store = createD1AgentInvocationStore({ database: d1Adapter, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "d1_" })
      d1db.exec(`
        WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM cnt WHERE i < 1000)
        INSERT INTO d1_invocations (id, status, agent_name, search, summary, updated_at, record)
        SELECT 'seed-' || i, 'completed', 'support', '',
          json_object('id', 'seed-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 't-' || i,
            'annotations', json_object('triggeredBy', 'other-' || (i % 100)), 'createdAt', '${ts}', 'updatedAt', '${ts}'),
          '${ts}', '{}'
        FROM cnt
      `)
      await d1Store.create(makeInvocation("a", { annotations: { triggeredBy: "\u00a0Alice\u00a0" } }))
      d1db.exec("ANALYZE")
      expect((await d1Store.list({ triggeredBy: "Alice" })).invocations.map(i => i.id)).toEqual(["a"])
      const d1ListSql = capturedD1!
      expect(await d1Store.listTriggeredBy()).toContain("\u00a0Alice\u00a0")
      const d1Plan = d1db.prepare(`EXPLAIN QUERY PLAN ${d1ListSql.sql}`)
        .all(...(d1ListSql.args as Array<string | number | null>))
        .map(r => String(Reflect.get(r, "detail"))).join("\n")
      expect(d1Plan).toContain("USING INDEX d1_invocations_triggered_by_trimmed")
      expect(d1Plan).not.toContain("TEMP B-TREE")
    }
    finally {
      d1db.close()
    }

    const pglite = await openPglite("vh-trig-pg-")
    try {
      await migratePgInvocations(pglite, "tpg_")
      await pglite.exec(`
        INSERT INTO tpg_invocations (id, status, agent_name, trace_id, search, summary, capability_ids, triggered_by, updated_at, record)
        SELECT 'inv-' || i, 'completed', 'support', 't-' || i, '',
          json_build_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 't-' || i, 'createdAt', '${ts}', 'updatedAt', '${ts}')::text,
          '[]'::jsonb,
          CASE WHEN i % 500 = 0 THEN ' Alice ' ELSE 'user-' || (i % 100) END,
          '${ts}', '{}'
        FROM generate_series(1, 2000) AS i
      `)
      await pglite.exec("ANALYZE tpg_invocations")
      const base = agentInvocationPostgresClient(pglite, "test")
      let capturedPg: { args: unknown[], sql: string } | undefined
      const spiedPg: AgentInvocationPostgresClient = {
        unsafe(query, params) {
          if (query.includes("btrim(triggered_by")) capturedPg = { args: params ?? [], sql: query }
          return base.unsafe(query, params)
        },
        begin: base.begin.bind(base),
      }
      const pgStore = createPostgresAgentInvocationStore({ client: () => spiedPg, maxAge: false, maxRecords: false, tablePrefix: "tpg_" })
      expect((await pgStore.list({ triggeredBy: "Alice" })).invocations.map(i => i.id)).toEqual(["inv-2000", "inv-1500", "inv-1000", "inv-500"])
      const pgListSql = capturedPg!
      expect(await pgStore.listTriggeredBy("support")).toContain(" Alice ")
      const pgPlan = (await pglite.query(`EXPLAIN ${pgListSql.sql}`, pgListSql.args))
        .rows.map(r => String(r["QUERY PLAN"])).join("\n")
      expect(pgPlan).toContain("tpg_invocations_triggered_by_trimmed")
      expect(pgPlan).not.toContain("Seq Scan")
    }
    finally {
      await pglite.close()
    }
  })
})

describe("webhook_queue debounce_key column and partial index (schema v7 -> v8)", () => {
  it("upgrades SQLite from v7 to v8, backfills pre-existing queued rows, and uses idx_*_webhook_queue_debounce on claim, cancel, and insert supersede", async () => {
    const dir = await tempDir("vh-wh-sq-")
    const url = `file:${join(dir, "state.db")}`
    const scope = "webhook:review:github:"
    const inspect = createClient({ url })
    try {
      const now = Date.now()
      await inspect.execute("CREATE TABLE wh_schema_version (version INTEGER PRIMARY KEY)")
      await inspect.execute("INSERT INTO wh_schema_version (version) VALUES (7)")
      await inspect.execute(`CREATE TABLE wh_webhook_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        delivery_id TEXT NOT NULL,
        value TEXT NOT NULL,
        concurrency_group TEXT NOT NULL,
        concurrency_key TEXT,
        concurrency_limit INTEGER NOT NULL,
        lease_ttl_ms INTEGER NOT NULL,
        status TEXT NOT NULL,
        enqueued_at INTEGER NOT NULL,
        available_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        lease_token TEXT,
        lease_expires_at INTEGER,
        UNIQUE (scope, delivery_id)
      )`)
      await inspect.execute("CREATE INDEX idx_wh_webhook_queue_debounce ON wh_webhook_queue(scope, json_extract(value, '$.debounceKey'), id) WHERE status != 'completed' AND json_extract(value, '$.debounceKey') IS NOT NULL")
      await inspect.execute(`
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
        INSERT INTO wh_webhook_queue (scope, delivery_id, value, concurrency_group, concurrency_limit, lease_ttl_ms, status, enqueued_at, available_at)
        SELECT '${scope}', 'act-' || i,
          json_object('scope','${scope}','deliveryId','act-' || i,'webhookId','github','concurrencyGroup','review','concurrencyLimit',2,'leaseTtlMs',1000,'enqueuedAt',${now},'debounceKey','dk-' || i,'request',json_object('method','POST','url','https://example.com','headers',json('{}'),'body','{}')),
          'review', 2, 1000, 'queued', ${now}, ${now} FROM n
      `)
      await inspect.execute({
        args: [scope, "done-1", JSON.stringify(webhookDelivery("done-1", undefined, "dk-done")), now, now],
        sql: "INSERT INTO wh_webhook_queue (scope, delivery_id, value, concurrency_group, concurrency_limit, lease_ttl_ms, status, enqueued_at, available_at) VALUES (?, ?, ?, 'review', 2, 1000, 'completed', ?, ?)",
      })

      const upgraded = createLibsqlAgentState({ tablePrefix: "wh_", url })
      await upgraded.connect()
      expect((await inspect.execute("SELECT MAX(version) AS version FROM wh_schema_version")).rows[0]?.version).toBe(8)
      expect((await inspect.execute("SELECT debounce_key FROM wh_webhook_queue WHERE delivery_id = 'act-50'")).rows[0]?.debounce_key).toBe("dk-50")
      expect((await inspect.execute("SELECT debounce_key FROM wh_webhook_queue WHERE delivery_id = 'done-1'")).rows[0]?.debounce_key).toBeNull()
      await inspect.execute("ANALYZE")

      const calls: Array<{ args: unknown[], sql: string }> = []
      const spy = vi.spyOn(upgraded as unknown as { sql(executor: unknown, statement: string, args?: unknown[]): Promise<unknown> }, "sql")
      await upgraded.claimWebhookDelivery(scope)
      await upgraded.enqueueWebhookDelivery(webhookDelivery("new-1", undefined, "dk-50"))
      expect((await inspect.execute("SELECT status FROM wh_webhook_queue WHERE delivery_id = 'act-50'")).rows[0]?.status).toBe("completed")
      expect(await upgraded.cancelWebhookDeliveries(scope, "dk-60")).toHaveLength(1)
      expect((await inspect.execute("SELECT delivery_id FROM wh_webhook_queue WHERE status = 'completed' AND debounce_key IS NOT NULL")).rows).toHaveLength(0)
      for (const [, sql, args] of spy.mock.calls) calls.push({ args: args ?? [], sql })

      for (const pattern of [/NOT EXISTS/, /status = 'queued' AND status != 'completed'/, /delivery_id != \?/]) {
        const call = calls.find(c => pattern.test(c.sql))
        expect(call, `missing SQL matching ${pattern}`).toBeDefined()
        const plan = (await inspect.execute({ args: call!.args as never, sql: `EXPLAIN QUERY PLAN ${call!.sql}` }))
          .rows.map(r => String(r.detail)).join("\n")
        expect(plan).toContain("idx_wh_webhook_queue_debounce")
      }
      await upgraded.disconnect()
    }
    finally {
      inspect.close()
    }
  })

  it("upgrades Postgres from v7 to v8, backfills pre-existing queued rows, and uses idx_*_webhook_queue_debounce on claim, cancel, and insert supersede", async () => {
    const pglite = await openPglite("vh-wh-pg-")
    try {
      const scope = "webhook:review:github:"
      const now = Date.now()
      await pglite.exec(`
        CREATE TABLE whp_schema_version (version INTEGER PRIMARY KEY);
        INSERT INTO whp_schema_version (version) VALUES (7);
        CREATE TABLE whp_webhook_queue (
          id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          scope TEXT NOT NULL,
          delivery_id TEXT NOT NULL,
          value TEXT NOT NULL,
          concurrency_group TEXT NOT NULL,
          concurrency_key TEXT,
          concurrency_limit BIGINT NOT NULL,
          lease_ttl_ms BIGINT NOT NULL,
          status TEXT NOT NULL,
          enqueued_at BIGINT NOT NULL,
          available_at BIGINT NOT NULL,
          attempts BIGINT NOT NULL DEFAULT 0,
          lease_token TEXT,
          lease_expires_at BIGINT,
          UNIQUE (scope, delivery_id)
        );
        CREATE INDEX idx_whp_webhook_queue_debounce ON whp_webhook_queue(scope, md5((value::jsonb ->> 'debounceKey')), id) WHERE status != 'completed' AND (value::jsonb ->> 'debounceKey') IS NOT NULL;
      `)
      await pglite.query(
        `INSERT INTO whp_webhook_queue (scope, delivery_id, value, concurrency_group, concurrency_limit, lease_ttl_ms, status, enqueued_at, available_at)
          VALUES ('legacy', 'long', $1, 'review', 2, 1000, 'queued', 0, 0)`,
        [JSON.stringify({ debounceKey: JSON.stringify(randomBytes(4000).toString("base64")) })],
      )
      await pglite.exec(`
        INSERT INTO whp_webhook_queue (scope, delivery_id, value, concurrency_group, concurrency_limit, lease_ttl_ms, status, enqueued_at, available_at)
        SELECT '${scope}', 'act-' || i,
          json_build_object(
            'payload', json_build_object('scope','${scope}','deliveryId','act-' || i,'webhookId','github','concurrencyGroup','review','concurrencyLimit',2,'leaseTtlMs',1000,'enqueuedAt',${now},'debounceKey','dk-' || i,'request',json_build_object('method','POST','url','https://example.com','headers','{}'::json,'body','{}'))::text,
            'debounceKey', to_json('dk-' || i)::text
          )::text,
          'review', 2, 1000, 'queued', ${now}, ${now}
        FROM generate_series(1, 300) AS i
      `)
      await pglite.query(
        `INSERT INTO whp_webhook_queue (scope, delivery_id, value, concurrency_group, concurrency_limit, lease_ttl_ms, status, enqueued_at, available_at)
          VALUES ($1, 'done-1', $2, 'review', 2, 1000, 'completed', $3, $3)`,
        [scope, JSON.stringify({ debounceKey: JSON.stringify("dk-done"), payload: "{}" }), now],
      )

      const upgraded = createPostgresAgentState({ client: pglite, durable: false, tablePrefix: "whp_" })
      await upgraded.connect()
      expect((await pglite.query("SELECT MAX(version) AS version FROM whp_schema_version")).rows[0]?.version).toBe(8)
      expect((await pglite.query("SELECT debounce_key FROM whp_webhook_queue WHERE delivery_id = 'act-50'")).rows[0]?.debounce_key).toBe(JSON.stringify("dk-50"))
      expect((await pglite.query("SELECT debounce_key FROM whp_webhook_queue WHERE delivery_id = 'done-1'")).rows[0]?.debounce_key).toBeNull()
      await pglite.exec("ANALYZE whp_webhook_queue")

      const plans = await Promise.all([
        pglite.query(
          `EXPLAIN SELECT candidate.delivery_id FROM whp_webhook_queue AS candidate WHERE candidate.scope = $1 AND candidate.status != 'completed' AND candidate.available_at <= ${now + 10000} AND (candidate.status = 'queued' OR (candidate.status IN ('running','steering','notifying') AND COALESCE(candidate.lease_expires_at,0) <= ${now + 10000})) AND (candidate.debounce_key IS NULL OR NOT EXISTS (SELECT 1 FROM whp_webhook_queue AS newer WHERE newer.scope = candidate.scope AND newer.status != 'completed' AND newer.debounce_key IS NOT NULL AND md5(newer.debounce_key) = md5(candidate.debounce_key) AND newer.debounce_key = candidate.debounce_key AND newer.id > candidate.id)) ORDER BY candidate.id ASC LIMIT 1`,
          [scope],
        ),
        pglite.query(
          `EXPLAIN SELECT value FROM whp_webhook_queue WHERE scope = $1 AND status = 'queued' AND status != 'completed' AND debounce_key IS NOT NULL AND md5(debounce_key) = md5($2) AND debounce_key = $2`,
          [scope, JSON.stringify("dk-60")],
        ),
        pglite.query(
          `EXPLAIN UPDATE whp_webhook_queue SET status = 'completed', value = '{}' WHERE scope = $1 AND delivery_id != $2 AND status != 'completed' AND debounce_key IS NOT NULL AND md5(debounce_key) = md5($3) AND debounce_key = $3 AND (status = 'queued' OR (status IN ('running','steering','notifying') AND lease_expires_at <= ${now + 10000}))`,
          [scope, "new-1", JSON.stringify("dk-50")],
        ),
      ])
      for (const result of plans) {
        expect(result.rows.map(r => String(r["QUERY PLAN"])).join("\n")).toContain("idx_whp_webhook_queue_debounce")
      }
      await upgraded.enqueueWebhookDelivery(webhookDelivery("new-1", undefined, "dk-50"))
      expect((await pglite.query("SELECT status FROM whp_webhook_queue WHERE delivery_id = 'act-50'")).rows[0]?.status).toBe("completed")
      expect(await upgraded.cancelWebhookDeliveries(scope, "dk-60")).toHaveLength(1)
      expect((await pglite.query("SELECT delivery_id FROM whp_webhook_queue WHERE status = 'completed' AND debounce_key IS NOT NULL")).rows).toHaveLength(0)
      await upgraded.disconnect()
    }
    finally {
      await pglite.close()
    }
  })
})
