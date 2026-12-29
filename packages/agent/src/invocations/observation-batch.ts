import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { serializedObservationsByteLength } from "../internal/invocation-observation-bytes.ts"

import type { TraceEventLogEntry } from "@vite-hub/runtime"
import { invocationCapabilityIds, observationIdentity } from "./observation-priority.ts"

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

export interface ObservationBatchIndex {
  capabilityIds: string[]
  identities: Set<string | undefined>
  references: Set<TraceEventLogEntry>
  sequences: Set<number>
  owned?: TraceEventLogEntry[]
}

export function createObservationBatchIndex(record: AgentInvocationRecord): ObservationBatchIndex {
  return {
    capabilityIds: invocationCapabilityIds(record),
    identities: new Set(record.observations.map(observationIdentity)),
    references: new Set(record.observations),
    sequences: new Set(record.observations.map(event => event.sequence)),
  }
}

export function insertObservation(observations: readonly TraceEventLogEntry[], incoming: TraceEventLogEntry, index?: ObservationBatchIndex): TraceEventLogEntry[] {
  const insertAt = observations.length > 0 && observations.at(-1)!.sequence <= incoming.sequence
    ? -1
    : observations.findIndex(candidate => candidate.sequence > incoming.sequence)
  if (!index) {
    return insertAt < 0
      ? [...observations, incoming]
      : [...observations.slice(0, insertAt), incoming, ...observations.slice(insertAt)]
  }
  const owned = index.owned ??= [...observations]
  if (insertAt < 0) owned.push(incoming)
  else owned.splice(insertAt, 0, incoming)
  index.identities.add(observationIdentity(incoming))
  index.references.add(incoming)
  index.sequences.add(incoming.sequence)
  return owned
}
