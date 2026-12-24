import type { AgentInvocationRecord, AgentInvocationStoreUpdateInput } from "../invocations.ts"
import type { OtlpHarness } from "./dialects.ts"

export function reconcileOtlpMetadata(
  updated: AgentInvocationRecord,
  incoming: NonNullable<AgentInvocationStoreUpdateInput["appendObservation"]>,
  otlpHarness: OtlpHarness,
  fallbackName?: string,
) {
  const current = updated.annotations?.["otlp.harness"]
  const priority = ["otlp", "pi", "ai-sdk", "claude-code"]
  if (priority.indexOf(otlpHarness) > priority.indexOf(String(current))) {
    updated.annotations = { ...updated.annotations, "otlp.harness": otlpHarness }
  }
  if (!updated.agentName && fallbackName) updated.agentName = fallbackName.slice(0, 512)
  const rootName = incoming.attributes?.["gen_ai.agent.name"]
  if (incoming.name === "agent.invocation.start" && typeof rootName === "string" && rootName) {
    updated.agentName = rootName.slice(0, 512)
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
