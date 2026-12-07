import { isRecord } from "@vite-hub/internal/object"
import { getCloudflareEnv, resolveWaitUntil } from "@vite-hub/internal/runtime/cloudflare-env"
import { logStartedWork } from "@vite-hub/internal/runtime/request-log"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { normalizeQueueOptions } from "../config.ts"
import { formatQueueOptionNames, isQueueError, normalizePublicQueueIdentifier } from "../errors.ts"
import { resolveVercelQueueRegion } from "../internal/vercel-region.ts"
import { getCloudflareQueueBindingName } from "../integrations/cloudflare.ts"
import { getNetlifyQueueEventName } from "../integrations/netlify.ts"
import { getVercelQueueTopicName } from "../integrations/vercel.ts"

import { createTestQueueClient } from "./test-client.ts"
import { getOrCreateQueueClient, getQueueRuntimeClientFactory, getQueueRuntimeIdempotency, getQueueRuntimeConfig, getQueueRuntimeEvent, loadQueueDefinition, runWithQueueRuntimeEvent } from "../internal/runtime/state.ts"

import type { Result } from "@vite-hub/runtime"
import type { CloudflareQueueClient, CloudflareQueueDriverOptions, LocalQueueDriverOptions, NamedQueueClient, NetlifyQueueDriverOptions, PostgresQueueDriverOptions, QueueClient, QueueEnqueueOptions, QueueErrorCode, QueueName, QueuePayload, QueueDriver, QueueSendResult, VercelQueueDriverOptions } from "../types.ts"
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

