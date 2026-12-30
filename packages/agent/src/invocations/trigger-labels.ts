/*
 * Collect trigger labels from memory records or one page of Invocation summaries.
 * The caller owns paging and sorts the labels once after the last batch.
 */
import type { AgentInvocationRecord } from "../invocations.ts"

export function collectTriggerLabels(labels: Set<string>, records: Iterable<Pick<AgentInvocationRecord, "agentName" | "annotations">>, agentName?: string) {
  for (const record of records) {
    if (agentName && record.agentName !== agentName) continue
    const value = record.annotations?.triggeredBy
    const label = typeof value === "string" && value.trim()
    if (label) labels.add(label)
  }
}
