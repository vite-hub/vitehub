/**
 * The public entry of `@vite-hub/agent`: `defineAgent()`, `runAgent()`, `streamAgent()`, `startAgentInvocation()`, and
 * the Invocation engine that prepares, runs and finishes one Invocation.
 * It re-exports every public name that the modules in `definition/` and `invocation/` hold, so imports from
 * `@vite-hub/agent` do not change. Those modules never import this file.
 */
import "./channel-extensions.ts"
import { agentInvocationName } from "./internal/agent-invocation-name.ts"
import { withForgeAccess } from "./internal/forge-access.ts"
export type { AgentPresetConfig, AgentPresetOptions, ConfiguredAgentDefinition } from "./agent-presets.ts"
import { agentLayerMetadata, createConfiguredAgentDefinition, mergeAgentChannelDriver, rememberAgentLayerOptions, resolveAgentLayerOptions } from "./agent-layers.ts"
import { agentDefinitionSourceSymbol } from "./internal/agent-definition-source.ts"
import { asUnknownBoundary, isRuntimeObject, isRuntimeRecord } from "./internal/runtime-type.ts"
import agentRegistry, { loadAgentHost } from "#vitehub/agent/registry"
import { acquireAgentCapacity, agentCapacityScope, inspectAgentCapacity } from "./internal/agent-capacity.ts"
import { channelDriverSourceSymbol, setChannelDriverAgentDeriver } from "./internal/channel-driver.ts"
import { normalizeAgentDriver } from "./internal/agent-driver.ts"
import { agentOutputEventObserverContextKey, progressSummaryOutputContextKey } from "./internal/agent-output-events.ts"
import { openAgentInvocationLifecycle } from "./internal/invocation-lifecycle.ts"
import { cloneWithPropertyDescriptors, toReadableAsyncIterableStream } from "./internal/stream-result.ts"
import { validateAgentOutput } from "./internal/agent-structured-output.ts"
import { loadAgentWorkflowModule, loadAgentWorkflowRuntimeStateModule, loadInstalledAgentWorkflowRuntimeStateModule } from "./internal/workflow-runtime-loaders.ts"
import { cloneWorkflowJsonValue, portableWorkflowCapabilityMask } from "./internal/workflow-portability.ts"
import { agentChannelDeliveryWorkflowContextKey, isAgentChannelDeliveryWorkflowBinding } from "./internal/channel-delivery.ts"
import {
  createBackedAgentInvocationController,
  startLiveAgentInvocation,
} from "./agent-invocation.ts"
import { agentInvocationInputSupport, sendAgentInvocationInput } from "./internal/agent-invocation-control.ts"
import { agentInvocationCancellationDriver } from "./internal/invocation-cancellation.ts"
import type { AgentInvocationCancellationDriver } from "./internal/invocation-cancellation.ts"
import { withAgentInvocationResponseOwner } from "./internal/agent-invocation-response-owner.ts"
import { channelItemRetryFailure, installAgentChannelItemReservation, type RetryableChannelItemContext } from "./internal/channel-item-reservation.ts"

export { defineFinishEffect } from "./delivery-effects.ts"
import { createTraceEventLog } from "@vite-hub/runtime"
import { createExecutionBudget } from "@vite-hub/runtime/internal/execution-budget"
import { isAmbiguousAgentWorkflowStartFailure } from "./internal/workflow-start.ts"
import { withAgentRuntimeMemo } from "./runtime/context.ts"
import { installAgentRunners, type RunAgentInlineOptions } from "./internal/agent-run.ts"
import { agentRunError, type AgentErrorCode } from "./run-errors.ts"
import type { Result } from "@vite-hub/runtime"
import type { UIMessage, UIMessageStreamOnEndCallback } from "ai"
import { agentTelemetryWorkspaceSources, getAgentTelemetryConfiguration, observeAgentWorkspaceRevision, safeAgentTelemetryMetadata, setAgentTelemetryConfiguration } from "./internal/agent-telemetry.ts"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { getAgentInvocationRecoveryWorkflowName } from "@vite-hub/internal/agent-workflow"
import { parseStandardSchema } from "@vite-hub/internal/http-request"
import { finalTextFromAgentOutput, hasTraceableStreamResult, isAsyncIterable, resolveAgentUsageRecord, streamAgentOutputToEvents, toAgentRunResult, usageRecordFromStreamChunk } from "./agent-output.ts"
import { durableChatErrorFallbackTimeout, getChatCapabilityOptions, resolveChatMessageContextInstructions, resolveChatMessageRunMetadata } from "./chat-trigger.ts"
import { agentWorkflowExecutionContextKey } from "./internal/workflow-execution.ts"
import { consumeParsedAgentWorkflowInput, transferParsedAgentWorkflowInput } from "./internal/workflow-parsed-input.ts"
import { parsedAgentMessageMetaState, parseAgentMessageMeta, withParsedAgentMessageMeta } from "./internal/message-meta.ts"
import {
  bindMessageChannelInstructions,
} from "./internal/channels.ts"
import { agentInvocationCallbackContextValues, agentInvocationConfigurationUpdatedContextKey, agentInvocationRunId, agentInvocationWorkflowBinding, createAgentInvocationContextStore } from "./invocation-context.ts"
import { agentInvocationCallerAbortSignal, copyAgentInvocationCallerAbortSignal, markAgentInvocationCallerAbortSignal } from "./internal/invocation-input.ts"
import { bindAgentRunEvents, type AgentRunEventPublisher } from "./run-events.ts"
import { agentInvocationsDisabledKey, agentInvocationsFallbackKey, resolveAgentInvocationsSetting, resolveFallbackAgentInvocations, type AgentInvocationsSetting } from "./invocations/app.ts"
import { bindAgentInvocations, exclusiveAgentInvocation, inheritedAgentInvocationClaim, pendingAgentInvocationAnnotation, pendingAgentInvocationAnnotations, queuedAgentInvocation, type AgentInvocationJournal, type AgentInvocations, type AgentInvocationWorkflowBinding } from "./invocations.ts"
import { type Message } from "./messages.ts"
import {
  createFallbackAgentInvoker,
  agentInvokerInputReplayProvenance,
  hasResolvedAgentInvokerInput,
  resolveAgentInvoker,
} from "./invoker.ts"
import { finalChannelOutputContextKey, finalChannelOutputSelectedSymbol, hasOnlyPortableAgentWorkflowCapabilities, requireAgentWorkflowContextKey, responseTitleFallbackContextKey } from "./internal/final-channel-output.ts"
import { synthesizedAgentOutputSymbol } from "./internal/synthesized-agent-output.ts"
import {
  colocatedAgentSkillsContextKey,
  colocatedAgentSkillsSymbol,
} from "./internal/colocated-agent-skills.ts"

import {
  applyCapabilityToolTransforms,
  applyOutputRenderers,
  assertInvocationCapabilities,
  baseAgentCapabilitiesResolver,
  normalizeCapabilities,
  resolveAgentCapabilities,
  resolveAgentCapabilityDefinitions,
  validateAgentCapabilityComposition,
  withCapabilityCleanup,
  withResponseCleanup,
} from "./capability-runtime.ts"
import type { CapabilityCleanupOutcome } from "./capability-runtime.ts"
import { agentDiagnostics } from "./agent-diagnostics.ts"
import { readProviderStatusError } from "./internal/provider-status-error.ts"
import { isResponse } from "./internal/response.ts"
import { cancellableAsyncIterableSource, createAgentUIMessageStreamResponse, finalizeUiMessageStreamOutput, isUIMessageStreamResponse, isUIMessageStreamResult, normalizeUiMessageStream, normalizeUIMessageStreamResponse, trackUIMessageStreamFinish, uiMessageStreamFromResponse, uiMessageTextDelta, withReadableStreamCleanup } from "./stream-output.ts"
import {
  applyAgentToolPolicies,
  withAgentToolStepReporting,
  withJsonCompatibleToolOutputs,
} from "./tool-runtime.ts"
import { inspectAgentTools } from "./tool-inspection.ts"
import { withAgentToolJsonSchemas } from "./tool-schema.ts"
import {
  agentInvocationJournalContentTraceLogSymbol,
  agentInvocationTraceIdContextKey,
  traceAgentInvocationError,
  traceAgentChannelDeliveryReminder,
  traceAgentInvocationStart,
} from "./trace.ts"
import { runObservedAgentHook } from "./hooks.ts"
import { runInAgentInvocationScope } from "./internal/invocation-scope.ts"
import {
  resolveAgentTriggerInvocation as resolveAgentTriggerInvocationWithResolvedContext,
  runAgentTriggerWith,
  streamAgentTriggerWith,
} from "./trigger-runtime.ts"
import {
  isColocatedAgentInstructionsBuildSource,
  isWorkspaceAgentOptions,
  rememberDeclaredAgentWorkspace,
  resolveWorkspaceAgentDefaultInstructions,
  resolveWorkspaceInstructionBindings,
  workspaceAgentOwnsWorkspaceDefinition,
  workspaceAgentUsesRegisteredDefinition,
  workspaceDefinitionFromOptions,
  workspaceModeFromOptions,
  workspaceNameFromOptions,
} from "./workspace-agent.ts"

import type {
  AgentActivityTarget,
  AgentActivityUpdate,
  AgentAdapter,
  AgentCapabilitiesInput,
  AgentChannels,
  AgentCapabilityDefinition,
  AgentDataCarrier,
  AgentRunInputContextValues,
  AgentDefinition,
  AgentDriver,
  AgentDriverKind,
  AgentInput,
  AgentInspectionValue,
  AgentInvocationContextValues,
  AgentHookObserverHooks,
  AgentInvoker,
  AgentModelResolver,
  AgentRegistry,
  AgentRunInput,
  AgentRunResult,
  AgentRuntimeConfig,
  AgentRuntimeContext,
  AgentRuntimeContextInput,
  AgentSettings,
  AgentToolDefinition,
  AgentToolSchema,
  AgentToolSet,
  AgentToolStepItem,
  AgentUsageRecord,
  MaybePromise,
  ResolvedAgentRuntimeContext,
} from "./types.ts"
import type {
  AgentInvocationController,
  AgentInvocationSnapshot,
  BackedAgentInvocationOptions,
} from "./agent-invocation.ts"
import type { StreamEvent } from "./messages.ts"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { ResolvedAgentTriggerInvocation, ResolvedAgentTriggerInvocationResult } from "./trigger-runtime.ts"
import type {
  WorkspaceAgentDefinition,
  WorkspaceAgentOptions,
} from "./workspace-agent.ts"
import type {
  ReadonlyWorkspaceFacade,
  WorkspaceName,
} from "@vite-hub/workspace"
import type { WorkflowHandle } from "@vite-hub/workflow"
import type { TraceActivityContext, TraceEventLogEntry } from "@vite-hub/runtime"
import {
  agentWorkflowNames,
  agentIdentityOwner,
  withAgentIdentityOwner,
  hasAgentDefinition,
  resolveAgentWorkflowRuntimeBinding,
  hostDiscovered,
  canDispatchAgentWorkflow,
  resolveAgentWorkflowName,
  portableAgentWorkflowRunId,
  portableAgentWorkflowInput,
  assertAgentRunsInApp,
  agentInvocationSnapshotFromWorkflow,
  workflowOperationOutcome,
  type AgentWorkflowInvocationPayload,
  type AgentWorkflowRun,
  type AgentWorkflowOutput,
} from "./invocation/workflow-binding.ts"
export { portableAgentWorkflowInput, agentWorkflow } from "./invocation/workflow-binding.ts"
import {
  syntheticWorkspaceRun,
  capabilityCliRunSurface,
  baseAgentResolve,
  baseAgentModel,
  baseAgentDriverKind,
  baseAgentDriver,
  baseAgentDefinitionResolve,
  baseAgentDefinitionHealth,
  baseAgentDefinitionStatus,
  baseAgentOutput,
  baseAgentData,
  baseAgentIntercept,
} from "./definition/base-agent-keys.ts"
import { resolveRegistryModule, createResolvedRuntimeContext, createTraceId, createAgentCallbackContext } from "./invocation/runtime-context.ts"
import { createActiveAgentActivity, type ActiveAgentActivity } from "./invocation/activity.ts"
import {
  channelMessageData,
  activeAgentChannel,
  setChannelDeliverySupportContext,
  applyChannelDeliveryEffectIntents,
} from "./invocation/channel-delivery.ts"
import {
  agentInvocationTraceLog,
  agentContentTraceLog,
  agentCapabilityTelemetry,
  agentTelemetryUsesContent,
  agentTelemetryConfigurationForContent,
  scheduleAgentTelemetry,
  createAgentTelemetryScheduler,
  type AgentTelemetryScheduler,
} from "./invocation/telemetry.ts"
import type { AgentDefinitionWithBaseResolve, DefineAgent } from "./definition/define-agent-types.ts"
export type { DefineAgent } from "./definition/define-agent-types.ts"
import {
  createInvocationRuntimeContext,
  withScheduleInput,
  toAgentEventStream,
  toUIMessageStreamResponse,
  requiresInlineInvocation,
  type RunAgentOptions,
  type StreamAgentOptions,
  type SchemaOwnedInvocationTools,
  type CheckedInvocationTools,
} from "./invocation/run-options.ts"
export type { ScheduleRunContextLike, RunAgentOptions, StreamAgentOptions } from "./invocation/run-options.ts"
export { codexDriver, claudeCodeDriver, geminiDriver, antigravityDriver, opencodeDriver, cursorDriver, grokDriver, piDriver, kimiDriver, kiroDriver, fxDriver, museDriver, acpDriver } from "./definition/driver-factories.ts"
import {
  resolveCapabilityCliRunSurface,
  normalizeAgentChannels,
  agentContributesWorkspace,
  agentRequiresWritableWorkspace,
  defineBaseAgent,
} from "./definition/base-agent.ts"
import {
  resolveRegisteredAgentWorkspaceDefinition,
  mergeAgentWorkspaceDefinition,
  resolveOwnedAgentWorkspaceDefinition,
  setOwnedAgentWorkspaceDefinition,
  hasWorkspaceDefinitionOverlay,
  registerResolvedAgentWorkspaceDefinition,
  awaitOwnedAgentWorkspaceRegistration,
  registerOwnedAgentWorkspaceDefinition,
} from "./invocation/workspace-definitions.ts"
import {
  withAgentHostCapabilities,
  hasCustomRun,
  isSettledAgentResult,
  deliveryReminderTranscript,
  deliveryReminderUsageAttributes,
  executionBudgetHasConstraints,
  toAgentAdapterRunContext,
  toTraceContext,
  type AgentInvocationContext,
  type InvocationRunContext,
} from "./invocation/context.ts"
import { invocationFailureWasCancelled } from "./invocation/failure-cancellation.ts"
import { linkAgentInvocationParent, agentInvocationScope } from "./invocation/parent-scope.ts"
import { traceUiMessageStream, maybeTraceAgentStream, maybeTraceUiMessageStreamOutput } from "./invocation/stream-tracing.ts"
import { withEagerStreamUsageExtensions, withEagerUiMessageStreamUsageExtensions } from "./invocation/stream-usage.ts"
import {
  resultWithPreservedProperties,
  appendAgentToolResult,
  withStreamedResult,
  resultWithStreamedTextAndUsage,
  nonBlockingPendingAsyncIterableSource,
  agentToolResultStreamCollector,
  assignResolvedUsageRecord,
  resultWithResolvedUsageRecord,
  resultWithUsageRecord,
  withStreamResultProperties,
} from "./invocation/stream-results.ts"
import { hasTitleDeliveryEffectProvider, deliverUnpreparedWorkflowFailure } from "./invocation/finish-delivery.ts"
import {
  shouldWrapInvocationOutput,
  finishAgentInvocation,
  finalizeAgentInvocationResult,
  resolveFinishUsageRecord,
  hasFinishConsumer,
  finishStreamAgentInvocation,
  finishOutcomeFromCleanup,
  applyFinalOutputRenderers,
  materializeAgentStructuredOutput,
  hasFinishWork,
  finishPreparedInvocationFailure,
} from "./invocation/finish.ts"
import type { AgentInvocationExecutionOptions, AgentInvocationFinishOutcome } from "./invocation/finish.ts"

export { agentInvocationId } from "./invocations.ts"
export { agentInvocationRerunInput } from "./invocation-rerun.ts"
export { invocationPageChanges } from "./invocations/page-changes.ts"
export type { InvocationPageApproval, InvocationPageChange } from "./invocations/page-changes.ts"

export type {
  AgentInvocationAnnotationValue,
  AgentInvocationCancelResult,
  AgentInvocationDeleteOutcome,
  AgentInvocationGetOptions,
  AgentInvocationListOptions,
  AgentInvocationListResult,
  AgentInvocationObservationOptions,
  AgentInvocationPruneOptions,
  AgentInvocationPruneResult,
  AgentInvocationRecord,
  AgentInvocationRecordStatus,
  AgentInvocationRerunInput,
  AgentInvocationRerunUnavailableReason,
  AgentInvocationSummary,
  AgentInvocations,
  AgentInvocationStore,
} from "./invocations.ts"
export type { AgentRetentionDuration, AgentRetentionDurationUnit, AgentRetentionPolicy, AgentRetentionSize, AgentRetentionSizeUnit } from "./retention.ts"
export { getAgentInvocations } from "./invocations/app.ts"
export type { AgentInvocationsDefault, AgentInvocationsDefaultJournal, AgentInvocationsSetting, AgentInvocationsStoreName, AgentInvocationsStoreOptions } from "./invocations/app.ts"

export type {
  AgentInvocationControlOutcome,
  AgentInvocationControlResult,
  AgentInvocationController,
  AgentInvocationInputMode,
  AgentInvocationInputSupport,
  AgentInvocationInspection,
  AgentInvocationSnapshot,
  AgentInvocationStatus,
} from "./agent-invocation.ts"

export type {
  AgentPublicError,
  AgentPublicErrorCode,
  AgentPublicErrorDetails,
} from "./agent-error.ts"

export type {
  AgentAccessInvocationContextValue,
  AgentAccessWorkspaceScopeContext,
  AgentAdapter,
  AgentAdapterFactory,
  AgentAdapterInstructions,
  AgentAdapterInstructionsPart,
  AgentAdapterInstructionsValue,
  AgentInstructionsContent,
  AgentAdapterMetadataContext,
  AgentAdapterResult,
  AgentAdapterRunContext,
  AgentInvoker,
  AgentCapabilities,
  AgentCapabilitiesInput,
  AgentCapabilitiesList,
  AgentCapabilitiesResolver,
  AgentCapabilitiesResolverContext,
  AgentCallbackContext,
  AgentChannelDelivery,
  AgentChannelDeliveryEvent,
  AgentChannelDeliveryEventInput,
  AgentChannelDeliveryEventType,
  AgentChannelDeliveryInspection,
  AgentChannelDeliveryRejection,
  AgentChannelDeliveryStatus,
  AgentCallSettingsInstrumentation,
  AgentCallSettingsInstrumentationContext,
  BuiltInAgentDriver,
  BuiltInAgentDriverName,
  ClaudeCodeDriver,
  CodexDriver,
  GeminiDriver,
  AntigravityDriver,
  OpenCodeDriver,
  CursorDriver,
  GrokDriver,
  PiDriver,
  KimiDriver,
  KiroDriver,
  FxDriver,
  MuseDriver,
  AcpDriver,
  AgentCapabilityHandle,
  AgentCapabilityContext,
  AgentCapabilityDefinition,
  AgentCapabilityInspection,
  AgentCapabilityInspectionDefinition,
  AgentCapabilityInspectionBinding,
  AgentCapabilityInspectionElement,
  AgentCapabilityInspectionView,
  AgentCapabilityHookName,
  AgentCapabilityHooks,
  AgentCapabilityCliCommand,
  AgentCapabilityCliContribution,
  AgentCapabilityCliExecutionInput,
  AgentCapabilityCliExecutionResult,
  AgentCapabilityCliOutputDefinition,
  AgentCapabilityCliOutputFormat,
  AgentCapabilityCliRunContext,
  AgentCapabilityCliResolver,
  AgentCapabilityCliStandardSchemaResultFailure,
  AgentCapabilityCliStandardSchemaResultSuccess,
  AgentCapabilityCliStandardSchemaV1,
  AgentCapabilityInput,
  AgentCapabilityMode,
  AgentCapabilityPhase,
  AgentCapabilityRuntimeContext,
  AgentChannelDeliveryEffectContext,
  AgentChannelDeliveryFinishEffect,
  AgentChannelDeliveryEffectIntent,
  AgentChannelDeliveryEffectIntentOptions,
  AgentChannelDeliveryEffectPayload,
  AgentChannelDeliveryEffectKind,
  AgentChannelDeliveryFinishEffectCallback,
  AgentChannelDeliveryFinishEffectResult,
  AgentChannelDeliveryFinishEffectContext,
  AgentChannelDeliveryReactionInput,
  AgentChannelDeliveryReactionPayload,
  AgentChannelDeliveryReplyInput,
  AgentChannelDeliveryReplyPayload,
  AgentChannelDeliveryReplyStream,
  AgentChannelDeliveryStatusInput,
  AgentChannelDeliveryStatusPayload,
  AgentChannelDeliveryStatusState,
  AgentChatAgentHookArgs,
  AgentChatErrorHookArgs,
  AgentChatEventHookArgs,
  AgentChatEventHooks,
  AgentChatFinishExtension,
  AgentChatMessage,
  AgentChatMessageHookArgs,
  AgentChatOptions,
  AgentChatWrapUpOptions,
  AgentChatPlatformAdapter,
  AgentChatPlatformResolver,
  AgentChatPlatformsResolver,
  AgentChatSendMessage,
  AgentChatSessionOptions,
  AgentChatTriggerHistory,
  AgentChannelDefinition,
  AgentChannelFactory,
  AgentChannelInput,
  AgentChannelHistory,
  AgentChannelHistoryCollection,
  AgentChannelHistoryQuery,
  AgentChannelInputs,
  AgentChannelMessage,
  AgentChannelMessageCalls,
  AgentChannelMessageContext,
  AgentChannelMessageDefinition,
  AgentChannelMessageMethod,
  AgentChannelMessageMethodHandler,
  AgentChannelMessageMethods,
  AgentChannelMessageOf,
  AgentChannelReplyCalls,
  AgentChannelTriggerContext,
  AgentChannelTriggerDefinition,
  AgentDefinitionHooks,
  AgentDurableChannelTriggerContext,
  AgentGitHubMessageCalls,
  AgentChannels,
  AgentDeliveryArtifact,
  AgentDeliveryArtifactPlacement,
  AgentDataCarrier,
  AgentDefinition,
  AgentDefinitionCliOptions,
  AgentInspectionCapabilityMetadata,
  AgentInspectionConfigMetadata,
  AgentInspectionConfigValue,
  AgentInspectionDriverMetadata,
  AgentInspectionFileTreeItem,
  AgentInspectionProviderMetadata,
  AgentInspectionMetadata,
  AgentInspectionModelExecutionMetadata,
  AgentInspectionModelMetadata,
  AgentInspectionToolDefinition,
  AgentInspectionValue,
  AgentAskDriver,
  AgentAskQuestions,
  AgentAskQuestionsResolver,
  AgentDriver,
  ExternalAgentOptions,
  AgentDriverAdaptiveCapacityOptions,
  AgentDriverCapacityOptions,
  AgentDriverCapacityQueueOptions,
  AgentDriverCapacitySample,
  AgentDriverCapacitySampleContext,
  AgentDriverContribution,
  AgentDriverContributionKind,
  AgentDriverKind,
  AgentExecution,
  AgentErrorHook,
  AgentErrorHookEvent,
  AgentFinishEvent,
  AgentFinishExtensions,
  AgentFinishExtensionValues,
  AgentFinishHook,
  AgentFinishHookEvent,
  AgentHostIdentity,
  AgentProviderDriverOptions,
  AgentProviderPermissions,
  AgentInput,
  AgentInputHook,
  AgentInterceptContext,
  AgentInterceptHandler,
  AgentHookObserver,
  AgentHookObserverEvent,
  AgentHookObserverHooks,
  AgentHookOutcome,
  AgentHookOwner,
  AgentInvocationExtensions,
  AgentOutputExtensions,
  AgentOutputExtensionValues,
  AgentInvocationContextStore,
  AgentInvocationContextValues,
  AgentInvocationHooks,
  AgentInvocationReference,
  AgentInvokerMeta,
  AgentInvokerOptions,
  AgentInvokerResolveContext,
  AgentMessageChannelSettings,
  AgentMessageConcurrency,
  AgentMessageDeliveryKind,
  AgentMessageFilter,
  AgentMessageFilterContext,
  AgentMessageLockScope,
  AgentOutputDefinition,
  AgentGatewayModel,
  AgentModelInput,
  AgentModelDriver,
  AgentModelExecutionInstrumentation,
  AgentModelResolverContext,
  AgentModelExecutionOptions,
  AgentModelInstrumentation,
  AgentModelResolver,
  AgentModelInstrumentationContext,
  AgentChannelsOptions,
  AgentModelsEmulateSeed,
  AgentModelsOptions,
  AgentOptions,
  AgentOutputExtensionEvent,
  AgentOutputExtensionProvider,
  AgentOutputRenderer,
  AgentProvidersOptions,
  AgentRegistryHandlerOptions,
  AgentRegistry,
  AgentRegistryModule,
  AgentRunContext,
  AgentRunActivity,
  AgentRunCallbackContext,
  AgentRunDriver,
  AgentRunHandler,
  AgentRunInput,
  AgentRunInputContextValues,
  AgentRunMetadata,
  AgentRunResult,
  AgentRuntime,
  AgentSandboxDefinition,
  AgentRuntimeBinding,
  AgentRuntimeConfig,
  AgentRuntimeContext,
  AgentRuntimeContextInput,
  AgentRuntimeHooks,
  AgentRuntimeName,
  AgentUsage,
  AgentUsageCredentialSource,
  AgentUsageCost,
  AgentUsageRecord,
  AgentUIMessageStreamProjection,
  AgentUIMessageStreamProjectionResolver,
  AgentWebhookRegistrationDefinition,
  AgentChannelWebhookRegistrationDefinition,
  AgentWorkflowRuntimeBinding,
  AgentSettings,
  AgentShutdownOptions,
  AgentSourceProvenance,
  AgentToolDefinition,
  AgentToolSchema,
  AgentToolStandardSchema,
  AgentToolTransform,
  AgentToolPolicyContext,
  AgentToolPolicyDecision,
  AgentCloudflareStateProviderOptions,
  AgentMemoryStateProviderOptions,
  AgentSqlStateProviderOptions,
  AgentStateProviderOptions,
  AgentTelemetry,
  AgentTelemetryContentOptions,
  AgentTelemetryExportContext,
  AgentTelemetryLogsExportContext,
  AgentTelemetryRegistration,
  AgentTelemetryTracesExportContext,
  AgentToolInspection,
  AgentTriggerContext,
  AgentTriggerDefinition,
  AgentTriggerAcceptedInvocation,
  AgentTriggerFailedEvent,
  AgentTriggerPrepareResult,
  AgentTriggerTask,
  AgentTriggerInvokeResult,
  AgentTriggerRunInvokeResult,
  AgentToolResolver,
  AgentToolSet,
  AgentToolStep,
  AgentWaitUntil,
  AgentProviderCredentialContext,
  AgentProviderReadinessCheck,
  AgentProviderStatus,
  AgentProviderUsageLimits,
  AgentProviderCredentialResolver,
  AgentProviderCredentialValue,
  AgentProviderEnvironment,
  AgentProviderEnvironmentResolver,
  AgentProviderExitContext,
  AgentProviderLaunchCommand,
  AgentProviderLaunchContext,
  AgentProviderLaunchResolver,
  AgentProviderSealedCredential,
  AgentProviderWorkingDirectoryResolver,
  ClaudeCodeDriverOptions,
  CodexDriverOptions,
  CodexReasoningEffort,
  GeminiDriverOptions,
  AntigravityDriverOptions,
  OpenCodeDriverOptions,
  CursorDriverOptions,
  GrokDriverOptions,
  PiDriverOptions,
  KimiDriverOptions,
  KiroDriverOptions,
  FxDriverOptions,
  MuseDriverOptions,
  AcpDriverOptions,
  OpenAICompatibleAgentDriverOptions,
  SignInAgentDriverOptions,
  CodexReasoningSummary,
  CodexWorkspaceWriteAccess,
  CustomAgentDriver,
  DiscoveredAgentDefinition,
  MaybePromise,
  MaybeResolvable,
  PublishedAgentDeliveryArtifact,
  Resolvable,
  ResolvedAgentModuleOptions,
  ResolvedAgentStateProviderOptions,
  ResolvedAgentTriggerDefinition,
  ResolvedAgentRuntimeContext,
  WorkspaceAgentWorkspaceOptions,
  WorkspaceAgentWorkspaceConfig,
} from "./types.ts"

