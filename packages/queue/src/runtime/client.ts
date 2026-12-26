import { isRecord } from "@vite-hub/internal/object"
import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { logStartedWork } from "@vite-hub/internal/runtime/request-log"
import { standardIssuePath } from "@vite-hub/internal/standard-schema"
import { defer } from "@vite-hub/runtime/defer"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { defineDriverCapabilities, inspectCapabilities, unavailableCapabilities } from "@vite-hub/runtime/capabilities"

import { queueCapabilities } from "../internal/capabilities.ts"
import { normalizeQueueOptions } from "../config.ts"
import { readQueueTimes } from "../duration.ts"
import { isQueueError, normalizePublicQueueIdentifier, queueBatchEntryOptionsError, queueUnsupportedOptionsError, unsupportedQueueOperation } from "../errors.ts"
import { queueDelayError } from "../internal/delay-limit.ts"
import { isRetryableSendError } from "../internal/delivery-error.ts"
import { resolveVercelQueueRegion } from "../internal/vercel-region.ts"
import { getCloudflareQueueBindingName } from "../integrations/cloudflare.ts"
import { getNetlifyQueueEventName } from "../integrations/netlify.ts"
import { getVercelQueueTopicName } from "../integrations/vercel.ts"

import { namedQueueJobs, namedQueueStats } from "./jobs.ts"
import { queueOutboxStore, sendInTransaction, stageForBatch, sweepQueueOutbox } from "./outbox.ts"
import { createTestQueueClient } from "./test-client.ts"
import { getOrCreateCloudflareQueueClient, getOrCreateQueueClient, getQueueRuntimeClientFactory, getQueueRuntimeIdempotency, getQueueRuntimeConfig, hasQueueRuntimeOutbox, getQueueRuntimeEvent, loadQueueDefinition, runWithQueueRuntimeEvent } from "../internal/runtime/state.ts"

import { toResultError, withRetryable } from "@vite-hub/runtime"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { Result, ResultError } from "@vite-hub/runtime"
import type { QueueCapabilities } from "../internal/capabilities.ts"
import type { QueueOutboxSender } from "./outbox.ts"
import type { CloudflareQueueClient, CloudflareQueueDriverOptions, LocalQueueDriverOptions, NamedQueueHandle, NetlifyQueueDriverOptions, PostgresQueueDriverOptions, QueueClient, QueueDeferOptions, QueueDefinition, QueueDriver, QueueEnqueueOptions, QueueErrorCode, QueueHandle, QueueName, QueueOutbox, QueueOutboxStore, QueueSendBatchItem, QueueSendBatchOptions, QueueSendBatchResult, QueueSendResult, QueueStagedJob, VercelQueueDriverOptions } from "../types.ts"
import type { QueueRuntimeOptions, QueueRuntimeDriverOptions } from "../internal/runtime/types.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"

async function loadNamedQueueDefinition(name: string) {
  try {
    return await loadQueueDefinition(name)
  }
  catch (cause) {
    throw queueErrorDiagnostics.QUEUE_DEFINITION_LOAD_FAILED({ cause, queue: normalizePublicQueueIdentifier(name) })
  }
}

function resolveCloudflareBinding(binding: string | CloudflareQueueClient["binding"] | undefined, name: string) {
  if (binding && typeof binding !== "string") {
    return binding
  }

  const bindingName = binding || getCloudflareQueueBindingName(name)
  const resolved = getCloudflareEnv(getQueueRuntimeEvent())?.[bindingName] as CloudflareQueueClient["binding"] | undefined
  return resolved || bindingName
}

function toDriverOptions(name: string, config: QueueRuntimeOptions, resolvedBinding?: string | CloudflareQueueClient["binding"]): QueueRuntimeDriverOptions {
  if (config.driver === "cloudflare") {
    return {
      ...config,
      binding: resolvedBinding ?? resolveCloudflareBinding(config.binding, name),
      idempotency: getQueueRuntimeIdempotency(),
      queue: name,
    } satisfies CloudflareQueueDriverOptions
  }

  if (config.driver === "local") {
    return { ...config, queue: name } satisfies LocalQueueDriverOptions
  }

  if (config.driver === "postgres") {
    return { ...config, queue: name } satisfies PostgresQueueDriverOptions
  }

  if (config.driver === "netlify") {
    return { ...config, event: getNetlifyQueueEventName(name) } satisfies NetlifyQueueDriverOptions
  }

  return {
    ...config,
    topic: getVercelQueueTopicName(name),
  } satisfies VercelQueueDriverOptions
}

