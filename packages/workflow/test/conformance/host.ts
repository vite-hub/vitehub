import type { WorkflowDefinition, WorkflowDuration } from "../../src/index.ts"

export type ConformanceStatus = "queued" | "running" | "waiting" | "paused" | "completed" | "failed" | "cancelled" | "unknown"

export interface ConformanceError {
  code?: string
  message?: string
  name?: string
}

export interface ConformanceCapabilities {
  bufferedEvents: boolean
  concurrency: boolean
  customId: boolean
  pause: boolean
  restart: boolean
  observeWaiting: boolean
  observeQueued: boolean
  nonRetryableMessage?: boolean
  observeRunBody?: boolean
  backoffs: readonly ("constant" | "exponential" | "linear")[]
}

export interface ConformanceRun {
  id: string
  status: ConformanceStatus
  result?: unknown
  error?: ConformanceError
}

export type ConformanceResult<T> = readonly [error: ConformanceError | undefined, data: T | undefined]

export interface ConformanceBatchResult {
  created: { id: string }[]
  errors: { index: number, code: string }[]
}

export interface ConformanceHandle {
  capabilities: Partial<ConformanceCapabilities>
  start: (payload: unknown, options?: { id?: string, delay?: WorkflowDuration | Date }) => Promise<ConformanceResult<ConformanceRun>>
  startBatch: (items: { payload: unknown, id?: string }[]) => Promise<ConformanceResult<ConformanceBatchResult>>
  get: (id: string) => Promise<ConformanceResult<ConformanceRun>>
  sendEvent: (id: string, event: { type: string, payload?: unknown }) => Promise<ConformanceResult<unknown>>
  cancel: (id: string) => Promise<ConformanceResult<unknown>>
  pause: (id: string) => Promise<ConformanceResult<unknown>>
  resume: (id: string) => Promise<ConformanceResult<unknown>>
  restart: (id: string) => Promise<ConformanceResult<ConformanceRun | undefined>>
}

export interface ConformanceClock {
  advance: (ms: number) => Promise<void>
}

export interface ConformanceHost {
  name: string
  capabilities: ConformanceCapabilities
  clock?: ConformanceClock
  setup: (definitions: Record<string, WorkflowDefinition>) => Promise<void>
  workflow: (name: string) => ConformanceHandle
  resetProbe?: () => Promise<void>
  waitFor: (name: string, id: string, statuses: readonly ConformanceStatus[], timeoutMs: number) => Promise<ConformanceRun>
  teardown: () => Promise<void>
}
