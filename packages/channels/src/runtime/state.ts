import discoveredRegistry, { adapters as discoveredAdapters, enqueue as discoveredEnqueue, loadAgentChannel as discoveredAgentChannel, store as discoveredStore } from "#vitehub/channels/registry"
import { isPlainObject } from "@vite-hub/internal/object"
import { unavailableCapabilities } from "@vite-hub/runtime/capabilities"

import { createChannel, runChannelHandler } from "../client.ts"
import { defineChannel, isChannelDefinition, validateChannelDefinition } from "../definition.ts"

import { blueskyCapabilities, stripeCapabilities, webhookCapabilities } from "../capabilities.ts"
import type { ChannelCapabilities } from "../capabilities.ts"
import type { CreateChannelOptions } from "../client.ts"
import type { AgentChannelLoader, ChannelClient, ChannelDefinition, ChannelDefinitionRegistry, ChannelDeliveryOptions, ChannelEventJob, ChannelFirehoseOptions, ChannelMessageHandle, ChannelMessageOutcome, ChannelPullOptions, KnownChannelAdapter } from "../types.ts"
import type { ChannelDefinitionClient, ChannelDefinitionName, ChannelRegistryDefinition } from "../registry-types.ts"
import { channelErrors, channelsErrorDiagnostics } from "../error-diagnostics.ts"

let registryOverride: { agentChannel?: AgentChannelLoader, options: CreateChannelOptions, registry: ChannelDefinitionRegistry } | undefined
let channels = new Map<string, Promise<ChannelClient<unknown, unknown, unknown, unknown>>>()
const loaded = new Map<string, ChannelClient<unknown, unknown, unknown, unknown>>()

const notLoaded = "ViteHub cannot read the adapter of this Channel before it loads. Call `loadCapabilities()` to read the flags of its adapter without calling an operation."

