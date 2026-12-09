import type { Result, ResultError } from "@vite-hub/runtime"
import type { InferDiagnosticCodes } from "nostics"

import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import type { CapabilityFlags, OperationUnsupportedData } from "@vite-hub/runtime/capabilities"

import { queueOptionCapabilities, queueUnsupportedEnqueueOptions } from "./internal/capabilities.ts"
import type { QueueCapabilities } from "./internal/capabilities.ts"
import type { QueueDriver, QueueEnqueueOptions } from "./types.ts"
import { queueErrorDiagnostics, type QueueProviderOperation } from "./error-diagnostics.ts"

export type { QueueProviderOperation }

const removedEnqueueOptions = {
  delaySeconds: "`delaySeconds` no longer exists. Use `delay` and write the time as a duration, such as `{ delay: \"60s\" }`.",
  id: "ViteHub generates the message ID. To deduplicate sends, pass `idempotencyKey` on a driver that supports it.",
  retentionSeconds: "`retentionSeconds` no longer exists. Use `retention` and write the time as a duration, such as `{ retention: \"1h\" }`.",
} as const

export function queueRemovedOptionsError(capabilities: QueueCapabilities, options?: object): ResultError<"QUEUE_OPERATION_UNSUPPORTED", OperationUnsupportedData> | undefined {
  if (!options) return
  const flags: CapabilityFlags = capabilities
  for (const [name, reason] of Object.entries(removedEnqueueOptions)) {
    if (!Object.hasOwn(options, name)) continue
    const error = unsupportedOperation("QUEUE", flags, name, reason)
    error.fix = reason
    return error
  }
}

/** The error of an operation or option that the Queue driver cannot run, with the reason from its capabilities. */
export function unsupportedQueueOperation(capabilities: QueueCapabilities, operation: keyof QueueCapabilities, reason?: string): ResultError<"QUEUE_OPERATION_UNSUPPORTED", OperationUnsupportedData> {
  return unsupportedOperation("QUEUE", capabilities, operation, reason)
}

type BatchOptions = { dedupeFor?: unknown, idempotencyKey?: unknown, region?: unknown, transaction?: unknown }

export function queueBatchEntryOptionsError(provider: QueueDriver, capabilities: QueueCapabilities, options: BatchOptions | undefined, scope: "call" | "item"): ResultError<"QUEUE_OPERATION_UNSUPPORTED"> | undefined {
  const removed = queueRemovedOptionsError(capabilities, options)
  if (removed) return removed
  if (options?.dedupeFor !== undefined) {
    return unsupportedQueueOperation(capabilities, "idempotency", "`sendBatch()` takes no `dedupeFor`. Call `send()` for each job that needs a dedupe window.")
  }
  if (options?.transaction !== undefined) {
    return unsupportedQueueOperation(capabilities, "transaction", "`sendBatch()` takes no transaction. Call `send()` for each job inside the transaction.")
  }
  if (options?.idempotencyKey !== undefined && provider === "cloudflare") {
    return unsupportedQueueOperation(capabilities, "idempotency", "`sendBatch()` takes no idempotency key on Cloudflare. Call `send()` for each job that needs one.")
  }
  if (options?.idempotencyKey !== undefined && scope === "call") {
    return unsupportedQueueOperation(capabilities, "idempotency", "`sendBatch()` takes idempotency keys on individual jobs, not on the call.")
  }
  if (options?.region !== undefined) {
    return unsupportedQueueOperation(capabilities, "region", capabilities.region ? "`sendBatch()` uses the configured region. Call `send()` to set a region for a job." : undefined)
  }
}

export function queueBatchOptionsError(provider: QueueDriver, capabilities: QueueCapabilities, options: BatchOptions | undefined, items: readonly BatchOptions[]): ResultError<"QUEUE_OPERATION_UNSUPPORTED"> | undefined {
  const error = queueBatchEntryOptionsError(provider, capabilities, options, "call")
  if (error) return error
  for (const item of items) {
    const itemError = queueBatchEntryOptionsError(provider, capabilities, item, "item")
    if (itemError) return itemError
  }
}