function toDriverOptions(name: string, config: QueueRuntimeOptions): QueueRuntimeDriverOptions {
  if (config.driver === "cloudflare") {
    return {
      ...config,
      binding: resolveCloudflareBinding(config.binding, name),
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

async function createNamedQueueClient(name: string): Promise<QueueClient> {
  const config = getActiveQueueConfig()
  if (config === false) {
    throw queueErrorDiagnostics.QUEUE_DISABLED()
  }

  const driverOptions = toDriverOptions(name, config)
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

/** Loads the provider QueueClient of a Queue Definition. Config errors, for example an unknown name, throw. */
export async function loadQueueClient(name: string): Promise<QueueClient> {
  const config = getActiveQueueConfig()
  if (config === false) {
    throw queueErrorDiagnostics.QUEUE_DISABLED()
  }

  const definition = await loadNamedQueueDefinition(name)
  if (!definition) {
    throw queueErrorDiagnostics.QUEUE_DEFINITION_NOT_FOUND({ queue: normalizePublicQueueIdentifier(name) })
  }

  const test = getViteHubTestMode()
  if (test) return createTestQueueClient(test, name, config.driver === "local" ? config.rules ?? "local" : config.driver, config.defaultDatabase ?? !!getQueueRuntimeIdempotency())

  const bypassCache = definition.cache === false || config.cache === false || config.driver === "cloudflare" || (config.driver === "vercel" && resolveVercelQueueRegion(config.region).requestScoped)
  if (bypassCache) {
    return await createNamedQueueClient(name)
  }

  return await getOrCreateQueueClient(name, () => createNamedQueueClient(name))
}

async function loadQueueClientForSend(name: string): Promise<Result<QueueClient, "QUEUE_PROVIDER_FAILED">> {
  try {
    return [undefined, await loadQueueClient(name)]
  }
  catch (error) {
    if (isQueueError(error, ["QUEUE_PROVIDER_FAILED"])) return [error, undefined]
    throw error
  }
}

async function sendQueueJob(name: string, payload: unknown, options?: QueueEnqueueOptions): Promise<Result<QueueSendResult, QueueErrorCode>> {
  const [error, queue] = await loadQueueClientForSend(name)
  if (error) return [error, undefined]
  return await queue.send(payload, options)
}

function logEnqueuedJobs(ids: readonly (string | undefined)[]): void {
  if (ids.length > 0) logStartedWork(getQueueRuntimeEvent(), "queue", { count: "enqueued", ids: "jobIds" }, ids)
}

function acceptedVercelBatchIds(cause: unknown): (string | undefined)[] {
  if (!isRecord(cause) || !isQueueError(cause, ["QUEUE_VERCEL_BATCH_REJECTED"]) || !Array.isArray(cause.results)) return []
  return cause.results.flatMap((entry: unknown) => {
    if (!isRecord(entry)) return []
    if (entry.status === "sent" && typeof entry.messageId === "string") return [entry.messageId]
    if (entry.status === "deferred" && entry.messageId === null) return [undefined]
    return []
  })
}

async function sendDynamicQueue(name: string, payload: unknown, options?: QueueEnqueueOptions): Promise<Result<QueueSendResult, QueueErrorCode>> {
  const result = await sendQueueJob(name, payload, options)
  if (result[1]) logEnqueuedJobs([result[1].messageId])
  return result
}

type SendBatch = (items: unknown[], options?: unknown) => Promise<Result<QueueSendResult[], QueueErrorCode>>

async function sendDynamicQueueBatch(name: string, items: unknown[], options?: unknown): Promise<Result<QueueSendResult[], QueueErrorCode>> {
  const [error, queue] = await loadQueueClientForSend(name)
  if (error) return [error, undefined]
  // SAFETY: each provider checks its own batch items and options, and the NamedQueueClient type picks the provider's batch signature.
  const sendBatch = queue.sendBatch as SendBatch
  const result = await sendBatch(items, options)
  if (result[1]) logEnqueuedJobs(result[1].map(job => job.messageId))
  else if (queue.provider === "vercel" && isQueueError(result[0], ["QUEUE_PROVIDER_FAILED"])) {
    logEnqueuedJobs(acceptedVercelBatchIds(result[0].cause))
  }
  return result
}

function namedQueueProvider(): QueueDriver {
  const config = getQueueRuntimeConfig()
  if (config === false) {
    throw queueErrorDiagnostics.QUEUE_DISABLED()
  }
  if (getViteHubTestMode()) {
    return "local"
  }
  if (!config) {
    throw queueErrorDiagnostics.QUEUE_RUNTIME_NOT_INSTALLED()
  }
  return config.driver
}

function useDynamicQueue(name: string): NamedQueueClient {
  const client = {
    get provider() {
      return namedQueueProvider()
    },
    send: (payload: unknown, options?: QueueEnqueueOptions) => sendDynamicQueue(name, payload, options),
    sendBatch: (items: unknown[], options?: unknown) => sendDynamicQueueBatch(name, items, options),
  }
  // SAFETY: `provider` reads the same runtime config that selects the provider client of `send()` and `sendBatch()`.
  return client as NamedQueueClient
}

/** Options of `deferQueue()`. A deferred send runs after the response, when a Database transaction has ended. */
export type QueueDeferOptions = Omit<QueueEnqueueOptions, "transaction"> & { transaction?: never }

function deferDynamicQueue(name: string, payload: unknown, options?: QueueDeferOptions): void {
  const request = getQueueRuntimeEvent()
  const task = async () => {
    if (options && "transaction" in options && options.transaction !== undefined) {
      throw queueErrorDiagnostics.QUEUE_UNSUPPORTED_OPTION({ options: formatQueueOptionNames(["transaction"]), provider: namedQueueProvider() })
    }
    const [error] = await runWithQueueRuntimeEvent(request, () => sendQueueJob(name, payload, options))
    if (error) throw error
  }
  const handleError = async (error: unknown) => {
    console.error(`[vitehub] Deferred queue dispatch failed for "${name}"`, error)
    try {
      await (await loadNamedQueueDefinition(name))?.onDispatchError?.(error, { name })
    } catch (hookError) {
      console.error(`[vitehub] onDispatchError hook failed for "${name}"`, hookError)
    }
  }

  const promise = task().catch(handleError)
  const waitUntil = resolveWaitUntil(request)
  if (typeof waitUntil === "function") {
    waitUntil(promise)
  }
}

/** Dispatch externally supplied names and payloads after application validation. */
export const dynamicQueue: {
  defer: typeof deferDynamicQueue
  send: typeof sendDynamicQueue
  use: typeof useDynamicQueue
} = {
  defer: deferDynamicQueue,
  send: sendDynamicQueue,
  use: useDynamicQueue,
}

/**
 * Returns the client of a discovered Queue Definition, for `send()` and `sendBatch()`. It loads the provider on the
 * first call. Config errors, for example an unknown name, reject that call.
 */
export function useQueue<TName extends QueueName>(name: TName): NamedQueueClient<QueueDriver, QueuePayload<TName>> {
  // SAFETY: the generated registry ties `TName` to its payload type, and the runtime client accepts any payload.
  return useDynamicQueue(name) as NamedQueueClient<QueueDriver, QueuePayload<TName>>
}

/**
 * Sends one job to the Queue and returns `[error, result]`. `error.code` is a `QueueErrorCode`.
 * Config errors, for example an unknown Queue name, throw.
 */
export function sendQueue<TName extends QueueName>(name: TName, payload: NoInfer<QueuePayload<TName>>, options?: QueueEnqueueOptions): Promise<Result<QueueSendResult, QueueErrorCode>> {
  return sendDynamicQueue(name, payload, options)
}

/**
 * Sends one job after the response, through `waitUntil`. It returns nothing: a failure goes to the log and to the
 * `onDispatchError` option of the Queue Definition. Call `sendQueue()` when the caller needs the message ID.
 */
export function deferQueue<TName extends QueueName>(name: TName, payload: NoInfer<QueuePayload<TName>>, options?: QueueDeferOptions): void {
  deferDynamicQueue(name, payload, options)
}
