/**
 * Agent definition, settings, output carrier, input, and registry types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { AgentInvocations } from "../invocations.ts"
import type { AgentInvocationsSetting } from "../invocations/app.ts"
import type { StreamEvent } from "../messages.ts"
import type { AgentRunEvents } from "../run-events.ts"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { MaybePromise } from "@vite-hub/runtime"
import type { WorkspaceName } from "@vite-hub/workspace"
import type { AgentAdapter, AgentBudgetOptions } from "./adapter.ts"
import type { AgentCapabilitiesInput, AgentCapabilityDefinition, AgentCapabilityHooks } from "./capabilities.ts"
import type { AgentChannelInputs, AgentChannelMessage, AgentChannels, AgentChatOptions, AgentMessageChannelSettings } from "./chat.ts"
import type { AgentDriver } from "./drivers.ts"
import type { AgentHookObserverHooks, AgentInterceptHandler, AgentInvocationHooks, AgentRunCallbackContext, AgentRunContext, AgentRunResult } from "./hooks.ts"
import type { AgentProviderStatus } from "./models.ts"
import type { AgentHealthDescriptor, AgentInvocationContextValues, AgentInvoker, AgentInvokerOptions, AgentRuntimeBinding, AgentRuntimeConfig, AgentRuntimeContext, AgentSandboxDefinition } from "./runtime.ts"
import type { WorkspaceAgentWorkspaceConfig } from "./tools.ts"

export interface AgentDefinitionCliOptions {
  capabilities?: boolean
}

export interface AgentOutputDefinition<TOutput = unknown> {
  maxAttempts?: number
  schema: StandardSchemaV1<unknown, TOutput>
}

export interface AgentUIMessageStreamProjection {
  commentary?: "hidden" | "visible"
  reasoning?: "hidden" | "visible"
  tools?: "hidden" | "full"
}

export type AgentUIMessageStreamProjectionResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
> =
  | AgentUIMessageStreamProjection
  | ((context: AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS, TContextValues>) => MaybePromise<AgentUIMessageStreamProjection>)

/** Hooks accepted by an Agent Definition. `TMessage` types `event.message` in outcome hooks. */
export type AgentDefinitionHooks<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = AgentCapabilityHooks<TRuntimeConfig> & AgentHookObserverHooks & AgentInvocationHooks<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput, TMessage, TData>

type AgentSharedSettings<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TCapabilities extends AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined = AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined,
  TOutput = unknown,
  TData = unknown,
  TIntercept = never,
  TDataInput = TData,
> = {
  /** Run the built-in provider Driver inside this Sandbox. Each invocation opens a new Sandbox session. */
  sandbox?: AgentSandboxDefinition<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  /** Per-invocation token and cost limits. */
  budget?: AgentBudgetOptions
  health?: AgentHealthDescriptor
  capabilities?: TCapabilities
  /**
   * The Channels whose messages this Agent answers: names of Channels in `server/channels`, such as `['slack']`, or
   * Channels defined inline by name, such as `{ slack: defineChannel({ adapter: slack() }) }`.
   */
  channels?: AgentChannelInputs<TRuntimeConfig> | readonly string[]
  cli?: AgentDefinitionCliOptions
  /** Standard Schema for Invocation `data`. ViteHub validates `data` before Capabilities, hooks, and the Driver run. */
  data?: StandardSchemaV1<TDataInput, TData>
  description?: string
  hooks?: AgentCapabilityHooks<TRuntimeConfig> & AgentHookObserverHooks & AgentInvocationHooks<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput | TIntercept, AgentChannelMessage | undefined, TData>
  /** Finishes the Invocation before the Driver runs when it returns a value other than `undefined`. */
  intercept?: AgentInterceptHandler<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData, TIntercept>
  invoker?: AgentInvokerOptions<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues>
  invocations?: AgentInvocationsSetting
  messages?: AgentMessageChannelSettings<TRuntimeConfig>
  name?: string
  runtime?: AgentRuntimeBinding
  runEvents?: AgentRunEvents
  uiMessageStream?: AgentUIMessageStreamProjectionResolver<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  version?: string
  workspace?: WorkspaceAgentWorkspaceConfig
}