interface QueueDedupeTimes {
  dedupeSeconds?: number
  retentionSeconds?: number
}

export const vercelQueueDedupeMaxSeconds = 24 * 60 * 60

/**
 * The errors of `dedupeFor` before any provider call: it needs a key, and Vercel holds a key for at most 24 hours and no
 * longer than `retention`.
 */
export function queueDedupeError(options: QueueEnqueueOptions, times: QueueDedupeTimes, rules: "vercel"): ResultError<"QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_DEDUPE_WINDOW_TOO_LONG"> | undefined
export function queueDedupeError(options: QueueEnqueueOptions, times: QueueDedupeTimes, rules: QueueDriver): ResultError<"QUEUE_DEDUPE_NEEDS_KEY"> | undefined
export function queueDedupeError(options: QueueEnqueueOptions, times: QueueDedupeTimes, rules: QueueDriver): ResultError<"QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_DEDUPE_WINDOW_TOO_LONG"> | undefined {
  if (times.dedupeSeconds === undefined) return
  if (!options.idempotencyKey) return queueErrorDiagnostics.QUEUE_DEDUPE_NEEDS_KEY()
  if (rules === "vercel" && times.dedupeSeconds > Math.min(vercelQueueDedupeMaxSeconds, times.retentionSeconds ?? vercelQueueDedupeMaxSeconds)) {
    return queueErrorDiagnostics.QUEUE_DEDUPE_WINDOW_TOO_LONG({ driver: "vercel", max: "24 hours or the `retention` of the job" })
  }
}

export function queueIdempotencyPrerequisiteError(options: QueueEnqueueOptions, provider: QueueDriver, hasDefaultDatabase = false) {
  if (provider === "cloudflare" && !hasDefaultDatabase && options.idempotencyKey !== undefined) {
    return queueErrorDiagnostics.QUEUE_IDEMPOTENCY_NEEDS_DATABASE()
  }
}

/** Shared pre-dispatch option validation for provider clients and the test backend. */
export function queueUnsupportedOptionsError(options: QueueEnqueueOptions, provider: QueueDriver, capabilities: QueueCapabilities): ResultError<"QUEUE_OPERATION_UNSUPPORTED"> | undefined {
  const removed = queueRemovedOptionsError(capabilities, options)
  if (removed) return removed
  const option = queueUnsupportedEnqueueOptions(capabilities).find(name => options[name] !== undefined)
  if (option) return unsupportedQueueOperation(capabilities, queueOptionCapabilities[option])
}

type QueueCatalogCode = InferDiagnosticCodes<typeof queueErrorDiagnostics>

/** Returns `true` for an error from the Queue catalog. Pass `codes` to accept only some codes. */
export function isQueueError<TCode extends QueueCatalogCode = QueueCatalogCode>(error: unknown, codes?: readonly TCode[]): error is ResultError<TCode> {
  return queueErrorDiagnostics.is(error) && (!codes || codes.some(code => code === error.code))
}
export function normalizePublicQueueIdentifier(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || value.length > 128 || value.trim() !== value) return
  if (!/^[a-z\d][a-z\d._/-]*$/i.test(value)) return
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value) || /^[a-z]:\//i.test(value)) return
  if (value.split("/").some(part => part === "." || part === "..")) return
  return value
}

/**
 * Runs one provider call and returns `[error, data]`.
 * Any failure becomes `QUEUE_PROVIDER_FAILED` with the failure in `cause`.
 */
export async function queueProviderResult<TData>(
  provider: QueueDriver,
  operation: QueueProviderOperation,
  run: () => Promise<TData> | TData,
): Promise<Result<TData, "QUEUE_PROVIDER_FAILED">> {
  try {
    return [undefined, await run()]
  }
  catch (cause) {
    return [queueErrorDiagnostics.QUEUE_PROVIDER_FAILED({ cause, operation, provider }), undefined]
  }
}
