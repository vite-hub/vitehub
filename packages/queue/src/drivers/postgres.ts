import { randomUUID } from "node:crypto"
import { hostname } from "node:os"

import { isDatabaseTransaction } from "@vite-hub/database/runtime/transaction"
import { invariant } from "@vite-hub/internal/invariant"
import { isRecord } from "@vite-hub/internal/object"

import { readQueueTimes } from "../duration.ts"
import { createQueueMessageId, normalizeQueueEnqueueInput } from "../enqueue.ts"
import { queueCapabilities, queueUnsupportedEnqueueOptions } from "../internal/capabilities.ts"
import { isQueueError, queueBatchOptionsError, queueDedupeError, queueProviderResult, queueUnsupportedOptionsError } from "../errors.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { createQueueDeliveryErrorReport, isNonRetryableQueueError, reportQueueDeliveryError } from "../internal/delivery-error.ts"
import { decodeQueueJobsCursor, encodeQueueJobsCursor, queueJobsLimit } from "../internal/jobs-cursor.ts"
import { openPostgresQueueDriver, postgresQueueDriver } from "../internal/postgres-driver.ts"
import { queueRetryPolicy } from "../internal/retries.ts"
import { runQueueJob } from "../internal/run-handler.ts"
import { delayMs, localQueueDeliveryRules, retryDeadBatchSize } from "./local.ts"

import type { LocalQueueClearFilter, LocalQueueDeliveryRules, LocalQueueJob, LocalQueueJobDetail, LocalQueueStatus, PostgresQueueClient, QueueDefinition, QueueDeliveryErrorDetails, QueueJobClaim, QueueJobsFilter, QueueJobStore, QueueRetryDeadResult, QueueTransaction } from "../types.ts"
import type { LocalQueueEntry } from "./local.ts"
import type { PostgresQueueDriver, PostgresQueueQuery } from "../internal/postgres-driver.ts"
import type { QueueRetryPolicy } from "../internal/retries.ts"
import type { QueueRetryLater } from "../internal/retry-later.ts"

/** The table of the jobs. All Queue Definitions of the app share it. */
export const postgresQueueTable = "vitehub_queue_jobs"

/** Seconds that a claim holds a job. A running job renews it; a claim that is not renewed can be taken again. */
export const postgresQueueLockSeconds = 30

/** Milliseconds between two checks for due jobs. A send on any instance wakes the workers at once with `NOTIFY`. */
export const postgresQueuePollIntervalMs = 1000

/** Milliseconds that `close()` waits for running jobs. */
export const postgresQueueDrainTimeoutMs = 10_000

type DeliveryError = QueueDeliveryErrorDetails

/**
 * Where the jobs are. `client` borrows the client of the app's Database, a postgres.js client or a node-postgres `Pool`,
 * and the Database keeps owning it. `url` opens a postgres.js client that the engine owns and closes.
 */
export type PostgresQueueConnection = { client: unknown } | { url: string }

export interface PostgresQueueEngineOptions {
  connection: PostgresQueueConnection
  /** `vite dev` sets this. A stored job error then keeps the message and stack of a plain `Error`. */
  development?: boolean
  /** Milliseconds that `close()` waits for running jobs. Defaults to 10 seconds. */
  drainTimeoutMs?: number
  load: (queue: string) => Promise<QueueDefinition | undefined>
  /** Seconds that a claim holds a job before another worker can take it. Defaults to 30. */
  lockSeconds?: number
  missing: (queue: string) => Error
  /** Milliseconds between two checks for due jobs. Defaults to 1 second. */
  pollIntervalMs?: number
  /** The Queue Definitions whose jobs this process runs. */
  queues: () => readonly string[]
  /** Rechecks a runtime-owned connection before workers poll for jobs. */
  refreshConnection?: () => Promise<void>
  /** Milliseconds before the next delivery after `attempts` failed deliveries. Defaults to `retries` of the Queue Definition. */
  retryDelayMs?: (attempts: number) => number
  /** Table of the jobs. Defaults to `vitehub_queue_jobs`. */
  table?: string
  /** Name of this worker in `locked_by`. Defaults to the host name, the process ID, and a random suffix. */
  workerId?: string
}

