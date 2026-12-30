/*
 * Validates Invocation records and summaries at the SQL storage boundary.
 * Legacy JSON can omit native Error messages and undefined public payload values.
 */
import { isRecord } from "@vite-hub/internal/object"
import { normalizeRuntimeDiagnosticError } from "@vite-hub/runtime"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"

import { agentDiagnostics } from "../runtime-diagnostics.ts"

import type {
  AgentInvocationAnnotationValue,
  AgentInvocationObservationOptions,
  AgentInvocationRecord,
  AgentInvocationRecordStatus,
  AgentInvocationStoreCreateInput,
  AgentInvocationSummary,
  AgentInvocationWorkflowBinding,
} from "../invocations.ts"
import type { AgentInvocationUsage, AgentUsageCost } from "../usage-summary.ts"
import type { RuntimeDiagnosticError, TraceEventLogEntry, TraceEventPayload } from "@vite-hub/runtime"

type TraceActivityContext = NonNullable<TraceEventLogEntry["activity"]>
type TraceContext = NonNullable<TraceEventLogEntry["trace"]>
type TraceEventType = TraceEventLogEntry["type"]

function isNumber(value: unknown): value is number {
  return typeof value === "number" && !Number.isNaN(value)
}

function isStringOrNumber(value: unknown): value is number | string {
  return typeof value === "string" || isNumber(value)
}

function isInvocationStatus(value: unknown): value is AgentInvocationRecordStatus {
  return value === "pending" || value === "running" || value === "completed" || value === "failed" || value === "cancelled"
}

function isTraceEventType(value: unknown): value is TraceEventType {
  return value === "approval" || value === "capability" || value === "error" || value === "lifecycle" || value === "policy" || value === "run"
}

function isAnnotationValue(value: unknown): value is AgentInvocationAnnotationValue {
  return value === null || typeof value === "boolean" || isNumber(value) || typeof value === "string"
}

function isAnnotationDictionary(value: unknown): value is Record<string, AgentInvocationAnnotationValue> {
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  for (let index = 0; index < keys.length; index++) {
    if (!isAnnotationValue(value[keys[index]!])) return false
  }
  return true
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return
  for (let index = 0; index < value.length; index++) {
    if (typeof value[index] !== "string") return
  }
  // SAFETY: Every element of the array was verified to be a string above.
  return value as string[]
}

function parseWorkflowBinding(value: unknown): AgentInvocationWorkflowBinding | undefined {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.provider !== "string") return
  if (value.id !== undefined && typeof value.id !== "string") return
  return value.id === undefined
    ? { name: value.name, provider: value.provider }
    : { id: value.id, name: value.name, provider: value.provider }
}

function parseObservationLimits(value: unknown): Required<AgentInvocationObservationOptions> | undefined {
  if (
    !isRecord(value)
    || !isNumber(value.flushTimeoutMs)
    || !isNumber(value.maxBytes)
    || !isNumber(value.maxCount)
    || !isNumber(value.maxStringLength)
  ) return
  return {
    flushTimeoutMs: value.flushTimeoutMs,
    maxBytes: value.maxBytes,
    maxCount: value.maxCount,
    maxStringLength: value.maxStringLength,
  }
}

function parseRuntimeDiagnosticError(value: unknown): RuntimeDiagnosticError | undefined {
  if (!isRecord(value)) return
  let message: string
  if (value.message === undefined) message = "Unknown error"
  else if (typeof value.message === "string") message = value.message
  else return

  const output: RuntimeDiagnosticError = { message }

  if (value.cause !== undefined) {
    const cause = parseRuntimeDiagnosticError(value.cause)
    if (!cause) return
    output.cause = cause
  }
  if (value.code !== undefined) {
    if (!isStringOrNumber(value.code)) return
    output.code = value.code
  }
  if (value.details !== undefined) {
    if (!isRecord(value.details)) return
    output.details = value.details
  }
  if (value.docs !== undefined) {
    if (typeof value.docs !== "string") return
    output.docs = value.docs
  }
  if (value.errors !== undefined) {
    if (!Array.isArray(value.errors)) return
    const errors: RuntimeDiagnosticError[] = []
    for (let index = 0; index < value.errors.length; index++) {
      const child = parseRuntimeDiagnosticError(value.errors[index])
      if (!child) return
      errors.push(child)
    }
    output.errors = errors
  }
  if (value.fix !== undefined) {
    if (typeof value.fix !== "string") return
    output.fix = value.fix
  }
  if (value.name !== undefined) {
    if (typeof value.name !== "string") return
    output.name = value.name
  }
  if (value.requestId !== undefined) {
    if (typeof value.requestId !== "string") return
    output.requestId = value.requestId
  }
  if (value.sources !== undefined) {
    const sources = parseStringArray(value.sources)
    if (!sources) return
    output.sources = sources
  }
  if (value.stack !== undefined) {
    if (typeof value.stack !== "string") return
    output.stack = value.stack
  }
  if (value.status !== undefined) {
    if (!isStringOrNumber(value.status)) return
    output.status = value.status
  }
  if (value.statusCode !== undefined) {
    if (!isStringOrNumber(value.statusCode)) return
    output.statusCode = value.statusCode
  }
  return output
}

