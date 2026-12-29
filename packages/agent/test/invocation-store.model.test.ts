import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import fc from "fast-check"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { defineDatabase } from "../../database/src/definition.ts"
import { withDevPglite } from "../../database/src/runtime/pglite.ts"
import { createPostgresDatabase } from "../../database/src/runtime/postgres.ts"
import { propertyRuns } from "../../internal/test-utils/property.ts"
import { AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE, createMemoryAgentInvocationStore, terminalStatus } from "../src/invocations.ts"
import { createD1AgentInvocationStore, d1AgentInvocationSchema } from "../src/invocations/d1.ts"
import { agentInvocationPostgresClient } from "../src/invocations/postgres-clients.ts"
import { createPostgresAgentInvocationStore } from "../src/invocations/postgres-store.ts"
import { postgresAgentInvocationTableNames } from "../src/invocations/postgres-table-names.ts"
import { postgresAgentInvocationTables } from "../src/invocations/postgres.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { ingestOtlpTraces } from "../src/otlp/ingest.ts"

import type { AgentInvocationRecord, AgentInvocationRecordStatus, AgentInvocationStore, AgentInvocationStoreUpdateInput } from "../src/invocations.ts"
import type { AgentInvocationD1Database } from "../src/invocations/d1.ts"
import type { AgentInvocationPostgresClient } from "../src/invocations/postgres-store.ts"

type Status = AgentInvocationRecordStatus
type Id = typeof ids[number]
type Owner = typeof owners[number]
type Store = AgentInvocationStore

const ids = ["a", "b", "c"] as const
const owners = ["w1", "w2"] as const
const endFields = { cancelled: "cancelledAt", completed: "completedAt", failed: "failedAt" } as const
const setOnceFields = ["createdAt", "startedAt", "completedAt", "cancelledAt", "cancelRequestedAt"] as const
const base = Date.UTC(2026, 0, 1)

type Command =
  | { kind: "create", id: Id, status: "pending" | "running" | "completed" }
  | { kind: "update", id: Id, owner?: Owner, status?: Status, retryPending?: boolean, failure: boolean, cancel: boolean, reopen?: true | "retry-pending" }
  | { kind: "append", id: Id, observation: number }
  | { kind: "claim", id: Id, owner: Owner, mode: "plain" | "replace" | "expected" }
  | { kind: "release", id: Id, owner: Owner }
  | { kind: "delete", id: Id }
  | { kind: "prune", age: number }
  | { kind: "list", status?: Status[], limit: number }
  | { kind: "race", id: Id, first: Status, second: Status | "append" }

const id = fc.constantFrom<Id>("a", "a", "b", "c")
const owner = fc.constantFrom(...owners)
const writtenStatus = fc.constantFrom<Status>("running", "completed", "failed", "failed", "cancelled")
const terminal = fc.constantFrom<Status>("completed", "failed", "cancelled")

const invocationCommand: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("create"), id, status: fc.constantFrom("pending", "pending", "running", "completed") }), weight: 4 },
  {
    arbitrary: fc.record({
      kind: fc.constant("update"),
      id,
      owner: fc.option(owner, { nil: undefined }),
      status: fc.option(writtenStatus, { nil: undefined }),
      retryPending: fc.option(fc.boolean(), { nil: undefined }),
      failure: fc.boolean(),
      cancel: fc.boolean(),
      reopen: fc.option(fc.constantFrom<true | "retry-pending">(true, "retry-pending"), { freq: 4, nil: undefined }),
    }, { requiredKeys: ["kind", "id", "failure", "cancel"] }),
    weight: 8,
  },
  { arbitrary: fc.record({ kind: fc.constant("append"), id, observation: fc.nat({ max: 3 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("claim"), id, owner, mode: fc.constantFrom("plain", "replace", "expected") }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("release"), id, owner }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("delete"), id }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("prune"), age: fc.nat({ max: 6 }) }), weight: 1 },
  {
    arbitrary: fc.record({
      kind: fc.constant("list"),
      status: fc.option(fc.subarray<Status>(["pending", "running", "completed", "failed", "cancelled"]), { nil: undefined }),
      limit: fc.integer({ min: 1, max: 3 }),
    }, { requiredKeys: ["kind", "limit"] }),
    weight: 2,
  },
  { arbitrary: fc.record({ kind: fc.constant("race"), id, first: terminal, second: fc.oneof(terminal, fc.constant("append" as const)) }), weight: 2 },
)

