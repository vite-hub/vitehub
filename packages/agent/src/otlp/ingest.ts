import { mapWithLimit } from "@vite-hub/internal/concurrency"
import type { TraceEvent } from "@vite-hub/runtime"

import { AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE } from "../invocations.ts"
import { agentInvocationsStore } from "../internal/invocation-store.ts"
import { isAgentInvocations } from "../invocations.ts"
import type { AgentInvocationRecord, AgentInvocations, AgentInvocationStore } from "../invocations.ts"
import { agentTelemetryContentPolicy } from "../invocation/telemetry.ts"
import type { AgentTelemetryContentOptions } from "../types.ts"
import { normalizeOtlpSpan, otlpAgentName, otlpConversationId, otlpHarness, otlpModelUsage, otlpSpanKind, type OtlpSpanKind } from "./dialects.ts"
import { parseOtlpTraces, type OtlpParseFailure, type OtlpSpan } from "./parse.ts"

export interface OtlpIngestOptions {
  /** Content categories to keep from the payload. Everything except metadata is dropped by default. */
  content?: AgentTelemetryContentOptions | boolean
  /** Spans accepted in one call. At most 512, which is also the default. */
  maxSpans?: number
}

export type OtlpIngestResult =
  | { acceptedSpans: number, addedRuns: number, addedSpans: number, ok: true, rejectedSpans: number, runIds: string[] }
  | { code: OtlpParseFailure, message: string, ok: false }

interface SpanEvents {
  finish: Pick<TraceEvent, "name" | "type">
  start: Pick<TraceEvent, "name" | "type">
}

const eventsByKind: Record<OtlpSpanKind, SpanEvents> = {
  agent: { finish: { name: "agent.subagent.finish", type: "run" }, start: { name: "agent.subagent.start", type: "run" } },
  approval: { finish: { name: "agent.approval.decision", type: "approval" }, start: { name: "agent.approval.request", type: "approval" } },
  chat: { finish: { name: "agent.model.call.finish", type: "run" }, start: { name: "agent.model.call.start", type: "run" } },
  other: { finish: { name: "agent.step.finish", type: "run" }, start: { name: "agent.step.start", type: "run" } },
  tool: { finish: { name: "agent.tool.finish", type: "run" }, start: { name: "agent.tool.start", type: "run" } },
}

const rootEvents: SpanEvents = {
  finish: { name: "agent.invocation.finish", type: "run" },
  start: { name: "agent.invocation.start", type: "run" },
}

function spanObservations(span: OtlpSpan, runId: string, options: AgentTelemetryContentOptions | boolean | undefined) {
  const { attributes, kind } = normalizeOtlpSpan(span, agentTelemetryContentPolicy(options))
  const root = kind === "agent" && !span.parentSpanId
  const events = root ? rootEvents : eventsByKind[kind]
  const failed = span.status.code === "error"
  const usage = kind === "chat" ? otlpModelUsage(attributes) : undefined
  const rootName = root && otlpAgentName(span)
  const common = {
    ...attributes,
    ...(rootName ? { "gen_ai.agent.name": rootName } : {}),
    "agent.invocation.id": runId,
    "agent.run.id": runId,
    ...(root ? {} : { "step.id": span.spanId }),
  }
  const observation = (event: Pick<TraceEvent, "name" | "type">, timestamp: string, identity: string, extra: Record<string, unknown> = {}) => ({
    attributes: { ...common, ...extra, [AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]: `otlp:${span.spanId}:${identity}` },
    name: event.name,
    timestamp,
    trace: { id: span.traceId },
    type: event.type,
  })
  const finishName = failed && kind !== "approval"
    ? { name: root ? "agent.invocation.error" : events.finish.name.replace(/\.finish$/, ".error"), type: events.finish.type }
    : events.finish
  return [
    observation(events.start, span.startTime, "start"),
    observation(finishName, span.endTime, "finish", {
      ...(usage ? { "usage.record": usage } : {}),
      ...(root && failed ? { "usage.partial": true } : {}),
    }),
  ]
}

/** Writes the spans of an OTLP/JSON payload as runs in a store or in the store of an Agent journal. */
export async function ingestOtlpTraces(
  target: AgentInvocationStore | AgentInvocations,
  payload: unknown,
  options: OtlpIngestOptions = {},
): Promise<OtlpIngestResult> {
  const store = isAgentInvocations(target) ? agentInvocationsStore(target) : target
  const parsed = parseOtlpTraces(payload, options)
  if (!parsed.ok) return parsed
  const traces = new Map<string, Map<string, OtlpSpan>>()
  for (const span of parsed.spans) {
    const spans = traces.get(span.traceId) ?? new Map<string, OtlpSpan>()
    spans.set(span.spanId, span)
    traces.set(span.traceId, spans)
  }
  const ingested = await mapWithLimit([...traces.entries()], 8, async ([traceId, spanMap]) => {
    const spans = [...spanMap.values()]
    const runId = `otlp_${traceId}`
    const root = spans.find(span => !span.parentSpanId && otlpSpanKind(span) === "agent")
    const createdAt = spans.reduce((earliest, span) => span.startTime < earliest ? span.startTime : earliest, spans[0]!.startTime)
    const updatedAt = spans.reduce((latest, span) => span.endTime > latest ? span.endTime : latest, spans[0]!.endTime)
    const agentName = (root && otlpAgentName(root)) ?? spans.map(otlpAgentName).find(name => name !== undefined)
    const threadId = spans.map(otlpConversationId).find(id => id !== undefined)
    const harness = otlpHarness(spans, agentName)
    const record: Omit<AgentInvocationRecord, "cursor"> = {
      ...(agentName ? { agentName } : {}),
      annotations: { "otlp.harness": harness },
      completedAt: updatedAt,
      createdAt,
      id: runId,
      observations: [],
      origin: "otlp",
      startedAt: createdAt,
      status: root?.status.code === "error" ? "failed" : "completed",
      ...(threadId ? { threadId: threadId.slice(0, 512) } : {}),
      traceId,
      updatedAt,
    }
    const creation = await store.create(record)
    const existing = new Set(creation.record.observations.map(item => item.attributes?.[AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]))
    const observations = spans
      .flatMap(span => spanObservations(span, runId, options.content))
      .sort((left, right) => left.timestamp < right.timestamp ? -1 : left.timestamp > right.timestamp ? 1 : 0)
    const batched = await store.update(runId, { appendObservations: observations, otlpAgentName: agentName, otlpHarness: harness, timestamp: updatedAt })
    const batchedIds = new Set(batched?.observations.map(item => item.attributes?.[AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]))
    let traceAddedSpans = 0
    for (const appendObservation of observations) {
      const identity = appendObservation.attributes[AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]
      const updated = batchedIds.has(identity) || await store.update(runId, { appendObservation, otlpAgentName: agentName, otlpHarness: harness, timestamp: appendObservation.timestamp })
      if (updated && !existing.has(identity) && identity.endsWith(":finish")) traceAddedSpans += 1
    }
    return {
      acceptedSpans: spans.length,
      addedRuns: creation.created ? 1 : 0,
      addedSpans: traceAddedSpans,
      runId,
    }
  })
  const runIds: string[] = []
  let acceptedSpans = 0
  let addedRuns = 0
  let addedSpans = 0
  for (const item of ingested) {
    runIds.push(item.runId)
    acceptedSpans += item.acceptedSpans
    addedRuns += item.addedRuns
    addedSpans += item.addedSpans
  }
  return { acceptedSpans, addedRuns, addedSpans, ok: true, rejectedSpans: parsed.rejectedSpans, runIds }
}