function parseTraceContext(value: unknown): TraceContext | undefined {
  if (!isRecord(value) || typeof value.id !== "string") return
  if (value.parentId !== undefined && typeof value.parentId !== "string") return
  if (value.sampled !== undefined && typeof value.sampled !== "boolean") return
  const output: TraceContext = { id: value.id }
  if (value.parentId !== undefined) output.parentId = value.parentId
  if (value.sampled !== undefined) output.sampled = value.sampled
  return output
}

function parseTraceActivityContext(value: unknown): TraceActivityContext | undefined {
  if (!isRecord(value)) return
  const { owner, phase } = value
  if (owner !== "agent" && owner !== "vitehub") return
  if (phase !== "delivery" && phase !== "execution" && phase !== "setup" && phase !== "teardown") return
  return { owner, phase }
}

function parseTraceEventPayload(value: unknown): TraceEventPayload | undefined {
  if (!isRecord(value)) return
  const { visibility } = value
  if (visibility === "public") return { value: value.value, visibility: "public" }
  if (visibility === "summary") {
    if (typeof value.summary !== "string") return
    return { summary: value.summary, visibility: "summary" }
  }
  if (visibility === "redacted") return { visibility: "redacted" }
  if (visibility === "private") return { visibility: "private" }
}

function parseTraceEventLogEntry(value: unknown): TraceEventLogEntry | undefined {
  if (
    !isRecord(value)
    || typeof value.name !== "string"
    || !isNumber(value.sequence)
    || typeof value.timestamp !== "string"
    || !isTraceEventType(value.type)
  ) return

  const output: TraceEventLogEntry = {
    name: value.name,
    sequence: value.sequence,
    timestamp: value.timestamp,
    type: value.type,
  }

  if (value.activity !== undefined) {
    const activity = parseTraceActivityContext(value.activity)
    if (!activity) return
    output.activity = activity
  }
  if (value.attributes !== undefined) {
    if (!isRecord(value.attributes)) return
    output.attributes = value.attributes
  }
  if (value.payload !== undefined) {
    const payload = parseTraceEventPayload(value.payload)
    if (!payload) return
    output.payload = payload
  }
  if (value.trace !== undefined) {
    const trace = parseTraceContext(value.trace)
    if (!trace) return
    output.trace = trace
  }
  return output
}

function parseUsageCost(value: unknown): AgentUsageCost | undefined {
  if (
    !isRecord(value)
    || typeof value.display !== "string"
    || typeof value.estimated !== "boolean"
    || typeof value.source !== "string"
    || typeof value.usd !== "string"
  ) return
  return {
    display: value.display,
    estimated: value.estimated,
    source: value.source,
    usd: value.usd,
  }
}

