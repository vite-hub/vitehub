/**
 * Capability, capability CLI, driver contribution, and capability list types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { Message } from "../messages.ts"
import type { MaybePromise, ExecutionBudget } from "@vite-hub/runtime"
import type { WorkspaceName, WorkspaceDefinition, WorkspaceRules, WorkspaceSourceInput } from "@vite-hub/workspace"
import type { AgentAdapterMetadataContext } from "./adapter.ts"
import type { AgentChannelDeliveryEffectIntent, AgentChannelDeliveryFinishEffect } from "./channel-delivery.ts"
import type { AgentFinishEvent, AgentOutputExtensionEvent, AgentOutputExtensions, AgentRunCallbackContext } from "./hooks.ts"
import type { AgentInspectionValue } from "./inspection.ts"
import type { AgentModelExecutionInstrumentation, AgentModelResolver } from "./models.ts"
import type { AgentInvocationCallbackContextValues, AgentRunInput, AgentRuntimeConfig, ResolvedAgentRuntimeContext } from "./runtime.ts"
import type { AgentCapabilityInspectionDefinition, AgentCapabilityTelemetryContext, AgentTelemetryRegistration } from "./telemetry.ts"
import type { AgentToolSet } from "./tools.ts"
import type { AgentTriggerDefinition } from "./triggers.ts"

export type AgentCapabilityMode = "read" | "write"
export type AgentDriverKind = "ask" | "external" | "model" | "provider" | "run"

export interface AgentCapabilityCliStandardSchemaResultSuccess<T = unknown> {
  issues?: undefined
  value: T
}

export interface AgentCapabilityCliStandardSchemaResultFailure {
  issues: readonly unknown[]
}

export interface AgentCapabilityCliStandardSchemaV1<T = unknown> {
  "~standard": {
    validate: (input: unknown) => AgentCapabilityCliStandardSchemaResultSuccess<T> | AgentCapabilityCliStandardSchemaResultFailure | Promise<AgentCapabilityCliStandardSchemaResultSuccess<T> | AgentCapabilityCliStandardSchemaResultFailure>
  }
}

export type AgentCapabilityCliOutputFormat = "json" | "text"

export interface AgentCapabilityCliOutputDefinition<TOutput = unknown> {
  format?: AgentCapabilityCliOutputFormat
  schema?: AgentCapabilityCliStandardSchemaV1<TOutput>
}

export interface AgentCapabilityCliRunContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TInput = unknown,
> {
  argv: readonly string[]
  context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>
  input: TInput
  json: boolean
}

export interface AgentCapabilityCliCommand<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TInput = unknown,
  TOutput = unknown,
> {
  commands?: Record<string, AgentCapabilityCliCommand<TRuntimeConfig, Name>>
  description?: string
  effects?: readonly string[]
  examples?: readonly string[]
  input?: AgentCapabilityCliStandardSchemaV1<TInput>
  output?: AgentCapabilityCliStandardSchemaV1<TOutput> | AgentCapabilityCliOutputDefinition<TOutput>
  rest?: true
  run?: {
    bivarianceHack(context: AgentCapabilityCliRunContext<TRuntimeConfig, Name, TInput>): MaybePromise<TOutput>
  }["bivarianceHack"]
}

export interface AgentCapabilityCliContribution<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  commands: Record<string, AgentCapabilityCliCommand<TRuntimeConfig, Name>>
  description?: string
  name: string
}

export type AgentCapabilityCliResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | AgentCapabilityCliContribution<TRuntimeConfig, Name>
  | ((context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<AgentCapabilityCliContribution<TRuntimeConfig, Name> | undefined>)

export interface AgentCapabilityCliExecutionInput {
  argv?: readonly string[]
  input?: unknown
  json?: boolean
}

export interface AgentCapabilityCliExecutionResult<TOutput = unknown> {
  argv: string[]
  capability: string
  cli: string
  command: string
  durationMs: number
  exitCode: number
  json?: TOutput
  outputTruncated: false
  stderr: string
  stdout: string
}

export interface AgentCapabilityRequirement {
  primitive?: "workspace-shell" | "blob" | "db" | "kv" | "mcp" | "sandbox" | "skills" | "workspace" | (string & {})
  workspace?: {
    mode?: AgentCapabilityMode
    paths?: string[]
    required?: boolean
  }
}

export interface AgentCapabilityContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentAdapterMetadataContext<TRuntimeConfig, Name> {
  abortSignal?: AbortSignal
  /** Shared limits owned by the enclosing Agent Invocation. */
  executionBudget?: ExecutionBudget
  invocation?: { input: AgentCapabilityInputContext, kind?: "run" | "stream" }
  mode?: AgentCapabilityMode
  runtimeContext?: ResolvedAgentRuntimeContext
  /** The enclosing normalized driver, available to capabilities for inheritance. */
  agentDriver?: unknown
  /** The Driver of the Agent Definition, set only when a Channel Driver runs the Invocation. Capabilities that start their own Driver call, such as `title()`, inherit this one. */
  definitionDriver?: unknown
  workspaceDefinition?: WorkspaceDefinition
}