export { defineAgentInvoker } from "./invoker.ts"

export type {
  WorkspaceAgentDefinition,
  WorkspaceAgentDefaults,
  WorkspaceAgentOptions,
} from "./workspace-agent.ts"

export type {
  AgentActivity,
  AgentMessagePhase,
  Message,
  MessageMetadata,
  MessagePart,
  MessageRole,
  RunEvent,
  StreamEvent,
  ToolInvocation,
  ToolInvocationState,
} from "./messages.ts"

export type {
  AgentChannelContext,
  AgentChatContext,
  AgentChatRunContext,
} from "./chat-trigger.ts"
interface StartedAgentWorkflow<CALL_OPTIONS = unknown, TOutput = unknown> {
  activity?: ActiveAgentActivity
  handle: WorkflowHandle<AgentWorkflowInvocationPayload<CALL_OPTIONS>, TOutput>
  invocationJournal?: AgentInvocationJournal
  run: AgentWorkflowRun<TOutput>
  settled?: Promise<void>
}


const agentWorkflowHandles = new WeakMap<object, Map<string, WorkflowHandle<AgentWorkflowInvocationPayload, unknown>>>()

async function startAgentWorkflowRecovery<TPayload, TResult>(
  handle: WorkflowHandle<TPayload, TResult>,
  payload: TPayload,
  options: { id?: string },
): Promise<void> {
  let failure: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const [error] = await handle.start(payload, options)
      if (error) throw error
      return
    }
    catch (error) {
      failure = error
    }
  }
  throw failure
}

async function getAgentWorkflowHandle<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
  TOutput,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput, CALL_OPTIONS>,
  name: string,
  reuseRegistry: boolean,
  recovery = false,
): Promise<WorkflowHandle<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>> {
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const handles = agentWorkflowHandles.get(agent as object) || new Map<string, WorkflowHandle<AgentWorkflowInvocationPayload, unknown>>()
  const cacheKey = `${reuseRegistry ? "registry" : "inline"}:${name}`
  const existing = handles.get(cacheKey)
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  if (existing) return existing as WorkflowHandle<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>

  const { createWorkflow } = await loadAgentWorkflowModule()
  const { getInlineWorkflowDefinitions, getWorkflowRuntimeRegistry, loadWorkflowDefinition, registerInlineWorkflowDefinition } = await loadAgentWorkflowRuntimeStateModule()
  const registry = getWorkflowRuntimeRegistry()
  const discoveredWorkflow = registry && Object.hasOwn(registry, name) ? registry[name] : undefined
  if (discoveredWorkflow && !reuseRegistry && !recovery) {
    throw agentDiagnostics.AGENT_R0422({ message: `[vitehub] Workflow name ${JSON.stringify(name)} belongs to a discovered Agent. Another Agent cannot use it. Give this Agent its own name with agentWorkflow("other-name"), or run the discovered Agent.` })
  }
  const registered = (reuseRegistry && discoveredWorkflow) || (agentWorkflowNames.has(name) && getInlineWorkflowDefinitions().has(name))
  if (registered) {
    const definition = await loadWorkflowDefinition(name)
    if (Boolean(definition?.internalAgentInvocationRecovery) !== recovery) {
      throw agentDiagnostics.AGENT_R0422({ message: `Workflow name ${JSON.stringify(name)} conflicts with an Agent invocation recovery Workflow.` })
    }
  }
  if (!registered && recovery) {
    registerInlineWorkflowDefinition(name, {
      internalAgentInvocationRecovery: true,
      handler: async (workflowContext) => {
        const { runAgentWorkflowDefinition } = await import("./runtime/workflow.ts")
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        return await runAgentWorkflowDefinition(agent as never, workflowContext as never, runAgentInlineWithContext as never) as AgentWorkflowOutput<TOutput>
      },
      rootStep: false,
    })
  }
  const handle = registered || recovery
    // SAFETY: The Agent Workflow registry and recovery registration above own this exact payload and output contract.
    ? createWorkflow<AgentWorkflowInvocationPayload<CALL_OPTIONS>>(name) as WorkflowHandle<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>
    : createWorkflow<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>(name, async (workflowContext) => {
        const { runAgentWorkflowDefinition } = await import("./runtime/workflow.ts")
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        return await runAgentWorkflowDefinition(agent as never, workflowContext as never, runAgentInlineWithContext as never) as AgentWorkflowOutput<TOutput>
      }, { internalAgentWorkflow: true, rootStep: false })
  agentWorkflowNames.add(name)
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  handles.set(cacheKey, handle as WorkflowHandle<AgentWorkflowInvocationPayload, unknown>)
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  agentWorkflowHandles.set(agent as object, handles)
  return handle
}

async function reserveAgentChannelItem<TRuntimeConfig extends AgentRuntimeConfig>(agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>, context: AgentRuntimeContext<TRuntimeConfig> & RetryableChannelItemContext): Promise<AgentInvocationJournal<TRuntimeConfig> | undefined> {
  if (!agent.invocations) return
  await loadAgentHost()
  const journal = await bindAgentInvocations(agent.invocations, { ...context, run: { ...context.run, runId: context.run?.runId || createTraceId(), annotations: pendingAgentInvocationAnnotations(context.run?.annotations) } }, {
    agentName: agentInvocationName(agent, context),
    enforcement: "strict",
    recoverPending: true,
    ...(context[channelItemRetryFailure] ? { reopenFailed: "retry-pending" } : {}),
  })
  if (journal?.claimStatus !== "owned") {
    if (journal?.claimStatus === "conflict") throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
    throw agentDiagnostics.AGENT_INVOCATION_CLAIM_UNAVAILABLE()
  }
  const binding = resolveAgentWorkflowRuntimeBinding<TRuntimeConfig>(agent)
  if (!journal.createdNew) {
    try {
      const stableId = context.run?.runId || ""
      const stored = await agent.invocations.getByRunId(stableId, agentInvocationName(agent, context))
      const dispatch = stored?.workflow
      // An existing discovery-default reservation needs its Agent identity
      // even when legacy metadata cannot show whether dispatch was accepted.
      if (!canDispatchAgentWorkflow(binding, context)) {
        if (binding || dispatch) {
          if (dispatch && await journal.confirmWorkflowDispatch(dispatch)) throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
          throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
        }
        return journal
      }
      const workflowName = resolveAgentWorkflowName(agent, binding, context)
      const recoveryState = "discoveryDefault" in binding
        ? await loadInstalledAgentWorkflowRuntimeStateModule()
        : await loadAgentWorkflowRuntimeStateModule()
      const recoveryConfig = recoveryState ? recoveryState.getWorkflowRuntimeConfig() : false
      // Discovery-default agents fall back to inline execution when Workflow
      // is disabled or not installed. There is no provider run to inspect in this case, so keep
      // the claimed reservation for the inline retry path.
      if (recoveryConfig === false && "discoveryDefault" in binding) return journal
      const handle = await getAgentWorkflowHandle<TRuntimeConfig, unknown, unknown>(agent, workflowName, hostDiscovered(context))
      // Legacy reservations lack dispatch intent and may already have been accepted.
      if (!dispatch && recoveryConfig && recoveryConfig.driver === "vercel") throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
      if (dispatch && (dispatch.provider !== (recoveryConfig && recoveryConfig.driver) || dispatch.name !== workflowName)) {
        throw agentDiagnostics.AGENT_WORKFLOW_REPLAY_UNSAFE({ reason: "Workflow dispatch identity changed" })
      }
      if ((recoveryConfig && recoveryConfig.driver) === "vercel" && dispatch) {
        if (!dispatch.id) {
          throw agentDiagnostics.AGENT_WORKFLOW_REPLAY_UNSAFE({ reason: "Workflow dispatch acknowledgement is unknown" })
        }
      }
      const providerId = (recoveryConfig && recoveryConfig.driver) === "vercel" && dispatch?.id ? dispatch.id : recoveryConfig && recoveryConfig.driver === "cloudflare" ? await portableAgentWorkflowRunId(stableId) : stableId
      const [acceptedError, accepted] = await handle.getRun(providerId)
      if (acceptedError) throw acceptedError
      if (accepted.status !== "unknown") {
        if (!await journal.confirmWorkflowDispatch()) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "confirm the accepted Workflow Invocation" })
        throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
      }
      // A missing marker is ambiguous for legacy reservations. Only an explicit
      // false means the provider call was never attempted; an attempted or
      // unknown marker must stay pending until the provider can be reconciled.
      if (await journal.getWorkflowDispatchAttempted() !== false) {
        throw agentDiagnostics.AGENT_WORKFLOW_REPLAY_UNSAFE({ reason: "Workflow dispatch acknowledgement is unknown" })
      }
      if ((recoveryConfig && recoveryConfig.driver) === "vercel" && dispatch) {
        throw agentDiagnostics.AGENT_WORKFLOW_REPLAY_UNSAFE({ reason: "The acknowledged Workflow run is unavailable" })
      }
    } catch (error) {
      await journal.releaseClaim()
      throw error
    }
  }
  return journal
}
installAgentChannelItemReservation(reserveAgentChannelItem)

async function runAgentAsWorkflow<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
  TOutput,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput, CALL_OPTIONS>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  options: { fresh?: boolean, onInputHandoff?: () => void } = {},
): Promise<StartedAgentWorkflow<CALL_OPTIONS, AgentWorkflowOutput<TOutput>> | undefined> {
  assertAgentRunsInApp(agentForInvocationChannel(agent, context, input), context)
  const binding = resolveAgentWorkflowRuntimeBinding<TRuntimeConfig>(agent)
  const cloudflareEnv = context.cloudflare?.env || getActiveCloudflareEnv()
  if (!canDispatchAgentWorkflow(binding, context)) return undefined
  // SAFETY: Replay sets this private boolean marker on its runtime; other runtimes may omit it.
  const exclusive = (context as AgentRuntimeContext & { [exclusiveAgentInvocation]?: boolean })[exclusiveAgentInvocation] === true
  let activity = exclusive ? undefined : hasAgentDefinition(agent) ? createActiveAgentActivity(agent, context) : undefined
  let replayReserved = false
  let replayJournal: AgentInvocationJournal<TRuntimeConfig> | undefined
  const ensureActivity = async () => {
    if (!exclusive || replayReserved) return
    const journal = hasAgentDefinition(agent)
      ? await bindAgentInvocations(agent.invocations, { ...context, run: { ...context.run, runId: context.run?.runId || createTraceId(), annotations: pendingAgentInvocationAnnotations(context.run?.annotations) } }, { agentName: agentInvocationName(agent, context), enforcement: "strict", recoverPending: true,
          // SAFETY: Channel dispatch installs the trusted private handoff token before running its Agent.
          replaceClaimToken: (context as AgentRuntimeContext & { [inheritedAgentInvocationClaim]?: string })[inheritedAgentInvocationClaim],
        })
      : undefined
    if (journal?.claimStatus !== "owned") {
      if (journal?.claimStatus === "conflict") throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
      throw agentDiagnostics.AGENT_INVOCATION_CLAIM_UNAVAILABLE()
    }
    replayJournal = journal
    replayReserved = true
    activity = hasAgentDefinition(agent) ? createActiveAgentActivity(agent, context) : undefined
  }
  // Preparation failures happen before a provider run can create its journal.
  const recordPreparationFailure = async (error: unknown) => {
    const status = invocationFailureWasCancelled(error, input.abortSignal) || invocationFailureWasCancelled(error, replayJournal?.abortSignal) ? "cancelled" : "failed"
    await activity?.update(status, error)
    if (!hasAgentDefinition(agent)) return
    const preservesDeliveryRun = isAgentChannelDeliveryWorkflowBinding(input.context?.[agentChannelDeliveryWorkflowContextKey])
    const runId = (!options.fresh || preservesDeliveryRun) && context.run?.runId ? context.run.runId : createTraceId()
    try {
      const journal = replayJournal || await bindAgentInvocations(agent.invocations, {
        ...context,
        run: { ...context.run, runId },
      }, { agentName: agentInvocationName(agent, context), terminalTakeover: true })
      await journal?.finish(status, error)
    }
    catch (journalError) {
      console.error(new AggregateError([error, journalError], "[vitehub] Agent Workflow preparation and invocation journaling failed."))
    }
  }
  let workflowRuntimeState: Awaited<ReturnType<typeof loadInstalledAgentWorkflowRuntimeStateModule>>
  try {
    // A discovered Agent uses Workflow only when the app installs it. agentWorkflow() requires it.
    workflowRuntimeState = "discoveryDefault" in binding
      ? await loadInstalledAgentWorkflowRuntimeStateModule()
      : await loadAgentWorkflowRuntimeStateModule()
  }
  catch (error) {
    await ensureActivity()
    await activity?.update("queued")
    await recordPreparationFailure(error)
    throw error
  }
  if (!workflowRuntimeState) return undefined
  let workflowConfig = workflowRuntimeState.getWorkflowRuntimeConfig()
  let activateCloudflareWorkflow = false
  if ("discoveryDefault" in binding && workflowConfig === undefined) {
    if (input.context?.[requireAgentWorkflowContextKey] !== true || !cloudflareEnv) return undefined
    workflowConfig = { driver: "cloudflare" }
    activateCloudflareWorkflow = true
  }
  if ("discoveryDefault" in binding && workflowConfig === false) return undefined
  if (input.context?.[requireAgentWorkflowContextKey] === true && workflowConfig && workflowConfig.driver === "cloudflare") {
    if (!cloudflareEnv) return undefined
    if (!exclusive) await activity?.update("queued")
    try {
      const workflowName = resolveAgentWorkflowName(agent, binding, context)
      const workflowBindingName = workflowConfig.binding || (await loadAgentWorkflowModule()).getCloudflareWorkflowBindingName(workflowName)
      if (!cloudflareEnv[workflowBindingName]) return undefined
    }
    catch (error) {
      await recordPreparationFailure(error)
      throw error
    }
  }
  if (activateCloudflareWorkflow) {
    workflowRuntimeState.setWorkflowRuntimeConfig(workflowConfig)
  }
  if ("discoveryDefault" in binding && context.agentIdentity) {
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const owner = (context as AgentRuntimeContext & { [agentIdentityOwner]?: object })[agentIdentityOwner]
    if (owner && owner !== agent) return undefined
  }
  const workflowCapabilities = portableWorkflowCapabilityMask(context.capabilities)
  const hasNonportableCapabilities = !await hasOnlyPortableAgentWorkflowCapabilities(context.capabilities)
  if (input.context?.[requireAgentWorkflowContextKey] === true && hasNonportableCapabilities) return undefined
  if ("discoveryDefault" in binding && hasNonportableCapabilities) return undefined

  await ensureActivity()
  if (exclusive || !(input.context?.[requireAgentWorkflowContextKey] === true && workflowConfig && workflowConfig.driver === "cloudflare")) {
    await activity?.update("queued")
  }
  let workflowName: string
  let handle: WorkflowHandle<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>
  let parsedInput: AgentRunInput<CALL_OPTIONS>
  let workflowInput: AgentRunInput<CALL_OPTIONS>
  let parsedInputData = false
  try {
    workflowName = resolveAgentWorkflowName(agent, binding, context)
    handle = await getAgentWorkflowHandle<TRuntimeConfig, CALL_OPTIONS, TOutput>(agent, workflowName, hostDiscovered(context))
    // AbortSignal is live process state and cannot cross a durable Workflow payload.
    parsedInput = hasAgentDefinition(agent)
      ? await withParsedAgentMessageMeta<TRuntimeConfig, CALL_OPTIONS>(agent, input, context.run)
      : input
    if (hasAgentDefinition(agent)) {
      const validatedInput = await parseAgentInputData({ [baseAgentData]: Reflect.get(agent, baseAgentData) }, parsedInput)
      try {
        cloneWorkflowJsonValue({ data: validatedInput.data }, { omitUndefinedObjectProperties: false })
        parsedInput = validatedInput
        parsedInputData = true
      }
      catch {
        parsedInputData = false
      }
    }
    workflowInput = await portableAgentWorkflowInput(parsedInput, context.run?.messageId)
  }
  catch (error) {
    await recordPreparationFailure(error)
    throw error
  }
  const resolvedContext = createResolvedRuntimeContext(context)
  const channelDeliveryBinding = input.context?.[agentChannelDeliveryWorkflowContextKey]
  const durableChannelDelivery = isAgentChannelDeliveryWorkflowBinding(channelDeliveryBinding)
  const inheritedRun = options.fresh && context.run && !durableChannelDelivery
    ? Object.fromEntries(Object.entries(context.run).filter(([key]) => key !== "runId"))
    : context.run
  // SAFETY: withParsedAgentMessageMeta preserves this invocation's call-options type.
  const parsedMessageMeta = parsedAgentMessageMetaState(agent, parsedInput as AgentRunInput<CALL_OPTIONS>, context.run)
  const invocationName = agentInvocationName(agent, context)
  const payload: AgentWorkflowInvocationPayload<CALL_OPTIONS> = {
    ...(parsedInputData ? { parsedInputData: true } : {}),
    ...(context.agentIdentity ? { agentIdentity: context.agentIdentity } : {}),
    ...(invocationName ? { journalAgentName: invocationName } : {}),
    ...(Object.keys(workflowCapabilities).length ? { capabilities: workflowCapabilities } : {}),
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    input: cloneWorkflowJsonValue(workflowInput) as AgentRunInput<CALL_OPTIONS>,
    callerAbortSignal: agentInvocationCallerAbortSignal(input),
    // Headers and bodies may contain webhook credentials and remain process-local by design.
    ...(context.request ? { requestUrl: context.request.url } : {}),
    ...(parsedMessageMeta !== undefined ? { parsedMessageMeta } : {}),
    ...(hasResolvedAgentInvokerInput(input) ? { resolvedInvoker: true, resolvedInvokerReplay: agentInvokerInputReplayProvenance(input) } : {}),
    runtime: context.runtime,
    runtimeConfig: resolvedContext.runtimeConfig,
    ...(inheritedRun ? { run: inheritedRun } : {}),
    ...(context.trace ? { trace: context.trace } : {}),
  }
  const workflowSettlementTasks: Promise<unknown>[] = []
  const observeSettlement = (promise: PromiseLike<unknown>) => {
    workflowSettlementTasks.push(Promise.resolve(promise))
  }
  const waitUntil = (promise: PromiseLike<unknown>) => {
    const task = Promise.resolve(promise)
    workflowSettlementTasks.push(task)
    context.waitUntil?.(task)
  }
  let inputHandedOff = false
  const workflowEvent = {
    ...(cloudflareEnv ? { env: cloudflareEnv } : {}),
    onDispatch() {
      if (inputHandedOff) return
      options.onInputHandoff?.()
      inputHandedOff = true
    },
    settled: observeSettlement,
    waitUntil,
    context: {
      ...(context.cloudflare ? { cloudflare: context.cloudflare } : {}),
      settled: observeSettlement,
      waitUntil,
    },
  }
  // Durable Channel recovery may be a fresh provider start while still owning
  // one persisted logical run. Initial starts remain stable by claim, while a
  // fresh recovery gets a new provider ID after a definitive rejection.
  const workflowProviderRunId = context.run?.runId && durableChannelDelivery && channelDeliveryBinding.steer
    ? `${context.run.runId}:${channelDeliveryBinding.steer.claimId}${options.fresh ? `:${crypto.randomUUID()}` : ""}`
    : context.run?.runId
  const workflowRunId = context.run?.runId && (!options.fresh || durableChannelDelivery)
    ? exclusive && (workflowConfig && workflowConfig.driver) === "vercel"
      ? undefined
      : workflowConfig && workflowConfig.driver === "cloudflare"
      ? await portableAgentWorkflowRunId(workflowProviderRunId ?? context.run.runId)
      : workflowProviderRunId ?? context.run.runId
    : undefined
  const deferRecovery = async (runId: string, sourceRunId: string): Promise<boolean> => {
    if (!hasAgentDefinition(agent)) return false
    try {
      const recoveryId = await portableAgentWorkflowRunId(`${runId}-invocation-recovery`)
      const recoveryHandle = await getAgentWorkflowHandle<TRuntimeConfig, CALL_OPTIONS, TOutput>(
        agent,
        getAgentInvocationRecoveryWorkflowName(handle.name),
        hostDiscovered(context),
        true,
      )
      await workflowRuntimeState.runWithWorkflowRuntimeEvent(workflowEvent, () => startAgentWorkflowRecovery(recoveryHandle, {
        invocationRecovery: {
          ...(agentInvocationName(agent, context) ? { agentName: agentInvocationName(agent, context) } : {}),
          runId,
          sourceRunId,
          workflowName,
        },
        ...(context.trace ? { trace: context.trace } : {}),
      }, (workflowConfig && workflowConfig.driver) === "vercel" ? {} : { id: recoveryId }))
      return true
    }
    catch {
      return false
    }
  }
  let run: AgentWorkflowRun<AgentWorkflowOutput<TOutput>>
  if (replayJournal) {
    // A replay can be cancelled after reserving the journal but before the
    // provider accepts the Workflow run. Observe the durable request before
    // handing the claim to the provider.
    try {
      await replayJournal.watchCancellation(invocationCancellationDriver(agent))
      replayJournal.abortSignal.throwIfAborted()
      if (!await replayJournal.prepareWorkflowDispatch({ name: workflowName, provider: (workflowConfig && workflowConfig.driver) || "unknown" })) {
        throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the Workflow dispatch intent" })
      }
      payload.invocationClaimToken = await replayJournal.handoffClaim({ workflowDispatch: true })
      if (!payload.invocationClaimToken) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "transfer the Invocation execution claim" })
    }
    catch (error) {
      await recordPreparationFailure(error)
      throw error
    }
  }
  try {
    // Storage handoff can yield after cancellation was requested. Check the
    // journal signal at the last possible point before accepting the run.
    replayJournal?.abortSignal.throwIfAborted()
    const [error, started] = await workflowRuntimeState.runWithWorkflowRuntimeEvent(workflowEvent, () => handle.start(
      payload,
      workflowRunId ? { id: workflowRunId } : {},
    ))
    if (error) throw error
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    run = started as AgentWorkflowRun<AgentWorkflowOutput<TOutput>>
  }
  catch (error) {
    const status = invocationFailureWasCancelled(error, input.abortSignal) || invocationFailureWasCancelled(error, replayJournal?.abortSignal) ? "cancelled" : "failed"
    await activity?.update(status, error)
    const ambiguous = Boolean(replayJournal && (workflowConfig && workflowConfig.driver) === "vercel" && inputHandedOff)
      || isAmbiguousAgentWorkflowStartFailure(error)
    const failedRunId = !options.fresh && context.run?.runId
      ? context.run.runId
      : workflowRunId || (ambiguous ? undefined : createTraceId())
    if (hasAgentDefinition(agent) && failedRunId) {
      const recoveryAccepted = !ambiguous
        || !(workflowConfig && workflowConfig.driver === "cloudflare" && workflowRunId)
        || (Boolean(agent.invocations) && await deferRecovery(workflowRunId, failedRunId))
      if (recoveryAccepted) {
        const invocationJournal = await bindAgentInvocations(agent.invocations, {
          ...context,
          run: { ...context.run, runId: failedRunId },
        }, { agentName: agentInvocationName(agent, context), deferClaim: ambiguous, executionMode: "workflow", terminalTakeover: true })
        if (!ambiguous) await invocationJournal?.finish(status, error)
      }
    }
    throw error
  }
  const dispatchConfirmed = replayJournal
    ? await replayJournal.confirmWorkflowDispatch({ name: workflowName, provider: run.provider, id: run.id })
    : true
  if (replayJournal && run.provider !== "vercel" && !dispatchConfirmed) {
    const record = context.run?.runId && agent.invocations
      ? await agent.invocations.getByRunId(context.run.runId, agentInvocationName(agent, context))
      : undefined
    if (record?.annotations?.[pendingAgentInvocationAnnotation] !== false) {
      throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "confirm the Workflow Invocation dispatch" })
    }
  }
  if (run.status === "cancelled" || run.status === "completed" || run.status === "failed") {
    await activity?.update(
      run.status,
      run.status === "failed" ? run.error : undefined,
      run.status === "completed" ? finalTextFromAgentOutput(run.result) : undefined,
    )
  }
  const settled = run.status === "cancelled" || run.status === "completed" || run.status === "failed"
    ? Promise.resolve()
    : workflowSettlementTasks.length
      ? Promise.allSettled(workflowSettlementTasks).then(() => undefined)
      : undefined
  const started: StartedAgentWorkflow<CALL_OPTIONS, AgentWorkflowOutput<TOutput>> = { activity, handle, run }
  if (settled) started.settled = settled
  // Vercel's native Workflow owns durable suspension, but arbitrary Agent Definitions cannot
  // be compiled into that deterministic bundle. Its journal begins in the Agent worker instead.
  let invocationJournal: AgentInvocationJournal<TRuntimeConfig> | undefined
  if (hasAgentDefinition(agent) && agent.invocations && (run.provider !== "vercel" || replayJournal)) {
    const snapshot = agentInvocationSnapshotFromWorkflow(run)
    if (!snapshot || (snapshot.status !== "cancelled" && snapshot.status !== "completed" && snapshot.status !== "failed")) {
      const sourceRunId = options.fresh && !durableChannelDelivery ? run.id : context.run?.runId ?? run.id
      if (!await deferRecovery(run.id, sourceRunId)) return started
    }
    invocationJournal = await bindAgentInvocations(agent.invocations, {
      ...context,
      run: { ...context.run, runId: options.fresh && !durableChannelDelivery ? run.id : context.run?.runId ?? run.id },
    }, { agentName: agentInvocationName(agent, context), deferClaim: true, executionMode: "workflow", terminalTakeover: true })
    if (snapshot?.status === "cancelled" || snapshot?.status === "completed" || snapshot?.status === "failed") {
      await invocationJournal?.finish(snapshot.status, snapshot.error)
    }
  }
  if (invocationJournal) started.invocationJournal = invocationJournal
  return started
}

