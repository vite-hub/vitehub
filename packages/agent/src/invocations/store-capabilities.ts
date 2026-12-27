import type { AgentInvocationStore } from "../invocations.ts"

const batchObservationUpdatesSymbol = Symbol.for("vitehub.agentInvocationBatchObservationUpdates")
const atomicTerminalReleaseSymbol = Symbol.for("vitehub.agentInvocationAtomicTerminalRelease")
export const confirmPendingOnRunningSymbol: symbol = Symbol.for("vitehub.agentInvocationConfirmPendingOnRunning")

const boundCreateAndClaimOwners = new WeakMap<Function, { claim: Function, create: Function }>()

export function registerCreateAndClaimOwner<T extends AgentInvocationStore>(store: T): T {
  if (typeof store.createAndClaim === "function") {
    boundCreateAndClaimOwners.set(store.createAndClaim, { claim: store.claim, create: store.create })
  }
  return store
}

export function canUseStoreCreateAndClaim(
  store: AgentInvocationStore,
): store is AgentInvocationStore & Required<Pick<AgentInvocationStore, "createAndClaim">> {
  if (typeof store.createAndClaim !== "function") return false
  const owner = boundCreateAndClaimOwners.get(store.createAndClaim)
  return !owner || (store.create === owner.create && store.claim === owner.claim)
}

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
