import { Miniflare } from "miniflare"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { bindAgentInvocations, defineAgentInvocations } from "../src/invocations.ts"
import { createD1AgentInvocationStore, d1AgentInvocationSchema } from "../src/invocations/d1.ts"

import type { AgentInvocationD1Database, AgentInvocationD1Result, AgentInvocationD1Statement, D1AgentInvocationStoreOptions } from "../src/invocations/d1.ts"
import type { AgentInvocationListOptions, AgentInvocationStoreCreateInput } from "../src/invocations.ts"

const timestamp = new Date().toISOString()
const invocation = (id: string, input: Partial<AgentInvocationStoreCreateInput> = {}): AgentInvocationStoreCreateInput => ({
  createdAt: timestamp,
  id,
  observations: [],
  status: "pending",
  traceId: `trace:${id}`,
  updatedAt: timestamp,
  ...input,
})
const observation = (id: number) => ({
  attributes: { "vitehub.observation.id": `event:${id}`, "capability.id": "search" },
  name: "agent.tool.call",
  sequence: id,
  timestamp,
  type: "run" as const,
})

describe("D1 Agent Invocation store", () => {
  let miniflare: Miniflare
  let database: AgentInvocationD1Database
  let tablePrefix: string
  let sequence = 0
  const store = (options: Partial<D1AgentInvocationStoreOptions> = {}) => createD1AgentInvocationStore({ database, migrate: false, tablePrefix, ...options })

  beforeAll(async () => {
    miniflare = new Miniflare({
      compatibilityDate: "2026-07-14",
      d1Databases: ["DB", "SECOND_DB"],
      modules: true,
      script: "export default { fetch() { return new Response('test') } }",
    })
    const d1: AgentInvocationD1Database = await miniflare.getD1Database("DB")
    const inFlightStatementProxies = new Set<AgentInvocationD1Statement[]>()
    database = {
      prepare: query => d1.prepare(query),
      async batch<T>(statements: AgentInvocationD1Statement[]) {
        inFlightStatementProxies.add(statements)
        try {
          return await d1.batch<T>(statements)
        }
        finally {
          inFlightStatementProxies.delete(statements)
        }
      },
    }
  })
  beforeEach(async () => {
    tablePrefix = `test_${++sequence}_`
    await database.batch(d1AgentInvocationSchema({ tablePrefix }).map(sql => database.prepare(sql)))
  })
  afterAll(async () => { await miniflare?.dispose() })

  it("preserves dictionary keys through create, read, and update", async () => {
    const journal = store()
    const fields = { constructor: "billing", prototype: "v2" }
    await journal.create(invocation("dictionary", {
      annotations: fields,
      error: { details: fields, message: "failed" },
      observations: [{ ...observation(1), attributes: fields }],
    }))
    await journal.update("dictionary", { status: "failed", timestamp })
    expect(await journal.get("dictionary")).toMatchObject({
      annotations: fields,
      error: { details: fields },
      observations: [{ attributes: fields }],
    })
    const row = await database.prepare(`SELECT record FROM ${tablePrefix}invocations WHERE id = ?`).bind("dictionary").all<{ record: string }>()
    expect(JSON.parse(row.results[0]!.record)).toMatchObject({ annotations: fields })
  })

  it("round-trips an undefined public payload and a native diagnostic error", async () => {
    const journal = store()
    await journal.create(invocation("native-error", {
      error: Object.assign(new Error("failed"), { cause: undefined }),
      observations: [{ ...observation(1), payload: { value: undefined, visibility: "public" } }],
      status: "failed",
    }))
    expect((await journal.list()).invocations[0]?.error?.message).toBe("failed")
    expect((await journal.get("native-error"))?.observations[0]?.payload).toStrictEqual({ value: undefined, visibility: "public" })
  })

  it("preserves and clears pending dispatch verification", async () => {
    const journal = store()
    await journal.create(invocation("pending-dispatch", { cancelWarningOwnerId: "original-owner", cancelWarningPending: true }))
    await journal.update("pending-dispatch", { cancelRequestedAt: timestamp, timestamp })
    expect(await journal.getSummary("pending-dispatch")).toMatchObject({ cancelRequestedAt: timestamp, cancelWarningOwnerId: "original-owner", cancelWarningPending: true })
    expect(await journal.claim("pending-dispatch", "owner", 30_000)).toBe(true)
    await journal.update("pending-dispatch", { cancelWarningOwnerId: "replacement-owner", cancelWarningPending: true, timestamp }, "owner")
    expect(await journal.getSummary("pending-dispatch")).toMatchObject({ cancelWarningOwnerId: "replacement-owner", cancelWarningPending: true })
    await journal.update("pending-dispatch", { cancelNotEnforcedBy: "run", cancelWarningPending: false, status: "running", timestamp }, "owner")
    expect(await journal.getSummary("pending-dispatch")).toMatchObject({ cancelNotEnforcedBy: "run", status: "running" })
    expect(await journal.getSummary("pending-dispatch")).not.toHaveProperty("cancelWarningPending")
    expect(await journal.getSummary("pending-dispatch")).not.toHaveProperty("cancelWarningOwnerId")
  })

  it("preserves direct D1 list diagnostic codes", async () => {
    const journal = store()
    await expect(journal.list({ limit: 0 })).rejects.toMatchObject({ code: "AGENT_R0919" })
    await expect(journal.list({ cursor: "01" })).rejects.toMatchObject({ code: "AGENT_R0920" })
    await expect(journal.list({ search: "x".repeat(257) })).rejects.toMatchObject({ code: "AGENT_R0921" })
    await expect(journal.list({ search: 1 } as unknown as AgentInvocationListOptions)).rejects.toMatchObject({ code: "AGENT_R0619" })
  })

  it("requires an explicit migration and resolves the request binding once per operation", async () => {
    const resolve = vi.fn(() => database)
    const journal = store({ database: resolve, migrate: false, tablePrefix: "unmigrated_" })
    expect(resolve).not.toHaveBeenCalled()
    await expect(journal.get("missing")).rejects.toThrow(/no such table/)
    await database.batch(d1AgentInvocationSchema({ tablePrefix: "unmigrated_" }).map(sql => database.prepare(sql)))
    await journal.create(invocation("one"))
    await journal.update("one", { status: "running", timestamp })
    expect(resolve).toHaveBeenCalledTimes(3)
    expect((await journal.get("one"))?.status).toBe("running")
  })

  it("creates its table once on first use and retries after a failed creation", async () => {
    let batches = 0
    let failures = 1
    const counted: AgentInvocationD1Database = {
      prepare: query => database.prepare(query),
      async batch(statements) {
        if (failures-- > 0) throw new Error("D1 unavailable")
        batches++
        return database.batch(statements)
      },
    }
    const journal = createD1AgentInvocationStore({ database: () => counted, tablePrefix: "first_use_" })
    await expect(journal.get("missing")).rejects.toThrow("D1 unavailable")
    expect(await journal.get("missing")).toBeUndefined()
    expect(batches).toBe(1)
    await journal.create(invocation("one"))
    expect(batches).toBe(2)
    const tables = await database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'first_use_invocations'").all()
    expect(tables.results).toHaveLength(1)
    await expect(createD1AgentInvocationStore({ database, tablePrefix: "first_use_" }).get("one")).resolves.toMatchObject({ id: "one" })
  })

  it("initializes each request-resolved binding independently", async () => {
    const second = await miniflare.getD1Database("SECOND_DB")
    const bindings = [database, second]
    let next = 0
    const journal = createD1AgentInvocationStore({
      database: () => bindings[next++ % bindings.length]!,
      tablePrefix: "per_binding_",
    })
    await journal.get("first")
    await journal.get("second")
    await journal.create(invocation("first"))
    await journal.create(invocation("second"))
    expect(await journal.get("first")).toMatchObject({ id: "first" })
    expect(await journal.get("second")).toMatchObject({ id: "second" })
  })

  it("runs the Agent journal lifecycle through a request-resolved D1 store", async () => {
    const persisted = store({ database: () => database })
    const invocations = defineAgentInvocations({ store: persisted })
    const journal = await bindAgentInvocations(invocations, {
      memo: vi.fn(),
      run: { runId: "telegram:meal" },
      runtime: "unknown",
      waitUntil: vi.fn(),
    }, { agentName: "calories" })
    expect(journal).toBeDefined()
    if (!journal) throw new Error("Expected a configured journal")
    try {
      await journal.running()
      await journal.context.traceLog?.append({ attributes: { "capability.id": "meals" }, name: "agent.tool.call", type: "run" })
    }
    finally {
      await journal.finish("completed")
    }
    const result = await invocations.getByRunId("telegram:meal", "calories")
    expect(result).toMatchObject({ agentName: "calories", capabilityIds: ["meals"], status: "completed" })
    expect(result?.observations.some(event => event.name === "agent.tool.call")).toBe(true)
    expect(await persisted.getClaimToken(result!.id)).toBeUndefined()
    expect((await invocations.list({ agentName: "calories" })).invocations).toHaveLength(1)
  })

  it("creates once across independent stores and retains the same cursor after reopening", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => store().create(invocation("one"))))
    expect(results.filter(result => result.created)).toHaveLength(1)
    expect(new Set(results.map(result => result.record.cursor)).size).toBe(1)
    expect(await store().get("one")).toEqual(results[0]!.record)
    expect(await store().create(invocation("one", { agentName: "changed" }))).toEqual({ created: false, record: results[0]!.record })
  })

  it("stores bigint trace attributes without losing the journal", async () => {
    const journal = store()
    await journal.create(invocation("one", { observations: [{ ...observation(1), attributes: { value: 42n } }] }))
    expect((await journal.get("one"))?.observations[0]?.attributes?.value).toBe("42")
  })

  it("persists session titles in records, summaries and search", async () => {
    const journal = store()
    await journal.create(invocation("one"))
    await journal.update("one", {
      observation: { ...observation(1), name: "agent.title.recorded", attributes: { "vitehub.session.title": "Meal review" } },
      timestamp,
    })
    expect((await journal.get("one"))?.title).toBe("Meal review")
    expect((await journal.getSummary("one"))?.title).toBe("Meal review")
    expect((await journal.list({ search: "Meal review" })).invocations.map(item => item.id)).toEqual(["one"])
  })

  it("uses one claim winner, refreshes tokens, checks takeover tokens and releases only the owner", async () => {
    const journal = store()
    await journal.create(invocation("one"))
    const claims = await Promise.all([store().claim("one", "a", 30_000), store().claim("one", "b", 30_000)])
    expect(claims.filter(Boolean)).toHaveLength(1)
    const owner = claims[0] ? "a" : "b"
    const token = await journal.getClaimToken("one")
    expect(await journal.claim("one", owner, 30_000)).toBe(true)
    expect(await journal.getClaimToken("one")).not.toBe(token)
    expect(await journal.claim("one", "new", 30_000, { replaceClaimToken: token })).toBe(false)
    await journal.release("one", "wrong")
    expect(await journal.claim("one", "new", 30_000)).toBe(false)
    expect(await journal.claim("one", "new", 30_000, { replaceClaimToken: await journal.getClaimToken("one") })).toBe(true)
    expect(await journal.update("one", { status: "failed", timestamp }, owner)).toBeUndefined()
    await journal.release("one", "new")
    expect(await journal.getClaimToken("one")).toBeUndefined()
    expect(await journal.claim("missing", "new", 30_000)).toBe(false)
  })

  it("rotates only expected claim generations and ignores stale releases", async () => {
    const journal = store()
    await journal.create(invocation("one"))
    expect(await journal.claim("one", "first", 30_000)).toBe(true)
    expect(await journal.claim("one", "second", 30_000, { expectedClaimIds: ["first"] })).toBe(true)
    const token = await journal.getClaimToken("one")
    await journal.release("one", "first")
    expect(await journal.getClaimToken("one")).toBe(token)
    expect(await journal.claim("one", "late-first", 30_000, { expectedClaimIds: ["first"] })).toBe(false)
    await database.prepare(`UPDATE ${tablePrefix}invocations SET claim_expires_at = 0 WHERE id = ?`).bind("one").all()
    expect(await journal.claim("one", "foreign", 30_000, { expectedClaimIds: ["foreign"] })).toBe(false)
    expect(await journal.claim("one", "third", 30_000, { expectedClaimIds: ["second"] })).toBe(true)
    await journal.release("one", "third")
    expect(await journal.claim("one", "unclaimed", 30_000, { expectedClaimIds: [] })).toBe(true)
  })

  it("takes over expired leases and supports explicit forced takeover", async () => {
    const journal = store()
    await journal.create(invocation("one"))
    await journal.claim("one", "old", 30_000)
    await database.prepare(`UPDATE ${tablePrefix}invocations SET claim_expires_at = 0 WHERE id = ?`).bind("one").all()
    expect(await journal.claim("one", "new", 30_000)).toBe(true)
    expect(await journal.claim("one", "forced", 30_000, { replaceExisting: true })).toBe(true)
  })

  it("preserves concurrent observations and retry identity across independent stores", async () => {
    await store().create(invocation("one"))
    await Promise.all(Array.from({ length: 4 }, (_, id) => store().update("one", { observation: observation(id), timestamp })))
    await store().update("one", { observation: observation(3), timestamp })
    const result = await store().get("one")
    expect(result?.observations.map(event => event.sequence)).toEqual(Array.from({ length: 4 }, (_, id) => id))
    expect(result?.capabilityIds).toEqual(["search"])
  })

  it("persists claimed run metadata in D1 and fences a stale metadata writer", async () => {
    const journal = store()
    await journal.create(invocation("metadata", { channelId: "host-channel", origin: "dev", threadId: "host-thread" }))
    expect(await journal.claim("metadata", "owner", 30000)).toBe(true)
    const metadata = { workflow: { name: "native", provider: "vercel", id: "physical-id" }, annotations: { trigger: "history" }, channelId: "mailbox", origin: "history-trigger", threadId: "message-thread", timestamp }
    expect(await journal.update("metadata", metadata, "stale-owner")).toBeUndefined()
    expect(await journal.getSummary("metadata")).toMatchObject({ channelId: "host-channel", origin: "dev", threadId: "host-thread" })
    expect((await journal.getSummary("metadata"))?.workflow).toBeUndefined()
    expect(await journal.update("metadata", metadata, "owner")).toMatchObject({ workflow: metadata.workflow, annotations: metadata.annotations, channelId: metadata.channelId, origin: metadata.origin, threadId: metadata.threadId })
    expect(await journal.getSummary("metadata")).toMatchObject({ workflow: metadata.workflow, annotations: metadata.annotations, channelId: metadata.channelId, origin: metadata.origin, threadId: metadata.threadId })
  })

  it("fences an update when ownership changes between its read and write", async () => {
    const journal = store()
    await journal.create(invocation("one"))
    await journal.claim("one", "old", 30_000)
    let takeover = true
    const interrupted: AgentInvocationD1Database = {
      prepare: query => database.prepare(query),
      async batch(statements) {
        if (takeover) {
          takeover = false
          await journal.claim("one", "new", 30_000, { replaceExisting: true })
        }
        return database.batch(statements)
      },
    }
    expect(await store({ database: interrupted }).update("one", { status: "failed", timestamp }, "old")).toBeUndefined()
    expect((await journal.get("one"))?.status).toBe("pending")
  })

  it("does not update a replacement record after retention removes the original", async () => {
    const journal = store({ maxRecords: 1 })
    await journal.create(invocation("one"))
    await journal.create(invocation("keeper", { status: "completed" }))
    let replace = true
    const interrupted: AgentInvocationD1Database = {
      prepare: query => database.prepare(query),
      async batch(statements) {
        if (replace) {
          replace = false
          await journal.update("one", { status: "completed", timestamp })
          expect(await journal.get("one")).toBeUndefined()
          await journal.create(invocation("one", { agentName: "replacement" }))
        }
        return database.batch(statements)
      },
    }
    expect(await store({ database: interrupted }).update("one", { status: "failed", timestamp })).toBeUndefined()
    expect(await journal.get("one")).toMatchObject({ agentName: "replacement", status: "pending" })
  })

  it("fails visibly after bounded contention", async () => {
    const journal = store()
    await journal.create(invocation("one"))
    let attempts = 0
    const wrapStatement = (query: string, statement: ReturnType<AgentInvocationD1Database["prepare"]>): ReturnType<AgentInvocationD1Database["prepare"]> => ({
      bind: (...values) => wrapStatement(query, statement.bind(...values)),
      async all<T>() {
        if (/^UPDATE .*status = \?/i.test(query.trim())) {
          attempts++
          await journal.claim("one", "owner", 30_000)
        }
        return statement.all<T>()
      },
    })
    const contended: AgentInvocationD1Database = {
      prepare: query => wrapStatement(query, database.prepare(query)),
      async batch(statements) {
        attempts++
        await journal.claim("one", "owner", 30_000)
        return database.batch(statements)
      },
    }
    await expect(store({ database: contended }).update("one", { status: "running", timestamp })).rejects.toThrow(/32 concurrent write retries/)
    expect(attempts).toBe(32)
    expect((await journal.get("one"))?.status).toBe("pending")
  }, 30_000)

  it("rolls back record updates if a batch statement fails", async () => {
    await store().create(invocation("one"))
    const failing: AgentInvocationD1Database = {
      prepare: query => database.prepare(query),
      batch: statements => database.batch([...statements, database.prepare("INSERT INTO missing_table VALUES (1)")]),
    }
    await expect(store({ database: failing }).update("one", { status: "completed", timestamp })).rejects.toThrow()
    expect((await store().get("one"))?.status).toBe("pending")
  })

  it.each([" ", "\t", "\n", "\u00a0", "\u000b\u000c\r\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"])("pages summaries and filters Agent, Capability, status and literal search with whitespace %j", async (whitespace) => {
    const journal = store()
    await journal.create(invocation("one", { agentName: "alpha", annotations: { label: "100%_done", triggeredBy: `${whitespace}Ferdinand${whitespace}` }, observations: [observation(1)] }))
    await journal.create(invocation("two", { agentName: "beta", annotations: { triggeredBy: "Maxi" }, capabilityIds: ["files"] }))
    await journal.create(invocation("three", { agentName: "alpha" }))
    const first = await journal.list({ limit: 2 })
    expect(first.invocations.map(item => item.id)).toEqual(["three", "two"])
    expect(first.invocations.every(item => !("observations" in item))).toBe(true)
    expect((await journal.list({ cursor: first.cursor, limit: 2 })).invocations.map(item => item.id)).toEqual(["one"])
    expect((await journal.list({ agentName: "alpha", capabilityId: "search", status: "pending", search: "100%_done" })).invocations.map(item => item.id)).toEqual(["one"])
    expect((await journal.list({ agentName: "alpha", capabilityId: "search", triggeredBy: "Ferdinand" })).invocations.map(item => item.id)).toEqual(["one"])
    expect((await journal.list({ triggeredBy: "ferdinand" })).invocations).toEqual([])
    expect(await journal.listAgentNames?.()).toEqual(["alpha", "beta"])
    expect(await journal.listCapabilityIds?.()).toEqual(["files", "search"])
    expect(await journal.listCapabilityIds?.("alpha")).toEqual(["search"])
    expect(await journal.listTriggeredBy?.()).toEqual([`${whitespace}Ferdinand${whitespace}`, "Maxi"].sort())
    expect(await journal.listTriggeredBy?.("alpha")).toEqual([`${whitespace}Ferdinand${whitespace}`])
    expect(await journal.getSummary("one")).not.toHaveProperty("observations")
    expect(await journal.list({ status: [] })).toEqual({ invocations: [] })
  })

  it.each([123, true, false, null])("ignores non-string triggering-person annotations %j", async (triggeredBy) => {
    const journal = store()
    const filter = triggeredBy === true ? "1" : triggeredBy === false ? "0" : String(triggeredBy)
    await journal.create(invocation("scalar", { annotations: { triggeredBy } }))
    await journal.create(invocation("text", { annotations: { triggeredBy: filter } }))
    expect((await journal.list({ triggeredBy: filter })).invocations.map(item => item.id)).toEqual(["text"])
  })

  it("prunes terminal records and their claims while retaining active records", async () => {
    const journal = store({ maxRecords: 1, maxAge: false })
    await journal.create(invocation("active", { updatedAt: "2000-01-01T00:00:00.000Z" }))
    await journal.claim("active", "owner", 30_000)
    await journal.create(invocation("old"))
    await journal.claim("old", "owner", 30_000)
    await journal.update("old", { status: "completed", timestamp }, "owner")
    await journal.create(invocation("new", { status: "completed" }))
    expect(await journal.get("old")).toBeUndefined()
    expect(await journal.getClaimToken("old")).toBeUndefined()
    expect(await journal.get("active")).toBeDefined()
    expect(await journal.getClaimToken("active")).toBeDefined()
    expect(await journal.get("new")).toBeDefined()
  })

  it("applies age retention and permits both retention limits to be disabled", async () => {
    await store({ maxAge: false, maxRecords: false }).create(invocation("old", { status: "completed", updatedAt: "2000-01-01T00:00:00.000Z" }))
    expect(await store().get("old")).toBeDefined()
    await store().create(invocation("new"))
    expect(await store().get("old")).toBeUndefined()
  })

  it("caps long content journals to the D1 row budget and persists their terminal outcome", async () => {
    const persistence = store()
    const failures: unknown[] = []
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxBytes: 16 * 1024 * 1024, maxStringLength: 1024 * 1024, flushTimeoutMs: 10_000 },
      store: {
        ...persistence,
        async update(id, input, claimId) {
          try { return await persistence.update(id, input, claimId) }
          catch (error) { failures.push(error); throw error }
        },
      },
    })
    const journal = await bindAgentInvocations(invocations, {
      memo: vi.fn(), run: { runId: "large-content" }, runtime: "unknown", waitUntil: vi.fn(),
    })
    if (!journal) throw new Error("Expected a configured journal")
    try {
      await journal.running()
      for (let index = 0; index < 4; index++) {
        await journal.context.traceLog!.append({
          name: "tool.output", type: "run", attributes: { "tool.output": "x".repeat(700_000), index },
        })
      }
      await journal.context.traceLog!.append({ name: "agent.invocation.finish", type: "run" })
    }
    finally { await journal.finish("completed") }
    await vi.waitFor(async () => {
      expect((await invocations.getByRunId("large-content"))?.status).toBe("completed")
    }, { timeout: 15_000 })
    expect(failures).toEqual([])
    const saved = await invocations.getByRunId("large-content")
    expect(saved).toMatchObject({ status: "completed", observationsTruncated: true, observationLimits: { maxBytes: 1_000_000 } })
    expect(saved?.observations.some(event => event.name === "agent.invocation.finish")).toBe(true)
    expect(new TextEncoder().encode(JSON.stringify(saved?.observations)).byteLength).toBeLessThanOrEqual(1_000_000)
    const result = await database.prepare(`SELECT length(CAST(record AS BLOB)) + length(CAST(summary AS BLOB)) + length(CAST(search AS BLOB)) AS bytes FROM ${tablePrefix}invocations WHERE id = ?`).bind(saved!.id).all<{ bytes: number }>()
    expect(result.results[0]!.bytes).toBeLessThanOrEqual(1_900_000)
  }, 30_000)

  it("checks duplicated metadata before writing and keeps terminal status when observations must be removed", async () => {
    const journal = store()
    await journal.create(invocation("large-metadata", {
      annotations: { label: "m".repeat(600_000) },
      observationLimits: { maxBytes: 16 * 1024 * 1024, maxStringLength: 1024 * 1024, maxCount: 256, flushTimeoutMs: 1000 },
    }))
    const saved = await journal.update("large-metadata", {
      timestamp, status: "failed",
      observation: { ...observation(1), name: "agent.invocation.finish", attributes: { "result.text": "x".repeat(800_000) } },
    })
    expect(saved).toMatchObject({ status: "failed", observationsTruncated: true })
    expect(saved?.observations).toEqual([])
    expect(saved?.annotations?.label).toHaveLength(600_000)
    await expect(journal.create(invocation("oversize", { annotations: { label: "m".repeat(1_000_000) } }))).rejects.toThrow(/metadata exceeds the row byte limit/)
    expect(await journal.get("oversize")).toBeUndefined()
  }, 15_000)

  it("appends concurrent evidence without taking the live Agent claim", async () => {
    const journal = store()
    await journal.create(invocation("appends"))
    await journal.claim("appends", "live-owner", 30_000)
    const claim = await journal.getClaimToken("appends")
    const access = () => defineAgentInvocations({ store: store(), storeTimeoutMs: 10_000 })
    await Promise.all(Array.from({ length: 4 }, (_, index) => access().appendObservation(
      "appends", { name: "report.delivered", type: "run", timestamp }, { id: `report:${index}` },
    )))
    const saved = await access().appendObservation("appends", { name: "retry", type: "run", timestamp }, { id: "report:0" })
    expect(saved?.observations).toHaveLength(4)
    expect(new Set(saved?.observations.map(event => event.sequence)).size).toBe(4)
    expect(await journal.getClaimToken("appends")).toBe(claim)
  }, 15_000)

  it("rejects full-row append overflow without mutation and keeps accepted appends during later pruning", async () => {
    const journal = store()
    await journal.create(invocation("row-appends", {
      annotations: { label: "m".repeat(600_000) },
      observationLimits: { maxBytes: 1_000_000, maxStringLength: 1024 * 1024, maxCount: 256, flushTimeoutMs: 1000 },
      observations: [{ ...observation(1), attributes: { "tool.output": "x".repeat(100_000) } }],
    }))
    const before = await journal.get("row-appends")
    const access = defineAgentInvocations({ content: "content", store: journal })
    await expect(access.appendObservation("row-appends", {
      name: "report.delivered", type: "run", timestamp, attributes: { "message.content": "y".repeat(700_000) },
    }, { id: "too-large" })).rejects.toThrow("row byte capacity reached")
    expect(await journal.get("row-appends")).toEqual(before)
    const appended = await access.appendObservation("row-appends", { name: "report.pending", type: "run", timestamp }, { id: "accepted" })
    const accepted = appended?.observations.find(event => event.attributes?.["vitehub.observation.id"] === "accepted")
    const saved = await journal.update("row-appends", {
      timestamp, status: "completed",
      observation: { ...observation(3), name: "agent.invocation.finish", attributes: { "result.text": "z".repeat(800_000) } },
    })
    expect(saved).toMatchObject({ status: "completed", observationsTruncated: true })
    expect(saved?.observations).toEqual([accepted])
  }, 20_000)

  it("deletes terminal records and prunes by cutoff or configured retention", async () => {
    const day = 24 * 60 * 60 * 1000
    const ago = (milliseconds: number) => new Date(Date.now() - milliseconds).toISOString()
    const unbounded = store({ maxAge: false, maxRecords: false })
    await unbounded.create(invocation("old-completed", { status: "completed", updatedAt: ago(40 * day) }))
    await unbounded.create(invocation("old-failed", { status: "failed", updatedAt: ago(35 * day) }))
    await unbounded.create(invocation("old-running", { status: "running", updatedAt: ago(40 * day) }))
    await unbounded.create(invocation("recent", { status: "cancelled", updatedAt: ago(day) }))
    const invocations = defineAgentInvocations({ store: unbounded })

    await expect(invocations.delete("old-running")).resolves.toBe("not-terminal")
    await expect(invocations.delete("missing")).resolves.toBe("not-found")
    expect(await invocations.prune({ dryRun: true, olderThanMs: 36 * day })).toEqual({ dryRun: true, ids: ["old-completed"] })
    expect(await invocations.prune({ olderThanMs: 36 * day })).toEqual({ dryRun: false, ids: ["old-completed"] })
    await expect(invocations.prune()).resolves.toEqual({ dryRun: false, ids: [] })
    expect(await defineAgentInvocations({ store: store({ maxAge: 30 * day, maxRecords: false }) }).prune()).toEqual({ dryRun: false, ids: ["old-failed"] })
    await expect(invocations.delete("recent")).resolves.toBe("deleted")
    expect((await invocations.list()).invocations.map(record => record.id)).toEqual(["old-running"])
  })

  it("deletes the records of one user with their steps and superseded claims", async () => {
    const journal = store({ maxAge: false, maxRecords: false })
    for (const [id, authUserId] of [["mine", "user-1"], ["other", "user-2"]] as const) {
      await journal.create(invocation(id, { authUserId, status: "running" }))
      await journal.claim(id, "first", 30_000)
      await journal.claim(id, "second", 30_000, { expectedClaimIds: ["first"] })
      expect(await journal.putStep(id, "second", { key: "step", value: "1" })).toBe(true)
    }
    const count = async (suffix: string, id: string) => (await database.prepare(`SELECT COUNT(*) AS count FROM ${tablePrefix}invocations_${suffix} WHERE id = ?`).bind(id).all<{ count: number }>()).results[0]?.count
    expect(await count("superseded_claims", "mine")).toBe(1)

    expect(await journal.deleteUser("user-1")).toEqual(["mine"])
    expect(await journal.deleteUser("user-1")).toEqual([])
    expect(await journal.get("mine")).toBeUndefined()
    expect([await count("steps", "mine"), await count("superseded_claims", "mine")]).toEqual([0, 0])
    expect([await count("steps", "other"), await count("superseded_claims", "other")]).toEqual([1, 1])
    expect(await journal.getSteps("other")).toEqual([{ key: "step", value: "1" }])
  })

  it("bounds the rows that retention reads in a full journal", async () => {
    const d1 = await miniflare.getD1Database("DB")
    type Statement = ReturnType<typeof d1.prepare>
    let rowsRead = 0
    const read = <T>(result: AgentInvocationD1Result<T>) => {
      rowsRead += Number(Reflect.get(result.meta, "rows_read"))
      return result
    }
    const statements = new WeakMap<AgentInvocationD1Statement, Statement>()
    const wrap = (statement: Statement): AgentInvocationD1Statement => {
      const wrapped: AgentInvocationD1Statement = {
        bind: (...values) => wrap(statement.bind(...values)),
        all: async <T>() => read(await statement.all<T>()),
      }
      statements.set(wrapped, statement)
      return wrapped
    }
    const measured: AgentInvocationD1Database = {
      prepare: query => wrap(d1.prepare(query)),
      batch: async <T>(batch: AgentInvocationD1Statement[]) => (await d1.batch<T>(batch.map(statement => statements.get(statement)!))).map(read),
    }
    const readsOf = async (operation: () => unknown) => {
      rowsRead = 0
      await operation()
      return rowsRead
    }
    const table = `${tablePrefix}invocations`
    const day = 24 * 60 * 60 * 1000
    const terminalCount = async () => (await d1.prepare(`SELECT count(*) AS count FROM ${table} WHERE status IN ('completed', 'failed', 'cancelled')`).first<{ count: number }>())?.count
    await d1.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10120)
      INSERT INTO ${table} (id, status, agent_name, search, summary, updated_at, record)
      SELECT 'seed-' || i, CASE WHEN i % 200 = 0 THEN 'running' WHEN i % 3 = 0 THEN 'failed' ELSE 'completed' END, 'seed', '', '{}',
        CASE WHEN i <= 20 THEN ? ELSE ? END, '{}' FROM n`).bind(new Date(Date.now() - 40 * day).toISOString(), timestamp).run()
    await d1.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)
      INSERT INTO ${table} (id, status, agent_name, search, summary, updated_at, record)
      SELECT 'active-' || i, CASE WHEN i % 2 = 0 THEN 'running' ELSE 'pending' END, 'seed', '', '{}', ?, '{}' FROM n`).bind(timestamp).run()
    const journal = store({ database: measured })
    const invocations = defineAgentInvocations({ store: journal, storeTimeoutMs: 30_000 })
    const random = vi.spyOn(Math, "random")
    try {
      random.mockReturnValue(0.99)
      expect(await readsOf(() => journal.create(invocation("run")))).toBeLessThan(200)
      expect(await terminalCount()).toBe(10_050)
      expect(await readsOf(() => journal.update("run", { status: "completed", timestamp }))).toBeLessThan(100)
      expect(await terminalCount()).toBe(10_051)

      random.mockReturnValue(0)
      expect(await readsOf(() => journal.create(invocation("sampled")))).toBeLessThan(10_500)
      expect(await terminalCount()).toBe(10_000)
      expect(await journal.get("run")).toMatchObject({ status: "completed" })
      expect(await d1.prepare(`SELECT count(*) AS count FROM ${table} WHERE status IN ('pending', 'running')`).first("count")).toBe(20_051)

      await journal.create(invocation("overflow", { status: "completed" }))
      expect(await terminalCount()).toBe(10_000)
      expect(await readsOf(() => invocations.prune({ dryRun: true }))).toBeLessThan(10_500)
      expect(await readsOf(() => invocations.prune())).toBeLessThan(10_500)
      expect(await readsOf(() => invocations.prune({ olderThanMs: 30 * day }))).toBeLessThan(100)

      await d1.prepare(`DELETE FROM ${table} WHERE status IN ('completed', 'failed', 'cancelled') AND id != 'run'`).run()
      expect(await terminalCount()).toBe(1)
      expect(await readsOf(() => journal.create(invocation("below-limit")))).toBeLessThan(100)
      expect(await readsOf(() => invocations.prune({ dryRun: true }))).toBeLessThan(100)
      expect(await readsOf(() => invocations.prune())).toBeLessThan(100)
      expect(await journal.get("run")).toMatchObject({ status: "completed" })
    }
    finally { random.mockRestore() }
  }, 30_000)

  it("validates table identifiers, retention, paging and leases", async () => {
    expect(() => d1AgentInvocationSchema({ tablePrefix: "unsafe;" })).toThrow(/identifier/)
    expect(() => store({ maxRecords: 0 })).toThrow(/maxRecords must be a positive safe integer/)
    expect(() => store({ maxAge: Infinity })).toThrow(/maxAge must be a positive duration/)
    for (const limit of ["maxAge", "maxRecords"] as const) {
      const options: Partial<D1AgentInvocationStoreOptions> = {}
      Reflect.set(options, limit, null)
      expect(() => store(options)).toThrow(new RegExp(`${limit} must be a positive`))
    }
    for (const maxSize of [1024, "500MB", "30%"]) {
      const options: Partial<D1AgentInvocationStoreOptions> = {}
      Reflect.set(options, "maxSize", maxSize)
      expect(() => store(options)).toThrow("D1 Agent Invocation stores do not support maxSize. Use maxRecords or maxAge.")
    }
    expect(() => store({ maxAge: "30d", maxSize: false })).not.toThrow()
    await expect(store().list({ cursor: "01" })).rejects.toThrow(/cursor/)
    await expect(store().list({ limit: 0 })).rejects.toThrow(/limit/)
    await expect(store().list({ search: "x".repeat(257) })).rejects.toThrow(/search/)
    await expect(store().claim("one", "owner", 0)).rejects.toThrow(/leaseMs/)
    await expect(store().claim("one", "x".repeat(513), 30_000)).rejects.toThrow(/claimId/)
  })
})
