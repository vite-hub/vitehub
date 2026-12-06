import { mkdtempSync, rmSync } from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { defineChannel } from "@vite-hub/channels"
import { webhook } from "@vite-hub/channels/adapters"
import fc from "fast-check"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { defineDatabase } from "../../database/src/definition.ts"
import { withDevPglite } from "../../database/src/runtime/pglite.ts"
import { createPostgresDatabase } from "../../database/src/runtime/postgres.ts"
import { propertyRuns } from "../../internal/test-utils/property.ts"
import { agentChannelFromDefinition } from "../src/channels.ts"
import { bindAgentChannelWebhookState, channelHandlerTriggerName } from "../src/internal/channel-delivery-handlers.ts"
import { POSTGRES_STATE_DATABASE_NOW } from "../src/internal/state-database-clock.ts"
import { createPostgresAgentState } from "../src/state/postgres.ts"
import { createLibsqlAgentState } from "../src/state/sqlite.ts"

import type { AgentWebhookQueueDelivery, AgentWebhookQueueLease } from "../src/internal/webhook-queue.ts"
import type { ViteHubSqliteAgentStateAdapter } from "../src/state/sqlite.ts"

const scopes = ["s1", "s2"] as const
const ids = ["d1", "d2", "d3"] as const
const keys = ["k1", "k2"] as const
const markers = ["m1", "m2"] as const
const leaseTtlMs = 100
const prefix = "dedupe_model_"
const failure = { error: "boom", attempts: 3 }

type Scope = typeof scopes[number]
type Id = typeof ids[number]
type Key = typeof keys[number]
type Marker = typeof markers[number]
type Worker = 0 | 1
type Failure = { error: string, attempts: number, notificationStarted?: true }

type Command =
  | { kind: "enqueue", scope: Scope, id: Id, key?: Key, worker: Worker }
  | { kind: "duplicates", scope: Scope, id: Id, key?: Key, copies: number }
  | { kind: "claim", scope: Scope, worker: Worker }
  | { kind: "claims", scope: Scope, count: number }
  | { kind: "complete", lease: number, worker: Worker }
  | { kind: "retry", lease: number, delay: number, increment: boolean, worker: Worker }
  | { kind: "fail", lease: number, worker: Worker }
  | { kind: "notify", lease: number, worker: Worker }
  | { kind: "extend", lease: number, worker: Worker }
  | { kind: "cancel", scope: Scope, key: Key }
  | { kind: "mark", marker: Marker, ttl?: number, copies: number }
  | { kind: "tick", ms: number }

interface Row {
  scope: Scope
  id: Id
  key?: Key
  status: "queued" | "running" | "notifying" | "completed"
  outcome?: "ok" | "failed" | "superseded"
  availableAt: number
  leaseExpiresAt?: number
  token?: number
  attempts: number
  failure?: Failure
}

interface ModelLease { scope: Scope, id: Id, token: number, failure?: Failure }

interface Model {
  now: number
  rows: Row[]
  limit: number
  leases: ModelLease[]
  nextToken: number
  markers: Map<Marker, number | null>
}

type Claimed = { id: string, attempts: number, failure?: Failure } | null

const scope = fc.constantFrom<Scope>("s1", "s1", "s1", "s2")
const id = fc.constantFrom(...ids)
const worker = fc.constantFrom<Worker>(0, 1)
const optionalKey = fc.option(fc.constantFrom(...keys), { nil: undefined, freq: 2 })
const lease = fc.oneof(fc.constant(0), fc.nat({ max: 3 }))