export type AgentSettings<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TCapabilities extends AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined = AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined,
  TOutput = unknown,
  TDriver extends AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput> = AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>,
  TData = unknown,
  TIntercept = never,
  TDataInput = TData,
> = AgentSharedSettings<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues, TCapabilities, TOutput, TData, TIntercept, TDataInput> & {
  driver: TDriver
}

declare const agentOutputType: unique symbol
declare const agentDataType: unique symbol
declare const agentDriverOutputType: unique symbol
declare const agentInterceptOutputType: unique symbol

/** Carries the Invocation `data` type that `runAgent()` and related calls accept. This is the `data` schema input type. */
export interface AgentDataCarrier<TDataInput = unknown> {
  [agentDataType]?: TDataInput
}

declare const agentDataOutputType: unique symbol

export interface AgentDataOutputCarrier<TData = unknown> {
  [agentDataOutputType]?: TData
}

export interface AgentDriverOutputCarrier<TOutput = unknown> {
  [agentDriverOutputType]?: [TOutput]
}

export interface AgentInterceptOutputCarrier<TOutput = unknown> {
  [agentInterceptOutputType]?: [TOutput]
}

export interface AgentDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
  TDataInput = unknown,
  TDriverOutput = TOutput,
  TData = unknown,
  TInterceptOutput = TOutput,
> extends AgentDataCarrier<TDataInput>, AgentDataOutputCarrier<TData>, AgentDriverOutputCarrier<TDriverOutput>, AgentInterceptOutputCarrier<TInterceptOutput> {
  [agentOutputType]?: TOutput
  sandbox?: AgentSandboxDefinition<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  /** Per-invocation token and cost limits. */
  budget?: AgentBudgetOptions
  health?: AgentHealthDescriptor
  capabilities?: AgentCapabilityDefinition<TRuntimeConfig>[]
  channels?: AgentChannels<TRuntimeConfig>
  chat?: AgentChatOptions<TRuntimeConfig>
  cli?: AgentDefinitionCliOptions
  description?: string
  hooks?: AgentCapabilityHooks<TRuntimeConfig, WorkspaceName> & AgentHookObserverHooks & AgentInvocationHooks<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput, AgentChannelMessage | undefined, TData>
  invoker?: AgentInvokerOptions<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues>
  invocations?: AgentInvocations
  messages?: AgentMessageChannelSettings<TRuntimeConfig>
  name?: string
  runtime?: AgentRuntimeBinding
  runEvents?: AgentRunEvents
  /** Inspect provider credentials and quota without creating an invocation or sending a prompt. */
  status?(context: AgentRuntimeContext<TRuntimeConfig>, options?: {
    abortSignal?: AbortSignal
    /** Defaults to true. Invocation preflight sets false to avoid repeating command checks. */
    checkRequirements?: boolean
  }): Promise<AgentProviderStatus>
  resolve(context: AgentRuntimeContext<TRuntimeConfig>): Promise<AgentAdapter<CALL_OPTIONS>>
  run?(context: AgentRunContext<TRuntimeConfig, CALL_OPTIONS, WorkspaceName, TContextValues>): MaybePromise<Response | AgentRunResult | AsyncIterable<StreamEvent> | unknown>
  uiMessageStream?: AgentUIMessageStreamProjectionResolver<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  version?: string
  workspace?: WorkspaceAgentWorkspaceConfig
}

export type AgentInput<
  TContext extends AgentRuntimeContext<any> = AgentRuntimeContext,
  TOutput = unknown,
  CALL_OPTIONS = any,
  TInvokerProfile extends AgentInvoker = any,
> = AgentDefinition<TContext extends AgentRuntimeContext<infer TRuntimeConfig> ? TRuntimeConfig : AgentRuntimeConfig, CALL_OPTIONS, TInvokerProfile, any, TOutput, unknown, TOutput, unknown, unknown>

export type AgentRegistryModule<TContext extends AgentRuntimeContext<any> = AgentRuntimeContext> =
  | { default?: AgentInput<TContext> }
  | AgentInput<TContext>

export type AgentRegistry<TContext extends AgentRuntimeContext<any> = AgentRuntimeContext> =
  Record<string, () => MaybePromise<AgentRegistryModule<TContext>>>
