import type { AgentDriver } from "../types.ts"

let deriveChannelDriverAgent: ((agent: object, driver: AgentDriver) => object) | undefined

/** Register the function that builds the Agent a Channel Driver runs. The Agent module sets it when it loads. */
export function setChannelDriverAgentDeriver(derive: (agent: object, driver: AgentDriver) => object): void {
  deriveChannelDriverAgent = derive
}

/** The Agent that a Channel Driver copy derives from: its Driver is the one the Agent Definition sets. */
export const channelDriverSourceSymbol: unique symbol = Symbol.for("vitehub.channelDriverSource")

export interface ChannelDriverAgent {
  agent: object
  channel: string
}

/** The Channels of an Agent that set their own Driver, each with the Agent that runs its Invocations. */
export function channelDriverAgents(agent: object): ChannelDriverAgent[] {
  const channels: unknown = Reflect.get(agent, "channels")
  if (!deriveChannelDriverAgent || typeof channels !== "object" || channels === null) return []
  const found: ChannelDriverAgent[] = []
  for (const [channel, definition] of Object.entries(channels)) {
    const driver: unknown = definition && typeof definition === "object" ? Reflect.get(definition, "driver") : undefined
    if (!driver || typeof driver !== "object") continue
    // SAFETY: The Channel definition validated this Driver when the Agent was defined.
    found.push({ agent: deriveChannelDriverAgent(agent, driver as AgentDriver), channel })
  }
  return found
}
