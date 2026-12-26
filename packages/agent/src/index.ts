/**
 * The public entry of `@vite-hub/agent`: `defineAgent()`, `runAgent()`, `streamAgent()`, `startAgentInvocation()`, and
 * the Invocation engine that prepares, runs and finishes one Invocation.
 * It re-exports every public name that the modules in `definition/` and `invocation/` hold, so imports from
 * `@vite-hub/agent` do not change. Those modules never import this file.
 */
import "./channel-extensions.ts"
import { invocationDiagnostics } from "./invocation-diagnostics.ts"
import { abortable } from "@vite-hub/internal/abort"
import { agentInvocationName } from "./internal/agent-invocation-name.ts"
import { withForgeAccess } from "./internal/forge-access.ts"
export type { AgentPresetConfig, AgentPresetOptions, ConfiguredAgentDefinition } from "./agent-presets.ts"
import { agentLayerMetadata, createConfiguredAgentDefinition, mergeAgentChannelDriver, rememberAgentLayerOptions, resolveAgentLayerOptions } from "./agent-layers.ts"
import { agentDefinitionSourceSymbol } from "./internal/agent-definition-source.ts"
import { asUnknownBoundary, isRuntimeObject, isRuntimeRecord } from "./internal/runtime-type.ts"
import agentRegistry, { loadAgentHost } from "#vitehub/agent/registry"
import { acquireAgentCapacity, agentCapacityScope, inspectAgentCapacity } from "./internal/agent-capacity.ts"
import { channelDriverSourceSymbol, setChannelDriverAgentDeriver } from "./internal/channel-driver.ts"
import { hasRecordedDriverUsage, streamUsageAfterChunk } from "./internal/auxiliary-usage.ts"
import { normalizeAgentDriver } from "./internal/agent-driver.ts"
import { agentOutputEventObserverContextKey, progressSummaryOutputContextKey } from "./internal/agent-output-events.ts"
import { openAgentInvocationLifecycle } from "./internal/invocation-lifecycle.ts"
import { cloneWithPropertyDescriptors, toReadableAsyncIterableStream } from "./internal/stream-result.ts"
import { validateAgentOutput } from "./internal/agent-structured-output.ts"
import { readDiscoveredAgentName } from "./internal/discovered-agent-name.ts"
import { sendAgentTurn, warnAgentTurnOfOneInstanceStore } from "./internal/turn-queue.ts"
import { agentTurnQueueHost, agentTurnQueueSend, loadAgentWorkflowModule, loadAgentWorkflowRuntimeStateModule, loadInstalledAgentWorkflowRuntimeStateModule } from "./internal/workflow-runtime-loaders.ts"
import { cloneWorkflowJsonValue, portableWorkflowCapabilityMask } from "./internal/workflow-portability.ts"
import { agentChannelDeliveryWorkflowContextKey, isAgentChannelDeliveryWorkflowBinding } from "./internal/channel-delivery.ts"
import {
  createBackedAgentInvocationController,
  startLiveAgentInvocation,
} from "./agent-invocation.ts"
import { agentInvocationInputSupport, sendAgentInvocationInput } from "./internal/agent-invocation-control.ts"
import { agentInvocationCancellationDriver, type AgentInvocationCancellationDriver } from "./internal/invocation-cancellation.ts"
import { withAgentInvocationResponseOwner } from "./internal/agent-invocation-response-owner.ts"
import { inlineChatTurn, type InlineChatTurnContext } from "./internal/inline-chat-step-log.ts"
import { channelItemRetryFailure, installAgentChannelItemReservation, reservedAgentInvocationJournal, type ReservedChannelItemContext, type RetryableChannelItemContext } from "./internal/channel-item-reservation.ts"

export { defineFinishEffect } from "./delivery-effects.ts"
import { createTraceEventLog } from "@vite-hub/runtime"
import { createExecutionBudget } from "@vite-hub/runtime/internal/execution-budget"
import { isAmbiguousAgentWorkflowStartFailure } from "./internal/workflow-start.ts"
import { withAgentRuntimeMemo } from "./runtime/context.ts"
import { installAgentRunners, type RunAgentInlineOptions } from "./internal/agent-run.ts"
import { agentRunError, type AgentErrorCode } from "./run-errors.ts"
import type { Result } from "@vite-hub/runtime"
import type { UIMessage, UIMessageStreamOnEndCallback } from "ai"
import { agentTelemetryWorkspaceSources, getAgentTelemetryConfiguration, markAgentTelemetryConfiguration, observeAgentWorkspaceRevision, safeAgentTelemetryMetadata, setAgentTelemetryConfiguration } from "./internal/agent-telemetry.ts"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { getAgentInvocationRecoveryWorkflowName } from "@vite-hub/internal/agent-workflow"
import { parseStandardSchema } from "@vite-hub/internal/http-request"
import { finalTextFromAgentOutput, hasTraceableStreamResult, isAsyncIterable, resolveAgentUsageRecord, selectFinalChannelOutput, streamAgentOutputToEvents, toAgentRunResult, usageRecordFromStreamChunk } from "./agent-output.ts"
import { durableChatErrorFallbackTimeout, getChatCapabilityOptions, resolveChatMessageContextInstructions, resolveChatMessageRunMetadata } from "./chat-trigger.ts"
import { agentWorkflowExecutionContextKey, agentWorkflowLastAttemptContextKey } from "./internal/workflow-execution.ts"
import { consumeParsedAgentWorkflowInput, transferParsedAgentWorkflowInput } from "./internal/workflow-parsed-input.ts"
import { parsedAgentMessageMetaState, parseAgentMessageMeta, withParsedAgentMessageMeta } from "./internal/message-meta.ts"
import {
  bindMessageChannelInstructions,
} from "./internal/channels.ts"
import { agentInspectedInvocationContextKey, agentInvocationCallbackContextValues, agentInvocationConfigurationUpdatedContextKey, agentInvocationRunId, agentInvocationWorkflowBinding, createAgentInvocationContextStore } from "./invocation-context.ts"
import { agentInvocationCallerAbortSignal, copyAgentInvocationCallerAbortSignal, markAgentInvocationCallerAbortSignal } from "./internal/invocation-input.ts"
import { bindAgentRunEvents, type AgentRunEventPublisher } from "./run-events.ts"
import { agentInvocationsDisabledKey, agentInvocationsFallbackKey, resolveAgentInvocationsSetting, resolveFallbackAgentInvocations, type AgentInvocationsSetting } from "./invocations/app.ts"
import { agentInvocationId, agentInvocationsAreInstanceLocal, bindAgentInvocations, confirmPendingOnRunningSymbol, exclusiveAgentInvocation, sharedChatInvocation, inheritedAgentInvocationClaim, pendingAgentInvocationAnnotation, pendingAgentInvocationAnnotations, queuedAgentInvocation, type AgentInvocationJournal, type AgentInvocations, type AgentInvocationWorkflowBinding } from "./invocations.ts"
import type { Message, StreamEvent } from "./messages.ts"
import {
  createFallbackAgentInvoker,
  agentInvokerAuthUserId,
  agentInvokerInputReplayProvenance,
  hasResolvedAgentInvokerInput,
  resolveAgentInvoker,
} from "./invoker.ts"
import { finalChannelOutputContextKey, hasOnlyPortableAgentWorkflowCapabilities, requireAgentWorkflowContextKey, responseTitleFallbackContextKey } from "./internal/final-channel-output.ts"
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
import { agentDiagnostics } from "./runtime-diagnostics.ts"
import { readProviderStatusError } from "./internal/provider-status-error.ts"
import { isResponse } from "./internal/response.ts"
import { isNonAssistantText } from "./internal/output-content.ts"
import { asUIMessageStreamMethod, cancellableAsyncIterableSource, isReadableStreamWithReader, createAgentUIMessageStreamResponse, finalizeUiMessageStreamOutput, isUIMessageStreamResponse, isUIMessageStreamResult, normalizeUiMessageStream, normalizeUIMessageStreamResponse, trackUIMessageStreamFinish, uiMessageStreamFromResponse, uiMessageTextDelta, withReadableStreamCleanup } from "./stream-output.ts"
import { prepareAgentTools } from "./tool-runtime.ts"
import { inspectAgentTools } from "./tool-inspection.ts"
import { withAgentToolJsonSchema } from "./tool-schema.ts"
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
  AgentTelemetryConfiguration,
  AgentToolDefinition,
  AgentToolSchema,
  AgentToolSet,
  AgentUsageRecord,
  MaybePromise,
  ResolvedAgentRuntimeContext,
} from "./types.ts"
import type {
  AgentInvocationController,
  AgentInvocationSnapshot,
  BackedAgentInvocationOptions,
} from "./agent-invocation.ts"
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
import type { WorkflowClient, WorkflowDefinition } from "@vite-hub/workflow"
import type { WorkflowDuration, WorkflowJson, WorkflowStep, WorkflowStepOptions, WorkflowWaitForEventOptions } from "@vite-hub/runtime/grammar"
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
  agentInvocationSnapshotFromJournal,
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
export { codexDriver, claudeCodeDriver, geminiDriver, antigravityDriver, opencodeDriver, cursorDriver, piDriver, kimiDriver, kiroDriver, fxDriver, museDriver, acpDriver, fallbackDriver } from "./definition/driver-factories.ts"
export type { FallbackDriverEvent, FallbackDriverOptions } from "./internal/provider-driver-runtime.ts"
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
import { drainAgentRunOutput, renderedAgentRunResult, toPublicAgentRunResult } from "./invocation/run-result.ts"
import { linkAgentInvocationParent, agentInvocationScope } from "./invocation/parent-scope.ts"
import { traceUiMessageStream, maybeTraceAgentStream, maybeTraceUiMessageStreamOutput } from "./invocation/stream-tracing.ts"
import { withEagerStreamUsageExtensions, withEagerUiMessageStreamUsageExtensions } from "./invocation/stream-usage.ts"
import {
  includeReminderUsage, resultWithPreservedProperties,
  AgentToolResults,
  withStreamedResult,
  resultWithStreamedTextAndUsage,
  nonBlockingPendingAsyncIterableSource,
  agentToolResultStreamCollector,
  assignResolvedUsageRecord,
  resultWithResolvedUsageRecord,
  resultWithUsageRecord,
  withStreamResultProperties,
} from "./invocation/stream-results.ts"
import { quotaAdmission } from "./internal/quota-admission.ts"
import { startInvocationCapabilities, deliverUnpreparedWorkflowFailure } from "./invocation/finish-delivery.ts"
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
export { invocationPageChanges, type InvocationPageApproval, type InvocationPageChange } from "./invocations/page-changes.ts"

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
export { ingestOtlpTraces, type OtlpIngestOptions, type OtlpIngestResult } from "./otlp/index.ts"
export { agentTraceObservationNames, agentTraceSpans, agentTraceSummary, type AgentTraceSpan, type AgentTraceSpanKind, type AgentTraceSummary } from "./traces.ts"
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
  AgentToolPluginProfile,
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
  ClaudeCodeReasoningEffort,
  CodexDriverOptions,
  CodexReasoningEffort,
  GeminiDriverOptions,
  AntigravityDriverOptions,
  OpenCodeDriverOptions,
  CursorDriverOptions,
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
  handle: WorkflowClient<AgentWorkflowInvocationPayload<CALL_OPTIONS>, TOutput>
  invocationJournal?: AgentInvocationJournal
  queuedTurnJournal?: AgentInvocations
  run: AgentWorkflowRun<TOutput>
  settled?: Promise<void>
}


