/**
 * The netlify Queue provider. It sends each job as one Netlify Async Workloads event through the
 * `@netlify/async-workloads` client. Netlify keeps the event and calls the generated workload of the Queue Definition.
 *
 * - The message ID is the Async Workloads event ID.
 * - `delay` becomes `delayUntil`. Netlify runs delayed events from a scheduler that runs once per minute.
 * - A send that Netlify refuses returns `QUEUE_NETLIFY_SEND_REFUSED`. The client does not throw in that case.
 * - `sendBatch()` sends one event at a time and stops at the first failure.
 */
import { queueCapabilities } from "../internal/capabilities.ts"
import { readQueueTimes } from "../duration.ts"
import { normalizeQueueEnqueueInput } from "../enqueue.ts"
import { queueBatchOptionsError, queueProviderResult, queueUnsupportedOptionsError } from "../errors.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"

import type { DelayInput, Result } from "@vite-hub/runtime"
import type { NetlifyAsyncWorkloadsSDK, NetlifyQueueClient, NetlifyQueueDriverOptions, NetlifyQueueErrorCode, QueueSendResult } from "../types.ts"

type AsyncWorkloadsClientConstructor = new () => NetlifyAsyncWorkloadsSDK

async function importAsyncWorkloads(): Promise<Record<string, unknown>> {
  const loaded: unknown = Reflect.get(globalThis, "__vitehubNetlifyQueue")
  // SAFETY: the generated Nitro plugin stores the `@netlify/async-workloads` module namespace here.
  if (loaded && typeof loaded === "object") return loaded as Record<string, unknown>
  const specifier = "@netlify/async-workloads"
  // SAFETY: A module namespace is an object, and the caller reads `AsyncWorkloadsClient` from it and checks its type.
  return await import(/* @vite-ignore */ specifier) as Record<string, unknown>
}

async function loadNetlifyQueueClient(): Promise<NetlifyAsyncWorkloadsSDK> {
  let AsyncWorkloadsClient: unknown
  try {
    AsyncWorkloadsClient = (await importAsyncWorkloads()).AsyncWorkloadsClient
  }
  catch (cause) {
    throw queueErrorDiagnostics.QUEUE_NETLIFY_SDK_UNAVAILABLE({ cause })
  }
  if (typeof AsyncWorkloadsClient !== "function") throw queueErrorDiagnostics.QUEUE_NETLIFY_SDK_UNAVAILABLE()
  // SAFETY: `AsyncWorkloadsClient` is the class that `@netlify/async-workloads` exports. It reads the site URL from `Netlify.context`.
  return new (AsyncWorkloadsClient as AsyncWorkloadsClientConstructor)()
}

export async function createNetlifyQueueClient(provider: NetlifyQueueDriverOptions): Promise<NetlifyQueueClient> {
  const event = provider.event ?? ""
  if (!event) throw queueErrorDiagnostics.QUEUE_MISSING_EVENT()
  const client = provider.client ?? await loadNetlifyQueueClient()

  async function sendEvent(payload: unknown, delay: DelayInput | undefined, operation: "send" | "send-batch"): Promise<Result<QueueSendResult, NetlifyQueueErrorCode>> {
    const [timeError, times] = readQueueTimes({ delay })
    if (timeError) return [timeError, undefined]
    const delayUntil = times.delaySeconds ? Date.now() + Math.ceil(times.delaySeconds * 1000) : undefined
    const [error, result] = await queueProviderResult("netlify", operation, () => client.send(event, { data: payload, ...(delayUntil ? { delayUntil } : {}) }))
    if (error) return [error, undefined]
    if (result?.sendStatus !== "succeeded") return [queueErrorDiagnostics.QUEUE_NETLIFY_SEND_REFUSED({ event }), undefined]
    return [undefined, { status: "queued", messageId: result.eventId }]
  }

  return {
    provider: "netlify",
    native: client,
    event,
    async send(payload, options) {
      const normalized = normalizeQueueEnqueueInput(payload, options)
      const optionsError = queueUnsupportedOptionsError(normalized.options, "netlify", queueCapabilities("netlify"))
      if (optionsError) return [optionsError, undefined]
      return await sendEvent(normalized.payload, normalized.options.delay, "send")
    },
    async sendBatch(items, options) {
      const removed = queueBatchOptionsError("netlify", queueCapabilities("netlify"), options, items)
      if (removed) return [removed, undefined]
      const results: QueueSendResult[] = []
      for (const item of items) {
        const [error, result] = await sendEvent(item.payload, item.delay ?? options?.delay, "send-batch")
        if (error) return [error, undefined]
        results.push(result)
      }
      return [undefined, results]
    },
  }
}
