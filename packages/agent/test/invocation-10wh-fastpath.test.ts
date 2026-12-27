import { DatabaseSync } from "node:sqlite"
import { createClient, type Client, type InStatement, type TransactionMode } from "@libsql/client"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import { describe, expect, it, vi } from "vitest"

import {
  bindAgentInvocations,
  createMemoryAgentInvocationStore,
  defineAgentInvocations,
  storeSupportsAtomicTerminalRelease,
  storeSupportsBatchObservationUpdates,
} from "../src/invocations.ts"
import { createD1AgentInvocationStore, d1AgentInvocationSchema } from "../src/invocations/d1.ts"
import { lazyAgentInvocationStore } from "../src/invocations/lazy-store.ts"
import { postgresAgentInvocationTables } from "../src/invocations/postgres.ts"
import { createPostgresAgentInvocationStore } from "../src/invocations/postgres-store.ts"
import { commitIncrementalSearchState, incrementalSearchableAgentInvocationText, searchableAgentInvocationText } from "../src/invocations/search.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { parseStoredAgentInvocationRecord, parseStoredAgentInvocationSummary } from "../src/invocations/stored-record.ts"

import type { AgentInvocationStoreCreateInput } from "../src/invocations.ts"
import type { AgentInvocationD1Database, AgentInvocationD1Result, AgentInvocationD1Statement } from "../src/invocations/d1.ts"
import type { AgentInvocationPostgresClient } from "../src/invocations/postgres-store.ts"

const timestamp = "2026-06-01T12:00:00.000Z"

function makeInput(id: string, overrides: Partial<AgentInvocationStoreCreateInput> = {}): AgentInvocationStoreCreateInput {
  return {
    agentName: "worker",
    createdAt: timestamp,
    id,
    observations: [],
    status: "pending",
    traceId: `trace:${id}`,
    updatedAt: timestamp,
    ...overrides,
  }
}

function createSqliteD1(tablePrefix = "t10wh_") {
  const sqlite = new DatabaseSync(":memory:")
  const specs = new WeakMap<AgentInvocationD1Statement, { sql: string, values: unknown[] }>()
  const execSpec = <T>(spec: { sql: string, values: unknown[] }): AgentInvocationD1Result<T> => {
    const stmt = sqlite.prepare(spec.sql)
    const params = spec.values.map(val => (val === undefined || val === null ? null : typeof val === "string" || typeof val === "number" || val instanceof Uint8Array ? val : String(val)))
    const returnsRows = /^\s*SELECT\b/i.test(spec.sql) || /\bRETURNING\b/i.test(spec.sql)
    if (returnsRows) {
      const results = stmt.all(...params) as T[]
      return { results, meta: { changes: /^\s*SELECT\b/i.test(spec.sql) ? 0 : results.length } }
    }
    const info = stmt.run(...params)
    return { results: [], meta: { changes: Number(info.changes) } }
  }
  const makeStatement = (sql: string, values: unknown[] = []): AgentInvocationD1Statement => {
    const stmt: AgentInvocationD1Statement = {
      bind: (...next) => makeStatement(sql, next),
      all: async <T>() => execSpec<T>({ sql, values }),
    }
    specs.set(stmt, { sql, values })
    return stmt
  }
  const db: AgentInvocationD1Database = {
    prepare: sql => makeStatement(sql),
    async batch<T>(statements: AgentInvocationD1Statement[]) {
      const resolved = statements.map(statement => specs.get(statement)!)
      sqlite.exec("BEGIN")
      try {
        const results = resolved.map(spec => execSpec<T>(spec))
        sqlite.exec("COMMIT")
        return results
      }
      catch (error) {
        sqlite.exec("ROLLBACK")
        throw error
      }
    },
  }
  for (const ddl of d1AgentInvocationSchema({ tablePrefix })) sqlite.exec(ddl)
  return { close: () => sqlite.close(), db, sqlite }
}

