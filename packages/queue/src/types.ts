import type { DelayInput, Duration, Result } from "@vite-hub/runtime"
import type { Page, PageOptions, RetryBackoff, Retries } from "@vite-hub/runtime/grammar"
import type { StandardSchemaV1 } from "@standard-schema/spec"

import type { QueueCapabilities } from "./internal/capabilities.ts"

export type QueueDriver = "cloudflare" | "local" | "netlify" | "postgres" | "vercel"

/** The Queue drivers that run jobs in a Node server process. */
export type NodeQueueDriver = "local" | "postgres"

type CloudflareQueueContentType = "bytes" | "json" | "text" | "v8"

interface CloudflareQueueSendOptions {
  contentType?: CloudflareQueueContentType
  delaySeconds?: number
}

interface CloudflareQueueSendBatchOptions {
  delaySeconds?: number
}

interface CloudflareQueueSendBatchMessage<T = unknown> extends CloudflareQueueSendOptions {
  body: T
}

/** One job in `sendBatch()` of a Cloudflare QueueClient. */
export interface CloudflareQueueSendBatchItem<T = unknown> {
  payload: T
  dedupeFor?: never
  transaction?: never
  contentType?: CloudflareQueueContentType
  /** Time before delivery, such as `"1m"`, or the `Date` to deliver at. */
  delay?: DelayInput
}

interface CloudflareQueueRetryOptions {
  delaySeconds?: number
}

export interface CloudflareQueueBinding {
  send: <T = unknown>(body: T, options?: CloudflareQueueSendOptions) => Promise<unknown>
  sendBatch: <T = unknown>(messages: Iterable<CloudflareQueueSendBatchMessage<T>>, options?: CloudflareQueueSendBatchOptions) => Promise<unknown>
}

export interface CloudflareQueueMessage<T = unknown> {
  ack: () => void
  attempts: number
  body: T
  id: string
  retry: (options?: CloudflareQueueRetryOptions) => void
  timestamp?: Date
}

export interface CloudflareQueueMessageBatch<T = unknown> {
  ackAll: () => void
  messages: CloudflareQueueMessage<T>[]
  queue: string
  retryAll: (options?: CloudflareQueueRetryOptions) => void
}

/** What `onError` returns: `"ack"`, `"retry"`, or `{ retry: { delay: "30s" } }` to retry after a time. */
export type CloudflareQueueBatchErrorAction =
  | "ack"
  | "retry"
  | { retry: { delay?: DelayInput } }

export interface CloudflareQueueBatchHandlerOptions<T = unknown> {
  concurrency?: number
  /**
   * The Queue Definition that takes a message after its last retry, as `deadLetter` of `defineQueue()`. With it, a message
   * that has no retry left sends no `queue.failed`, because that Queue runs it next.
   */
  deadLetter?: string
  onError?: (error: unknown, message: CloudflareQueueMessage<T>, batch: CloudflareQueueMessageBatch<T>) => CloudflareQueueBatchErrorAction | void | Promise<CloudflareQueueBatchErrorAction | void>
  onMessage: (message: CloudflareQueueMessage<T>, batch: CloudflareQueueMessageBatch<T>) => unknown | Promise<unknown>
  /** The Queue Definition name in delivery error reports. Defaults to the name that `batch.queue` encodes. */
  queue?: string
  /** The wait before a retry. The attempt limit is the consumer's `max_retries`, which the build sets from `retries.limit`. */
  retries?: QueueRetries
}

export type VercelQueueRetryDirective =
  | { acknowledge: true }
  | { afterSeconds: number }

export type VercelQueueRetryHandler = (error: unknown, metadata: unknown) => VercelQueueRetryDirective | void

export interface VercelQueueCallbackOptions {
  retry?: VercelQueueRetryHandler
  visibilityTimeoutSeconds?: number
}

interface VercelQueueSendOptions {
  delaySeconds?: number
  headers?: Record<string, string>
  idempotencyKey?: string
  region?: string
  retentionSeconds?: number
}

export interface VercelQueueSendResult {
  messageId?: string | null
}

interface VercelQueueBatchSendMessage extends Omit<VercelQueueSendOptions, "headers" | "region"> {
  payload: unknown
}

/** Result of one message in a `@vercel/queue` `sendBatch()` request, in input order. */
export type VercelQueueBatchSendResult =
  | { messageId: string, status: "sent" }
  | { messageId: null, status: "deferred" }
  | { error: string, retryable: boolean, status: "failed", statusCode: number }

/**
 * One job in `sendBatch()` of a Vercel QueueClient. Omitted `idempotencyKey` values are generated anew on each call.
 * Supply a stable key from the first attempt to deduplicate retries.
 */
export interface VercelQueueSendBatchMessage<T = unknown> {
  payload: T
  transaction?: never
  /** Time before delivery, such as `"1m"`, or the `Date` to deliver at. */
  delay?: DelayInput
  idempotencyKey?: string
  /** How long Vercel keeps the job, such as `"1h"`. */
  retention?: Duration
}

/** Options that apply to every job of a Vercel `sendBatch()` unless the job sets its own. */
export interface VercelQueueSendBatchOptions {
  transaction?: never
  delay?: DelayInput
  retention?: Duration
}

type VercelQueueMessageHandler<T = unknown> = (payload: T, metadata?: unknown) => unknown | Promise<unknown>

type VercelQueueCallbackReturn = (request: Request) => Promise<unknown> | unknown