export { inspectAgentTools } from "./tool-inspection.ts"
export { defineCapability } from "./capability-runtime.ts"
export { agentWithSkills } from "./internal/colocated-agent-skills.ts"
export type { AgentSkillFiles } from "./internal/colocated-agent-skills.ts"
export { activeProviderSandbox, agentSettings, recordProviderCheckout, withoutForgeAccess } from "./composition.ts"
export type { ProviderSandboxSession } from "./composition.ts"
export type { AgentWebhookVerificationResult, ResolvedAgentTriggerHandledInvocation, ResolvedAgentTriggerInvocation, ResolvedAgentTriggerInvocationResult } from "./trigger-runtime.ts"
export { createMessage, deserializeMessages, getMessageText, isAttachmentPart, resolveAttachmentData, serializeMessages } from "./messages.ts"
export type * from "./messages.ts"
export { createAgentInvocationStreamResponse, readAgentInvocationStream } from "./invocation-stream.ts"
export type { AgentInvocationStreamErrorEvent, AgentInvocationStreamEvent } from "./invocation-stream.ts"
export type { AgentErrorCode } from "./run-errors.ts"
export type { AgentDevLoopAgentSummary, AgentDevLoopDiscoveryResponse } from "./invocation-stream.ts"

export type {
  AgentRunEvent,
  AgentRunEventInput,
  AgentRunEventPublisher,
  AgentRunEvents,
  AgentRunEventStore,
  AgentRunEventStoreResolveContext,
  AgentRunEventStoreResolver,
} from "./run-events.ts"

function createSyntheticWorkspaceRun<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
  TOutput,
>(
  definition: AgentDefinition<TRuntimeConfig, CALL_OPTIONS, any, any, TOutput>,
): NonNullable<AgentDefinition<TRuntimeConfig, CALL_OPTIONS>["run"]> {
  const run: NonNullable<AgentDefinition<TRuntimeConfig, CALL_OPTIONS>["run"]> = async (context) => {
    // Keep the budget passed to the invocation context owned by this synthetic
    // run, including unconstrained runs where the context's default is used.
    const executionBudget = createExecutionBudget({
      ...(context.input.executionBudget || {}),
      ...(context.input.timeout !== undefined && context.input.executionBudget?.deadlineAt === undefined ? { deadlineAt: Date.now() + context.input.timeout } : {}),
      signal: context.input.abortSignal,
    })
    const invocationInput = {
      ...context.input,
      abortSignal: context.input.abortSignal ? AbortSignal.any([context.input.abortSignal, executionBudget.signal]) : executionBudget.signal,
    }
    transferParsedAgentWorkflowInput(context.input, invocationInput)
    markAgentInvocationCallerAbortSignal(invocationInput, agentInvocationCallerAbortSignal(context.input))
    let release: (() => void) | undefined
    let budgetDeferred = false
    const disposeBudget = () => executionBudget?.dispose()
    try {
      context = { ...context, input: invocationInput }
      release = await acquireAgentCapacity(definition, invocationInput.abortSignal)
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      const adapter = await resolveAgentForRun<TRuntimeConfig, CALL_OPTIONS>(definition as never, context)
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      const invocationContext = await createAgentInvocationContext(definition as never, context as never, context.input, "run", undefined, undefined, undefined, executionBudget)
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      const result = await adapter.generate(toAgentAdapterRunContext(invocationContext) as never)
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      const textOutput = typeof result === "object" && result && "text" in result && typeof (result as { text?: unknown }).text === "string"
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        ? (result as { text: string }).text
        : undefined
      if (textOutput !== undefined && result && typeof result === "object") {
        const eagerStreams: AsyncIterable<unknown>[] = []
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        for (const property of ["stream", "fullStream", "textStream"] as const) {
          let descriptor: PropertyDescriptor | undefined
          for (let owner: object | null = result; owner && !descriptor; owner = Object.getPrototypeOf(owner))
            descriptor = Object.getOwnPropertyDescriptor(owner, property)
          if (descriptor && "value" in descriptor && isAsyncIterable(descriptor.value)) eagerStreams.push(descriptor.value)
        }
        await Promise.allSettled([...new Set(eagerStreams)].map(stream => cancellableAsyncIterableSource(stream).cancel()))
      }
      const output = textOutput ?? result
      if (output instanceof Response) {
        if (!output.body) return output
        const finish = release
        const response = await withResponseCleanup(output, async () => { disposeBudget(); finish?.() }, { abortSignal: context.input.abortSignal })
        budgetDeferred = true
        release = undefined
        return response
      }
      if (isAsyncIterable(output)) {
        const finish = release
        const source = cancellableAsyncIterableSource(output)
        const streamed = withCapabilityCleanup(source.stream, async () => { disposeBudget(); finish?.() }, {
          abortSignal: context.input.abortSignal,
          cancelOnAbort: source.cancel,
        })
        budgetDeferred = true
        release = undefined
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        return typeof (output as ReadableStream<unknown>).getReader === "function"
          ? toReadableAsyncIterableStream(streamed)
          : streamed
      }
      if (output && typeof output === "object") {
        const capacityRelease = release
        const sources = new Set<ReturnType<typeof cancellableAsyncIterableSource>>()
        const preservedStreams = new Map<AsyncIterable<unknown>, AsyncIterable<unknown>>()
        let finished = false
        const finish = async (reason?: unknown, completedSource?: ReturnType<typeof cancellableAsyncIterableSource>) => {
          if (finished) return
          finished = true
          context.input.abortSignal?.removeEventListener("abort", onAbort)
          await Promise.allSettled([...sources].filter(source => source !== completedSource).map(source => source.cancel(reason)))
          capacityRelease?.()
          disposeBudget()
        }
        const onAbort = () => void finish(context.input.abortSignal?.reason).catch(() => {})
        const wrapStream = (stream: AsyncIterable<unknown>) => {
          const existing = preservedStreams.get(stream)
          if (existing) return existing
          if (finished) throw agentDiagnostics.AGENT_R0428({ message: "[vitehub] Agent Invocation output has already finished." })
          const source = cancellableAsyncIterableSource(stream)
          sources.add(source)
          const wrapped = withCapabilityCleanup(source.stream, outcome => finish(outcome.failed ? outcome.error : undefined, source), {
            abortSignal: context.input.abortSignal,
            cancelOnAbort: source.cancel,
          })
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          const preserved = typeof (stream as ReadableStream<unknown>).getReader === "function"
            ? toReadableAsyncIterableStream(wrapped)
            : wrapped
          preservedStreams.set(stream, preserved)
          return preserved
        }
        const descriptors: PropertyDescriptorMap = {}
        let hasStreamSurface = false
        let unresolvedLazyStreamSurfaces = 0
        try {
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          for (const property of ["stream", "fullStream", "textStream"] as const) {
            let descriptor: PropertyDescriptor | undefined
            for (let owner: object | null = output; owner && !descriptor; owner = Object.getPrototypeOf(owner))
              descriptor = Object.getOwnPropertyDescriptor(owner, property)
            if (!descriptor) continue
            if ("get" in descriptor) {
              hasStreamSurface = true
              unresolvedLazyStreamSurfaces++
              let initialized = false
              let value: unknown
              descriptors[property] = {
                configurable: true,
                enumerable: descriptor.enumerable ?? false,
                get() {
                  if (!initialized) {
                    try {
                      const resolved = descriptor.get?.call(output)
                      if (isAsyncIterable(resolved)) value = wrapStream(resolved)
                      else {
                        value = resolved
                        unresolvedLazyStreamSurfaces--
                        if (!unresolvedLazyStreamSurfaces && !sources.size) void finish().catch(() => {})
                      }
                      if (isAsyncIterable(resolved)) unresolvedLazyStreamSurfaces--
                      initialized = true
                    }
                    catch (error) {
                      void finish(error).catch(() => {})
                      throw error
                    }
                  }
                  return value
                },
              }
            }
            else {
              if (!isAsyncIterable(descriptor.value)) continue
              hasStreamSurface = true
              descriptors[property] = {
                ...descriptor,
                value: wrapStream(descriptor.value),
              }
            }
          }
          if (isUIMessageStreamResult(output)) {
            hasStreamSurface = true
            unresolvedLazyStreamSurfaces++
            // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
            const toUIMessageStream = output.toUIMessageStream as (...args: unknown[]) => ReadableStream<unknown>
            let uiMessageStreamResolved = false
            descriptors.toUIMessageStream = {
              configurable: true,
              enumerable: false,
              value: (...args: unknown[]) => {
                if (finished) throw agentDiagnostics.AGENT_R0429({ message: "[vitehub] Agent Invocation output has already finished." })
                try {
                  const stream = toUIMessageStream.apply(output, args)
                  if (!uiMessageStreamResolved) {
                    uiMessageStreamResolved = true
                    unresolvedLazyStreamSurfaces--
                  }
                  return wrapStream(stream)
                }
                catch (error) {
                  void finish(error).catch(() => {})
                  throw error
                }
              },
            }
          }
        }
        catch (error) {
          await finish(error)
          throw error
        }
        if (hasStreamSurface) {
          if (context.input.abortSignal?.aborted) onAbort()
          else context.input.abortSignal?.addEventListener("abort", onAbort, { once: true })
          const preserved = resultWithPreservedProperties(output, descriptors)
          release = undefined
          budgetDeferred = true
          return preserved
        }
      }
      return output
    }
    finally {
      release?.()
      if (!budgetDeferred) disposeBudget()
    }
  }
  return Object.assign(run, { [syntheticWorkspaceRun]: true })
}

function createWorkspaceAgentDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TOutput = unknown,
>(
  options: WorkspaceAgentOptions<TRuntimeConfig, Name, CALL_OPTIONS, TInvokerProfile, AgentInvocationContextValues, AgentCapabilitiesInput<TRuntimeConfig, Name, CALL_OPTIONS> | undefined, TOutput>,
  validatedChannels?: AgentChannels<TRuntimeConfig>,
): WorkspaceAgentDefinition<TRuntimeConfig, Name, CALL_OPTIONS, TInvokerProfile, AgentInvocationContextValues, AgentCapabilitiesInput<TRuntimeConfig, Name, CALL_OPTIONS> | undefined, TOutput> {
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const workspaceDefinition = workspaceDefinitionFromOptions(asUnknownBoundary(options) as WorkspaceAgentOptions<AgentRuntimeConfig, Name>)
  if (Array.isArray(options.capabilities)) {
    validateAgentCapabilityComposition(options.capabilities, {
      driverKind: normalizeAgentDriver(options).kind,
      hasWorkspace: true,
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      workspaceMode: workspaceModeFromOptions(asUnknownBoundary(options) as WorkspaceAgentOptions<AgentRuntimeConfig, Name>),
    })
  }
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const definition = defineBaseAgent<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TOutput>({
    ...options,
    description: options.description,
    hooks: options.hooks,
    runtime: options.runtime,
    version: options.version,
    workspace: workspaceDefinition,
  } as never, validatedChannels) as WorkspaceAgentDefinition<TRuntimeConfig, Name, CALL_OPTIONS, TInvokerProfile, AgentInvocationContextValues, AgentCapabilitiesInput<TRuntimeConfig, Name, CALL_OPTIONS> | undefined, TOutput>

  if (!definition.run) {
    definition.run = createSyntheticWorkspaceRun(definition)
  }

  Object.assign(definition, workspaceDefinition, {
    __vitehubWorkspaceAgent: true,
    __vitehubWorkspaceAgentOptions: options,
  })
  return definition
}

// SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
const defineAgentDefinition: DefineAgent = ((options: unknown) => {
  // SAFETY: The layer owner only supplies settings from an existing Agent Definition.
  const configured = createConfiguredAgentDefinition(options, settings => defineAgentDefinition(settings as never))
  if (configured) return configured
  // Named lists follow the same per-key layering rules as inline Channel records.
  if (isRuntimeRecord(options) && Array.isArray(options.channels)) {
    options = { ...options, channels: normalizeAgentChannels(options.channels) }
  }
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const agentOptions = resolveAgentLayerOptions(options, settings => {
    const channels = normalizeAgentChannels(settings.channels)
    settings.channels = channels
    return isWorkspaceAgentOptions(settings) || agentContributesWorkspace({ capabilities: settings.capabilities, channels })
  }, name => {
    throw agentDiagnostics.AGENT_PRESET_UNKNOWN({ name })
  }) as AgentSettings
  const channels = normalizeAgentChannels(agentOptions.channels)
  const name = agentOptions.name?.trim()
  if (name && name.length > 512) {
    throw agentDiagnostics.AGENT_R0430({ message: "[vitehub] Agent names cannot exceed 512 characters." })
  }
  let normalizedOptions = channels === agentOptions.channels
    ? agentOptions
    : { ...agentOptions, channels }
  if (name !== normalizedOptions.name) normalizedOptions = { ...normalizedOptions, name }
  if (isWorkspaceAgentOptions(normalizedOptions)) {
    return rememberAgentLayerOptions(createWorkspaceAgentDefinition(normalizedOptions), normalizedOptions, agentOptions)
  }
  const definition = agentContributesWorkspace({
    capabilities: normalizedOptions.capabilities,
    channels,
  })
    ? createWorkspaceAgentDefinition({
        ...normalizedOptions,
        workspace: {
          mode: agentRequiresWritableWorkspace({
            capabilities: normalizedOptions.capabilities,
            channels,
          })
            ? "write"
            : "read",
        },
      })
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    : defineBaseAgent(normalizedOptions as never)
  return rememberAgentLayerOptions(definition, normalizedOptions, agentOptions)
}) as DefineAgent

function inheritsDisabledInvocations(parent: unknown): boolean {
  return Object(parent) === parent && Reflect.get(Object(parent), agentInvocationsDisabledKey) === true
}

// SAFETY: The journal setting is resolved before the Agent definition normalization above.
export const defineAgent: DefineAgent = ((options: Parameters<DefineAgent>[0]) => {
  const setting: AgentInvocationsSetting | undefined = options.invocations
  const invocations = resolveAgentInvocationsSetting(setting)
  let agentOptions = options
  if (setting !== invocations) {
    const { invocations: _setting, ...rest } = options
    agentOptions = invocations ? { ...rest, invocations } : rest
  }
  const agent = defineAgentDefinition(agentOptions as never)
  rememberDeclaredAgentWorkspace(agent, options)
  const disabled = setting === false || (setting === undefined && agent.invocations === undefined
    && (inheritsDisabledInvocations(agent) || ("extends" in options && inheritsDisabledInvocations(options.extends))))
  if (!disabled) Reflect.deleteProperty(agent, agentInvocationsDisabledKey)
  if (!disabled && agent.invocations !== undefined) {
    Reflect.deleteProperty(agent, agentInvocationsFallbackKey)
    return agent
  }

  // Without its own journal, the Agent records in the app-wide journal that the generated server installs.
  let assignedInvocations: AgentInvocations | undefined
  if (disabled) Object.defineProperty(agent, agentInvocationsDisabledKey, { configurable: true, enumerable: false, value: true })
  Object.defineProperty(agent, agentInvocationsFallbackKey, {
    configurable: true,
    enumerable: false,
    get() {
      return assignedInvocations === undefined
    },
  })
  Object.defineProperty(agent, "invocations", {
    configurable: true,
    enumerable: false,
    get() {
      if (assignedInvocations || disabled) return assignedInvocations
      return resolveFallbackAgentInvocations()
    },
    set(value: AgentInvocations | undefined) {
      assignedInvocations = value
    },
  })
  return agent
}) as DefineAgent

export function agentWithColocatedInstructions<Agent>(agent: Agent, instructions?: string): Agent {
  if (instructions === undefined || !hasAgentDefinition(agent)) return agent
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const settings = (agent as AgentDefinition & { __vitehubAgentSettings?: AgentSettings }).__vitehubAgentSettings
  if (!settings) return agent
  const driver = normalizeAgentDriver(settings)
  if (driver.kind === "run" || driver.kind === "ask" || driver.kind === "external") return agent
  // An explicitly declared Workspace instruction Source remains authoritative for
  // Provider Drivers, even when a colocated instructions.md is present.
  const workspaceOptions = (agent as AgentDefinition & {
    __vitehubWorkspaceAgentOptions?: { workspace?: unknown }
  }).__vitehubWorkspaceAgentOptions
  // Normalized Sources (the settings Workspace and the definition's own Sources) also hold the
  // instructions.md build Source that a source root derives. That one is not explicit: the
  // Provider Driver gets the document as instructions instead. Authored options hold only what
  // the author declared.
  const hasExplicitWorkspaceInstructions = (value: unknown, normalized: boolean): boolean => {
    if (typeof value !== "object" || !isRuntimeRecord(value)) return false
    const sources = isRuntimeRecord(value.sources) ? value.sources : value
    return (Object.hasOwn(sources, "__vitehubAgentInstructions")
      && !(normalized && isColocatedAgentInstructionsBuildSource(sources.__vitehubAgentInstructions)))
      || (isRuntimeRecord(value.workspace) && hasExplicitWorkspaceInstructions(value.workspace, normalized))
  }
  const explicitWorkspaceInstructions = hasExplicitWorkspaceInstructions(workspaceOptions?.workspace, false)
    || hasExplicitWorkspaceInstructions(settings.workspace, true)
    || hasExplicitWorkspaceInstructions((agent as AgentDefinition & { sources?: unknown }).sources, true)
  if (driver.kind === "provider" && explicitWorkspaceInstructions) return agent
  const configured = driver.instructions
  const template = configured && typeof configured === "object" && !Array.isArray(configured)
    && "template" in configured && !("mode" in configured)
    ? configured
    : undefined
  // A model Driver with a Workspace reads the document from AGENTS.md in the Workspace.
  // A Provider Driver gets it as Driver instructions, so the Workspace stores no copy.
  if (template ? template.content !== undefined : configured !== undefined || (settings.workspace && driver.kind !== "provider")) return agent
  const resolvedInstructions = template ? { ...template, content: instructions } : instructions
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const definition = defineAgent({
    extends: agent,
    name: settings.name,
    driver: { instructions: resolvedInstructions },
  } as never) as Agent
  return withAgentDefinitionDecorations(agent, definition)
}