function getActiveQueueConfig(): false | QueueRuntimeOptions {
  const config = getQueueRuntimeConfig()
  if (config === false) {
    return false
  }

  return config || normalizeQueueOptions(undefined, { hosting: "vercel" })!
}

function hasDefaultQueueDatabase(config: QueueRuntimeOptions, test: boolean): boolean {
  if (test) return config.defaultDatabase ?? !!getQueueRuntimeIdempotency()
  return config.driver === "local" ? !!config.defaultDatabase : !!getQueueRuntimeIdempotency()
}

async function createNamedQueueClient(name: string, resolvedConfig?: QueueRuntimeOptions, resolvedBinding?: string | CloudflareQueueClient["binding"]): Promise<QueueClient> {
  const config = resolvedConfig ?? getActiveQueueConfig()
  if (config === false) {
    throw queueErrorDiagnostics.QUEUE_DISABLED()
  }

  const driverOptions = toDriverOptions(name, config, resolvedBinding)
  const createClient = getQueueRuntimeClientFactory()
  if (!createClient) {
    throw queueErrorDiagnostics.QUEUE_RUNTIME_NOT_INSTALLED()
  }
  try {
    return await createClient(driverOptions)
  }
  catch (cause) {
    if (isQueueError(cause)) throw cause
    throw queueErrorDiagnostics.QUEUE_PROVIDER_FAILED({ cause, operation: "create-client", provider: driverOptions.driver })
  }
}

async function loadQueueClientWithDefinition(name: string): Promise<{ client: QueueClient, definition: QueueDefinition }> {
  const config = getActiveQueueConfig()
  if (config === false) {
    throw queueErrorDiagnostics.QUEUE_DISABLED()
  }

  const definition = await loadNamedQueueDefinition(name)
  if (!definition) {
    throw queueErrorDiagnostics.QUEUE_DEFINITION_NOT_FOUND({ queue: normalizePublicQueueIdentifier(name) })
  }

  const test = getViteHubTestMode()
  if (test) return { client: createTestQueueClient(test, name, config.driver === "local" ? config.rules ?? "local" : config.driver, hasDefaultQueueDatabase(config, true)), definition }

  const cacheDisabled = definition.cache === false || config.cache === false
  if (config.driver === "cloudflare") {
    const binding = resolveCloudflareBinding(config.binding, name)
    if (!cacheDisabled && binding && typeof binding === "object") {
      return { client: await getOrCreateCloudflareQueueClient(binding, name, () => createNamedQueueClient(name, config, binding)), definition }
    }
    return { client: await createNamedQueueClient(name, config, binding), definition }
  }

  if (cacheDisabled || (config.driver === "vercel" && resolveVercelQueueRegion(config.region).requestScoped)) {
    return { client: await createNamedQueueClient(name, config), definition }
  }

  return { client: await getOrCreateQueueClient(name, () => createNamedQueueClient(name, config)), definition }
}

/** Loads the provider QueueClient of a Queue Definition. Config errors, for example an unknown name, throw. */
export async function loadQueueClient(name: string): Promise<QueueClient> {
  return (await loadQueueClientWithDefinition(name)).client
}

async function loadQueueClientForSend(name: string): Promise<Result<{ client: QueueClient, definition: QueueDefinition }, "QUEUE_PROVIDER_FAILED">> {
  try {
    return [undefined, await loadQueueClientWithDefinition(name)]
  }
  catch (error) {
    if (isQueueError(error, ["QUEUE_PROVIDER_FAILED"])) return [error, undefined]
    throw error
  }
}

async function validateQueuePayload(name: string, schema: StandardSchemaV1 | undefined, payload: unknown): Promise<Result<unknown, "QUEUE_PAYLOAD_INVALID">> {
  if (!schema) return [undefined, payload]
  const result = await schema["~standard"].validate(payload)
  if (!result.issues) return [undefined, result.value]
  const paths = result.issues.map(issue => ({ message: issue.message, path: standardIssuePath(issue).join(".") }))
  const issues = paths.map(({ message, path }) => path ? `${path}: ${message}` : message).join("; ")
  return [toResultError(queueErrorDiagnostics.QUEUE_PAYLOAD_INVALID({ issues, paths, queue: name })), undefined]
}

/**
 * Sends one job to the Queue of `name`, for code that holds a name that is not typed, such as the CLI. The `schema`
 * of the Queue Definition checks the payload first.
 */
