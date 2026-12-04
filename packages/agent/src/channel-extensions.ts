import type { WorkspaceName } from "@vite-hub/workspace"

import type {
  AgentCapabilityDefinition,
  AgentChannelHistory,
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