const invocationCommands: fc.Arbitrary<Command[]> = fc.array(invocationCommand, { maxLength: 40, size: "medium" })

const at = (step: number) => new Date(base + step * 1000).toISOString()

function observation(index: number, timestamp: string) {
  return { attributes: { "vitehub.observation.id": `o${index}` }, name: "agent.tool.call", timestamp, type: "run" as const }
}

function updateInput(step: Extract<Command, { kind: "update" }>, timestamp: string): AgentInvocationStoreUpdateInput {
  return {
    ...(step.status ? { status: step.status } : {}),
    ...(step.retryPending === undefined ? {} : { retryPending: step.retryPending }),
    ...(step.failure ? { error: { message: "boom", name: "Error" } } : {}),
    ...(step.cancel ? { cancelRequestedAt: timestamp } : {}),
    ...(step.reopen ? { reopen: step.reopen } : {}),
    timestamp,
  }
}

interface ModelRecord {
  cancelRequested: boolean
  observations: string[]
  order: number
  retryPending: boolean
  status: Status
  updatedAt: number
}

interface Model {
  claims: Map<Id, Owner>
  created: number
  records: Map<Id, ModelRecord>
  superseded: Map<Id, Set<Owner>>
}

function modelUpdate(model: Model, target: Id, input: AgentInvocationStoreUpdateInput, step: number, claimant?: Owner): ModelRecord | undefined {
  const record = model.records.get(target)
  if (!record || (claimant && model.claims.get(target) !== claimant)) return undefined
  const touch = () => { record.updatedAt = Math.max(record.updatedAt, step) }
  if (input.appendObservation) {
    const identity = String(input.appendObservation.attributes?.["vitehub.observation.id"])
    if (!record.observations.includes(identity)) {
      record.observations.push(identity)
      touch()
    }
    return record
  }
  if (input.cancelRequestedAt && record.status === "failed" && record.retryPending) {
    Object.assign(record, { cancelRequested: true, retryPending: false, status: "cancelled" })
    touch()
    return record
  }
  if (input.reopen) {
    if (record.status === "failed" && (input.reopen === true || record.retryPending)) {
      Object.assign(record, { retryPending: false, status: "pending" })
      touch()
    }
    return record
  }
  if (terminalStatus(record.status)) return record
  if (input.cancelRequestedAt) record.cancelRequested = true
  if (input.status) record.status = input.status
  if (input.retryPending && record.status === "failed") record.retryPending = true
  else if (input.status || input.retryPending !== undefined) record.retryPending = false
  touch()
  return record
}

function modelClaim(model: Model, target: Id, claimant: Owner, mode: Extract<Command, { kind: "claim" }>["mode"]): boolean {
  const superseded = model.superseded.get(target) ?? new Set()
  if (!model.records.has(target) || superseded.has(claimant)) return false
  const holder = model.claims.get(target)
  const other = owners.find(name => name !== claimant)
  const granted = mode === "replace" || !holder || (mode === "plain" ? holder === claimant : holder === other)
  if (!granted) return false
  if (holder && holder !== claimant) model.superseded.set(target, superseded.add(holder))
  model.claims.set(target, claimant)
  return true
}

function expectedList(model: Model, statuses?: readonly Status[]): Id[] {
  return [...model.records.entries()]
    .filter(([, record]) => !statuses || statuses.includes(record.status))
    .sort(([, left], [, right]) => right.order - left.order)
    .map(([name]) => name)
}

function withoutCursor(record: AgentInvocationRecord | undefined) {
  if (!record) return null
  const { cursor: _cursor, observationLimits: _limits, ...rest } = record
  return rest
}

async function listAll(store: Store, statuses: Status[] | undefined, limit: number): Promise<{ ids: string[], cursors: number[] }> {
  const listed: string[] = []
  const cursors: number[] = []
  let cursor: string | undefined
  for (let page = 0; page < 10; page++) {
    const result = await store.list({ ...(statuses ? { status: statuses } : {}), ...(cursor ? { cursor } : {}), limit })
    for (const summary of result.invocations) {
      listed.push(summary.id)
      cursors.push(Number(summary.cursor))
    }
    expect(result.invocations.length).toBeLessThanOrEqual(limit)
    if (!result.cursor) break
    cursor = result.cursor
  }
  return { cursors, ids: listed }
}

