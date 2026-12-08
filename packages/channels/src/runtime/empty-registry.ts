import type { AgentChannelLoader, ChannelDefinitionRegistry, ChannelEventJob, ChannelStore } from "../types.ts"

const registry: ChannelDefinitionRegistry = {}

export const loadAgentChannel: AgentChannelLoader | undefined = undefined

export const store: ChannelStore | undefined = undefined

export const enqueue: ((job: ChannelEventJob) => Promise<unknown>) | undefined = undefined

export default registry
