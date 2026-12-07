import type { Result, ResultError } from "@vite-hub/runtime"
import type { InferDiagnosticCodes } from "nostics"

import type { QueueDriver, QueueEnqueueOptions } from "./types.ts"
import { queueErrorDiagnostics, type QueueProviderOperation } from "./error-diagnostics.ts"

export type { QueueProviderOperation }

export const cloudflareUnsupportedEnqueueOptions = ["region", "retention", "transaction"] as const
export const netlifyUnsupportedEnqueueOptions = ["contentType", "idempotencyKey", "region", "retention", "transaction"] as const
export const localUnsupportedEnqueueOptions = ["contentType", "region", "retention", "transaction"] as const
export const postgresUnsupportedEnqueueOptions = ["contentType", "region", "retention"] as const
export const vercelUnsupportedEnqueueOptions = ["contentType", "transaction"] as const

const unsupportedEnqueueOptions = {
  cloudflare: cloudflareUnsupportedEnqueueOptions,
  local: localUnsupportedEnqueueOptions,
  netlify: netlifyUnsupportedEnqueueOptions,
  postgres: postgresUnsupportedEnqueueOptions,
  vercel: vercelUnsupportedEnqueueOptions,
} as const

const removedEnqueueOptions = ["delaySeconds", "id", "retentionSeconds"] as const

export function queueRemovedOptionsError(provider: QueueDriver, options?: object, items: readonly object[] = []): ResultError<"QUEUE_UNSUPPORTED_OPTION"> | undefined {
  const removed = removedEnqueueOptions.filter(name => (options && Object.hasOwn(options, name)) || items.some(item => Object.hasOwn(item, name)))
  if (removed.length) return queueErrorDiagnostics.QUEUE_UNSUPPORTED_OPTION({ options: formatQueueOptionNames(removed), provider })
}

type BatchOptions = { idempotencyKey?: unknown, transaction?: unknown }

export function queueBatchOptionsError(provider: QueueDriver, options: BatchOptions | undefined, items: readonly BatchOptions[]): ResultError<"QUEUE_UNSUPPORTED_OPTION"> | undefined {
  const removed = queueRemovedOptionsError(provider, options, items)
  if (removed) return removed
  if (options?.transaction !== undefined || items.some(item => item.transaction !== undefined)) {
    return queueErrorDiagnostics.QUEUE_UNSUPPORTED_OPTION({ options: "`transaction`", provider })
  }
  if (provider === "cloudflare" && (options?.idempotencyKey !== undefined || items.some(item => item.idempotencyKey !== undefined))) {
    return queueErrorDiagnostics.QUEUE_UNSUPPORTED_OPTION({ options: "`idempotencyKey`", provider })
  }
}

export function queueIdempotencyPrerequisiteError(options: QueueEnqueueOptions, provider: QueueDriver, hasDefaultDatabase = false) {
  if (provider === "cloudflare" && !hasDefaultDatabase && options.idempotencyKey !== undefined) {
    return queueErrorDiagnostics.QUEUE_IDEMPOTENCY_NEEDS_DATABASE()
  }
}

/** Shared pre-dispatch option validation for provider clients and the test backend. */
export function queueUnsupportedOptionsError(options: QueueEnqueueOptions, provider: QueueDriver, names: readonly (keyof QueueEnqueueOptions)[] = unsupportedEnqueueOptions[provider]): ResultError<"QUEUE_UNSUPPORTED_OPTION"> | undefined {
  const unsupported = [...removedEnqueueOptions.filter(option => Object.hasOwn(options, option)), ...names.filter(option => options[option] !== undefined)]
  return unsupported.length
    ? queueErrorDiagnostics.QUEUE_UNSUPPORTED_OPTION({ options: formatQueueOptionNames(unsupported), provider })
    : undefined
}

type QueueCatalogCode = InferDiagnosticCodes<typeof queueErrorDiagnostics>

/** Returns `true` for an error from the Queue catalog. Pass `codes` to accept only some codes. */
export function isQueueError<TCode extends QueueCatalogCode = QueueCatalogCode>(error: unknown, codes?: readonly TCode[]): error is ResultError<TCode> {
  return queueErrorDiagnostics.is(error) && (!codes || codes.some(code => code === error.code))
}

/** Formats option names for an error `why`, for example `"region" and "retention"`. */
export function formatQueueOptionNames(names: readonly string[]): string {
  const quoted = names.map(name => `\`${name}\``)
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}` : quoted.join("")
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
