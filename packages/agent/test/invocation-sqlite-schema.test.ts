import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createClient } from "@libsql/client"
import type { Client, InStatement, Transaction, TransactionMode } from "@libsql/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { d1AgentInvocationSchema } from "../src/invocations/d1.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { tempDir } from "./support/temp-dir-g.ts"

const latencyMs = 50
const sqldUrl = process.env.VITEHUB_SQLD_URL

const delay = () => new Promise(resolve => setTimeout(resolve, latencyMs))

function remoteClient(client: Client) {
  const counter = { requests: 0 }
  const request = async <T>(operation: () => Promise<T>) => {
    counter.requests++
    await delay()
    return await operation()
  }
  const wrapTransaction = (transaction: Transaction) => new Proxy(transaction, {
    get(target, property) {
      const value = Reflect.get(target, property)
      if (typeof value !== "function") return value
      if (property === "close") return value.bind(target)
      return async (...args: unknown[]) => await request(async () => await Reflect.apply(value, target, args))
    },
  })
  const proxy = new Proxy(client, {
    get(target, property) {
      if (property === "protocol") return "http"
      const value = Reflect.get(target, property)
      if (property === "execute") return async (statement: InStatement) => await request(async () => await target.execute(statement))
      if (property === "batch") return async (statements: InStatement[], mode?: TransactionMode) => await request(async () => await target.batch(statements, mode))
      if (property === "executeMultiple") return async (sql: string) => await request(async () => await target.executeMultiple(sql))
      if (property === "transaction") return async (mode?: TransactionMode) => wrapTransaction(await request(async () => await target.transaction(mode)))
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  return { client: proxy, counter }
}

const freshRequests = 2

async function measureOpen(client: Client, counter: { requests: number }, tablePrefix?: string) {
  counter.requests = 0
  const started = performance.now()
  await createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false, tablePrefix }).open()
  return { ms: Math.round(performance.now() - started), requests: counter.requests }
}

describe("SQLite Agent Invocation schema setup on a remote database", () => {
  const clients: Client[] = []
  afterEach(() => {
    for (const client of clients.splice(0)) client.close()
  })

  it(`sends few requests at ${latencyMs} ms latency per request`, async () => {
    const memory = createClient({ url: ":memory:" })
    clients.push(memory)
    const remote = remoteClient(memory)
    const fresh = await measureOpen(remote.client, remote.counter)
    const current = await measureOpen(remote.client, remote.counter)
    console.info(`[schema-requests] fresh: ${fresh.requests} requests, ${fresh.ms} ms; current: ${current.requests} requests, ${current.ms} ms`)
    expect(fresh.requests).toBe(freshRequests)
    expect(current.requests).toBe(1)
  })

  it.skipIf(!sqldUrl)("sends few requests to sqld", async () => {
    const sqld = createClient({ url: sqldUrl! })
    clients.push(sqld)
    const tablePrefix = `schema_test_${randomUUID().replaceAll("-", "")}_`
    const remote = remoteClient(sqld)
    try {
      const fresh = await measureOpen(remote.client, remote.counter, tablePrefix)
      const current = await measureOpen(remote.client, remote.counter, tablePrefix)
      console.info(`[schema-requests] sqld fresh: ${fresh.requests} requests, ${fresh.ms} ms; current: ${current.requests} requests, ${current.ms} ms`)
      expect(fresh.requests).toBe(freshRequests)
      expect(current.requests).toBe(1)
    }
    finally {
      await sqld.batch(["invocations_observations", "invocations_claims", "invocations_schema", "invocations"].map(name => `DROP TABLE IF EXISTS ${tablePrefix}${name}`), "write")
    }
  })
})

const timestamp = "2026-10-05T00:00:00.000Z"
const fingerprint = async (client: Client) => (await client.execute("SELECT fingerprint FROM vitehub_agent_invocations_schema")).rows[0]?.fingerprint

describe("SQLite Agent Invocation schema setup", () => {
  let directory: string
  let url: string
  let client: Client
  beforeEach(async () => {
    directory = await tempDir("vitehub-invocation-schema-")
    url = `file:${join(directory, "invocations.sqlite")}`
    client = createClient({ url })
  })
  afterEach(async () => {
    client.close()
  })

  it.each([false, true])("opens an unmarked read-only journal only if its schema is current (missing index: %s)", async (missingIndex) => {
    const writer = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await writer.create({
      agentName: "review", createdAt: timestamp, id: "done", observations: [], status: "completed", traceId: "trace", updatedAt: timestamp,
    })
    await client.execute("DROP TABLE vitehub_agent_invocations_schema")
    await client.execute("DROP INDEX vitehub_agent_invocations_conversation_sequence")
    await client.execute("DROP INDEX vitehub_agent_invocations_auth_user_id")
    if (missingIndex) await client.execute("DROP INDEX vitehub_agent_invocations_status_sequence")
    await client.execute("PRAGMA query_only = ON")

    const reader = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    if (missingIndex) {
      await expect(reader.open()).rejects.toMatchObject({ code: "SQLITE_READONLY" })
    }
    else {
      expect(await reader.get("done")).toMatchObject({ id: "done" })
      expect((await reader.list()).invocations.map(invocation => invocation.id)).toEqual(["done"])
      expect((await client.execute("SELECT name FROM sqlite_master WHERE name = 'vitehub_agent_invocations_schema'")).rows).toEqual([])
    }
  })

  it("creates the schema again after a start that stopped before the fingerprint", async () => {
    let failed = false
    const interrupted = new Proxy(client, {
      get(target, property) {
        const value = Reflect.get(target, property)
        if (property !== "executeMultiple") return typeof value === "function" ? value.bind(target) : value
        return async (sql: string) => {
          if (!failed && sql.includes("_schema (id, fingerprint)")) {
            failed = true
            return await target.executeMultiple(sql.replace("COMMIT;", "SELECT * FROM missing_table;\nCOMMIT;"))
          }
          return await target.executeMultiple(sql)
        }
      },
    })
    await expect(createLibsqlAgentInvocationStore({ client: interrupted, maxAge: false, maxRecords: false }).open()).rejects.toThrow(/missing_table/)
    expect((await client.execute("SELECT name FROM sqlite_master WHERE name IN ('vitehub_agent_invocations_schema', 'vitehub_agent_invocations_status_sequence')")).rows).toEqual([])

    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await store.open()
    expect(await fingerprint(client)).toMatch(/^[0-9a-f]{64}$/)
    expect((await client.execute("SELECT name FROM sqlite_master WHERE name = 'vitehub_agent_invocations_status_sequence'")).rows).toHaveLength(1)
  })

  it("lets two cold starts share one file", async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      await client.execute("DROP TABLE IF EXISTS vitehub_agent_invocations_schema")
      const clients = [createClient({ url }), createClient({ url })]
      try {
        const stores = clients.map(client => createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false }))
        await Promise.all(stores.map(async store => await store.open()))
        await Promise.all(stores.map(async (store, index) => await store.create({
          agentName: "review", createdAt: timestamp, id: `new-${attempt}-${index}`, observations: [], status: "running", traceId: "trace", updatedAt: timestamp,
        })))
      }
      finally {
        for (const client of clients) client.close()
      }
    }
    expect(await fingerprint(client)).toMatch(/^[0-9a-f]{64}$/)
    expect((await client.execute("SELECT count(*) AS count FROM vitehub_agent_invocations WHERE id LIKE 'new-%'")).rows[0]?.count).toBe(10)
  })

  it("creates the schema again when the fingerprint changes", async () => {
    await createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false }).open()
    const recording = remoteClient(client)
    const open = async () => {
      recording.counter.requests = 0
      await createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false }).open()
      return recording.counter.requests
    }
    expect(await open()).toBe(1)
    await client.execute("UPDATE vitehub_agent_invocations_schema SET fingerprint = 'older'")
    expect(await open()).toBeGreaterThan(1)
    expect(await open()).toBe(1)
  })

  it("uses partial expression indexes for conversation list and deleteUser on SQLite and D1", async () => {
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await store.open()
    await client.execute(`
      WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM cnt WHERE i < 500)
      INSERT INTO vitehub_agent_invocations (id, status, agent_name, search, search_version, summary, updated_at, record)
      SELECT 'inv-' || i, 'completed', 'support', 'msg ' || i, 3,
        json_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 't-' || i,
          'origin', 'web', 'threadId', 'th-' || (i % 100), 'authUserId', 'u-' || (i % 100),
          'createdAt', '${timestamp}', 'updatedAt', '${timestamp}'),
        '${timestamp}',
        json_object('id', 'inv-' || i, 'status', 'completed', 'agentName', 'support', 'traceId', 't-' || i,
          'origin', 'web', 'threadId', 'th-' || (i % 100), 'authUserId', 'u-' || (i % 100),
          'createdAt', '${timestamp}', 'updatedAt', '${timestamp}', 'observations', json('[]'))
      FROM cnt
    `)

    const inspector = createClient({ url })
    try {
      const listPlan = (await inspector.execute({
        args: ["th-7", "web", 21],
        sql: "EXPLAIN QUERY PLAN SELECT sequence, summary FROM vitehub_agent_invocations WHERE json_extract(summary, '$.threadId') = ? AND json_extract(summary, '$.origin') = ? ORDER BY sequence DESC LIMIT ?",
      })).rows.map(row => String(row.detail)).join("\n")
      expect(listPlan).toContain("USING INDEX vitehub_agent_invocations_conversation_sequence")
      expect(listPlan).not.toContain("TEMP B-TREE")

      const deletePlan = (await inspector.execute({
        args: ["u-7"],
        sql: "EXPLAIN QUERY PLAN DELETE FROM vitehub_agent_invocations WHERE json_extract(summary, '$.authUserId') = ? RETURNING id",
      })).rows.map(row => String(row.detail)).join("\n")
      expect(deletePlan).toContain("USING INDEX vitehub_agent_invocations_auth_user_id")
    }
    finally {
      inspector.close()
    }
    expect(await store.list({ conversation: { origin: "web", threadId: "th-7" } })).toMatchObject({ invocations: expect.any(Array) })
    expect(await store.deleteUser("u-7")).toHaveLength(5)

    const d1Sqlite = new DatabaseSync(":memory:")
    try {
      for (const ddl of d1AgentInvocationSchema({ tablePrefix: "d1_" })) d1Sqlite.exec(ddl)
      const d1ListPlan = d1Sqlite.prepare(
        "EXPLAIN QUERY PLAN SELECT sequence, summary FROM d1_invocations WHERE json_extract(summary, '$.threadId') = ? AND json_extract(summary, '$.origin') = ? ORDER BY sequence DESC LIMIT ?",
      ).all("th-7", "web", 21).map(row => String(Reflect.get(row, "detail"))).join("\n")
      expect(d1ListPlan).toContain("USING INDEX d1_invocations_conversation_sequence")
      expect(d1ListPlan).not.toContain("TEMP B-TREE")

      const d1DeletePlan = d1Sqlite.prepare(
        "EXPLAIN QUERY PLAN DELETE FROM d1_invocations WHERE json_extract(summary, '$.authUserId') = ? RETURNING id",
      ).all("u-7").map(row => String(Reflect.get(row, "detail"))).join("\n")
      expect(d1DeletePlan).toContain("USING INDEX d1_invocations_auth_user_id")
    }
    finally {
      d1Sqlite.close()
    }
  })
})