export interface AgentCapabilityInputContext {
  get: () => AgentRunInput
  messages: () => Message[]
  set: (input: AgentRunInput) => void
  setMessages: (messages: Message[]) => void
}

export type AgentCapabilityToolResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | Record<string, unknown>
  | ((context: AgentCapabilityContext<TRuntimeConfig, Name>) => MaybePromise<Record<string, unknown> | undefined>)

export interface AgentCapabilityWorkspaceContribution {
  rules?: WorkspaceRules
  sources?: Record<string, WorkspaceSourceInput>
}

export interface AgentCapabilityWorkspaceContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentCapabilityContext<TRuntimeConfig, Name> {
  /** Workspace paths that the Invocation's Driver materializes. */
  workspaceMaterializationPaths?: readonly string[]
}

export type AgentCapabilityWorkspaceContributionResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | AgentCapabilityWorkspaceContribution
  | ((context: AgentCapabilityWorkspaceContext<TRuntimeConfig, Name>) => MaybePromise<AgentCapabilityWorkspaceContribution | false | null | undefined>)

export type AgentCapabilityPhase = "configure" | "prepare" | "bind" | "input" | "resolve" | "output" | "close"
export type AgentCapabilityHookName = `capability:${AgentCapabilityPhase}` | `capability:${AgentCapabilityPhase}:after`

export type AgentDriverContributionKind = "Capability tools" | "provider tools"

export interface AgentDriverContribution {
  capabilityId: string
  kind: AgentDriverContributionKind
  names?: string[]
}

/**
 * Each callback receives copies of tool definitions, one per key, preserving prototypes, property flags, and accessor behavior.
 * Accessors and executors use bound functions to retain their contributed instance as receiver. Their function identities can change.
 * Rename non-MCP tools using the supplied definitions to retain Capability ownership.
 * MCP renames must retain metadata.mcpServer and metadata.originalName. Same-key replacements inherit them.
 */
export type AgentToolTransform = (tools: AgentToolSet | undefined) => MaybePromise<AgentToolSet | undefined>
export interface AgentProviderToolContribution {
  args?: Record<string, unknown>
  id: `${string}.${string}`
  name: string
}
export type AgentOutputRenderer = (
  result: unknown,
  context: AgentCapabilityRuntimeContext,
) => MaybePromise<unknown>
export type AgentOutputExtensionProvider = (event: AgentOutputExtensionEvent) => MaybePromise<unknown>
export type AgentFinishExtensionProvider<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> = {
  bivarianceHack(event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>): MaybePromise<unknown>
}["bivarianceHack"]

export interface AgentCapabilityStateRequirement {
  name: string
  optional?: boolean
}