const agentWorkflowHandles = new WeakMap<object, Map<string, WorkflowClient<AgentWorkflowInvocationPayload, unknown>>>()

async function startAgentWorkflowRecovery<TPayload, TResult>(
  handle: WorkflowClient<TPayload, TResult>,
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

function asAgentObjectKey(value: unknown): object {
  // SAFETY: AgentInput values are objects or functions usable as WeakMap keys and property descriptor sources.
  return value as object
}

function asAgentSettingsCarrier(value: unknown): { __vitehubAgentSettings?: AgentSettings, __vitehubWorkspaceAgentOptions?: AgentSettings } | undefined {
  // SAFETY: Agent definitions store normalized settings under private __vitehubAgentSettings and __vitehubWorkspaceAgentOptions properties.
  return value as { __vitehubAgentSettings?: AgentSettings, __vitehubWorkspaceAgentOptions?: AgentSettings } | undefined
}

function asAgentDefinitionBoundary<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS, TOutput>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput, CALL_OPTIONS>,
): AgentDefinition<TRuntimeConfig, CALL_OPTIONS, any, any, TOutput> {
  // SAFETY: hasAgentDefinition checks establish that agent conforms to AgentDefinition for this invocation.
  return asUnknownBoundary(agent) as AgentDefinition<TRuntimeConfig, CALL_OPTIONS, any, any, TOutput>
}

function asObservedHooks(hooks: unknown): AgentHookObserverHooks | undefined {
  // SAFETY: Agent hook maps conform to AgentHookObserverHooks at the invocation boundary.
  return hooks as AgentHookObserverHooks | undefined
}

function maybeTraceUnknownStream<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS>(
  stream: AsyncIterable<unknown>,
  invocation: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
) {
  // SAFETY: Runtime agent stream iterables yield normalized StreamEvent chunks.
  return maybeTraceAgentStream(stream as AsyncIterable<StreamEvent>, invocation)
}

function isExclusiveAgentRuntimeContext(context: AgentRuntimeContext): boolean {
  // SAFETY: Replay sets this private boolean marker on its runtime; other runtimes may omit it.
  return (context as AgentRuntimeContext & { [exclusiveAgentInvocation]?: boolean })[exclusiveAgentInvocation] === true
}

async function getAgentWorkflowClient<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
  TOutput,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput, CALL_OPTIONS>,
  name: string,
  reuseRegistry: boolean,
  recovery = false,
): Promise<WorkflowClient<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>> {
  const agentKey = asAgentObjectKey(agent)
  const handles = agentWorkflowHandles.get(agentKey) || new Map<string, WorkflowClient<AgentWorkflowInvocationPayload, unknown>>()
  const cacheKey = `${reuseRegistry ? "registry" : "inline"}:${name}`
  const existing = handles.get(cacheKey)
  // SAFETY: Cached handles are keyed by agent and name so their payload and output generics match this call.
  if (existing) return existing as WorkflowClient<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>

  const { useWorkflow } = await loadAgentWorkflowModule()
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
  else {
    const definition: WorkflowDefinition<AgentWorkflowInvocationPayload<CALL_OPTIONS> | undefined, unknown> = {
      ...(recovery ? { internalAgentInvocationRecovery: true } : { internalAgentWorkflow: true }),
      async run(event, step) {
        const { runAgentWorkflowDefinition } = await import("./runtime/workflow.ts")
        // SAFETY: Workflow execution erases the Agent and inline runner generics across the workflow registry boundary.
        return await runAgentWorkflowDefinition(agent as never, { ...event, step }, runAgentInlineWithContext as never)
      },
    }
    // SAFETY: The registry erases the payload type of each definition.
    registerInlineWorkflowDefinition(name, definition as WorkflowDefinition)
  }
  // SAFETY: The Agent Workflow registry and the registration above own this exact payload and output contract.
  const handle = useWorkflow(name) as WorkflowClient<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>
  agentWorkflowNames.add(name)
  // SAFETY: Workflow handle cache stores handles with erased CALL_OPTIONS and TOutput parameters.
  handles.set(cacheKey, handle as WorkflowClient<AgentWorkflowInvocationPayload, unknown>)
  agentWorkflowHandles.set(agentKey, handles)
  return handle
}