const unloadedCapabilities: ChannelCapabilities = unavailableCapabilities({
  send: false,
  pull: false,
  firehose: false,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, notLoaded)

const knownCapabilities: Readonly<Record<KnownChannelAdapter, ChannelCapabilities>> = {
  bluesky: blueskyCapabilities,
  stripe: stripeCapabilities,
  webhook: webhookCapabilities,
}

function peekCapabilities(name: string): ChannelCapabilities | undefined {
  const known = registryOverride ? undefined : Object.hasOwn(discoveredAdapters, name) ? discoveredAdapters[name] : undefined
  return known ? knownCapabilities[known] : undefined
}

/**
 * Replaces the discovered Channels, and the Channels that Agents define inline, for tests and custom hosts. `options`
 * replaces the store and the Queue of `receive()`.
 */
export function setChannelRuntimeRegistry(registry: ChannelDefinitionRegistry | undefined, loadAgentChannel?: AgentChannelLoader, options: CreateChannelOptions = {}): void {
  registryOverride = registry ? { registry, options, ...(loadAgentChannel ? { agentChannel: loadAgentChannel } : {}) } : undefined
  channels = new Map()
  loaded.clear()
}

function getChannelOptions(): CreateChannelOptions {
  if (registryOverride) return registryOverride.options
  return { ...(discoveredStore ? { store: discoveredStore } : {}), ...(discoveredEnqueue ? { enqueue: discoveredEnqueue } : {}) }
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

async function resolveDefinition(name: string): Promise<ChannelDefinition> {
  const definition = await loadChannelDefinition(name) ?? await loadAgentChannelDefinition(name)
  if (!definition) {
    throw channelsErrorDiagnostics.CHANNELS_R0002({ message: `[vitehub] No Channel Definition was discovered for "${name}", and no Agent defines it inline.` })
  }
  return definition
}

async function resolveChannel(name: string): Promise<ChannelClient<unknown, unknown, unknown, unknown>> {
  // SAFETY: A discovered Channel has one adapter; useChannel() types its message and send options from the registry.
  return createChannel(name, await resolveDefinition(name), getChannelOptions()) as ChannelClient<unknown, unknown, unknown, unknown>
}

/**
 * Runs the `on` handler of one event that `receive()` queued. The generated `vitehub-channels` Queue calls it. It
 * throws when the handler throws or returns a failed `Result`, so the Queue retries the job.
 */
export async function runChannelEvent(job: ChannelEventJob): Promise<void> {
  await runChannelHandler(job.channel, (await resolveDefinition(job.channel)).on, job.event)
}

function resolveCachedChannel(name: string): Promise<ChannelClient<unknown, unknown, unknown, unknown>> {
  const cache = channels
  const existing = cache.get(name)
  if (existing) return existing
  const pending = resolveChannel(name).then((channel) => {
    if (cache === channels) loaded.set(name, channel)
    return channel
  }, (cause: unknown) => {
    if (cache.get(name) === pending) cache.delete(name)
    throw cause
  })
  cache.set(name, pending)
  return pending
}

/**
 * The Channel with this name from `server/channels`, or else the Channel with this name that an Agent defines inline,
 * such as `defineAgent({ channels: { slack: slack() } })`. `send()` and `receive()` work from any server code, such as a
 * Schedule or a Daemon.
 */
export function useChannel<const TName extends ChannelDefinitionName>(name: TName): ChannelDefinitionClient<ChannelRegistryDefinition<TName>>
export function useChannel<
  TName extends string,
>(name: string extends TName ? TName : never): ChannelClient<Record<string, unknown> | undefined, string | object, unknown, Record<string, unknown> | undefined>
export function useChannel(name: string): ChannelClient<unknown, unknown, unknown, unknown> {
  if (typeof name !== "string" || name.trim().length === 0) {
    throw channelsErrorDiagnostics.CHANNELS_R0003({ message: "`useChannel()` requires a non-empty channel name." })
  }

  const onMessage = async (id: string, options: unknown, run: (message: ChannelMessageHandle<unknown>) => Promise<ChannelMessageOutcome>): Promise<ChannelMessageOutcome> => {
    let channel: ChannelClient<unknown, unknown, unknown, unknown>
    try {
      channel = await resolveCachedChannel(name)
    }
    catch (cause) {
      return [channelErrors.CHANNEL_DEFINITION_FAILED({ cause, channel: name }), undefined]
    }
    return await run(channel.message(id, options))
  }

  return {
    name,
    get capabilities() {
      return loaded.get(name)?.capabilities ?? peekCapabilities(name) ?? unloadedCapabilities
    },
    get capabilitiesLoaded() {
      return loaded.has(name) || peekCapabilities(name) !== undefined
    },
    async loadCapabilities() {
      try {
        return [undefined, (await resolveCachedChannel(name)).capabilities]
      }
      catch (cause) {
        return [channelErrors.CHANNEL_DEFINITION_FAILED({ cause, channel: name }), undefined]
      }
    },
    message(id: string, options?: unknown) {
      return {
        id,
        update: async (message: unknown) => await onMessage(id, options, handle => handle.update(message)),
        delete: async () => await onMessage(id, options, handle => handle.delete()),
        react: async (emoji: string) => await onMessage(id, options, handle => handle.react(emoji)),
      }
    },
    async send(message: unknown, options?: ChannelDeliveryOptions) {
      let channel: ChannelClient<unknown, unknown, unknown, unknown>
      try {
        channel = await resolveCachedChannel(name)
      }
      catch (cause) {
        return [channelErrors.CHANNEL_DEFINITION_FAILED({ cause, channel: name }), undefined]
      }
      return await channel.send(message, options)
    },
    async receive(event: unknown) {
      let channel: ChannelClient<unknown, unknown, unknown, unknown>
      try {
        channel = await resolveCachedChannel(name)
      }
      catch (cause) {
        return [channelErrors.CHANNEL_DEFINITION_FAILED({ cause, channel: name }), undefined]
      }
      return await channel.receive(event)
    },
    async pull(options?: ChannelPullOptions) {
      let channel: ChannelClient<unknown, unknown, unknown, unknown>
      try {
        channel = await resolveCachedChannel(name)
      }
      catch (cause) {
        return [channelErrors.CHANNEL_DEFINITION_FAILED({ cause, channel: name }), undefined]
      }
      return await channel.pull(options)
    },
    async firehose(options: ChannelFirehoseOptions) {
      let channel: ChannelClient<unknown, unknown, unknown, unknown>
      try {
        channel = await resolveCachedChannel(name)
      }
      catch (cause) {
        return [channelErrors.CHANNEL_DEFINITION_FAILED({ cause, channel: name }), undefined]
      }
      return await channel.firehose(options)
    },
  }
}
