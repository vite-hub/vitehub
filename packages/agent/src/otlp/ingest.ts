import type { TraceEvent } from "@vite-hub/runtime"

import { AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE } from "../invocations.ts"
import { agentInvocationsStore } from "../internal/invocation-store.ts"
import { isAgentInvocations } from "../invocations.ts"
import type { AgentInvocationRecord, AgentInvocations, AgentInvocationStore } from "../invocations.ts"
import { agentTelemetryContentPolicy } from "../invocation/telemetry.ts"
import type { AgentTelemetryContentOptions } from "../types.ts"
import { normalizeOtlpSpan, otlpAgentName, otlpConversationId, otlpHarness, otlpSpanKind, type OtlpSpanKind } from "./dialects.ts"
import { parseOtlpTraces, type OtlpParseFailure, type OtlpSpan } from "./parse.ts"

export interface OtlpIngestOptions {
  /** Content categories to keep from the payload. Everything except metadata is dropped by default. */
  content?: AgentTelemetryContentOptions | boolean
  /** Spans accepted in one call. At most 512, which is also the default. */
  maxSpans?: number
}

export type OtlpIngestResult =
  | { acceptedSpans: number, ok: true, rejectedSpans: number, runIds: string[] }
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

function usageRecord(spans: readonly OtlpSpan[], options: AgentTelemetryContentOptions | boolean | undefined) {
  const calls = spans.flatMap((span) => {
    const { attributes, kind } = normalizeOtlpSpan(span, agentTelemetryContentPolicy(options))
    const inputTokens = attributes["gen_ai.usage.input_tokens"]
    const outputTokens = attributes["gen_ai.usage.output_tokens"]
    const cacheReadTokens = attributes["gen_ai.usage.cache_read.input_tokens"]
    if (kind !== "chat" || typeof inputTokens !== "number" || typeof outputTokens !== "number") return []
    return [{
      model: attributes["gen_ai.request.model"],
      usage: { inputTokenDetails: { cacheReadTokens }, inputTokens, outputTokens },
    }]
  })
  return calls.length ? { calls } : undefined
}

function spanObservations(span: OtlpSpan, runId: string, options: AgentTelemetryContentOptions | boolean | undefined, usage?: ReturnType<typeof usageRecord>) {
  const { attributes, kind } = normalizeOtlpSpan(span, agentTelemetryContentPolicy(options))
  const root = kind === "agent" && !span.parentSpanId
  const events = root ? rootEvents : eventsByKind[kind]
  const failed = span.status.code === "error"
  const common = {
    ...attributes,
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
    observation(finishName, span.endTime, "finish", usage ? { "usage.record": usage } : {}),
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
  const runIds: string[] = []
  let acceptedSpans = 0
  for (const [traceId, spanMap] of traces) {
    const spans = [...spanMap.values()]
    const runId = `otlp_${traceId}`
    const root = spans.find(span => !span.parentSpanId && otlpSpanKind(span) === "agent")
    const createdAt = spans.reduce((earliest, span) => span.startTime < earliest ? span.startTime : earliest, spans[0]!.startTime)
    const updatedAt = spans.reduce((latest, span) => span.endTime > latest ? span.endTime : latest, spans[0]!.endTime)
    const agentName = spans.map(otlpAgentName).find(name => name !== undefined)
    const threadId = spans.map(otlpConversationId).find(id => id !== undefined)
    const record: Omit<AgentInvocationRecord, "cursor"> = {
      ...(agentName ? { agentName: agentName.slice(0, 512) } : {}),
      annotations: { "otlp.harness": otlpHarness(spans, agentName) },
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
    const usage = usageRecord(spans, options.content)
    await store.create(record)
    const observations = spans
      .flatMap(span => spanObservations(span, runId, options.content, span === root ? usage : undefined))
      .sort((left, right) => left.timestamp < right.timestamp ? -1 : left.timestamp > right.timestamp ? 1 : 0)
    for (const appendObservation of observations) {
      await store.update(runId, { appendObservation, timestamp: appendObservation.timestamp })
    }
    runIds.push(runId)
    acceptedSpans += spans.length
  }
  return { acceptedSpans, ok: true, rejectedSpans: parsed.rejectedSpans, runIds }
}