export interface VercelQueueSDK {
  handleCallback: <TPayload = unknown>(handler: VercelQueueMessageHandler<TPayload>, options?: VercelQueueCallbackOptions) => VercelQueueCallbackReturn
  send: (topic: string, payload: unknown, options?: VercelQueueSendOptions) => Promise<VercelQueueSendResult>
  /** `@vercel/queue` 0.10 and later. A custom client without it makes `sendBatch()` fail with `QUEUE_PROVIDER_FAILED`. */
  sendBatch?: (topic: string, messages: readonly VercelQueueBatchSendMessage[]) => Promise<readonly VercelQueueBatchSendResult[]>
}

/** What `send()` of the `@netlify/async-workloads` client returns. It does not throw when Netlify refuses the event. */
export interface NetlifyAsyncWorkloadsSendResult {
  eventId: string
  sendStatus: "failed" | "succeeded"
}

/** The part of an `@netlify/async-workloads` `AsyncWorkloadsClient` that the Netlify driver calls. */
export interface NetlifyAsyncWorkloadsSDK {
  send: (eventName: string, options?: { data?: unknown, delayUntil?: number }) => Promise<NetlifyAsyncWorkloadsSendResult>
}

/** One job in `sendBatch()` of a Netlify QueueClient. */
export interface NetlifyQueueSendBatchMessage<T = unknown> {
  payload: T
  transaction?: never
  /** Time before delivery, such as `"1m"`, or the `Date` to deliver at. */
  delay?: DelayInput
}

export interface QueueSharedOptions {
  cache?: boolean
}

/** Runs `send` once for `key` across every instance of the app. A repeat of the key does not call `send`. */
export type CloudflareQueueIdempotency = (key: string, send: () => Promise<void>, options?: { ttl: Duration }) => Promise<Result<void, string>>

export interface CloudflareQueueDriverOptions extends QueueSharedOptions {
  binding?: string | CloudflareQueueBinding
  driver: "cloudflare"
  /** Set by the generated server when the app has a Default Database. Without it, `idempotencyKey` returns `QUEUE_IDEMPOTENCY_NEEDS_DATABASE`. */
  idempotency?: CloudflareQueueIdempotency
  /** The Queue name, so that the same `idempotencyKey` in two Queues stays apart. */
  queue?: string
}

interface CloudflareQueueModuleDriverOptions extends QueueSharedOptions {
  binding?: string
  namePrefix?: string
  driver: "cloudflare"
}

export interface VercelQueueDriverOptions extends QueueSharedOptions {
  client?: VercelQueueSDK
  driver: "vercel"
  region?: string
  topic?: string
}

/**
 * The netlify driver sends each job as a Netlify Async Workloads event. A person must turn on the Async Workloads
 * extension for the site, and Netlify keeps and delivers the jobs.
 */
export interface NetlifyQueueDriverOptions extends QueueSharedOptions {
  client?: NetlifyAsyncWorkloadsSDK
  driver: "netlify"
  /** The Async Workloads event name. `useQueue()` sets it from the Queue Definition name. */
  event?: string
}

interface NetlifyQueueModuleDriverOptions extends QueueSharedOptions {
  driver: "netlify"
}

interface VercelQueueModuleDriverOptions extends QueueSharedOptions {
  driver: "vercel"
  region?: string
}

/**
 * The local driver keeps jobs in files under `base` and runs the Queue Definitions in this process.
 * The jobs survive a restart on the same host. They do not move to another host or container.
 */
export interface LocalQueueDriverOptions extends QueueSharedOptions {
  /** Directory of the stored jobs, relative to the working directory. Defaults to `.vitehub/data/queue`. */
  base?: string
  driver: "local"
  /** Queue Definition that receives the jobs. `useQueue()` sets it. */
  queue?: string
  /** The driver whose delivery rules the jobs follow. Defaults to `local`. `vite dev` sets the driver of the build. */
  rules?: LocalQueueRules
}

/**
 * The driver whose documented limits the local driver follows: the largest delay, payload, and batch, and the
 * enqueue options it accepts. Retries follow `retries` of the Queue Definition on every driver. In `vite dev`, a Cloudflare, Netlify, or Vercel app runs its jobs
 * with the local driver and the rules of its hosted driver.
 */
export type LocalQueueRules = QueueDriver

interface LocalQueueModuleDriverOptions extends QueueSharedOptions {
  base?: string
  driver: "local"
}

/**
 * The postgres driver keeps jobs in the `vitehub_queue_jobs` table of a Postgres database. Every server process
 * that runs the app takes jobs from the table, so the jobs survive a restart and spread over all instances.
 * It uses the connection of the Default Database. `QUEUE_POSTGRES_URL` overrides it at runtime.
 */
export interface PostgresQueueDriverOptions extends QueueSharedOptions {
  /** The Database whose Postgres connection Queue uses. The build sets `default` when the Default Database is on Postgres. */
  database?: string
  driver: "postgres"
  /** Queue Definition that receives the jobs. `getQueue()` sets it. */
  queue?: string
}

interface PostgresQueueModuleDriverOptions extends QueueSharedOptions {
  driver: "postgres"
}

/** Postgres options after resolution. The build adds `database` when the Default Database is on Postgres. */
export interface ResolvedPostgresQueueOptions extends PostgresQueueModuleDriverOptions {
  database?: string
}

export type QueueDriverOptions =
  | CloudflareQueueDriverOptions
  | LocalQueueDriverOptions
  | NetlifyQueueDriverOptions
  | PostgresQueueDriverOptions
  | VercelQueueDriverOptions

