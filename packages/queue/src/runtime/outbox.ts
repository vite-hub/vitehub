/**
 * Sends jobs after a Database commit on drivers that cannot join the transaction. `send({ transaction })` saves the
 * job in the outbox of the Default Database inside the transaction, and the commit sends it. `stage()` does the same
 * for one `db.batch()`, the atomic unit of Cloudflare D1.
 *
 * A job is sent at least once. A send that fails, or a process that dies before it sends, leaves the job pending, and
 * the sweep sends it later: after each outbox send, at most once a minute per process, and from
 * `useQueueOutbox().sweep()` or `vitehub queue outbox sweep`. The outbox passes the idempotency key of each job to the
 * driver, so a driver with `capabilities.idempotency` drops a second copy. After 10 failed sends a job is `failed`
 * until `retry()`.
 */
import { isRecord } from "@vite-hub/internal/object"
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { toResultError } from "@vite-hub/runtime"

import { readQueueTimes } from "../duration.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { getQueueRuntimeOutbox } from "../internal/runtime/state.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { QueueCapabilities } from "../internal/capabilities.ts"
import type { QueueClient, QueueDriver, QueueEnqueueOptions, QueueErrorCode, QueueOutboxEntry, QueueOutboxMessage, QueueOutboxStore, QueueOutboxSweepResult, QueueSendResult } from "../types.ts"

/** What the outbox needs from the Queue client: the driver client of a Queue Definition and its capabilities. */
export interface QueueOutboxSender {
  capabilities: () => QueueCapabilities
  client: (name: string) => Promise<QueueClient>
  driver: () => QueueDriver
}
const sweepIntervalMs = 60_000
const sentRetentionMs = 7 * 24 * 60 * 60 * 1000
let lastSweep = 0

function transactionError(error: unknown): ResultError<"QUEUE_TRANSACTION_DATABASE_MISMATCH"> | undefined {
  const code = isRecord(error) ? error.code : undefined
  if (code === "DATABASE_AFTER_COMMIT_NO_TRANSACTION") return toResultError(queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "driver" }))
  if (code === "DATABASE_TRANSACTION_ENDED") return toResultError(queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "scope" }))
}

function outboxMessage(name: string, payload: unknown, options: QueueEnqueueOptions): Result<QueueOutboxMessage, "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"> {
  const [timeError, times] = readQueueTimes(options)
  if (timeError) return [timeError, undefined]
  const stored = {
    ...(options.contentType === undefined ? {} : { contentType: options.contentType }),
    ...(times.delaySeconds ? { deliverAt: Date.now() + times.delaySeconds * 1000 } : {}),
    ...(options.region === undefined ? {} : { region: options.region }),
    ...(options.retention === undefined ? {} : { retention: options.retention }),
  }
  return [undefined, {
    ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
    ...(Object.keys(stored).length ? { options: stored } : {}),
    payload,
    topic: name,
  }]
}

function sendOptions(entry: QueueOutboxEntry, capabilities: QueueCapabilities, now: number): QueueEnqueueOptions {
  const { contentType, deliverAt, region, retention } = entry.options ?? {}
  return {
    // SAFETY: `outboxMessage()` stored these values from a `QueueEnqueueOptions`.
    ...(contentType === undefined ? {} : { contentType: contentType as QueueEnqueueOptions["contentType"] }),
    ...(typeof deliverAt === "number" && deliverAt > now ? { delay: new Date(deliverAt) } : {}),
    ...(capabilities.idempotency ? { idempotencyKey: entry.idempotencyKey } : {}),
    ...(typeof region === "string" ? { region } : {}),
    // SAFETY: `outboxMessage()` stored the `retention` of the send, a `Duration`.
    ...(retention === undefined ? {} : { retention: retention as QueueEnqueueOptions["retention"] }),
  }
}

async function sendEntry(store: QueueOutboxStore, sender: QueueOutboxSender, entry: QueueOutboxEntry): Promise<QueueOutboxEntry["state"]> {
  let error: string | undefined
  try {
    const [sendError] = await (await sender.client(entry.topic)).send(entry.payload, sendOptions(entry, sender.capabilities(), Date.now()))
    error = sendError?.why
  }
  catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause)
  }
  if (error !== undefined) {
    logFailure({ field: "queue", fields: { op: "outbox-send", outboxId: entry.id, queue: entry.topic }, message: "Queue outbox send failed", error }, () => {
      console.error(`[vitehub] The outbox could not send a "${entry.topic}" job. The sweep sends it again.`, error)
    })
  }
  return await store.settle(entry, error === undefined ? {} : { error })
}

async function sendAfterCommit(store: QueueOutboxStore, sender: QueueOutboxSender, id: string): Promise<void> {
  for (const entry of await store.claim({ id })) await sendEntry(store, sender, entry)
  if (Date.now() - lastSweep >= sweepIntervalMs) await sweepQueueOutbox(store, sender)
}

/** Sends the due outbox jobs, `limit` at most, and deletes sent jobs older than 7 days. */
export async function sweepQueueOutbox(store: QueueOutboxStore, sender: QueueOutboxSender, limit = 50): Promise<QueueOutboxSweepResult> {
  lastSweep = Date.now()
  const result: QueueOutboxSweepResult = { failed: 0, pending: 0, pruned: 0, sent: 0 }
  for (const entry of await store.claim({ limit })) result[await sendEntry(store, sender, entry)]++
  result.pruned = await store.prune(Date.now() - sentRetentionMs)
  return result
}

/** Saves one job in the outbox inside `transaction`. The commit sends it. */
export async function sendInTransaction(store: QueueOutboxStore, sender: QueueOutboxSender, name: string, payload: unknown, options: QueueEnqueueOptions & { transaction: object }): Promise<Result<QueueSendResult, QueueErrorCode>> {
  const [error, message] = outboxMessage(name, payload, options)
  if (error) return [error, undefined]
  try {
    const { id } = await store.stage(options.transaction, message, outboxId => sendAfterCommit(store, sender, outboxId))
    return [undefined, { outboxId: id, status: "queued" }]
  }
  catch (cause) {
    const mismatch = transactionError(cause)
    if (mismatch) return [mismatch, undefined]
    return [toResultError(queueErrorDiagnostics.QUEUE_PROVIDER_FAILED({ cause, operation: "send", provider: sender.driver() })), undefined]
  }
}

/** A `db.batch()` statement that saves one job in the outbox. The commit of the batch sends it. */
export async function stageForBatch(store: QueueOutboxStore, sender: QueueOutboxSender, name: string, payload: unknown, options: QueueEnqueueOptions): Promise<Result<{ outboxId: string, statement: object }, QueueErrorCode>> {
  const [error, message] = outboxMessage(name, payload, options)
  if (error) return [error, undefined]
  try {
    const { id, statement } = await store.statement(message, outboxId => sendAfterCommit(store, sender, outboxId))
    return [undefined, { outboxId: id, statement }]
  }
  catch (cause) {
    return [toResultError(queueErrorDiagnostics.QUEUE_PROVIDER_FAILED({ cause, operation: "send", provider: sender.driver() })), undefined]
  }
}

/** The outbox of the Default Database, or `undefined` when the app has none. */
export function queueOutboxStore(): QueueOutboxStore | undefined {
  return getQueueRuntimeOutbox()
}
