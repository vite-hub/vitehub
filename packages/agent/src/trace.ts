import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { emitTraceEvent } from "@vite-hub/runtime/internal/trace"

import { redactCredentialText } from "./internal/credential-redaction.ts"
import { agentInvocationCallerAbortSignal } from "./internal/invocation-input.ts"
import type { InputAttachmentsReport } from "./internal/input-attachments.ts"

import { agentErrorDetails } from "./agent-error.ts"
import { agentInvokerInputReplayProvenance, agentInvokerLabel, hasReplayableAgentInvokerProfile, hasResolvedAgentInvokerInput, hasResolverDerivedAgentInvoker } from "./invoker.ts"
import { isAttachmentPart, type Message, type StreamEvent } from "./messages.ts"
import type {
  AgentDriverContribution,
  AgentInvocationContextStore,
  AgentToolDefinition,
  AgentChannelDeliveryEffectIntent,
  AgentInvoker,
  AgentRunInput,
  AgentRunMetadata,
  AgentRuntimeConfig,
  AgentUsageRecord,
  ResolvedAgentRuntimeContext,
} from "./types.ts"
import type { Telemetry } from "ai"
import type { TraceActivityContext, TraceEvent } from "@vite-hub/runtime"

export const agentInvocationJournalTraceLogSymbol: unique symbol = Symbol("vitehub.agent.invocationJournalTraceLog")
export const agentInvocationJournalContentTraceLogSymbol: unique symbol = Symbol("vitehub.agent.invocationJournalContentTraceLog")
const MAX_TRACE_TEXT_EVENT_LENGTH = 64 * 1024
const MAX_CHANNEL_EFFECT_CONTENT_LENGTH = 16 * 1024

export interface AgentTraceContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  context: AgentInvocationContextStore
  driverContributions?: readonly AgentDriverContribution[]
  input: AgentRunInput
  invoker: AgentInvoker
  run?: AgentRunMetadata
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>
}

export const agentInvocationTraceIdContextKey = "agent.invocation.traceId"

function channelEffectContent(effect: AgentChannelDeliveryEffectIntent): { content?: string, truncated: boolean } {
  if (effect.kind !== "reply") return { truncated: false }
  if (typeof effect.payload === "string") {
    return {
      content: effect.payload.slice(0, MAX_CHANNEL_EFFECT_CONTENT_LENGTH),
      truncated: effect.payload.length > MAX_CHANNEL_EFFECT_CONTENT_LENGTH,
    }
  }
  const content = isRuntimeRecord(effect.payload) && typeof effect.payload.body === "string"
    ? effect.payload.body
    : isRuntimeRecord(effect.payload) && typeof effect.payload.markdown === "string"
      ? effect.payload.markdown
      : typeof effect.metadata?.body === "string"
        ? effect.metadata.body
        : typeof effect.metadata?.markdown === "string"
          ? effect.metadata.markdown
      : undefined
  return {
    content: content?.slice(0, MAX_CHANNEL_EFFECT_CONTENT_LENGTH),
    truncated: Boolean(content && content.length > MAX_CHANNEL_EFFECT_CONTENT_LENGTH),
  }
}

export function hasAgentTraceLog(context: { runtime: ResolvedAgentRuntimeContext }): boolean {
  return Boolean(context.runtime.traceLog)
}

function traceMessages(messages: Message[]): Message[] {
  return messages.map(message => ({
    ...message,
    parts: message.parts.map(part => {
      if (!isAttachmentPart(part)) return part
      let url: string | undefined
      if (part.url) {
        try {
          const parsed = new URL(part.url, "http://vitehub.local")
          if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) url = part.url
        }
        catch {
          url = undefined
        }
      }
      return { type: part.type, id: part.id, mediaType: part.mediaType, name: part.name, size: part.size, ...(url ? { url } : {}) }
    }),
  }))
}

function triggerMessage(context: AgentTraceContext): Message | undefined {
  const messages = context.input.messages
  if (!messages?.length) return
  const messageId = context.run?.messageId
  return (messageId ? messages.find(message => message.id === messageId) : undefined)
    ?? messages.findLast(message => message.role === "user")
}

