/**
 * Reads the spans of one Agent Invocation from its observations and sums them into one summary line.
 * The Console, the CLI and MCP share it, so a native run and an ingested OTLP run read the same way.
 */
import { isTraceContentAttributeKey } from "@vite-hub/runtime/internal/trace"
import type { TraceEventLogEntry } from "@vite-hub/runtime"

import { invocationUsage } from "./usage.ts"
import type { AgentInvocationRecord, AgentInvocationSummary } from "./invocations.ts"

export type AgentTraceSpanKind = "agent" | "approval" | "chat" | "other" | "tool"

export interface AgentTraceSpan {
  /** Only with `content: true`: the attributes that carry prompts, messages, tool input and output. */
  content?: Record<string, unknown>
  durationMs?: number
  id: string
  inputTokens?: number
  kind: AgentTraceSpanKind
  model?: string
  name: string
  outputTokens?: number
  parentId?: string
  startedAt: string
  status: "cancelled" | "error" | "ok" | "running"
  tool?: string
}

export interface AgentTraceSummary {
  durationMs?: number
  errors: number
  /** One deterministic sentence, such as `support ran 7.3s, 6 model calls, 5 tool calls, 5.4K tokens, 0 errors`. */
  line: string
  modelCalls: number
  tokens: number
  toolCalls: number
}

const kindByPrefix: Record<string, AgentTraceSpanKind> = {
  "agent.approval": "approval",
  "agent.invocation": "agent",
  "agent.invocation.child": "agent",
  "agent.model.call": "chat",
  "agent.step": "other",
  "agent.subagent": "agent",
  "agent.tool": "tool",
}

const startSuffixes = new Set(["request", "start"])
const endSuffixes = new Set(["cancelled", "decision", "error", "finish"])

/** The observation names that make up spans. Pass them to `get()` to read an Invocation without its other observations. */
export const agentTraceObservationNames: readonly string[] = Object.keys(kindByPrefix).flatMap(prefix => [...startSuffixes, ...endSuffixes].map(suffix => `${prefix}.${suffix}`))

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function contentOf(attributes: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(attributes ?? {}).filter(([key]) => isTraceContentAttributeKey(key)))
}

/** The spans of an Invocation in start order. A span is one start observation with its finish, cancellation, error or decision. */
export function agentTraceSpans(observations: readonly TraceEventLogEntry[], options: { content?: boolean } = {}): AgentTraceSpan[] {
  const spans = new Map<string, AgentTraceSpan>()
  for (const observation of observations) {
    const dot = observation.name.lastIndexOf(".")
    const prefix = observation.name.slice(0, dot)
    const suffix = observation.name.slice(dot + 1)
    const kind = Object.hasOwn(kindByPrefix, prefix) ? kindByPrefix[prefix] : undefined
    if (!kind || !(startSuffixes.has(suffix) || endSuffixes.has(suffix))) continue
    const attributes = observation.attributes ?? {}
    const child = prefix === "agent.invocation.child"
    const childId = child ? text(attributes["agent.invocation.child.id"]) ?? text(attributes["agent.invocation.child.run.id"]) : undefined
    const identity = childId ?? text(attributes["otlp.span.id"]) ?? text(attributes["step.id"]) ?? text(attributes["model.call.id"]) ?? text(attributes["approval.id"]) ?? prefix
    const key = `${prefix}:${identity}`
    const previous = spans.get(key)
    const span: AgentTraceSpan = previous ?? { id: identity, kind, name: prefix, startedAt: observation.timestamp, status: "running" }
    spans.set(key, span)
    const model = text(attributes["gen_ai.request.model"]) ?? text(attributes["gen_ai.response.model"])
    const tool = text(attributes["gen_ai.tool.name"]) ?? text(attributes["tool.name"])
    const parentId = child ? "agent.invocation" : text(attributes["otlp.span.parent_id"])
    if (model) span.model = model
    if (tool) span.tool = tool
    if (parentId) span.parentId = parentId
    span.name = text(attributes["otlp.span.name"]) ?? tool ?? model ?? text(attributes["gen_ai.agent.name"]) ?? span.name
    if (options.content) span.content = { ...span.content, ...contentOf(observation.attributes) }
    if (startSuffixes.has(suffix)) {
      span.startedAt = observation.timestamp
      continue
    }
    const outcome = child ? attributes["agent.invocation.child.status"] : undefined
    const toolFailed = kind === "tool" && (span.status === "error" || text(attributes["tool.error"]) !== undefined)
    span.status = toolFailed || suffix === "error" || outcome === "failed" ? "error" : suffix === "cancelled" || outcome === "cancelled" ? "cancelled" : "ok"
    const recorded = child ? count(attributes["agent.invocation.child.durationMs"]) : kind === "tool" ? count(attributes["tool.durationMs"]) : undefined
    const duration = recorded ?? (previous ? Date.parse(observation.timestamp) - Date.parse(span.startedAt) : undefined)
    if (duration !== undefined && Number.isFinite(duration) && duration >= 0) span.durationMs = duration
    const inputTokens = count(attributes["gen_ai.usage.input_tokens"])
    const outputTokens = count(attributes["gen_ai.usage.output_tokens"])
    if (inputTokens !== undefined) span.inputTokens = inputTokens
    if (outputTokens !== undefined) span.outputTokens = outputTokens
  }
  return [...spans.values()].sort((left, right) => left.startedAt < right.startedAt ? -1 : left.startedAt > right.startedAt ? 1 : 0)
}

