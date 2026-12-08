import type { ChannelInboundEvent, ChannelMessage, ChannelMessageOptions, ChannelSendOptions } from "./types.ts"

declare global {
  interface ViteHubChannelDefinitionModules {}
}

export type ChannelDefinitionName = keyof ViteHubChannelDefinitionModules & string

export type ChannelRegistryDefinition<TName extends ChannelDefinitionName>
  = ViteHubChannelDefinitionModules[TName] extends { default?: infer TDefinition }
    ? NonNullable<TDefinition>
    : never

/** The send options of a discovered Channel's adapter. */
export type ChannelDefinitionSendOptions<TDefinition>
  = TDefinition extends { adapter: infer TAdapter } ? ChannelSendOptions<TAdapter> : never

/** The message of a discovered Channel's adapter. */
export type ChannelDefinitionMessage<TDefinition>
  = TDefinition extends { adapter: infer TAdapter } ? ChannelMessage<TAdapter> : never

/** The event that `receive()` of a discovered Channel takes. */
export type ChannelDefinitionInboundEvent<TDefinition>
  = TDefinition extends { adapter: infer TAdapter } ? ChannelInboundEvent<TAdapter> : never

/** The options of `message(id)` of a discovered Channel's adapter. */
export type ChannelDefinitionMessageOptions<TDefinition>
  = TDefinition extends { adapter: infer TAdapter } ? ChannelMessageOptions<TAdapter> : never