async function createPgliteHarness(tablePrefix = "pg10wh_") {
  const { PGlite } = await import("../../database/node_modules/@electric-sql/pglite/dist/index.js")
  const pg = new PGlite()
  const tables = postgresAgentInvocationTables({ tablePrefix })
  const ddl = await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...tables }))
  for (const stmt of ddl) await pg.exec(stmt.replaceAll('"public".', ""))
  let failNextUpdate = false
  const pgClient: AgentInvocationPostgresClient = {
    async unsafe(query, params = []) {
      return (await pg.query(query, params)).rows as Record<string, unknown>[]
    },
    async begin(run) {
      return await pg.transaction(async (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }) => {
        return await run({
          async unsafe(query, params = []) {
            if (failNextUpdate && /^\s*UPDATE\b/i.test(query)) {
              failNextUpdate = false
              throw new Error("simulated postgres update rollback")
            }
            return (await tx.query(query, params)).rows
          },
        })
      })
    },
  }
  return {
    close: () => pg.close(),
    pg,
    pgClient,
    setFailNextUpdate: (value: boolean) => { failNextUpdate = value },
    store: createPostgresAgentInvocationStore({ client: () => pgClient, maxAge: false, maxRecords: false, tablePrefix }),
  }
}

const runtime = () => ({ memo: <T>(_key: string, create: () => T) => create(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: () => {} })

describe("stored-record structural validator bad conditions", () => {
  it("rejects prototype-polluting annotations and corrupt nested fields without mutating Object.prototype", () => {
    const pollutedAnnotations = `{"createdAt":"${timestamp}","id":"bad-1","observations":[],"status":"running","traceId":"t1","updatedAt":"${timestamp}","annotations":{"__proto__":{"polluted":true}}}`
    expect(() => parseStoredAgentInvocationRecord(pollutedAnnotations, 1, "D1")).toThrow(/invalid shape/)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    const pollutedRoot = `{"__proto__":{"polluted":true},"createdAt":"${timestamp}","id":"safe-1","observations":[],"status":"running","traceId":"t1","updatedAt":"${timestamp}"}`
    const parsed = parseStoredAgentInvocationRecord(pollutedRoot, 1, "D1")
    expect(Object.hasOwn(parsed, "__proto__")).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    expect(() => parseStoredAgentInvocationSummary(JSON.stringify({ ...makeInput("e1"), error: { message: 123 } }), 1, "D1")).toThrow(/invalid shape/)
    expect(() => parseStoredAgentInvocationRecord(JSON.stringify({ ...makeInput("e2"), observations: [{ name: "x", payload: { visibility: "summary" }, sequence: 1, timestamp, type: "run" }] }), 1, "D1")).toThrow(/invalid shape/)
    expect(() => parseStoredAgentInvocationRecord(JSON.stringify({ ...makeInput("e3"), observations: [{ name: "x", payload: { visibility: "unknown" }, sequence: 1, timestamp, type: "run" }] }), 1, "D1")).toThrow(/invalid shape/)
    expect(() => parseStoredAgentInvocationSummary(JSON.stringify({ ...makeInput("e4"), usage: { totalTokens: "bad" } }), 1, "D1")).toThrow(/invalid shape/)
    expect(() => parseStoredAgentInvocationSummary(JSON.stringify({ ...makeInput("e5"), usage: { cost: { display: "$1", estimated: "no", source: "p", usd: "1" } } }), 1, "D1")).toThrow(/invalid shape/)
    expect(() => parseStoredAgentInvocationSummary(JSON.stringify({ ...makeInput("e6"), workflow: { name: "wf", provider: 42 } }), 1, "D1")).toThrow(/invalid shape/)
    expect(() => parseStoredAgentInvocationSummary(JSON.stringify({ ...makeInput("e7"), capabilityIds: ["ok", 42] }), 1, "D1")).toThrow(/invalid shape/)
    expect(() => parseStoredAgentInvocationSummary(JSON.stringify({ ...makeInput("e8"), executionMode: "background" }), 1, "D1")).toThrow(/invalid shape/)
  })
})

describe("createAndClaim() conflicts and store capabilities", () => {
  it("handles claim conflicts, expiry takeover, and races across memory, D1, SQLite, and Postgres", async () => {
    const d1 = createSqliteD1("cac_")
    const libsqlClient = createClient({ url: ":memory:" })
    const pg = await createPgliteHarness("cac_")
    try {
      const memoryStore = createMemoryAgentInvocationStore()
      const d1Store = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "cac_" })
      const sqliteStore = createLibsqlAgentInvocationStore({ client: libsqlClient, maxAge: false, maxRecords: false })
      const pgStore = pg.store

      expect(storeSupportsBatchObservationUpdates(sqliteStore)).toBe(true)
      expect(storeSupportsAtomicTerminalRelease(sqliteStore)).toBe(true)
      expect(storeSupportsBatchObservationUpdates(pgStore)).toBe(true)
      expect(storeSupportsAtomicTerminalRelease(pgStore)).toBe(true)

      for (const [label, store] of [
        ["memory", memoryStore],
        ["d1", d1Store],
        ["sqlite", sqliteStore],
        ["postgres", pgStore],
      ] as const) {
        const first = await store.createAndClaim!(makeInput(`${label}-conflict`), "owner-1", 60_000)
        expect(first.created).toBe(true)
        expect(first.claimed).toBe(true)
        const token1 = await store.getClaimToken(`${label}-conflict`)
        expect(token1).toEqual(expect.any(String))

        const conflict = await store.createAndClaim!(makeInput(`${label}-conflict`), "owner-2", 60_000)
        expect(conflict.created).toBe(false)
        expect(conflict.claimed).toBe(false)
        expect(conflict.record.id).toBe(`${label}-conflict`)
        expect(await store.getClaimToken(`${label}-conflict`)).toBe(token1)

        const takeover = await store.createAndClaim!(makeInput(`${label}-conflict`), "owner-2", 60_000, { replaceClaimToken: token1 })
        expect(takeover.created).toBe(false)
        expect(takeover.claimed).toBe(true)
        expect(await store.getClaimToken(`${label}-conflict`)).not.toBe(token1)

        const [raceA, raceB] = await Promise.all([
          store.createAndClaim!(makeInput(`${label}-race`), "racer-a", 60_000),
          store.createAndClaim!(makeInput(`${label}-race`), "racer-b", 60_000),
        ])
        expect(Number(raceA.created) + Number(raceB.created)).toBe(1)
        expect(Number(raceA.claimed) + Number(raceB.claimed)).toBe(1)
      }

      const wrappedClaim = vi.fn(memoryStore.claim)
      const wrappedInvocations = defineAgentInvocations({ store: { ...memoryStore, claim: wrappedClaim } })
      const bound = await bindAgentInvocations(wrappedInvocations, { ...runtime(), run: { runId: "wrapped-claim-run" } })
      expect(bound?.claimStatus).toBe("owned")
      expect(wrappedClaim).toHaveBeenCalledTimes(1)
      await bound?.releaseClaim()

      const proxiedClaim = vi.fn(memoryStore.claim)
      const proxiedStore = {
        ...Object.fromEntries(Object.entries(memoryStore).map(([key, value]) => [key, typeof value === "function" ? (...args: unknown[]) => Reflect.apply(value, memoryStore, args) : value])) as typeof memoryStore,
        claim: proxiedClaim,
      }
      const proxiedInvocations = defineAgentInvocations({ store: proxiedStore })
      const proxiedBound = await bindAgentInvocations(proxiedInvocations, { ...runtime(), run: { runId: "proxied-claim-run" } })
      expect(proxiedBound?.claimStatus).toBe("owned")
      expect(proxiedClaim).toHaveBeenCalledTimes(1)
      await proxiedBound?.releaseClaim()

      const lazyFallback = lazyAgentInvocationStore(async () => {
        const { createAndClaim: _omitted, ...withoutCac } = d1Store
        return withoutCac
      })
      const lazyResult = await lazyFallback.createAndClaim(makeInput("lazy-fallback"), "lazy-owner", 30_000)
      expect(lazyResult).toMatchObject({ claimed: true, created: true, record: { id: "lazy-fallback" } })
    }
    finally {
      d1.close()
      libsqlClient.close()
      await pg.close()
    }
  })
})

