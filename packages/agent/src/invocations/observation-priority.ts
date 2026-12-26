import type { TraceEventLogEntry } from "@vite-hub/runtime"

export const AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE = "vitehub.observation.id"
export const APPENDED_OBSERVATION_ATTRIBUTE = "vitehub.observation.appended"

export const MAX_CAPABILITY_IDS: number = 256
const MAX_METADATA_STRING_LENGTH = 512

export function cloneObservation(observation: TraceEventLogEntry): TraceEventLogEntry {
  return {
    ...observation,
    ...(observation.activity ? { activity: { ...observation.activity } } : {}),
    ...(observation.attributes ? { attributes: structuredClone(observation.attributes) } : {}),
    ...(observation.payload ? { payload: structuredClone(observation.payload) } : {}),
    ...(observation.trace ? { trace: { ...observation.trace } } : {}),
  }
}

export function sameObservation(left: TraceEventLogEntry, right: TraceEventLogEntry): boolean {
  if (left === right) return true
  const leftIdentity = observationIdentity(left)
  const rightIdentity = observationIdentity(right)
  return leftIdentity !== undefined && rightIdentity !== undefined && leftIdentity === rightIdentity
}

export function observationPersistenceKey(observation: TraceEventLogEntry): string | number {
  return observationIdentity(observation) ?? observation.sequence
}

export function normalizedCapabilityId(value: unknown): string | undefined {
  if (typeof value !== "string") return
  const trimmed = value.trim()
  const capabilityId = trimmed.length > MAX_METADATA_STRING_LENGTH ? trimmed.slice(0, MAX_METADATA_STRING_LENGTH) : trimmed
  return capabilityId || undefined
}

export function observationCapabilityId(observation: TraceEventLogEntry | undefined): string | undefined {
  return normalizedCapabilityId(observation?.attributes?.["capability.id"])
}

export function invocationCapabilityIds(record: { capabilityIds?: readonly string[], observations: readonly TraceEventLogEntry[] }): string[] {
  const capabilityIds = new Set<string>()
  for (const value of record.capabilityIds || []) {
    const capabilityId = normalizedCapabilityId(value)
    if (capabilityId) capabilityIds.add(capabilityId)
    if (capabilityIds.size >= MAX_CAPABILITY_IDS) return [...capabilityIds]
  }
  for (const observation of record.observations) {
    const capabilityId = observationCapabilityId(observation)
    if (capabilityId) capabilityIds.add(capabilityId)
    if (capabilityIds.size >= MAX_CAPABILITY_IDS) return [...capabilityIds]
  }
  return [...capabilityIds]
}

export function observationIdentity(observation: TraceEventLogEntry): string | undefined {
  const identity = observation.attributes?.[AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]
  return typeof identity === "string" ? identity : undefined
}

export function terminalObservation(observation: TraceEventLogEntry): boolean {
  return observation.name === "agent.invocation.finish"
    || observation.name === "agent.invocation.error"
    || observation.name === "agent.invocation.cancelled"
    || observation.name === "run.finish"
    || observation.name === "run.error"
}

export function failureEvidenceObservation(observation: TraceEventLogEntry): boolean {
  return observation.name === "run.error"
    || (observation.name === "agent.stream.error" && observation.attributes?.["error.recoverable"] !== true)
}

export function deliveryOutcomeObservation(observation: TraceEventLogEntry): boolean {
  return observation.name === "agent.channel.delivery.effect"
}

export function observationTitle(observation: TraceEventLogEntry | undefined): string | undefined {
  if (observation?.name !== "agent.title.recorded") return
  const value = observation.attributes?.["vitehub.session.title"]
  if (typeof value !== "string") return
  return value.trim().slice(0, MAX_METADATA_STRING_LENGTH) || undefined
}

export function isAppendedObservation(observation: TraceEventLogEntry): boolean {
  return observation.attributes?.[APPENDED_OBSERVATION_ATTRIBUTE] === true
}

export function outcomeObservationPriority(observation: TraceEventLogEntry): number | undefined {
  if (isAppendedObservation(observation)) return -1
  if (failureEvidenceObservation(observation)) return 0
  if (terminalObservation(observation)) return 1
  if (deliveryOutcomeObservation(observation)) return 2
  if (observationTitle(observation)) return 3
}

export function recoverableOutcomeObservation(observation: TraceEventLogEntry): boolean {
  return deliveryOutcomeObservation(observation)
    || observationTitle(observation) !== undefined
    || (observationIdentity(observation) !== undefined && outcomeObservationPriority(observation) !== undefined)
}

export function truncatedObservation(observation: TraceEventLogEntry): TraceEventLogEntry {
  return {
    ...observation,
    attributes: { ...observation.attributes, "vitehub.trace.truncated": true },
  }
}

export function retainedPriorityOutcomes(
  observations: readonly TraceEventLogEntry[],
  limit: number,
): TraceEventLogEntry[] {
  if (limit <= 0) return []
  const identified = new Map<string, TraceEventLogEntry>()
  for (const observation of observations) {
    if (outcomeObservationPriority(observation) === undefined) continue
    const identity = observationIdentity(observation)
    if (identity !== undefined) identified.set(identity, observation)
  }
  const candidates = observations.filter((observation) => {
    if (outcomeObservationPriority(observation) === undefined) return false
    const identity = observationIdentity(observation)
    return identity === undefined || identified.get(identity) === observation
  })
  const hasLifecycleTerminal = candidates.some(observation => outcomeObservationPriority(observation) === 1)
  const retained: TraceEventLogEntry[] = []
  for (const priority of [-1, 0, 1, 2, 3]) {
    const remaining = limit - retained.length
    if (remaining === 0) break
    const available = priority === 0 && hasLifecycleTerminal ? Math.max(0, remaining - 1) : remaining
    const matching = candidates.filter(observation => outcomeObservationPriority(observation) === priority)
    if (available > 0) retained.push(...matching.slice(-available))
  }
  const candidateOrder = new Map(candidates.map((observation, index) => [observation, index]))
  return retained.sort((left, right) => left.sequence - right.sequence
    || (candidateOrder.get(left) ?? 0) - (candidateOrder.get(right) ?? 0))
}

export function prioritizePendingOutcomes(
  pending: TraceEventLogEntry[],
  incoming: TraceEventLogEntry,
  activeCount: number,
  maxCount: number,
): void {
  const limit = Math.max(0, maxCount - activeCount)
  const outcomes = retainedPriorityOutcomes([...pending, incoming], maxCount)
  const ordinary = pending.filter(observation => outcomeObservationPriority(observation) === undefined)
  const ordinaryLimit = Math.max(0, limit - outcomes.length)
  pending.splice(0, pending.length, ...outcomes, ...ordinary.slice(0, ordinaryLimit))
}
