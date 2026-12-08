import type { ChannelClientFor } from "./types.ts"

declare global {
  interface ViteHubChannelDefinitionModules {}
}

export type ChannelDefinitionName = keyof ViteHubChannelDefinitionModules & string

export type ChannelRegistryDefinition<TName extends ChannelDefinitionName>
  = ViteHubChannelDefinitionModules[TName] extends { default?: infer TDefinition }
    ? NonNullable<TDefinition>
    : never

export type ChannelDefinitionClient<TDefinition>
  = TDefinition extends { adapter: infer TAdapter } ? ChannelClientFor<TAdapter> : never