function raceUpdates(step: Extract<Command, { kind: "race" }>, timestamp: string): [AgentInvocationStoreUpdateInput, AgentInvocationStoreUpdateInput] {
  return [{ status: step.first, timestamp }, step.second === "append" ? { appendObservation: observation(9, timestamp), timestamp } : { status: step.second, timestamp }]
}

async function perform(store: Store, step: Command, index: number, concurrent = true): Promise<unknown> {
  const timestamp = at(index)
  if (step.kind === "create") {
    const result = await store.create({
      createdAt: timestamp,
      id: step.id,
      observations: [],
      status: step.status,
      traceId: `trace:${step.id}`,
      updatedAt: timestamp,
      ...(step.status === "pending" ? {} : { startedAt: timestamp }),
      ...(step.status === "completed" ? { completedAt: timestamp } : {}),
    })
    return { created: result.created, record: withoutCursor(result.record) }
  }
  if (step.kind === "update") return withoutCursor(await store.update(step.id, updateInput(step, timestamp), step.owner))
  if (step.kind === "append") return withoutCursor(await store.update(step.id, { appendObservation: observation(step.observation, timestamp), timestamp }))
  if (step.kind === "claim") {
    const other = owners.find(name => name !== step.owner)!
    return await store.claim(step.id, step.owner, 60_000, step.mode === "replace" ? { replaceExisting: true } : step.mode === "expected" ? { expectedClaimIds: [other] } : undefined)
  }
  if (step.kind === "release") return await store.release(step.id, step.owner) ?? null
  if (step.kind === "delete") return await store.delete?.(step.id)
  if (step.kind === "prune") return (await store.prune?.({ updatedBefore: at(index - step.age) }))?.ids.toSorted()
  if (step.kind === "list") return (await listAll(store, step.status, step.limit)).ids
  const [first, second] = raceUpdates(step, timestamp)
  const results = concurrent ? await Promise.all([store.update(step.id, first), store.update(step.id, second)]) : [await store.update(step.id, first), await store.update(step.id, second)]
  return results.map(withoutCursor)
}

function applyModel(model: Model, step: Command, index: number, result: unknown): void {
  const timestamp = at(index)
  if (step.kind === "create") {
    const created = !model.records.has(step.id)
    expect(result, "create reports whether the id was new").toMatchObject({ created })
    if (created) model.records.set(step.id, { cancelRequested: false, observations: [], order: model.created++, retryPending: false, status: step.status, updatedAt: index })
    return
  }
  if (step.kind === "update") {
    const expected = modelUpdate(model, step.id, updateInput(step, timestamp), index, step.owner)
    expect(result === null, `update of ${step.id} by ${step.owner ?? "no owner"} returns a record`).toBe(expected === undefined)
    return
  }
  if (step.kind === "append") {
    modelUpdate(model, step.id, { appendObservation: observation(step.observation, timestamp), timestamp }, index)
    return
  }
  if (step.kind === "claim") {
    expect(result, `claim ${step.mode} of ${step.id} by ${step.owner} while ${model.claims.get(step.id) ?? "free"}`).toBe(modelClaim(model, step.id, step.owner, step.mode))
    return
  }
  if (step.kind === "release") {
    if (model.claims.get(step.id) === step.owner) model.claims.delete(step.id)
    return
  }
  if (step.kind === "delete") {
    const record = model.records.get(step.id)
    const outcome = !record ? "not-found" : terminalStatus(record.status) ? "deleted" : "not-terminal"
    expect(result).toBe(outcome)
    if (outcome === "deleted") {
      model.records.delete(step.id)
      model.claims.delete(step.id)
      model.superseded.delete(step.id)
    }
    return
  }
  if (step.kind === "prune") {
    const pruned = [...model.records.entries()].filter(([, record]) => terminalStatus(record.status) && record.updatedAt < index - step.age).map(([name]) => name)
    expect(result, "prune selects terminal records older than updatedBefore").toEqual(pruned.toSorted())
    for (const name of pruned) {
      model.records.delete(name)
      model.claims.delete(name)
      model.superseded.delete(name)
    }
    return
  }
  if (step.kind === "list") {
    expect(result, "paged list returns each matching record once, newest first").toEqual(expectedList(model, step.status))
    return
  }
  const [first] = result as Array<AgentInvocationRecord | undefined>
  const updates = raceUpdates(step, timestamp)
  const secondCommittedFirst = step.second !== "append" && step.second !== step.first && first?.status === step.second
  for (const update of secondCommittedFirst ? updates.toReversed() : updates) modelUpdate(model, step.id, update, index)
}

