import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { serializedObservationsByteLength } from "../internal/invocation-observation-bytes.ts"

import type { AgentInvocationObservationBudgetState, AgentInvocationRecord, AgentInvocationStoreUpdateInput } from "../invocations.ts"

type ApplyUpdate = (record: AgentInvocationRecord, input: AgentInvocationStoreUpdateInput, budgetState: AgentInvocationObservationBudgetState) => AgentInvocationRecord

/**
 * Appends the `appendObservations` of an update in order, each at its own timestamp. The first one that does not fit
 * ends the batch without an error, so the record keeps what one append per observation would have kept.
 */
export function appendObservationBatch(
  record: AgentInvocationRecord,
  input: AgentInvocationStoreUpdateInput,
  budgetState: AgentInvocationObservationBudgetState | undefined,
  apply: ApplyUpdate,
): AgentInvocationRecord {
  const budget = budgetState ?? { bytes: record.observationsTruncated ? undefined : serializedObservationsByteLength(record.observations) }
  let updated = record
  for (const appendObservation of input.appendObservations ?? []) {
    try {
      updated = apply(updated, { appendObservation, otlpAgentName: input.otlpAgentName, otlpHarness: input.otlpHarness, timestamp: appendObservation.timestamp }, budget)
    }
    catch (error) {
      if (!agentDiagnostics.is(error) || !["AGENT_R0900", "AGENT_R0908", "AGENT_R0909"].includes(error.code)) throw error
      break
    }
  }
  return updated
}
