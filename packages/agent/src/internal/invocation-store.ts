import { invariant } from "@vite-hub/internal/invariant"

import type { AgentInvocations, AgentInvocationStore } from "../invocations.ts"

const registryKey: unique symbol = Symbol.for("vitehub.agent.invocation-store")

type InvocationStoreRuntime = { [registryKey]?: WeakMap<AgentInvocations, AgentInvocationStore> }

function registry(): WeakMap<AgentInvocations, AgentInvocationStore> {
  // SAFETY: InvocationStoreRuntime adds only optional symbol-keyed state to the global object.
  const state = globalThis as InvocationStoreRuntime
  return state[registryKey] ??= new WeakMap()
}

/** Records the store of a journal, so code that writes runs without an Agent, such as OTLP ingest, reaches it. */
export function registerAgentInvocationsStore(journal: AgentInvocations, store: AgentInvocationStore): void {
  registry().set(journal, store)
}

export function agentInvocationsStore(journal: AgentInvocations): AgentInvocationStore {
  const store = registry().get(journal)
  invariant(store, "every journal from defineAgentInvocations() registers its store")
  return store
}