function checkRecord(record: AgentInvocationRecord): void {
  if (terminalStatus(record.status)) expect(record[endFields[record.status as keyof typeof endFields]], `${record.status} record keeps its end time`).toBeDefined()
  if (record.retryPending) expect(record.status).toBe("failed")
  const times = [record.createdAt, record.startedAt, record.completedAt ?? record.failedAt ?? record.cancelledAt].filter(time => time !== undefined)
  expect(times, "createdAt, startedAt and the end time are in order").toEqual(times.toSorted())
  for (const time of [record.startedAt, record.completedAt, record.failedAt, record.cancelledAt]) if (time) expect(time <= record.updatedAt).toBe(true)
  const sequences = record.observations.map(item => item.sequence)
  expect(sequences, "observation sequences are unique and increasing").toEqual([...new Set(sequences)].toSorted((left, right) => left - right))
}

function checkTransition(before: AgentInvocationRecord, after: AgentInvocationRecord): void {
  if (terminalStatus(before.status) && after.status !== before.status) {
    const reopened = before.status === "failed" && after.status === "pending"
    const cancelled = before.status === "failed" && before.retryPending === true && after.status === "cancelled"
    expect(reopened || cancelled, `${before.status} record moved to ${after.status}`).toBe(true)
  }
  for (const field of setOnceFields) if (before[field] !== undefined) expect(after[field], `${field} is set once`).toBe(before[field])
  if (before.failedAt && after.status === "failed") expect(after.failedAt).toBe(before.failedAt)
  expect(after.updatedAt >= before.updatedAt, "updatedAt never goes back").toBe(true)
  const identity = (item: AgentInvocationRecord["observations"][number]) => item.attributes?.["vitehub.observation.id"]
  expect(after.observations.map(identity), "no observation is lost").toEqual(expect.arrayContaining(before.observations.map(identity)))
}

async function snapshot(store: Store): Promise<Map<Id, AgentInvocationRecord>> {
  const records = new Map<Id, AgentInvocationRecord>()
  const entries = await Promise.all(ids.map(async name => [name, await store.get(name)] as const))
  for (const [name, record] of entries) {
    if (record) records.set(name, record)
  }
  return records
}

async function checkModel(store: Store, model: Model, before: Map<Id, AgentInvocationRecord>): Promise<Map<Id, AgentInvocationRecord>> {
  const after = await snapshot(store)
  expect([...after.keys()].toSorted(), "the store holds the model's ids").toEqual([...model.records.keys()].toSorted())
  for (const [name, record] of after) {
    const expected = model.records.get(name)!
    expect({
      cancelRequested: record.cancelRequestedAt !== undefined,
      observations: record.observations.map(item => item.attributes?.["vitehub.observation.id"]),
      retryPending: record.retryPending === true,
      status: record.status,
      updatedAt: record.updatedAt,
    }, `record ${name}`).toEqual({
      cancelRequested: expected.cancelRequested,
      observations: expected.observations,
      retryPending: expected.retryPending,
      status: expected.status,
      updatedAt: at(expected.updatedAt),
    })
    checkRecord(record)
    const previous = before.get(name)
    if (previous?.cursor === record.cursor) checkTransition(previous, record)
  }
  const listed = await listAll(store, undefined, 2)
  expect(listed.cursors, "cursors strictly decrease").toEqual([...new Set(listed.cursors)].toSorted((left, right) => right - left))
  return after
}

const optInRuns = Boolean(process.env.VITEHUB_PROPERTY_RUNS)
const soakTimeout = optInRuns ? 3_600_000 : 60_000
const d1SoakTimeout = optInRuns ? soakTimeout : 120_000
const d1TablePrefixes = { model: "model_", parity: "parity_" } as const

