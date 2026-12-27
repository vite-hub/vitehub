import { DatabaseSync } from "node:sqlite"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as v from "valibot"

import { ask, typesafe } from "@vite-hub/gateways"
import { channelAdapter, defineChannelTrigger } from "../src/channels.ts"
import { dispatchChannelItems } from "../src/channel-replay.ts"
import { defineAgent } from "../src/index.ts"
import { bindAgentInvocations, defineAgentInvocations, pendingAgentInvocationAnnotation } from "../src/invocations.ts"
import { createD1AgentInvocationStore, d1AgentInvocationSchema } from "../src/invocations/d1.ts"
import { lazyAgentInvocationStore } from "../src/invocations/lazy-store.ts"

import type { AgentInvocationD1Database, AgentInvocationD1Result, AgentInvocationD1Statement } from "../src/invocations/d1.ts"

const jevDelayMs = { value: 15 }

const fakeJevFetch: typeof globalThis.fetch = async (_input, init) => {
  if (jevDelayMs.value > 0) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, jevDelayMs.value)
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer)
        reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"))
      }, { once: true })
    })
  }
  init?.signal?.throwIfAborted()
  const parsed: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : {}
  const rawQuestions: unknown = typeof parsed === "object" && parsed !== null ? Object.getOwnPropertyDescriptor(parsed, "questions")?.value : undefined
  const names = typeof rawQuestions === "object" && rawQuestions !== null ? Object.keys(rawQuestions) : []
  return Response.json({
    answers: Object.fromEntries(names.map(name => [name, {
      choice: "invoice",
      confidence: 0.92,
      probabilities: { invoice: 0.92, newsletter: 0.08 },
      type: "choice",
    }])),
    model: "jev-test",
    usage: { input_tokens: 120, output_tokens: names.length },
  })
}

interface Metrics {
  byOp: Map<string, number>
  roundTrips: number
  statements: number
}

function classifySql(sql: string): string {
  const s = sql.trim().replace(/\s+/g, " ")
  if (/^CREATE /i.test(s)) return "ddl"
  if (/^DELETE /i.test(s)) return "delete_prune"
  if (/^INSERT /i.test(s)) return "insert_create"
  if (/^SELECT sequence, summary/i.test(s)) return "select_summary"
  if (/^SELECT claim_token/i.test(s)) return "select_claim_token"
  if (/^SELECT /i.test(s)) return "select_record"
  if (/^UPDATE .*status = \?/i.test(s)) return /claim_id = NULL/i.test(s) ? "update_record_release" : "update_record"
  if (/^UPDATE .*claim_id = NULL/i.test(s)) return "update_release"
  if (/^UPDATE .*claim_expires_at =/i.test(s)) return "update_claim"
  return "other"
}

