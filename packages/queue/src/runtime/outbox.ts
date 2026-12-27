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
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isPlainRecord, isRecord } from "@vite-hub/internal/object"
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { toResultError } from "@vite-hub/runtime"

import { readQueueTimes } from "../duration.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { isQueueError, queueDedupeError, unsupportedQueueOperation } from "../errors.ts"
import { getQueueRuntimeOutbox } from "../internal/runtime/state.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { QueueCapabilities } from "../internal/capabilities.ts"
import type { LocalQueueClient, PostgresQueueClient, QueueClient, QueueDriver, QueueEnqueueOptions, QueueErrorCode, QueueOutboxEntry, QueueOutboxMessage, QueueOutboxStore, QueueOutboxSweepResult, QueueSendResult, VercelQueueClient } from "../types.ts"

/** The driver clients, capabilities, and host rules the outbox uses. */
export interface QueueOutboxSender {
  capabilities: () => QueueCapabilities
  client: (name: string) => Promise<QueueClient>
  context: () => { driver: QueueDriver, rules: QueueDriver }
}
const sweepConcurrency = 10
const outboxBatchLimit = 100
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
  const dedupeError = queueDedupeError(options, times, sender.context().rules)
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

function logSendFailure(entry: QueueOutboxEntry, error: string): void {
  logFailure({ field: "queue", fields: { op: "outbox-send", outboxId: entry.id, queue: entry.topic }, message: "Queue outbox send failed", error }, () => {
    console.error(`[vitehub] The outbox could not send a "${entry.topic}" job. The sweep sends it again.`, error)
  })
}

async function settleEntry(store: QueueOutboxStore, entry: QueueOutboxEntry, error: string | undefined): Promise<QueueOutboxEntry["state"] | undefined> {
  if (error !== undefined) logSendFailure(entry, error)
  return await store.settle(entry, error === undefined ? {} : { error })
}

async function settleOutcomes(
  store: QueueOutboxStore,
  outcomes: ReadonlyArray<{ entry: QueueOutboxEntry, error: string | undefined }>,
  concurrency: number,
  onFailure?: (cause: unknown) => void,
): Promise<Array<QueueOutboxEntry["state"] | undefined>> {
  if (!outcomes.length) return []
  for (const { entry, error } of outcomes) {
    if (error !== undefined) logSendFailure(entry, error)
  }
  if (typeof store.settleMany === "function") {
    try {
      return await store.settleMany(outcomes.map(({ entry, error }) => ({
        entry,
        ...(error === undefined ? {} : { options: { error } }),
      })))
    }
    catch (cause) {
      if (onFailure) {
        onFailure(cause)
        return []
      }
      throw cause
    }
  }
  let localFailure: { cause: unknown } | undefined
  const states = await mapWithLimit(outcomes, concurrency, async ({ entry, error }) => {
    try {
      return await store.settle(entry, error === undefined ? {} : { error })
    }
    catch (cause) {
      if (onFailure) onFailure(cause)
      else localFailure ??= { cause }
      return undefined
    }
  })
  if (localFailure) throw localFailure.cause
  return states
}

async function sendEntryOnly(
  sender: QueueOutboxSender,
  entry: QueueOutboxEntry,
  loadClient: (topic: string) => Promise<QueueClient> = sender.client,
  capabilities: QueueCapabilities = sender.capabilities(),
): Promise<{ entry: QueueOutboxEntry, error: string | undefined }> {
  let error: string | undefined
  try {
    const [sendError] = await (await loadClient(entry.topic)).send(entry.payload, sendOptions(entry, capabilities, Date.now()))
    error = sendError?.why
  }
  catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause)
  }
  return { entry, error }
}

