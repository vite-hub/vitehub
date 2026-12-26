/*
 * Validates Invocation records and summaries at the SQL storage boundary.
 * Legacy JSON can omit native Error messages and undefined public payload values.
 */
import { normalizeRuntimeDiagnosticError } from "@vite-hub/runtime"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"
import * as v from "valibot"

import { agentDiagnostics } from "../runtime-diagnostics.ts"

import type { AgentInvocationRecord, AgentInvocationStoreCreateInput, AgentInvocationSummary } from "../invocations.ts"
import type { AgentInvocationUsage } from "../usage.ts"
import type { RuntimeDiagnosticError } from "@vite-hub/runtime"

const invocationStatusSchema = v.picklist(["pending", "running", "completed", "failed", "cancelled"])

const workflowBindingSchema = v.object({
  id: v.optional(v.string()),
  name: v.string(),
  provider: v.string(),
})

const annotationValueSchema = v.nullable(v.union([v.boolean(), v.number(), v.string()]))

function dictionarySchema<Value>(schema: v.GenericSchema<Value>) {
  return v.custom<Record<string, Value>>(input => typeof input === "object" && input !== null
    && !Array.isArray(input) && Object.values(input).every(value => v.is(schema, value)))
}

const observationLimitsSchema = v.object({
  flushTimeoutMs: v.number(),
  maxBytes: v.number(),
  maxCount: v.number(),
  maxStringLength: v.number(),
})

const runtimeDiagnosticErrorSchema: v.GenericSchema<unknown, RuntimeDiagnosticError> = v.lazy(() => v.object({
  cause: v.optional(runtimeDiagnosticErrorSchema),
  code: v.optional(v.union([v.number(), v.string()])),
  details: v.optional(dictionarySchema(v.unknown())),
  docs: v.optional(v.string()),
  errors: v.optional(v.array(runtimeDiagnosticErrorSchema)),
  fix: v.optional(v.string()),
  message: v.optional(v.string(), "Unknown error"),
  name: v.optional(v.string()),
  requestId: v.optional(v.string()),
  sources: v.optional(v.array(v.string())),
  stack: v.optional(v.string()),
  status: v.optional(v.union([v.number(), v.string()])),
  statusCode: v.optional(v.union([v.number(), v.string()])),
}))

const traceContextSchema = v.object({
  id: v.string(),
  parentId: v.optional(v.string()),
  sampled: v.optional(v.boolean()),
})

const traceActivityContextSchema = v.object({
  owner: v.picklist(["agent", "vitehub"]),
  phase: v.picklist(["delivery", "execution", "setup", "teardown"]),
})

const traceEventPayloadSchema = v.pipe(v.variant("visibility", [
  v.object({ value: v.optional(v.unknown()), visibility: v.literal("public") }),
  v.object({ summary: v.string(), visibility: v.literal("summary") }),
  v.object({ visibility: v.literal("redacted") }),
  v.object({ visibility: v.literal("private") }),
]), v.transform(payload => payload.visibility === "public"
  ? { value: payload.value, visibility: payload.visibility }
  : payload))

const traceEventLogEntrySchema = v.object({
  activity: v.optional(traceActivityContextSchema),
  attributes: v.optional(dictionarySchema(v.unknown())),
  name: v.string(),
  payload: v.optional(traceEventPayloadSchema),
  sequence: v.number(),
  timestamp: v.string(),
  trace: v.optional(traceContextSchema),
  type: v.picklist(["approval", "capability", "error", "lifecycle", "policy", "run"]),
})

const storedSummaryEntries = {
  agentName: v.optional(v.string()),
  annotations: v.optional(dictionarySchema(annotationValueSchema)),
  authUserId: v.optional(v.string()),
  cancelNotEnforcedBy: v.optional(v.string()),
  cancelRequestedAt: v.optional(v.string()),
  cancelWarningOwnerId: v.optional(v.string()),
  cancelWarningPending: v.optional(v.boolean()),
  cancelledAt: v.optional(v.string()),
  capabilityIds: v.optional(v.array(v.string())),
  channelId: v.optional(v.string()),
  completedAt: v.optional(v.string()),
  createdAt: v.string(),
  error: v.optional(runtimeDiagnosticErrorSchema),
  executionMode: v.optional(v.picklist(["inline", "workflow"])),
  failedAt: v.optional(v.string()),
  id: v.string(),
  observationLimits: v.optional(observationLimitsSchema),
  observationsTruncated: v.optional(v.boolean()),
  origin: v.optional(v.string()),
  retryPending: v.optional(v.boolean()),
  startedAt: v.optional(v.string()),
  status: invocationStatusSchema,
  threadId: v.optional(v.string()),
  title: v.optional(v.string()),
  titleSequence: v.optional(v.number()),
  traceId: v.string(),
  updatedAt: v.string(),
  workflow: v.optional(workflowBindingSchema),
}

const usageCostSchema = v.object({
  display: v.string(),
  estimated: v.boolean(),
  source: v.string(),
  usd: v.string(),
})

const invocationUsageSchema: v.GenericSchema<unknown, AgentInvocationUsage> = v.lazy(() => v.object({
  cacheWriteTokens: v.optional(v.number()),
  cachedInputTokens: v.optional(v.number()),
  calls: v.optional(v.array(invocationUsageSchema)),
  cost: v.optional(usageCostSchema),
  inputTokens: v.optional(v.number()),
  model: v.optional(v.string()),
  outputTokens: v.optional(v.number()),
  reasoningTokens: v.optional(v.number()),
  totalTokens: v.optional(v.number()),
}))

const storedSummarySchema = v.object({
  ...storedSummaryEntries,
  inputTokens: v.optional(v.number()),
  usage: v.optional(invocationUsageSchema),
  usageIncomplete: v.optional(v.boolean()),
})

const storedRecordSchema = v.object({
  ...storedSummaryEntries,
  observations: v.array(traceEventLogEntrySchema),
})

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
  const parsed = v.safeParse(storedRecordSchema, parseStoredJson(raw, store, "record"))
  if (!parsed.success) {
    throw agentDiagnostics.AGENT_INVOCATION_STORED_ROW_INVALID({ store, field: "record", problem: "has an invalid shape" })
  }
  const stored: AgentInvocationStoreCreateInput = parsed.output
  return { ...stored, cursor: String(sequence) }
}

export function parseStoredAgentInvocationSummary(raw: string, sequence: unknown, store: string): AgentInvocationSummary {
  const parsed = v.safeParse(storedSummarySchema, parseStoredJson(raw, store, "summary"))
  if (!parsed.success) {
    throw agentDiagnostics.AGENT_INVOCATION_STORED_ROW_INVALID({ store, field: "summary", problem: "has an invalid shape" })
  }
  return { ...parsed.output, cursor: String(sequence) }
}

export function storedRecord(record: AgentInvocationRecord): Omit<AgentInvocationRecord, "cursor"> {
  const { cursor: _cursor, ...stored } = record
  return stored
}
