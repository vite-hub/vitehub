/* Identifies non-assistant content in Driver results and steps without calling provider getters. */
import { isRuntimeRecord } from "./runtime-type.ts"

export function ownValue(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key)
  return descriptor && "value" in descriptor ? descriptor.value : undefined
}

export function hasNonAssistantParts(content: unknown): boolean {
  return Array.isArray(content) && content.some(part => isRuntimeRecord(part) && (ownValue(part, "role") ?? "assistant") !== "assistant")
}

export function hasNonAssistantContent(result: unknown): boolean {
  if (!isRuntimeRecord(result)) return false
  if (hasNonAssistantParts(ownValue(result, "content"))) return true
  const steps = ownValue(result, "steps")
  return Array.isArray(steps) && steps.some(step => isRuntimeRecord(step) && hasNonAssistantParts(ownValue(step, "content")))
}

export const filteredStreamText = Symbol("filteredStreamText")

export function isNonAssistantText(chunk: unknown): boolean {
  return isRuntimeRecord(chunk) && typeof chunk.type === "string"
    && (chunk.type === "text" || chunk.type.startsWith("text-"))
    && (chunk.role ?? "assistant") !== "assistant"
}
