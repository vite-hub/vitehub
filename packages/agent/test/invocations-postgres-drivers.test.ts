import { EventEmitter } from "node:events"
import { join } from "node:path"

import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import { sql } from "drizzle-orm"
import { drizzle as drizzleProxy } from "drizzle-orm/pg-proxy"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

import { defineDatabase } from "../../database/src/definition.ts"
import { createNodePostgresDatabase } from "../../database/src/runtime/node-postgres.ts"
import { withDevPglite } from "../../database/src/runtime/pglite.ts"
import { createPostgresDatabase } from "../../database/src/runtime/postgres.ts"
import { agentInvocationPostgresClient } from "../src/invocations/postgres-clients.ts"
import { createPostgresAgentInvocationStore } from "../src/invocations/postgres-store.ts"
import { postgresSummaryMatch } from "../src/invocations/postgres-summary.ts"
import { postgresAgentInvocationTables } from "../src/invocations/postgres.ts"

import type { AgentInvocationStoreCreateInput } from "../src/invocations.ts"
import type { AgentInvocationPostgresClient, AgentInvocationPostgresQuery } from "../src/invocations/postgres-store.ts"
import { tempDirSync } from "./support/temp-dir-g.ts"

const createDevPostgresDatabase = withDevPglite(createPostgresDatabase)
const useDatabase = vi.fn()
vi.mock("@vite-hub/database", () => ({ useDatabase }))

const url = process.env.VITEHUB_TEST_POSTGRES_URL

const timestamp = "2026-01-01T00:00:00.000Z"
const invocation = (id: string): AgentInvocationStoreCreateInput => ({
  agentName: "reviewer",
  createdAt: timestamp,
  id,
  observations: [],
  status: "running",
  traceId: `trace:${id}`,
  updatedAt: timestamp,
})
const observation = { attributes: { "vitehub.observation.id": "event:1" }, name: "agent.tool.call", timestamp, type: "run" as const }

async function journalMigration(tablePrefix: string): Promise<string[]> {
  return await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...postgresAgentInvocationTables({ tablePrefix }) }))
}

async function shareInvocationBetweenTwoProcesses(databases: { a: object, b: object }, tablePrefix: string) {
  useDatabase.mockImplementation((name: "a" | "b") => ({ db: databases[name] }))
  const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
  const journal = (database: "a" | "b") => createDatabaseAgentInvocationStore({ database, maxAge: false, maxRecords: false, tablePrefix })
  const [a, b] = [journal("a"), journal("b")]

  const created = await a.create(invocation("shared"))
  expect(created).toMatchObject({ created: true, record: { id: "shared", status: "running" } })
  await expect(a.claim("shared", "owner-a", 30_000)).resolves.toBe(true)
  await expect(b.claim("shared", "owner-b", 30_000)).resolves.toBe(false)
  await expect(b.get("shared")).resolves.toMatchObject({ cursor: created.record.cursor, status: "running" })
  await b.update("shared", { appendObservation: observation, timestamp })
  await expect(b.update("shared", { status: "cancelled", timestamp }, "owner-a")).resolves.toMatchObject({ status: "cancelled" })
  await expect(a.get("shared")).resolves.toMatchObject({ observations: [{ name: "agent.tool.call" }], status: "cancelled" })
  await expect(a.list({ status: "cancelled" })).resolves.toMatchObject({ invocations: [{ id: "shared" }] })
}