function withAgentDefinitionDecorations<Agent>(agent: Agent, definition: Agent, options: { ownDriver?: boolean } = {}): Agent {
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const decorations = Object.getOwnPropertyDescriptors(agent as object)
  Reflect.deleteProperty(decorations, agentLayerMetadata)
  delete decorations.__vitehubAgentSettings
  // The rebuilt workspace definition owns the newly filled instruction template.
  delete decorations.__vitehubWorkspaceAgentOptions
  // It also owns its Sources: a Provider Driver with instructions needs no AGENTS.md Source.
  if (decorations.__vitehubWorkspaceAgent) delete decorations.sources
  const originalRun: unknown = decorations.run?.value
  if (typeof originalRun === "function" && syntheticWorkspaceRun in originalRun) delete decorations.run
  // Keep custom lifecycle properties, but regenerate closures over the rebuilt definition.
  for (const [property, marker] of [["health", baseAgentDefinitionHealth], ["status", baseAgentDefinitionStatus]] as const) {
    // SAFETY: Agent definitions are object values, so this assertion is required for reflective property access.
    if (decorations[property]?.value === Reflect.get(agent as object, marker)) delete decorations[property]
    Reflect.deleteProperty(decorations, marker)
  }
  delete decorations.options
  Reflect.deleteProperty(decorations, baseAgentResolve)
  if (options.ownDriver) {
    delete decorations.run
    Reflect.deleteProperty(decorations, agentCapacityScope)
    Reflect.deleteProperty(decorations, baseAgentOutput)
  }
  Reflect.deleteProperty(decorations, baseAgentModel)
  Reflect.deleteProperty(decorations, baseAgentDriverKind)
  Reflect.deleteProperty(decorations, baseAgentDriver)
  Reflect.deleteProperty(decorations, channelDriverSourceSymbol)
  Reflect.deleteProperty(decorations, baseAgentDefinitionResolve)
  if (
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    (agent as AgentDefinition & { [baseAgentDefinitionResolve]?: unknown }).resolve
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    === (agent as AgentDefinition & { [baseAgentDefinitionResolve]?: unknown })[baseAgentDefinitionResolve]
  ) {
    delete decorations.resolve
  }
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  Object.setPrototypeOf(definition as object, Object.getPrototypeOf(agent as object))
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  Object.defineProperties(definition as object, decorations)
  Object.defineProperty(definition, agentDefinitionSourceSymbol, { configurable: true, value: agent })
  return definition
}

function agentForInvocationChannel<Agent extends { channels?: unknown }>(
  agent: Agent,
  context: Pick<AgentRuntimeContext, "run">,
  input: Pick<AgentRunInput, "context">,
): Agent {
  if (!agent.channels) return agent
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const channelDriver = activeAgentChannel(agent.channels as AgentChannels<AgentRuntimeConfig>, createAgentInvocationContextStore(input.context), context.run)?.channel.driver
  return channelDriver ? agentForChannelDriver(agent, channelDriver) : agent
}

const channelDriverAgents = new WeakMap<object, WeakMap<object, unknown>>()
setChannelDriverAgentDeriver(agentForChannelDriver)

function agentForChannelDriver<Agent>(agent: Agent, channelDriver: AgentDriver): Agent {
  const source = agent as object
  let derivedByDriver = channelDriverAgents.get(source)
  if (!derivedByDriver) channelDriverAgents.set(source, derivedByDriver = new WeakMap())
  const cached = derivedByDriver.get(channelDriver)
  if (cached) return cached as Agent
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const workspaceOptions = (agent as { __vitehubWorkspaceAgentOptions?: AgentSettings }).__vitehubWorkspaceAgentOptions
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const settings = workspaceOptions ?? (agent as { __vitehubAgentSettings?: AgentSettings }).__vitehubAgentSettings
  if (!settings) return agent
  const driver = mergeAgentChannelDriver(settings.driver, channelDriver)
  const channels = normalizeAgentChannels(settings.channels)
  const options = { ...settings, channels, driver }
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const definition = (workspaceOptions ? createWorkspaceAgentDefinition(options as never, channels) : defineBaseAgent(options as never, channels)) as Agent
  const derived = withAgentDefinitionDecorations(agent, definition, { ownDriver: true })
  Object.defineProperty(derived, channelDriverSourceSymbol, { value: agent })
  derivedByDriver.set(channelDriver, derived)
  return derived
}

async function resolveAgent<TContext extends AgentRuntimeContext>(
  agent: AgentInput<TContext>,
  context: TContext,
): Promise<AgentAdapter> {
  if (hasAgentDefinition(agent)) {
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    return await agent.resolve(context as never)
  }

  throw agentDiagnostics.AGENT_C0001()
}

async function resolveAgentForRun<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, unknown, CALL_OPTIONS>,
  context: AgentRuntimeContext<TRuntimeConfig>,
): Promise<AgentAdapter<CALL_OPTIONS>> {
  if (hasAgentDefinition(agent)) {
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const resolver = (agent as AgentDefinitionWithBaseResolve<TRuntimeConfig, CALL_OPTIONS>)[baseAgentResolve]
    if (resolver) return await resolver(context)
  }
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  return await resolveAgent(agent, context) as AgentAdapter<CALL_OPTIONS>
}

/** Load an Agent Definition from the generated registry by its discovered name. */
export async function loadAgent<TContext extends AgentRuntimeContext>(
  name: string,
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  registry: AgentRegistry<TContext> = agentRegistry as AgentRegistry<TContext>,
): Promise<AgentInput<TContext>> {
  const loader = Object.hasOwn(registry, name) ? registry[name] : undefined
  if (!loader) {
    throw agentDiagnostics.AGENT_R0001({ name, available: Object.keys(registry).sort() })
  }

  const agent = resolveRegistryModule(await loader())
  if (!agent) {
    throw agentDiagnostics.AGENT_R0002({ name })
  }

  return agent
}

export async function resolveAgentTriggerInvocation<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TInput = unknown,
  CALL_OPTIONS = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, unknown, CALL_OPTIONS>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  triggerId: string,
  input: TInput,
): Promise<ResolvedAgentTriggerInvocationResult<TRuntimeConfig, CALL_OPTIONS>> {
  return await resolveAgentTriggerInvocationWithResolvedContext<TRuntimeConfig, TInput, CALL_OPTIONS>(
    agent,
    createResolvedRuntimeContext(context),
    triggerId,
    input,
  )
}

export async function runAgentTrigger<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TInput = unknown,
  CALL_OPTIONS = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  triggerId: string,
  input: TInput,
): Promise<Response | AgentRunResult | unknown> {
  return await runAgentTriggerWith<TRuntimeConfig, TInput, CALL_OPTIONS>(runAgentWithContext, agent, createResolvedRuntimeContext(await withAgentHostCapabilities(context)), triggerId, input)
}

export interface StreamAgentTriggerOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> {
  onInvocation?: (invocation: ResolvedAgentTriggerInvocation<TRuntimeConfig, CALL_OPTIONS>) => MaybePromise<void>
  output?: "events" | "ui-message-stream"
}

export interface StreamAgentTriggerUIMessageStreamOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TMessage extends UIMessage = UIMessage,
> extends StreamAgentTriggerOptions<TRuntimeConfig, CALL_OPTIONS> {
  output?: "ui-message-stream"
  originalMessages?: TMessage[]
  onFinish?: UIMessageStreamOnEndCallback<TMessage>
}

export function streamAgentTrigger<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TInput = unknown,
  CALL_OPTIONS = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  triggerId: string,
  input: TInput,
  options: StreamAgentTriggerOptions<TRuntimeConfig, CALL_OPTIONS> & { output: "events" },
): Promise<Response | AsyncIterable<StreamEvent>>
export function streamAgentTrigger<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TInput = unknown,
  CALL_OPTIONS = unknown,
  TMessage extends UIMessage = UIMessage,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  triggerId: string,
  input: TInput,
  options?: StreamAgentTriggerUIMessageStreamOptions<TRuntimeConfig, CALL_OPTIONS, TMessage>,
): Promise<Response>
export async function streamAgentTrigger<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TInput = unknown,
  CALL_OPTIONS = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  triggerId: string,
  input: TInput,
  options: StreamAgentTriggerOptions<TRuntimeConfig, CALL_OPTIONS> & Omit<StreamAgentTriggerUIMessageStreamOptions<TRuntimeConfig, CALL_OPTIONS>, "output"> = {},
): Promise<Response | AsyncIterable<StreamEvent>> {
  const output = options.output ?? "ui-message-stream"
  return await streamAgentTriggerWith<TRuntimeConfig, TInput, CALL_OPTIONS, Response | AsyncIterable<StreamEvent>>(
    async (executionAgent, executionContext, runInput, runOptions) => {
      const result = await streamAgentInlineWithContext(executionAgent, executionContext, runInput, runOptions)
      if (output === "events") return isResponse(result) ? result : toAgentEventStream(result)
      if (options.onFinish) {
        const response = isResponse(result) ? result : undefined
        const stream = isUIMessageStreamResponse(response) ? uiMessageStreamFromResponse(response)
          : result instanceof ReadableStream ? result
            : isAsyncIterable(result) ? ReadableStream.from(result) : undefined
        if (stream) {
          const headers = new Headers(response?.headers)
          headers.delete("content-length")
          headers.delete("content-encoding")
          return createAgentUIMessageStreamResponse({
            headers,
            status: response?.status,
            statusText: response?.statusText,
            stream: await trackUIMessageStreamFinish(stream, options.originalMessages, options.onFinish, runInput.abortSignal),
          })
        }
      }
      return toUIMessageStreamResponse(result)
    },
    agent,
    createResolvedRuntimeContext(await withAgentHostCapabilities(context)),
    triggerId,
    input,
    { onInvocation: options.onInvocation, output },
  )
}


async function parseAgentInputData<TInput extends AgentRunInput<unknown>>(
  definition: { [baseAgentData]?: StandardSchemaV1 } | undefined,
  input: TInput,
): Promise<TInput> {
  const schema = definition?.[baseAgentData]
  if (!schema) return input
  const parsed = { ...input, data: await parseStandardSchema(schema, input.data, "Agent input data") }
  transferParsedAgentWorkflowInput(input, parsed)
  return copyAgentInvocationCallerAbortSignal(input, parsed)
}