const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("enqueue"), scope, id, key: optionalKey, worker }, { requiredKeys: ["kind", "scope", "id", "worker"] }), weight: 6 },
  { arbitrary: fc.record({ kind: fc.constant("duplicates"), scope, id, key: optionalKey, copies: fc.integer({ min: 2, max: 4 }) }, { requiredKeys: ["kind", "scope", "id", "copies"] }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("claim"), scope, worker }), weight: 5 },
  { arbitrary: fc.record({ kind: fc.constant("claims"), scope, count: fc.integer({ min: 2, max: 3 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("complete"), lease, worker }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("retry"), lease, delay: fc.constantFrom(0, 50, 500), increment: fc.boolean(), worker }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("fail"), lease, worker }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("notify"), lease, worker }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("extend"), lease, worker }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("cancel"), scope, key: fc.constantFrom(...keys) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("mark"), marker: fc.constantFrom(...markers), ttl: fc.option(fc.constantFrom(50, 500), { nil: undefined }), copies: fc.integer({ min: 1, max: 3 }) }, { requiredKeys: ["kind", "marker", "copies"] }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("tick"), ms: fc.constantFrom(1, 60, 150, 600) }), weight: 4 },
)

const scenario = fc.record({ limit: fc.constantFrom(1, 2, 50), commands: fc.array(command, { minLength: 1, maxLength: 30, size: "max" }) })

function delivery(scopeName: Scope, deliveryId: Id, key: Key | undefined, now: number, limit: number): AgentWebhookQueueDelivery {
  return {
    concurrencyGroup: "group",
    concurrencyLimit: limit,
    deliveryId,
    enqueuedAt: now,
    ...(key ? { debounceKey: key } : {}),
    leaseTtlMs,
    request: { body: "{}", headers: {}, method: "POST", url: "https://example.com/hook" },
    scope: scopeName,
    webhookId: "hook",
  }
}

function leaseExpired(row: Row, now: number): boolean {
  return (row.status === "running" || row.status === "notifying") && (row.leaseExpiresAt ?? 0) <= now
}

function liveRunning(model: Model): number {
  return model.rows.filter(row => row.status === "running" && (row.leaseExpiresAt ?? 0) > model.now).length
}

function settle(row: Row, outcome: Row["outcome"]): void {
  row.status = "completed"
  row.outcome = outcome
  delete row.token
  delete row.leaseExpiresAt
}

function modelEnqueue(model: Model, scopeName: Scope, deliveryId: Id, key: Key | undefined): boolean {
  const existing = model.rows.find(row => row.scope === scopeName && row.id === deliveryId)
  if (existing && !(existing.status === "completed" && existing.outcome === "failed")) return false
  if (existing) model.rows.splice(model.rows.indexOf(existing), 1)
  if (key) {
    for (const row of model.rows) {
      if (row.scope === scopeName && row.key === key && (row.status === "queued" || leaseExpired(row, model.now))) settle(row, "superseded")
    }
  }
  model.rows.push({ scope: scopeName, id: deliveryId, ...(key ? { key } : {}), status: "queued", availableAt: model.now, attempts: 0 })
  return true
}

function newerSameKey(model: Model, row: Row): boolean {
  const index = model.rows.indexOf(row)
  return row.key !== undefined && model.rows.slice(index + 1).some(newer => newer.scope === row.scope && newer.status !== "completed" && newer.key === row.key)
}

function modelClaim(model: Model, scopeName: Scope): Claimed {
  for (const row of model.rows) {
    if (row.scope === scopeName && leaseExpired(row, model.now) && newerSameKey(model, row)) settle(row, "superseded")
  }
  const candidate = model.rows.find(row => row.scope === scopeName && row.availableAt <= model.now
    && (row.status === "queued" || leaseExpired(row, model.now))
    && !newerSameKey(model, row)
    && liveRunning(model) < model.limit)
  if (!candidate) return null
  if (candidate.status === "running") candidate.attempts += 1
  candidate.status = "running"
  candidate.token = model.nextToken++
  candidate.leaseExpiresAt = model.now + leaseTtlMs
  const failure = candidate.failure ? { ...candidate.failure } : undefined
  model.leases.push({ scope: scopeName, id: candidate.id, token: candidate.token, ...(failure ? { failure } : {}) })
  return { id: candidate.id, attempts: candidate.attempts, ...(failure ? { failure } : {}) }
}

function heldRow(model: Model, held: ModelLease, statuses: readonly Row["status"][]): Row | undefined {
  return model.rows.find(row => row.scope === held.scope && row.id === held.id && row.token === held.token && statuses.includes(row.status))
}

