import { cloudflareQueueCapabilities } from "../../src/capabilities.ts"
import { getCloudflareQueueBindingName } from "../../src/integrations/cloudflare.ts"
import { getCloudflareQueueName } from "../../src/internal/cloudflare-resource-name.ts"
import { createCloudflareQueueRuntimeClient } from "../../src/internal/runtime/cloudflare-client.ts"
import { createQueueCloudflareWorker } from "../../src/internal/runtime/cloudflare-vite.ts"
import { setQueueRuntimeConfig, setQueueRuntimeEventDefaults, setQueueRuntimeIdempotency, setQueueRuntimeRegistry } from "../../src/internal/runtime/state.ts"
import { namedQueueHandle } from "../../src/runtime/client.ts"
import { defineQueueConformanceSuite } from "./spec.ts"

import type { QueueCloudflareWorker } from "../../src/internal/runtime/cloudflare-vite.ts"
import type { QueueDefinition } from "../../src/types.ts"

interface SentMessage {
  body: unknown
  delaySeconds?: number
}

const sent = new Map<string, SentMessage[]>()
let worker: QueueCloudflareWorker | undefined
let env: Record<string, unknown> = {}
let names: string[] = []

function binding(name: string) {
  const messages: SentMessage[] = []
  sent.set(name, messages)
  return {
    send: async (body: unknown, options?: { delaySeconds?: number }) => {
      messages.push({ body, delaySeconds: options?.delaySeconds })
    },
    sendBatch: async (batch: readonly SentMessage[]) => {
      messages.push(...batch)
    },
  }
}

defineQueueConformanceSuite({
  behavior: { enqueuedAt: true, repeatedKey: "duplicate", stableId: true },
  capabilities: cloudflareQueueCapabilities,
  async deliver() {
    for (const name of names) {
      const messages = sent.get(name) ?? []
      const due = messages.filter(message => !message.delaySeconds)
      messages.splice(0, messages.length, ...messages.filter(message => message.delaySeconds))
      if (due.length === 0) continue
      await worker?.queue({
        ackAll: () => undefined,
        messages: due.map((message, index) => ({ ack: () => undefined, attempts: 1, body: message.body, id: `cf-${index}`, retry: () => undefined, timestamp: new Date() })),
        queue: getCloudflareQueueName(name, ""),
        retryAll: () => undefined,
      }, env, { waitUntil: () => undefined })
    }
  },
  name: "cloudflare",
  queue: name => namedQueueHandle(name),
  async setup(definitions: Record<string, QueueDefinition>) {
    names = Object.keys(definitions)
    env = Object.fromEntries(names.map(name => [getCloudflareQueueBindingName(name), binding(name)]))
    const registry = Object.fromEntries(names.map(name => [name, async () => ({ default: definitions[name] })]))
    worker = createQueueCloudflareWorker({ queue: { driver: "cloudflare" }, registry })
    setQueueRuntimeEventDefaults({ env })
    setQueueRuntimeConfig({ driver: "cloudflare", namePrefix: "" }, createCloudflareQueueRuntimeClient)
    const claimed = new Set<string>()
    setQueueRuntimeIdempotency(async (key, dispatch) => {
      if (claimed.has(key)) return [undefined, undefined]
      await dispatch()
      claimed.add(key)
      return [undefined, undefined]
    })
    setQueueRuntimeRegistry(registry)
  },
  async teardown() {
    setQueueRuntimeEventDefaults(undefined)
    setQueueRuntimeConfig(undefined)
    setQueueRuntimeIdempotency(undefined)
    setQueueRuntimeRegistry(undefined)
    sent.clear()
  },
})
