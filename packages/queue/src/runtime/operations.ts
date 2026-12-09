import { redactInspectionText } from "@vite-hub/internal/inspect"
import { runtimeErrorDiagnostics } from "@vite-hub/runtime/internal/error-diagnostics"

import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { isQueueError, normalizePublicQueueIdentifier } from "../errors.ts"
import { getQueueRuntimeConfig, getQueueRuntimeJobStore, getQueueRuntimeJobWorkers, listQueueDefinitionNames, loadQueueDefinition } from "../internal/runtime/state.ts"
import { sendToNamedQueue, useQueueOutbox } from "./client.ts"
import { loadQueueJobStore, queueJobsUnavailable } from "./jobs.ts"

import type { LocalQueueJob, LocalQueueJobDetail, LocalQueueStatus, QueueJobStore } from "../drivers/local.ts"

import type { Duration, Result, ResultError } from "@vite-hub/runtime"
import type { LocalQueueRules, QueueEnqueueOptions, QueueDriver, QueueOutboxEntry, QueueOutboxSweepResult, QueueRetryDeadResult, QueueSendStatus } from "../types.ts"

export interface QueueListResult {
  /** `undefined` when the runtime has not installed a Queue configuration. */
  driver?: QueueDriver
  /** The local provider only: the provider whose delivery rules the jobs follow. In `vite dev`, the provider of the build. */
  rules?: LocalQueueRules
  /**
   * The local and postgres providers only: where the jobs are and what survives. `single-host` jobs survive a restart
   * on this host, but not a move to another host or a new container. `shared` jobs are in Postgres, and every
   * instance of the app runs them.
   */
  storage?: { base: string, deadLimit?: number, durability: LocalQueueStatus["durability"] }
  /**
   * `concurrency` is the most jobs of the queue that run at once and where that limit holds: `deployment` on Cloudflare
   * and Vercel, `process` on local and postgres. `limit` is missing when the host default applies. `dead`, `pending`, and
   * `running` are job counts of the local and postgres providers. Hosted providers do not report a backlog.
   */
  queues: Array<{ concurrency: QueueConcurrency, dead?: number, name: string, pending?: number, running?: number }>
  /** The postgres provider only: whether this server process runs jobs. `QUEUE_WORKERS=false` sets it to `false`. */
  workers?: boolean
}

/** How many jobs of one queue run at once, and where the limit holds. */
export interface QueueConcurrency {
  /** Missing on Cloudflare and Vercel when the Definition does not set `concurrency`: the host decides. */
  limit?: number
  scope: "deployment" | "process"
}

async function queueConcurrency(name: string, driver: QueueDriver | undefined): Promise<QueueConcurrency> {
  const limit = (await loadQueueDefinition(name))?.concurrency
  if (driver === "local" || driver === "postgres") return { limit: limit ?? 1, scope: "process" }
  return { ...(limit === undefined ? {} : { limit }), scope: "deployment" }
}

export interface QueueJobsListInput {
  /** The `cursor` of the previous page. Without it, the list starts with the newest job. */
  cursor?: string
  /** Jobs in one page, 1 to 1,000. Defaults to 1,000. */
  limit?: number
  queue?: string
  state?: LocalQueueJob["state"]
}

export interface QueueJobsListResult {
  /** Absolute directory of the local provider, or the Postgres table and database, without the password. */
  base: string
  /** Pass it as `cursor` to read the next page. Missing on the last page. */
  cursor?: string
  /** One page of stored jobs, newest first. Completed jobs are deleted, so the list has pending, running, and dead jobs. */
  jobs: LocalQueueJob[]
  driver: QueueJobStore["driver"]
  /** The provider whose delivery rules the jobs follow. */
  rules: LocalQueueRules
}

export interface QueueJobsClearInput {
  queue?: string
  state?: "dead" | "pending"
}

export type { LocalQueueJob, LocalQueueJobDetail, QueueRetryDeadResult }

export interface QueueSendOperationResult {
  messageId?: string
  driver?: QueueDriver
  queue: string
  status: QueueSendStatus
}

export interface QueueSendOperationInput {
  /** Time before delivery, such as `"1m"`. The send reads it, and a wrong one fails with `RUNTIME_DURATION_INVALID`. */
  delay?: string
  idempotencyKey?: string
  payload: unknown
  queue: string
}

const statuses: Readonly<Record<string, number>> = {
  QUEUE_DEFINITION_NAME_INVALID: 400,
  QUEUE_DEFINITION_NOT_FOUND: 404,
  QUEUE_DISABLED: 409,
  QUEUE_JOB_DUPLICATE: 409,
  QUEUE_JOBS_CURSOR_INVALID: 400,
  QUEUE_JOBS_UNAVAILABLE: 409,
  QUEUE_JOB_NOT_FOUND: 404,
  QUEUE_JOB_RUNNING: 409,
  QUEUE_OUTBOX_UNAVAILABLE: 409,
  QUEUE_PAYLOAD_INVALID: 400,
  QUEUE_PROVIDER_FAILED: 502,
  QUEUE_PROVIDER_INVALID_RESPONSE: 502,
}

function isOperationUnsupported(error: unknown): error is ResultError<"QUEUE_OPERATION_UNSUPPORTED"> {
  return typeof error === "object" && error !== null && "code" in error && error.code === "QUEUE_OPERATION_UNSUPPORTED"
}