function invocationAttributes(
  context: AgentTraceContext,
  extra: Record<string, unknown> = {},
  includeInput = false,
) {
  const replayProvenance = agentInvokerInputReplayProvenance(context.input)
  const matchedTriggerMessage = includeInput ? triggerMessage(context) : undefined
  return {
    "agent.invoker.id": context.invoker.id,
    "agent.invoker.profile.id": context.context.get("agent.invoker.profile.id"),
    "agent.invoker.kind": context.invoker.kind,
    "agent.invoker.label": agentInvokerLabel(context.invoker),
    "agent.run.id": context.run?.runId,
    "channel.delivery.id": context.runtime.channelDelivery?.id,
    "channel.delivery.provider": context.runtime.channelDelivery?.provider,
    "channel.delivery.source.id": context.runtime.channelDelivery?.sourceId,
    "input.replay.version": 5,
    "input.hasInvoker": replayProvenance.hasInvoker,
    "input.hasResolvedInvoker": (hasResolvedAgentInvokerInput(context.input) || hasResolverDerivedAgentInvoker(context.context))
      && !hasReplayableAgentInvokerProfile(context.context),
    "input.hasContext": replayProvenance.hasContext,
    "input.hasRunMetadata": Object.entries(context.runtime.run ?? {}).some(([key, value]) => key !== "runId" && value !== undefined),
    "input.hasDryRun": context.input.dryRun === true,
    "input.hasTimeout": context.input.timeout !== undefined,
    "input.hasAbortSignal": agentInvocationCallerAbortSignal(context.input),
    "input.hasData": context.input.data !== undefined,
    "input.hasMessages": context.input.message !== undefined || context.input.messages !== undefined,
    "input.hasOptions": context.input.options !== undefined,
    "input.hasPrompt": Boolean(context.input.prompt),
    ...(includeInput && context.input.data !== undefined ? { "input.data": context.input.data } : {}),
    ...(includeInput && context.input.messages?.length ? { "input.messages": traceMessages(context.input.messages) } : {}),
    ...(matchedTriggerMessage ? { "input.trigger.message": traceMessages([matchedTriggerMessage])[0] } : {}),
    ...(includeInput && context.input.prompt ? { "input.prompt": context.input.prompt } : {}),
    "runtime.name": context.runtime.runtime,
    ...extra,
  }
}

