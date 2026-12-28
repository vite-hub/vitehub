import { Miniflare } from "miniflare"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createD1AgentInvocationStore, d1AgentInvocationSchema } from "@vite-hub/agent/invocations"
import { defineAgentInvocations } from "@vite-hub/agent/server"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { listConsoleInvocations } from "../src/agent/console/invocations.get.ts"
import { createUsageSummary } from "../src/agent/console/usage.ts"

import type { AgentInvocationD1Database, AgentInvocationD1Statement } from "@vite-hub/agent/invocations"

function countedD1(raw: AgentInvocationD1Database) {
  let queries = 0
  const statements = new WeakMap<AgentInvocationD1Statement, AgentInvocationD1Statement>()
  const wrap = (stmt: AgentInvocationD1Statement): AgentInvocationD1Statement => {
    const wrapped: AgentInvocationD1Statement = {
      bind: (...values) => wrap(stmt.bind(...values)),
      all: async <T>() => {
        queries++
        return await stmt.all<T>()
      },
    }
    statements.set(wrapped, stmt)
    return wrapped
  }
  const db: AgentInvocationD1Database = {
    prepare: query => wrap(raw.prepare(query)),
    batch: async <T>(batch: AgentInvocationD1Statement[]) => {
      queries++
      return await raw.batch<T>(batch.map(stmt => statements.get(stmt)!))
    },
  }
  return {
    db,
    reset() { queries = 0 },
    count() { return queries },
  }
}

describe("Console runs list and usage summary eliminate N+1 D1 queries", { timeout: 60_000 }, () => {
  let miniflare: Miniflare
  let rawD1: AgentInvocationD1Database
  const tablePrefix = "console_n1_"
  const now = "2026-12-10T12:00:00.000Z"

  beforeAll(async () => {
    miniflare = new Miniflare({
      compatibilityDate: "2026-07-14",
      d1Databases: ["DB"],
      modules: true,
      script: "export default { fetch() { return new Response('ok') } }",
    })
    rawD1 = await miniflare.getD1Database("DB")
    await rawD1.batch(d1AgentInvocationSchema({ tablePrefix }).map(sql => rawD1.prepare(sql)))

    const store = createD1AgentInvocationStore({ database: rawD1, migrate: false, tablePrefix, maxAge: false, maxRecords: false })
    for (let index = 0; index < 30; index++) {
      const id = `new-${String(index).padStart(2, "0")}`
      await store.create({
        agentName: index % 2 === 0 ? "alpha" : "beta",
        completedAt: now,
        createdAt: now,
        id,
        observations: index === 0
          ? []
          : [{
              attributes: {
                "usage.record": {
                  cost: { display: "$0.01", estimated: false, source: "provider", usd: "0.01" },
                  model: "gpt-5.4",
                  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
                },
                ...(index === 1 ? { "vitehub.observation.truncated": true } : {}),
              },
              name: "agent.invocation.finish",
              sequence: 1,
              timestamp: now,
              type: "lifecycle",
            }],
        status: "completed",
        traceId: `trace:${id}`,
        updatedAt: now,
      })
    }

    await rawD1.batch(
      Array.from({ length: 20 }, (_, index) => {
        const id = `legacy-${String(index).padStart(2, "0")}`
        const meta = {
          agentName: "alpha",
          completedAt: now,
          createdAt: now,
          id,
          status: "completed",
          traceId: `trace:${id}`,
          updatedAt: now,
        }
        const record = {
          ...meta,
          observations: [{
            attributes: {
              "usage.record": {
                cost: { display: "$0.02", estimated: false, source: "provider", usd: "0.02" },
                model: "gpt-5.4",
                usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
              },
            },
            name: "agent.invocation.finish",
            sequence: 1,
            timestamp: now,
            type: "lifecycle",
          }],
        }
        return rawD1.prepare(`INSERT INTO ${tablePrefix}invocations (id, status, agent_name, search, summary, updated_at, record) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .bind(id, "completed", "alpha", id, JSON.stringify(meta), now, JSON.stringify(record))
      }),
    )
  }, 60_000)

  afterAll(async () => {
    await miniflare?.dispose()
  })

  it("reads 50 mixed new and legacy rows in O(1) queries for list, query.id, and usage summary", async () => {
    const counted = countedD1(rawD1)
    const store = createD1AgentInvocationStore({ database: counted.db, migrate: false, tablePrefix, maxAge: false, maxRecords: false })
    const invocations = defineAgentInvocations({ store })
    installConsoleInvocations("/console-n1", invocations)

    counted.reset()
    const newOnly = await listConsoleInvocations({ agent: "beta", limit: 50 })
    expect(newOnly.invocations).toHaveLength(15)
    expect(newOnly.invocations.every(item => item.usage?.totalTokens === 15)).toBe(true)
    expect(counted.count()).toBeLessThanOrEqual(4)

    counted.reset()
    const mixedPage = await listConsoleInvocations({ limit: 50 })
    expect(mixedPage.invocations).toHaveLength(50)
    expect(mixedPage.invocations.find(item => item.id === "legacy-00")?.usage?.totalTokens).toBe(30)
    expect(mixedPage.invocations.find(item => item.id === "new-02")?.usage?.totalTokens).toBe(15)
    expect(mixedPage.invocations.find(item => item.id === "new-00")?.usage).toBeUndefined()
    expect(counted.count()).toBeLessThanOrEqual(5)

    const newIds = Array.from({ length: 20 }, (_, i) => `new-${String(i).padStart(2, "0")}`)
    counted.reset()
    const byNewIds = await listConsoleInvocations({ id: newIds })
    expect(byNewIds.invocations).toHaveLength(20)
    expect(counted.count()).toBe(1)

    const legacyIds = Array.from({ length: 20 }, (_, i) => `legacy-${String(i).padStart(2, "0")}`)
    counted.reset()
    const byLegacyIds = await listConsoleInvocations({ id: legacyIds })
    expect(byLegacyIds.invocations).toHaveLength(20)
    expect(byLegacyIds.invocations.every(item => item.usage?.totalTokens === 30)).toBe(true)
    expect(counted.count()).toBe(2)

    counted.reset()
    const usage = await createUsageSummary(invocations, { now, window: "24h" })
    expect(usage.sessionCount).toBe(50)
    expect(usage.partial).toBe(true)
    expect(usage.totals.costUsd).toBe("0.69")
    expect(usage.totals.totalTokens).toBe(29 * 15 + 20 * 30)
    expect(counted.count()).toBe(2)
  })
})
