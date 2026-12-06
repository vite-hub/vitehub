import discoveredRegistry, { loadAgentChannel as discoveredAgentChannel, store } from "#vitehub/channels/registry"
import { isPlainObject } from "@vite-hub/internal/object"

import { createChannel } from "../client.ts"
import { defineChannel, isChannelDefinition, validateChannelDefinition } from "../definition.ts"

import type { AgentChannelLoader, ChannelClient, ChannelDefinition, ChannelDefinitionRegistry, ChannelDeliveryOptions } from "../types.ts"
import type {
  ChannelDefinitionMessage,
  ChannelDefinitionName,
  ChannelDefinitionSendOptions,
  ChannelRegistryDefinition,
} from "../registry-types.ts"
import { channelErrors, channelsErrorDiagnostics } from "../error-diagnostics.ts"

let registryOverride: { agentChannel?: AgentChannelLoader, registry: ChannelDefinitionRegistry } | undefined
let channels = new Map<string, Promise<ChannelClient<unknown, unknown>>>()

/** Replaces the discovered Channels, and the Channels that Agents define inline, for tests and custom hosts. */
export function setChannelRuntimeRegistry(registry: ChannelDefinitionRegistry | undefined, loadAgentChannel?: AgentChannelLoader): void {
  registryOverride = registry ? { registry, ...(loadAgentChannel ? { agentChannel: loadAgentChannel } : {}) } : undefined
  channels = new Map()
}

function getRegistry(): ChannelDefinitionRegistry {
  return registryOverride ? registryOverride.registry : discoveredRegistry
}

function getAgentChannelLoader(): AgentChannelLoader | undefined {
  return registryOverride ? registryOverride.agentChannel : discoveredAgentChannel
}

function toChannelDefinition(loaded: unknown): ChannelDefinition | undefined {
  if (isChannelDefinition(loaded)) return loaded
  if (isPlainObject(loaded) && Object.hasOwn(loaded, "adapter")) {
    validateChannelDefinition(loaded)
    return defineChannel(loaded)
  }
  return undefined
}

async function loadAgentChannelDefinition(name: string): Promise<ChannelDefinition | undefined> {
  const adapter = await getAgentChannelLoader()?.(name)
  if (adapter === undefined) return undefined
  return toChannelDefinition(isChannelDefinition(adapter) ? adapter : { adapter })
}

/** Loads a discovered Channel Definition by name. `@vite-hub/agent` uses it to resolve `defineAgent({ channels: [name] })`. */
export async function loadChannelDefinition(name: string): Promise<ChannelDefinition | undefined> {
  const registry = getRegistry()
  const entry = Object.hasOwn(registry, name) ? registry[name] : undefined
  if (!entry) return undefined
  let loaded: unknown = await entry()
  if (isChannelDefinition(loaded)) return loaded
  if (isPlainObject(loaded) && Object.hasOwn(loaded, "default")) loaded = loaded.default
  return toChannelDefinition(loaded)
}

async function resolveChannel(name: string): Promise<ChannelClient<unknown, unknown>> {
  const definition = await loadChannelDefinition(name) ?? await loadAgentChannelDefinition(name)
  if (!definition) {
    throw channelsErrorDiagnostics.CHANNELS_R0002({ message: `[vitehub] No Channel Definition was discovered for "${name}", and no Agent defines it inline.` })
  }
  // SAFETY: A discovered Channel has one adapter; useChannel() types its message and send options from the registry.
  return createChannel(name, definition, { store }) as ChannelClient<unknown, unknown>
}

function resolveCachedChannel(name: string): Promise<ChannelClient<unknown, unknown>> {
  const cache = channels
  const existing = cache.get(name)
  if (existing) return existing
  const pending = resolveChannel(name).catch((cause: unknown) => {
    if (cache.get(name) === pending) cache.delete(name)
    throw cause
  })
  cache.set(name, pending)
  return pending
}

/**
 * The Channel with this name from `server/channels`, or else the Channel with this name that an Agent defines inline,
 * such as `defineAgent({ channels: { slack: slack() } })`. `send()` works from any server code, such as a Schedule.
 */
export function useChannel<const TName extends ChannelDefinitionName>(name: TName): ChannelClient<ChannelDefinitionSendOptions<ChannelRegistryDefinition<TName>>, ChannelDefinitionMessage<ChannelRegistryDefinition<TName>>>
export function useChannel<
  TName extends string,
>(name: string extends TName ? TName : never): ChannelClient<Record<string, unknown> | undefined, string | object>
export function useChannel(name: string): ChannelClient<unknown, unknown> {
  if (typeof name !== "string" || name.trim().length === 0) {
    throw channelsErrorDiagnostics.CHANNELS_R0003({ message: "`useChannel()` requires a non-empty channel name." })
  }

  return {
    name,
    async send(message: unknown, options?: ChannelDeliveryOptions) {
      let channel: ChannelClient<unknown, unknown>
      try {
        channel = await resolveCachedChannel(name)
      }
      catch (cause) {
        return [channelErrors.CHANNEL_DEFINITION_FAILED({ cause, channel: name }), undefined]
      }
      return await channel.send(message, options)
    },
  }
}