function eventAttributes(event: StreamEvent): Record<string, unknown> {
  if (event.type === "reasoning-delta") {
    return {
      "message.content": event.text,
      "message.id": event.id,
      "message.phase": "reasoning",
      "message.role": "assistant",
    }
  }
  if (event.type === "text-delta") {
    return {
      "message.content": event.text,
      "message.id": event.messageId ?? event.id,
      "message.phase": event.phase,
      "message.role": event.role ?? "assistant",
    }
  }
  if (event.type === "tool-call" || event.type === "tool-input-start") {
    return {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.call.id": event.id,
      "gen_ai.tool.name": event.name,
      "step.id": event.id,
      "tool.id": event.id,
      "tool.name": event.name,
      ...(event.title !== undefined ? { "tool.title": event.title } : {}),
      "tool.hasInput": event.input !== undefined,
      ...(event.input !== undefined ? { "tool.input": event.input } : {}),
      "vitehub.activity.kind": event.activity?.kind || "tool",
      "vitehub.action.name": event.activity?.kind === "action" ? event.activity.name : undefined,
    }
  }
  if (event.type === "tool-result") {
    return {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.call.id": event.id,
      "gen_ai.tool.name": event.name,
      "step.id": event.id,
      "tool.id": event.id,
      "tool.name": event.name,
      ...(event.title !== undefined ? { "tool.title": event.title } : {}),
      "tool.durationMs": event.durationMs,
      "tool.hasOutput": event.output !== undefined,
      ...(event.output !== undefined ? { "tool.output": event.output } : {}),
      "tool.error": event.error,
      "vitehub.activity.kind": event.activity?.kind || "tool",
      "vitehub.action.name": event.activity?.kind === "action" ? event.activity.name : undefined,
    }
  }
  if (event.type === "approval-request") {
    return {
      "approval.id": event.id,
      ...(event.input !== undefined ? { "approval.input": event.input } : {}),
      "approval.name": event.name,
      ...(event.toolCallId ? { "gen_ai.tool.call.id": event.toolCallId } : {}),
      "approval.reason": event.reason,
      "approval.hasInput": event.input !== undefined,
      "approval.input": event.input,
    }
  }
  if (event.type === "approval-decision") {
    return {
      "approval.approved": event.approved,
      "approval.id": event.id,
      "approval.reason": event.reason,
    }
  }
  if (event.type === "usage") {
    const reasoningTokens = event.usageRecord.usage?.outputTokenDetails?.reasoningTokens
      ?? event.usageRecord.usage?.details?.reasoningOutputTokens
    return {
      "usage.cachedInputTokens": event.usageRecord.usage?.inputTokenDetails?.cacheReadTokens
        ?? event.usageRecord.usage?.details?.cachedInputTokens,
      "usage.costEstimated": event.usageRecord.cost?.estimated,
      "usage.costSource": event.usageRecord.cost?.source !== undefined ? redactCredentialText(event.usageRecord.cost.source) : undefined,
      "usage.costUsd": event.usageRecord.cost?.usd,
      "usage.hasCost": event.usageRecord.cost !== undefined,
      "usage.hasRaw": event.usageRecord.raw !== undefined,
      "usage.inputTokens": event.usageRecord.usage?.inputTokens,
      "usage.model": event.usageRecord.model !== undefined ? redactCredentialText(event.usageRecord.model) : undefined,
      "usage.outputTokens": event.usageRecord.usage?.outputTokens,
      "usage.provider": event.usageRecord.provider !== undefined ? redactCredentialText(event.usageRecord.provider) : undefined,
      "usage.reasoningTokens": reasoningTokens,
      "usage.totalTokens": event.usageRecord.usage?.totalTokens,
    }
  }
  if (event.type === "error") {
    return {
      "error.message": event.error,
      "error.recoverable": event.recoverable,
    }
  }
  if (event.type === "finish") {
    return { "finish.reason": event.reason }
  }
  return {}
}

export function createToolDurationTracker(now: () => number = Date.now): (event: StreamEvent) => StreamEvent {
  const startedAt = new Map<string, number>()
  return (event) => {
    if (event.type === "tool-call") {
      if (!startedAt.has(event.id)) startedAt.set(event.id, now())
      return event
    }
    if (event.type !== "tool-result") return event
    const start = startedAt.get(event.id)
    startedAt.delete(event.id)
    if (typeof event.durationMs === "number" && Number.isFinite(event.durationMs) && event.durationMs > 0) return event
    if (start === undefined) {
      const { durationMs: _durationMs, ...result } = event
      return result
    }
    return { ...event, durationMs: Math.max(0, now() - start) }
  }
}

function toolCapabilityId(
  contributions: readonly AgentDriverContribution[] | undefined,
  toolName: unknown,
): string | undefined {
  if (typeof toolName !== "string") return
  for (let index = (contributions?.length || 0) - 1; index >= 0; index--) {
    const contribution = contributions?.[index]
    if (contribution?.names?.includes(toolName)) return contribution.capabilityId
  }
}

