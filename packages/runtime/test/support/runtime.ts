import { onTestFinished, vi } from "vitest"

import {
  createExecutionContext,
  createTraceEventLog,
  type ExecutionBudgetOptions,
  type TraceEvent,
  type TraceEventLogEntry,
} from "../../src/index.ts"
import { createExecutionBudget } from "../../src/internal/execution-budget.ts"

export const privatePayload = {
  attributes: { "vitehub.payload.visibility": "private" },
  payload: { visibility: "private" },
}

export function executionContext<T extends Record<string, unknown> = Record<string, never>>(overrides?: T) {
  return createExecutionContext({
    memo: vi.fn(),
    runtime: "vite",
    waitUntil: vi.fn(),
    ...overrides,
  })
}

export function createTrackedBudget(options?: ExecutionBudgetOptions) {
  const budget = createExecutionBudget(options)
  onTestFinished(() => {
    budget.dispose()
  })
  return budget
}

export async function appendRunEvents(
  log: ReturnType<typeof createTraceEventLog>,
  trace: { id: string, parentId?: string },
  events: Array<{ attributes?: Record<string, unknown>, name: string, timestamp?: string, type?: TraceEvent["type"] }>,
): Promise<void> {
  for (const event of events) {
    await log.append({ type: "run", ...event, trace })
  }
}

export async function runEventLog(
  events: Array<{ attributes?: Record<string, unknown>, name: string, timestamp?: string, type?: TraceEvent["type"] }>,
  options: { content?: "content" | "metadata", trace?: { id: string, parentId?: string } } = {},
) {
  const log = createTraceEventLog(options.content ? { content: options.content } : undefined)
  await appendRunEvents(log, options.trace ?? { id: "run-1" }, events)
  return log
}

export function appendPublic(log: ReturnType<typeof createTraceEventLog>, value: unknown) {
  return log.append({
    name: "custom.event",
    payload: { value, visibility: "public" },
    type: "lifecycle",
  })
}

export function bulkRunEvents(
  count: number,
  customize: (index: number) => Partial<TraceEventLogEntry> = () => ({}),
  runId = "run-1",
  traceId = runId,
  sequenceOffset = 0,
): TraceEventLogEntry[] {
  return Array.from({ length: count }, (_, index) => {
    const custom = customize(index)
    return {
      name: "agent.message",
      sequence: sequenceOffset + index + 1,
      timestamp: new Date(sequenceOffset + index).toISOString(),
      trace: { id: traceId },
      type: "run" as const,
      ...custom,
      attributes: { "agent.run.id": runId, ...custom.attributes },
    }
  })
}

export function createWasmModule(): object {
  const WebAssemblyModule = (globalThis as typeof globalThis & {
    WebAssembly: { Module: new (bytes: Uint8Array) => object }
  }).WebAssembly.Module
  return new WebAssemblyModule(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
}

export function createSharedWasmMemory(): { buffer: ArrayBufferLike } {
  const WebAssemblyMemory = (globalThis as typeof globalThis & {
    WebAssembly: {
      Memory: new (descriptor: { initial: number, maximum: number, shared: boolean }) => { buffer: ArrayBufferLike }
    }
  }).WebAssembly.Memory
  return new WebAssemblyMemory({ initial: 1, maximum: 1, shared: true })
}

export function serializedResponseRecord(
  data: string,
  options: {
    headers?: ReadonlyArray<readonly [string, string]>
    isNull?: boolean
    mediaType?: string
    status?: number
    statusText?: string
  } = {},
) {
  return {
    body: {
      data,
      encoding: "base64" as const,
      ...(options.isNull === undefined ? {} : { isNull: options.isNull }),
      mediaType: options.mediaType ?? "text/plain",
    },
    headers: options.headers ?? [],
    status: options.status ?? 200,
    statusText: options.statusText ?? "",
  }
}