export async function sendToNamedQueue(name: string, payload: unknown, options?: QueueEnqueueOptions): Promise<Result<QueueSendResult, QueueErrorCode>> {
  const result = await sendQueueJob(name, payload, options)
  if (result[1] && result[1].status !== "duplicate") logEnqueuedJobs([result[1].messageId])
  return result
}

function markSendError<TData>(result: Result<TData, QueueErrorCode>): Result<TData, QueueErrorCode> {
  return result[0] ? [withRetryable(result[0], isRetryableSendError(result[0])), undefined] : result
}

async function sendQueueJob(name: string, payload: unknown, options?: QueueEnqueueOptions): Promise<Result<QueueSendResult, QueueErrorCode>> {
  return markSendError(await dispatchQueueJob(name, payload, options))
}

async function dispatchQueueJob(name: string, payload: unknown, options?: QueueEnqueueOptions): Promise<Result<QueueSendResult, QueueErrorCode>> {
  const [error, loaded] = await loadQueueClientForSend(name)
  if (error) return [error, undefined]
  const { client: queue, definition } = loaded
  const [invalid, value] = await validateQueuePayload(name, definition.schema, payload)
  if (invalid) return [invalid, undefined]
  const { rules } = activeQueueRules()
  const capabilities = activeQueueCapabilities()
  const delayError = queueDelayError({ delay: options?.delay }, capabilities, name, rules)
  if (delayError) return [delayError, undefined]
  const transaction = options?.transaction
  const native = queue.driver === "postgres" && typeof transaction?.$query === "function"
  const store = transaction === undefined || native ? undefined : await queueOutboxStore()
  if (!store || !transaction) return await queue.send(value, options)
  const unsupported = queueUnsupportedOptionsError({ ...options, transaction: undefined }, rules, capabilities)
  if (unsupported) return [unsupported, undefined]
  return await sendInTransaction(store, queueOutboxSender, name, value, { ...options, transaction })
}

/** The driver clients, capabilities, and host rules the outbox uses. */
export const queueOutboxSender: QueueOutboxSender = {
  capabilities: () => activeQueueCapabilities(),
  client: name => loadQueueClient(name),
  context: activeQueueRules,
}

async function stageForNamedQueue(name: string, payload: unknown, options: QueueDeferOptions = {}): Promise<Result<QueueStagedJob, QueueErrorCode | "QUEUE_OUTBOX_UNAVAILABLE">> {
  const store = await queueOutboxStore()
  if (!store) return [toResultError(queueErrorDiagnostics.QUEUE_OUTBOX_UNAVAILABLE()), undefined]
  const [invalid, value] = await validateQueuePayload(name, (await loadNamedQueueDefinition(name))?.schema, payload)
  if (invalid) return [invalid, undefined]
  const { rules } = activeQueueRules()
  const capabilities = activeQueueCapabilities()
  const optionError = queueDelayError({ delay: options.delay }, capabilities, name, rules) ?? queueUnsupportedOptionsError(options, rules, capabilities)
  if (optionError) return [optionError, undefined]
  const [error, staged] = await stageForBatch(store, queueOutboxSender, name, value, options)
  if (error) return [error, undefined]
  // SAFETY: the outbox builds `statement` with `db.run()` or `db.execute()` of the Default Database, a Drizzle batch item.
  return [undefined, staged as QueueStagedJob]
}

function logEnqueuedJobs(ids: readonly (string | undefined)[]): void {
  if (ids.length > 0) logStartedWork(getQueueRuntimeEvent(), "queue", { count: "enqueued", ids: "jobIds" }, ids)
}

interface VercelBatchEntry {
  error?: string
  messageId?: string | null
  retryable?: boolean
  status?: string
}

function vercelBatchEntries(cause: unknown): VercelBatchEntry[] | undefined {
  if (!isRecord(cause) || !isQueueError(cause, ["QUEUE_VERCEL_BATCH_REJECTED"]) || !Array.isArray(cause.results)) return
  return cause.results.map((entry: unknown) => isRecord(entry) ? entry : {})
}

type BatchError = QueueSendBatchResult["errors"][number]

function batchError(index: number, error: ResultError<QueueErrorCode>): BatchError {
  return { code: error.code, index, message: error.why, retryable: isRetryableSendError(error) }
}

