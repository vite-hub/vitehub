import type { AgentChannelLoader, ChannelDefinitionRegistry, ChannelEventJob, ChannelStore, KnownChannelAdapter } from "../types.ts"

const registry: ChannelDefinitionRegistry = {}

export const loadAgentChannel: AgentChannelLoader | undefined = undefined

export const adapters: Readonly<Record<string, KnownChannelAdapter>> = {}

export const store: ChannelStore | undefined = undefined

export const enqueue: ((job: ChannelEventJob) => Promise<unknown>) | undefined = undefined

export default registry
