import { createClient } from "@libsql/client"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/invocations.ts"
import { createD1AgentInvocationStore, d1AgentInvocationSchema } from "../src/invocations/d1.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"

import type { AgentInvocationD1Database } from "../src/invocations/d1.ts"
import type { AgentInvocationStore, AgentInvocationStoreCreateInput } from "../src/invocations.ts"

const timestamp = "2026-12-10T12:00:00.000Z"

const baseInput = (id: string, overrides: Partial<AgentInvocationStoreCreateInput> = {}): AgentInvocationStoreCreateInput => ({
  agentName: "alpha",
  annotations: { "agent.model.id": "gpt-5.4", triggeredBy: "Maxi" },
  completedAt: timestamp,
  createdAt: timestamp,
  id,
  observations: [
    {
      attributes: { "capability.id": "search", "tool.output": "payload" },
      name: "agent.tool.call",
      sequence: 1,
      timestamp,
      type: "run",
    },
    {
      attributes: {
        "usage.record": {
          cost: { display: "$0.02", estimated: false, source: "provider", usd: "0.02" },
          model: "gpt-5.4",
          usage: { inputTokens: 100, outputTokens: 25, totalTokens: 125 },
        },
      },
      name: "agent.invocation.finish",
      sequence: 2,
      timestamp,
      type: "lifecycle",
    },
  ],
  status: "completed",
  traceId: `trace:${id}`,
  updatedAt: timestamp,
  ...overrides,
})

