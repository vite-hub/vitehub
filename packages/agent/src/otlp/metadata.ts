import type { AgentInvocationRecord, AgentInvocationStoreUpdateInput } from "../invocations.ts"
import { normalizedAgentName, type OtlpHarness } from "./dialects.ts"

export function reconcileOtlpMetadata(
  updated: AgentInvocationRecord,
  incoming: NonNullable<AgentInvocationStoreUpdateInput["appendObservation"]>,
  otlpHarness?: OtlpHarness,
  fallbackName?: string,
) {
  if (!updated.agentName && fallbackName) updated.agentName = normalizedAgentName(fallbackName)
  const session = incoming.attributes?.["gen_ai.conversation.id"]
  if ((!updated.threadId || incoming.name === "agent.invocation.start") && typeof session === "string" && session) updated.threadId = session.slice(0, 512)
  const rootName = normalizedAgentName(incoming.attributes?.["gen_ai.agent.name"])
  if (incoming.name === "agent.invocation.start" && rootName) {
    updated.agentName = rootName
  }
  if (otlpHarness) {
    const evidence = [updated.annotations?.["otlp.harness"], otlpHarness]
    const harness = evidence.includes("claude-code") ? "claude-code"
      : evidence.includes("ai-sdk") ? "ai-sdk" : updated.agentName === "pi" ? "pi" : "otlp"
    updated.annotations = { ...updated.annotations, "otlp.harness": harness }
  }
  if (incoming.name === "agent.invocation.error") {
    updated.status = "failed"
    updated.failedAt = incoming.timestamp
  }
  if (incoming.timestamp < updated.createdAt) {
    updated.createdAt = incoming.timestamp
    updated.startedAt = incoming.timestamp
  }
  if (incoming.timestamp > updated.updatedAt) updated.updatedAt = incoming.timestamp
  if (!updated.completedAt || incoming.timestamp > updated.completedAt) updated.completedAt = incoming.timestamp
}