function failure(error: unknown): unknown {
  if (runtimeErrorDiagnostics.RUNTIME_DURATION_INVALID.is(error) || runtimeErrorDiagnostics.RUNTIME_DELAY_INVALID.is(error)) return Object.assign(error, { status: 400, statusMessage: redactInspectionText(error.message) })
  if (isOperationUnsupported(error)) return Object.assign(error, { statusMessage: redactInspectionText(error.message) })
  if (!isQueueError(error)) return error
  return Object.assign(error, { status: statuses[error.code] ?? 500, statusMessage: redactInspectionText(error.message) })
}

export async function listQueues(): Promise<QueueListResult> {
  const config = getQueueRuntimeConfig()
  if (config === false) throw failure(queueErrorDiagnostics.QUEUE_DISABLED())
  const names = listQueueDefinitionNames()
  const concurrency = await Promise.all(names.map(name => queueConcurrency(name, config?.driver)))
  if (config?.driver === "local" || config?.driver === "postgres") {
    const status = config.driver === "postgres"
      ? await (await getQueueRuntimeJobStore())?.status()
      : await (await import("../internal/runtime/local-client.ts")).getLocalQueueStatus(config)
    if (status) {
      const empty = { dead: 0, pending: 0, running: 0 }
      const workers = config.driver === "postgres" ? getQueueRuntimeJobWorkers() : undefined
      return {
        driver: config.driver,
        ...(config.driver === "local" && config.rules && config.rules !== "local" ? { rules: config.rules } : {}),
        queues: names.map((name, index) => ({ concurrency: concurrency[index]!, name, ...empty, ...status.queues[name] })),
        storage: { base: status.base, ...(status.deadLimit === undefined ? {} : { deadLimit: status.deadLimit }), durability: status.durability },
        ...(workers === undefined ? {} : { workers }),
      }
    }
  }
  return {
    ...(config ? { driver: config.driver } : {}),
    queues: names.map((name, index) => ({ concurrency: concurrency[index]!, name })),
  }
}

export async function sendToQueue(input: QueueSendOperationInput): Promise<QueueSendOperationResult> {
  const queue = normalizePublicQueueIdentifier(input.queue)
  if (!queue) throw failure(queueErrorDiagnostics.QUEUE_DEFINITION_NAME_INVALID())
  const options: QueueEnqueueOptions = {
    // SAFETY: CLI and Console input is text. The send reads it with parseDuration() and returns RUNTIME_DURATION_INVALID for a wrong one.
    ...(input.delay === undefined ? {} : { delay: input.delay as Duration }),
    ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
  }
  let result
  try {
    result = await sendToNamedQueue(queue, input.payload, options)
  }
  catch (error) {
    throw failure(error)
  }
  const [error, sent] = result
  if (error) throw failure(error)
  const config = getQueueRuntimeConfig()
  return {
    ...(sent?.messageId ? { messageId: sent.messageId } : {}),
    ...(config ? { driver: config.driver } : {}),
    queue,
    status: sent.status,
  }
}

async function localJobs(): Promise<QueueJobStore> {
  const store = await loadQueueJobStore().catch((error: unknown) => {
    throw failure(error)
  })
  if (!store) {
    throw failure(queueJobsUnavailable())
  }
  return store
}

function jobNotFound(): unknown {
  return failure(queueErrorDiagnostics.QUEUE_JOB_NOT_FOUND())
}

export async function listQueueJobs(input: QueueJobsListInput): Promise<QueueJobsListResult> {
  const engine = await localJobs()
  const page = await engine.jobsPage(input).catch((error: unknown) => {
    throw failure(error)
  })
  return { base: engine.base, ...page, driver: engine.driver, rules: engine.rules.rules }
}

export async function showQueueJob(id: string): Promise<{ job: LocalQueueJobDetail }> {
  const job = await (await localJobs()).job(id)
  if (!job) throw jobNotFound()
  return { job }
}

export async function retryQueueJob(id: string): Promise<{ job: LocalQueueJob }> {
  const result = await (await localJobs()).retry(id)
  if (result === "missing") throw jobNotFound()
  if (result === "running") throw failure(queueErrorDiagnostics.QUEUE_JOB_RUNNING())
  if (result === "duplicate") throw failure(queueErrorDiagnostics.QUEUE_JOB_DUPLICATE())
  return { job: result }
}

export interface QueueJobsRetryInput {
  /** The message ID of one job. */
  id?: string
  /** With `state: "dead"` and no `id`: every dead job of this Queue Definition. */
  queue?: string
  state?: "dead"
}

export async function retryDeadQueueJobs(queue: string): Promise<QueueRetryDeadResult> {
  return await (await localJobs()).retryDead(queue)
}

export async function clearQueueJobs(input: QueueJobsClearInput): Promise<{ cleared: number }> {
  return { cleared: await (await localJobs()).clear(input) }
}

async function outboxValue<T>(result: Promise<Result<T, "QUEUE_OUTBOX_UNAVAILABLE">>): Promise<T> {
  const [error, value] = await result
  if (error) throw failure(error)
  return value
}

export async function listQueueOutbox(input: { limit?: number, queue?: string, state?: QueueOutboxEntry["state"] }): Promise<{ entries: QueueOutboxEntry[] }> {
  return { entries: await outboxValue(useQueueOutbox().list(input)) }
}

export async function sweepQueueOutboxNow(input: { limit?: number }): Promise<QueueOutboxSweepResult> {
  return await outboxValue(useQueueOutbox().sweep(input))
}

export async function retryQueueOutbox(id: string): Promise<{ retried: boolean }> {
  return await outboxValue(useQueueOutbox().retry(id))
}