export type QueueModuleDriverOptions =
  | CloudflareQueueModuleDriverOptions
  | LocalQueueModuleDriverOptions
  | NetlifyQueueModuleDriverOptions
  | PostgresQueueModuleDriverOptions
  | VercelQueueModuleDriverOptions

export type QueueOptions =
  | false
  | (QueueSharedOptions & { base?: string; namePrefix?: string; driver?: undefined })
  | QueueModuleDriverOptions

/** Local options after resolution. `vite dev` adds `rules` for a Cloudflare, Netlify, or Vercel app. */
export interface ResolvedLocalQueueOptions extends LocalQueueModuleDriverOptions {
  rules?: LocalQueueRules
}

export type ResolvedQueueOptions =
  | CloudflareQueueModuleDriverOptions
  | ResolvedLocalQueueOptions
  | NetlifyQueueModuleDriverOptions
  | ResolvedPostgresQueueOptions
  | VercelQueueModuleDriverOptions

/** The one object that a Queue handler receives: the `payload` that was sent, and the delivery details. */
export interface QueueJob<TPayload = unknown> {
  /** Delivery count of this job, from 1. */
  attempts: number
  /** When the job was sent. Missing when the host does not tell: Netlify. */
  enqueuedAt?: Date
  /** Message ID of this job. */
  id: string
  /** Delivery metadata of the provider, when it gives some. */
  metadata?: unknown
  payload: TPayload
  /**
   * Runs this job again after `delay`, with no error. Return it from the handler: `return job.retry({ delay: "5m" })`.
   * ViteHub ignores the handler's result. The attempt counts against `retries.limit`, and `onError` does not run. When
   * the job has no attempts left, it fails with `QUEUE_RETRY_EXHAUSTED`. A delay above 1 hour throws
   * `QUEUE_RETRY_DELAY_TOO_LONG`, because 1 hour is the longest wait on Vercel.
   */
  retry: (options: QueueJobRetryOptions) => void
  /**
   * Aborts when ViteHub enforces the attempt's `timeout` (`QUEUE_JOB_TIMEOUT`), or when the postgres provider loses the
   * job's claim (`QUEUE_CLAIM_LOST`), because another worker took it or renewal did not succeed before the lease
   * expired. A host can stop the attempt first. Pass it to `fetch()` and other calls.
   */
  signal: AbortSignal
}

/** Options of `job.retry()`. */
export interface QueueJobRetryOptions {
  /** How long to wait before the next attempt, such as `"5m"`, or the `Date` to run it at. At most 1 hour. */
  delay: DelayInput
}

export type QueueHandler<TPayload = unknown, TResult = unknown> = (job: QueueJob<TPayload>) => TResult

/**
 * How the wait between retries grows. `constant` keeps `delay`, `linear` waits `delay * retry`, `exponential` doubles
 * it after each retry.
 */
export type QueueRetryBackoff = RetryBackoff

/**
 * When a failed job runs again, the shared `Retries` of `vite-hub/runtime`. The defaults are
 * `{ limit: 3, delay: '10 seconds', backoff: 'exponential' }`, with no `maxDelay`. A Queue takes a `limit` from 0 to
 * 100. On Cloudflare, write `limit` as a number literal, because the build reads it from the file to set the consumer's
 * `max_retries`. A wait is never longer than 12 hours, or 1 hour on Vercel. Cloudflare and Vercel round it to whole
 * seconds.
 */
export type QueueRetries = Retries

/** Options of `defineQueue()`, next to `run`. */
export interface QueueDefinitionOptions {
  cache?: boolean
  callbackOptions?: VercelQueueCallbackOptions
  /**
   * The most jobs of this queue that run at the same time, a whole number of 1 or more. On Cloudflare and Vercel the
   * limit holds for the whole deployment. On local and postgres it holds per server process. Unset: the host default
   * on Cloudflare and Vercel, `1` on local and postgres. Write it as a number literal, because the build reads it from
   * the file to configure the Cloudflare consumer and the Vercel trigger.
   */
  concurrency?: number
  /**
   * Cloudflare: the most messages in one batch, from 1 to 100. Cloudflare's default is 10. Write it as a number literal,
   * because the build reads it from the file to configure the consumer.
   */
  maxBatchSize?: number
  /**
   * Cloudflare: the name of the Queue Definition that receives a job after its last retry, such as `"emails-failed"`.
   * The build writes it as `dead_letter_queue` on the consumer. Write it as a string literal. See
   * `capabilities.deadLetter`. Local and postgres keep dead jobs, so read them with `jobs`.
   */
  deadLetter?: string
  /**
   * Cloudflare: the longest wait before a batch is delivered when it is not full, from `"0s"` to `"60s"`. Cloudflare's
   * default is 5 seconds. Write it as a string literal, because the build reads it from the file to set
   * `max_batch_timeout` on the consumer.
   */
  maxBatchTimeout?: Duration
  onDispatchError?: (error: unknown, context: { name: string }) => unknown | Promise<unknown>
  onError?: CloudflareQueueBatchHandlerOptions["onError"]
  /** When a failed job runs again. Every provider uses it. See `QueueRetries` for the defaults. */
  retries?: QueueRetries
  /**
   * ViteHub's time limit for one attempt, such as `"30s"` or `"5 minutes"`. Default `"15 minutes"`. When enforced,
   * `job.signal` aborts and the attempt fails with `QUEUE_JOB_TIMEOUT`. A host can stop the attempt before either
   * occurs. A `run` that ignores the signal keeps running and can overlap its retry.
   */
  timeout?: Duration
}

