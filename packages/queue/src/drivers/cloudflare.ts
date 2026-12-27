import { queueCapabilities } from "../internal/capabilities.ts"
import { readQueueTimes } from "../duration.ts"
import { createQueueMessageId, normalizeQueueEnqueueInput } from "../enqueue.ts"
import { unwrapCloudflareQueueBody, wrapCloudflareQueueBody } from "../internal/cloudflare-envelope.ts"
import { isQueueError, normalizePublicQueueIdentifier, queueBatchOptionsError, queueProviderResult, queueUnsupportedOptionsError } from "../errors.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { getCloudflareQueueDefinitionName } from "../integrations/cloudflare.ts"
import { createQueueDeliveryErrorReport, emitQueueFailed, isNonRetryableQueueError, reportQueueDeliveryError } from "../internal/delivery-error.ts"
import { checkQueueHandlerResponse } from "../internal/handler-response.ts"
import { normalizeQueueConcurrency, queueRetryPolicy } from "../internal/retries.ts"
import { QueueRetryLater } from "../internal/retry-later.ts"

import { parseDelay } from "@vite-hub/runtime"

import type { Result } from "@vite-hub/runtime"
import type { QueueRetryPolicy } from "../internal/retries.ts"

import type { CloudflareQueueBatchErrorAction, CloudflareQueueBatchHandlerOptions, CloudflareQueueClient, CloudflareQueueMessage, CloudflareQueueMessageBatch, CloudflareQueueDriverOptions, QueueEnqueueOptions, QueueSendResult } from "../types.ts"

interface CloudflareSendOptions {
  contentType?: QueueEnqueueOptions["contentType"]
  delaySeconds?: number
}

const cloudflareBindingName = /^[A-Z_]\w{0,127}$/i

function toSendOptions(options: QueueEnqueueOptions = {}): Result<CloudflareSendOptions, "QUEUE_OPERATION_UNSUPPORTED" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"> {
  const error = queueUnsupportedOptionsError(options, "cloudflare", queueCapabilities("cloudflare"))
  if (error) return [error, undefined]
  const [timeError, times] = readQueueTimes(options, "ceil")
  if (timeError) return [timeError, undefined]

  return [undefined, {
    contentType: options.contentType,
    delaySeconds: times.delaySeconds,
  }]
}

function retryWithDelay(message: CloudflareQueueMessage, retries: QueueRetryPolicy) {
  message.retry({ delaySeconds: retries.delaySeconds(typeof message.attempts === "number" ? Math.max(1, message.attempts) : 1) })
}

function resolveAction(action: CloudflareQueueBatchErrorAction | void, message: CloudflareQueueMessage, fallback: "ack" | "retry", retries: QueueRetryPolicy): "ack" | "retry" {
  if (action && typeof action === "object" && !Array.isArray(action) && Object.hasOwn(action, "retry")) {
    const delay = action.retry?.delay
    message.retry(delay === undefined ? undefined : { delaySeconds: Math.ceil(parseDelay(delay, { option: "delay" }) / 1000) })
    return "retry"
  }

  const resolvedAction = action === "ack" || action === "retry" ? action : fallback
  if (resolvedAction === "ack") {
    message.ack()
  } else {
    retryWithDelay(message, retries)
  }
  return resolvedAction
}

