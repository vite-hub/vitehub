/**
 * The Invocation context: the state that the steps of one Invocation share, the run context that delivery and finish
 * code read, and the adapters from it to the Driver run context and the trace context.
 * This module holds types and pure converters. It does not create the context.
 */
import { agentHostCapabilities } from "../internal/host-capabilities.ts"
import { loadAgentHost } from "#vitehub/agent/registry"
import { createExecutionBudget } from "@vite-hub/runtime/internal/execution-budget"
import { isAsyncIterable, hasTraceableStreamResult, toAgentRunResult } from "../agent-output.ts"
import type { AgentInvocationJournal } from "../invocations.ts"
import { type Message, createMessage } from "../messages.ts"
import type {
  AgentCapabilityRegistries,
  AgentFinishDeliveryReminder,
  ResolvedAgentFinishExtensionProvider,
  ResolvedAgentOutputExtensionProvider,
} from "../capability-runtime.ts"
import { isResponse } from "../internal/response.ts"
import { isUIMessageStreamResult } from "../stream-output.ts"
import type { AgentTraceContext } from "../trace.ts"
import type {
  AgentRuntimeConfig,
  AgentRuntimeContext,
  AgentInput,
  AgentDefinition,
  AgentRunContext,
  AgentChannels,
  AgentChannelDeliveryEffectIntent,
  AgentToolStepItem,
  AgentDriverContribution,
  AgentChannelDeliveryFinishEffect,
  AgentErrorHookEvent,
  MaybePromise,
  AgentChannelDeliveryFinishEffectResult,
  AgentFinishHookEvent,
  AgentHookObserverHooks,
  AgentOutputDefinition,
  ResolvedAgentRuntimeContext,
  AgentInvoker,
  AgentCapabilityMode,
  AgentAdapterRunContext,
  AgentInvocationContextStore,
  AgentRunInput,
  AgentToolSet,
} from "../types.ts"
import type { ReadonlyWorkspaceFacade, WorkspaceName, WritableWorkspaceFacade, WorkspaceDefinition } from "@vite-hub/workspace"
import { syntheticWorkspaceRun } from "../definition/base-agent-keys.ts"
import type { ActiveAgentActivity } from "./activity.ts"
import type { AgentTelemetryScheduler } from "./telemetry.ts"
import { hasAgentDefinition } from "./workflow-binding.ts"

export async function withAgentHostCapabilities<TRuntimeConfig extends AgentRuntimeConfig>(context: AgentRuntimeContext<TRuntimeConfig>): Promise<AgentRuntimeContext<TRuntimeConfig>> {
  await loadAgentHost()
  const hostCapabilities = agentHostCapabilities()
  return hostCapabilities ? { ...context, capabilities: { ...hostCapabilities, ...context.capabilities } } : context
}

export function hasCustomRun<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, unknown, CALL_OPTIONS>,
): agent is AgentDefinition<TRuntimeConfig, any> & { run: NonNullable<AgentDefinition<TRuntimeConfig, CALL_OPTIONS>["run"]> } {
  return hasAgentDefinition(agent)
    && typeof agent.run === "function"
    && !(syntheticWorkspaceRun in agent.run)
}

export function isSettledAgentResult(result: unknown): boolean {
  if (isResponse(result)) return false
  if (isAsyncIterable(result) || hasTraceableStreamResult(result) || isUIMessageStreamResult(result)) return false
  return true
}

export function deliveryReminderTranscript<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS>(
  invocation: AgentInvocationContext<TRuntimeConfig, CALL_OPTIONS>,
  transcript: Message[] | undefined,
  previousText: string | undefined,
  instruction: string,
): Message[] {
  const messages = transcript ?? (invocation.messages.length ? [...invocation.messages] : invocation.prompt ? [createMessage({ role: "user", text: invocation.prompt })] : [])
  if (previousText) messages.push(createMessage({ role: "assistant", text: previousText }))
  messages.push(createMessage({ role: "user", text: instruction }))
  return messages
}

export function deliveryReminderUsageAttributes(result: unknown): Record<string, number> {
  const usageRecord = toAgentRunResult(result).usageRecord
  if (!usageRecord) return {}
  const usage = usageRecord.usage
  const attributes: Record<string, number> = {}
  for (const [key, value] of Object.entries(usage ?? {})) {
    if (typeof value === "number") attributes[`channel.delivery.reminder.previous.usage.${key}`] = value
  }
  return attributes
}

