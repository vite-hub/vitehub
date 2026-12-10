/**
 * Sends jobs after a Database commit on drivers that cannot join the transaction. `send({ transaction })` saves the
 * job in the outbox of the Default Database inside the transaction, and the commit sends it. `stage()` does the same
 * for one `db.batch()`, the atomic unit of Cloudflare D1.
 *
 * A job is sent at least once. A send that fails, or a process that dies before it sends, leaves the job pending, and
 * the sweep sends it later: after each outbox send, at most once a minute per process, and from
 * `useQueueOutbox().sweep()` or `vitehub queue outbox sweep`. The driver gets a stable idempotency key for each
 * row. With `dedupeFor` it gets the row ID, so a replacement row can send after the window ends. After 10 failed sends a job is `failed`
 * until `retry()`.
 */
import { isPlainRecord, isRecord } from "@vite-hub/internal/object"
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { toResultError } from "@vite-hub/runtime"

import { readQueueTimes } from "../duration.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { queueDedupeError, unsupportedQueueOperation } from "../errors.ts"
import { getQueueRuntimeOutbox } from "../internal/runtime/state.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { QueueCapabilities } from "../internal/capabilities.ts"
import type { QueueClient, QueueDriver, QueueEnqueueOptions, QueueErrorCode, QueueOutboxEntry, QueueOutboxMessage, QueueOutboxStore, QueueOutboxSweepResult, QueueSendResult } from "../types.ts"

/** The driver clients, capabilities, and host rules the outbox uses. */
export interface QueueOutboxSender {
  capabilities: () => QueueCapabilities
  client: (name: string) => Promise<QueueClient>
  context: () => { driver: QueueDriver, rules: QueueDriver, test: boolean }
}
const sweepIntervalMs = 60_000
const sentRetentionMs = 7 * 24 * 60 * 60 * 1000
let lastSweep = 0

function transactionError(error: unknown): ResultError<"QUEUE_TRANSACTION_DATABASE_MISMATCH"> | undefined {
  const code = isRecord(error) ? error.code : undefined
  if (code === "DATABASE_AFTER_COMMIT_NO_TRANSACTION") return toResultError(queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "driver" }))
  if (code === "DATABASE_AFTER_COMMIT_WRONG_DATABASE") return toResultError(queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "database" }))
  if (code === "DATABASE_TRANSACTION_ENDED") return toResultError(queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "scope" }))
}

function isJsonPayload(value: unknown, ancestors: Set<object>): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0)
  const array = Array.isArray(value)
  if (!array && !isPlainRecord(value)) return false
  if (ancestors.has(value)) return false
  ancestors.add(value)
  try {
    const keys = Reflect.ownKeys(value)
    if (array && (keys.length !== value.length + 1 || typeof Reflect.get(value, "toJSON") === "function")) return false
    return keys.every((key) => {
      if (array && key === "length") return true
      if (typeof key !== "string" || (array && (String(Number(key)) !== key || !Number.isInteger(Number(key)) || Number(key) < 0 || Number(key) >= value.length))) return false
      const property = Object.getOwnPropertyDescriptor(value, key)
      return property?.enumerable === true && "value" in property && isJsonPayload(property.value, ancestors)
    })
  }
  finally {
    ancestors.delete(value)
  }
}

function outboxMessage(sender: QueueOutboxSender, name: string, payload: unknown, options: QueueEnqueueOptions, takesDedupe: boolean): Result<QueueOutboxMessage, "QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_DEDUPE_WINDOW_TOO_LONG" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"> {
  if (options.dedupeFor !== undefined && !takesDedupe) {
    const reason = "`stage()` does not support `dedupeFor`. It holds the `idempotencyKey` as long as the outbox row exists."
    const error = unsupportedQueueOperation(sender.capabilities(), "idempotency", reason)
    error.fix = "Remove `dedupeFor` to use `stage()`, or send inside `db.transaction()` with `send(payload, { transaction: tx })`."
    return [error, undefined]
  }
  const [timeError, times] = readQueueTimes(options)
  if (timeError) return [timeError, undefined]
  const { rules, test } = sender.context()
  const dedupeError = rules === "vercel" && !test
    ? queueDedupeError(options, {
      dedupeSeconds: times.dedupeSeconds === undefined ? undefined : Math.ceil(times.dedupeSeconds),
      retentionSeconds: times.retentionSeconds === undefined ? undefined : Math.ceil(times.retentionSeconds),
    }, rules)
    : queueDedupeError(options, times, rules)
  if (dedupeError) return [dedupeError, undefined]
  const invalid = () => toResultError(queueErrorDiagnostics.QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED())
  if (options.contentType === "bytes" || options.contentType === "v8") return [invalid(), undefined]
  let snapshot: unknown
  try {
    if (!isJsonPayload(payload, new Set())) return [invalid(), undefined]
    snapshot = JSON.parse(JSON.stringify(payload))
  }
  catch {
    return [invalid(), undefined]
  }
  const stored = {
    ...(options.contentType === undefined ? {} : { contentType: options.contentType }),
    ...(times.dedupeSeconds === undefined ? {} : { dedupeUntil: Date.now() + times.dedupeSeconds * 1000 }),
    ...(times.delaySeconds ? { deliverAt: Date.now() + times.delaySeconds * 1000 } : {}),
    ...(options.region === undefined ? {} : { region: options.region }),
    ...(options.retention === undefined ? {} : { retention: options.retention }),
  }
  return [undefined, {
    ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
    ...(Object.keys(stored).length ? { options: stored } : {}),
    payload: snapshot,
    topic: name,
  }]
}