export interface PostgresQueueEngine extends QueueJobStore {
  readonly driver: "postgres"
  /** Stops taking jobs, waits up to `drainTimeoutMs` for the running jobs, and closes the connections it opened. */
  close: () => Promise<void>
  /**
   * Inserts the jobs in one transaction and returns their message IDs. A job with the key of a live job returns its ID.
   * With `transaction`, the jobs and the `NOTIFY` go into that Drizzle transaction, which must be on the database of the
   * jobs table, else it throws `QUEUE_TRANSACTION_DATABASE_MISMATCH` and inserts nothing.
   */
  enqueue: (queue: string, entries: readonly LocalQueueEntry[], transaction?: QueueTransaction) => Promise<string[]>
  /** Creates the table and starts to take jobs. Later calls return the same promise. */
  start: () => Promise<void>
  readonly workerId: string
}

interface JobRow extends Record<string, unknown> {
  attempts: number
  created_at: string
  failed_at: string | null
  id: string
  idempotency_key: string | null
  last_error: DeliveryError | null
  locked: boolean
  locked_by: string | null
  locked_until: string | null
  message_id: string
  no_payload?: boolean
  payload?: unknown
  queue: string
  run_at: string
  status: "dead" | "pending" | "running"
  updated_at: string | null
}

const identifier = /^[a-z_][a-z\d_]{0,62}$/
const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const cursorTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/

function uuidArrayText(ids: readonly string[]): string {
  return `{${ids.join(",")}}`
}