// Controller cancellation is internal unless the caller supplied its own signal.
async function createAgentInvocationContext<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  definition: AgentDefinition<TRuntimeConfig, CALL_OPTIONS> | undefined,
  context: AgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  invocationKind: "run" | "stream" = "run",
  invocationJournal?: AgentInvocationJournal<TRuntimeConfig>,
  invocationTools?: AgentToolSet,
  invocationCapabilities: readonly AgentCapabilityDefinition[] = [],
  executionBudget: ReturnType<typeof createExecutionBudget> | undefined = executionBudgetHasConstraints(input)
    ? createExecutionBudget({
        ...(input.executionBudget || {}),
        ...(input.timeout !== undefined && input.executionBudget?.deadlineAt === undefined ? { deadlineAt: Date.now() + input.timeout } : {}),
        signal: input.abortSignal,
      })
    : undefined,
): Promise<AgentInvocationContext<TRuntimeConfig, CALL_OPTIONS>> {
  const startedAt = Date.now()
  const replayHasContext = agentInvokerInputReplayProvenance(input).hasContext
  const replayCallerAbortSignal = agentInvocationCallerAbortSignal(input)
  // Preparation can replace or mutate input. Replay must retain the caller's input metadata.
  const replayInput = {
    ...input,
    ...(replayCallerAbortSignal === false ? { abortSignal: undefined } : {}),
    ...(input.context ? { context: { ...input.context } } : {}),
    ...(input.messages ? { messages: [...input.messages] } : {}),
    ...(Array.isArray(input.prompt) ? { prompt: [...input.prompt] } : {}),
  }
  const inputDataParsed = consumeParsedAgentWorkflowInput(input, definition)
  const resolvedContext = createResolvedRuntimeContext(context)
  const invocationContext = createAgentInvocationContextStore(input.context)
  await parseAgentMessageMeta(definition, invocationContext, context.run)
  input = copyAgentInvocationCallerAbortSignal(input, { ...input, context: { ...input.context, ...invocationContext.toJSON() } })
  const telemetryInvocationId = createTraceId()
  let telemetryScheduler: AgentTelemetryScheduler | undefined
  const telemetryChanged = (entry: TraceEventLogEntry) => telemetryScheduler?.changed(entry)
  const toolResults: AgentToolStepItem[] = []
  const toolStepReporter: NonNullable<AgentRuntimeContext<TRuntimeConfig>["toolStepReporter"]> = async (step) => {
    if (step.toolResults?.length) {
      for (const result of step.toolResults) appendAgentToolResult(toolResults, result)
    }
    await context.toolStepReporter?.(step)
  }
  invocationContext.set(agentInvocationTraceIdContextKey, telemetryInvocationId, { overwrite: true })
  const tracedRuntimeContextBase = resolvedContext.trace && resolvedContext.traceLog
    ? resolvedContext
    : {
        ...resolvedContext,
        trace: resolvedContext.trace || { id: createTraceId(context.run) },
        traceLog: resolvedContext.traceLog || createTraceEventLog(),
  }
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const internalDefinition = definition as AgentDefinitionWithBaseResolve<TRuntimeConfig, CALL_OPTIONS> | undefined
  const capabilitiesResolver = internalDefinition?.[baseAgentCapabilitiesResolver]
  const activeChannelContext = activeAgentChannel(definition?.channels, invocationContext, context.run)
  const activeChannel = activeChannelContext?.channel
  const channelCapabilities = activeChannel?.capabilities || []
  const initialTelemetry = agentCapabilityTelemetry([
    ...(definition?.capabilities || []),
    ...channelCapabilities,
    ...invocationCapabilities,
  ])
  const initialTelemetryUsesContent = initialTelemetry.some(({ registration }) => agentTelemetryUsesContent(registration))
  const mayResolveContentTelemetry = capabilitiesResolver !== undefined
  const baseTraceLog = tracedRuntimeContextBase.traceLog || createTraceEventLog()
  const telemetryTraceLogWrapped = initialTelemetry.length > 0 || mayResolveContentTelemetry
  const correlatedTraceLog = telemetryTraceLogWrapped
    ? agentInvocationTraceLog(baseTraceLog, telemetryInvocationId, context.run?.runId, tracedRuntimeContextBase.trace, telemetryChanged)
    : baseTraceLog
  const initialTraceLog = initialTelemetryUsesContent || mayResolveContentTelemetry
    ? agentContentTraceLog(resolvedContext.traceLog, telemetryInvocationId, context.run?.runId, tracedRuntimeContextBase.trace)
    : correlatedTraceLog
  const tracedRuntimeContext = {
    ...tracedRuntimeContextBase,
    traceLog: initialTraceLog === correlatedTraceLog
      ? correlatedTraceLog
      : agentInvocationTraceLog(initialTraceLog, telemetryInvocationId, context.run?.runId, tracedRuntimeContextBase.trace, telemetryChanged),
  }
  let runtimeContext: ResolvedAgentRuntimeContext<TRuntimeConfig> & { runEvents?: AgentRunEventPublisher } = tracedRuntimeContext
  let invoker = createFallbackAgentInvoker(context.run)
  let capabilityPreparationPending = true
  let failureTelemetry = initialTelemetry
  let failureActivity: TraceActivityContext = { owner: "vitehub", phase: "setup" }
  let failureTraced = false
  const telemetryContentTraceLogWrapped = initialTelemetryUsesContent || mayResolveContentTelemetry
  try {
    if (!inputDataParsed) {
      input = await parseAgentInputData(internalDefinition, input)
    }
    const boundRunEvents = bindAgentRunEvents(definition?.runEvents, tracedRuntimeContext)
    runtimeContext = boundRunEvents
      ? { ...tracedRuntimeContext, runEvents: boundRunEvents }
      : tracedRuntimeContext
    let callbackContext = createAgentCallbackContext(runtimeContext)
    bindMessageChannelInstructions(
      invocationContext,
      activeChannel,
    )
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const colocatedSkills = (definition as AgentDefinitionWithBaseResolve<TRuntimeConfig, CALL_OPTIONS> | undefined)?.[colocatedAgentSkillsSymbol]
    invocationContext.set(colocatedAgentSkillsContextKey, colocatedSkills, { overwrite: true })
    invoker = await resolveAgentInvoker(
      definition?.invoker,
      callbackContext,
      invocationContext,
      input,
      context.run,
    )
    if (context.run && invocationContext.get("agent.trigger")?.id === "chat.message") {
      const run = resolveChatMessageRunMetadata(context.run, invoker, input.messages || [])
      await invocationJournal?.setAnnotations(run.annotations)
      context = { ...context, run }
    }
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const workspaceDefinition = definition as Partial<WorkspaceAgentDefinition<TRuntimeConfig>> | undefined
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const workspaceOptions = workspaceDefinition?.__vitehubWorkspaceAgentOptions as WorkspaceAgentOptions<AgentRuntimeConfig> | undefined
    const driverKind = internalDefinition?.[baseAgentDriverKind] || "model"
    if (driverKind === "provider" && input.timeout !== undefined) {
      if (input.timeout > 2_147_483_647) {
        throw agentDiagnostics.AGENT_R0711({ message: "[vitehub] Provider Agent timeout must be no greater than 2,147,483,647 milliseconds." })
      }
      const timeoutSignal = AbortSignal.timeout(input.timeout)
      const callerAbortSignal = agentInvocationCallerAbortSignal(input)
      input = { ...input, abortSignal: input.abortSignal ? AbortSignal.any([input.abortSignal, timeoutSignal]) : timeoutSignal }
      markAgentInvocationCallerAbortSignal(input, callerAbortSignal)
    }
    const resolveReadiness = async () => {
      if (driverKind !== "provider" || !definition?.status) return undefined
      const readinessController = new AbortController()
      const readinessSignal = input.abortSignal ? AbortSignal.any([input.abortSignal, readinessController.signal]) : readinessController.signal
      const readinessTimer = setTimeout(() => readinessController.abort(), 3_000)
      try {
        return await Promise.race([
          Promise.resolve().then(() => definition.status!(context, { abortSignal: readinessSignal, checkRequirements: false })).catch(() => undefined),
          new Promise<undefined>(resolve => {
            if (readinessSignal.aborted) resolve(undefined)
            else readinessSignal.addEventListener("abort", () => resolve(undefined), { once: true })
          }),
        ])
      }
      finally {
        clearTimeout(readinessTimer)
        readinessController.abort()
      }
    }

    const normalizedInvocationCapabilities = normalizeCapabilities(invocationCapabilities) as AgentCapabilityDefinition<TRuntimeConfig>[]
    assertInvocationCapabilities(normalizedInvocationCapabilities)
    const invocationResolvedCapabilities = capabilitiesResolver
      ? await resolveAgentCapabilityDefinitions(capabilitiesResolver, {
          ...agentInvocationCallbackContextValues(invocationContext),
          ...callbackContext,
          abortSignal: input.abortSignal,
          context: invocationContext,
          driver: { kind: driverKind },
          input,
          invoker,
          run: context.run,
        })
      : []
    const agentCapabilities = definition?.capabilities || []
    const accessSource = agentCapabilities[0]?.id === "access" ? agentCapabilities : channelCapabilities
    const leadingAccess = accessSource[0]?.id === "access" ? accessSource.slice(0, 1) : []
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const resolvedCapabilityDefinitions = normalizeCapabilities([
      ...leadingAccess,
      ...invocationResolvedCapabilities,
      ...(accessSource === agentCapabilities && leadingAccess.length ? agentCapabilities.slice(1) : agentCapabilities),
      ...(accessSource === channelCapabilities && leadingAccess.length ? channelCapabilities.slice(1) : channelCapabilities),
      ...normalizedInvocationCapabilities,
    ]) as AgentCapabilityDefinition<TRuntimeConfig>[]
    failureTelemetry = agentCapabilityTelemetry(resolvedCapabilityDefinitions)
    const resolvedTelemetryUsesContent = failureTelemetry.some(({ registration }) => agentTelemetryUsesContent(registration))
    if (mayResolveContentTelemetry && !resolvedTelemetryUsesContent) {
      if (!resolvedContext.traceLog) {
        for (const entry of runtimeContext.traceLog?.entries() || []) {
          await correlatedTraceLog.append(entry)
        }
      }
      runtimeContext = { ...runtimeContext, traceLog: correlatedTraceLog }
    }
    const workspaceMode = workspaceOptions ? workspaceModeFromOptions(workspaceOptions) : "read"
    validateAgentCapabilityComposition(resolvedCapabilityDefinitions, {
      driverKind,
      hasWorkspace: Boolean(workspaceOptions),
      ...(workspaceOptions ? { workspaceMode } : {}),
    })
    const workspaceName = workspaceOptions
      ? workspaceNameFromOptions(workspaceOptions, {}, context.agentIdentity)
      : undefined
    const configuredWorkspaceDefinition = workspaceOptions && workspaceName
      ? { ...workspaceDefinitionFromOptions(workspaceOptions), name: workspaceName }
      : undefined
    const ownsWorkspaceDefinition = workspaceDefinition ? workspaceAgentOwnsWorkspaceDefinition(workspaceDefinition) : false
    const registeredWorkspaceDefinition = workspaceName
      ? await resolveRegisteredAgentWorkspaceDefinition(workspaceName)
      : undefined
    if (workspaceName && ownsWorkspaceDefinition && typeof workspaceDefinition === "object" && workspaceDefinition !== null) {
      await awaitOwnedAgentWorkspaceRegistration(workspaceDefinition, workspaceName)
    }
    const usesRegisteredOwnedDefinition = Boolean(
      workspaceName
      && ownsWorkspaceDefinition
      && registeredWorkspaceDefinition
      && workspaceAgentUsesRegisteredDefinition(workspaceDefinition, workspaceName),
    )
    const configuredDefinitionForMerge = ownsWorkspaceDefinition ? undefined : configuredWorkspaceDefinition
    let resolvedWorkspaceDefinition = workspaceName
      ? ownsWorkspaceDefinition
        ? usesRegisteredOwnedDefinition
          ? registeredWorkspaceDefinition
          : resolveOwnedAgentWorkspaceDefinition(workspaceDefinition, workspaceName, configuredWorkspaceDefinition)
        : mergeAgentWorkspaceDefinition(workspaceName, registeredWorkspaceDefinition, configuredDefinitionForMerge)
      : undefined
    if (workspaceName && ownsWorkspaceDefinition && resolvedWorkspaceDefinition && !registeredWorkspaceDefinition) {
      if (resolvedWorkspaceDefinition && typeof workspaceDefinition === "object" && workspaceDefinition !== null) {
        resolvedWorkspaceDefinition = await registerOwnedAgentWorkspaceDefinition(workspaceDefinition, workspaceName, resolvedWorkspaceDefinition)
      }
      else {
        resolvedWorkspaceDefinition = await registerResolvedAgentWorkspaceDefinition(workspaceName, resolvedWorkspaceDefinition)
      }
      if (resolvedWorkspaceDefinition && typeof workspaceDefinition === "object" && workspaceDefinition !== null) {
        setOwnedAgentWorkspaceDefinition(workspaceDefinition, workspaceName, resolvedWorkspaceDefinition)
      }
    }
    const workspaceUseOptions = resolvedWorkspaceDefinition && (
      ownsWorkspaceDefinition
        ? !usesRegisteredOwnedDefinition
        : hasWorkspaceDefinitionOverlay(configuredDefinitionForMerge)
    )
      ? { definition: resolvedWorkspaceDefinition }
      : undefined
    const workspaceModule = workspaceName ? await import("@vite-hub/workspace") : undefined
    const baseWorkspace = workspaceName && workspaceModule
      ? workspaceMode === "write"
        ? workspaceModule.useWorkspace(workspaceName, workspaceUseOptions ? { ...workspaceUseOptions, mode: "write" } : { mode: "write" })
        : workspaceUseOptions ? workspaceModule.useWorkspace(workspaceName, { ...workspaceUseOptions, mode: "read" }) : workspaceModule.useWorkspace(workspaceName)
      : undefined
    const workspace = baseWorkspace
    const capabilityOptions = resolvedCapabilityDefinitions.length
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      ? { capabilities: resolvedCapabilityDefinitions, hooks: definition?.hooks as never }
      : undefined
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const agentModel = internalDefinition?.[baseAgentModel] as AgentModelResolver<TRuntimeConfig> | undefined
    const agentDriver = internalDefinition?.[baseAgentDriver]
    // SAFETY: agentForChannelDriver stores the Agent Definition that a Channel Driver copy derives from.
    const channelSource = definition ? Reflect.get(definition, channelDriverSourceSymbol) as AgentDefinitionWithBaseResolve<TRuntimeConfig, CALL_OPTIONS> | undefined : undefined
    const resolveCapabilityCli = resolveCapabilityCliRunSurface(definition)
    if (!telemetryTraceLogWrapped && runtimeContext.traceLog && failureTelemetry.length) {
      runtimeContext = { ...runtimeContext, traceLog: agentInvocationTraceLog(runtimeContext.traceLog, telemetryInvocationId, context.run?.runId, runtimeContext.trace, telemetryChanged) }
    }
    if (!telemetryContentTraceLogWrapped && runtimeContext.traceLog && failureTelemetry.some(({ registration }) => agentTelemetryUsesContent(registration))) {
      runtimeContext = { ...runtimeContext, traceLog: agentContentTraceLog(runtimeContext.traceLog, telemetryInvocationId, context.run?.runId, runtimeContext.trace) }
    }
    if (failureTelemetry.length || invocationJournal) await setAgentTelemetryConfiguration(invocationContext, {
      agent: definition?.name ? { name: definition.name } : {},
      capabilities: resolvedCapabilityDefinitions.map(capability => ({
        id: capability.id,
        ...(capability.inspection ? { inspection: capability.inspection } : {}),
      })),
      driver: { kind: driverKind },
      runtime: { name: runtimeContext.runtime },
    })
    if (invocationJournal) {
      const traceConfiguration = async () => {
        if (capabilityPreparationPending) return
        const configuration = getAgentTelemetryConfiguration(invocationContext)?.value
        if (!configuration) return
        const journalTraceLog = invocationJournal.context.traceLog
        const persistedConfiguration = invocationJournal.configuration === "content" || (journalTraceLog
          && agentInvocationJournalContentTraceLogSymbol in journalTraceLog)
          ? configuration
          : agentTelemetryConfigurationForContent(configuration, {})
        await runtimeContext.traceLog?.append({
          activity: { owner: "vitehub", phase: "setup" },
          attributes: {
            "vitehub.agent.configuration": persistedConfiguration,
            ...(persistedConfiguration.fingerprint ? { "vitehub.agent.configuration.fingerprint": persistedConfiguration.fingerprint } : {}),
          },
          name: "vitehub.agent.configured",
          ...(runtimeContext.trace ? { trace: { ...runtimeContext.trace } } : {}),
          type: "run",
        })
      }
      invocationContext.set(agentInvocationConfigurationUpdatedContextKey, traceConfiguration, { overwrite: true })
    }
    callbackContext = createAgentCallbackContext(runtimeContext)
    // Capabilities with preparation hooks may install runtimes or allocate
    // resources. Reject known provider failures before starting those hooks.
    const preflightReadiness = resolvedCapabilityDefinitions.some(capability => capability.prepare) && !internalDefinition?.[baseAgentIntercept]
    const readiness = preflightReadiness
      ? await resolveReadiness()
      : undefined
    if (readiness?.readiness === "unavailable" && !readiness.stale) {
      throw readProviderStatusError(readiness) ?? agentDiagnostics.AGENT_R0726({ message: readiness.reason || "The provider is unavailable." })
    }
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const preparingCapabilities = resolveAgentCapabilities(capabilityOptions, runtimeContext, input, workspace as never, workspaceMode, {
      context: invocationContext,
      executionBudget,
      deferPreparation: Boolean(internalDefinition?.[baseAgentIntercept]),
      driverKind,
      driver: agentDriver,
      ...(channelSource ? { definitionDriver: channelSource[baseAgentDriver] } : {}),
      definitionModel: channelSource?.[baseAgentModel],
      invocationKind,
      invoker,
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      model: agentModel as never,
      resolveCapabilityCli,
      trackInputData: internalDefinition?.[baseAgentData] !== undefined,
      workspaceDefinition: resolvedWorkspaceDefinition,
    })
    const knownUnavailable = (capabilities: Awaited<typeof preparingCapabilities>) => resolveReadiness().then(status => {
      if (status?.readiness === "unavailable" && !status.stale) {
        const error = readProviderStatusError(status) ?? agentDiagnostics.AGENT_R0726({ message: status.reason || "The provider is unavailable." })
        // Input preparation owns resources even when provider preflight fails.
        const cleanup = capabilities.close()
        context.waitUntil?.(cleanup)
        void cleanup.catch(() => undefined)
        throw error
      }
    })
    let capabilities = await preparingCapabilities
    const validateCapabilityInput = async (closeOnError = true) => {
      if (!internalDefinition?.[baseAgentData] || !capabilities.inputDataChanged()) return
      try {
        capabilities.input = await parseAgentInputData(internalDefinition, capabilities.input)
        capabilities.setInputDataBaseline(capabilities.input)
      }
      catch (error) {
        if (!closeOnError) throw error
        try {
          await capabilities.close()
        }
        catch (closeError) {
          throw new AggregateError([error, closeError], "[vitehub] Agent input validation and cleanup failed.")
        }
        throw error
      }
    }
    await validateCapabilityInput()
    const intercept = internalDefinition?.[baseAgentIntercept]
    // Interception can finish without the Driver, so provider readiness waits for its result.
    if (!capabilities.response && !intercept) await knownUnavailable(capabilities)
    const inputHook = definition?.hooks?.["agent:input"]
    let intercepted: { value: unknown } | undefined
    if ((inputHook || intercept) && !capabilities.response) {
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      const observedHooks = definition?.hooks as AgentHookObserverHooks | undefined
      const hookContext = () => ({
        ...callbackContext,
        context: invocationContext,
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        input: capabilities.input as AgentRunInput<CALL_OPTIONS>,
        invoker,
        run: context.run,
      })
      try {
        if (inputHook) {
          await runObservedAgentHook(observedHooks, {
            name: "agent:input",
            owner: "agent",
            phase: "input",
          }, () => inputHook(hookContext()))
        }
        await validateCapabilityInput(false)
        if (intercept) {
          const channelMessage = capabilities.input.data === undefined && !internalDefinition?.[baseAgentData] && activeChannelContext
            ? await channelMessageData(
              activeChannelContext.channel,
              activeChannelContext.channelId,
              invocationContext,
              invocationContext.get("agent.trigger")?.source === "channel",
            )
            : undefined
          const value = await runObservedAgentHook(observedHooks, {
            name: "agent:intercept",
            owner: "agent",
            phase: "input",
          }, () => intercept({
            ...hookContext(),
            data: capabilities.input.data === undefined && channelMessage !== undefined
              ? channelMessage
              : capabilities.input.data,
          }))
          if (value !== undefined) intercepted = { value }
        }
      }
      catch (error) {
        failureActivity = { owner: "agent", phase: "execution" }
        try {
          await capabilities.close()
        }
        catch (closeError) {
          const traceContext = {
            context: invocationContext,
            input,
            invoker,
            run: context.run,
            runtime: runtimeContext,
          }
          await traceAgentInvocationError(traceContext, error, failureActivity)
          await traceAgentInvocationError(traceContext, closeError, { owner: "vitehub", phase: "teardown" })
          failureTraced = true
          throw new AggregateError([error, closeError], "[vitehub] Agent input handling failed and cleanup also failed.")
        }
        throw error
      }
    }
    if (intercept && !capabilities.response) {
      if (!intercepted) capabilities = await capabilities.prepare?.(capabilities.input) ?? capabilities
      await validateCapabilityInput()
      if (!intercepted && !capabilities.response) await knownUnavailable(capabilities)
    }
    let transformed: { tools: typeof capabilities.tools, originalNames: Map<string, string> }
    if (intercepted) {
      transformed = { tools: undefined, originalNames: new Map() }
    }
    else {
      try {
        const collisions = Object.keys(invocationTools || {}).filter(name => Object.hasOwn(capabilities.tools || {}, name))
        if (collisions.length) throw agentDiagnostics.AGENT_INVOCATION_TOOL_NAME_TAKEN({ names: collisions })
        const availableTools = invocationTools ? { ...capabilities.tools, ...invocationTools } : capabilities.tools
        // Tool transforms shape the model-facing tools. A direct Capability CLI run has no model.
        transformed = definition && Reflect.get(definition, capabilityCliRunSurface) === true
          ? { tools: availableTools, originalNames: new Map(Object.keys(availableTools || {}).map(name => [name, name])) }
          : await applyCapabilityToolTransforms(availableTools, capabilities.toolTransforms)
      }
      catch (error) {
        try {
          await capabilities.close()
        }
        catch (closeError) {
          throw new AggregateError([error, closeError], "[vitehub] Agent tool transform failed and cleanup also failed.")
        }
        throw error
      }
    }
    const transformedTools = transformed.tools
    const preparedTools = withAgentToolJsonSchemas(withJsonCompatibleToolOutputs(applyAgentToolPolicies(transformedTools) || {}))
    const tools = Object.keys(transformedTools || {}).length
      ? withAgentToolStepReporting(preparedTools, toolStepReporter)
      : undefined
    const activeWorkspace = capabilities.workspace || workspace
    const sourceResolvedWorkspaceDefinition = invocationContext.get("workspace.sourceResolution.definition")
    const activeWorkspaceDefinition = capabilities.workspaceDefinition || sourceResolvedWorkspaceDefinition || resolvedWorkspaceDefinition
    const configuredWorkspace = workspaceOptions?.workspace
    const workspaceAutoCommit = configuredWorkspace && typeof configuredWorkspace === "object"
      && !(Object.hasOwn(configuredWorkspace, "name") && typeof configuredWorkspace.name === "string")
      ? configuredWorkspace.commit
      : undefined
    const workspaceInstructions = workspaceOptions && activeWorkspace
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      ? await resolveWorkspaceAgentDefaultInstructions(workspaceOptions, activeWorkspace as ReadonlyWorkspaceFacade)
      : undefined
    const channelInstructions = resolveChatMessageContextInstructions(invocationContext, invoker, capabilities.messages)
    const instructions = [workspaceInstructions, channelInstructions].filter(value => value !== undefined).join("\n\n") || undefined
    const workspaceInstructionBindings = activeWorkspaceDefinition
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      ? await resolveWorkspaceInstructionBindings(activeWorkspaceDefinition, activeWorkspace as ReadonlyWorkspaceFacade | undefined)
      : undefined

    const capabilityTelemetryMetadata = new Map<string, Record<string, AgentInspectionValue>>()
    const addCapabilityTelemetryMetadata = (id: string, metadata: unknown) => {
      if (!capabilityTelemetryMetadata.has(id)) capabilityTelemetryMetadata.set(id, {})
      const safeMetadata = safeAgentTelemetryMetadata(metadata)
      if (!safeMetadata) return
      capabilityTelemetryMetadata.set(id, { ...capabilityTelemetryMetadata.get(id), ...safeMetadata })
    }
    for (const capability of resolvedCapabilityDefinitions) {
      addCapabilityTelemetryMetadata(capability.id, capability.metadata)
    }
    for (const contribution of capabilities.registries.telemetryMetadata) {
      addCapabilityTelemetryMetadata(contribution.capabilityId, contribution.metadata)
    }
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const settings = (definition as AgentDefinition & { __vitehubAgentSettings?: AgentSettings } | undefined)?.__vitehubAgentSettings
    const configuredDriver = settings ? normalizeAgentDriver(settings) : undefined
    const toolOwners = new Map(capabilities.driverContributions
      .filter(contribution => contribution.kind === "Capability tools")
      .flatMap(contribution => (contribution.names || []).map(name => [name, contribution.capabilityId] as const)))
    const inspectedTools = inspectAgentTools(tools)?.map(tool => ({
      ...tool,
      ...(toolOwners.has(transformed.originalNames.get(tool.name) ?? tool.name) ? { capabilityId: toolOwners.get(transformed.originalNames.get(tool.name) ?? tool.name) } : {}),
    }))
    // Provider Drivers record the revision materialized by their Workspace Session after Source setup.
    const workspaceRevision = (capabilities.registries.telemetry.length || invocationJournal) && activeWorkspace && driverKind !== "provider"
      ? await observeAgentWorkspaceRevision(activeWorkspace)
      : undefined
    if (capabilities.registries.telemetry.length || invocationJournal) await setAgentTelemetryConfiguration(invocationContext, {
      agent: {
        ...(definition?.name ? { name: definition.name } : {}),
        ...(definition?.version ? { version: definition.version } : {}),
      },
      capabilities: [...capabilityTelemetryMetadata.entries()]
        .map(([id, metadata]) => {
          const inspection = resolvedCapabilityDefinitions.find(capability => capability.id === id)?.inspection
          return { id, ...(inspection ? { inspection } : {}), ...(Object.keys(metadata).length ? { metadata } : {}) }
        })
        .sort((left, right) => left.id.localeCompare(right.id)),
      ...(definition?.channels
        ? {
            channels: Object.entries(definition.channels)
              .map(([id, channel]) => ({ id, kind: channel.kind }))
              .sort((left, right) => left.id.localeCompare(right.id)),
          }
        : {}),
      driver: {
        kind: driverKind,
        ...(configuredDriver?.kind === "provider" ? { provider: configuredDriver.provider } : {}),
      },
      ...(instructions ? { instructions: [instructions] } : {}),
      runtime: {
        name: runtimeContext.runtime,
      },
      ...(inspectedTools ? { tools: inspectedTools } : {}),
      ...(activeWorkspaceDefinition
        ? {
            workspace: {
              mode: workspaceMode,
              ...(activeWorkspaceDefinition.name ? { name: activeWorkspaceDefinition.name } : {}),
              ...(workspaceRevision ? { ref: workspaceRevision.ref, revision: workspaceRevision.id } : {}),
              ...(activeWorkspaceDefinition.sources ? { sources: agentTelemetryWorkspaceSources(activeWorkspaceDefinition.sources) } : {}),
            },
          }
        : {}),
    })

    telemetryScheduler = createAgentTelemetryScheduler(
      capabilities.registries.telemetry,
      runtimeContext,
      invocationContext,
      { name: definition?.name, version: definition?.version },
      telemetryInvocationId,
    )

    const invocation = {
      ...callbackContext,
      channels: definition?.channels,
      close: capabilities.close,
      context: invocationContext,
      executionBudget,
      executionBudgetActive: executionBudget !== undefined,
      deliveryEffectIntents: capabilities.registries.deliveryEffectIntents,
      durableErrorFallbackTimeout: (() => {
        const options = getChatCapabilityOptions(definition?.capabilities || [])
        return options ? durableChatErrorFallbackTimeout(options) : undefined
      })(),
      toolStepReporter,
      toolResults,
      driverContributions: capabilities.driverContributions,
      finalOutputRenderers: capabilities.registries.finalOutputRenderers,
      finishDeliveryEffectProviders: capabilities.registries.finishDeliveryEffectProviders,
      finishDeliveryReminderProviders: capabilities.registries.finishDeliveryReminderProviders,
      finishExtensionProviders: capabilities.registries.finishExtensionProviders,
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      errorHook: definition?.hooks?.["agent:error"] as never,
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      finishHook: definition?.hooks?.["agent:finish"] as never,
      hasCapabilityCleanup: capabilities.hasCloseCallbacks,
      handledResponse: capabilities.response,
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      hooks: definition?.hooks as AgentHookObserverHooks | undefined,
      intercepted,
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      input: capabilities.input as AgentRunInput<CALL_OPTIONS>,
      instructions,
      invoker,
      invocationJournal,
      messages: capabilities.messages,
      modelExecutionInstrumentation: capabilities.registries.modelExecutionInstrumentation,
      outputExtensionProviders: capabilities.registries.outputExtensionProviders,
      output: internalDefinition?.[baseAgentOutput],
      outputRenderers: capabilities.registries.outputRenderers,
      prompt: typeof capabilities.input.prompt === "string" ? capabilities.input.prompt : undefined,
      providerTools: capabilities.registries.providerTools,
      run: context.run,
      runtimeContext,
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      startTask: undefined as Promise<void> | undefined,
      startedAt,
      telemetry: capabilities.registries.telemetry,
      telemetryAgent: { name: definition?.name, version: definition?.version },
      telemetryInvocationId,
      telemetryScheduler,
      tools,
      workspace: activeWorkspace,
      workspaceAutoCommit,
      workspaceDefinition: activeWorkspaceDefinition,
      workspaceInstructionBindings,
      workspaceMaterializationSource: activeWorkspace,
      workspaceMaterializationPaths: capabilities.workspaceMaterializationPaths,
      workspaceMode,
    }
    invocationContext.set("agent.errorHook", Boolean(invocation.errorHook), { overwrite: true })
    invocationContext.set("agent.finishHook", Boolean(invocation.finishHook), { overwrite: true })
    capabilityPreparationPending = false
    await invocationContext.get(agentInvocationConfigurationUpdatedContextKey)?.()
    const parentAttributes = await linkAgentInvocationParent(invocation)
    await traceAgentInvocationStart(toTraceContext(invocation), replayInput, replayHasContext,
      capabilities.input.abortSignal !== input.abortSignal ? true : replayCallerAbortSignal, parentAttributes)
    try {
      await applyChannelDeliveryEffectIntents(invocation, invocation.deliveryEffectIntents)
    }
    catch (error) {
      failureActivity = { owner: "agent", phase: "delivery" }
      throw error
    }
    const startCapabilities = capabilities.start
    if (!invocation.handledResponse && !invocation.intercepted && startCapabilities) {
      try {
        if (invocation.messages.some(message => message.role === "user") && hasTitleDeliveryEffectProvider(invocation.finishDeliveryEffectProviders)) {
          await setChannelDeliverySupportContext(invocation.channels, invocation.context, invocation.runtimeContext, invocation.input, invocation.run)
        }
        invocation.startTask = (async () => {
          const deliveryEffectIntents = await startCapabilities()
          try {
            await applyChannelDeliveryEffectIntents(invocation, deliveryEffectIntents)
          }
          catch (error) {
            await traceAgentInvocationError(toTraceContext(invocation), error, { owner: "agent", phase: "delivery" })
          }
        })().catch(error => traceAgentInvocationError(toTraceContext(invocation), error, { owner: "vitehub", phase: "setup" }))
        runtimeContext.waitUntil?.(invocation.startTask)
      }
      catch (error) {
        await traceAgentInvocationError(toTraceContext(invocation), error, { owner: "vitehub", phase: "setup" })
      }
    }
    return invocation
  }
  catch (error) {
    capabilityPreparationPending = false
    await invocationContext.get(agentInvocationConfigurationUpdatedContextKey)?.()
    if (!failureTraced) {
      await traceAgentInvocationError({
        context: invocationContext,
        input,
        invoker,
        run: context.run,
        runtime: runtimeContext,
      }, error, failureActivity)
    }
    scheduleAgentTelemetry(failureTelemetry, runtimeContext, invocationContext, { name: definition?.name, version: definition?.version }, telemetryInvocationId)
    throw error
  }
}


async function createAgentInvocationContextWithWorkflowFailureDelivery<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  definition: AgentDefinition<TRuntimeConfig, CALL_OPTIONS> | undefined,
  context: AgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  kind: "run" | "stream",
  invocationJournal?: AgentInvocationJournal<TRuntimeConfig>,
  invocationTools?: AgentToolSet,
  invocationCapabilities?: readonly AgentCapabilityDefinition[],
  executionBudget?: ReturnType<typeof createExecutionBudget>,
): Promise<AgentInvocationContext<TRuntimeConfig, CALL_OPTIONS>> {
  try {
    return await createAgentInvocationContext(definition, context, input, kind, invocationJournal, invocationTools, invocationCapabilities, executionBudget)
  }
  catch (error) {
    try {
      await deliverUnpreparedWorkflowFailure(definition, context, input, error)
    }
    catch (deliveryError) {
      throw new AggregateError([error, deliveryError], "[vitehub] Agent setup failed and Workflow fallback delivery also failed.")
    }
    throw error
  }
}

