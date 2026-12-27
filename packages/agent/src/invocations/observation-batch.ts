import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { serializedObservationsByteLength } from "../internal/invocation-observation-bytes.ts"

import { observationIdentity } from "./observation-priority.ts"

import type { AgentInvocationObservationBudgetState, AgentInvocationRecord, AgentInvocationStoreUpdateInput } from "../invocations.ts"

type ApplyUpdate = (record: AgentInvocationRecord, input: AgentInvocationStoreUpdateInput, budgetState: AgentInvocationObservationBudgetState, identities?: Set<string | undefined>) => AgentInvocationRecord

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
  const batch = input.appendObservations ?? []
  const identities = batch.length >= 32 ? new Set(record.observations.map(observationIdentity)) : undefined
  let updated = record
  for (const appendObservation of batch) {
    try {
      const previous = updated
      updated = apply(updated, { appendObservation, otlpAgentName: input.otlpAgentName, otlpHarness: input.otlpHarness, timestamp: appendObservation.timestamp }, budget, identities)
      if (identities && updated.observations.length > previous.observations.length) identities.add(observationIdentity(updated.observations.at(-1)!))
    }
    catch (error) {
      if (!agentDiagnostics.is(error) || !["AGENT_R0900", "AGENT_R0908", "AGENT_R0909"].includes(error.code)) throw error
      break
    }
  }
  return updated
}
