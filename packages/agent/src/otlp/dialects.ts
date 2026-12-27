import type { AgentTelemetryContentPolicy } from "../invocation/telemetry.ts"
import type { OtlpSpan } from "./parse.ts"

export type OtlpSpanKind = "agent" | "approval" | "chat" | "other" | "tool"

export interface NormalizedOtlpSpan {
  attributes: Record<string, unknown>
  kind: OtlpSpanKind
}

const ERROR_MESSAGE_LIMIT = 500

const kindBySpanName = new Map<string, OtlpSpanKind>(Object.entries({
  "agent.approval": "approval",
  "agent.step": "chat",
  "ai.generateObject": "agent",
  "ai.generateObject.doGenerate": "chat",
  "ai.generateText": "agent",
  "ai.generateText.doGenerate": "chat",
  "ai.streamObject": "agent",
  "ai.streamObject.doStream": "chat",
  "ai.streamText": "agent",
  "ai.streamText.doStream": "chat",
  "ai.toolCall": "tool",
  "claude_code.interaction": "agent",
  "claude_code.llm_request": "chat",
  "claude_code.tool": "tool",
  "claude_code.tool.blocked_on_user": "approval",
} satisfies Record<string, OtlpSpanKind>))

const kindByOperation = new Map<string, OtlpSpanKind>(Object.entries({
  chat: "chat",
  execute_tool: "tool",
  generate_content: "chat",
  invoke_agent: "agent",
  text_completion: "chat",
} satisfies Record<string, OtlpSpanKind>))

const operationByKind: Partial<Record<OtlpSpanKind, string>> = {
  agent: "invoke_agent",
  chat: "chat",
  tool: "execute_tool",
}

const aliases = {
  agentName: ["gen_ai.agent.name", "ai.telemetry.functionId"],
  approvalDecision: ["approval.decision", "decision"],
  cacheCreationTokens: ["gen_ai.usage.cache_creation.input_tokens", "gen_ai.usage.cache_write.input_tokens", "cache_creation_tokens"],
  cacheReadTokens: ["gen_ai.usage.cache_read.input_tokens", "ai.usage.cachedInputTokens", "cache_read_tokens"],
  conversationId: ["gen_ai.conversation.id", "session.id"],
  finishReason: ["gen_ai.response.finish_reasons", "ai.response.finishReason", "stop_reason"],
  inputTokens: ["gen_ai.usage.input_tokens", "ai.usage.inputTokens", "ai.usage.promptTokens", "input_tokens"],
  outputTokens: ["gen_ai.usage.output_tokens", "ai.usage.outputTokens", "ai.usage.completionTokens", "output_tokens"],
  provider: ["gen_ai.provider.name", "gen_ai.system", "ai.model.provider"],
  requestModel: ["gen_ai.request.model", "ai.model.id", "model"],
  responseId: ["gen_ai.response.id", "ai.response.id"],
  responseModel: ["gen_ai.response.model", "ai.response.model"],
  toolCallId: ["gen_ai.tool.call.id", "ai.toolCall.id", "tool_use_id"],
  toolName: ["gen_ai.tool.name", "ai.toolCall.name", "tool_name"],
} satisfies Record<string, readonly string[]>

const contentAliases: ReadonlyArray<readonly [keyof AgentTelemetryContentPolicy, Record<string, string>]> = [
  ["messageInputs", { "ai.prompt.messages": "gen_ai.input.messages", "gen_ai.input.messages": "gen_ai.input.messages" }],
  ["messageOutputs", { "ai.response.text": "gen_ai.output.messages", "gen_ai.output.messages": "gen_ai.output.messages" }],
  ["systemInstructions", { "gen_ai.system_instructions": "gen_ai.system_instructions" }],
  ["toolInputs", { "ai.toolCall.args": "tool.input", "gen_ai.tool.call.arguments": "tool.input" }],
  ["toolOutputs", { "ai.toolCall.result": "tool.output", "gen_ai.tool.call.result": "tool.output" }],
  ["tools", { "gen_ai.tool.definitions": "gen_ai.tool.definitions" }],
]

function firstOf(attributes: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = Object.hasOwn(attributes, key) ? attributes[key] : undefined
    if (value !== undefined) return value
  }
}

function finishReasons(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) {
    const reasons = value.filter(item => typeof item === "string")
    return reasons.length ? reasons : undefined
  }
}