function streamTitle(event: StreamEvent): string | undefined {
  if ((event.type !== "data" && !event.type.startsWith("data-")) || !("data" in event)) return
  if (!event.data || typeof event.data !== "object") return
  // SAFETY: Trace normalization establishes the asserted telemetry event contract.
  const data = event.data as { title?: unknown, type?: unknown }
  return data.type === "title" && typeof data.title === "string" && data.title.trim()
    ? data.title.trim()
    : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function dataTraceEvent(event: StreamEvent): TraceEvent | undefined {
  if ((event.type !== "data" && !event.type.startsWith("data-")) || !("data" in event)) return
  if (event.type === "data-progress-summary") {
    const data = record(event.data)
    const producerId = typeof data?.id === "string" && data.id.trim() ? data.id.trim() : "progress-summary"
    const revision = typeof data?.revision === "number" ? data.revision : undefined
    const summary = typeof data?.summary === "string" ? data.summary.trim() : ""
    if (revision === undefined || !summary) return
    const id = `${producerId}:${revision}`
    return {
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.call.id": id,
        "gen_ai.tool.name": "vitehub_progress_summary",
        "step.id": id,
        "tool.hasOutput": true,
        "tool.id": id,
        "tool.name": "vitehub_progress_summary",
        "tool.output": summary,
        "vitehub.action.name": "progress-summary.update",
        "vitehub.activity.body": summary,
        "vitehub.activity.kind": "action",
        "vitehub.activity.progress": summary,
        "vitehub.activity.title": "Updated loading message",
      },
      name: "agent.tool.finish",
      type: "run",
    }
  }
  if (event.type === "data-agent-plan") {
    return {
      attributes: {
        "step.id": event.id,
        "vitehub.activity.body": event.data,
        "vitehub.activity.kind": "plan",
      },
      name: "agent.plan.updated",
      type: "run",
    }
  }
  if (event.type === "data-agent-diff") {
    const data = record(event.data)
    return {
      attributes: {
        "step.id": event.id,
        "vitehub.activity.body": data?.unifiedDiff ?? event.data,
        "vitehub.activity.kind": "change",
      },
      name: "agent.change.updated",
      type: "run",
    }
  }
  if (event.type !== "data-agent-event") return
  const data = record(event.data)
  const kind = typeof data?.kind === "string" ? data.kind : undefined
  const value = record(data?.value)
  if (kind === "content.delta" && value?.streamKind === "command_output") {
    return {
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.call.id": event.id,
        "step.id": event.id,
        "tool.id": event.id,
        "tool.output": value.delta,
        "vitehub.activity.body": value.delta,
        "vitehub.activity.kind": "tool",
      },
      name: "agent.tool.output",
      type: "run",
    }
  }
  if (kind === "tool.progress" || kind === "tool.summary") {
    return {
      attributes: {
        "step.id": event.id,
        "tool.id": event.id,
        "tool.name": value?.toolName,
        "tool.output": value?.summary ?? data?.value,
        "vitehub.activity.body": value?.summary,
        "vitehub.activity.kind": "tool",
      },
      name: kind === "tool.progress" ? "agent.tool.progress" : "agent.tool.summary",
      type: "run",
    }
  }
  if (kind === "input.message" && typeof value?.message === "string" && value.message.trim()) {
    return {
      attributes: {
        "input.mode": typeof value.mode === "string" ? value.mode : undefined,
        "message.content": value.message.slice(0, MAX_TRACE_TEXT_EVENT_LENGTH),
        "message.id": event.id,
        "message.role": "user",
        ...(value.message.length > MAX_TRACE_TEXT_EVENT_LENGTH
          ? { "vitehub.observation.truncated": true, "vitehub.observation.truncatedAttributes": ["message.content"] }
          : {}),
      },
      name: "agent.input.message",
      type: "run",
    }
  }
  if (kind === "input.steered") {
    return {
      attributes: {
        "input.mode": typeof value?.mode === "string" ? value.mode : "steer",
        "vitehub.action.name": "input.steered",
        "vitehub.activity.kind": "action",
        "vitehub.activity.title": "Steered active session",
      },
      name: "agent.input.steered",
      type: "run",
    }
  }
  if (kind?.startsWith("task.")) {
    const status = typeof value?.status === "string" ? value.status : undefined
    const outcome = kind === "task.completed"
      ? status === "failed"
        ? "task.failed"
        : status === "stopped"
          ? "task.cancelled"
          : kind
      : kind
    return {
      attributes: {
        "error.message": outcome === "task.failed" && typeof value?.summary === "string" ? value.summary : undefined,
        "step.id": event.id,
        "task.status": status,
        "vitehub.activity.body": data?.value,
        "vitehub.activity.kind": "activity",
        "vitehub.activity.name": outcome,
      },
      name: `agent.${outcome}`,
      type: outcome === "task.failed" ? "error" : "run",
    }
  }
}