async function sendEntry(
  store: QueueOutboxStore,
  sender: QueueOutboxSender,
  entry: QueueOutboxEntry,
  loadClient: (topic: string) => Promise<QueueClient> = sender.client,
  capabilities: QueueCapabilities = sender.capabilities(),
): Promise<QueueOutboxEntry["state"] | undefined> {
  const outcome = await sendEntryOnly(sender, entry, loadClient, capabilities)
  return await settleEntry(store, outcome.entry, outcome.error)
}

type BatchableQueueClient = LocalQueueClient | PostgresQueueClient | VercelQueueClient

function supportsVercelBatch(client: QueueClient): client is VercelQueueClient {
  return client.driver === "vercel" && isRecord(client.native) && typeof client.native.sendBatch === "function"
}

function supportsOutboxBatch(client: QueueClient): client is BatchableQueueClient {
  return supportsVercelBatch(client) || client.driver === "local" || client.driver === "postgres"
}

function isBatchableOptions(client: BatchableQueueClient, options: QueueEnqueueOptions, rules: QueueDriver): boolean {
  if (options.contentType !== undefined || options.dedupeFor !== undefined || options.region !== undefined) return false
  if (client.driver === "vercel") {
    return options.idempotencyKey === undefined || /^[ -~]*$/.test(options.idempotencyKey)
  }
  if (options.retention !== undefined) return false
  if (client.driver === "local" && rules === "cloudflare" && options.idempotencyKey !== undefined) return false
  return true
}

async function sendLocalOrPostgresBatch(
  client: LocalQueueClient | PostgresQueueClient,
  entries: readonly { entry: QueueOutboxEntry, options: QueueEnqueueOptions }[],
): Promise<Array<{ entry: QueueOutboxEntry, error: string | undefined }>> {
  let batchError: string | undefined
  try {
    const [sendError] = await client.sendBatch(entries.map(({ entry, options }) => ({
      ...(options.delay === undefined ? {} : { delay: options.delay }),
      ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
      payload: entry.payload,
    })))
    batchError = sendError?.why
  }
  catch (cause) {
    batchError = cause instanceof Error ? cause.message : String(cause)
  }
  return entries.map(({ entry }) => ({ entry, error: batchError }))
}

async function sendVercelBatch(
  client: VercelQueueClient,
  entries: readonly { entry: QueueOutboxEntry, options: QueueEnqueueOptions }[],
): Promise<Array<{ entry: QueueOutboxEntry, error: string | undefined }>> {
  let batchError: string | undefined
  let partialResults: unknown[] | undefined
  try {
    const [sendError] = await client.sendBatch(entries.map(({ entry, options }) => ({
      ...(options.delay === undefined ? {} : { delay: options.delay }),
      ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
      payload: entry.payload,
      ...(options.retention === undefined ? {} : { retention: options.retention }),
    })))
    if (sendError) {
      batchError = sendError.why
      if (isRecord(sendError.cause) && isQueueError(sendError.cause, ["QUEUE_VERCEL_BATCH_REJECTED"]) && Array.isArray(sendError.cause.results) && sendError.cause.results.length === entries.length) {
        partialResults = sendError.cause.results
      }
    }
  }
  catch (cause) {
    batchError = cause instanceof Error ? cause.message : String(cause)
  }
  return entries.map(({ entry }, index) => {
    if (!partialResults) return { entry, error: batchError }
    const item: unknown = partialResults[index]
    if (isRecord(item) && (item.status === "sent" || item.status === "deferred")) return { entry, error: undefined }
    return { entry, error: isRecord(item) && typeof item.error === "string" ? item.error : batchError }
  })
}

async function sendBatch(
  client: BatchableQueueClient,
  entries: readonly { entry: QueueOutboxEntry, options: QueueEnqueueOptions }[],
): Promise<Array<{ entry: QueueOutboxEntry, error: string | undefined }>> {
  return client.driver === "vercel"
    ? await sendVercelBatch(client, entries)
    : await sendLocalOrPostgresBatch(client, entries)
}

