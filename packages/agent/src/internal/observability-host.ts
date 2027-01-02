import type { AgentCapabilityDefinition } from "../types.ts"
import type { AgentEvlogStatus, Observability } from "./observability-types.ts"

const observabilityKey = Symbol.for("vitehub.observability")
const capabilitiesKey = Symbol.for("vitehub.observability.capabilities")
const runnerExportKey = Symbol.for("vitehub.observability.runner-export")

type ObservabilityScope = typeof globalThis & {
  [capabilitiesKey]?: WeakSet<AgentCapabilityDefinition>
  [observabilityKey]?: Observability
  [runnerExportKey]?: AgentCapabilityDefinition
}

// SAFETY: The slot is a well-known global symbol that only setHostObservability() writes.
const scope = globalThis as ObservabilityScope

/** The instance installed by `vitehub({ observability })`. Every Agent receives its Capability. */
export function hostObservability(): Observability | undefined {
  return scope[observabilityKey]
}

function registerHostCapability(capability: AgentCapabilityDefinition): void {
  const capabilities = scope[capabilitiesKey] ??= new WeakSet<AgentCapabilityDefinition>()
  if (capabilities.has(capability)) return
  capabilities.add(capability)
  for (const nested of capability.capabilities ?? []) registerHostCapability(nested)
}

export function setHostObservability(value: Observability | undefined): void {
  if (value) {
    registerHostCapability(value.capability)
    scope[observabilityKey] = value
  }
  else delete scope[observabilityKey]
}

/** The `otlp()` Capability that a runner build adds to each Agent that has none, so the app receives its runs. */
export function hostRunnerExport(): AgentCapabilityDefinition | undefined {
  return scope[runnerExportKey]
}

export function setHostRunnerExport(capability: AgentCapabilityDefinition | undefined): void {
  if (capability) registerHostCapability(capability)
  scope[runnerExportKey] = capability
}

/** Status for the Console. `null` means `vitehub({ observability })` is not set. */
export function observabilityStatus(): AgentEvlogStatus | null {
  return hostObservability()?.status() ?? null
}

/** Recognizes host-injected Capabilities retained by Agent definitions after host shutdown. */
export function isHostObservabilityCapability(capability: AgentCapabilityDefinition): boolean {
  return scope[capabilitiesKey]?.has(capability) ?? false
}