export function createCloudflareQueueBatchHandler<TPayload = unknown>(options: CloudflareQueueBatchHandlerOptions<TPayload>) {
  const concurrency = normalizeQueueConcurrency(options.concurrency)
  const retries = queueRetryPolicy(options.retries)

  return async (batch: CloudflareQueueMessageBatch<TPayload>): Promise<void> => {
    const messages = Array.isArray(batch?.messages) ? batch.messages : []
    if (!messages.length) {
      return
    }

    let index = 0
    const worker = async () => {
      while (index < messages.length) {
        const message = messages[index++]!
        try {
          const result = await options.onMessage(message, batch)
          if (result instanceof QueueRetryLater) {
            message.retry({ delaySeconds: result.delaySeconds })
            continue
          }
          checkQueueHandlerResponse(result)
          message.ack()
        } catch (error) {
          const reportContext = {
            attempts: message.attempts,
            id: message.id,
            provider: "cloudflare",
            queue: normalizePublicQueueIdentifier(options.queue) ?? normalizePublicQueueIdentifier(getCloudflareQueueDefinitionName(batch.queue)) ?? batch.queue,
          } as const
          reportQueueDeliveryError(error, reportContext)
          let action: CloudflareQueueBatchErrorAction | void = undefined
          if (options.onError) {
            try {
              action = await options.onError(error, message, batch)
            }
            catch (hookError) {
              reportQueueDeliveryError(hookError, reportContext)
            }
          }
          let resolved: "ack" | "retry" = "retry"
          try {
            if (action === undefined && isQueueError(error, ["QUEUE_RETRY_EXHAUSTED"])) {
              message.retry()
            } else {
              resolved = resolveAction(action, message, isNonRetryableQueueError(error) ? "ack" : "retry", retries)
            }
          }
          catch (actionError) {
            reportQueueDeliveryError(actionError, reportContext)
            retryWithDelay(message, retries)
          }
          const lastAttempt = typeof message.attempts === "number" && message.attempts > retries.limit
          if (resolved === "ack" ? action !== "ack" : lastAttempt && options.deadLetter === undefined) {
            await emitQueueFailed(reportContext.queue, unwrapCloudflareQueueBody(message.body).id ?? message.id, createQueueDeliveryErrorReport(error, reportContext).error)
          }
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, messages.length) }, () => worker()))
  }
}

export function createCloudflareQueueClient(provider: CloudflareQueueDriverOptions): CloudflareQueueClient {
  if (typeof provider.binding === "undefined" || typeof provider.binding === "string") {
    const binding = typeof provider.binding === "string" && cloudflareBindingName.test(provider.binding) ? provider.binding : undefined
    throw queueErrorDiagnostics.QUEUE_BINDING_NOT_FOUND({ binding })
  }

  const binding = provider.binding
  if (typeof binding?.send !== "function" || typeof binding.sendBatch !== "function") {
    throw queueErrorDiagnostics.QUEUE_INVALID_BINDING()
  }

  return {
    driver: "cloudflare",
    native: binding,
    binding,
    async send(payload, options) {
      const normalized = normalizeQueueEnqueueInput(payload, options)
      const [optionsError, sendOptions] = toSendOptions(normalized.options)
      if (optionsError) return [optionsError, undefined]
      const key = normalized.options.idempotencyKey
      if (!key && normalized.options.dedupeFor !== undefined) return [queueErrorDiagnostics.QUEUE_DEDUPE_NEEDS_KEY(), undefined]
      const { idempotency } = provider
      if (key !== undefined && !idempotency) return [queueErrorDiagnostics.QUEUE_IDEMPOTENCY_NEEDS_DATABASE(), undefined]
      const { body, messageId } = wrapCloudflareQueueBody(normalized.id, normalized.payload, sendOptions.contentType)
      const receipt: QueueSendResult = { status: "duplicate" }
      const send = async () => {
        await binding.send(body, sendOptions)
        receipt.status = "queued"
        if (messageId !== undefined) receipt.messageId = messageId
      }
      const [error] = await queueProviderResult("cloudflare", "send", async () => {
        if (key === undefined || !idempotency) return send()
        const [claimError] = await idempotency(`queue:${provider.queue ?? ""}:${key}`, send, normalized.options.dedupeFor === undefined ? undefined : { ttl: normalized.options.dedupeFor })
        if (claimError) throw claimError
      })
      if (error) return [error, undefined]
      return [undefined, receipt]
    },
    async sendBatch(items, options) {
      const removed = queueBatchOptionsError("cloudflare", queueCapabilities("cloudflare"), options, items)
      if (removed) return [removed, undefined]
      const messages: ({ body: unknown } & CloudflareSendOptions)[] = []
      const receipts: QueueSendResult[] = []
      for (const item of items) {
        const [optionsError, sendOptions] = toSendOptions({
          ...options,
          contentType: item.contentType || options?.contentType,
          delay: item.delay ?? options?.delay,
        })
        if (optionsError) return [optionsError, undefined]
        const { body, messageId } = wrapCloudflareQueueBody(createQueueMessageId(), item.payload, sendOptions.contentType)
        receipts.push(messageId === undefined ? { status: "queued" } : { messageId, status: "queued" })
        messages.push({ body, ...sendOptions })
      }
      const [error] = await queueProviderResult("cloudflare", "send-batch", () => binding.sendBatch(messages))
      if (error) return [error, undefined]
      return [undefined, receipts]
    },
    createBatchHandler: createCloudflareQueueBatchHandler,
  }
}