interface Harness {
  name: string
  fresh: (suite?: keyof typeof d1TablePrefixes) => Promise<Store>
  slow?: true
}

function propertyRunsFor(slow: boolean): { numRuns: number, seed: number } {
  const runs = propertyRuns()
  return { ...runs, numRuns: optInRuns || !slow ? runs.numRuns : 8 }
}

async function reclaimAfterTakeover(store: Store): Promise<[boolean, AgentInvocationRecord | undefined]> {
  await store.create({ createdAt: at(0), id: "a", observations: [], startedAt: at(0), status: "running", traceId: "a", updatedAt: at(0) })
  expect(await store.claim("a", "w1", 60_000)).toBe(true)
  expect(await store.claim("a", "w2", 60_000, { replaceExisting: true })).toBe(true)
  await store.release("a", "w2")
  return [await store.claim("a", "w1", 60_000, { expectedClaimIds: ["w1"] }), await store.update("a", { status: "completed", timestamp: at(1) }, "w1")]
}

const hex = (value: number, length: number) => value.toString(16).padStart(length, "0")

function otlpTrace(trace: number, spans: number, name = "chat") {
  const nano = (ms: number) => String(BigInt(base + ms) * 1_000_000n)
  return Array.from({ length: spans }, (_, index) => ({
    attributes: index === 0 ? [{ key: "gen_ai.operation.name", value: { stringValue: "invoke_agent" } }] : [],
    endTimeUnixNano: nano(index === 0 ? spans * 10 : index * 10 + 5),
    name: index === 0 ? "agent" : name,
    ...(index === 0 ? {} : { parentSpanId: hex(trace * 4096, 16) }),
    spanId: hex(trace * 4096 + index, 16),
    startTimeUnixNano: nano(index * 10),
    traceId: hex(trace, 32),
  }))
}

function otlpPayload(...traces: ReturnType<typeof otlpTrace>[]) {
  return { resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ spans: traces.flat() }] }] }
}

function otlpObservationIds(trace: number, spans: number): string[] {
  const id = (index: number, event: string) => `otlp:${hex(trace * 4096 + index, 16)}:${event}`
  return [id(0, "start"), ...Array.from({ length: spans - 1 }, (_, index) => [id(index + 1, "start"), id(index + 1, "finish")]).flat(), id(0, "finish")]
}

const storedObservationIds = (record: AgentInvocationRecord | undefined) => record?.observations.map(item => item.attributes?.[AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE])

function countedStore(store: Store, failRunId?: string) {
  const counts = { updates: 0 }
  const counted: Store = {
    ...store,
    update: async (...input) => {
      counts.updates += 1
      if (input[0] === failRunId) throw new Error("connection lost")
      return await store.update(...input)
    },
  }
  return { counts, store: counted }
}

it("retries OTLP observations individually when a custom store returns undefined for batches", async () => {
  const memory = createMemoryAgentInvocationStore()
  const store: Store = {
    ...memory,
    update: (id, input, claimId) => input.appendObservations ? undefined : memory.update(id, input, claimId),
  }
  const payload = otlpPayload(otlpTrace(1, 2))
  await expect(ingestOtlpTraces(store, payload)).resolves.toMatchObject({ acceptedSpans: 2, addedSpans: 2 })
  await expect(ingestOtlpTraces(store, payload)).resolves.toMatchObject({ addedSpans: 0 })
  expect(storedObservationIds(await store.get(`otlp_${hex(1, 32)}`))).toEqual(otlpObservationIds(1, 2))
})