export type AgentInvocationContext<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
> = AgentRunContext<TRuntimeConfig, CALL_OPTIONS> & {
  executionBudget?: ReturnType<typeof createExecutionBudget>
  executionBudgetActive: boolean
  activity?: ActiveAgentActivity
  channels?: AgentChannels<TRuntimeConfig>
  close: () => Promise<void>
  deliveryEffectIntents: AgentChannelDeliveryEffectIntent[]
  toolStepReporter?: AgentRuntimeContext<TRuntimeConfig>["toolStepReporter"]
  toolResults: AgentToolStepItem[]
  driverContributions: AgentDriverContribution[]
  finalOutputRenderers: AgentCapabilityRegistries["finalOutputRenderers"]
  finishDeliveryEffectProviders: AgentChannelDeliveryFinishEffect[]
  finishDeliveryReminderProviders: AgentFinishDeliveryReminder[]
  deliveryReminderRunner?: (result: unknown) => Promise<unknown>
  finishExtensionProviders: ResolvedAgentFinishExtensionProvider[]
  errorHook?: (event: AgentErrorHookEvent<TRuntimeConfig, CALL_OPTIONS>) => MaybePromise<void | AgentChannelDeliveryFinishEffectResult>
  finishHook?: (event: AgentFinishHookEvent<TRuntimeConfig, CALL_OPTIONS>) => MaybePromise<void | AgentChannelDeliveryFinishEffectResult>
  hasCapabilityCleanup: boolean
  hooks?: AgentHookObserverHooks
  modelExecutionInstrumentation: AgentCapabilityRegistries["modelExecutionInstrumentation"]
  outputExtensionProviders: ResolvedAgentOutputExtensionProvider[]
  output?: AgentOutputDefinition
  outputRenderers: AgentCapabilityRegistries["outputRenderers"]
  runtimeContext: ResolvedAgentRuntimeContext<TRuntimeConfig>
  startTask?: Promise<void>
  telemetry: AgentCapabilityRegistries["telemetry"]
  telemetryAgent: { name?: string, version?: string }
  telemetryInvocationId: string
  telemetryScheduler: AgentTelemetryScheduler
  instructions?: string
  startedAt: number
  invoker: AgentInvoker
  handledResponse?: Response
  /** Output returned by `defineAgent({ intercept })`. The Driver does not run. */
  intercepted?: { value: unknown }
  workspace?: ReadonlyWorkspaceFacade<WorkspaceName> | WritableWorkspaceFacade<WorkspaceName>
  workspaceAutoCommit?: boolean | string
  workspaceDefinition?: WorkspaceDefinition
  workspaceInstructionBindings?: Record<string, unknown>
  workspaceMaterializationPaths: readonly string[]
  workspaceMode: AgentCapabilityMode
  invocationJournal?: AgentInvocationJournal<TRuntimeConfig>
}

export function executionBudgetHasConstraints(input: { executionBudget?: { deadlineAt?: number, maxInputBytes?: number, maxOutputBytes?: number, maxRetries?: number, maxToolCalls?: number }, timeout?: number }): boolean {
  const budget = input.executionBudget
  return input.timeout !== undefined
    || budget?.deadlineAt !== undefined
    || budget?.maxInputBytes !== undefined
    || budget?.maxOutputBytes !== undefined
    || budget?.maxRetries !== undefined
    || budget?.maxToolCalls !== undefined
}

export function toAgentAdapterRunContext<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: AgentInvocationContext<TRuntimeConfig, CALL_OPTIONS>,
): AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig> {
  return {
    ...context,
    instructions: context.instructions,
    // SAFETY: Model execution instrumentation is type-erased across generic runtime config at the adapter boundary.
    modelExecutionInstrumentation: context.modelExecutionInstrumentation as never,
    nativeStructuredOutput: !context.outputRenderers.length && !context.finalOutputRenderers.length,
    runtime: context.runtimeContext,
    // SAFETY: The invocation workspace matches the declared WorkspaceName facade.
    workspace: context.workspace as ReadonlyWorkspaceFacade<WorkspaceName> | undefined,
  }
}

export type InvocationRunContext<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
> = {
  activity?: ActiveAgentActivity
  channels?: AgentChannels<TRuntimeConfig>
  close: () => Promise<void>
  context: AgentInvocationContextStore
  deliveryEffectIntents?: readonly AgentChannelDeliveryEffectIntent[]
  driverContributions?: AgentDriverContribution[]
  durableErrorFallbackTimeout?: number
  finishDeliveryEffectProviders: AgentChannelDeliveryFinishEffect[]
  finishDeliveryReminderProviders: AgentFinishDeliveryReminder[]
  deliveryReminderRunner?: (result: unknown) => Promise<unknown>
  finishExtensionProviders: ResolvedAgentFinishExtensionProvider[]
  finalOutputRenderers: AgentCapabilityRegistries["finalOutputRenderers"]
  errorHook?: (event: AgentErrorHookEvent<TRuntimeConfig, CALL_OPTIONS>) => MaybePromise<void | AgentChannelDeliveryFinishEffectResult>
  finishHook?: (event: AgentFinishHookEvent<TRuntimeConfig, CALL_OPTIONS>) => MaybePromise<void | AgentChannelDeliveryFinishEffectResult>
  hooks?: AgentHookObserverHooks
  input: AgentRunInput<CALL_OPTIONS>
  intercepted?: { value: unknown }
  invocationJournal?: AgentInvocationJournal<TRuntimeConfig>
  output?: AgentOutputDefinition
  outputExtensionProviders: ResolvedAgentOutputExtensionProvider[]
  startTask?: Promise<void>
  invoker: AgentInvoker
  runtimeContext: ResolvedAgentRuntimeContext<TRuntimeConfig>
  run?: AgentRunContext<TRuntimeConfig, CALL_OPTIONS>["run"]
  startedAt: number
  telemetry: AgentCapabilityRegistries["telemetry"]
  telemetryAgent: { name?: string, version?: string }
  telemetryInvocationId: string
  telemetryScheduler: AgentTelemetryScheduler
  tools?: AgentToolSet
  toolResults: AgentToolStepItem[]
  workspace?: ReadonlyWorkspaceFacade | WritableWorkspaceFacade
  workspaceAutoCommit?: boolean | string
  workspaceDefinition?: WorkspaceDefinition
  workspaceMode: AgentCapabilityMode
}

export function toTraceContext<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): AgentTraceContext<TRuntimeConfig> {
  return {
    context: context.context,
    driverContributions: context.driverContributions,
    input: context.input,
    invoker: context.invoker,
    run: context.run,
    runtime: context.runtimeContext,
  }
}
