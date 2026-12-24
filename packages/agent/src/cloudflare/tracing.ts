import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import type { OpenTelemetrySpanView } from "@vite-hub/runtime"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { defineCapability } from "../capability-runtime.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { agentTelemetryContentPolicy, selectedGenAiContent, type AgentTelemetryContentPolicy } from "../invocation/telemetry.ts"
import { otlpTracesRequest } from "../telemetry.ts"
import type { AgentCapabilityDefinition, AgentTelemetryContentOptions } from "../types.ts"

export interface CloudflareTracingOptions {
  /** Name of the `otlp` binding in the Worker config. Defaults to `OTLP`. */
  binding?: string
  /** Defaults to metadata only. See `AgentTelemetryContentOptions`. */
  content?: AgentTelemetryContentOptions | boolean
  /** Stable id of the agent instance. Defaults to the Agent name. */
  agentId?: string
  /** Conversation id. Defaults to the thread id of the run. */
  conversationId?: string
}

interface CloudflareOtlpBinding {
  ingest: (payload: unknown) => Promise<Pick<Response, "ok" | "status">>
}

const ERROR_MESSAGE_LIMIT = 500
const agentOperations = new Set(["chat", "execute_tool", "invoke_agent"])

function isOtlpBinding(value: unknown): value is CloudflareOtlpBinding {
  return isRuntimeRecord(value) && typeof value.ingest === "function"
}

function stringValue(value: unknown): string {
  if (typeof value === "string") return value
  const ancestors: object[] = []
  return JSON.stringify(value, function (this: unknown, _key, item: unknown) {
    if (typeof item === "bigint") return String(item)
    if (!item || typeof item !== "object") return item
    while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop()
    if (ancestors.includes(item)) return "[Circular]"
    ancestors.push(item)
    return item
  })
}

function operationOf(span: OpenTelemetrySpanView): string | undefined {
  if (span.name === "vitehub.run") return "invoke_agent"
  if (span.name.startsWith("agent.approval")) return "execute_tool"
  const operation = span.attributes?.["gen_ai.operation.name"]
  return typeof operation === "string" && agentOperations.has(operation) ? operation : undefined
}

function textMessage(role: string, content: string) {
  return { role, parts: [{ type: "text", content }] }
}

function historyPart(part: unknown, policy: AgentTelemetryContentPolicy) {
  if (!isRuntimeRecord(part) || typeof part.type !== "string") return
  if (part.type === "text") {
    const content = part.text ?? part.content
    return typeof content === "string" ? { type: "text", content } : undefined
  }
  if (!part.type.includes("tool") && !part.type.includes("approval")) return
  const selected: Record<string, unknown> = {}
  for (const key of ["type", "toolName", "toolCallId", "id", "name", "state"]) if (typeof part[key] === "string") selected[key] = part[key]
  if (policy.toolInputs) {
    selected.input = part.input
    selected.arguments = part.arguments
    selected.args = part.args
  }
  const failed = part.type.includes("error") || part.state === "output-error"
    || (isRuntimeRecord(part.output) && typeof part.output.type === "string" && part.output.type.startsWith("error"))
  if (policy.toolOutputs && (!failed || policy.errors)) {
    selected.output = part.output
    selected.result = part.result
  }
  if (policy.errors) {
    selected.error = part.error
    selected.errorText = part.errorText
  }
  return selected
}

function inputMessages(input: unknown, policy: AgentTelemetryContentPolicy) {
  if (typeof input === "string") return [textMessage("user", input)]
  if (!Array.isArray(input)) return []
  return input.filter(isRuntimeRecord).filter(({ role }) => {
    if (role === "system" || role === "developer") return policy.systemInstructions
    if (role === "tool") return policy.toolOutputs
    return (role === "user" && policy.messageInputs) || (role === "assistant" && policy.messageOutputs)
  }).map((message) => {
    if (typeof message.role === "string" && typeof message.content === "string") return textMessage(message.role, message.content)
    const parts = message.parts ?? message.content
    return { role: message.role, parts: Array.isArray(parts) ? parts.map(part => historyPart(part, policy)).filter(Boolean) : [] }
  })
}