describe("incremental search reset on truncated observations", () => {
  it("matches full searchableAgentInvocationText after append and resets cleanly when observations are truncated", async () => {
    const obs = Array.from({ length: 6 }, (_, index) => ({
      attributes: { "capability.id": `cap-${index}`, "message.content": `token-alpha-${index}` },
      name: "agent.tool.call",
      sequence: index + 1,
      timestamp,
      type: "run" as const,
    }))
    let state
    for (let count = 1; count <= 6; count++) {
      const record = { ...makeInput("inc-unit"), observations: obs.slice(0, count) }
      const incremental = incrementalSearchableAgentInvocationText(record, state)
      expect(incremental.text).toBe(searchableAgentInvocationText(record))
      state = commitIncrementalSearchState(incremental.delta)
    }
    const truncatedRecord = { ...makeInput("inc-unit"), observations: [obs[0]!, obs[4]!, obs[5]!] }
    const afterTruncate = incrementalSearchableAgentInvocationText(truncatedRecord, state)
    expect(afterTruncate.text).toBe(searchableAgentInvocationText(truncatedRecord))
    expect(afterTruncate.text).not.toContain("token-alpha-2")
    expect(afterTruncate.text).toContain("token-alpha-5")

    const d1 = createSqliteD1("trunc_")
    try {
      const store = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "trunc_" })
      await store.createAndClaim(makeInput("trunc-d1", {
        observationLimits: { flushTimeoutMs: 1000, maxBytes: 1_000_000, maxCount: 3, maxStringLength: 1024 },
      }), "owner", 60_000)
      await store.update("trunc-d1", { observation: { attributes: { "capability.id": "cap-a", "message.content": "first-unique-word" }, name: "agent.tool.call", sequence: 1, timestamp, type: "run" }, timestamp }, "owner")
      await store.update("trunc-d1", { observation: { attributes: { "capability.id": "cap-b", "message.content": "second-unique-word" }, name: "agent.tool.call", sequence: 2, timestamp, type: "run" }, timestamp }, "owner")
      await store.update("trunc-d1", { observation: { attributes: { "capability.id": "cap-c", "message.content": "third-unique-word" }, name: "agent.tool.call", sequence: 3, timestamp, type: "run" }, timestamp }, "owner")
      await store.update("trunc-d1", { observation: { attributes: { "capability.id": "cap-d", "message.content": "fourth-outcome-word", "result.text": "final-result" }, name: "agent.invocation.finish", sequence: 4, timestamp, type: "run" }, timestamp }, "owner")

      const stored = (await store.get("trunc-d1"))!
      expect(stored.observationsTruncated).toBe(true)
      expect(stored.observations).toHaveLength(3)
      expect((await store.list({ search: "fourth-outcome-word" })).invocations.map(i => i.id)).toEqual(["trunc-d1"])
      expect((await store.list({ search: "third-unique-word" })).invocations).toEqual([])
    }
    finally {
      d1.close()
    }
  })
})