export async function traceAgentEvent<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  event: TraceEvent,
): Promise<void> {
  if (!hasAgentTraceLog(context)) return
  try {
    const invocationId = context.context.get(agentInvocationTraceIdContextKey)
    const capabilityId = toolCapabilityId(context.driverContributions, event.attributes?.["tool.name"])
    const attributes = {
      ...(invocationId ? { "agent.invocation.id": invocationId } : {}),
      ...(context.run?.runId ? { "agent.run.id": context.run.runId } : {}),
      ...event.attributes,
      ...(capabilityId ? { "capability.id": capabilityId } : {}),
    }
    await emitTraceEvent(context.runtime, {
      ...event,
      activity: event.activity || agentTraceActivity(event),
      ...(attributes ? { attributes } : {}),
      trace: event.trace || context.runtime.trace,
    })
  }
  catch {
    // Trace sinks must not change Agent Invocation behavior.
  }
}

function agentTraceActivity(event: TraceEvent): TraceActivityContext {
  return {
    owner: "agent",
    phase: event.name.startsWith("agent.channel.delivery.") ? "delivery" : "execution",
  }
}

export async function traceAgentInvocationStart<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  replayInput: AgentRunInput,
  replayHasContext: boolean,
  replayHasAbortSignal: boolean | undefined,
  extra: Record<string, unknown> = {},
): Promise<void> {
  if (!hasAgentTraceLog(context)) return
  await traceAgentEvent(context, {
    attributes: invocationAttributes({ ...context, input: replayInput }, {
      ...extra,
      "input.promptChanged": context.input.prompt !== replayInput.prompt,
      "input.hasContext": replayHasContext,
      "input.hasAbortSignal": replayHasAbortSignal,
    }, true),
    name: "agent.invocation.start",
    type: "run",
  })
}

function safeUsageMetadata(value: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {
    ...value,
    ...(typeof value.model === "string" ? { model: redactCredentialText(value.model) } : {}),
    ...(typeof value.provider === "string" ? { provider: redactCredentialText(value.provider) } : {}),
    ...(isRuntimeRecord(value.cost) && typeof value.cost.source === "string"
      ? { cost: { ...value.cost, source: redactCredentialText(value.cost.source) } }
      : {}),
  }
  const calls = value["calls"]
  if (Array.isArray(calls)) safe.calls = calls.map(call => isRuntimeRecord(call) ? safeUsageMetadata(call) : call)
  return safe
}

export async function traceAgentInvocationFinish<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  attributes: Record<string, unknown> = {},
): Promise<void> {
  if (!hasAgentTraceLog(context)) return
  const usage = attributes["usage.record"]
  const safeAttributes = isRuntimeRecord(usage)
    ? {
        ...attributes,
        "usage.record": safeUsageMetadata(usage),
      }
    : attributes
  await traceAgentEvent(context, {
    attributes: invocationAttributes(context, safeAttributes),
    name: "agent.invocation.finish",
    type: "run",
  })
}

const providerSnapshots = new WeakMap<AgentInvocationContextStore, Record<string, unknown>>()

/** Keep the latest normalized turn totals for an interrupted Invocation. Provider snapshots overlap. */
export function rememberProviderUsage(context: AgentInvocationContextStore, { model, provider, usage }: AgentUsageRecord): void {
  if (!usage || !Number.isFinite(usage.totalTokens)) return
  providerSnapshots.set(context, {
    "usage.partial": true,
    "usage.record": safeUsageMetadata({ model, provider, usage }),
  })
}

export async function traceAgentInvocationCancelled<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
): Promise<void> {
  if (!hasAgentTraceLog(context)) return
  await traceAgentEvent(context, {
    attributes: invocationAttributes(context, providerSnapshots.get(context.context)),
    name: "agent.invocation.cancelled",
    type: "run",
  })
}

export async function traceAgentInvocationError<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  error: unknown,
  activity?: TraceActivityContext,
): Promise<void> {
  if (!hasAgentTraceLog(context)) return
  const details = agentErrorDetails(error)
  await traceAgentEvent(context, {
    ...(activity ? { activity } : {}),
    attributes: invocationAttributes(context, {
      ...providerSnapshots.get(context.context),
      "error.message": details.message,
      "error.name": details.name,
    }),
    name: "agent.invocation.error",
    type: "error",
  })
}