function modelMark(model: Model, marker: Marker, ttl: number | undefined): boolean {
  const expiresAt = model.markers.get(marker)
  if (expiresAt !== undefined && (expiresAt === null || expiresAt > model.now)) return false
  model.markers.set(marker, ttl ? model.now + ttl : null)
  return true
}

interface Backend {
  name: string
  workers: [ViteHubSqliteAgentStateAdapter, ViteHubSqliteAgentStateAdapter]
  reset: () => Promise<void>
}

interface Run {
  backend: Backend
  tokens: Map<number, string>
}

interface Ledger {
  okCompletions: Map<string, number>
  notifications: Map<string, number>
}

function rowKey(scopeName: string, deliveryId: string): string {
  return `${scopeName}/${deliveryId}`
}

function summary(lease: AgentWebhookQueueLease | null): Claimed {
  if (!lease) return null
  return { id: lease.deliveryId, attempts: lease.attempts, ...(lease.failure ? { failure: { ...lease.failure } } : {}) }
}

async function observe(state: ViteHubSqliteAgentStateAdapter): Promise<unknown> {
  const deliveries = await Promise.all(scopes.map(async scopeName => (await state.webhookDeliveries(scopeName)).map(item => ({ id: item.deliveryId, ...(item.failure ? { failure: item.failure } : {}) }))))
  return { deliveries, scopes: await state.webhookDeliveryScopes() }
}

function modelView(model: Model): unknown {
  const deliveries = scopes.map(scopeName => model.rows
    .filter(row => row.scope === scopeName && row.status !== "completed")
    .map(row => ({ id: row.id, ...(row.failure ? { failure: row.failure } : {}) })))
  return { deliveries, scopes: scopes.filter(scopeName => model.rows.some(row => row.scope === scopeName && row.status !== "completed")) }
}