describe("Database Agent Invocation store on Postgres drivers", () => {
  const prefix = `drv_${process.pid}_`
  beforeEach(() => {
    vi.resetModules()
    useDatabase.mockReset()
  })

  it("stores Invocations on a PGlite Database", async () => {
    const dataDir = tempDirSync("vitehub-agent-pglite-")
    const definition = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
    const db = createDevPostgresDatabase(definition, { binding: "DB" }, { dataDir, migrationsDir: join(dataDir, "migrations") })
    const client = db.$client as { exec: (sql: string) => Promise<unknown>, close: () => Promise<void> }
    for (const statement of await journalMigration(prefix)) await client.exec(statement)
    try {
      await shareInvocationBetweenTwoProcesses({ a: db, b: db }, prefix)
    }
    finally {
      await client.close()
    }
  })

  it("folds observation stats into FOR UPDATE, skips redundant create reads, and indexes filtered queries on PGlite", async () => {
    const dataDir = tempDirSync("vitehub-agent-pglite-perf-")
    const definition = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
    const db = createDevPostgresDatabase(definition, { binding: "DB" }, { dataDir, migrationsDir: join(dataDir, "migrations") })
    const pglite = db.$client as { exec: (sql: string) => Promise<unknown>, close: () => Promise<void> }
    const perfPrefix = "pg_opt_"
    const ddl = await journalMigration(perfPrefix)
    for (const statement of ddl) await pglite.exec(statement.replaceAll('"public".', ""))
    expect(ddl.some(statement => statement.includes(`${perfPrefix}invocations_capability_ids`) && /USING gin/i.test(statement))).toBe(true)
    expect(ddl.some(statement => statement.includes(`${perfPrefix}invocations_triggered_by`))).toBe(true)
    expect(ddl.some(statement => statement.includes(`${perfPrefix}invocations_agent_name_status_sequence`))).toBe(true)
    expect(ddl.some(statement => statement.includes(`${perfPrefix}invocations_conversation_agent`))).toBe(true)

    const base = agentInvocationPostgresClient(pglite, "DB")
    const recorded: string[] = []
    let begins = 0
    const wrap = (query: AgentInvocationPostgresQuery): AgentInvocationPostgresQuery => ({
      unsafe: (statement, parameters) => {
        recorded.push(statement)
        return query.unsafe(statement, parameters)
      },
    })
    const tracked: AgentInvocationPostgresClient = {
      ...wrap(base),
      begin: <T>(run: (query: AgentInvocationPostgresQuery) => Promise<T>) => {
        begins++
        return base.begin(transaction => run(wrap(transaction)))
      },
    }
    const store = createPostgresAgentInvocationStore({ client: () => tracked, maxAge: 60_000, maxRecords: false, tablePrefix: perfPrefix })
    const peer = createPostgresAgentInvocationStore({ client: () => base, maxAge: false, maxRecords: false, tablePrefix: perfPrefix })
    const now = Date.now()
    const recent = new Date(now).toISOString()
    const expired = new Date(now - 120_000).toISOString()
    const appended = (index: number) => ({
      attributes: { "capability.id": `cap-${index}`, "vitehub.observation.id": `ev-${index}` },
      name: "agent.tool.call",
      timestamp: recent,
      type: "run" as const,
    })

    try {
      await store.create({ ...invocation("warmup"), createdAt: recent, updatedAt: recent })
      recorded.length = 0
      begins = 0
      const created = await store.create({
        ...invocation("fast"),
        annotations: { triggeredBy: "webhook" },
        capabilityIds: ["cap-a"],
        createdAt: recent,
        updatedAt: recent,
      })
      expect(created).toMatchObject({ created: true, record: { id: "fast", status: "running" } })
      expect(begins).toBe(0)
      expect(recorded).toHaveLength(1)
      await expect(store.create({
        ...invocation("invalid"),
        observations: [{ ...observation, sequence: Number.NaN }],
      })).rejects.toMatchObject({ code: "AGENT_INVOCATION_STORED_ROW_INVALID" })
      await expect(store.get("invalid")).resolves.toBeUndefined()

      recorded.length = 0
      for (let index = 1; index <= 4; index++) {
        const updated = await store.update("fast", { appendObservation: appended(index), timestamp: recent })
        if (updated?.observations[0]?.attributes) updated.observations[0].attributes["capability.id"] = "mutated"
      }
      await store.update("fast", { status: "completed", timestamp: recent })
      expect(recorded.filter(sql => /count\(\*\)::text AS observation_count/i.test(sql) && !/FOR UPDATE/i.test(sql))).toEqual([])
      expect(recorded.filter(sql => /o\.position::text AS position/i.test(sql))).toEqual([])
      const completedFast = await store.get("fast")
      expect(completedFast?.observations).toHaveLength(4)
      expect(completedFast?.observations[0]?.attributes?.["capability.id"]).toBe("cap-1")

      await store.create({ ...invocation("stale-cache"), createdAt: recent, updatedAt: recent })
      await store.update("stale-cache", { appendObservation: appended(1), timestamp: recent })
      await peer.update("stale-cache", { appendObservation: appended(2), timestamp: recent })
      await store.update("stale-cache", { status: "completed", timestamp: recent })
      expect((await store.get("stale-cache"))?.observations.map(item => item.attributes?.["vitehub.observation.id"])).toEqual(["ev-1", "ev-2"])

      await store.create({ ...invocation("fenced"), createdAt: recent, updatedAt: recent })
      await expect(store.claim("fenced", "owner-a", 60_000)).resolves.toBe(true)
      await expect(peer.claim("fenced", "owner-b", 60_000, { replaceExisting: true })).resolves.toBe(true)
      await expect(store.update("fenced", { appendObservation: appended(9), timestamp: recent }, "owner-a")).resolves.toBeUndefined()
      await expect(peer.update("fenced", { status: "completed", timestamp: recent }, "owner-b")).resolves.toMatchObject({ status: "completed" })

      await peer.create({ ...invocation("dup-old"), createdAt: expired, status: "completed", traceId: "old", updatedAt: expired })
      const recreated = await store.create({ ...invocation("dup-old"), createdAt: recent, status: "pending", traceId: "new", updatedAt: recent })
      expect(recreated).toMatchObject({ created: true, record: { id: "dup-old", status: "pending", traceId: "new" } })
      const capped = createPostgresAgentInvocationStore({ client: () => base, maxAge: 60_000, maxRecords: 100, tablePrefix: perfPrefix })
      await capped.create({ ...invocation("warm"), updatedAt: recent })
      await peer.create({ ...invocation("dup-capped"), status: "completed", updatedAt: expired })
      await expect(capped.create({ ...invocation("dup-capped"), status: "pending", updatedAt: recent })).resolves.toMatchObject({
        created: true, record: { id: "dup-capped", status: "pending" },
      })
      await expect(store.create({ ...invocation("expired-terminal"), createdAt: expired, status: "completed", updatedAt: expired })).rejects.toMatchObject({ code: "AGENT_R0915" })

      await expect(store.list({ capabilityId: "cap-a" })).resolves.toMatchObject({ invocations: [{ id: "fast" }] })
      await expect(store.list({ agentName: "reviewer", status: "completed" })).resolves.toMatchObject({
        invocations: expect.arrayContaining([expect.objectContaining({ id: "fast" })]),
      })
      await expect(store.list({ triggeredBy: "webhook" })).resolves.toMatchObject({ invocations: [{ id: "fast" }] })
      await expect(store.listTriggeredBy()).resolves.toEqual(["webhook"])
      await expect(store.listTriggeredBy("reviewer")).resolves.toEqual(["webhook"])

      await store.create({ ...invocation("conv-tg"), agentName: "reviewer", createdAt: recent, origin: "telegram", status: "completed", threadId: "thread-1", updatedAt: recent })
      await store.create({ ...invocation("conv-slack"), agentName: "reviewer", createdAt: recent, origin: "slack", status: "completed", threadId: "thread-1", updatedAt: recent })
      await store.create({ ...invocation("conv-other-agent"), agentName: "triage", createdAt: recent, origin: "telegram", status: "completed", threadId: "thread-1", updatedAt: recent })
      await expect(store.list({ agentName: "reviewer", conversation: { origin: "telegram", threadId: "thread-1" } })).resolves.toMatchObject({ invocations: [{ id: "conv-tg" }] })
      await expect(store.list({ conversation: { origin: "telegram", threadId: "thread-1" } })).resolves.toMatchObject({ invocations: [{ id: "conv-other-agent" }, { id: "conv-tg" }] })
    }
    finally {
      await pglite.close()
    }
  }, 30_000)

  it("uses expression indexes for conversation list and deleteUser on PGlite and supports unmigrated DML-only journals", async () => {
    const dataDir = tempDirSync("vitehub-agent-pglite-idx-")
    const definition = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
    const db = createDevPostgresDatabase(definition, { binding: "DB" }, { dataDir, migrationsDir: join(dataDir, "migrations") })
    const pglite = db.$client as { exec: (sql: string) => Promise<unknown>, close: () => Promise<void> }
    const idxPrefix = "pg_idx_"
    const ddl = await journalMigration(idxPrefix)
    for (const statement of ddl) await pglite.exec(statement.replaceAll('"public".', ""))
    expect(ddl.some(statement => statement.includes(`${idxPrefix}invocations_conversation_sequence`))).toBe(true)
    expect(ddl.some(statement => statement.includes(`${idxPrefix}invocations_auth_user_id`))).toBe(true)

    const base = agentInvocationPostgresClient(pglite, "DB")
    const recorded: Array<{ params?: unknown[], sql: string }> = []
    const wrap = (query: AgentInvocationPostgresQuery): AgentInvocationPostgresQuery => ({
      unsafe: (statement, parameters) => {
        recorded.push({ params: parameters, sql: statement })
        return query.unsafe(statement, parameters)
      },
    })
    const tracked: AgentInvocationPostgresClient = {
      ...wrap(base),
      begin: run => base.begin(tx => run(wrap(tx))),
    }
    try {
      await pglite.exec(`
        INSERT INTO ${idxPrefix}invocations (id, status, agent_name, trace_id, search, summary, capability_ids, triggered_by, updated_at, record)
        SELECT
          'inv-' || i, 'completed', 'support', 'trace-' || i, 'msg ' || i,
          json_build_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 'trace-' || i,
            'origin', 'web', 'threadId', 'thread-' || (i % 500), 'authUserId', 'user-' || (i % 500),
            'createdAt', '${timestamp}', 'updatedAt', '${timestamp}')::text,
          '[]'::jsonb, NULL, '${timestamp}',
          json_build_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 'trace-' || i,
            'origin', 'web', 'threadId', 'thread-' || (i % 500), 'authUserId', 'user-' || (i % 500),
            'createdAt', '${timestamp}', 'updatedAt', '${timestamp}', 'observations', '[]'::json)::text
        FROM generate_series(1, 2000) AS i;
        ANALYZE ${idxPrefix}invocations;
      `)

      const store = createPostgresAgentInvocationStore({ client: () => tracked, maxAge: false, maxRecords: false, tablePrefix: idxPrefix })
      recorded.length = 0
      const page = await store.list({ conversation: { origin: "web", threadId: "thread-7" }, limit: 10 })
      expect(page.invocations).toHaveLength(4)
      const listQuery = recorded.find(entry => entry.sql.includes("SELECT sequence::text AS sequence, summary"))!
      const listPlan = (await base.unsafe(`EXPLAIN (ANALYZE, BUFFERS) ${listQuery.sql}`, listQuery.params as never))
        .map(row => String(row["QUERY PLAN"])).join("\n")
      expect(listPlan).toContain(`${idxPrefix}invocations_conversation_sequence`)
      expect(listPlan).not.toContain("Seq Scan")
      expect(listPlan).not.toContain("Sort Key:")

      let deletePlan = ""
      await base.begin(async (tx) => {
        await tx.unsafe("SAVEPOINT plan_check")
        deletePlan = (await tx.unsafe(`EXPLAIN (ANALYZE, BUFFERS) DELETE FROM ${idxPrefix}invocations WHERE ${postgresSummaryMatch("authUserId", "$1::text")} RETURNING id`, [JSON.stringify("user-7")]))
          .map(row => String(row["QUERY PLAN"])).join("\n")
        await tx.unsafe("ROLLBACK TO SAVEPOINT plan_check")
      })
      expect(deletePlan).toContain(`${idxPrefix}invocations_auth_user_id`)
      expect(deletePlan).not.toContain("Seq Scan")
      expect(await store.deleteUser("user-7")).toHaveLength(4)

      await pglite.exec(`DROP INDEX ${idxPrefix}invocations_conversation_agent, ${idxPrefix}invocations_conversation_sequence, ${idxPrefix}invocations_auth_user_id`)
      await pglite.exec(`CREATE INDEX ${idxPrefix}invocations_conversation ON ${idxPrefix}invocations
        (((summary::json -> 'origin')::text), ((summary::json -> 'threadId')::text), agent_name, sequence DESC)
        WHERE ((summary::json -> 'threadId')::text) IS NOT NULL`)
      expect((await store.list({ conversation: { origin: "web", threadId: "thread-8" } })).invocations).toHaveLength(4)
      expect(await store.deleteUser("user-9")).toHaveLength(4)
      await pglite.exec(`DROP INDEX ${idxPrefix}invocations_conversation`)
      const annotations = { note: "before\u0000after\ud800" }
      await store.create({ ...invocation("legacy"), annotations })
      const upgraded = createPostgresAgentInvocationStore({ client: () => ({ ...base }), maxAge: false, maxRecords: false, tablePrefix: idxPrefix })
      await expect(upgraded.list({ conversation: { origin: "web", threadId: "thread-8" } })).resolves.toMatchObject({ invocations: expect.any(Array) })
      for (const statement of ddl.filter(sql => sql.includes("_conversation_agent") || sql.includes("_conversation_sequence") || sql.includes("_auth_user_id"))) {
        await pglite.exec(statement.replaceAll('"public".', ""))
      }
      const [restored] = await base.unsafe(`SELECT to_regclass($1) IS NOT NULL AS conv, to_regclass($2) IS NOT NULL AS auth`, [`${idxPrefix}invocations_conversation_sequence`, `${idxPrefix}invocations_auth_user_id`])
      expect(restored).toEqual({ auth: true, conv: true })
      const longId = Array.from({ length: 120 }, () => crypto.randomUUID()).join("")
      await upgraded.create({ ...invocation("indexed"), annotations, authUserId: longId, threadId: longId })
      expect(await upgraded.deleteUser(`${longId}-other`)).toEqual([])
      for (const id of ["legacy", "indexed"]) {
        expect((await upgraded.getSummary(id))?.annotations).toEqual(annotations)
      }

      await pglite.exec(`DROP INDEX ${idxPrefix}invocations_conversation_agent, ${idxPrefix}invocations_conversation_sequence, ${idxPrefix}invocations_auth_user_id`)
      await pglite.exec("CREATE ROLE inv_dml_only; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO inv_dml_only; SET ROLE inv_dml_only")
      try {
        const dmlStore = createPostgresAgentInvocationStore({ client: () => ({ ...base }), maxAge: false, maxRecords: false, tablePrefix: idxPrefix })
        const res = await dmlStore.list({ conversation: { origin: "web", threadId: "thread-8" } })
        expect(res.invocations).toHaveLength(4)
        expect(await dmlStore.deleteUser("user-8")).toHaveLength(4)
      }
      finally {
        await pglite.exec("RESET ROLE; REVOKE ALL ON ALL TABLES IN SCHEMA public FROM inv_dml_only; DROP ROLE inv_dml_only")
      }
    }
    finally {
      await pglite.close()
    }
  }, 30_000)

  it("fails with a code on a Postgres Database whose driver the journal cannot use", async () => {
    useDatabase.mockReturnValue({ db: drizzleProxy(async () => ({ rows: [] })) })
    const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
    const journal = createDatabaseAgentInvocationStore({ database: "proxy", maxAge: false, maxRecords: false })

    await expect(journal.create(invocation("proxy"))).rejects.toMatchObject({
      code: "AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED",
      why: expect.stringContaining("\"proxy\""),
    })
  })

  it.each([false, true])("rolls back a timed-out BEGIN (rollback fails: %s)", async (rollbackFails) => {
    const failure = new Error("Query read timeout")
    const connection = Object.assign(new EventEmitter(), {
      query: vi.fn().mockRejectedValueOnce(failure).mockImplementationOnce(async () => {
        if (rollbackFails) throw new Error("Rollback timed out")
        return { rows: [] }
      }),
      release: vi.fn(),
    })
    const { agentInvocationPostgresClient } = await import("../src/invocations/postgres-clients.ts")
    const client = agentInvocationPostgresClient({ connect: async () => connection, query: vi.fn(), totalCount: 1 }, "DB")
    const run = vi.fn()

    await expect(client.begin(run)).rejects.toBe(failure)
    expect(run).not.toHaveBeenCalled()
    expect(connection.query.mock.calls).toEqual([["BEGIN"], ["ROLLBACK"]])
    expect(connection.release).toHaveBeenCalledExactlyOnceWith(rollbackFails)
    expect(connection.listenerCount("error")).toBe(0)
  })

  it("does not commit when a checked-out connection emits an error between queries", async () => {
    const failure = new Error("Connection lost")
    const connection = Object.assign(new EventEmitter(), {
      query: vi.fn().mockResolvedValue({ rows: [] }),
      release: vi.fn(),
    })
    const { agentInvocationPostgresClient } = await import("../src/invocations/postgres-clients.ts")
    const client = agentInvocationPostgresClient({ connect: async () => connection, query: vi.fn(), totalCount: 1 }, "DB")

    await expect(client.begin(async () => { connection.emit("error", failure) })).rejects.toBe(failure)
    expect(connection.query.mock.calls).toEqual([["BEGIN"]])
    expect(connection.release).toHaveBeenCalledExactlyOnceWith(true)
    expect(connection.listenerCount("error")).toBe(0)
  })

  describe.skipIf(!url)("on a Postgres server", () => {
    const pools: Array<{ end: () => Promise<void> }> = []
    const serverPrefix = `${prefix}drop_`
    const nodePostgres = () => {
      vi.stubEnv("VITEHUB_TEST_AGENT_DATABASE_URL", url!)
      const definition = defineDatabase({ connection: { url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_AGENT_DATABASE_URL" } } }, dialect: "postgresql", driver: "node-postgres", schema: {} })
      const db = createNodePostgresDatabase(definition, { binding: "DB" })
      pools.push(db.$client as { end: () => Promise<void> })
      return db
    }
    afterAll(async () => {
      await nodePostgres().execute(`DROP TABLE IF EXISTS ${prefix}invocations_steps, ${prefix}invocations_observations, ${prefix}invocations, ${serverPrefix}invocations_steps, ${serverPrefix}invocations_observations, ${serverPrefix}invocations`)
      await Promise.all(pools.map(pool => pool.end()))
    })

    it("stores Invocations on a node-postgres Database that two processes share", async () => {
      const [a, b] = [nodePostgres(), nodePostgres()]
      for (const statement of await journalMigration(prefix)) await a.execute(statement)
      await shareInvocationBetweenTwoProcesses({ a, b }, prefix)
    })

    it("rejects a journal update when its backend is terminated and reconnects", async () => {
      const [db, control] = [nodePostgres(), nodePostgres()]
      for (const statement of await journalMigration(serverPrefix)) await db.execute(statement)
      useDatabase.mockReturnValue({ db })
      const { createDatabaseAgentInvocationStore } = await import("../src/invocations/database.ts")
      const journal = createDatabaseAgentInvocationStore({ maxAge: false, maxRecords: false, tablePrefix: serverPrefix })
      await journal.create(invocation("interrupted"))
      const { rows: [backend] } = await db.execute("SELECT pg_backend_pid() AS pid") as { rows: [{ pid: number }] }

      await control.transaction(async (transaction) => {
        await transaction.execute(`LOCK TABLE ${serverPrefix}invocations IN ACCESS EXCLUSIVE MODE`)
        const update = Promise.resolve()
          .then(() => journal.update("interrupted", { status: "cancelled", timestamp }))
          .catch((error: unknown) => error)
        await vi.waitFor(async () => {
          const { rows: [activity] } = await transaction.execute(sql`SELECT cardinality(pg_blocking_pids(${backend.pid}::integer)) AS blockers`) as { rows: Array<{ blockers: number }> }
          expect(activity?.blockers).toBeGreaterThan(0)
        }, { timeout: 3_000 })
        const { rows: [termination] } = await transaction.execute(sql`SELECT pg_terminate_backend(${backend.pid}::integer) AS terminated`) as { rows: Array<{ terminated: boolean }> }
        expect(termination?.terminated).toBe(true)
        expect(await update).toBeInstanceOf(Error)
      })

      await expect(journal.get("interrupted")).resolves.toMatchObject({ status: "running" })
      await expect(journal.update("interrupted", { status: "cancelled", timestamp })).resolves.toMatchObject({ status: "cancelled" })
    })
  })
})
