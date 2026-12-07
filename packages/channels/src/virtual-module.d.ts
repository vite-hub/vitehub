declare module "#vitehub/channels/registry" {
  const registry: import("./types.js").ChannelDefinitionRegistry
  export const loadAgentChannel: import("./types.js").AgentChannelLoader | undefined
  export const store: import("./types.js").ChannelStore | undefined
  export const enqueue: ((job: import("./types.js").ChannelEventJob) => Promise<unknown>) | undefined
  export default registry
}
