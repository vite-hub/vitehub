import type { QueueCapabilities } from "../../src/capabilities.ts"
import type { QueueDefinition, QueueDriver, QueueHandle, QueueTransaction } from "../../src/types.ts"

export interface QueueConformanceBehavior {
  enqueuedAt: boolean
  repeatedKey: "accepted" | "duplicate"
  stableId: boolean
}

export interface QueueConformanceHost {
  name: QueueDriver
  behavior: QueueConformanceBehavior
  capabilities: QueueCapabilities
  setup: (definitions: Record<string, QueueDefinition>) => Promise<void>
  queue: (name: string) => QueueHandle<unknown>
  deliver: () => Promise<void>
  transaction?: <T>(use: (transaction: QueueTransaction) => Promise<T>) => Promise<T>
  teardown: () => Promise<void>
}