async function executeAgentInvocationWithCapacityLease<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
  TOutput,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput, CALL_OPTIONS>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  options: AgentInvocationExecutionOptions,
  preparedInvocation?: AgentInvocationContext<TRuntimeConfig, CALL_OPTIONS>,
  invocationJournal?: AgentInvocationJournal<TRuntimeConfig>,
  activity?: ActiveAgentActivity,
  executionBudget?: ReturnType<typeof createExecutionBudget>,
): Promise<Response | AsyncIterable<StreamEvent> | unknown> {
  const customRun = hasCustomRun<TRuntimeConfig, CALL_OPTIONS>(agent)
  const definition = hasAgentDefinition(agent)
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    ? asUnknownBoundary(agent) as AgentDefinition<TRuntimeConfig, CALL_OPTIONS, any, any, TOutput>
    : undefined
  const invocation = preparedInvocation
    ?? await createAgentInvocationContextWithWorkflowFailureDelivery(definition, context, input, options.kind, invocationJournal, options.tools, options.capabilities, executionBudget)
  invocation.activity = activity
  const shouldHoldInvocationOutput = () => options.holdCapacity === true || shouldWrapInvocationOutput(invocation)
  const lifecycle = openAgentInvocationLifecycle<AgentInvocationFinishOutcome>(
    async (outcome) => {
      try {
        await finishAgentInvocation(invocation, outcome)
        options.onFinish?.(outcome)
      }
      catch (error) {
        options.onFinish?.({ error, status: "error" })
        throw error
      }
      finally {
        executionBudget?.dispose()
      }
    },
  )

  const runFailureMessage = "[vitehub] Agent run failed and finish lifecycle also failed."
  const streamFailureMessage = "[vitehub] Agent stream failed and finish lifecycle also failed."
  const handledFailureMessage = options.kind === "run" ? runFailureMessage : streamFailureMessage
  if (invocation.handledResponse || invocation.intercepted) {
    options.onCapacityBypass?.()
    const handled = invocation.intercepted ? invocation.intercepted.value : invocation.handledResponse
    return await finalizeAgentInvocationResult(invocation, lifecycle, handled, async result => ({ finishResult: result, value: result }), handledFailureMessage, {
      holdOutput: false,
    })
  }

  const executionFailureMessage = options.kind === "run" || customRun ? runFailureMessage : streamFailureMessage
  let adapter: AgentAdapter<CALL_OPTIONS> | undefined
  try {
    adapter = customRun ? undefined : await resolveAgentForRun<TRuntimeConfig, CALL_OPTIONS>(agent, invocation.runtimeContext)
  }
  catch (error) {
    return await lifecycle.fail({ error, status: "error" }, error, executionFailureMessage)
  }
  let result: unknown
  try {
    const adapterContext = toAgentAdapterRunContext(invocation)
    if (options.kind === "run" && !options.renderOutput) adapterContext.nativeStructuredOutput = false
    await invocationJournal?.watchCancellation(invocationCancellationDriver(definition))
    invocation.input.abortSignal?.throwIfAborted()
    // Recheck ownership at the dispatch boundary. The activity update,
    // adapter preparation, and cancellation setup above may yield while a
    // renewal confirms a claim loss; do not start a Driver after that loss.
    if (invocationJournal && !invocationJournal.reusedTerminal && !invocationJournal.dispatchAllowed()) {
      throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the Invocation running state" })
    }
    if (invocationJournal && !invocationJournal.reusedTerminal && !invocationJournal.driverStarted()) {
      throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the Invocation running state" })
    }
    // An Invocation that the Driver starts with `runAgent()` becomes a child of this one.
    const scope = agentInvocationScope(invocation)
    if (customRun) {
      result = await runInAgentInvocationScope(scope, () => agent.run(invocation))
    }
    else if (options.kind === "stream"
      && adapter?.stream
      && (
        invocation.context.get(finalChannelOutputContextKey) !== true
        || invocation.context.get(progressSummaryOutputContextKey) === true
      )) {
      const stream = adapter.stream.bind(adapter)
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      result = await runInAgentInvocationScope(scope, () => stream(adapterContext as never))
    }
    else {
      const generate = adapter!.generate.bind(adapter)
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      result = await runInAgentInvocationScope(scope, () => generate(adapterContext as never))
    }
  }
  catch (error) {
    return await lifecycle.fail({ error, status: "error" }, error, executionFailureMessage)
  }

  let reminderTranscript: Message[] | undefined
  if (invocation.finishDeliveryReminderProviders.length) {
    try {
      for (const provider of invocation.finishDeliveryReminderProviders) {
        while (isSettledAgentResult(result)) {
          const reminder = provider.next(invocation.context)
          if (!reminder) break
          invocation.input.abortSignal?.throwIfAborted()
          const previousText = finalTextFromAgentOutput(result)?.trim() || undefined
          reminderTranscript = deliveryReminderTranscript(invocation, reminderTranscript, previousText, reminder.instruction)
          await traceAgentChannelDeliveryReminder(toTraceContext(invocation), {
            "capability.id": provider.capabilityId,
            "channel.delivery.reminder.previous.textLength": previousText?.length ?? 0,
            "channel.delivery.reminder.tool": provider.tool,
            "channel.delivery.reminder.turn": reminder.turn,
            "channel.delivery.reminder.turns": reminder.turns,
            ...deliveryReminderUsageAttributes(result),
          })
          const reminderInput = { ...invocation.input, messages: reminderTranscript, prompt: reminderTranscript }
          if (customRun) {
            const original = { input: invocation.input, messages: invocation.messages, prompt: invocation.prompt }
            invocation.input = reminderInput
            invocation.messages = reminderTranscript
            invocation.prompt = undefined
            try {
              result = await runInAgentInvocationScope(agentInvocationScope(invocation), () => agent.run(invocation))
            }
            finally {
              invocation.input = original.input
              invocation.messages = original.messages
              invocation.prompt = original.prompt
            }
          }
          else {
            const reminderContext = toAgentAdapterRunContext(invocation)
            reminderContext.input = reminderInput
            reminderContext.messages = reminderTranscript
            reminderContext.prompt = undefined
            if (options.kind === "run" && !options.renderOutput) reminderContext.nativeStructuredOutput = false
            result = await runInAgentInvocationScope(agentInvocationScope(invocation), () => adapter!.generate(reminderContext as never))
          }
        }
      }
    }
    catch (error) {
      return await lifecycle.fail({ error, status: "error" }, error, executionFailureMessage)
    }
  }

  if (invocation.finishDeliveryReminderProviders.length) {
    invocation.deliveryReminderRunner = async (settledResult) => {
      let nextResult = settledResult
      for (const provider of invocation.finishDeliveryReminderProviders) {
        // Stream cleanup calls this runner after consuming the stream. The
        // preserved result can still expose the original async iterable, so
        // settlement cannot be inferred from its shape at this point.
        let firstReminder = true
        let reminderResultSettled = false
        while (firstReminder || reminderResultSettled || isSettledAgentResult(nextResult)) {
          const reminder = provider.next(invocation.context)
          if (!reminder) break
          firstReminder = false
          reminderResultSettled = false
          invocation.input.abortSignal?.throwIfAborted()
          const previousText = finalTextFromAgentOutput(nextResult)?.trim() || undefined
          reminderTranscript = deliveryReminderTranscript(invocation, reminderTranscript, previousText, reminder.instruction)
          await traceAgentChannelDeliveryReminder(toTraceContext(invocation), {
            "capability.id": provider.capabilityId,
            "channel.delivery.reminder.previous.textLength": previousText?.length ?? 0,
            "channel.delivery.reminder.tool": provider.tool,
            "channel.delivery.reminder.turn": reminder.turn,
            "channel.delivery.reminder.turns": reminder.turns,
            ...deliveryReminderUsageAttributes(nextResult),
          })
          const reminderInput = { ...invocation.input, messages: reminderTranscript, prompt: reminderTranscript }
          if (customRun) {
            const original = { input: invocation.input, messages: invocation.messages, prompt: invocation.prompt }
            invocation.input = reminderInput
            invocation.messages = reminderTranscript
            invocation.prompt = undefined
            try { nextResult = await runInAgentInvocationScope(agentInvocationScope(invocation), () => agent.run(invocation)) }
            finally { invocation.input = original.input; invocation.messages = original.messages; invocation.prompt = original.prompt }
          }
          else {
            const reminderContext = toAgentAdapterRunContext(invocation)
            reminderContext.input = reminderInput
            reminderContext.messages = reminderTranscript
            reminderContext.prompt = undefined
            nextResult = await runInAgentInvocationScope(agentInvocationScope(invocation), () => adapter!.generate(reminderContext as never))
          }
          const settled = await settleDeliveryReminderResult(nextResult, customRun, invocation)
          if (settled) {
            nextResult = settled.result
            reminderResultSettled = true
          }
        }
      }
      return nextResult
    }
  }

  async function settleDeliveryReminderResult(
    value: unknown,
    custom: boolean,
    context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  ): Promise<{ result: unknown } | undefined> {
    let stream: AsyncIterable<unknown> | undefined
    if (isAsyncIterable(value)) {
      stream = custom ? value : streamAgentOutputToEvents(value)
    }
    else if (hasTraceableStreamResult(value)) {
      stream = streamAgentOutputToEvents(value)
    }
    else {
      const normalized = normalizeUIMessageStreamResponse(value)
      if (normalized) stream = toReadableAsyncIterableStream(uiMessageStreamFromResponse(normalized))
    }
    if (!stream) return
    const streamed = withStreamedResult(stream, value, undefined, context.toolResults, context.tools)
    for await (const _chunk of streamed.stream) { /* settle and collect tool results */ }
    const finished = await streamed.finishResult(value)
    // `finishResult` preserves an async iterator from the source for callers
    // that still need to consume it. This reminder result has already been
    // consumed, so remove that marker before the next bounded turn check.
    if (isAsyncIterable(finished)) {
      return { result: { ...finished } }
    }
    return { result: finished }
  }

  if (options.onSessionLog && !customRun && definition && baseAgentDriverKind in definition
    && definition[baseAgentDriverKind] === "provider"
    && isRuntimeRecord(result) && typeof result.sessionLog === "string") {
    options.onSessionLog(result.sessionLog)
  }

  if (options.kind === "run"
    && invocation.context.get(finalChannelOutputContextKey) === true
    && !isAsyncIterable(result)
    && !hasTraceableStreamResult(result)) {
    const text = finalTextFromAgentOutput(result)
    if (text !== undefined && !(result instanceof Response)) {
      const synthesizedRaw = typeof result === "object" && result !== null
        && Object.getOwnPropertyDescriptor(result, synthesizedAgentOutputSymbol)?.value === true
        ? Object.getOwnPropertyDescriptor(result, "raw")?.value
        : undefined
      result = { raw: synthesizedRaw ?? result, text }
      Object.defineProperty(result, finalChannelOutputSelectedSymbol, { enumerable: true, value: true })
    }
  }

  const outputExtensions = new Map<string, unknown>()
  const rawDriverResult = result
  const rawDriverUsageObserved = isAsyncIterable(result)
  const rawDriverHasDeferredUsage = rawDriverUsageObserved && typeof rawDriverResult === "object" && rawDriverResult !== null && ["usage", "totalUsage"].some((property) => {
    try {
      const usage = Reflect.get(rawDriverResult, property)
      if (!isRuntimeObject(usage)) return false
      if (typeof Reflect.get(usage, "then") !== "function") return false
      void Promise.resolve(usage).catch(() => {})
      return true
    }
    catch {
      return false
    }
  })
  let rawDriverUsageRecord = rawDriverUsageObserved
    ? toAgentRunResult(await resultWithStreamedTextAndUsage(result, "")).usageRecord
    : undefined
  let renderedResult = false
  let rendererSource: ReturnType<typeof nonBlockingPendingAsyncIterableSource> | undefined
  const resolveRawDriverUsageRecord = async (resolveUsage: boolean) => {
    rawDriverUsageRecord = toAgentRunResult(await resultWithStreamedTextAndUsage(
      rawDriverResult,
      "",
      undefined,
      rawDriverUsageRecord,
      resolveUsage,
    )).usageRecord
    return rawDriverUsageRecord
  }
  try {
    const shouldRenderStream = options.kind === "run"
      ? customRun && options.renderOutput && isAsyncIterable(result)
      : isAsyncIterable(result) && !invocation.finalOutputRenderers.length
    if (shouldRenderStream) {
      rendererSource = shouldHoldInvocationOutput() && invocation.outputRenderers.length && !isUIMessageStreamResult(result)
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        ? nonBlockingPendingAsyncIterableSource(result as AsyncIterable<unknown>)
        : undefined
      result = await applyOutputRenderers(rendererSource?.stream ?? result, invocation.outputRenderers, invocation.outputExtensionProviders, outputExtensions)
      if (rendererSource && !isAsyncIterable(result) && !hasTraceableStreamResult(result) && !isUIMessageStreamResult(result)) {
        await rendererSource.settleCancellation()
      }
      renderedResult = true
      if (rendererSource?.completed) {
        await resolveRawDriverUsageRecord(true)
      }
    }
  }
  catch (error) {
    await Promise.allSettled(rendererSource ? [rendererSource.settleCancellation(error)] : [])
    return await lifecycle.fail({ error, status: "error" }, error, executionFailureMessage)
  }

  if (options.kind === "run") {
    const finalized = await finalizeAgentInvocationResult(invocation, lifecycle, result, async (result) => {
      const driverUsageRecord = rawDriverUsageObserved ? rawDriverUsageRecord : (hasTraceableStreamResult(result) || isUIMessageStreamResult(result)
        ? undefined
        : await resolveFinishUsageRecord(invocation, result)
      )
      const driverUsageFallback = rawDriverUsageObserved ? resolveRawDriverUsageRecord : driverUsageRecord
      const rendered = options.renderOutput
        ? renderedResult ? result : await applyOutputRenderers(result, invocation.outputRenderers, invocation.outputExtensionProviders, outputExtensions)
        : result
      const shouldPreserveStreamResult = (hasTraceableStreamResult(rendered) || isUIMessageStreamResult(rendered))
        && !(options.renderOutput && invocation.output)
        && (options.holdCapacity === true
          || (hasFinishConsumer(invocation)
            && rendered !== rawDriverResult
            && (rawDriverHasDeferredUsage || isUIMessageStreamResult(rendered)))
          || (invocation.finishHook
            && !invocation.finishDeliveryEffectProviders.length
            && !invocation.finishExtensionProviders.length
            && rendered === rawDriverResult)
          || invocation.finishExtensionProviders.some(provider => provider.eager))
        && shouldHoldInvocationOutput()
      if (shouldPreserveStreamResult || (options.renderOutput
        && !invocation.output
        && invocation.context.get(responseTitleFallbackContextKey) === true
        && rendered !== result
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        && (isAsyncIterable((rendered as { stream?: unknown }).stream)
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          || isAsyncIterable((rendered as { fullStream?: unknown }).fullStream)
          || isUIMessageStreamResult(rendered))
        && shouldHoldInvocationOutput())) {
        let textStreamDescriptor: PropertyDescriptor | undefined
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        for (let owner: object | null = rendered as object; owner && !textStreamDescriptor; owner = Object.getPrototypeOf(owner))
          textStreamDescriptor = Object.getOwnPropertyDescriptor(owner, "textStream")
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        const hasPrimaryStreamProperty = (["stream", "fullStream"] as const).some((property) => {
          let descriptor: PropertyDescriptor | undefined
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          for (let owner: object | null = rendered as object; owner && !descriptor; owner = Object.getPrototypeOf(owner))
            descriptor = Object.getOwnPropertyDescriptor(owner, property)
          return descriptor !== undefined && ("get" in descriptor || isAsyncIterable(descriptor.value))
        })
        if (isUIMessageStreamResult(rendered)
          && !hasPrimaryStreamProperty
          && !textStreamDescriptor) {
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          const toUIMessageStream = rendered.toUIMessageStream as (...args: unknown[]) => ReadableStream<unknown>
          let finishTask: Promise<void> | undefined
          let streamedText = ""
          let streamedUsageRecord: Extract<StreamEvent, { type: "usage" }>["usageRecord"] | undefined
          const collectToolResult = agentToolResultStreamCollector(invocation.toolResults)
          let preserved: object
          let uiMessageStreamCreated = false
          const finishPreserved = async (outcome: CapabilityCleanupOutcome) => {
            invocation.input.abortSignal?.removeEventListener("abort", onAbort)
            if (finishTask) return await finishTask
            finishTask = (async () => {
              const resolveUsage = !outcome.failed && outcome.completed === true
              const resolvedDriverUsageRecord = typeof driverUsageFallback === "function"
                ? await driverUsageFallback(resolveUsage)
                : driverUsageFallback
              const finishResult = await resultWithStreamedTextAndUsage(preserved, streamedText, streamedUsageRecord, resolvedDriverUsageRecord, resolveUsage)
              const finishUsageRecord = finishResult && typeof finishResult === "object"
                // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
                ? (finishResult as { usageRecord?: AgentUsageRecord }).usageRecord
                : undefined
              if (!outcome.failed && !outcome.completed) {
                const lifecycleOutcome: Parameters<typeof lifecycle.finish>[0] = {
                  result: finishResult,
                  status: "cancelled",
                  usageResolved: true,
                }
                if (finishUsageRecord) {
                  lifecycleOutcome.usage = await resolveAgentUsageRecord({ usageRecord: finishUsageRecord }, invocation.run)
                }
                await lifecycle.finish(lifecycleOutcome)
              }
              else {
                await finishStreamAgentInvocation(invocation, lifecycle, finishResult, finishOutcomeFromCleanup(outcome), runFailureMessage, outputExtensions)
              }
              const finalizedUsageRecord = finishResult && typeof finishResult === "object"
                ? toAgentRunResult(finishResult).usageRecord
                : finishUsageRecord
              assignResolvedUsageRecord(preserved, finalizedUsageRecord)
            })()
            return await finishTask
          }
          const onAbort = () => {
            const reason = invocation.input.abortSignal?.reason ?? new DOMException("[vitehub] Agent Invocation stream aborted.", "AbortError")
            void finishPreserved({ error: reason, failed: true }).catch(() => {})
          }
          preserved = resultWithPreservedProperties(rendered, {
            toUIMessageStream: {
              configurable: true,
              enumerable: false,
              value: (...args: unknown[]) => {
                if (finishTask) throw agentDiagnostics.AGENT_R0439({ message: "[vitehub] Agent Invocation output has already finished." })
                if (uiMessageStreamCreated) throw agentDiagnostics.AGENT_R0440({ message: "[vitehub] Agent Invocation UI-message stream has already been created." })
                uiMessageStreamCreated = true
                invocation.input.abortSignal?.removeEventListener("abort", onAbort)
                let source: ReturnType<typeof nonBlockingPendingAsyncIterableSource>
                try {
                  source = nonBlockingPendingAsyncIterableSource(toUIMessageStream.apply(rendered, args))
                  const normalizedStream = normalizeUiMessageStream(toReadableAsyncIterableStream(source.stream))
                  const enrichedStream = withEagerStreamUsageExtensions(
                    toReadableAsyncIterableStream(normalizedStream),
                    invocation,
                    rendered,
                  )
                  const renderedStream = invocation.runtimeContext.traceLog || invocation.activity
                    ? traceUiMessageStream(toReadableAsyncIterableStream(enrichedStream), invocation)
                    : enrichedStream
                  return withReadableStreamCleanup(
                    toReadableAsyncIterableStream(renderedStream),
                    async (outcome) => {
                      if (!outcome.failed && !outcome.completed) {
                        const cancellationTask = Promise.all([
                          source.settleCancellation(),
                          ...(rendererSource ? [rendererSource.settleCancellation()] : []),
                        ]).then(
                          async () => await finishPreserved(outcome),
                          async error => await finishPreserved({ error, failed: true }),
                        )
                        const settled = await Promise.race([
                          cancellationTask.then(() => true, () => true),
                          new Promise<false>(resolve => setTimeout(() => resolve(false), 0)),
                        ])
                        if (settled) await cancellationTask
                        else void cancellationTask.catch(() => {})
                        return
                      }
                      try {
                        if (outcome.failed) await source.settleCancellation(outcome.error)
                      }
                      finally {
                        await finishPreserved(outcome)
                      }
                    },
                    {
                      abortSignal: invocation.input.abortSignal,
                      detachPendingReaderCancellation: true,
                      cancelOnAbort: async reason => {
                        await Promise.allSettled([
                          source.cancel(reason),
                          ...(rendererSource ? [rendererSource.cancel(reason)] : []),
                        ])
                      },
                      onChunk(chunk) {
                        collectToolResult(chunk)
                        streamedText += uiMessageTextDelta(chunk) || ""
                        streamedUsageRecord = usageRecordFromStreamChunk(chunk, rendered) ?? streamedUsageRecord
                      },
                    },
                  )
                }
                catch (error) {
                  void finishPreserved({ error, failed: true }).catch(() => {})
                  throw error
                }
              },
            },
          })
          if (invocation.input.abortSignal?.aborted) onAbort()
          else invocation.input.abortSignal?.addEventListener("abort", onAbort, { once: true })
          return {
            deferFinish: true,
            finishResult: preserved,
            value: preserved,
          }
        }
        const streamPropertyValues = new Map<"fullStream" | "stream", AsyncIterable<unknown>>()
        const lazyPrimaryDescriptors = new Map<"fullStream" | "stream", PropertyDescriptor>()
        const resolvedPrimaryProperties = new Map<"fullStream" | "stream", unknown>()
        const preservedSources = new Map<AsyncIterable<unknown>, ReturnType<typeof cancellableAsyncIterableSource> | undefined>()
        try {
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          for (const property of ["stream", "fullStream"] as const) {
            let descriptor: PropertyDescriptor | undefined
            // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
            for (let owner: object | null = rendered as object; owner && !descriptor; owner = Object.getPrototypeOf(owner))
              descriptor = Object.getOwnPropertyDescriptor(owner, property)
            if (!descriptor) continue
            if ("get" in descriptor) {
              lazyPrimaryDescriptors.set(property, descriptor)
              continue
            }
            const value = descriptor.value
            resolvedPrimaryProperties.set(property, value)
            if (isAsyncIterable(value)) {
              streamPropertyValues.set(property, value)
            }
          }
        }
        catch (error) {
          await Promise.allSettled(
            [...preservedSources.values()].flatMap(source => source ? [source.cancel(error)] : []),
          )
          throw error
        }
        if (streamPropertyValues.size) {
          try {
            for (const stream of new Set(streamPropertyValues.values())) {
              preservedSources.set(stream, textStreamDescriptor || isUIMessageStreamResult(rendered)
                ? undefined
                : cancellableAsyncIterableSource(stream))
            }
          }
          catch (error) {
            await Promise.allSettled(
              [...preservedSources.values()].flatMap(source => source ? [source.cancel(error)] : []),
            )
            throw error
          }
        }
        const streamProperties = [...streamPropertyValues.keys()]
        let finishTask: Promise<void> | undefined
        let finishing = false
        let preserved: object
        const preservedStreams = new Map<AsyncIterable<unknown>, AsyncIterable<unknown>>()
        const preservedSource = (stream: AsyncIterable<unknown>) => {
          const existing = preservedSources.get(stream)
          if (existing) return existing
          const source = cancellableAsyncIterableSource(stream)
          preservedSources.set(stream, source)
          return source
        }
        const cancelPreservedSources = async (outcome: CapabilityCleanupOutcome): Promise<CapabilityCleanupOutcome> => {
          const reason = outcome.failed ? outcome.error : undefined
          const cancellations = await Promise.allSettled(options.holdCapacity === true
            ? [...preservedSources.keys()].map(async stream => await preservedSource(stream).cancel(reason))
            : [...preservedSources.values()].flatMap(source => source ? [source.cancel(reason)] : []))
          if (!cancellations.length) return outcome
          const rejected = cancellations.find((result): result is PromiseRejectedResult => result.status === "rejected")
          return rejected ? { error: rejected.reason, failed: true } : outcome
        }
        const onAbort = () => {
          const reason = invocation.input.abortSignal?.reason ?? new DOMException("[vitehub] Agent Invocation stream aborted.", "AbortError")
          finishing = true
          finishTask ||= (async () => {
            const outcome = await cancelPreservedSources({ error: reason, failed: true })
            await finishStreamAgentInvocation(invocation, lifecycle, preserved, finishOutcomeFromCleanup(outcome), runFailureMessage, outputExtensions)
          })()
          void finishTask.catch(() => {})
        }
        const preserveStream = (renderedStream: AsyncIterable<unknown>) => {
          const existing = preservedStreams.get(renderedStream)
          if (existing) return existing
          const source = preservedSource(renderedStream)
          const enrichedStream = withEagerStreamUsageExtensions(source.stream, invocation, rendered)
          const streamed = withStreamedResult(enrichedStream, rendered, driverUsageFallback, invocation.toolResults, invocation.tools)
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          const tracedStream = maybeTraceAgentStream(streamed.stream as AsyncIterable<StreamEvent>, invocation)
          const value = withCapabilityCleanup(tracedStream, async (outcome) => {
            invocation.input.abortSignal?.removeEventListener("abort", onAbort)
            finishing = true
            const finalOutcome = await cancelPreservedSources(outcome)
            const cancellationFailed = finalOutcome.failed && !outcome.failed
            if (finishTask) return await finishTask
            const finishResult = await streamed.finishResult(preserved, !finalOutcome.failed && finalOutcome.completed === true)
            finishTask = (async () => {
              const finishUsageRecord = streamed.finishUsage()
              if (!finalOutcome.failed && !finalOutcome.completed) {
                const lifecycleOutcome: AgentInvocationFinishOutcome = {
                  result: finishResult,
                  status: "cancelled",
                  usageResolved: true,
                }
                if (finishUsageRecord) {
                  lifecycleOutcome.usage = await resolveAgentUsageRecord({ usageRecord: finishUsageRecord }, invocation.run)
                }
                await finishStreamAgentInvocation(invocation, lifecycle, finishResult, lifecycleOutcome, runFailureMessage, outputExtensions)
              }
              else {
                await finishStreamAgentInvocation(invocation, lifecycle, finishResult, finishOutcomeFromCleanup(finalOutcome), runFailureMessage, outputExtensions)
              }
              assignResolvedUsageRecord(preserved, finishUsageRecord)
              if (cancellationFailed) throw finalOutcome.error
            })()
            return await finishTask
          }, { abortSignal: invocation.input.abortSignal, cancelOnAbort: source.cancel })
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          const preservedStream = typeof (renderedStream as ReadableStream<unknown>).pipeThrough === "function"
            ? toReadableAsyncIterableStream(value)
            : value
          preservedStreams.set(renderedStream, preservedStream)
          return preservedStream
        }
        const descriptors: PropertyDescriptorMap = {}
        try {
          for (const property of streamProperties) {
            let preservedStream: AsyncIterable<unknown> | undefined
            descriptors[property] = {
              configurable: true,
              enumerable: true,
              get: () => {
                preservedStream ??= preserveStream(streamPropertyValues.get(property)!)
                return preservedStream
              },
            }
          }
        }
        catch (error) {
          const unresolvedSources = [...new Set(streamPropertyValues.values())]
            .filter(stream => !preservedSources.has(stream))
          const [finalOutcome] = await Promise.all([
            cancelPreservedSources({ error, failed: true }),
            ...unresolvedSources.map(async (stream) => {
              try {
                await cancellableAsyncIterableSource(stream).cancel(error)
              }
              catch {}
            }),
          ])
          throw finalOutcome.failed ? finalOutcome.error : error
        }
        for (const [property, value] of resolvedPrimaryProperties) {
          if (!(property in descriptors)) {
            descriptors[property] = {
              configurable: true,
              enumerable: true,
              value,
              writable: true,
            }
          }
        }
        let unresolvedLazyStreamSurfaces = lazyPrimaryDescriptors.size
          + (textStreamDescriptor && "get" in textStreamDescriptor ? 1 : 0)
          + (isUIMessageStreamResult(rendered) ? 1 : 0)
        for (const [property, descriptor] of lazyPrimaryDescriptors) {
          let initialized = false
          let value: unknown
          descriptors[property] = {
            configurable: true,
            enumerable: descriptor.enumerable ?? false,
            get() {
              if (!initialized) {
                if (finishing || finishTask) throw agentDiagnostics.AGENT_R0441({ message: "[vitehub] Agent Invocation output has already finished." })
                try {
                  const resolved = descriptor.get?.call(rendered)
                  value = isAsyncIterable(resolved) ? preserveStream(resolved) : resolved
                  unresolvedLazyStreamSurfaces--
                  if (!isAsyncIterable(resolved) && !preservedSources.size && !unresolvedLazyStreamSurfaces) {
                    finishing = true
                    finishTask ||= lifecycle.finish({ result: preserved, status: "success", usageResolved: true })
                    void finishTask.catch(() => {})
                  }
                }
                catch (error) {
                  finishing = true
                  void (async () => {
                    const finalOutcome = await cancelPreservedSources({ error, failed: true })
                    finishTask ||= finishStreamAgentInvocation(invocation, lifecycle, preserved, finishOutcomeFromCleanup(finalOutcome), runFailureMessage, outputExtensions)
                    await finishTask
                  })().catch(() => {})
                  throw error
                }
                initialized = true
              }
              return value
            },
          }
        }
        if (isUIMessageStreamResult(rendered)) {
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          const toUIMessageStream = rendered.toUIMessageStream as (...args: unknown[]) => ReadableStream<unknown>
          let uiMessageStreamResolved = false
          descriptors.toUIMessageStream = {
            configurable: true,
            enumerable: false,
            value: (...args: unknown[]) => {
              if (finishing || finishTask) throw agentDiagnostics.AGENT_R0442({ message: "[vitehub] Agent Invocation output has already finished." })
              try {
                const renderedStream = toUIMessageStream.apply(rendered, args)
                if (!uiMessageStreamResolved) {
                  uiMessageStreamResolved = true
                  unresolvedLazyStreamSurfaces--
                }
                const existingSource = preservedSources.get(renderedStream)
                const existingStream = preservedStreams.get(renderedStream)
                const normalizedStream = normalizeUiMessageStream(
                  toReadableAsyncIterableStream(existingStream ?? existingSource?.stream ?? renderedStream),
                )
                const enrichedStream = existingStream
                  ? normalizedStream
                  : withEagerStreamUsageExtensions(normalizedStream, invocation, rendered)
                const streamed = existingStream
                  ? undefined
                  : withStreamedResult(enrichedStream, rendered, driverUsageFallback, invocation.toolResults, invocation.tools)
                const tracedStream = existingStream
                  ? enrichedStream
                  : invocation.runtimeContext.traceLog || invocation.activity
                  ? traceUiMessageStream(toReadableAsyncIterableStream(streamed!.stream), invocation)
                  : streamed!.stream
                const source = existingSource
                  ? {
                      cancel: existingSource.cancel,
                      get completed() {
                        return existingSource.completed
                      },
                      stream: tracedStream,
                    }
                  : cancellableAsyncIterableSource(tracedStream)
                if (!existingSource) preservedSources.set(renderedStream, source)
                const stream = withReadableStreamCleanup(
                  toReadableAsyncIterableStream(source.stream),
                  async (outcome) => {
                    finishing = true
                    const finalOutcome = await cancelPreservedSources(outcome)
                    if (finishTask) return await finishTask
                    let finishResult = streamed ? await streamed.finishResult(preserved, !finalOutcome.failed && finalOutcome.completed === true) : preserved
                    if (finishResult !== preserved && Object.isExtensible(preserved)) {
                      const collectedDescriptors: PropertyDescriptorMap = {}
                      for (const key of ["text", "usage", "usageRecord"]) {
                        const descriptor = Object.getOwnPropertyDescriptor(finishResult, key)
                        if (descriptor) collectedDescriptors[key] = descriptor
                      }
                      Object.defineProperties(preserved, collectedDescriptors)
                      finishResult = preserved
                    }
                    finishTask = !finalOutcome.failed && !finalOutcome.completed
                      ? finishStreamAgentInvocation(invocation, lifecycle, finishResult, {
                          result: finishResult,
                          status: "cancelled",
                          ...(streamed?.finishUsage()
                            ? { usage: await resolveAgentUsageRecord({ usageRecord: streamed.finishUsage() }, invocation.run) }
                            : {}),
                          usageResolved: true,
                        }, runFailureMessage, outputExtensions)
                      : finishStreamAgentInvocation(invocation, lifecycle, finishResult, finishOutcomeFromCleanup(finalOutcome), runFailureMessage, outputExtensions)
                    return await finishTask
                  },
                  { abortSignal: invocation.input.abortSignal, cancelOnAbort: source.cancel },
                )
                if (!existingStream) preservedStreams.set(renderedStream, stream)
                return stream
              }
              catch (error) {
                finishing = true
                void (async () => {
                  const finalOutcome = await cancelPreservedSources({ error, failed: true })
                  finishTask ||= finishStreamAgentInvocation(invocation, lifecycle, preserved, finishOutcomeFromCleanup(finalOutcome), runFailureMessage, outputExtensions)
                  await finishTask
                })().catch(() => {})
                throw error
              }
            },
          }
        }
        if (textStreamDescriptor) {
          const resolveTextStream = "get" in textStreamDescriptor
            ? () => textStreamDescriptor.get?.call(rendered)
            : () => textStreamDescriptor.value
          let preservedTextStream: unknown
          let initialized = false
          if (!("get" in textStreamDescriptor) && isAsyncIterable(textStreamDescriptor.value)) {
            try {
              preservedTextStream = preserveStream(textStreamDescriptor.value)
              initialized = true
            }
            catch (error) {
              const finalOutcome = await cancelPreservedSources({ error, failed: true })
              throw finalOutcome.failed ? finalOutcome.error : error
            }
          }
          descriptors.textStream = {
            configurable: true,
            enumerable: textStreamDescriptor.enumerable ?? false,
            get() {
              if (!initialized) {
                if (finishing || finishTask) throw agentDiagnostics.AGENT_R0443({ message: "[vitehub] Agent Invocation output has already finished." })
                try {
                  const textStream = resolveTextStream()
                  preservedTextStream = isAsyncIterable(textStream) ? preserveStream(textStream) : textStream
                  if ("get" in textStreamDescriptor) unresolvedLazyStreamSurfaces--
                  if (!isAsyncIterable(textStream) && !preservedSources.size && !unresolvedLazyStreamSurfaces) {
                    finishing = true
                    finishTask ||= lifecycle.finish({ result: preserved, status: "success", usageResolved: true })
                    void finishTask.catch(() => {})
                  }
                }
                catch (error) {
                  finishing = true
                  void (async () => {
                    const finalOutcome = await cancelPreservedSources({ error, failed: true })
                    finishTask ||= finishStreamAgentInvocation(invocation, lifecycle, preserved, finishOutcomeFromCleanup(finalOutcome), runFailureMessage, outputExtensions)
                    await finishTask
                  })().catch(() => {})
                  throw error
                }
                initialized = true
              }
              return preservedTextStream
            },
          }
        }
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        preserved = resultWithPreservedProperties(rendered as object, descriptors)
        if (!streamProperties.length && !textStreamDescriptor && !isUIMessageStreamResult(rendered)) {
          return {
            finishResult: preserved,
            value: preserved,
          }
        }
        if (invocation.input.abortSignal?.aborted) onAbort()
        else invocation.input.abortSignal?.addEventListener("abort", onAbort, { once: true })
        return {
          deferFinish: true,
          finishResult: preserved,
          value: preserved,
        }
      }
      const final = options.renderOutput ? await applyFinalOutputRenderers(rendered, invocation, outputExtensions) : rendered
      const structuredFinal = options.renderOutput && invocation.output
        ? await materializeAgentStructuredOutput(
            final,
            invocation.input.abortSignal,
            invocation.context.get(agentOutputEventObserverContextKey),
            invocation.output,
          )
        : final
      const resolvedUsageRecord = options.renderOutput && invocation.output
        ? await resolveFinishUsageRecord(invocation, structuredFinal) ?? driverUsageRecord
        : driverUsageRecord
      const hasEagerFinishExtension = invocation.finishExtensionProviders.some(provider => provider.eager)
      const structuredUsageRecord = hasEagerFinishExtension && resolvedUsageRecord
        ? { ...resolvedUsageRecord }
        : resolvedUsageRecord
      const finishResult = invocation.output
        ? undefined
        : hasEagerFinishExtension
          ? resultWithResolvedUsageRecord(final, structuredUsageRecord)
          : hasFinishWork(invocation) ? resultWithUsageRecord(final, structuredUsageRecord) : final
      const value = options.renderOutput && invocation.output
        ? await validateAgentOutput(invocation.output, structuredFinal, {
            allowMaterializedObject: customRun
              ? structuredFinal === final
              : structuredFinal === final && final !== result,
          })
        : customRun
          ? hasEagerFinishExtension ? finishResult : final
          : options.renderOutput ? renderedAgentRunResult(toAgentRunResult(finishResult)) : final
      return {
        finishResult: invocation.output ? value : finishResult,
        finishUsage: structuredUsageRecord,
        value,
      }
    }, runFailureMessage, {
      finalizeRawStreams: options.renderOutput && Boolean(invocation.output),
      holdOutput: options.holdCapacity,
      outputExtensions,
      fallbackUsageRecord: rawDriverUsageObserved ? resolveRawDriverUsageRecord : undefined,
      ...(customRun
        ? {
            // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
            wrapStream: (stream: AsyncIterable<unknown>) => maybeTraceAgentStream(stream as AsyncIterable<StreamEvent>, invocation),
          }
        : {}),
    })
    if (!customRun && !invocation.output && isRuntimeRecord(finalized)) renderedAgentRunResults.add(finalized)
    return finalized
  }

  return await finalizeAgentInvocationResult(invocation, lifecycle, result, async (result) => {
    const driverUsageRecord = rawDriverUsageObserved ? rawDriverUsageRecord : (hasTraceableStreamResult(result) || isUIMessageStreamResult(result)
        ? undefined
        : await resolveFinishUsageRecord(invocation, result))
    const driverUsageFallback = rawDriverUsageObserved ? resolveRawDriverUsageRecord : driverUsageRecord
    const rendered = renderedResult ? result : await applyOutputRenderers(result, invocation.outputRenderers, invocation.outputExtensionProviders, outputExtensions)
    if (options.output === "ui-message-stream") {
      const projection = typeof definition?.uiMessageStream === "function"
        ? await definition.uiMessageStream(invocation)
        : definition?.uiMessageStream
      let uiMessageSource: ReturnType<typeof nonBlockingPendingAsyncIterableSource> | undefined
      const uiMessageSources = new Map<AsyncIterable<unknown>, ReturnType<typeof nonBlockingPendingAsyncIterableSource>>()
      let capacityRendered = rendered
      if (options.holdCapacity === true) {
        if (isUIMessageStreamResult(rendered)) {
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          const toUIMessageStream = rendered.toUIMessageStream as (...args: unknown[]) => ReadableStream<unknown>
          try {
            // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
            for (const property of ["stream", "fullStream", "textStream"] as const) {
              let descriptor: PropertyDescriptor | undefined
              for (let owner: object | null = rendered; owner && !descriptor; owner = Object.getPrototypeOf(owner))
                descriptor = Object.getOwnPropertyDescriptor(owner, property)
              if (!descriptor) continue
              if ("get" in descriptor) continue
              const candidate = descriptor.value
              if (!isAsyncIterable(candidate)) continue
              uiMessageSources.set(candidate, uiMessageSources.get(candidate) ?? nonBlockingPendingAsyncIterableSource(candidate))
            }
          }
          catch (error) {
            await Promise.allSettled([...uiMessageSources.values()].map(({ cancel }) => cancel(error)))
            throw error
          }
          capacityRendered = cloneWithPropertyDescriptors(rendered, {
            toUIMessageStream: {
              configurable: true,
              enumerable: false,
              value: (...args: unknown[]) => {
                try {
                  const stream = toUIMessageStream.apply(rendered, args)
                  uiMessageSource = uiMessageSources.get(stream) ?? nonBlockingPendingAsyncIterableSource(stream)
                  uiMessageSources.set(stream, uiMessageSource)
                  return toReadableAsyncIterableStream(uiMessageSource.stream)
                }
                catch (error) {
                  return new ReadableStream({
                    async start(controller) {
                      await Promise.allSettled([...uiMessageSources.values()].map(({ cancel }) => cancel(error)))
                      controller.error(error)
                    },
                  })
                }
              },
            },
          })
        }
        else if (isAsyncIterable(rendered)) {
          uiMessageSource = nonBlockingPendingAsyncIterableSource(rendered)
          uiMessageSources.set(rendered, uiMessageSource)
          capacityRendered = uiMessageSource.stream
        }
      }
      else if (isUIMessageStreamResult(rendered)) {
        // SAFETY: Agent definition normalization establishes the asserted UI-message stream result contract.
        const toUIMessageStream = rendered.toUIMessageStream as (...args: unknown[]) => ReadableStream<unknown>
        capacityRendered = cloneWithPropertyDescriptors(rendered, {
          toUIMessageStream: {
            configurable: true,
            enumerable: false,
            value: (...args: unknown[]) => {
              const stream = toUIMessageStream.apply(rendered, args)
              uiMessageSource = uiMessageSources.get(stream) ?? nonBlockingPendingAsyncIterableSource(stream)
              uiMessageSources.set(stream, uiMessageSource)
              return toReadableAsyncIterableStream(uiMessageSource.stream)
            },
          },
        })
      }
      const enrichedRendered = isUIMessageStreamResult(capacityRendered)
        ? withEagerUiMessageStreamUsageExtensions(capacityRendered, invocation)
        : isAsyncIterable(capacityRendered)
          ? withEagerStreamUsageExtensions(capacityRendered, invocation, rendered)
          : capacityRendered
      const shouldWrapOutput = shouldHoldInvocationOutput()
      const collectToolResult = shouldWrapOutput ? agentToolResultStreamCollector(invocation.toolResults) : undefined
      const finishUiMessageStream = async (outcome: CapabilityCleanupOutcome, streamedText?: string, streamedUsageRecord?: AgentUsageRecord) => {
        const reason = outcome.failed ? outcome.error : undefined
        const uiSources = [...uiMessageSources.values()]
        await Promise.allSettled(uiSources.map(source => source.cancel(reason)))
        const settleUiSources = outcome.failed || outcome.completed || options.holdCapacity === true || !rendererSource
        const cancellations = await Promise.allSettled([
          ...(rendererSource ? [rendererSource.settleCancellation(reason)] : []),
          ...(settleUiSources ? uiSources.map(source => source.settleCancellation(reason)) : []),
        ])
        const rejected = cancellations.find((result): result is PromiseRejectedResult => result.status === "rejected")
        if (rejected) outcome = { error: rejected.reason, failed: true }
        const resolveUsage = !outcome.failed && outcome.completed === true
        const resolvedDriverUsageRecord = typeof driverUsageFallback === "function"
          ? await driverUsageFallback(resolveUsage)
          : driverUsageFallback
        const finishResult = await resultWithStreamedTextAndUsage(rendered, streamedText || "", streamedUsageRecord, resolvedDriverUsageRecord, resolveUsage)
        if (!outcome.failed && !outcome.completed) {
          const usage = finishResult && typeof finishResult === "object"
            ? toAgentRunResult(finishResult).usageRecord
            : undefined
          await finishStreamAgentInvocation(invocation, lifecycle, finishResult, {
            result: finishResult,
            status: "cancelled",
            usage,
            usageResolved: true,
          }, streamFailureMessage, outputExtensions)
        }
        else {
          const finishOutcome = finishOutcomeFromCleanup(outcome)
          const usage = finishResult && typeof finishResult === "object"
            ? toAgentRunResult(finishResult).usageRecord
            : undefined
          await finishStreamAgentInvocation(invocation, lifecycle, finishResult, finishOutcome.status === "success"
            ? { ...finishOutcome, usage, usageResolved: true }
            : finishOutcome, streamFailureMessage, outputExtensions)
        }
      }
      const finalizationOptions: NonNullable<Parameters<typeof finalizeUiMessageStreamOutput>[3]> = {
        abortSignal: invocation.input.abortSignal,
        detachPendingReaderCancellation: options.holdCapacity !== true,
        cancelOnAbort: options.holdCapacity === true || rendererSource
          ? async reason => {
              await Promise.allSettled([
                ...(options.holdCapacity === true
                  ? [...uiMessageSources.values()].map(({ cancel }) => cancel(reason))
                  : []),
                ...(rendererSource ? [rendererSource.cancel(reason)] : []),
              ])
            }
          : undefined,
        projection,
      }
      if (collectToolResult) finalizationOptions.onNormalizedChunk = collectToolResult
      return finalizeUiMessageStreamOutput(maybeTraceUiMessageStreamOutput(enrichedRendered, invocation), shouldWrapOutput, async (outcome, streamedText, streamedUsageRecord) => {
        const finishTask = finishUiMessageStream(outcome, streamedText, streamedUsageRecord)
        if (!outcome.failed && !outcome.completed && options.holdCapacity !== true) {
          const settled = await Promise.race([
            finishTask.then(() => true, () => true),
            new Promise<false>(resolve => setTimeout(() => resolve(false), 0)),
          ])
          if (settled) await finishTask
          else void finishTask.catch(() => {})
          return
        }
        await finishTask
      }, finalizationOptions)
    }

    let isStreamResult = hasTraceableStreamResult(rendered)
    let streamResult = rendered
    const eagerStreamSources = new Map<AsyncIterable<unknown>, ReturnType<typeof cancellableAsyncIterableSource>>()
    if (isStreamResult && options.holdCapacity === true && rendered && typeof rendered === "object") {
      const descriptors: PropertyDescriptorMap = {}
      let selectedStream = false
      try {
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        for (const property of ["stream", "fullStream", "textStream"] as const) {
          let descriptor: PropertyDescriptor | undefined
          for (let owner: object | null = rendered; owner && !descriptor; owner = Object.getPrototypeOf(owner))
            descriptor = Object.getOwnPropertyDescriptor(owner, property)
          if (!descriptor) continue
          if ("get" in descriptor && selectedStream) continue
          const candidate = "get" in descriptor ? descriptor.get?.call(rendered) : descriptor.value
          const source = isAsyncIterable(candidate)
            ? eagerStreamSources.get(candidate) ?? cancellableAsyncIterableSource(candidate)
            : undefined
          if (source) eagerStreamSources.set(candidate, source)
          descriptors[property] = {
            configurable: true,
            enumerable: descriptor.enumerable ?? false,
            value: source?.stream ?? candidate,
            writable: true,
          }
          if (source) selectedStream = true
        }
        isStreamResult = selectedStream
        streamResult = cloneWithPropertyDescriptors(rendered, descriptors)
      }
      catch (error) {
        await Promise.allSettled([...eagerStreamSources.values()].map(({ cancel }) => cancel(error)))
        throw error
      }
    }
    if (customRun && !isAsyncIterable(rendered) && !isStreamResult) {
      const final = await applyFinalOutputRenderers(rendered, invocation, outputExtensions)
      const value = invocation.output
        ? await validateAgentOutput(invocation.output, final, { allowMaterializedObject: true })
        : final
      return {
        finishResult: value,
        finishUsage: driverUsageRecord,
        value,
      }
    }
    const stream = isStreamResult
      ? streamAgentOutputToEvents(streamResult)
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      : customRun ? rendered as AsyncIterable<StreamEvent> : streamAgentOutputToEvents(rendered)
    const shouldWrapOutput = shouldHoldInvocationOutput()
    const source = shouldWrapOutput ? cancellableAsyncIterableSource(stream) : undefined
    const streamed = withStreamedResult(withEagerStreamUsageExtensions(source?.stream ?? stream, invocation, rendered), rendered, driverUsageFallback, invocation.toolResults, invocation.tools)
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const tracedStream = maybeTraceAgentStream(streamed.stream as AsyncIterable<StreamEvent>, invocation)
    const value = shouldWrapOutput
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      ? withCapabilityCleanup(tracedStream, async (outcome) => {
          const cancellations = await Promise.allSettled([...eagerStreamSources.values()].map(({ cancel }) => cancel(outcome.failed ? outcome.error : undefined)))
          const rejected = cancellations.find((result): result is PromiseRejectedResult => result.status === "rejected")
          if (rejected) outcome = { error: rejected.reason, failed: true }
          const finishResult = await streamed.finishResult(rendered, !outcome.failed && outcome.completed === true)
          const finishUsageRecord = streamed.finishUsage()
          if (!outcome.failed && !outcome.completed) {
            const usage = finishUsageRecord
              ? await resolveAgentUsageRecord({ usageRecord: finishUsageRecord }, invocation.run)
              : undefined
            await finishStreamAgentInvocation(invocation, lifecycle, finishResult, {
              result: finishResult,
              status: "cancelled",
              usage,
              usageResolved: true,
            }, streamFailureMessage, outputExtensions)
          }
          else {
            const finishOutcome = finishOutcomeFromCleanup(outcome)
            await finishStreamAgentInvocation(
              invocation,
              lifecycle,
              finishResult,
              finishOutcome.status === "success"
                ? {
                    ...finishOutcome,
                    usage: finishUsageRecord
                      ? await resolveAgentUsageRecord({ usageRecord: finishUsageRecord }, invocation.run)
                      : undefined,
                    usageResolved: true,
                  }
                : finishOutcome,
              streamFailureMessage,
              outputExtensions,
            )
          }
        }, { abortSignal: invocation.input.abortSignal, cancelOnAbort: source?.cancel }) as AsyncIterable<StreamEvent>
      : tracedStream
    return {
      deferFinish: shouldWrapOutput,
      finishResult: rendered,
      value: customRun ? withStreamResultProperties(value, rendered) : value,
    }
  }, executionFailureMessage, {
    finalizeResponse: options.output === "ui-message-stream"
      ? async (response) => {
          if (!isUIMessageStreamResponse(response)) return
          const projection = typeof definition?.uiMessageStream === "function"
            ? await definition.uiMessageStream(invocation)
            : definition?.uiMessageStream
          const renderedResponseStream = await applyOutputRenderers({
            toUIMessageStream: () => uiMessageStreamFromResponse(response),
          }, invocation.outputRenderers, invocation.outputExtensionProviders, outputExtensions, response)
          const enrichedResponseStream = withEagerUiMessageStreamUsageExtensions(renderedResponseStream, invocation)
          const tracedResponseStream = maybeTraceUiMessageStreamOutput(enrichedResponseStream, invocation)
          const shouldWrapOutput = shouldHoldInvocationOutput()
          const collectToolResult = shouldWrapOutput ? agentToolResultStreamCollector(invocation.toolResults) : undefined
          const finalized = await finalizeUiMessageStreamOutput(tracedResponseStream, shouldWrapOutput, async (outcome, streamedText, streamedUsageRecord) => {
            if (!outcome.failed && !outcome.completed) {
              const usage = streamedUsageRecord
                ? await resolveAgentUsageRecord({ usageRecord: streamedUsageRecord }, invocation.run)
                : undefined
              await finishStreamAgentInvocation(invocation, lifecycle, response, {
                result: response,
                status: "cancelled",
                usage,
                usageResolved: true,
              }, streamFailureMessage, outputExtensions)
            }
            else {
              const finishOutcome = finishOutcomeFromCleanup(outcome)
              const usage = streamedUsageRecord
                ? await resolveAgentUsageRecord({ usageRecord: streamedUsageRecord }, invocation.run)
                : undefined
              await finishStreamAgentInvocation(
                invocation,
                lifecycle,
                response,
                finishOutcome.status === "success"
                  ? { ...finishOutcome, usage, usageResolved: true }
                  : finishOutcome,
                streamFailureMessage,
                outputExtensions,
              )
            }
          }, {
            abortSignal: invocation.input.abortSignal,
            ...(collectToolResult ? { onNormalizedChunk: collectToolResult } : {}),
            projection,
          })
          const headers = new Headers(response.headers)
          headers.delete("content-encoding")
          headers.delete("content-length")
          return {
            ...finalized,
            finishResult: response,
            value: createAgentUIMessageStreamResponse({
              headers,
              status: response.status,
              statusText: response.statusText,
              stream: finalized.value,
            }),
          }
        }
      : undefined,
    finalizeRawStreams: options.output === "ui-message-stream" || Boolean(invocation.finalOutputRenderers.length) || Boolean(invocation.output),
    holdOutput: options.holdCapacity,
    outputExtensions,
    fallbackUsageRecord: rawDriverUsageObserved ? resolveRawDriverUsageRecord : undefined,
    ...(customRun
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      ? { wrapStream: (stream: AsyncIterable<unknown>) => maybeTraceAgentStream(stream as AsyncIterable<StreamEvent>, invocation) }
      : {}),
  })
}

