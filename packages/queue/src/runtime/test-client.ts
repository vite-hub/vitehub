import { queueCapabilities } from "../internal/capabilities.ts"
import { readQueueTimes } from "../duration.ts"
import { normalizeQueueEnqueueInput } from "../enqueue.ts"
import { queueBatchOptionsError, queueDedupeError, queueIdempotencyPrerequisiteError, queueUnsupportedOptionsError } from "../errors.ts"

import type { ViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import type { LocalQueueClient, NormalizedQueueEnqueueInput, QueueEnqueueOptions, QueueDriver } from "../types.ts"

/** One job that the app sent while test mode was on. */
export interface QueueTestMessage {
  id: string
  options: QueueEnqueueOptions
  payload: unknown
  queue: string
}

/** The sent jobs of the current test. `vite-hub/test` reads the same list. */
export function queueTestMessages(test: ViteHubTestMode): QueueTestMessage[] {
  return test.backend("queue", () => [] as QueueTestMessage[])
}

function recordQueueTestMessage(test: ViteHubTestMode, queue: string, input: NormalizedQueueEnqueueInput): { messageId: string, status: "duplicate" | "queued" } {
  const messages = queueTestMessages(test)
  const duplicate = input.options.idempotencyKey === undefined
    ? undefined
    : messages.find(message => message.queue === queue && message.options.idempotencyKey === input.options.idempotencyKey)
  if (duplicate) return { messageId: duplicate.id, status: "duplicate" }
  messages.push({ id: input.id, options: input.options, payload: structuredClone(input.payload), queue })
  return { messageId: input.id, status: "queued" }
}

/** A Queue client that records every job in the test's list. */
export function createTestQueueClient(test: ViteHubTestMode, queue: string, provider: QueueDriver, defaultDatabase = false): LocalQueueClient {
  return {
    native: undefined,
    driver: "local",
    queue,
    async send(payload, options) {
      const input = normalizeQueueEnqueueInput(payload, options)
      const [timeError, times] = readQueueTimes(input.options)
      const error = queueUnsupportedOptionsError(input.options, provider, queueCapabilities(provider, true)) ?? timeError ?? queueIdempotencyPrerequisiteError(input.options, provider, defaultDatabase) ?? queueDedupeError(input.options, times, provider)
      if (error) return [error, undefined]
      return [undefined, recordQueueTestMessage(test, queue, input)]
    },
    async sendBatch(items: ({ payload: unknown } & QueueEnqueueOptions)[], options: QueueEnqueueOptions = {}) {
      const removed = queueBatchOptionsError(provider, queueCapabilities(provider, true), options, items)
      if (removed) return [removed, undefined]
      const inputs = items.map(({ payload, ...itemOptions }) => normalizeQueueEnqueueInput(payload, {
        ...options,
        ...Object.fromEntries(Object.entries(itemOptions).filter(([, value]) => value !== undefined)),
      }))
      for (const input of inputs) {
        const error = queueUnsupportedOptionsError(input.options, provider, queueCapabilities(provider, true)) ?? readQueueTimes(input.options)[0]
        if (error) return [error, undefined]
      }
      return [undefined, inputs.map(input => recordQueueTestMessage(test, queue, input))]
    },
  }
}
