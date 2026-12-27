import {
  markAtomicTerminalReleaseStore,
  markBatchObservationUpdatesStore,
  storeSupportsAtomicTerminalRelease,
  storeSupportsBatchObservationUpdates,
} from "../invocations.ts"
import { registerCreateAndClaimOwner } from "./store-capabilities.ts"
import type { AgentInvocationStore } from "../invocations.ts"

type LazyTargetStore = Required<Omit<AgentInvocationStore, "open" | "createAndClaim">> & Pick<AgentInvocationStore, "open" | "createAndClaim">

export function lazyAgentInvocationStore(open: () => Promise<LazyTargetStore>): Required<AgentInvocationStore> {
  let resolved: LazyTargetStore | undefined
  const load = async () => resolved ??= await open()
  const store: Required<AgentInvocationStore> = {
    open: async () => { await (await load()).open?.() },
    claim: async (...input) => (await load()).claim(...input),
    create: async input => (await load()).create(input),
    createAndClaim: async (input, claimId, leaseMs, claimOptions) => {
      const loaded = await load()
      if (loaded.createAndClaim) return await loaded.createAndClaim(input, claimId, leaseMs, claimOptions)
      const created = await loaded.create(input)
      const claimed = await loaded.claim(created.record.id, claimId, leaseMs, claimOptions)
      return { ...created, claimed }
    },
    delete: async id => (await load()).delete(id),
    deleteUser: async userId => (await load()).deleteUser(userId),
    get: async (...input) => (await load()).get(...input),
    getMany: async (...input) => (await load()).getMany(...input),
    getClaimToken: async id => (await load()).getClaimToken(id),
    getSteps: async id => (await load()).getSteps(id),
    getSummary: async id => (await load()).getSummary(id),
    getSummaries: async ids => (await load()).getSummaries(ids),
    list: async options => (await load()).list(options),
    listAgentNames: async () => (await load()).listAgentNames(),
    listCapabilityIds: async agentName => (await load()).listCapabilityIds(agentName),
    listTriggeredBy: async agentName => (await load()).listTriggeredBy(agentName),
    prune: async options => (await load()).prune(options),
    putStep: async (...input) => (await load()).putStep(...input),
    release: async (id, claimId) => (await load()).release(id, claimId),
    update: async (...input) => (await load()).update(...input),
  }
  registerCreateAndClaimOwner(store)
  markBatchObservationUpdatesStore(store, () => Boolean(resolved && storeSupportsBatchObservationUpdates(resolved)))
  markAtomicTerminalReleaseStore(store, () => Boolean(resolved && storeSupportsAtomicTerminalRelease(resolved)))
  return store
}
