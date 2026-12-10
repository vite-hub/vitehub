import discoveredRegistry, { adapters as discoveredAdapters, enqueue as discoveredEnqueue, loadAgentChannel as discoveredAgentChannel, store as discoveredStore } from "#vitehub/channels/registry"
import { isPlainObject } from "@vite-hub/internal/object"
import { inspectCapabilities, unavailableCapabilities } from "@vite-hub/runtime/capabilities"

import { createChannel, readChannelCursors, runChannelHandler } from "../client.ts"
import type { ChannelKeptCursors } from "../client.ts"
import { defineChannel, isChannelDefinition, validateChannelDefinition } from "../definition.ts"

import { blueskyCapabilities, stripeCapabilities, webhookCapabilities } from "../capabilities.ts"
import type { ChannelCapabilities } from "../capabilities.ts"
import type { CreateChannelOptions } from "../client.ts"
import type { AgentChannelLoader, ChannelClient, ChannelDefinition, ChannelDefinitionRegistry, ChannelDeliveryOptions, ChannelEventJob, ChannelFirehoseOptions, ChannelMessageHandle, ChannelMessageOutcome, ChannelPullOptions, KnownChannelAdapter } from "../types.ts"
import type { ChannelDefinitionClient, ChannelDefinitionName, ChannelRegistryDefinition } from "../registry-types.ts"
import { channelErrors, channelsErrorDiagnostics } from "../error-diagnostics.ts"

type RuntimeClient = ChannelClient<unknown, unknown, unknown, unknown>

interface ChannelRuntime {
  registry: ChannelDefinitionRegistry
  knownAdapters?: Readonly<Record<string, KnownChannelAdapter>>
  agentChannel: AgentChannelLoader | undefined
  options: CreateChannelOptions
  channels: Map<string, Promise<RuntimeClient>>
  loaded: Map<string, RuntimeClient>
}

interface RuntimeConfiguration {
  override?: ChannelRuntime
}

const runtimeKey = Symbol.for("vitehub.channels.runtime.v1")
let discovery: { configuration: RuntimeConfiguration, runtime: ChannelRuntime } | undefined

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

function peekCapabilities(name: string, runtime: ChannelRuntime): ChannelCapabilities | undefined {
  const { knownAdapters } = runtime
  const known = knownAdapters && Object.hasOwn(knownAdapters, name) ? knownAdapters[name] : undefined
  return known ? knownCapabilities[known] : undefined
}

/**
 * Replaces the discovered Channels, and the Channels that Agents define inline, for tests and custom hosts. `options`
 * replaces the store and the Queue of `receive()`. The override and its cache are shared across installed copies.
 */
export function setChannelRuntimeRegistry(registry: ChannelDefinitionRegistry | undefined, loadAgentChannel?: AgentChannelLoader, options: CreateChannelOptions = {}): void {
  const configuration: RuntimeConfiguration = registry ? { override: createRuntime(registry, loadAgentChannel, options) } : {}
  Reflect.set(globalThis, runtimeKey, configuration)
}

function createRuntime(registry: ChannelDefinitionRegistry, agentChannel: AgentChannelLoader | undefined, options: CreateChannelOptions): ChannelRuntime {
  return { registry, agentChannel, options, channels: new Map(), loaded: new Map() }
}

function isRuntimeConfiguration(value: unknown): value is RuntimeConfiguration {
  return isPlainObject(value) && (value.override === undefined || isPlainObject(value.override))
}

function runtimeConfiguration(): RuntimeConfiguration {
  const value: unknown = Reflect.get(globalThis, runtimeKey)
  if (isRuntimeConfiguration(value)) return value
  const configuration: RuntimeConfiguration = {}
  Reflect.set(globalThis, runtimeKey, configuration)
  return configuration
}

function getRuntime(): ChannelRuntime {
  const configuration = runtimeConfiguration()
  if (configuration.override) return configuration.override
  if (discovery?.configuration !== configuration) {
    discovery = {
      configuration,
      runtime: {
        ...createRuntime(discoveredRegistry, discoveredAgentChannel, {
          ...(discoveredStore ? { store: discoveredStore } : {}),
          ...(discoveredEnqueue ? { enqueue: discoveredEnqueue } : {}),
        }),
        knownAdapters: discoveredAdapters,
      },
    }
  }
  return discovery.runtime
}

function toChannelDefinition(loaded: unknown): ChannelDefinition | undefined {
  if (isChannelDefinition(loaded)) return loaded
  if (isPlainObject(loaded) && Object.hasOwn(loaded, "adapter")) {
    validateChannelDefinition(loaded)
    return defineChannel(loaded)
  }
  return undefined
}

