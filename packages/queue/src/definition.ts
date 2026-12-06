import { isRecord } from "@vite-hub/internal/object"
import { parseDuration } from "@vite-hub/runtime"

import type { QueueDefinition } from "./types.ts"
import { queueErrorDiagnostics } from "./error-diagnostics.ts"
import { invalidQueueRetries } from "./internal/retries.ts"

/** Cloudflare accepts a `max_batch_size` from 1 to 100. */
export function isQueueMaxBatchSize(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100
}

/** `concurrency` is a whole number of 1 or more. */
export function isQueueConcurrency(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
}

const queueDefinitionKeys: ReadonlySet<string> = new Set(["cache", "callbackOptions", "concurrency", "handler", "maxBatchSize", "onDispatchError", "onError", "retries", "timeout"])

/**
 * Defines a Queue from one object: `defineQueue({ handler, concurrency })`. The handler receives one object,
 * `{ payload, id, attempts, metadata, signal }`. The payload type of `handler` types `useQueue(name).send()` for this Queue.
 */
export function defineQueue<TPayload = unknown, TResult = unknown>(definition: QueueDefinition<TPayload, TResult>): QueueDefinition<TPayload, TResult>
export function defineQueue<TPayload = unknown, TResult = unknown>(definition: QueueDefinition<TPayload, TResult>, ...removed: unknown[]): QueueDefinition<TPayload, TResult> {
  if (typeof definition === "function" || removed.length) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`defineQueue(handler, options)` was removed." })
  }
  if (!isRecord(definition)) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`defineQueue()` expects one object with `handler`." })
  }
  const unknownKey = Object.keys(definition).find(key => !queueDefinitionKeys.has(key))
  if (unknownKey) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: `\`defineQueue()\` does not support the "${unknownKey}" option.` })
  }
  if (!Object.hasOwn(definition, "handler") || typeof definition.handler !== "function") {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`defineQueue()` needs a `handler` function." })
  }
  if (definition.concurrency !== undefined && !isQueueConcurrency(definition.concurrency)) {
    throw queueErrorDiagnostics.QUEUE_CONCURRENCY_INVALID({ where: "defineQueue()" })
  }
  if (definition.maxBatchSize !== undefined && !isQueueMaxBatchSize(definition.maxBatchSize)) {
    throw queueErrorDiagnostics.QUEUE_MAX_BATCH_SIZE_INVALID({ where: "defineQueue()" })
  }
  const retriesReason = definition.retries === undefined ? undefined : invalidQueueRetries(definition.retries)
  if (retriesReason) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: retriesReason })
  }
  if (definition.timeout !== undefined && !(parseDuration(definition.timeout, "timeout") > 0)) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`timeout` must be longer than 0, such as `\"5 minutes\"`." })
  }

  return definition
}