function invocationCancellationDriver(definition: unknown): AgentInvocationCancellationDriver {
  // SAFETY: Agent definition normalization stores the Driver kind and normalized Driver under these internal symbols.
  const internal = definition as { [baseAgentDriver]?: unknown, [baseAgentDriverKind]?: AgentDriverKind } | undefined
  const driver = internal?.[baseAgentDriver]
  const provider = isRuntimeRecord(driver) && typeof driver.provider === "string" ? driver.provider : undefined
  const kind = internal?.[baseAgentDriverKind] ?? "model"
  const cancellationDriver: { kind: "model" | "provider" | "run", provider?: string } = { kind: kind === "ask" || kind === "external" ? "run" : kind }
  if (provider) cancellationDriver.provider = provider
  return agentInvocationCancellationDriver(cancellationDriver)
}

async function executeAgentInvocation<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
  TOutput,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  options: AgentInvocationExecutionOptions,
): Promise<Response | AsyncIterable<StreamEvent> | unknown> {
  agent = agentForInvocationChannel(agent, context, input)
  assertAgentRunsInApp(agent, context)
  await loadAgentHost()
  // Streamed runs do not pass through withAgentIdentityOwner(), so attach the forge access here.
  context = withForgeAccess(agent.channels, context)
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const definition = hasAgentDefinition(agent) ? agent as object : undefined
  // SAFETY: Replay sets this private boolean marker on its runtime; other runtimes may omit it.
  const exclusive = (context as AgentRuntimeContext & { [exclusiveAgentInvocation]?: boolean })[exclusiveAgentInvocation] === true
  // SAFETY: Only the trusted Workflow worker installs this private claim token.
  const inheritedClaim = (context as AgentRuntimeContext & { [inheritedAgentInvocationClaim]?: string })[inheritedAgentInvocationClaim]
  // SAFETY: The webhook queue installs this private attempt metadata on its runtime context.
  const queuedAttempt = (context as AgentRuntimeContext & { [queuedAgentInvocation]?: { reopenFailed: boolean, retryPending: boolean } })[queuedAgentInvocation]
  const retryChannelItemFailure = (context as RetryableChannelItemContext)[channelItemRetryFailure]
  // SAFETY: Only the Agent Workflow handler installs this private boolean marker.
  const workflowAttempt = (context as AgentRuntimeContext & { [agentWorkflowExecutionContextKey]?: boolean })[agentWorkflowExecutionContextKey] === true
  // SAFETY: hasAgentDefinition validated the object before this internal contract assertion.
  let activity = exclusive || inheritedClaim ? undefined : createActiveAgentActivity(definition as AgentDefinition<TRuntimeConfig> | undefined, context)
  await activity?.update("queued")
  let invocationJournal: AgentInvocationJournal<TRuntimeConfig> | undefined
  try {
    invocationJournal = definition
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      ? await bindAgentInvocations((definition as AgentDefinition).invocations, {
        ...context,
        ...(exclusive ? { run: { ...context.run, runId: context.run?.runId || createTraceId(), annotations: pendingAgentInvocationAnnotations(context.run?.annotations) } } : {}),
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        ...((context as AgentRuntimeContext & { [agentInvocationRunId]?: string })[agentInvocationRunId]
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          ? {
            run: {
              ...context.run,
              // SAFETY: The preceding truthy lookup proves this optional runtime marker is a string.
              runId: (context as AgentRuntimeContext & { [agentInvocationRunId]: string })[agentInvocationRunId],
            },
          }
          : {}),
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      }, {
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        agentName: agentInvocationName(definition as AgentDefinition, context),
        cancellationDriver: invocationCancellationDriver(definition),
        executionMode: workflowAttempt ? "workflow" : "inline",
        // A Workflow turn runs its Driver at most once. A retry must not take over the record of an interrupted Driver.
        ...(workflowAttempt ? { driverAtMostOnce: true } : {}),
        // Channel replay depends on the journal claim to prevent duplicate runs.
        ...(exclusive || inheritedClaim ? { enforcement: "strict" } : {}),
        ...(inheritedClaim ? { replaceClaimToken: inheritedClaim } : {}),
        ...(queuedAttempt ? { reopenFailed: queuedAttempt.reopenFailed, retryPending: queuedAttempt.retryPending } : {}),
        ...(retryChannelItemFailure ? { retryPending: retryChannelItemFailure } : {}),
      })
      : undefined
    // An earlier attempt reached the Driver. A claimed replay keeps its handoff conflict below while another owner holds the claim.
    if (invocationJournal?.driverInterrupted && (invocationJournal.claimStatus === "owned" || !(exclusive || inheritedClaim))) {
      const error = Object.assign(agentDiagnostics.AGENT_INVOCATION_DRIVER_INTERRUPTED({ id: invocationJournal.id }), { isRetryable: false as const })
      // While the earlier claim is still held, the failed state is written in the background when that claim expires.
      await invocationJournal.finish("failed", error)
      throw error
    }
    if ((exclusive || inheritedClaim) && invocationJournal?.claimStatus !== "owned") {
      if (invocationJournal?.claimStatus === "conflict") throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
      throw agentDiagnostics.AGENT_INVOCATION_CLAIM_UNAVAILABLE()
    }
    // SAFETY: Workflow execution installs this private binding on the runtime context before handing off the claimed Invocation.
    if (inheritedClaim && !await invocationJournal?.confirmWorkflowDispatch((context as AgentRuntimeContext & { [agentInvocationWorkflowBinding]?: AgentInvocationWorkflowBinding })[agentInvocationWorkflowBinding])) {
      await invocationJournal?.releaseClaim()
      throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "confirm the Workflow Invocation handoff" })
    }
  }
  catch (error) {
    await activity?.update(invocationFailureWasCancelled(error, input.abortSignal) ? "cancelled" : "failed", error)
    throw error
  }
  if (invocationJournal) {
    context = invocationJournal.context
    const callerAbortSignal = agentInvocationCallerAbortSignal(input)
    // A cancellation request aborts the capacity wait, the Driver run, and tool calls through the run abort signal.
    input = {
      ...input,
      abortSignal: input.abortSignal ? AbortSignal.any([input.abortSignal, invocationJournal.abortSignal]) : invocationJournal.abortSignal,
    }
    markAgentInvocationCallerAbortSignal(input, callerAbortSignal)
  }
  const executionBudget = executionBudgetHasConstraints(input)
    ? createExecutionBudget({
        ...(input.executionBudget || {}),
        ...(input.timeout !== undefined && input.executionBudget?.deadlineAt === undefined ? { deadlineAt: Date.now() + input.timeout } : {}),
        signal: input.abortSignal,
      })
    : undefined
  const callerAbortSignal = agentInvocationCallerAbortSignal(input)
  const budgetInput = {
    ...input,
    abortSignal: executionBudget
      ? input.abortSignal
        ? AbortSignal.any([input.abortSignal, executionBudget.signal])
        : executionBudget.signal
      : input.abortSignal,
  }
  markAgentInvocationCallerAbortSignal(budgetInput, callerAbortSignal)
  transferParsedAgentWorkflowInput(input, budgetInput)
  input = budgetInput
  let preparedInvocation: AgentInvocationContext<TRuntimeConfig, CALL_OPTIONS> | undefined
  let release: (() => void) | undefined
  try {
    await invocationJournal?.watchCancellation(invocationCancellationDriver(definition))
    input.abortSignal?.throwIfAborted()
    if (definition && inspectAgentCapacity(definition)) {
      preparedInvocation = await createAgentInvocationContextWithWorkflowFailureDelivery(
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        asUnknownBoundary(agent) as AgentDefinition<TRuntimeConfig, CALL_OPTIONS, any, any, TOutput>,
        context,
        input,
        options.kind,
        invocationJournal,
        options.tools,
        options.capabilities,
        executionBudget,
      )
    }
    if (preparedInvocation?.handledResponse) {
      const runningPersisted = await invocationJournal?.running()
      input.abortSignal?.throwIfAborted()
      if (invocationJournal && !invocationJournal.reusedTerminal && ((!runningPersisted && !invocationJournal.startsUnconfirmed()) || (runningPersisted && !invocationJournal.dispatchAllowed()))) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the Invocation running state" })
      await activity?.update("running")
      return await executeAgentInvocationWithCapacityLease(agent, context, input, options, preparedInvocation, invocationJournal, activity, executionBudget)
    }
    release = definition
      ? await acquireAgentCapacity(definition, input.abortSignal)
      : undefined
  }
  catch (error) {
    try {
      if (preparedInvocation) {
        // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
        const workflowExecution = Boolean((context as AgentRuntimeContext & { [agentWorkflowExecutionContextKey]?: boolean })[agentWorkflowExecutionContextKey])
        await finishPreparedInvocationFailure(preparedInvocation, error, workflowExecution)
      }
      const status = invocationFailureWasCancelled(error, input.abortSignal) ? "cancelled" : "failed"
      await invocationJournal?.finish(status, error)
      await activity?.update(status, error)
      throw error
    }
    finally {
      executionBudget?.dispose()
    }
  }
  if (!release) {
    try {
      const runningPersisted = await invocationJournal?.running()
      input.abortSignal?.throwIfAborted()
      if (invocationJournal && !invocationJournal.reusedTerminal && ((!runningPersisted && !invocationJournal.startsUnconfirmed()) || (runningPersisted && !invocationJournal.dispatchAllowed()))) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the Invocation running state" })
      await activity?.update("running")
      input.abortSignal?.throwIfAborted()
      return await executeAgentInvocationWithCapacityLease(agent, context, input, options, preparedInvocation, invocationJournal, activity, executionBudget)
    }
    catch (error) {
      try {
        const status = invocationFailureWasCancelled(error, input.abortSignal) ? "cancelled" : "failed"
        await invocationJournal?.finish(status, error)
        await activity?.update(status, error)
        throw error
      }
      finally {
        executionBudget?.dispose()
      }
    }
  }

  let released = false
  const releaseOnce = () => {
    if (released) return
    released = true
    release()
  }
  try {
    const runningPersisted = await invocationJournal?.running()
    input.abortSignal?.throwIfAborted()
    if (invocationJournal && !invocationJournal.reusedTerminal && ((!runningPersisted && !invocationJournal.startsUnconfirmed()) || (runningPersisted && !invocationJournal.dispatchAllowed()))) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the Invocation running state" })
    await activity?.update("running")
    return await executeAgentInvocationWithCapacityLease(agent, context, input, {
      ...options,
      holdCapacity: true,
      onCapacityBypass: releaseOnce,
      onFinish(outcome) {
        try {
          options.onFinish?.(outcome)
        }
        finally {
          releaseOnce()
        }
      },
    }, preparedInvocation, invocationJournal, activity, executionBudget)
  }
  catch (error) {
    try {
      const status = invocationFailureWasCancelled(error, input.abortSignal) ? "cancelled" : "failed"
      await invocationJournal?.finish(status, error)
      await activity?.update(status, error)
      releaseOnce()
      throw error
    }
    finally {
      executionBudget?.dispose()
    }
  }
}

