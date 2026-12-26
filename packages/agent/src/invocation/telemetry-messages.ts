import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type { AgentTelemetryContentPolicy } from "./telemetry.ts"

export const driverMessageKeys = new Set(["gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.prompt", "gen_ai.completion"])

export function textMessage(role: string, content: string) {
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
  const failed = part.error != null || part.errorText != null || part.type.includes("error") || part.state === "output-error" || part.state === "failed"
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

export function selectedHistoryMessage(message: unknown, policy: AgentTelemetryContentPolicy) {
  if (!isRuntimeRecord(message)) return
  if (message.role === "tool" && !policy.toolOutputs) return
  if (policy.toolInputs && policy.toolOutputs && policy.errors) return message
  const selectParts = (parts: unknown[]) => parts.flatMap((part): unknown[] => {
    if (!isRuntimeRecord(part) || typeof part.type !== "string") return []
    if (part.type === "error" && !policy.errors) return []
    if (part.type.includes("tool") || part.type === "approval-request") return [historyPart(part, policy)]
    return [part]
  })
  return {
    ...message,
    ...(Array.isArray(message.parts) ? { parts: selectParts(message.parts) } : {}),
    ...(Array.isArray(message.content) ? { content: selectParts(message.content) } : {}),
  }
}

export function inputMessages(input: unknown, policy: AgentTelemetryContentPolicy) {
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

export function driverMessages(value: unknown, policy: AgentTelemetryContentPolicy) {
  if (policy.messageInputs && policy.messageOutputs && policy.toolInputs && policy.toolOutputs && policy.errors && policy.systemInstructions && policy.tools) return value
  const encoded = typeof value === "string"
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
  if (!messages.length) return
  return encoded ? JSON.stringify(messages) : messages
}
