import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { GmailMessage } from "@vite-hub/channels/adapters"
import type { WorkspaceName } from "@vite-hub/workspace"

import type { AgentChannelOptions } from "./channels/channel-adapter.ts"
import type { GmailChannel } from "./channels/gmail.ts"

import type {
  AgentCallbackContext,
  AgentCapabilityDefinition,
  AgentChannelDefinitionOf,
  AgentChannelHistory,
  AgentChannelMessageMethods,
  AgentChannelTriggerContext,
  AgentDriver,
  AgentDurableChannelTriggerContext,
  AgentRuntimeConfig,
  AgentTriggerDefinition,
} from "./types.ts"

declare module "@vite-hub/channels" {
  interface ChannelExtensionOptions {
    instructions?: string
    capabilities?: readonly AgentCapabilityDefinition[]
    driver?: AgentDriver
    history?: AgentChannelHistory
  }

  interface ChannelTriggerDefiner {
    <TInput, TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, CALL_OPTIONS = unknown>(
      definition: AgentTriggerDefinition<TRuntimeConfig, WorkspaceName, TInput, CALL_OPTIONS, AgentDurableChannelTriggerContext<TRuntimeConfig>> & { durableState: true },
    ): typeof definition
    <TInput, TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, CALL_OPTIONS = unknown>(
      definition: AgentTriggerDefinition<TRuntimeConfig, WorkspaceName, TInput, CALL_OPTIONS, AgentChannelTriggerContext<TRuntimeConfig>> & { durableState?: false },
    ): typeof definition
  }
}

declare module "@vite-hub/channels/adapters" {
  interface ChatAdapterContext extends AgentCallbackContext {}

  interface ChatAdapterExtensionOptions<TKind extends string, TData, TMethods, THistoryItem> extends Omit<AgentChannelOptions, "adapter" | "history" | "message"> {
    history?: AgentChannelHistory<THistoryItem>
    message?: {
      data?: StandardSchemaV1<unknown, TData>
      methods?: TMethods & AgentChannelMessageMethods<AgentRuntimeConfig, TData>
    }
  }

  interface GmailAdapterExtensionOptions {
    capabilities?: readonly AgentCapabilityDefinition[]
    driver?: AgentDriver
    dryRun?: boolean
    instructions?: string
    prompt?: (message: GmailMessage) => string
  }

  interface GmailAdapterDefinitions {
    definition: Pick<GmailChannel, "kind" | "message">
  }

  interface ChatAdapterDefinitions<TKind extends string, TData, TMethods> {
    definition: AgentChannelDefinitionOf<AgentRuntimeConfig, TKind, TData, TMethods extends AgentChannelMessageMethods<AgentRuntimeConfig, TData> ? TMethods : Record<never, never>>
  }
}