function createSqliteD1(tablePrefix = "opt_", options: { onBatch?: (sqls: string[]) => void, rttMs?: number } = {}) {
  const sqlite = new DatabaseSync(":memory:")
  const metrics: Metrics = { byOp: new Map(), roundTrips: 0, statements: 0 }
  const specs = new WeakMap<AgentInvocationD1Statement, { sql: string, values: unknown[] }>()

  const execSpec = <T>(spec: { sql: string, values: unknown[] }): AgentInvocationD1Result<T> => {
    const op = classifySql(spec.sql)
    metrics.statements++
    metrics.byOp.set(op, (metrics.byOp.get(op) ?? 0) + 1)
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

  const delay = async () => {
    if (options.rttMs && options.rttMs > 0) await new Promise(resolve => setTimeout(resolve, options.rttMs))
  }

  const makeStatement = (sql: string, values: unknown[] = []): AgentInvocationD1Statement => {
    const stmt: AgentInvocationD1Statement = {
      bind(...next) {
        return makeStatement(sql, next)
      },
      async all<T>() {
        metrics.roundTrips++
        await delay()
        options.onBatch?.([sql])
        return execSpec<T>({ sql, values })
      },
    }
    specs.set(stmt, { sql, values })
    return stmt
  }

  const db: AgentInvocationD1Database = {
    prepare: sql => makeStatement(sql),
    async batch<T>(statements: AgentInvocationD1Statement[]) {
      metrics.roundTrips++
      await delay()
      const resolved = statements.map(statement => specs.get(statement)!)
      options.onBatch?.(resolved.map(item => item.sql))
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
  return {
    close: () => sqlite.close(),
    db,
    metrics,
    resetMetrics() {
      metrics.roundTrips = 0
      metrics.statements = 0
      metrics.byOp = new Map()
    },
  }
}

const runtime = () => ({ memo: <T>(_key: string, create: () => T) => create(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: () => {} })

beforeEach(() => {
  jevDelayMs.value = 15
})

describe("D1 journal and inline channel optimizations", () => {
  it("reuses inline reservation, batches observations, releases atomically, and throttles age pruning", async () => {
    jevDelayMs.value = 15
    const d1 = createSqliteD1("inline_", { rttMs: 20 })
    try {
      const backing = createD1AgentInvocationStore({ database: d1.db, maxRecords: false, migrate: false, tablePrefix: "inline_" })
      const store = lazyAgentInvocationStore(async () => backing)
      const invocations = defineAgentInvocations({
        metadataContent: ["input.data", "result.output", "tool.input", "tool.output"],
        store,
      })
      const channel = channelAdapter("gmail", {
        triggers: {
          received: defineChannelTrigger({
            input: v.object({ id: v.string(), subject: v.string() }),
            invoke: (_ctx, input) => ({ input: { data: input } }),
          }),
        },
      })
      const agent = defineAgent({
        channels: { gmail: channel },
        driver: {
          ask: () => ask.each(["category", "priority"], {
            key: name => name,
            question: name => ask.choice(`Classify ${name}`, ["invoice", "newsletter"]),
          }),
          gateway: typesafe({ apiKey: "test-key", fetch: fakeJevFetch }),
        },
        invocations,
        name: "email-labeller",
        runtime: false,
      })

      d1.resetMetrics()
      const first = await dispatchChannelItems(agent, runtime(), "gmail", [
        { key: "m1", input: { id: "m1", subject: "Invoice #1" } },
      ], { trigger: "received" })
      const firstMetrics = { byOp: new Map(d1.metrics.byOp), roundTrips: d1.metrics.roundTrips }

      expect(first).toMatchObject({ failed: 0, processed: 1, skipped: 0 })
      expect(firstMetrics.roundTrips).toBeLessThanOrEqual(10)
      expect(firstMetrics.byOp.get("insert_create")).toBe(1)
      expect(firstMetrics.byOp.get("update_claim")).toBeUndefined()
      expect(firstMetrics.byOp.get("select_record")).toBeUndefined()
      expect(firstMetrics.byOp.get("select_claim_token")).toBeUndefined()
      expect(firstMetrics.byOp.get("update_release")).toBeUndefined()
      expect(firstMetrics.byOp.get("update_record_release")).toBe(1)

      const record = await invocations.getByRunId(first.items[0]!.id, "email-labeller")
      expect(record).toMatchObject({
        agentName: "email-labeller",
        annotations: { [pendingAgentInvocationAnnotation]: false, "vitehub.channel.key": "m1" },
        executionMode: "inline",
        status: "completed",
      })
      expect(record?.cancelNotEnforcedBy).toBeUndefined()
      expect(record?.observationsTruncated).toBeUndefined()
      expect(record?.observations.map(item => item.name)).toContain("agent.invocation.start")
      expect(record?.observations.filter(item => item.name === "agent.tool.start")).toHaveLength(2)
      expect(record?.observations.filter(item => item.name === "agent.tool.finish")).toHaveLength(2)
      expect(record?.observations.map(item => item.name)).toContain("agent.invocation.finish")
      expect(await store.getClaimToken(record!.id)).toBeUndefined()

      jevDelayMs.value = 0
      d1.resetMetrics()
      const burstItems = Array.from({ length: 10 }, (_, index) => ({
        key: `burst-${index}`,
        input: { id: `burst-${index}`, subject: `Subject ${index}` },
      }))
      const burst = await dispatchChannelItems(agent, runtime(), "gmail", burstItems, { trigger: "received" })
      expect(burst).toMatchObject({ failed: 0, processed: 10, skipped: 0 })
      expect(d1.metrics.byOp.get("delete_prune") ?? 0).toBe(0)
    }
    finally {
      d1.close()
    }
  })

  it("isolates cached D1 records from caller mutations", async () => {
    const d1 = createSqliteD1("isolate_")
    try {
      const store = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "isolate_" })
      const timestamp = new Date().toISOString()
      const created = await store.create({
        annotations: { source: "gmail" },
        createdAt: timestamp,
        id: "iso-1",
        observations: [],
        status: "pending",
        traceId: "trace-iso-1",
        updatedAt: timestamp,
      })
      created.record.annotations!.source = "mutated"
      Array.prototype.push.call(created.record.observations, { name: "injected", sequence: 99, timestamp, type: "run" })

      await store.claim("iso-1", "owner-1", 30_000)
      const updated = await store.update("iso-1", { status: "running", timestamp }, "owner-1")
      expect(updated?.annotations).toEqual({ source: "gmail" })
      expect(updated?.observations).toEqual([])
      updated!.annotations!.source = "mutated-again"

      const active = await store.update("iso-1", {
        observation: { attributes: { body: "original" }, name: "agent.tool.call", sequence: 1, timestamp, type: "run" },
        timestamp,
      }, "owner-1")
      const final = await store.update("iso-1", { releaseClaim: true, status: "completed", timestamp }, "owner-1")
      final!.observations[0]!.attributes!.body = "changed"
      expect(active?.observations[0]?.attributes?.body).toBe("original")
      expect(final?.annotations).toEqual({ source: "gmail" })
      expect(await store.getClaimToken("iso-1")).toBeUndefined()
    }
    finally {
      d1.close()
    }
  })

  it("falls back cleanly on a D1 CAS revision conflict and preserves concurrent updates", async () => {
    const d1 = createSqliteD1("cas_")
    try {
      const storeA = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "cas_" })
      const storeB = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "cas_" })
      const timestamp = new Date().toISOString()

      await storeA.create({ createdAt: timestamp, id: "cas-1", observations: [], status: "pending", traceId: "trace-cas", updatedAt: timestamp })
      expect(await storeA.claim("cas-1", "owner-a", 30_000)).toBe(true)
      expect(await storeA.update("cas-1", { status: "running", timestamp }, "owner-a")).toMatchObject({ status: "running" })

      const cancelAt = new Date(Date.now() + 1000).toISOString()
      await storeB.update("cas-1", { cancelRequestedAt: cancelAt, timestamp: cancelAt })

      d1.resetMetrics()
      const merged = await storeA.update("cas-1", {
        observation: { name: "agent.tool.call", sequence: 1, timestamp, type: "run" },
        timestamp,
      }, "owner-a")

      expect(merged).toMatchObject({ cancelRequestedAt: cancelAt, status: "running" })
      expect(merged?.observations.map(item => item.name)).toEqual(["agent.tool.call"])
      expect(d1.metrics.byOp.get("select_record")).toBe(1)
    }
    finally {
      d1.close()
    }
  })

  it("fences a stale owner whose claim was stolen mid-run even while the local lease is fresh", async () => {
    const d1 = createSqliteD1("stolen_")
    try {
      const storeA = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "stolen_" })
      const storeB = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "stolen_" })
      const invocations = defineAgentInvocations({ store: storeA })

      const journal = await bindAgentInvocations(invocations, { ...runtime(), run: { runId: "stolen-run" } }, { agentName: "worker", enforcement: "strict" })
      expect(journal?.claimStatus).toBe("owned")
      expect(await journal?.running()).toBe(true)
      expect(journal?.driverStarted()).toBe(true)

      expect(await storeB.claim(journal!.id, "owner-b", 30_000, { replaceExisting: true })).toBe(true)
      expect(await journal?.setRunMetadata({ origin: "stale-owner", runId: "stolen-run" })).toBe(false)
      expect(journal?.claimStatus).toBe("conflict")
      expect(journal?.abortSignal.aborted).toBe(true)

      await journal?.finish("completed")
      const saved = await storeB.get(journal!.id)
      expect(saved?.status).toBe("running")
      expect(saved?.origin).toBeUndefined()
      expect(await storeB.getClaimToken(journal!.id)).toBeDefined()
    }
    finally {
      d1.close()
    }
  })

  it("preserves AGENT_INVOCATION_CLAIM_CONFLICT exclusivity for duplicate inline channel items on D1", async () => {
    const d1 = createSqliteD1("dup_")
    try {
      const store = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "dup_" })
      const invocations = defineAgentInvocations({ store })
      const run = vi.fn(async () => {
        await new Promise(resolve => setTimeout(resolve, 25))
        return "labelled"
      })
      const channel = channelAdapter("gmail", {
        triggers: {
          received: defineChannelTrigger({
            input: v.object({ id: v.string() }),
            invoke: () => ({ input: { prompt: "label" } }),
          }),
        },
      })
      const agent = defineAgent({ channels: { gmail: channel }, driver: { run }, invocations, name: "dup-labeller", runtime: false })

      const [a, b] = await Promise.all([
        dispatchChannelItems(agent, runtime(), "gmail", [{ key: "same-msg", input: { id: "same-msg" } }], { trigger: "received" }),
        dispatchChannelItems(agent, runtime(), "gmail", [{ key: "same-msg", input: { id: "same-msg" } }], { trigger: "received" }),
      ])

      expect(run).toHaveBeenCalledOnce()
      expect(a.processed + b.processed).toBe(1)
      expect(a.skipped + b.skipped + a.failed + b.failed).toBe(1)

      const third = await dispatchChannelItems(agent, runtime(), "gmail", [{ key: "same-msg", input: { id: "same-msg" } }], { trigger: "received" })
      expect(third).toMatchObject({ failed: 0, processed: 0, skipped: 1 })
    }
    finally {
      d1.close()
    }
  })

  it("keeps the finish event when a full batch is in flight", async () => {
    const d1 = createSqliteD1("full_")
    let resume = () => {}
    const held = new Promise<void>((resolve) => { resume = resolve })
    try {
      const store = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "full_" })
      const invocations = defineAgentInvocations({ observations: { maxCount: 4 }, store })
      const journal = await bindAgentInvocations(invocations, { ...runtime(), run: { runId: "full-batch" } }, { agentName: "labeller" })
      expect(await journal?.running()).toBe(true)

      const update = store.update
      let batchSize = 0
      store.update = async (id, input, claimId) => {
        if (input.observations) {
          batchSize = input.observations.length
          await held
        }
        return update(id, input, claimId)
      }
      const log = journal!.context.traceLog!
      await Promise.all(Array.from({ length: 4 }, () => log.append({ name: "agent.tool.call", type: "run" })))
      await vi.waitFor(() => expect(batchSize).toBe(4))
      await log.append({ attributes: { "result.text": "done" }, name: "agent.invocation.finish", type: "run" })
      resume()
      await journal!.finish("completed")

      const saved = await store.get(journal!.id)
      expect(saved).toMatchObject({ observationsTruncated: true, status: "completed" })
      expect(saved?.observations).toHaveLength(4)
      expect(saved?.observations.some(item => item.name === "agent.invocation.finish")).toBe(true)
      expect(await store.getClaimToken(journal!.id)).toBeUndefined()
    }
    finally {
      resume()
      d1.close()
    }
  })

  it("recovers from a dropped D1 connection mid-observation flush and still commits terminal outcome", async () => {
    let failNextObservationBatch = false
    const d1 = createSqliteD1("drop_", {
      onBatch(sqls) {
        if (failNextObservationBatch && sqls.some(sql => /^UPDATE .*status = \?/i.test(sql.trim()))) {
          failNextObservationBatch = false
          throw new Error("D1 connection reset")
        }
      },
    })
    try {
      const store = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "drop_" })
      const invocations = defineAgentInvocations({ store })
      const journal = await bindAgentInvocations(invocations, { ...runtime(), run: { runId: "dropped-obs" } }, { agentName: "labeller" })
      expect(await journal?.running()).toBe(true)

      failNextObservationBatch = true
      await journal?.context.traceLog?.append({ name: "agent.tool.call", type: "run" })
      await new Promise(resolve => setTimeout(resolve, 20))
      await journal?.context.traceLog?.append({ attributes: { "result.text": "done" }, name: "agent.invocation.finish", type: "run" })
      await journal?.finish("completed")

      const saved = await invocations.getByRunId("dropped-obs", "labeller")
      expect(saved).toMatchObject({ status: "completed" })
      expect(saved?.observations.some(item => item.name === "agent.invocation.finish")).toBe(true)
      expect(await store.getClaimToken(saved!.id)).toBeUndefined()
    }
    finally {
      d1.close()
    }
  })

  it("indexes list({ conversation }) and isolates records across origins and agents", async () => {
    const sqlite = new DatabaseSync(":memory:")
    const tablePrefix = "conv_idx_"
    for (const ddl of d1AgentInvocationSchema({ tablePrefix })) sqlite.exec(ddl)
    try {
      const planWithAgent = sqlite.prepare(`EXPLAIN QUERY PLAN SELECT sequence, summary FROM ${tablePrefix}invocations WHERE agent_name = ? AND json_extract(summary, '$.threadId') = ? AND json_extract(summary, '$.origin') = ? ORDER BY sequence DESC LIMIT 51`)
        .all("support", "t-1", "telegram") as Array<{ detail: string }>
      const planNoAgent = sqlite.prepare(`EXPLAIN QUERY PLAN SELECT sequence, summary FROM ${tablePrefix}invocations WHERE json_extract(summary, '$.threadId') = ? AND json_extract(summary, '$.origin') = ? ORDER BY sequence DESC LIMIT 51`)
        .all("t-1", "telegram") as Array<{ detail: string }>
      expect(planWithAgent.some(row => row.detail.includes(`${tablePrefix}invocations_conversation`))).toBe(true)
      expect(planNoAgent.some(row => row.detail.includes(`${tablePrefix}invocations_conversation`))).toBe(true)
    }
    finally {
      sqlite.close()
    }

    const d1 = createSqliteD1("conv_iso_")
    try {
      const store = createD1AgentInvocationStore({ database: d1.db, maxAge: false, maxRecords: false, migrate: false, tablePrefix: "conv_iso_" })
      const timestamp = new Date().toISOString()
      await store.create({ agentName: "support", createdAt: timestamp, id: "a", observations: [], origin: "telegram", status: "completed", threadId: "shared-thread", traceId: "t-a", updatedAt: timestamp })
      await store.create({ agentName: "support", createdAt: timestamp, id: "b", observations: [], origin: "slack", status: "completed", threadId: "shared-thread", traceId: "t-b", updatedAt: timestamp })
      await store.create({ agentName: "sales", createdAt: timestamp, id: "c", observations: [], origin: "telegram", status: "completed", threadId: "shared-thread", traceId: "t-c", updatedAt: timestamp })

      expect((await store.list({ agentName: "support", conversation: { origin: "telegram", threadId: "shared-thread" } })).invocations.map(item => item.id)).toEqual(["a"])
      expect((await store.list({ conversation: { origin: "telegram", threadId: "shared-thread" } })).invocations.map(item => item.id)).toEqual(["c", "a"])
      expect((await store.list({ agentName: "support", conversation: { origin: "slack", threadId: "shared-thread" } })).invocations.map(item => item.id)).toEqual(["b"])
    }
    finally {
      d1.close()
    }
  })
})