/** Installed as the internal `runAgentInline()` runner. Returns the raw output and throws failures. */
async function runAgentInlineWithContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  context: AgentRuntimeContextInput<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options: RunAgentInlineOptions = {},
): Promise<TOutput | Response> {
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  return await executeAgentInvocation(agent, withAgentIdentityOwner(agent, withAgentRuntimeMemo(context)), input, {
    kind: "run",
    renderOutput: options.output !== "raw",
    tools: options.tools,
    capabilities: options.capabilities,
    onSessionLog: options.onSessionLog,
  }) as TOutput
}

function createWorkflowAgentInvocationController<CALL_OPTIONS, TOutput>(
  started: StartedAgentWorkflow<CALL_OPTIONS, TOutput>,
  parentAbortSignal?: AbortSignal,
): AgentInvocationController<TOutput | Response, CALL_OPTIONS> {
  const { activity, handle, invocationJournal, run, settled } = started
  const reconcileJournal = async (snapshot: AgentInvocationSnapshot<TOutput> | undefined) => {
    if (snapshot?.status === "cancelled" || snapshot?.status === "completed" || snapshot?.status === "failed") {
      await activity?.update(
        snapshot.status,
        snapshot.status === "failed" ? snapshot.error : undefined,
        snapshot.status === "completed" ? finalTextFromAgentOutput(snapshot.output) : undefined,
      )
      await invocationJournal?.finish(snapshot.status, snapshot.error)
    }
    return snapshot
  }
  const controllerOptions: BackedAgentInvocationOptions<TOutput | Response> = {
    cancel: async () => {
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      const [error, cancelled] = await handle.cancel(run.id)
      if (error) throw error
      const snapshot = agentInvocationSnapshotFromWorkflow(cancelled as AgentWorkflowRun<TOutput>)
      return await reconcileJournal(snapshot)
    },
    errorOutcome: workflowOperationOutcome,
    id: run.id,
    inspect: async () => {
      const [error, found] = await handle.getRun(run.id)
      if (error) throw error
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      return await reconcileJournal(agentInvocationSnapshotFromWorkflow(found as AgentWorkflowRun<TOutput>))
    },
    result: Promise.resolve(run),
  }
  if (settled) {
    controllerOptions.settled = settled
    if (parentAbortSignal) controllerOptions.parentAbortSignal = parentAbortSignal
  }
  return createBackedAgentInvocationController(controllerOptions)
}

function createInlineAgentInvocationController<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
  TOutput,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  runId?: string,
): AgentInvocationController<TOutput | Response, CALL_OPTIONS> {
  return startLiveAgentInvocation<TOutput | Response, CALL_OPTIONS>({
    parentAbortSignal: input.abortSignal,
    sendInput: (id, nextInput, options) => sendAgentInvocationInput(id, nextInput, options),
    start: ({ abortSignal, id, onFinish }) => {
      const invocationInput = { ...input, abortSignal }
      markAgentInvocationCallerAbortSignal(invocationInput, agentInvocationCallerAbortSignal(input))
      return executeAgentInvocation(agent, {
        ...withAgentInvocationResponseOwner(context, id),
        run: { ...context.run, runId: runId || id },
      }, invocationInput, {
        kind: "run",
        onFinish(outcome) {
          onFinish(outcome.status === "cancelled"
            ? { status: "cancelled" }
            : outcome.status === "success"
            // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
              ? { ...(outcome.result !== undefined ? { output: outcome.result as TOutput | Response } : {}), status: "completed" }
              : { error: outcome.error, status: "failed" })
        },
        renderOutput: true,
      })
    },
    support: id => agentInvocationInputSupport(id),
  })
}

export async function startAgentInvocation<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  context: AgentRuntimeContextInput<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options: {
    runId?: string
    /** Called before a runtime can retain input. A later rejection does not prove the input is unowned. */
    onInputHandoff?: () => void
  } = {},
): Promise<AgentInvocationController<TOutput | Response | AgentRunResult, CALL_OPTIONS>> {
  await loadAgentHost()
  const invocationContext = withAgentIdentityOwner(agent, withAgentRuntimeMemo(context))
  const workflowContext = invocationContext.run?.activity && !invocationContext.run.activity.runId
    ? {
        ...invocationContext,
        run: {
          ...invocationContext.run,
          activity: { ...invocationContext.run.activity, runId: invocationContext.run.runId },
        },
      }
    : invocationContext
  const workflow = await runAgentAsWorkflow<TRuntimeConfig, CALL_OPTIONS, TOutput>(
    agent,
    workflowContext,
    input,
    { fresh: true, onInputHandoff: options.onInputHandoff },
  )
  if (workflow) {
    return createWorkflowAgentInvocationController(workflow, input.abortSignal)
  }
  options.onInputHandoff?.()
  return createInlineAgentInvocationController(agent, invocationContext, input, options.runId)
}

/**
 * Runs an Agent in this process and waits for its output. It returns `[error, result]`: `result.text` has the final
 * text, and `result.output` has the Agent output. Streams are consumed before it returns. Pass the host Runtime
 * Context, such as `getRuntimeContext(event)`, as `runtimeContext`. To start a Workflow run that you inspect or cancel
 * later, use `startAgentInvocation()`.
 */
export function runAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
  const TSchemas extends Record<string, AgentToolSchema> = Record<string, AgentToolSchema>,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options: RunAgentOptions<SchemaOwnedInvocationTools<TSchemas>> & { tools: SchemaOwnedInvocationTools<TSchemas> },
): Promise<Result<AgentRunResult<TOutput>, AgentErrorCode>>
export function runAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
  const TTools extends Record<string, AgentToolDefinition<any, any>> = Record<string, AgentToolDefinition<any, any>>,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options: RunAgentOptions<TTools> & { tools?: TTools & CheckedInvocationTools<TTools> },
): Promise<Result<AgentRunResult<TOutput>, AgentErrorCode>>
export function runAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options?: Omit<RunAgentOptions, "tools"> & { tools?: Record<string, never> },
): Promise<Result<AgentRunResult<TOutput>, AgentErrorCode>>
export async function runAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options: RunAgentOptions = {},
): Promise<Result<AgentRunResult<TOutput>, AgentErrorCode>> {
  let runtime: ReturnType<typeof createInvocationRuntimeContext<TRuntimeConfig>> | undefined
  const invocationInput = options.schedule ? withScheduleInput(input, options.schedule) : input
  try {
    await loadAgentHost()
    runtime = createInvocationRuntimeContext<TRuntimeConfig>(options.runtimeContext, options.schedule)
    let sessionLog: string | undefined
    const output = await runAgentInlineWithContext(agent, runtime.context, invocationInput, {
      capabilities: options.capabilities,
      onSessionLog: path => { sessionLog = path },
      tools: options.tools,
    })
    const result = await toPublicAgentRunResult<TOutput>(output)
    await runtime.flushWaitUntil()
    return [undefined, sessionLog === undefined ? result : { ...result, sessionLog }]
  }
  catch (error) {
    // Finish owned background work without replacing the invocation's original failure.
    await runtime?.flushWaitUntil().catch(() => {})
    return [agentRunError(error, invocationFailureWasCancelled(error, input.abortSignal)), undefined]
  }
}

/**
 * Streams an Agent in this process. The default output is an async iterable of typed Agent events.
 * `output: "ui-message-stream"` returns an AI SDK UI message stream `Response` that a route can return.
 * The tuple covers the start of the Invocation; errors during stream consumption reach the reader.
 */
export function streamAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TData = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options: StreamAgentOptions & { output: "ui-message-stream" },
): Promise<Result<Response, AgentErrorCode>>
export function streamAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TData = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options?: StreamAgentOptions & { output?: "events" },
): Promise<Result<AsyncIterable<StreamEvent>, AgentErrorCode>>
export async function streamAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TData = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options: StreamAgentOptions = {},
): Promise<Result<Response | AsyncIterable<StreamEvent>, AgentErrorCode>> {
  try {
    await loadAgentHost()
    const runtime = createInvocationRuntimeContext<TRuntimeConfig>(options.runtimeContext)
    const output = await streamAgentInlineWithContext(agent, runtime.context, input, { output: options.output })
    return [undefined, options.output === "ui-message-stream" ? toUIMessageStreamResponse(output) : toAgentEventStream(output)]
  }
  catch (error) {
    return [agentRunError(error, invocationFailureWasCancelled(error, input.abortSignal)), undefined]
  }
}

/**
 * Streams and Responses are consumed into a run result with their final text, and a model Driver renders its own
 * run result. Any other value is the Agent output, such as a `driver.output` schema value, and becomes `output`.
 */
async function toPublicAgentRunResult<TOutput>(value: unknown): Promise<AgentRunResult<TOutput>> {
  if (isDrainableAgentOutput(value)) {
    // SAFETY: Draining collects the run result while preserving the Driver's output value.
    const result = await drainAgentRunOutput(value) as AgentRunResult<TOutput>
    if (isRuntimeRecord(value) && renderedAgentRunResults.has(value)) return result
    return { ...result, output: value as TOutput }
  }
  if (isRuntimeRecord(value) && renderedAgentRunResults.has(value)) return value
  // SAFETY: A rendered inline Invocation that is not a stream or a Response returns the Agent's TOutput value.
  return { ...toAgentRunResult(value), output: value as TOutput }
}

async function runAgentWithContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput>,
  runtimeContext: AgentRuntimeContextInput<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  options: Omit<RunAgentOptions, "runtimeContext"> & { output?: "drained" } = {},
): Promise<TOutput | Response | AgentWorkflowRun<AgentWorkflowOutput<TOutput>>> {
  await loadAgentHost()
  let context = withAgentRuntimeMemo(runtimeContext)
  if (options.schedule) {
    const schedule = options.schedule
    const runId = schedule.runId || schedule.id
    const memoValues = new Map<string, unknown>()
    context = {
      ...context,
      memo(key, create) {
        if (!memoValues.has(key)) memoValues.set(key, create())
        // SAFETY: This value was created for the same memo key by the caller's factory.
        return memoValues.get(key) as never
      },
      run: { ...context.run, runId },
      waitUntil: context.waitUntil ?? schedule.waitUntil ?? (() => {}),
    }
    input = withScheduleInput(input, schedule)
  }
  const invocationContext = withAgentIdentityOwner(agent, context)
  const binding = resolveAgentWorkflowRuntimeBinding(agent)
  const runsInline = requiresInlineInvocation(options)
  if (runsInline && binding && !("discoveryDefault" in binding)) {
    throw agentDiagnostics.AGENT_INLINE_INVOCATION_WORKFLOW({ capabilities: Boolean(options.capabilities?.length) })
  }
  // Discovered Workflows are optional host defaults. Invocation-scoped functions
  // require an inline run because they cannot be serialized into Workflow input.
  const workflow = runsInline ? undefined : await runAgentAsWorkflow<TRuntimeConfig, CALL_OPTIONS, TOutput>(agent, invocationContext, input)
  if (workflow) {
    return workflow.run
  }
  if (input.context?.[requireAgentWorkflowContextKey] === true) {
    const error = agentDiagnostics.AGENT_R0444({ message: "[vitehub] Durable Channel delivery requires this Agent invocation to start a Workflow. Disable durable delivery or remove nonportable Capabilities and configure a Workflow provider." })
    const activity = hasAgentDefinition(agent) ? createActiveAgentActivity(agent, invocationContext) : undefined
    await activity?.update("queued")
    await activity?.update(invocationFailureWasCancelled(error, input.abortSignal) ? "cancelled" : "failed", error)
    throw error
  }
  const result = await runAgentInlineWithContext(agent, invocationContext, input, { tools: runsInline ? options.tools : undefined, capabilities: options.capabilities })
  // SAFETY: The caller requested the rendered output contract, including a collected stream result.
  return options.output === "drained" ? await drainAgentRunOutput(result) as TOutput : result
}

// Model Driver outputs without a schema do not become typed Agent output.
const renderedAgentRunResults = new WeakSet<AgentRunResult>()

function renderedAgentRunResult(result: AgentRunResult): AgentRunResult {
  renderedAgentRunResults.add(result)
  return result
}

function isDrainableAgentOutput(result: unknown): boolean {
  return isResponse(result) || isAsyncIterable(result) || hasTraceableStreamResult(result) || isUIMessageStreamResult(result)
}

async function drainAgentRunOutput(result: unknown): Promise<unknown> {
  // Draining gives callers the final result only after stream-driven lifecycle
  // work and capacity release complete.
  if (isResponse(result)) {
    return { raw: result, text: await result.text() }
  }
  if (isAsyncIterable(result) || hasTraceableStreamResult(result) || isUIMessageStreamResult(result)) {
    const stream = isAsyncIterable(result)
      ? result
      : !hasTraceableStreamResult(result) && isUIMessageStreamResult(result)
          ? result.toUIMessageStream()
          : streamAgentOutputToEvents(result)
    const collected = withStreamedResult(stream, result)
    for await (const _event of collected.stream) { /* lifecycle effects run while consuming */ }
    return await collected.finishResult()
  }
  return result

}

async function streamAgentInlineWithContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TData = unknown,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>> & AgentDataCarrier<TData>,
  context: AgentRuntimeContextInput<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options: { output?: "events" | "ui-message-stream" } = {},
): Promise<unknown> {
  return await executeAgentInvocation(agent, withAgentIdentityOwner(agent, withAgentRuntimeMemo(context)), input, {
    kind: "stream",
    output: options.output || "events",
  })
}

installAgentRunners({
  runAgentInline: runAgentInlineWithContext,
  runAgentWithContext,
  streamAgentInline: streamAgentInlineWithContext,
})

/** Publish a scheduler wait or progress update without creating an invocation. */
export async function publishAgentActivity(
  agent: Pick<AgentDefinition, 'name' | 'channels'>,
  options: { channelId: string, target: AgentActivityTarget, activity: AgentActivityUpdate, abortSignal?: AbortSignal },
): Promise<void> {
  const channel = agent.channels?.[options.channelId]
  if (!channel?.activity) throw agentDiagnostics.AGENT_CHANNEL_ACTIVITY_UNSUPPORTED({ channelId: options.channelId })
  const pending: Promise<unknown>[] = []
  const memoized = new Map<string, unknown>()
  await channel.activity.update({
    runtime: 'unknown',
    capabilities: {},
    memo<T>(key: string, create: () => T): T {
      if (!memoized.has(key)) memoized.set(key, create())
      // SAFETY: Each memo key is populated by its caller-supplied factory of T.
      return memoized.get(key) as T
    },
    waitUntil: work => { pending.push(Promise.resolve(work)) },
    channel,
    target: options.target,
    activity: { agentName: agent.name, ...options.activity },
    abortSignal: options.abortSignal,
  })
  await Promise.all(pending)
}