describe("batched invocation reads, persisted summary usage, and D1 indexes", { timeout: 60_000 }, () => {
  let miniflare: Miniflare
  let d1: AgentInvocationD1Database
  let sequence = 0

  beforeAll(async () => {
    miniflare = new Miniflare({
      compatibilityDate: "2026-07-14",
      d1Databases: ["DB"],
      modules: true,
      script: "export default { fetch() { return new Response('ok') } }",
    })
    d1 = await miniflare.getD1Database("DB")
  })

  afterAll(async () => {
    await miniflare?.dispose()
  })

  async function exerciseStore(store: AgentInvocationStore) {
    await store.create(baseInput("first"))
    await store.create(baseInput("second", {
      agentName: "beta",
      annotations: { triggeredBy: "Ferdinand" },
      observations: [{
        attributes: {
          "usage.partial": true,
          "usage.record": { usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } },
        },
        name: "agent.invocation.error",
        sequence: 1,
        timestamp,
        type: "error",
      }],
      status: "failed",
    }))
    await store.create(baseInput("empty", { observations: [], status: "running", completedAt: undefined }))

    const summaries = await store.getSummaries!(["second", "missing", "first", "empty", "first"])
    expect(summaries.map(item => item.id)).toEqual(["second", "first", "empty", "first"])
    expect(summaries[0]).toMatchObject({
      id: "second",
      usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
      usageIncomplete: true,
    })
    expect(summaries[1]).toMatchObject({
      id: "first",
      usage: { cost: { usd: "0.02" }, inputTokens: 100, model: "gpt-5.4", outputTokens: 25, totalTokens: 125 },
      usageIncomplete: false,
    })
    expect(summaries[2]).toMatchObject({ id: "empty", usageIncomplete: false })
    expect(summaries[2]?.usage).toBeUndefined()
    expect(await store.getSummaries!([])).toEqual([])

    const filtered = await store.getMany!(["first", "missing", "second"], { observationNames: ["agent.invocation.finish"] })
    expect(filtered.map(item => item.id)).toEqual(["first", "second"])
    expect(filtered[0]?.observations.map(obs => obs.name)).toEqual(["agent.invocation.finish"])
    expect(filtered[1]?.observations).toEqual([])
    expect(await store.getMany!([])).toEqual([])

    await store.update("empty", {
      observation: {
        attributes: { "usage.record": { usage: { totalTokens: 99 } } },
        name: "agent.invocation.finish",
        sequence: 1,
        timestamp,
        type: "lifecycle",
      },
      status: "completed",
      timestamp,
    })
    expect(await store.getSummary("empty")).toMatchObject({
      status: "completed",
      usage: { totalTokens: 99 },
      usageIncomplete: false,
    })
  }

  it("persists summary usage and serves batched reads on memory, libSQL, and D1 stores", async () => {
    await exerciseStore(createMemoryAgentInvocationStore())

    const client = createClient({ url: "file::memory:" })
    try {
      await exerciseStore(createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false }))
    }
    finally {
      client.close()
    }

    const tablePrefix = `batch_${++sequence}_`
    await d1.batch(d1AgentInvocationSchema({ tablePrefix }).map(sql => d1.prepare(sql)))
    await exerciseStore(createD1AgentInvocationStore({ database: d1, migrate: false, tablePrefix, maxAge: false, maxRecords: false }))
  })

  it("falls back cleanly when a custom store omits getMany and getSummaries", async () => {
    const memory = createMemoryAgentInvocationStore()
    await memory.create(baseInput("one"))
    const { getMany: _getMany, getSummaries: _getSummaries, ...customStore } = memory
    const invocations = defineAgentInvocations({ store: customStore })
    expect((await invocations.getSummaries(["one", "missing"])).map(item => item.id)).toEqual(["one"])
    expect((await invocations.getMany(["one", "missing"], { observationNames: ["agent.invocation.finish"] }))[0]?.observations).toHaveLength(1)
  })

  it("uses D1 composite and expression indexes and migrates existing tables additively", async () => {
    const tablePrefix = `idx_${++sequence}_`
    const table = `${tablePrefix}invocations`
    await d1.prepare(`CREATE TABLE ${table} (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      search TEXT NOT NULL,
      summary TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      record TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      claim_id TEXT,
      claim_token TEXT,
      claim_expires_at INTEGER
    )`).all()

    const legacySummary = {
      agentName: "alpha",
      annotations: { triggeredBy: "LegacyUser" },
      completedAt: timestamp,
      createdAt: timestamp,
      id: "legacy-row",
      status: "completed",
      traceId: "trace:legacy",
      updatedAt: timestamp,
    }
    const legacyRecord = {
      ...legacySummary,
      observations: [{
        attributes: { "capability.id": "legacy-cap" },
        name: "agent.tool.call",
        sequence: 0,
        timestamp,
        type: "run",
      }, {
        attributes: { "usage.record": { usage: { totalTokens: 77 } } },
        name: "agent.invocation.finish",
        sequence: 1,
        timestamp,
        type: "lifecycle",
      }],
    }
    await d1.prepare(`INSERT INTO ${table} (id, status, agent_name, search, summary, updated_at, record) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind("legacy-row", "completed", "alpha", "legacy", JSON.stringify(legacySummary), timestamp, JSON.stringify(legacyRecord))
      .all()

    const store = createD1AgentInvocationStore({ database: d1, migrate: true, tablePrefix, maxAge: false, maxRecords: false })
    await store.create(baseInput("new-row"))

    expect(await store.listTriggeredBy()).toEqual(["LegacyUser", "Maxi"])
    expect(await store.listTriggeredBy("alpha")).toEqual(["LegacyUser", "Maxi"])
    expect(await store.listCapabilityIds()).toEqual(["legacy-cap", "search"])
    expect(await store.listCapabilityIds("alpha")).toEqual(["legacy-cap", "search"])
    expect((await store.list({ agentName: "alpha", capabilityId: "legacy-cap" })).invocations.map(item => item.id)).toEqual(["legacy-row"])

    await store.create({ ...baseInput("overflow"), agentName: "beta", capabilityIds: Array.from({ length: 256 }, (_, i) => `cap-${i}`) })
    expect(await store.listCapabilityIds("beta")).toContain("search")
    expect((await store.list({ agentName: "beta", capabilityId: "search" })).invocations.map(item => item.id)).toEqual(["overflow"])

    const legacy = await store.getSummary("legacy-row")
    expect(legacy?.usage).toBeUndefined()
    expect(legacy?.usageIncomplete).toBeUndefined()

    const plan = async (sql: string, args: unknown[] = []) =>
      (await d1.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...args).all<{ detail: string }>()).results.map(row => row.detail).join("\n")

    const filteredPlan = await plan(
      `SELECT sequence, summary FROM ${table} WHERE status IN (?) AND agent_name = ? ORDER BY sequence DESC LIMIT 51`,
      ["running", "alpha"],
    )
    expect(filteredPlan).toContain(`${table}_agent_name_status_sequence`)

    const triggeredPlan = await plan(
      `SELECT DISTINCT json_extract(summary, '$.annotations.triggeredBy') AS triggered_by
        FROM ${table}
        WHERE json_type(summary, '$.annotations.triggeredBy') = 'text'
          AND trim(json_extract(summary, '$.annotations.triggeredBy')) <> ''
        ORDER BY triggered_by`,
    )
    expect(triggeredPlan).toContain(`INDEX ${table}_triggered_by_agent_name`)

    const capPlan = await plan(
      `SELECT DISTINCT trim(capability.value) AS capability_id
        FROM ${table}, json_each(json_extract(summary, '$.capabilityIds')) AS capability
        WHERE json_extract(summary, '$.capabilityIds') IS NOT NULL
          AND capability.type = 'text'
          AND trim(capability.value) <> '' AND agent_name = ?
        ORDER BY capability_id`,
      ["alpha"],
    )
    expect(capPlan).toContain(`INDEX ${table}_agent_name_capability_ids`)
  })
})
