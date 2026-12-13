/**
 * Translate the embedded runtime's wire events to one turn's events.
 * Subscribe before opening the session so an early update cannot be lost.
 * Raw diagnostics include unrelated events, but consumers only see their turn.
 */
import type { HarnessEvent } from "@vite-hub/harness"
import type { ProviderRuntimeEvent } from "@t3tools/provider-runtime"
import { isRecord } from "@vite-hub/internal/object"

function providerDataEvent(event: ProviderRuntimeEvent) {
  const payload = record(event.payload)
  const id = event.itemId
    || (typeof payload?.toolUseId === "string" ? payload.toolUseId : undefined)
    || (typeof payload?.taskId === "string" ? payload.taskId : undefined)
    || event.requestId
    || event.turnId
    || event.eventId
  return { type: event.type.startsWith("task.") ? "task" as const : "data" as const, kind: event.type, id, value: event.payload }
}

const providerDataItemTypes = new Set(["user_message", "assistant_message", "reasoning", "plan", "review_entered", "review_exited", "context_compaction", "error", "unknown"])

function isProviderToolItem(itemId: string | undefined, itemType: string): itemId is string {
  return Boolean(itemId) && !providerDataItemTypes.has(itemType)
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

function providerResultError(value: unknown): string | undefined {
  const content = record(value)?.content
  if (typeof content === "string") return content || undefined
  if (!Array.isArray(content)) return
  const text = content.flatMap((part) => {
    const block = record(part)
    return typeof block?.text === "string" && block.text ? [block.text] : []
  }).join("\n")
  return text || undefined
}

function providerToolName(event: Extract<ProviderRuntimeEvent, { type: "item.completed" | "item.started" }>): string | undefined {
  const data = record(event.payload.data)
  const item = record(data?.item)
  return typeof data?.toolName === "string"
    ? data.toolName
    : typeof item?.tool === "string"
      ? item.tool
      : undefined
}

function providerToolDetails(event: Extract<ProviderRuntimeEvent, { type: "item.completed" | "item.started" }>) {
  const data = record(event.payload.data)
  const item = record(data?.item)
  const error = record(item?.error)
  const errorMessage = typeof error?.message === "string" ? error.message : providerResultError(data?.result)
  const isMcpTool = event.payload.itemType === "mcp_tool_call"
  const isCodexMcpTool = isMcpTool && item?.type === "mcpToolCall"
  const title = event.payload.title
  const failed = event.payload.status === "failed"
    || event.payload.status === "declined"
    || item?.status === "failed"
    || item?.status === "declined"
  return {
    durationMs: typeof item?.durationMs === "number" ? item.durationMs : undefined,
    error: failed
      ? errorMessage || event.payload.detail || "Provider tool failed."
      : undefined,
    input: isCodexMcpTool ? item.arguments : isMcpTool && data?.input !== undefined ? data.input : event.payload.data,
    output: isCodexMcpTool ? item.result : isMcpTool && data?.result !== undefined ? data.result : event.payload.data ?? event.payload.detail,
    title: isMcpTool && typeof title === "string" && title !== "MCP tool call" && title.trim()
      ? title
      : event.payload.itemType === "command_execution" ? commandTitle(data?.command) : undefined,
  }
}

const shellWrapper = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (?:'([\s\S]*)'|"([\s\S]*)")$/

function commandTitle(command: unknown): string | undefined {
  if (typeof command !== "string" || !command.trim()) return
  const wrapped = shellWrapper.exec(command.trim())
  if (!wrapped) return command.trim()
  const [, single, double = ""] = wrapped
  return single !== undefined ? single.replaceAll("'\\''", "'") : double.replaceAll(/\\(["\\$`])/g, "$1")
}

function providerMessagePhase(event: Extract<ProviderRuntimeEvent, { type: "item.started" }>) {
  const data = record(event.payload.data)
  const item = record(data?.item)
  const phase = item?.phase ?? data?.phase
  if (phase === "commentary") return "commentary"
  if (phase === "final" || phase === "final_answer") return "final"
}

function isSubAgentText(event: Extract<ProviderRuntimeEvent, { type: "content.delta" }>): boolean {
  const rawTurnId = record(record(event.raw)?.payload)?.turnId
  return typeof rawTurnId === "string" && event.turnId !== undefined && rawTurnId !== event.turnId
}

function providerTextDeltaId(event: Extract<ProviderRuntimeEvent, { type: "content.delta" }>): string {
  const payload = record(event.payload)
  const segment = typeof payload?.summaryIndex === "number"
    ? payload.summaryIndex
    : typeof payload?.contentIndex === "number"
      ? payload.contentIndex
      : 0
  return [event.payload.streamKind, event.itemId ?? event.turnId ?? "provider", segment].join(":")
}

function translate(event: ProviderRuntimeEvent, phases: Map<string, "commentary" | "final">, partitioned: boolean): HarnessEvent {
  switch (event.type) {
    case "content.delta": {
      const id = providerTextDeltaId(event)
      const { streamKind, delta: text } = event.payload
      if (streamKind === "command_output") return providerDataEvent(event)
      if (streamKind === "reasoning_text" || streamKind === "reasoning_summary_text") return { type: "reasoning", id, text }
      if (streamKind !== "assistant_text") return { type: "text", id, text, phase: "commentary" }
      const phase = isSubAgentText(event) ? "commentary" : event.itemId ? phases.get(event.itemId) ?? "final" : "final"
      return { type: "text", id, text, phase, messageId: event.itemId ?? event.turnId ?? "provider" }
    }
    case "item.started":
    case "item.completed": {
      if (isProviderToolItem(event.itemId, event.payload.itemType)) {
        return {
          type: event.type === "item.started" ? "tool-start" : "tool-end",
          id: event.itemId,
          name: providerToolName(event) || event.payload.title || event.payload.itemType,
          ...providerToolDetails(event),
        }
      }
      if (event.type === "item.started" && event.itemId) {
        const phase = providerMessagePhase(event)
        if (phase) phases.set(event.itemId, phase)
      }
      if (event.type === "item.completed") {
        if (event.itemId) phases.delete(event.itemId)
        if (event.payload.itemType === "error" && event.payload.detail) return { type: "failure", message: event.payload.detail }
      }
      return providerDataEvent(event)
    }
    case "request.opened":
      return event.requestId ? { type: "approval", id: event.requestId, name: event.payload.requestType, input: event.payload.args, reason: event.payload.detail } : providerDataEvent(event)
    case "request.resolved":
      return event.requestId ? { type: "decision", id: event.requestId, approved: event.payload.decision === "accept" || event.payload.decision === "acceptForSession", reason: event.payload.decision } : providerDataEvent(event)
    case "user-input.requested":
      return event.requestId ? { type: "input", id: event.requestId, questions: event.payload.questions } : providerDataEvent(event)
    case "user-input.resolved":
      return event.requestId ? { type: "answered", id: event.requestId, answers: event.payload.answers } : providerDataEvent(event)
    case "thread.token-usage.updated": {
      const raw = event.payload.usage
      return {
        type: "usage", scope: partitioned ? "response" : "turn", responseId: event.itemId, raw,
        tokens: {
          ...raw,
          usedTokens: raw.usedTokens ?? raw.lastUsedTokens,
          inputTokens: raw.inputTokens ?? raw.lastInputTokens,
          outputTokens: raw.outputTokens ?? raw.lastOutputTokens,
        },
      }
    }
    case "runtime.error":
      return { type: "failure", message: event.payload.message }
    case "runtime.warning":
    case "config.warning":
    case "deprecation.notice":
    case "thread.realtime.error":
      return { type: "warning", message: "message" in event.payload ? event.payload.message : event.payload.summary }
    case "session.exited":
      return { type: "exit", failed: event.payload.exitKind === "error", reason: event.payload.reason, recoverable: event.payload.recoverable, id: providerDataEvent(event).id, value: event.payload }
    case "turn.completed": {
      if (!event.turnId) return providerDataEvent(event)
      const error = event.payload.errorMessage || (event.payload.state === "completed" ? undefined : `Provider turn ${event.payload.state}.`)
      return { type: "terminal", outcome: error ? "failed" : "completed", reason: error || event.payload.stopReason || event.payload.state, usage: event.payload.tokenUsage }
    }
    case "turn.aborted":
      return event.turnId ? { type: "terminal", outcome: "aborted", get reason() { return event.payload.reason }, usage: event.payload.tokenUsage } : providerDataEvent(event)
    case "turn.plan.updated":
    case "turn.diff.updated":
      return { type: event.type === "turn.plan.updated" ? "plan" : "diff", kind: event.type, id: event.turnId, value: event.payload }
    default:
      return providerDataEvent(event)
  }
}

export function subscribeToT3Events(source: AsyncIterable<ProviderRuntimeEvent>) {
  const events = source[Symbol.asyncIterator]()
  let first: Promise<IteratorResult<ProviderRuntimeEvent>> | undefined = events.next()
  void first.catch(() => undefined)
  return async function* turnEvents(threadId: string, turnId: string, partitioned: boolean): AsyncGenerator<HarnessEvent> {
    const phases = new Map<string, "commentary" | "final">()
    for (;;) {
      const current = await (first ?? events.next())
      first = undefined
      if (current.done) return
      const event = current.value
      if ((event.threadId && event.threadId !== threadId) || (event.turnId && event.turnId !== turnId)) {
        yield { type: "diagnostic", source: event }
      }
      else {
        const translated = translate(event, phases, partitioned)
        yield Object.assign(translated, { source: event })
        if (translated.type === "terminal" || translated.type === "exit") return
      }
    }
  }
}
