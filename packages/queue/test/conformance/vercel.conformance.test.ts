import { vercelQueueCapabilities } from "../../src/capabilities.ts"
import { getVercelQueueTopicName } from "../../src/integrations/vercel.ts"
import { setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../../src/internal/runtime/state.ts"
import { createVercelQueueClient } from "../../src/drivers/vercel.ts"
import { namedQueueHandle } from "../../src/runtime/client.ts"
import { handleHostedVercelQueueCallback } from "../../src/runtime/hosted.ts"
import { defineQueueConformanceSuite } from "./spec.ts"

import type { QueueDefinition, VercelQueueSDK } from "../../src/types.ts"

interface SentMessage {
  delaySeconds?: number
  messageId: string
  payload: unknown
}

const topics = new Map<string, SentMessage[]>()
let definitions: Record<string, QueueDefinition> = {}
let count = 0

function topic(name: string): SentMessage[] {
  const messages = topics.get(name) ?? []
  topics.set(name, messages)
  return messages
}

function store(name: string, payload: unknown, delaySeconds?: number): string {
  count += 1
  const messageId = `vercel-${count}`
  topic(name).push({ delaySeconds, messageId, payload })
  return messageId
}

const sdk: VercelQueueSDK = {
  handleCallback: <TPayload>(handler: (payload: TPayload, metadata?: unknown) => unknown) => async (request: Request) => {
    const messages = topic(new URL(request.url).pathname.slice(1))
    const due = messages.filter(message => !message.delaySeconds)
    messages.splice(0, messages.length, ...messages.filter(message => message.delaySeconds))
    for (const message of due) await handler(message.payload as TPayload, { createdAt: new Date(), deliveryCount: 1, messageId: message.messageId })
  },
  send: async (name, payload, options) => ({ messageId: store(name, payload, options?.delaySeconds) }),
  sendBatch: async (name, messages) => messages.map(message => ({ messageId: store(name, message.payload, message.delaySeconds), status: "sent" as const })),
}

defineQueueConformanceSuite({
  behavior: { enqueuedAt: true, repeatedKey: "accepted", stableId: true },
  capabilities: vercelQueueCapabilities,
  async deliver() {
    for (const [name, definition] of Object.entries(definitions)) {
      await handleHostedVercelQueueCallback(new Request(`https://queue.test/${getVercelQueueTopicName(name)}`, { method: "POST" }), name, definition)
    }
  },
  name: "vercel",
  queue: name => namedQueueHandle(name),
  async setup(next) {
    definitions = next
    setQueueRuntimeConfig({ driver: "vercel" }, async (options) => {
      if (options.driver !== "vercel") throw new Error(`Expected the vercel driver, got ${options.driver}.`)
      return await createVercelQueueClient({ ...options, client: sdk })
    })
    setQueueRuntimeRegistry(Object.fromEntries(Object.entries(next).map(([name, definition]) => [name, async () => ({ default: definition })])))
  },
  async teardown() {
    setQueueRuntimeConfig(undefined)
    setQueueRuntimeRegistry(undefined)
    topics.clear()
  },
})