async function sendBatchToNamedQueue(name: string, items: QueueSendBatchItem[], options?: QueueSendBatchOptions): Promise<Result<QueueSendBatchResult, QueueErrorCode>> {
  const [error, loaded] = await loadQueueClientForSend(name)
  if (error) return [error, undefined]
  const { client: queue, definition } = loaded
  const { rules } = activeQueueRules()
  const capabilities = activeQueueCapabilities()
  const optionError = (entry: QueueSendBatchItem | QueueSendBatchOptions | undefined, scope: "call" | "item") =>
    queueBatchEntryOptionsError(rules, capabilities, entry, scope)
    ?? queueDelayError({ delay: entry?.delay }, capabilities, name, rules)
    ?? queueUnsupportedOptionsError({ ...entry }, rules, capabilities)
    ?? readQueueTimes({ retention: entry?.retention })[0]
  const callError = optionError(options, "call")
  if (callError) return [callError, undefined]
  const schema = definition.schema
  const errors: BatchError[] = []
  const accepted: Array<{ index: number, item: QueueSendBatchItem }> = []
  for (const [index, item] of items.entries()) {
    const [invalid, payload] = await validateQueuePayload(name, schema, item.payload)
    const itemError = invalid ?? optionError(item, "item")
    if (itemError) errors.push(batchError(index, itemError))
    else accepted.push({ index, item: { ...item, payload } })
  }
  if (accepted.length === 0 && items.length > 0) return [undefined, { errors, sent: [] }]
  const [sendError, results] = await queue.sendBatch(accepted.map(entry => entry.item), options)
  const sent: QueueSendBatchResult["sent"] = []
  if (results) {
    for (const [position, result] of results.entries()) sent.push({ ...result, index: accepted[position]!.index })
  }
  else {
    const entries = queue.driver === "vercel" && isQueueError(sendError, ["QUEUE_PROVIDER_FAILED"]) ? vercelBatchEntries(sendError.cause) : undefined
    if (!entries) return [sendError, undefined]
    for (const [position, entry] of entries.entries()) {
      const job = accepted[position]
      if (job === undefined) continue
      const { index } = job
      const status = job.item.idempotencyKey ? "accepted" : "queued"
      if (entry.status === "sent" && typeof entry.messageId === "string") sent.push({ index, messageId: entry.messageId, status })
      else if (entry.status === "deferred") sent.push({ index, status })
      else errors.push({ code: "QUEUE_PROVIDER_FAILED", index, message: typeof entry.error === "string" ? entry.error : sendError.why, retryable: entry.retryable !== false })
    }
  }
  logEnqueuedJobs(sent.filter(job => job.status !== "duplicate").map(job => job.messageId))
  return [undefined, { errors: errors.toSorted((first, second) => first.index - second.index), sent }]
}

interface ActiveQueueRules {
  defaultDatabase: boolean
  driver: QueueDriver
  local: boolean
  rules: QueueDriver
  test: boolean
}

function activeQueueRules(): ActiveQueueRules {
  const config = getQueueRuntimeConfig()
  if (config === false) throw queueErrorDiagnostics.QUEUE_DISABLED()
  const test = Boolean(getViteHubTestMode())
  if (!config && !test) throw queueErrorDiagnostics.QUEUE_RUNTIME_NOT_INSTALLED()
  const active = config || normalizeQueueOptions(undefined, { hosting: "vercel" })!
  const rules = active.driver === "local" ? active.rules ?? "local" : active.driver
  return { defaultDatabase: hasDefaultQueueDatabase(active, test), driver: test ? "local" : active.driver, local: test || active.driver === "local", rules, test }
}

const activeCapabilitiesCache = new Map<string, QueueCapabilities>()

function activeQueueCapabilities(): QueueCapabilities {
  const { defaultDatabase, driver, local, rules, test } = activeQueueRules()
  const flags = queueCapabilities(rules, local)
  const needsDatabase = rules === "cloudflare" && !defaultDatabase
  const outbox = !flags.transaction && hasQueueRuntimeOutbox()
  if (!needsDatabase && !test && !outbox) return flags
  const cacheKey = `${driver}:${rules}:${local ? 1 : 0}:${defaultDatabase ? 1 : 0}:${test ? 1 : 0}:${outbox ? 1 : 0}`
  const cached = activeCapabilitiesCache.get(cacheKey)
  if (cached) return cached
  const testReason = "Test mode records sends but does not keep a job store."
  // SAFETY: The host provides a reason for each false flag, and the overrides cover each flag disabled here.
  const reasons = {
    ...inspectCapabilities(flags)?.reasons,
    ...(needsDatabase ? { idempotency: "Cloudflare idempotency requires a Default Database." } : {}),
    ...(test ? { jobClaims: testReason, jobs: testReason, stats: testReason } : {}),
  } as Record<Exclude<keyof QueueCapabilities, "delay">, string>
  const computed = defineDriverCapabilities(driver, {
    ...flags,
    idempotency: flags.idempotency && !needsDatabase,
    jobClaims: flags.jobClaims && !test,
    jobs: flags.jobs && !test,
    stats: flags.stats && !test,
    transaction: flags.transaction || outbox,
  }, reasons)
  activeCapabilitiesCache.set(cacheKey, computed)
  return computed
}