function isCursorTimestamp(timestamp: string): boolean {
  if (!cursorTimestampPattern.test(timestamp) || timestamp.startsWith("0000-")) return false
  const wallTime = timestamp.slice(0, 19)
  const date = new Date(`${wallTime}Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === wallTime
}

class SqlFragment {
  readonly strings: readonly string[]
  readonly values: readonly unknown[]
  constructor(strings: readonly string[], values: readonly unknown[]) {
    this.strings = strings
    this.values = values
  }
}

const sql = (strings: TemplateStringsArray, ...values: unknown[]) => new SqlFragment(strings, values)

const raw = (text: string) => new SqlFragment([text], [])

function compile(fragment: SqlFragment, params: unknown[]): string {
  return fragment.strings.reduce((text, part, index) => {
    const value = fragment.values[index - 1]
    return `${text}${value instanceof SqlFragment ? compile(value, params) : `$${params.push(value)}`}${part}`
  })
}

const instant = (date: string) => new Date(date)

function toJobSummary(row: JobRow): LocalQueueJob {
  const state = row.status === "running" && !row.locked ? "pending" : row.status
  const claim: QueueJobClaim | undefined = state === "running"
    ? {
        ...(row.updated_at ? { claimedAt: instant(row.updated_at) } : {}),
        ...(row.locked_until ? { expiresAt: instant(row.locked_until) } : {}),
        ...(row.locked_by ? { holder: row.locked_by } : {}),
      }
    : undefined
  return {
    attempts: row.attempts,
    availableAt: instant(row.run_at),
    ...(claim ? { claim } : {}),
    enqueuedAt: instant(row.created_at),
    ...(row.last_error ? { error: row.last_error } : {}),
    ...(row.failed_at ? { failedAt: instant(row.failed_at) } : {}),
    id: row.message_id,
    queue: row.queue,
    state,
  }
}

export function createPostgresQueueEngine(options: PostgresQueueEngineOptions): PostgresQueueEngine {
  const table = options.table ?? postgresQueueTable
  invariant(identifier.test(table), "the Queue table name is a lowercase SQL identifier, because only the Queue runtime and its tests choose it")
  const rules: LocalQueueDeliveryRules = { ...localQueueDeliveryRules.postgres, unsupportedOptions: queueUnsupportedEnqueueOptions(queueCapabilities("postgres")) }
  const lockSeconds = options.lockSeconds ?? postgresQueueLockSeconds
  const pollIntervalMs = options.pollIntervalMs ?? postgresQueuePollIntervalMs
  const drainTimeoutMs = options.drainTimeoutMs ?? postgresQueueDrainTimeoutMs
  const workerId = options.workerId ?? `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`
  const channel = table
  const ownsClient = "url" in options.connection
  const borrowed = "client" in options.connection ? postgresQueueDriver(options.connection.client) : undefined
  let opened: Promise<PostgresQueueDriver> | undefined
  function db(): Promise<PostgresQueueDriver> {
    if ("url" in options.connection) return opened ??= openPostgresQueueDriver(options.connection.url)
    invariant(borrowed, "the Queue runtime passes the client of a Database only when it is postgres.js or a node-postgres Pool")
    return Promise.resolve(borrowed)
  }
  let control: Promise<PostgresQueueDriver> | undefined
  function ownConnection(): Promise<PostgresQueueDriver> {
    if (ownsClient) return db()
    return control ??= db().then(driver => driver.single())
  }
  async function run(fragment: SqlFragment, query?: PostgresQueueQuery) {
    const params: unknown[] = []
    const text = compile(fragment, params)
    return await (query ?? (await db()).query)(text, params)
  }
  async function jobRows(fragment: SqlFragment): Promise<JobRow[]> {
    // SAFETY: these queue statements select the fixed job columns with timestamps converted to text.
    return (await run(fragment)).rows as JobRow[]
  }
  const parsedUrl = "url" in options.connection ? URL.parse(options.connection.url) : undefined
  const location = borrowed?.location ?? (parsedUrl?.hostname ? `${parsedUrl.host}${parsedUrl.pathname}` : undefined)
  const base = `${location ? `postgres://${location}` : "Postgres"} (table ${table})`
  const t = raw(`"${table}"`)
  /** The keys that `dedupeFor` holds after a job has run. A row stays until its `until` has passed. */
  const dedupeName = `"${table}_dedupe"`
  const d = raw(dedupeName)
  let sweptAt = 0
  const times = sql`to_json(run_at) #>> '{}' as run_at, to_json(created_at) #>> '{}' as created_at, to_json(failed_at) #>> '{}' as failed_at, to_json(updated_at) #>> '{}' as updated_at, to_json(locked_until) #>> '{}' as locked_until`

  const running = new Map<string, Promise<void>>()
  const renewals = new Set<() => void>()
  const runningPerQueue = new Map<string, number>()
  const concurrency = new Map<string, number>()
  let ready: Promise<void> | undefined
  let started: Promise<void> | undefined
  let unlisten: (() => Promise<void>) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pumping: Promise<void> | undefined
  let pumpAgain = false
  let closed = false

  async function existingTables(query: PostgresQueueQuery) {
    const { rows: [row] } = await run(sql`select
      to_regclass(${`"${table}"`}) is not null as jobs,
      to_regclass(${dedupeName}) is not null as dedupe`, query)
    return row
  }

  function ensureTable(): Promise<void> {
    ready ??= (async () => {
      const control = await ownConnection()
      const existing = await existingTables(control.query)
      if (existing?.jobs && existing.dedupe) return
      await control.begin(async (tx) => {
        await run(sql`select pg_advisory_xact_lock(hashtext(${`vitehub:queue:${table}`}))`, tx)
        const existing = await existingTables(tx)
        if (!existing?.dedupe) await run(sql`create table if not exists ${d} (
          queue text not null,
          idempotency_key text not null,
          message_id text not null,
          until timestamptz not null,
          primary key (queue, idempotency_key)
        )`, tx)
        if (existing?.jobs) return
        await run(sql`create table if not exists ${t} (
          id uuid primary key,
          message_id text not null,
          queue text not null,
          payload jsonb,
          status text not null default 'pending' check (status in ('pending', 'running', 'dead')),
          attempts integer not null default 0,
          run_at timestamptz not null default now(),
          locked_until timestamptz,
          locked_by text,
          idempotency_key text,
          last_error jsonb,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now(),
          failed_at timestamptz
        )`, tx)
        await run(sql`create unique index if not exists ${raw(`"${table}_idempotency"`)} on ${t} (queue, idempotency_key) where idempotency_key is not null and status <> 'dead'`, tx)
        await run(sql`create index if not exists ${raw(`"${table}_due"`)} on ${t} (queue, run_at) where status <> 'dead'`, tx)
        await run(sql`create index if not exists ${raw(`"${table}_message"`)} on ${t} (message_id)`, tx)
        await run(sql`create index if not exists ${raw(`"${table}_listing"`)} on ${t} (created_at desc, id desc)`, tx)
      })
    })().catch((error: unknown) => {
      ready = undefined
      throw error
    })
    return ready
  }

  function arm(ms: number) {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (closed) return
    timer = setTimeout(wake, ms)
    timer.unref?.()
  }

  function wake() {
    if (closed) return
    if (pumping) {
      pumpAgain = true
      return
    }
    pumping = pump()
  }

  async function queueConcurrency(queue: string): Promise<number | undefined> {
    const known = concurrency.get(queue)
    if (known !== undefined) return known
    const definition = await options.load(queue)
    if (!definition) return undefined
    const limit = Number(definition.concurrency ?? 1)
    const value = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1
    concurrency.set(queue, value)
    return value
  }

  async function pump() {
    let wait = pollIntervalMs
    try {
      if (closed) return
      await options.refreshConnection?.()
      if (closed) return
      await ensureTable()
      for (const queue of options.queues()) {
        if (closed) return
        const limit = await queueConcurrency(queue).catch((error: unknown) => {
          console.error(`[vitehub:queue] The postgres provider cannot load the Queue Definition "${queue}".`, error)
          return undefined
        })
        if (limit === undefined) continue
        const free = limit - (runningPerQueue.get(queue) ?? 0)
        if (free <= 0) continue
        const claimedAt = performance.now()
        for (const row of await claim(queue, free)) start(row, claimedAt)
      }
    }
    catch (error) {
      wait = Math.max(wait, 5000)
      console.error(`[vitehub:queue] The postgres provider cannot read the jobs in ${base}. It tries again in ${Math.round(wait / 1000)} s.`, error)
    }
    finally {
      queueMicrotask(() => {
        pumping = undefined
        if (pumpAgain && !closed) {
          pumpAgain = false
          wake()
        }
        else {
          arm(wait)
        }
      })
    }
  }

  async function claim(queue: string, limit: number): Promise<JobRow[]> {
    return await jobRows(sql`
      with next_jobs as materialized (
        select id as claim_id from ${t}
        where queue = ${queue} and run_at <= now() and (status = 'pending' or (status = 'running' and locked_until < now()))
        and id <> all(${uuidArrayText([...running.keys()])}::text::uuid[])
        order by run_at, created_at
        for update skip locked
        limit ${limit}
      )
      update ${t} set status = 'running', attempts = attempts + 1, locked_by = ${workerId},
        locked_until = now() + make_interval(secs => ${lockSeconds}), updated_at = now()
      from next_jobs where id = next_jobs.claim_id
      returning id, message_id, queue, payload, payload is null as no_payload, attempts, status, ${times}, last_error, idempotency_key, locked_by, true as locked`)
  }

  function start(row: JobRow, claimedAt: number) {
    runningPerQueue.set(row.queue, (runningPerQueue.get(row.queue) ?? 0) + 1)
    const delivery = deliver(row, claimedAt).finally(() => {
      running.delete(row.id)
      runningPerQueue.set(row.queue, (runningPerQueue.get(row.queue) ?? 1) - 1)
      wake()
    })
    running.set(row.id, delivery)
  }

  async function markDead(row: JobRow, error: DeliveryError, reason: string) {
    const { count } = await run(sql`update ${t} set status = 'dead', last_error = ${JSON.stringify(error)}::text::jsonb, failed_at = now(), locked_by = null,
      locked_until = null, updated_at = now() where id = ${row.id} and locked_by = ${workerId} and attempts = ${row.attempts}`)
    if (!count) return
    console.error(`[vitehub:queue] The postgres provider stopped delivery of a "${row.queue}" job ${reason}. The job stays in ${base}.`)
  }

  function retryPolicy(definition: QueueDefinition | undefined): QueueRetryPolicy {
    const policy = queueRetryPolicy(definition?.retries)
    return options.retryDelayMs ? { ...policy, delayMs: options.retryDelayMs } : policy
  }

  async function deliver(row: JobRow, claimedAt: number) {
    const retries = await options.load(row.queue).then(retryPolicy).catch(() => retryPolicy(undefined))
    if (row.attempts > retries.limit + 1) {
      await markDead(row, { message: "[vitehub] The process stopped during the last attempt of this job.", name: "Error" }, `after ${row.attempts - 1} attempts`)
        .catch((error: unknown) => console.error(`[vitehub:queue] The postgres provider cannot update a job in ${base}.`, error))
      return
    }
    let handling = true
    let renewing = false
    const lockMs = lockSeconds * 1000
    let deadline = claimedAt + lockMs
    let expiry: ReturnType<typeof setTimeout> | undefined
    const claim = new AbortController()
    const stopTimers = () => {
      clearInterval(renew)
      if (expiry) {
        clearTimeout(expiry)
        expiry = undefined
      }
      renewals.delete(stopTimers)
    }
    const loseClaim = () => {
      if (!handling || claim.signal.aborted) return
      stopTimers()
      claim.abort(queueErrorDiagnostics.QUEUE_CLAIM_LOST({ queue: row.queue }))
    }
    const checkExpiry = () => {
      if (performance.now() >= deadline) loseClaim()
      return claim.signal.aborted
    }
    const armExpiry = (nextDeadline: number) => {
      deadline = nextDeadline
      if (expiry) {
        clearTimeout(expiry)
        expiry = undefined
      }
      if (!handling || claim.signal.aborted) return
      const remaining = deadline - performance.now()
      if (remaining <= 0) {
        loseClaim()
        return
      }
      expiry = setTimeout(() => armExpiry(deadline), Math.ceil(remaining))
      expiry.unref?.()
    }
    const renew = setInterval(() => {
      if (!handling || checkExpiry() || renewing) return
      renewing = true
      const nextDeadline = performance.now() + lockMs
      void run(sql`update ${t} set locked_until = now() + make_interval(secs => ${lockSeconds})
        where id = ${row.id} and locked_by = ${workerId} and attempts = ${row.attempts}`).then((result) => {
        if (!handling || checkExpiry()) return
        if (!result.count) {
          loseClaim()
          return
        }
        armExpiry(nextDeadline)
      }).catch((error: unknown) => {
        console.error(`[vitehub:queue] The postgres provider cannot renew the claim of a "${row.queue}" job.`, error)
        checkExpiry()
      }).finally(() => {
        renewing = false
      })
    }, Math.max(10, Math.floor(lockMs / 3)))
    renew.unref?.()
    renewals.add(stopTimers)
    armExpiry(deadline)
    let failure: { error: unknown } | undefined
    let handler: Promise<unknown> | undefined
    let retryLater: QueueRetryLater | undefined
    try {
      const definition = await options.load(row.queue)
      checkExpiry()
      claim.signal.throwIfAborted()
      if (!definition) throw options.missing(row.queue)
      retryLater = await runQueueJob(definition, { attempts: row.attempts, enqueuedAt: instant(row.created_at), id: row.message_id, payload: row.no_payload ? undefined : row.payload }, row.queue, claim.signal, (runningHandler) => {
        handler = runningHandler
      })
    }
    catch (error) {
      failure = { error }
    }
    finally {
      checkExpiry()
      handling = false
      stopTimers()
    }
    if (claim.signal.aborted) {
      const context = { attempts: row.attempts, development: options.development, id: row.message_id, provider: "postgres", queue: row.queue } as const
      reportQueueDeliveryError(claim.signal.reason, context)
      await handler?.catch(() => {})
      return
    }
    try {
      if (retryLater) {
        await run(sql`update ${t} set status = 'pending', run_at = now() + make_interval(secs => ${retryLater.delaySeconds}), locked_by = null,
          locked_until = null, updated_at = now() where id = ${row.id} and locked_by = ${workerId} and attempts = ${row.attempts}`)
        return
      }
      if (!failure) {
        await run(sql`delete from ${t} where id = ${row.id} and locked_by = ${workerId} and attempts = ${row.attempts}`)
        return
      }
      const context = { attempts: row.attempts, development: options.development, id: row.message_id, provider: "postgres", queue: row.queue } as const
      reportQueueDeliveryError(failure.error, context)
      const report = createQueueDeliveryErrorReport(failure.error, context).error
      if (isNonRetryableQueueError(failure.error) || row.attempts > retries.limit) {
        await markDead(row, report, `after ${row.attempts} attempts`)
        return
      }
      await run(sql`update ${t} set status = 'pending', run_at = now() + make_interval(secs => ${retries.delayMs(row.attempts) / 1000}),
        last_error = ${JSON.stringify(report)}::text::jsonb, locked_by = null, locked_until = null, updated_at = now()
        where id = ${row.id} and locked_by = ${workerId} and attempts = ${row.attempts}`)
    }
    catch (storeError) {
      console.error(`[vitehub:queue] The postgres provider cannot update a job in ${base}. The job runs again when its claim ends.`, storeError)
    }
  }

  const columns = sql`id, message_id, queue, attempts, status, ${times}, last_error, idempotency_key, locked_by,
    (status = 'running' and locked_until >= now()) as locked`

  async function findJob(id: string, payload: boolean): Promise<JobRow | undefined> {
    await ensureTable()
    const [row] = await jobRows(sql`select ${columns}${payload ? sql`, payload, payload is null as no_payload` : sql``} from ${t}
      where message_id = ${id} order by created_at desc limit 1`)
    return row
  }

  async function notify(queue: string) {
    await run(sql`select pg_notify(${channel}, ${queue})`)
  }

  const identityQuery = `select current_database() as database, extract(epoch from pg_postmaster_start_time())::text as started, to_regclass('${table}')::oid::text as relation`

  function transactionQuery(transaction: QueueTransaction) {
    const query = transaction.$query
    if (!isDatabaseTransaction(transaction, "postgresql") || typeof query !== "function") throw queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "driver" })
    return async (text: string, params: readonly unknown[]) => {
      try {
        return await query.call(transaction, text, params)
      }
      catch (error) {
        const code = isRecord(error) ? error.code : undefined
        if (code === "DATABASE_TRANSACTION_ENDED") throw queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "scope" })
        if (code === "DATABASE_TRANSACTION_QUERY_UNSUPPORTED") throw queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "driver" })
        throw error
      }
    }
  }

  type PreparedJob = { delaySeconds: number, entry: LocalQueueEntry, text: string | undefined }

  async function enqueueInTransaction(queue: string, prepared: readonly PreparedJob[], transaction: QueueTransaction) {
    const query = transactionQuery(transaction)
    await ensureTable()
    const { rows: [ours] } = await (await ownConnection()).query(identityQuery)
    const [theirs] = await query(identityQuery, [])
    if (!ours?.relation || !theirs || ["database", "started", "relation"].some(key => theirs[key] !== ours[key])) {
      throw queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "database" })
    }
    return await insertJobs(queue, prepared, query)
  }

  /** Inserts the jobs and notifies the workers, which see both only after the transaction of `query` commits. */
  async function insertJobs(queue: string, prepared: readonly PreparedJob[], query: (text: string, params: unknown[]) => Promise<Record<string, unknown>[]>) {
    const accepted: string[] = []
    for (const { delaySeconds, entry, text } of prepared) {
      const key = entry.idempotencyKey
      const window = entry.dedupeSeconds
      if (key !== undefined) {
        const [held] = await query(window === undefined
          ? `select message_id from ${dedupeName} where queue = $1::text and idempotency_key = $2::text and until > statement_timestamp()`
          : `insert into ${dedupeName} as held (queue, idempotency_key, message_id, until)
            values ($1::text, $2::text, $3::text, statement_timestamp() + make_interval(secs => $4::double precision))
            on conflict (queue, idempotency_key) do update set
              message_id = case when held.until <= statement_timestamp() then excluded.message_id else held.message_id end,
              until = case when held.until <= statement_timestamp() then excluded.until else held.until end
            returning message_id`,
        window === undefined ? [queue, key] : [queue, key, entry.id, window])
        if (held && (window === undefined || held.message_id !== entry.id)) {
          accepted.push(String(held.message_id))
          continue
        }
        if (window !== undefined && Date.now() - sweptAt > 60_000) {
          sweptAt = Date.now()
          await query(`delete from ${dedupeName} where until <= statement_timestamp()`, [])
        }
      }
      const [row] = await query(`with inserted as (
        insert into "${table}" (id, message_id, queue, payload, run_at, idempotency_key)
        values ($1::uuid, $2::text, $3::text, $4::text::jsonb, statement_timestamp() + make_interval(secs => $5::double precision), $6::text)
        on conflict (queue, idempotency_key) where idempotency_key is not null and status <> 'dead'
        do update set updated_at = "${table}".updated_at
        returning message_id
      ) select message_id, pg_notify($7::text, $3::text) from inserted`,
      [randomUUID(), entry.id, queue, text ?? null, delaySeconds, entry.idempotencyKey ?? null, channel])
      const messageId = String(row?.message_id)
      if (window !== undefined && key !== undefined && messageId !== entry.id) {
        await query(`update ${dedupeName} set message_id = $3::text where queue = $1::text and idempotency_key = $2::text`, [queue, key, messageId])
      }
      accepted.push(messageId)
    }
    return accepted
  }

  function isDuplicateKey(error: unknown): boolean {
    return isRecord(error) && error.code === "23505"
  }

  const keyHeld = sql`job.idempotency_key is not null and exists (
    select 1 from ${t} as other where other.queue = job.queue and other.idempotency_key = job.idempotency_key and other.id <> job.id
      and (other.status <> 'dead' or (coalesce(other.failed_at, '-infinity'), other.id) > (coalesce(job.failed_at, '-infinity'), job.id)))`

  async function reviveDead(ids: readonly string[]): Promise<string[]> {
    const { rows: revived } = await run(sql`update ${t} as job set status = 'pending', attempts = 0, last_error = null, failed_at = null,
        run_at = now(), updated_at = now()
      where job.id = any(${uuidArrayText(ids)}::text::uuid[]) and job.status = 'dead' and not (${keyHeld})
      returning job.id`)
    return revived.map(row => String(row.id))
  }

  return {
    base,
    async clear(filter: LocalQueueClearFilter = {}) {
      await ensureTable()
      const state = filter.state === "dead"
        ? sql`status = 'dead'`
        : filter.state === "pending"
          ? sql`(status = 'pending' or (status = 'running' and locked_until < now()))`
          : sql`not (status = 'running' and locked_until >= now())`
      const { count } = await run(sql`delete from ${t} where ${state}${filter.queue === undefined ? sql`` : sql` and queue = ${filter.queue}`}`)
      if (filter.state === undefined) await run(sql`delete from ${d} where until <= now()${filter.queue === undefined ? sql`` : sql` or queue = ${filter.queue}`}`)
      return count
    },
    async close() {
      if (closed) return
      closed = true
      if (timer) clearTimeout(timer)
      timer = undefined
      await started
      await pumping
      let drainTimer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled(running.values()),
        new Promise<void>((resolve) => {
          drainTimer = setTimeout(resolve, drainTimeoutMs)
        }),
      ])
      clearTimeout(drainTimer)
      for (const stop of renewals) stop()
      renewals.clear()
      if (running.size) console.warn(`[vitehub:queue] The postgres provider stopped with ${running.size} running job${running.size === 1 ? "" : "s"}. Another instance runs ${running.size === 1 ? "it" : "them"} again in ${lockSeconds} s.`)
      await unlisten?.().catch(() => {})
      if (control) await (await control).end()
      if (opened) await (await opened).end()
    },
    async enqueue(queue, entries, transaction) {
      const prepared = entries.map(entry => ({ delaySeconds: delayMs(entry.delaySeconds, rules) / 1000, entry, text: JSON.stringify(entry.payload) }))
      if (transaction !== undefined) return await enqueueInTransaction(queue, prepared, transaction)
      await ensureTable()
      return await (await db()).begin(tx => insertJobs(queue, prepared, async (text, params) => (await tx(text, params)).rows))
    },
    async job(id): Promise<LocalQueueJobDetail | undefined> {
      const row = await findJob(id, true)
      if (!row) return undefined
      return {
        ...toJobSummary(row),
        ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
        ...(row.no_payload ? {} : { payload: row.payload }),
      }
    },
    async jobs(filter) {
      return (await this.jobsPage(filter)).jobs
    },
    async jobsPage(filter: QueueJobsFilter = {}) {
      const after = filter.cursor === undefined ? undefined : decodeQueueJobsCursor(filter.cursor)
      if (after && (!isCursorTimestamp(after.at) || !uuidPattern.test(after.id))) throw queueErrorDiagnostics.QUEUE_JOBS_CURSOR_INVALID()
      const limit = queueJobsLimit(filter.limit)
      await ensureTable()
      const state = filter.state === "running"
        ? sql` and status = 'running' and locked_until >= now()`
        : filter.state === "pending"
          ? sql` and (status = 'pending' or (status = 'running' and locked_until < now()))`
          : filter.state === "dead" ? sql` and status = 'dead'` : sql``
      const found = await jobRows(sql`select ${columns} from ${t}
        where true${filter.queue === undefined ? sql`` : sql` and queue = ${filter.queue}`}${state}${after ? sql` and (created_at, id) < (${after.at}::text::timestamptz, ${after.id}::uuid)` : sql``}
        order by ${t}.created_at desc, ${t}.id desc limit ${limit + 1}`)
      const page = found.slice(0, limit)
      const last = page.at(-1)
      return {
        ...(found.length > limit && last ? { cursor: encodeQueueJobsCursor({ at: last.created_at, id: last.id }) } : {}),
        jobs: page.map(toJobSummary),
      }
    },
    driver: "postgres",
    async retry(id) {
      const row = await findJob(id, false)
      if (!row) return "missing"
      if (row.locked) return "running"
      let updated: JobRow | undefined
      try {
        [updated] = row.status === "dead"
          ? await jobRows(sql`update ${t} set status = 'pending', attempts = 0, last_error = null, failed_at = null,
              run_at = now(), updated_at = now() where id = ${row.id} and status = 'dead' returning ${columns}`)
          : await jobRows(sql`update ${t} set run_at = now(), updated_at = now()
              where id = ${row.id} and not (status = 'running' and locked_until >= now()) returning ${columns}`)
      }
      catch (error) {
        if (isDuplicateKey(error)) return "duplicate"
        throw error
      }
      if (!updated) return "running"
      await notify(row.queue)
      return toJobSummary(updated)
    },
    async retryDead(queue): Promise<QueueRetryDeadResult> {
      await ensureTable()
      const initiallyBlocked = new Set((await run(sql`select job.id from ${t} as job
        where job.queue = ${queue} and job.status = 'dead' and ${keyHeld}`)).rows.map(row => String(row.id)))
      const result: QueueRetryDeadResult = { retried: 0, skipped: [] }
      let after: string | undefined
      for (;;) {
        const { rows: candidates } = await run(sql`select id, message_id from ${t}
          where queue = ${queue} and status = 'dead'${after === undefined ? sql`` : sql` and id > ${after}::uuid`}
          order by id limit ${retryDeadBatchSize}`)
        const batch = candidates.map(row => ({ id: String(row.id), message_id: String(row.message_id) }))
        if (!batch.length) break
        after = batch.at(-1)!.id
        const eligible = batch.filter(row => !initiallyBlocked.has(row.id))
        const revived = new Set<string>()
        try {
          if (eligible.length) for (const id of await reviveDead(eligible.map(row => row.id))) revived.add(id)
        }
        catch (error) {
          if (!isDuplicateKey(error)) throw error
          for (const row of eligible) {
            try {
              for (const id of await reviveDead([row.id])) revived.add(id)
            }
            catch (rowError) {
              if (!isDuplicateKey(rowError)) throw rowError
            }
          }
        }
        for (const row of batch) if (!revived.has(row.id)) result.skipped.push(row.message_id)
        result.retried += revived.size
        if (revived.size) await notify(queue)
        if (batch.length < retryDeadBatchSize) break
      }
      return result
    },
    rules,
    start() {
      if (closed) return Promise.resolve()
      started ??= (async () => {
        try {
          unlisten = await (await db()).listen(channel, () => wake())
        }
        catch (error) {
          console.warn(`[vitehub:queue] The postgres provider cannot LISTEN on ${base}. It checks for jobs every ${pollIntervalMs} ms.`, error)
        }
        wake()
      })()
      return started
    },
    async status(): Promise<LocalQueueStatus> {
      await ensureTable()
      const { rows: counts } = await run(sql`select queue,
        count(*) filter (where status = 'dead')::int as dead,
        count(*) filter (where status = 'running' and locked_until >= now())::int as running,
        count(*) filter (where status = 'pending' or (status = 'running' and locked_until < now()))::int as pending
        from ${t} group by queue`)
      const queues: LocalQueueStatus["queues"] = Object.create(null)
      for (const { queue, dead, pending, running } of counts) {
        queues[String(queue)] = { dead: Number(dead), pending: Number(pending), running: Number(running) }
      }
      return { base, durability: "shared", queues }
    },
    workerId,
  }
}