export async function traceAgentChannelDeliveryEffect<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  effect: AgentChannelDeliveryEffectIntent,
  attributes: Record<string, unknown> = {},
): Promise<void> {
  if (!hasAgentTraceLog(context)) return
  const content = channelEffectContent(effect)
  await traceAgentEvent(context, {
    attributes: invocationAttributes(context, {
      "channel.effect.content": content.content,
      "channel.effect.intent": effect.intent,
      "channel.effect.kind": effect.kind,
      ...(content.truncated ? { "vitehub.observation.truncated": true } : {}),
      ...attributes,
      ...(content.truncated || attributes["vitehub.observation.truncated"] === true
        ? { "vitehub.observation.truncatedAttributes": ["channel.effect.content"] }
        : {}),
    }),
    name: "agent.channel.delivery.effect",
    type: "run",
  })
}

/**
 * Records which attachments the model received, and why the others were left out. Records nothing when the
 * messages had no attachments.
 */
export async function traceAgentInputAttachments<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  report: InputAttachmentsReport,
): Promise<void> {
  if (!hasAgentTraceLog(context) || (!report.sent.length && !report.skipped.length)) return
  await traceAgentEvent(context, {
    attributes: {
      "input.attachments.sent": report.sent,
      "input.attachments.sentBytes": report.sent.reduce((total, item) => total + item.bytes, 0),
      "input.attachments.sentCount": report.sent.length,
      "input.attachments.skipped": report.skipped,
      "input.attachments.skippedCount": report.skipped.length,
      "vitehub.action.name": "input.attachments",
      "vitehub.activity.kind": "action",
    },
    name: "agent.input.attachments",
    type: "run",
  })
}

export async function traceAgentChannelDeliveryReminder<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  attributes: Record<string, unknown>,
): Promise<void> {
  if (!hasAgentTraceLog(context)) return
  await traceAgentEvent(context, {
    attributes: invocationAttributes(context, attributes),
    name: "agent.channel.delivery.reminder",
    type: "run",
  })
}

export async function traceAgentStreamEvent<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  event: unknown,
): Promise<void> {
  if (!hasAgentTraceLog(context)) return
  if (!event || typeof event !== "object" || typeof (event as { type?: unknown }).type !== "string") return
  const streamEvent = event as StreamEvent
  const title = streamTitle(streamEvent)
  if (title) {
    await traceAgentEvent(context, {
      attributes: { "vitehub.session.title": redactCredentialText(title) },
      name: "agent.title.recorded",
      type: "run",
    })
    return
  }
  const dataEvent = dataTraceEvent(streamEvent)
  if (dataEvent) {
    await traceAgentEvent(context, dataEvent)
    return
  }
  const names = {
    "approval-decision": "agent.approval.decision",
    "approval-request": "agent.approval.request",
    error: "agent.stream.error",
    finish: "agent.stream.finish",
    "tool-call": "agent.tool.start",
    "tool-input-start": "agent.tool.start",
    "tool-result": streamEvent.type === "tool-result" && streamEvent.error ? "agent.tool.error" : "agent.tool.finish",
    "reasoning-delta": "agent.message.delta",
    "text-delta": "agent.message.delta",
    usage: "agent.usage.recorded",
  } as const
  const name = Object.hasOwn(names, streamEvent.type) ? names[streamEvent.type as keyof typeof names] : undefined
  if (!name) return

  await traceAgentEvent(context, {
    attributes: eventAttributes(streamEvent),
    name,
    type: streamEvent.type.startsWith("approval") ? "approval" : streamEvent.type === "error" || (streamEvent.type === "tool-result" && streamEvent.error) ? "error" : "run",
  })
}

type AgentDataStreamEvent = StreamEvent & { type: "data-agent-event" }

function isAgentDataStreamEvent(event: StreamEvent): event is AgentDataStreamEvent {
  return event.type === "data-agent-event"
}

function createStreamTraceTiming<TRuntimeConfig extends AgentRuntimeConfig>(context: AgentTraceContext<TRuntimeConfig>) {
  let tracingMs = 0
  return {
    track: createToolDurationTracker(() => Date.now() - tracingMs),
    async trace(event: StreamEvent) {
      const startedAt = Date.now()
      try {
        await traceAgentStreamEvent(context, event)
      }
      finally {
        tracingMs += Math.max(0, Date.now() - startedAt)
      }
    },
  }
}

type TextStreamEvent = Extract<StreamEvent, { type: "reasoning-delta" | "text-delta" }>

