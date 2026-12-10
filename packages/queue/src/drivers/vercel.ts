import { isRecord } from "@vite-hub/internal/object"
import { readVercelOidcTokenFile } from "@vite-hub/internal/runtime/vercel-oidc"

import { queueCapabilities } from "../internal/capabilities.ts"
import { readQueueTimes } from "../duration.ts"
import { createQueueMessageId, normalizeQueueEnqueueInput } from "../enqueue.ts"
import { queueBatchOptionsError, queueDedupeError, queueProviderResult, queueUnsupportedOptionsError, vercelQueueDedupeMaxSeconds } from "../errors.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { resolveVercelQueueRegion } from "../internal/vercel-region.ts"

import type { Result } from "@vite-hub/runtime"
import type { QueueSendResult, QueueSendStatus, VercelQueueBatchSendResult, VercelQueueClient, VercelQueueDriverOptions, VercelQueueSDK } from "../types.ts"

function invalidVercelSendResponse(cause: unknown): Result<never, "QUEUE_PROVIDER_INVALID_RESPONSE"> {
  return [queueErrorDiagnostics.QUEUE_PROVIDER_INVALID_RESPONSE({ cause }), undefined]
}

function batchRejected(results: readonly VercelQueueBatchSendResult[]) {
  const failed = results.filter(result => result.status === "failed").length
  return Object.assign(queueErrorDiagnostics.QUEUE_VERCEL_BATCH_REJECTED({ failed, total: results.length }), { results })
}

function parseVercelBatchResults(value: unknown, statuses: readonly QueueSendStatus[]): Result<QueueSendResult[], "QUEUE_PROVIDER_INVALID_RESPONSE"> {
  if (!Array.isArray(value) || value.length !== statuses.length) return invalidVercelSendResponse(value)
  const results: QueueSendResult[] = []
  for (const [index, status] of statuses.entries()) {
    const [error, messageId] = parseVercelMessageId(value[index])
    if (error) return [error, undefined]
    results.push({ status, messageId })
  }
  return [undefined, results]
}

function parseVercelMessageId(value: unknown): Result<string | undefined, "QUEUE_PROVIDER_INVALID_RESPONSE"> {
  if (!isRecord(value) || !Object.hasOwn(value, "messageId")) return invalidVercelSendResponse(value)
  const messageId = value.messageId
  if (messageId === null) return [undefined, undefined]
  if (typeof messageId !== "string" || !messageId || messageId.length > 128 || messageId.trim() !== messageId) {
    return invalidVercelSendResponse(value)
  }
  return [undefined, messageId]
}

const localVercelQueueRegion = "iad1"

interface VercelQueueClientOptions {
  deploymentId?: null
  region: string
  resolveBaseUrl?: () => URL
  token?: string
}

function readLocalVercelQueueBroker(): Pick<VercelQueueClientOptions, "resolveBaseUrl" | "token"> | undefined {
  const baseUrl = process.env.VERCEL_QUEUE_BASE_URL
  if (!baseUrl || process.env.VERCEL_DEPLOYMENT_ID) return undefined
  const token = process.env.VERCEL_QUEUE_TOKEN
  const protocol = URL.parse(baseUrl)?.protocol
  if ((protocol !== "http:" && protocol !== "https:") || !token) throw queueErrorDiagnostics.QUEUE_VERCEL_LOCAL_BROKER_INVALID()
  return { resolveBaseUrl: () => new URL(baseUrl), token }
}

async function loadVercelQueueClient(region: string | undefined): Promise<VercelQueueSDK> {
  let module: Record<string, unknown>
  try {
    const loaded = (globalThis as Record<string, unknown>).__vitehubVercelQueue
    if (loaded && typeof loaded === "object") {
      module = loaded as Record<string, unknown>
    } else {
      const importVercelQueue = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<Record<string, unknown>>
      const specifier = "@vercel/queue"
      try {
        module = await importVercelQueue(specifier)
      }
      catch (error) {
        // provider-message-match: Node reports a missing dynamic import callback only in this TypeError message.
        if (!(error instanceof TypeError) || !/dynamic import callback/i.test(error.message)) throw error
        module = await import(specifier) as Record<string, unknown>
      }
    }
  }
  catch (cause) {
    throw queueErrorDiagnostics.QUEUE_VERCEL_SDK_UNAVAILABLE({ cause })
  }

  const { region: resolvedRegion } = resolveVercelQueueRegion(region)
  if (Object.hasOwn(module, "QueueClient") && typeof module.QueueClient === "function") {
    // SAFETY: QueueClient is an own callable export; the Vercel SDK defines its constructor options.
    const QueueClient = module.QueueClient as new (options: VercelQueueClientOptions) => VercelQueueSDK
    const broker = readLocalVercelQueueBroker()
    if (broker) return new QueueClient({ ...broker, deploymentId: null, region: resolvedRegion ?? localVercelQueueRegion })
    if (!resolvedRegion) {
      throw queueErrorDiagnostics.QUEUE_MISSING_REGION()
    }
    if (process.env.VERCEL_OIDC_TOKEN_FILE) return tokenFileQueueClient(QueueClient, resolvedRegion)
    return new QueueClient({ region: resolvedRegion })
  }

  if (Object.hasOwn(module, "send") && Object.hasOwn(module, "handleCallback") && typeof module.send === "function" && typeof module.handleCallback === "function") {
    return {
      handleCallback: module.handleCallback as VercelQueueSDK["handleCallback"],
      send: module.send as VercelQueueSDK["send"],
      ...(Object.hasOwn(module, "sendBatch") && typeof module.sendBatch === "function" ? { sendBatch: module.sendBatch as VercelQueueSDK["sendBatch"] } : {}),
    }
  }

  throw queueErrorDiagnostics.QUEUE_VERCEL_SDK_INVALID()
}