const unavailableQueueCapabilities: QueueCapabilities = unavailableCapabilities({
  batch: false,
  contentType: false,
  deadLetter: false,
  delay: { max: false },
  idempotency: false,
  jobClaims: false,
  jobs: false,
  region: false,
  retention: false,
  stats: false,
  transaction: false,
}, "Queue is off in this build or has no driver installed. `send()` returns the error with the fix.")

function readQueueCapabilities(): QueueCapabilities {
  const config = getQueueRuntimeConfig()
  if (config === false || (!config && !getViteHubTestMode())) return unavailableQueueCapabilities
  return activeQueueCapabilities()
}

function deferToNamedQueue(name: string, payload: unknown, options?: QueueDeferOptions): void {
  const request = getQueueRuntimeEvent()
  const task = async () => {
    if (options && "transaction" in options && options.transaction !== undefined) {
      throw unsupportedQueueOperation(activeQueueCapabilities(), "transaction", "`defer()` sends after the response, when the transaction has ended. Call `send()` inside the transaction.")
    }
    const [error] = await runWithQueueRuntimeEvent(request, () => sendQueueJob(name, payload, options))
    if (error) throw error
  }
  void defer(request, task, {
    label: `queue "${name}" send`,
    onError: async error => await (await loadNamedQueueDefinition(name))?.onDispatchError?.(error, { name }),
  })
}

export function namedQueueHandle(name: string): QueueHandle<unknown> {
  return {
    get capabilities() {
      return readQueueCapabilities()
    },
    defer: (payload, options) => deferToNamedQueue(name, payload, options),
    get driver() {
      return activeQueueRules().driver
    },
    jobs: namedQueueJobs(name, activeQueueCapabilities),
    name,
    send: (payload, options) => sendToNamedQueue(name, payload, options),
    sendBatch: async (items, options) => markSendError(await sendBatchToNamedQueue(name, items, options)),
    stage: (payload, options) => stageForNamedQueue(name, payload, options),
    stats: namedQueueStats(name, activeQueueCapabilities),
  }
}

/**
 * Returns the handle of a discovered Queue Definition: `send()`, `sendBatch()`, `defer()`, `jobs`, and `capabilities`. It
 * loads the driver on the first send. Config errors, for example an unknown name, reject that call.
 * If the name is a union, dispatch accepts only payloads that fit every possible Queue.
 * Check the handle's `name` to dispatch a payload that fits only one member of a union of names.
 */
export function useQueue<TName extends QueueName>(name: TName): NamedQueueHandle<TName> {
  // SAFETY: The handle keeps the exact name passed in, and each dispatch method accepts unknown payloads for that same name.
  return namedQueueHandle(name) as NamedQueueHandle<TName>
}

async function outboxResult<T>(run: (store: QueueOutboxStore) => Promise<T>): Promise<Result<T, "QUEUE_OUTBOX_UNAVAILABLE">> {
  const store = await queueOutboxStore()
  if (!store) return [toResultError(queueErrorDiagnostics.QUEUE_OUTBOX_UNAVAILABLE()), undefined]
  return [undefined, await run(store)]
}

/**
 * Returns the outbox of the Default Database: the jobs of `send({ transaction })` and `stage()` that wait for a send,
 * were sent, or `failed`. Database errors reject.
 */
export function useQueueOutbox(): QueueOutbox {
  return {
    list: ({ limit, queue, state }: NonNullable<Parameters<QueueOutbox["list"]>[0]> = {}) => outboxResult(store => store.list({ ...(limit === undefined ? {} : { limit }), ...(queue === undefined ? {} : { topic: queue }), ...(state === undefined ? {} : { state }) })),
    retry: id => outboxResult(async store => ({ retried: await store.retry(id) })),
    sweep: ({ limit }: NonNullable<Parameters<QueueOutbox["sweep"]>[0]> = {}) => outboxResult(store => sweepQueueOutbox(store, queueOutboxSender, limit)),
  }
}