function driverMessages(value: unknown, policy: AgentTelemetryContentPolicy) {
  if (policy.messageInputs && policy.messageOutputs && policy.toolInputs && policy.toolOutputs && policy.errors && policy.systemInstructions && policy.tools) return value
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    }
    catch {
      return
    }
  }
  if (!Array.isArray(value)) return
  const messages = inputMessages(value, policy)
  return messages.length ? stringValue(messages) : undefined
}

function chatContent(run: OpenTelemetrySpanView, chats: OpenTelemetrySpanView[], policy: AgentTelemetryContentPolicy) {
  const content = new Map<string, Record<string, string>>()
  const first = chats[0]
  if (!first) return content
  const shared: Record<string, string> = {}
  const outputs = new Map<string, Map<unknown, string>>()
  let input: unknown
  let result = run.attributes?.["result.text"]
  for (const event of run.events ?? []) {
    const attributes = event.attributes ?? {}
    const config = attributes["vitehub.agent.configuration"]
    if (isRuntimeRecord(config)) {
      if (policy.systemInstructions && Array.isArray(config.instructions)) {
        shared["gen_ai.system_instructions"] = JSON.stringify(config.instructions.map(content => ({ type: "text", content })))
      }
      if (policy.tools && Array.isArray(config.tools)) {
        shared["gen_ai.tool.definitions"] = JSON.stringify(config.tools.filter(isRuntimeRecord).map(tool => ({
          type: "function", name: tool.name, description: tool.description, parameters: tool.inputSchema,
        })))
      }
    }
    result ??= attributes["result.text"]
    input ??= attributes["input.messages"] ?? attributes["input.prompt"]
    const text = attributes["message.content"]
    if (typeof text !== "string") continue
    if (attributes["message.role"] === "user") {
      input ??= text
      continue
    }
    if (!policy.messageOutputs || attributes["message.role"] !== "assistant" || attributes["message.phase"] === "reasoning") continue
    const chat = chats.findLast(item => item.startTime <= event.time) ?? first
    const messages = outputs.get(chat.spanId) ?? new Map<unknown, string>()
    const id = attributes["message.id"]
    messages.set(id, (messages.get(id) ?? "") + text)
    outputs.set(chat.spanId, messages)
  }
  const last = chats.at(-1)
  if (policy.messageOutputs && last && typeof result === "string" && result.length > 0) {
    outputs.set(last.spanId, new Map([[last.spanId, result]]))
  }
  for (const chat of chats) {
    const attributes = { ...shared }
    if (chat === first && input !== undefined && policy.messageInputs) {
      attributes["gen_ai.input.messages"] = stringValue(inputMessages(input, policy))
    }
    const messages = outputs.get(chat.spanId)
    if (messages) attributes["gen_ai.output.messages"] = JSON.stringify(Array.from(messages.values(), content => textMessage("assistant", content)))
    content.set(chat.spanId, attributes)
  }
  return content
}

function exportStatus(span: OpenTelemetrySpanView, attributes: Record<string, unknown>, policy: AgentTelemetryContentPolicy) {
  const status = span.status
  if (!policy.errors) return status.message ? { ...status, message: status.message.slice(0, ERROR_MESSAGE_LIMIT) } : status
  for (const source of [span.attributes, ...(span.events ?? []).map(event => event.attributes)]) {
    for (const key of ["error.message", "tool.error", "error.stack", "exception.stacktrace"]) {
      if (source?.[key] !== undefined) attributes[key] = source[key]
    }
  }
  const message = attributes["error.message"] ?? attributes["tool.error"]
  return status.code === "ERROR" && typeof message === "string" ? { ...status, message } : status
}

