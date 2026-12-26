import type { AgentInvocationStore } from "../invocations.ts"

export function lazyAgentInvocationStore(open: () => Promise<Required<Omit<AgentInvocationStore, "open">> & Pick<AgentInvocationStore, "open">>): Required<AgentInvocationStore> {
  return {
    open: async () => { await (await open()).open?.() },
    claim: async (...input) => (await open()).claim(...input),
    create: async input => (await open()).create(input),
    delete: async id => (await open()).delete(id),
    deleteUser: async userId => (await open()).deleteUser(userId),
    get: async (...input) => (await open()).get(...input),
    getMany: async (...input) => (await open()).getMany(...input),
    getClaimToken: async id => (await open()).getClaimToken(id),
    getSteps: async id => (await open()).getSteps(id),
    getSummary: async id => (await open()).getSummary(id),
    getSummaries: async ids => (await open()).getSummaries(ids),
    list: async options => (await open()).list(options),
    listAgentNames: async () => (await open()).listAgentNames(),
    listCapabilityIds: async agentName => (await open()).listCapabilityIds(agentName),
    listTriggeredBy: async agentName => (await open()).listTriggeredBy(agentName),
    prune: async options => (await open()).prune(options),
    putStep: async (...input) => (await open()).putStep(...input),
    release: async (id, claimId) => (await open()).release(id, claimId),
    update: async (...input) => (await open()).update(...input),
  }
}