async function step(model: Model, runs: Run[], ledger: Ledger, current: Command): Promise<void> {
  const label = JSON.stringify(current)
  switch (current.kind) {
    case "tick": {
      model.now += current.ms
      vi.setSystemTime(model.now)
      return
    }
    case "enqueue":
    case "duplicates": {
      const copies = current.kind === "enqueue" ? 1 : current.copies
      const existing = model.rows.find(row => row.scope === current.scope && row.id === current.id)
      const okBefore = existing?.status === "completed" && existing.outcome === "ok"
      const expected = modelEnqueue(model, current.scope, current.id, current.key)
      for (const run of runs) {
        if (expected) ledger.notifications.delete(`${run.backend.name}:${rowKey(current.scope, current.id)}`)
        const results = await Promise.all(Array.from({ length: copies }, (_, index) => {
          const target = run.backend.workers[current.kind === "enqueue" ? current.worker : index % 2]
          return target.enqueueWebhookDelivery(delivery(current.scope, current.id, current.key, model.now, model.limit))
        }))
        const accepted = results.filter(Boolean).length
        expect(accepted, `${run.backend.name} ${label}: one copy at most is accepted`).toBeLessThanOrEqual(1)
        if (okBefore) expect(accepted, `${run.backend.name} ${label}: a completed delivery is never accepted again`).toBe(0)
        expect(accepted === 1, `${run.backend.name} ${label}`).toBe(expected)
      }
      return
    }
    case "claim":
    case "claims": {
      const count = current.kind === "claim" ? 1 : current.count
      const expected = Array.from({ length: count }, () => modelClaim(model, current.scope))
      const issued = model.leases.slice(model.leases.length - expected.filter(Boolean).length)
      for (const run of runs) {
        const leases = await Promise.all(Array.from({ length: count }, (_, index) =>
          run.backend.workers[current.kind === "claim" ? current.worker : index % 2].claimWebhookDelivery(current.scope)))
        const claimed = leases.filter(item => item !== null).map(item => item.deliveryId)
        expect(new Set(claimed).size, `${run.backend.name} ${label}: two workers never hold one delivery`).toBe(claimed.length)
        const sort = (items: Claimed[]) => items.map(item => JSON.stringify(item)).toSorted()
        expect(sort(leases.map(summary)), `${run.backend.name} ${label}`).toEqual(sort(expected))
        for (const held of issued) {
          const real = leases.find(item => item?.deliveryId === held.id)
          if (real) run.tokens.set(held.token, real.leaseToken)
        }
      }
      return
    }
    case "cancel": {
      const cancelled = model.rows.filter(row => row.scope === current.scope && row.key === current.key && row.status === "queued")
      for (const row of cancelled) settle(row, "superseded")
      for (const run of runs) {
        const result = await run.backend.workers[0].cancelWebhookDeliveries(current.scope, current.key)
        expect(result.map(item => item.deliveryId).toSorted(), `${run.backend.name} ${label}`).toEqual(cancelled.map(row => row.id).toSorted())
      }
      return
    }
    case "mark": {
      const expected = Array.from({ length: current.copies }, () => modelMark(model, current.marker, current.ttl)).filter(Boolean).length
      for (const run of runs) {
        const results = await Promise.all(Array.from({ length: current.copies }, (_, index) =>
          run.backend.workers[index % 2].setIfNotExists(`delivery:${current.marker}`, true, current.ttl)))
        expect(results.filter(Boolean).length, `${run.backend.name} ${label}: one claim of a delivery ID at most`).toBe(expected)
      }
      return
    }
    default: {
      const held = model.leases.at(-1 - current.lease % Math.max(model.leases.length, 1))
      if (!held) return
      const expected = applyLease(model, held, current)
      for (const run of runs) {
        const token = run.tokens.get(held.token)
        expect(token, `${run.backend.name} ${label}: lease ${held.token} exists`).toBeDefined()
        const state = run.backend.workers[current.worker]
        const result = await leaseCall(state, held, token!, current)
        expect(result, `${run.backend.name} ${label} on ${JSON.stringify(held)}`).toBe(expected)
        const name = rowKey(held.scope, held.id)
        if (result && current.kind === "complete" && expected === true && model.rows.find(row => row.scope === held.scope && row.id === held.id)?.outcome === "ok") {
          ledger.okCompletions.set(`${run.backend.name}:${name}`, (ledger.okCompletions.get(`${run.backend.name}:${name}`) ?? 0) + 1)
        }
        if (result && current.kind === "notify") ledger.notifications.set(`${run.backend.name}:${name}`, (ledger.notifications.get(`${run.backend.name}:${name}`) ?? 0) + 1)
      }
      for (const [name, count] of ledger.okCompletions) expect(count, `${name}: one successful run for each delivery ID and scope`).toBeLessThanOrEqual(1)
      for (const [name, count] of ledger.notifications) expect(count, `${name}: failed is called once at most`).toBeLessThanOrEqual(1)
    }
  }
}

type LeaseCommand = Extract<Command, { lease: number }>

function applyLease(model: Model, held: ModelLease, current: LeaseCommand): boolean | "skip" {
  switch (current.kind) {
    case "complete": {
      const row = heldRow(model, held, ["running", "notifying"])
      if (!row) return false
      settle(row, row.failure ? "failed" : "ok")
      return true
    }
    case "retry": {
      const row = heldRow(model, held, ["running"])
      if (!row) return false
      row.status = "queued"
      row.availableAt = model.now + current.delay
      row.attempts += current.increment ? 1 : 0
      delete row.token
      delete row.leaseExpiresAt
      return true
    }
    case "fail": {
      if (held.failure) return "skip"
      const row = heldRow(model, held, ["running"])
      if (!row) return false
      row.failure = { ...failure }
      return true
    }
    case "notify": {
      const row = heldRow(model, held, ["running"])
      if (!row?.failure || row.failure.notificationStarted) return false
      row.failure = { ...row.failure, notificationStarted: true }
      row.status = "notifying"
      return true
    }
    case "extend": {
      const row = heldRow(model, held, ["running"])
      if (!row) return false
      if ((row.leaseExpiresAt ?? 0) <= model.now && liveRunning(model) >= model.limit) return false
      row.leaseExpiresAt = model.now + leaseTtlMs
      return true
    }
  }
}