async function loadAgentChannelDefinition(name: string, runtime: ChannelRuntime): Promise<ChannelDefinition | undefined> {
  const adapter = await runtime.agentChannel?.(name)
  if (adapter === undefined) return undefined
  return toChannelDefinition(isChannelDefinition(adapter) ? adapter : { adapter })
}

/** Loads a discovered Channel Definition by name. `@vite-hub/agent` uses it to resolve `defineAgent({ channels: [name] })`. */
export async function loadChannelDefinition(name: string): Promise<ChannelDefinition | undefined> {
  return await loadRegisteredChannel(name, getRuntime().registry)
}

async function loadRegisteredChannel(name: string, registry: ChannelDefinitionRegistry): Promise<ChannelDefinition | undefined> {
  const entry = Object.hasOwn(registry, name) ? registry[name] : undefined
  if (!entry) return undefined
  let loaded: unknown = await entry()
  if (isChannelDefinition(loaded)) return loaded
  if (isPlainObject(loaded) && Object.hasOwn(loaded, "default")) loaded = loaded.default
  return toChannelDefinition(loaded)
}

async function resolveDefinition(name: string, runtime: ChannelRuntime): Promise<ChannelDefinition> {
  const definition = await loadRegisteredChannel(name, runtime.registry) ?? await loadAgentChannelDefinition(name, runtime)
  if (!definition) {
    throw channelsErrorDiagnostics.CHANNELS_R0002({ message: `[vitehub] No Channel Definition was discovered for "${name}", and no Agent defines it inline.` })
  }
  return definition
}

async function resolveChannel(name: string, runtime: ChannelRuntime): Promise<RuntimeClient> {
  // SAFETY: A discovered Channel has one adapter; useChannel() types its message and send options from the registry.
  return createChannel(name, await resolveDefinition(name, runtime), runtime.options) as RuntimeClient
}

/**
 * Runs the `on` handler of one event that `receive()` queued. The generated `vitehub-channels` Queue calls it. It
 * throws when the handler throws or returns a failed `Result`, so the Queue retries the job.
 */
export async function runChannelEvent(job: ChannelEventJob): Promise<void> {
  await runChannelHandler(job.channel, (await resolveDefinition(job.channel, getRuntime())).on, job.event)
}

function resolveCachedChannel(name: string): Promise<RuntimeClient> {
  const runtime = getRuntime()
  const existing = runtime.channels.get(name)
  if (existing) return existing
  const pending = resolveChannel(name, runtime).then((channel) => {
    runtime.loaded.set(name, channel)
    return channel
  }, (cause: unknown) => {
    if (runtime.channels.get(name) === pending) runtime.channels.delete(name)
    throw cause
  })
  runtime.channels.set(name, pending)
  return pending
}

/** One Channel with its driver, the operations of its adapter, and the cursors that its store keeps. */
export interface ChannelCursorInfo {
  channel: string
  cursorScope: "runtime" | "store"
  cursors: ChannelKeptCursors
  driver: string
  firehose: boolean
  pull: boolean
}

/** Reads the visible cursors of each discovered Channel, or of the one discovered Channel `name`. */
export async function inspectChannelCursors(name?: string): Promise<ChannelCursorInfo[]> {
  const runtime = getRuntime()
  if (name !== undefined && !Object.hasOwn(runtime.registry, name)) {
    throw channelsErrorDiagnostics.CHANNELS_R0002({ message: `[vitehub] No Channel Definition was discovered for "${name}".` })
  }
  const names = name === undefined ? Object.keys(runtime.registry).sort() : [name]
  const cursorScope = runtime.options.store?.cursors ? "store" : "runtime"
  return await Promise.all(names.map(async (channel) => {
    const client = await resolveCachedChannel(channel)
    return {
      channel,
      cursorScope,
      cursors: await readChannelCursors(client),
      driver: inspectCapabilities(client.capabilities)?.driver ?? "unknown",
      firehose: client.capabilities.firehose,
      pull: client.capabilities.pull,
    }
  }))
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
      const runtime = getRuntime()
      return runtime.loaded.get(name)?.capabilities ?? peekCapabilities(name, runtime) ?? unloadedCapabilities
    },
    get capabilitiesLoaded() {
      const runtime = getRuntime()
      return runtime.loaded.has(name) || peekCapabilities(name, runtime) !== undefined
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