async function reserveAgentChannelItem<TRuntimeConfig extends AgentRuntimeConfig>(agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>, context: AgentRuntimeContext<TRuntimeConfig> & RetryableChannelItemContext): Promise<AgentInvocationJournal<TRuntimeConfig> | undefined> {
  if (!agent.invocations) return
  await loadAgentHost()
  const binding = resolveAgentWorkflowRuntimeBinding<TRuntimeConfig>(agent)
  const inline = !canDispatchAgentWorkflow(binding, context)
  const effectiveAgent = agentForInvocationChannel(agent, context, {})
  const journal = await bindAgentInvocations(agent.invocations, { ...context, run: { ...context.run, runId: context.run?.runId || createTraceId(), annotations: pendingAgentInvocationAnnotations(context.run?.annotations) } }, {
    agentName: agentInvocationName(agent, context),
    cancellationDriver: invocationCancellationDriver(hasAgentDefinition(effectiveAgent) ? asAgentObjectKey(effectiveAgent) : effectiveAgent),
    ...(inline ? { executionMode: "inline" as const } : {}),
    enforcement: "strict",
    recoverPending: true,
    ...(context[channelItemRetryFailure] ? { reopenFailed: "retry-pending" as const, retryPending: context[channelItemRetryFailure] } : {}),
  })
  if (journal?.claimStatus !== "owned") {
    if (journal?.claimStatus === "conflict") throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
    throw agentDiagnostics.AGENT_INVOCATION_CLAIM_UNAVAILABLE()
  }
  if (!journal.createdNew) {
    try {
      const stableId = context.run?.runId || ""
      const stored = await agent.invocations.getByRunId(stableId, agentInvocationName(agent, context))
      const dispatch = stored?.workflow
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
      if (recoveryConfig === false && "discoveryDefault" in binding) return journal
      const handle = await getAgentWorkflowClient<TRuntimeConfig, unknown, unknown>(agent, workflowName, hostDiscovered(context))
      if (!dispatch && recoveryConfig && recoveryConfig.driver === "vercel") throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
      if (dispatch && (dispatch.provider !== (recoveryConfig && recoveryConfig.driver) || dispatch.name !== workflowName)) {
        throw agentDiagnostics.AGENT_WORKFLOW_REPLAY_UNSAFE({ reason: "Workflow dispatch identity changed" })
      }
      if ((recoveryConfig && recoveryConfig.driver) === "vercel" && dispatch) {
        if (!dispatch.id) {
          throw agentDiagnostics.AGENT_WORKFLOW_REPLAY_UNSAFE({ reason: "Workflow dispatch acknowledgement is unknown" })
        }
      }
      const providerId = (recoveryConfig && recoveryConfig.driver) === "vercel" && dispatch?.id ? dispatch.id : await portableAgentWorkflowRunId(stableId)
      const [acceptedError, accepted] = await handle.get(providerId)
      if (acceptedError) throw acceptedError
      if (accepted.status !== "unknown") {
        if (!await journal.confirmWorkflowDispatch()) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "confirm the accepted Workflow Invocation" })
        throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
      }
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
installAgentChannelItemReservation(
  reserveAgentChannelItem,
  (agent, context) => !canDispatchAgentWorkflow(resolveAgentWorkflowRuntimeBinding(agent), context),
)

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
  const exclusive = isExclusiveAgentRuntimeContext(context)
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
  const netlify = agentTurnQueueHost() === "netlify"
  if (netlify) {
    if (!hasAgentDefinition(agent) || !agent.invocations || !readDiscoveredAgentName(agent) || !agentTurnQueueSend()) return undefined
    try {
      if (await agentInvocationsAreInstanceLocal(agent.invocations)) return undefined
    }
    catch (error) {
      await recordPreparationFailure(error)
      throw error
    }
  }
  if (!netlify && "discoveryDefault" in binding && workflowConfig === undefined) {
    if (input.context?.[requireAgentWorkflowContextKey] !== true || !cloudflareEnv) return undefined
    workflowConfig = { driver: "cloudflare" }
    activateCloudflareWorkflow = true
  }
  if (!netlify && "discoveryDefault" in binding && workflowConfig === false) return undefined
  if (input.context?.[requireAgentWorkflowContextKey] === true && workflowConfig && workflowConfig.driver === "cloudflare") {
    if (!cloudflareEnv) return undefined
    if (!exclusive) await activity?.update("queued")
    try {
      const workflowName = resolveAgentWorkflowName(agent, binding, context)
      const workflowBindingName = workflowConfig.binding || (await loadAgentWorkflowRuntimeStateModule()).getCloudflareWorkflowBindingName(workflowName)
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
    // SAFETY: withAgentIdentityOwner attaches the owning agent under agentIdentityOwner on the runtime context.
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
  let handle: WorkflowClient<AgentWorkflowInvocationPayload<CALL_OPTIONS>, AgentWorkflowOutput<TOutput>>
  let parsedInput: AgentRunInput<CALL_OPTIONS>
  let workflowInput: AgentRunInput<CALL_OPTIONS>
  let parsedInputData = false
  try {
    workflowName = resolveAgentWorkflowName(agent, binding, context)
    handle = await getAgentWorkflowClient<TRuntimeConfig, CALL_OPTIONS, TOutput>(agent, workflowName, hostDiscovered(context))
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
    // SAFETY: cloneWorkflowJsonValue preserves the normalized AgentRunInput shape for CALL_OPTIONS.
    input: cloneWorkflowJsonValue(workflowInput) as AgentRunInput<CALL_OPTIONS>,
    callerAbortSignal: agentInvocationCallerAbortSignal(input),
    ...(context.request ? { requestUrl: context.request.url } : {}),
    ...(parsedMessageMeta !== undefined ? { parsedMessageMeta } : {}),
    ...(hasResolvedAgentInvokerInput(input) ? { resolvedInvokerReplay: agentInvokerInputReplayProvenance(input) } : {}),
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
  const workflowProviderRunId = context.run?.runId && durableChannelDelivery && channelDeliveryBinding.steer
    ? `${context.run.runId}:${channelDeliveryBinding.steer.claimId}${options.fresh ? `:${crypto.randomUUID()}` : ""}`
    : context.run?.runId
  const workflowRunId = context.run?.runId && (!options.fresh || durableChannelDelivery)
    ? exclusive && (workflowConfig && workflowConfig.driver) === "vercel"
      ? undefined
      : await portableAgentWorkflowRunId(workflowProviderRunId ?? context.run.runId)
    : undefined
  const deferRecovery = async (runId: string, sourceRunId: string): Promise<boolean> => {
    if (!hasAgentDefinition(agent)) return false
    try {
      const recoveryId = await portableAgentWorkflowRunId(`${runId}-invocation-recovery`)
      const recoveryHandle = await getAgentWorkflowClient<TRuntimeConfig, CALL_OPTIONS, TOutput>(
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
  const turnStore = (netlify || workflowConfig && workflowConfig.driver === "vercel") && hasAgentDefinition(agent) && agentTurnQueueSend() ? agent.invocations : undefined
  let sendTurn: ReturnType<typeof agentTurnQueueSend>
  try {
    if (turnStore && !await agentInvocationsAreInstanceLocal(turnStore)) sendTurn = agentTurnQueueSend()
  }
  catch (error) {
    await recordPreparationFailure(error)
    throw error
  }
  const queuedAgentName = turnStore ? readDiscoveredAgentName(agent) : undefined
  if (queuedAgentName && !sendTurn) warnAgentTurnOfOneInstanceStore(queuedAgentName)
  const queuedTurn = sendTurn && queuedAgentName ? { ...(netlify ? { host: "netlify" as const } : {}), agent: queuedAgentName, id: workflowRunId ?? crypto.randomUUID(), name: workflowName, payload } : undefined
  let run: AgentWorkflowRun<AgentWorkflowOutput<TOutput>>
  if (replayJournal) {
    try {
      await replayJournal.watchCancellation(invocationCancellationDriver(agent))
      replayJournal.abortSignal.throwIfAborted()
      if (!await replayJournal.prepareWorkflowDispatch({ name: workflowName, provider: queuedTurn?.host ?? ((workflowConfig && workflowConfig.driver) || "unknown") })) {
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
    replayJournal?.abortSignal.throwIfAborted()
    if (sendTurn && queuedTurn) {
      const idempotencyKey = await agentInvocationId(queuedTurn.id, queuedTurn.agent)
      const error = await sendAgentTurn(sendTurn, queuedTurn, idempotencyKey)
      if (error) throw error
      workflowEvent.onDispatch()
      run = { driver: queuedTurn.host ?? "vercel", id: queuedTurn.id, metadata: { mode: "queue" }, payload, status: "queued" }
    }
    else {
      const [error, started] = await workflowRuntimeState.runWithWorkflowRuntimeEvent(workflowEvent, () => handle.start(
        payload,
        workflowRunId ? { id: workflowRunId } : {},
      ))
      if (error) throw error
      // SAFETY: The started workflow run produces AgentWorkflowOutput<TOutput> for this handle.
      run = started as AgentWorkflowRun<AgentWorkflowOutput<TOutput>>
    }
  }
  catch (error) {
    const status = invocationFailureWasCancelled(error, input.abortSignal) || invocationFailureWasCancelled(error, replayJournal?.abortSignal) ? "cancelled" : "failed"
    await activity?.update(status, error)
    const ambiguous = Boolean(replayJournal && (workflowConfig && workflowConfig.driver) === "vercel" && inputHandedOff)
      || isAmbiguousAgentWorkflowStartFailure(error)
    const failedRunId = queuedTurn
      ? queuedTurn.payload.run?.runId ?? queuedTurn.id
      : !options.fresh && context.run?.runId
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
    ? await replayJournal.confirmWorkflowDispatch({ name: workflowName, provider: run.driver, id: run.id })
    : true
  if (replayJournal && run.driver !== "vercel" && !dispatchConfirmed) {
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
  let invocationJournal: AgentInvocationJournal<TRuntimeConfig> | undefined
  const queued = Boolean(queuedTurn)
  if (hasAgentDefinition(agent) && agent.invocations && (run.driver !== "vercel" || replayJournal || queued)) {
    const snapshot = agentInvocationSnapshotFromWorkflow(run)
    if (!queued && (!snapshot || (snapshot.status !== "cancelled" && snapshot.status !== "completed" && snapshot.status !== "failed"))) {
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
    if (queued) started.queuedTurnJournal = agent.invocations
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
      // SAFETY: resolveAgentForRun accepts the synthetic workspace agent definition across erased generics.
      const adapter = await resolveAgentForRun<TRuntimeConfig, CALL_OPTIONS>(definition as never, context)
      // SAFETY: createAgentInvocationContext accepts the synthetic workspace definition and context across erased generics.
      const invocationContext = await createAgentInvocationContext(definition as never, context as never, context.input, "run", undefined, undefined, undefined, executionBudget)
      // SAFETY: adapter.generate accepts the normalized adapter run context for this synthetic workspace run.
      const result = await adapter.generate(toAgentAdapterRunContext(invocationContext) as never)
      const textOutput = typeof result === "object" && result && "text" in result && typeof result.text === "string"
        ? result.text
        : undefined
      if (textOutput !== undefined && result && typeof result === "object") {
        const eagerStreams: AsyncIterable<unknown>[] = []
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
        return isReadableStreamWithReader(output)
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
          const preserved = isReadableStreamWithReader(stream)
            ? toReadableAsyncIterableStream(wrapped)
            : wrapped
          preservedStreams.set(stream, preserved)
          return preserved
        }
        const descriptors: PropertyDescriptorMap = {}
        let hasStreamSurface = false
        let unresolvedLazyStreamSurfaces = 0
        try {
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
            const toUIMessageStream = asUIMessageStreamMethod(output)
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
  // SAFETY: Workspace agent options widen TRuntimeConfig to AgentRuntimeConfig for workspace definition extraction.
  const workspaceOptions = asUnknownBoundary(options) as WorkspaceAgentOptions<AgentRuntimeConfig, Name>
  const workspaceDefinition = workspaceDefinitionFromOptions(workspaceOptions)
  if (Array.isArray(options.capabilities)) {
    validateAgentCapabilityComposition(options.capabilities, {
      driverKind: normalizeAgentDriver(options).kind,
      hasWorkspace: true,
      workspaceMode: workspaceModeFromOptions(workspaceOptions),
    })
  }
  // SAFETY: defineBaseAgent constructs the base Agent definition that is augmented with workspace properties below.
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

// SAFETY: defineAgentDefinition implements all overloads of DefineAgent via runtime option dispatch.
const defineAgentDefinition: DefineAgent = ((options: unknown) => {
  // SAFETY: The layer owner only supplies settings from an existing Agent Definition.
  const configured = createConfiguredAgentDefinition(options, settings => defineAgentDefinition(settings as never))
  if (configured) return configured
  if (isRuntimeRecord(options) && Array.isArray(options.channels)) {
    options = { ...options, channels: normalizeAgentChannels(options.channels) }
  }
  // SAFETY: resolveAgentLayerOptions returns merged plain AgentSettings for this definition.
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
    // SAFETY: Normalized non-workspace AgentSettings satisfy defineBaseAgent's options contract.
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
  const settings = asAgentSettingsCarrier(agent)?.__vitehubAgentSettings
  if (!settings) return agent
  const driver = normalizeAgentDriver(settings)
  if (driver.kind === "run" || driver.kind === "ask" || driver.kind === "external") return agent
  const workspaceOptions = (agent as AgentDefinition & {
    __vitehubWorkspaceAgentOptions?: { workspace?: unknown }
  }).__vitehubWorkspaceAgentOptions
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
  if (template ? template.content !== undefined : configured !== undefined || (settings.workspace && driver.kind !== "provider")) return agent
  const resolvedInstructions = template ? { ...template, content: instructions } : instructions
  // SAFETY: Extending agent with default instructions preserves its Agent type contract.
  const definition = defineAgent({
    extends: agent,
    name: settings.name,
    driver: { instructions: resolvedInstructions },
  } as never) as Agent
  return withAgentDefinitionDecorations(agent, definition)
}

function withAgentDefinitionDecorations<Agent>(agent: Agent, definition: Agent, options: { ownDriver?: boolean } = {}): Agent {
  const agentObject = asAgentObjectKey(agent)
  const definitionObject = asAgentObjectKey(definition)
  const decorations = Object.getOwnPropertyDescriptors(agentObject)
  Reflect.deleteProperty(decorations, agentLayerMetadata)
  delete decorations.__vitehubAgentSettings
  delete decorations.__vitehubWorkspaceAgentOptions
  if (decorations.__vitehubWorkspaceAgent) delete decorations.sources
  const originalRun: unknown = decorations.run?.value
  if (typeof originalRun === "function" && syntheticWorkspaceRun in originalRun) delete decorations.run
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
  // SAFETY: Base definitions store their original resolve reference under baseAgentDefinitionResolve.
  const baseResolveHolder = agent as AgentDefinition & { [baseAgentDefinitionResolve]?: unknown }
  if (baseResolveHolder.resolve === baseResolveHolder[baseAgentDefinitionResolve]) {
    delete decorations.resolve
  }
  Object.setPrototypeOf(definitionObject, Object.getPrototypeOf(agentObject))
  Object.defineProperties(definitionObject, decorations)
  Object.defineProperty(definition, agentDefinitionSourceSymbol, { configurable: true, value: agent })
  return definition
}

function agentForInvocationChannel<Agent extends { channels?: unknown }>(
  agent: Agent,
  context: Pick<AgentRuntimeContext, "run">,
  input: Pick<AgentRunInput, "context">,
): Agent {
  if (!agent.channels) return agent
  // SAFETY: Normalized Agent definitions expose channels as AgentChannels<AgentRuntimeConfig>.
  const channelDriver = activeAgentChannel(agent.channels as AgentChannels<AgentRuntimeConfig>, createAgentInvocationContextStore(input.context), context.run)?.channel.driver
  return channelDriver ? agentForChannelDriver(agent, channelDriver) : agent
}

const channelDriverAgents = new WeakMap<object, WeakMap<object, unknown>>()
setChannelDriverAgentDeriver(agentForChannelDriver)

function agentForChannelDriver<Agent>(agent: Agent, channelDriver: AgentDriver): Agent {
  const source = asAgentObjectKey(agent)
  let derivedByDriver = channelDriverAgents.get(source)
  if (!derivedByDriver) channelDriverAgents.set(source, derivedByDriver = new WeakMap())
  const cached = derivedByDriver.get(channelDriver)
  if (cached) return cached as Agent
  const settingsCarrier = asAgentSettingsCarrier(agent)
  const workspaceOptions = settingsCarrier?.__vitehubWorkspaceAgentOptions
  const settings = workspaceOptions ?? settingsCarrier?.__vitehubAgentSettings
  if (!settings) return agent
  const driver = mergeAgentChannelDriver(settings.driver, channelDriver)
  const channels = normalizeAgentChannels(settings.channels)
  const options = { ...settings, channels, driver }
  // SAFETY: Rebuilding the definition with a merged channel driver preserves the Agent type contract.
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
    // SAFETY: agent.resolve accepts the caller's TContext across erased runtime-config generics.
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
    // SAFETY: Base Agent definitions expose the internal baseAgentResolve hook before capability tool wrapping.
    const resolver = (agent as AgentDefinitionWithBaseResolve<TRuntimeConfig, CALL_OPTIONS>)[baseAgentResolve]
    if (resolver) return await resolver(context)
  }
  // SAFETY: Fallback resolveAgent produces an adapter matching this run's CALL_OPTIONS.
  return await resolveAgent(agent, context) as AgentAdapter<CALL_OPTIONS>
}

/** Load an Agent Definition from the generated registry by its discovered name. */
export async function loadAgent<TContext extends AgentRuntimeContext>(
  name: string,
  // SAFETY: The default generated agentRegistry stores modules compatible with the requested TContext.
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
  const toolResults = new AgentToolResults()
  const toolStepReporter: NonNullable<AgentRuntimeContext<TRuntimeConfig>["toolStepReporter"]> = async (step) => {
    if (step.toolResults?.length) {
      for (const result of step.toolResults) toolResults.report(result)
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
  // SAFETY: Agent definitions carry internal baseAgent symbols from defineBaseAgent.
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
  let initialTelemetryConfiguration: AgentTelemetryConfiguration | undefined
  let telemetryConfigurationCommitted = false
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
    const colocatedSkills = internalDefinition?.[colocatedAgentSkillsSymbol]
    invocationContext.set(colocatedAgentSkillsContextKey, colocatedSkills, { overwrite: true })
    invoker = await resolveAgentInvoker(
      definition?.invoker,
      callbackContext,
      invocationContext,
      input,
      context.run,
    )
    const authUserId = agentInvokerAuthUserId(invoker)
    if (authUserId) await invocationJournal?.setAuthUserId(authUserId)
    if (context.run && invocationContext.get("agent.trigger")?.id === "chat.message") {
      const run = resolveChatMessageRunMetadata(context.run, invoker, input.messages || [])
      await invocationJournal?.setAnnotations(run.annotations)
      context = { ...context, run }
    }
    // SAFETY: Workspace Agent definitions expose __vitehubWorkspaceAgentOptions alongside AgentDefinition fields.
    const workspaceDefinition = definition as Partial<WorkspaceAgentDefinition<TRuntimeConfig>> | undefined
    // SAFETY: __vitehubWorkspaceAgentOptions widens TRuntimeConfig to AgentRuntimeConfig for workspace resolution.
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
    // SAFETY: Normalized capability definitions preserve this Agent's TRuntimeConfig parameter.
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
    const workspaceModule = workspaceName ? await import("@vite-hub/workspace/internal/workspace") : undefined
    const baseWorkspace = workspaceName && workspaceModule
      ? workspaceMode === "write"
        ? workspaceModule.useWorkspaceFacade(workspaceName, workspaceUseOptions ? { ...workspaceUseOptions, mode: "write" } : { mode: "write" })
        : workspaceUseOptions ? workspaceModule.useWorkspaceFacade(workspaceName, { ...workspaceUseOptions, mode: "read" }) : workspaceModule.useWorkspaceFacade(workspaceName)
      : undefined
    const workspace = baseWorkspace
    const capabilityOptions = resolvedCapabilityDefinitions.length
      // SAFETY: Capability resolution accepts Agent hooks across erased generic parameters.
      ? { capabilities: resolvedCapabilityDefinitions, hooks: definition?.hooks as never }
      : undefined
    // SAFETY: baseAgentModel stores the model resolver parameterized by this Agent's TRuntimeConfig.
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
    if (failureTelemetry.length || invocationJournal) {
      initialTelemetryConfiguration = {
        agent: definition?.name ? { name: definition.name } : {},
        capabilities: resolvedCapabilityDefinitions.map(capability => ({
          id: capability.id,
          ...(capability.inspection ? { inspection: capability.inspection } : {}),
        })),
        driver: { kind: driverKind },
        runtime: { name: runtimeContext.runtime },
      }
      markAgentTelemetryConfiguration(invocationContext)
    }
    if (invocationJournal) {
      const journalTraceLog = invocationJournal.context.traceLog
      const journalKeepsInspection = invocationJournal.configuration === "content" || Boolean(journalTraceLog
        && agentInvocationJournalContentTraceLogSymbol in journalTraceLog)
      if (journalKeepsInspection && runtimeContext.capabilities?.console && invocationJournal.agentName) {
        invocationContext.set(agentInspectedInvocationContextKey, { agentName: invocationJournal.agentName, runId: invocationJournal.context.run?.runId }, { overwrite: true })
      }
      const traceConfiguration = async () => {
        if (capabilityPreparationPending) return
        const configuration = getAgentTelemetryConfiguration(invocationContext)?.value
        if (!configuration) return
        const persistedConfiguration = journalKeepsInspection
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
    const preflightReadiness = resolvedCapabilityDefinitions.some(capability => capability.prepare) && !internalDefinition?.[baseAgentIntercept]
    const readiness = preflightReadiness
      ? await resolveReadiness()
      : undefined
    if (readiness?.readiness === "unavailable" && !readiness.stale) {
      throw readProviderStatusError(readiness) ?? agentDiagnostics.AGENT_R0726({ message: readiness.reason || "The provider is unavailable." })
    }
    // SAFETY: resolveAgentCapabilities erases workspace facade generics at the capability runtime boundary.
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
      // SAFETY: Capability resolution accepts agentModel across erased runtime-config generics.
      model: agentModel as never,
      resolveCapabilityCli,
      trackInputData: internalDefinition?.[baseAgentData] !== undefined,
      workspaceDefinition: resolvedWorkspaceDefinition,
    })
    const knownUnavailable = (capabilities: Awaited<typeof preparingCapabilities>) => resolveReadiness().then(status => {
      if (status?.readiness === "unavailable" && !status.stale) {
        const error = readProviderStatusError(status) ?? agentDiagnostics.AGENT_R0726({ message: status.reason || "The provider is unavailable." })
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
    if (!capabilities.response && !intercept) await knownUnavailable(capabilities)
    const inputHook = definition?.hooks?.["agent:input"]
    let intercepted: { value: unknown } | undefined
    if ((inputHook || intercept) && !capabilities.response) {
      const observedHooks = asObservedHooks(definition?.hooks)
      const hookContext = () => ({
        ...callbackContext,
        context: invocationContext,
        // SAFETY: Input hook receives the capability-resolved input with the caller's CALL_OPTIONS generic.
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
    const tools = transformedTools && Object.keys(transformedTools).length
      ? prepareAgentTools(transformedTools, { normalizeSchema: withAgentToolJsonSchema, reportToolStep: toolStepReporter })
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
      // SAFETY: activeWorkspace is defined when resolving workspace default instructions.
      ? await resolveWorkspaceAgentDefaultInstructions(workspaceOptions, activeWorkspace as ReadonlyWorkspaceFacade)
      : undefined
    const channelInstructions = resolveChatMessageContextInstructions(invocationContext, invoker, capabilities.messages)
    const literal = capabilities.registries.instructions.join("\n\n")
    const instructions = [workspaceInstructions, literal || undefined, channelInstructions].filter(value => value !== undefined).join("\n\n") || undefined
    const workspaceInstructionBindings = activeWorkspaceDefinition
      // SAFETY: activeWorkspace conforms to ReadonlyWorkspaceFacade when present for instruction bindings.
      ? await resolveWorkspaceInstructionBindings(activeWorkspaceDefinition, activeWorkspace as ReadonlyWorkspaceFacade | undefined)
      : undefined

    if (capabilities.registries.telemetry.length || invocationJournal) {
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
      const settings = asAgentSettingsCarrier(definition)?.__vitehubAgentSettings
      const configuredDriver = settings ? normalizeAgentDriver(settings) : undefined
      const toolOwners = new Map(capabilities.driverContributions
        .filter(contribution => contribution.kind === "Capability tools")
        .flatMap(contribution => (contribution.names || []).map(name => [name, contribution.capabilityId] as const)))
      const inspectedTools = inspectAgentTools(tools)?.map(tool => ({
        ...tool,
        ...(toolOwners.has(transformed.originalNames.get(tool.name) ?? tool.name) ? { capabilityId: toolOwners.get(transformed.originalNames.get(tool.name) ?? tool.name) } : {}),
      }))
      const workspaceRevision = activeWorkspace && driverKind !== "provider"
        ? await observeAgentWorkspaceRevision(activeWorkspace)
        : undefined
      telemetryConfigurationCommitted = true
      await setAgentTelemetryConfiguration(invocationContext, {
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
    }
    else if (initialTelemetryConfiguration) {
      telemetryConfigurationCommitted = true
      await setAgentTelemetryConfiguration(invocationContext, initialTelemetryConfiguration)
    }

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
      reserveQuota: capabilities.registries.reserveQuota && quotaAdmission(invocationContext, capabilities.registries.reserveQuota),
      // SAFETY: assigned below only when startup must wait for quota admission.
      startAfterQuota: undefined as (() => Promise<void>) | undefined,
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
      // SAFETY: agent:error hook is type-erased across generic runtime config and call options.
      errorHook: definition?.hooks?.["agent:error"] as never,
      // SAFETY: agent:finish hook is type-erased across generic runtime config and call options.
      finishHook: definition?.hooks?.["agent:finish"] as never,
      hasCapabilityCleanup: capabilities.hasCloseCallbacks,
      handledResponse: capabilities.response,
      hooks: asObservedHooks(definition?.hooks),
      intercepted,
      // SAFETY: Invocation context stores the capability-resolved input with the caller's CALL_OPTIONS generic.
      input: capabilities.input as AgentRunInput<CALL_OPTIONS>,
      instructions,
      instructionParts: literal ? { template: [workspaceInstructions, channelInstructions].filter(Boolean).join("\n\n"), literal } : undefined,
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
      // SAFETY: startTask is assigned a Promise<void> once the invocation starts running.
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
      const start = () => startInvocationCapabilities(invocation, startCapabilities)
      if (invocation.reserveQuota) invocation.startAfterQuota = start
      else await start()
    }
    return invocation
  }
  catch (error) {
    if (initialTelemetryConfiguration && !telemetryConfigurationCommitted) {
      telemetryConfigurationCommitted = true
      await setAgentTelemetryConfiguration(invocationContext, initialTelemetryConfiguration)
    }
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
    ? asAgentDefinitionBoundary<TRuntimeConfig, CALL_OPTIONS, TOutput>(agent)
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
    if (invocationJournal?.stepLog) adapterContext.stepLog = invocationJournal.stepLog
    await invocationJournal?.watchCancellation(invocationCancellationDriver(definition))
    invocation.input.abortSignal?.throwIfAborted()
    if (invocationJournal && !invocationJournal.reusedTerminal && !invocationJournal.dispatchAllowed()) {
      throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the Invocation running state" })
    }
    if (invocationJournal && !invocationJournal.reusedTerminal && !invocationJournal.driverStarted()) {
      throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the Invocation running state" })
    }
    if (invocation.reserveQuota) {
      invocation.settleQuota = await invocation.reserveQuota()
      await invocation.startAfterQuota?.()
    }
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
      // SAFETY: adapter.stream accepts the normalized adapter run context across erased generics.
      result = await runInAgentInvocationScope(scope, () => stream(adapterContext as never))
    }
    else {
      const generate = adapter!.generate.bind(adapter)
      // SAFETY: adapter.generate accepts the normalized adapter run context across erased generics.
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
          invocation.pendingReminderUsage = hasRecordedDriverUsage(invocation.context) ? undefined : await resolveAgentUsageRecord(result)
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
          if (!isSettledAgentResult(result)) break
          if (!hasRecordedDriverUsage(invocation.context)) result = await includeReminderUsage(invocation.pendingReminderUsage, result)
          invocation.pendingReminderUsage = undefined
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
        let firstReminder = true
        let reminderResultSettled = false
        while (firstReminder || reminderResultSettled || isSettledAgentResult(nextResult)) {
          const reminder = provider.next(invocation.context)
          if (!reminder) break
          firstReminder = false
          reminderResultSettled = false
          if (invocation.pendingReminderUsage && !hasRecordedDriverUsage(invocation.context)) nextResult = await includeReminderUsage(invocation.pendingReminderUsage, nextResult)
          invocation.pendingReminderUsage = hasRecordedDriverUsage(invocation.context) ? undefined : await resolveAgentUsageRecord(nextResult)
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
          if (!hasRecordedDriverUsage(invocation.context)) nextResult = await includeReminderUsage(invocation.pendingReminderUsage, nextResult)
          invocation.pendingReminderUsage = undefined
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
    let observed: AgentUsageRecord | undefined
    const observe = (record: AgentUsageRecord) => { observed = record }
    let stream: AsyncIterable<unknown> | undefined
    if (isAsyncIterable(value)) {
      stream = custom ? value : streamAgentOutputToEvents(value, observe)
    }
    else if (hasTraceableStreamResult(value)) stream = streamAgentOutputToEvents(value, observe)
    else {
      const normalized = normalizeUIMessageStreamResponse(value)
      if (normalized) stream = toReadableAsyncIterableStream(uiMessageStreamFromResponse(normalized))
    }
    if (!stream) return
    const streamed = withStreamedResult(stream, value, undefined, context.toolResults, context.tools, observe)
    try {
      for await (const chunk of streamed.stream) {
        if (isRuntimeRecord(chunk) && chunk.type === "error" && !chunk.recoverable) throw agentDiagnostics.AGENT_R0438({ message: String(chunk.error) })
      }
    }
    catch (error) {
      const previous = context.pendingReminderUsage
      if (observed && !hasRecordedDriverUsage(context.context)) context.pendingReminderUsage = previous ? { calls: [previous, observed] } : observed
      throw error
    }
    const finished = await streamed.finishResult(value)
    return { result: isAsyncIterable(finished) ? { ...finished } : finished }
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
      result = selectFinalChannelOutput(result, text)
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
        // SAFETY: The enclosing branch guarantees result is an AsyncIterable before buffering for renderers.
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
          || invocation.settleQuota
          || (hasFinishConsumer(invocation)
            && rendered !== rawDriverResult
            && (rawDriverHasDeferredUsage || isUIMessageStreamResult(rendered)))
          || (invocation.finishHook
            && !invocation.finishDeliveryEffectProviders.length
            && !invocation.finishExtensionProviders.length
            && rendered === rawDriverResult)
          || invocation.finishExtensionProviders.some(provider => provider.eager))
        && shouldHoldInvocationOutput()
      const renderedObject = typeof rendered === "object" && rendered !== null ? rendered : undefined
      if (shouldPreserveStreamResult || (options.renderOutput
        && !invocation.output
        && invocation.context.get(responseTitleFallbackContextKey) === true
        && rendered !== result
        && renderedObject !== undefined
        && (("stream" in renderedObject && isAsyncIterable(renderedObject.stream))
          || ("fullStream" in renderedObject && isAsyncIterable(renderedObject.fullStream))
          || isUIMessageStreamResult(rendered))
        && shouldHoldInvocationOutput())) {
        const renderedTarget = asAgentObjectKey(rendered)
        let textStreamDescriptor: PropertyDescriptor | undefined
        for (let owner: object | null = renderedTarget; owner && !textStreamDescriptor; owner = Object.getPrototypeOf(owner))
          textStreamDescriptor = Object.getOwnPropertyDescriptor(owner, "textStream")
        const hasPrimaryStreamProperty = (["stream", "fullStream"] as const).some((property) => {
          let descriptor: PropertyDescriptor | undefined
          for (let owner: object | null = renderedTarget; owner && !descriptor; owner = Object.getPrototypeOf(owner))
            descriptor = Object.getOwnPropertyDescriptor(owner, property)
          return descriptor !== undefined && ("get" in descriptor || isAsyncIterable(descriptor.value))
        })
        if (isUIMessageStreamResult(rendered)
          && !hasPrimaryStreamProperty
          && !textStreamDescriptor) {
          const toUIMessageStream = asUIMessageStreamMethod(rendered)
          let finishTask: Promise<void> | undefined
          let filteredText = false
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
              const finishResult = await resultWithStreamedTextAndUsage(preserved, streamedText, streamedUsageRecord, resolvedDriverUsageRecord, resolveUsage, filteredText)
              const finishUsageRecord = finishResult && typeof finishResult === "object"
                // SAFETY: Stream finish results attach normalized usage metadata under usageRecord.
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
                  const normalizedStream = normalizeUiMessageStream(toReadableAsyncIterableStream(source.stream), {
                    onChunk(chunk) { if (isNonAssistantText(chunk)) filteredText = true },
                  })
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
                        const reported = usageRecordFromStreamChunk(chunk, rendered)
                        if (reported) streamedUsageRecord = streamUsageAfterChunk(chunk, streamedUsageRecord, reported)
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
          for (const property of ["stream", "fullStream"] as const) {
            let descriptor: PropertyDescriptor | undefined
            for (let owner: object | null = renderedTarget; owner && !descriptor; owner = Object.getPrototypeOf(owner))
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
        let activeUsage: AgentUsageRecord | undefined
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
            await finishStreamAgentInvocation(invocation, lifecycle, preserved, { ...finishOutcomeFromCleanup(outcome), usage: activeUsage }, runFailureMessage, outputExtensions)
          })()
          void finishTask.catch(() => {})
        }
        const preserveStream = (renderedStream: AsyncIterable<unknown>) => {
          const existing = preservedStreams.get(renderedStream)
          if (existing) return existing
          const source = preservedSource(renderedStream)
          const enrichedStream = withEagerStreamUsageExtensions(source.stream, invocation, rendered)
          const streamed = withStreamedResult(enrichedStream, rendered, driverUsageFallback, invocation.toolResults, invocation.tools, (usage) => { activeUsage = usage })
          const tracedStream = maybeTraceUnknownStream(streamed.stream, invocation)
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
          const preservedStream = typeof renderedStream === "object" && renderedStream !== null && "pipeThrough" in renderedStream && typeof renderedStream.pipeThrough === "function"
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
              catch {
                // Stream may already be closed or locked during error cleanup.
              }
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
          const toUIMessageStream = asUIMessageStreamMethod(rendered)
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
                  : withStreamedResult(enrichedStream, rendered, driverUsageFallback, invocation.toolResults, invocation.tools, (usage) => { activeUsage = usage })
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
        preserved = resultWithPreservedProperties(renderedTarget, descriptors)
        if (!streamProperties.length && !lazyPrimaryDescriptors.size && !textStreamDescriptor && !isUIMessageStreamResult(rendered)) {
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
            wrapStream: (stream: AsyncIterable<unknown>) => maybeTraceUnknownStream(stream, invocation),
          }
        : {}),
    })
    if (!customRun && !invocation.output && isRuntimeRecord(finalized)) renderedAgentRunResult(finalized)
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
          const toUIMessageStream = asUIMessageStreamMethod(rendered)
          try {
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
      let filteredText = false
      const finishUiMessageStream = async (outcome: CapabilityCleanupOutcome, streamedText?: string, streamedUsageRecord?: AgentUsageRecord) => {
        const reason = outcome.failed ? outcome.error : outcome.reason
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
        const finishResult = await resultWithStreamedTextAndUsage(rendered, streamedText || "", streamedUsageRecord, resolvedDriverUsageRecord, resolveUsage, filteredText)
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
      finalizationOptions.onNormalizedChunk = (chunk) => {
        if (isNonAssistantText(chunk)) filteredText = true
        collectToolResult?.(chunk)
      }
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
    let bufferedUsage: AgentUsageRecord | undefined
    const stream = customRun && !isStreamResult
      // SAFETY: Custom driver.run stream outputs yield normalized StreamEvent values directly.
      ? rendered as AsyncIterable<StreamEvent>
      : streamAgentOutputToEvents(isStreamResult ? streamResult : rendered, record => { bufferedUsage = record })
    const shouldWrapOutput = shouldHoldInvocationOutput()
    const source = shouldWrapOutput ? cancellableAsyncIterableSource(stream) : undefined
    const streamed = withStreamedResult(withEagerStreamUsageExtensions(source?.stream ?? stream, invocation, rendered), rendered, driverUsageFallback, invocation.toolResults, invocation.tools)
    const tracedStream = maybeTraceUnknownStream(streamed.stream, invocation)
    const value = shouldWrapOutput
      // SAFETY: withCapabilityCleanup preserves the AsyncIterable<StreamEvent> element type of tracedStream.
      ? withCapabilityCleanup(tracedStream, async (outcome) => {
          const cancellations = await Promise.allSettled([...eagerStreamSources.values()].map(({ cancel }) => cancel(outcome.failed ? outcome.error : undefined)))
          const rejected = cancellations.find((result): result is PromiseRejectedResult => result.status === "rejected")
          if (rejected) outcome = { error: rejected.reason, failed: true }
          const finishResult = await streamed.finishResult(rendered, !outcome.failed && outcome.completed === true, bufferedUsage)
          const finishUsageRecord = streamed.finishUsage() ?? bufferedUsage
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
                : { ...finishOutcome, usage: finishUsageRecord },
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
                { ...finishOutcome, usage, usageResolved: true },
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
      ? { wrapStream: (stream: AsyncIterable<unknown>) => maybeTraceUnknownStream(stream, invocation) }
      : {}),
  })
}

function invocationCancellationDriver(definition: unknown): AgentInvocationCancellationDriver {
  // SAFETY: Agent definition normalization stores the Driver kind and normalized Driver under these internal symbols.
  const internal = definition as { [baseAgentDriver]?: unknown, [baseAgentDriverKind]?: AgentDriverKind } | undefined
  const driver = internal?.[baseAgentDriver]
  const provider = isRuntimeRecord(driver) && typeof driver.provider === "string" ? driver.provider : undefined
  const kind = internal?.[baseAgentDriverKind] ?? "model"
  const cancellationDriver: { kind: "ask" | "model" | "provider" | "run", provider?: string } = { kind: kind === "external" ? "run" : kind }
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
  context = withForgeAccess(agent.channels, context)
  const definition = hasAgentDefinition(agent) ? asAgentObjectKey(agent) : undefined
  const sharedChat = Reflect.get(context, sharedChatInvocation) === true
  const exclusive = sharedChat || isExclusiveAgentRuntimeContext(context)
  // SAFETY: Only the trusted Workflow worker installs this private claim token.
  const inheritedClaim = (context as AgentRuntimeContext & { [inheritedAgentInvocationClaim]?: string })[inheritedAgentInvocationClaim]
  // SAFETY: The webhook queue installs this private attempt metadata on its runtime context.
  const queuedAttempt = (context as AgentRuntimeContext & { [queuedAgentInvocation]?: { reopenFailed: boolean, retryPending: boolean } })[queuedAgentInvocation]
  const retryChannelItemFailure = (context as RetryableChannelItemContext)[channelItemRetryFailure]
  // SAFETY: Only the Chat route installs this private value, on the context of an inline turn.
  const chatTurn = (context as InlineChatTurnContext)[inlineChatTurn]
  // SAFETY: Only the Agent Workflow handler installs this private boolean marker.
  const workflowAttempt = (context as AgentRuntimeContext & { [agentWorkflowExecutionContextKey]?: boolean })[agentWorkflowExecutionContextKey] === true
  // SAFETY: hasAgentDefinition validated the object before this internal contract assertion.
  const typedDefinition = definition as AgentDefinition<TRuntimeConfig> | undefined
  let activity = exclusive || inheritedClaim ? undefined : createActiveAgentActivity(typedDefinition, context)
  await activity?.update("queued")
  let invocationJournal: AgentInvocationJournal<TRuntimeConfig> | undefined
  // SAFETY: Workflow replay attaches the reserved runId string under agentInvocationRunId on context.
  const boundRunId = (context as AgentRuntimeContext & { [agentInvocationRunId]?: string })[agentInvocationRunId]
  // SAFETY: Inline Channel replay attaches the already-claimed reservation journal on the runtime context.
  const reservedJournal = !workflowAttempt && !sharedChat && !queuedAttempt && !boundRunId
    ? (context as AgentRuntimeContext & ReservedChannelItemContext<TRuntimeConfig>)[reservedAgentInvocationJournal]
    : undefined
  const reusableReservation = reservedJournal && typedDefinition
    && reservedJournal.invocations === typedDefinition.invocations
    && reservedJournal.journal.agentName === agentInvocationName(typedDefinition, context)
    && reservedJournal.journal.claimStatus === "owned"
    ? reservedJournal.journal
    : undefined
  try {
    if (reusableReservation) {
      invocationJournal = reusableReservation
      const confirmPending = Reflect.get(invocationJournal, confirmPendingOnRunningSymbol)
      if (typeof confirmPending === "function") confirmPending.call(invocationJournal)
    }
    else {
      invocationJournal = typedDefinition
        ? await bindAgentInvocations(typedDefinition.invocations, {
          ...context,
          ...(exclusive ? { run: { ...context.run, runId: context.run?.runId || createTraceId(), annotations: pendingAgentInvocationAnnotations(context.run?.annotations) } } : {}),
          ...(boundRunId ? { run: { ...context.run, runId: boundRunId } } : {}),
        }, {
          agentName: agentInvocationName(typedDefinition, context),
          cancellationDriver: invocationCancellationDriver(typedDefinition),
          executionMode: workflowAttempt ? "workflow" : "inline",
          ...(workflowAttempt || sharedChat ? { driverAtMostOnce: true } : {}),
          ...(exclusive || inheritedClaim ? { enforcement: "strict" } : {}),
          ...(inheritedClaim ? { replaceClaimToken: inheritedClaim } : {}),
          ...(queuedAttempt ? { reopenFailed: queuedAttempt.reopenFailed, retryPending: queuedAttempt.retryPending } : {}),
          ...(retryChannelItemFailure ? { retryPending: retryChannelItemFailure } : {}),
          ...(chatTurn ? { inlineChatTurn: chatTurn } : {}),
        })
        : undefined
    }
    if (sharedChat && invocationJournal?.reusedTerminal) throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
    if (workflowAttempt && invocationJournal?.reusedTerminal) {
      const record = await typedDefinition?.invocations?.getSummary(invocationJournal.id)
      if (record?.status === "completed") {
        await activity?.update("completed")
        return {}
      }
      throw Object.assign(agentDiagnostics.AGENT_INVOCATION_DRIVER_INTERRUPTED({ id: invocationJournal.id }), { isRetryable: false as const })
    }
    if (invocationJournal?.driverInterrupted && (invocationJournal.claimStatus === "owned" || !(exclusive || inheritedClaim))
      && (Reflect.get(context, agentWorkflowLastAttemptContextKey) === true || (definition && baseAgentDriverKind in definition && definition[baseAgentDriverKind] !== "model") || !await invocationJournal.resumeInterruptedDriver())) {
      const error = Object.assign(agentDiagnostics.AGENT_INVOCATION_DRIVER_INTERRUPTED({ id: invocationJournal.id }), { isRetryable: false as const })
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
    context = reusableReservation
      ? {
          ...context,
          run: { ...context.run, runId: invocationJournal.context.run?.runId ?? context.run?.runId ?? invocationJournal.id },
          trace: context.trace || invocationJournal.context.trace,
          traceLog: invocationJournal.context.traceLog,
        }
      : invocationJournal.context
    const callerAbortSignal = agentInvocationCallerAbortSignal(input)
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
        asAgentDefinitionBoundary<TRuntimeConfig, CALL_OPTIONS, TOutput>(agent),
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
        await finishPreparedInvocationFailure(preparedInvocation, error, workflowAttempt)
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
  // SAFETY: executeAgentInvocation returns the validated TOutput (or handled Response) in run mode.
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
): AgentInvocationController<TOutput | AgentRunResult | Response, CALL_OPTIONS> {
  const { activity, handle, invocationJournal, queuedTurnJournal, run, settled } = started
  // SAFETY: The Agent workflow returns its output as `TOutput`. The run view types it as the JSON value of it.
  const snapshotOf = (found: AgentWorkflowRun<unknown>) => agentInvocationSnapshotFromWorkflow(found) as AgentInvocationSnapshot<TOutput> | undefined
  const reconcileJournal = async (snapshot: AgentInvocationSnapshot<TOutput | AgentRunResult> | undefined) => {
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
  const journalSnapshot = async () => {
    const record = invocationJournal && await queuedTurnJournal?.get(invocationJournal.id, { observationNames: ["agent.invocation.finish"] })
    return record && agentInvocationSnapshotFromJournal(run.id, record)
  }
  const controllerOptions: BackedAgentInvocationOptions<TOutput | AgentRunResult | Response> = {
    cancel: async () => {
      if (queuedTurnJournal && invocationJournal) {
        await queuedTurnJournal.cancel(invocationJournal.id)
        return await reconcileJournal(await journalSnapshot())
      }
      const [error, cancelled] = await handle.cancel(run.id)
      if (error) throw error
      const snapshot = snapshotOf(cancelled)
      return await reconcileJournal(snapshot)
    },
    errorOutcome: workflowOperationOutcome,
    id: run.id,
    inspect: async () => {
      if (queuedTurnJournal) return await reconcileJournal(await journalSnapshot())
      const [error, found] = await handle.get(run.id)
      if (error) throw error
      return await reconcileJournal(snapshotOf(found))
    },
    result: Promise.resolve(run),
  }
  if (settled) controllerOptions.settled = settled
  if ((settled || queuedTurnJournal) && parentAbortSignal) controllerOptions.parentAbortSignal = parentAbortSignal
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
              // SAFETY: Completed inline invocations carry their resolved TOutput or Response result.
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
    await runtime?.flushWaitUntil().catch(() => {})
    return [agentRunError(error, invocationFailureWasCancelled(error, input.abortSignal)), undefined]
  }
}

export interface AgentStepOptions extends WorkflowStepOptions {
  version?: string
  delay?: WorkflowDuration
  waitForEvent?: WorkflowWaitForEventOptions & { type: string }
}

type AgentStepResult<TOutput> = WorkflowJson<{ text: string | undefined, output: TOutput | undefined }>

/** Checkpoints the child Agent's text and output in the parent Workflow. The host owns the checkpoint. */
export function runAgentStep<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
>(
  step: WorkflowStep,
  name: string,
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options?: AgentStepOptions & { waitForEvent?: undefined },
): Promise<AgentStepResult<TOutput>>
export function runAgentStep<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
>(
  step: WorkflowStep,
  name: string,
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  options?: AgentStepOptions,
): Promise<AgentStepResult<TOutput> | null>
export async function runAgentStep<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
>(
  step: WorkflowStep,
  name: string,
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>, TOutput> & AgentDataCarrier<TData>,
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, NoInfer<TData>>,
  { delay, waitForEvent: wait, version, ...options }: AgentStepOptions = {},
): Promise<WorkflowJson<{ text: string | undefined, output: TOutput | undefined }> | null> {
  const child = agentInvocationName(agent, {})
  if (!child && !version) throw invocationDiagnostics.AGENT_WORKFLOW_CHILD_UNNAMED()
  const { abortSignal: callerSignal, ...payload } = input
  // SAFETY: The JSON clone preserves the input fields and the caller's signal stays outside the clone.
  let snapshot = cloneWorkflowJsonValue(payload) as typeof input
  const waitForEvent = wait && { ...wait }
  const identity = JSON.stringify([child, version, snapshot, delay, waitForEvent], (_key, value: unknown) =>
    isRuntimeRecord(value) && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value)
  callerSignal?.throwIfAborted()
  if (delay !== undefined) await abortable(callerSignal, "Agent delay cancelled.", () => step.sleep(`${name} delay`, delay))
  if (waitForEvent) {
    const event = await abortable(callerSignal, "Agent event wait cancelled.", () => step.waitForEvent(`${name} event`, waitForEvent))
    callerSignal?.throwIfAborted()
    if (!event) return null
    snapshot = { ...snapshot, context: { ...snapshot.context, workflowEvent: event } }
  }
  callerSignal?.throwIfAborted()
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity))
  callerSignal?.throwIfAborted()
  const fingerprint = btoa(String.fromCharCode(...new Uint8Array(hash)))
  const delivery = await step.do(`${name} delivery`, () => ({ fingerprint, key: crypto.randomUUID() }))
  if (delivery.fingerprint !== fingerprint) throw invocationDiagnostics.AGENT_WORKFLOW_CHILD_CHANGED()
  callerSignal?.throwIfAborted()
  const checkpoint = await step.do(name, { ...options, retries: options.retries ?? { limit: 0 } }, async ({ signal }) => {
    const abortSignal = callerSignal ? AbortSignal.any([signal, callerSignal]) : signal
    const context = { ...snapshot.context, workflowIdempotencyKey: delivery.key }
    const [error, result] = await runAgent<TRuntimeConfig, CALL_OPTIONS, TOutput, TData>(agent, { ...snapshot, context, abortSignal })
    if (error) throw error
    return { fingerprint, result: { text: result.text, output: result.output } }
  })
  if (checkpoint.fingerprint !== fingerprint) throw invocationDiagnostics.AGENT_WORKFLOW_CHILD_CHANGED()
  return checkpoint.result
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
  const channel = normalizeAgentChannels(agent.channels)?.[options.channelId]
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
