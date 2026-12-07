import { isRecord } from "@vite-hub/internal/object"

import type { QueueEnqueueOptions } from "../types.ts"

const envelopeKey = "vitehubQueue"

/** Wraps a payload with its message ID, so `send()` and `job.id` agree. Text and bytes bodies stay unwrapped. */
export function wrapCloudflareQueueBody(id: string, payload: unknown, contentType: QueueEnqueueOptions["contentType"]): { body: unknown, messageId?: string } {
  if (contentType === "text" || contentType === "bytes") return { body: payload }
  return { body: { [envelopeKey]: 1, id, payload }, messageId: id }
}

/** Reads the ID and payload of a body that `wrapCloudflareQueueBody()` wrapped. Any other body is the payload. */
export function unwrapCloudflareQueueBody(body: unknown): { id?: string, payload: unknown } {
  if (isRecord(body) && body[envelopeKey] === 1 && typeof body.id === "string") return { id: body.id, payload: body.payload }
  return { payload: body }
}