async function sendAfterCommit(store: QueueOutboxStore, sender: QueueOutboxSender, id: string): Promise<void> {
  for (const entry of await store.claim({ id })) await sendEntry(store, sender, entry)
  if (Date.now() - lastSweep >= sweepIntervalMs) await sweepQueueOutbox(store, sender)
}

/** Sends the due outbox jobs, `limit` at most, and deletes sent jobs older than 7 days, unless their `dedupeFor` window is still open. */
export async function sweepQueueOutbox(store: QueueOutboxStore, sender: QueueOutboxSender, limit = 50): Promise<QueueOutboxSweepResult> {
  lastSweep = Date.now()
  const result: QueueOutboxSweepResult = { failed: 0, pending: 0, pruned: 0, sent: 0 }
  const claimed = await store.claim({ limit })
  if (claimed.length > 0) {
    const capabilities = sender.capabilities()
    const rules = sender.context().rules
    const clients = new Map<string, Promise<QueueClient>>()
    const loadClient = (topic: string) => {
      let pending = clients.get(topic)
      if (!pending) {
        pending = sender.client(topic)
        clients.set(topic, pending)
      }
      return pending
    }
    const byTopic = new Map<string, QueueOutboxEntry[]>()
    for (const entry of claimed) {
      let list = byTopic.get(entry.topic)
      if (!list) {
        list = []
        byTopic.set(entry.topic, list)
      }
      list.push(entry)
    }
    const batches: Array<{ client: BatchableQueueClient, entries: Array<{ entry: QueueOutboxEntry, options: QueueEnqueueOptions }> }> = []
    const singles: QueueOutboxEntry[] = []
    for (const [topic, entries] of byTopic) {
      if (entries.length < 2) {
        singles.push(entries[0]!)
        continue
      }
      let client: QueueClient | undefined
      try {
        client = await loadClient(topic)
      }
      catch {
        singles.push(...entries)
        continue
      }
      if (!supportsOutboxBatch(client)) {
        singles.push(...entries)
        continue
      }
      const now = Date.now()
      const batchable: Array<{ entry: QueueOutboxEntry, options: QueueEnqueueOptions }> = []
      for (const entry of entries) {
        const options = sendOptions(entry, capabilities, now)
        if (isBatchableOptions(client, options, rules)) batchable.push({ entry, options })
        else singles.push(entry)
      }
      if (batchable.length < 2) {
        if (batchable.length === 1) singles.push(batchable[0]!.entry)
        continue
      }
      for (let offset = 0; offset < batchable.length; offset += outboxBatchLimit) {
        batches.push({ client, entries: batchable.slice(offset, offset + outboxBatchLimit) })
      }
    }
    let failure: { cause: unknown } | undefined
    const settlementLimit = Math.max(1, Math.floor(sweepConcurrency / Math.max(1, batches.length)))
    const batchStates = await mapWithLimit(batches, sweepConcurrency, async ({ client, entries }) => {
      if (failure) return []
      const outcomes = await sendBatch(client, entries)
      return await settleOutcomes(store, outcomes, settlementLimit, (cause) => {
        failure ??= { cause }
      })
    })
    if (failure) throw failure.cause
    let singleStates: Array<QueueOutboxEntry["state"] | undefined> = []
    if (singles.length > 0) {
      if (typeof store.settleMany === "function") {
        const outcomes = await mapWithLimit(singles, sweepConcurrency, entry => sendEntryOnly(sender, entry, loadClient, capabilities))
        singleStates = await settleOutcomes(store, outcomes, sweepConcurrency)
      }
      else {
        singleStates = await mapWithLimit(singles, sweepConcurrency, entry => sendEntry(store, sender, entry, loadClient, capabilities))
      }
    }
    for (const state of [...batchStates.flat(), ...singleStates]) if (state) result[state]++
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
export function queueOutboxStore(): QueueOutboxStore | Promise<QueueOutboxStore> | undefined {
  return getQueueRuntimeOutbox()
}
