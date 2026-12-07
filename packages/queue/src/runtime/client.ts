import { isRecord } from "@vite-hub/internal/object"
import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { logStartedWork } from "@vite-hub/internal/runtime/request-log"
import { standardIssuePath } from "@vite-hub/internal/standard-schema"
import { defer } from "@vite-hub/runtime/defer"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { queueCapabilities } from "../internal/capabilities.ts"
import { normalizeQueueOptions } from "../config.ts"
import { isQueueError, normalizePublicQueueIdentifier, unsupportedQueueOperation } from "../errors.ts"
import { resolveVercelQueueRegion } from "../internal/vercel-region.ts"
import { getCloudflareQueueBindingName } from "../integrations/cloudflare.ts"
import { getNetlifyQueueEventName } from "../integrations/netlify.ts"
import { getVercelQueueTopicName } from "../integrations/vercel.ts"

import { namedQueueJobs } from "./jobs.ts"
import { createTestQueueClient } from "./test-client.ts"
import { getOrCreateQueueClient, getQueueRuntimeClientFactory, getQueueRuntimeConfig, getQueueRuntimeEvent, loadQueueDefinition, runWithQueueRuntimeEvent } from "../internal/runtime/state.ts"

import { toResultError } from "@vite-hub/runtime"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { Result } from "@vite-hub/runtime"
import type { QueueCapabilities } from "../internal/capabilities.ts"
import type { CloudflareQueueClient, CloudflareQueueDriverOptions, LocalQueueDriverOptions, NetlifyQueueDriverOptions, PostgresQueueDriverOptions, QueueClient, QueueDeferOptions, QueueDriver, QueueEnqueueOptions, QueueErrorCode, QueueHandle, QueueName, QueuePayload, QueueSendBatchItem, QueueSendBatchOptions, QueueSendResult, VercelQueueDriverOptions } from "../types.ts"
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
  if (test) return createTestQueueClient(test, name, config.driver === "local" ? config.rules ?? "local" : config.driver)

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
  if (result[1]) logEnqueuedJobs([result[1].messageId])
  return result
}

async function sendQueueJob(name: string, payload: unknown, options?: QueueEnqueueOptions): Promise<Result<QueueSendResult, QueueErrorCode>> {
  const [error, queue] = await loadQueueClientForSend(name)
  if (error) return [error, undefined]
  const [invalid, value] = await validateQueuePayload(name, (await loadNamedQueueDefinition(name))?.schema, payload)
  if (invalid) return [invalid, undefined]
  return await queue.send(value, options)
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

async function sendBatchToNamedQueue(name: string, items: QueueSendBatchItem[], options?: QueueSendBatchOptions): Promise<Result<QueueSendResult[], QueueErrorCode>> {
  const [error, queue] = await loadQueueClientForSend(name)
  if (error) return [error, undefined]
  const [invalid, checked] = await validateQueueBatch(name, items)
  if (invalid) return [invalid, undefined]
  const result = await queue.sendBatch(checked, options)
  if (result[1]) logEnqueuedJobs(result[1].map(job => job.messageId))
  else if (queue.provider === "vercel" && isQueueError(result[0], ["QUEUE_PROVIDER_FAILED"])) logEnqueuedJobs(acceptedVercelBatchIds(result[0].cause))
  return result
}

async function validateQueueBatch(name: string, items: QueueSendBatchItem[]): Promise<Result<QueueSendBatchItem[], "QUEUE_PAYLOAD_INVALID">> {
  const schema = (await loadNamedQueueDefinition(name))?.schema
  if (!schema || !Array.isArray(items)) return [undefined, items]
  const checked: QueueSendBatchItem[] = []
  for (const item of items) {
    const [invalid, body] = await validateQueuePayload(name, schema, item.body)
    if (invalid) return [invalid, undefined]
    checked.push({ ...item, body })
  }
  return [undefined, checked]
}

interface ActiveQueueRules {
  driver: QueueDriver
  local: boolean
  rules: QueueDriver
}

function activeQueueRules(): ActiveQueueRules {
  const config = getQueueRuntimeConfig()
  if (config === false) throw queueErrorDiagnostics.QUEUE_DISABLED()
  const test = Boolean(getViteHubTestMode())
  if (!config && !test) throw queueErrorDiagnostics.QUEUE_RUNTIME_NOT_INSTALLED()
  const active = config || normalizeQueueOptions(undefined, { hosting: "vercel" })!
  const rules = active.driver === "local" ? active.rules ?? "local" : active.driver
  return { driver: test ? "local" : active.driver, local: test || active.driver === "local", rules }
}

function activeQueueCapabilities(): QueueCapabilities {
  const { local, rules } = activeQueueRules()
  return queueCapabilities(rules, local)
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
      return activeQueueCapabilities()
    },
    defer: (payload, options) => deferToNamedQueue(name, payload, options),
    get driver() {
      return activeQueueRules().driver
    },
    jobs: namedQueueJobs(name, activeQueueCapabilities),
    name,
    send: (payload, options) => sendToNamedQueue(name, payload, options),
    sendBatch: (items, options) => sendBatchToNamedQueue(name, items, options),
  }
}

/**
 * Returns the handle of a discovered Queue Definition: `send()`, `sendBatch()`, `defer()`, `jobs`, and `capabilities`. It
 * loads the driver on the first send. Config errors, for example an unknown name, reject that call.
 */
export function useQueue<TName extends QueueName>(name: TName): QueueHandle<QueuePayload<TName>> {
  return namedQueueHandle(name)
}
