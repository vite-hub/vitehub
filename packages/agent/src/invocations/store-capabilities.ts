import type { AgentInvocationStore } from "../invocations.ts"

const batchObservationUpdatesSymbol = Symbol.for("vitehub.agentInvocationBatchObservationUpdates")
const atomicTerminalReleaseSymbol = Symbol.for("vitehub.agentInvocationAtomicTerminalRelease")
export const confirmPendingOnRunningSymbol: symbol = Symbol.for("vitehub.agentInvocationConfirmPendingOnRunning")

export function markBatchObservationUpdatesStore<T extends AgentInvocationStore>(store: T, supported: () => boolean = () => true): T {
  return Object.defineProperty(store, batchObservationUpdatesSymbol, { get: supported })
}

export function storeSupportsBatchObservationUpdates(store: AgentInvocationStore): boolean {
  return Reflect.get(store, batchObservationUpdatesSymbol) === true
}

export function markAtomicTerminalReleaseStore<T extends AgentInvocationStore>(store: T, supported: () => boolean = () => true): T {
  return Object.defineProperty(store, atomicTerminalReleaseSymbol, { get: supported })
}

export function storeSupportsAtomicTerminalRelease(store: AgentInvocationStore): boolean {
  return Reflect.get(store, atomicTerminalReleaseSymbol) === true
}
