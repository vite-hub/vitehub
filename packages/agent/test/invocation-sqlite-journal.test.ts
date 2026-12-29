import { stat } from "node:fs/promises"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import type { Client, InStatement, Transaction, TransactionMode } from "@libsql/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { createMemoryAgentInvocationStore, observationLimits } from "../src/invocations.ts"
import type { AgentInvocationRecord, AgentInvocationStore, AgentInvocationStoreCreateInput, AgentInvocationStoreUpdateInput } from "../src/invocations.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { tempDir } from "./support/temp-dir-g.ts"

const timestamp = "2026-10-05T00:00:00.000Z"
const at = (second: number) => new Date(Date.parse(timestamp) + second * 1000).toISOString()
const invocation = (id: string, input: Partial<AgentInvocationStoreCreateInput> = {}): AgentInvocationStoreCreateInput => ({
  agentName: "review",
  createdAt: timestamp,
  id,
  observations: [],
  status: "running",
  traceId: `${id}-trace`,
  updatedAt: timestamp,
  ...input,
})
const step = (sequence: number, attributes: Record<string, unknown> = {}) => ({
  attributes: { "message.content": `step ${sequence} ${"x".repeat(2000)}`, ...attributes },
  name: "agent.message",
  sequence,
  timestamp: at(sequence),
  type: "run" as const,
})

function statementSql(statement: unknown): string {
  if (typeof statement === "string") return statement
  return statement !== null && typeof statement === "object" && "sql" in statement && typeof statement.sql === "string" ? statement.sql : ""
}

function recordingClient(client: Client, protocol = client.protocol) {
  const statements: unknown[] = []
  const record = (statement: unknown) => {
    statements.push(statement)
  }
  const wrapTransaction = (transaction: Transaction) => new Proxy(transaction, {
    get(target, property) {
      const value = Reflect.get(target, property)
      if (property !== "execute") return typeof value === "function" ? value.bind(target) : value
      return async (statement: InStatement) => {
        record(statement)
        return await target.execute(statement)
      }
    },
  })
  const proxy = new Proxy(client, {
    get(target, property) {
      if (property === "protocol") return protocol
      const value = Reflect.get(target, property)
      if (property === "execute") {
        return async (statement: InStatement) => {
          record(statement)
          return await target.execute(statement)
        }
      }
      if (property === "executeMultiple") {
        return async (sql: string) => {
          record(sql)
          return await target.executeMultiple(sql)
        }
      }
      if (property === "batch") {
        return async (batch: InStatement[], mode?: TransactionMode) => {
          batch.forEach(record)
          return await target.batch(batch, mode)
        }
      }
      if (property === "transaction") {
        return async (mode?: TransactionMode) => wrapTransaction(await target.transaction(mode))
      }
      return typeof value === "function" ? value.bind(target) : value
    },
  }) as Client
  return { client: proxy, statements }
}

function withoutCursor(record: AgentInvocationRecord | undefined) {
  if (!record) return record
  const { cursor: _cursor, ...rest } = record
  return rest
}

