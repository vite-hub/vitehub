/**
 * Adapter results, usage, budget, provenance, and the adapter types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { AgentStepLog } from "../internal/step-log.ts"
import type { Message, StreamEvent } from "../messages.ts"
import type { MaybePromise, ExecutionBudget } from "@vite-hub/runtime"
import type { WorkspaceName, ReadonlyWorkspaceFacade, WorkspaceDefinition } from "@vite-hub/workspace"
import type { AgentCapabilityMode, AgentDriverContribution, AgentDriverKind, AgentProviderToolContribution } from "./capabilities.ts"
import type { AgentOutputDefinition } from "./definition.ts"
import type { AgentInspectionMetadata } from "./inspection.ts"
import type { AgentDriverCapacityOptions, AgentModelExecutionInstrumentation } from "./models.ts"
import type { AgentCallbackContext, AgentInvocationCallbackContextValues, AgentInvocationContextStore, AgentInvoker, AgentRunInput, AgentRuntimeConfig, AgentRuntimeContext, ResolvedAgentRuntimeContext } from "./runtime.ts"
import type { AgentRunMetadata } from "./telemetry.ts"
import type { AgentToolSet } from "./tools.ts"

export interface AgentAdapterResult {
  finishReason?: unknown
  raw?: unknown
  /** The provider runtime event log that `driver.sessionLog` named. */
  sessionLog?: string
  text?: string
  usage?: unknown
  usageRecord?: AgentUsageRecord
  warnings?: unknown
}

export interface AgentUsage {
  details?: Record<string, unknown>
  inputTokenDetails?: Record<string, number>
  inputTokens?: number
  outputTokenDetails?: Record<string, number>
  outputTokens?: number
  raw?: unknown
  totalTokens?: number
}

export interface AgentUsageCost {
  display: string
  estimated: boolean
  source: "custom" | "estimated" | "models.dev" | "provider" | (string & {})
  usd: string
}

export interface AgentUsageCredentialSource {
  label?: string
  source?: "ambient" | "explicit" | "none" | "unknown" | (string & {})
}

export interface AgentUsageRecord {
  calls?: AgentUsageRecord[]
  cost?: AgentUsageCost
  credentialSource?: AgentUsageCredentialSource
  latency?: {
    durationMs?: number
    timeToFirstTokenMs?: number
    tokensPerSecond?: number
  }
  model?: string
  provider?: string
  raw?: unknown
  response?: {
    finishReason?: unknown
    id?: string
    timestamp?: Date | string
  }
  run?: Partial<AgentRunMetadata>
  transport?: "gateway" | (string & {})
  usage?: AgentUsage
}

export interface AgentBudgetTokenLimits {
  input?: number
  output?: number
  total?: number
}

export interface AgentBudgetOptions {
  /** Token limits for one Agent Invocation. A number is a total-token limit. */
  tokens?: number | AgentBudgetTokenLimits
  /** Maximum estimated or provider-reported cost in US dollars. */
  usd?: number | string
  /** Driver admission for concurrent Invocations. This field applies to the top-level Agent option. */
  capacity?: AgentDriverCapacityOptions
  /** Report exceedance or reject the completed Invocation. */
  mode?: "observe" | "enforce"
  /** Optional pricing resolver used when the provider does not report a cost. */
  pricing?: false | ((context: {
    model?: AgentUsageRecord["model"]
    provider?: AgentUsageRecord["provider"]
    response?: AgentUsageRecord["response"]
    run?: Partial<AgentRunMetadata>
    transport?: AgentUsageRecord["transport"]
    usage: AgentUsage
  }) => MaybePromise<{ estimated: boolean, source: string, usd: string } | undefined>)
  id?: string
}

export interface AgentBudgetExceeded {
  actual: number | string
  limit: number | string
  metric: "inputTokens" | "outputTokens" | "totalTokens" | "usd"
}

export interface AgentBudgetSnapshot {
  exceeded: readonly AgentBudgetExceeded[]
  limits: AgentBudgetOptions
  usage?: AgentUsageRecord
}

/** Verified mounted Sources available to an invocation's instruction resolver. */
export interface AgentSourceProvenance {
  mount: string
  provider: "github"
  repository: string
  revision: { id: string, ref?: string }
  root: string
  source: string
}

export interface AgentAdapterMetadataContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentCallbackContext<TRuntimeConfig>, AgentInvocationCallbackContextValues {
  /** Present after a provider Workspace is prepared; omitted during static inspection. */
  sourceProvenance?: readonly AgentSourceProvenance[]
  context: AgentInvocationContextStore
  driver?: {
    kind: AgentDriverKind
  }
  fs: ReadonlyWorkspaceFacade<Name>["fs"]
  invoker: AgentInvoker
  workspace: ReadonlyWorkspaceFacade<Name>
}

export interface AgentAdapterRunContext<
  TOptions = unknown,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  close?: () => Promise<void>
  context: AgentInvocationContextStore
  /** Shared limits owned by the enclosing Agent Invocation. */
  executionBudget?: ExecutionBudget
  /** Whether the enclosing Invocation requested execution-budget constraints. */
  executionBudgetActive?: boolean
  toolStepReporter?: AgentRuntimeContext<TRuntimeConfig>["toolStepReporter"]
  /** Step log of the enclosing Workflow turn. The model Driver replays its recorded steps and records new ones. */
  stepLog?: AgentStepLog
  driverContributions?: AgentDriverContribution[]
  hasCapabilityCleanup?: boolean
  input: AgentRunInput<TOptions>
  instructions?: string
  instructionParts?: { template: string, literal: string }
  invoker: AgentInvoker
  messages: Message[]
  modelExecutionInstrumentation?: AgentModelExecutionInstrumentation[]
  nativeStructuredOutput?: boolean
  output?: AgentOutputDefinition
  outputRenderers?: Array<(result: unknown) => MaybePromise<unknown>>
  prompt?: string
  providerTools?: AgentProviderToolContribution[]
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>
  tools?: AgentToolSet
  workspace?: ReadonlyWorkspaceFacade<Name>
  workspaceMaterializationSource?: ReadonlyWorkspaceFacade<Name>
  workspaceAutoCommit?: boolean | string
  workspaceDefinition?: WorkspaceDefinition
  workspaceInstructionBindings?: Record<string, unknown>
  workspaceMaterializationPaths?: readonly string[]
  workspaceMode?: AgentCapabilityMode
}

export interface AgentAdapter<
  TOptions = unknown,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  generate(context: AgentAdapterRunContext<TOptions, TRuntimeConfig, Name>): MaybePromise<AgentAdapterResult | Response | AsyncIterable<StreamEvent> | unknown>
  metadata?(context: AgentAdapterMetadataContext<TRuntimeConfig, Name>): MaybePromise<AgentInspectionMetadata | undefined>
  name: string
  stream?(context: AgentAdapterRunContext<TOptions, TRuntimeConfig, Name>): MaybePromise<Response | AsyncIterable<StreamEvent> | AgentAdapterResult | unknown>
}

export type AgentAdapterFactory<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TOptions = unknown,
  Name extends WorkspaceName = WorkspaceName,
> = (context: ResolvedAgentRuntimeContext<TRuntimeConfig>) => MaybePromise<AgentAdapter<TOptions, TRuntimeConfig, Name>>