function tokenFileQueueClient(QueueClient: new (options: VercelQueueClientOptions) => VercelQueueSDK, region: string): VercelQueueSDK {
  const withToken = async () => new QueueClient({ region, token: await readVercelOidcTokenFile() })
  const callbacks = new QueueClient({ region })
  return {
    handleCallback: callbacks.handleCallback.bind(callbacks),
    send: async (topic, payload, options) => await (await withToken()).send(topic, payload, options),
    sendBatch: async (topic, messages) => {
      const client = await withToken()
      if (typeof client.sendBatch !== "function") throw queueErrorDiagnostics.QUEUE_VERCEL_SEND_BATCH_UNAVAILABLE()
      return await client.sendBatch(topic, messages)
    },
  }
}

export async function createVercelQueueClient(provider: VercelQueueDriverOptions): Promise<VercelQueueClient> {
  const topic = provider.topic
  if (!topic) {
    throw queueErrorDiagnostics.QUEUE_MISSING_TOPIC()
  }

  const client = provider.client === undefined ? await loadVercelQueueClient(provider.region) : provider.client
  if (typeof client?.send !== "function" || typeof client.handleCallback !== "function") {
    throw queueErrorDiagnostics.QUEUE_VERCEL_SDK_INVALID()
  }
  return {
    driver: "vercel",
    native: client,
    topic,
    async send(payload, options) {
      const normalized = normalizeQueueEnqueueInput(payload, options)
      const optionsError = queueUnsupportedOptionsError(normalized.options, "vercel", queueCapabilities("vercel"))
      if (optionsError) return [optionsError, undefined]
      const [timeError, times] = readQueueTimes(normalized.options, "ceil")
      if (timeError) return [timeError, undefined]
      const dedupeError = queueDedupeError(normalized.options, times, "vercel")
      if (dedupeError) return [dedupeError, undefined]

      const [error, response] = await queueProviderResult("vercel", "send", () => client.send(topic, normalized.payload, {
        delaySeconds: times.delaySeconds,
        idempotencyKey: normalized.options.idempotencyKey || normalized.id,
        region: normalized.options.region ?? provider.region,
        retentionSeconds: times.retentionSeconds ?? (times.dedupeSeconds === undefined ? undefined : vercelQueueDedupeMaxSeconds),
      }))
      if (error) return [error, undefined]
      const [responseError, messageId] = parseVercelMessageId(response)
      if (responseError) return [responseError, undefined]
      return [undefined, { status: normalized.options.idempotencyKey ? "accepted" : "queued", messageId }]
    },
    async sendBatch(items, options) {
      const removed = queueBatchOptionsError("vercel", queueCapabilities("vercel"), options, items)
      if (removed) return [removed, undefined]
      const messages: { delaySeconds?: number, idempotencyKey: string, payload: unknown, retentionSeconds?: number }[] = []
      for (const item of items) {
        const [timeError, times] = readQueueTimes({ delay: item.delay ?? options?.delay, retention: item.retention ?? options?.retention }, "ceil")
        if (timeError) return [timeError, undefined]
        messages.push({
          delaySeconds: times.delaySeconds,
          idempotencyKey: item.idempotencyKey || createQueueMessageId(),
          payload: item.payload,
          retentionSeconds: times.retentionSeconds,
        })
      }
      const [error, response] = await queueProviderResult("vercel", "send-batch", async () => {
        if (typeof client.sendBatch !== "function") throw queueErrorDiagnostics.QUEUE_VERCEL_SEND_BATCH_UNAVAILABLE()
        const results = await client.sendBatch!(topic, messages)
        if (Array.isArray(results) && results.some(result => result?.status === "failed")) throw batchRejected(results)
        return results
      })
      if (error) return [error, undefined]
      return parseVercelBatchResults(response, items.map(item => item.idempotencyKey ? "accepted" : "queued"))
    },
    callback: client.handleCallback.bind(client),
  }
}