/** A Queue Definition: `defineQueue({ schema, run, ...options })`. */
export interface QueueDefinition<TPayload = unknown, TResult = unknown> extends QueueDefinitionOptions {
  /** Runs one job. It gets the `payload` and the delivery details in one object. */
  run: QueueHandler<TPayload, TResult>
  /**
   * A Standard Schema, such as a Zod or Valibot schema, that checks the payload of each send. `send()` returns
   * `QUEUE_PAYLOAD_INVALID` and sends nothing when it fails. The job gets the schema output.
   */
  schema?: StandardSchemaV1<unknown, TPayload>
}

/**
 * Options of `send()`. ViteHub generates the message ID. To deduplicate sends, pass `idempotencyKey` when
 * `capabilities.idempotency` is `true`. An option that the driver lacks returns `QUEUE_OPERATION_UNSUPPORTED`.
 */
export interface QueueEnqueueOptions {
  contentType?: CloudflareQueueContentType
  /**
   * Time before delivery, such as `"30s"`, `"5m"`, or `"1 day"`, or the `Date` to deliver at. A number fails with
   * `RUNTIME_DURATION_INVALID`. `capabilities.delay.max` is the longest delay of the driver.
   */
  delay?: DelayInput
  /**
   * How long `idempotencyKey` stays taken after the send, even when the job has run, such as `"24h"`. A send with
   * the same key in that time sends nothing. The driver may return the accepted job's ID. A missing or empty
   * `idempotencyKey` returns `QUEUE_DEDUPE_NEEDS_KEY`.
   * Without it, a key lasts as long as the driver keeps it: see the Queue hosts page. A send with `transaction` takes
   * it too: the outbox holds the key for the window and passes the rest of it to the driver. `stage()` rejects it.
   */
  dedupeFor?: Duration
  idempotencyKey?: string
  region?: string
  /** How long the provider keeps the job, such as `"1h"`. A number fails with `RUNTIME_DURATION_INVALID`. */
  retention?: Duration
  /**
   * The `tx` of `db.transaction(async tx => ...)` on the Default Database. The job is sent only when the transaction
   * commits. The postgres driver saves the job in its jobs table inside the transaction. Other drivers save it in the
   * outbox of the Default Database and send it after the commit: read `useQueueOutbox()`. Without a Default Database,
   * `capabilities.transaction` is `false` and `send()` returns `QUEUE_OPERATION_UNSUPPORTED`.
   */
  transaction?: QueueTransaction
}

/**
 * A live Drizzle transaction of a ViteHub Database, the `tx` of `db.transaction()`. The root `db` is not a transaction.
 * The Postgres driver also requires `isDatabaseTransaction(tx, "postgresql")`; a SQLite `tx` can stage an outbox send
 * for other drivers, but cannot write to the Postgres jobs table.
 */
export interface QueueTransaction {
  $query?: (text: string, params?: readonly unknown[]) => Promise<Record<string, unknown>[]>
  rollback: () => never
}

/**
 * `queued`: the driver stored a new job, or the Default Database stored an outbox entry for dispatch after commit.
 * `duplicate`: a job with the same `idempotencyKey` exists, or `dedupeFor` still
 * holds the key, so the send stored nothing. `messageId` is then the ID of the first job when the driver knows it.
 * `accepted`: the provider took the send and dedupes on its side, so ViteHub cannot tell a new job from a duplicate.
 * Vercel returns it for a send with an `idempotencyKey`.
 */
export type QueueSendStatus = "accepted" | "duplicate" | "queued"

export type QueueSendResult = {
  messageId?: string
  /** The outbox message of a send with `transaction` that the driver cannot join. The job is sent after the commit. */
  outboxId?: string
  status: QueueSendStatus
}

/**
 * A statement for `db.batch([...])` that saves a job in the outbox, from `useQueue(name).stage()`. It is a Drizzle
 * batch item of the Default Database. The job is sent after the batch commits.
 */
export interface QueueStagedJob {
  /** Provisional ID. If this key already exists when the batch commits, the existing job keeps its ID. */
  outboxId: string
  statement: QueueBatchStatement
}

/**
 * A Drizzle query that `db.batch()` takes. Its `dialect` is `never`, so the type fits Drizzle's `BatchItem` of every
 * dialect: the statement has the dialect of the Default Database.
 */
export interface QueueBatchStatement {
  readonly _: { readonly dialect: never, readonly result: unknown }
}

/** One job in the outbox of the Default Database. Times are milliseconds since the epoch. */
export interface QueueOutboxEntry {
  id: string
  /** The name of the Queue Definition. */
  topic: string
  idempotencyKey: string
  payload: unknown
  options?: Record<string, unknown>
  /** `pending` waits for a send, `sent` is done, and `failed` used all its attempts. */
  state: "failed" | "pending" | "sent"
  attempts: number
  claimedUntil?: number
  nextAttemptAt: number
  createdAt: number
  sentAt?: number
  lastError?: string
}

/** Result of one outbox sweep. */
export interface QueueOutboxSweepResult {
  /** Jobs that used all 10 attempts and are now `failed`. */
  failed: number
  /** Jobs whose send failed and that wait for the next attempt. */
  pending: number
  /** Sent jobs older than 7 days that the sweep deleted. */
  pruned: number
  sent: number
}

/**
 * The jobs that `send({ transaction })` and `stage()` keep in the outbox of the Default Database until they are sent.
 * `vitehub queue outbox list|sweep|retry` runs the same calls.
 */