async function leaseCall(state: ViteHubSqliteAgentStateAdapter, held: ModelLease, token: string, current: LeaseCommand): Promise<boolean | "skip"> {
  switch (current.kind) {
    case "complete": return await state.completeWebhookDelivery(held.scope, held.id, token)
    case "retry": return await state.retryWebhookDelivery(held.scope, held.id, token, Date.now() + current.delay, { incrementAttempts: current.increment })
    case "fail": return held.failure ? "skip" : await state.markWebhookDeliveryFailure(held.scope, held.id, token, failure)
    case "notify": return await state.beginWebhookFailureNotification(held.scope, held.id, token)
    case "extend": return await state.extendWebhookDeliveryLease(held.scope, held.id, token, leaseTtlMs)
  }
}

const pinned: { limit: number, commands: Command[] }[] = [
  {
    limit: 1,
    commands: [
      { kind: "enqueue", scope: "s1", id: "d1", worker: 0 },
      { kind: "enqueue", scope: "s1", id: "d2", worker: 1 },
      { kind: "claim", scope: "s1", worker: 0 },
      { kind: "claim", scope: "s1", worker: 1 },
    ],
  },
  {
    limit: 1,
    commands: [
      { kind: "enqueue", scope: "s2", id: "d3", worker: 0 },
      { kind: "enqueue", scope: "s2", id: "d1", key: "k2", worker: 0 },
      { kind: "enqueue", scope: "s2", id: "d3", key: "k2", worker: 0 },
    ],
  },
  {
    limit: 1,
    commands: [
      { kind: "enqueue", scope: "s1", id: "d1", worker: 0 },
      { kind: "claim", scope: "s1", worker: 0 },
      { kind: "fail", lease: 0, worker: 0 },
      { kind: "complete", lease: 0, worker: 1 },
      { kind: "enqueue", scope: "s1", id: "d1", worker: 1 },
      { kind: "claim", scope: "s1", worker: 1 },
    ],
  },
  {
    limit: 1,
    commands: [
      { kind: "enqueue", scope: "s1", id: "d2", worker: 0 },
      { kind: "claim", scope: "s1", worker: 0 },
      { kind: "tick", ms: 150 },
      { kind: "claim", scope: "s1", worker: 1 },
      { kind: "complete", lease: 1, worker: 0 },
      { kind: "complete", lease: 0, worker: 1 },
    ],
  },
  {
    limit: 1,
    commands: [
      { kind: "enqueue", scope: "s2", id: "d3", worker: 0 },
      { kind: "claim", scope: "s2", worker: 0 },
      { kind: "fail", lease: 0, worker: 0 },
      { kind: "notify", lease: 0, worker: 0 },
      { kind: "tick", ms: 150 },
      { kind: "claim", scope: "s2", worker: 1 },
      { kind: "notify", lease: 0, worker: 1 },
    ],
  },
]

const optInRuns = Boolean(process.env.VITEHUB_PROPERTY_RUNS)
const soakTimeout = optInRuns ? 3_600_000 : 120_000

function scenarioRuns(): { numRuns: number, seed: number } {
  const runs = propertyRuns()
  return { ...runs, numRuns: optInRuns ? runs.numRuns : 40 }
}

