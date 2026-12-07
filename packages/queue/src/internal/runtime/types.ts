import type { QueueDriverOptions, ResolvedQueueOptions } from "../../types.ts"

interface QueueDevelopmentOptions {
  defaultDatabase?: boolean
  development?: boolean
}

export type QueueRuntimeOptions = ResolvedQueueOptions & QueueDevelopmentOptions
export type QueueRuntimeDriverOptions = QueueDriverOptions & QueueDevelopmentOptions
