/**
 * Run context, intercept, hook event, hook, and tool resolver types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { AgentPublicError } from "../agent-error.ts"
import type { Message, StreamEvent } from "../messages.ts"
import type { AgentRunEventPublisher } from "../run-events.ts"
import type { MaybePromise, RuntimeDiagnosticError, ExecutionBudget, MaybeResolvable } from "@vite-hub/runtime"
import type { WorkspaceName, ReadonlyWorkspaceFacade, WritableWorkspaceFacade } from "@vite-hub/workspace"
import type { AgentAdapter, AgentAdapterMetadataContext, AgentUsageRecord } from "./adapter.ts"
import type { AgentProviderToolContribution } from "./capabilities.ts"
import type { AgentChannelDeliveryEffectIntent, AgentChannelDeliveryEffectIntentOptions, AgentChannelDeliveryFinishEffectResult, AgentChannelDeliveryReactionInput, AgentChannelDeliveryReplyInput, AgentChannelDeliveryStatusInput, PublishedAgentDeliveryArtifact } from "./channel-delivery.ts"
import type { AgentChannelMessage } from "./chat.ts"
import type { AgentToolStepItem } from "./options.ts"
import type { AgentCallbackContext, AgentInvocationContextStore, AgentInvocationContextValues, AgentInvoker, AgentRunInput, AgentRunInputContextValues, AgentRuntimeConfig, ResolvedAgentRuntimeContext } from "./runtime.ts"
import type { AgentRunMetadata } from "./telemetry.ts"
import type { AgentToolSet } from "./tools.ts"

export interface AgentRunCallbackContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TData = unknown,
> extends AgentCallbackContext<TRuntimeConfig> {
  context: AgentInvocationContextStore<TContextValues>
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, TData>
  invoker: AgentInvoker
  run?: AgentRunMetadata
}

export interface AgentInterceptContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TData = unknown,
> extends AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData> {
  /** Invocation `data` after `defineAgent({ data })` validation. */
  data: TData
}

/**
 * Handles an Invocation before the Driver runs.
 * Return `undefined` to continue to the Driver. Return another value to finish the Invocation with that value as its output.
 */
export type AgentInterceptHandler<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TData = unknown,
  TIntercept = unknown,
> = (context: AgentInterceptContext<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData>) => MaybePromise<TIntercept | undefined>

export interface AgentRunResult<TOutput = unknown> {
  artifacts?: readonly PublishedAgentDeliveryArtifact[]
  finishReason?: unknown
  /**
   * Output of the Invocation after `runAgent()` consumes its streams: the `driver.output` schema value, the
   * `driver.ask` answers, the `intercept` value, or the value that a `run` Driver returns.
   */
  output?: TOutput
  raw?: unknown
  /** The provider runtime event log that `driver.sessionLog` named. It outlives the Invocation. */
  sessionLog?: string
  text?: string
  usage?: unknown
  usageRecord?: AgentUsageRecord
  warnings?: unknown
}

export interface AgentFinishExtensionValues extends ViteHubAgentFinishExtensions {}
export interface AgentOutputExtensionValues extends ViteHubAgentOutputExtensions {}

export interface AgentInvocationExtensions<TValues extends object = Record<string, unknown>> {
  entries: () => Array<[string, unknown]>
  get<TKey extends keyof TValues & string>(capabilityId: TKey): TValues[TKey] | undefined
  get<TKey extends keyof TValues & string, TField extends keyof NonNullable<TValues[TKey]> & string>(
    capabilityId: TKey,
    key: TField
  ): NonNullable<TValues[TKey]>[TField] | undefined
  get(capabilityId: string): unknown
  get(capabilityId: string, key: string): unknown
  toJSON: () => Record<string, unknown>
}

export type AgentFinishExtensions = AgentInvocationExtensions<AgentFinishExtensionValues>
export type AgentOutputExtensions = AgentInvocationExtensions<AgentOutputExtensionValues>

export interface AgentOutputExtensionEvent {
  extensions: AgentOutputExtensions
  result: unknown
}

export interface AgentFinishEvent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
> {
  error?: unknown
  errorMessage?: string
  extensions: AgentFinishExtensions
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, TData>
  invoker: AgentInvoker
  invocation: {
    /** True when output consumption was cancelled instead of completed. */
    cancelled?: boolean
    durationMs: number
    resultKind?: string
    run?: AgentRunMetadata
    /** The `traceId` of the stored invocation record. Present when the Agent has an invocation journal. */
    traceId?: string
    usage?: AgentUsageRecord
  }
  result?: TOutput
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig> & { runEvents?: AgentRunEventPublisher }
  text?: string
  toolResults: AgentToolStepItem[]
}