export interface QueueOutbox {
  /** Outbox jobs, newest first, 100 at most by default. */
  list: (filter?: { limit?: number, queue?: string, state?: QueueOutboxEntry["state"] }) => Promise<Result<QueueOutboxEntry[], "QUEUE_OUTBOX_UNAVAILABLE">>
  /** Makes a `failed` job pending with 10 new attempts. `retried` is `false` when no failed job has the id. */
  retry: (id: string) => Promise<Result<{ retried: boolean }, "QUEUE_OUTBOX_UNAVAILABLE">>
  /**
   * Sends the due pending jobs, 50 at most by default, and deletes sent jobs older than 7 days. Each outbox send runs
   * it at most once a minute per process. Call it from a Schedule when the app sends few jobs.
   */
  sweep: (options?: { limit?: number }) => Promise<Result<QueueOutboxSweepResult, "QUEUE_OUTBOX_UNAVAILABLE">>
}

/** The outbox that the generated server takes from `useOutbox()` of `vite-hub/database`. */
export interface QueueOutboxStore {
  stage: (tx: unknown, message: QueueOutboxMessage, onCommit: (id: string) => unknown) => Promise<{ duplicate: boolean, id: string }>
  statement: (message: QueueOutboxMessage, onCommit: (id: string) => unknown) => Promise<{ id: string, statement: object }>
  claim: (options?: { id?: string, limit?: number, now?: number }) => Promise<QueueOutboxEntry[]>
  settle: (entry: QueueOutboxEntry, options?: { error?: string, maxAttempts?: number, now?: number }) => Promise<QueueOutboxEntry["state"] | undefined>
  settleMany?: (items: ReadonlyArray<{ entry: QueueOutboxEntry, options?: { error?: string, maxAttempts?: number, now?: number } }>) => Promise<Array<QueueOutboxEntry["state"] | undefined>>
  list: (filter?: { limit?: number, state?: QueueOutboxEntry["state"], topic?: string }) => Promise<QueueOutboxEntry[]>
  retry: (id: string) => Promise<boolean>
  prune: (before: number) => Promise<number>
}

export interface QueueOutboxMessage {
  topic: string
  payload: unknown
  idempotencyKey?: string
  options?: Record<string, unknown>
}

export interface NormalizedQueueEnqueueInput<TPayload = unknown> {
  id: string
  options: QueueEnqueueOptions
  payload: TPayload
}

/** Codes that Queue operations return in the `[error, data]` tuple. Config errors throw instead. */
export type QueueErrorCode =
  | "QUEUE_DEDUPE_NEEDS_KEY"
  | "QUEUE_DEDUPE_WINDOW_TOO_LONG"
  | "QUEUE_DELAY_TOO_LONG"
  | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE"
  | "QUEUE_NETLIFY_SEND_REFUSED"
  | "QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED"
  | "QUEUE_OPERATION_UNSUPPORTED"
  | "QUEUE_PAYLOAD_INVALID"
  | "QUEUE_PROVIDER_FAILED"
  | "QUEUE_PROVIDER_INVALID_RESPONSE"
  | "QUEUE_TRANSACTION_DATABASE_MISMATCH"
  | "RUNTIME_DELAY_INVALID"
  | "RUNTIME_DURATION_INVALID"

/** Codes that `send()` and `sendBatch()` of a Cloudflare QueueClient return. */
export type CloudflareQueueErrorCode = "QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_PROVIDER_FAILED" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"

/** Codes that `send()` and `sendBatch()` of a local QueueClient return. */
export type LocalQueueErrorCode = CloudflareQueueErrorCode | "QUEUE_DEDUPE_WINDOW_TOO_LONG"

/** Codes that `send()` and `sendBatch()` of a Netlify QueueClient return. */
export type NetlifyQueueErrorCode = "QUEUE_NETLIFY_SEND_REFUSED" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_PROVIDER_FAILED" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"

/** Codes that `send()` and `sendBatch()` of a postgres QueueClient return. */
export type PostgresQueueErrorCode = "QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_PROVIDER_FAILED" | "QUEUE_TRANSACTION_DATABASE_MISMATCH" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"

/** One job in `sendBatch()` of a local or postgres QueueClient. */
export interface LocalQueueSendBatchMessage<T = unknown> {
  payload: T
  transaction?: never
  /** Time before delivery, such as `"1m"`, or the `Date` to deliver at. */
  delay?: DelayInput
  idempotencyKey?: string
}

/** Codes that `send()` and `sendBatch()` of a Vercel QueueClient return. */
export type VercelQueueErrorCode = Exclude<QueueErrorCode, "QUEUE_DELAY_TOO_LONG" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_NETLIFY_SEND_REFUSED" | "QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED" | "QUEUE_PAYLOAD_INVALID" | "QUEUE_TRANSACTION_DATABASE_MISMATCH">

interface QueueClientBase<P extends QueueDriver = QueueDriver> {
  readonly native: unknown
  readonly driver: P
}

/**
 * `send()` and `sendBatch()` return `[error, data]`. `error.code` is one of the codes in the method type.
 */
export interface CloudflareQueueClient<TPayload = unknown> extends QueueClientBase<"cloudflare"> {
  readonly binding: CloudflareQueueBinding
  createBatchHandler: <TMessage = unknown>(options: CloudflareQueueBatchHandlerOptions<TMessage>) => (batch: CloudflareQueueMessageBatch<TMessage>) => Promise<void>
  send: (payload: TPayload, options?: QueueEnqueueOptions) => Promise<Result<QueueSendResult, CloudflareQueueErrorCode>>
  sendBatch: (items: CloudflareQueueSendBatchItem<TPayload>[], options?: Omit<QueueEnqueueOptions, "dedupeFor" | "transaction"> & { dedupeFor?: never, transaction?: never }) => Promise<Result<QueueSendResult[], Exclude<CloudflareQueueErrorCode, "QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE">>>
}