function sameTextStream(left: TextStreamEvent, right: TextStreamEvent): boolean {
  if (left.type === "reasoning-delta" || right.type === "reasoning-delta") return left.type === right.type && left.id === right.id
  return left.id === right.id && left.messageId === right.messageId && left.phase === right.phase && left.role === right.role
}

export function createAgentStreamEventTracer<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
) {
  const timing = createStreamTraceTiming(context)
  let pendingText: TextStreamEvent | undefined
  let pendingCommandOutput: AgentDataStreamEvent | undefined
  const flush = async () => {
    const events = [pendingText, pendingCommandOutput]
    pendingText = undefined
    pendingCommandOutput = undefined
    for (const event of events) {
      if (event) await timing.trace(event)
    }
  }
  return {
    flush,
    async write(event: StreamEvent) {
      const tracedEvent = timing.track(event)
      const data = event.type === "data-agent-event" ? record(event.data) : undefined
      const value = record(data?.value)
      if (isAgentDataStreamEvent(event) && data?.kind === "content.delta" && value?.streamKind === "command_output" && typeof value.delta === "string") {
        const pendingData = pendingCommandOutput ? record(pendingCommandOutput.data) : undefined
        const pendingValue = record(pendingData?.value)
        let remaining = value.delta
        if (pendingCommandOutput && pendingCommandOutput.id === event.id && typeof pendingValue?.delta === "string") {
          remaining = pendingValue.delta + remaining
          pendingCommandOutput = undefined
        }
        else await flush()
        while (remaining.length > MAX_TRACE_TEXT_EVENT_LENGTH) {
          pendingCommandOutput = { ...event, data: { ...data, value: { ...value, delta: remaining.slice(0, MAX_TRACE_TEXT_EVENT_LENGTH) } } }
          remaining = remaining.slice(MAX_TRACE_TEXT_EVENT_LENGTH)
          await flush()
        }
        pendingCommandOutput = { ...event, data: { ...data, value: { ...value, delta: remaining } } }
        return
      }
      if ((event.type !== "text-delta" && event.type !== "reasoning-delta") || typeof event.text !== "string") {
        await flush()
        await timing.trace(tracedEvent)
        return
      }
      if (pendingText && sameTextStream(pendingText, event)) {
        let remaining = event.text
        while (pendingText && pendingText.text.length + remaining.length > MAX_TRACE_TEXT_EVENT_LENGTH) {
          const length = MAX_TRACE_TEXT_EVENT_LENGTH - pendingText.text.length
          pendingText = { ...pendingText, text: pendingText.text + remaining.slice(0, length) }
          remaining = remaining.slice(length)
          await flush()
          pendingText = { ...event, text: "" }
        }
        pendingText = { ...pendingText, text: pendingText.text + remaining }
        return
      }
      await flush()
      let remaining = event.text
      while (remaining.length > MAX_TRACE_TEXT_EVENT_LENGTH) {
        pendingText = { ...event, text: remaining.slice(0, MAX_TRACE_TEXT_EVENT_LENGTH) }
        remaining = remaining.slice(MAX_TRACE_TEXT_EVENT_LENGTH)
        await flush()
      }
      pendingText = { ...event, text: remaining }
    },
  }
}

export function traceAgentStreamEvents<TRuntimeConfig extends AgentRuntimeConfig>(
  events: AsyncIterable<unknown>,
  context: AgentTraceContext<TRuntimeConfig>,
): AsyncIterable<StreamEvent> {
  return (async function* () {
    const timing = createStreamTraceTiming(context)
    for await (const event of events) {
      if (isRuntimeRecord(event) && typeof event.type === "string") {
        // SAFETY: The runtime guard establishes the stream event shape used by tracing.
        await timing.trace(timing.track(event as StreamEvent))
      }
      yield event as StreamEvent
    }
  })()
}

function valueFromPath(value: unknown, path: string[]): unknown {
  let current = value
  for (const key of path) {
    if (!current || typeof current !== "object") return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0)
}

