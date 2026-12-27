import type { AgentInvocationStore } from "../invocations.ts"

const batchObservationUpdatesSymbol = Symbol.for("vitehub.agentInvocationBatchObservationUpdates")
const atomicTerminalReleaseSymbol = Symbol.for("vitehub.agentInvocationAtomicTerminalRelease")
const createAndClaimSymbol = Symbol.for("vitehub.agentInvocationCreateAndClaim")
export const confirmPendingOnRunningSymbol: symbol = Symbol.for("vitehub.agentInvocationConfirmPendingOnRunning")

export function registerCreateAndClaimOwner<T extends AgentInvocationStore>(store: T): T {
  const { claim, create, createAndClaim } = store
  if (typeof createAndClaim === "function") {
    Object.defineProperty(store, createAndClaimSymbol, {
      get: () => store.create === create && store.claim === claim && store.createAndClaim === createAndClaim,
    })
  }
  return store
}

export function canUseStoreCreateAndClaim(
  store: AgentInvocationStore,
): store is AgentInvocationStore & Required<Pick<AgentInvocationStore, "createAndClaim">> {
  return typeof store.createAndClaim === "function" && Reflect.get(store, createAndClaimSymbol) === true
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