export type AgentFinishHookEvent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS, TOutput, TData>, "error" | "errorMessage"> & {
  /** The Channel message that started this Invocation, or `undefined` without a Channel. */
  message: TMessage
  reaction: (input: AgentChannelDeliveryReactionInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reaction">
  reply: (input: AgentChannelDeliveryReplyInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reply">
  status: (input: AgentChannelDeliveryStatusInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"status">
}

export type AgentErrorHookEvent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS, unknown, TData>, "error" | "errorMessage" | "result" | "text"> & {
  error: unknown
  errorMessage: string
  /** The Channel message that started this Invocation, or `undefined` without a Channel. */
  message: TMessage
  publicError: AgentPublicError
  reaction: (input: AgentChannelDeliveryReactionInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reaction">
  reply: (input: AgentChannelDeliveryReplyInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reply">
  status: (input: AgentChannelDeliveryStatusInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"status">
}

export type AgentErrorHook<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = {
  bivarianceHack(event: AgentErrorHookEvent<TRuntimeConfig, CALL_OPTIONS, TMessage, TData>): MaybePromise<void | AgentChannelDeliveryFinishEffectResult>
}["bivarianceHack"]

export type AgentFinishHook<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = {
  bivarianceHack(event: AgentFinishHookEvent<TRuntimeConfig, CALL_OPTIONS, TOutput, TMessage, TData>): MaybePromise<void | AgentChannelDeliveryFinishEffectResult>
}["bivarianceHack"]

export type AgentInputHook<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TData = unknown,
> = {
  bivarianceHack(context: AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData>): MaybePromise<void>
}["bivarianceHack"]

export interface AgentInvocationHooks<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> {
  "agent:error"?: AgentErrorHook<TRuntimeConfig, CALL_OPTIONS, TMessage, TData>
  "agent:finish"?: AgentFinishHook<TRuntimeConfig, CALL_OPTIONS, TOutput, TMessage, TData>
  "agent:input"?: AgentInputHook<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData>
}

export type AgentHookOwner = "agent" | "capability" | "channel" | "runtime" | "integration" | (string & {})
export type AgentHookOutcome = "error" | "success"

export interface AgentHookObserverEvent {
  durationMs: number
  error?: RuntimeDiagnosticError
  ids?: Record<string, string | undefined>
  metadata?: Record<string, unknown>
  name: string
  outcome: AgentHookOutcome
  owner: AgentHookOwner
  phase?: string
}

export type AgentHookObserver = (event: Readonly<AgentHookObserverEvent>) => MaybePromise<void>

export interface AgentHookObserverHooks {
  "hook:observe"?: AgentHookObserver | readonly AgentHookObserver[]
}

export interface AgentRunContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  Name extends WorkspaceName = WorkspaceName,
  TContextValues extends object = AgentInvocationContextValues,
> extends AgentCallbackContext<TRuntimeConfig> {
  adapter?: AgentAdapter<CALL_OPTIONS>
  context: AgentInvocationContextStore<TContextValues>
  /** Shared limits owned by the enclosing Agent Invocation. */
  executionBudget?: ExecutionBudget
  input: AgentRunInput<CALL_OPTIONS>
  invoker: AgentInvoker
  messages: Message[]
  prompt?: string
  providerTools?: AgentProviderToolContribution[]
  tools?: AgentToolSet
  workspace?: ReadonlyWorkspaceFacade<Name> | WritableWorkspaceFacade<Name>
}

export type AgentRunHandler<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
> = (context: AgentRunContext<TRuntimeConfig, CALL_OPTIONS, WorkspaceName, TContextValues>) => MaybePromise<Response | AgentRunResult | AsyncIterable<StreamEvent> | unknown>

export type AgentToolResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
> = MaybeResolvable<AgentToolSet | undefined, AgentCallbackContext<TRuntimeConfig>>

export type AgentToolResolverWithWorkspace<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | Record<string, unknown>
  | undefined
  | ((context: AgentAdapterMetadataContext<TRuntimeConfig, Name>) => MaybePromise<unknown>)
