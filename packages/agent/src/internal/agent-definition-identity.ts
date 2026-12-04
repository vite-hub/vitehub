import { agentLayerParents } from "../agent-layers.ts"
import { readDiscoveredAgentName } from "./discovered-agent-name.ts"
import { createAgentEnvIdentity } from "./env-identity.ts"

import type { AgentHostIdentity } from "../types.ts"

/**
 * Names of the Agents that a registered Agent Definition extends, nearest first. Connection access rules
 * fall back to theirs. An inline Definition that is not discovered under `server/agents/` gets none.
 */
export function agentParentNames(agent: object, name: string): string[] {
  if (!readDiscoveredAgentName(agent)) return []
  const names: string[] = []
  for (const parent of agentLayerParents(agent)) {
    const explicitName: unknown = Reflect.get(parent, "name")
    const parentName = typeof explicitName === "string" && explicitName ? explicitName : readDiscoveredAgentName(parent)
    if (parentName && parentName !== name && !names.includes(parentName)) names.push(parentName)
  }
  return names
}

/**
 * The Env identity of an Agent Definition, for code that acts as the Agent outside an Invocation, such as a Channel
 * trigger. A Definition without an explicit or discovered name gets none, as in an Invocation.
 */
export function agentDefinitionEnvIdentity(agent: object, hostIdentity?: AgentHostIdentity): Readonly<AgentHostIdentity> | undefined {
  const explicitName: unknown = Reflect.get(agent, "name")
  const name = typeof explicitName === "string" && explicitName ? explicitName : readDiscoveredAgentName(agent)
  if (!name) return undefined
  return createAgentEnvIdentity({ ...hostIdentity, name }, name, agentParentNames(agent, name))
}