/**
 * `send()` and `sendBatch()` return `[error, data]`. `error.code` is one of the codes in the method type.
 */
export interface VercelQueueClient<TPayload = unknown> extends QueueClientBase<"vercel"> {
  readonly topic: string
  send: (payload: TPayload, options?: QueueEnqueueOptions) => Promise<Result<QueueSendResult, VercelQueueErrorCode>>
  /**
   * Sends 1 to 100 jobs in one `@vercel/queue` request. When any job fails, it returns `QUEUE_PROVIDER_FAILED`
   * with the per-job results in `error.cause.results`. Request-level failures can occur after jobs are accepted.
   * To retry safely, supply the same caller-provided `idempotencyKey` on every job from the first attempt.
   * Generated keys change on each call and do not deduplicate retries.
   */
  sendBatch: (items: VercelQueueSendBatchMessage<TPayload>[], options?: VercelQueueSendBatchOptions) => Promise<Result<QueueSendResult[], VercelQueueErrorCode>>
  callback: <TMessage = unknown>(handler: VercelQueueMessageHandler<TMessage>, options?: VercelQueueCallbackOptions) => VercelQueueCallbackReturn
}

/**
 * `send()` returns when Netlify accepts the Async Workloads event. `send()` and `sendBatch()` return `[error, data]`.
 */
export interface NetlifyQueueClient<TPayload = unknown> extends QueueClientBase<"netlify"> {
  readonly event: string
  send: (payload: TPayload, options?: QueueEnqueueOptions) => Promise<Result<QueueSendResult, NetlifyQueueErrorCode>>
  /**
   * Sends the jobs one at a time, because Async Workloads has no batch send. It stops at the first job that fails, so
   * the jobs before it stay queued.
   */
  sendBatch: (items: NetlifyQueueSendBatchMessage<TPayload>[], options?: { delay?: DelayInput, transaction?: never }) => Promise<Result<QueueSendResult[], NetlifyQueueErrorCode>>
}

/**
 * `send()` stores the job under `base` and returns when the file is written. This process then runs the
 * Queue Definition. `send()` and `sendBatch()` return `[error, data]`.
 */
export interface LocalQueueClient<TPayload = unknown> extends QueueClientBase<"local"> {
  readonly queue: string
  send: (payload: TPayload, options?: QueueEnqueueOptions) => Promise<Result<QueueSendResult, LocalQueueErrorCode>>
  sendBatch: (items: LocalQueueSendBatchMessage<TPayload>[], options?: { delay?: DelayInput, transaction?: never }) => Promise<Result<QueueSendResult[], Exclude<LocalQueueErrorCode, "QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_DEDUPE_WINDOW_TOO_LONG" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE">>>
}

/**
 * `send()` inserts the job in the Postgres table and returns when the insert commits. Any server process of the app
 * then runs the Queue Definition. `send()` and `sendBatch()` return `[error, data]`.
 */
export interface PostgresQueueClient<TPayload = unknown> extends QueueClientBase<"postgres"> {
  readonly queue: string
  send: (payload: TPayload, options?: QueueEnqueueOptions) => Promise<Result<QueueSendResult, PostgresQueueErrorCode>>
  /** Inserts all jobs in one transaction. When one insert fails, no job of the batch is stored. */
  sendBatch: (items: LocalQueueSendBatchMessage<TPayload>[], options?: { delay?: DelayInput, transaction?: never }) => Promise<Result<QueueSendResult[], Exclude<PostgresQueueErrorCode, "QUEUE_DEDUPE_NEEDS_KEY">>>
}

interface QueueClientMap<TPayload> {
  cloudflare: CloudflareQueueClient<TPayload>
  local: LocalQueueClient<TPayload>
  netlify: NetlifyQueueClient<TPayload>
  postgres: PostgresQueueClient<TPayload>
  vercel: VercelQueueClient<TPayload>
}

export type QueueClient<P extends QueueDriver = QueueDriver, TPayload = unknown> = QueueClientMap<TPayload>[P]

/** One job of `sendBatch()` on a Queue handle. Options of the job override the options of the batch. */
export interface QueueSendBatchItem<TPayload = unknown> extends Omit<QueueSendBatchOptions, "idempotencyKey"> {
  /** A key for this job on drivers that support batch idempotency. Cloudflare supports keys only on `send()`. */
  idempotencyKey?: string
  payload: TPayload
}

/**
 * The result of `sendBatch()`. A job that fails is in `errors` with its `index`, and the other jobs are sent. `sent`
 * holds the `index` of each job that the driver accepted. `retryable` of a failed job is `true` when a second send of
 * that job can work, as on a send error.
 */
export interface QueueSendBatchResult {
  errors: Array<{ code: QueueErrorCode, index: number, message: string, retryable: boolean }>
  sent: Array<QueueSendResult & { index: number }>
}

/** Defaults of `sendBatch()`. The call takes no idempotency key, region or transaction. */
export type QueueSendBatchOptions = Omit<QueueEnqueueOptions, "dedupeFor" | "idempotencyKey" | "region" | "transaction"> & { dedupeFor?: never, idempotencyKey?: never, region?: never, transaction?: never }

/** Options of `defer()`. A deferred send runs after the response, when a Database transaction has ended. */
export type QueueDeferOptions = Omit<QueueEnqueueOptions, "transaction"> & { transaction?: never }