function parseInvocationUsage(value: unknown): AgentInvocationUsage | undefined {
  if (!isRecord(value)) return
  const output: AgentInvocationUsage = {}
  if (value.cacheWriteTokens !== undefined) {
    if (!isNumber(value.cacheWriteTokens)) return
    output.cacheWriteTokens = value.cacheWriteTokens
  }
  if (value.cachedInputTokens !== undefined) {
    if (!isNumber(value.cachedInputTokens)) return
    output.cachedInputTokens = value.cachedInputTokens
  }
  if (value.calls !== undefined) {
    if (!Array.isArray(value.calls)) return
    const calls: AgentInvocationUsage[] = []
    for (let index = 0; index < value.calls.length; index++) {
      const child = parseInvocationUsage(value.calls[index])
      if (!child) return
      calls.push(child)
    }
    output.calls = calls
  }
  if (value.cost !== undefined) {
    const cost = parseUsageCost(value.cost)
    if (!cost) return
    output.cost = cost
  }
  if (value.inputTokens !== undefined) {
    if (!isNumber(value.inputTokens)) return
    output.inputTokens = value.inputTokens
  }
  if (value.model !== undefined) {
    if (typeof value.model !== "string") return
    output.model = value.model
  }
  if (value.outputTokens !== undefined) {
    if (!isNumber(value.outputTokens)) return
    output.outputTokens = value.outputTokens
  }
  if (value.reasoningTokens !== undefined) {
    if (!isNumber(value.reasoningTokens)) return
    output.reasoningTokens = value.reasoningTokens
  }
  if (value.totalTokens !== undefined) {
    if (!isNumber(value.totalTokens)) return
    output.totalTokens = value.totalTokens
  }
  return output
}

function parseSummaryBase(value: Record<string, unknown>): Omit<AgentInvocationRecord, "cursor" | "observations"> | undefined {
  if (
    typeof value.createdAt !== "string"
    || typeof value.id !== "string"
    || !isInvocationStatus(value.status)
    || typeof value.traceId !== "string"
    || typeof value.updatedAt !== "string"
  ) return

  const output: Omit<AgentInvocationRecord, "cursor" | "observations"> = {
    createdAt: value.createdAt,
    id: value.id,
    status: value.status,
    traceId: value.traceId,
    updatedAt: value.updatedAt,
  }

  if (value.agentName !== undefined) {
    if (typeof value.agentName !== "string") return
    output.agentName = value.agentName
  }
  if (value.annotations !== undefined) {
    if (!isAnnotationDictionary(value.annotations)) return
    output.annotations = value.annotations
  }
  if (value.authUserId !== undefined) {
    if (typeof value.authUserId !== "string") return
    output.authUserId = value.authUserId
  }
  if (value.cancelNotEnforcedBy !== undefined) {
    if (typeof value.cancelNotEnforcedBy !== "string") return
    output.cancelNotEnforcedBy = value.cancelNotEnforcedBy
  }
  if (value.cancelRequestedAt !== undefined) {
    if (typeof value.cancelRequestedAt !== "string") return
    output.cancelRequestedAt = value.cancelRequestedAt
  }
  if (value.cancelWarningOwnerId !== undefined) {
    if (typeof value.cancelWarningOwnerId !== "string") return
    output.cancelWarningOwnerId = value.cancelWarningOwnerId
  }
  if (value.cancelWarningPending !== undefined) {
    if (typeof value.cancelWarningPending !== "boolean") return
    output.cancelWarningPending = value.cancelWarningPending
  }
  if (value.cancelledAt !== undefined) {
    if (typeof value.cancelledAt !== "string") return
    output.cancelledAt = value.cancelledAt
  }
  if (value.capabilityIds !== undefined) {
    const capabilityIds = parseStringArray(value.capabilityIds)
    if (!capabilityIds) return
    output.capabilityIds = capabilityIds
  }
  if (value.channelId !== undefined) {
    if (typeof value.channelId !== "string") return
    output.channelId = value.channelId
  }
  if (value.completedAt !== undefined) {
    if (typeof value.completedAt !== "string") return
    output.completedAt = value.completedAt
  }
  if (value.error !== undefined) {
    const error = parseRuntimeDiagnosticError(value.error)
    if (!error) return
    output.error = error
  }
  if (value.executionMode !== undefined) {
    if (value.executionMode !== "inline" && value.executionMode !== "workflow") return
    output.executionMode = value.executionMode
  }
  if (value.failedAt !== undefined) {
    if (typeof value.failedAt !== "string") return
    output.failedAt = value.failedAt
  }
  if (value.observationLimits !== undefined) {
    const limits = parseObservationLimits(value.observationLimits)
    if (!limits) return
    output.observationLimits = limits
  }
  if (value.observationsTruncated !== undefined) {
    if (typeof value.observationsTruncated !== "boolean") return
    output.observationsTruncated = value.observationsTruncated
  }
  if (value.origin !== undefined) {
    if (typeof value.origin !== "string") return
    output.origin = value.origin
  }
  if (value.retryPending !== undefined) {
    if (typeof value.retryPending !== "boolean") return
    output.retryPending = value.retryPending
  }
  if (value.startedAt !== undefined) {
    if (typeof value.startedAt !== "string") return
    output.startedAt = value.startedAt
  }
  if (value.threadId !== undefined) {
    if (typeof value.threadId !== "string") return
    output.threadId = value.threadId
  }
  if (value.title !== undefined) {
    if (typeof value.title !== "string") return
    output.title = value.title
  }
  if (value.titleSequence !== undefined) {
    if (!isNumber(value.titleSequence)) return
    output.titleSequence = value.titleSequence
  }
  if (value.workflow !== undefined) {
    const workflow = parseWorkflowBinding(value.workflow)
    if (!workflow) return
    output.workflow = workflow
  }
  return output
}