export function createPostgresQueueClient(engine: PostgresQueueEngine, queue: string, resolveEngine?: () => Promise<PostgresQueueEngine>): PostgresQueueClient {
  let activeEngine = engine
  async function enqueue(entries: readonly LocalQueueEntry[], transaction?: QueueTransaction) {
    const current = resolveEngine ? await resolveEngine() : engine
    activeEngine = current
    return await current.enqueue(queue, entries, transaction)
  }
  return {
    driver: "postgres",
    get native() { return activeEngine },
    queue,
    async send(payload, options) {
      const normalized = normalizeQueueEnqueueInput(payload, options)
      const optionsError = queueUnsupportedOptionsError(normalized.options, "postgres", queueCapabilities("postgres"))
      if (optionsError) return [optionsError, undefined]
      const [timeError, times] = readQueueTimes(normalized.options)
      if (timeError) return [timeError, undefined]
      const dedupeError = queueDedupeError(normalized.options, times, "postgres")
      if (dedupeError) return [dedupeError, undefined]
      const [error, ids] = await queueProviderResult("postgres", "send", () => enqueue([{
        dedupeSeconds: times.dedupeSeconds,
        delaySeconds: times.delaySeconds,
        id: normalized.id,
        idempotencyKey: normalized.options.idempotencyKey,
        payload: normalized.payload,
      }], normalized.options.transaction))
      if (isQueueError(error?.cause, ["QUEUE_TRANSACTION_DATABASE_MISMATCH"])) return [error.cause, undefined]
      if (error) return [error, undefined]
      return [undefined, { messageId: ids[0], status: ids[0] === normalized.id ? "queued" : "duplicate" }]
    },
    async sendBatch(items, options) {
      const removed = queueBatchOptionsError("postgres", queueCapabilities("postgres"), options, items)
      if (removed) return [removed, undefined]
      const entries: LocalQueueEntry[] = []
      for (const item of items) {
        const [timeError, times] = readQueueTimes({ delay: item.delay ?? options?.delay })
        if (timeError) return [timeError, undefined]
        entries.push({ delaySeconds: times.delaySeconds, id: createQueueMessageId(), idempotencyKey: item.idempotencyKey, payload: item.payload })
      }
      const [error, ids] = await queueProviderResult("postgres", "send-batch", () => enqueue(entries))
      if (error) return [error, undefined]
      return [undefined, ids.map((messageId, index) => ({ messageId, status: messageId === entries[index]?.id ? "queued" : "duplicate" }))]
    },
  }
}