describe("SQLite invocation journal", () => {
  let directory: string
  let url: string
  let client: Client
  beforeEach(async () => {
    directory = await tempDir("vitehub-invocation-journal-")
    url = `file:${join(directory, "invocations.sqlite")}`
    client = createClient({ url })
  })
  afterEach(async () => {
    client.close()
  })

  it.each(["observation read", "later page"])("revisits stale search rows after a raced %s", async (race) => {
    const writer = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await writer.create(invocation("run"))
    await writer.list({ search: "initial" })
    await writer.update("run", { observation: step(1), timestamp: at(1) })
    if (race === "later page") {
      for (let index = 0; index < 100; index++) await writer.create(invocation(`other-${index}`))
      await client.execute("UPDATE vitehub_agent_invocations SET search_version = 0")
    }
    let raced = false
    let observationReads = 0
    const readerClient = new Proxy(client, {
      get(target, property) {
        const value = Reflect.get(target, property)
        if (property !== "execute") return typeof value === "function" ? value.bind(target) : value
        return async (statement: InStatement) => {
          const result = await target.execute(statement)
          const sql = statementSql(statement)
          if (sql.includes("SELECT invocation_sequence, position, observation")) observationReads++
          const atRace = observationReads === (race === "observation read" ? 1 : 2)
          if (!raced && atRace) {
            raced = true
            await writer.update("run", { observation: step(2, { "message.content": "raced-search-needle" }), timestamp: at(2) })
          }
          return result
        }
      },
    })
    const reader = createLibsqlAgentInvocationStore({ client: readerClient, maxAge: false, maxRecords: false })
    const result = await reader.list({ search: "raced-search-needle" })
    expect(raced).toBe(true)
    expect(result.invocations.map(record => record.id)).toEqual(["run"])
  })

  it("lists only invocations updated since a timestamp, in sequence order across pages", async () => {
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const statuses = ["pending", "running", "completed", "failed", "cancelled"] as const
    for (let index = 0; index < 250; index++) {
      await store.create(invocation(`run-${index}`, { status: statuses[index % statuses.length], updatedAt: at((index * 7919) % 250) }))
    }
    const walk = async (options: { status?: readonly (typeof statuses)[number][]; updatedSince?: string }) => {
      const entries: string[] = []
      let cursor: string | undefined
      do {
        const page = await store.list({ ...options, cursor, limit: 100 })
        entries.push(...page.invocations.map(record => `${record.id}@${record.updatedAt}`))
        cursor = page.cursor
      } while (cursor)
      return entries
    }
    const everything = await walk({})
    expect(await walk({ updatedSince: "" })).toEqual(everything)
    for (const second of [0, 100, 249, 300]) {
      const since = at(second)
      expect(await walk({ updatedSince: since })).toEqual(everything.filter(entry => entry.split("@")[1]! >= since))
      expect(await walk({ status: statuses, updatedSince: since })).toEqual(everything.filter(entry => entry.split("@")[1]! >= since))
    }
  })

  it("backfills null search text even when its version is current", async () => {
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await store.create(invocation("null-search"))
    await store.list({ search: "null-search" })
    await client.execute("UPDATE vitehub_agent_invocations SET search = NULL")
    expect((await store.list({ search: "null-search" })).invocations.map(record => record.id)).toEqual(["null-search"])
  })

  it("initializes synchronous NORMAL once and limits WAL on each local writer", async () => {
    const recording = recordingClient(client)
    const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    expect((await client.execute("PRAGMA journal_mode")).rows[0]?.journal_mode).toBe("wal")
    const sql = recording.statements.map(statementSql)
    expect(sql).toContain("PRAGMA journal_mode = WAL")
    expect(sql.findIndex(statement => statement.startsWith("PRAGMA synchronous = NORMAL;\nPRAGMA journal_size_limit = 67108864;\nBEGIN IMMEDIATE;\nCREATE TABLE")))
      .toBeGreaterThan(sql.indexOf("PRAGMA journal_mode = WAL"))
    recording.statements.length = 0
    await store.claim("run", "owner", 30_000)
    await store.putStep("run", "owner", { key: "k", value: "v" })
    await store.update("run", { observation: step(1), timestamp: at(1) }, "owner")
    await store.update("run", { status: "completed", timestamp: at(2) }, "owner")
    await store.release("run", "owner")
    await store.delete!("run")
    const writes = recording.statements.map(statementSql)
    expect(writes.some(statement => statement.startsWith("PRAGMA synchronous"))).toBe(false)
    expect(writes).toContain("PRAGMA journal_size_limit = 67108864")
    expect((await client.execute("PRAGMA synchronous")).rows[0]?.synchronous).toBe(1)
    expect((await client.execute("PRAGMA journal_size_limit")).rows[0]?.journal_size_limit).toBe(64 * 1024 * 1024)

    const reopenedClient = createClient({ url })
    try {
      const reopenedRecording = recordingClient(reopenedClient)
      const reopened = createLibsqlAgentInvocationStore({ client: reopenedRecording.client, maxAge: false, maxRecords: false })
      await reopened.open()
      expect(reopenedRecording.statements.map(statementSql)).toContain("PRAGMA synchronous = NORMAL;\nPRAGMA journal_size_limit = 67108864;")
      expect((await reopenedClient.execute("PRAGMA synchronous")).rows[0]?.synchronous).toBe(1)
      expect((await reopenedClient.execute("PRAGMA journal_size_limit")).rows[0]?.journal_size_limit).toBe(64 * 1024 * 1024)
    }
    finally {
      reopenedClient.close()
    }
  })

  it.each(["update", "prune"] as const)("limits WAL reuse during %s after initialize", async (operation) => {
    const limit = 64 * 1024 * 1024
    const wal = join(directory, "invocations.sqlite-wal")
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await store.create(invocation("run", { status: operation === "prune" ? "completed" : "running" }))
    await client.execute("CREATE TABLE wal_burst (payload BLOB)")
    await client.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    const reader = await client.transaction("read")
    try {
      await reader.execute("SELECT count(*) FROM wal_burst")
      await client.execute(`INSERT INTO wal_burst VALUES (zeroblob(${limit + 1024 * 1024}))`)
    }
    finally {
      await reader.rollback()
    }
    const checkpoint = (await client.execute("PRAGMA wal_checkpoint(PASSIVE)")).rows[0]
    expect(checkpoint?.checkpointed).toBe(checkpoint?.log)
    expect((await stat(wal)).size).toBeGreaterThan(limit)

    const held = await client.transaction("read")
    const second = await client.transaction("read")
    try {
      if (operation === "update") {
        expect((await store.update("run", { observation: step(1), timestamp: at(1) }))?.observations).toEqual([step(1)])
      }
      else {
        expect((await store.prune({ updatedBefore: at(1) })).ids).toEqual(["run"])
      }
      expect((await stat(wal)).size).toBe(limit)
    }
    finally {
      await second.rollback()
      await held.rollback()
    }
  }, 30_000)

  it("uses NORMAL on each borrowed schema connection", async () => {
    await client.execute("CREATE TABLE schema_modes (mode INTEGER NOT NULL)")
    const recordMode = "INSERT INTO schema_modes SELECT synchronous FROM pragma_synchronous"
    const onBorrowedConnection = async <T>(operation: () => Promise<T>) => {
      const held = await client.transaction("read")
      try {
        await client.execute("PRAGMA synchronous = FULL")
        return await operation()
      }
      finally {
        await held.rollback()
      }
    }
    const pooled = new Proxy(client, {
      get(target, property) {
        if (property === "execute") {
          return async (statement: InStatement) => {
            if (!/^\s*(CREATE|ALTER|DROP)\b/.test(statementSql(statement))) return await target.execute(statement)
            return await onBorrowedConnection(async () => {
              await target.execute(recordMode)
              return await target.execute(statement)
            })
          }
        }
        if (property === "executeMultiple") {
          return async (sql: string) => await onBorrowedConnection(async () => {
            await target.executeMultiple(`${sql}; ${recordMode}`)
          })
        }
        const value = Reflect.get(target, property)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    const store = createLibsqlAgentInvocationStore({ client: pooled, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    const modes = (await client.execute("SELECT mode FROM schema_modes")).rows.map(row => row.mode)
    expect(modes.length).toBeGreaterThanOrEqual(1)
    expect(modes).toEqual(modes.map(() => 1))
    expect((await store.get("run"))?.id).toBe("run")
  })

  it.each(["http", "https", "ws", "wss"])("does not set journal pragmas for remote %s databases", async (protocol) => {
    const memory = createClient({ url: ":memory:" })
    try {
      const recording = recordingClient(memory, protocol)
      const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
      await store.create(invocation("run"))
      await store.update("run", { observation: step(1), timestamp: at(1) })
      expect(recording.statements.map(statementSql).filter(sql => /PRAGMA (journal_mode|synchronous|journal_size_limit)/.test(sql))).toEqual([])
    }
    finally {
      memory.close()
    }
  })

  it("does not set WAL write pragmas for in-memory databases", async () => {
    const memory = createClient({ url: ":memory:" })
    try {
      const recording = recordingClient(memory)
      const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
      await store.create(invocation("run"))
      await store.update("run", { observation: step(1), timestamp: at(1) })
      expect(recording.statements.map(statementSql).filter(sql => /PRAGMA (synchronous|journal_size_limit)/.test(sql))).toEqual([])
    }
    finally {
      memory.close()
    }
  })

  it("writes a bounded amount per append to a running invocation", async () => {
    const recording = recordingClient(client)
    const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    const writtenPerUpdate: number[] = []
    for (let sequence = 1; sequence <= 40; sequence++) {
      recording.statements.length = 0
      await store.update("run", { observation: step(sequence), timestamp: at(sequence) })
      const writes = recording.statements.filter(statement => /^\s*(UPDATE|INSERT|DELETE)/.test(statementSql(statement)))
      expect(writes.map(statement => statementSql(statement).split(" SET ")[0]!.split(" VALUES ")[0]!.trim())).toEqual([
        "UPDATE vitehub_agent_invocations",
        "INSERT INTO vitehub_agent_invocations_observations (invocation_sequence, observation)",
      ])
      expect(statementSql(writes[0])).not.toContain("search = ?")
      writtenPerUpdate.push(writes.reduce<number>((bytes, statement) => bytes + JSON.stringify(statement).length, 0))
    }
    expect(Math.max(...writtenPerUpdate)).toBeLessThan(writtenPerUpdate[0]! * 1.5)
    const row = (await client.execute("SELECT length(record) AS size, json_array_length(record, '$.observations') AS count FROM vitehub_agent_invocations WHERE id = 'run'")).rows[0]
    expect(row?.count).toBe(0)
    expect(Number(row?.size)).toBeLessThan(2000)
    expect((await client.execute("SELECT count(*) AS count FROM vitehub_agent_invocations_observations")).rows[0]?.count).toBe(40)

    const saved = await store.get("run")
    expect(saved?.observations.map(observation => observation.sequence)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
  })

  it("moves every observation into the record column on the terminal update", async () => {
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await store.create(invocation("run", { observations: [step(1)] }))
    for (let sequence = 2; sequence <= 5; sequence++) await store.update("run", { observation: step(sequence), timestamp: at(sequence) })
    await store.update("run", { status: "completed", timestamp: at(6) })
    const row = (await client.execute(`SELECT status, json_array_length(record, '$.observations') AS count,
      (SELECT count(*) FROM vitehub_agent_invocations_observations) AS rows FROM vitehub_agent_invocations WHERE id = 'run'`)).rows[0]
    expect(row).toMatchObject({ count: 5, rows: 0, status: "completed" })
    expect((await store.get("run"))?.observations.map(observation => observation.sequence)).toEqual([1, 2, 3, 4, 5])
  })

  it("keeps get, observation filters, list, search, and Capability filters for running invocations", async () => {
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    await store.create(invocation("other", { agentName: "other" }))
    await store.update("run", { observation: step(1), timestamp: at(1) })
    await store.update("run", {
      observation: { attributes: { "capability.id": "github", "message.content": "needle in a running invocation" }, name: "agent.tool.call", sequence: 2, timestamp: at(2), type: "run" },
      timestamp: at(2),
    })

    expect((await store.get("run", { observationNames: ["agent.tool.call"] }))?.observations.map(observation => observation.sequence)).toEqual([2])
    expect((await store.list({ search: "needle in a running" })).invocations.map(entry => entry.id)).toEqual(["run"])
    expect((await store.list({ capabilityId: "github" })).invocations.map(entry => entry.id)).toEqual(["run"])
    expect(await store.listCapabilityIds!("review")).toEqual(["github"])
    expect((await store.list()).invocations.map(entry => entry.id)).toEqual(["other", "run"])
    expect((await store.getSummary("run"))?.updatedAt).toBe(at(2))
    await store.update("run", { observation: { ...step(3), attributes: { "message.content": "second needle" } }, timestamp: at(3) })
    expect((await store.list({ search: "second needle" })).invocations.map(entry => entry.id)).toEqual(["run"])
  })

  it("uses Agent index lookups when listing by Agent and Capability", async () => {
    const recording = recordingClient(client)
    const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
    await store.create(invocation("old", { capabilityIds: ["github"] }))
    await store.create(invocation("other", { agentName: "other", capabilityIds: ["github"] }))
    await store.create(invocation("new", { capabilityIds: ["github"] }))
    await store.create(invocation("nonmatching", { capabilityIds: ["slack"] }))
    recording.statements.length = 0
    const filters = { agentName: "review", capabilityId: "github", limit: 1 }
    const page = await store.list(filters)
    expect(page.invocations.map(entry => entry.id)).toEqual(["new"])
    expect(page.cursor).toBeDefined()

    const query = recording.statements.find(statement => statementSql(statement).startsWith("SELECT sequence, summary"))
    if (!query || typeof query !== "object" || !("args" in query) || !Array.isArray(query.args)) throw new Error("Expected a filtered list query")
    const plan = await client.execute({ args: query.args, sql: `EXPLAIN QUERY PLAN ${statementSql(query)}` })
    const details = plan.rows.map(row => row.detail).join("\n")
    expect(details).toMatch(/SEARCH .* USING INDEX vitehub_agent_invocations_agent_name_sequence/)

    const older = await store.list({ ...filters, cursor: page.cursor })
    expect(older.invocations.map(entry => entry.id)).toEqual(["old"])
    expect(older.cursor).toBeUndefined()
  })

  it("looks up selected observation names without scanning unrelated payloads", async () => {
    const recording = recordingClient(client)
    const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    for (const sequence of [1, 2, 3]) {
      await store.update("run", {
        observation: { ...step(sequence), name: sequence === 2 ? "agent.tool.result" : "agent.invocation.finish" },
        timestamp: at(sequence),
      })
    }
    recording.statements.length = 0
    expect((await store.get("run", { observationNames: ["agent.invocation.finish"] }))?.observations.map(entry => entry.sequence)).toEqual([1, 3])
    const query = recording.statements.map(statementSql).find(sql => sql.startsWith("SELECT position, observation FROM"))
    if (!query) throw new Error("Expected an observation read")
    const plan = await client.execute({ args: ["run", JSON.stringify(["agent.invocation.finish"])], sql: `EXPLAIN QUERY PLAN ${query}` })
    expect(plan.rows.some(row => typeof row.detail === "string" && row.detail.includes("invocation_sequence=? AND <expr>=?"))).toBe(true)
    expect((await store.get("run"))?.observations.map(entry => entry.sequence)).toEqual([1, 2, 3])
  })

  it("deletes observation rows with their invocation", async () => {
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    await store.update("run", { observation: step(1), timestamp: at(1) })
    await client.execute("UPDATE vitehub_agent_invocations SET status = 'failed' WHERE id = 'run'")
    expect(await store.delete!("run")).toBe("deleted")
    expect((await client.execute("SELECT count(*) AS count FROM vitehub_agent_invocations_observations")).rows[0]?.count).toBe(0)
  })

  it("matches the memory store for appends, reordering, eviction, and terminal evidence", async () => {
    const limits = { ...observationLimits(), maxCount: 6 }
    const create = invocation("run", { observationLimits: limits, observations: [step(2)] })
    const appendIdentity = (id: string) => ({ attributes: { "vitehub.observation.id": id }, name: "report.pending", timestamp: at(30), type: "capability" as const })
    const updates: AgentInvocationStoreUpdateInput[] = [
      { observation: step(3), timestamp: at(3) },
      { appendObservation: appendIdentity("first"), timestamp: at(4) },
      { observation: step(1), timestamp: at(5) },
      { observation: step(3), timestamp: at(6) },
      { appendObservation: appendIdentity("first"), timestamp: at(7) },
      { observation: step(7, { "capability.id": "github" }), timestamp: at(7) },
      { observation: step(8), timestamp: at(8) },
      { observation: step(9), timestamp: at(9) },
      { observation: step(10), timestamp: at(10) },
      { observation: { ...step(11), name: "agent.invocation.finish" }, timestamp: at(11) },
      { status: "completed", timestamp: at(12) },
      { observation: { ...step(13), name: "late.event" }, timestamp: at(13) },
      { appendObservation: appendIdentity("late"), timestamp: at(14) },
    ]
    const run = async (store: AgentInvocationStore) => {
      await store.create(structuredClone(create))
      const results: unknown[] = []
      for (const update of updates) {
        try {
          results.push(withoutCursor(await store.update("run", structuredClone(update))))
        }
        catch (error) {
          results.push(error instanceof Error ? error.message : String(error))
        }
        results.push(withoutCursor(await store.get("run")))
      }
      return results
    }
    const sqlite = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    expect(await run(sqlite)).toEqual(await run(createMemoryAgentInvocationStore()))
  })

  it("reuses verified active observations without rescanning observation rows on appends", async () => {
    const recording = recordingClient(client)
    const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    recording.statements.length = 0
    for (let sequence = 1; sequence <= 40; sequence++) {
      await store.update("run", { observation: step(sequence), timestamp: at(sequence) })
    }
    const observationReads = recording.statements.filter(statement =>
      statementSql(statement).startsWith("SELECT position, observation FROM vitehub_agent_invocations_observations"))
    expect(observationReads).toEqual([])
    const saved = await store.get("run")
    expect(saved?.observations.map(observation => observation.sequence)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
  })

  it("isolates cached observations from callers across updates", async () => {
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    const first = await store.update("run", { observation: step(1), timestamp: at(1) })
    Object.assign(first!.observations[0]!, { name: "changed", sequence: 2 })
    const second = await store.update("run", { observation: step(2), timestamp: at(2) })
    expect(second?.observations).toEqual((await store.get("run"))?.observations)
    Object.assign(second!.observations[0]!, { name: "changed again", sequence: 3 })
    Object.assign(second!.observations[0]!.attributes!, { "message.content": "changed" })
    const third = await store.update("run", { observation: step(3), timestamp: at(3) })
    expect(third?.observations).toEqual((await store.get("run"))?.observations)
    expect(third?.observations.map(entry => entry.sequence)).toEqual([1, 2, 3])
  })

  it("reloads observations when another store or SQL writer modifies a running invocation", async () => {
    const first = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const second = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await first.create(invocation("run"))
    await first.update("run", { observation: step(1), timestamp: at(1) })
    await second.update("run", { observation: step(2), timestamp: at(2) })
    const afterExternalAppend = await first.update("run", { observation: step(3), timestamp: at(3) })
    expect(afterExternalAppend?.observations.map(observation => observation.sequence)).toEqual([1, 2, 3])

    await client.execute("DELETE FROM vitehub_agent_invocations_observations WHERE position = (SELECT min(position) FROM vitehub_agent_invocations_observations)")
    const afterExternalDelete = await first.update("run", { observation: step(4), timestamp: at(4) })
    expect(afterExternalDelete?.observations.map(observation => observation.sequence)).toEqual([2, 3, 4])
    expect((await second.get("run"))?.observations.map(observation => observation.sequence)).toEqual([2, 3, 4])
  })

  it("matches the memory store when incremental byte tracking crosses maxBytes", async () => {
    const first = step(1, { "tool.output": "a".repeat(200) })
    const second = step(2, { "tool.output": "b".repeat(200) })
    const third = step(3, { "tool.output": "c".repeat(200) })
    const fourth = { ...step(4, { "tool.output": "d".repeat(200) }), name: "agent.invocation.finish" }
    const maxBytes = Buffer.byteLength(JSON.stringify([first, second])) + 10
    const limits = { ...observationLimits(), maxBytes }
    const create = invocation("run", { observationLimits: limits })
    const updates: AgentInvocationStoreUpdateInput[] = [
      { observation: first, timestamp: at(1) },
      { observation: second, timestamp: at(2) },
      { observation: third, timestamp: at(3) },
      { appendObservation: { attributes: { "tool.output": "z".repeat(400), "vitehub.observation.id": "oversize" }, name: "report.pending", timestamp: at(4), type: "capability" }, timestamp: at(4) },
      { observation: fourth, timestamp: at(5) },
      { status: "completed", timestamp: at(6) },
    ]
    const run = async (store: AgentInvocationStore) => {
      await store.create(structuredClone(create))
      const results: unknown[] = []
      for (const update of updates) {
        try {
          results.push(withoutCursor(await store.update("run", structuredClone(update))))
        }
        catch (error) {
          results.push(error instanceof Error ? error.message : String(error))
        }
        results.push(withoutCursor(await store.get("run")))
      }
      return results
    }
    const sqlite = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    expect(await run(sqlite)).toEqual(await run(createMemoryAgentInvocationStore()))
  })

  it("does not advance cached active observations when commit fails", async () => {
    let failCommit = false
    const flakyClient = new Proxy(client, {
      get(target, property, receiver) {
        if (property !== "transaction") {
          const value = Reflect.get(target, property, receiver)
          return typeof value === "function" ? value.bind(target) : value
        }
        return async (mode?: "deferred" | "read" | "write") => {
          const tx = await target.transaction(mode)
          return new Proxy(tx, {
            get(txTarget, txProperty, txReceiver) {
              if (txProperty === "commit" && failCommit) {
                return async () => {
                  failCommit = false
                  throw new Error("commit failed")
                }
              }
              const value = Reflect.get(txTarget, txProperty, txReceiver)
              return typeof value === "function" ? value.bind(txTarget) : value
            },
          })
        }
      },
    })
    const store = createLibsqlAgentInvocationStore({ client: flakyClient, maxAge: false, maxRecords: false })
    await store.create(invocation("run"))
    await store.update("run", { observation: step(1), timestamp: at(1) })
    failCommit = true
    await expect(store.update("run", { observation: step(2), timestamp: at(2) })).rejects.toThrow("commit failed")
    const afterRetry = await store.update("run", { observation: step(3), timestamp: at(3) })
    expect(afterRetry?.observations.map(observation => observation.sequence)).toEqual([1, 3])
    expect((await store.get("run"))?.observations.map(observation => observation.sequence)).toEqual([1, 3])
  })

  it("reuses warm cached observations on terminal updates and reloads when cold or stale", async () => {
    const recording = recordingClient(client)
    const warm = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
    await warm.create(invocation("warm"))
    for (let sequence = 1; sequence <= 4; sequence++) {
      await warm.update("warm", { observation: step(sequence), timestamp: at(sequence) })
    }
    recording.statements.length = 0
    const completedWarm = await warm.update("warm", { status: "completed", timestamp: at(5) })
    const warmObsReads = recording.statements.filter(statement =>
      statementSql(statement).startsWith("SELECT position, observation FROM vitehub_agent_invocations_observations"))
    expect(warmObsReads).toEqual([])
    expect(completedWarm?.status).toBe("completed")
    expect(completedWarm?.observations.map(observation => observation.sequence)).toEqual([1, 2, 3, 4])
    expect((await client.execute("SELECT count(*) AS count FROM vitehub_agent_invocations_observations")).rows[0]?.count).toBe(0)

    await warm.create(invocation("cold"))
    await warm.update("cold", { observation: step(1), timestamp: at(1) })
    await warm.update("cold", { observation: step(2), timestamp: at(2) })
    const cold = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: false })
    recording.statements.length = 0
    const completedCold = await cold.update("cold", { status: "completed", timestamp: at(3) })
    const coldObsReads = recording.statements.filter(statement =>
      statementSql(statement).startsWith("SELECT position, observation FROM vitehub_agent_invocations_observations"))
    expect(coldObsReads).toHaveLength(1)
    expect(completedCold?.observations.map(observation => observation.sequence)).toEqual([1, 2])

    await warm.create(invocation("stale"))
    await warm.update("stale", { observation: step(1), timestamp: at(1) })
    await cold.update("stale", { observation: step(2), timestamp: at(2) })
    const completedStale = await warm.update("stale", { status: "completed", timestamp: at(3) })
    expect(completedStale?.observations.map(observation => observation.sequence)).toEqual([1, 2])
    expect((await warm.get("stale"))?.observations.map(observation => observation.sequence)).toEqual([1, 2])
  })

  it("removes orphan claims via trigger on delete and retention without scanning claims", async () => {
    const recording = recordingClient(client)
    const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: false, maxRecords: 1 })
    await store.create(invocation("first", { status: "completed" }))
    await expect(store.claim("first", "owner-1", 60_000)).resolves.toBe(true)
    await store.create(invocation("active", { status: "running" }))
    await expect(store.claim("active", "owner-active", 60_000)).resolves.toBe(true)
    recording.statements.length = 0
    await store.create(invocation("second", { status: "completed" }))
    await expect(store.claim("second", "owner-2", 60_000)).resolves.toBe(true)
    expect((await client.execute("SELECT id FROM vitehub_agent_invocations_claims ORDER BY id")).rows.map(row => row.id)).toEqual(["active", "second"])

    expect(await store.delete!("second")).toBe("deleted")
    expect((await client.execute("SELECT id FROM vitehub_agent_invocations_claims ORDER BY id")).rows.map(row => row.id)).toEqual(["active"])
    const orphanScans = recording.statements.filter(statement => /DELETE FROM vitehub_agent_invocations_claims WHERE NOT EXISTS/i.test(statementSql(statement)))
    expect(orphanScans).toEqual([])
  })

  it("throttles age retention to 60s, honors short maxAge, and still prunes expired duplicates", async () => {
    const recording = recordingClient(client)
    const now = Date.now()
    const recent = new Date(now).toISOString()
    const expired = new Date(now - 120_000).toISOString()
    const store = createLibsqlAgentInvocationStore({ client: recording.client, maxAge: 60_000, maxRecords: false })
    await store.open()
    recording.statements.length = 0
    for (let index = 0; index < 5; index++) {
      await store.create(invocation(`batch-${index}`, { createdAt: recent, status: "running", updatedAt: recent }))
      await store.update(`batch-${index}`, { status: "completed", timestamp: recent })
    }
    const ageDeletes = recording.statements.filter(statement =>
      /DELETE FROM vitehub_agent_invocations WHERE status IN \([^)]+\) AND updated_at < \?/i.test(statementSql(statement)))
    expect(ageDeletes).toHaveLength(1)

    const unbounded = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    await unbounded.create(invocation("dup-expired", { createdAt: expired, status: "completed", traceId: "old", updatedAt: expired }))
    const recreated = await store.create(invocation("dup-expired", { createdAt: recent, status: "pending", traceId: "new", updatedAt: recent }))
    expect(recreated).toMatchObject({ created: true, record: { id: "dup-expired", status: "pending", traceId: "new" } })

    await expect(store.create(invocation("already-expired", { createdAt: expired, status: "completed", updatedAt: expired }))).rejects.toThrow("removed by retention")

    const shortStore = createLibsqlAgentInvocationStore({ client, maxAge: 50, maxRecords: false })
    const oldShort = new Date(Date.now() - 200).toISOString()
    await shortStore.create(invocation("short-1", { createdAt: recent, status: "running", updatedAt: recent }))
    await unbounded.create(invocation("short-expired", { createdAt: oldShort, status: "completed", updatedAt: oldShort }))
    await new Promise(resolve => setTimeout(resolve, 70))
    await shortStore.create(invocation("short-2", { createdAt: new Date().toISOString(), status: "running", updatedAt: new Date().toISOString() }))
    expect(await shortStore.get("short-expired")).toBeUndefined()
  })
})
