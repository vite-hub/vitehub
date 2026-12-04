import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { createClient } from "@libsql/client"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import fc from "fast-check"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { defineDatabase } from "../../database/src/definition.ts"
import { withDevPglite } from "../../database/src/runtime/pglite.ts"
import { createPostgresDatabase } from "../../database/src/runtime/postgres.ts"
import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createMemoryAgentInvocationStore } from "../src/invocations.ts"
import { createD1AgentInvocationStore } from "../src/invocations/d1.ts"
import { agentInvocationPostgresClient } from "../src/invocations/postgres-clients.ts"
import { createPostgresAgentInvocationStore } from "../src/invocations/postgres-store.ts"
import { postgresAgentInvocationTableNames } from "../src/invocations/postgres-table-names.ts"
import { postgresAgentInvocationTables } from "../src/invocations/postgres.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"

import type { AgentInvocationStore } from "../src/invocations.ts"
import type { AgentInvocationD1Database } from "../src/invocations/d1.ts"
import type { AgentInvocationPostgresClient } from "../src/invocations/postgres-store.ts"

type Owner = typeof owners[number]

const owners = ["w1", "w2", "w3", "w4"] as const
const longLease = 60_000
const timestamp = "2026-01-01T00:00:00.000Z"

type Command =
  | { kind: "claim", owner: Owner, mode: "plain" | "replace" | "expected", shortLease: boolean }
  | { kind: "release", owner: Owner }
  | { kind: "update", owner: Owner }
  | { kind: "expire" }

const owner = fc.constantFrom(...owners)
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("claim"), owner, mode: fc.constantFrom("plain", "replace", "expected"), shortLease: fc.boolean() }), weight: 6 },
  { arbitrary: fc.record({ kind: fc.constant("release"), owner }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("update"), owner }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("expire") }), weight: 1 },
)

const optInRuns = Boolean(process.env.VITEHUB_PROPERTY_RUNS)

function runsFor(slow: boolean): { numRuns: number, seed: number } {
  const runs = propertyRuns()
  return { ...runs, numRuns: optInRuns ? runs.numRuns : slow ? 6 : 20 }
}

async function createRunning(store: AgentInvocationStore): Promise<void> {
  await store.create({ createdAt: timestamp, id: "a", observations: [], startedAt: timestamp, status: "running", traceId: "a", updatedAt: timestamp })
}

interface Harness {
  name: string
  fresh: () => Promise<AgentInvocationStore & Required<Pick<AgentInvocationStore, "delete">>>
  slow?: true
}