function cloudflareSpans(spans: readonly OpenTelemetrySpanView[], policy: AgentTelemetryContentPolicy, identity: { agentId?: string, agentName?: string, conversationId?: string }): OpenTelemetrySpanView[] {
  const byId = new Map(spans.map(span => [span.spanId, span]))
  const kept = new Set(spans.filter(span => operationOf(span)).map(span => span.spanId))
  const tools = new Map<string, string>()
  const chats = new Map<string, Record<string, string>>()
  for (const span of spans) {
    if (span.name === "vitehub.run") {
      const calls = spans.filter(item => item.parentSpanId === span.spanId && operationOf(item) === "chat")
      for (const [id, content] of chatContent(span, calls, policy)) chats.set(id, content)
    }
    const callId = span.attributes?.["gen_ai.tool.call.id"] ?? span.attributes?.["tool.id"]
    if (operationOf(span) === "execute_tool" && !span.name.startsWith("agent.approval") && typeof callId === "string") {
      tools.set(`${span.parentSpanId}:${callId}`, span.spanId)
    }
  }
  const keptParent = (span: OpenTelemetrySpanView): string | undefined => {
    for (let id = span.parentSpanId; id; id = byId.get(id)?.parentSpanId) {
      if (kept.has(id) || !byId.has(id)) return id
    }
  }
  return spans.flatMap((span) => {
    const operation = operationOf(span)
    if (!operation) return []
    const source = span.attributes ?? {}
    const approval = span.name.startsWith("agent.approval")
    const attributes: Record<string, unknown> = Object.fromEntries(Object.entries(source).filter(([key]) => key.startsWith("gen_ai.") && (selectedGenAiContent(key, policy) ?? true)))
    for (const key of ["gen_ai.input.messages", "gen_ai.output.messages"]) {
      if (key in attributes) attributes[key] = driverMessages(attributes[key], policy)
    }
    const parent = keptParent(span)
    const callId = source["gen_ai.tool.call.id"]
    const toolParent = approval && typeof callId === "string" ? tools.get(`${parent}:${callId}`) : undefined
    Object.assign(attributes, chats.get(span.spanId))
    attributes["gen_ai.operation.name"] = operation
    if (policy.toolInputs && source["tool.input"] !== undefined) attributes["gen_ai.tool.call.arguments"] = stringValue(source["tool.input"])
    if (policy.toolOutputs && source["tool.output"] !== undefined) attributes["gen_ai.tool.call.result"] = stringValue(source["tool.output"])
    if (operation !== "execute_tool") {
      attributes["gen_ai.agent.name"] = identity.agentName
      attributes["gen_ai.agent.id"] = identity.agentId
      attributes["gen_ai.conversation.id"] = identity.conversationId
    }
    const tool = approval ? source["approval.name"] : attributes["gen_ai.tool.name"]
    if (approval && typeof tool === "string") attributes["gen_ai.tool.name"] = tool
    const name = operation === "invoke_agent"
      ? [operation, identity.agentName].filter(Boolean).join(" ")
      : approval ? `tool_approval ${typeof tool === "string" ? tool : ""}`.trim() : span.name
    const status = exportStatus(span, attributes, policy)
    const { events: _events, ...rest } = span
    return [{
      ...rest,
      attributes: Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== undefined)),
      name,
      parentSpanId: toolParent ?? parent,
      status,
    }]
  })
}

/**
 * Sends the agent spans of each run to the Cloudflare `otlp` binding, so they show in the Agents tab of the dashboard.
 * Add the binding to the Worker config: `"otlp": { "binding": "OTLP" }`.
 */
export function cloudflareTracing(options: CloudflareTracingOptions = {}): AgentCapabilityDefinition {
  const bindingName = options.binding ?? "OTLP"
  return defineCapability({
    id: "cloudflare-tracing",
    instructionCoverage: false,
    metadata: { binding: bindingName, signals: ["traces"] },
    telemetry: {
      ...(options.content ? { content: options.content } : {}),
      exporter: async (context) => {
        if (context.signal !== "traces") return
        const binding = (context.runtime.cloudflare?.env ?? getActiveCloudflareEnv())?.[bindingName]
        if (!isOtlpBinding(binding)) throw agentDiagnostics.AGENT_CLOUDFLARE_TRACING_BINDING({ binding: bindingName })
        const agentName = context.agent.name
        const spans = cloudflareSpans(context.spans, agentTelemetryContentPolicy(options.content), {
          agentId: options.agentId ?? agentName,
          agentName,
          conversationId: options.conversationId ?? context.run?.threadId,
        })
        if (!spans.length) return
        const response = await binding.ingest(await otlpTracesRequest(spans, { "service.name": agentName || "vitehub-agent" }))
        if (!response.ok) throw agentDiagnostics.AGENT_CLOUDFLARE_TRACING_REJECTED({ status: response.status })
      },
    },
  })
}