export function aiSdkTelemetryIntegration<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentTraceContext<TRuntimeConfig>,
  toolDefaults?: ReadonlyMap<string, Pick<AgentToolDefinition, "activity" | "title">>,
): Telemetry {
  const modelCalls = new Map<string, number>()
  const modelAttributes = (event: unknown, started = false) => {
    const generationId = firstString(valueFromPath(event, ["id"]), valueFromPath(event, ["callId"]), valueFromPath(event, ["requestId"])) || "model"
    const call = (modelCalls.get(generationId) || 0) + (started ? 1 : 0)
    modelCalls.set(generationId, call)
    return {
      "model.id": firstString(valueFromPath(event, ["model", "modelId"]), valueFromPath(event, ["model", "id"]), valueFromPath(event, ["modelId"])),
      "model.provider": firstString(valueFromPath(event, ["model", "provider"]), valueFromPath(event, ["provider"])),
      "model.call.id": `${generationId}:${call}`,
    }
  }
  const toolAttributes = (event: unknown) => {
    const name = firstString(valueFromPath(event, ["toolCall", "toolName"]), valueFromPath(event, ["toolName"]), valueFromPath(event, ["name"]), valueFromPath(event, ["tool", "name"]))
    const defaults = name ? toolDefaults?.get(name) : undefined
    const activity = defaults?.activity
    return {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": name,
      "step.id": firstString(valueFromPath(event, ["toolCall", "toolCallId"]), valueFromPath(event, ["toolCallId"]), valueFromPath(event, ["id"]), valueFromPath(event, ["tool", "id"])) || "tool",
      "tool.id": firstString(valueFromPath(event, ["toolCall", "toolCallId"]), valueFromPath(event, ["toolCallId"]), valueFromPath(event, ["id"]), valueFromPath(event, ["tool", "id"])),
      "tool.name": name,
      ...(defaults?.title ? { "tool.title": defaults.title } : {}),
      "vitehub.action.name": activity?.kind === "action" ? activity.name : undefined,
      "vitehub.activity.kind": activity?.kind || "tool",
    }
  }

  return {
    async onLanguageModelCallEnd(event) {
      const attributes = modelAttributes(event)
      const finishReason = valueFromPath(event, ["finishReason"])
      await traceAgentEvent(context, {
        attributes: {
          ...attributes,
          "gen_ai.response.finish_reasons": typeof finishReason === "string" ? [finishReason] : undefined,
          "gen_ai.response.id": valueFromPath(event, ["responseId"]),
          "gen_ai.response.model": attributes["model.id"],
          "gen_ai.usage.cache_creation.input_tokens": valueFromPath(event, ["usage", "inputTokenDetails", "cacheWriteTokens"]),
          "gen_ai.usage.cache_read.input_tokens": valueFromPath(event, ["usage", "inputTokenDetails", "cacheReadTokens"]),
          "gen_ai.usage.input_tokens": valueFromPath(event, ["usage", "inputTokens"]),
          "gen_ai.usage.output_tokens": valueFromPath(event, ["usage", "outputTokens"]),
        },
        name: "agent.model.call.finish",
        type: "run",
      })
    },
    async onLanguageModelCallStart(event) {
      const attributes = modelAttributes(event, true)
      await traceAgentEvent(context, {
        attributes: {
          ...attributes,
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": attributes["model.provider"],
          "gen_ai.request.model": attributes["model.id"],
        },
        name: "agent.model.call.start",
        type: "run",
      })
    },
    async onToolExecutionEnd(event) {
      const outputType = valueFromPath(event, ["toolOutput", "type"])
      const error = valueFromPath(event, ["toolOutput", "error"]) ?? valueFromPath(event, ["error"])
      const failed = outputType === "tool-error" || error !== undefined
      await traceAgentEvent(context, {
        attributes: {
          ...toolAttributes(event),
          "tool.output": valueFromPath(event, ["toolOutput", "output"]),
          "error.stack": error instanceof Error ? error.stack : undefined,
          "error.message": error instanceof Error ? error.message : typeof error === "string" ? error : undefined,
        },
        name: failed ? "agent.tool.error" : "agent.tool.finish",
        type: failed ? "error" : "run",
      })
    },
    async onToolExecutionStart(event) {
      await traceAgentEvent(context, {
        attributes: { ...toolAttributes(event), "tool.input": valueFromPath(event, ["toolCall", "input"]) },
        name: "agent.tool.start",
        type: "run",
      })
    },
  }
}
