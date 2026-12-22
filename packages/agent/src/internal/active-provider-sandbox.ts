import type { AgentInvocationContextStore } from "../types.ts"
import type { ProviderSandboxSession } from "./provider-sandbox.ts"

const activeSandboxes = new WeakMap<AgentInvocationContextStore, ProviderSandboxSession>()

export function activeProviderSandbox(context: AgentInvocationContextStore): ProviderSandboxSession | undefined {
  return activeSandboxes.get(context)
}

export function setActiveProviderSandbox(context: AgentInvocationContextStore, session: ProviderSandboxSession): () => void {
  activeSandboxes.set(context, session)
  return () => {
    if (activeSandboxes.get(context) === session) activeSandboxes.delete(context)
  }
}
