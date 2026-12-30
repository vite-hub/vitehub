import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import postgres from "postgres"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { postgresAgentInvocationTables } from "../src/invocations/postgres.ts"
import { createPostgresAgentInvocationStore } from "../src/invocations/postgres-store.ts"

import type { AgentInvocationPostgresClient, AgentInvocationPostgresQuery } from "../src/invocations/postgres-store.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const timestamp = "2026-01-01T00:00:00.000Z"
const event = (index: number) => ({ attributes: { index, "vitehub.observation.id": `event:${index}` }, name: "agent.tool.call", timestamp, type: "run" as const })

describe.skipIf(!url)("Postgres Agent Invocation observation cache", () => {
  const schema = `vitehub_cache_${process.pid}`
  let admin: postgres.Sql
  let sql: postgres.Sql
  let tablePrefix: string
  let sequence = 0
  let fullReads = 0
  let failNextCommit = false

  const counted = (target: AgentInvocationPostgresQuery): AgentInvocationPostgresQuery => ({
    unsafe: (query, parameters) => {
      if (/o\.position::text AS position/.test(query)) fullReads++
      return target.unsafe(query, parameters)
    },
  })
  const client = (): AgentInvocationPostgresClient => ({
    ...counted(sql as unknown as AgentInvocationPostgresQuery),
    begin: <T>(run: (query: AgentInvocationPostgresQuery) => Promise<T>) => sql.begin(async (transaction) => {
      const out = await run(counted(transaction as unknown as AgentInvocationPostgresQuery))
      if (failNextCommit) {
        failNextCommit = false
        throw new Error("rolled back")
      }
      return out
    }) as unknown as Promise<T>,
  })
  const store = () => {
    const connection = client()
    return createPostgresAgentInvocationStore({ client: () => connection, maxAge: false, maxRecords: false, tablePrefix })
  }
  const stored = async (instance: ReturnType<typeof store>) => ((await instance.get("run"))?.observations ?? []).map(observation => observation.attributes?.index)
  const rows = async () => (await sql.unsafe(`SELECT count(*)::int AS rows FROM ${tablePrefix}invocations_observations`))[0]!.rows

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.unsafe(`CREATE SCHEMA ${schema}`)
    sql = postgres(url!, { connection: { search_path: schema }, max: 4, onnotice: () => {} })
  })
  beforeEach(async () => {
    tablePrefix = `cache_${++sequence}_`
    fullReads = 0
    failNextCommit = false
    const tables = postgresAgentInvocationTables({ tablePrefix })
    for (const statement of await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...tables }))) await sql.unsafe(statement.replaceAll('"public".', ""))
    await store().create({ createdAt: timestamp, id: "run", observations: [], status: "running", traceId: "trace", updatedAt: timestamp })
  })
  afterAll(async () => {
    await sql?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.end()
  })

  it("reads the stored observations once while one process keeps appending", async () => {
    const journal = store()
    for (let index = 1; index <= 40; index++) await journal.update("run", { appendObservation: event(index), timestamp })
    expect(fullReads).toBe(0)
    expect(await stored(journal)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
    expect(await rows()).toBe(40)
  })

  it("reloads observations when the client changes between operations", async () => {
    const journal = createPostgresAgentInvocationStore({ client, maxAge: false, maxRecords: false, tablePrefix })
    await journal.update("run", { appendObservation: event(1), timestamp })
    await journal.update("run", { status: "completed", timestamp })
    expect(fullReads).toBe(1)
    expect(await stored(store())).toEqual([1])
  })

  it("loses and repeats nothing when two processes alternate writes", async () => {
    const instances = [store(), store()]
    await instances[0]!.claim("run", "owner", 60_000)
    for (let index = 1; index <= 30; index++) await instances[index % 2]!.update("run", { appendObservation: event(index), timestamp }, "owner")
    const expected = Array.from({ length: 30 }, (_, index) => index + 1)
    expect(await stored(instances[0]!)).toEqual(expected)
    expect(await stored(instances[1]!)).toEqual(expected)
    expect(await rows()).toBe(30)
    expect(fullReads).toBeGreaterThan(0)
    expect(fullReads).toBeLessThanOrEqual(30)
  })

  it("includes an append committed while completion waits for the row lock", async () => {
    const journal = store()
    await journal.update("run", { appendObservation: event(1), timestamp })
    const complete = () => journal.update("run", { status: "completed", timestamp })
    let completion: ReturnType<typeof complete> | undefined
    await sql.begin(async (transaction) => {
      const writer = createPostgresAgentInvocationStore({
        client: () => ({ ...client(), begin: run => run(counted(transaction as unknown as AgentInvocationPostgresQuery)) }),
        maxAge: false,
        maxRecords: false,
        tablePrefix,
      })
      await writer.update("run", { appendObservation: event(2), timestamp })
      completion = complete()
      await vi.waitFor(async () => {
        const [row] = await transaction.unsafe(`SELECT EXISTS (
          SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        ) AS waiting`)
        expect(row?.waiting).toBe(true)
      })
    })
    await completion
    expect(await rows()).toBe(0)
    expect(await stored(store())).toEqual([1, 2])
  })

  it("isolates cached observations from append and duplicate results", async () => {
    const journal = store()
    for (const index of [1, 1]) {
      const result = await journal.update("run", { appendObservation: event(index), timestamp })
      const attributes = result?.observations[0]?.attributes
      expect(attributes?.index).toBe(1)
      Object.assign(attributes!, { index: 99 })
    }
    await journal.update("run", { status: "completed", timestamp })
    expect(await stored(store())).toEqual([1])
  })

  it("rereads after a claim is taken over mid-run and fences the old owner", async () => {
    const [first, second] = [store(), store()]
    await first.claim("run", "first", 60_000)
    for (let index = 1; index <= 5; index++) await first.update("run", { appendObservation: event(index), timestamp }, "first")
    const token = await first.getClaimToken("run")
    await second.claim("run", "second", 60_000, { replaceClaimToken: token })
    for (let index = 6; index <= 10; index++) await second.update("run", { appendObservation: event(index), timestamp }, "second")
    await expect(first.update("run", { appendObservation: event(99), timestamp }, "first")).resolves.toBeUndefined()
    expect(await stored(first)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(await rows()).toBe(10)
  })

  it("keeps the cache out of a rolled back write", async () => {
    const journal = store()
    for (let index = 1; index <= 3; index++) await journal.update("run", { appendObservation: event(index), timestamp })
    failNextCommit = true
    await expect(journal.update("run", { appendObservation: event(4), timestamp })).rejects.toThrow("rolled back")
    expect(await stored(journal)).toEqual([1, 2, 3])
    for (let index = 4; index <= 6; index++) await journal.update("run", { appendObservation: event(index), timestamp })
    expect(await stored(journal)).toEqual([1, 2, 3, 4, 5, 6])
    expect(await rows()).toBe(6)
    expect(fullReads).toBeLessThanOrEqual(1)
  })

  it("moves the observations into the record when the run ends", async () => {
    const journal = store()
    for (let index = 1; index <= 4; index++) await journal.update("run", { appendObservation: event(index), timestamp })
    await journal.update("run", { status: "completed", timestamp })
    expect(await rows()).toBe(0)
    expect(await stored(store())).toEqual([1, 2, 3, 4])
  })
})