/**
 * The handle that `useQueue(name)` returns. Each method returns `[error, data]`, except `defer()`. `send()` and
 * `sendBatch()` load the driver on the first call. In `vite dev` and in tests, `driver` is `local`.
 */
export interface QueueHandle<TPayload = unknown> {
  /** What the driver can do. An option whose flag is `false` returns `QUEUE_OPERATION_UNSUPPORTED`. */
  readonly capabilities: QueueCapabilities
  /** Sends one job after the response, through `waitUntil`. A failure goes to the log and to `onDispatchError`. */
  defer: (payload: TPayload, options?: QueueDeferOptions) => void
  readonly driver: QueueDriver
  /** The stored jobs of this Queue. When `capabilities.jobs` is `false`, each method returns `QUEUE_OPERATION_UNSUPPORTED`. */
  readonly jobs: QueueJobs
  readonly name: string
  send: (payload: TPayload, options?: QueueEnqueueOptions) => Promise<Result<QueueSendResult, QueueErrorCode>>
  /** Sends 1 to 100 jobs in one call. */
  sendBatch: (items: QueueSendBatchItem<TPayload>[], options?: QueueSendBatchOptions) => Promise<Result<QueueSendBatchResult, QueueErrorCode>>
  /**
   * Returns a statement for `db.batch([...])` that saves one job in the outbox of the Default Database. The job is sent
   * after the batch commits. Use it on Cloudflare D1, which has no `db.transaction()`. On other Databases, pass
   * `{ transaction: tx }` to `send()`. Without a Default Database it returns `QUEUE_OUTBOX_UNAVAILABLE`.
   */
  stage: (payload: TPayload, options?: QueueDeferOptions) => Promise<Result<QueueStagedJob, QueueErrorCode | "QUEUE_OUTBOX_UNAVAILABLE">>
  /** How many jobs of this Queue are pending, running and dead. When `capabilities.stats` is `false`, it returns `QUEUE_OPERATION_UNSUPPORTED`. */
  stats: () => Promise<Result<QueueStats, QueueJobsErrorCode>>
}

/** The jobs of one Queue that the store holds. A job leaves the store when `run()` succeeds. */
export interface QueueStats {
  dead: number
  pending: number
  running: number
}

/** Codes that the methods of `useQueue(name).jobs` return. */
export type QueueJobsErrorCode =
  | "QUEUE_JOBS_CURSOR_INVALID"
  | "QUEUE_JOBS_UNAVAILABLE"
  | "QUEUE_JOB_DUPLICATE"
  | "QUEUE_JOB_NOT_FOUND"
  | "QUEUE_JOB_RUNNING"
  | "QUEUE_OPERATION_UNSUPPORTED"
  | "QUEUE_PROVIDER_FAILED"

/**
 * The stored jobs of one Queue, on the local and postgres drivers. A job leaves the store when `run()` succeeds, so
 * the store has pending, running and dead jobs.
 */
export interface QueueJobs {
  /** Removes the pending or dead jobs of this Queue. Running jobs stay. */
  clear: (options?: { state?: "dead" | "pending" }) => Promise<Result<{ cleared: number }, QueueJobsErrorCode>>
  /** The job with this message ID, with its payload. */
  get: (id: string) => Promise<Result<LocalQueueJobDetail, QueueJobsErrorCode>>
  /** One page of jobs. Pass `cursor` to read the next page. `limit` is 1 to 1,000. */
  list: (options?: PageOptions & { state?: LocalQueueJob["state"] }) => Promise<Result<Page<LocalQueueJob>, QueueJobsErrorCode>>
  /** Runs the job now. A dead job gets a new set of attempts. */
  retry: (id: string) => Promise<Result<LocalQueueJob, QueueJobsErrorCode>>
}

/** Discovered Queue Definitions. Generated declarations extend this interface. */
export interface QueueRegistry {}

export type QueueName = Extract<keyof QueueRegistry, string>
type QueuePayloadMap = {
  [TName in QueueName]: QueueRegistry[TName] extends { schema: StandardSchemaV1<infer TInput, unknown> }
    ? TInput
    : QueueRegistry[TName] extends { run: (job: infer TJob) => unknown }
      ? TJob extends QueueJob<infer TPayload> ? TPayload : never
      : never
}

/**
 * Looks up the payload of a Queue, including for a generic name. A union of names gives the union of their payloads.
 */
export type QueuePayload<TName extends QueueName> = QueuePayloadMap[TName]

export type NamedQueueHandle<TName extends QueueName> = TName extends QueueName
  ? QueueHandle<QueuePayload<TName>> & { readonly name: TName }
  : never

export interface QueueDefinitionRegistry {
  [name: string]: () => Promise<{ default?: QueueDefinition } | QueueDefinition>
}

export interface DiscoveredQueueDefinition {
  /** Plugin that contributed this Definition through `vitehub.queues`, when it was not found in the app. */
  contributor?: string
  handler: string
  name: string
  /** Why the contributing plugin adds this Definition. */
  reason?: string
  source?: "server-queues" | "vite-plugin-contribution" | "vite-suffix"
}

/** The last delivery error of a stored job, as `vitehub queue jobs` shows it. */
export interface QueueDeliveryErrorDetails {
  code?: string
  details?: Readonly<Record<string, unknown>>
  docs?: string
  fix?: string
  message: string
  name: string
  stack?: string
}