function plural(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`
}

function formatTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens)
  const [divisor, unit] = tokens < 1_000_000 ? [1_000, "K"] as const : [1_000_000, "M"] as const
  return `${(tokens / divisor).toFixed(1).replace(/\.0$/, "")}${unit}`
}

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1_000) return `${milliseconds}ms`
  if (milliseconds < 60_000) return `${(milliseconds / 1_000).toFixed(1)}s`
  const seconds = Math.round(milliseconds / 1_000)
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/** Sums the spans of an Invocation into counts and one line. The same record and spans always give the same line. */
export function agentTraceSummary(
  record: Pick<AgentInvocationSummary, "agentName" | "cancelledAt" | "completedAt" | "createdAt" | "failedAt" | "startedAt" | "status" | "updatedAt"> & Partial<Pick<AgentInvocationRecord, "id" | "observations" | "origin">>,
  spans: readonly AgentTraceSpan[],
): AgentTraceSummary {
  const chats = spans.filter(span => span.kind === "chat")
  const usage = record.observations ? invocationUsage({ ...record, id: record.id ?? "" }) : undefined
  const tokens = usage?.totalTokens ?? chats.reduce((total, span) => total + (span.inputTokens ?? 0) + (span.outputTokens ?? 0), 0)
  const errors = spans.filter(span => span.status === "error").length
  const toolCalls = spans.filter(span => span.kind === "tool").length
  const done = record.status === "completed" || record.status === "failed" || record.status === "cancelled"
  const terminal = record.status === "failed" && record.origin !== "otlp" ? record.failedAt : record.status === "cancelled" ? record.cancelledAt : record.completedAt
  const duration = Date.parse(terminal ?? record.completedAt ?? record.updatedAt) - Date.parse(record.startedAt ?? record.createdAt)
  const durationMs = done && Number.isFinite(duration) && duration >= 0 ? duration : undefined
  const verb = durationMs === undefined ? "is running" : `ran ${formatDuration(durationMs)}`
  const line = `${record.agentName ?? "run"} ${verb}, ${plural(chats.length, "model call")}, ${plural(toolCalls, "tool call")}, ${formatTokens(tokens)} token${tokens === 1 ? "" : "s"}, ${plural(errors, "error")}`
  return { ...(durationMs === undefined ? {} : { durationMs }), errors, line, modelCalls: chats.length, tokens, toolCalls }
}
