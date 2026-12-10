import type { Result } from "@vite-hub/runtime"

import type { QueueCapabilities, QueueErrorCode, QueueHandle, QueueOptions, QueueSendBatchItem, QueueSendBatchResult, QueueSendStatus } from "@vite-hub/queue"
import type { CloudflareQueueErrorCode } from "@vite-hub/queue/cloudflare"
import type { VercelQueueSendResult } from "@vite-hub/queue/vercel"

export const queueOptions = { driver: "cloudflare" } satisfies QueueOptions

export function enqueueBatch(queue: QueueHandle<{ email: string }>) {
  const items: QueueSendBatchItem<{ email: string }>[] = [{ payload: { email: "ada@example.test" }, idempotencyKey: "signup-ada" }]
  return queue.sendBatch(items) satisfies Promise<Result<QueueSendBatchResult, QueueErrorCode>>
}

export function canDeduplicate(queue: QueueHandle<{ email: string }>): boolean {
  return (queue.capabilities satisfies QueueCapabilities).idempotency
}

export type HostCodes = CloudflareQueueErrorCode
export type HostResult = VercelQueueSendResult

export async function enqueue(queue: QueueHandle<{ email: string }>): Promise<void> {
  const [error, sent] = await queue.send({ email: "ada@example.test" })
  if (error) {
    error.code satisfies QueueErrorCode
    error.why satisfies string
    // @ts-expect-error Config codes throw. They are not in the returned union.
    void (error.code === "QUEUE_DISABLED")
    return
  }
  sent.status satisfies QueueSendStatus
  sent.status satisfies "queued" | "duplicate" | "accepted"
}
