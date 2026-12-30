import { AsyncLocalStorage } from "node:async_hooks"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { resolve } from "node:path"

import postgres from "postgres"
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { defineDatabase } from "@vite-hub/database"
import { registerRunScope } from "@vite-hub/runtime/internal/run-scope"
import { createNodePostgresDatabase } from "../../database/src/runtime/node-postgres.ts"
import { createPostgresDatabase } from "../../database/src/runtime/postgres.ts"

import { queueCapabilities } from "../src/internal/capabilities.ts"
import { queueUnsupportedOptionsError } from "../src/errors.ts"
import { closePostgresQueues, createPostgresQueueRuntimeClient, resolvePostgresQueueConnection, startPostgresQueue } from "../src/internal/runtime/postgres-client.ts"
import { getQueueRuntimeJobStore, setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { createLocalQueueRuntimeClient } from "../src/internal/runtime/local-client.ts"
import { loadQueueClient, namedQueueHandle } from "../src/runtime/client.ts"
import { createQueueClient } from "../src/internal/runtime/create-client.ts"
import { isPostgresJsSql } from "../src/internal/postgres-driver.ts"
import { createPostgresQueueClient, createPostgresQueueEngine } from "../src/drivers/postgres.ts"
import { deferred } from "./support/deferred.ts"

import type { ChildProcess } from "node:child_process"
import type { PostgresQueueEngine, PostgresQueueEngineOptions } from "../src/drivers/postgres.ts"
import type { QueueDefinition, QueueJob, QueueTransaction } from "../src/types.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const workerFile = resolve(import.meta.dirname, "fixtures/postgres-queue-worker.ts")
const serverFile = resolve(import.meta.dirname, "fixtures/postgres-queue-server.ts")

const sql = url ? postgres(url, { max: 4, onnotice: () => {} }) : undefined
const engines: PostgresQueueEngine[] = []
const children: ChildProcess[] = []
const tables: string[] = []

async function closeDatabaseClient(client: unknown) {
  if ((!client || (typeof client !== "function" && typeof client !== "object")) || !("end" in client) || typeof client.end !== "function") {
    throw new Error("Expected a Postgres client with end()")
  }
  await client.end()
}

function isQueryable(value: unknown): value is { query: (...args: unknown[]) => unknown } {
  return typeof value === "object" && value !== null && "query" in value && typeof value.query === "function"
}

function table(): string {
  const name = `q_${randomUUID().replaceAll("-", "").slice(0, 12)}`
  tables.push(name)
  return name
}

function engine(options: Partial<PostgresQueueEngineOptions> & { definition?: Omit<QueueDefinition, "run">, run?: (job: QueueJob) => unknown, table: string }): PostgresQueueEngine {
  const definition: QueueDefinition = { ...options.definition, run: options.run ?? (() => undefined) }
  const created = createPostgresQueueEngine({
    load: async () => definition,
    missing: queue => new Error(`No Queue Definition ${queue}`),
    pollIntervalMs: 100,
    queues: () => options.run ? ["jobs"] : [],
    connection: { url: url! },
    ...options,
  })
  engines.push(created)
  return created
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error(`Timed out. Last value: ${JSON.stringify(value)}`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

function startWorker(name: string, queueTable: string, lockSeconds = 30): Promise<ChildProcess> {
  const child = spawn(process.execPath, [workerFile], {
    env: { ...process.env, LOCK_SECONDS: String(lockSeconds), QUEUE_TABLE: queueTable, VITEHUB_TEST_POSTGRES_URL: url, WORKER_NAME: name },
    stdio: ["ignore", "pipe", "pipe"],
  })
  children.push(child)
  let output = ""
  return new Promise((resolve, reject) => {
    child.stderr!.on("data", (chunk: Buffer) => { output += chunk })
    child.stdout!.on("data", (chunk: Buffer) => {
      output += chunk
      if (output.includes("ready")) resolve(child)
    })
    child.once("exit", code => reject(new Error(`Worker ${name} exited with ${code}: ${output}`)))
  })
}

function startServer(name: string, env: Record<string, string>): Promise<{ child: ChildProcess, output: () => string }> {
  const child = spawn(process.execPath, [serverFile], {
    env: { ...process.env, QUEUE_POSTGRES_URL: url, QUEUE_WORKERS: "", SERVER_NAME: name, VITEHUB_TEST_POSTGRES_URL: url, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  children.push(child)
  let output = ""
  return new Promise((resolve, reject) => {
    child.stderr!.on("data", (chunk: Buffer) => { output += chunk })
    child.stdout!.on("data", (chunk: Buffer) => {
      output += chunk
      if (output.includes("ready")) resolve({ child, output: () => output })
    })
    child.once("exit", code => reject(new Error(`Server ${name} exited with ${code}: ${output}`)))
  })
}

function exitCode(child: ChildProcess): Promise<number | null> {
  return child.exitCode !== null ? Promise.resolve(child.exitCode) : new Promise(resolve => child.once("exit", code => resolve(code)))
}

async function createRuns(queueTable: string) {
  await sql!`create table ${sql!(`${queueTable}_runs`)} (key text not null, worker text not null, attempts int not null, phase text not null)`
  tables.push(`${queueTable}_runs`)
}

afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL")
  await Promise.all(engines.splice(0).map(created => created.close()))
})

afterAll(async () => {
  if (!sql) return
  for (const name of tables) await sql`drop table if exists ${sql(name)}, ${sql(`${name}_dedupe`)}`
  await sql.end()
})

describe("postgres Queue connection", () => {
  const postgresDatabases = async () => ({ default: { db: { $client: postgres("postgres://user:secret@db.internal:5432/app") } } })

  it.each([
    ["postgres://user:example@password@db.internal:5432/jobs?application_name=test", "postgres://db.internal:5432/jobs"],
    ["postgres://user:example@password@first:5432,second:5433/jobs", "Postgres"],
  ])("describes the connection without credentials (%#)", (connectionUrl, location) => {
    const queue = engine({ connection: { url: connectionUrl }, table: "queue_jobs" })
    expect(queue.base).toBe(`${location} (table queue_jobs)`)
  })

  it("uses the client of the Database, and QUEUE_POSTGRES_URL overrides it", async () => {
    const { connection } = await resolvePostgresQueueConnection({ database: "default" }, postgresDatabases, { DATABASE_URL: "postgres://other/unrelated" })
    expect("client" in connection).toBe(true)
    expect(await resolvePostgresQueueConnection({ database: "default" }, postgresDatabases, { QUEUE_POSTGRES_URL: "postgres://jobs/queue" }))
      .toMatchObject({ connection: { url: "postgres://jobs/queue" } })
  })

  it("does not read DATABASE_URL", async () => {
    await expect(resolvePostgresQueueConnection({}, undefined, { DATABASE_URL: "postgres://other/unrelated" }))
      .rejects.toMatchObject({ code: "QUEUE_POSTGRES_MISSING_CONNECTION" })
    await expect(resolvePostgresQueueConnection({ database: "default" }, async () => ({ default: { db: {} } }), {}))
      .rejects.toMatchObject({ code: "QUEUE_POSTGRES_MISSING_CONNECTION" })
    await expect(resolvePostgresQueueConnection({ database: "default" }, postgresDatabases, { QUEUE_POSTGRES_URL: "libsql://jobs" }))
      .rejects.toMatchObject({ code: "QUEUE_POSTGRES_INVALID_URL" })
  })
})

describe.skipIf(!url)("postgres Queue provider", () => {
  it("starts with preprovisioned tables and a DML-only role", async () => {
    const admin = sql!
    const name = table()
    const schema = admin(`${name}_schema`)
    const roleName = `${name}_runtime`
    const role = admin(roleName)
    const connection = new URL(url!)
    connection.searchParams.set("search_path", `${name}_schema`)
    await admin`create schema ${schema}`
    let runtime: PostgresQueueEngine | undefined
    onTestFinished(async () => {
      await runtime?.close()
      await admin`drop schema ${schema} cascade`
      await admin`drop role if exists ${role}`
    })
    await admin`create role ${role}`
    await engine({ connection: { url: connection.href }, table: name }).status()
    await admin`drop index ${schema}.${admin(`${name}_dedupe_until`)}`
    await admin`grant usage on schema ${schema} to ${role}`
    await admin`grant select, insert, update, delete on all tables in schema ${schema} to ${role}`
    connection.searchParams.set("role", roleName)
    runtime = engine({ connection: { url: connection.href }, table: name })
    await runtime.start()
    await runtime.status()
    const client = createPostgresQueueClient(runtime, "jobs")
    const options = { dedupeFor: "1h", idempotencyKey: "key" } as const
    const [error, receipt] = await client.send({}, options)
    expect(error).toBeUndefined()
    expect(receipt).toEqual({ messageId: expect.any(String), status: "queued" })
    expect(await client.send({}, options)).toEqual([undefined, { messageId: receipt?.messageId, status: "duplicate" }])
  })

  it.each(["URL", "borrowed client"])("claims and retries jobs without postgres.js type discovery (%s)", async (source) => {
    const name = table()
    const connectionUrl = new URL(url!)
    connectionUrl.searchParams.set("fetch_types", "false")
    const client = source === "borrowed client" ? postgres(connectionUrl.href) : undefined
    const handled: unknown[] = []
    const consumer = engine({
      connection: client ? { client } : { url: connectionUrl.href },
      run: job => void handled.push(job.payload),
      table: name,
    })
    onTestFinished(async () => {
      await consumer.close()
      await client?.end()
    })
    await consumer.status()
    await sql!`insert into ${sql!(name)} (id, message_id, queue, payload, status) values (gen_random_uuid(), 'dead', 'jobs', '42', 'dead')`
    await consumer.start()
    await expect(consumer.retryDead("jobs")).resolves.toEqual({ retried: 1, skipped: [] })
    await until(async () => handled, values => values.includes(42), 4000)
  })

  it("handles an idle control pool connection being closed by Postgres", async () => {
    const connectionUrl = new URL(url!)
    connectionUrl.searchParams.set("options", "-c idle_session_timeout=1000")
    vi.stubEnv("VITEHUB_TEST_QUEUE_DATABASE_URL", connectionUrl.href)
    const definition = defineDatabase({ connection: { url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_QUEUE_DATABASE_URL" } } }, dialect: "postgresql", driver: "node-postgres", schema: {} })
    const db = createNodePostgresDatabase(definition, { binding: "DB" })
    const pool = db.$client
    if (!isQueryable(pool) || !("totalCount" in pool)) throw new Error("Expected a pg Pool")
    const consumer = engine({ connection: { client: pool }, table: table() })
    const warn = vi.spyOn(console, "warn")
    onTestFinished(async () => {
      warn.mockRestore()
      await consumer.close()
      await closeDatabaseClient(pool)
      vi.unstubAllEnvs()
    })
    await consumer.status()
    await Promise.all([
      until(async () => warn.mock.calls, calls => calls.some(([message]) => String(message).includes("idle postgres control connection")), 4000),
      until(async () => pool.totalCount, count => count === 0, 4000),
    ])
    await expect(consumer.status()).resolves.toMatchObject({ durability: "shared" })
  })

  it("creates the table once when several instances start at the same time", async () => {
    const name = table()
    const starts = Array.from({ length: 5 }, () => engine({ table: name }))
    await expect(Promise.all(starts.map(created => created.status()))).resolves.toHaveLength(5)
    const [{ count }] = await sql!<{ count: number }[]>`select count(*)::int as count from pg_tables where tablename = ${name}`
    expect(count).toBe(1)
  })

  it("runs a job once with its payload, then deletes it", async () => {
    const name = table()
    const ran: QueueJob[] = []
    const consumer = engine({ run: job => void ran.push(job), table: name })
    await consumer.start()
    const client = createPostgresQueueClient(consumer, "jobs")
    const [error, sent] = await client.send({ hello: "world" })
    expect(error).toBeUndefined()
    expect(sent).toEqual({ messageId: expect.stringMatching(/^queue_/), status: "queued" })
    const [, nullSent] = await client.send(null)
    const [, emptySent] = await client.send(undefined)
    await until(async () => ran.length, count => count === 3)
    expect(ran.find(job => job.id === sent?.messageId)).toEqual({ attempts: 1, enqueuedAt: expect.any(Date), id: sent?.messageId, payload: { hello: "world" }, retry: expect.any(Function), signal: expect.any(AbortSignal) })
    expect(ran.find(job => job.id === nullSent!.messageId)?.payload).toBeNull()
    expect(ran.find(job => job.id === emptySent!.messageId)?.payload).toBeUndefined()
    await until(() => consumer.jobs(), jobs => jobs.length === 0)
  })

  it("rejects the enqueue options that the local provider rejects", async () => {
    const client = createPostgresQueueClient(engine({ table: table() }), "jobs")
    const [error] = await client.send({}, { contentType: "json" })
    expect(error?.code).toBe("QUEUE_OPERATION_UNSUPPORTED")
  })

  it("limits running handlers even when the planner favors a nested loop", async () => {
    const name = table()
    const producer = engine({ table: name })
    const client = createPostgresQueueClient(producer, "jobs")
    await client.send(0)
    await sql!`alter table ${sql!(name)} set (autovacuum_enabled = false)`
    await sql!`analyze ${sql!(name)}`
    for (let offset = 1; offset < 200; offset += 100) {
      await client.sendBatch(Array.from({ length: Math.min(100, 200 - offset) }, (_, index) => ({ payload: offset + index })))
    }
    const connection = postgres(url!, {
      max: 1,
      connection: {
        enable_hashjoin: "off", enable_mergejoin: "off", enable_material: "off", enable_hashagg: "off", enable_sort: "off",
      },
    })
    const gate = deferred()
    let active = 0
    let peak = 0
    const handler = async () => {
      peak = Math.max(peak, ++active)
      await gate.promise
      active--
    }
    const consumer = engine({
      connection: { client: connection },
      run: handler,
      load: async () => ({ concurrency: 2, run: handler }),
      table: name,
    })
    try {
      await consumer.start()
      await until(async () => peak, count => count > 0)
      expect(peak).toBe(2)
      expect(await consumer.jobs({ state: "running" })).toHaveLength(2)
    }
    finally {
      const closed = consumer.close()
      gate.resolve()
      await closed
      await connection.end()
    }
  })

  it("keeps an expired local delivery tracked when renewals fail", async () => {
    const name = table()
    const gate = deferred()
    const started: QueueJob[] = []
    const handler = async (job: QueueJob) => {
      started.push(job)
      await gate.promise
    }
    const consumer = engine({ run: handler, load: async () => ({ concurrency: 2, run: handler }), lockSeconds: 1, table: name })
    await consumer.status()
    await sql!.unsafe(`create function ${name}_reject_renew() returns trigger language plpgsql as $$
      begin
        if new.status = 'running' and new.attempts = old.attempts then
          raise exception 'renew unavailable';
        end if;
        return new;
      end $$`)
    await sql!.unsafe(`create trigger reject_renew before update on ${name} for each row execute function ${name}_reject_renew()`)
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    onTestFinished(async () => {
      gate.resolve()
      await consumer.close()
      errors.mockRestore()
      await sql!.unsafe(`drop function ${name}_reject_renew() cascade`)
    })
    await consumer.start()
    await createPostgresQueueClient(consumer, "jobs").send({})
    await until(async () => started.length, count => count > 0)
    await new Promise(resolve => setTimeout(resolve, 1500))
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("cannot renew"), expect.any(Error))
    expect(started).toHaveLength(1)
    expect(started[0]?.signal).toMatchObject({ aborted: true, reason: { code: "QUEUE_CLAIM_LOST" } })
    expect((await consumer.jobs())[0]?.attempts).toBe(1)
    let drained = false
    const closed = consumer.close().then(() => { drained = true })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(drained).toBe(false)
    gate.resolve()
    await closed
    const rows = await sql!`select attempts, status from ${sql!(name)}`
    expect(rows).toEqual([{ attempts: 1, status: "running" }])
  })

  it.each(["complete", "retry", "dead"] as const)("does not %s a superseded claim with the same worker ID", async (outcome) => {
    const name = table()
    const gate = deferred()
    let started = false
    const consumer = engine({
      run: async () => {
        started = true
        await gate.promise
        if (outcome === "dead") throw queueUnsupportedOptionsError({ contentType: "json" }, "postgres", queueCapabilities("postgres"))
        if (outcome !== "complete") throw new Error("handler failed")
      },
      table: name,
      workerId: "reused-worker",
    })
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    onTestFinished(async () => {
      gate.resolve()
      await consumer.close()
      errors.mockRestore()
    })
    await consumer.start()
    await createPostgresQueueClient(consumer, "jobs").send({})
    await until(async () => started, value => value)
    await sql!`update ${sql!(name)} set attempts = 2, locked_until = now() + interval '60 seconds'`
    gate.resolve()
    await consumer.close()
    const rows = await sql!`select status, attempts, locked_by, locked_until > now() + interval '30 seconds' as held from ${sql!(name)}`
    expect(rows).toEqual([expect.objectContaining({ status: "running", attempts: 2, locked_by: "reused-worker", held: true })])
  })

  it("aborts a handler whose claim another worker took, and drops its staged writes", async () => {
    const name = table()
    const staged = new AsyncLocalStorage<string[]>()
    const attempts: { outcome?: "committed" | "dropped", writes: string[] }[] = []
    registerRunScope(async (run) => {
      const attempt: (typeof attempts)[number] = { writes: [] }
      attempts.push(attempt)
      try {
        await staged.run(attempt.writes, run)
      }
      catch (error) {
        attempt.outcome = "dropped"
        throw error
      }
      attempt.outcome = "committed"
    })
    const stalled = deferred()
    const second = deferred()
    let first: QueueJob | undefined
    const w1 = engine({
      run: async (job) => {
        first = job
        staged.getStore()?.push("w1")
        await stalled.promise
      },
      lockSeconds: 1,
      table: name,
      workerId: "w1",
    })
    await w1.status()
    await sql!.unsafe(`create function ${name}_reject_renew() returns trigger language plpgsql as $$
      begin
        if new.status = 'running' and new.attempts = old.attempts then
          raise exception 'renew unavailable';
        end if;
        return new;
      end $$`)
    await sql!.unsafe(`create trigger reject_renew before update on ${name} for each row execute function ${name}_reject_renew()`)
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await w1.start()
      await createPostgresQueueClient(w1, "jobs").send({})
      await until(async () => first, job => job !== undefined)
      const w2 = engine({ run: () => second.promise, table: name, workerId: "w2" })
      await w2.start()
      await until(async () => (await sql!`select locked_by from ${sql!(name)}`)[0]?.locked_by, worker => worker === "w2")
      await sql!.unsafe(`drop function ${name}_reject_renew() cascade`)
      await until(async () => first!.signal.aborted, aborted => aborted)
      expect(first!.signal.reason).toMatchObject({ code: "QUEUE_CLAIM_LOST" })
      const attempt = await until(async () => attempts.find(entry => entry.writes.includes("w1")), entry => entry?.outcome !== undefined)
      expect(attempt?.outcome).toBe("dropped")
      const rows = await sql!`select status, attempts, locked_by, last_error from ${sql!(name)}`
      expect(rows).toEqual([{ status: "running", attempts: 2, locked_by: "w2", last_error: null }])
    }
    finally {
      stalled.resolve()
      second.resolve()
      errors.mockRestore()
      await sql!.unsafe(`drop function if exists ${name}_reject_renew() cascade`)
    }
  })

  it("honors delay", async () => {
    const name = table()
    const ranAt: number[] = []
    const consumer = engine({ run: () => void ranAt.push(Date.now()), table: name })
    await consumer.start()
    const sentAt = Date.now()
    await createPostgresQueueClient(consumer, "jobs").send({}, { delay: "2s" })
    expect((await consumer.jobs())[0]).toMatchObject({ state: "pending" })
    await until(async () => ranAt.length, count => count === 1, 10_000)
    expect(ranAt[0]! - sentAt).toBeGreaterThanOrEqual(1900)
    expect(ranAt[0]! - sentAt).toBeLessThan(4000)
  })

  it("dedupes jobs with the same idempotencyKey while the first one is live", async () => {
    const name = table()
    const producer = engine({ table: name })
    const client = createPostgresQueueClient(producer, "jobs")
    const [, first] = await client.send({ n: 1 }, { delay: "1m", idempotencyKey: "order-1" })
    const [, second] = await client.send({ n: 2 }, { delay: "1m", idempotencyKey: "order-1" })
    const [, batch] = await client.sendBatch([{ payload: { n: 3 }, idempotencyKey: "order-2" }, { payload: { n: 4 }, idempotencyKey: "order-2" }, { payload: { n: 5 }, idempotencyKey: "order-1" }], { delay: "1m" })
    expect(first).toEqual({ messageId: expect.any(String), status: "queued" })
    expect(second).toEqual({ messageId: first?.messageId, status: "duplicate" })
    expect(batch).toEqual([
      { messageId: expect.any(String), status: "queued" },
      { messageId: batch?.[0]?.messageId, status: "duplicate" },
      { messageId: first?.messageId, status: "duplicate" },
    ])
    expect(await producer.jobs()).toHaveLength(2)
    expect((await producer.job(first!.messageId!))?.payload).toEqual({ n: 1 })
    const [, other] = await createPostgresQueueClient(producer, "other").send({}, { delay: "1m", idempotencyKey: "order-1" })
    expect(other?.messageId).not.toBe(first?.messageId)
  })

  it("keeps a key taken for dedupeFor after the job has run, until the window ends", async () => {
    const producer = engine({ table: table() })
    const client = createPostgresQueueClient(producer, "jobs")
    const [, first] = await client.send({ n: 1 }, { dedupeFor: "1h", idempotencyKey: "capture:a.com" })
    await producer.clear()
    expect(await producer.jobs()).toHaveLength(0)

    const [, again] = await client.send({ n: 2 }, { idempotencyKey: "capture:a.com" })
    expect(again?.messageId).toBe(first?.messageId)
    expect(await producer.jobs()).toHaveLength(0)
    const [, other] = await client.send({ n: 3 }, { dedupeFor: "1h", idempotencyKey: "capture:b.com" })
    expect(other?.messageId).not.toBe(first?.messageId)

    await sql!.unsafe(`update "${tables.at(-1)}_dedupe" set until = now() - interval '1 second'`)
    const [, next] = await client.send({ n: 4 }, { dedupeFor: "1h", idempotencyKey: "capture:a.com" })
    expect(next?.messageId).not.toBe(first?.messageId)
    expect(await producer.jobs()).toHaveLength(2)
    expect((await client.send({}, { dedupeFor: "1h" }))[0]).toMatchObject({ code: "QUEUE_DEDUPE_NEEDS_KEY" })
  })

  it("holds the accepted ID when a live job gains a dedupe window", async () => {
    const producer = engine({ table: table() })
    const client = createPostgresQueueClient(producer, "jobs")
    const key = { idempotencyKey: "existing" }
    const [error, first] = await client.send({}, { ...key, delay: "1h" })
    expect(error).toBeUndefined()
    expect(first).toEqual({ messageId: expect.any(String), status: "queued" })
    const duplicate = { ...first, status: "duplicate" }
    expect(await client.send({}, { ...key, dedupeFor: "1h" })).toEqual([undefined, duplicate])
    const [job] = await producer.jobs()
    await sql!`delete from ${sql!(tables.at(-1)!)} where message_id = ${job!.id}`
    expect(await client.send({}, key)).toEqual([undefined, duplicate])
    expect(await client.send({}, { ...key, dedupeFor: "1h" })).toEqual([undefined, duplicate])
    expect(await producer.jobs()).toEqual([])
  })

  it("pages jobs with a cursor, keeps jobs created at the same time once, and ends without a cursor", async () => {
    const producer = engine({ table: table() })
    const client = createPostgresQueueClient(producer, "jobs")
    const [, first] = await client.sendBatch(Array.from({ length: 7 }, (_, index) => ({ payload: { n: index } })), { delay: "1m" })
    const [, second] = await client.sendBatch([{ payload: { n: 7 } }, { payload: { n: 8 } }], { delay: "1m" })
    const sent = [...first!, ...second!].map(result => result.messageId!)

    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await producer.jobsPage({ cursor, limit: 4 })
      expect(page.jobs.length).toBeLessThanOrEqual(4)
      seen.push(...page.jobs.map(job => job.id))
      cursor = page.cursor
      pages += 1
    } while (cursor)

    expect(pages).toBe(3)
    expect(seen).toHaveLength(9)
    expect(seen.toSorted()).toEqual(sent.toSorted())
    expect(new Set(seen).size).toBe(9)
    expect((await producer.jobsPage({ limit: 9 })).cursor).toBeUndefined()
    expect((await producer.jobsPage({ limit: 4, state: "pending" })).jobs).toHaveLength(4)
    await expect(producer.jobsPage({ cursor: "not-a-cursor" })).rejects.toMatchObject({ code: "QUEUE_JOBS_CURSOR_INVALID" })
    await expect(producer.jobsPage({ cursor: Buffer.from(JSON.stringify({ at: "x", id: "y" })).toString("base64url") })).rejects.toMatchObject({ code: "QUEUE_JOBS_CURSOR_INVALID" })
    const invalidPosition = Buffer.from(JSON.stringify({ at: "2030-02-31T00:00:00+00:00", id: "00000000-0000-4000-8000-000000000001" })).toString("base64url")
    await expect(producer.jobsPage({ cursor: invalidPosition })).rejects.toMatchObject({ code: "QUEUE_JOBS_CURSOR_INVALID" })
  })

  it("orders pages by time, not by the text of the time", async () => {
    const name = table()
    const producer = engine({ table: name })
    const [, sent] = await createPostgresQueueClient(producer, "jobs").sendBatch([{ payload: 1 }, { payload: 2 }], { delay: "1m" })
    await sql!`update ${sql!(name)} set created_at = '2030-01-01 00:00:00.5+00' where message_id = ${sent![0]!.messageId!}`
    await sql!`update ${sql!(name)} set created_at = '2030-01-01 00:00:00.49+00' where message_id = ${sent![1]!.messageId!}`

    const page = await producer.jobsPage({ limit: 1 })
    expect(page.jobs.map(job => job.id)).toEqual([sent![0]!.messageId])
    expect((await producer.jobsPage({ cursor: page.cursor, limit: 1 })).jobs.map(job => job.id)).toEqual([sent![1]!.messageId])
  })

  it("stores no job of a batch that breaks a rule", async () => {
    const producer = engine({ table: table() })
    const [error] = await createPostgresQueueClient(producer, "jobs").sendBatch([{ payload: 1 }, { payload: 2, delay: "-1s" as never }])
    expect(error?.code).toBe("RUNTIME_DURATION_INVALID")
    expect(await producer.jobs()).toEqual([])
  })

  it("sends a batch in the same number of statements at any size, and runs it in the order it was sent", async () => {
    const name = table()
    const statements: string[] = []
    const connection = postgres(url!, { debug: (_connection, query) => { statements.push(query) }, max: 2, onnotice: () => {} })
    onTestFinished(() => connection.end())
    const seen: unknown[] = []
    const consumer = engine({ connection: { client: connection }, definition: { concurrency: 1 }, run: (job) => { seen.push(job.payload) }, table: name })
    const client = createPostgresQueueClient(consumer, "jobs")
    const batch = (size: number, key: string) => Array.from({ length: size }, (_, index) => ({
      payload: index === 1 ? null : index,
      ...(index % 3 === 0 ? { idempotencyKey: `${key}:${index % 30}` } : {}),
    }))
    await client.sendBatch(batch(2, "warm"), { delay: "1h" })
    statements.length = 0
    await client.sendBatch(batch(2, "small"), { delay: "1h" })
    const small = statements.length
    statements.length = 0
    const [error, sent] = await client.sendBatch(batch(300, "large"))
    expect(error).toBeUndefined()
    expect(statements).toHaveLength(small)
    expect(statements.filter(text => text.includes(`insert into "${name}"`))).toHaveLength(1)

    const unkeyedOrFirstOfKey = Array.from({ length: 300 }, (_, index) => index).filter(index => index % 3 !== 0 || index < 30)
    expect(sent!.filter(result => result.status === "queued")).toHaveLength(unkeyedOrFirstOfKey.length)
    expect(sent![60]).toEqual({ messageId: sent![0]!.messageId, status: "duplicate" })
    expect(new Set(sent!.map(result => result.messageId)).size).toBe(unkeyedOrFirstOfKey.length)
    const [ties] = await sql!`select count(*) - count(distinct run_at) as n from ${sql!(name)} where run_at < now() + interval '1 minute'`
    expect(Number(ties!.n)).toBe(0)

    await consumer.start()
    await until(async () => seen.length, count => count === unkeyedOrFirstOfKey.length)
    expect(seen).toEqual(unkeyedOrFirstOfKey.map(index => index === 1 ? null : index))
  })

  it("gives the jobs of one send the same dedupe result as separate sends", async () => {
    const name = table()
    const producer = engine({ table: name })
    const enqueue = (entries: { dedupeSeconds?: number, idempotencyKey?: string }[]) => producer.enqueue("jobs", entries.map(entry => ({ ...entry, delaySeconds: 60, id: randomUUID(), payload: null })))
    const [held] = await enqueue([{ dedupeSeconds: 3600, idempotencyKey: "held" }])
    const [live] = await enqueue([{ idempotencyKey: "live" }])
    await sql!`delete from ${sql!(name)} where idempotency_key = 'held'`

    const ids = await enqueue([
      { idempotencyKey: "held" },
      { dedupeSeconds: 60, idempotencyKey: "held" },
      { dedupeSeconds: 60, idempotencyKey: "live" },
      { idempotencyKey: "late-window" },
      { dedupeSeconds: 60, idempotencyKey: "late-window" },
      { dedupeSeconds: 60, idempotencyKey: "window" },
      { dedupeSeconds: 3600, idempotencyKey: "window" },
      {},
    ])
    expect(ids).toEqual([held, held, live, ids[3], ids[3], ids[5], ids[5], ids[7]])
    expect(new Set(ids).size).toBe(5)
    expect((await producer.jobs()).map(job => job.id).sort()).toEqual([live, ids[3], ids[5], ids[7]].sort())
    const holds = await sql!`select idempotency_key as key, message_id as id, until > now() + interval '10 minutes' as long from ${sql!(`${name}_dedupe`)} order by 1`
    expect(holds.map(row => ({ ...row }))).toEqual([
      { id: held, key: "held", long: true },
      { id: ids[3], key: "late-window", long: false },
      { id: live, key: "live", long: false },
      { id: ids[5], key: "window", long: false },
    ])
  })

  it("retries with backoff, keeps a dead job after 4 attempts, and retries it on request", async () => {
    const name = table()
    const attempts: number[] = []
    let fail = true
    const consumer = engine({
      run: (job) => {
        attempts.push(job.attempts)
        if (fail) throw new Error("boom")
      },
      retryDelayMs: () => 100,
      table: name,
    })
    await consumer.start()
    const [, sent] = await createPostgresQueueClient(consumer, "jobs").send({ key: 1 })
    const id = sent!.messageId!
    await until(() => consumer.jobs({ state: "dead" }), jobs => jobs.length === 1)
    expect(attempts).toEqual([1, 2, 3, 4])
    const dead = await consumer.job(id)
    expect(dead).toMatchObject({ attempts: 4, error: { message: "[vitehub] Queue Delivery failed." }, payload: { key: 1 }, state: "dead" })
    expect(dead?.failedAt).toEqual(expect.any(Date))
    expect(await consumer.status()).toMatchObject({ durability: "shared", queues: { jobs: { dead: 1, pending: 0, running: 0 } } })

    fail = false
    expect(await consumer.retry(id)).toMatchObject({ attempts: 0, state: "pending" })
    await until(() => consumer.jobs(), jobs => jobs.length === 0)
    expect(attempts.at(-1)).toBe(1)
    expect(await consumer.retry(id)).toBe("missing")
  })

  it("keeps a job through an 8 second outage with retries of the Queue Definition", async () => {
    const attempts: number[] = []
    const outageEnds = Date.now() + 8_000
    const consumer = engine({
      definition: { retries: { backoff: "constant", delay: "1s", limit: 10 } },
      run: (job) => {
        attempts.push(job.attempts)
        if (Date.now() < outageEnds) throw new Error("ECONNREFUSED")
      },
      table: table(),
    })
    await consumer.start()
    const [, sent] = await createPostgresQueueClient(consumer, "jobs").send({ key: 1 })
    const jobs = await until(() => consumer.jobs(), jobs => jobs.length === 0 || jobs[0]?.state === "dead", 20_000)
    expect(jobs).toEqual([])
    expect(attempts.length).toBeGreaterThan(4)
    expect(attempts.length).toBeLessThanOrEqual(11)
    expect(await consumer.job(sent!.messageId!)).toBeUndefined()
  }, 30_000)

  it("waits the default 10 seconds before the first retry", async () => {
    const consumer = engine({ run: () => { throw new Error("boom") }, table: table() })
    await consumer.start()
    const failed = Date.now()
    const [, sent] = await createPostgresQueueClient(consumer, "jobs").send({})
    const [job] = await until(() => consumer.jobs(), jobs => jobs[0]?.attempts === 1 && jobs[0].state === "pending", 10_000)
    expect(job!.availableAt.getTime()).toBeGreaterThanOrEqual(failed + 9_000)
    expect(await consumer.job(sent!.messageId!)).toMatchObject({ attempts: 1, state: "pending" })
  }, 20_000)

  it("caps the retry wait at retries.maxDelay", async () => {
    const consumer = engine({ definition: { retries: { delay: "1h", maxDelay: "3s" } }, run: () => { throw new Error("boom") }, table: table() })
    await consumer.start()
    const failed = Date.now()
    await createPostgresQueueClient(consumer, "jobs").send({})
    const [job] = await until(() => consumer.jobs(), jobs => jobs[0]?.attempts === 1 && jobs[0].state === "pending", 10_000)
    expect(job!.availableAt.getTime()).toBeGreaterThanOrEqual(failed + 2_000)
    expect(job!.availableAt.getTime()).toBeLessThan(failed + 10_000)
  }, 20_000)

  it("runs a job again after the job.retry delay and counts the attempt", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const attempts: number[] = []
    const consumer = engine({ run: (job) => { attempts.push(job.attempts); return job.attempts === 1 ? job.retry({ delay: "2s" }) : undefined }, table: table() })
    await consumer.start()
    const started = Date.now()
    const [, sent] = await createPostgresQueueClient(consumer, "jobs").send({})
    const [job] = await until(() => consumer.jobs(), jobs => jobs[0]?.attempts === 1 && jobs[0].state === "pending", 10_000)
    expect(job!.availableAt.getTime()).toBeGreaterThanOrEqual(started + 1_000)
    expect(job!.error).toBeUndefined()
    await until(() => consumer.job(sent!.messageId!), found => found === undefined, 10_000)
    expect(attempts).toEqual([1, 2])
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_000)
    expect(report).not.toHaveBeenCalledWith("[vitehub:queue] Queue Delivery failed.", expect.anything())
  }, 20_000)

  it.each([
    ["QUEUE_RETRY_EXHAUSTED", { delay: "0s" }, 2],
    ["QUEUE_RETRY_DELAY_TOO_LONG", { delay: "2h" }, 1],
  ] as const)("keeps a job as a dead job with %s after job.retry(%j)", async (code, options, attempts) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const consumer = engine({ definition: { retries: { limit: 1 } }, run: job => job.retry(options), table: table() })
    await consumer.start()
    await createPostgresQueueClient(consumer, "jobs").send({})
    const [job] = await until(() => consumer.jobs(), jobs => jobs[0]?.state === "dead", 10_000)
    expect(job).toMatchObject({ attempts, error: { code } })
  }, 20_000)

  it("fails a job at its timeout, aborts its signal, and runs the next job in the freed slot", async () => {
    const name = table()
    const ran: unknown[] = []
    let aborted: unknown
    const consumer = engine({
      definition: { timeout: "1s" },
      drainTimeoutMs: 100,
      run: (job) => {
        if (job.payload !== "stuck") return void ran.push(job.payload)
        job.signal.addEventListener("abort", () => { aborted = job.signal.reason })
        return new Promise(() => {})
      },
      lockSeconds: 2,
      retryDelayMs: () => 60_000,
      table: name,
    })
    await consumer.start()
    const client = createPostgresQueueClient(consumer, "jobs")
    const [, stuck] = await client.send("stuck")
    await client.send("next")
    await until(async () => ran, values => values.includes("next"), 10_000)
    expect(await consumer.job(stuck!.messageId!)).toMatchObject({ attempts: 1, error: { code: "QUEUE_JOB_TIMEOUT" }, state: "pending" })
    expect(aborted).toMatchObject({ code: "QUEUE_JOB_TIMEOUT" })
  }, 20_000)

  it("keeps every dead job until it is retried or cleared", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const name = table()
    const consumer = engine({
      run: () => { throw queueUnsupportedOptionsError({ contentType: "json" }, "postgres", queueCapabilities("postgres")) },
      table: name,
    })
    onTestFinished(() => {
      log.mockRestore()
    })
    const ids = await consumer.enqueue("jobs", Array.from({ length: 105 }, (_, n) => ({ id: `job-${n}`, payload: n })))
    await consumer.start()
    await until(() => consumer.status(), status => status.queues.jobs?.pending === 0 && status.queues.jobs.running === 0)
    expect((await consumer.status()).queues.jobs).toEqual({ dead: 105, pending: 0, running: 0 })
    expect(await consumer.job(ids[0]!)).toMatchObject({ error: { code: "QUEUE_OPERATION_UNSUPPORTED" }, payload: 0, state: "dead" })
    expect(await consumer.clear({ state: "dead" })).toBe(105)
  })

  it("runs jobs on the connection of a Database whose URL comes from another variable", async () => {
    const saved = { DATABASE_URL: process.env.DATABASE_URL, QUEUE_POSTGRES_URL: process.env.QUEUE_POSTGRES_URL }
    tables.push("vitehub_queue_jobs")
    process.env.DATABASE_URL = "postgres://nobody:nothing@127.0.0.1:1/unrelated"
    delete process.env.QUEUE_POSTGRES_URL
    process.env.VITEHUB_TEST_QUEUE_DATABASE_URL = url
    const definition = defineDatabase({ connection: { url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_QUEUE_DATABASE_URL" } } }, dialect: "postgresql", schema: {} })
    const db = createPostgresDatabase(definition, { binding: "DB" })
    const ran: QueueJob[] = []
    setQueueRuntimeRegistry({ jobs: async () => ({ run: (job: QueueJob) => void ran.push(job) }) })
    onTestFinished(async () => {
      await closePostgresQueues()
      setQueueRuntimeRegistry(undefined)
      Object.assign(process.env, saved)
      if (saved.DATABASE_URL === undefined) delete process.env.DATABASE_URL
      if (saved.QUEUE_POSTGRES_URL === undefined) delete process.env.QUEUE_POSTGRES_URL
      await expect(db.execute("select 1")).resolves.toBeDefined()
      await (db.$client as postgres.Sql).end()
    })
    startPostgresQueue({ database: "default", driver: "postgres" }, async () => ({ default: { db } }))
    const client = await createPostgresQueueRuntimeClient({ database: "default", driver: "postgres", queue: "jobs" })
    const [error] = await client.send({ n: 1 })
    expect(error).toBeUndefined()
    await client.send({ n: 2 }, { delay: "1m" })
    await until(async () => ran.length, count => count === 1, 10_000)
    expect(ran[0]?.payload).toEqual({ n: 1 })
    const store = await getQueueRuntimeJobStore()
    expect(store?.base).toBe(`postgres://${new URL(url!).hostname}:${new URL(url!).port}${new URL(url!).pathname} (table vitehub_queue_jobs)`)
    const [pending] = await store!.jobs()
    expect(pending?.availableAt).toBeInstanceOf(Date)
    expect(pending!.availableAt.getTime() - Date.now()).toBeGreaterThan(50_000)
  })

  it("runs jobs on the pg Pool of a node-postgres Database when postgres.js is not installed", async () => {
    tables.push("vitehub_queue_jobs")
    vi.stubEnv("QUEUE_POSTGRES_URL", undefined)
    vi.stubEnv("VITEHUB_TEST_QUEUE_DATABASE_URL", url!)
    vi.doMock("postgres", () => {
      throw new Error("Cannot find package 'postgres'")
    })
    await expect(import("postgres")).rejects.toThrow()
    const definition = defineDatabase({ connection: { url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_QUEUE_DATABASE_URL" } } }, dialect: "postgresql", driver: "node-postgres", schema: {} })
    const db = createNodePostgresDatabase(definition, { binding: "DB" })
    const pool = db.$client
    if (!isQueryable(pool)) throw new Error("Expected a pg Pool")
    const query = vi.spyOn(pool, "query")
    const queue = `node_postgres_${randomUUID()}`
    const ran: unknown[] = []
    const config = { database: "default", driver: "postgres" } as const
    setQueueRuntimeRegistry({ [queue]: async () => ({ run: (job: QueueJob) => void ran.push(job.payload) }) })
    setQueueRuntimeConfig(config, createPostgresQueueRuntimeClient)
    onTestFinished(async () => {
      vi.doUnmock("postgres")
      await closePostgresQueues()
      setQueueRuntimeConfig(undefined)
      setQueueRuntimeRegistry(undefined)
      await expect(db.execute("select 1")).resolves.toBeDefined()
      await closeDatabaseClient(db.$client)
      vi.unstubAllEnvs()
    })
    startPostgresQueue(config, async () => ({ default: { db } }))
    expect((await namedQueueHandle(queue).send("job"))[0]).toBeUndefined()
    expect((await namedQueueHandle(queue).send("later", { delay: "1m" }))[0]).toBeUndefined()
    await until(async () => ran, values => values.includes("job"), 8000)
    const store = await getQueueRuntimeJobStore()
    expect(store?.base).toBe(`postgres://${new URL(url!).hostname}:${new URL(url!).port}${new URL(url!).pathname} (table vitehub_queue_jobs)`)
    await until(() => store!.jobs({ queue }), jobs => jobs.length === 1 && jobs[0]?.state === "pending")
    expect(await store!.clear({ queue })).toBe(1)
    expect(query.mock.calls.some(([text]) => String(text).includes("vitehub_queue_jobs"))).toBe(true)
    await db.transaction(async (tx) => {
      expect((await namedQueueHandle(queue).send("in-transaction", { transaction: tx }))[0]).toBeUndefined()
    })
    await until(async () => ran, values => values.includes("in-transaction"), 8000)
  })

  it.each(["send", "job operation", "worker poll"])("follows Database connection replacement through %s", async (refresh) => {
    tables.push("vitehub_queue_jobs")
    vi.stubEnv("QUEUE_POSTGRES_URL", undefined)
    vi.stubEnv("VITEHUB_TEST_QUEUE_DATABASE_URL", url!)
    const definition = defineDatabase({ connection: { url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_QUEUE_DATABASE_URL" } } }, dialect: "postgresql", schema: {} })
    const db = createPostgresDatabase(definition, { binding: "DB" })
    const queue = `connection_${randomUUID()}`
    const ran: unknown[] = []
    const config = { database: "default", driver: "postgres" } as const
    setQueueRuntimeRegistry({ [queue]: async () => ({ run: (job: QueueJob) => void ran.push(job.payload) }) })
    setQueueRuntimeConfig(config, createPostgresQueueRuntimeClient)
    onTestFinished(async () => {
      await closePostgresQueues()
      setQueueRuntimeConfig(undefined)
      setQueueRuntimeRegistry(undefined)
      await (db.$client as postgres.Sql).end()
      vi.unstubAllEnvs()
    })
    startPostgresQueue(config, async () => ({ default: { db } }))
    const held = await loadQueueClient(queue)
    expect((await held.send("before"))[0]).toBeUndefined()
    await until(async () => ran, values => values.includes("before"))
    const previous = db.$client as postgres.Sql
    const replacement = new URL(url!)
    replacement.searchParams.set("application_name", `queue-${randomUUID()}`)
    process.env.VITEHUB_TEST_QUEUE_DATABASE_URL = replacement.href
    await db.execute("select 1")
    expect(db.$client).not.toBe(previous)
    await previous.end()

    if (refresh === "job operation") await (await getQueueRuntimeJobStore())!.jobs()
    if (refresh === "worker poll") {
      const producer = engine({ connection: { client: sql! }, table: "vitehub_queue_jobs" })
      await createPostgresQueueClient(producer, queue).send("external")
      await until(async () => ran, values => values.includes("external"), 8000)
    }
    expect(await loadQueueClient(queue)).toBe(held)
    expect((await held.send("held"))[0]).toBeUndefined()
    expect((await namedQueueHandle(queue).send("named"))[0]).toBeUndefined()
    expect((await held.sendBatch([{ payload: "batch" }]))[0]).toBeUndefined()
    await until(async () => ran, values => ["held", "named", "batch"].every(value => values.includes(value)), 8000)
  }, 15_000)

  it.each(["standalone", "local app"])("creates a send-only direct Postgres client in a %s", async (mode) => {
    tables.push("vitehub_queue_jobs")
    vi.stubEnv("QUEUE_POSTGRES_URL", url!)
    const queue = `direct_${randomUUID()}`
    const factory = vi.fn(createLocalQueueRuntimeClient)
    const handler = vi.fn()
    setQueueRuntimeRegistry({ [queue]: async () => ({ run: handler }) })
    if (mode === "local app") setQueueRuntimeConfig({ driver: "local" }, factory)
    onTestFinished(async () => {
      await closePostgresQueues()
      setQueueRuntimeConfig(undefined)
      setQueueRuntimeRegistry(undefined)
      vi.unstubAllEnvs()
    })
    const client = await createQueueClient({ driver: "postgres", queue })
    expect((await client.send("one"))[0]).toBeUndefined()
    expect((await client.sendBatch([{ payload: "two" }]))[0]).toBeUndefined()
    await new Promise(resolve => setTimeout(resolve, 1200))
    expect(factory).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
    const rows = await sql!`select status, attempts from vitehub_queue_jobs where queue = ${queue}`
    expect(rows).toEqual([{ status: "pending", attempts: 0 }, { status: "pending", attempts: 0 }])
  })

  it("reports a dead job whose idempotency key a newer live job holds", async () => {
    const consumer = engine({ run: () => { throw new Error("boom") }, retryDelayMs: () => 50, table: table() })
    await consumer.start()
    const client = createPostgresQueueClient(consumer, "jobs")
    const [, dead] = await client.send({}, { idempotencyKey: "order-1" })
    await until(() => consumer.jobs({ state: "dead" }), jobs => jobs.length === 1)
    await client.send({}, { delay: "1m", idempotencyKey: "order-1" })
    expect(await consumer.retry(dead!.messageId!)).toBe("duplicate")
  })

  it.each([250, 1100])("retries %i dead jobs of a queue in batches and skips a dead job whose idempotency key a live job or a newer dead job holds", async (count) => {
    const name = table()
    const ran: unknown[] = []
    const consumer = engine({ run: job => void ran.push(job.payload), table: name })
    await consumer.status()
    const t = sql!(name)
    const error = JSON.stringify({ message: "boom", name: "Error" })
    await sql!`insert into ${t} (id, message_id, queue, payload, status, attempts, failed_at, last_error)
      select gen_random_uuid(), 'dead-' || n, 'jobs', to_jsonb(n), 'dead', 4, now() - make_interval(secs => n), ${error}::text::jsonb
      from generate_series(1, ${count}) as n`
    await sql!`insert into ${t} (id, message_id, queue, payload, status, attempts, failed_at, idempotency_key, run_at) values
      (gen_random_uuid(), 'held', 'jobs', '"held"', 'dead', 4, now(), 'held', now()),
      (gen_random_uuid(), 'live', 'jobs', '"live"', 'pending', 0, null, 'held', now() + interval '1 hour'),
      (gen_random_uuid(), 'old', 'jobs', '"old"', 'dead', 4, now() - interval '1 day', 'twice', now()),
      (gen_random_uuid(), 'new', 'jobs', '"new"', 'dead', 4, now(), 'twice', now()),
      (gen_random_uuid(), 'other', 'other', '"other"', 'dead', 4, now(), null, now())`
    await consumer.start()

    const result = await consumer.retryDead("jobs")
    expect({ ...result, skipped: result.skipped.toSorted() }).toEqual({ retried: count + 1, skipped: ["held", "old"] })
    await until(async () => ran.length, length => length === count + 1, 60_000)
    expect(ran).toContain("new")
    expect(await consumer.status()).toMatchObject({ queues: { jobs: { dead: 2, pending: 1, running: 0 }, other: { dead: 1 } } })
    await expect(consumer.retryDead("jobs")).resolves.toEqual({ retried: 1, skipped: ["held"] })
    await until(async () => ran, values => values.includes("old"))
    await expect(consumer.retryDead("missing")).resolves.toEqual({ retried: 0, skipped: [] })
  }, 90_000)

  it("keeps an older dead job skipped when its key holder disappears between pages", async () => {
    const name = table()
    const consumer = engine({ table: name })
    await consumer.status()
    const jobs = sql!(name)
    const complete = sql!(`${name}_complete`)
    await sql!`insert into ${jobs} (id, message_id, queue, status, attempts, failed_at, idempotency_key)
      select lpad(to_hex(n), 32, '0')::uuid, 'job-' || n, 'jobs', 'dead', 4,
        now() - make_interval(secs => n), case when n in (1, 501) then 'shared' end
      from generate_series(1, 501) as n`
    await sql!`create function ${complete}() returns trigger language plpgsql as $$
      begin
        delete from ${jobs} where id = new.id;
        return null;
      end;
    $$`
    onTestFinished(async () => {
      await sql!`drop function ${complete}() cascade`
    })
    await sql!`create trigger complete_first_job after update on ${jobs} for each row
      when (new.message_id = 'job-1' and new.status = 'pending') execute function ${complete}()`
    await expect(consumer.retryDead("jobs")).resolves.toEqual({ retried: 500, skipped: ["job-501"] })
    await expect(consumer.job("job-1")).resolves.toBeUndefined()
    await expect(consumer.job("job-501")).resolves.toMatchObject({ state: "dead" })
  })

  it("clears pending and dead jobs, and keeps running jobs", async () => {
    const name = table()
    const producer = engine({ table: name })
    const client = createPostgresQueueClient(producer, "jobs")
    await client.sendBatch([{ payload: 1 }, { payload: 2 }], { delay: "1m" })
    await createPostgresQueueClient(producer, "other").send(3, { delay: "1m" })
    expect(await producer.clear({ queue: "other" })).toBe(1)
    expect(await producer.clear({ state: "dead" })).toBe(0)
    expect(await producer.clear()).toBe(2)
  })

  it("drains a running job when it closes", async () => {
    const name = table()
    let started = false
    let finished = false
    const consumer = engine({
      async run() {
        started = true
        await new Promise(resolve => setTimeout(resolve, 500))
        finished = true
      },
      table: name,
    })
    await consumer.start()
    await createPostgresQueueClient(consumer, "jobs").send({})
    await until(async () => started, value => value)
    expect(await consumer.jobs({ state: "running" })).toHaveLength(1)
    await consumer.close()
    expect(finished).toBe(true)
    const [{ count }] = await sql!<{ count: number }[]>`select count(*)::int as count from ${sql!(name)}`
    expect(count).toBe(0)
  })

  it("renews during drain, then lets another worker reclaim after the deadline", async () => {
    const name = table()
    const gate = deferred()
    const nextGate = deferred()
    const firstRuns: QueueJob[] = []
    const nextRuns: QueueJob[] = []
    const first = engine({
      connection: { client: sql! }, drainTimeoutMs: 1200, lockSeconds: 1, table: name,
      run: async (job) => { firstRuns.push(job); await gate.promise },
    })
    const next = engine({
      lockSeconds: 1, table: name,
      run: async (job) => { nextRuns.push(job); await nextGate.promise },
    })
    onTestFinished(async () => {
      gate.resolve()
      nextGate.resolve()
      await Promise.all([first.close(), next.close()])
    })
    await first.start()
    const [, sent] = await createPostgresQueueClient(first, "jobs").send({})
    await until(async () => firstRuns.length, count => count === 1)
    const closing = first.close()
    await new Promise(resolve => setTimeout(resolve, 1050))
    const [duringDrain] = await sql!`select locked_until > now() as held from ${sql!(name)}`
    expect(duringDrain!.held).toBe(true)
    await closing
    await expect(sql!`select 1`).resolves.toBeDefined()
    await next.start()
    await until(async () => nextRuns.length, count => count === 1, 4000)
    expect(nextRuns[0]).toMatchObject({ attempts: 2, id: sent!.messageId })
    gate.resolve()
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(await next.job(sent!.messageId!)).toMatchObject({ attempts: 2, state: "running" })
    nextGate.resolve()
    await until(() => next.jobs(), jobs => jobs.length === 0)
  }, 10_000)

  it("runs 1,000 jobs exactly once over 3 processes", async () => {
    const name = table()
    const producer = engine({ table: name })
    await producer.status()
    await createRuns(name)
    const workers = await Promise.all(["a", "b", "c"].map(worker => startWorker(worker, name)))
    const client = createPostgresQueueClient(producer, "jobs")
    const keys = Array.from({ length: 1000 }, (_, index) => `job-${index}`)
    for (let start = 0; start < keys.length; start += 100) {
      const [error] = await client.sendBatch(keys.slice(start, start + 100).map(key => ({ payload: { key } })))
      expect(error).toBeUndefined()
    }
    const read = async () => (await sql!<{ distinct: number, total: number }[]>`select count(*)::int as total, count(distinct key)::int as distinct
      from ${sql!(`${name}_runs`)} where phase = 'done'`)[0]!
    await until(read, value => value.distinct === 1000, 60_000)
    await new Promise(resolve => setTimeout(resolve, 1000))
    expect(await read()).toEqual({ distinct: 1000, total: 1000 })
    const [{ starts }] = await sql!<{ starts: number }[]>`select count(*)::int as starts from ${sql!(`${name}_runs`)} where phase = 'start'`
    expect(starts).toBe(1000)
    const byWorker = await sql!<{ count: number, worker: string }[]>`select worker, count(*)::int as count from ${sql!(`${name}_runs`)}
      where phase = 'done' group by worker order by worker`
    expect(byWorker.map(row => row.worker)).toEqual(["a", "b", "c"])
    for (const row of byWorker) expect(row.count).toBeGreaterThan(0)
    for (const worker of workers) worker.kill("SIGTERM")
    expect(await Promise.all(workers.map(exitCode))).toEqual([0, 0, 0])
  }, 120_000)

  it("runs the job of a killed worker on another worker after its claim ends", async () => {
    const name = table()
    const producer = engine({ table: name })
    await producer.status()
    await createRuns(name)
    const first = await startWorker("first", name, 2)
    await createPostgresQueueClient(producer, "jobs").send({ hold: true, key: "held" })
    const runs = () => sql!<{ attempts: number, phase: string, worker: string }[]>`select worker, attempts, phase from ${sql!(`${name}_runs`)} order by attempts, phase desc`
    await until(runs, rows => rows.length === 1)
    first.kill("SIGKILL")
    await exitCode(first)
    const killedAt = Date.now()
    await startWorker("second", name, 2)
    await until(runs, rows => rows.some(row => row.phase === "done"), 20_000)
    expect(Date.now() - killedAt).toBeLessThan(10_000)
    expect(await runs()).toEqual([
      { attempts: 1, phase: "start", worker: "first" },
      { attempts: 2, phase: "start", worker: "second" },
      { attempts: 2, phase: "done", worker: "second" },
    ])
  }, 60_000)

  it("sends jobs from a server with QUEUE_WORKERS=false and runs them only on a server with workers", async () => {
    tables.push("vitehub_queue_jobs")
    const runsTable = table()
    await sql!`create table ${sql!(runsTable)} (key text not null, worker text not null)`
    const queue = `workers_${randomUUID().replaceAll("-", "").slice(0, 12)}`
    const env = { QUEUE_NAME: queue, RUNS_TABLE: runsTable }
    const web = await startServer("web", { ...env, QUEUE_WORKERS: "false", SEND: "5" })
    expect(web.output()).toContain("Queue uses the postgres driver with workers: false.")
    const listed = JSON.parse(web.output().match(/^list (.+)$/m)![1]!) as { queues: Array<{ name: string, pending: number }>, workers: boolean }
    expect(listed).toMatchObject({ driver: "postgres", queues: [{ name: queue, pending: 5 }], workers: false })

    await new Promise(resolve => setTimeout(resolve, 1500))
    const runs = () => sql!<{ key: string, worker: string }[]>`select key, worker from ${sql!(runsTable)} order by key`
    expect(await runs()).toEqual([])
    const [{ pending }] = await sql!<{ pending: number }[]>`select count(*)::int as pending from vitehub_queue_jobs where queue = ${queue} and status = 'pending'`
    expect(pending).toBe(5)

    const worker = await startServer("worker", { ...env, SEND: "1" })
    expect(JSON.parse(worker.output().match(/^list (.+)$/m)![1]!)).toMatchObject({ workers: true })
    await until(runs, rows => rows.length === 6, 15_000)
    expect(await runs()).toEqual([
      ...["web-0", "web-1", "web-2", "web-3", "web-4"].map(key => ({ key, worker: "worker" })),
      { key: "worker-0", worker: "worker" },
    ])
    for (const server of [web, worker]) server.child.kill("SIGTERM")
    expect(await Promise.all([web.child, worker.child].map(exitCode))).toEqual([0, 0])
  }, 60_000)
})

describe.skipIf(!url)("postgres Queue sends in a Database transaction", () => {
  const otherDatabase = `queue_other_${randomUUID().replaceAll("-", "").slice(0, 8)}`
  const otherUrl = () => {
    const other = new URL(url!)
    other.pathname = `/${otherDatabase}`
    return other.href
  }

  afterAll(async () => {
    if (sql) await sql.unsafe(`drop database if exists ${otherDatabase} with (force)`)
  })

  function createTestDatabase(driver: "node-postgres" | "postgres-js") {
    const definition = defineDatabase({ connection: { url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_QUEUE_DATABASE_URL" } } }, dialect: "postgresql", ...(driver === "node-postgres" ? { driver } : {}), schema: {} })
    return driver === "node-postgres" ? createNodePostgresDatabase(definition, { binding: "DB" }) : createPostgresDatabase(definition, { binding: "DB" })
  }

  async function withRuntime(driver: Parameters<typeof createTestDatabase>[0], run: (db: ReturnType<typeof createTestDatabase>, queue: string, ran: unknown[]) => Promise<void>, workers = true) {
    tables.push("vitehub_queue_jobs")
    vi.stubEnv("VITEHUB_TEST_QUEUE_DATABASE_URL", url!)
    const db = createTestDatabase(driver)
    const queue = `tx_${randomUUID()}`
    const ran: unknown[] = []
    const config = { database: "default", driver: "postgres" } as const
    setQueueRuntimeRegistry({ [queue]: async () => ({ run: (job: QueueJob) => void ran.push(job.payload) }) })
    setQueueRuntimeConfig(config, createPostgresQueueRuntimeClient)
    onTestFinished(async () => {
      await closePostgresQueues()
      setQueueRuntimeConfig(undefined)
      setQueueRuntimeRegistry(undefined)
      await closeDatabaseClient(db.$client)
      vi.unstubAllEnvs()
    })
    if (workers) startPostgresQueue(config, async () => ({ default: { db } }))
    await run(db, queue, ran)
  }

  const jobsOf = (queue: string) => sql!<{ status: string }[]>`select status from vitehub_queue_jobs where queue = ${queue}`

  it.each(["postgres-js", "node-postgres"] as const)("adds no job when the %s transaction rolls back, and runs it after a commit", async (driver) => {
    vi.stubEnv("QUEUE_POSTGRES_URL", undefined)
    await withRuntime(driver, async (db, queue, ran) => {
      const orders = `orders_${randomUUID().replaceAll("-", "").slice(0, 8)}`
      tables.push(orders)
      await db.execute(`create table ${orders} (id text primary key)`)

      await expect(db.transaction(async (tx) => {
        await tx.execute(`insert into ${orders} values ('rolled-back')`)
        expect((await namedQueueHandle(queue).send("rolled-back", { transaction: tx }))[0]).toBeUndefined()
        throw new Error("rollback")
      })).rejects.toThrow("rollback")
      expect(await sql!`select id from ${sql!(orders)}`).toEqual([])
      expect(await jobsOf(queue)).toEqual([])

      await db.transaction(async (tx) => {
        await tx.execute("set local time zone 'America/New_York'")
        await tx.execute(`insert into ${orders} values ('committed')`)
        expect((await namedQueueHandle(queue).send("committed", { transaction: tx }))[0]).toBeUndefined()
        expect(await jobsOf(queue)).toEqual([])
      })
      await until(async () => ran, values => values.includes("committed"), 8000)
      expect(ran).toEqual(["committed"])
    })
  }, 20_000)

  it.each([false, true])("sends with an exhausted app pool before any prior enqueue (table exists: %s)", async (warm) => {
    await withRuntime("postgres-js", async (db) => {
      const name = table()
      const app = db.$client
      if (!isPostgresJsSql(app)) throw new Error("Expected a postgres.js client")
      if (warm) await engine({ table: name }).status()
      const producer = engine({ table: name, connection: { client: app } })
      const client = createPostgresQueueClient(producer, "jobs")
      const gate = deferred()
      let entered = 0
      let timeout: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Transactional sends waited for a slot in the app pool")), 5_000)
      })
      onTestFinished(() => {
        clearTimeout(timeout)
      })
      const sends = await Promise.allSettled(Array.from({ length: app.options.max }, (_, index) => db.transaction(async (tx) => {
        if (++entered === app.options.max) gate.resolve()
        await Promise.race([gate.promise, deadline])
        return await Promise.race([client.send(index, { transaction: tx }), deadline])
      })))
      expect(sends).toEqual(Array.from({ length: app.options.max }, () => ({ status: "fulfilled", value: [undefined, expect.objectContaining({ status: "queued" })] })))
      expect(await producer.jobs()).toHaveLength(app.options.max)
    }, false)
  }, 15_000)

  it.each(["postgres-js", "node-postgres"] as const)("rejects retained and in-flight %s sends after rollback", async (driver) => {
    await withRuntime(driver, async (db) => {
      const producer = engine({ table: table() })
      const ready = deferred()
      const waiting = deferred()
      const client = createPostgresQueueClient(producer, "jobs", async () => {
        waiting.resolve()
        await ready.promise
        return producer
      })
      let retained!: QueueTransaction
      let pending!: ReturnType<typeof client.send>
      await expect(db.transaction(async (tx) => {
        retained = tx
        pending = client.send("in-flight", { transaction: tx })
        await waiting.promise
        throw new Error("rollback")
      })).rejects.toThrow("rollback")

      await db.transaction(async () => {
        ready.resolve()
        const error = { code: "QUEUE_TRANSACTION_DATABASE_MISMATCH", why: expect.stringContaining("callback has already ended") }
        await expect(pending).resolves.toMatchObject([error, undefined])
        await expect(client.send("retained", { transaction: retained })).resolves.toMatchObject([error, undefined])
      })
      expect(await producer.jobs()).toEqual([])
    }, false)
  })

  it.each(["postgres-js", "node-postgres"] as const)("rejects a second %s send when a temporary table shadows the jobs table", async (driver) => {
    await withRuntime(driver, async (db) => {
      const name = table()
      const client = createPostgresQueueClient(engine({ table: name }), "jobs")
      await db.transaction(async (tx) => {
        expect((await client.send("first", { transaction: tx }))[0]).toBeUndefined()
        await tx.execute(`create temporary table ${name} (like ${name} including all) on commit drop`)
        const [error] = await client.send("second", { transaction: tx })
        expect(error).toMatchObject({ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH" })
      })
      expect(await sql!`select id from ${sql!(name)}`).toHaveLength(1)
    }, false)
  })

  it.each(["postgres-js", "node-postgres"] as const)("measures delay from the %s send, not the transaction start", async (driver) => {
    await withRuntime(driver, async (db) => {
      const name = table()
      const client = createPostgresQueueClient(engine({ table: name }), "jobs")
      await db.transaction(async (tx) => {
        await tx.execute("select pg_sleep(0.05)")
        await expect(client.send("delayed", { delay: "1h", transaction: tx })).resolves.toMatchObject([undefined, { status: "queued" }])
      })
      expect(await sql!`select run_at - created_at > interval '1 hour' as delayed from ${sql!(name)}`).toEqual([{ delayed: true }])
    }, false)
  })

  it("fails with QUEUE_TRANSACTION_DATABASE_MISMATCH and adds no job when the jobs are in another database", async () => {
    await sql!.unsafe(`create database ${otherDatabase}`)
    vi.stubEnv("QUEUE_POSTGRES_URL", otherUrl())
    await withRuntime("postgres-js", async (db, queue) => {
      await db.transaction(async (tx) => {
        const [error] = await namedQueueHandle(queue).send("lost", { transaction: tx })
        expect(error).toMatchObject({ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH", why: expect.stringContaining("another database") })
        await expect(tx.execute("select 1")).resolves.toBeDefined()
      })
      const [driverError] = await namedQueueHandle(queue).send("no-transaction", { transaction: db as unknown as QueueTransaction })
      expect(driverError).toMatchObject({ code: "QUEUE_TRANSACTION_DATABASE_MISMATCH", why: expect.stringContaining("not the `tx` of `db.transaction()`") })
      await expect(namedQueueHandle(queue).send("outside", { delay: "1h" })).resolves.toMatchObject([undefined, { status: "queued" }])
      const other = postgres(otherUrl(), { onnotice: () => {} })
      onTestFinished(async () => {
        await other.end()
      })
      expect(await other`select payload from vitehub_queue_jobs where queue = ${queue}`).toEqual([{ payload: "outside" }])
      const mainTable = await sql!`select 1 from pg_tables where tablename = 'vitehub_queue_jobs'`
      expect(mainTable.length ? [...await jobsOf(queue)] : []).toEqual([])
    })
  }, 20_000)
})