function parseStoredRecordShape(value: unknown): AgentInvocationStoreCreateInput | undefined {
  if (!isRecord(value) || !Array.isArray(value.observations)) return
  const base = parseSummaryBase(value)
  if (!base) return
  const rawObservations = value.observations
  const observations: TraceEventLogEntry[] = []
  for (let index = 0; index < rawObservations.length; index++) {
    const entry = parseTraceEventLogEntry(rawObservations[index])
    if (!entry) return
    observations.push(entry)
  }
  return { ...base, observations }
}

function parseStoredSummaryShape(value: unknown): Omit<AgentInvocationSummary, "cursor"> | undefined {
  if (!isRecord(value)) return
  const base = parseSummaryBase(value)
  if (!base) return
  const output: Omit<AgentInvocationSummary, "cursor"> = base
  if (value.inputTokens !== undefined) {
    if (!isNumber(value.inputTokens)) return
    output.inputTokens = value.inputTokens
  }
  if (value.usage !== undefined) {
    const usage = parseInvocationUsage(value.usage)
    if (!usage) return
    output.usage = usage
  }
  if (value.usageIncomplete !== undefined) {
    if (typeof value.usageIncomplete !== "boolean") return
    output.usageIncomplete = value.usageIncomplete
  }
  return output
}

function serializableDiagnostic(error: RuntimeDiagnosticError): RuntimeDiagnosticError {
  if (isNativeError(error)) return { ...error, ...normalizeRuntimeDiagnosticError(error) }
  const { cause, errors, message } = error
  return {
    ...error,
    message,
    ...(cause === undefined ? {} : { cause: serializableDiagnostic(cause) }),
    ...(errors === undefined ? {} : { errors: errors.map(serializableDiagnostic) }),
  }
}

export function serializeStoredAgentInvocation(input: Omit<AgentInvocationSummary, "cursor">): string {
  const stored = input.error === undefined ? input : { ...input, error: serializableDiagnostic(input.error) }
  return JSON.stringify(stored, (_key, item: unknown) => typeof item === "bigint" ? String(item) : item)
}

function parseStoredJson(raw: string, store: string, field: string): unknown {
  try {
    return JSON.parse(raw)
  }
  catch {
    throw agentDiagnostics.AGENT_INVOCATION_STORED_ROW_INVALID({ store, field, problem: "is not valid JSON" })
  }
}

export function parseStoredAgentInvocationRecord(raw: string, sequence: unknown, store: string): AgentInvocationRecord {
  const stored = parseStoredRecordShape(parseStoredJson(raw, store, "record"))
  if (!stored) {
    throw agentDiagnostics.AGENT_INVOCATION_STORED_ROW_INVALID({ store, field: "record", problem: "has an invalid shape" })
  }
  return { ...stored, cursor: String(sequence) }
}

export function parseStoredAgentInvocationSummary(raw: string, sequence: unknown, store: string): AgentInvocationSummary {
  const summary = parseStoredSummaryShape(parseStoredJson(raw, store, "summary"))
  if (!summary) {
    throw agentDiagnostics.AGENT_INVOCATION_STORED_ROW_INVALID({ store, field: "summary", problem: "has an invalid shape" })
  }
  return { ...summary, cursor: String(sequence) }
}

export function storedRecord(record: AgentInvocationRecord): Omit<AgentInvocationRecord, "cursor"> {
  const { cursor: _cursor, ...stored } = record
  return stored
}