describe("Agent webhook delivery dedupe against one model", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "vitehub-delivery-dedupe-"))
  const libsqlUrl = `file:${join(dataDir, "state.db")}`
  const libsqlAdmin = createClient({ url: libsqlUrl })
  let pglite: { exec(text: string): Promise<unknown>, query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>, transaction<T>(run: (transaction: { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }) => Promise<T>): Promise<T>, close(): Promise<void> }
  const backends: Backend[] = []
  let clock = Date.UTC(2027, 0, 1)

  beforeAll(async () => {
    const definition = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
    const db = withDevPglite(createPostgresDatabase)(definition, { binding: "DB" }, { dataDir: join(dataDir, "pglite"), migrationsDir: join(dataDir, "migrations") })
    pglite = db.$client as typeof pglite
    const follow = (text: string) => vi.isFakeTimers() ? text.replaceAll(POSTGRES_STATE_DATABASE_NOW, String(Date.now())) : text
    const followed = (query: Pick<typeof pglite, "query">) => ({ query: (text: string, values?: unknown[]) => query.query(follow(text), values) })
    const pgClient = { exec: (text: string) => pglite.exec(follow(text)), ...followed(pglite), transaction: <T>(run: (transaction: Pick<typeof pglite, "query">) => Promise<T>) => pglite.transaction(transaction => run(followed(transaction))) }
    const postgresWorkers: Backend["workers"] = [
      createPostgresAgentState({ client: pgClient, durable: false, tablePrefix: prefix }),
      createPostgresAgentState({ client: pgClient, durable: false, tablePrefix: prefix }),
    ]
    const libsqlWorkers: Backend["workers"] = [createLibsqlAgentState({ tablePrefix: prefix, url: libsqlUrl }), createLibsqlAgentState({ tablePrefix: prefix, url: libsqlUrl })]
    for (const state of [...libsqlWorkers, ...postgresWorkers]) await state.connect()
    const tables = ["webhook_queue", "cache", "locks"].map(table => `${prefix}${table}`)
    backends.push(
      { name: "libsql", workers: libsqlWorkers, reset: async () => { for (const table of tables) await libsqlAdmin.execute(`DELETE FROM ${table}`) } },
      { name: "postgres", workers: postgresWorkers, reset: async () => { await pglite.exec(`TRUNCATE ${tables.join(", ")}`) } },
    )
  }, 60_000)

  afterEach(() => {
    vi.useRealTimers()
  })

  afterAll(async () => {
    for (const backend of backends) for (const state of backend.workers) await state.disconnect()
    libsqlAdmin.close()
    await pglite?.close()
    rmSync(dataDir, { force: true, recursive: true })
  })

  it("runs each delivery ID once for each scope, and both stores follow the model", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    await fc.assert(fc.asyncProperty(scenario, async ({ limit, commands }) => {
      clock += 10_000_000
      vi.setSystemTime(clock)
      for (const backend of backends) await backend.reset()
      const model: Model = { now: clock, rows: [], limit, leases: [], nextToken: 1, markers: new Map() }
      const runs: Run[] = backends.map(backend => ({ backend, tokens: new Map() }))
      const ledger: Ledger = { okCompletions: new Map(), notifications: new Map() }
      for (const [index, current] of commands.entries()) {
        await step(model, runs, ledger, current)
        for (const run of runs) expect(await observe(run.backend.workers[0]), `${run.backend.name} after step ${index} ${JSON.stringify(current)}`).toEqual(modelView(model))
      }
      clock = model.now
    }), { ...scenarioRuns(), examples: pinned.map(scenario => [scenario]) })
  }, soakTimeout)

  it("gives a Channel `on` handler the delivery ID of the docs: the adapter id, else the SHA-256 of the body", async () => {
    await fc.assert(fc.asyncProperty(
      fc.string({ maxLength: 40 }),
      fc.option(fc.string({ minLength: 1, maxLength: 12 }), { nil: undefined }),
      fc.constantFrom("orders", "billing"),
      async (body, providerId, channelId) => {
        const channel = agentChannelFromDefinition(defineChannel({
          adapter: webhook({ secret: false, ...(providerId === undefined ? {} : { id: () => providerId }) }),
          on: { webhook: () => undefined },
        }))
        const trigger = channel.triggers?.[channelHandlerTriggerName]
        const request = new Request("https://example.com/hook", { method: "POST", body })
        bindAgentChannelWebhookState(request, channelId)
        const context = { request, trigger: { channelId } }
        const invoke = (payload: unknown) => trigger!.invoke(context as never, { body, payload, request: { headers: {}, method: "POST", url: request.url } })
        const first = await invoke({ body })
        const again = await invoke({ body, resent: true })
        const expectedId = providerId ?? createHash("sha256").update(body).digest("hex")
        expect(first).toMatchObject({ webhook: { deliveryId: expectedId }, run: { runId: `${channelId}:${expectedId}` } })
        expect(again).toMatchObject({ webhook: { deliveryId: expectedId } })
      },
    ), propertyRuns())
  })
})
