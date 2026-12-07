import { waitUntil as vercelWaitUntil } from "@vercel/functions"

import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { isNonRetryableQueueError, reportQueueDeliveryError } from "../internal/delivery-error.ts"
import { queueRetryPolicy } from "../internal/retries.ts"
import { runQueueJob } from "../internal/run-handler.ts"
import { QueueRetryLater } from "../internal/retry-later.ts"

import { loadQueueClient } from "./client.ts"

import type { QueueDefinition, VercelQueueCallbackOptions } from "../types.ts"

export const hostedVercelWaitUntil: (promise: Promise<unknown>) => void | undefined = vercelWaitUntil

interface VercelDeliveryMetadata {
  createdAt?: Date | string
  deliveryCount?: number
  expiresAt?: Date
  messageId?: string
}

const vercelMaxRetryDelaySeconds = 3600

function vercelDeliveryMetadata(metadata: unknown): VercelDeliveryMetadata | undefined {
  // SAFETY: The Vercel SDK supplies this delivery metadata to both callbacks.
  return metadata as VercelDeliveryMetadata | undefined
}

function createVercelJobHandler(name: string, definition: QueueDefinition, limit: number) {
  return async (payload: unknown, metadata?: unknown) => {
    const meta = vercelDeliveryMetadata(metadata)
    const attempts = meta?.deliveryCount ?? 1
    if (attempts > limit + 1) return
    const retryLater = await runQueueJob(definition, {
      attempts,
      ...(meta?.createdAt === undefined ? {} : { enqueuedAt: new Date(meta.createdAt).toISOString() }),
      id: meta?.messageId ?? "vercel-message",
      metadata,
      payload,
    }, name)
    if (retryLater) throw retryLater
  }
}

function createVercelCallbackOptions(name: string, definition: QueueDefinition, retries: ReturnType<typeof queueRetryPolicy>): VercelQueueCallbackOptions {
  const options = definition.callbackOptions
  const retry = options?.retry
  return {
    ...options,
    retry(error, metadata) {
      const meta = vercelDeliveryMetadata(metadata)
      const remainingSeconds = meta?.expiresAt
        ? Math.floor((meta.expiresAt.getTime() - Date.now()) / 1000) - 1
        : vercelMaxRetryDelaySeconds
      if (error instanceof QueueRetryLater) {
        return remainingSeconds < 0 ? { acknowledge: true } : { afterSeconds: Math.min(error.delaySeconds, remainingSeconds) }
      }
      const attempts = Math.max(1, meta?.deliveryCount ?? 1)
      reportQueueDeliveryError(error, {
        attempts,
        id: meta?.messageId ?? "vercel-message",
        provider: "vercel",
        queue: name,
      })

      if (attempts > retries.limit) return { acknowledge: true }

      const directive = retry?.(error, metadata)
      if (directive !== undefined) {
        return directive
      }

      if (isNonRetryableQueueError(error)) {
        return { acknowledge: true }
      }
      if (remainingSeconds < 0) return { acknowledge: true }
      return { afterSeconds: Math.min(retries.delaySeconds(attempts), vercelMaxRetryDelaySeconds, remainingSeconds) }
    },
  }
}

/** Handle one Vercel Queue delivery. The generated consumer route is a Fetchable module that passes its Request here. */
export async function handleHostedVercelQueueCallback(request: Request, name: string, definition: QueueDefinition): Promise<Response> {
  const queue = await loadQueueClient(name)
  if (queue.provider !== "vercel") {
    throw queueErrorDiagnostics.QUEUE_DRIVER_MISMATCH({ driver: queue.provider, expected: "vercel" })
  }

  const retries = queueRetryPolicy(definition.retries)
  const result = await queue.callback(createVercelJobHandler(name, definition, retries.limit), createVercelCallbackOptions(name, definition, retries))(request)
  if (result instanceof Response) return result
  return result === undefined ? new Response(null, { status: 204 }) : Response.json(result)
}