describe("SQLite and Postgres mid-run batching failures and atomic terminal release", () => {
  it("recovers from mid-run SQLite update failure and releases claim atomically on finish", async () => {
    const raw = createClient({ url: ":memory:" })
    let failNextUpdate = false
    const wrapped: Client = {
      protocol: raw.protocol,
      get closed() { return raw.closed },
      execute: raw.execute.bind(raw),
      batch: raw.batch.bind(raw),
      migrate: raw.migrate.bind(raw),
      executeMultiple: raw.executeMultiple.bind(raw),
      sync: raw.sync.bind(raw),
      reconnect: raw.reconnect.bind(raw),
      close: raw.close.bind(raw),
      transaction: (async (mode?: TransactionMode) => {
        const tx = await raw.transaction(mode)
        return {
          get closed() { return tx.closed },
          execute: (async (stmt: InStatement) => {
            const sqlText = typeof stmt === "string" ? stmt : stmt.sql
            if (failNextUpdate && /^\s*UPDATE\b/i.test(sqlText)) {
              failNextUpdate = false
              throw new Error("simulated sqlite write failure")
            }
            return await tx.execute(stmt)
          }) as typeof tx.execute,
          batch: tx.batch.bind(tx),
          executeMultiple: tx.executeMultiple.bind(tx),
          commit: tx.commit.bind(tx),
          rollback: tx.rollback.bind(tx),
          close: tx.close.bind(tx),
        }
      }) as Client["transaction"],
    }
    const store = createLibsqlAgentInvocationStore({ client: wrapped, maxAge: false, maxRecords: false })
    try {
      const invocations = defineAgentInvocations({ store })
      const journal = await bindAgentInvocations(invocations, { ...runtime(), run: { runId: "sqlite-mid-fail" } }, { agentName: "worker" })
      expect(await journal?.running()).toBe(true)

      failNextUpdate = true
      await journal?.context.traceLog?.append({ attributes: { "message.content": "first-step" }, name: "agent.tool.call", type: "run" })
      await new Promise(resolve => setTimeout(resolve, 25))
      await journal?.context.traceLog?.append({ attributes: { "result.text": "recovered-sqlite" }, name: "agent.invocation.finish", type: "run" })
      await journal?.finish("completed")

      const saved = await invocations.getByRunId("sqlite-mid-fail", "worker")
      expect(saved).toMatchObject({ status: "completed" })
      expect(saved?.observations.some(item => item.name === "agent.invocation.finish")).toBe(true)
      expect(await store.getClaimToken(saved!.id)).toBeUndefined()
    }
    finally {
      raw.close()
    }
  })

  it("recovers from mid-run Postgres transaction rollback without corrupting cache and releases claim atomically", async () => {
    const pg = await createPgliteHarness("midfail_")
    try {
      const invocations = defineAgentInvocations({ content: "content", store: pg.store })
      const journal = await bindAgentInvocations(invocations, { ...runtime(), run: { runId: "pg-mid-fail" } }, { agentName: "worker" })
      expect(await journal?.running()).toBe(true)

      await journal?.context.traceLog?.append({ attributes: { "capability.id": "cap-before", "message.content": "before-fail" }, name: "agent.tool.call", type: "run" })
      await new Promise(resolve => setTimeout(resolve, 25))

      pg.setFailNextUpdate(true)
      await journal?.context.traceLog?.append({ attributes: { "capability.id": "cap-failed", "message.content": "failed-step" }, name: "agent.tool.call", type: "run" })
      await new Promise(resolve => setTimeout(resolve, 25))

      await journal?.context.traceLog?.append({ attributes: { "capability.id": "cap-after", "result.text": "recovered-pg" }, name: "agent.invocation.finish", type: "run" })
      await journal?.finish("completed")

      const saved = await invocations.getByRunId("pg-mid-fail", "worker")
      expect(saved).toMatchObject({ status: "completed" })
      expect(saved?.observations.some(item => item.name === "agent.invocation.finish")).toBe(true)
      expect((await pg.store.list({ search: "recovered-pg" })).invocations.map(i => i.id)).toEqual([saved!.id])
      expect((await pg.store.list({ search: "failed-step" })).invocations).toEqual([])
      expect(await pg.store.getClaimToken(saved!.id)).toBeUndefined()
    }
    finally {
      await pg.close()
    }
  })
})