export type AgentCapabilityHooks<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = Partial<Record<AgentCapabilityHookName, (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>>>

export interface AgentCapabilityRuntimeContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentCapabilityContext<TRuntimeConfig, Name> {
  capability: AgentCapabilityDefinition<TRuntimeConfig, Name>
  inspection: {
    /** Replace this Capability's captured state without running inspection-time work. */
    set: (state: Record<string, AgentInspectionValue>) => Promise<void>
  }
  input: AgentCapabilityInputContext
  invocation: { input: AgentCapabilityInputContext, kind: "run" | "stream" }
  delivery: {
    effect: (intent: AgentChannelDeliveryEffectIntent) => void
    finishEffect: (effect: AgentChannelDeliveryFinishEffect) => void
  }
  model: {
    resolve: (model?: AgentModelResolver<TRuntimeConfig, Name>, options?: { abortSignal?: AbortSignal, source?: "definition" }) => Promise<unknown>
  }
  modelExecution: {
    instrument: (instrumentation: AgentModelExecutionInstrumentation<TRuntimeConfig>) => void
  }
  output: {
    extensions: AgentOutputExtensions
    final: (renderer: AgentOutputRenderer, options?: { order?: "last" }) => void
    provide: (value: unknown | AgentOutputExtensionProvider) => void
    render: (renderer: AgentOutputRenderer) => void
  }
  instructions: {
    /** Add text to the Agent instructions, for every Driver. */
    add: (text: string) => void
  }
  providerTools: {
    add: (tool: AgentProviderToolContribution) => void
  }
  finish: {
    provide: (value: unknown | AgentFinishExtensionProvider) => void
  }
  state: {
    require: (name: string, options?: { optional?: boolean }) => void
  }
  telemetry: AgentCapabilityTelemetryContext
  tools: {
    add: (tools: AgentToolSet | undefined) => void
    transform: (transform: AgentToolTransform) => void
  }
}

export interface AgentCapabilityTypeContract {
  inputContext?: object
  invocationContext?: object
  workspaceSources?: string
}

export interface AgentCapabilityDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TTypeContract extends AgentCapabilityTypeContract = AgentCapabilityTypeContract,
> {
  readonly __vitehubTypeContract?: TTypeContract
  bind?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  capabilities?: readonly AgentCapabilityDefinition<TRuntimeConfig, Name>[]
  cli?: AgentCapabilityCliResolver<TRuntimeConfig, Name>
  close?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  configure?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  /**
   * Combine this Capability with the parent's Capability of the same `id` when an Agent uses
   * `defineAgent({ extends })`. Return the Capability that the child uses; it must keep the same `id`.
   * Without `extend`, the child's Capability replaces the parent's.
   */
  extend?: (inherited: AgentCapabilityDefinition<TRuntimeConfig, Name>) => AgentCapabilityDefinition<TRuntimeConfig, Name>
  finish?: AgentFinishExtensionProvider<TRuntimeConfig>
  hooks?: AgentCapabilityHooks<TRuntimeConfig, Name>
  id: string
  inspection?: AgentCapabilityInspectionDefinition
  /** Set to false when the Capability has no model-facing behavior to explain in Agent Driver Instructions. */
  instructionCoverage?: boolean
  input?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<Response | void>
  metadata?: Record<string, unknown>
  mode?: AgentCapabilityMode
  output?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  prepare?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  requires?: AgentCapabilityRequirement[]
  resolve?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  telemetry?: AgentTelemetryRegistration<TRuntimeConfig>
  tools?: AgentCapabilityToolResolver<TRuntimeConfig, Name>
  triggers?: Record<string, AgentTriggerDefinition<TRuntimeConfig, Name, any, any>>
  workspaceSources?: WorkspaceDefinition["sources"]
  workspace?: AgentCapabilityWorkspaceContributionResolver<TRuntimeConfig, Name>
}

export type AgentCapabilityInput<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = AgentCapabilityDefinition<TRuntimeConfig, Name>

declare const agentStaticCapabilitiesListBrand: unique symbol

export type AgentCapabilitiesList<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = readonly AgentCapabilityInput<TRuntimeConfig, Name>[]

export type AgentStaticCapabilitiesList<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = readonly AgentCapabilityInput<TRuntimeConfig, Name>[] & {
  readonly [agentStaticCapabilitiesListBrand]?: true
}

export type IsTypedAgentStaticCapabilitiesList<T> =
  typeof agentStaticCapabilitiesListBrand extends keyof T ? true : false

export interface AgentCapabilitiesResolverContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> extends AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS>, AgentInvocationCallbackContextValues {
  abortSignal?: AbortSignal
  driver: {
    kind: AgentDriverKind
  }
}

export type AgentCapabilitiesResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
  TCapabilities extends AgentCapabilitiesList<TRuntimeConfig, Name> = AgentCapabilitiesList<TRuntimeConfig, Name>,
> = (
  context: AgentCapabilitiesResolverContext<TRuntimeConfig, CALL_OPTIONS>,
) => MaybePromise<TCapabilities>

export type AgentCapabilitiesInput<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
> = AgentStaticCapabilitiesList<TRuntimeConfig, Name> | AgentCapabilitiesResolver<TRuntimeConfig, Name, CALL_OPTIONS>