describe("Agent Invocation claim fencing", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "vitehub-agent-fencing-"))
  let libsql = createClient({ url: "file::memory:" })
  const pgPrefix = "fence_"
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
      fresh: async () => {
        const tables = await d1.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'vitehub_agent_*'").all<{ name: string }>()
        for (const { name } of tables.results) await d1.prepare(`DELETE FROM ${name}`).all()
        return createD1AgentInvocationStore({ database: d1, ...retention })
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
  const each = harnesses.map(harness => [harness.name, harness] as const)

  beforeAll(async () => {
    miniflare = new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('') } }" })
    d1 = await miniflare.getD1Database("DB")
    const definition = defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })
    const db = withDevPglite(createPostgresDatabase)(definition, { binding: "DB" }, { dataDir, migrationsDir: join(dataDir, "migrations") })
    const pglite = db.$client as { close: () => Promise<void> }
    postgres = agentInvocationPostgresClient(pglite, "fence")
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

  it.each(each)("%s refuses a reclaim and a terminal write by an owner that a takeover replaced", async (_name, harness) => {
    const store = await harness.fresh()
    await createRunning(store)
    expect(await store.claim("a", "w1", longLease)).toBe(true)
    expect(await store.claim("a", "w2", longLease, { replaceExisting: true })).toBe(true)
    await store.release("a", "w2")
    expect(await store.claim("a", "w1", longLease, { expectedClaimIds: ["w1"] })).toBe(false)
    expect(await store.claim("a", "w1", longLease)).toBe(false)
    expect(await store.update("a", { status: "completed", timestamp }, "w1")).toBeUndefined()
    expect(await store.claim("a", "w3", longLease)).toBe(true)
    expect((await store.update("a", { status: "completed", timestamp }, "w3"))?.status).toBe("completed")
  })

  it.each(each)("%s refuses a reclaim by an owner whose claim expired and was replaced", async (_name, harness) => {
    const store = await harness.fresh()
    await createRunning(store)
    expect(await store.claim("a", "w1", 1)).toBe(true)
    await sleep(5)
    expect(await store.claim("a", "sweep", longLease)).toBe(true)
    expect((await store.update("a", { error: { message: "stopped" }, status: "failed", timestamp }, "sweep"))?.status).toBe("failed")
    await store.release("a", "sweep")
    expect(await store.claim("a", "w1", longLease, { expectedClaimIds: ["w1"] })).toBe(false)
    expect(await store.claim("a", "w1", longLease)).toBe(false)
    expect(await store.update("a", { status: "completed", timestamp }, "w1")).toBeUndefined()
    expect((await store.get("a"))?.status).toBe("failed")
  })

  it.each(each)("%s lets an owner that released its own claim claim again", async (_name, harness) => {
    const store = await harness.fresh()
    await createRunning(store)
    expect(await store.claim("a", "w1", longLease)).toBe(true)
    await store.release("a", "w1")
    expect(await store.claim("a", "w1", longLease)).toBe(true)
    expect(await store.claim("a", "w1", longLease, { expectedClaimIds: ["w1"] })).toBe(true)
  })

  it.each(each)("%s forgets replaced claim owners when the Invocation is deleted", async (_name, harness) => {
    const store = await harness.fresh()
    await createRunning(store)
    expect(await store.claim("a", "w1", longLease)).toBe(true)
    expect(await store.claim("a", "w2", longLease, { replaceExisting: true })).toBe(true)
    expect((await store.update("a", { status: "completed", timestamp }, "w2"))?.status).toBe("completed")
    await store.release("a", "w2")
    expect(await store.delete("a")).toBe("deleted")
    await createRunning(store)
    expect(await store.claim("a", "w1", longLease)).toBe(true)
  })

  it.each(each)("%s fences replaced claim owners in any order of claims and releases", async (_name, harness) => {
    await fc.assert(fc.asyncProperty(fc.array(command, { maxLength: 24, size: "max" }), async (commands) => {
      const store = await harness.fresh()
      await createRunning(store)
      let holder: Owner | undefined
      let holderLease: "long" | "short" | "expired" = "long"
      const superseded = new Set<Owner>()
      for (const step of commands) {
        if (step.kind === "expire") {
          await sleep(3)
          if (holderLease === "short") holderLease = "expired"
          continue
        }
        if (step.kind === "release") {
          await store.release("a", step.owner)
          if (holder === step.owner) holder = undefined
          continue
        }
        if (step.kind === "update") {
          const updated = await store.update("a", { observation: { name: "agent.tool.call", sequence: 1, timestamp, type: "run" }, timestamp }, step.owner)
          expect(updated !== undefined, `update by ${step.owner} with holder ${holder}`).toBe(holder === step.owner)
          if (superseded.has(step.owner)) expect(updated).toBeUndefined()
          continue
        }
        const options = step.mode === "replace" ? { replaceExisting: true } : step.mode === "expected" ? { expectedClaimIds: [step.owner] } : undefined
        const claimed = await store.claim("a", step.owner, step.shortLease ? 1 : longLease, options)
        if (superseded.has(step.owner)) {
          expect(claimed, `${step.mode} claim by replaced ${step.owner}`).toBe(false)
          continue
        }
        const free = holder === undefined || holder === step.owner
        const expected: boolean | undefined = step.mode === "replace" || free
          ? true
          : step.mode === "expected" ? false : holderLease === "long" ? false : holderLease === "expired" ? true : undefined
        if (expected !== undefined) expect(claimed, `${step.mode} claim by ${step.owner} with holder ${holder} (${holderLease})`).toBe(expected)
        if (!claimed) continue
        if (holder !== undefined && holder !== step.owner) superseded.add(holder)
        holder = step.owner
        holderLease = step.shortLease ? "short" : "long"
      }
      for (const replaced of superseded) {
        expect(await store.claim("a", replaced, longLease, { replaceExisting: true })).toBe(false)
        expect(await store.update("a", { status: "completed", timestamp }, replaced)).toBeUndefined()
      }
    }), runsFor(harness.slow === true))
  }, optInRuns ? 3_600_000 : 60_000)
})
