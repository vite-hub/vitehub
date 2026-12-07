import {
  createCloudflareRuntimeEvent,
  runWithActiveCloudflareEnv,
  type CloudflareWorkerEnv,
  type CloudflareWorkerExecutionContext,
} from "@vite-hub/internal/runtime/cloudflare-env"

import { unwrapCloudflareQueueBody } from "../internal/cloudflare-envelope.ts"

import type { CloudflareQueueMessageBatch } from "../types.ts"

export { createCloudflareRuntimeEvent, runWithActiveCloudflareEnv }
export type { CloudflareWorkerEnv, CloudflareWorkerExecutionContext }

export function createQueueJob(message: CloudflareQueueMessageBatch["messages"][number], batch: CloudflareQueueMessageBatch): {
  attempts: number
  enqueuedAt?: string
  id: string
  metadata: { batch: CloudflareQueueMessageBatch, message: CloudflareQueueMessageBatch["messages"][number] }
  payload: unknown
} {
  const { id, payload } = unwrapCloudflareQueueBody(message.body)
  return {
    attempts: typeof message.attempts === "number" ? message.attempts : 1,
    ...(message.timestamp instanceof Date ? { enqueuedAt: message.timestamp.toISOString() } : {}),
    id: id ?? message.id,
    metadata: { batch, message },
    payload,
  }
}
