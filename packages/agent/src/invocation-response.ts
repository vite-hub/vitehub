/**
 * Decodes the Agent Invocation list and detail responses that the Vue client and the CLI read from an app.
 * This module must stay small and free of the Agent diagnostic catalog, because the browser client loads it.
 * Each caller passes `fail`, which returns the error for its own surface.
 */

import { isRecord } from "@vite-hub/internal/object"

import type { TraceEventLogEntry } from "@vite-hub/runtime"
import type { AgentInvocationListResult, AgentInvocationRecordStatus, AgentInvocationSummary } from "./invocations.ts"

export interface AgentInvocationDetailResult {
  appendObservations?: boolean
  invocation: AgentInvocationSummary
  observationCursor?: string
  observations: readonly TraceEventLogEntry[]
}

/** The part of a response that is not valid. */
export type InvocationResponseFailure =
  | "detail"
  | "list"
  | "list-cursor"
  | "observation"
  | "observation-cursor"
  | "observation-page"
  | "remaining-statuses"
  | "summary"

export type InvocationResponseFail = (failure: InvocationResponseFailure) => Error

export interface InvocationDetailResponseOptions {
  /** `optional` accepts an observation without `type`. Use it only in a caller that does not read `type`. Default `required`. */
  observationType?: "optional" | "required"
}

export function isInvocationStatus(value: unknown): value is AgentInvocationRecordStatus {
  return value === "pending" || value === "running" || value === "completed" || value === "failed" || value === "cancelled"
}

function isTraceEventType(value: unknown): value is TraceEventLogEntry["type"] {
  return value === "approval" || value === "capability" || value === "error" || value === "lifecycle" || value === "policy" || value === "run"
}

function parseInvocationSummary(value: unknown, fail: InvocationResponseFail): AgentInvocationSummary {
  if (
    !isRecord(value)
    || typeof value.id !== "string"
    || typeof value.createdAt !== "string"
    || typeof value.cursor !== "string"
    || !isInvocationStatus(value.status)
    || typeof value.traceId !== "string"
    || typeof value.updatedAt !== "string"
    || (value.error !== undefined && !isRecord(value.error))
  ) {
    throw fail("summary")
  }
  return {
    ...value,
    createdAt: value.createdAt,
    cursor: value.cursor,
    id: value.id,
    status: value.status,
    traceId: value.traceId,
    updatedAt: value.updatedAt,
  }
}

function parseObservation(value: unknown, fail: InvocationResponseFail, observationType: "optional" | "required"): TraceEventLogEntry {
  if (
    !isRecord(value)
    || typeof value.name !== "string"
    || typeof value.sequence !== "number"
    || typeof value.timestamp !== "string"
  ) {
    throw fail("observation")
  }
  const entry = { ...value, name: value.name, sequence: value.sequence, timestamp: value.timestamp }
  if (isTraceEventType(value.type)) return { ...entry, type: value.type }
  if (value.type !== undefined || observationType === "required") throw fail("observation")
  return untypedObservation(entry)
}

function untypedObservation(entry: Omit<TraceEventLogEntry, "type">): TraceEventLogEntry {
  // SAFETY: Only a caller that passes `observationType: "optional"` gets this value, and that caller does not read `type`.
  return entry as TraceEventLogEntry
}

export function parseInvocationListResponse(value: unknown, fail: InvocationResponseFail): AgentInvocationListResult {
  if (!isRecord(value) || !Array.isArray(value.invocations)) throw fail("list")
  if (value.cursor !== undefined && typeof value.cursor !== "string") throw fail("list-cursor")
  if (value.remainingStatuses !== undefined && (!Array.isArray(value.remainingStatuses) || !value.remainingStatuses.every(isInvocationStatus))) {
    throw fail("remaining-statuses")
  }
  return {
    ...(typeof value.cursor === "string" ? { cursor: value.cursor } : {}),
    invocations: value.invocations.map(invocation => parseInvocationSummary(invocation, fail)),
    ...(Array.isArray(value.remainingStatuses) ? { remainingStatuses: value.remainingStatuses.filter(isInvocationStatus) } : {}),
  }
}

export function parseInvocationDetailResponse(value: unknown, fail: InvocationResponseFail, options: InvocationDetailResponseOptions = {}): AgentInvocationDetailResult {
  if (!isRecord(value) || !Array.isArray(value.observations)) throw fail("detail")
  const observations = value.observations.map(observation => parseObservation(observation, fail, options.observationType ?? "required"))
  if (value.appendObservations !== undefined && typeof value.appendObservations !== "boolean") throw fail("observation-page")
  const observationCursor = value.observationCursor
  if (observationCursor !== undefined && typeof observationCursor !== "string") throw fail("observation-cursor")
  const result: AgentInvocationDetailResult = {
    invocation: parseInvocationSummary(value.invocation, fail),
    observations,
  }
  if (value.appendObservations === true) result.appendObservations = true
  if (observationCursor !== undefined) result.observationCursor = observationCursor
  return result
}
