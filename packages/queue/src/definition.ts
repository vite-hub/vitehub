import { isRecord } from "@vite-hub/internal/object"
import { isStandardSchema } from "@vite-hub/internal/standard-schema"
import { parseDuration } from "@vite-hub/runtime"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { Duration } from "@vite-hub/runtime"
import type { QueueDefinition, QueueDefinitionOptions, QueueHandler } from "./types.ts"
import { queueErrorDiagnostics } from "./error-diagnostics.ts"
import { invalidQueueRetries } from "./internal/retries.ts"

/** Cloudflare accepts a `max_batch_size` from 1 to 100. */
export function isQueueMaxBatchSize(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100
}

/** Cloudflare accepts a `max_batch_timeout` from 0 to 60 seconds. */
export function isQueueBatchTimeout(value: unknown): value is Duration {
  return typeof value === "string" && isDurationBetween(value, 0, 60_000)
}

/** Cloudflare accepts a `retry_delay` from 0 to 12 hours. */
export function isQueueRetryDelay(value: unknown): value is Duration {
  return typeof value === "string" && isDurationBetween(value, 0, 43_200_000)
}

function isDurationBetween(value: string, min: number, max: number): boolean {
  try {
    const milliseconds: number = Reflect.apply(parseDuration, undefined, [value])
    return milliseconds >= min && milliseconds <= max
  }
  catch {
    return false
  }
}

/** `deadLetter` names a Queue Definition. */
export function isQueueDeadLetter(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]+(?:\/[\w-]+)*$/.test(value)
}

/** `concurrency` is a whole number of 1 or more. */
export function isQueueConcurrency(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
}

const queueDefinitionKeys: ReadonlySet<string> = new Set(["cache", "callbackOptions", "concurrency", "deadLetter", "maxBatchSize", "maxBatchTimeout", "onDispatchError", "onError", "retries", "run", "schema", "timeout"])

type SchemaOutput<TSchema> = TSchema extends StandardSchemaV1<unknown, infer TOutput> ? TOutput : never

/**
 * Defines a Queue from one object: `defineQueue({ schema, run, concurrency })`. `run` receives one object,
 * `{ payload, id, attempts, metadata, signal }`. Give `schema` (any Standard Schema, such as Zod or Valibot) to check
 * the payload of each send, or type the payload of `run`. The schema input or the payload type of `run` types
 * `useQueue(name).send()` for this Queue.
 *
 * ```ts
 * export default defineQueue({
 *   schema: z.object({ email: z.string().email() }),
 *   async run({ payload }) {
 *     await sendWelcomeEmail(payload.email)
 *   },
 * })
 * ```
 */
export function defineQueue<TSchema extends StandardSchemaV1, TResult = unknown>(definition: QueueDefinitionOptions & {
  run: QueueHandler<SchemaOutput<TSchema>, TResult>
  schema: TSchema
}): QueueDefinition<SchemaOutput<TSchema>, TResult> & { schema: TSchema }
export function defineQueue<TPayload = unknown, TResult = unknown>(definition: QueueDefinition<TPayload, TResult> & { schema?: undefined }): QueueDefinition<TPayload, TResult>
export function defineQueue(definition: QueueDefinition, ...removed: unknown[]): QueueDefinition {
  if (typeof definition === "function" || removed.length) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`defineQueue(handler, options)` was removed." })
  }
  if (!isRecord(definition)) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`defineQueue()` expects one object with `run`." })
  }
  if (Object.hasOwn(definition, "handler")) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`handler` was renamed to `run`. Write `defineQueue({ run: async ({ payload }) => { ... } })`." })
  }
  const unknownKey = Object.keys(definition).find(key => !queueDefinitionKeys.has(key))
  if (unknownKey) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: `\`defineQueue()\` does not support the "${unknownKey}" option.` })
  }
  if (!Object.hasOwn(definition, "run") || typeof definition.run !== "function") {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`defineQueue()` needs a `run` function." })
  }
  if (definition.schema !== undefined && !isStandardSchema(definition.schema)) {
    throw queueErrorDiagnostics.QUEUE_INVALID_DEFINITION({ reason: "`schema` must be a Standard Schema, such as a Zod, Valibot or ArkType schema." })
  }
  if (definition.concurrency !== undefined && !isQueueConcurrency(definition.concurrency)) {
    throw queueErrorDiagnostics.QUEUE_CONCURRENCY_INVALID({ where: "defineQueue()" })
  }
  if (definition.maxBatchSize !== undefined && !isQueueMaxBatchSize(definition.maxBatchSize)) {
    throw queueErrorDiagnostics.QUEUE_MAX_BATCH_SIZE_INVALID({ where: "defineQueue()" })
  }
  if (definition.maxBatchTimeout !== undefined && !isQueueBatchTimeout(definition.maxBatchTimeout)) {
    throw queueErrorDiagnostics.QUEUE_BATCH_TIMEOUT_INVALID({ where: "defineQueue()" })
  }
  if (definition.deadLetter !== undefined && !isQueueDeadLetter(definition.deadLetter)) {
    throw queueErrorDiagnostics.QUEUE_DEAD_LETTER_INVALID({ where: "defineQueue()" })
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
