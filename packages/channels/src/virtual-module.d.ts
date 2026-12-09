declare module "#vitehub/channels/registry" {
  const registry: import("./types.js").ChannelDefinitionRegistry
  export const loadAgentChannel: import("./types.js").AgentChannelLoader | undefined
  export const adapters: Readonly<Record<string, import("./types.js").KnownChannelAdapter>>
  export const store: import("./types.js").ChannelStore | undefined
  export const enqueue: ((job: import("./types.js").ChannelEventJob) => Promise<unknown>) | undefined
  export default registry
}