/** The delivery rules that the local engine applies. */
export interface LocalQueueDeliveryRules {
  /** Largest `delay`, in seconds, that a send accepts. */
  maxDelaySeconds?: number
  /** Largest number of jobs in one `sendBatch()`. */
  maxBatchJobs?: number
  /** Largest JSON size in bytes of all payloads of one `sendBatch()`. */
  maxBatchBytes?: number
  /** Largest JSON size in bytes of one payload. */
  maxPayloadBytes?: number
  /** Accepted `retention`, in seconds. A job expires at the end of its retention, whether it ran or not. */
  retention?: { defaultSeconds: number, maxSeconds: number, minSeconds: number }
  /** The provider whose documented rules these are. */
  rules: LocalQueueRules
  /** Enqueue options that fail with `QUEUE_OPERATION_UNSUPPORTED`. */
  unsupportedOptions: readonly ("contentType" | "dedupeFor" | "idempotencyKey" | "region" | "retention" | "transaction")[]
}

export interface LocalQueueStatus {
  /** Absolute directory of the local provider, or the Postgres table and database, without the password. */
  base: string
  /** The local provider only: dead jobs kept per Queue Definition. Older dead jobs are deleted. The postgres provider keeps them all. */
  deadLimit?: number
  /**
   * `single-host`: the jobs survive a restart of this host. Another host or a new container does not see them.
   * `shared`: the postgres provider keeps the jobs in Postgres, and every instance of the app takes jobs from it.
   */
  durability: "shared" | "single-host"
  queues: Record<string, { dead: number, pending: number, running: number }>
}

/** Claim metadata for a currently running stored job, when the driver tracks claims (`capabilities.jobClaims`). */
export interface QueueJobClaim {
  /** When the current worker claimed this running attempt. */
  claimedAt?: Date
  /** When the claim lease expires if not renewed. Omitted when the driver holds an in-process claim without a timed lease. */
  expiresAt?: Date
  /** Identifier of the worker holding the claim. */
  holder?: string
}

/** One stored job, as `vitehub queue jobs list` shows it. Times are `Date` values. Over JSON they are ISO strings. */
export interface LocalQueueJob {
  attempts: number
  /** When a pending job runs next. */
  availableAt: Date
  /** Active worker claim metadata when `state` is `"running"` and the driver tracks claims (`capabilities.jobClaims`). */
  claim?: QueueJobClaim
  enqueuedAt: Date
  /** The last delivery error. A pending job has one after a failed attempt. */
  error?: QueueDeliveryErrorDetails
  /** When the job expires, for Vercel rules. */
  expiresAt?: Date
  /** When the job became dead. */
  failedAt?: Date
  /** The message ID that `runQueue()` returned. */
  id: string
  queue: string
  state: "dead" | "pending" | "running"
}

/** One stored job with its payload, as `vitehub queue jobs get` shows it. */
export interface LocalQueueJobDetail extends LocalQueueJob {
  /** The local provider only: the file of the job. */
  file?: string
  idempotencyKey?: string
  payload?: unknown
}

/** Which jobs `jobs()` lists. */
export interface QueueJobsFilter {
  /** The `cursor` of the previous page. Without it, the list starts with the newest job. */
  cursor?: string
  /** Jobs in one page, 1 to 1,000. Defaults to 1,000. */
  limit?: number
  queue?: string
  state?: LocalQueueJob["state"]
}

/** One page of stored jobs, newest first. */
export interface QueueJobsPage {
  /** Pass it as `cursor` to read the next page. Missing on the last page. */
  cursor?: string
  jobs: LocalQueueJob[]
}

/** Which jobs `clear()` removes. Running jobs always stay. */
export interface LocalQueueClearFilter {
  queue?: string
  state?: "dead" | "pending"
}

/** What `retryDead()` did: how many dead jobs run again, and the message IDs of the dead jobs that it skipped. */
export interface QueueRetryDeadResult {
  retried: number
  /** Dead jobs whose `idempotencyKey` a live job or a newer dead job holds. They stay dead. */
  skipped: string[]
}

/**
 * The stored jobs of a provider that ViteHub can read: the local and the postgres provider. The Queue operations,
 * so `vitehub queue jobs` and the Console, read jobs through it.
 */
export interface QueueJobStore {
  /** The directory of the local provider, or the Postgres table and database, without the password. */
  readonly base: string
  /** Removes the stored jobs that match, except running jobs. Returns how many it removed. */
  clear: (filter?: LocalQueueClearFilter) => Promise<number>
  /** The newest stored job with this message ID, with its payload. */
  job: (id: string) => Promise<LocalQueueJobDetail | undefined>
  /** The first page of `jobsPage(filter)`: at most 1,000 stored jobs, newest first. */
  jobs: (filter?: QueueJobsFilter) => Promise<LocalQueueJob[]>
  /**
   * One page of the stored jobs that match `filter`, newest first. Jobs created at the same time keep one stable order
   * across pages. `cursor` is missing on the last page.
   */
  jobsPage: (filter?: QueueJobsFilter) => Promise<QueueJobsPage>
  readonly driver: "local" | "postgres"
  /**
   * Runs the newest stored job with this message ID now. A dead job gets a new set of attempts. A pending job keeps
   * its attempts and does not wait for its delay or retry delay. A running job is not changed. `duplicate`: a newer
   * live job holds the `idempotencyKey` of the dead job.
   */
  retry: (id: string) => Promise<LocalQueueJob | "duplicate" | "missing" | "running">
  /**
   * Gives every dead job of the queue a new set of attempts and runs it now, in batches of 500. A dead job is skipped
   * when a live job or a newer dead job holds its `idempotencyKey`.
   */
  retryDead: (queue: string) => Promise<QueueRetryDeadResult>
  readonly rules: LocalQueueDeliveryRules
  status: () => Promise<LocalQueueStatus>
}
