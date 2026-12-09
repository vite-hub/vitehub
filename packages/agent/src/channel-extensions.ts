import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { ForgeChannelKind, GmailMessage } from "@vite-hub/channels/adapters"
import type { WorkspaceName } from "@vite-hub/workspace"

import type { AgentChannelOptions } from "./channels/channel-adapter.ts"
import type { GmailChannel } from "./channels/gmail.ts"
import type { ForgeAgentChannelOptions, ForgejoAgentChannelOptions, GitHubAgentChannelOptions } from "./channels/github-options.ts"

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

type ForgeInstanceOptionName = "history" | "message" | "baseUrl" | "token" | "webhookSecret" | "sync"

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

  interface ForgeAdapterContext extends AgentCallbackContext {}

  interface GitHubAdapterExtensionOptions<TData, TMethods, THistoryItem> extends Omit<GitHubAgentChannelOptions, "history" | "message"> {
    history?: AgentChannelHistory<THistoryItem>
    message?: {
      data?: StandardSchemaV1<unknown, TData>
      methods?: TMethods & AgentChannelMessageMethods<AgentRuntimeConfig, TData>
    }
  }

  interface GitLabAdapterExtensionOptions<TData, TMethods, THistoryItem> extends Omit<ForgeAgentChannelOptions, ForgeInstanceOptionName> {
    history?: AgentChannelHistory<THistoryItem>
    message?: {
      data?: StandardSchemaV1<unknown, TData>
      methods?: TMethods & AgentChannelMessageMethods<AgentRuntimeConfig, TData>
    }
  }

  interface ForgejoAdapterExtensionOptions<TData, TMethods, THistoryItem> extends Omit<ForgejoAgentChannelOptions, ForgeInstanceOptionName> {
    history?: AgentChannelHistory<THistoryItem>
    message?: {
      data?: StandardSchemaV1<unknown, TData>
      methods?: TMethods & AgentChannelMessageMethods<AgentRuntimeConfig, TData>
    }
  }

  interface ForgeAdapterDefinitions<TKind extends ForgeChannelKind, TData, TMethods, TWorkspace extends boolean> {
    definition: AgentChannelDefinitionOf<AgentRuntimeConfig, TKind, TData, TMethods extends AgentChannelMessageMethods<AgentRuntimeConfig, TData> ? TMethods : Record<never, never>>
      & (TWorkspace extends true ? { capabilities: readonly [AgentCapabilityDefinition & { workspace: NonNullable<AgentCapabilityDefinition["workspace"]> }, ...AgentCapabilityDefinition[]] } : unknown)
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