export function otlpSpanKind(span: OtlpSpan): OtlpSpanKind {
  const operation = span.attributes["gen_ai.operation.name"]
  return kindBySpanName.get(span.name) ?? (typeof operation === "string" ? kindByOperation.get(operation) : undefined) ?? "other"
}

export type OtlpHarness = "ai-sdk" | "claude-code" | "otlp" | "pi"

/** Names the tool that sent a trace from its span names. Any other sender is plain `otlp`. */
export function otlpHarness(spans: readonly OtlpSpan[], agentName: string | undefined): OtlpHarness {
  if (spans.some(span => span.name.startsWith("claude_code."))) return "claude-code"
  if (spans.some(span => span.name.startsWith("ai."))) return "ai-sdk"
  return agentName === "pi" ? "pi" : "otlp"
}

export function otlpConversationId(span: OtlpSpan): string | undefined {
  const value = firstOf(span.attributes, aliases.conversationId)
  return typeof value === "string" && value ? value : undefined
}

export function otlpAgentName(span: OtlpSpan): string | undefined {
  return normalizedAgentName(firstOf(span.attributes, aliases.agentName)) ?? normalizedAgentName(span.resource["service.name"])
}

export function normalizedAgentName(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, 512).trimEnd() || undefined : undefined
}

export function normalizeOtlpSpan(span: OtlpSpan, policy: AgentTelemetryContentPolicy): NormalizedOtlpSpan {
  const kind = otlpSpanKind(span)
  const rawOperation = span.attributes["gen_ai.operation.name"]
  const errorMessage = span.status.message ?? span.attributes["error.message"] ?? span.attributes["error.type"]
  const attributes: Record<string, unknown> = {
    "approval.decision": kind === "approval" ? firstOf(span.attributes, aliases.approvalDecision) : undefined,
    "gen_ai.agent.name": firstOf(span.attributes, aliases.agentName),
    "gen_ai.conversation.id": firstOf(span.attributes, aliases.conversationId),
    "gen_ai.operation.name": operationByKind[kind] ?? (typeof rawOperation === "string" ? rawOperation : undefined),
    "gen_ai.provider.name": firstOf(span.attributes, aliases.provider),
    "gen_ai.request.model": firstOf(span.attributes, aliases.requestModel),
    "gen_ai.response.finish_reasons": finishReasons(firstOf(span.attributes, aliases.finishReason)),
    "gen_ai.response.id": firstOf(span.attributes, aliases.responseId),
    "gen_ai.response.model": firstOf(span.attributes, aliases.responseModel),
    "gen_ai.tool.call.id": firstOf(span.attributes, aliases.toolCallId),
    "gen_ai.tool.name": firstOf(span.attributes, aliases.toolName),
    "gen_ai.usage.cache_creation.input_tokens": firstOf(span.attributes, aliases.cacheCreationTokens),
    "gen_ai.usage.cache_read.input_tokens": firstOf(span.attributes, aliases.cacheReadTokens),
    "gen_ai.usage.input_tokens": firstOf(span.attributes, aliases.inputTokens),
    "gen_ai.usage.output_tokens": firstOf(span.attributes, aliases.outputTokens),
    "otlp.span.id": span.spanId,
    "otlp.span.name": span.name,
    "otlp.span.parent_id": span.parentSpanId,
  }
  if (span.status.code === "error" && typeof errorMessage === "string") {
    attributes["error.message"] = policy.errors ? errorMessage : errorMessage.slice(0, ERROR_MESSAGE_LIMIT)
  }
  for (const [category, keys] of contentAliases) {
    if (!policy[category]) continue
    for (const [source, target] of Object.entries(keys)) {
      if (span.attributes[source] !== undefined) attributes[target] = span.attributes[source]
    }
  }
  return {
    attributes: Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== undefined)),
    kind,
  }
}

export function otlpModelUsage(attributes: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const inputTokens = attributes["gen_ai.usage.input_tokens"]
  const outputTokens = attributes["gen_ai.usage.output_tokens"]
  return {
    model: attributes["gen_ai.request.model"] ?? attributes["gen_ai.response.model"],
    usage: {
      inputTokenDetails: {
        cacheReadTokens: attributes["gen_ai.usage.cache_read.input_tokens"],
        cacheWriteTokens: attributes["gen_ai.usage.cache_creation.input_tokens"],
      },
      inputTokens: typeof inputTokens === "number" ? inputTokens : undefined,
      outputTokens: typeof outputTokens === "number" ? outputTokens : undefined,
    },
  }
}