function sendOptions(entry: QueueOutboxEntry, capabilities: QueueCapabilities, now: number): QueueEnqueueOptions {
  const { contentType, dedupeUntil, deliverAt, region, retention } = entry.options ?? {}
  const hasWindow = typeof dedupeUntil === "number"
  return {
    // SAFETY: `outboxMessage()` stored these values from a `QueueEnqueueOptions`.
    ...(contentType === undefined ? {} : { contentType: contentType as QueueEnqueueOptions["contentType"] }),
    ...(capabilities.idempotency && hasWindow && dedupeUntil > now ? { dedupeFor: `${dedupeUntil - now}ms` as const } : {}),
    ...(typeof deliverAt === "number" && deliverAt > now ? { delay: new Date(deliverAt) } : {}),
    ...(capabilities.idempotency ? { idempotencyKey: hasWindow ? entry.id : entry.idempotencyKey } : {}),
    ...(typeof region === "string" ? { region } : {}),
    // SAFETY: `outboxMessage()` stored the `retention` of the send, a `Duration`.
    ...(retention === undefined ? {} : { retention: retention as QueueEnqueueOptions["retention"] }),
  }
}

async function sendEntry(store: QueueOutboxStore, sender: QueueOutboxSender, entry: QueueOutboxEntry): Promise<QueueOutboxEntry["state"] | undefined> {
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

/** Sends the due outbox jobs, `limit` at most, and deletes sent jobs older than 7 days, unless their `dedupeFor` window is still open. */
export async function sweepQueueOutbox(store: QueueOutboxStore, sender: QueueOutboxSender, limit = 50): Promise<QueueOutboxSweepResult> {
  lastSweep = Date.now()
  const result: QueueOutboxSweepResult = { failed: 0, pending: 0, pruned: 0, sent: 0 }
  for (const entry of await store.claim({ limit })) {
    const state = await sendEntry(store, sender, entry)
    if (state) result[state]++
  }
  result.pruned = await store.prune(Date.now() - sentRetentionMs)
  return result
}

/** Saves one job in the outbox inside `transaction`. The commit sends it. */
export async function sendInTransaction(store: QueueOutboxStore, sender: QueueOutboxSender, name: string, payload: unknown, options: QueueEnqueueOptions & { transaction: object }): Promise<Result<QueueSendResult, QueueErrorCode>> {
  const [error, message] = outboxMessage(sender, name, payload, options, true)
  if (error) return [error, undefined]
  try {
    const { duplicate, id } = await store.stage(options.transaction, message, outboxId => sendAfterCommit(store, sender, outboxId))
    return [undefined, { outboxId: id, status: duplicate ? "duplicate" : "queued" }]
  }
  catch (cause) {
    const mismatch = transactionError(cause)
    if (mismatch) return [mismatch, undefined]
    return [toResultError(queueErrorDiagnostics.QUEUE_PROVIDER_FAILED({ cause, operation: "send", provider: sender.context().driver })), undefined]
  }
}

/** A `db.batch()` statement that saves one job in the outbox. The commit of the batch sends it. */
export async function stageForBatch(store: QueueOutboxStore, sender: QueueOutboxSender, name: string, payload: unknown, options: QueueEnqueueOptions): Promise<Result<{ outboxId: string, statement: object }, QueueErrorCode>> {
  const [error, message] = outboxMessage(sender, name, payload, options, false)
  if (error) return [error, undefined]
  try {
    const { id, statement } = await store.statement(message, outboxId => sendAfterCommit(store, sender, outboxId))
    return [undefined, { outboxId: id, statement }]
  }
  catch (cause) {
    return [toResultError(queueErrorDiagnostics.QUEUE_PROVIDER_FAILED({ cause, operation: "send", provider: sender.context().driver })), undefined]
  }
}

/** The outbox of the Default Database, or `undefined` when the app has none. */
export function queueOutboxStore(): QueueOutboxStore | undefined {
  return getQueueRuntimeOutbox()
}