describe("Agent Invocation stores against one model", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "vitehub-agent-model-"))
  let libsql = createClient({ url: "file::memory:" })
  const pgPrefix = "model_"
  const pgTables = postgresAgentInvocationTableNames(pgPrefix)
  const retention = { maxAge: false, maxRecords: false } as const
  let miniflare: Miniflare
  let d1: AgentInvocationD1Database
  let postgres: AgentInvocationPostgresClient
  let closePostgres: () => Promise<void>
  const harnesses: Harness[] = [
    { name: "memory", fresh: async () => createMemoryAgentInvocationStore() },
    {
      name: "libsql",
      fresh: async () => {
        libsql.close()
        libsql = createClient({ url: "file::memory:" })
        return createLibsqlAgentInvocationStore({ client: libsql, ...retention })
      },
    },
    {
      name: "d1",
      slow: true,
      fresh: async (suite = "model") => {
        const tablePrefix = d1TablePrefixes[suite]
        await d1.prepare(`DELETE FROM ${tablePrefix}invocations`).all()
        return createD1AgentInvocationStore({ database: d1, tablePrefix, migrate: false, ...retention })
      },
    },
    {
      name: "postgres",
      fresh: async () => {
        await postgres.unsafe(`TRUNCATE ${pgTables.invocations}, ${pgTables.observations} RESTART IDENTITY CASCADE`)
        return createPostgresAgentInvocationStore({ client: () => postgres, tablePrefix: pgPrefix, ...retention })
      },
    },
  ]

  beforeAll(async () => {
    miniflare = new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('') } }" })
    d1 = await miniflare.getD1Database("DB")
    await d1.batch(Object.values(d1TablePrefixes).flatMap(tablePrefix => d1AgentInvocationSchema({ tablePrefix }).map(statement => d1.prepare(statement))))
    const definition = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
    const db = withDevPglite(createPostgresDatabase)(definition, { binding: "DB" }, { dataDir, migrationsDir: join(dataDir, "migrations") })
    const pglite = db.$client as { close: () => Promise<void> }
    postgres = agentInvocationPostgresClient(pglite, "model")
    closePostgres = async () => await pglite.close()
    const statements = await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...postgresAgentInvocationTables({ tablePrefix: pgPrefix }) }))
    for (const statement of statements) await postgres.unsafe(statement)
  }, 60_000)

  afterAll(async () => {
    libsql.close()
    await closePostgres?.()
    await miniflare?.dispose()
    rmSync(dataDir, { force: true, recursive: true })
  })

  it.each(harnesses.map(harness => [harness.name, harness] as const))("%s filters the exact conversation before paging", async (_name, harness) => {
    const store = await harness.fresh()
    const conversation = { origin: "helpdesk", threadId: " room:%_雪' " }
    const options = { agentName: "support", conversation, limit: 1 }
    for (const [id, fields] of [
      ["first", conversation],
      ["other-origin", { ...conversation, origin: "Helpdesk" }],
      ["other-thread", { ...conversation, threadId: conversation.threadId.trim() }],
      ["second", conversation],
      ["other-agent", { ...conversation, agentName: "other" }],
      ["missing", {}],
    ] as const) {
      await store.create({ agentName: "support", ...fields, createdAt: at(0), id, observations: [], status: "completed", traceId: id, updatedAt: at(0) })
    }
    const sample = await store.list({ agentName: "support", limit: 1 })
    expect(sample.invocations.map(row => row.id)).toEqual(["missing"])
    expect(sample.cursor).toBeDefined()
    const first = await store.list({ ...options, cursor: sample.cursor })
    expect(first.invocations.map(row => row.id)).toEqual(["second"])
    expect(first.cursor).toBeDefined()
    const second = await store.list({ ...options, cursor: first.cursor })
    expect(second.invocations.map(row => row.id)).toEqual(["first"])
    expect(second.cursor).toBeUndefined()
  })

  it.each(harnesses.map(harness => [harness.name, harness] as const))("%s refuses an expected claim rotation that does not list the holder", async (_name, harness) => {
    const store = await harness.fresh()
    await store.create({ createdAt: at(0), id: "a", observations: [], status: "pending", traceId: "a", updatedAt: at(0) })
    expect(await store.claim("a", "w2", 60_000)).toBe(true)
    expect(await store.claim("a", "w2", 60_000, { expectedClaimIds: ["w1"] })).toBe(false)
    expect(await store.claim("a", "w2", 60_000, { expectedClaimIds: ["w2"] })).toBe(true)
  })

  it.each(harnesses.map(harness => [harness.name, harness] as const))("%s refuses a reclaim by a replaced claim owner", async (_name, harness) => {
    expect(await reclaimAfterTakeover(await harness.fresh())).toEqual([false, undefined])
  })

  it.each(harnesses.map(harness => [harness.name, harness] as const))("%s adds a step only for the claim that holds a running Invocation, and only once for each key", async (_name, harness) => {
    const store = await harness.fresh()
    await store.create({ createdAt: at(0), id: "a", observations: [], status: "pending", traceId: "a", updatedAt: at(0) })
    expect(await store.claim("a", "w1", 60_000)).toBe(true)

    expect(await store.putStep!("a", "w1", { key: "model:0", value: "first" })).toBe(true)
    expect(await store.putStep!("a", "w1", { key: "model:0", value: "second" })).toBe(false)
    expect(await store.putStep!("a", "w2", { key: "model:1", value: "third" })).toBe(false)
    expect(await store.claim("a", "w2", 60_000, { replaceExisting: true })).toBe(true)
    expect(await store.putStep!("a", "w1", { key: "model:1", value: "fourth" })).toBe(false)
    expect(await store.getSteps!("a")).toEqual([{ key: "model:0", value: "first" }])

    await store.update("a", { status: "failed", timestamp: at(1) }, "w2")
    expect(await store.getSteps!("a")).toEqual([])
    expect(await store.putStep!("a", "w2", { key: "model:2", value: "fifth" })).toBe(false)
  })

  it.each(harnesses.map(harness => [harness.name, harness] as const))("%s pages a list past cursor 9 in numeric order", async (_name, harness) => {
    const store = await harness.fresh()
    const created = Array.from({ length: 11 }, (_, index) => `r${index}`)
    for (const name of created) await store.create({ createdAt: at(0), id: name, observations: [], status: "pending", traceId: name, updatedAt: at(0) })
    const pages: string[][] = []
    let cursor: string | undefined
    do {
      const page = await store.list({ limit: 2, ...(cursor ? { cursor } : {}) })
      pages.push(page.invocations.map(item => item.id))
      cursor = page.cursor
    } while (cursor && pages.length < 10)
    expect(pages.flat()).toEqual(created.toReversed())
  })

  it.each(harnesses.map(harness => [harness.name, harness] as const))("%s stores an OTLP trace in one update, and a request that dies halfway and is sent again loses and repeats no span", async (_name, harness) => {
    const body = otlpPayload(otlpTrace(1, 6), otlpTrace(2, 4))
    const runIds = [`otlp_${hex(1, 32)}`, `otlp_${hex(2, 32)}`]

    const clean = countedStore(await harness.fresh())
    expect(await ingestOtlpTraces(clean.store, body)).toEqual({ acceptedSpans: 10, addedRuns: 2, addedSpans: 10, ok: true, rejectedSpans: 0, runIds })
    expect(clean.counts.updates).toBe(2)
    const expected = await Promise.all(runIds.map(async id => (await clean.store.get(id))!))
    expect(expected.map(storedObservationIds)).toEqual([otlpObservationIds(1, 6), otlpObservationIds(2, 4)])
    expect(expected.map(record => record.observations.map(item => item.sequence))).toEqual([Array.from({ length: 12 }, (_, index) => index + 1), Array.from({ length: 8 }, (_, index) => index + 1)])

    const store = await harness.fresh()
    await expect(ingestOtlpTraces(countedStore(store, runIds[1]!).store, body)).rejects.toThrow("connection lost")
    expect(storedObservationIds(await store.get(runIds[0]!))).toEqual(otlpObservationIds(1, 6))
    expect(storedObservationIds(await store.get(runIds[1]!))).toEqual([])

    const resent = countedStore(store)
    expect(await ingestOtlpTraces(resent.store, body)).toMatchObject({ addedRuns: 0, addedSpans: 4 })
    expect(await ingestOtlpTraces(resent.store, body)).toMatchObject({ addedRuns: 0, addedSpans: 0 })
    expect(resent.counts.updates).toBe(4)
    expect(await Promise.all(runIds.map(async id => withoutCursor(await store.get(id))))).toEqual(expected.map(withoutCursor))
  })

  it.each(harnesses.map(harness => [harness.name, harness] as const))("%s keeps the observations of an OTLP trace that fit and rejects the first one over the cap", async (_name, harness) => {
    const store = countedStore(await harness.fresh())
    const id = `otlp_${hex(1, 32)}`
    await store.store.create({ createdAt: at(0), id, observationLimits: { flushTimeoutMs: 1000, maxBytes: 1_000_000, maxCount: 3, maxStringLength: 65_536 }, observations: [], origin: "otlp", status: "completed", traceId: hex(1, 32), updatedAt: at(0) })

    await expect(ingestOtlpTraces(store.store, otlpPayload(otlpTrace(1, 4)))).rejects.toMatchObject({ code: "AGENT_R0900" })
    expect(storedObservationIds(await store.store.get(id))).toEqual(otlpObservationIds(1, 4).slice(0, 3))
    expect(store.counts.updates).toBe(2)
  })

  it("rejects a batch observation without a stable identity", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({ createdAt: at(0), id: "a", observations: [], status: "pending", traceId: "a", updatedAt: at(0) })
    expect(() => store.update("a", { appendObservations: [{ attributes: {}, name: "invalid", timestamp: at(1), type: "run" }], timestamp: at(1) })).toThrow(expect.objectContaining({ code: "AGENT_R0899" }))
  })

  it("d1 preserves the fitting OTLP prefix when metadata fills the row", async () => {
    const store = await harnesses.find(harness => harness.name === "d1")!.fresh()
    const id = `otlp_${hex(1, 32)}`
    await store.create({ annotations: { padding: "x".repeat(935_000) }, createdAt: at(0), id, observations: [], origin: "otlp", status: "completed", traceId: hex(1, 32), updatedAt: at(0) })
    await expect(ingestOtlpTraces(store, otlpPayload(otlpTrace(1, 32, "n".repeat(2000))))).rejects.toMatchObject({ code: "AGENT_R0913" })
    const stored = storedObservationIds(await store.get(id))!
    expect(stored.length).toBeGreaterThan(0)
    expect(stored.length).toBeLessThan(64)
    expect(stored).toEqual(otlpObservationIds(1, 32).slice(0, stored.length))
  })

  it("d1 keeps the observations of an OTLP trace that fit in its byte limit", async () => {
    const store = countedStore(await harnesses.find(harness => harness.name === "d1")!.fresh())
    const ids = otlpObservationIds(1, 512)

    await expect(ingestOtlpTraces(store.store, otlpPayload(otlpTrace(1, 512, "n".repeat(2000))))).rejects.toMatchObject({ code: "AGENT_R0908" })
    const stored = storedObservationIds(await store.store.get(`otlp_${hex(1, 32)}`))!
    expect(stored).toEqual(ids.slice(0, stored.length))
    expect(stored.length).toBeGreaterThan(256)
    expect(stored.length).toBeLessThan(1024)
    await expect(store.store.update(`otlp_${hex(1, 32)}`, { appendObservation: { attributes: { [AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]: "next" }, name: "n".repeat(2000), timestamp: at(9), type: "run" }, timestamp: at(9) })).rejects.toMatchObject({ code: "AGENT_R0908" })
    expect(store.counts.updates).toBe(3)
  })

  for (const harness of harnesses) it(`${harness.name} follows the Invocation record model`, async () => {
    await fc.assert(fc.asyncProperty(invocationCommands, async (commands) => {
      const store = await harness.fresh()
      const model: Model = { claims: new Map(), created: 0, records: new Map(), superseded: new Map() }
      let records = new Map<Id, AgentInvocationRecord>()
      for (const [index, step] of commands.entries()) {
        applyModel(model, step, index + 1, await perform(store, step, index + 1))
        records = await checkModel(store, model, records)
      }
    }), propertyRunsFor(harness.slow === true))
  }, harness.slow ? d1SoakTimeout : soakTimeout)

  it("the SQL stores give the same answers for the same commands", async () => {
    await fc.assert(fc.asyncProperty(invocationCommands, async (commands) => {
      const stores = await Promise.all(harnesses.filter(harness => harness.name !== "memory").map(async harness => [harness.name, await harness.fresh("parity")] as const))
      for (const [index, step] of commands.entries()) {
        const answers: Array<[string, unknown]> = []
        for (const [name, store] of stores) {
          const result = await perform(store, step, index + 1, false)
          const records = await snapshot(store)
          answers.push([name, { records: Object.fromEntries([...records].map(([key, record]) => [key, withoutCursor(record)])), result }])
        }
        const [reference, ...others] = answers
        for (const [name, answer] of others) expect([name, answer], `step ${index} ${JSON.stringify(step)}`).toEqual([name, reference![1]])
      }
    }), propertyRunsFor(true))
  }, d1SoakTimeout)
})
