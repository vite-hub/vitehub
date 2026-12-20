import { defaultRetries, normalizeRetries, retryDelayMs } from "@vite-hub/runtime/grammar"

import type { QueueDefinition, QueueRetries, QueueSendResult } from "../types.ts"

export const defaultQueueRetries = defaultRetries

const cloudflareMaxRetryDelayMs = 12 * 60 * 60 * 1000
const maxQueueRetryLimit = 100

export interface QueueRetryPolicy {
  /** Milliseconds before the next delivery after `attempts` failed deliveries, from 1. */
  delayMs: (attempts: number) => number
  /** Whole seconds before the next delivery, rounded up without exceeding the cap. */
  delaySeconds: (attempts: number) => number
  /** Retries after the first attempt. A job fails for good after `limit + 1` attempts. */
  limit: number
}

export function queueRetryPolicy(retries: QueueRetries | undefined): QueueRetryPolicy {
  const resolved = normalizeRetries(retries)
  const max = Math.min(resolved.maxDelayMs ?? cloudflareMaxRetryDelayMs, cloudflareMaxRetryDelayMs)
  const maxSeconds = Math.floor(max / 1000)
  const delayMs = (attempts: number) => Math.min(retryDelayMs(resolved, Math.max(1, attempts)), max)
  return {
    delayMs,
    delaySeconds: attempts => Math.min(Math.ceil(delayMs(attempts) / 1000), maxSeconds),
    limit: resolved.limit,
  }
}

export function resolveQueueRetryPolicy(definition: QueueDefinition | undefined, customDelayMs?: (attempts: number) => number): QueueRetryPolicy {
  const policy = queueRetryPolicy(definition?.retries)
  return customDelayMs ? { ...policy, delayMs: customDelayMs } : policy
}

export function normalizeQueueConcurrency(concurrency: unknown): number {
  const limit = Number(concurrency ?? 1)
  return Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1
}

export function queueEnqueueReceipts(ids: readonly string[], entries: readonly { id: string }[]): QueueSendResult[] {
  return ids.map((messageId, index) => ({ messageId, status: messageId === entries[index]?.id ? "queued" : "duplicate" }))
}

/**
 * Checks `retries` of a Queue Definition. A value that is not valid `Retries` throws `RUNTIME_RETRIES_INVALID` or
 * `RUNTIME_DURATION_INVALID`. Returns why the value is invalid for a Queue, or `undefined`.
 */
export function invalidQueueRetries(retries: QueueRetries): string | undefined {
  const { limit } = normalizeRetries(retries)
  if (limit > maxQueueRetryLimit) return `\`retries.limit\` must be a whole number from 0 to ${maxQueueRetryLimit}.`
  return undefined
}
