import { agentDiagnostics } from "../agent-diagnostics.ts"

import type { AgentChannelDefinition, AgentChannels, AgentRuntimeConfig } from "../types.ts"

const definitionsKey = Symbol.for("vitehub.agent.channelDefinitions")
// Copied with Channel records; layer merges combine names for the surviving entries.
const channelNamesKey = Symbol.for("vitehub.agent.channelNames")

type DefinitionsHolder = typeof globalThis & { [definitionsKey]?: Map<string, unknown> }

function channelDefinitions(): Map<string, unknown> {
  return (globalThis as DefinitionsHolder)[definitionsKey] ??= new Map()
}

/**
 * Hands Channels of `server/channels` to the Agent runtime by name. ViteHub adds a call to each Agent module that
 * lists Channels by name, before the module runs, with only the Channels it lists. The route chunk and the public
 * entry can load as separate module instances in dev, so they share one global.
 */
export function registerAgentChannels(definitions: Record<string, unknown>): void {
  const registry = channelDefinitions()
  for (const [name, value] of Object.entries(definitions)) {
    registry.set(name, value !== null && typeof value === "object" && "default" in value ? (value as { default: unknown }).default : value)
  }
}

/** Resolves `defineAgent({ channels: ['slack'] })` to the registered Channels, in order. */
export function namedAgentChannels<TRuntimeConfig extends AgentRuntimeConfig>(
  names: readonly unknown[],
  resolve: (value: unknown, name: string) => AgentChannelDefinition<TRuntimeConfig>,
): AgentChannels<TRuntimeConfig> {
  const registry = channelDefinitions()
  const record: AgentChannels<TRuntimeConfig> = Object.create(null)
  for (const name of names) {
    if (typeof name !== "string" || !name.trim()) {
      throw agentDiagnostics.AGENT_R0425({ message: "[vitehub] defineAgent({ channels }) lists Channel names, such as ['slack'], from server/channels." })
    }
    if (Object.hasOwn(record, name)) {
      throw agentDiagnostics.AGENT_R0425({ message: `[vitehub] defineAgent({ channels }) lists the Channel "${name}" twice.` })
    }
    if (!registry.has(name)) {
      throw agentDiagnostics.AGENT_R0425({ message: `[vitehub] The Agent lists the Channel "${name}", which is not registered. ViteHub registers server/channels/${name}.ts when it builds an Agent in server/agents. In other code, pass the Channel inline: channels: { ${name}: channel }.` })
    }
    record[name] = resolve(registry.get(name), name)
  }
  Object.defineProperty(record, channelNamesKey, { enumerable: true, value: [...names] })
  return record
}

/** The Channel names of `defineAgent({ channels: [...] })`, or undefined for Channels that the Agent defines inline. */
export function agentChannelNames(channels: unknown): readonly string[] | undefined {
  if (channels === null || typeof channels !== "object") return undefined
  const names: unknown = (channels as Record<PropertyKey, unknown>)[channelNamesKey]
  return Array.isArray(names) ? names as readonly string[] : undefined
}

/** Merge Channel definitions and their named ownership with the same per-key replacement rule. */
export function mergeAgentChannels(parent: Record<string, unknown>, child: Record<string, unknown>): Record<string, unknown> {
  const channels = { ...parent, ...child }
  const inherited = agentChannelNames(parent)?.filter(name => !Object.hasOwn(child, name)) ?? []
  const names = [...new Set([...inherited, ...(agentChannelNames(child) ?? [])])]
  if (names.length) Object.defineProperty(channels, channelNamesKey, { enumerable: true, value: names })
  else Reflect.deleteProperty(channels, channelNamesKey)
  return channels
}

/** The Agent that lists each Channel by name. Two Agents cannot answer the same Channel. */
export function namedChannelHosts(agents: Record<string, unknown>): Record<string, string> {
  const hosts: Record<string, string> = Object.create(null)
  for (const [agentName, agent] of Object.entries(agents)) {
    const options = agent !== null && typeof agent === "object"
      ? agent as { channels?: unknown, __vitehubWorkspaceAgentOptions?: { channels?: unknown } }
      : undefined
    for (const channel of agentChannelNames(options?.channels ?? options?.__vitehubWorkspaceAgentOptions?.channels) ?? []) {
      if (hosts[channel] && hosts[channel] !== agentName) {
        throw agentDiagnostics.AGENT_R0425({ message: `[vitehub] The Agents "${hosts[channel]}" and "${agentName}" both list the Channel "${channel}". A Channel sends its messages to one Agent.` })
      }
      hosts[channel] = agentName
    }
  }
  return hosts
}

function agentChannelRecord(agent: unknown): Record<string, unknown> | undefined {
  const loaded = agent !== null && typeof agent === "object" && "default" in agent ? (agent as { default: unknown }).default : agent
  if (loaded === null || typeof loaded !== "object") return undefined
  const options = loaded as { channels?: unknown, __vitehubWorkspaceAgentOptions?: { channels?: unknown } }
  const channels = options.channels ?? options.__vitehubWorkspaceAgentOptions?.channels
  return channels !== null && typeof channels === "object" ? channels as Record<string, unknown> : undefined
}

/**
 * The Channel that an Agent defines inline under `name`, such as `defineAgent({ channels: { slack: slack() } })`, so
 * `useChannel(name)` can send through it. A Channel that an Agent lists by name comes from `server/channels`.
 */
export async function loadInlineAgentChannel(agents: Record<string, () => unknown>, name: string): Promise<unknown> {
  const found: { agent: string, channel: unknown }[] = []
  for (const [agent, load] of Object.entries(agents)) {
    const channels = agentChannelRecord(await load())
    if (!channels || !Object.hasOwn(channels, name) || agentChannelNames(channels)?.includes(name)) continue
    found.push({ agent, channel: channels[name] })
  }
  if (found.length > 1) {
    throw agentDiagnostics.AGENT_R0425({ message: `[vitehub] The Agents "${found[0]!.agent}" and "${found[1]!.agent}" both define the Channel "${name}" inline. Give each Channel its own name, or move it to server/channels/${name}.ts.` })
  }
  return found[0]?.channel
}
