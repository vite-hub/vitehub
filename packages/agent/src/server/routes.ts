import { releaseReconcileRun } from "../internal/github-reconcile-branch.ts"
import { formatChannelCitationMessage, formatChannelCitationStream, formatChannelCitationText, transformChannelTextStream } from "../internal/channel-citations.ts"
import { isChannelSimulated, isSimulatedChatAdapter, simulatedChatUserId } from "../internal/channel-simulation.ts"
import { agentRecoverySweepGraceMs, startAgentRecoverySweep, type AgentRecoverySweep } from "./recovery-sweep.ts"
import { isDurableAgentState, requireAtomicAgentStateLock, type AgentStateCacheMutation, type AtomicAgentStateLockAdapter } from "../internal/state-lock.ts"
import { parseStandardSchema } from "@vite-hub/internal/http-request"
import { invariantError } from "@vite-hub/internal/invariant"
import { createExecutionContext, getViteHubErrorShape, isRuntimeDiagnostic, ViteHubError } from "@vite-hub/runtime"
import type { LeaseStore } from "@vite-hub/runtime"
import { Chat, Message, StreamingPlan, ThreadImpl, convertEmojiPlaceholders } from "chat"

import {
  portableAgentWorkflowInput,
  resolveAgentTriggerInvocation,
  startAgentInvocation,
  streamAgentTrigger,
} from "../index.ts"
import { channelDriverAgents } from "../internal/channel-driver.ts"
import { runAgentInline, runAgentWithContext, streamAgentInline } from "../internal/agent-run.ts"
import { awaitAgentInvocationResult } from "../agent-invocation.ts"
import type { AgentInvocationController } from "../agent-invocation.ts"
import { appendLatestFinalText, hasTraceableStreamResult, isAsyncIterable, streamAgentOutputToEvents } from "../agent-output.ts"
import { toAgentPublicError } from "../agent-error.ts"
import { channelAuthorityCapabilityIds, getAccessCapabilityOptions } from "../capabilities/access.ts"
import { assertChatDeliveryOptions, CHAT_FINISH_EXTENSION_CONTEXT_KEY, getChatCapabilityOptions, resolveChatErrorFallbackText } from "../chat-trigger.ts"
import {
  chatMessageHookArgs,
  chatTriggerHistoryImages,
  chatTriggerHistoryLimit,
  createChatMessageTriggerInput,
  derivedChatTriggerInvoker,
  markDerivedChatTriggerInvoker,
  resolveChatSessionBaseId,
  resolveChatSessionId,
  resolveChatTriggerHistory,
  uiMessagesToAgentMessages,
  withDriverTriggerHistoryDefaults,
} from "../chat-message-input.ts"
import { baseAgentCapabilitiesResolver, channelDeliveryFinishEffectsContextKey, normalizeCapabilities } from "../capability-runtime.ts"
import { deliveryArtifactAttachments } from "../delivery-artifacts.ts"
import { createAgentInvocationContextStore } from "../invocation-context.ts"
import { withAgentInvocationResponseOwner } from "../internal/agent-invocation-response-owner.ts"
import { sameInlineInvoker } from "../internal/inline-invoker.ts"
import { isResponse } from "../internal/response.ts"
import { agentInvocationClaimState, agentInvocationId, bindAgentInvocations, isAgentInvocations, queuedAgentInvocation, recoverInterruptedAgentInvocations, runInvocationReference } from "../invocations.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { isAgentInvocationCancellationError } from "../internal/invocation-cancellation.ts"
import { finalChannelOutputContextKey, hasOnlyPortableAgentWorkflowCapabilities, requireAgentWorkflowContextKey } from "../internal/final-channel-output.ts"
import { agentChannelHistoryHeader } from "../internal/channel-history.ts"
import { agentChannelSyncProviderHeader } from "../internal/channel-sync.ts"
import { getAgentChannelStatusDefinition } from "../internal/channel-status.ts"
import type { AgentChannelStatus } from "../internal/channel-status.ts"
import { attachmentStringBytes, isArrayBufferValue, isAttachmentBlob, isAttachmentData, isAttachmentPart, isUint8ArrayValue } from "../messages.ts"
import { agentInvokerLabel, hasResolvedAgentInvokerInput, resolveInputAgentInvoker, resolveAgentInvoker, withResolvedAgentInvokerInput } from "../invoker.ts"
import { createAgentUIMessageStreamResponse, isUIMessageStreamResponse, uiMessageStreamFromResponse } from "../stream-output.ts"
import {
  bindAgentChannelTriggerState,
  agentTriggerTask,
  isResolvedAgentTriggerHandledInvocation,
  prepareAgentTriggerInvocation,
  resolveAgentTriggerInvocation as resolveAgentTriggerInvocationWithResolvedContext,
  resolveAgentTriggers,
  resolveAgentTriggerInvocationResult,
  taskAgentIdentity,
  verifyAgentWebhookRequest,
  withRehydratedBodyDeliveryId,
  webhookSecretHeader,
} from "../trigger-runtime.ts"
import { serverVariable } from "../internal/server-variable.ts"
import {
  acquireChannelStateLock,
  admitAgentChannelStateCommit,
  createAgentChannelStateCommit,
  releaseAgentChannelStateCommit,
  settleAgentChannelStateCommit,
} from "../internal/channel-state.ts"
import type { ReplayChannelResult } from "../channel-replay.ts"
import type { ResolvedAgentTriggerInvocation } from "../trigger-runtime.ts"
import { agentHttpError, toHttpErrorResponse, withHttpStatus, type AgentHttpError } from "../http-error.ts"
import { isWorkflowRun } from "../http-response.ts"
import { messageChannelStateContextKey } from "../internal/channels.ts"
import { acceptChannelFormAnswer, channelFormsOf, registerChannelForms } from "../internal/channel-forms.ts"
import { chatMessageHeaderPartType, createChatMetadataEchoFilter, isChatReplyPartType, formatChatHeaderTime, formatChatMessageHeader, formatChatReplyLine, stripEchoedChatMessageMetadata } from "../internal/chat-message-header.ts"
import { chatFinalReplyContextKey, chatFinishDeliveryRegistrarKey, chatFinishDirectReplyTrace, chatFinishPrimaryReplyTrace } from "../internal/chat-finish-delivery.ts"
import type { ChatOmittedAttachment } from "../internal/input-attachments.ts"
import type { ChatFinalReplyMode, ChatFinishDeliveryCallback, ChatFinishDeliveryCapture, ChatFinishDeliveryRegistrar } from "../internal/chat-finish-delivery.ts"
import { createAgentChatApprovalCustody, resolveAgentChatApprovalTtl, withAgentChatApprovalGrant } from "../internal/chat-approvals.ts"
import { agentChatInvocationIdHeader, agentChatSubmissionIdHeader, defaultAgentWebhookRoute, resolveAgentRoutePath } from "../internal/routes.ts"
import { interruptedChatRetrySuffix, isChatReplyTargetId } from "../internal/chat-reply.ts"
import { requireAtomicAgentStateQueue } from "../internal/state-queue.ts"
import { isAmbiguousAgentWorkflowStartFailure } from "../internal/workflow-start.ts"
import { registerAgentWorkflowRetry } from "../internal/workflow-retry.ts"
import { loadConfiguredAgentWorkflowCapabilities, loadInstalledAgentWorkflowRuntimeStateModule } from "../internal/workflow-runtime-loaders.ts"
import { portableWorkflowCapabilityMask } from "../internal/workflow-portability.ts"
import { createResumableChatCustody } from "../internal/resumable-chat.ts"
import { hasParsedAgentMessageMeta, parsedAgentMessageMetaState, restoreParsedAgentMessageMeta, withParsedAgentMessageMeta } from "../internal/message-meta.ts"
import type { ParsedAgentMessageMetaState } from "../internal/message-meta.ts"
import { createAgentWebhookQueue, hasAgentWebhookQueue, webhookQueueStopGraceMs } from "../internal/webhook-queue.ts"
import { channelTaskDebounceKey, registerChannelTaskQueue } from "../channel-tasks.ts"
import { agentChannelOptions } from "../internal/agent-definition-options.ts"
import { bindAgentChannelTriggerQueue, bindAgentChannelWebhookState, channelHandlerTriggerName } from "../internal/channel-delivery-handlers.ts"
import type { AgentChannelQueuedDispatch } from "../internal/channel-delivery-handlers.ts"
import type { ChannelTaskQueue } from "../channel-tasks.ts"
import { agentInvocationInputSupport, sendAgentInvocationInput, sendAgentInvocationInputResult, activeAgentInvocation, registerActiveAgentInvocation } from "../internal/agent-invocation-control.ts"
import { captureAgentInboundBody } from "./request-body.ts"
import { keepStandardContext } from "../internal/webhook-request.ts"
import { sendPreparedResponse } from "@vite-hub/runtime/internal/h3"
import { channelWebhookEventTarget } from "../internal/channel-webhook-events.ts"
import {
  agentWebhookRegistrations,
  createDeclaredWebhookPathMatcher,
  createRuntimeContext,
  normalizeWebhookPath,
  resolveRuntimeWaitUntil,
  routeAgentIdentity,
  runWithRuntimeCloudflareEnv,
  webhookRegistrationPaths,
} from "./route-runtime.ts"
import type { AgentRouteRuntimeOptions, AgentWebhookRegistrationMatch, ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import { agentChannelDeliveryWorkflowStateResolver, resolveAgentChannelChatRouteHandlerOptions } from "./route-handlers.ts"
import { acknowledgeWebhookAdmission, drainDeferredWebhookAdmissions, openWebhookInbox, replayWebhookInbox, resolveWebhookAckTimeoutMs, webhookDeliveryHeader, webhookInboxId } from "./webhook-inbox.ts"
import type { WebhookInbox } from "./webhook-inbox.ts"
import {
  agentChannelDeliveryMessageIdentity,
  agentChannelDeliveryPayloadFingerprints,
  agentChannelDeliverySourceId,
  agentChannelDeliverySourceValue,
  agentChannelDeliveryTracker,
  agentChannelDeliveryWorkflowContextKey,
  bindAgentChannelDeliveryMessage,
  bindAgentChannelDeliveryPayload,
  detachAgentChannelDelivery,
  isUntrackedChannelWebhook,
  openAgentChannelDelivery,
  readAgentChannelDeliveries,
  resumeAgentChannelDelivery,
  resumeAgentChannelDeliveryMessage,
  resumeAgentChannelDeliveryPayload,
  setAgentChannelDeliveryWorkflowOwnershipResolver,
  setAgentChannelDeliveryWorkflowResolver,
  untrackedAgentChannelDelivery,
  withAgentChannelDelivery,
} from "../internal/channel-delivery.ts"

import type { AgentChatMessageTriggerInput } from "../chat-trigger.ts"
import type { UIMessageLike } from "../chat-message-input.ts"
import type {
  AgentChatStateResolver,
  AgentCapabilityDefinition,
  AgentChannelDefinition,
  AgentChannelHistory,
  AgentChannelHistoryQuery,
  AgentChannelStateBinding,
  AgentChannelDeliveryEventInput,
  AgentChannelDeliveryInspection,
  AgentChatErrorHookArgs,
  AgentChatFinishExtension,
  AgentChatMessage,
  AgentChatOptions,
  AgentChatWrapUpOptions,
  AgentDefinition,
  PublishedAgentDeliveryArtifact,
  AgentInput,
  AgentHostIdentity,
  AgentInvocationReference,
  AgentInvoker,
  AgentMessageDeliveryKind,
  AgentRunInput,
  AgentRunMetadata,
  AgentToolStepItem,
  AgentRuntimeContext,
  AgentWaitUntil,
  AgentWebhookRegistrationDefinition,
  AgentWebhookStateResolver,
  MaybePromise,
  MaybeResolvable,
  ResolvedAgentTriggerDefinition,
} from "../types.ts"

// Chat adapters can acknowledge a message and leave their typing placeholder
// visible forever when a Driver or a source provider stalls. Keep the existing
// 28-second delivery budget as the default even when an Agent does not specify
// an explicit timeout.
const defaultChatInvocationTimeoutMs = 28_000
import type { AttachmentPart, MessagePart } from "../messages.ts"
import type {
  Adapter,
  AdapterPostableMessage,
  Attachment,
  ChatConfig,
  Lock,
  Message as ChatSdkMessage,
  MessageContext,
  QueueEntry,
  StateAdapter,
  Thread,
  TranscriptsConfig,
  WebhookOptions,
} from "chat"
import type { UIMessage } from "ai"
import type { AgentWebhookQueue, AgentWebhookQueueDelivery, AgentWebhookQueueLease, AgentWebhookQueueRegistration, AgentWebhookQueueStateAdapter } from "../internal/webhook-queue.ts"
import type { AgentInvocations } from "../invocations.ts"
import type { AgentChannelDeliveryTracker, AgentChannelDeliveryWorkflowBinding } from "../internal/channel-delivery.ts"
import type { ResumableChatClaim } from "../internal/resumable-chat.ts"
import { agentDiagnostics, isAgentTypeDiagnostic } from "../agent-diagnostics.ts"
import { channelConversationArchive, channelConversationPeople, stitchChannelConversation, stripChannelModelHeader, type ChannelConversationInvocation, type ChannelConversationMessage, type ChannelTranscriptEntry } from "../internal/channel-conversation.ts"
import { chatStateAgentPrefix, chatStateChannelPrefix, chatStateScopedKey } from "../internal/chat-state-scope.ts"

const webhookInboxPriorAttempts = Symbol("webhookInboxPriorAttempts")
const webhookInboxReceivedAt = Symbol("webhookInboxReceivedAt")

export interface AgentChannelWebhookRouteOptions extends AgentRouteRuntimeOptions {
  agentName?: string
  /** Explicit host context for trusted polling calls. */
  runtimeContext?: AgentRuntimeContext
  state?: AgentChatStateResolver<ViteAgentRouteRuntimeConfig>
  webhookState?: AgentWebhookStateResolver<ViteAgentRouteRuntimeConfig>
}

export interface AgentChannelWebhookRouteHandler {
  (request: Request, webhook?: string, options?: AgentChannelWebhookRouteOptions): Promise<Response>
  /**
   * Resolve the declared webhook paths once and return a test for a request pathname. A caller can then decide from
   * the pathname alone, without a Request, the request body, or a delivery.
   */
  declaredPathMatcher(request: Request, options?: AgentChannelWebhookRouteOptions): Promise<(pathname: string) => boolean>
  /** The Channels of the Agent that receive webhooks, with how long each keeps its history. For a trusted caller, such as the Console. */
  channels(request: Request, options?: AgentChannelWebhookRouteOptions, channel?: string): Promise<AgentChannelInfo[]>
  channelIds(request: Request, options?: AgentChannelWebhookRouteOptions): Promise<string[]>
  /**
   * Read one thread of a Channel as a conversation: the provider messages, the durable transcripts, and the Invocations
   * that answered, stitched in time order. It checks nothing about the caller, so only trusted code may call it, but
   * it refuses a thread that the Channel does not know (`AGENT_CHANNELS_THREAD_UNKNOWN`).
   * `attachmentBytes` bounds the attachment data in the answer; 0 returns attachment metadata only.
   */
  conversation(request: Request, input: { attachmentBytes?: number, channel: string, signal?: AbortSignal, threadId: string }, options?: AgentChannelWebhookRouteOptions): Promise<AgentChannelConversation>
  /**
   * The threads that the Invocation journal knows for a Channel. `invokers` also reads who started each one, which costs
   * a journal read for every Invocation.
   */
  threads(request: Request, input: { channel: string, invokers?: boolean }, options?: AgentChannelWebhookRouteOptions): Promise<AgentChannelThread[]>
  /** The State that the Channel's triggers see as `channelState`. For trusted callers, such as the Console. */
  channelState(request: Request, channel: string, options?: AgentChannelWebhookRouteOptions): Promise<AgentChannelStateBinding>
  /** Sync health and skipped messages of a Channel that reads a provider cursor, such as Gmail. `undefined` for other Channels. */
  channelStatus(request: Request, channel: string, options?: AgentChannelWebhookRouteOptions): Promise<AgentChannelStatus | undefined>
  deliveries(request: Request, webhook?: string, options?: AgentChannelWebhookRouteOptions & { channelId?: string; limit?: number }): Promise<AgentChannelDeliveryInspection[]>
  /**
   * Runs the `poll` trigger of each Channel of the Agent that is `channel`, with the Channel State that its webhook route
   * uses, and waits for its work. Returns the IDs of the polled Channels. It checks nothing about the caller, so only
   * trusted code, such as a Schedule, may call it.
   */
  poll(request: Request, channel: AgentChannelDefinition, options?: AgentChannelWebhookRouteOptions): Promise<string[]>
  resume(options?: AgentChannelWebhookResumeOptions): () => Promise<void>
  /**
   * Builds what the first delivery would otherwise build: the trigger registrations, the webhook secrets,
   * the connected and migrated webhook State, and its queue backend ID. Call it at startup so that the first
   * delivery does not wait for this work. The generated webhook queue plugin calls it, and
   * `/_vitehub/ready` answers 503 until it finishes. It rejects with the error that the first delivery
   * would get, for example when a secret resolver or the State connection fails.
   */
  warm(options?: AgentChannelWebhookRouteOptions): Promise<void>
}

interface AgentChannelWebhookResumeOptions extends AgentChannelWebhookRouteOptions {
  /**
   * Before the queue resumes, fail this Agent's pending or running invocations that started before this time.
   * Invocations that a persisted queued delivery will run again stay active.
   */
  recoverInterruptedBefore?: number
  discoveredJournalNames?: readonly string[]
  /**
   * After the queue resumes, sweep this Agent's journal every `intervalMs` (15 seconds by default) while this instance
   * holds the Lease `agent-recovery:<agent>` in `leases`. A sweep fails the pending or running invocations that no live
   * claim holds, such as those of an instance that crashed.
   */
  recoverySweep?: { leases: LeaseStore, intervalMs?: number, withoutQueue?: boolean }
}

export interface AgentDiscordGatewayRouteOptions extends AgentRouteRuntimeOptions {
  abortSignal?: AbortSignal
  agentName?: string
  durationMs?: number
  state?: AgentChatStateResolver<ViteAgentRouteRuntimeConfig>
  webhookUrl?: string | ((adapterName: string) => string)
}

export interface AgentTelegramPollingRouteOptions extends AgentRouteRuntimeOptions {
  agentName?: string
  state?: AgentChatStateResolver<ViteAgentRouteRuntimeConfig>
}

export interface AgentChannelChatRouteRequestOptions extends AgentRouteRuntimeOptions {
  agentName?: string
  state?: AgentChatStateResolver<ViteAgentRouteRuntimeConfig>
  /** The host request context. The generated Nitro route passes its Request, which carries Standard Context. */
  event?: unknown
}

export interface AgentChannelChatRouteHandler {
  (request: Request, options?: AgentChannelChatRouteRequestOptions): Promise<Response>
  deliveries(request: Request, options?: AgentChannelChatRouteRequestOptions & { limit?: number }): Promise<AgentChannelDeliveryInspection[]>
}

export interface AgentChannelChatRouteStandardSchemaResultSuccess<T = unknown> {
  issues?: undefined
  value: T
}

export interface AgentChannelChatRouteStandardSchemaResultFailure {
  issues: readonly unknown[]
}

export interface AgentChannelChatRouteStandardSchemaV1<T = unknown> {
  "~standard": {
    validate: (
      input: unknown,
    ) =>
      | AgentChannelChatRouteStandardSchemaResultSuccess<T>
      | AgentChannelChatRouteStandardSchemaResultFailure
      | Promise<AgentChannelChatRouteStandardSchemaResultSuccess<T> | AgentChannelChatRouteStandardSchemaResultFailure>
  }
}

export interface AgentChannelChatRouteAdmissionContext<TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody> {
  agentName: string
  body: TBody
  /**
   * The host request context. On the generated Nitro route, it is the incoming Request, which carries Standard Context:
   * pass it to `getStandardContext()` or `getRuntimeContext()`. `request` is a copy for the Agent.
   */
  event?: unknown
  rawBody: string
  request: Request
}

type AgentChannelChatRouteInputPatch = Omit<Partial<AgentChatMessageTriggerInput>, "run"> & {
  run?: Partial<AgentRunMetadata>
}

export type AgentChannelChatRouteTrustedInputField = "meta" | "session" | "timeout" | "user"

export interface AgentChannelChatRouteContext<
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
> extends AgentChannelChatRouteAdmissionContext<TBody> {
  auth: Exclude<TAuth, false>
  input: AgentChatMessageTriggerInput
}

export interface AgentChannelChatRouteMapInputContext<
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
> extends AgentChannelChatRouteContext<TBody, TAuth> {}

export interface AgentChannelChatRouteAdmissionOptions<TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown> {
  authenticate?: (context: AgentChannelChatRouteAdmissionContext) => MaybePromise<TAuth | false>
  body?: AgentChannelChatRouteStandardSchemaV1<TBody>
  context?: (context: AgentChannelChatRouteContext<TBody, TAuth>) => MaybePromise<AgentChannelChatRouteInputPatch | undefined | void>
}

export interface AgentChannelChatRouteInputOptions {
  trust?: readonly AgentChannelChatRouteTrustedInputField[]
}

export interface AgentChannelChatRouteResumableRequestBody {
  id: string
  messageId?: string
  submissionId?: string
}

export interface AgentChannelChatRouteResumableContext<
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
> extends Omit<AgentChannelChatRouteAdmissionContext<TBody>, "body"> {
  auth: Exclude<TAuth, false>
  body: TBody | AgentChannelChatRouteResumableRequestBody
}

export interface AgentChannelChatRouteResumableOptions<
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
> {
  owner: (context: AgentChannelChatRouteResumableContext<TBody, TAuth>) => MaybePromise<string>
  /**
   * Where claims and response bytes live. `"shared"` keeps them in the database of the Agent journal, so a client
   * resumes on any instance that reads it. `"process"` keeps them in the route process, so they do not survive process
   * replacement or cross-instance routing.
   */
  scope: "process" | "shared"
  /** How long a finished stream stays resumable, in milliseconds. Defaults to 10 minutes. */
  ttlMs?: number
}

export interface AgentChannelChatRouteHandlerOptions<TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown> {
  admission?: AgentChannelChatRouteAdmissionOptions<TBody, TAuth>
  channelId?: string
  input?: AgentChannelChatRouteInputOptions
  mapInput?: (context: AgentChannelChatRouteMapInputContext<TBody, TAuth>) => MaybePromise<AgentChannelChatRouteInputPatch | undefined | void>
  /** Maximum inbound request bytes. Defaults to 1 MiB and cannot exceed 10 MiB. */
  maxBodyBytes?: number
  origin?: string
  resumable?: AgentChannelChatRouteResumableOptions<TBody, TAuth>
}

type AgentDefinitionWithCapabilities = {
  __vitehubWorkspaceAgentOptions?: {
    capabilities?: AgentCapabilityDefinition[]
  }
  capabilities?: AgentCapabilityDefinition[]
  chat?: AgentChatOptions
}

const chatFinishMessagesKey = Symbol("vitehub.chat.finish.messages")
const chatNativeStreamUpdateIntervalMs = 1
const chatTypingRefreshIntervalMs = 4000
const chatTypingRefreshTimeoutMs = 2000

interface QueuedChatFinishMessage {
  callbacks: ChatFinishDeliveryCallback[]
  directCallback?: ChatFinishDeliveryCallback
  message: AgentChatMessage
  shouldSkip?: () => boolean
  continueOnError?: boolean
  onError?: () => void
}

type AgentChatQueuedFinishExtension = AgentChatFinishExtension & ChatFinishDeliveryRegistrar & {
  [chatFinishMessagesKey]: QueuedChatFinishMessage[]
}

interface ChatTypingRefresh {
  stop(): void
}

function createRouteError(statusCode: number, message: string): AgentHttpError {
  return agentHttpError(statusCode, message)
}

function createRouteBodyError(message: string): Error & { status?: number; statusCode?: number } {
  return createRouteError(400, message)
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0)
}

function isReadableStreamLike(value: unknown): value is ReadableStream<unknown> {
  return isRuntimeRecord(value) && typeof value.getReader === "function" && typeof value.pipeThrough === "function"
}

function isHeadersLike(value: unknown): value is Headers {
  return isRuntimeRecord(value) && typeof value.entries === "function" && typeof value.get === "function"
}

function isResponseLike(value: unknown): value is Response & { body: ReadableStream<unknown> } {
  return (
    isRuntimeRecord(value) && isReadableStreamLike(value.body) && isHeadersLike(value.headers) && typeof value.status === "number" && typeof value.statusText === "string"
  )
}

function readableStreamFromResult(value: unknown): ReadableStream<unknown> {
  if (value instanceof ReadableStream || isReadableStreamLike(value)) return value
  if (value instanceof Response && value.body) return value.body
  if (isResponseLike(value)) return value.body
  throw agentDiagnostics.AGENT_R0769({ message: "[vitehub] Agent chat trigger expected a UI message stream." })
}

function createJsonErrorResponse(status: number, message: string): Response {
  return Response.json(
    {
      error: true,
      status,
      statusText: message,
      message,
    },
    { status },
  )
}

function createBadRequest(message: string): Response {
  return createJsonErrorResponse(400, message)
}

interface ErrorLogSerializationState {
  nodes: number
  remainingStringCharacters: number
  seen: WeakSet<object>
}

const errorLogMaxDepth = 5
const errorLogMaxNodes = 100
const errorLogMaxProperties = 20
const errorLogMaxStringLength = 2_048
const errorLogStringBudget = 12_000

function serializeLogString(value: string, state: ErrorLogSerializationState): string {
  if (value.startsWith("data:")) return `[Data URL ${value.length} characters]`
  if (state.remainingStringCharacters <= 0) return "[Truncated]"
  const available = Math.min(errorLogMaxStringLength, state.remainingStringCharacters)
  if (value.length <= available) {
    state.remainingStringCharacters -= value.length
    return value
  }
  const suffix = `… [${value.length - available} chars omitted]`
  const result = available > suffix.length ? `${value.slice(0, available - suffix.length)}${suffix}` : "[Truncated]"
  state.remainingStringCharacters -= result.length
  return result
}

function serializeErrorForLog(
  value: unknown,
  state: ErrorLogSerializationState = {
    nodes: 0,
    remainingStringCharacters: errorLogStringBudget,
    seen: new WeakSet<object>(),
  },
  depth = 0,
): unknown {
  if (typeof value === "string") return serializeLogString(value, state)
  if (value === null || typeof value === "number" || typeof value === "boolean" || value === undefined) return value
  if (typeof value === "bigint" || typeof value === "symbol" || typeof value === "function") {
    return serializeLogString(String(value), state)
  }
  if (typeof value !== "object" || value === null) return serializeLogString(String(value), state)
  if (value instanceof ArrayBuffer) return `[ArrayBuffer ${value.byteLength} bytes]`
  if (ArrayBuffer.isView(value)) return `[${value.constructor.name} ${value.byteLength} bytes]`
  if (value instanceof Blob) return `[Blob ${value.size} bytes, ${value.type || "unknown type"}]`
  if (value instanceof Date) return value.toISOString()
  if (state.seen.has(value)) return "[Circular]"
  if (depth >= errorLogMaxDepth || state.nodes >= errorLogMaxNodes) return "[Truncated]"
  state.seen.add(value)
  state.nodes++

  if (Array.isArray(value)) {
    const output = value.slice(0, errorLogMaxProperties).map((item) => serializeErrorForLog(item, state, depth + 1))
    if (value.length > output.length) output.push(`[${value.length - output.length} items omitted]`)
    return output
  }

  const output: Record<string, unknown> = {}
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const source = value as Record<string, unknown>
  if (value instanceof Error) {
    output.message = serializeErrorForLog(value.message, state, depth + 1)
    output.name = serializeErrorForLog(value.name, state, depth + 1)
    if (value.stack) output.stack = serializeErrorForLog(value.stack, state, depth + 1)
  }
  const keys = Object.keys(value)
    .filter((key) => !(value instanceof Error && (key === "message" || key === "name" || key === "stack" || key === "cause")))
    .slice(0, errorLogMaxProperties)
  for (const key of keys) {
    const outputKey = key.length > 128 ? `${key.slice(0, 112)}… [key truncated]` : key
    try {
      output[outputKey] = serializeErrorForLog(source[key], state, depth + 1)
    } catch {
      output[outputKey] = "[Unserializable property]"
    }
  }
  if (Object.keys(value).length > keys.length) {
    output["[truncated]"] = `${Object.keys(value).length - keys.length} properties omitted`
  }
  if (value instanceof Error && "cause" in value && value.cause !== undefined) {
    output.cause = serializeErrorForLog(value.cause, state, depth + 1)
  }
  return output
}

function createRuntimeRequest(request: Request, body?: string | Uint8Array): Request {
  return keepStandardContext(request, new Request(request.url, {
    ...(body ? { body } : {}),
    headers: request.headers,
    method: request.method,
  }))
}

function isResolvableObject<T, TContext extends AgentRuntimeContext>(
  value: MaybeResolvable<T, TContext>,
): value is { resolve: (context: TContext) => T | Promise<T> } {
  if (!isRuntimeRecord(value)) return false
  if (Object.hasOwn(value, "resolve")) return typeof value.resolve === "function"
  let prototype = Object.getPrototypeOf(value)
  while (prototype && prototype !== Object.prototype) {
    if (Object.getOwnPropertyDescriptor(prototype, "resolve")) return typeof value.resolve === "function"
    prototype = Object.getPrototypeOf(prototype)
  }
  return false
}

async function resolveMaybe<T, TContext extends AgentRuntimeContext>(
  value: MaybeResolvable<T, TContext> | undefined,
  context: TContext,
): Promise<T | undefined> {
  if (value === undefined) return undefined
  if (typeof value === "function") {
    // SAFETY: This value retains the generic type recorded when the owning runtime entry was created.
    return await (value as (context: TContext) => T | Promise<T>)(context)
  }
  if (isResolvableObject<T, TContext>(value)) {
    return await value.resolve(context)
  }
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return value as T
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
}

async function resolveWebhookSecret(
  value: unknown,
  context: AgentRuntimeContext,
): Promise<unknown> {
  if (value === undefined) return undefined
  // A string names the server variable that holds the secret.
  if (typeof value === "string") return serverVariable(value)
  if (typeof value === "function") {
    return await value(context)
  }
  if (isRuntimeRecord(value) && Object.hasOwn(value, "resolve") && typeof value.resolve === "function") {
    return await value.resolve(context)
  }
  return value
}

function getAgentCapabilities(agent: unknown, channelId?: string): AgentCapabilityDefinition[] {
  if (!isRuntimeRecord(agent)) return []
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const definition = agent as AgentDefinitionWithCapabilities & Pick<AgentDefinition, "channels">
  const capabilities = definition.capabilities || definition.__vitehubWorkspaceAgentOptions?.capabilities
  const channelCapabilities = channelId ? definition.channels?.[channelId]?.capabilities : undefined
  return normalizeCapabilities([...(Array.isArray(capabilities) ? capabilities : []), ...(channelCapabilities || [])])
}

// The Driver kind that defineAgent() stores on each Agent Definition.
const baseAgentDriverKind = Symbol.for("vitehub.baseAgentDriverKind")

function getAgentChatOptions(agent: unknown): AgentChatOptions | undefined {
  if (!isRuntimeRecord(agent)) return undefined
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const definition = agent as AgentDefinitionWithCapabilities
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return getChatCapabilityOptions(getAgentCapabilities(agent)) || definition.chat
}

function getChannelChatOptions(agent: unknown, channelId: string | undefined, options: AgentChatOptions | undefined): AgentChatOptions | undefined {
  const agentDriverKind = isRuntimeRecord(agent) ? Reflect.get(agent, baseAgentDriverKind) : undefined
  if (!channelId || !isRuntimeRecord(agent) || !isRuntimeRecord(agent.channels)) return withDriverTriggerHistoryDefaults(options, agentDriverKind)
  const channel = agent.channels[channelId]
  if (!isRuntimeRecord(channel)) return withDriverTriggerHistoryDefaults(options, agentDriverKind)
  const channelAgent = channel.driver ? channelDriverAgents(agent).find(found => found.channel === channelId)?.agent : undefined
  const driverKind = channelAgent ? Reflect.get(channelAgent, baseAgentDriverKind) : agentDriverKind
  const merged = isRuntimeRecord(channel.messages) ? { ...options, ...channel.messages } : options
  // `channels.<name>.transcripts` sets the transcripts of this Channel only.
  return withDriverTriggerHistoryDefaults(
    channel.transcripts === undefined ? merged : { ...merged, transcripts: channel.transcripts as AgentChatOptions["transcripts"] },
    driverKind,
  )
}

/**
 * The transcripts of a chat Channel. ViteHub keeps every inbound and outbound message in Chat SDK's transcript store
 * when the State is durable, `false` turns it off, and a config sets the limits. Without a durable State and without a
 * config, nothing is kept.
 */
function effectiveTranscripts(options: AgentChatOptions | undefined, state: StateAdapter): TranscriptsConfig | undefined {
  const configured = options?.transcripts
  if (configured === false) return undefined
  if (configured) return configured
  return isDurableAgentState(state) ? {} : undefined
}

function hasExplicitNonStreamingMessages(agent: unknown, channelId?: string): boolean {
  if (!isRuntimeRecord(agent)) return false
  if (isRuntimeRecord(agent.messages) && agent.messages.stream === false) return true
  if (!isRuntimeRecord(agent.channels)) return true
  if (channelId) {
    const channel = agent.channels[channelId]
    return isRuntimeRecord(channel) && isRuntimeRecord(channel.messages) && channel.messages.stream === false
  }
  const channels = Object.values(agent.channels)
  if (!channels.some((channel) => isRuntimeRecord(channel) && channel.adapter && channel.messages !== false)) return true
  return channels.some((channel) => isRuntimeRecord(channel) && isRuntimeRecord(channel.messages) && channel.messages.stream === false)
}

function webhookRegistrationPathMatches(request: Request, registration: AgentWebhookRegistrationDefinition): boolean {
  return webhookRegistrationPaths(registration).includes(normalizeWebhookPath(new URL(request.url).pathname))
}

async function findAgentWebhookRegistration(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  request: Request,
  webhook?: string,
): Promise<AgentWebhookRegistrationMatch | undefined> {
  const registrations = await agentWebhookRegistrations(agent, context)
  const select = (matches: AgentWebhookRegistrationMatch[]) => {
    if (matches.length === 1) return matches[0]
    const first = matches[0]
    if (!first) return undefined
    const target = channelWebhookEventTarget(first.trigger.definition)
    if (!target || !matches.every(match => match.registration.channelId === first.registration.channelId
      && channelWebhookEventTarget(match.trigger.definition)?.webhook === target.webhook)) return undefined
    // These targets share one adapter registration. Select the event after signature verification.
    return first
  }
  const pathMatches = registrations.filter((match) => webhookRegistrationPathMatches(request, match.registration))
  if (pathMatches.length) return select(pathMatches)
  if (webhook === "") return select(registrations)
  if (!webhook) return undefined
  const directMatches = registrations.filter(
    ({ registration }) => registration.id === webhook || (registration.channelId === webhook && registration.id === registration.channelId),
  )
  if (directMatches.length) return select(directMatches)
  const providerMatches = registrations.filter(({ registration }) => registration.provider === webhook)
  return select(providerMatches)
}

async function matchedWebhookRegistrationRequiresVerification(
  registration: AgentWebhookRegistrationDefinition,
  context: ViteAgentRouteRuntimeContext,
  requireConfiguredSecret: boolean,
): Promise<boolean> {
  const secret = registration.secret === undefined ? undefined : await resolveWebhookSecret(registration.secret, context)
  if (registration.signature && typeof registration.signature === "object" && "verify" in registration.signature) return true
  if (registration.secret !== undefined) return secret !== false
  // A bearer registration always verifies, so a missing secret is reported instead of skipping the check.
  if (registration.signature === "bearer") return true
  // A Chat SDK adapter verifies chat messages itself. Every other registration verifies unless it opts out with
  // `secret: false`, so a registration that declares nothing answers 401 instead of running its trigger.
  return requireConfiguredSecret
}

function parseWebhookPayload(body: string): unknown {
  if (!body) return undefined
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

function requestHeaders(request: Request): Record<string, string> {
  return Object.fromEntries(request.headers.entries())
}

function webhookDeliverySourceId(request: Request, provider: string, payload: unknown): string {
  const header = webhookDeliveryHeader(request)
  if (header) return header
  const source = agentChannelDeliverySourceId(provider, payload)
  if (source) return source
  return randomToken()
}

function channelDeliveryError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2_000)
}

function logChannelDeliveryAliasFailure(delivery: AgentChannelDeliveryTracker, alias: "message" | "payload", error: unknown): void {
  console.error(
    JSON.stringify({
      scope: "vitehub.channel.delivery",
      event: "alias.failed",
      alias,
      deliveryId: delivery.delivery.id,
      provider: delivery.delivery.provider,
      sourceId: delivery.delivery.sourceId,
      error: channelDeliveryError(error),
    }),
  )
}

async function recordChannelDeliveryEvidence(delivery: AgentChannelDeliveryTracker, input: AgentChannelDeliveryEventInput): Promise<void> {
  try {
    await delivery.event(input)
  } catch {}
}

async function settleChannelDeliveryInvocation(
  delivery: AgentChannelDeliveryTracker,
  invocation: "completed" | "failed" | undefined,
  terminal: "completed" | "failed" | "rejected",
  input: Omit<AgentChannelDeliveryEventInput, "type"> = {},
): Promise<void> {
  if (invocation) await recordChannelDeliveryEvidence(delivery, { ...input, type: `invocation.${invocation}` })
  await recordChannelDeliveryEvidence(delivery, { ...input, type: terminal })
}

/**
 * Records the delivery's outcome before the route answers with `response`. A 5xx with a
 * `message`, such as an invalid trigger result, is recorded as `failed` with that message,
 * so the delivery log says why the provider got a server error.
 */
async function terminalChannelDeliveryResponse(
  delivery: AgentChannelDeliveryTracker,
  response: Response,
  type?: "completed" | "failed" | "rejected",
): Promise<Response> {
  const body: unknown = response.status >= 500 ? await response.clone().json().catch(() => undefined) : undefined
  const error = isRuntimeRecord(body) && typeof body.message === "string" ? body.message : undefined
  await recordChannelDeliveryEvidence(delivery, { ...(error ? { error } : {}), type: type ?? (error ? "failed" : "rejected") })
  return response
}

/** The `reason` of a `retryLater()` or `rejected()` answer, when the body has one. */
async function handledResponseReason(response: Response): Promise<string | undefined> {
  if (!response.headers.get("content-type")?.includes("json")) return undefined
  const body: unknown = await response.clone().json().catch(() => undefined)
  return isRuntimeRecord(body) && typeof body.reason === "string" ? body.reason : undefined
}

async function observeHandledChannelDeliveryResponse(response: Response, delivery: AgentChannelDeliveryTracker): Promise<Response> {
  const terminalType = response.ok ? "completed" : response.status >= 500 ? "failed" : "rejected"
  // The reason of an answer such as `ignored(reason)` says why the delivery started no Invocation.
  const reason = await handledResponseReason(response)
  if (!response.body) {
    await recordChannelDeliveryEvidence(delivery, { ...(reason ? { reason } : {}), type: terminalType })
    return response
  }
  const reader = response.body.getReader()
  let finished = false
  const settle = async (type: "completed" | "failed" | "rejected", error?: unknown) => {
    if (finished) return
    finished = true
    await recordChannelDeliveryEvidence(delivery, {
      ...(error === undefined ? {} : { error: channelDeliveryError(error) }),
      ...(reason ? { reason } : {}),
      type,
    })
  }
  return new Response(
    new ReadableStream({
      async pull(controller) {
        try {
          const next = await reader.read()
          if (next.done) {
            await settle(terminalType)
            controller.close()
          } else controller.enqueue(next.value)
        } catch (error) {
          await settle("failed", error)
          controller.error(error)
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason)
        } finally {
          await settle("failed", reason || agentDiagnostics.AGENT_R0770({ message: "Channel response stream was cancelled." }))
        }
      },
    }),
    response,
  )
}

/**
 * Records the outcome of an acknowledged chat delivery that no message handler claimed once Chat finishes with it:
 * Chat skipped it, such as an activity that is not a message or a message it already handled.
 */
async function settleUnclaimedChatDelivery(delivery: AgentChannelDeliveryTracker, tasks: readonly Promise<unknown>[], isQueued: () => boolean): Promise<void> {
  const results = await Promise.allSettled(tasks)
  if (delivery.claimed) return
  const failure = results.find(result => result.status === "rejected")
  if (!failure && isQueued()) {
    detachAgentChannelDelivery(delivery)
    return
  }
  await recordChannelDeliveryEvidence(delivery, failure
    ? { error: channelDeliveryError(failure.reason), type: "failed" }
    : { reason: "unhandled", type: "rejected" })
}

type ChatSteerOutcome = "accepted" | "deferred" | "failed"

/** `deferred`: the run could not take the message, so the message waits for the run to end and starts the next one. */
function chatSteerOutcome(result: "accepted" | "invalid-state" | "unavailable" | "unsupported", reason: string = result): { outcome: ChatSteerOutcome, reason?: string } {
  if (result === "accepted") return { outcome: "accepted" }
  return { outcome: result === "invalid-state" ? "failed" : "deferred", reason }
}

/**
 * Appends one steer attempt to the Invocation that a chat message tried to reach, as `agent.input.steer`. The run
 * shows each follow-up this way, also when its Driver records nothing.
 */
async function recordChatSteerAttempt(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  runId: string,
  attempt: { deliveryId: string, messageId?: string, outcome: ChatSteerOutcome, reason?: string },
): Promise<void> {
  if (!isRuntimeRecord(agent) || !agent.invocations) return
  try {
    // SAFETY: Agent Definitions own this field; the journal boundary validates it.
    const invocations = agent.invocations as AgentInvocations
    const id = await agentInvocationId(runId, routeAgentInvocationName(agent, context.agentIdentity))
    await invocations.appendObservation(id, {
      attributes: {
        "channel.delivery.id": attempt.deliveryId,
        ...(attempt.messageId ? { "input.steer.messageId": attempt.messageId } : {}),
        "input.steer.outcome": attempt.outcome,
        ...(attempt.reason ? { "input.steer.reason": attempt.reason } : {}),
      },
      name: "agent.input.steer",
      type: "run",
    }, { id: `steer:${attempt.deliveryId}:${attempt.outcome}` })
  }
  catch (error) {
    console.error(JSON.stringify({
      scope: "vitehub.channel.delivery",
      event: "steer.record.failed",
      deliveryId: attempt.deliveryId,
      runId,
      error: channelDeliveryError(error),
    }))
  }
}

/** Adds the Invocation that each delivery started or steered, from the run of its latest `invocation.started` event. */
async function withDeliveryInvocationIds(deliveries: AgentChannelDeliveryInspection[], agentName: string | undefined): Promise<AgentChannelDeliveryInspection[]> {
  return await Promise.all(deliveries.map(async (delivery) => {
    const runId = delivery.events.findLast(event => event.type === "invocation.started" && event.runId)?.runId
    return runId ? { ...delivery, invocationId: await agentInvocationId(runId, agentName) } : delivery
  }))
}

function logChannelListener(event: string, provider: string, listenerId: string, extra: Record<string, unknown> = {}): void {
  console.info(JSON.stringify({ scope: "vitehub.channel.listener", event, provider, listenerId, ...extra }))
}

function observeChatThread(thread: Thread, delivery: AgentChannelDeliveryTracker): Thread {
  const observe = async <T>(send: () => Promise<T>): Promise<T> => {
    await recordChannelDeliveryEvidence(delivery, { type: "outbound.started" })
    try {
      const message = await send()
      await recordChannelDeliveryEvidence(delivery, {
        // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
        messageId: agentChannelDeliverySourceValue((message as { id?: unknown }).id),
        type: "outbound.completed",
      })
      return message
    } catch (error) {
      await recordChannelDeliveryEvidence(delivery, {
        error: channelDeliveryError(error),
        type: "outbound.failed",
      })
      throw error
    }
  }
  return new Proxy(thread, {
    get(target, property) {
      if (property === "post") {
        return async (...args: Parameters<Thread["post"]>) => await observe(() => target.post(...args))
      }
      if (property === "reply") {
        return async (...args: Parameters<Thread["reply"]>) => await observe(() => target.reply(...args))
      }
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

function channelDeliveryTerminalType(response: Pick<Response, "ok" | "status">): "completed" | "failed" | "rejected" {
  return response.ok ? "completed" : response.status >= 500 ? "failed" : "rejected"
}

/**
 * Records the delivery's outcome when `stream` ends. A delivery fails when the stream fails, is cancelled, or has a
 * chunk that `failure` reports.
 */
function observeChannelDeliveryStream<T>(
  stream: ReadableStream<T>,
  delivery: AgentChannelDeliveryTracker,
  terminalType: "completed" | "failed" | "rejected",
  runId?: string,
  failure?: (chunk: T) => string | undefined,
): ReadableStream<T> {
  const reader = stream.getReader()
  let finished = false
  let reported: string | undefined
  const complete = async () => {
    if (finished) return
    finished = true
    await settleChannelDeliveryInvocation(delivery, "completed", terminalType, { runId })
  }
  const fail = async (error: unknown) => {
    if (finished) return
    finished = true
    await settleChannelDeliveryInvocation(delivery, "failed", "failed", {
      error: channelDeliveryError(error),
      runId,
    })
  }
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const next = await reader.read()
        if (next.done) {
          await (reported === undefined ? complete() : fail(reported))
          controller.close()
        } else {
          reported ??= failure?.(next.value)
          controller.enqueue(next.value)
        }
      } catch (error) {
        await fail(error)
        controller.error(error)
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      } finally {
        await fail(reason || agentDiagnostics.AGENT_R0771({ message: "Channel response stream was cancelled." }))
      }
    },
  })
}

async function observeChannelDeliveryResponse(response: Response, delivery: AgentChannelDeliveryTracker, runId?: string): Promise<Response> {
  const terminalType = channelDeliveryTerminalType(response)
  if (!response.body) {
    await settleChannelDeliveryInvocation(delivery, "completed", terminalType, { runId })
    return response
  }
  return new Response(observeChannelDeliveryStream(response.body, delivery, terminalType, runId), response)
}

function githubInstallationId(payload: unknown): number | undefined {
  if (!payload || typeof payload !== "object") return
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const installation = (payload as { installation?: unknown }).installation
  if (!installation || typeof installation !== "object") return
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const id = (installation as { id?: unknown }).id
  return typeof id === "number" ? id : undefined
}

function createAgentWebhookTriggerInput(request: Request, registration: AgentWebhookRegistrationDefinition, body = ""): Record<string, unknown> {
  const payload = parseWebhookPayload(body)
  const headers = requestHeaders(request)
  const webhook = {
    ...(registration.channelId ? { channelId: registration.channelId } : {}),
    ...(registration.id ? { id: registration.id } : {}),
    ...(registration.path ? { path: registration.path } : {}),
    provider: registration.provider,
  }
  return {
    body,
    payload,
    provider: registration.provider,
    request: {
      headers,
      method: request.method,
      url: request.url,
    },
    webhook,
    ...(registration.provider === "github"
      ? {
          github: {
            ...(headers["x-github-delivery"] ? { deliveryId: headers["x-github-delivery"] } : {}),
            ...(headers["x-github-event"] ? { event: headers["x-github-event"] } : {}),
            ...(headers["x-github-hook-id"] ? { hookId: headers["x-github-hook-id"] } : {}),
            ...(headers["x-github-hook-installation-target-id"] ? { hookInstallationTargetId: headers["x-github-hook-installation-target-id"] } : {}),
            ...(headers["x-github-hook-installation-target-type"] ? { hookInstallationTargetType: headers["x-github-hook-installation-target-type"] } : {}),
            ...(githubInstallationId(payload) ? { installationId: githubInstallationId(payload) } : {}),
          },
        }
      : {}),
  }
}

const defaultWebhookConcurrencyTtlMs = 30_000
function webhookScopeComponent(value: string): string {
  return encodeURIComponent(value)
}

const webhookStateBackendIds = new WeakMap<StateAdapter, Promise<string>>()

function resolveWebhookStateBackendId(state: StateAdapter): Promise<string> {
  const existing = webhookStateBackendIds.get(state)
  if (existing) return existing
  const resolving = (async () => {
    const backendIdKey = "webhook:backend-id"
    const stored = await state.get(backendIdKey)
    if (typeof stored === "string" && stored) return stored
    await state.setIfNotExists(backendIdKey, globalThis.crypto.randomUUID())
    const backendId = await state.get(backendIdKey)
    if (typeof backendId !== "string" || !backendId) {
      throw agentDiagnostics.AGENT_R0772({ message: "[vitehub] Webhook Agent state returned an invalid backend identity." })
    }
    return backendId
  })()
  webhookStateBackendIds.set(state, resolving)
  void resolving.catch(() => webhookStateBackendIds.delete(state))
  return resolving
}

async function resolveAgentWebhookState(
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  handlerOptions: AgentChannelWebhookRouteOptions,
): Promise<{ keyPrefix: string; state: StateAdapter } | undefined> {
  const { stateScope: declaredScope } = registration
  const stateScope = declaredScope === undefined ? undefined : typeof declaredScope === "string" ? declaredScope.replace(/:+$/, "") : ""
  if (stateScope !== undefined && !stateScope.trim()) {
    throw agentDiagnostics.AGENT_WEBHOOK_STATE_SCOPE_INVALID({ id: registration.id || registration.provider })
  }
  const stateOption = handlerOptions.webhookState
  if (!stateOption) return
  const agentName = routeAgentIdentity(handlerOptions)?.name || "agent"
  const origin = chatRegistrationOrigin(registration)
  const registrationId = registration.id || registration.path || origin
  const keyPrefix = stateScope === undefined
    ? `webhook:${webhookScopeComponent(agentName)}:${webhookScopeComponent(origin)}:${webhookScopeComponent(registrationId)}:`
    : `${stateScope}:`
  // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
  const state = await resolveMaybe(stateOption, {
    ...context,
    webhook: {
      agentName,
      ...(registration.channelId ? { channelId: registration.channelId } : {}),
      provider: registration.provider,
      stateKeyPrefix: keyPrefix,
    },
  } as never)
  if (!state) return
  await state.connect()
  return { keyPrefix, state }
}

function webhookOwnershipKey(prefix: string, kind: "delivery" | "lease" | "steer" | "steer-lock" | "steer-send-lock", value: string): string {
  return `${prefix}${kind}:${value}`
}

function webhookConcurrencyFenceKey(concurrencyKey: string): string {
  return `webhook-fence:${concurrencyKey}`
}

const defaultWebhookQueueRetryMs = 1_000
const maxWebhookQueueAttempts = 3
const defaultWebhookQueueExecutionMs = 900_000
const maxWebhookQueueExecutionMs = 2_147_483_647
const maxWebhookLateReconciliationMs = 60_000
const webhookLateReconciliationPollMs = 1_000

function webhookQueueExecutionTimeout(agent: unknown, input: unknown): number {
  const options = getAgentChatOptions(agent)
  const messages = isRuntimeRecord(agent) && isRuntimeRecord(agent.messages) ? agent.messages : undefined
  const requested = (isRuntimeRecord(input) ? input.timeout : undefined) ?? options?.timeout ?? messages?.timeout
  return typeof requested === "number" && Number.isFinite(requested) && requested > 0 && requested <= maxWebhookQueueExecutionMs
    ? requested
    : defaultWebhookQueueExecutionMs
}

function positiveWebhookConcurrencyLimit(value: number | undefined): number | undefined {
  if (value === undefined) return
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw agentDiagnostics.AGENT_R0773({ message: "[vitehub] Webhook delivery ownership concurrencyLimit must be a positive integer." })
  }
  return value
}

/**
 * The answer to an accepted or duplicate webhook delivery: the trigger's `webhook.response`, or the JSON receipt.
 * The queue never stores `webhook.response`, so a replayed delivery has no answer to send.
 */
function cloneWebhookResponse(response: Response | undefined): Response | undefined {
  if (!response) return
  try {
    return response.clone()
  }
  catch {
    return
  }
}

function webhookReceipt(ownership: { response?: Response } | undefined, receipt: Record<string, unknown>): Response {
  return cloneWebhookResponse(ownership?.response) ?? Response.json(receipt)
}

function persistedWebhookRequest(
  deliveryId: string,
  channelDeliveryId: string,
  request: Request,
  body: string,
  webhookId: string,
  ownership: {
    busy?: string
    concurrencyGroup?: string
    concurrencyKey?: string
    concurrencyLimit: number
    concurrencyTtlMs?: number
    debounce?: { delayMs: number, key: string }
  },
  scope: string,
  agentName: string,
  invocation?: NonNullable<AgentWebhookQueueDelivery["invocation"]>,
  rehydrate?: boolean,
): AgentWebhookQueueDelivery {
  const enqueuedAt = Date.now()
  const debounce = webhookDebounce(ownership)
  const concurrencyGroup = `${encodeURIComponent(agentName)}:${encodeURIComponent(ownership.concurrencyGroup?.trim() || "default")}`
  return {
    channelDeliveryId,
    concurrencyGroup,
    ...(ownership.concurrencyKey ? { concurrencyKey: `${concurrencyGroup}:${encodeURIComponent(ownership.concurrencyKey)}` } : {}),
    concurrencyLimit: ownership.concurrencyLimit,
    deliveryId,
    enqueuedAt,
    ...(debounce ? { availableAt: enqueuedAt + debounce.delayMs, debounceKey: debounce.key } : {}),
    ...(invocation ? { invocation } : {}),
    leaseTtlMs: positiveWebhookDuration(ownership.concurrencyTtlMs, defaultWebhookConcurrencyTtlMs, "concurrencyTtlMs"),
    ...(rehydrate ? { rehydrate: true as const } : {}),
    request: {
      body,
      headers: requestHeaders(request),
      method: request.method,
      url: request.url,
    },
    scope,
    webhookId,
  }
}

function isJsonSafe(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (!value || typeof value !== "object" || seen.has(value)) return false
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false
  seen.add(value)
  // JSON omits undefined object properties. Optional translated fields must not
  // discard an authenticated invocation and force the queue to ingest it again.
  const safe = Object.values(value).every((entry) => (!Array.isArray(value) && entry === undefined) || isJsonSafe(entry, seen))
  seen.delete(value)
  return safe
}

function migratePersistedForgeContext(input: Record<string, unknown>): Record<string, unknown> {
  const context = input.context
  if (!isRuntimeRecord(context)) return input
  const forge = context.forge || context.codeHost
  const pullRequest = isRuntimeRecord(context.pullRequest)
    ? { ...context.pullRequest, ...(!context.pullRequest.forge && context.pullRequest.host ? { forge: context.pullRequest.host } : {}) }
    : context.pullRequest
  return { ...input, context: { ...context, ...(forge ? { forge } : {}), ...(pullRequest ? { pullRequest } : {}) } }
}

function persistedWebhookInvocation(invocation: { agent?: AgentInput; input: AgentRunInput; run?: unknown; task?: string; requiresPrepare?: boolean }, rehydrate = false): { agentName?: string; input: Record<string, unknown>; run?: unknown; task?: string; requiresPrepare?: true } {
  const input = Object.fromEntries(Object.entries(invocation.input).filter(([key]) => key !== "abortSignal"))
  if (rehydrate && invocation.input.context) {
    // Rehydration restores definition-owned finish callbacks. Persist the
    // authenticated logical input, without executable callbacks or credentials.
    input.context = Object.fromEntries(Object.entries(invocation.input.context).filter(([key]) => key !== channelDeliveryFinishEffectsContextKey))
  }
  return {
    ...(invocation.agent ? { agentName: taskAgentIdentity(invocation.agent).name } : {}),
    input: migratePersistedForgeContext(input),
    ...(invocation.run ? { run: invocation.run } : {}),
    ...(invocation.task !== undefined ? { task: invocation.task } : {}),
    ...(invocation.requiresPrepare ? { requiresPrepare: true as const } : {}),
  }
}

/**
 * The task of a stored delivery, resolved from the current trigger definition. The stored Agent name
 * must still match the task, so a renamed or replaced task fails instead of running another Agent.
 */
function queuedWebhookTask(
  trigger: ResolvedAgentTriggerDefinition<ViteAgentRouteRuntimeConfig>,
  saved: NonNullable<AgentWebhookQueueDelivery["invocation"]>,
  options: { validateOwnership?: boolean } = {},
) {
  if (saved.task === undefined) return undefined
  const task = agentTriggerTask(trigger, saved.task)
  if (options.validateOwnership !== false && saved.agentName !== (task.agent ? taskAgentIdentity(task.agent).name : undefined)) {
    throw agentDiagnostics.AGENT_QUEUED_TASK_AGENT_CHANGED({ task: saved.task, triggerId: trigger.id })
  }
  return task
}

/**
 * The task key of a queued delivery: the stored key, else the declared task that `run.origin` names.
 * Rows stored without a task key, such as rows from before the trigger declared tasks, find their task this way.
 */
function queuedWebhookTaskKey(
  trigger: Pick<ResolvedAgentTriggerDefinition, "tasks">,
  saved: AgentWebhookQueueDelivery["invocation"],
  run?: AgentRunMetadata,
): string | undefined {
  if (saved?.task !== undefined) return saved.task
  const savedRun: unknown = saved?.run
  const origin = isRuntimeRecord(savedRun) && typeof savedRun.origin === "string" ? savedRun.origin : run?.origin
  return origin !== undefined && trigger.tasks && Object.hasOwn(trigger.tasks, origin) ? origin : undefined
}

function requestFromPersistedWebhook(delivery: AgentWebhookQueueDelivery): Request {
  return new Request(delivery.request.url, {
    body: delivery.request.body || undefined,
    headers: delivery.request.headers,
    method: delivery.request.method,
  })
}

interface WebhookActiveInvocationScope {
  owner: "webhook"
}

async function steerQueuedWebhookDelivery(
  state: AgentWebhookQueueStateAdapter,
  activeInvocationScope: WebhookActiveInvocationScope,
  backendId: string,
  delivery: AgentWebhookQueueDelivery,
  input: AgentRunInput,
  waitUntil: AgentWaitUntil | undefined,
  fallback: (reserved?: boolean) => Promise<Response>,
  beforeComplete?: () => Promise<void>,
): Promise<{ queued: boolean; response: Response; settlement?: Promise<boolean>; invalidState?: boolean; duplicate?: boolean } | undefined> {
  if (!delivery.concurrencyKey) return
  const claimKey = webhookOwnershipKey(delivery.scope, "steer", delivery.deliveryId)
  const duplicateResponse = (claim: unknown) => {
    if (claim === "invalid-state") {
      return {
        queued: false,
        invalidState: true,
        duplicate: true,
        response: Response.json({ accepted: false, duplicate: true, ok: false, outcome: "invalid-state" }),
      }
    }
    return claim === "queued"
      ? {
          queued: true,
          duplicate: true,
          response: Response.json({ accepted: false, duplicate: true, ok: true, queued: false }),
        }
      : {
          queued: claim === "steering",
          duplicate: true,
          response: Response.json({ accepted: false, duplicate: true, ok: true, steered: true }),
        }
  }
  const existingClaim = await state.get(claimKey)
  if (existingClaim) {
    return duplicateResponse(existingClaim)
  }
  const lock = await state.acquireLock(webhookOwnershipKey(delivery.scope, "steer-lock", delivery.deliveryId), delivery.leaseTtlMs)
  if (!lock) {
    const claimed = await state.get(claimKey)
    if (claimed) {
      return duplicateResponse(claimed)
    }
    return {
      queued: false,
      response: Response.json({ accepted: false, busy: true, ok: true }, { status: 503 }),
    }
  }
  const stopHeartbeat = startWebhookLockHeartbeat(state, lock, delivery.leaseTtlMs, () => undefined)
  let keepLockUntilInvocationSettles = false
  try {
    const claimed = await state.get(claimKey)
    if (claimed) {
      return duplicateResponse(claimed)
    }
    const active = activeAgentInvocation(`${backendId}:${delivery.concurrencyKey}`, activeInvocationScope)
    if (active) {
      const { controller } = active
      const sendLock = await state.acquireLock(
        webhookOwnershipKey(`webhook-backend:${webhookScopeComponent(backendId)}:`, "steer-send-lock", delivery.concurrencyKey),
        delivery.leaseTtlMs,
      )
      if (!sendLock) {
        return {
          queued: false,
          response: Response.json({ accepted: false, busy: true, ok: true }, { status: 503 }),
        }
      }
      let sendLockLost = false
      const stopSendHeartbeat = startWebhookLockHeartbeat(state, sendLock, delivery.leaseTtlMs, () => {
        sendLockLost = true
        void controller.cancel(agentDiagnostics.AGENT_R0774({ message: "[vitehub] Webhook steering lost its serialized input lease." })).catch(() => {})
      })
      try {
        const steeringLease: AgentWebhookQueueLease = {
          ...delivery,
          attempts: 0,
          leaseExpiresAt: Date.now() + delivery.leaseTtlMs,
          leaseToken: lock.token,
        }
        if (!(await state.claimWebhookSteering(delivery, steeringLease.leaseToken, steeringLease.leaseExpiresAt))) {
          const response = await fallback(false)
          await state.set(claimKey, "queued")
          return { queued: true, response }
        }
        try {
          await state.set(claimKey, "steering")
        } catch {
          await state.retryWebhookDelivery(delivery.scope, delivery.deliveryId, steeringLease.leaseToken, Date.now(), { incrementAttempts: false })
          await state.delete(claimKey).catch(() => undefined)
          return { queued: true, response: await fallback(true) }
        }
        let steeringLeaseLost = false
        const stopDeliveryHeartbeat = startWebhookQueueHeartbeat(state, steeringLease, () => {
          steeringLeaseLost = true
          void controller.cancel(agentDiagnostics.AGENT_R0775({ message: "[vitehub] Webhook steering lost its durable delivery lease." })).catch(() => {})
        })
        let accepted = false
        let invalidState = false
        try {
          const result = await controller.sendInput(input, { mode: "steer" })
          accepted = result.outcome === "accepted"
          invalidState = result.outcome === "invalid-state"
        } catch {}
        if (invalidState) {
          try {
            // Preserve the no-resubmission decision even if another worker owns the delivery now.
            await state.set(claimKey, "invalid-state")
          } finally {
            stopDeliveryHeartbeat()
          }
          return {
            queued: false,
            invalidState: true,
            response: Response.json({ accepted: false, ok: false, outcome: "invalid-state" }),
          }
        }
        if (steeringLeaseLost || sendLockLost) {
          stopDeliveryHeartbeat()
          await state.retryWebhookDelivery(delivery.scope, delivery.deliveryId, steeringLease.leaseToken, Date.now(), { incrementAttempts: false })
          await state.delete(claimKey)
          return {
            queued: false,
            response: Response.json({ accepted: false, busy: true, ok: true }, { status: 503 }),
          }
        }
        if (accepted) {
          keepLockUntilInvocationSettles = true
          const settlement = active.result
            .then(async () => {
              let completed: boolean
              try {
                // Persist any staged Channel State before marking the delivery
                // complete. A failed commit must leave the delivery retryable.
                await beforeComplete?.()
                completed = await state.completeWebhookDelivery(delivery.scope, delivery.deliveryId, steeringLease.leaseToken)
              } catch {
                await state.retryWebhookDelivery(delivery.scope, delivery.deliveryId, steeringLease.leaseToken, Date.now()).catch(() => false)
                await state.delete(claimKey).catch(() => undefined)
                return false
              }
              if (completed) await state.set(claimKey, "steered").catch(() => undefined)
              else await state.delete(claimKey).catch(() => undefined)
              return completed
            })
            .catch(async () => {
              await state.retryWebhookDelivery(delivery.scope, delivery.deliveryId, steeringLease.leaseToken, Date.now()).catch(() => false)
              await state.delete(claimKey).catch(() => undefined)
              return false
            })
            .finally(async () => {
              stopDeliveryHeartbeat()
              stopHeartbeat()
              await state.releaseLock(lock).catch(() => false)
            })
          waitUntil?.(settlement.then(() => undefined).catch(() => undefined))
          return {
            queued: false,
            response: Response.json({ accepted: true, ok: true, steered: true }),
            settlement,
          }
        }
        stopDeliveryHeartbeat()
        await state.retryWebhookDelivery(delivery.scope, delivery.deliveryId, steeringLease.leaseToken, Date.now(), { incrementAttempts: false })
        await state.set(claimKey, "queued")
        return { queued: true, response: await fallback(true) }
      } finally {
        stopSendHeartbeat()
        await state.releaseLock(sendLock)
      }
    }
    const response = await fallback(false)
    await state.set(claimKey, "queued")
    return { queued: true, response }
  } finally {
    if (!keepLockUntilInvocationSettles) {
      stopHeartbeat()
      await state.releaseLock(lock)
    }
  }
}

function webhookDebounce(ownership: { busy?: string, debounce?: unknown }): { delayMs: number, key: string } | undefined {
  const debounce = ownership.debounce
  if (debounce === undefined) return undefined
  if (ownership.busy === "steer") {
    throw agentDiagnostics.AGENT_R0776({ message: "[vitehub] Webhook delivery ownership debounce is not available with busy: \"steer\"." })
  }
  if (!isRuntimeRecord(debounce) || typeof debounce.key !== "string" || !debounce.key.trim() || typeof debounce.delayMs !== "number" || !Number.isSafeInteger(debounce.delayMs) || debounce.delayMs < 0) {
    throw agentDiagnostics.AGENT_R0776({ message: "[vitehub] Webhook delivery ownership debounce needs a non-empty key and a non-negative integer delayMs." })
  }
  return { delayMs: debounce.delayMs, key: debounce.key }
}

// A debounced delivery is superseded once a later delivery with the same key is queued in its scope.
async function supersededWebhookDelivery(state: AgentWebhookQueueStateAdapter, delivery: AgentWebhookQueueDelivery): Promise<boolean> {
  if (!delivery.debounceKey) return false
  const queued = await state.queuedWebhookDeliveries(delivery.scope)
  const index = queued.findIndex(item => item.deliveryId === delivery.deliveryId)
  return index !== -1 && queued.slice(index + 1).some(item => item.debounceKey === delivery.debounceKey)
}

function positiveWebhookDuration(value: number | undefined, fallback: number, name: string): number {
  const duration = value ?? fallback
  if (!Number.isFinite(duration) || duration <= 0) {
    throw agentDiagnostics.AGENT_R0776({ message: `[vitehub] Webhook delivery ownership ${name} must be a positive finite number.` })
  }
  return duration
}

async function hasActiveWorkflowRuntime(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  requireAvailable = false,
): Promise<boolean> {
  if (!isRuntimeRecord(agent) || !isRuntimeRecord(agent.runtime) || agent.runtime.kind !== "workflow") return false
  if (!(await hasOnlyPortableAgentWorkflowCapabilities(context.capabilities))) return false
  if (agent.runtime.discoveryDefault !== true && !requireAvailable) return true
  if (agent.runtime.discoveryDefault === true && !context.agentIdentity) return false
  return Boolean((await loadInstalledAgentWorkflowRuntimeStateModule())?.getWorkflowRuntimeConfig())
}

function startWebhookLockHeartbeat(state: StateAdapter, lock: Lock, ttlMs: number, onLost: () => void): () => void {
  const intervalMs = Math.max(1, Math.floor(ttlMs / 2))
  const retryMs = Math.max(1, Math.min(250, Math.floor(ttlMs / 4)))
  let knownLeaseExpiresAt = lock.expiresAt
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    if (expiryTimer) clearTimeout(expiryTimer)
  }
  const loseOwnership = () => {
    if (stopped) return
    stop()
    onLost()
  }
  const scheduleExpiry = () => {
    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = setTimeout(loseOwnership, Math.max(0, knownLeaseExpiresAt - Date.now()))
  }
  const extend = async () => {
    if (stopped) return
    const extensionStartedAt = Date.now()
    try {
      const extended = await state.extendLock(lock, ttlMs)
      if (stopped) return
      if (!extended || Date.now() >= knownLeaseExpiresAt) {
        loseOwnership()
        return
      }
      knownLeaseExpiresAt = extensionStartedAt + ttlMs
      lock.expiresAt = knownLeaseExpiresAt
      scheduleExpiry()
    } catch {
      if (stopped) return
      const remainingMs = knownLeaseExpiresAt - Date.now()
      if (remainingMs <= 0) {
        loseOwnership()
        return
      }
      timer = setTimeout(extend, Math.min(retryMs, remainingMs))
      return
    }
    if (!stopped) timer = setTimeout(extend, Math.max(1, knownLeaseExpiresAt - Date.now() - intervalMs))
  }
  scheduleExpiry()
  timer = setTimeout(extend, intervalMs)
  return stop
}

function startWebhookQueueHeartbeat(state: AgentWebhookQueueStateAdapter, delivery: AgentWebhookQueueLease, onLost: () => void): () => void {
  const intervalMs = Math.max(1, Math.floor(delivery.leaseTtlMs / 2))
  const retryMs = Math.max(1, Math.min(250, Math.floor(delivery.leaseTtlMs / 4)))
  let knownLeaseExpiresAt = delivery.leaseExpiresAt
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const extend = async () => {
    if (stopped) return
    const extensionStartedAt = Date.now()
    try {
      const extended = await state.extendWebhookDeliveryLease(delivery.scope, delivery.deliveryId, delivery.leaseToken, delivery.leaseTtlMs)
      if (stopped) return
      if (!extended) {
        stopped = true
        onLost()
        return
      }
      knownLeaseExpiresAt = extensionStartedAt + delivery.leaseTtlMs
    } catch {
      if (stopped) return
      const remainingMs = knownLeaseExpiresAt - Date.now()
      if (remainingMs <= 0) {
        stopped = true
        onLost()
        return
      }
      timer = setTimeout(extend, Math.min(retryMs, remainingMs))
      return
    }
    if (!stopped) timer = setTimeout(extend, Math.max(1, knownLeaseExpiresAt - Date.now() - intervalMs))
  }
  timer = setTimeout(extend, intervalMs)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}

async function queuedWebhookInvocationCancelled(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  handlerOptions: AgentChannelWebhookRouteOptions,
  runId: string | undefined,
  error: unknown,
): Promise<boolean> {
  if (!runId) return false
  const id = await agentInvocationId(runId, routeAgentInvocationName(agent, routeAgentIdentity(handlerOptions)))
  return isAgentInvocationCancellationError(error, id)
}

/** The name that identifies this Agent's Invocations. It matches the name of the Invocation journal. */
function routeAgentInvocationName(agent: AgentInput<ViteAgentRouteRuntimeContext>, identity: AgentHostIdentity | undefined): string | undefined {
  return (isRuntimeRecord(agent) && typeof agent.name === "string" && agent.name) || identity?.name
}

async function notifyQueuedWebhookFailure(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  handlerOptions: AgentChannelWebhookRouteOptions,
  delivery: AgentWebhookQueueDelivery,
  error: unknown,
  attempts: number,
  invocation: { agentName?: string, input?: AgentRunInput, run?: AgentRunMetadata } | undefined,
): Promise<void> {
  try {
    const request = requestFromPersistedWebhook(delivery)
    const identity = routeAgentIdentity(handlerOptions)
    const context = createRuntimeContext(request, invocation?.run, undefined, handlerOptions.cloudflare, handlerOptions.runtime, handlerOptions.capabilities, identity)
    const match = await runWithRuntimeCloudflareEnv(context, () => findAgentWebhookRegistration(agent, context, request, delivery.webhookId))
    const dispatched = delivery.invocation?.trigger
    // A queued dispatch item reports to the trigger that admitted it; ordinary
    // queued webhook rows use the registration trigger.
    const trigger = match?.registration.channelId && typeof dispatched === "string"
      // SAFETY: The owning Agent runtime boundary creates these values with the asserted route contract.
      ? (await runWithRuntimeCloudflareEnv(context, () => resolveAgentTriggers(agent as never, context as never)))[`${match.registration.channelId}.${dispatched}`] ?? match.trigger
      : match?.trigger
    // A task's own `failed` replaces the trigger's for its deliveries.
    const taskKey = trigger ? queuedWebhookTaskKey(trigger, delivery.invocation, invocation?.run) : undefined
    let taskFailed: unknown
    if (trigger && taskKey !== undefined) {
      try {
        // Apply the same persisted-Agent identity check used by queued replay.
        const task = queuedWebhookTask(
          trigger,
          { ...(delivery.invocation ?? {}), task: taskKey } as NonNullable<AgentWebhookQueueDelivery["invocation"]>,
          { validateOwnership: delivery.invocation?.task !== undefined || delivery.invocation?.agentName !== undefined },
        )
        taskFailed = task?.failed
      }
      catch {
        // A replaced task Agent cannot receive the failure; use the trigger fallback.
        taskFailed = undefined
      }
    }
    const failed = typeof taskFailed === "function" ? taskFailed : trigger?.definition.failed
    if (typeof failed !== "function") return
    // The Invocation of a task Agent belongs to that Agent.
    const reference = await runInvocationReference(delivery.invocation?.agentName || invocation?.agentName || routeAgentInvocationName(agent, identity), invocation?.run)
    await failed({
      attempts,
      deliveryId: delivery.deliveryId,
      error,
      publicError: toAgentPublicError(error, "http"),
      ...(invocation?.input ? { input: invocation.input } : {}),
      ...(reference ? { invocation: reference } : {}),
      ...(invocation?.run ? { run: invocation.run } : {}),
    })
  }
  catch (callbackError) {
    console.error(`[vitehub] The failed callback of webhook delivery "${delivery.deliveryId}" threw an error.`, callbackError)
  }
}

/**
 * Fails the Invocation of a delivery that the queue gives up on. A queue stop leaves the
 * Invocation open for the retry, so without a retry nothing else finishes it.
 */
async function failOpenQueuedWebhookInvocation(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  handlerOptions: AgentChannelWebhookRouteOptions,
  delivery: AgentWebhookQueueDelivery,
  error: unknown,
  invocation: { input?: AgentRunInput, run?: AgentRunMetadata } | undefined,
): Promise<void> {
  // SAFETY: The queue persists run metadata from this route contract.
  const run = (invocation?.run ?? delivery.invocation?.run) as AgentRunMetadata | undefined
  if (!run?.runId || !isRuntimeRecord(agent) || !agent.invocations) return
  try {
    // SAFETY: Agent Definitions own this field; the journal boundary validates it.
    const invocations = agent.invocations as AgentInvocations
    const identity = routeAgentIdentity(handlerOptions)
    const agentName = delivery.invocation?.agentName || routeAgentInvocationName(agent, identity)
    const summary = await invocations.getSummary(await agentInvocationId(run.runId, agentName))
    if (summary?.status !== "pending" && summary?.status !== "running") return
    const context = createRuntimeContext(requestFromPersistedWebhook(delivery), run, undefined, handlerOptions.cloudflare, handlerOptions.runtime, handlerOptions.capabilities, identity)
    const journal = await bindAgentInvocations(invocations, context, { agentName, existingOnly: true, expectedCursor: summary.cursor })
    if (!journal) return
    await journal?.finish("failed", error)
  }
  catch (journalError) {
    console.error(`[vitehub] Could not fail the open Invocation of webhook delivery "${delivery.deliveryId}".`, journalError)
  }
}

async function rollbackQueuedDispatchOrder(state: AgentWebhookQueueStateAdapter, delivery: AgentWebhookQueueDelivery): Promise<void> {
  const queuedOrder = delivery.invocation?.order
  if (!queuedOrder) return
  const lock = await acquireChannelStateLock(state, `${queuedOrder.key}:transaction`)
  try {
    const current = await state.get<unknown>(queuedOrder.key)
    if (typeof current !== "number" || current !== queuedOrder.version) return
    if (queuedOrder.previous === undefined) await state.delete(queuedOrder.key)
    else await state.set(queuedOrder.key, queuedOrder.previous)
  }
  finally {
    await state.releaseLock(lock).catch(() => undefined)
  }
}

async function deliverQueuedWebhookFailure(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  state: AgentWebhookQueueStateAdapter,
  handlerOptions: AgentChannelWebhookRouteOptions,
  delivery: AgentWebhookQueueLease,
  error: unknown,
  attempts: number,
  invocation: { agentName?: string, input?: AgentRunInput, run?: AgentRunMetadata } | undefined,
  invocationStarted = true,
): Promise<boolean> {
  await rollbackQueuedDispatchOrder(state, delivery)
  const publicErrorCode = toAgentPublicError(error, "http").code === "TIMEOUT" ? "TIMEOUT" as const : undefined
  const failure = {
    error: error instanceof Error ? error.message : String(error),
    attempts,
    ...(!invocationStarted ? { invocationStarted: false as const } : {}),
    ...(publicErrorCode ? { publicErrorCode } : {}),
  }
  if (state.markWebhookDeliveryFailure && state.beginWebhookFailureNotification) {
    // A notification claim is permanent. If completion failed after dispatch,
    // recovery only finalizes the durable row and must not call the user hook again.
    if (delivery.failure?.notificationStarted) {
      return await state.completeWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken)
    }
    if (!delivery.failure && !await state.markWebhookDeliveryFailure(delivery.scope, delivery.deliveryId, delivery.leaseToken, failure)) return false
    await failOpenQueuedWebhookInvocation(agent, handlerOptions, delivery, error, invocation)
    // The dispatch marker is permanent, while queue ownership can expire.
    // Recovery finalizes the failure without repeating a paused callback.
    if (!await state.beginWebhookFailureNotification(delivery.scope, delivery.deliveryId, delivery.leaseToken)) return false
    await notifyQueuedWebhookFailure(agent, handlerOptions, delivery, error, attempts, invocation)
    return await state.completeWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken)
  }
  if (!await state.completeWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken)) return false
  await failOpenQueuedWebhookInvocation(agent, handlerOptions, delivery, error, invocation)
  await notifyQueuedWebhookFailure(agent, handlerOptions, delivery, error, attempts, invocation)
  return true
}

/**
 * The current trigger of a stored delivery, with the Channel State that the webhook route gave it. A queued dispatch
 * item uses the trigger that admitted it.
 */
async function queuedWebhookTrigger(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  request: Request,
  delivery: AgentWebhookQueueDelivery,
  state: AgentWebhookQueueStateAdapter,
): Promise<ResolvedAgentTriggerDefinition<ViteAgentRouteRuntimeConfig> | undefined> {
  const match = await findAgentWebhookRegistration(agent, context, request, delivery.webhookId)
  if (!match?.registration.channelId) return match?.trigger
  bindAgentChannelTriggerState(request, match.registration.channelId, { keyPrefix: `${delivery.scope}channel-state:`, state })
  const dispatched = delivery.invocation?.trigger
  if (typeof dispatched === "string") {
    // SAFETY: The owning Agent runtime boundary creates these values with the asserted route contract.
    const triggers = await resolveAgentTriggers(agent as never, context as never)
    return triggers[`${match.registration.channelId}.${dispatched}`] as ResolvedAgentTriggerDefinition<ViteAgentRouteRuntimeConfig> | undefined
  }
  // Resolve again, so `prepare` and task callbacks see the bound Channel State.
  return (await findAgentWebhookRegistration(agent, context, request, delivery.webhookId))?.trigger
}

async function executeQueuedWebhookDelivery(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  state: AgentWebhookQueueStateAdapter,
  activeInvocationScope: WebhookActiveInvocationScope,
  backendId: string,
  delivery: AgentWebhookQueueLease,
  handlerOptions: AgentChannelWebhookRouteOptions,
  lifecycleSignal: AbortSignal,
  webhookQueue: AgentWebhookQueue<AgentChannelWebhookRouteOptions>,
): Promise<number | undefined> {
  if (delivery.failure) {
    // SAFETY: The queue persists invocation input and run metadata from this route contract.
    let recoveredInvocation = delivery.invocation as { input?: AgentRunInput, run?: AgentRunMetadata } | undefined
    if (delivery.failure.invocationStarted === false) recoveredInvocation = { input: recoveredInvocation?.input }
    const recoveredError = delivery.failure.publicErrorCode === "TIMEOUT"
      ? agentDiagnostics.AGENT_R0820({ message: delivery.failure.error })
      : new Error(delivery.failure.error)
    const delivered = await deliverQueuedWebhookFailure(agent, state, handlerOptions, delivery, recoveredError, delivery.failure.attempts, recoveredInvocation)
    if (delivered) {
      const channelDelivery = delivery.channelDeliveryId ? await resumeAgentChannelDelivery(state, delivery.channelDeliveryId) : undefined
      if (channelDelivery) await settleChannelDeliveryInvocation(channelDelivery, delivery.failure.invocationStarted === false ? undefined : "failed", "failed", {
        attempt: delivery.failure.attempts,
        error: delivery.failure.error,
        runId: recoveredInvocation?.run?.runId,
      })
    }
    return
  }
  const steeringClaim = await state.get(webhookOwnershipKey(delivery.scope, "steer", delivery.deliveryId))
  if (steeringClaim === "invalid-state" || steeringClaim === "steered") {
    await state.completeWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken)
    return
  }
  if (steeringClaim === "steering") {
    // An expired lease does not prove that provider submission failed.
    const retryAt = Date.now() + defaultWebhookQueueRetryMs
    await state.retryWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken, retryAt, { incrementAttempts: false })
    return retryAt
  }
  if (await supersededWebhookDelivery(state, delivery)) {
    await rollbackQueuedDispatchOrder(state, delivery)
    if (await state.completeWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken)) {
      const channelDelivery = delivery.channelDeliveryId ? await resumeAgentChannelDelivery(state, delivery.channelDeliveryId) : undefined
      await channelDelivery?.event({ type: "superseded" }).catch(() => undefined)
    }
    return
  }
  if (delivery.attempts >= maxWebhookQueueAttempts) {
    const channelDelivery = delivery.channelDeliveryId ? await resumeAgentChannelDelivery(state, delivery.channelDeliveryId) : undefined
    // SAFETY: The queue persists invocation input and run metadata from this route contract.
    if (await deliverQueuedWebhookFailure(agent, state, handlerOptions, delivery, new Error(`[vitehub] Queued webhook delivery exhausted ${maxWebhookQueueAttempts} execution leases.`), delivery.attempts, delivery.invocation as { input?: AgentRunInput, run?: AgentRunMetadata } | undefined)) {
      await channelDelivery
        ?.event({
          attempt: delivery.attempts,
          error: `Queued webhook delivery exhausted ${maxWebhookQueueAttempts} execution leases.`,
          type: "failed",
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          runId: (delivery.invocation?.run as AgentRunMetadata | undefined)?.runId,
        })
        .catch(() => undefined)
      console.error(`[vitehub] Queued webhook delivery "${delivery.deliveryId}" exhausted ${maxWebhookQueueAttempts} execution leases and will not be retried.`)
    }
    return
  }
  let resolveActiveCompletion: (() => void) | undefined
  let rejectActiveCompletion: ((reason?: unknown) => void) | undefined
  const request = requestFromPersistedWebhook(delivery)
  const ownershipAbort = new AbortController()
  let executionTimedOut = false
  let executionTimeoutError: ReturnType<typeof agentDiagnostics.AGENT_R0820> | undefined
  let executionTimeoutTimer: ReturnType<typeof setTimeout> | undefined
  const executionStartedAt = Date.now()
  let rejectExecutionTimeout!: (reason: unknown) => void
  const executionTimeout = new Promise<never>((_, reject) => {
    rejectExecutionTimeout = reject
  })
  const expireExecution = (timeoutMs: number) => {
    executionTimedOut = true
    const reason = agentDiagnostics.AGENT_R0820({ message: `[vitehub] Queued webhook invocation timed out after ${timeoutMs}ms.` })
    executionTimeoutError = reason
    ownershipAbort.abort(reason)
    return reason
  }
  const armExecutionTimeout = (timeoutMs: number) => {
    if (executionTimeoutTimer !== undefined) clearTimeout(executionTimeoutTimer)
    const remainingMs = timeoutMs - (Date.now() - executionStartedAt)
    if (remainingMs <= 0) throw expireExecution(timeoutMs)
    executionTimeoutTimer = setTimeout(() => rejectExecutionTimeout(expireExecution(timeoutMs)), remainingMs)
  }
  armExecutionTimeout(webhookQueueExecutionTimeout(agent, delivery.invocation?.input))
  const stopHeartbeat = startWebhookQueueHeartbeat(state, delivery, () => {
    ownershipAbort.abort(agentDiagnostics.AGENT_R0777({ message: "[vitehub] Webhook queue lease was lost during Agent execution." }))
  })
  let webhookFence: Lock | undefined
  let stopWebhookFenceHeartbeat: (() => void) | undefined
  let reconcileSignal: AbortSignal | undefined
  let retainWebhookFence = false
  const stopForLifecycle = () => {
    ownershipAbort.abort(lifecycleSignal.reason)
  }
  const reconcileLateInvocation = async (controller: Pick<AgentInvocationController, "inspect">): Promise<boolean> => {
    const expired = Symbol("expired")
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    let inspection: Promise<Awaited<ReturnType<typeof controller.inspect>> | undefined> | undefined
    try {
      const deadline = new Promise<typeof expired>(resolve => {
        deadlineTimer = setTimeout(() => resolve(expired), maxWebhookLateReconciliationMs)
      })
      for (;;) {
        inspection ||= controller.inspect().catch(() => undefined)
        const result = await Promise.race([inspection, deadline])
        if (result === expired) {
          console.error(`[vitehub] Late webhook invocation "${delivery.deliveryId}" did not reach a terminal state within ${maxWebhookLateReconciliationMs}ms; releasing its retained concurrency fence.`)
          return false
        }
        inspection = undefined
        if (result?.outcome === "available" && result.invocation && ["completed", "failed", "cancelled"].includes(result.invocation.status)) return true
        // In-process inspect() resolves as a microtask. Wait between inspections so
        // the loop cannot starve the event loop until the deadline.
        await Promise.race([new Promise(resolve => setTimeout(resolve, webhookLateReconciliationPollMs)), deadline])
      }
    } finally {
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer)
    }
  }
  if (lifecycleSignal.aborted) stopForLifecycle()
  else lifecycleSignal.addEventListener("abort", stopForLifecycle, { once: true })
  let context: ViteAgentRouteRuntimeContext
  let channelDelivery: Awaited<ReturnType<typeof resumeAgentChannelDelivery>>
  let invocationRunId: string | undefined
  let invocationStarted = false
  let handledResponse: Response | undefined
  let handledReason: string | undefined
  // The Agent of the delivery's task, or the Agent that owns the webhook route.
  let executionAgent: AgentInput<ViteAgentRouteRuntimeContext> = agent
  // SAFETY: The queue persists this value from the asserted route contract.
  let failedInvocation = delivery.invocation as { agentName?: string, input?: AgentRunInput, run?: AgentRunMetadata } | undefined
  try {
    if (delivery.concurrencyKey) {
      const fenceAcquisition = state.acquireLock(webhookConcurrencyFenceKey(delivery.concurrencyKey), delivery.leaseTtlMs)
      try {
        webhookFence = (await Promise.race([fenceAcquisition, executionTimeout])) ?? undefined
      }
      catch (error) {
        if (executionTimedOut) {
          void fenceAcquisition.then((lateFence) => lateFence && state.releaseLock(lateFence).catch(() => undefined), () => undefined)
        }
        throw error
      }
      if (!webhookFence) throw agentDiagnostics.AGENT_WEBHOOK_FENCE_UNAVAILABLE({ deliveryId: delivery.deliveryId })
      stopWebhookFenceHeartbeat = startWebhookLockHeartbeat(state, webhookFence, delivery.leaseTtlMs, () => {
        console.error(`[vitehub] Lost the durable fence for webhook delivery "${delivery.deliveryId}".`)
      })
    }
    const waitUntil = await Promise.race([resolveRuntimeWaitUntil(handlerOptions.waitUntil), executionTimeout])
    context = createRuntimeContext(
      request,
      undefined,
      waitUntil,
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    channelDelivery = delivery.channelDeliveryId ? await Promise.race([resumeAgentChannelDelivery(state, delivery.channelDeliveryId), executionTimeout]) : undefined
    if (channelDelivery) {
      context = withAgentChannelDelivery(context, channelDelivery)
      if (delivery.attempts > 0)
        await Promise.race([
          recordChannelDeliveryEvidence(channelDelivery, {
            attempt: delivery.attempts + 1,
            type: "retrying",
          }),
          executionTimeout,
        ])
    }
    if (await hasActiveWorkflowRuntime(agent, context)) {
      throw agentDiagnostics.AGENT_R0778({ message: "[vitehub] Persisted webhook concurrency requires inline Agent execution." })
    }
    type PersistedInvocation = {
      agentName?: string
      input: AgentRunInput
      run?: Parameters<typeof createRuntimeContext>[1]
      task?: string
      requiresPrepare?: true
    }
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    let invocation = delivery.invocation as PersistedInvocation | undefined
    if (invocation?.input) {
      invocation = { ...invocation, input: migratePersistedForgeContext(invocation.input as Record<string, unknown>) as AgentRunInput }
    }
    // Resolve the registration for every replay so persisted invocations receive the same request-scoped Channel State and queue bindings.
    const replayMatch = await Promise.race([runWithRuntimeCloudflareEnv(context, async () => {
      const match = await findAgentWebhookRegistration(agent, context, request, delivery.webhookId)
      if (match?.registration.channelId) {
        bindAgentChannelTriggerState(request, match.registration.channelId, { keyPrefix: `${delivery.scope}channel-state:`, state })
        // A queued task can call `dispatch({ queue: true })` or `pull()`, as `invoke` can on the webhook route.
        if (hasAgentWebhookQueue(state)) {
          bindAgentChannelTriggerQueue(
            request,
            match.registration.channelId,
            createQueuedChannelDispatch(agent, request, match.registration, delivery.webhookId, { keyPrefix: delivery.scope, state }, handlerOptions, webhookQueue),
          )
        }
      }
      return match
    }), executionTimeout])
    let accepted: ResolvedAgentTriggerInvocation<ViteAgentRouteRuntimeConfig> | undefined
    if (!invocation || delivery.rehydrate) {
      // A delivery stored without its invocation, or one that rehydrates, calls `invoke` again and needs its registration.
      if (!replayMatch) throw agentDiagnostics.AGENT_R0779({ message: `[vitehub] Persisted webhook registration "${delivery.webhookId}" no longer exists.` })
      const resolved = await Promise.race([runWithRuntimeCloudflareEnv(context, async () => {
        const input = createAgentWebhookTriggerInput(request, replayMatch.registration, delivery.request.body)
        const replayed = await resolveAgentTriggerInvocationWithResolvedContext(
          // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
          agent as never,
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          createExecutionContext(context as never) as never,
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          replayMatch.trigger.id,
          input,
          { verifyWebhook: false, queuedInvocation: invocation && { ...invocation, acceptedAt: delivery.enqueuedAt }, rawBody: new TextEncoder().encode(delivery.request.body), deliveryId: delivery.deliveryId },
        )
        if (delivery.rehydrate && isResolvedAgentTriggerHandledInvocation(replayed)) {
          throw agentDiagnostics.AGENT_R0780({ message: "[vitehub] Persisted webhook delivery requires rehydration, but its trigger handled the replayed request." })
        }
        if (!isResolvedAgentTriggerHandledInvocation(replayed) && delivery.rehydrate && !replayed.webhook?.rehydrate) {
          throw agentDiagnostics.AGENT_R0781({ message: "[vitehub] Persisted webhook delivery requires rehydration, but its trigger no longer provides a rehydrate callback." })
        }
        const resolved =
          !isResolvedAgentTriggerHandledInvocation(replayed) && delivery.rehydrate && replayed.webhook?.rehydrate
            ? resolveAgentTriggerInvocationResult(await withRehydratedBodyDeliveryId(await replayed.webhook.rehydrate(), delivery.request.body, delivery.deliveryId), replayed.trigger)
            : replayed
        await context.flushWaitUntil?.()
        return resolved
      }), executionTimeout])
      if (!isResolvedAgentTriggerHandledInvocation(resolved)) {
        if (!resolved.webhook || resolved.webhook.deliveryId !== delivery.deliveryId) {
          throw agentDiagnostics.AGENT_R0782({ message: "[vitehub] Persisted webhook delivery no longer resolves to the same deliveryId." })
        }
        const resolvedAgentName = resolved.agent ? taskAgentIdentity(resolved.agent).name : undefined
        if (invocation?.task !== undefined && resolved.task !== invocation.task) {
          throw agentDiagnostics.AGENT_WEBHOOK_REHYDRATION_CHANGED({ kind: "task", resolved: resolved.task ?? "", expected: invocation.task })
        }
        if (invocation?.agentName !== undefined && resolvedAgentName !== invocation.agentName) {
          throw agentDiagnostics.AGENT_WEBHOOK_REHYDRATION_CHANGED({ kind: "Agent", resolved: resolvedAgentName ?? "", expected: String(invocation.agentName) })
        }
        reconcileSignal = resolved.input.abortSignal
        invocation = { ...invocation, input: resolved.input, run: resolved.run }
        accepted = resolved
      }
      else {
        invocation = undefined
        handledResponse = resolved.response
        handledReason = await Promise.race([handledResponseReason(handledResponse), executionTimeout])
        // `retryLater(reason)` and other 5xx answers retry the delivery. The error names the reason.
        const retryReason = handledResponse.status >= 500 ? handledReason : undefined
        if (handledResponse.body) await Promise.race([
          handledResponse.body.pipeTo(new WritableStream(), { signal: ownershipAbort.signal }),
          executionTimeout,
        ])
        // The provider has already received admission, so this queue owns transient retries.
        if (handledResponse.status >= 500) throw agentDiagnostics.AGENT_WEBHOOK_HANDLED_RETRY({ phase: "rehydration", status: handledResponse.status, reason: retryReason })
      }
    }
    else if (delivery.invocation) {
      const saved = delivery.invocation
      const trigger = await Promise.race([runWithRuntimeCloudflareEnv(context, () => queuedWebhookTrigger(agent, context, request, delivery, state)), executionTimeout])
      // Persisted tasks and prepared deliveries require their current trigger definition.
      if (!trigger && (saved.task !== undefined || saved.requiresPrepare)) {
        throw agentDiagnostics.AGENT_R0779({ message: `[vitehub] Persisted webhook registration "${delivery.webhookId}" no longer exists.` })
      }
      // The row runs what admission accepted. A row without a stored task key runs the host Agent;
      // `run.origin` only selects the task `failed` handler for it (see queuedWebhookTaskKey).
      const task = trigger ? queuedWebhookTask(trigger, saved) : undefined
      if (trigger && invocation) {
        accepted = {
          ...(task?.agent ? { agent: task.agent } : {}),
          input: invocation.input,
          ...(invocation.run ? { run: invocation.run } : {}),
          ...(saved.task !== undefined ? { task: saved.task } : {}),
          trigger,
        }
      }
    }
    if (accepted && invocation) {
      // A task may run another Agent. Apply that Agent's deadline before its
      // preparation, while retaining the delivery-wide elapsed-time budget.
      executionAgent = accepted.agent ?? agent
      armExecutionTimeout(webhookQueueExecutionTimeout(executionAgent, invocation.input))
      // `prepare` and a task's `run` see the queue's abort signal, as an Agent Invocation does.
      const abortSignal = accepted.input.abortSignal ? AbortSignal.any([accepted.input.abortSignal, ownershipAbort.signal]) : ownershipAbort.signal
      const prepared = await Promise.race([prepareAgentTriggerInvocation({ ...accepted, input: { ...accepted.input, abortSignal } }, routeAgentInvocationName(agent, routeAgentIdentity(handlerOptions))), executionTimeout])
      if (isResolvedAgentTriggerHandledInvocation(prepared)) {
        invocation = undefined
        handledResponse = prepared.response
        handledReason = await handledResponseReason(handledResponse)
        const retryReason = handledResponse.status >= 500 ? handledReason : undefined
        if (handledResponse.body) await Promise.race([
          handledResponse.body.pipeTo(new WritableStream(), { signal: ownershipAbort.signal }),
          executionTimeout,
        ])
        // A 5xx answer such as `retryLater()` retries the delivery. Its reason goes into the error.
        if (handledResponse.status >= 500) throw agentDiagnostics.AGENT_WEBHOOK_HANDLED_RETRY({ phase: "delivery", status: handledResponse.status, reason: retryReason })
      }
      else {
        invocation = { input: prepared.input, run: prepared.run }
        reconcileSignal ??= prepared.input.abortSignal
        if (prepared.agent) executionAgent = prepared.agent
      }
    }
    if (invocation) {
      failedInvocation = { ...invocation, ...(executionAgent !== agent ? { agentName: taskAgentIdentity(executionAgent).name } : {}) }
      armExecutionTimeout(webhookQueueExecutionTimeout(executionAgent, invocation.input))
      invocationRunId = invocation.run?.runId
      if (channelDelivery) await Promise.race([
        recordChannelDeliveryEvidence(channelDelivery, {
          attempt: delivery.attempts + 1,
          type: "invocation.started",
          runId: invocationRunId,
        }),
        executionTimeout,
      ])
      invocationStarted = true
      const baseRunContext = createRuntimeContext(
        request,
        invocation.run,
        waitUntil,
        handlerOptions.cloudflare,
        handlerOptions.runtime,
        handlerOptions.capabilities,
        executionAgent !== agent ? taskAgentIdentity(executionAgent) : routeAgentIdentity(handlerOptions),
      )
      const deliveryRunContext = channelDelivery ? withAgentChannelDelivery(baseRunContext, channelDelivery) : baseRunContext
      // A shutdown requeue can keep its attempt count, so every lease may reopen an earlier failed Invocation.
      const runContext = {
        ...deliveryRunContext,
        [queuedAgentInvocation]: { reopenFailed: true, retryPending: delivery.attempts + 1 < maxWebhookQueueAttempts },
      }
      await runWithRuntimeCloudflareEnv(runContext, async () => {
        const invocationStartup = startAgentInvocation(
          // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
          executionAgent as never,
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          runContext as never,
          // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
          {
            ...invocation.input,
            abortSignal: invocation.input.abortSignal ? AbortSignal.any([invocation.input.abortSignal, ownershipAbort.signal]) : ownershipAbort.signal,
          } as never,
          { runId: invocation.run?.runId },
        )
        const controller = await Promise.race([
          invocationStartup,
          executionTimeout,
        ]).catch(async (error) => {
          if (executionTimedOut) {
            const lateFence = webhookFence
            retainWebhookFence = Boolean(lateFence)
            // A startup that ignores the abort signal can still return a controller after the queue has failed the delivery.
            const lateReconciliation = (async () => {
              try {
                // Keep the startup promise attached until the provider returns a
                // controller. Releasing the fence while startup is still running
                // would allow a same-key delivery to overlap provider work.
                // Keep the durable fence until startup settles. The reconciliation
                // deadline applies only after a controller exists and cannot release
                // same-key work while the provider startup promise is still pending.
                const controller = await invocationStartup
                const cancellation = await controller.cancel(error).catch(() => undefined)
                if (cancellation?.outcome === "invalid-state") return

                // Some workflow providers cannot cancel a run after startup. Keep the late
                // invocation visible to the concurrency owner and reconcile it until the
                // provider reports a terminal state. The durable fence prevents another
                // worker from claiming same-key work while this invocation remains active.
                const lateCompletion = reconcileLateInvocation(controller)
                const unregister = delivery.concurrencyKey
                  ? registerActiveAgentInvocation(`${backendId}:${delivery.concurrencyKey}`, controller, lateCompletion, activeInvocationScope)
                  : () => undefined
                try {
                  await lateCompletion
                }
                finally {
                  unregister()
                }
              }
              finally {
                if (lateFence) {
                  stopWebhookFenceHeartbeat?.()
                  stopWebhookFenceHeartbeat = undefined
                  await state.releaseLock(lateFence).catch(() => undefined)
                  webhookFence = undefined
                }
              }
            })().catch(() => undefined)
            void lateReconciliation
          }
          throw error
        })
        invocationRunId ??= controller.id
        const result = awaitAgentInvocationResult(controller)
        const settlement = result.then(async (output) => {
          if (!isWorkflowRun(output) || output.status !== "queued") await runContext.flushWaitUntil?.()
          return output
        })
        const activeCompletion = new Promise<void>((resolve, reject) => {
          resolveActiveCompletion = resolve
          rejectActiveCompletion = reject
        })
        void activeCompletion.catch(() => undefined)
        const unregister = delivery.concurrencyKey
          ? registerActiveAgentInvocation(`${backendId}:${delivery.concurrencyKey}`, controller, activeCompletion, activeInvocationScope)
          : () => undefined
        const unregisterOnOwnershipLoss = () => unregister()
        if (ownershipAbort.signal.aborted) unregisterOnOwnershipLoss()
        else
          ownershipAbort.signal.addEventListener("abort", unregisterOnOwnershipLoss, {
            once: true,
          })
        try {
          await Promise.race([settlement, executionTimeout])
        }
        catch (error) {
          if (executionTimedOut) {
            const lateFence = webhookFence
            retainWebhookFence = Boolean(lateFence)
            const lateReconciliation = (async () => {
              try {
                const cancellation = await controller.cancel(error).catch(() => undefined)
                if (cancellation?.outcome === "invalid-state") return

                // Some workflow providers cannot cancel a run after startup. Keep the late
                // invocation visible to the concurrency owner and reconcile it until the
                // provider reports a terminal state. The durable fence prevents another
                // worker from claiming same-key work while this invocation remains active.
                const lateCompletion = reconcileLateInvocation(controller)
                const lateUnregister = delivery.concurrencyKey
                  ? registerActiveAgentInvocation(`${backendId}:${delivery.concurrencyKey}`, controller, lateCompletion, activeInvocationScope)
                  : () => undefined
                try {
                  await lateCompletion
                }
                finally {
                  lateUnregister()
                }
              }
              finally {
                if (lateFence) {
                  stopWebhookFenceHeartbeat?.()
                  stopWebhookFenceHeartbeat = undefined
                  await state.releaseLock(lateFence).catch(() => undefined)
                  webhookFence = undefined
                }
              }
            })().catch(() => undefined)
            void lateReconciliation
          }
          throw error
        }
        finally {
          ownershipAbort.signal.removeEventListener("abort", unregisterOnOwnershipLoss)
          unregister()
        }
      })
    }
    if (!(await state.completeWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken))) {
      throw agentDiagnostics.AGENT_R0783({ message: "[vitehub] Webhook queue completion lost its lease." })
    }
    if (channelDelivery)
      await settleChannelDeliveryInvocation(channelDelivery, invocationStarted ? "completed" : undefined, handledResponse && !handledResponse.ok ? "rejected" : "completed", {
        attempt: delivery.attempts + 1,
        ...(handledReason ? { reason: handledReason } : {}),
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        ...(invocationStarted ? { runId: (delivery.invocation?.run as AgentRunMetadata | undefined)?.runId } : {}),
      })
    resolveActiveCompletion?.()
  } catch (error) {
    rejectActiveCompletion?.(error)
    // A user cancellation is final. A retry would run the cancelled Invocation again.
    if (!executionTimedOut && await queuedWebhookInvocationCancelled(executionAgent, handlerOptions, invocationRunId, error)) {
      await rollbackQueuedDispatchOrder(state, delivery)
      if (await state.completeWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken) && channelDelivery) {
        await settleChannelDeliveryInvocation(channelDelivery, invocationStarted ? "failed" : undefined, "failed", {
          attempt: delivery.attempts + 1,
          error: channelDeliveryError(error),
          runId: invocationRunId,
        })
      }
      return
    }
    if (executionTimedOut || (!lifecycleSignal.aborted && delivery.attempts + 1 >= maxWebhookQueueAttempts)) {
      const failedInvocationWithRun = { ...failedInvocation }
      if (!invocationStarted) delete failedInvocationWithRun.run
      else if (failedInvocationWithRun.run === undefined && invocationRunId) failedInvocationWithRun.run = { runId: invocationRunId }
      const failureError = executionTimedOut && executionTimeoutError ? executionTimeoutError : error
      if (await deliverQueuedWebhookFailure(agent, state, handlerOptions, delivery, failureError, delivery.attempts + 1, failedInvocationWithRun, invocationStarted)) {
        if (channelDelivery)
          await settleChannelDeliveryInvocation(channelDelivery, invocationStarted ? "failed" : undefined, "failed", {
            attempt: delivery.attempts + 1,
            error: channelDeliveryError(error),
            // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
            ...(invocationStarted ? { runId: (delivery.invocation?.run as AgentRunMetadata | undefined)?.runId } : {}),
            // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          })
        console.error(
          `[vitehub] Queued webhook delivery "${delivery.deliveryId}" failed after ${maxWebhookQueueAttempts} attempts and will not be retried.`,
          error,
        )
      }
      return
    }
    const retryDelay = lifecycleSignal.aborted ? 0 : Math.min(60_000, defaultWebhookQueueRetryMs * 2 ** Math.min(delivery.attempts, 6))
    const retryAt = Date.now() + retryDelay
    if (await state.retryWebhookDelivery(delivery.scope, delivery.deliveryId, delivery.leaseToken, retryAt, { incrementAttempts: !lifecycleSignal.aborted })) {
      if (channelDelivery && invocationStarted)
        await recordChannelDeliveryEvidence(channelDelivery, {
          attempt: delivery.attempts + 1,
          error: channelDeliveryError(error),
          type: "invocation.failed",
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          runId: (delivery.invocation?.run as AgentRunMetadata | undefined)?.runId,
        })
      if (channelDelivery)
        await recordChannelDeliveryEvidence(channelDelivery, {
          attempt: delivery.attempts + 1,
          type: "retrying",
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          ...(invocationStarted ? { runId: (delivery.invocation?.run as AgentRunMetadata | undefined)?.runId } : {}),
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        })
      if (lifecycleSignal.aborted) return retryAt
      console.error(
        JSON.stringify({
          scope: "vitehub.channel.delivery",
          event: "retry.scheduled",
          deliveryId: delivery.channelDeliveryId,
          providerDeliveryId: delivery.deliveryId,
          attempt: delivery.attempts + 1,
          error: channelDeliveryError(error),
          retryAt: new Date(retryAt).toISOString(),
        }),
      )
      return retryAt
    }
    // A failed retry transition means this worker no longer owns the lease.
    // The worker that reclaimed it owns the eventual terminal evidence.
    if (channelDelivery) detachAgentChannelDelivery(channelDelivery)
  } finally {
    releaseReconcileRun(reconcileSignal)
    if (executionTimeoutTimer) clearTimeout(executionTimeoutTimer)
    lifecycleSignal.removeEventListener("abort", stopForLifecycle)
    stopHeartbeat()
    if (!retainWebhookFence) {
      stopWebhookFenceHeartbeat?.()
      if (webhookFence) void state.releaseLock(webhookFence).catch(() => undefined)
    }
  }
}

async function resolveChatAdapters(options: AgentChatOptions | undefined, context: ViteAgentRouteRuntimeContext): Promise<Record<string, Adapter>> {
  const adapters = await resolveMaybe(
    // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
    options?.platforms as MaybeResolvable<Record<string, MaybeResolvable<Adapter, ViteAgentRouteRuntimeContext>>, ViteAgentRouteRuntimeContext> | undefined,
    context,
  )
  const resolved: Record<string, Adapter> = {}
  for (const [name, adapter] of Object.entries(adapters || {})) {
    const value = await resolveMaybe(adapter, context)
    if (value) resolved[name] = value
  }
  return resolved
}

function resolveChatAdapterName(adapters: Record<string, Adapter>, registration: AgentWebhookRegistrationDefinition): string | undefined {
  if (registration.adapter && adapters[registration.adapter]) return registration.adapter
  if (registration.channelId && adapters[registration.channelId]) return registration.channelId
  if (adapters[registration.provider]) return registration.provider
  if (registration.id && adapters[registration.id]) return registration.id
  return undefined
}

function resolveDiscordAdapters(adapters: Record<string, Adapter>): [string, Adapter][] {
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  return Object.entries(adapters).filter(([name, adapter]) => name === "discord" || (adapter as { name?: unknown }).name === "discord")
}

async function resolveDiscordWebhookRegistration(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  adapters: Record<string, Adapter>,
  adapterName: string,
): Promise<AgentWebhookRegistrationDefinition | undefined> {
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const triggers = await resolveAgentTriggers(agent as never, context as never)
  const matches = Object.values(triggers).flatMap((trigger) =>
    (trigger.webhooks || []).filter((registration) => registration.provider === "discord" && resolveChatAdapterName(adapters, registration) === adapterName),
  )
  return matches.length === 1 ? matches[0] : undefined
}

function chatRegistrationOrigin(registration: AgentWebhookRegistrationDefinition): string {
  return registration.channelId || registration.provider
}

function objectWithoutUndefined<T extends Record<string, unknown>>(value: T): T {
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}

function fallbackWebhookFromRequest(request: Request): string | undefined {
  return new URL(request.url).pathname.split("/").filter(Boolean).at(-1) || undefined
}

async function collectAgentOutput(
  result: unknown,
  onProgress?: (event: unknown) => void,
  onToolResult?: (result: AgentToolStepItem) => void,
): Promise<string> {
  if (result instanceof Response) {
    if (result.headers.get("content-type")?.includes("application/json")) {
      const body = await result
        .clone()
        .json()
        .catch(() => undefined)
      if (isRuntimeRecord(body) && typeof body.text === "string") {
        return body.text
      }
    }
    return await result.text()
  }

  if (result && typeof result === "object" && !isAsyncIterable(result) && !hasTraceableStreamResult(result)) {
    const descriptor = Object.getOwnPropertyDescriptor(result, "text")
    const text = descriptor && "value" in descriptor ? descriptor.value : undefined
    if (typeof text === "string") return text.trim()
  }

  let explicitPhaseSeen = false
  let finalText = ""
  let finalTextId: string | undefined
  let unphasedText = ""
  for await (const event of streamAgentOutputToEvents(result)) {
    onProgress?.(event)
    if (event.type === "text-delta") {
      if (event.phase === undefined) {
        if (!explicitPhaseSeen) unphasedText += event.text
      } else {
        explicitPhaseSeen = true
        unphasedText = ""
        if (event.phase === "final") {
          const next = appendLatestFinalText(finalText, finalTextId, event)
          finalText = next.text
          finalTextId = next.identity
        }
      }
    }
    if (event.type === "tool-result" && !event.error) {
      onToolResult?.({
        output: event.output,
        toolCallId: event.id,
        toolName: event.name,
      })
    }
    if (event.type === "error") {
      throw agentDiagnostics.AGENT_R0784({ message: event.error })
    }
  }
  return (explicitPhaseSeen ? finalText : unphasedText).trim()
}

const manualDeliveryProgressDrainTimeoutMs = 100

function progressSummaryFromEvent(event: unknown): string | undefined {
  if (!isRuntimeRecord(event) || event.type !== "data-progress-summary") return
  const summary = isRuntimeRecord(event.data) && typeof event.data.summary === "string" ? event.data.summary.trim() : ""
  return summary || undefined
}

function createManualDeliveryProgressUpdater(
  manualDelivery: { placeholder?: unknown },
  waitUntil: AgentWaitUntil,
  abortSignal?: AbortSignal,
  options?: { footer?: string, intervalMs?: number, updates?: "commentary" },
): {
  finish: () => Promise<void>
  update: (event: unknown) => void
} {
  let latest: string | undefined
  let commentary = ""
  let commentaryId: unknown
  let active = true
  let draining: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastUpdateAt = 0

  const textFromEvent = (event: unknown): string | undefined => {
    if (options?.updates === "commentary") {
      // Codex sends most of its live progress as reasoning summaries, such as "**Inspecting the config**".
      // Only a provider Driver emits `reasoning-delta`; reasoning text that a custom Driver marks with a phase stays hidden.
      const progress = isRuntimeRecord(event) && typeof event.text === "string"
        && ((event.type === "text-delta" && event.phase === "commentary") || event.type === "reasoning-delta")
      if (!progress) return
      // Show the current step, not the whole run: a new commentary segment replaces the previous one.
      if (event.id !== undefined) {
        if (commentaryId !== undefined && event.id !== commentaryId) commentary = ""
        commentaryId = event.id
      }
      commentary += event.text
      return commentary.trim() || undefined
    }
    return progressSummaryFromEvent(event)
  }

  const drain = async () => {
    if (!active || !latest || !manualDelivery.placeholder) return
    const summary = latest
    latest = undefined
    await replaceManualDeliveryPlaceholder(manualDelivery.placeholder, {
      markdown: `${summary}${options?.footer ?? ""}`,
    }).catch(() => false)
    lastUpdateAt = Date.now()
  }
  const startDrain = () => {
    if (draining) return
    const intervalMs = options?.intervalMs ?? 0
    const delay = Math.max(0, intervalMs - (Date.now() - lastUpdateAt))
    if (delay > 0) {
      if (!timer) timer = setTimeout(() => {
        timer = undefined
        startDrain()
      }, delay)
      return
    }
    draining = drain().finally(() => {
      draining = undefined
      if (active && latest && manualDelivery.placeholder) startDrain()
    })
  }

  return {
    async finish() {
      active = false
      if (timer) clearTimeout(timer)
      if (!draining) return

      let timeout: ReturnType<typeof setTimeout> | undefined
      const drained = await Promise.race([
        draining.then(() => true),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), manualDeliveryProgressDrainTimeoutMs)
        }),
      ])
      if (timeout) clearTimeout(timeout)
      if (drained || !manualDelivery.placeholder) return

      const stalePlaceholder = manualDelivery.placeholder
      manualDelivery.placeholder = undefined
      if (abortSignal?.aborted) {
        waitUntil(deleteManualDeliveryPlaceholder(stalePlaceholder).catch(() => undefined))
        return
      }
      const cleanup = draining.then(async () => {
        await deleteManualDeliveryPlaceholder(stalePlaceholder).catch(() => undefined)
      })
      waitUntil(cleanup)
    },
    update(event) {
      if (!manualDelivery.placeholder) return
      const summary = textFromEvent(event)
      if (!summary) return
      latest = summary
      startDrain()
    },
  }
}

type ChatTextStream = AsyncIterable<string> & {
  getText: () => string
}

interface ChatTextStreamController {
  close: () => void
  discard: () => void
  fail: (error: unknown) => void
  stream: ChatTextStream
  write: (text: string) => void
}

const discordMaxContentLength = 2000
const discordLongContentModeSymbol = Symbol.for("vitehub.discord.longContent.mode")

function startChatTypingRefresh(thread: Thread, context: ViteAgentRouteRuntimeContext): ChatTypingRefresh {
  let stopped = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  let wake: (() => void) | undefined
  let cancelTypingWait: (() => void) | undefined

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve
      timeout = setTimeout(() => {
        timeout = undefined
        wake = undefined
        resolve()
      }, ms)
    })

  const boundedStartTyping = async () => {
    let limit: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        thread.startTyping().catch(() => undefined),
        new Promise<void>((resolve) => {
          cancelTypingWait = resolve
          limit = setTimeout(resolve, chatTypingRefreshTimeoutMs)
        }),
      ])
    } finally {
      cancelTypingWait = undefined
      if (limit) {
        clearTimeout(limit)
      }
    }
  }

  const task = (async () => {
    while (!stopped) {
      await boundedStartTyping()
      if (!stopped) {
        await sleep(chatTypingRefreshIntervalMs)
      }
    }
  })()

  context.waitUntil(task)

  return {
    stop() {
      if (stopped) return
      stopped = true
      if (timeout) {
        clearTimeout(timeout)
        timeout = undefined
      }
      cancelTypingWait?.()
      wake?.()
      wake = undefined
    },
  }
}

function createChatTextStream(): ChatTextStreamController {
  const chunks: string[] = []
  let collected = ""
  let discarded = false
  let failure: unknown
  let finished = false
  let wake: (() => void) | undefined
  const notify = () => {
    wake?.()
    wake = undefined
  }
  const stream: ChatTextStream = {
    async *[Symbol.asyncIterator]() {
      try {
        for (;;) {
          if (chunks.length) {
            yield chunks.shift()!
            continue
          }
          if (failure !== undefined) throw failure
          if (finished) return
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
      } finally {
        if (!finished) {
          discarded = true
          chunks.length = 0
        }
      }
    },
    getText: () => collected,
  }
  return {
    close() {
      if (finished) return
      finished = true
      notify()
    },
    discard() {
      discarded = true
      chunks.length = 0
      finished = true
      notify()
    },
    fail(error) {
      if (finished) return
      failure = error
      notify()
    },
    stream,
    write(text) {
      if (!text || discarded || finished) return
      collected += text
      chunks.push(text)
      notify()
    },
  }
}

function streamAgentOutputToChatText(result: Promise<unknown>, onToolResult?: (result: AgentToolStepItem) => void): ChatTextStream {
  let collected = ""
  return {
    async *[Symbol.asyncIterator]() {
      const output = await result
      if (output instanceof Response) {
        if (output.headers.get("content-type")?.includes("application/json")) {
          const body = await output
            .clone()
            .json()
            .catch(() => undefined)
          if (isRuntimeRecord(body)) {
            if (typeof body.text === "string") {
              collected += body.text
              yield body.text
            }
            return
          }
        }
        const bodyText = await output.text()
        collected += bodyText
        yield bodyText
        return
      }

      for await (const event of streamAgentOutputToEvents(output)) {
        if (event.type === "tool-result" && !event.error) {
          onToolResult?.({
            output: event.output,
            toolCallId: event.id,
            toolName: event.name,
          })
        }
        if (event.type === "text-delta") {
          collected += event.text
          yield event.text
        }
        if (event.type === "error") {
          throw agentDiagnostics.AGENT_R0785({ message: event.error })
        }
      }
    },
    getText: () => collected,
  }
}

function streamAgentOutputToChatReplies(
  result: Promise<unknown>,
  options: {
    commentary: "hidden" | "message"
    onCommentary: (stream: ChatTextStream, discard: () => void) => void
    onFinal: (stream: ChatTextStream) => void
    onToolResult?: (result: AgentToolStepItem) => void
  },
): { completion: Promise<void> } {
  const commentary = createChatTextStream()
  const final = createChatTextStream()
  let commentaryStarted = false
  let finalStarted = false
  let explicitPhaseSeen = false
  const unphasedText: string[] = []
  const startFinal = () => {
    if (finalStarted) return
    finalStarted = true
    commentary.close()
    options.onFinal(final.stream)
  }
  const completion = (async () => {
    try {
      const output = await result
      const events =
        output instanceof Response
          ? (async function* () {
              for await (const text of streamAgentOutputToChatText(Promise.resolve(output))) {
                // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
                yield { phase: undefined, text, type: "text-delta" as const }
              }
            })()
          : streamAgentOutputToEvents(output)
      for await (const event of events) {
        if (event.type === "tool-result" && !event.error) {
          options.onToolResult?.({
            output: event.output,
            toolCallId: event.id,
            toolName: event.name,
          })
        }
        if (event.type === "error") throw agentDiagnostics.AGENT_R0786({ message: event.error })
        if (event.type !== "text-delta" || !event.text) continue
        if (event.phase === undefined) {
          if (!explicitPhaseSeen) unphasedText.push(event.text)
          continue
        }
        explicitPhaseSeen = true
        unphasedText.length = 0
        if (event.phase === "commentary" && !finalStarted) {
          if (options.commentary === "message" && !commentaryStarted) {
            commentaryStarted = true
            options.onCommentary(commentary.stream, commentary.discard)
          }
          if (commentaryStarted) commentary.write(event.text)
          continue
        }
        if (event.phase !== "final") continue
        startFinal()
        final.write(event.text)
      }
      if (!explicitPhaseSeen && unphasedText.length) {
        startFinal()
        for (const text of unphasedText) final.write(text)
      }
    } catch (error) {
      commentary.fail(error)
      final.fail(error)
      throw error
    } finally {
      commentary.close()
      final.close()
    }
  })()
  return { completion }
}

function chatStreamPostable(thread: Thread, response: ChatTextStream): ChatTextStream | StreamingPlan {
  return thread.adapter.stream ? new StreamingPlan(response, { updateIntervalMs: chatNativeStreamUpdateIntervalMs }) : response
}

function discordLongContentMode(adapter: Adapter): "split" | undefined {
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  return (adapter as Adapter & { [discordLongContentModeSymbol]?: "split" })[discordLongContentModeSymbol]
}

function splitContentAtLimit(content: string, limit: number): string[] {
  const parts: string[] = []
  let rest = content.trimEnd()
  while (rest.length > limit) {
    let index = -1
    for (const marker of ["\n\n", "\n"]) {
      index = rest.lastIndexOf(marker, limit)
      if (index > 0) {
        index += marker.length
        break
      }
    }
    if (index <= 0) {
      for (let i = limit; i > 0; i--) {
        if (/\s/.test(rest[i] || "")) {
          index = i + 1
          break
        }
      }
    }
    if (index <= 0) index = limit
    parts.push(rest.slice(0, index).trimEnd())
    rest = rest.slice(index).trimStart()
  }
  if (rest) parts.push(rest)
  return parts
}

function discordContentParts(content: string): string[] {
  if (content.length <= discordMaxContentLength) return [content]
  let total = Math.ceil(content.length / (discordMaxContentLength - " (1/1)".length))
  while (true) {
    const markerLength = ` (${total}/${total})`.length
    const parts = splitContentAtLimit(content, discordMaxContentLength - markerLength)
    if (parts.length === total) {
      return parts.map((part, index) => `${part} (${index + 1}/${total})`)
    }
    total = parts.length
  }
}

function hasChatFiles(postable: AdapterPostableMessage): boolean {
  if (typeof postable !== "object" || postable === null || postable === null) return false
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const value = postable as { attachments?: unknown[]; files?: unknown[] }
  return (Array.isArray(value.attachments) && value.attachments.length > 0) || (Array.isArray(value.files) && value.files.length > 0)
}

function renderDiscordPostable(adapter: Adapter, postable: AdapterPostableMessage): string | undefined {
  if (hasChatFiles(postable)) return undefined
  if (typeof postable === "object" && postable !== null && ("card" in postable || "type" in postable)) return undefined
  const adapterBoundary: unknown = adapter
  // SAFETY: Chat SDK adapters may expose this optional converter extension; optional access preserves adapters without it.
  const converter = (adapterBoundary as Adapter & { formatConverter?: { renderPostable?: (message: AdapterPostableMessage) => string } }).formatConverter
  if (converter?.renderPostable) {
    return convertEmojiPlaceholders(converter.renderPostable(postable), "discord")
  }
  if (typeof postable === "string") return postable
  if (typeof postable === "object" && postable !== null && "raw" in postable && typeof postable.raw === "string") return postable.raw
  if (typeof postable === "object" && postable !== null && "markdown" in postable && typeof postable.markdown === "string") return postable.markdown
}

async function postDiscordSplitContent(thread: Thread, postable: AdapterPostableMessage, abortSignal?: AbortSignal): Promise<boolean> {
  if (discordLongContentMode(thread.adapter) !== "split") return false
  const rendered = renderDiscordPostable(thread.adapter, postable)
  if (!rendered || rendered.length <= discordMaxContentLength) return false
  const sentMessages: unknown[] = []
  for (const part of discordContentParts(rendered)) {
    const sent = await thread.post({ raw: part })
    sentMessages.push(sent)
    if (abortSignal?.aborted) {
      await Promise.allSettled(sentMessages.map(deleteManualDeliveryPlaceholder))
      abortSignal.throwIfAborted()
    }
  }
  return true
}

async function finishDiscordSplitStream(thread: Thread, sent: unknown, markdown: string, abortSignal?: AbortSignal): Promise<void> {
  if (!markdown || discordLongContentMode(thread.adapter) !== "split") return
  const rendered = renderDiscordPostable(thread.adapter, { markdown })
  if (!rendered || rendered.length <= discordMaxContentLength) return
  const [first, ...rest] = discordContentParts(rendered)
  const sentMessages = sent ? [sent] : []
  if (first && sent && typeof sent === "object" && "edit" in sent && typeof sent.edit === "function") {
    await sent.edit({ attachments: [], raw: first })
  } else if (first) {
    sentMessages.push(await thread.post({ raw: first }))
  }
  if (abortSignal?.aborted) {
    await Promise.allSettled(sentMessages.map(deleteManualDeliveryPlaceholder))
    abortSignal.throwIfAborted()
  }
  for (const part of rest) {
    abortSignal?.throwIfAborted()
    sentMessages.push(await thread.post({ raw: part }))
    if (abortSignal?.aborted) {
      await Promise.allSettled(sentMessages.map(deleteManualDeliveryPlaceholder))
      abortSignal.throwIfAborted()
    }
  }
}

function sentMessageText(sent: unknown): string {
  return sent && typeof sent === "object" && "text" in sent && typeof sent.text === "string" ? sent.text : ""
}

async function removeAbortedChatDelivery(sent: unknown, abortSignal?: AbortSignal): Promise<void> {
  if (!abortSignal?.aborted) return
  await deleteManualDeliveryPlaceholder(sent)
  abortSignal.throwIfAborted()
}

async function settleChatCleanup(task: Promise<unknown>, maximumDeadline?: number, abortSignal?: AbortSignal): Promise<void> {
  const abortableTask = abortSignal
    ? new Promise<unknown>((resolve, reject) => {
        const onAbort = () => {
          abortSignal.removeEventListener("abort", onAbort)
          reject(abortSignal.reason)
        }
        abortSignal.addEventListener("abort", onAbort, { once: true })
        task.then(
          (value) => {
            abortSignal.removeEventListener("abort", onAbort)
            resolve(value)
          },
          (error) => {
            abortSignal.removeEventListener("abort", onAbort)
            reject(error)
          },
        )
        if (abortSignal.aborted) onAbort()
      })
    : task
  await enforceChatInvocationTimeout(abortableTask, maximumDeadline === undefined ? undefined : Math.max(0, maximumDeadline - Date.now())).catch(
    () => undefined,
  )
}

async function postChatStream(
  thread: Thread,
  response: ChatTextStream,
  fallback: string | null | undefined,
  waitUntil: AgentWaitUntil,
  abortSignal?: AbortSignal,
  maximumDeadline?: number,
): Promise<void> {
  if (fallback) fallback = formatChannelCitationText(fallback)
  const originalResponse = response
  response = {
    getText: () => formatChannelCitationText(stripEchoedChatMessageMetadata(originalResponse.getText())),
    [Symbol.asyncIterator]: () => formatChannelCitationStream(transformChannelTextStream(originalResponse, createChatMetadataEchoFilter))[Symbol.asyncIterator](),
  }
  abortSignal?.throwIfAborted()
  let sent: unknown
  if (fallback === undefined) {
    // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
    sent = await thread.post(chatStreamPostable(thread, response) as never)
    await removeAbortedChatDelivery(sent, abortSignal)
    await finishDiscordSplitStream(thread, sent, response.getText() || sentMessageText(sent), abortSignal)
    await removeAbortedChatDelivery(sent, abortSignal)
    return
  }

  if (thread.adapter.stream) {
    const adapter = thread.adapter
    const nativeStream = adapter.stream!.bind(adapter)
    const placeholder = fallback === null ? Promise.resolve(undefined) : adapter.postMessage(thread.id, fallback)
    let cleared = false
    let clearing: Promise<void> | undefined
    let clearRequested = false
    const clearPlaceholder = async () => {
      if (cleared) return
      if (clearing) return clearing
      clearing = settleChatCleanup(
        placeholder.then(async (message) => {
          if (!message?.id) return
          await adapter.deleteMessage(message.threadId || thread.id, message.id)
          cleared = true
        }),
        maximumDeadline,
        abortSignal,
      ).finally(() => {
        clearing = undefined
      })
      return clearing
    }
    const finishPlaceholder = () => {
      waitUntil(clearPlaceholder().then(() => (cleared || abortSignal?.aborted ? undefined : clearPlaceholder())))
    }
    abortSignal?.addEventListener("abort", finishPlaceholder, { once: true })
    const nativeResponse: ChatTextStream = {
      getText: response.getText,
      async *[Symbol.asyncIterator]() {
        for await (const chunk of response) {
          // Consuming a native stream chunk means the adapter has visible output to replace the fallback.
          if (!clearRequested) {
            clearRequested = true
            void clearPlaceholder()
          }
          yield chunk
        }
      },
    }
    // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
    const chatThread = thread as Thread & {
      _adapter?: Adapter
      _fallbackStreamingPlaceholderText?: string | null
    }
    const previousAdapter = chatThread._adapter
    const previousFallback = chatThread._fallbackStreamingPlaceholderText
    // Chat SDK does not expose whether native streaming was accepted (https://github.com/vercel/chat/issues/1178).
    chatThread._adapter = new Proxy(adapter, {
      get(target, property) {
        if (property === "stream") {
          return async (...args: Parameters<typeof nativeStream>) => {
            const raw = await nativeStream(...args)
            return raw
          }
        }
        if (property === "postMessage" && fallback !== null) {
          return async (...args: Parameters<Adapter["postMessage"]>) => {
            if (args[0] === thread.id && args[1] === fallback) {
              const message = await placeholder
              if (message) {
                cleared = true
                return message
              }
            }
            return adapter.postMessage(...args)
          }
        }
        const value = Reflect.get(target, property, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    chatThread._fallbackStreamingPlaceholderText = fallback
    try {
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      sent = await thread.post(chatStreamPostable(thread, nativeResponse) as never)
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      await removeAbortedChatDelivery(sent, abortSignal)
      await finishDiscordSplitStream(thread, sent, response.getText() || sentMessageText(sent), abortSignal)
      await removeAbortedChatDelivery(sent, abortSignal)
    } finally {
      abortSignal?.removeEventListener("abort", finishPlaceholder)
      chatThread._adapter = previousAdapter
      chatThread._fallbackStreamingPlaceholderText = previousFallback
      finishPlaceholder()
    }
    return
  }

  // Chat SDK has no per-stream fallback option; replace this when it exposes one
  // (https://github.com/vercel/chat/issues/1178).
  const adapter = thread.adapter
  const placeholder = fallback === null ? Promise.resolve(undefined) : adapter.postMessage(thread.id, fallback)
  const clearPlaceholder = () => {
    waitUntil(
      settleChatCleanup(
        placeholder.then(async (message) => {
          if (message?.id) await adapter.deleteMessage(message.threadId || thread.id, message.id)
        }),
        maximumDeadline,
        abortSignal,
      ),
    )
  }
  abortSignal?.addEventListener("abort", clearPlaceholder, { once: true })
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const chatThread = thread as Thread & {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    _adapter?: Adapter
    _fallbackStreamingPlaceholderText?: string | null
  }
  const previousAdapter = chatThread._adapter
  const previous = chatThread._fallbackStreamingPlaceholderText
  chatThread._adapter = new Proxy(adapter, {
    get(target, property) {
      if (property === "postMessage" && fallback !== null) {
        return async (...args: Parameters<Adapter["postMessage"]>) => {
          if (args[0] === thread.id && args[1] === fallback) {
            return await placeholder
          }
          return adapter.postMessage(...args)
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  chatThread._fallbackStreamingPlaceholderText = fallback
  try {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    sent = await thread.post(chatStreamPostable(thread, response) as never)
    await removeAbortedChatDelivery(sent, abortSignal)
    await finishDiscordSplitStream(thread, sent, response.getText() || sentMessageText(sent), abortSignal)
    await removeAbortedChatDelivery(sent, abortSignal)
  } finally {
    abortSignal?.removeEventListener("abort", clearPlaceholder)
    chatThread._adapter = previousAdapter
    chatThread._fallbackStreamingPlaceholderText = previous
  }
}

function randomToken(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function isExpired(expiresAt: number | null | undefined): boolean {
  return typeof expiresAt === "number" && expiresAt <= Date.now()
}

class ViteHubInMemoryChatStateAdapter implements StateAdapter {
  readonly durable = false
  private cache = new Map<string, { expiresAt?: number; value: unknown }>()
  private connected = false
  private lists = new Map<string, Array<{ expiresAt?: number; value: unknown }>>()
  private locks = new Map<string, Lock>()
  private queues = new Map<string, QueueEntry[]>()
  private subscriptions = new Set<string>()

  async mutateWithLock(lock: Lock, mutations: readonly AgentStateCacheMutation[]): Promise<boolean> {
    this.ensureConnected()
    const held = this.locks.get(lock.threadId)
    if (!held || held.token !== lock.token || isExpired(held.expiresAt)) return false
    for (const mutation of mutations) {
      if (mutation.type === "delete") this.cache.delete(mutation.key)
      else this.cache.set(mutation.key, { value: mutation.value })
    }
    return true
  }

  async acquireLock(threadId: string, ttlMs: number): Promise<Lock | null> {
    this.ensureConnected()
    const existing = this.locks.get(threadId)
    if (existing && !isExpired(existing.expiresAt)) return null
    const lock = { expiresAt: Date.now() + ttlMs, threadId, token: randomToken() }
    this.locks.set(threadId, lock)
    return lock
  }

  async appendToList(key: string, value: unknown, options?: { maxLength?: number; ttlMs?: number }): Promise<void> {
    this.ensureConnected()
    const expiresAt = options?.ttlMs ? Date.now() + options.ttlMs : undefined
    const list = (this.lists.get(key) || []).filter((item) => !isExpired(item.expiresAt))
    list.push({ expiresAt, value })
    if (options?.maxLength && options.maxLength > 0) {
      this.lists.set(key, list.slice(-options.maxLength))
      return
    }
    this.lists.set(key, list)
  }

  async connect(): Promise<void> {
    this.connected = true
  }

  async delete(key: string): Promise<void> {
    this.ensureConnected()
    this.cache.delete(key)
    this.lists.delete(key)
  }

  async dequeue(threadId: string): Promise<QueueEntry | null> {
    this.ensureConnected()
    const queue = (this.queues.get(threadId) || []).filter((entry) => !isExpired(entry.expiresAt))
    const entry = queue.shift() || null
    this.queues.set(threadId, queue)
    return entry
  }

  async disconnect(): Promise<void> {
    this.connected = false
  }

  async enqueue(threadId: string, entry: QueueEntry, maxSize: number): Promise<number> {
    this.ensureConnected()
    const queue = (this.queues.get(threadId) || []).filter((item) => !isExpired(item.expiresAt))
    queue.push(entry)
    const trimmed = maxSize > 0 ? queue.slice(-maxSize) : queue
    this.queues.set(threadId, trimmed)
    return trimmed.length
  }

  async queuePeek(threadId: string): Promise<QueueEntry | null> {
    this.ensureConnected()
    return (this.queues.get(threadId) || []).find((entry) => !isExpired(entry.expiresAt)) || null
  }

  async queueReplaceHead(threadId: string, expected: QueueEntry | null, replacement: QueueEntry[], maxSize: number): Promise<boolean> {
    this.ensureConnected()
    const queue = (this.queues.get(threadId) || []).filter((entry) => !isExpired(entry.expiresAt))
    if (JSON.stringify(queue[0] || null) !== JSON.stringify(expected)) return false
    const next = [...replacement, ...queue.slice(expected === null ? 0 : 1)]
    this.queues.set(threadId, maxSize > 0 ? next.slice(-maxSize) : next)
    return true
  }

  async extendLock(lock: Lock, ttlMs: number): Promise<boolean> {
    this.ensureConnected()
    const existing = this.locks.get(lock.threadId)
    if (!existing || existing.token !== lock.token || isExpired(existing.expiresAt)) return false
    existing.expiresAt = Date.now() + ttlMs
    return true
  }

  async forceReleaseLock(threadId: string): Promise<void> {
    this.ensureConnected()
    this.locks.delete(threadId)
  }

  async get<T = unknown>(key: string, parse?: (value: unknown) => T): Promise<T | null> {
    this.ensureConnected()
    const item = this.cache.get(key)
    if (!item || isExpired(item.expiresAt)) {
      this.cache.delete(key)
      return null
    }
    if (parse) return parse(item.value)
    // SAFETY: MemoryState returns the exact value previously written under this key.
    return item.value as T
  }

  async getList<T = unknown>(key: string, parse?: (value: unknown) => T): Promise<T[]> {
    this.ensureConnected()
    const list = (this.lists.get(key) || []).filter((item) => !isExpired(item.expiresAt))
    this.lists.set(key, list)
    return list.map((item) => {
      if (parse) return parse(item.value)
      // SAFETY: MemoryState returns the exact list values previously appended under this key.
      return item.value as T
    })
  }

  async isSubscribed(threadId: string): Promise<boolean> {
    this.ensureConnected()
    return this.subscriptions.has(threadId)
  }

  async queueDepth(threadId: string): Promise<number> {
    this.ensureConnected()
    const queue = (this.queues.get(threadId) || []).filter((entry) => !isExpired(entry.expiresAt))
    this.queues.set(threadId, queue)
    return queue.length
  }

  async releaseLock(lock: Lock): Promise<void> {
    this.ensureConnected()
    const existing = this.locks.get(lock.threadId)
    if (existing?.token === lock.token) this.locks.delete(lock.threadId)
  }

  async set<T = unknown>(key: string, value: T, ttlMs?: number): Promise<void> {
    this.ensureConnected()
    this.cache.set(key, { expiresAt: ttlMs ? Date.now() + ttlMs : undefined, value })
  }

  async setIfNotExists(key: string, value: unknown, ttlMs?: number): Promise<boolean> {
    this.ensureConnected()
    const existing = this.cache.get(key)
    if (existing && !isExpired(existing.expiresAt)) return false
    this.cache.set(key, { expiresAt: ttlMs ? Date.now() + ttlMs : undefined, value })
    return true
  }

  async subscribe(threadId: string): Promise<void> {
    this.ensureConnected()
    this.subscriptions.add(threadId)
  }

  async unsubscribe(threadId: string): Promise<void> {
    this.ensureConnected()
    this.subscriptions.delete(threadId)
  }

  private ensureConnected(): void {
    if (!this.connected) {
      throw agentDiagnostics.AGENT_R0787({ message: "[vitehub] In-memory Chat State is not connected. Call connect() before using state." })
    }
  }
}

const inMemoryChatStates = new Map<string, StateAdapter>()

function getInMemoryChatState(key: string): StateAdapter {
  let state = inMemoryChatStates.get(key)
  if (!state) {
    state = new ViteHubInMemoryChatStateAdapter()
    inMemoryChatStates.set(key, state)
  }
  return state
}

function withChatStateScope(state: StateAdapter, channelPrefix: string, agentPrefix: string): StateAdapter {
  const key = (value: string) => chatStateScopedKey(value, agentPrefix, channelPrefix)
  const lock = (value: Lock) => ({ ...value, threadId: key(value.threadId) })
  const scoped: StateAdapter & { durable: boolean } = {
    durable: isDurableAgentState(state),
    async acquireLock(threadId, ttlMs) {
      const acquired = await state.acquireLock(key(threadId), ttlMs)
      return acquired ? { ...acquired, threadId } : null
    },
    appendToList: (listKey, value, options) => state.appendToList(key(listKey), value, options),
    connect: () => state.connect(),
    delete: (cacheKey) => state.delete(key(cacheKey)),
    dequeue: (threadId) => state.dequeue(key(threadId)),
    disconnect: async () => {
      // Scoped views share their backing state with other Channels and process handlers.
    },
    enqueue: (threadId, entry, maxSize) => state.enqueue(key(threadId), entry, maxSize),
    extendLock: (value, ttlMs) => state.extendLock(lock(value), ttlMs),
    forceReleaseLock: (threadId) => state.forceReleaseLock(key(threadId)),
    get: (cacheKey) => state.get(key(cacheKey)),
    getList: (listKey) => state.getList(key(listKey)),
    isSubscribed: (threadId) => state.isSubscribed(key(threadId)),
    queueDepth: (threadId) => state.queueDepth(key(threadId)),
    releaseLock: (value) => state.releaseLock(lock(value)),
    set: (cacheKey, value, ttlMs) => state.set(key(cacheKey), value, ttlMs),
    setIfNotExists: (cacheKey, value, ttlMs) => state.setIfNotExists(key(cacheKey), value, ttlMs),
    subscribe: (threadId) => state.subscribe(key(threadId)),
    unsubscribe: (threadId) => state.unsubscribe(key(threadId)),
  }
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const atomic = state as Partial<ReturnType<typeof requireAtomicAgentStateQueue>>
  if (typeof atomic.queuePeek === "function" && typeof atomic.queueReplaceHead === "function") {
    Object.assign(scoped, {
      queuePeek: (threadId: string) => atomic.queuePeek!.call(state, key(threadId)),
      queueReplaceHead: (threadId: string, expected: QueueEntry | null, replacement: QueueEntry[], maxSize: number) =>
        atomic.queueReplaceHead!.call(state, key(threadId), expected, replacement, maxSize),
    })
  }
  // SAFETY: State may implement these optional methods; each is checked before forwarding.
  const leaseState = state as Partial<AtomicAgentStateLockAdapter>
  if (typeof leaseState.mutateWithLock === "function") {
    Object.assign(scoped, {
      mutateWithLock: (held: Lock, mutations: readonly AgentStateCacheMutation[]) => leaseState.mutateWithLock!.call(state, lock(held), mutations.map(mutation => ({ ...mutation, key: key(mutation.key) }))),
      ...(typeof leaseState.acquireLockWith === "function" ? {
        acquireLockWith: async (threadId: string, ttlMs: number, mutations: readonly AgentStateCacheMutation[], keys: readonly string[]) => {
          const result = await leaseState.acquireLockWith!.call(state, key(threadId), ttlMs, mutations.map(mutation => ({ ...mutation, key: key(mutation.key) })), keys.map(key))
          return { ...result, lock: result.lock ? { ...result.lock, threadId } : null }
        },
      } : {}),
      ...(typeof leaseState.releaseLockWith === "function" ? {
        releaseLockWith: (held: Lock, mutations: readonly AgentStateCacheMutation[], keys: readonly string[]) =>
          leaseState.releaseLockWith!.call(state, lock(held), mutations.map(mutation => ({ ...mutation, key: key(mutation.key) })), keys.map(key)),
      } : {}),
      ...(typeof leaseState.forCacheLocks === "function" ? {
        forCacheLocks: () => requireAtomicAgentStateLock(withChatStateScope(leaseState.forCacheLocks!.call(state), channelPrefix, agentPrefix)),
      } : {}),
    })
  }
  return scoped
}

function stateResolverOwnsScope(state: unknown): boolean {
  if (typeof state === "function") {
    // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
    return (state as typeof state & { ownsScope?: boolean }).ownsScope !== false
  }
  return isRuntimeRecord(state) && typeof state.resolve === "function"
}

function stateResolverSupportsWorkflowCustody(state: unknown): boolean {
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  return (typeof state === "function" || isRuntimeRecord(state)) && (state as { workflowCustody?: unknown }).workflowCustody === true
}

async function resolveChatState(
  options: AgentChatOptions | undefined,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  handlerOptions: AgentChannelWebhookRouteOptions,
): Promise<{ state: StateAdapter; titleKeyPrefix: string }> {
  const agentName = routeAgentIdentity(handlerOptions)?.name || context.agentIdentity?.name || "agent"
  const origin = chatRegistrationOrigin(registration)
  const agentKeyPrefix = chatStateAgentPrefix(agentName)
  const stateKeyPrefix = chatStateChannelPrefix(agentName, origin)
  const state = await resolveMaybe(
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    (options?.state ?? handlerOptions.state) as AgentChatStateResolver<ViteAgentRouteRuntimeConfig> | undefined,
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
    {
      ...context,
      chat: {
        agentName,
        stateKeyPrefix,
      },
    } as never,
  )
  if (!state) {
    return {
      state: withChatStateScope(getInMemoryChatState(agentName), stateKeyPrefix, agentKeyPrefix),
      titleKeyPrefix: "",
    }
  }
  if (options?.state === undefined && !stateResolverOwnsScope(handlerOptions.state)) {
    return {
      state: withChatStateScope(state, stateKeyPrefix, agentKeyPrefix),
      titleKeyPrefix: "",
    }
  }
  return { state, titleKeyPrefix: stateKeyPrefix }
}

async function resolveWorkflowAgentChannelDelivery(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  binding: AgentChannelDeliveryWorkflowBinding,
): Promise<AgentChannelDeliveryTracker | undefined> {
  const registration = {
    channelId: binding.channelId,
    id: binding.channelId,
    provider: binding.provider,
    stateScope: binding.stateScope,
  }
  const handlerOptions = (await agentChannelDeliveryWorkflowStateResolver()?.(context, binding)) || {}
  const webhookState = binding.state === "webhook" ? await resolveAgentWebhookState(context, registration, handlerOptions) : undefined
  const state =
    webhookState || (await resolveChatState(getChannelChatOptions(agent, binding.channelId, getAgentChatOptions(agent)), context, registration, handlerOptions))
  await state.state.connect()
  return await resumeAgentChannelDelivery(state.state, binding.deliveryId)
}

/** The Channel delivery resolvers of Agent workflows. This module installs them when it loads. */
export const agentChannelDeliveryWorkflowResolver: Parameters<typeof setAgentChannelDeliveryWorkflowResolver>[0] = async (agent, context, binding) =>
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  await resolveWorkflowAgentChannelDelivery(agent as AgentInput<ViteAgentRouteRuntimeContext>, context as ViteAgentRouteRuntimeContext, binding)

export const agentChannelDeliveryWorkflowOwnershipResolver: Parameters<typeof setAgentChannelDeliveryWorkflowOwnershipResolver>[0] = async (agent, context, binding) => {
  if (!binding.steer) return
  const registration = {
    channelId: binding.channelId,
    id: binding.channelId,
    provider: binding.provider,
  }
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const handlerOptions = (await agentChannelDeliveryWorkflowStateResolver()?.(context as ViteAgentRouteRuntimeContext, binding)) || {}
  const resolved = await resolveChatState(
    getChannelChatOptions(
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      agent as AgentInput<ViteAgentRouteRuntimeContext>,
      binding.channelId,
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      getAgentChatOptions(agent as AgentInput<ViteAgentRouteRuntimeContext>),
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    ),
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    context as ViteAgentRouteRuntimeContext,
    registration,
    handlerOptions,
  )
  await resolved.state.connect()
  requireAtomicAgentStateQueue(resolved.state)
  const { claimId, lock, pendingQueue: ownedPendingQueue, queue, ttlMs } = binding.steer
  const executionTtlMs = ttlMs
  const executionLock = await acquireRequiredStateLock(resolved.state, `${ownedPendingQueue}:execution:${claimId}`, executionTtlMs)
  let ownershipLost = false
  const executionAbort = new AbortController()
  const loseOwnership = () => {
    ownershipLost = true
    if (!executionAbort.signal.aborted) executionAbort.abort(agentDiagnostics.AGENT_R0788({ message: "[vitehub] Durable steered Channel delivery lost execution ownership." }))
  }
  const stopExecutionHeartbeat = startWebhookLockHeartbeat(resolved.state, executionLock, executionTtlMs, loseOwnership)
  let pending: DurableSteerQueueEntry | null
  try {
    const ownerExtensionStartedAt = Date.now()
    if (!(await resolved.state.extendLock(lock, ttlMs))) {
      const recoveryLock = await acquireRequiredStateLock(resolved.state, `${lock.threadId}:handoff`, ttlMs)
      let recoveryOwnershipLost = false
      const stopRecoveryHeartbeat = startWebhookLockHeartbeat(resolved.state, recoveryLock, ttlMs, () => {
        recoveryOwnershipLost = true
      })
      try {
        pending = await claimDurableSteerPending(resolved.state, ownedPendingQueue, lock.token, claimId)
        if (pending?.message?.input) {
          if (pending.message.settlementStatus === "failed" && pending.message.settlementError) {
            await failDurableSteerQueue(
              resolved.state,
              queue,
              ownedPendingQueue,
              pending,
              agentDiagnostics.AGENT_R0789({ message: pending.message.settlementError }),
              async (delivery, failure) =>
                await postDurableSteerErrorFallback(
                  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                  agent as AgentInput<ViteAgentRouteRuntimeContext>,
                  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                  context as ViteAgentRouteRuntimeContext,
                  registration,
                  { state: resolved.state, keyPrefix: resolved.titleKeyPrefix },
                  delivery,
                  failure,
                  Date.now(),
                  async () => {
                    if (recoveryOwnershipLost || !(await resolved.state.extendLock(recoveryLock, ttlMs))) {
                      throw agentDiagnostics.AGENT_R0790({ message: "[vitehub] Durable steered Channel delivery lost fallback ownership." })
                    }
                  },
                ),
            )
            stopExecutionHeartbeat()
            await resolved.state.releaseLock(executionLock).catch(() => undefined)
            return {
              retrySettlementFailures: true,
              settlementError: pending.message.settlementError,
              settlementStatus: "failed",
              verify: async () => undefined,
              settle: async () => undefined,
            }
          }
          await restoreDurableSteerQueue(resolved.state, queue, pending.message)
          const atomicQueue = requireAtomicAgentStateQueue(resolved.state)
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          const restored = (await atomicQueue.queuePeek(queue)) as DurableSteerQueueEntry | null
          if (restored?.message?.input) {
            const restoredMessage = restored.message
            const recoveredLock = await acquireRequiredStateLock(resolved.state, lock.threadId, ttlMs)
            let recoveredOwnershipLost = false
            const stopRecoveredHeartbeat = startWebhookLockHeartbeat(resolved.state, recoveredLock, ttlMs, () => {
              recoveredOwnershipLost = true
            })
            const recoveredClaimId = crypto.randomUUID()
            const recoveredDelivery = restored.message.input.context?.[agentChannelDeliveryWorkflowContextKey]
            const recoveredInput: AgentRunInput = {
              ...restored.message.input,
              context: {
                ...restored.message.input.context,
                [agentChannelDeliveryWorkflowContextKey]: {
                  ...(isRuntimeRecord(recoveredDelivery) ? recoveredDelivery : {}),
                  steer: {
                    ...binding.steer,
                    claimId: recoveredClaimId,
                    deliveryIds: durableSteerMergedDeliveryIds(restored.message, isRuntimeRecord(recoveredDelivery) ? recoveredDelivery.deliveryId : undefined),
                    lock: recoveredLock,
                    pendingQueue: ownedPendingQueue,
                  },
                },
              },
            }
            const recoveredPending: DurableSteerQueueEntry = {
              enqueuedAt: Date.now(),
              expiresAt: Number.MAX_SAFE_INTEGER,
              message: {
                ...restored.message,
                claimId: recoveredClaimId,
                input: recoveredInput,
                ownerToken: recoveredLock.token,
              },
            }
            // Replace the expired Workflow's claim atomically. Provider retry can
            // still recover the old claim until its replacement is durable.
            // SAFETY: Both entries are normalized durable queue data owned by this route boundary.
            if (!(await atomicQueue.queueReplaceHead(ownedPendingQueue, pending as never, [recoveredPending] as never, 1))) {
              stopRecoveredHeartbeat()
              await resolved.state.releaseLock(recoveredLock).catch(() => undefined)
              throw agentDiagnostics.AGENT_R0791({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during recovery." })
            }
            // SAFETY: restored was read from this atomic queue and retains its internal entry representation.
            if (!(await atomicQueue.queueReplaceHead(queue, restored as never, [], durableSteerQueueMaximum))) {
              stopRecoveredHeartbeat()
              await acknowledgeDurableSteerPending(resolved.state, ownedPendingQueue, recoveredPending)
              await resolved.state.releaseLock(recoveredLock).catch(() => undefined)
              throw agentDiagnostics.AGENT_R0792({ message: "[vitehub] Durable steered Channel delivery queue changed while restored ownership was being claimed." })
            }
            let recoveredWorkflowInput = recoveredInput
            if (restored.message.parsedMessageMeta !== undefined) {
              recoveredWorkflowInput = restoreParsedAgentMessageMeta(
                // SAFETY: route discovery narrows this runtime value to an Agent Definition before recovery starts.
                agent as AgentDefinition | undefined,
                recoveredWorkflowInput,
                restored.message.run,
                restored.message.parsedMessageMeta,
              )
            }
            const recoveredDerivedInvokerNeedsResolution = restored.message.parsedMessageMeta?.derivedInvoker
              && !hasParsedAgentMessageMeta(agent as AgentDefinition | undefined, recoveredWorkflowInput, restored.message.run)
            if (restored.message.resolvedInvoker && !recoveredDerivedInvokerNeedsResolution) {
              const recoveredInvoker = resolveInputAgentInvoker(recoveredWorkflowInput.context)
              if (recoveredInvoker) recoveredWorkflowInput = withResolvedAgentInvokerInput(recoveredWorkflowInput, recoveredInvoker)
            }
            let recoveredWorkflowAccepted = false
            let recoveredWorkflowRetryRegistered = false
            try {
              if (recoveryOwnershipLost || recoveredOwnershipLost) {
                throw agentDiagnostics.AGENT_R0793({ message: "[vitehub] Durable steered Channel delivery lost recovered startup ownership." })
              }
              // SAFETY: The owning route supplies normalized Agent and runtime values to the internal startup boundary.
              await startAgentInvocation(
                // SAFETY: The route resolver receives the internal Agent representation expected by startup.
                agent as never,
                // SAFETY: The recovered context preserves the owning route context and portable provider fields.
                await restoreDurableSteerRuntimeContext(context as ViteAgentRouteRuntimeContext, restoredMessage) as never,
                // SAFETY: recoveredWorkflowInput is reconstructed from persisted, normalized Agent input.
                recoveredWorkflowInput as never,
              )
              recoveredWorkflowAccepted = true
              if (!recoveryOwnershipLost && !(await resolved.state.extendLock(recoveryLock, ttlMs))) recoveryOwnershipLost = true
              if (!recoveredOwnershipLost && !(await resolved.state.extendLock(recoveredLock, ttlMs))) recoveredOwnershipLost = true
              if (recoveryOwnershipLost || recoveredOwnershipLost) {
                throw agentDiagnostics.AGENT_R0794({ message: "[vitehub] Durable steered Channel delivery lost recovered startup ownership." })
              }
            } catch (error) {
              if (!recoveredWorkflowAccepted && isAmbiguousAgentWorkflowStartFailure(error)) {
                recoveredWorkflowRetryRegistered = true
                registerAgentWorkflowRetry(
                  context,
                  new Promise<void>((resolve) => setTimeout(resolve, 10)).then(async () => {
                    if (recoveryOwnershipLost || recoveredOwnershipLost) {
                      throw agentDiagnostics.AGENT_R0795({ message: "[vitehub] Durable steered Channel delivery lost recovered retry ownership." })
                    }
                    await startAgentInvocation(
                      // SAFETY: The route resolver receives the internal Agent representation expected by startup.
                      agent as never,
                      // SAFETY: The recovered context preserves the owning route context and portable provider fields.
                      await restoreDurableSteerRuntimeContext(context as ViteAgentRouteRuntimeContext, restoredMessage) as never,
                      // SAFETY: recoveredWorkflowInput is reconstructed from persisted, normalized Agent input.
                      recoveredWorkflowInput as never,
                    )
                    if (!recoveredOwnershipLost && !(await resolved.state.extendLock(recoveredLock, ttlMs))) {
                      recoveredOwnershipLost = true
                    }
                    if (recoveryOwnershipLost || recoveredOwnershipLost) {
                      throw agentDiagnostics.AGENT_R0796({ message: "[vitehub] Durable steered Channel delivery lost recovered retry ownership." })
                    }
                  }).finally(stopRecoveredHeartbeat),
                )
              }
              if (!recoveredWorkflowAccepted && !isAmbiguousAgentWorkflowStartFailure(error)) {
                // Restore the expired Workflow's claim so a provider retry can autonomously
                // attempt recovery again without waiting for another Channel webhook.
                // SAFETY: Both entries came from this queue's normalized durable delivery payloads.
                if (!(await atomicQueue.queueReplaceHead(ownedPendingQueue, recoveredPending as never, [pending] as never, 1))) {
                  stopRecoveredHeartbeat()
                  throw agentDiagnostics.AGENT_R0797({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during failed-start restoration." })
                }
              }
              if (recoveryOwnershipLost || recoveredOwnershipLost) {
                stopRecoveredHeartbeat()
                if (recoveredOwnershipLost) {
                  await resolved.state.releaseLock(recoveredLock).catch(() => undefined)
                  throw error
                }
                if (!recoveredWorkflowAccepted) throw error
              }
              if (!recoveredWorkflowAccepted && !isAmbiguousAgentWorkflowStartFailure(error)) {
                stopRecoveredHeartbeat()
                await resolved.state.releaseLock(recoveredLock).catch(() => undefined)
                throw error
              }
            }
            if (!recoveredWorkflowRetryRegistered) stopRecoveredHeartbeat()
            stopExecutionHeartbeat()
            await resolved.state.releaseLock(executionLock).catch(() => undefined)
            return { handedOff: true, verify: async () => undefined, settle: async () => undefined }
          }
        }
      } finally {
        stopRecoveryHeartbeat()
        await resolved.state.releaseLock(recoveryLock).catch(() => undefined)
      }
      throw agentDiagnostics.AGENT_R0798({ message: "[vitehub] Durable steered Channel delivery lost ownership before its Agent Workflow started." })
    }
    lock.expiresAt = ownerExtensionStartedAt + ttlMs
    pending = await claimDurableSteerPending(resolved.state, ownedPendingQueue, lock.token, claimId)
    if (!pending?.message?.input) {
      throw agentDiagnostics.AGENT_R0799({ message: "[vitehub] Durable steered Channel delivery could not claim its persisted Agent Workflow input." })
    }
  } catch (error) {
    stopExecutionHeartbeat()
    await resolved.state.releaseLock(executionLock).catch(() => undefined)
    throw error
  }
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  let claimedPending = pending as DurableSteerQueueEntry & { message: DurableSteerQueueMessage & { input: AgentRunInput } }
  const stopHeartbeat = startWebhookLockHeartbeat(resolved.state, lock, ttlMs, loseOwnership)
  const verify = async () => {
    executionAbort.signal.throwIfAborted()
    const extendWithinKnownLease = async (ownedLock: Lock, ownedTtlMs: number) => {
      const retryMs = Math.max(1, Math.min(250, Math.floor(ownedTtlMs / 4)))
      while (true) {
        const extensionStartedAt = Date.now()
        try {
          const extended = await resolved.state.extendLock(ownedLock, ownedTtlMs)
          if (extended) ownedLock.expiresAt = extensionStartedAt + ownedTtlMs
          return extended
        } catch (error) {
          executionAbort.signal.throwIfAborted()
          const remainingMs = ownedLock.expiresAt - Date.now()
          if (remainingMs <= 0) throw error
          await new Promise<void>((resolve) => setTimeout(resolve, Math.min(retryMs, remainingMs)))
        }
      }
    }
    let executionOwned = false
    let scopeOwned = false
    try {
      executionOwned = await extendWithinKnownLease(executionLock, executionTtlMs)
      scopeOwned = executionOwned && (await extendWithinKnownLease(lock, ttlMs))
    } catch (error) {
      loseOwnership()
      throw error
    }
    if (!executionOwned || !scopeOwned) {
      loseOwnership()
      executionAbort.signal.throwIfAborted()
    }
    ownershipLost = false
  }
  const checkpoint = async (status: "completed" | "failed") => {
    if (claimedPending.message.settlementStatus) return
    const settlementPending: typeof claimedPending = {
      ...claimedPending,
      message: { ...claimedPending.message, settlementStatus: status },
    }
    if (
      // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
      !(await requireAtomicAgentStateQueue(resolved.state).queueReplaceHead(ownedPendingQueue, claimedPending as never, [settlementPending as never], 1))
    ) {
      loseOwnership()
      executionAbort.signal.throwIfAborted()
    }
    claimedPending = settlementPending
  }
  const settle = async (status: "completed" | "failed") => {
    let activePending: DurableSteerQueueEntry = claimedPending
    let handoffLock: Lock | undefined
    let stopHandoffHeartbeat: () => void = () => undefined
    let queued: DurableSteerQueueEntry | null = null
    let queuedAcknowledged = false
    let pendingQueue: string | undefined
    let pendingPersisted = false
    let successorClaimId: string | undefined
    let successorInput: AgentRunInput | undefined
    let successorStartAttempted = false
    let ownerReleased = false
    try {
      handoffLock = await acquireRequiredStateLock(resolved.state, `${lock.threadId}:handoff`, ttlMs)
      stopHandoffHeartbeat = startWebhookLockHeartbeat(resolved.state, handoffLock, ttlMs, () => {
        ownershipLost = true
      })
      // A transient heartbeat error is not permanent ownership loss. The
      // token check below is the authority at settlement.
      await verify()
      if (activePending.message?.settlementStatus === "failed" && activePending.message.settlementError) {
        await failDurableSteerQueue(
          resolved.state,
          queue,
          ownedPendingQueue,
          activePending,
          agentDiagnostics.AGENT_R0800({ message: activePending.message.settlementError }),
          async (delivery, failure) =>
            await postDurableSteerErrorFallback(
              // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
              agent as AgentInput<ViteAgentRouteRuntimeContext>,
              // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
              context as ViteAgentRouteRuntimeContext,
              registration,
              { state: resolved.state, keyPrefix: resolved.titleKeyPrefix },
              delivery,
              failure,
              Date.now(),
              verify,
            ),
        )
        await resolved.state.releaseLock(lock)
        ownerReleased = true
        return
      }
      await checkpoint(status)
      activePending = claimedPending
      for (const deliveryId of binding.steer?.deliveryIds ?? []) {
        if (activePending.message?.settledDeliveryIds?.includes(deliveryId)) continue
        const mergedDelivery = await resumeAgentChannelDelivery(resolved.state, deliveryId)
        if (mergedDelivery) {
          await mergedDelivery.event({ type: `invocation.${status}` })
          await mergedDelivery.event({ type: status })
        }
        const settledPending: DurableSteerQueueEntry = {
          ...activePending,
          message: {
            ...activePending.message!,
            settledDeliveryIds: [...new Set([...(activePending.message?.settledDeliveryIds ?? []), deliveryId])],
          },
        }
        // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
        if (!(await requireAtomicAgentStateQueue(resolved.state).queueReplaceHead(ownedPendingQueue, activePending as never, [settledPending as never], 1))) {
          loseOwnership()
          return
        }
        activePending = settledPending
      }
      const atomicQueue = requireAtomicAgentStateQueue(resolved.state)
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      queued = (await atomicQueue.queuePeek(queue)) as DurableSteerQueueEntry | null
      if (!queued?.message?.input) {
        await resolved.state.releaseLock(lock)
        ownerReleased = true
        if (!(await acknowledgeDurableSteerPending(resolved.state, ownedPendingQueue, activePending))) return
        return
      }
      pendingQueue = durableSteerPendingQueue(queue)
      successorClaimId = crypto.randomUUID()
      let queuedInput = queued.message.input
      // SAFETY: queued durable messages retain the Agent Definition selected by this route.
      if (queued.message.parsedMessageMeta !== undefined) queuedInput = restoreParsedAgentMessageMeta(agent as AgentDefinition | undefined, queuedInput, queued.message.run, queued.message.parsedMessageMeta)
      const queuedDerivedInvokerNeedsResolution = queued.message.parsedMessageMeta?.derivedInvoker
        && !hasParsedAgentMessageMeta(agent as AgentDefinition | undefined, queuedInput, queued.message.run)
      if (queued.message.resolvedInvoker && !queuedDerivedInvokerNeedsResolution) {
        const queuedInvoker = resolveInputAgentInvoker(queuedInput.context)
        if (queuedInvoker) queuedInput = withResolvedAgentInvokerInput(queuedInput, queuedInvoker)
      }
      const queuedDelivery = queuedInput.context?.[agentChannelDeliveryWorkflowContextKey]
      successorInput = {
        ...queuedInput,
        context: {
          ...queuedInput.context,
          [agentChannelDeliveryWorkflowContextKey]: {
            ...(isRuntimeRecord(queuedDelivery) ? queuedDelivery : {}),
            steer: {
              ...binding.steer,
              claimId: successorClaimId,
              deliveryIds: queued.message.deliveryIds,
              pendingQueue,
            },
          },
        },
      }
      const successorPending: DurableSteerQueueEntry = {
        enqueuedAt: Date.now(),
        expiresAt: Number.MAX_SAFE_INTEGER,
        message: { ...queued.message, claimId: successorClaimId, input: successorInput, ownerToken: lock.token },
      }
      // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
      if (!(await atomicQueue.queueReplaceHead(pendingQueue, activePending as never, [successorPending as never], 1))) {
        throw agentDiagnostics.AGENT_R0801({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during successor handoff." })
      }
      pendingPersisted = true
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      if (!(await atomicQueue.queueReplaceHead(queue, queued as never, [], durableSteerQueueMaximum))) {
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        throw agentDiagnostics.AGENT_R0802({ message: "[vitehub] Durable steered Channel delivery queue changed while its successor was being claimed." })
      }
      queuedAcknowledged = true
      successorStartAttempted = true
      await runAgentWithContext(
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        agent as never,
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        await restoreDurableSteerRuntimeContext(context as ViteAgentRouteRuntimeContext, queued.message) as never,
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        successorInput as never,
      )
    } catch (error) {
      if (ownerReleased) return
      if (successorStartAttempted && isAmbiguousAgentWorkflowStartFailure(error) && successorInput && queued?.message) {
        let retryInput = successorInput
        // SAFETY: settlement retries reuse the Agent Definition selected for the queued message.
        if (queued.message.parsedMessageMeta !== undefined) retryInput = restoreParsedAgentMessageMeta(agent as AgentDefinition | undefined, retryInput, queued.message.run, queued.message.parsedMessageMeta)
        const retryDerivedInvokerNeedsResolution = queued.message.parsedMessageMeta?.derivedInvoker
          && !hasParsedAgentMessageMeta(agent as AgentDefinition | undefined, retryInput, queued.message.run)
        if (queued.message.resolvedInvoker && !retryDerivedInvokerNeedsResolution) {
          const retryInvoker = resolveInputAgentInvoker(retryInput.context)
          if (retryInvoker) retryInput = withResolvedAgentInvokerInput(retryInput, retryInvoker)
        }
        const retryMessage = queued.message
        registerAgentWorkflowRetry(
          context,
          new Promise<void>((resolve) => setTimeout(resolve, 10))
            .then(async () =>
              await startAgentInvocation(
                // SAFETY: The route normalized this value for the internal startup boundary.
                agent as never,
                // SAFETY: The successor retains the persisted capabilities, request, and logical run context.
                await restoreDurableSteerRuntimeContext(context as ViteAgentRouteRuntimeContext, retryMessage) as never,
                // SAFETY: The successor input was cloned and JSON-validated before State persistence.
                retryInput as never,
              ),
            ),
        )
        return
      }
      if (ownershipLost && queued?.message?.input) {
        stopHandoffHeartbeat()
        if (handoffLock) await resolved.state.releaseLock(handoffLock).catch(() => undefined)
        handoffLock = await acquireRequiredStateLock(resolved.state, `${lock.threadId}:handoff`, ttlMs)
        stopHandoffHeartbeat = startWebhookLockHeartbeat(resolved.state, handoffLock, ttlMs, () => undefined)
      }
      let successorPending =
        pendingQueue && pendingPersisted && successorClaimId
          ? await claimDurableSteerPending(resolved.state, pendingQueue, lock.token, successorClaimId)
          : null
      if (successorStartAttempted) {
        if (!pendingQueue || !successorPending?.message?.input) return
        successorPending = await recordDurableSteerTerminalFailure(resolved.state, pendingQueue, successorPending, error)
        if (!successorPending?.message?.input) {
          throw agentDiagnostics.AGENT_R0803({ message: "[vitehub] Durable steered Channel delivery failure could not be persisted for settlement retry.", cause: error })
        }
        try {
          await failDurableSteerQueue(
            resolved.state,
            queue,
            pendingQueue,
            successorPending,
            error,
            async (delivery, failure) =>
              await postDurableSteerErrorFallback(
                // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                agent as AgentInput<ViteAgentRouteRuntimeContext>,
                // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                context as ViteAgentRouteRuntimeContext,
                registration,
                { state: resolved.state, keyPrefix: resolved.titleKeyPrefix },
                delivery,
                failure,
                Date.now(),
                verify,
              ),
          )
        } catch (settlementError) {
          let retryInput = successorPending.message.input
          // SAFETY: successor settlement retries retain the Agent Definition selected by this route.
          if (successorPending.message.parsedMessageMeta !== undefined) retryInput = restoreParsedAgentMessageMeta(agent as AgentDefinition | undefined, retryInput, successorPending.message.run, successorPending.message.parsedMessageMeta)
          const retryDerivedInvokerNeedsResolution = successorPending.message.parsedMessageMeta?.derivedInvoker
            && !hasParsedAgentMessageMeta(agent as AgentDefinition | undefined, retryInput, successorPending.message.run)
          if (successorPending.message.resolvedInvoker && !retryDerivedInvokerNeedsResolution) {
            const retryInvoker = resolveInputAgentInvoker(retryInput.context)
            if (retryInvoker) retryInput = withResolvedAgentInvokerInput(retryInput, retryInvoker)
          }
          try {
            await startAgentInvocation(
              // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
              agent as never,
              // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
              await restoreDurableSteerRuntimeContext(context as ViteAgentRouteRuntimeContext, successorPending.message) as never,
              // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
              retryInput as never,
            )
          } catch (retryError) {
            if (isAmbiguousAgentWorkflowStartFailure(retryError)) return
            throw new AggregateError(
              [error, settlementError, retryError],
              "[vitehub] Durable steered Channel delivery terminal settlement retry could not start.",
            )
          }
          return
        }
        await resolved.state.releaseLock(lock).catch(() => undefined)
        return
      }
      if (pendingQueue && successorPending) {
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        if (!(await requireAtomicAgentStateQueue(resolved.state).queueReplaceHead(pendingQueue, successorPending as never, [activePending as never], 1))) {
          throw agentDiagnostics.AGENT_R0804({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during settlement retry." })
        }
      }
      if (queuedAcknowledged && queued?.message?.input) {
        await restoreDurableSteerQueue(resolved.state, queue, queued.message)
      }
      let retryInput = claimedPending.message.input
      // SAFETY: claimed pending messages retain the Agent Definition selected by this route.
      if (claimedPending.message.parsedMessageMeta !== undefined) retryInput = restoreParsedAgentMessageMeta(agent as AgentDefinition | undefined, retryInput, claimedPending.message.run, claimedPending.message.parsedMessageMeta)
      const retryDerivedInvokerNeedsResolution = claimedPending.message.parsedMessageMeta?.derivedInvoker
        && !hasParsedAgentMessageMeta(agent as AgentDefinition | undefined, retryInput, claimedPending.message.run)
      if (claimedPending.message.resolvedInvoker && !retryDerivedInvokerNeedsResolution) {
        const retryInvoker = resolveInputAgentInvoker(retryInput.context)
        if (retryInvoker) retryInput = withResolvedAgentInvokerInput(retryInput, retryInvoker)
      }
      try {
        await startAgentInvocation(
          // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
          agent as never,
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          await restoreDurableSteerRuntimeContext(context as ViteAgentRouteRuntimeContext, claimedPending.message) as never,
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          retryInput as never,
        )
      } catch (retryError) {
        if (isAmbiguousAgentWorkflowStartFailure(retryError)) return
        throw new AggregateError([error, retryError], "[vitehub] Durable steered Channel delivery settlement retry could not start.")
      }
    } finally {
      stopHeartbeat()
      stopExecutionHeartbeat()
      stopHandoffHeartbeat()
      if (handoffLock) await resolved.state.releaseLock(handoffLock).catch(() => undefined)
      await resolved.state.releaseLock(executionLock).catch(() => undefined)
    }
  }
  return {
    abortSignal: executionAbort.signal,
    checkpoint,
    releaseExecutionCustody: async () => {
      stopHeartbeat()
      stopExecutionHeartbeat()
      await resolved.state.releaseLock(executionLock).catch(() => undefined)
    },
    retrySettlementFailures: true,
    settlementError: claimedPending.message.settlementError,
    settlementStatus: claimedPending.message.settlementStatus,
    verify,
    settle,
  }
}

setAgentChannelDeliveryWorkflowResolver(agentChannelDeliveryWorkflowResolver)
setAgentChannelDeliveryWorkflowOwnershipResolver(agentChannelDeliveryWorkflowOwnershipResolver)

async function acquireRequiredStateLock(state: StateAdapter, key: string, ttlMs: number, abortSignal?: AbortSignal): Promise<Lock> {
  for (;;) {
    abortSignal?.throwIfAborted()
    const lock = await state.acquireLock(key, ttlMs)
    if (lock) return lock
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        abortSignal?.removeEventListener("abort", onAbort)
        resolve()
      }
      const timeout = setTimeout(finish, 10)
      const onAbort = () => {
        clearTimeout(timeout)
        reject(abortSignal?.reason)
      }
      abortSignal?.addEventListener("abort", onAbort, { once: true })
      if (abortSignal?.aborted) onAbort()
    })
  }
}

function mergeDurableSteerInput(previous: AgentRunInput | undefined, current: AgentRunInput): AgentRunInput {
  if (!previous?.messages?.length || !current.messages?.length) return current
  const currentById = new Map<string, NonNullable<typeof current.messages>>()
  for (const message of current.messages) {
    const matches = currentById.get(message.id) ?? []
    matches.push(message)
    currentById.set(message.id, matches)
  }
  const consumedById = new Map<string, number>()
  const refreshedPrevious = previous.messages.map((message) => {
    const consumed = consumedById.get(message.id) ?? 0
    consumedById.set(message.id, consumed + 1)
    return currentById.get(message.id)?.[consumed] ?? message
  })
  const appended = current.messages.filter((message) => {
    const remaining = consumedById.get(message.id) ?? 0
    if (remaining === 0) return true
    consumedById.set(message.id, remaining - 1)
    return false
  })
  return appended.length ? { ...current, messages: [...refreshedPrevious, ...appended] } : { ...current, messages: refreshedPrevious }
}

interface DurableSteerQueueMessage {
  capabilities: Record<string, boolean>
  claimId?: string
  deliveryIds?: string[]
  errorDeliveries?: DurableSteerErrorDelivery[]
  input?: AgentRunInput
  invokerKey?: string
  ownerToken?: string
  parsedMessageMeta?: ParsedAgentMessageMetaState
  requestUrl?: string
  resolvedInvoker?: boolean
  run?: AgentRunMetadata
  settledDeliveryIds?: string[]
  settlementError?: string
  settlementStatus?: "completed" | "failed"
}

interface DurableSteerErrorDelivery {
  capabilities?: Record<string, boolean>
  fallbackStatus?: "delivered" | "reserved"
  input: AgentRunInput
  message: {
    id?: string
    text: string
    threadId: string
    /** Retain the identity resolved at admission; recovery must not resolve it again. */
    userKey?: string | null
  }
  requestUrl?: string
  run?: AgentRunMetadata
}

interface DurableSteerQueueEntry {
  enqueuedAt?: number
  expiresAt?: number
  message?: DurableSteerQueueMessage
}

async function restoreDurableSteerRuntimeContext(
  context: ViteAgentRouteRuntimeContext,
  message: Pick<DurableSteerQueueMessage, "capabilities" | "requestUrl" | "run">,
): Promise<ViteAgentRouteRuntimeContext> {
  const restored: ViteAgentRouteRuntimeContext = {
    ...context,
    capabilities: await loadConfiguredAgentWorkflowCapabilities(message.capabilities),
  }
  if (message.requestUrl) restored.request = new Request(message.requestUrl)
  if (message.run) restored.run = message.run
  return restored
}

const durableSteerQueueMaximum = Number.MAX_SAFE_INTEGER
const durableSteerFallbackProgressWriteAttempts = 2
const durableSteerRecoveryStartMaximumAttempts = 4

function durableSteerPendingQueue(queue: string): string {
  return `${queue}:pending`
}

async function claimDurableSteerPending(state: StateAdapter, queue: string, ownerToken: string, claimId: string): Promise<DurableSteerQueueEntry | null> {
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const pending = (await requireAtomicAgentStateQueue(state).queuePeek(queue)) as DurableSteerQueueEntry | null
  const ownedTerminalFailure =
    pending?.message?.ownerToken === ownerToken && pending.message.settlementStatus === "failed" && pending.message.settlementError !== undefined
  return !pending || (pending.message?.ownerToken === ownerToken && (pending.message.claimId === claimId || ownedTerminalFailure)) ? pending : null
}

async function acknowledgeDurableSteerPending(state: StateAdapter, queue: string, pending: DurableSteerQueueEntry): Promise<boolean> {
  // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
  return await requireAtomicAgentStateQueue(state).queueReplaceHead(queue, pending as never, [], durableSteerQueueMaximum)
}

function durableSteerInvokerKey(message: DurableSteerQueueMessage | undefined): string {
  return message?.invokerKey ?? JSON.stringify(resolveInputAgentInvoker(message?.input?.context) ?? null)
}

function durableSteerDeliveryIds(message: DurableSteerQueueMessage | undefined): string[] {
  const deliveryId = durableSteerPrimaryDeliveryId(message?.input)
  return [...new Set([...(message?.deliveryIds ?? []), ...(deliveryId ? [deliveryId] : [])])]
}

function durableSteerPrimaryDeliveryId(input: AgentRunInput | undefined): string | undefined {
  const binding = input?.context?.[agentChannelDeliveryWorkflowContextKey]
  return isRuntimeRecord(binding) && typeof binding.deliveryId === "string" ? binding.deliveryId : undefined
}

function durableSteerMergedDeliveryIds(message: DurableSteerQueueMessage | undefined, primaryDeliveryId: unknown): string[] {
  return [...new Set(message?.deliveryIds ?? [])].filter((deliveryId) => deliveryId !== primaryDeliveryId)
}

function mergeDurableSteerErrorDeliveries(...deliveries: Array<DurableSteerErrorDelivery[] | undefined>): DurableSteerErrorDelivery[] {
  const merged = new Map<string, DurableSteerErrorDelivery>()
  for (const delivery of deliveries.flatMap((item) => item ?? [])) {
    const key = `${delivery.message.threadId}:${delivery.message.id ?? delivery.run?.runId ?? ""}`
    const previous = merged.get(key)
    merged.set(key, {
      ...previous,
      ...delivery,
      ...(previous?.fallbackStatus === "delivered" || delivery.fallbackStatus === "delivered"
        ? { fallbackStatus: "delivered" as const }
        : previous?.fallbackStatus === "reserved" || delivery.fallbackStatus === "reserved"
          ? { fallbackStatus: "reserved" as const }
          : {}),
    })
  }
  return [...merged.values()]
}

async function postDurableSteerErrorFallback(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  state: { state: StateAdapter; keyPrefix: string },
  delivery: DurableSteerErrorDelivery,
  error: unknown,
  maximumInvocationDeadline: number,
  verifyOwnership?: () => Promise<void>,
): Promise<void> {
  const invocation = runInvocationReference(routeAgentInvocationName(agent, context.agentIdentity), delivery.run)
  const baseOptions = getAgentChatOptions(agent)
  const options = getChannelChatOptions(agent, registration.channelId, baseOptions)
  const deliveryContext: ViteAgentRouteRuntimeContext = {
    ...context,
    capabilities: await loadConfiguredAgentWorkflowCapabilities(delivery.capabilities),
    ...(delivery.requestUrl ? { request: new Request(delivery.requestUrl) } : {}),
    ...(delivery.run ? { run: delivery.run } : {}),
  }
  const adapters = await resolveChatAdapters(baseOptions, deliveryContext)
  const adapterName = resolveChatAdapterName(adapters, registration)
  const adapter = adapterName ? adapters[adapterName] : undefined
  if (!adapterName || !adapter) {
    throw agentDiagnostics.AGENT_R0805({ message: "[vitehub] Durable steered Channel error delivery could not resolve its configured Chat adapter." })
  }
  const chat = await createChannelChat(agent, deliveryContext, registration, adapterName, adapter, options, {}, undefined, {
    state: state.state,
    titleKeyPrefix: state.keyPrefix,
  })
  const recorder = transcriptRecorders.get(chat)
  const thread = chat.thread(delivery.message.threadId)
  // Fence the external effect itself. An earlier heartbeat or verification can
  // become stale while the adapter and Chat client are being resolved.
  await verifyOwnership?.()
  const delivered = await postChatErrorFallback(
    error,
    recorder ? recordTranscriptsOfThread(thread, recorder, delivery.message.userKey ?? null) : thread,
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    delivery.message as ChatSdkMessage,
    options,
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    delivery.input as AgentChatMessageTriggerInput,
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    delivery.run,
    [],
    undefined,
    maximumInvocationDeadline,
    await invocation,
  )
  if (!delivered) throw agentDiagnostics.AGENT_R0806({ message: "[vitehub] Durable steered Channel error fallback was not delivered before its deadline." })
}

async function recordDurableSteerFallbackStatus(
  state: StateAdapter,
  queue: string,
  entry: DurableSteerQueueEntry,
  index: number,
  fallbackStatus: DurableSteerErrorDelivery["fallbackStatus"],
): Promise<DurableSteerQueueEntry | null> {
  const delivery = entry.message?.errorDeliveries?.[index]
  if (!delivery) return entry
  const errorDeliveries = [...entry.message!.errorDeliveries!]
  errorDeliveries[index] = { ...delivery, fallbackStatus }
  const updated: DurableSteerQueueEntry = {
    ...entry,
    message: { ...entry.message!, errorDeliveries },
  }
  for (let attempt = 0; attempt < durableSteerFallbackProgressWriteAttempts; attempt++) {
    try {
      // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
      if (await requireAtomicAgentStateQueue(state).queueReplaceHead(queue, entry as never, [updated as never], durableSteerQueueMaximum)) return updated
    } catch {
      // A later attempt can still persist the same monotonic progress transition.
    }
  }
  return null
}

async function recordDurableSteerTerminalFailure(
  state: StateAdapter,
  queue: string,
  entry: DurableSteerQueueEntry,
  error: unknown,
): Promise<DurableSteerQueueEntry | null> {
  if (!entry.message) return entry
  const updated: DurableSteerQueueEntry = {
    ...entry,
    message: {
      ...entry.message,
      settlementError: channelDeliveryError(error),
      settlementStatus: "failed",
    },
  }
  for (let attempt = 0; attempt < durableSteerFallbackProgressWriteAttempts; attempt++) {
    try {
      // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
      if (await requireAtomicAgentStateQueue(state).queueReplaceHead(queue, entry as never, [updated as never], durableSteerQueueMaximum)) return updated
    } catch {
      // A later attempt can still persist the terminal recovery transition.
    }
  }
  return null
}

export async function deliverDurableSteerErrorFallbacks(
  state: StateAdapter,
  queue: string,
  entry: DurableSteerQueueEntry,
  error: unknown,
  deliverErrorFallback: (delivery: DurableSteerErrorDelivery, error: unknown) => Promise<void>,
): Promise<DurableSteerQueueEntry> {
  let active = entry
  for (let index = 0; index < (active.message?.errorDeliveries?.length ?? 0); index++) {
    let delivery = active.message?.errorDeliveries?.[index]
    if (!delivery || delivery.fallbackStatus === "delivered") continue
    if (delivery.fallbackStatus !== "reserved") {
      const reserved = await recordDurableSteerFallbackStatus(state, queue, active, index, "reserved")
      if (!reserved) {
        throw agentDiagnostics.AGENT_R0807({ message: "[vitehub] Durable steered Channel error fallback reservation could not be persisted." })
      }
      active = reserved
      delivery = active.message?.errorDeliveries?.[index]
      if (!delivery) continue
    }
    try {
      await deliverErrorFallback(delivery, error)
    } catch (deliveryError) {
      console.error({
        component: "@vite-hub/agent",
        error: serializeErrorForLog(deliveryError),
        event: "chat.message.error_fallback.failed",
        message_id: delivery.message.id,
        thread_id: delivery.message.threadId,
      })
      throw deliveryError
    }
    // The adapter boundary has at-least-once semantics: a worker can stop after
    // the external post succeeds but before this checkpoint. Recovery retries a
    // reserved delivery because adapters do not expose a transactional idempotency key.
    const delivered = await recordDurableSteerFallbackStatus(state, queue, active, index, "delivered")
    if (!delivered) {
      throw agentDiagnostics.AGENT_R0808({ message: "[vitehub] Durable steered Channel error fallback delivery could not be checkpointed." })
    }
    active = delivered
  }
  return active
}

async function failDurableSteerEntry(
  state: StateAdapter,
  queue: string,
  entry: DurableSteerQueueEntry,
  error: unknown,
  deliverErrorFallback: (delivery: DurableSteerErrorDelivery, error: unknown) => Promise<void>,
): Promise<DurableSteerQueueEntry> {
  let failed = await deliverDurableSteerErrorFallbacks(state, queue, entry, error, deliverErrorFallback)
  for (const deliveryId of durableSteerDeliveryIds(failed.message)) {
    if (failed.message?.settledDeliveryIds?.includes(deliveryId)) continue
    const delivery = await resumeAgentChannelDelivery(state, deliveryId)
    if (!delivery) throw agentDiagnostics.AGENT_R0809({ message: `[vitehub] Durable steered Channel delivery ${JSON.stringify(deliveryId)} could not be resumed for terminal settlement.` })
    const input = { error: channelDeliveryError(error) }
    await delivery.event({ ...input, type: "invocation.failed" })
    await delivery.event({ ...input, type: "failed" })
    const settled: DurableSteerQueueEntry = {
      ...failed,
      message: {
        ...failed.message!,
        settledDeliveryIds: [...new Set([...(failed.message?.settledDeliveryIds ?? []), deliveryId])],
      },
    }
    // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
    if (!(await requireAtomicAgentStateQueue(state).queueReplaceHead(queue, failed as never, [settled as never], durableSteerQueueMaximum))) {
      throw agentDiagnostics.AGENT_R0810({ message: "[vitehub] Durable steered Channel delivery queue changed while terminal settlement progress was being recorded." })
    }
    failed = settled
  }
  return failed
}

async function failDurableSteerQueue(
  state: StateAdapter,
  queue: string,
  pendingQueue: string,
  failed: DurableSteerQueueEntry,
  error: unknown,
  deliverErrorFallback: (delivery: DurableSteerErrorDelivery, error: unknown) => Promise<void>,
): Promise<void> {
  if (!failed.message) return
  const atomicQueue = requireAtomicAgentStateQueue(state)
  for (;;) {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    let queued = (await atomicQueue.queuePeek(queue)) as DurableSteerQueueEntry | null
    if (!queued) break
    if (queued.message) queued = await failDurableSteerEntry(state, queue, queued, error, deliverErrorFallback)
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    if (!(await atomicQueue.queueReplaceHead(queue, queued as never, [], durableSteerQueueMaximum))) {
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      throw agentDiagnostics.AGENT_R0811({ message: "[vitehub] Durable steered Channel delivery queue changed during terminal settlement." })
    }
  }
  failed = await failDurableSteerEntry(state, pendingQueue, failed, error, deliverErrorFallback)
  if (!(await acknowledgeDurableSteerPending(state, pendingQueue, failed))) {
    throw agentDiagnostics.AGENT_R0812({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during terminal settlement." })
  }
}

async function restoreDurableSteerQueue(state: StateAdapter, queue: string, previous: DurableSteerQueueMessage): Promise<void> {
  if (!previous.input) return
  const atomicQueue = requireAtomicAgentStateQueue(state)
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const newer = (await atomicQueue.queuePeek(queue)) as DurableSteerQueueEntry | null
  const newerMessage = newer?.message
  const sameInvoker = Boolean(
    previous.settlementStatus === undefined &&
    newerMessage?.input &&
    newerMessage.settlementStatus === undefined &&
    durableSteerInvokerKey(previous) === durableSteerInvokerKey(newerMessage),
  )
  let restoredMessage = previous
  if (newerMessage?.input && sameInvoker) {
    const restoredInput = mergeDurableSteerInput(previous.input, newerMessage.input)
    const restoredPrimaryDeliveryId = durableSteerPrimaryDeliveryId(restoredInput)
    restoredMessage = {
      ...previous,
      deliveryIds: [...new Set([...durableSteerDeliveryIds(previous), ...durableSteerDeliveryIds(newerMessage)])].filter(
        (deliveryId) => deliveryId !== restoredPrimaryDeliveryId,
      ),
      errorDeliveries: mergeDurableSteerErrorDeliveries(previous.errorDeliveries, newerMessage.errorDeliveries),
      input: restoredInput,
      capabilities: newerMessage.capabilities ?? previous.capabilities,
      requestUrl: newerMessage.requestUrl ?? previous.requestUrl,
      parsedMessageMeta: newerMessage.parsedMessageMeta,
      resolvedInvoker: newerMessage.resolvedInvoker ?? previous.resolvedInvoker,
      run: newerMessage.run ?? previous.run,
    }
  }
  const restored: DurableSteerQueueEntry = {
    enqueuedAt: Date.now(),
    expiresAt: Number.MAX_SAFE_INTEGER,
    message: restoredMessage,
  }
  const replacement = sameInvoker ? [restored] : [restored, ...(newer ? [newer] : [])]
  // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
  if (!(await atomicQueue.queueReplaceHead(queue, newer as never, replacement as never, durableSteerQueueMaximum))) {
    throw agentDiagnostics.AGENT_R0813({ message: "[vitehub] Durable steered Channel delivery queue changed while its Agent Workflow input was being restored." })
  }
}

function chatSdkOption<T>(
  options: AgentChatOptions | undefined,
  key: keyof AgentChatOptions,
  parse?: (value: AgentChatOptions[keyof AgentChatOptions]) => T,
): T | undefined {
  const value = options?.[key]
  if (value === undefined) return
  if (parse) return parse(value)
  // SAFETY: each caller pairs a literal AgentChatOptions key with that property's declared type.
  return value as T
}

interface ChatLockTracker {
  queuedDeliveryId(message: ChatSdkMessage): string | undefined
  refresh(lockKey: string): () => void
  state: StateAdapter
}

function createChatLockTracker(state: StateAdapter, beforeEnqueue?: (enqueue: boolean) => Promise<string | undefined>): ChatLockTracker {
  const locks = new Map<string, { lock: Lock; ttlMs: number }>()
  const queuedDeliveries = new WeakMap<object, string>()
  const trackedState = new Proxy(state, {
    get(target, property) {
      if (property === "enqueue" && beforeEnqueue) {
        return async (threadId: string, entry: QueueEntry, maxSize: number) => {
          const channelDeliveryId = await beforeEnqueue(true)
          const queuedEntry = channelDeliveryId ? { ...entry, channelDeliveryId } : entry
          return await target.enqueue(threadId, queuedEntry, maxSize)
        }
      }
      if (property === "dequeue") {
        return async (threadId: string) => {
          const entry = await target.dequeue(threadId)
          if (entry && "channelDeliveryId" in entry && typeof entry.channelDeliveryId === "string" && isRuntimeRecord(entry.message.raw)) {
            queuedDeliveries.set(entry.message.raw, entry.channelDeliveryId)
          }
          return entry
        }
      }
      if (property === "acquireLock") {
        return async (lockKey: string, ttlMs: number) => {
          // Chat enqueues a message right after it finds the thread lock busy. Resolve the delivery before that check,
          // so the enqueue does not wait for a State write while the lock holder drains the queue and releases the lock.
          await beforeEnqueue?.(false)
          const lock = await target.acquireLock(lockKey, ttlMs)
          if (lock) locks.set(lockKey, { lock, ttlMs })
          return lock
        }
      }
      if (property === "forceReleaseLock") {
        return async (lockKey: string) => {
          try {
            await target.forceReleaseLock(lockKey)
          } finally {
            locks.delete(lockKey)
          }
        }
      }
      if (property === "releaseLock") {
        return async (lock: Lock) => {
          try {
            await target.releaseLock(lock)
          } finally {
            if (locks.get(lock.threadId)?.lock.token === lock.token) locks.delete(lock.threadId)
          }
        }
      }
      const value = Reflect.get(target, property)
      return typeof value === "function" ? value.bind(target) : value
    },
  })

  return {
    queuedDeliveryId: (message) => isRuntimeRecord(message.raw) ? queuedDeliveries.get(message.raw) : undefined,
    refresh(lockKey) {
      const tracked = locks.get(lockKey)
      if (!tracked) return () => undefined
      const interval = setInterval(
        () => {
          void state.extendLock(tracked.lock, tracked.ttlMs).then(
            (extended) => {
              if (!extended) clearInterval(interval)
            },
            () => clearInterval(interval),
          )
        },
        Math.max(1, Math.floor(tracked.ttlMs / 3)),
      )
      return () => clearInterval(interval)
    },
    state: trackedState,
  }
}

async function chatSdkLockKey(adapter: Adapter, threadId: string, options: AgentChatOptions | undefined): Promise<string> {
  const channelId = adapter.channelIdFromThreadId(threadId)
  const configuredScope = chatSdkOption<ChatConfig["lockScope"]>(options, "lockScope")
  const scope = typeof configuredScope === "function"
    ? await configuredScope({
        adapter,
        channelId,
        isDM: adapter.isDM?.(threadId) ?? false,
        threadId,
      })
    : (configuredScope ?? adapter.lockScope ?? "thread")
  if (scope === "channel") return channelId
  if (scope === "thread") return threadId
  return scope
}

function chatSteerBurst(options: AgentChatOptions | undefined): number | undefined {
  const debounceMs = options?.debounceMs
  if (options?.concurrency === "steer" && typeof debounceMs === "number" && Number.isFinite(debounceMs) && debounceMs >= 0) return debounceMs
}

function createChatSdkConfig(adapterName: string, adapter: Adapter, state: StateAdapter, options: AgentChatOptions | undefined): ChatConfig {
  const configuredPlaceholderText = options?.loading?.text ?? options?.fallbackStreamingPlaceholderText
  const fallbackStreamingPlaceholderText = typeof configuredPlaceholderText === "string"
    ? formatChannelCitationText(configuredPlaceholderText)
    : configuredPlaceholderText === null
      ? null
      : undefined
  const identity: ChatConfig["identity"] =
    options?.identity ?? (options?.transcripts ? ({ author }) => (author.isBot === true ? null : `${adapterName}:${author.userId}`) : undefined)
  const concurrency = chatSdkOption<ChatConfig["concurrency"] | "parallel" | "serial" | "steer">(options, "concurrency")
  const debounceMs = chatSteerBurst(options)
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return objectWithoutUndefined({
    adapters: { [adapterName]: adapter },
    // Steering must reach the running provider instead of waiting in Chat SDK's queue.
    // With debounceMs, a burst of messages first starts one handler with the earlier messages as skipped context.
    concurrency: debounceMs !== undefined
      ? { debounceMs, strategy: "burst" }
      : concurrency === "parallel" || concurrency === "steer" ? "concurrent" : concurrency === "serial" ? "queue" : concurrency,
    dedupeTtlMs: chatSdkOption<number>(options, "dedupeTtlMs"),
    fallbackStreamingPlaceholderText,
    identity,
    lockScope: chatSdkOption<ChatConfig["lockScope"]>(options, "lockScope"),
    logger: chatSdkOption<ChatConfig["logger"]>(options, "logger"),
    messageHistory: chatSdkOption<ChatConfig["messageHistory"]>(options, "messageHistory"),
    state,
    streamingUpdateIntervalMs: options?.loading?.intervalMs ?? chatSdkOption<number>(options, "streamingUpdateIntervalMs"),
    threadHistory: chatSdkOption<ChatConfig["threadHistory"]>(options, "threadHistory"),
    transcripts: options?.transcripts,
    userName: options?.userName || "vitehub",
  }) as ChatConfig
}

function chatFinalDelivery(options: AgentChatOptions | undefined): "new-message" | "placeholder" | undefined {
  if (options?.final?.delivery === "placeholder" || options?.finalDelivery === "placeholder") return "placeholder"
  if (options?.final?.delivery === "new-message" || options?.finalDelivery === "new-message") return "new-message"
}

function isoDate(value: unknown): string | undefined {
  return value instanceof Date ? value.toISOString() : undefined
}

function chatMessageAuthorEmail(message: ChatSdkMessage): string | undefined {
  return firstString(
    // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
    (message.author as { email?: unknown }).email,
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    (message.author as { mail?: unknown }).mail,
    // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
    (message.author as { userPrincipalName?: unknown }).userPrincipalName,
  )
}

const chatTextAttachmentMaxBytes = 8 * 1024 * 1024
const textAttachmentExtensions = new Set(["csv", "json", "log", "md", "txt", "yaml", "yml"])
const textAttachmentMimeTypes = new Set(["application/json", "application/x-yaml", "application/yaml", "text/csv"])
const chatTextAttachmentOversizeMessage = `[vitehub] Chat text attachment exceeds ${chatTextAttachmentMaxBytes} bytes.`
const imageAttachmentMimeTypes: Record<string, string> = {
  avif: "image/avif",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
}

interface ChatMessagePartOptions {
  includeReplyAttachmentInput?: boolean
  rehydrateAttachment?: (attachment: Attachment) => Attachment
  rejectOversizedTextAttachments?: boolean
}

function imageAttachmentMediaType(attachment: Attachment): string | undefined {
  if (isAttachmentBlob(attachment.data) && attachment.data.type.startsWith("image/")) return attachment.data.type
  for (const path of [attachment.name, attachment.url]) {
    const extension = path?.split(/[?#]/)[0]?.split(".").pop()?.toLowerCase()
    if (extension && imageAttachmentMimeTypes[extension]) return imageAttachmentMimeTypes[extension]
  }
}

function isTextAttachment(attachment: Attachment): boolean {
  if (attachment.type !== "file") return false
  const mimeType = typeof attachment.mimeType === "string" ? attachment.mimeType.split(";")[0]?.trim().toLowerCase() : undefined
  if (mimeType?.startsWith("text/") || (mimeType && textAttachmentMimeTypes.has(mimeType)) || mimeType?.endsWith("+json") || mimeType?.endsWith("+yaml")) {
    return true
  }
  const extension = attachment.name?.split(".").pop()?.toLowerCase()
  return !!extension && textAttachmentExtensions.has(extension)
}

function checkedTextAttachmentBytes(value: unknown, options: ChatMessagePartOptions = {}): Uint8Array | undefined {
  const bytes = isArrayBufferValue(value) ? new Uint8Array(value) : isUint8ArrayValue(value) ? value : undefined
  if (!bytes) return
  if (bytes.byteLength > chatTextAttachmentMaxBytes) {
    if (!options.rejectOversizedTextAttachments) return
    throw agentDiagnostics.AGENT_R0814({ message: chatTextAttachmentOversizeMessage })
  }
  return bytes
}

function isTextAttachmentOversizeError(error: unknown): boolean {
  if (error instanceof Error) return error.message === chatTextAttachmentOversizeMessage
  if (typeof error !== "object" || error === null) return false
  // SAFETY: Runtime object validation establishes the record shape before reading its optional diagnostic message.
  const message = (error as { message?: unknown }).message
  return typeof message === "string" && message === chatTextAttachmentOversizeMessage
}

async function textAttachmentBytes(attachment: Attachment, options: ChatMessagePartOptions = {}): Promise<Uint8Array | undefined> {
  if (typeof attachment.size === "number" && attachment.size > chatTextAttachmentMaxBytes) {
    if (!options.rejectOversizedTextAttachments) return
    throw agentDiagnostics.AGENT_R0815({ message: chatTextAttachmentOversizeMessage })
  }
  if (typeof attachment.fetchData === "function") {
    let data: unknown
    try {
      data = await attachment.fetchData()
    } catch {
      return undefined
    }
    if (isAttachmentBlob(data) && data.size > chatTextAttachmentMaxBytes) {
      if (!options.rejectOversizedTextAttachments) return
      throw agentDiagnostics.AGENT_R0814({ message: chatTextAttachmentOversizeMessage })
    }
    try {
      if (isAttachmentBlob(data)) return checkedTextAttachmentBytes(new Uint8Array(await data.arrayBuffer()), options)
      return checkedTextAttachmentBytes(data, options)
    } catch (error) {
      if (isTextAttachmentOversizeError(error)) throw error
      return undefined
    }
  }
  if (isAttachmentBlob(attachment.data)) {
    if (attachment.data.size > chatTextAttachmentMaxBytes) {
      if (!options.rejectOversizedTextAttachments) return
      throw agentDiagnostics.AGENT_R0814({ message: chatTextAttachmentOversizeMessage })
    }
    return checkedTextAttachmentBytes(new Uint8Array(await attachment.data.arrayBuffer()), options)
  }
  return checkedTextAttachmentBytes(attachment.data, options)
}

async function textPartFromAttachment(
  attachment: Attachment,
  index: number,
  options: ChatMessagePartOptions = {},
): Promise<MessagePart | undefined> {
  if (!isTextAttachment(attachment)) return undefined
  const bytes = await textAttachmentBytes(attachment, options)
  if (!bytes?.byteLength) return undefined
  const name = attachment.name || `attachment-${index + 1}`
  return {
    id: `attachment-${index + 1}`,
    text: `\n\nText attachment (${name}):\n\n${new TextDecoder().decode(bytes).trimEnd()}`,
    type: "text",
  }
}

function attachmentPartFromAttachment(attachment: Attachment, index: number): AttachmentPart | undefined {
  const declaredMediaType = typeof attachment.mimeType === "string" && attachment.mimeType ? attachment.mimeType : undefined
  const type =
    declaredMediaType?.startsWith("audio/") || (attachment.type === "audio" && !declaredMediaType)
      ? "audio"
      : declaredMediaType?.startsWith("image/") || (attachment.type === "image" && !declaredMediaType)
        ? "image"
        : "file"
  const mediaType = declaredMediaType ?? (type === "image" ? imageAttachmentMediaType(attachment) : undefined)
  const data = isAttachmentData(attachment.data) ? attachment.data : undefined
  const fetchData = typeof attachment.fetchData === "function"
    ? async () => {
        try {
          const value = await attachment.fetchData?.()
          const resolved = isAttachmentData(value) ? value : undefined
          if (!resolved) {
            throw agentDiagnostics.AGENT_R0816({ message: "[vitehub] Chat attachment fetchData() did not return supported attachment data." })
          }
          return resolved
        } catch (cause) {
          if (cause instanceof Error && cause.message.startsWith("[vitehub] Chat attachment fetchData()")) throw cause
          throw agentDiagnostics.AGENT_R0817({ message: "[vitehub] Chat attachment fetchData() failed.", cause })
        }
      }
    : undefined
  const url = typeof attachment.url === "string" && attachment.url ? attachment.url : undefined
  if (!data && !fetchData && !url) return undefined
  const part = objectWithoutUndefined({
    data,
    fetchData,
    fetchMetadata: attachment.fetchMetadata,
    id: `attachment-${index + 1}`,
    mediaType: mediaType ?? (type === "audio" ? "audio/ogg" : type === "image" ? "image/jpeg" : "application/octet-stream"),
    name: attachment.name,
    size: attachment.size,
    type,
    url,
  })
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return part as AttachmentPart
}

function chatAttachmentReference(part: AttachmentPart): Record<string, unknown> {
  return objectWithoutUndefined({
    id: part.id,
    mediaType: part.mediaType,
    name: part.name,
    size: part.size,
    type: part.type,
  })
}

function replyAttachmentInputPart(part: AttachmentPart, index: number): AttachmentPart | undefined {
  if (!part.data && !part.fetchData) return
  const { fetchMetadata: _fetchMetadata, url: _url, ...input } = part
  return { ...input, id: `reply-input-attachment-${index + 1}` }
}

function attachmentFallbackLabel(attachment: Attachment): string {
  if (typeof attachment.type === "string" && attachment.type) return attachment.type
  if (typeof attachment.mimeType === "string" && attachment.mimeType) return attachment.mimeType
  return "file"
}

function attachmentFallbackText(attachments: Attachment[]): string {
  if (!attachments.length) return ""
  const labels = attachments.map(attachmentFallbackLabel)
  if (labels.length === 1) {
    const article = /^[aeiou]/i.test(labels[0] ?? "") ? "an" : "a"
    return `Sent ${article} ${labels[0]} attachment.`
  }
  const counts = new Map<string, number>()
  for (const label of labels) {
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const summary = [...counts.entries()].map(([label, count]) => `${count} ${label}${count === 1 ? "" : "s"}`).join(", ")
  return `Sent attachments: ${summary}.`
}

async function chatMessageParts(message: ChatSdkMessage, options: ChatMessagePartOptions = {}): Promise<MessagePart[]> {
  const parts: MessagePart[] = []
  if (message.text) {
    parts.push({ id: "text-0", text: message.text, type: "text" })
  }
  for (const [index, source] of message.attachments.entries()) {
    const attachment = options.rehydrateAttachment ? options.rehydrateAttachment(source) : source
    const textPart = await textPartFromAttachment(attachment, index, options)
    if (textPart) {
      parts.push(textPart)
      continue
    }
    const attachmentPart = attachmentPartFromAttachment(attachment, index)
    if (attachmentPart) parts.push(attachmentPart)
  }
  if (!parts.length) {
    const text = attachmentFallbackText(message.attachments)
    if (text) parts.push({ id: "text-0", text, type: "text" })
  }
  return parts
}

async function chatMessagePartsWithReply(message: ChatSdkMessage, options: ChatMessagePartOptions = {}): Promise<MessagePart[]> {
  const parts = await chatMessageParts(message, options)
  if (!parts.length || !message.replyTo) return parts
  const replyContext = chatReplyMetadata(message)!
  delete replyContext.text
  const replyParts: MessagePart[] = []
  if (message.replyTo.text) {
    replyParts.push({
      data: { text: message.replyTo.text },
      id: "reply-text-0",
      type: "data-chat-reply-text",
    })
  }
  for (const [index, source] of message.replyTo.attachments.entries()) {
    const part = attachmentPartFromAttachment(source, index)
    if (!part) continue
    const input = options.includeReplyAttachmentInput ? replyAttachmentInputPart(part, index) : undefined
    replyParts.push({
      data: {
        attachment: chatAttachmentReference(part),
        availability: input ? "included" : "reference-only",
      },
      id: `reply-${part.id || index + 1}`,
      type: "data-chat-reply-attachment",
    })
    if (input) replyParts.push(input)
  }
  return [
    {
      data: { ...replyContext, kind: "reply_to_message" },
      id: "reply-context",
      type: "data-chat-reply-context",
    },
    ...replyParts,
    {
      data: { kind: "user_message", messageId: message.id },
      id: "user-message-context",
      type: "data-chat-user-message-context",
    },
    ...parts,
  ]
}

function chatReplyMetadata(message: ChatSdkMessage): Record<string, unknown> | undefined {
  const replyTo = message.replyTo
  if (!replyTo) return
  return objectWithoutUndefined({
    attachmentCount: replyTo.attachments.length,
    author: objectWithoutUndefined({
      fullName: replyTo.author.fullName,
      isBot: replyTo.author.isBot,
      isMe: replyTo.author.isMe,
      userId: replyTo.author.userId,
      userName: replyTo.author.userName,
    }),
    dateSent: isoDate(replyTo.metadata.dateSent),
    messageId: replyTo.id,
    text: replyTo.text,
  })
}

function chatMessageMetadata(thread: Thread, message: ChatSdkMessage, messageContext?: MessageContext): Record<string, unknown> | undefined {
  const platformChannelId = thread.adapter.channelIdFromThreadId(message.threadId)
  return objectWithoutUndefined({
    chat: objectWithoutUndefined({
      edited: message.metadata.edited,
      editedAt: isoDate(message.metadata.editedAt),
      isMention: message.isMention,
      messageId: message.id,
      replyTo: chatReplyMetadata(message),
      platform: objectWithoutUndefined({
        channelId: platformChannelId,
        threadId: message.threadId,
      }),
      skippedCount: messageContext?.skipped.length,
      threadId: message.threadId,
      totalSinceLastHandler: messageContext?.totalSinceLastHandler,
    }),
  })
}

async function chatSdkMessageToUiMessage(
  message: ChatSdkMessage,
  metadata?: Record<string, unknown>,
  options?: ChatMessagePartOptions,
): Promise<UIMessageLike> {
  const uiMessage: UIMessageLike = {
    createdAt: isoDate(message.metadata.dateSent),
    id: message.id,
    ...(metadata ? { metadata } : {}),
    parts: await chatMessagePartsWithReply(message, options),
    role: message.author.isMe ? "assistant" : "user",
  }
  chatUiMessageSources.set(uiMessage, message)
  return uiMessage
}

// Message headers need the Chat SDK author, attachments, and reply that the UI message does not keep.
const chatUiMessageSources = new WeakMap<UIMessageLike, ChatSdkMessage>()
const chatReplyQuoteMaxLength = 280

/**
 * Thread history returns serialized messages without attachment callbacks.
 * Rebuild image callbacks only when `triggerHistory.maxImages` can send history images again.
 */
function chatHistoryPartOptions(thread: Thread, options: AgentChatOptions | undefined): ChatMessagePartOptions {
  if (!chatTriggerHistoryImages(resolveChatTriggerHistory(options)).maxImages) return {}
  // SAFETY: Chat SDK adapters may implement this optional method. The Adapter type does not declare it.
  const adapter = thread.adapter as Adapter & { rehydrateAttachment?: (attachment: Attachment) => Attachment }
  const rehydrate = adapter.rehydrateAttachment
  if (typeof rehydrate !== "function") return {}
  return {
    rehydrateAttachment(attachment) {
      const image = attachment.type === "image" || (typeof attachment.mimeType === "string" && attachment.mimeType.startsWith("image/"))
      if (!image || attachment.fetchData || attachment.data) return attachment
      try {
        return rehydrate.call(adapter, attachment)
      } catch {
        return attachment
      }
    },
  }
}

function chatMessageTime(value: unknown): number | undefined {
  const time = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? time : undefined
}

function chatHeaderTimeZone(options: AgentChatOptions | undefined): string {
  const timeZone = typeof options?.timeZone === "string" && options.timeZone ? options.timeZone : "UTC"
  try {
    new Intl.DateTimeFormat("en-US", { timeZone })
    return timeZone
  } catch {
    return "UTC"
  }
}

function chatHeaderMessageId(id: unknown): string | undefined {
  return typeof id === "string" && id ? id.split(":").pop() : undefined
}

function chatHeaderName(value: unknown): string {
  return String(value ?? "").replace(/[[\]]/g, "").replace(/\s+/g, " ").trim()
}

function chatHeaderAttachmentLabel(attachment: Attachment): string {
  const mediaType = typeof attachment.mimeType === "string" ? attachment.mimeType : ""
  const label = attachment.type === "image" || mediaType.startsWith("image/")
    ? "photo"
    : attachment.type === "audio" || mediaType.startsWith("audio/")
      ? "voice"
      : attachment.type === "video" || mediaType.startsWith("video/") ? "video" : "file"
  const uniqueId = attachment.fetchMetadata?.fileUniqueId
  return typeof uniqueId === "string" && uniqueId ? `${label} ${uniqueId}` : label
}

function chatHeaderQuote(text: string): string {
  const quote = text.replace(/\s+/g, " ").trim()
  return quote.length > chatReplyQuoteMaxLength ? `${quote.slice(0, chatReplyQuoteMaxLength - 1)}…` : quote
}

type UIMessageLikePart = NonNullable<UIMessageLike["parts"]>[number]

function chatPartType(part: UIMessageLikePart): string | undefined {
  return typeof part.type === "string" ? part.type : undefined
}

function chatPartId(part: UIMessageLikePart): string | undefined {
  return "id" in part && typeof part.id === "string" ? part.id : undefined
}

function isChatReplyModelPart(part: UIMessageLikePart): boolean {
  const type = chatPartType(part)
  return !!type && isChatReplyPartType(type)
}

function chatReplyLine(replyTo: ChatSdkMessage, timeZone: string, keptIds: Set<string>, shownIds: Set<string>): string {
  const author = replyTo.author.isMe
    ? "your"
    : replyTo.author.isBot === true ? "bot" : `${chatHeaderName(replyTo.author.fullName || replyTo.author.userName || "user")}'s`
  const time = chatMessageTime(replyTo.metadata.dateSent)
  const quote = shownIds.has(replyTo.id) ? "(shown above)" : replyTo.text ? `"${chatHeaderQuote(replyTo.text)}"` : ""
  const media = replyTo.attachments.map((attachment, index) =>
    `${chatHeaderAttachmentLabel(attachment)}${keptIds.has(`reply-input-attachment-${index + 1}`) ? " attached below" : " (not shown)"}`)
  return formatChatReplyLine({
    author,
    media,
    messageId: chatHeaderMessageId(replyTo.id) ?? "unknown",
    quote,
    time: time === undefined ? undefined : formatChatHeaderTime(time, timeZone, true),
  })
}

/**
 * Steering input reaches a run that has not seen this message's history window, so its reply
 * line quotes the message it answers instead of pointing to it as shown above.
 */
function chatSteeringUiMessage(uiMessage: UIMessageLike, message: ChatSdkMessage, options: AgentChatOptions | undefined): UIMessageLike {
  if (!message.replyTo || !Array.isArray(uiMessage.parts)) return uiMessage
  const keptIds = new Set(uiMessage.parts.map(chatPartId).filter((id) => typeof id === "string"))
  const replyLine = chatReplyLine(message.replyTo, chatHeaderTimeZone(options), keptIds, new Set())
  return {
    ...uiMessage,
    parts: uiMessage.parts.map(part => chatPartType(part) === "data-chat-reply-context"
      ? { ...part, data: { ...("data" in part && isRuntimeRecord(part.data) ? part.data : {}), modelText: replyLine } }
      : part),
  }
}

/**
 * Give the model one readable header per user message and limit history attachments.
 * Current and queued messages keep every attachment. History keeps only the newest
 * `triggerHistory.maxImages` images sent within `triggerHistory.maxAgeMs`. The header's
 * `data.omittedAttachments` names each attachment left out and why, so the Driver can record it.
 */
function decorateChatTriggerMessages(
  thread: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
  messageContext: MessageContext | undefined,
  messages: UIMessageLike[],
): UIMessageLike[] {
  const timeZone = chatHeaderTimeZone(options)
  const { maxAgeMs, maxImages } = chatTriggerHistoryImages(resolveChatTriggerHistory(options))
  const currentTime = chatMessageTime(message.metadata.dateSent) ?? Date.now()
  const isRecent = (time: number | undefined) => time !== undefined && currentTime - time <= maxAgeMs
  const retainedIds = new Set([message.id, ...(messageContext?.skipped ?? []).map(item => item.id)].filter(Boolean))
  const retainedMessages = new Set([message, ...(messageContext?.skipped ?? [])])
  const shownIds = new Set(messages.filter(item => isRecent(chatMessageTime(item.createdAt))).map(item => item.id).filter((id) => typeof id === "string"))
  let remainingImages = maxImages
  const decorated = messages.slice().reverse().map((uiMessage): UIMessageLike => {
    if (!Array.isArray(uiMessage.parts)) return uiMessage
    if (uiMessage.role !== "user") return { ...uiMessage, parts: uiMessage.parts.filter(part => !isChatReplyModelPart(part)) }
    const source = chatUiMessageSources.get(uiMessage)
    const retained = (!!uiMessage.id && retainedIds.has(uiMessage.id)) || (!!source && retainedMessages.has(source))
    if (!source) {
      // A message from an earlier selection already has its header and attachment limit.
      if (!retained) remainingImages -= uiMessage.parts.filter(part => isAttachmentPart(part) && part.type === "image").length
      return uiMessage
    }
    const parts = uiMessage.parts.filter(part => chatPartType(part) !== chatMessageHeaderPartType)
    if (!parts.length) return uiMessage
    const time = chatMessageTime(uiMessage.createdAt)
    const omittedAttachments: ChatOmittedAttachment[] = []
    const kept = parts.filter((part) => {
      if (retained || !isAttachmentPart(part) || chatPartId(part)?.startsWith("reply-input-")) return true
      const reason = part.type !== "image" ? "not-image" : !isRecent(time) ? "max-age" : remainingImages <= 0 ? "max-images" : undefined
      if (reason) {
        omittedAttachments.push({ ...(part.id ? { id: part.id } : {}), mediaType: part.mediaType, ...(part.name ? { name: part.name } : {}), reason })
        return false
      }
      remainingImages--
      return true
    })
    const keptIds = new Set(kept.map(chatPartId).filter((id) => typeof id === "string"))
    const media = source.attachments.map((attachment, index) => {
      const label = chatHeaderAttachmentLabel(attachment)
      return keptIds.has(`attachment-${index + 1}`) ? label : `${label} (not shown)`
    })
    const messageId = chatHeaderMessageId(uiMessage.id)
    const sender = thread.isDM
      ? undefined
      : `from ${chatHeaderName(source.author.fullName || source.author.userName || "unknown")} (id ${chatHeaderName(source.author.userId)})`
    const header = formatChatMessageHeader([
      time === undefined ? undefined : formatChatHeaderTime(time, timeZone),
      messageId ? `msg ${messageId}` : undefined,
      sender,
      ...media,
      source.metadata.edited ? "edited" : undefined,
    ])
    const replyLine = source.replyTo ? chatReplyLine(source.replyTo, timeZone, keptIds, shownIds) : undefined
    return {
      ...uiMessage,
      parts: [
        { data: { modelText: header, ...(omittedAttachments.length ? { omittedAttachments } : {}) }, id: "message-header", type: chatMessageHeaderPartType },
        ...kept.map(part => isChatReplyModelPart(part)
          ? { ...part, data: { ...("data" in part && isRuntimeRecord(part.data) ? part.data : {}), modelText: part.type === "data-chat-reply-context" && replyLine ? replyLine : "" } }
          : part),
      ],
    }
  })
  return decorated.reverse()
}

function chatAuthorizationUiMessage(thread: Thread, message: ChatSdkMessage, messageContext?: MessageContext): UIMessageLike {
  const metadata = chatMessageMetadata(thread, message, messageContext)
  return {
    createdAt: isoDate(message.metadata.dateSent),
    id: message.id,
    ...(metadata ? { metadata } : {}),
    parts: message.text ? [{ id: "text-0", text: message.text, type: "text" }] : [],
    role: message.author.isMe ? "assistant" : "user",
  }
}

interface ChatThreadHistoryCache {
  getMessages(threadId: string, limit?: number): Promise<ChatSdkMessage[]>
}

function chatThreadHistoryCache(thread: Thread): ChatThreadHistoryCache | undefined {
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const history = (thread as { _threadHistory?: unknown })._threadHistory
  if (!history || typeof history !== "object") return
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const getMessages = (history as { getMessages?: unknown }).getMessages
  if (typeof getMessages !== "function") return
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return history as ChatThreadHistoryCache
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
}

async function durableChatThreadMessages(thread: Thread, limit: number): Promise<ChatSdkMessage[]> {
  try {
    return (await chatThreadHistoryCache(thread)?.getMessages(thread.id, limit)) ?? []
  } catch {
    return []
  }
}

async function chatTriggerMessages(
  thread: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
  messageContext?: MessageContext,
  historyThroughCurrent = false,
  previousMessages?: UIMessageLike[],
): Promise<UIMessageLike[]> {
  const messages = await selectChatTriggerMessages(thread, message, options, messageContext, historyThroughCurrent, previousMessages)
  return decorateChatTriggerMessages(thread, message, options, messageContext, messages)
}

async function selectChatTriggerMessages(
  thread: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
  messageContext?: MessageContext,
  historyThroughCurrent = false,
  previousMessages?: UIMessageLike[],
): Promise<UIMessageLike[]> {
  const current = await chatSdkMessageToUiMessage(message, chatMessageMetadata(thread, message, messageContext), {
    includeReplyAttachmentInput: true,
    rejectOversizedTextAttachments: true,
  })
  const queued = options?.concurrency === "queue" || options?.concurrency === "steer"
    ? await Promise.all((messageContext?.skipped ?? []).map(item => chatSdkMessageToUiMessage(item, undefined, {
        includeReplyAttachmentInput: true,
        rejectOversizedTextAttachments: true,
      })))
    : []
  const retained = [...queued, current]
  const limit = chatTriggerHistoryLimit(resolveChatTriggerHistory(options))
  if (!limit) return retained
  const history = chatHistoryPartOptions(thread, options)

  const fetchedNewestFirst: UIMessageLike[] = []
  const boundHistory = historyThroughCurrent || options?.concurrency === "steer"
  const unindexedNewestFirst: UIMessageLike[] = []
  let reachedCurrent = !boundHistory || !message.id
  try {
    for await (const item of thread.messages) {
      if (!reachedCurrent) {
        if (item.id !== message.id) {
          if (!historyThroughCurrent && unindexedNewestFirst.length < limit) {
            unindexedNewestFirst.push(await chatSdkMessageToUiMessage(item, undefined, history))
          }
          continue
        }
        reachedCurrent = true
      }
      fetchedNewestFirst.push(item.id && message.id && item.id === message.id ? current : await chatSdkMessageToUiMessage(item, undefined, history))
      if (fetchedNewestFirst.length >= limit) break
    }
  } catch {}
  if (!reachedCurrent && !historyThroughCurrent) fetchedNewestFirst.push(...unindexedNewestFirst)

  let durable = await durableChatThreadMessages(thread, limit)
  if (boundHistory && message.id) {
    const currentIndex = durable.findIndex(item => item.id === message.id)
    // Without the current message, the later durable read has no safe history boundary.
    durable = currentIndex >= 0 ? durable.slice(0, currentIndex + 1) : []
  }
  let messages = [
    ...(await Promise.all(durable.map((item) => (item.id && message.id && item.id === message.id ? current : chatSdkMessageToUiMessage(item, undefined, history))))),
    ...fetchedNewestFirst.slice().reverse(),
  ].reduce<UIMessageLike[]>((deduped, item) => {
    if (!item.id) {
      deduped.push(item)
      return deduped
    }
    const existing = deduped.findIndex((message) => message.id === item.id)
    if (existing === -1) deduped.push(item)
    else deduped[existing] = item
    return deduped
  }, [])

  if (historyThroughCurrent && current.id) {
    const currentIndex = messages.findIndex((item) => item.id === current.id)
    const previousIndex = previousMessages?.findIndex((item) => item.id === current.id) ?? -1
    messages = currentIndex >= 0
      ? messages.slice(0, currentIndex + 1)
      : previousMessages && previousIndex >= 0 ? previousMessages.slice(0, previousIndex + 1) : [current]
  } else if (!current.id || !messages.some((item) => item.id === current.id)) {
    messages.push(current)
  } else if (boundHistory) {
    messages = messages.slice(0, messages.findIndex((item) => item.id === current.id) + 1)
  }
  if (!queued.length) return messages.slice(-limit)
  const retainedIds = new Set(retained.map(item => item.id))
  return [...messages.slice(-limit).filter(item => !retainedIds.has(item.id)), ...retained]
}

function createChatTriggerInput(
  provider: string,
  thread: Thread,
  message: ChatSdkMessage,
  messages: UIMessageLike[],
  messageContext?: MessageContext,
  channelId?: string,
  deliveryId?: string,
): AgentChatMessageTriggerInput {
  const platformChannelId = thread.adapter.channelIdFromThreadId(message.threadId)
  const runId = `${provider}:${message.id || deliveryId}`
  const user = objectWithoutUndefined({
    id: message.author.userId,
    isBot: message.author.isBot,
    isMe: message.author.isMe,
    name: message.author.fullName,
    username: message.author.userName,
  })
  const email = chatMessageAuthorEmail(message)
  return {
    ...(email ? { meta: { email } } : {}),
    messages: scopeCurrentChatUiMessage(messages, message.id, runId),
    run: {
      channelId: channelId || platformChannelId,
      messageId: message.id,
      origin: provider,
      runId,
      threadId: message.threadId,
    },
    user,
  }
}

function scopeCurrentChatUiMessage(messages: UIMessageLike[], messageId: string | undefined, scope: string): UIMessageLike[] {
  const currentIndex = messageId ? messages.findIndex((message) => message.id === messageId) : messages.length - 1
  const current = messages[currentIndex]
  if (!current || current.id) return messages
  return messages.map((message, index) => (index === currentIndex ? { ...message, id: `${scope}:ui-${index}` } : message))
}

function accessChatInput(thread: Thread, message: ChatSdkMessage, messageContext?: MessageContext): Record<string, unknown> {
  return {
    message: objectWithoutUndefined({
      attachmentCount: message.attachments.length,
      id: message.id,
      isMention: message.isMention,
      text: message.text,
      threadId: message.threadId,
    }),
    queue: objectWithoutUndefined({
      skippedCount: messageContext?.skipped.length,
      totalSinceLastHandler: messageContext?.totalSinceLastHandler,
    }),
    thread: {
      id: thread.id,
      isDM: thread.isDM,
    },
  }
}

function chatErrorHookArgs(
  thread: Thread,
  message: ChatSdkMessage,
  input: AgentChatMessageTriggerInput | undefined,
  run: AgentRunMetadata | undefined,
  error: unknown,
  toolResults: AgentToolStepItem[],
  abortSignal?: AbortSignal,
  onPost?: () => void,
  invocation?: AgentInvocationReference,
  consoleLink = false,
): AgentChatErrorHookArgs<ViteAgentRouteRuntimeConfig> {
  const inputMessage = input?.messages.at(-1)
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const metadata = inputMessage?.metadata && typeof inputMessage.metadata === "object" && inputMessage.metadata !== null ? (inputMessage.metadata as Record<string, unknown>) : undefined
  return {
    error,
    publicError: toAgentPublicError(error, "http"),
    history: input ? uiMessagesToAgentMessages(input.messages) : [],
    message: {
      id: inputMessage?.id || message.id,
      ...(metadata ? { metadata } : {}),
      text: message.text,
    },
    run,
    ...(invocation ? { invocation } : {}),
    toolResults: [...toolResults],
    thread: {
      post: async (postedMessage) => {
        const consoleUrl = consoleLink ? invocation?.consoleUrl : undefined
        // SAFETY: The error hook accepts the same chat message payloads as postChatMessage.
        const posted = postedMessage as AgentChatMessage
        const message = consoleUrl && typeof postedMessage === "string" && !postedMessage.includes(consoleUrl)
          ? `${postedMessage}\n\nDetails: ${consoleUrl}`
          : consoleUrl && isTextChatMessage(posted) && !posted.text.includes(consoleUrl)
            ? { ...posted, text: `${posted.text}\n\nDetails: ${consoleUrl}` }
            : postedMessage
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        await postChatMessage(thread, message as AgentChatMessage, abortSignal)
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        onPost?.()
      },
    },
  }
}

function isTextChatMessage(message: AgentChatMessage): message is { text: string } {
  return typeof message === "object" && message !== null && "text" in message && typeof message.text === "string"
}

function chatMessageDeliveryArtifacts(message: AgentChatMessage): readonly PublishedAgentDeliveryArtifact[] {
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const artifacts = (message as { artifacts?: unknown }).artifacts
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return Array.isArray(artifacts) ? (artifacts as readonly PublishedAgentDeliveryArtifact[]) : []
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
}

// Chat SDK keeps the triggering message only on the handler's ThreadImpl. Read it by shape, because an adapter can load another copy of `chat`.
function chatReplyTargetId(thread: Thread): string | undefined {
  if (!thread.adapter.reply) return undefined
  const target: unknown = Reflect.get(thread, "_currentMessage")
  if (!isRuntimeRecord(target) || target.threadId !== thread.id || (isRuntimeRecord(target.author) && (target.author.isMe === true || target.author.isBot === true))) return undefined
  return isChatReplyTargetId(target.id) ? target.id : undefined
}

/** Answers the triggering message as a native reply when the adapter supports it. */
async function postChatReply(thread: Thread, message: AdapterPostableMessage): Promise<unknown> {
  const targetId = chatReplyTargetId(thread)
  return targetId ? await thread.reply(targetId, message) : await thread.post(message)
}

async function postChatMessage(thread: Thread, message: AgentChatMessage, abortSignal?: AbortSignal): Promise<void> {
  message = formatChannelCitationMessage(message)
  if (isAsyncIterable(message)) {
    let markdown = ""
    const stream = (async function* () {
      for await (const chunk of message) {
        markdown += chunk
        yield chunk
      }
    })()
    const sent = await thread.post(thread.adapter.stream ? new StreamingPlan(stream) : stream)
    await removeAbortedChatDelivery(sent, abortSignal)
    await finishDiscordSplitStream(thread, sent, markdown || sentMessageText(sent), abortSignal)
    await removeAbortedChatDelivery(sent, abortSignal)
    return
  }
  if (typeof message !== "object" || message === null) {
    if (await postDiscordSplitContent(thread, message, abortSignal)) return
    await removeAbortedChatDelivery(await postChatReply(thread, message), abortSignal)
    return
  }

  const attachments = deliveryArtifactAttachments(chatMessageDeliveryArtifacts(message))
  if (!attachments.length) {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    const postable = isTextChatMessage(message) ? message.text : (message as AdapterPostableMessage)
    if (await postDiscordSplitContent(thread, postable, abortSignal)) return
    await removeAbortedChatDelivery(await postChatReply(thread, postable), abortSignal)
    return
  }

  if (isTextChatMessage(message)) {
    await removeAbortedChatDelivery(await postChatReply(thread, { attachments, raw: message.text }), abortSignal)
    return
  }

  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const { artifacts: _artifacts, ...postable } = message as Exclude<AgentChatMessage, string | { text: string }> & {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    artifacts?: readonly PublishedAgentDeliveryArtifact[]
    attachments?: unknown
  }
  await removeAbortedChatDelivery(
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    await postChatReply(thread, {
      ...postable,
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      attachments: [...(Array.isArray(postable.attachments) ? (postable.attachments as Attachment[]) : []), ...attachments],
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    } as AdapterPostableMessage),
    abortSignal,
  )
}

async function replaceManualDeliveryPlaceholder(placeholder: unknown, message: AgentChatMessage): Promise<boolean> {
  message = formatChannelCitationMessage(message)
  if (!placeholder || typeof placeholder !== "object" || !("edit" in placeholder) || typeof placeholder.edit !== "function") return false
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const target = placeholder as { edit: (message: unknown) => Promise<unknown> }
  if (isAsyncIterable(message)) {
    let markdown = ""
    for await (const chunk of message) markdown += chunk
    await target.edit({ markdown })
    return true
  }
  if (typeof message !== "object" || message === null) {
    await target.edit(message)
    return true
  }
  if (deliveryArtifactAttachments(chatMessageDeliveryArtifacts(message)).length) return false
  await target.edit(isTextChatMessage(message) ? message.text : message)
  return true
}

async function deleteManualDeliveryPlaceholder(placeholder: unknown): Promise<void> {
  const message = "Manual chat delivery could not remove its placeholder."
  if (!placeholder || typeof placeholder !== "object" || !("delete" in placeholder) || typeof placeholder.delete !== "function") {
    throw agentDiagnostics.AGENT_R0818({ message: message })
  }
  try {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    await (placeholder as { delete: () => Promise<unknown> }).delete()
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  } catch (cause) {
    throw agentDiagnostics.AGENT_R0819({ message: message, cause })
  }
}

async function deliverToManualDeliveryPlaceholder(placeholder: unknown, message: AgentChatMessage, beforeDelete?: () => void): Promise<boolean> {
  if (!placeholder) return false
  if (await replaceManualDeliveryPlaceholder(placeholder, message).catch(() => false)) return true
  beforeDelete?.()
  await deleteManualDeliveryPlaceholder(placeholder)
  return false
}

interface ManualChatDeliveryState {
  errorFallback?: string
  placeholder?: unknown
  placeholderCleanup?: Promise<void>
}

const cloudflareChatBackgroundTimeoutMs = 30_000
const cloudflareChatFallbackTimeoutMs = 2_000
const cloudflareChatInvocationTimeoutMs = cloudflareChatBackgroundTimeoutMs - cloudflareChatFallbackTimeoutMs
const chatFallbackDeliveryReserveMs = 1_000

export async function postChatErrorFallback(
  error: unknown,
  thread: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
  input: AgentChatMessageTriggerInput | undefined,
  run: AgentRunMetadata | undefined,
  toolResults: AgentToolStepItem[],
  manualDelivery?: ManualChatDeliveryState,
  maximumInvocationDeadline?: number,
  invocation?: AgentInvocationReference,
): Promise<boolean> {
  console.error({
    component: "@vite-hub/agent",
    error: serializeErrorForLog(error),
    event: "chat.message.error",
    message_id: message.id,
    thread_id: message.threadId,
  })
  const fallbackResolutionTimeout =
    maximumInvocationDeadline === undefined
      ? undefined
      : Math.max(0, maximumInvocationDeadline + cloudflareChatFallbackTimeoutMs - chatFallbackDeliveryReserveMs - Date.now())
  let callbackDelivered = false
  let resolveCallbackDelivery: (() => void) | undefined
  const callbackDelivery = new Promise<void>((resolve) => {
    resolveCallbackDelivery = resolve
  })
  const fallbackResolutionAbort = maximumInvocationDeadline === undefined ? undefined : new AbortController()
  const fallbackResolution = resolveChatErrorFallbackText(
    options,
    chatErrorHookArgs(thread, message, input, run, error, toolResults, fallbackResolutionAbort?.signal, () => {
      callbackDelivered = true
      resolveCallbackDelivery?.()
    }, invocation, options?.consoleLink),
    () => callbackDelivered,
    (resolution) => enforceChatInvocationTimeout(resolution, fallbackResolutionTimeout, fallbackResolutionAbort),
  )
  const fallback = typeof options?.errorFallbackText === "function"
    ? await Promise.race([fallbackResolution, callbackDelivery.then(() => undefined)])
    : await fallbackResolution
  if (callbackDelivered) fallbackResolutionAbort?.abort()
  if (fallback && manualDelivery) manualDelivery.errorFallback = fallback
  if (manualDelivery?.placeholderCleanup) {
    const cleanup = manualDelivery.placeholderCleanup.catch(() => undefined)
    if (maximumInvocationDeadline === undefined) await cleanup
    else {
      await enforceChatInvocationTimeout(
        cleanup,
        Math.max(0, maximumInvocationDeadline + cloudflareChatFallbackTimeoutMs - chatFallbackDeliveryReserveMs - Date.now()),
      ).catch(() => undefined)
    }
  }
  const fallbackPlaceholder = manualDelivery?.placeholderCleanup ? undefined : manualDelivery?.placeholder
  const fallbackDeliveryAbort = maximumInvocationDeadline === undefined ? undefined : new AbortController()
  const transcript = transcriptThreads.get(thread)
  let fallbackPost: unknown
  const fallbackDelivery = (async (): Promise<boolean> => {
    if (!fallback) {
      if (fallbackPlaceholder) await deleteManualDeliveryPlaceholder(fallbackPlaceholder)
      return true
    }
    if (await deliverToManualDeliveryPlaceholder(fallbackPlaceholder, fallback)) return true
    fallbackDeliveryAbort?.signal.throwIfAborted()
    // Record only after accepting the provider delivery; a late post is deleted below.
    const sent = await (transcript?.thread ?? thread).post(fallback).catch(() => undefined)
    if (!sent) return false
    if (fallbackDeliveryAbort?.signal.aborted) {
      await deleteManualDeliveryPlaceholder(sent)
      fallbackDeliveryAbort.signal.throwIfAborted()
    }
    fallbackPost = sent
    return true
  })()
  const delivered = maximumInvocationDeadline === undefined
    ? await fallbackDelivery
    : await enforceChatInvocationTimeout(
        fallbackDelivery,
        Math.max(0, maximumInvocationDeadline + cloudflareChatFallbackTimeoutMs - Date.now()),
        fallbackDeliveryAbort,
      ).catch(() => false)
  if (delivered && fallback && fallbackPost && transcript) {
    await transcript.recorder.outbound(
      transcript.thread.adapter,
      transcript.thread.id,
      isRuntimeRecord(fallbackPost) && typeof fallbackPost.id === "string" ? fallbackPost.id : undefined,
      fallback,
      transcript.userKey,
    )
  }
  return delivered
}

function createChatFinishExtension(
  input: AgentChatMessageTriggerInput,
  registration: AgentWebhookRegistrationDefinition,
): AgentChatQueuedFinishExtension {
  const messages: QueuedChatFinishMessage[] = []
  const extension: AgentChatQueuedFinishExtension = {
    [chatFinishMessagesKey]: messages,
    [chatFinishDeliveryRegistrarKey]: (message, callback, options) => {
      const queued = messages.findLast(candidate => candidate.callbacks.length === 0 && Object.is(candidate.message, message))
      if (!queued) return false
      queued.directCallback = undefined
      queued.callbacks.push(callback)
      queued.shouldSkip = options?.shouldSkip
      queued.continueOnError = options?.continueOnError
      queued.onError = options?.onError
      return true
    },
    provider: chatRegistrationOrigin(registration),
    sendMessage: async (message) => {
      const queued = {
        callbacks: [],
        directCallback: chatFinishDirectReplyTrace(extension, message),
        message,
      } satisfies QueuedChatFinishMessage
      messages.push(queued)
    },
  }
  if (input.run) extension.run = input.run
  return extension
}

async function* abortableChatMessage(message: AsyncIterable<string>, abortSignal: AbortSignal): AsyncIterable<string> {
  const iterator = message[Symbol.asyncIterator]()
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await iterator.return?.().catch(() => undefined)
  }
  try {
    while (true) {
      abortSignal.throwIfAborted()
      const next = await new Promise<IteratorResult<string>>((resolve, reject) => {
        const onAbort = () => {
          void close()
          reject(abortSignal.reason)
        }
        abortSignal.addEventListener("abort", onAbort, { once: true })
        iterator
          .next()
          .then(resolve, reject)
          .finally(() => {
            abortSignal.removeEventListener("abort", onAbort)
          })
      })
      if (next.done) return
      yield next.value
    }
  } finally {
    await close()
  }
}

async function collectAbortableChatMessage(message: AsyncIterable<string>, abortSignal: AbortSignal): Promise<{ markdown: string }> {
  let markdown = ""
  for await (const chunk of abortableChatMessage(message, abortSignal)) markdown += chunk
  return { markdown }
}

function captureStaticChatFinishMessage(message: AgentChatMessage, capture: ChatFinishDeliveryCapture): void {
  const content = typeof message === "string"
    ? message
    : isTextChatMessage(message)
      ? message.text
      : typeof message === "object" && message !== null && "markdown" in message && typeof message.markdown === "string"
        ? message.markdown
        : undefined
  if (content === undefined) return
  capture.content = content.slice(0, 16 * 1024)
  capture.truncated = content.length > 16 * 1024
}

async function settleChatFinishDeliveryCallbacks(
  callbacks: readonly ChatFinishDeliveryCallback[],
  capture: ChatFinishDeliveryCapture,
): Promise<void> {
  await Promise.allSettled(callbacks.map(callback => Promise.resolve().then(() => callback(capture))))
}

async function deliverPrimaryChatReply(
  chat: AgentChatQueuedFinishExtension,
  deliver: () => Promise<void>,
): Promise<void> {
  try {
    await deliver()
  }
  catch (error) {
    const callback = chatFinishPrimaryReplyTrace(chat)
    if (callback) {
      await settleChatFinishDeliveryCallbacks([callback], {
        content: "",
        error: error instanceof Error ? error.message : String(error),
        truncated: false,
      })
    }
    throw error
  }
  const callback = chatFinishPrimaryReplyTrace(chat)
  if (callback) await settleChatFinishDeliveryCallbacks([callback], { content: "", truncated: false })
}

function captureStreamedChatFinishMessage(
  source: AsyncIterable<string>,
  capture: ChatFinishDeliveryCapture,
): AsyncIterable<string> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = source[Symbol.asyncIterator]()
      return {
        async next() {
          const result = await iterator.next()
          if (result.done) return result
          const chunk = result.value
          if (capture.content.length < 16 * 1024) {
            const remaining = 16 * 1024 - capture.content.length
            capture.content += chunk.slice(0, remaining)
            if (chunk.length > remaining) capture.truncated = true
          }
          else if (chunk.length > 0) capture.truncated = true
          return result
        },
        async return() {
          return await iterator.return?.() ?? { done: true as const, value: undefined }
        },
        async throw(error?: unknown) {
          if (iterator.throw) return await iterator.throw(error)
          throw error
        },
      }
    },
  }
}

async function flushChatFinishExtensionMessages(
  thread: Thread,
  chat: AgentChatQueuedFinishExtension,
  manualDelivery: ManualChatDeliveryState,
  waitUntil: AgentWaitUntil,
  finalDelivery?: "new-message" | "placeholder",
  abortSignal?: AbortSignal,
): Promise<void> {
  const messages = chat[chatFinishMessagesKey].splice(0)
  for (const [index, queued] of messages.entries()) {
    const callbacks = queued.directCallback ? [queued.directCallback, ...queued.callbacks] : queued.callbacks
    let message = formatChannelCitationMessage(queued.message)
    const capture: ChatFinishDeliveryCapture = { content: "", truncated: false }
    if (isAsyncIterable(message) && callbacks.length) {
      message = captureStreamedChatFinishMessage(message, capture)
    }
    else if (callbacks.length) captureStaticChatFinishMessage(message, capture)
    try {
      abortSignal?.throwIfAborted()
      if (queued.shouldSkip?.()) {
        capture.skipped = "Same text as the final reply."
        await settleChatFinishDeliveryCallbacks(callbacks, capture)
        continue
      }
      if (abortSignal && isAsyncIterable(message)) {
        message = manualDelivery.placeholder ? await collectAbortableChatMessage(message, abortSignal) : abortableChatMessage(message, abortSignal)
      }
      if (manualDelivery.placeholder) {
        if (isAsyncIterable(message)) {
          let markdown = ""
          for await (const chunk of message) markdown += chunk
          message = { markdown }
          abortSignal?.throwIfAborted()
        }
        const placeholder = manualDelivery.placeholder
        if (finalDelivery === "placeholder") {
          const deliveredToPlaceholder = await deliverToManualDeliveryPlaceholder(placeholder, message)
          if (deliveredToPlaceholder) {
            if (manualDelivery.placeholder === placeholder) manualDelivery.placeholder = undefined
            await settleChatFinishDeliveryCallbacks(callbacks, capture)
            continue
          }
          if (manualDelivery.placeholder === placeholder) manualDelivery.placeholder = undefined
          await postChatMessage(thread, message, abortSignal)
          await settleChatFinishDeliveryCallbacks(callbacks, capture)
          continue
        }
        if (finalDelivery === "new-message") {
          let posted = false
          try {
            await postChatMessage(thread, message, abortSignal)
            posted = true
          }
          catch (postError) {
            abortSignal?.throwIfAborted()
            if (!await replaceManualDeliveryPlaceholder(placeholder, message).catch(() => false)) throw postError
          }
          if (posted) {
            if (manualDelivery.placeholder === placeholder) manualDelivery.placeholder = undefined
            const placeholderCleanup = deleteManualDeliveryPlaceholder(placeholder).catch(() => undefined)
            manualDelivery.placeholderCleanup = placeholderCleanup
            try {
              waitUntil(placeholderCleanup.finally(() => {
                if (manualDelivery.placeholderCleanup === placeholderCleanup) manualDelivery.placeholderCleanup = undefined
              }))
            }
            catch {}
          }
          else if (manualDelivery.placeholder === placeholder) manualDelivery.placeholder = undefined
          await settleChatFinishDeliveryCallbacks(callbacks, capture)
          continue
        }
        let deliveredToPlaceholder = false
        const placeholderCleanup = (async () => {
          try {
            await deleteManualDeliveryPlaceholder(placeholder)
          } catch {
            abortSignal?.throwIfAborted()
            deliveredToPlaceholder = await replaceManualDeliveryPlaceholder(placeholder, message).catch(() => false)
            abortSignal?.throwIfAborted()
          }
          manualDelivery.placeholder = undefined
          abortSignal?.throwIfAborted()
        })()
        manualDelivery.placeholderCleanup = placeholderCleanup
        try {
          await placeholderCleanup
        } finally {
          if (manualDelivery.placeholderCleanup === placeholderCleanup) {
            manualDelivery.placeholderCleanup = undefined
          }
        }
        if (deliveredToPlaceholder) {
          await settleChatFinishDeliveryCallbacks(callbacks, capture)
          continue
        }
      }
      await postChatMessage(thread, message, abortSignal)
    }
    catch (error) {
      capture.error = error instanceof Error ? error.message : String(error)
      queued.onError?.()
      await settleChatFinishDeliveryCallbacks(callbacks, capture)
      // A failed automatic final reply must leave the queued finish-hook fallback deliverable.
      if (queued.continueOnError && index + 1 < messages.length && !abortSignal?.aborted) continue
      const skippedCapture: ChatFinishDeliveryCapture = {
        content: "",
        skipped: `Skipped after an earlier queued reply failed: ${capture.error}`,
        truncated: false,
      }
      for (const skipped of messages.slice(index + 1)) {
        const skippedCallbacks = skipped.directCallback ? [skipped.directCallback, ...skipped.callbacks] : skipped.callbacks
        await settleChatFinishDeliveryCallbacks(skippedCallbacks, skippedCapture)
      }
      throw error
    }
    await settleChatFinishDeliveryCallbacks(callbacks, capture)
  }
}

async function skipChatFinishExtensionMessages(chat: AgentChatQueuedFinishExtension | undefined, error: unknown): Promise<void> {
  if (!chat) return
  const skipped = `Skipped before queued reply delivery: ${channelDeliveryError(error)}`
  for (const queued of chat[chatFinishMessagesKey].splice(0)) {
    const capture: ChatFinishDeliveryCapture = { content: "", skipped, truncated: false }
    captureStaticChatFinishMessage(queued.message, capture)
    const callbacks = queued.directCallback ? [queued.directCallback, ...queued.callbacks] : queued.callbacks
    await settleChatFinishDeliveryCallbacks(callbacks, capture)
  }
}

function withChatFinishExtension<CALL_OPTIONS>(input: AgentRunInput<CALL_OPTIONS>, chat: AgentChatFinishExtension): AgentRunInput<CALL_OPTIONS> {
  return {
    ...input,
    context: {
      ...input.context,
      [CHAT_FINISH_EXTENSION_CONTEXT_KEY]: chat,
    },
  }
}

function withAgentInvokerRunAnnotation(
  input: AgentChatMessageTriggerInput,
  invoker: AgentInvoker,
): AgentChatMessageTriggerInput {
  if (!input.run) return input
  const annotations = { ...input.run.annotations }
  delete annotations.triggeredBy
  const triggeredBy = agentInvokerLabel(invoker)
  return {
    ...input,
    run: {
      ...input.run,
      annotations: {
        ...(triggeredBy ? { triggeredBy } : {}),
        ...annotations,
      },
    },
  }
}

const channelsRefusingAllAuthors = new Set<string>()

function warnChannelRefusesAllAuthors(agent: string, channelId: string, capabilities: string[], resolvesCapabilities: boolean): void {
  const key = JSON.stringify([agent, channelId, capabilities])
  if (channelsRefusingAllAuthors.has(key)) return
  channelsRefusingAllAuthors.add(key)
  const diagnostic = agentDiagnostics.AGENT_CHANNELS_REFUSE_ALL_AUTHORS({
    agent,
    capabilities: capabilities.join(", "),
    admissionChannel: resolvesCapabilities ? channelId : undefined,
  })
  console.warn(`[vitehub] ${diagnostic.code} (Channel "${channelId}"): ${diagnostic.why} ${diagnostic.fix}`)
}

async function isChatMessageAuthorized(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  thread: Thread,
  message: ChatSdkMessage,
  input: AgentRunInput,
  run: AgentRunMetadata | undefined,
  simulated: boolean,
  messageContext?: MessageContext,
): Promise<AgentInvoker | "no-chat-access" | undefined> {
  const invocationContext = createAgentInvocationContextStore(input.context)
  const derivedInvoker = derivedChatTriggerInvoker(invocationContext.get("invoker"))
  const invoker = await resolveAgentInvoker(
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    (agent as AgentDefinition<ViteAgentRouteRuntimeConfig> | undefined)?.invoker,
    context,
    invocationContext,
    input,
    run,
  )
  if (derivedInvoker) markDerivedChatTriggerInvoker(invoker, derivedInvoker)
  const capabilities = getAgentCapabilities(agent, run?.channelId || registration.channelId)
  const chatAccess = getAccessCapabilityOptions(capabilities).flatMap(options => options.chat ? [options.chat] : [])
  const resolvesCapabilities = isRuntimeRecord(agent) && typeof Reflect.get(agent, baseAgentCapabilitiesResolver) === "function"
  if (!chatAccess.length) {
    const authority = resolvesCapabilities ? ["a per-Invocation Capability resolver"] : channelAuthorityCapabilityIds(capabilities).map(id => `${id}()`)
    if (authority.length) {
      warnChannelRefusesAllAuthors(routeAgentInvocationName(agent, context.agentIdentity) || "agent", registration.channelId || chatRegistrationOrigin(registration), authority, resolvesCapabilities)
      return "no-chat-access"
    }
  }
  for (const chat of chatAccess) {
    const result = await chat.resolve({
      ...context,
      invoker,
      input: accessChatInput(thread, message, messageContext),
      provider: chatRegistrationOrigin(registration),
      request: context.request,
      simulated,
      webhook: registration,
    })
    if (result === false) return
  }
  return invoker
}

function chatInvocationTimeout(timeout: number | undefined, maximum: number | undefined): number {
  const requested = timeout ?? defaultChatInvocationTimeoutMs
  return maximum === undefined ? requested : Math.min(requested, maximum)
}

async function enforceChatInvocationTimeout<T>(task: Promise<T>, timeout: number | undefined, abortController?: AbortController): Promise<T> {
  if (timeout === undefined) return await task
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          const error = agentDiagnostics.AGENT_R0820({ message: `Chat invocation timed out after ${timeout}ms.` })
          abortController?.abort(error)
          reject(error)
        }, timeout)
        // A host restart interrupts the turn now, so the restart notice is posted before the process exits.
        if (isHostRestartedError(abortController?.signal.reason)) reject(abortController!.signal.reason)
        abortController?.signal.addEventListener("abort", onAbort = () => {
          if (isHostRestartedError(abortController.signal.reason)) reject(abortController.signal.reason)
        }, { once: true })
      }),
    ])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
    if (onAbort) abortController?.signal.removeEventListener("abort", onAbort)
  }
}

interface InlineChatTurn {
  fallbacks?: Map<string, Promise<void>>
  steering?: Promise<void>
  done: Promise<void>
  finish: () => Promise<void>
  invoker: AgentInvoker
  settleDelivery?: (delivery: AgentChannelDeliveryTracker) => Promise<void>
  steeredDeliveries?: AgentChannelDeliveryTracker[]
  runId?: string
  threadId: string
}

const chatWrapUpBeforeMs = 120_000
const chatWrapUpMinimumTimeoutMs = 300_000
const chatWrapUpFirstRetryMs = 50
const chatWrapUpMaximumRetryMs = 5_000

/** Steers a running chat Invocation to answer with what it has, `beforeMs` before its timeout cancels it. */
interface ChatWrapUpTimer {
  cancel: () => void
}

function scheduleChatWrapUp(
  runId: string | undefined,
  timeout: number | undefined,
  option: false | AgentChatWrapUpOptions | undefined,
): ChatWrapUpTimer | undefined {
  if (!runId || timeout === undefined || option === false) return
  if (!option && timeout < chatWrapUpMinimumTimeoutMs) return
  const beforeMs = typeof option?.beforeMs === "number" ? option.beforeMs : chatWrapUpBeforeMs
  if (!(beforeMs > 0) || beforeMs >= timeout) return
  const minutes = Math.max(1, Math.round(beforeMs / 60_000))
  const prompt = typeof option?.prompt === "string"
    ? option.prompt
    : `Time check from the host: this run is stopped in about ${minutes} minute${minutes === 1 ? "" : "s"}. Stop investigating and send your final reply now with what you found, what is still unverified, and what to check next.`
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancelled = false
  let retryMs = chatWrapUpFirstRetryMs
  const deadline = Date.now() + timeout
  const steer = async (): Promise<void> => {
    if (cancelled) return
    // Driver setup can register its input handler just after this timer fires.
    // Retry that transient state, while leaving unsupported Drivers alone.
    // A Driver that never registers one would otherwise be polled until the timeout, so back off.
    const outcome = await sendAgentInvocationInput(runId, { prompt }, { mode: "steer" }).catch(() => "unavailable" as const)
    if (!cancelled && outcome === "unavailable" && Date.now() < deadline) {
      timer = setTimeout(() => void steer(), Math.min(retryMs, Math.max(1, deadline - Date.now())))
      timer.unref?.()
      retryMs = Math.min(retryMs * 2, chatWrapUpMaximumRetryMs)
    }
  }
  timer = setTimeout(() => void steer(), timeout - beforeMs)
  timer.unref?.()
  return {
    cancel() {
      cancelled = true
      if (timer) clearTimeout(timer)
    },
  }
}

const inlineChatTurns = new Map<string, InlineChatTurn>()

async function waitForInlineChatTurn(turn: InlineChatTurn, maximumInvocationDeadline?: number): Promise<void> {
  if (maximumInvocationDeadline === undefined) return await turn.done
  const remaining = maximumInvocationDeadline - Date.now()
  if (remaining <= 0) throw agentDiagnostics.AGENT_R0820({ message: "Chat invocation timed out while waiting to steer the active Agent invocation." })
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      turn.done,
      new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(
          () => reject(agentDiagnostics.AGENT_R0820({ message: "Chat invocation timed out while waiting to steer the active Agent invocation." })),
          remaining,
        )
      }),
    ])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

async function pollInlineChatTurn(turn: Pick<InlineChatTurn, "done">, maximumInvocationDeadline?: number): Promise<void> {
  const remaining = maximumInvocationDeadline === undefined ? 50 : Math.min(50, maximumInvocationDeadline - Date.now())
  if (remaining <= 0) throw agentDiagnostics.AGENT_R0820({ message: "Chat invocation timed out while waiting to steer the active Agent invocation." })
  await Promise.race([turn.done, new Promise(resolve => setTimeout(resolve, remaining))])
}

async function admitChatSdkMessage(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  thread: Thread,
  message: ChatSdkMessage,
  deliveryKind: AgentMessageDeliveryKind,
  options: AgentChatOptions | undefined,
  delivery: AgentChannelDeliveryTracker,
  state: { keyPrefix: string; state: StateAdapter },
  simulated: boolean,
  messageContext?: MessageContext,
  historyThroughCurrent = false,
  inlineKey?: string,
) {
  // The Chat SDK skips the Agent's own messages. Other bots can loop with the Agent, so they need `allowBots`.
  if (message.author.isBot === true && options?.allowBots !== true) {
    await recordChannelDeliveryEvidence(delivery, { reason: "bot-author", type: "rejected" })
    return
  }
  let input = createChatTriggerInput(
    chatRegistrationOrigin(registration),
    thread,
    message,
    [chatAuthorizationUiMessage(thread, message, messageContext)],
    messageContext,
    registration.channelId,
    delivery.delivery.id,
  )
  // Provider message IDs can repeat across chats and Agent instances, while
  // inline input handlers share one process-wide invocation registry. Keep the
  // owner and thread namespaces stable so delivery retries retain their journal
  // identity even when several threads share the steering lock scope.
  if (inlineKey && input.run) input.run = { ...input.run, runId: JSON.stringify([inlineKey, thread.id, input.run.runId]) }
  if (typeof options?.timeout === "number" && Number.isFinite(options.timeout) && options.timeout > 0) {
    input.timeout = options.timeout
  }
  const authorizationInput = await withParsedAgentMessageMeta(
    // SAFETY: generated chat routes provide the runtime config represented by ViteAgentRouteRuntimeConfig.
    agent as AgentDefinition<ViteAgentRouteRuntimeConfig> | undefined,
    createChatMessageTriggerInput(options || {}, input).input,
    input.run,
  )
  const invoker = await isChatMessageAuthorized(agent, context, registration, thread, message, authorizationInput, input.run, simulated, messageContext)
  if (!invoker || invoker === "no-chat-access") {
    await recordChannelDeliveryEvidence(delivery, { reason: invoker || "unauthorized", type: "rejected" })
    return
  }
  const parsedChannelContext = authorizationInput.context?.channel
  input = withAgentInvokerRunAnnotation({
    ...input,
    context: authorizationInput.context,
    ...(typeof parsedChannelContext === "object" && parsedChannelContext !== null && typeof parsedChannelContext.meta === "object" && parsedChannelContext.meta !== null ? { meta: parsedChannelContext.meta } : {}),
  }, invoker)

  const messages = scopeCurrentChatUiMessage(
    await chatTriggerMessages(thread, message, options, messageContext, historyThroughCurrent),
    message.id,
    input.run?.runId || delivery.delivery.id,
  )
  const currentMessage = message.id ? messages.find((item) => item.id === message.id) : messages.at(-1)
  if (!currentMessage || !Array.isArray(currentMessage.parts) || currentMessage.parts.length === 0) {
    await recordChannelDeliveryEvidence(delivery, { reason: "empty", type: "rejected" })
    return
  }
  const filter = options?.filter
  if (filter) {
    // The message header is model input. Filters receive the message as the platform sent it.
    const [current] = uiMessagesToAgentMessages([{ ...currentMessage, parts: currentMessage.parts.filter(part => chatPartType(part) !== chatMessageHeaderPartType) }])
    if (
      !current ||
      !(await filter({
        ...context,
        deliveryKind,
        message: current,
        run: input.run,
        thread: {
          post: async (postedMessage) => await postChatMessage(thread, postedMessage),
        },
      }))
    ) {
      await recordChannelDeliveryEvidence(delivery, { reason: "filtered", type: "rejected" })
      return
    }
  }

  if (thread.adapter.name === "slack" && !interruptedChatRetryAttempt(message.id) && !await acceptChannelFormAnswer(state, thread, message)) {
    await recordChannelDeliveryEvidence(delivery, { reason: "unhandled", type: "rejected" })
    return
  }
  return { input, invoker, messages, currentMessage }
}

type ChatSdkMessageAdmission = NonNullable<Awaited<ReturnType<typeof admitChatSdkMessage>>>

// Inline chat invocations live only in this process. Persist each inbound message so
// the next process can tell the thread about a restart and retry the work once.
interface InlineChatInvocation {
  interrupted: boolean
  persisted: Promise<void>
  settled: Promise<void>
  interrupt(): void
  setPlaceholder(placeholder: unknown): void
  forget(): Promise<void>
  finish(): void
}

interface InterruptedChatRecord {
  agentName: string
  channelId?: string
  message: ReturnType<Message["toJSON"]>
  placeholderId?: string
  /** A failed retry dispatch must not deliver or record this recovery notice again. */
  recoveryNoticeId?: string
  /** Durable, one-shot replay reservation. It must never expire into another dispatch. */
  recoveryToken?: string
  runId: string
  startedAt: string
  threadId: string
  /** Message.toJSON omits the resolved transcript identity. Null preserves an explicit opt-out. */
  transcriptUserKey?: string | null
}

export interface DrainInlineChatInvocationsOptions {
  /** How long running inline chat invocations get to finish before they are interrupted. */
  timeoutMs?: number
  /** How long interrupted invocations get to persist their record and post their HOST_RESTARTED notice. */
  settleMs?: number
}

export interface DrainInlineChatInvocationsResult {
  active: number
  interrupted: number
  unsettled: number
}

const inlineChatInvocations = new Set<InlineChatInvocation>()
const interruptedChatRetryNote = "[Retry after interruption] A server restart interrupted the previous attempt at this request. Before creating branches, commits, pull requests, comments, or messages, check whether the previous attempt already did it and reuse its results."

function hostRestartedError(retry: "pending" | "exhausted"): ViteHubError<"HOST_RESTARTED", { retry: "pending" | "exhausted" }> {
  return new ViteHubError("HOST_RESTARTED", retry === "exhausted"
    ? "The host restarted twice before this Agent Invocation finished."
    : "The host restarted before this Agent Invocation finished.", { details: { retry } })
}

function isHostRestartedError(value: unknown): boolean {
  return getViteHubErrorShape(value)?.code === "HOST_RESTARTED"
}

function interruptedChatIndexKey(keyPrefix: string): string {
  return `${keyPrefix}vitehub:interrupted-chat`
}

async function updateInterruptedChatIndex(
  state: StateAdapter,
  keyPrefix: string,
  update: (records: Record<string, InterruptedChatRecord>) => void | Promise<void>,
): Promise<void> {
  const atomic = requireAtomicAgentStateLock(state)
  state = atomic.forCacheLocks?.() ?? atomic
  const mutationState = requireAtomicAgentStateLock(state)
  const key = interruptedChatIndexKey(keyPrefix)
  let lock: Awaited<ReturnType<StateAdapter["acquireLock"]>> | undefined
  for (let attempt = 0; attempt < 50 && !lock; attempt++) {
    lock = await state.acquireLock(`${key}:lock`, 10_000).catch(() => null)
    if (!lock) await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (!lock) throw agentDiagnostics.AGENT_CHAT_RECOVERY_INDEX_CONFLICT({ step: "acquire" })
  try {
    const current = await state.get(key)
    // SAFETY: This private index is written only with InterruptedChatRecord values below.
    const records = isRuntimeRecord(current) ? { ...current } as Record<string, InterruptedChatRecord> : {}
    await update(records)
    const committed = await mutationState.mutateWithLock(lock, [Object.keys(records).length
      ? { type: "set", key, value: records }
      : { type: "delete", key }])
    if (!committed) throw agentDiagnostics.AGENT_CHAT_RECOVERY_INDEX_CONFLICT({ step: "commit" })
  }
  finally {
    await state.releaseLock(lock).catch(() => undefined)
  }
}

function interruptedChatRetryAttempt(messageId: unknown): number {
  return typeof messageId === "string" ? messageId.split(interruptedChatRetrySuffix).length - 1 : 0
}

function registerInlineChatInvocation(options: {
  abort: AbortController
  agentName: string
  keyPrefix: string
  message: ChatSdkMessage
  registration: AgentWebhookRegistrationDefinition
  runId: string | undefined
  state: StateAdapter
}): InlineChatInvocation {
  const { abort, agentName, keyPrefix, message, registration, runId, state } = options
  let resolveSettled!: () => void
  const logError = (error: unknown) => console.error("[vitehub] Inline chat restart record could not be updated.", error)
  const serialize = Reflect.get(message, "toJSON")
  const entry: InlineChatInvocation = {
    interrupted: false,
    persisted: Promise.resolve(),
    settled: new Promise<void>((resolve) => { resolveSettled = resolve }),
    interrupt() {
      if (entry.interrupted) return
      entry.interrupted = true
      abort.abort(hostRestartedError("pending"))
    },
    setPlaceholder(placeholder) {
      const placeholderId = isRuntimeRecord(placeholder) ? placeholder.id : undefined
      if (!runId || typeof placeholderId !== "string") return
      entry.persisted = entry.persisted
        .then(() => updateInterruptedChatIndex(state, keyPrefix, (records) => {
          if (records[runId]) records[runId] = { ...records[runId], placeholderId }
        }))
        .catch(logError)
    },
    async forget() {
      if (!runId) return
      await entry.persisted
      await updateInterruptedChatIndex(state, keyPrefix, (records) => { delete records[runId] }).catch(logError)
    },
    finish() {
      void entry.persisted.finally(() => {
        inlineChatInvocations.delete(entry)
        resolveSettled()
      })
    },
  }
  if (runId && typeof serialize === "function") {
    entry.persisted = updateInterruptedChatIndex(state, keyPrefix, (records) => {
      // Once the retry is persisted, it owns recovery even if this process restarts again.
      if (interruptedChatRetryAttempt(message.id) > 0) {
        for (const [previousRunId, previous] of Object.entries(records)) {
          if (previous.agentName === agentName && previous.channelId === registration.channelId && previous.threadId === message.threadId && `${previous.message.id}${interruptedChatRetrySuffix}` === message.id) delete records[previousRunId]
        }
      }
      records[runId] = {
        agentName,
        channelId: registration.channelId,
        message: serialize.call(message),
        runId,
        startedAt: new Date().toISOString(),
        threadId: message.threadId,
        transcriptUserKey: message.userKey ?? null,
      }
    }).catch(logError)
  }
  inlineChatInvocations.add(entry)
  return entry
}

/**
 * Wait for inline chat invocations to finish, then interrupt the rest.
 * Interrupted invocations post the HOST_RESTARTED fallback and keep their
 * restart record, so the next process retries them once.
 */
export async function drainInlineChatInvocations(options: DrainInlineChatInvocationsOptions = {}): Promise<DrainInlineChatInvocationsResult> {
  const wait = async (entries: InlineChatInvocation[], ms: number) => {
    if (!entries.length || !(ms > 0)) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled(entries.map(async entry => {
        await entry.settled
        await entry.persisted
      })),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, ms) }),
    ])
    clearTimeout(timer)
  }
  const active = inlineChatInvocations.size
  await wait([...inlineChatInvocations], options.timeoutMs ?? 0)
  const remaining = [...inlineChatInvocations]
  for (const entry of remaining) entry.interrupt()
  await wait(remaining, options.settleMs ?? 15_000)
  return { active, interrupted: remaining.length, unsettled: inlineChatInvocations.size }
}

async function interruptedChatFallbackText(
  options: AgentChatOptions | undefined,
  thread: Thread,
  message: ChatSdkMessage,
  retry: "pending" | "exhausted",
): Promise<string | undefined> {
  return await resolveChatErrorFallbackText(options, chatErrorHookArgs(thread, message, undefined, undefined, hostRestartedError(retry), [], undefined, () => undefined))
    .catch(() => undefined)
}

async function resumeInterruptedChatInvocation(options: {
  adapter: Adapter
  adapterName: string
  agent: AgentInput<ViteAgentRouteRuntimeContext>
  agentName: string
  chat: Chat
  chatOptions: AgentChatOptions | undefined
  record: InterruptedChatRecord
  persistNotice: (messageId: string) => Promise<void>
  waitUntil: ViteAgentRouteRuntimeContext["waitUntil"]
}): Promise<boolean> {
  const { adapter, adapterName, agent, agentName, chat, chatOptions, persistNotice, record, waitUntil } = options
  if (!isRuntimeRecord(record) || typeof record.threadId !== "string" || !isRuntimeRecord(record.message) || typeof record.message.id !== "string") return false
  // SAFETY: Agent Definitions expose the invocation journal; only its optional summary reader is used.
  const invocations = isRuntimeRecord(agent) && isRuntimeRecord(agent.invocations) ? agent.invocations as { getSummary?: (id: string) => unknown } : undefined
  const summary = await Promise.resolve()
    .then(async () => await invocations?.getSummary?.(await agentInvocationId(record.runId, agentName)))
    .catch(() => undefined)
  // The previous process finished the work after all.
  if (isRuntimeRecord(summary) && summary.status === "completed") return true
  const message = Message.fromJSON(record.message)
  const thread = chat.thread(record.threadId)
  const exhausted = Boolean(record.recoveryToken) || interruptedChatRetryAttempt(record.message.id) >= 1
  const notice = await interruptedChatFallbackText(chatOptions, thread, message, exhausted ? "exhausted" : "pending")
  if (notice && !record.recoveryNoticeId) {
    const recorder = transcriptRecorders.get(chat)
    let userKey = record.transcriptUserKey
    if (recorder && userKey === undefined) {
      // Records from older hosts did not retain the identity resolved during inbound dispatch.
      try {
        userKey = chatOptions?.identity
          ? await chatOptions.identity({ adapter: adapter.name, author: message.author, message })
          : message.author.isBot ? null : `${adapterName}:${message.author.userId}`
      }
      catch { userKey = null }
    }
    const editedId = typeof record.placeholderId === "string"
      ? await Promise.resolve(adapter.editMessage(record.threadId, record.placeholderId, notice)).then(() => record.placeholderId, () => undefined)
      : undefined
    const messageId = editedId ?? (await thread.post(notice)).id
    await recorder?.outbound(adapter, record.threadId, messageId, notice, userKey ?? null)
    await persistNotice(messageId)
  }
  if (exhausted) return true
  const retry = Message.fromJSON({
    ...record.message,
    id: `${record.message.id}${interruptedChatRetrySuffix}`,
    text: `${interruptedChatRetryNote}\n\n${record.message.text ?? ""}`,
  })
  // A new message id gives the retry a new run id; deduplicate: false keeps Chat from dropping it.
  try {
    await chat.processMessage(adapter, record.threadId, retry, { deduplicate: false, waitUntil })
    return true
  }
  catch (error) {
    console.error("[vitehub] Interrupted chat invocation retry failed.", error)
    return false
  }
}

async function resumeInterruptedChatInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  handlerOptions: AgentChannelWebhookRouteOptions,
  recoveryBefore: number,
): Promise<void> {
  if (!isRuntimeRecord(agent) || await hasActiveWorkflowRuntime(agent, context)) return
  const agentName = firstString(agent.name, context.agentIdentity?.name)
  if (!agentName) return
  const baseChatOptions = getAgentChatOptions(agent)
  let adapters: Record<string, Adapter> | undefined
  for (const { registration } of await agentWebhookRegistrations(agent, context)) {
    adapters ??= await resolveChatAdapters(baseChatOptions, context)
    const adapterName = resolveChatAdapterName(adapters, registration)
    const adapter = adapterName ? adapters[adapterName] : undefined
    if (!adapterName || !adapter) continue
    const chatOptions = getChannelChatOptions(agent, registration.channelId, baseChatOptions)
    const state = await resolveChatState(chatOptions, context, registration, handlerOptions)
    await state.state.connect()
    const records: InterruptedChatRecord[] = []
    const current = await state.state.get<Record<string, InterruptedChatRecord>>(interruptedChatIndexKey(state.titleKeyPrefix))
    if (isRuntimeRecord(current)) {
      for (const record of Object.values(current)) {
        if (!isRuntimeRecord(record) || record.agentName !== agentName || record.channelId !== registration.channelId) continue
        if (!await isInterruptedChatRecord(agent.invocations, agentName, record, recoveryBefore)) continue
        records.push(record)
      }
    }
    if (!records.length) continue
    const chat = await createChannelChat(agent, context, registration, adapterName, adapter, chatOptions, handlerOptions, undefined, state)
    await chat.initialize()
    await Promise.all(records.map(async (record) => {
      // Persist ownership before any Chat side effects. Unlike a renewable lease,
      // this reservation cannot expire and permit a second dispatch. A startup
      // that finds a reserved attempt can only report retry exhaustion.
      const recoveryToken = randomToken()
      let claimed = false
      await updateInterruptedChatIndex(state.state, state.titleKeyPrefix, (current) => {
        const existing = current[record.runId]
        // A reservation is a durable one-shot claim. A later startup must not
        // replace it while the original owner is still dispatching the retry.
        if (!existing || existing.recoveryToken || existing.startedAt !== record.startedAt) return
        current[record.runId] = { ...existing, recoveryToken, startedAt: new Date().toISOString() }
        claimed = true
      })
      if (!claimed) return
      const accepted = await resumeInterruptedChatInvocation({
        adapter, adapterName, agent, agentName, chat, chatOptions, record, waitUntil: context.waitUntil,
        async persistNotice(messageId) {
          // Keep the delivered id when a failed dispatch below releases its replay reservation.
          record.recoveryNoticeId = messageId
          await updateInterruptedChatIndex(state.state, state.titleKeyPrefix, (current) => {
            if (current[record.runId]?.recoveryToken !== recoveryToken) throw agentDiagnostics.AGENT_CHAT_RECOVERY_INDEX_CONFLICT({ step: "owner" })
            current[record.runId] = { ...current[record.runId], recoveryNoticeId: messageId }
          })
        },
      })
        .catch(error => console.error("[vitehub] Interrupted chat invocation could not be resumed.", error))
      await updateInterruptedChatIndex(state.state, state.titleKeyPrefix, (current) => {
        // The retry's admission or another startup may already own this record.
        // Check its version inside the same fenced transaction as the mutation.
        if (current[record.runId]?.recoveryToken !== recoveryToken) return
        if (accepted) delete current[record.runId]
        else current[record.runId] = record
      })
    }))
  }
}

/**
 * A chat record is interrupted when it started before this process and no live run holds the journal claim of its
 * Invocation. Processes can share one journal and one State, so a record from before this process can belong to a
 * live run in another process. Without a journal record, only the start time is known.
 */
async function isInterruptedChatRecord(
  invocations: unknown,
  agentName: string,
  record: InterruptedChatRecord,
  recoveryBefore: number,
): Promise<boolean> {
  if (typeof record.startedAt !== "string" || !(Date.parse(record.startedAt) < recoveryBefore)) return false
  if (!isAgentInvocations(invocations) || typeof record.runId !== "string") return true
  try {
    return await agentInvocationClaimState(invocations, await agentInvocationId(record.runId, agentName)) !== "held"
  }
  catch (error) {
    // Keep the start time test, so a journal failure does not stop the recovery of the other records.
    console.error("[vitehub] Interrupted chat invocation claim check failed. The start time decides.", error)
    return true
  }
}

async function handleChatSdkMessage(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  thread: Thread,
  message: ChatSdkMessage,
  deliveryKind: AgentMessageDeliveryKind,
  options: AgentChatOptions | undefined,
  state: { keyPrefix: string; state: StateAdapter; workflowCustodySupported?: boolean; reconciliationWaitUntil?: AgentWaitUntil },
  simulated: boolean,
    messageContext?: MessageContext,
    maximumInvocationDeadline?: number,
    historyThroughCurrent = false,
    durableSteerScope?: string,
  admitted?: ChatSdkMessageAdmission,
  batchDeliveryIds: string[] = [],
): Promise<void> {
  const delivery =
    agentChannelDeliveryTracker(context) ||
    (await openAgentChannelDelivery(state.state, {
      agentName: context.agentIdentity?.name || "agent",
      channelId: registration.channelId,
      provider: chatRegistrationOrigin(registration),
      scope: `${state.keyPrefix}${thread.id}`,
      sourceId: agentChannelDeliverySourceValue(message.id) || randomToken(),
    }))
  delivery.claimed = true
  context = withAgentChannelDelivery(context, delivery)
  const sourceThread = thread
  thread = observeChatThread(thread, delivery)
  let input: AgentChatMessageTriggerInput | undefined
  let run: AgentRunMetadata | undefined
  let invocationReference: Promise<AgentInvocationReference | undefined> | undefined
  let typing: ChatTypingRefresh | undefined
  let progress: ReturnType<typeof createManualDeliveryProgressUpdater> | undefined
  const manualDeliveryState: ManualChatDeliveryState = {}
  const toolResults: AgentToolStepItem[] = []
  let invocationDeadlineAbort = maximumInvocationDeadline === undefined ? undefined : new AbortController()
  let invocationStarted = false
  let invocationFailed = false
  let invocationError: unknown
  let durableHandoff = false
  let chatFinish: AgentChatQueuedFinishExtension | undefined
  let inlineTurn: InlineChatTurn | undefined
  let wrapUpTimer: ChatWrapUpTimer | undefined
  let inlineOwnershipAbort: AbortController | undefined
  let inlineRestartEntry: InlineChatInvocation | undefined
  const inlineScope = options?.concurrency === "steer" ? `${state.keyPrefix}inline-steer:${durableSteerScope ?? thread.id}` : undefined
  let inlineKey: string | undefined
  try {
    if (inlineScope) inlineKey = `${await resolveWebhookStateBackendId(state.state)}:${inlineScope}`
    const admission = admitted || await admitChatSdkMessage(
      agent, context, registration, thread, message, deliveryKind, options, delivery, state, simulated,
      messageContext, historyThroughCurrent, inlineKey,
    )
    if (!admission) return
    input = admission.input
    const invoker = admission.invoker
    let messages = admitted
      ? scopeCurrentChatUiMessage(
          await chatTriggerMessages(thread, message, options, messageContext, historyThroughCurrent),
          message.id,
          input.run?.runId || delivery.delivery.id,
        )
      : admission.messages
    let currentMessage: UIMessageLike | undefined = admission.currentMessage

    if (inlineKey) {
      const configuredWaitDeadline = input.timeout === undefined ? undefined : Date.now() + input.timeout
      const inlineWaitDeadline = configuredWaitDeadline === undefined
        ? maximumInvocationDeadline
        : Math.min(configuredWaitDeadline, maximumInvocationDeadline ?? Infinity)
      let waitedForActiveTurn = false
      // Record each deferral once. The loop below polls while the active run gets ready.
      let lastDeferral: string | undefined
      const recordSteerDeferral = async (runId: string, reason: string) => {
        if (lastDeferral === `${runId}:${reason}`) return
        lastDeferral = `${runId}:${reason}`
        await recordChannelDeliveryEvidence(delivery, { reason, runId, type: "steer.deferred" })
      }
      while (!inlineTurn) {
        const active = inlineChatTurns.get(inlineKey)
        if (!active) {
          const ownerLockKey = `${inlineScope}:owner`
          const ownerLock = await state.state.acquireLock(ownerLockKey, 30_000)
          if (!ownerLock) {
            await pollInlineChatTurn({ done: new Promise(() => undefined) }, inlineWaitDeadline)
            continue
          }
          inlineOwnershipAbort = new AbortController()
          let ownershipLost = false
          const stopRenewal = startWebhookLockHeartbeat(state.state, ownerLock, 30_000, () => {
            ownershipLost = true
            inlineOwnershipAbort?.abort(agentDiagnostics.AGENT_R0820({ message: "Lost ownership of the active inline Channel turn." }))
          })
          let finishDone = false
          let finish!: () => void
          const done = new Promise<void>(resolve => { finish = resolve })
          inlineTurn = {
            done,
            async finish() {
              if (finishDone) return
              finishDone = true
              stopRenewal()
              finish()
              if (!ownershipLost) await state.state.releaseLock(ownerLock).catch(() => undefined)
            },
            invoker,
            threadId: thread.id,
          }
          inlineChatTurns.set(inlineKey, inlineTurn)
          break
        }
        waitedForActiveTurn = true
        // A participant's message steers as input only. The active run keeps its invoker.
        const steersActiveTurn = sameInlineInvoker(active.invoker, invoker) ||
          (options?.steerFromParticipants === true && active.threadId === thread.id && message.author.isBot !== true)
        if (active.runId && steersActiveTurn) {
          const [steerMessage] = uiMessagesToAgentMessages([chatSteeringUiMessage(currentMessage, message, options)])
          const activeRunId = active.runId
          // Once submitted, only the Driver can determine whether input was accepted.
          let timeoutEvidence: Promise<void> | undefined
          let deferralReason: string | undefined
          const submitted = (active.steering ?? Promise.resolve()).then(async () => {
            if (!inlineKey || inlineChatTurns.get(inlineKey) !== active) return "unavailable" as const
            if (agentInvocationInputSupport(activeRunId).steer === false) return "unavailable" as const
            if (!steerMessage) return "unsupported" as const
            const { outcome, reason } = await sendAgentInvocationInputResult(activeRunId, { message: steerMessage, messages: [steerMessage] }, { mode: "steer" })
            deferralReason = reason
            return outcome
          })
          active.steering = submitted.then(() => undefined, () => undefined)
          const steerAttempt = { deliveryId: delivery.delivery.id, messageId: message.id }
          const observation = submitted.then(
            result => recordChatSteerAttempt(agent, context, activeRunId, { ...steerAttempt, ...chatSteerOutcome(result, deferralReason) }),
            (error: unknown) => recordChatSteerAttempt(agent, context, activeRunId, { ...steerAttempt, outcome: "failed", reason: channelDeliveryError(error) }),
          )
          state.reconciliationWaitUntil?.(observation)
          const submission = submitted.then(async (result) => {
            await timeoutEvidence
            if (result === "accepted") {
              await recordChannelDeliveryEvidence(delivery, { type: "accepted", runId: activeRunId })
              // Track the active invocation, including acceptance after a failed wait.
              await recordChannelDeliveryEvidence(delivery, { type: "invocation.started", runId: activeRunId })
              if (active.settleDelivery) await active.settleDelivery(delivery)
              else (active.steeredDeliveries ??= []).push(delivery)
            }
            return result
          })
          let steeringTimer: ReturnType<typeof setTimeout> | undefined
          // Reserve half the remaining host budget for late confirmation.
          const hostConfirmationWait = maximumInvocationDeadline === undefined ? Infinity : (maximumInvocationDeadline - Date.now()) / 2
          const steeringWait = Math.max(0, Math.min(28_000, hostConfirmationWait, inlineWaitDeadline === undefined ? Infinity : inlineWaitDeadline - Date.now()))
          let outcome: Awaited<typeof submission> | "timed-out"
          try {
            outcome = await Promise.race([
              submission,
              new Promise<"timed-out">((resolve) => {
                steeringTimer = setTimeout(() => {
                  timeoutEvidence = recordChannelDeliveryEvidence(delivery, {
                    error: "Timed out waiting for steering confirmation; submission may still be accepted.",
                    type: "failed",
                    runId: activeRunId,
                  })
                  resolve("timed-out")
                }, steeringWait)
              }),
            ])
          } finally {
            if (steeringTimer) clearTimeout(steeringTimer)
          }
          if (outcome === "timed-out") {
            await timeoutEvidence
            // The response wait is bounded, but a timeout cannot cancel Driver input.
            // Retain host custody until that input and all resulting evidence settle.
            // Use the host hook directly so a webhook flush does not delay its response.
            const reconciliation = submission.then(async (result) => {
              if (result !== "unsupported" && result !== "unavailable") return
              const fallbacks = active.fallbacks ??= new Map<string, Promise<void>>()
              const deliveryId = delivery.delivery.id
              let fallback = fallbacks.get(deliveryId)
              if (!fallback) {
                // Retain the claim on this turn so late duplicate continuations
                // observe the same result even after the successor has finished.
                fallback = (async () => {
                  await recordSteerDeferral(activeRunId, deferralReason ?? result)
                  try {
                    await waitForInlineChatTurn(active, maximumInvocationDeadline)
                  } catch (error) {
                    await recordChannelDeliveryEvidence(delivery, { error: channelDeliveryError(error), type: "failed" })
                    return
                  }
                  await handleChatSdkMessage(agent, context, registration, sourceThread, message, deliveryKind, options, state, simulated, messageContext, maximumInvocationDeadline, true, durableSteerScope)
                })()
                fallbacks.set(deliveryId, fallback)
              }
              await fallback
            }).catch(() => undefined)
            state.reconciliationWaitUntil?.(reconciliation)
            return
          }
          if (outcome === "accepted") return
          if (outcome === "invalid-state") {
            await recordChannelDeliveryEvidence(delivery, {
              error: "The provider could not confirm whether steering input was applied.",
              type: "failed",
            })
            return
          }
          // The Driver did not take the input. Unsupported input runs after the active run; unavailable input tries again.
          await recordSteerDeferral(activeRunId, deferralReason ?? outcome)
          if (outcome === "unsupported") await waitForInlineChatTurn(active, inlineWaitDeadline)
          else await pollInlineChatTurn(active, inlineWaitDeadline)
        } else {
          if (active.runId) await recordSteerDeferral(active.runId, "not-invoker")
          await pollInlineChatTurn(active, inlineWaitDeadline)
        }
      }
      if (waitedForActiveTurn) {
        messages = scopeCurrentChatUiMessage(
          await chatTriggerMessages(thread, message, options, messageContext, true, messages),
          message.id,
          input.run?.runId || delivery.delivery.id,
        )
        currentMessage = message.id ? messages.find(item => item.id === message.id) : messages.at(-1)
        if (!currentMessage || !Array.isArray(currentMessage.parts) || currentMessage.parts.length === 0) {
          await recordChannelDeliveryEvidence(delivery, { reason: "empty", type: "rejected" })
          return
        }
      }
    }

    // Only delivery: "manual" leaves the final text to finish hooks. A loading
    // message buffers the reply and posts the final text when the Agent finishes.
    const manualDelivery = options?.delivery === "manual"
    const bufferedDelivery = manualDelivery || options?.loading !== undefined
    const streamsPhasedReplies = !bufferedDelivery && (options?.stream !== false || options?.commentary !== undefined)
    input = {
      ...input,
      messages,
      ...(inlineOwnershipAbort
        ? { abortSignal: input.abortSignal ? AbortSignal.any([input.abortSignal, inlineOwnershipAbort.signal]) : inlineOwnershipAbort.signal }
        : {}),
    }
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    const invocation = await resolveAgentTriggerInvocation(agent as never, context as never, "chat.message", input)
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    if (isResolvedAgentTriggerHandledInvocation(invocation)) {
      await recordChannelDeliveryEvidence(delivery, { type: "accepted" })
      await recordChannelDeliveryEvidence(delivery, { type: "completed" })
      return
    }

    typing = streamsPhasedReplies || bufferedDelivery ? startChatTypingRefresh(thread, context) : undefined
    assertChatDeliveryOptions(options || {})
    run = invocation.run
    // Hash the Invocation ID now, so an error reply does not wait for it.
    invocationReference = runInvocationReference(routeAgentInvocationName(agent, context.agentIdentity), run)
    if (inlineTurn) inlineTurn.runId = run?.runId
    await recordChannelDeliveryEvidence(delivery, { type: "accepted", runId: run?.runId })
    await recordChannelDeliveryEvidence(delivery, {
      type: "invocation.started",
      runId: run?.runId,
    })
    invocationStarted = true
    if (options?.transcripts) {
      // Unlike an inbound transcript, this proves the Channel admitted an Invocation in the thread.
      await state.state.set(channelTranscriptAdmissionKey(state.keyPrefix, thread.id), true).catch(() => undefined)
    }
    const runContext = {
      ...context,
      ...(invocation.run ? { run: invocation.run } : {}),
    }
    const durableDelivery =
      bufferedDelivery &&
      options?.durable !== false &&
      (options?.durable === true ||
        ((options?.concurrency === undefined || options.concurrency === "parallel" || options.concurrency === "steer") &&
          // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
          (await hasActiveWorkflowRuntime(agent as never, runContext as never, true))))
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    const resolvedInvocationInput = invocation.input as AgentRunInput
    if (durableDelivery) {
      if (state.workflowCustodySupported === false) {
        throw agentDiagnostics.AGENT_R0821({ message: "[vitehub] Durable Channel delivery requires reconstructable State across Agent Workflow custody. Configure Channel state or a generated host State provider." })
      }
      const steerTtlMs = 5 * 60 * 1000
      const steerKey = durableSteerScope === undefined ? undefined : `${state.keyPrefix}durable-steer:${durableSteerScope}`
      const steerQueue = steerKey === undefined ? undefined : `${steerKey}:queue`
      if (steerKey) requireAtomicAgentStateQueue(state.state)
      const workflowBinding = {
        channelId: registration.channelId,
        deliveryId: delivery.delivery.id,
        provider: chatRegistrationOrigin(registration),
        // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
        state: "chat" as const,
      }
      const workflowContext = {
        ...resolvedInvocationInput.context,
        [agentChannelDeliveryWorkflowContextKey]: workflowBinding,
        [finalChannelOutputContextKey]: true,
        [requireAgentWorkflowContextKey]: true,
      }
      if (!manualDelivery) Object.assign(workflowContext, { [chatFinalReplyContextKey]: "pending" satisfies ChatFinalReplyMode })
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      let workflowInput = withResolvedAgentInvokerInput(
        {
          ...resolvedInvocationInput,
          context: workflowContext,
        },
        invoker,
      ) as AgentRunInput
      let workflowInputHasParsedMessageMeta = parsedAgentMessageMetaState(agent, workflowInput, run)
      let workflowInputHasResolvedInvoker = hasResolvedAgentInvokerInput(workflowInput)
      let workflowInvokerKey = JSON.stringify(resolveInputAgentInvoker(workflowInput.context) ?? null)
      let workflowCapabilities = portableWorkflowCapabilityMask(context.capabilities)
      let workflowRequestUrl = context.request.url
      let workflowRun = run
      let workflowRunContext = runContext
      let workflowSettlementError: DurableSteerQueueMessage["settlementError"]
      let workflowSettlementStatus: DurableSteerQueueMessage["settlementStatus"]
      if (steerKey) workflowInput = await portableAgentWorkflowInput(workflowInput, run?.messageId)
      const currentErrorDelivery: DurableSteerErrorDelivery = {
        capabilities: workflowCapabilities,
        input: workflowInput,
        message: {
          ...(message.id ? { id: message.id } : {}),
          text: message.text,
          threadId: message.threadId,
          userKey: message.userKey ?? null,
        },
        requestUrl: workflowRequestUrl,
        ...(run ? { run } : {}),
      }
      let workflowErrorDeliveries = [currentErrorDelivery]
      const handoffTimeout = maximumInvocationDeadline === undefined ? undefined : AbortSignal.timeout(Math.max(0, maximumInvocationDeadline - Date.now()))
      const handoffAbort =
        resolvedInvocationInput.abortSignal && handoffTimeout
          ? AbortSignal.any([resolvedInvocationInput.abortSignal, handoffTimeout])
          : (resolvedInvocationInput.abortSignal ?? handoffTimeout)
      const steerHandoffLock = steerKey === undefined ? undefined : await acquireRequiredStateLock(state.state, `${steerKey}:handoff`, steerTtlMs, handoffAbort)
      let steerLock: Lock | undefined
      let workflowClaimId: string | undefined
      let reclaimedMessage: DurableSteerQueueMessage | undefined
      let reclaimedEntry: DurableSteerQueueEntry | null = null
      let reclaimingDeliveryQueued = false
      try {
        steerLock = steerKey === undefined ? undefined : ((await state.state.acquireLock(steerKey, steerTtlMs)) ?? undefined)
        if (steerLock && steerQueue) {
          workflowClaimId = crypto.randomUUID()
          workflowInput.context![agentChannelDeliveryWorkflowContextKey] = {
            ...workflowBinding,
            steer: {
              claimId: workflowClaimId,
              lock: steerLock,
              pendingQueue: durableSteerPendingQueue(steerQueue),
              queue: steerQueue,
              ttlMs: steerTtlMs,
            },
          }
        }
        if (steerKey && steerQueue && !steerLock) {
          const atomicQueue = requireAtomicAgentStateQueue(state.state)
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          const previous = (await atomicQueue.queuePeek(steerQueue)) as DurableSteerQueueEntry | null
          const deliveryIds = durableSteerDeliveryIds(previous?.message)
          const sameInvoker =
            !previous?.message?.input || (previous.message.settlementStatus === undefined && durableSteerInvokerKey(previous.message) === workflowInvokerKey)
          const coalesceHead = sameInvoker && (await state.state.queueDepth(steerQueue)) === 1
          if (coalesceHead) workflowInput = mergeDurableSteerInput(previous?.message?.input, workflowInput)
          const queued: DurableSteerQueueEntry = {
            enqueuedAt: Date.now(),
            expiresAt: Number.MAX_SAFE_INTEGER,
            message: {
              capabilities: workflowCapabilities,
              deliveryIds: coalesceHead ? [...new Set([...deliveryIds, ...batchDeliveryIds])] : batchDeliveryIds,
              errorDeliveries: coalesceHead
                ? mergeDurableSteerErrorDeliveries(previous?.message?.errorDeliveries, [currentErrorDelivery])
                : [currentErrorDelivery],
              input: workflowInput,
              invokerKey: workflowInvokerKey,
              parsedMessageMeta: workflowInputHasParsedMessageMeta,
              requestUrl: workflowRequestUrl,
              resolvedInvoker: workflowInputHasResolvedInvoker,
              run,
            },
          }
          if (coalesceHead) {
            // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
            if (!(await atomicQueue.queueReplaceHead(steerQueue, previous as never, [queued as never], durableSteerQueueMaximum))) {
              throw agentDiagnostics.AGENT_R0822({ message: "[vitehub] Durable steered Channel delivery queue changed while its matching invocation was being coalesced." })
            }
          } else {
            // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
            await state.state.enqueue(steerQueue, queued as never, durableSteerQueueMaximum)
          }
          durableHandoff = true
          detachAgentChannelDelivery(delivery)
          await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
          if (steerHandoffLock) await state.state.releaseLock(steerHandoffLock).catch(() => undefined)
          return
        }
        // Acquiring ownership while a queued value exists means the previous
        // Workflow abandoned an expired lease. Preserve that accepted input and
        // its delivery records when the current message reclaims the scope.
        if (steerLock && steerQueue) {
          const atomicQueue = requireAtomicAgentStateQueue(state.state)
          const pendingQueue = durableSteerPendingQueue(steerQueue)
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          const pending = (await atomicQueue.queuePeek(pendingQueue)) as DurableSteerQueueEntry | null
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          if (pending?.message?.input) {
            await restoreDurableSteerQueue(state.state, steerQueue, pending.message)
            if (!(await acknowledgeDurableSteerPending(state.state, pendingQueue, pending))) {
              throw agentDiagnostics.AGENT_R0823({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during recovery." })
            }
          }
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          const previous = (await atomicQueue.queuePeek(steerQueue)) as DurableSteerQueueEntry | null
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          const deliveryIds = durableSteerDeliveryIds(previous?.message)
          const sameInvoker =
            !previous?.message?.input || (previous.message.settlementStatus === undefined && durableSteerInvokerKey(previous.message) === workflowInvokerKey)
          const coalesceHead = sameInvoker && (await state.state.queueDepth(steerQueue)) === 1
          if (coalesceHead) {
            reclaimedMessage = previous?.message
            workflowInput = mergeDurableSteerInput(previous?.message?.input, workflowInput)
            workflowErrorDeliveries = mergeDurableSteerErrorDeliveries(previous?.message?.errorDeliveries, [currentErrorDelivery])
            reclaimedEntry = previous
          } else if (previous?.message?.input) {
            await state.state.enqueue(
              steerQueue,
              // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
              {
                enqueuedAt: Date.now(),
                expiresAt: Number.MAX_SAFE_INTEGER,
                message: {
                  capabilities: workflowCapabilities,
                  deliveryIds: batchDeliveryIds,
                  errorDeliveries: [currentErrorDelivery],
                  input: workflowInput,
                  invokerKey: workflowInvokerKey,
                  parsedMessageMeta: workflowInputHasParsedMessageMeta,
                  requestUrl: workflowRequestUrl,
                  resolvedInvoker: workflowInputHasResolvedInvoker,
                  run: workflowRun,
                },
              } as never,
              durableSteerQueueMaximum,
            )
            reclaimingDeliveryQueued = true
            reclaimedMessage = previous.message
            reclaimedEntry = previous
            // The persisted entry remains the CAS expectation below. Rebinding
            // steer ownership must not mutate that expected value in place.
            workflowInput = structuredClone(previous.message.input)
            workflowInputHasParsedMessageMeta = previous.message.parsedMessageMeta
            workflowInputHasResolvedInvoker = previous.message.resolvedInvoker === true
            workflowInvokerKey = durableSteerInvokerKey(previous.message)
            workflowCapabilities = previous.message.capabilities
            workflowRequestUrl = previous.message.requestUrl ?? workflowRequestUrl
            workflowErrorDeliveries = previous.message.errorDeliveries ?? []
            workflowRun = previous.message.run
            workflowSettlementError = previous.message.settlementError
            workflowSettlementStatus = previous.message.settlementStatus
            workflowRunContext = {
              ...context,
              capabilities: await loadConfiguredAgentWorkflowCapabilities(workflowCapabilities),
              ...(workflowRequestUrl ? { request: new Request(workflowRequestUrl) } : {}),
              run: workflowRun,
            }
          }
          if (workflowInputHasResolvedInvoker) {
            const recoveredInvoker = resolveInputAgentInvoker(workflowInput.context)
            if (recoveredInvoker) workflowInput = withResolvedAgentInvokerInput(workflowInput, recoveredInvoker)
          }
          const recoveredDelivery = workflowInput.context?.[agentChannelDeliveryWorkflowContextKey]
          const recoveredPrimaryDeliveryId = isRuntimeRecord(recoveredDelivery) ? recoveredDelivery.deliveryId : undefined
          workflowInput.context![agentChannelDeliveryWorkflowContextKey] = {
            ...(isRuntimeRecord(recoveredDelivery) ? recoveredDelivery : workflowBinding),
            steer: {
              claimId: workflowClaimId!,
              lock: steerLock,
              queue: steerQueue,
              pendingQueue: durableSteerPendingQueue(steerQueue),
              ttlMs: steerTtlMs,
              deliveryIds: sameInvoker ? [...new Set([...deliveryIds, ...batchDeliveryIds])] : durableSteerMergedDeliveryIds(reclaimedMessage, recoveredPrimaryDeliveryId),
            },
          }
        }
      } catch (error) {
        if (steerLock) await state.state.releaseLock(steerLock).catch(() => undefined)
        if (steerHandoffLock) await state.state.releaseLock(steerHandoffLock).catch(() => undefined)
        throw error
      }
      const durableTyping = typing || startChatTypingRefresh(thread, context)
      typing = undefined
      const durableTypingTimeout = setTimeout(() => durableTyping.stop(), options?.timeout ?? 28_000)
      const steerStartLocks = [steerLock, steerHandoffLock].filter((lock): lock is Lock => lock != null)
      let steerStartOwnershipLost = false
      let retainSteerStartOwnership = false
      let steerPending: DurableSteerQueueEntry | undefined
      let steerPendingPersisted = false
      const stopSteerStartHeartbeats = steerStartLocks.map((lock) =>
        startWebhookLockHeartbeat(state.state, lock, steerTtlMs, () => {
          steerStartOwnershipLost = true
        }),
      )
      try {
        if (steerStartLocks.length && !(await Promise.all(steerStartLocks.map((lock) => state.state.extendLock(lock, steerTtlMs)))).every(Boolean)) {
          steerStartOwnershipLost = true
          throw agentDiagnostics.AGENT_R0824({ message: "[vitehub] Durable steered Channel delivery lost ownership before its Agent Workflow started." })
        }
        if (steerLock && steerQueue) {
          const workflowDelivery = workflowInput.context?.[agentChannelDeliveryWorkflowContextKey]
          const workflowSteer = isRuntimeRecord(workflowDelivery) && isRuntimeRecord(workflowDelivery.steer) ? workflowDelivery.steer : undefined
          steerPending = {
            enqueuedAt: Date.now(),
            expiresAt: Number.MAX_SAFE_INTEGER,
            message: {
              capabilities: workflowCapabilities,
              claimId: workflowClaimId,
              // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
              deliveryIds: Array.isArray(workflowSteer?.deliveryIds) ? (workflowSteer.deliveryIds as string[]) : [],
              errorDeliveries: workflowErrorDeliveries,
              input: workflowInput,
              invokerKey: workflowInvokerKey,
              ownerToken: steerLock.token,
              parsedMessageMeta: workflowInputHasParsedMessageMeta,
              requestUrl: workflowRequestUrl,
              resolvedInvoker: workflowInputHasResolvedInvoker,
              run: workflowRun,
              ...(workflowSettlementError ? { settlementError: workflowSettlementError } : {}),
              ...(workflowSettlementStatus ? { settlementStatus: workflowSettlementStatus } : {}),
            },
          }
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          await state.state.enqueue(durableSteerPendingQueue(steerQueue), steerPending as never, 1)
          steerPendingPersisted = true
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          if (
            reclaimedEntry &&
            // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
            !(await requireAtomicAgentStateQueue(state.state).queueReplaceHead(steerQueue, reclaimedEntry as never, [], durableSteerQueueMaximum))
          ) {
            throw agentDiagnostics.AGENT_R0825({ message: "[vitehub] Durable steered Channel delivery queue changed while ownership was being reclaimed." })
          }
        }
        if (steerStartLocks.length && !(await Promise.all(steerStartLocks.map((lock) => state.state.extendLock(lock, steerTtlMs)))).every(Boolean)) {
          steerStartOwnershipLost = true
          throw agentDiagnostics.AGENT_R0826({ message: "[vitehub] Durable steered Channel delivery lost ownership while its Agent Workflow was starting." })
        }
        const workflowStartInput = workflowInputHasParsedMessageMeta
          ? restoreParsedAgentMessageMeta(agent, workflowInput, workflowRun, workflowInputHasParsedMessageMeta)
          : workflowInput
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        await runAgentWithContext(agent as never, workflowRunContext as never, workflowStartInput as never)
        durableHandoff = true
        if (steerStartOwnershipLost && steerLock && !(await state.state.extendLock(steerLock, steerTtlMs))) {
          throw agentDiagnostics.AGENT_R0827({ message: "[vitehub] Durable steered Channel delivery lost ownership while its Agent Workflow was starting." })
        }
        steerStartOwnershipLost = false
      } catch (error) {
        if (steerLock && steerQueue && steerPending && steerPendingPersisted && steerStartOwnershipLost) {
          let recoveredScopeOwnership = false
          if (!isAmbiguousAgentWorkflowStartFailure(error)) {
            try {
              recoveredScopeOwnership = await state.state.extendLock(steerLock, steerTtlMs)
            } catch {
              durableHandoff = true
              const pendingQueue = durableSteerPendingQueue(steerQueue)
              const persistedPending = steerPending
              const persistedMessage = persistedPending.message
              if (!persistedMessage) throw agentDiagnostics.AGENT_R0828({ message: "[vitehub] Durable steered Channel delivery lost its persisted startup input." })
              registerAgentWorkflowRetry(
                context,
                (async () => {
                  let expectedRecoveryPending = persistedPending
                  let recoveredLock: Lock | null = null
                  let recoveryInput: AgentRunInput | null = null
                  let recoveryPending: DurableSteerQueueEntry | null = null
                  let recoveryStartAttempts = 0
                  const recoveryDeadline = Date.now() + steerTtlMs
                  while (true) {
                    while (!recoveredLock) {
                      try {
                        recoveredLock = await state.state.acquireLock(steerLock.threadId, steerTtlMs)
                      } catch {
                        recoveredLock = null
                      }
                      if (recoveredLock) break
                      const remainingMs = recoveryDeadline - Date.now()
                      if (remainingMs <= 0) {
                        throw agentDiagnostics.AGENT_R0829({ message: "[vitehub] Durable steered Channel delivery recovery exhausted its Workflow attempt." })
                      }
                      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(250, remainingMs)))
                    }
                    if (!recoveryInput || !recoveryPending) {
                      const recoveredClaimId = crypto.randomUUID()
                      const recoveredDelivery = workflowInput.context?.[agentChannelDeliveryWorkflowContextKey]
                      recoveryInput = {
                        ...workflowInput,
                        context: {
                          ...workflowInput.context,
                          [agentChannelDeliveryWorkflowContextKey]: {
                            ...(isRuntimeRecord(recoveredDelivery) ? recoveredDelivery : {}),
                            steer: {
                              ...(isRuntimeRecord(recoveredDelivery) && isRuntimeRecord(recoveredDelivery.steer) ? recoveredDelivery.steer : {}),
                              claimId: recoveredClaimId,
                              lock: recoveredLock,
                            },
                          },
                        },
                      }
                      recoveryPending = {
                        ...persistedPending,
                        message: {
                          ...persistedMessage,
                          claimId: recoveredClaimId,
                          input: recoveryInput,
                          ownerToken: recoveredLock.token,
                        },
                      }
                    }
                    // SAFETY: persistedPending is normalized durable queue data owned by this route boundary.
                    const expectedPending = expectedRecoveryPending as never
                    // SAFETY: recoveryPending is normalized durable queue data owned by this route boundary.
                    const replacementPending = [recoveryPending] as never
                    const atomicQueue = requireAtomicAgentStateQueue(state.state)
                    let replacedRecoveryPending = false
                    let recoveryReplacementFailed = false
                    try {
                      replacedRecoveryPending = await atomicQueue.queueReplaceHead(pendingQueue, expectedPending, replacementPending, 1)
                    } catch {
                      recoveryReplacementFailed = true
                    }
                    if (!replacedRecoveryPending) {
                      try {
                        const currentPending = await atomicQueue.queuePeek(pendingQueue)
                        replacedRecoveryPending = JSON.stringify(currentPending) === JSON.stringify(recoveryPending)
                      } catch {
                        replacedRecoveryPending = false
                      }
                      if (replacedRecoveryPending) {
                        expectedRecoveryPending = recoveryPending
                      } else {
                        if (!recoveryReplacementFailed) {
                          await state.state.releaseLock(recoveredLock).catch(() => undefined)
                          return
                        }
                        const remainingMs = recoveryDeadline - Date.now()
                        if (remainingMs <= 0) {
                          await state.state.releaseLock(recoveredLock).catch(() => undefined)
                          throw agentDiagnostics.AGENT_R0830({ message: "[vitehub] Durable steered Channel delivery recovery exhausted its Workflow attempt." })
                        }
                        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(250, remainingMs)))
                        continue
                      }
                    }
                    const stopRecoveryHeartbeat = startWebhookLockHeartbeat(state.state, recoveredLock, steerTtlMs, () => undefined)
                    try {
                      recoveryStartAttempts++
                      // SAFETY: The owning Agent runtime boundary creates these values with the internal startup contract.
                      const recoveryStartInput = workflowInputHasParsedMessageMeta
                        ? restoreParsedAgentMessageMeta(agent, recoveryInput, workflowRun, workflowInputHasParsedMessageMeta)
                        : recoveryInput
                      // SAFETY: recovery reuses the input and context accepted by this Agent's initial run.
                      await runAgentWithContext(agent as never, workflowRunContext as never, recoveryStartInput as never)
                      return
                    } catch (recoveryError) {
                      if (isAmbiguousAgentWorkflowStartFailure(recoveryError)) return
                      expectedRecoveryPending = recoveryPending
                    } finally {
                      stopRecoveryHeartbeat()
                    }
                    await state.state.releaseLock(recoveredLock).catch(() => undefined)
                    recoveredLock = null
                    recoveryInput = null
                    recoveryPending = null
                    if (recoveryStartAttempts >= durableSteerRecoveryStartMaximumAttempts) {
                      throw agentDiagnostics.AGENT_R0831({ message: "[vitehub] Durable steered Channel delivery recovery exhausted its Workflow attempt." })
                    }
                    const remainingMs = recoveryDeadline - Date.now()
                    if (remainingMs <= 0) {
                      throw agentDiagnostics.AGENT_R0832({ message: "[vitehub] Durable steered Channel delivery recovery exhausted its Workflow attempt." })
                    }
                    const retryDelayMs = 250 * 2 ** (recoveryStartAttempts - 1)
                    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(retryDelayMs, remainingMs)))
                  }
                })(),
              )
              await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
              detachAgentChannelDelivery(delivery)
              return
            }
          }
          if (recoveredScopeOwnership) {
            steerStartOwnershipLost = false
            try {
              // The scope owner is still authoritative even if its startup handoff
              // lease was lost. Start a fresh Workflow so persisted custody does not
              // depend on another webhook arriving.
              // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
              const recoveredWorkflowInput = workflowInputHasParsedMessageMeta
                ? restoreParsedAgentMessageMeta(agent, workflowInput, workflowRun, workflowInputHasParsedMessageMeta)
                : workflowInput
              // SAFETY: ownership recovery reuses the input and context accepted by this Agent's initial run.
              await runAgentWithContext(agent as never, workflowRunContext as never, recoveredWorkflowInput as never)
              durableHandoff = true
            } catch (retryError) {
              if (isAmbiguousAgentWorkflowStartFailure(retryError)) {
                durableHandoff = true
              }
            }
            if (durableHandoff) {
              await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
              detachAgentChannelDelivery(delivery)
              return
            }
          }
        }
        if (steerLock && steerQueue && steerPending && steerPendingPersisted && steerStartOwnershipLost) {
          durableHandoff = true
          await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
          detachAgentChannelDelivery(delivery)
          return
        }
        if (steerLock && steerQueue && steerPending && isAmbiguousAgentWorkflowStartFailure(error)) {
          durableHandoff = true
          await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
          detachAgentChannelDelivery(delivery)
          return
        }
        clearTimeout(durableTypingTimeout)
        durableTyping.stop()
        try {
          if (steerQueue && steerPending && steerPendingPersisted && !steerStartOwnershipLost) {
            const pendingQueue = durableSteerPendingQueue(steerQueue)
            if (reclaimingDeliveryQueued) {
              const failedPending = await recordDurableSteerTerminalFailure(state.state, pendingQueue, steerPending, error)
              if (!failedPending?.message?.input) {
                retainSteerStartOwnership = true
                durableHandoff = true
                detachAgentChannelDelivery(delivery)
                throw agentDiagnostics.AGENT_R0833({ message: "[vitehub] Durable steered Channel delivery failure could not be persisted for settlement retry.", cause: error })
              }
              steerPending = failedPending
              try {
                await failDurableSteerQueue(
                  state.state,
                  steerQueue,
                  pendingQueue,
                  steerPending,
                  error,
                  async (delivery, failure) =>
                    await postDurableSteerErrorFallback(
                      agent,
                      context,
                      registration,
                      state,
                      delivery,
                      failure,
                      maximumInvocationDeadline ?? Date.now(),
                      async () => {
                        if (!(await state.state.extendLock(steerLock!, steerTtlMs))) {
                          throw agentDiagnostics.AGENT_R0834({ message: "[vitehub] Durable steered Channel delivery lost fallback ownership." })
                        }
                      },
                    ),
                )
              } catch (settlementError) {
                retainSteerStartOwnership = true
                durableHandoff = true
                try {
                  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                  const settlementRetryInput = workflowInputHasParsedMessageMeta
                    ? restoreParsedAgentMessageMeta(agent, workflowInput, workflowRun, workflowInputHasParsedMessageMeta)
                    : workflowInput
                  // SAFETY: settlement retry reuses the input and context accepted by this Agent's initial run.
                  await runAgentWithContext(agent as never, workflowRunContext as never, settlementRetryInput as never)
                } catch (retryError) {
                  if (!isAmbiguousAgentWorkflowStartFailure(retryError)) {
                    detachAgentChannelDelivery(delivery)
                    throw new AggregateError(
                      [error, settlementError, retryError],
                      "[vitehub] Durable steered Channel delivery terminal settlement retry could not start.",
                    )
                  }
                }
                await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
                detachAgentChannelDelivery(delivery)
                return
              }
            } else {
              if (!(await acknowledgeDurableSteerPending(state.state, pendingQueue, steerPending))) {
                const failedPending = await recordDurableSteerTerminalFailure(state.state, pendingQueue, steerPending, error)
                retainSteerStartOwnership = true
                durableHandoff = true
                if (!failedPending?.message?.input) {
                  detachAgentChannelDelivery(delivery)
                  throw agentDiagnostics.AGENT_R0835({ message: "[vitehub] Durable steered Channel delivery failure could not be persisted for settlement retry.", cause: error })
                }
                steerPending = failedPending
                try {
                  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                  const settlementRetryInput = workflowInputHasParsedMessageMeta
                    ? restoreParsedAgentMessageMeta(agent, workflowInput, workflowRun, workflowInputHasParsedMessageMeta)
                    : workflowInput
                  // SAFETY: this terminal settlement path reuses the input and context accepted by the initial run.
                  await runAgentWithContext(agent as never, workflowRunContext as never, settlementRetryInput as never)
                } catch (retryError) {
                  if (!isAmbiguousAgentWorkflowStartFailure(retryError)) {
                    detachAgentChannelDelivery(delivery)
                    throw new AggregateError(
                      [error, retryError],
                      "[vitehub] Durable steered Channel delivery failed-start settlement retry could not start.",
                    )
                  }
                }
                await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
                detachAgentChannelDelivery(delivery)
                return
              }
              if (reclaimedMessage?.input) {
                await restoreDurableSteerQueue(state.state, steerQueue, reclaimedMessage)
              }
            }
          } else if (steerQueue && steerPending && !steerPendingPersisted) {
            throw agentDiagnostics.AGENT_R0836({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during failed Workflow startup.", cause: error })
          }
        } finally {
          if (steerLock && !retainSteerStartOwnership) await state.state.releaseLock(steerLock).catch(() => undefined)
        }
        if (reclaimingDeliveryQueued) {
          durableHandoff = true
          detachAgentChannelDelivery(delivery)
          return
        }
        throw error
      } finally {
        for (const stop of stopSteerStartHeartbeats) stop()
        if (steerHandoffLock) await state.state.releaseLock(steerHandoffLock).catch(() => undefined)
      }
      // Workflow acceptance transfers ownership. Journal failures after this
      // point must not release the lock or restore input into the queue.
      await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
      detachAgentChannelDelivery(delivery)
      return
    }
    const awaitCommentaryDelivery = maximumInvocationDeadline !== undefined
    const inlineStartedAt = Date.now()
    maximumInvocationDeadline = inlineStartedAt + chatInvocationTimeout(
      resolvedInvocationInput.timeout,
      maximumInvocationDeadline === undefined ? undefined : Math.max(0, maximumInvocationDeadline - inlineStartedAt),
    )
    invocationDeadlineAbort ??= new AbortController()
    inlineRestartEntry = registerInlineChatInvocation({
      abort: invocationDeadlineAbort,
      agentName: firstString(isRuntimeRecord(agent) ? agent.name : undefined, context.agentIdentity?.name) || "agent",
      keyPrefix: state.keyPrefix,
      message,
      registration,
      runId: run?.runId,
      state: state.state,
    })
    const inlineRunContext = run?.runId ? withAgentInvocationResponseOwner(runContext, run.runId) : runContext
    const configuredThinkingFallback = invocation.metadata?.thinkingFallback
    const thinkingFallback = typeof configuredThinkingFallback === "string" ? formatChannelCitationText(configuredThinkingFallback) : configuredThinkingFallback
    // The footer stays on the loading message through every commentary update.
    const consoleUrl = bufferedDelivery && options?.consoleLink ? (await invocationReference)?.consoleUrl : undefined
    const loadingFooter = consoleUrl ? `\n\n[Details](<${consoleUrl}>)` : undefined
    if (bufferedDelivery && typeof thinkingFallback === "string") {
      const placeholderDelivery = thread.post(loadingFooter ? { markdown: `${thinkingFallback}${loadingFooter}` } : thinkingFallback).then(async (placeholder) => {
        if (invocationDeadlineAbort?.signal.aborted) {
          await deleteManualDeliveryPlaceholder(placeholder)
          invocationDeadlineAbort.signal.throwIfAborted()
        }
        return placeholder
      })
      manualDeliveryState.placeholder = await enforceChatInvocationTimeout(
        placeholderDelivery,
        maximumInvocationDeadline === undefined ? undefined : Math.max(0, maximumInvocationDeadline - Date.now()),
        invocationDeadlineAbort,
      )
      inlineRestartEntry.setPlaceholder(manualDeliveryState.placeholder)
    }
    chatFinish = createChatFinishExtension(input, registration)
    progress = bufferedDelivery
      ? createManualDeliveryProgressUpdater(manualDeliveryState, context.waitUntil, invocationDeadlineAbort?.signal, {
          footer: loadingFooter,
          intervalMs: options?.loading?.intervalMs,
          updates: options?.loading?.updates,
        })
      : undefined
    const remainingMaximumInvocationTimeout = maximumInvocationDeadline === undefined ? undefined : Math.max(0, maximumInvocationDeadline - Date.now())
    const invocationInput = withChatFinishExtension(
      withResolvedAgentInvokerInput(
        {
          ...resolvedInvocationInput,
          ...(invocationDeadlineAbort
            ? {
                abortSignal: resolvedInvocationInput.abortSignal
                  ? AbortSignal.any([resolvedInvocationInput.abortSignal, invocationDeadlineAbort.signal])
                  : invocationDeadlineAbort.signal,
              }
            : {}),
          timeout: chatInvocationTimeout(resolvedInvocationInput.timeout, remainingMaximumInvocationTimeout),
          context: {
            ...resolvedInvocationInput.context,
            [messageChannelStateContextKey]: { ...state, adapterName: thread.adapter.name },
            ...(options?.stream === false || bufferedDelivery ? { [finalChannelOutputContextKey]: true } : {}),
            ...(manualDelivery ? {} : { [chatFinalReplyContextKey]: (bufferedDelivery ? "pending" : "posted") satisfies ChatFinalReplyMode }),
          },
        },
        invoker,
      ),
      chatFinish,
    )
    wrapUpTimer = scheduleChatWrapUp(
      run?.runId,
      invocationInput.timeout,
      options?.wrapUp,
    )
    if (!streamsPhasedReplies) {
      // Manual delivery disables Chat SDK reply streaming, but still consumes
      // normalized Agent events so transient Capability output can update the
      // framework-owned placeholder without exposing ordinary Agent text.
      await enforceChatInvocationTimeout(
        (async () => {
          const result = bufferedDelivery
            ? // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
              await streamAgentInline(agent as never, inlineRunContext as never, invocationInput as never, {
                output: "events",
              })
            : // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
              await runAgentInline(agent as never, inlineRunContext as never, invocationInput as never)
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          const text = formatChannelCitationText(stripEchoedChatMessageMetadata(await collectAgentOutput(result, progress?.update, (toolResult) => toolResults.push(toolResult))))
          if (!bufferedDelivery && text) {
            await deliverPrimaryChatReply(chatFinish, async () => {
              invocationDeadlineAbort?.signal.throwIfAborted()
              if (!(await postDiscordSplitContent(thread, { markdown: text }, invocationDeadlineAbort?.signal))) {
                const sent = await postChatReply(thread, { markdown: text })
                if (invocationDeadlineAbort?.signal.aborted) {
                  await deleteManualDeliveryPlaceholder(sent)
                  invocationDeadlineAbort.signal.throwIfAborted()
                }
              }
            })
          }
          await progress?.finish()
          await flushChatFinishExtensionMessages(thread, chatFinish, manualDeliveryState, context.waitUntil, chatFinalDelivery(options), invocationDeadlineAbort?.signal)
          invocationDeadlineAbort?.signal.throwIfAborted()
          const completedPlaceholder = manualDeliveryState.placeholder
          if (completedPlaceholder) {
            const placeholderCleanup = deleteManualDeliveryPlaceholder(completedPlaceholder)
            manualDeliveryState.placeholderCleanup = placeholderCleanup
            try {
              await placeholderCleanup
              if (manualDeliveryState.placeholder === completedPlaceholder) {
                manualDeliveryState.placeholder = undefined
              }
            } finally {
              if (manualDeliveryState.placeholderCleanup === placeholderCleanup) {
                manualDeliveryState.placeholderCleanup = undefined
              }
            }
          }
        })(),
        maximumInvocationDeadline === undefined ? undefined : invocationInput.timeout,
        invocationDeadlineAbort,
      )
    } else {
      await enforceChatInvocationTimeout(
        (async () => {
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          const result = streamAgentInline(agent as never, inlineRunContext as never, invocationInput as never, {
            output: "events",
          })
          try {
            if (options?.stream === true || options?.commentary === undefined) {
              await deliverPrimaryChatReply(chatFinish, async () => {
                await postChatStream(
                  thread,
                  streamAgentOutputToChatText(result, (toolResult) => toolResults.push(toolResult)),
                  typeof thinkingFallback === "string" || thinkingFallback === null ? thinkingFallback : undefined,
                  context.waitUntil,
                  invocationDeadlineAbort?.signal,
                  maximumInvocationDeadline,
                )
              })
            } else {
              const commentaryDeliveries: Promise<void>[] | undefined = awaitCommentaryDelivery ? [] : undefined
              let finalDelivery: Promise<void> | undefined
              let finalDeliveryError: unknown
              const replies = streamAgentOutputToChatReplies(result, {
                commentary: options.commentary,
                onToolResult: (toolResult) => toolResults.push(toolResult),
                onCommentary(response, discard) {
                  const delivery = postChatStream(
                    thread,
                    response,
                    undefined,
                    context.waitUntil,
                    invocationDeadlineAbort?.signal,
                    maximumInvocationDeadline,
                  ).catch(() => discard())
                  commentaryDeliveries?.push(delivery)
                  context.waitUntil(delivery)
                },
                onFinal(response) {
                  finalDelivery = postChatStream(
                    thread,
                    response,
                    typeof thinkingFallback === "string" || thinkingFallback === null ? thinkingFallback : undefined,
                    context.waitUntil,
                    invocationDeadlineAbort?.signal,
                    maximumInvocationDeadline,
                  ).catch((error) => {
                    finalDeliveryError = error
                  })
                },
              })
              let streamError: unknown
              await replies.completion.catch((error) => {
                streamError = error
              })
              if (commentaryDeliveries) await Promise.all(commentaryDeliveries)
              await finalDelivery
              const primaryReplyTrace = chatFinishPrimaryReplyTrace(chatFinish)
              if (finalDeliveryError !== undefined) {
                if (primaryReplyTrace) {
                  await settleChatFinishDeliveryCallbacks([primaryReplyTrace], {
                    content: "",
                    error: finalDeliveryError instanceof Error ? finalDeliveryError.message : String(finalDeliveryError),
                    truncated: false,
                  })
                }
                throw finalDeliveryError
              }
              if (finalDelivery && primaryReplyTrace) {
                await settleChatFinishDeliveryCallbacks([primaryReplyTrace], { content: "", truncated: false })
              }
              if (streamError !== undefined) throw streamError
            }
          } finally {
            typing?.stop()
          }
          await flushChatFinishExtensionMessages(thread, chatFinish, manualDeliveryState, context.waitUntil, chatFinalDelivery(options), invocationDeadlineAbort?.signal)
        })(),
        maximumInvocationDeadline === undefined ? undefined : invocationInput.timeout,
        invocationDeadlineAbort,
      )
    }
  } catch (error) {
    await skipChatFinishExtensionMessages(chatFinish, error)
    if (durableHandoff) throw error
    invocationFailed = true
    invocationError = error
    if (invocationStarted)
      await settleChannelDeliveryInvocation(delivery, "failed", "failed", {
        error: channelDeliveryError(error),
        runId: run?.runId,
      })
    else
      await recordChannelDeliveryEvidence(delivery, {
        error: channelDeliveryError(error),
        type: "failed",
        runId: run?.runId,
      })
    typing?.stop()
    await progress?.finish()
    await postChatErrorFallback(inlineRestartEntry?.interrupted ? hostRestartedError("pending") : error, thread, message, options, input, run, toolResults, manualDeliveryState, maximumInvocationDeadline, await invocationReference)
    throw error
  } finally {
    wrapUpTimer?.cancel()
    try {
      // An interrupted invocation keeps its restart record for the next process.
      if (inlineRestartEntry && !inlineRestartEntry.interrupted) await inlineRestartEntry.forget()
    }
    finally {
      inlineRestartEntry?.finish()
    }
    if (inlineTurn) {
      if (inlineKey && inlineChatTurns.get(inlineKey) === inlineTurn) inlineChatTurns.delete(inlineKey)
      // Late acceptance settles in its own webhook without retaining the owner lock.
      inlineTurn.settleDelivery = async (steeredDelivery) => {
        const outcome = invocationFailed ? "failed" : "completed"
        await settleChannelDeliveryInvocation(steeredDelivery, outcome, outcome, {
          error: invocationFailed ? channelDeliveryError(invocationError) : undefined,
          runId: run?.runId,
        })
      }
      try {
        for (const steeredDelivery of inlineTurn.steeredDeliveries ?? []) {
          await inlineTurn.settleDelivery(steeredDelivery)
        }
      } finally {
        await inlineTurn.finish()
      }
    }
    typing?.stop()
    if (invocationStarted && !invocationFailed && !durableHandoff) {
      await settleChannelDeliveryInvocation(delivery, "completed", "completed", {
        runId: run?.runId,
      })
    }
  }
}

type AgentMessageDeliveryKindResolver = (message: ChatSdkMessage) => MaybePromise<AgentMessageDeliveryKind | undefined>

function createChatSdkMessageThread(
  chat: Chat,
  adapter: Adapter,
  state: StateAdapter,
  source: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
): Thread {
  const configuredPlaceholderText = options?.loading?.text ?? options?.fallbackStreamingPlaceholderText
  const fallbackStreamingPlaceholderText = typeof configuredPlaceholderText === "string"
    ? formatChannelCitationText(configuredPlaceholderText)
    : configuredPlaceholderText === null
      ? null
      : undefined
  const recorder = transcriptRecorders.get(chat)
  const created = new ThreadImpl({
    adapter,
    channelId: adapter.channelIdFromThreadId(message.threadId),
    channelVisibility: adapter.getChannelVisibility?.(message.threadId),
    currentMessage: message,
    fallbackStreamingPlaceholderText,
    id: message.threadId,
    initialMessage: message,
    isDM: adapter.isDM?.(message.threadId) ?? false,
    logger: chat.getLogger(),
    stateAdapter: state,
    streamingUpdateIntervalMs: options?.loading?.intervalMs ?? chatSdkOption<number>(options, "streamingUpdateIntervalMs"),
    // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
    threadHistory: chatThreadHistoryCache(source) as never,
  })
  return recorder ? recordTranscriptsOfThread(created, recorder, message.userKey ?? null) : created
}

async function serialMessageDeliveryKind(thread: Thread, message: ChatSdkMessage, options: AgentChatOptions | undefined): Promise<AgentMessageDeliveryKind | undefined> {
  if (thread.isDM) return "direct"
  if (message.isMention) {
    if (!(await thread.isSubscribed())) await thread.subscribe().catch(() => undefined)
    return "mention"
  }
  if (options?.replyToSubscribedThreads === true && !message.author.isBot && await thread.isSubscribed()) return "subscribed"
}

async function handleChatSdkMessages(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  thread: Thread,
  message: ChatSdkMessage,
  resolveDeliveryKind: AgentMessageDeliveryKindResolver,
  options: AgentChatOptions | undefined,
  state: { keyPrefix: string; state: StateAdapter; reconciliationWaitUntil?: AgentWaitUntil },
  adapter: Adapter,
  chat: Chat,
  lockTracker: ChatLockTracker,
  messageContext?: MessageContext,
  maximumInvocationDeadline?: number,
): Promise<void> {
  const simulated = isSimulatedChatAdapter(adapter)
  const serial = chatSdkOption<string>(options, "concurrency") === "serial"
  const durableSteerScope = chatSdkOption<string>(options, "concurrency") === "steer" ? await chatSdkLockKey(adapter, thread.id, options) : undefined
  const burst = chatSteerBurst(options) !== undefined
  const coalesced = chatSdkOption<string>(options, "concurrency") === "queue" || burst
  const individualMessages = serial || coalesced
  const accepted: Array<{ message: ChatSdkMessage; thread: Thread; delivery: AgentChannelDeliveryTracker; kind: AgentMessageDeliveryKind; admission: ChatSdkMessageAdmission }> = []
  const messages = individualMessages ? [...(messageContext?.skipped ?? []), message] : [message]
  const requestDelivery = agentChannelDeliveryTracker(context)
  if (requestDelivery && !individualMessages) requestDelivery.claimed = true
  const stopRefreshingLock = individualMessages ? lockTracker.refresh(await chatSdkLockKey(adapter, thread.id, options)) : () => undefined

  try {
    for (const queuedMessage of messages) {
      let claimedDelivery: AgentChannelDeliveryTracker | undefined
      try {
        const queuedThread = individualMessages ? createChatSdkMessageThread(chat, thread.adapter, state.state, thread, queuedMessage, options) : thread
        const queuedMessageId = agentChannelDeliverySourceValue(queuedMessage.id)
        const queuedDeliveryId = individualMessages ? lockTracker.queuedDeliveryId(queuedMessage) : undefined
        const payloadFingerprints = individualMessages && !queuedDeliveryId ? await agentChannelDeliveryPayloadFingerprints(queuedMessage.raw).catch(() => []) : []
        const queuedDelivery = queuedDeliveryId
          ? await resumeAgentChannelDelivery(state.state, queuedDeliveryId)
          : individualMessages
          ? (await resumeAgentChannelDeliveryPayload(state.state, chatRegistrationOrigin(registration), payloadFingerprints)) ||
            (queuedMessageId
              ? (await resumeAgentChannelDeliveryMessage(state.state, chatRegistrationOrigin(registration), queuedMessage.threadId, queuedMessageId)) ||
                (queuedMessage !== message
                  ? await openAgentChannelDelivery(state.state, {
                      agentName: context.agentIdentity?.name || "agent",
                      channelId: registration.channelId,
                      provider: chatRegistrationOrigin(registration),
                      scope: `${state.keyPrefix}${queuedThread.id}`,
                      sourceId: queuedMessageId,
                    })
                  : undefined)
              : undefined)
          : undefined
        if (requestDelivery && queuedDelivery?.delivery.id === requestDelivery.delivery.id) requestDelivery.claimed = true
        const delivery = queuedDelivery || (!queuedDeliveryId && queuedMessage === message && (!individualMessages || !requestDelivery?.claimed) ? requestDelivery : undefined)
        if (delivery) delivery.claimed = true
        claimedDelivery = delivery
        const deliveryKind = individualMessages ? await serialMessageDeliveryKind(queuedThread, queuedMessage, options) : await resolveDeliveryKind(queuedMessage)
        if (!deliveryKind) {
          const rejected = delivery || await openAgentChannelDelivery(state.state, {
            agentName: context.agentIdentity?.name || "agent",
            channelId: registration.channelId,
            provider: chatRegistrationOrigin(registration),
            scope: `${state.keyPrefix}${queuedThread.id}`,
            sourceId: queuedMessageId || randomToken(),
          }).catch(() => undefined)
          if (rejected) await recordChannelDeliveryEvidence(rejected, { reason: "not-addressed", type: "rejected" })
          continue
        }
        if (coalesced) {
          const admittedDelivery = delivery || await openAgentChannelDelivery(state.state, {
            agentName: context.agentIdentity?.name || "agent",
            channelId: registration.channelId,
            provider: chatRegistrationOrigin(registration),
            scope: `${state.keyPrefix}${queuedThread.id}`,
            sourceId: queuedMessageId || randomToken(),
          })
          claimedDelivery = admittedDelivery
          admittedDelivery.claimed = true
          const admission = await admitChatSdkMessage(
            agent, withAgentChannelDelivery(context, admittedDelivery), registration,
            observeChatThread(queuedThread, admittedDelivery), queuedMessage, deliveryKind,
            options, admittedDelivery, state, simulated, undefined, true,
          )
          if (!admission) continue
          accepted.push({ message: queuedMessage, thread: queuedThread, delivery: admittedDelivery, kind: deliveryKind, admission })
          continue
        }
        const queuedContext = delivery ? withAgentChannelDelivery(context, delivery) : context
        claimedDelivery = undefined
        await handleChatSdkMessage(
          agent,
          queuedContext,
          registration,
          queuedThread,
          queuedMessage,
          deliveryKind,
          options,
          state,
          simulated,
          individualMessages ? undefined : messageContext,
          maximumInvocationDeadline,
          individualMessages,
          durableSteerScope,
        )
      } catch (error) {
        if (claimedDelivery) await settleChannelDeliveryInvocation(claimedDelivery, "failed", "failed", { error: channelDeliveryError(error) })
        if (!serial) {
          await Promise.all(accepted.map(({ delivery }) => settleChannelDeliveryInvocation(delivery, "failed", "failed", { error: channelDeliveryError(error) })))
          throw error
        }
      }
    }
    const latest = accepted.at(-1)
    if (latest) {
      const delivery: AgentChannelDeliveryTracker = {
        ...latest.delivery,
        async event(input) {
          const result = await latest.delivery.event(input)
          await Promise.all(accepted.slice(0, -1).map(item => item.delivery.event(input)))
          return result
        },
      }
      await handleChatSdkMessage(
        agent,
        withAgentChannelDelivery(context, delivery),
        registration,
        latest.thread,
        latest.message,
        latest.kind,
        options,
        state,
        simulated,
        { skipped: accepted.slice(0, -1).map(item => item.message), totalSinceLastHandler: accepted.length },
        maximumInvocationDeadline,
        !burst,
        durableSteerScope,
        latest.admission,
        accepted.slice(0, -1).map(item => item.delivery.delivery.id),
      )
    }
  } finally {
    stopRefreshingLock()
  }
}

/** Appends the messages of a chat Channel to Chat SDK's transcript store, for the people who wrote them. */
interface TranscriptRecorder {
  chat?: Chat
  inbound(thread: Thread, message: ChatSdkMessage, context?: MessageContext): Promise<void>
  outbound(adapter: Adapter, threadId: string, id: string | undefined, text: string, userKey: string | null): Promise<void>
}

function channelTranscriptParticipantsKey(prefix: string, threadId: string): string {
  return `${prefix}transcripts:thread:${threadId}`
}

function channelTranscriptAdmissionKey(prefix: string, threadId: string): string {
  return `${prefix}transcripts:admitted:${threadId}`
}

function createTranscriptRecorder(state: StateAdapter, keyPrefix: string): TranscriptRecorder {
  const recorder: TranscriptRecorder = {
    async inbound(thread, message, context) {
      const history = recorder.chat?.history.user
      if (!history) return
      for (const entry of [...(context?.skipped ?? []), message]) {
        // A transcript failure never stops a delivery.
        try {
          const saved = await history.append(thread, entry)
          if (saved?.userKey) {
            // Keep the lookup as long as the transcripts. Atomic appends may race into duplicates, never lost keys.
            const index = channelTranscriptParticipantsKey(keyPrefix, thread.id)
            const participants = await state.getList<string>(index)
            if (!participants.includes(saved.userKey)) await state.appendToList(index, saved.userKey)
          }
        }
        catch {}
      }
    },
    async outbound(adapter, threadId, id, text, userKey) {
      const history = recorder.chat?.history.user
      if (!history || !userKey || !text) return
      try {
        // SAFETY: The transcript store reads the adapter name and the id of the thread, which this stand-in has.
        await history.append({ adapter, id: threadId } as unknown as Thread, { ...(id ? { platformMessageId: id } : {}), role: "assistant", text }, { userKey })
        const index = channelTranscriptParticipantsKey(keyPrefix, threadId)
        const participants = await state.getList<string>(index)
        if (!participants.includes(userKey)) await state.appendToList(index, userKey)
      }
      catch {}
    },
  }
  return recorder
}

const transcriptRecorders = new WeakMap<Chat, TranscriptRecorder>()
// Deadline-bound fallback posts defer recording until the provider delivery is accepted.
const transcriptThreads = new WeakMap<Thread, { thread: Thread, recorder: TranscriptRecorder, userKey: string | null }>()

function sentText(sent: unknown): string {
  return isRuntimeRecord(sent) && typeof sent.text === "string" ? sent.text : ""
}

/** A message that the thread sent. Editing it records the new text under the same id. */
function recordTranscriptsOfSent<T>(sent: T, adapter: Adapter, threadId: string, recorder: TranscriptRecorder, userKey: string | null): T {
  if (!isRuntimeRecord(sent) || typeof sent.edit !== "function") return sent
  return new Proxy(sent as object, {
    get(target, property) {
      const value = Reflect.get(target, property, target)
      if (property === "edit" && typeof value === "function") {
        return async (content: unknown) => {
          const edited = await value.call(target, content)
          await recorder.outbound(adapter, threadId, typeof Reflect.get(target, "id") === "string" ? String(Reflect.get(target, "id")) : undefined, postableText(content) || sentText(edited), userKey)
          return edited
        }
      }
      return typeof value === "function" ? value.bind(target) : value
    },
  }) as T
}

/**
 * The thread, recording each message that it posts as an assistant message in the transcripts. The adapter of the thread
 * records what ViteHub posts or edits through it, such as a placeholder and its final text. An edit appends the message
 * again with the same id, and the reader keeps the last one.
 */
export function recordTranscriptsOfThread(thread: Thread, recorder: TranscriptRecorder, userKey: string | null): Thread {
  const recorded = new Proxy(thread, {
    get(target, property) {
      if (property === "post" || property === "reply") {
        return async (...args: unknown[]) => {
          const sent = await (Reflect.get(target, property, target) as (...input: unknown[]) => Promise<unknown>).apply(target, args)
          await recorder.outbound(target.adapter, target.id, isRuntimeRecord(sent) && typeof sent.id === "string" ? sent.id : undefined, postableText(args.at(-1)) || sentText(sent), userKey)
          return recordTranscriptsOfSent(sent, target.adapter, target.id, recorder, userKey)
        }
      }
      if (property === "adapter") return recordTranscriptsOfAdapter(target.adapter, target.id, recorder, userKey)
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  transcriptThreads.set(recorded, { thread, recorder, userKey })
  return recorded
}

function postableText(message: unknown): string {
  if (typeof message === "string") return message
  if (!isRuntimeRecord(message)) return ""
  for (const key of ["markdown", "raw"]) if (typeof message[key] === "string") return message[key]
  return ""
}

/**
 * The adapter, recording each message that it posts or edits as an assistant message of the thread. An edit appends the
 * message again with the same id, and the reader keeps the last one. A stream is recorded when it ends.
 */
function recordTranscriptsOfAdapter(adapter: Adapter, sourceThreadId: string, recorder: TranscriptRecorder, userKey: string | null): Adapter {
  // The captured participant belongs to the wrapped thread; a different destination establishes no ownership.
  return new Proxy(adapter, {
    get(target, property) {
      const value = Reflect.get(target, property, target)
      if (typeof value !== "function") return value
      if (property === "postMessage") {
        return async (threadId: string, message: unknown) => {
          const sent = await target.postMessage(threadId, message as never)
          await recorder.outbound(target, threadId, typeof sent?.id === "string" ? sent.id : undefined, postableText(message), threadId === sourceThreadId ? userKey : null)
          return sent
        }
      }
      if (property === "editMessage") {
        return async (threadId: string, messageId: string, message: unknown) => {
          const sent = await target.editMessage(threadId, messageId, message as never)
          await recorder.outbound(target, threadId, messageId, postableText(message), threadId === sourceThreadId ? userKey : null)
          return sent
        }
      }
      if (property === "stream") {
        return async (threadId: string, textStream: AsyncIterable<unknown>, options?: unknown) => {
          let streamed = ""
          const collected = (async function* () {
            for await (const chunk of textStream) {
              if (typeof chunk === "string") streamed += chunk
              else if (isRuntimeRecord(chunk) && chunk.type === "markdown_text" && typeof chunk.text === "string") streamed += chunk.text
              yield chunk
            }
          })()
          // SAFETY: The adapter declares `stream` for the same arguments that this wrapper forwards.
          const sent = await (target.stream as (...args: unknown[]) => Promise<{ id?: string }>)(threadId, collected, options)
          await recorder.outbound(target, threadId, typeof sent?.id === "string" ? sent.id : undefined, streamed, threadId === sourceThreadId ? userKey : null)
          return sent
        }
      }
      return value.bind(target)
    },
  })
}

async function createChannelChat(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  adapterName: string,
  adapter: Adapter,
  options: AgentChatOptions | undefined,
  handlerOptions: AgentChannelWebhookRouteOptions,
  maximumInvocationDeadline?: number,
  providedState?: {
    state: StateAdapter
    titleKeyPrefix: string
    workflowCustodySupported?: boolean
  },
  resolveDelivery?: () => Promise<AgentChannelDeliveryTracker>,
  beforeEnqueue?: (enqueue: boolean) => Promise<string | undefined>,
): Promise<Chat> {
  // The simulated web adapter can reply only within its inbound request, so delivery cannot transfer to a Workflow.
  if (isSimulatedChatAdapter(adapter)) options = { ...options, durable: false }
  const resolvedState = providedState || (await resolveChatState(options, context, registration, handlerOptions))
  const lockTracker = createChatLockTracker(resolvedState.state, beforeEnqueue)
  const transcripts = effectiveTranscripts(options, resolvedState.state)
  if (options && options.transcripts !== transcripts) options = { ...options, transcripts }
  else if (!options && transcripts) options = { transcripts }
  const recorder = transcripts ? createTranscriptRecorder(resolvedState.state, resolvedState.titleKeyPrefix) : undefined
  const chat = new Chat(createChatSdkConfig(adapterName, adapter, lockTracker.state, options))
  if (recorder) {
    recorder.chat = chat
    transcriptRecorders.set(chat, recorder)
  }
  const state = {
    keyPrefix: resolvedState.titleKeyPrefix,
    state: resolvedState.state,
    reconciliationWaitUntil: await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
    workflowCustodySupported: "workflowCustodySupported" in resolvedState ? resolvedState.workflowCustodySupported : undefined,
  }
  const deliveryContext = async () => (resolveDelivery ? withAgentChannelDelivery(context, await resolveDelivery()) : context)
  if (adapter.name === "slack") registerChannelForms(chat, channelFormsOf(getAgentCapabilities(agent)), state, state.reconciliationWaitUntil)
  chat.onDirectMessage(async (chatThread, message, _channel, messageContext) => {
    const thread = recorder ? recordTranscriptsOfThread(chatThread, recorder, message.userKey ?? null) : chatThread
    await recorder?.inbound(thread, message, messageContext)
    return handleChatSdkMessages(
      agent,
      await deliveryContext(),
      registration,
      thread,
      message,
      () => "direct",
      options,
      state,
      adapter,
      chat,
      lockTracker,
      messageContext,
      maximumInvocationDeadline,
    )
  })
  chat.onNewMention(async (chatThread, message, messageContext) => {
    await claimChatMessageMentions(state.state, state.keyPrefix, adapterName, adapter, message, messageContext)
    const thread = recorder ? recordTranscriptsOfThread(chatThread, recorder, message.userKey ?? null) : chatThread
    await recorder?.inbound(thread, message, messageContext)
    const messageRuntimeContext = await deliveryContext()
    if (chatSdkOption<string>(options, "concurrency") !== "serial") {
      await thread.subscribe().catch(() => undefined)
      await handleChatSdkMessages(
        agent,
        messageRuntimeContext,
        registration,
        thread,
        message,
        () => "mention",
        options,
        state,
        adapter,
        chat,
        lockTracker,
        messageContext,
        maximumInvocationDeadline,
      )
      return
    }
    await handleChatSdkMessages(
      agent,
      messageRuntimeContext,
      registration,
      thread,
      message,
      () => "mention",
      options,
      state,
      adapter,
      chat,
      lockTracker,
      messageContext,
      maximumInvocationDeadline,
    )
  })
  chat.onSubscribedMessage(async (chatThread, message, messageContext) => {
    await claimChatMessageMentions(state.state, state.keyPrefix, adapterName, adapter, message, messageContext)
    const thread = recorder ? recordTranscriptsOfThread(chatThread, recorder, message.userKey ?? null) : chatThread
    await recorder?.inbound(thread, message, messageContext)
    return handleChatSdkMessages(
      agent,
      await deliveryContext(),
      registration,
      thread,
      message,
      (queuedMessage) => serialMessageDeliveryKind(thread, queuedMessage, options),
      options,
      state,
      adapter,
      chat,
      lockTracker,
      messageContext,
      maximumInvocationDeadline,
    )
  })
  // An edit that adds the first mention of the Agent starts work like a new mention. Teams sends no previous
  // version, so the mention claim tells whether an earlier version already mentioned the Agent.
  chat.onMessageUpdated(async (chatThread, message, previousMessage) => {
    const starts =
      !chatThread.isDM &&
      message.isMention === true &&
      previousMessage?.isMention !== true &&
      (await claimChatMessageMention(state.state, state.keyPrefix, adapterName, adapter, chatThread.id, message.id))
    if (!starts) {
      const delivery = await resolveDelivery?.()
      if (delivery) {
        delivery.claimed = true
        const reason = chatThread.isDM ? "edit-in-direct-message" : message.isMention === true ? "edit-already-mentioned" : "edit-without-mention"
        await recordChannelDeliveryEvidence(delivery, { reason, type: "rejected" })
      }
      return
    }
    // The original message already holds Chat's dedupe key.
    await chat.processMessage(adapter, chatThread.id, message, { deduplicate: false })
  })
  // Chat calls an unfiltered message handler for a message that does not mention the Agent, in a thread it does not
  // follow. Record why that message started no work.
  chat.onNewMessage(async (thread, message, messageContext) => handleChatSdkMessages(
    agent, await deliveryContext(), registration, thread, message, () => undefined,
    options, state, adapter, chat, lockTracker, messageContext, maximumInvocationDeadline,
  ))

  return chat
}

/** Claims the mentioned messages of a delivery, including the ones Chat batched into it. */
async function claimChatMessageMentions(
  state: StateAdapter,
  keyPrefix: string,
  adapterName: string,
  adapter: Adapter,
  message: ChatSdkMessage,
  messageContext?: MessageContext,
): Promise<void> {
  for (const entry of [...(messageContext?.skipped ?? []), message]) {
    if (entry.isMention) await claimChatMessageMention(state, keyPrefix, adapterName, adapter, entry.threadId, entry.id)
  }
}

/** Records the first mention of a message. Returns false when an earlier version already mentioned the Agent. */
async function claimChatMessageMention(
  state: StateAdapter,
  keyPrefix: string,
  adapterName: string,
  adapter: Adapter,
  threadId: string,
  messageId: string,
): Promise<boolean> {
  if (!messageId) return false
  const key = `${keyPrefix}mentioned:${adapterName}:${adapter.channelIdFromThreadId(threadId)}:${messageId}`
  return await state.setIfNotExists(key, true, chatMessageMentionRetentionMs)
}

const chatMessageMentionRetentionMs = 30 * 24 * 60 * 60 * 1000

function historyBytesToBase64(data: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < data.length; offset += 0x8000) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

const channelHistoryAttachmentMaxBytes = 25 * 1024 * 1024
const channelHistoryArchiveMaxBytes = 35 * 1024 * 1024

function channelHistoryAttachmentBytes(value: unknown): Uint8Array | undefined {
  let bytes: Uint8Array
  const prototype = Object.getPrototypeOf(Uint8Array.prototype)
  if (isUint8ArrayValue(value)) {
    // Native accessors read the typed-array slots, ignoring shadowing own properties.
    bytes = new Uint8Array(
      Object.getOwnPropertyDescriptor(prototype, "buffer")!.get!.call(value),
      Object.getOwnPropertyDescriptor(prototype, "byteOffset")!.get!.call(value),
      Object.getOwnPropertyDescriptor(prototype, "byteLength")!.get!.call(value),
    )
  } else {
    try {
      // The native getter checks the ArrayBuffer brand across JavaScript realms.
      Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!.call(value)
      // SAFETY: The native getter above accepts only genuine ArrayBuffer values.
      bytes = new Uint8Array(value as ArrayBuffer)
    } catch {
      return undefined
    }
  }
  return bytes.byteLength <= channelHistoryAttachmentMaxBytes ? bytes : undefined
}

async function boundedChannelHistoryOperation(operation: () => unknown | Promise<unknown>, signal: AbortSignal): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const abort = () => settle(reject, signal.reason)
    const timeout = setTimeout(() => settle(reject, new DOMException("Attachment read timed out.", "TimeoutError")), 30_000)
    const settle = (callback: (value: unknown) => void, value: unknown) => {
      clearTimeout(timeout)
      signal.removeEventListener("abort", abort)
      callback(value)
    }
    if (signal.aborted) {
      settle(reject, signal.reason)
      return
    }
    signal.addEventListener("abort", abort, { once: true })
    Promise.resolve()
      .then(operation)
      .then(
        (value) => settle(resolve, value),
        (error) => settle(reject, error),
      )
  })
}

function channelHistoryStringByteLength(value: string, mediaType: string): number | undefined {
  const dataUrl = /^data:([^,]*?),(.*)$/is.exec(value)
  const encoded = dataUrl?.[2] ?? value
  const base64 = dataUrl ? dataUrl[1]!.split(";").some((parameter) => parameter.toLowerCase() === "base64") : !isTextAttachmentDataMediaType(mediaType)
  if (base64) {
    let length = 0
    let padding = 0
    for (const character of encoded) {
      if (/\s/.test(character)) continue
      length++
      padding = character === "=" ? padding + 1 : 0
    }
    return Math.max(0, Math.floor((length * 3) / 4) - Math.min(padding, 2))
  }
  let bytes = 0
  for (let index = 0; index < encoded.length; ) {
    if (dataUrl && encoded[index] === "%") {
      if (!/^[\da-f]{2}$/i.test(encoded.slice(index + 1, index + 3))) return
      bytes++
      index += 3
      continue
    }
    const codePoint = encoded.codePointAt(index)!
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    index += codePoint > 0xffff ? 2 : 1
  }
  return bytes
}

function isTextAttachmentDataMediaType(mediaType: string): boolean {
  const normalized = mediaType.split(";", 1)[0]!.trim().toLowerCase()
  return (
    normalized.startsWith("text/") ||
    normalized === "application/json" ||
    normalized === "application/xml" ||
    normalized.endsWith("+json") ||
    normalized.endsWith("+xml")
  )
}

async function channelHistoryAttachment(
  attachment: Attachment,
  adapter: Adapter,
  budget: { remaining: number },
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const unavailable = (resolved: Attachment = attachment) =>
    objectWithoutUndefined({
      fetchMetadata: resolved.fetchMetadata,
      height: resolved.height,
      mimeType: resolved.mimeType,
      name: resolved.name,
      size: resolved.size,
      type: resolved.type,
      unavailable: true,
      url: resolved.url,
      width: resolved.width,
    })
  if (budget.remaining <= 0) return unavailable()
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const rehydrate = (adapter as Adapter & { rehydrateAttachment?: (attachment: Attachment) => Attachment }).rehydrateAttachment
  let resolved = attachment
  try {
    if (rehydrate && !attachment.fetchData) resolved = rehydrate.call(adapter, attachment)
  } catch {
    return unavailable()
  }
  const maxBytes = Math.min(channelHistoryAttachmentMaxBytes, budget.remaining)
  let data: unknown = typeof resolved.size === "number" && resolved.size > maxBytes ? undefined : resolved.data
  if (isAttachmentBlob(data)) {
    const blob = isAttachmentBlob(data) ? data : undefined
    if (blob && blob.size <= maxBytes) {
      try {
        // SAFETY: The helper binds the native arrayBuffer method to a branded Blob.
        data = new Uint8Array(await boundedChannelHistoryOperation(() => blob.arrayBuffer(), signal) as ArrayBuffer)
      } catch {
        data = undefined
      }
    } else data = undefined
  }
  const boundedLazySize = typeof resolved.size === "number" && Number.isFinite(resolved.size) && resolved.size >= 0 && resolved.size <= maxBytes
  if (!data && resolved.fetchData && boundedLazySize) {
    try {
      data = await boundedChannelHistoryOperation(() => resolved.fetchData!(), signal)
    } catch {}
  }
  if (isAttachmentBlob(data)) {
    const blob = isAttachmentBlob(data) ? data : undefined
    if (blob && blob.size <= maxBytes) {
      try {
        // SAFETY: The helper binds the native arrayBuffer method to a branded Blob.
        data = new Uint8Array(await boundedChannelHistoryOperation(() => blob.arrayBuffer(), signal) as ArrayBuffer)
      } catch {
        data = undefined
      }
    } else data = undefined
  }
  let bytes: Uint8Array | undefined
  try {
    if (typeof data === "string") {
      const mediaType = resolved.mimeType || "application/octet-stream"
      const byteLength = channelHistoryStringByteLength(data, mediaType)
      bytes = byteLength !== undefined && byteLength <= maxBytes ? attachmentStringBytes(data, mediaType) : undefined
    } else bytes = channelHistoryAttachmentBytes(data)
  } catch {}
  const boundedBytes = bytes && bytes.byteLength <= maxBytes ? bytes : undefined
  if (boundedBytes) budget.remaining -= boundedBytes.byteLength
  return objectWithoutUndefined({
    data: boundedBytes ? historyBytesToBase64(boundedBytes) : undefined,
    fetchMetadata: resolved.fetchMetadata,
    height: resolved.height,
    mimeType: resolved.mimeType,
    name: resolved.name,
    size: resolved.size,
    type: resolved.type,
    unavailable: !boundedBytes || undefined,
    url: boundedBytes ? undefined : resolved.url,
    width: resolved.width,
  })
}

function boundedJsonByteLength(value: unknown, maxBytes: number, seen = new Set<object>()): number | undefined {
  if (value === null) return 4
  if (typeof value === "boolean") return value ? 4 : 5
  if (typeof value === "number") return Number.isFinite(value) ? String(value).length : 4
  if (typeof value === "string") {
    let bytes = 2
    for (let index = 0; index < value.length; ) {
      const codePoint = value.codePointAt(index)!
      bytes +=
        codePoint === 0x22 || codePoint === 0x5c
          ? 2
          : codePoint >= 0xd800 && codePoint <= 0xdfff
            ? 6
            : codePoint <= 0x1f
              ? 6
              : codePoint <= 0x7f
                ? 1
                : codePoint <= 0x7ff
                  ? 2
                  : codePoint <= 0xffff
                    ? 3
                    : 4
      if (bytes > maxBytes) return
      index += codePoint > 0xffff ? 2 : 1
    }
    return bytes
  }
  if (typeof value !== "object" || value === null || seen.has(value)) return
  seen.add(value)
  let bytes = Array.isArray(value) ? 2 : 2
  const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item] as const) : Object.entries(value)
  for (let index = 0; index < entries.length; index++) {
    const [key, item] = entries[index]!
    const itemBytes = boundedJsonByteLength(item, maxBytes - bytes, seen)
    if (itemBytes === undefined) return
    bytes += itemBytes + (index ? 1 : 0)
    if (!Array.isArray(value)) {
      const keyBytes = boundedJsonByteLength(key, maxBytes - bytes, seen)
      if (keyBytes === undefined) return
      bytes += keyBytes + 1
    }
    if (bytes > maxBytes) return
  }
  seen.delete(value)
  return bytes
}

function boundedUtf8ByteLength(value: string, maxBytes: number): number | undefined {
  let bytes = 0
  for (let index = 0; index < value.length; ) {
    const codePoint = value.codePointAt(index)!
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (bytes > maxBytes) return
    index += codePoint > 0xffff ? 2 : 1
  }
  return bytes
}

async function channelHistoryMessage(
  message: ChatSdkMessage,
  adapter: Adapter,
  budget: { remaining: number },
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const attachments: Record<string, unknown>[] = []
  for (const attachment of message.attachments) {
    attachments.push(await channelHistoryAttachment(attachment, adapter, budget, signal))
  }
  return objectWithoutUndefined({
    attachments,
    author: message.author,
    deleted: isRuntimeRecord(message) && message.deleted === true ? true : undefined,
    formatted: message.formatted,
    id: message.id,
    isMention: message.isMention,
    links: message.links,
    metadata: objectWithoutUndefined({
      dateSent: message.metadata.dateSent.toISOString(),
      deleted: isRuntimeRecord(message.metadata) && message.metadata.deleted === true ? true : undefined,
      edited: message.metadata.edited,
      editedAt: isoDate(message.metadata.editedAt),
    }),
    replyTo: message.replyTo ? await channelHistoryMessage(message.replyTo, adapter, budget, signal) : undefined,
    text: message.text,
    threadId: message.threadId,
  })
}

function channelHistoryQuery(value: unknown): value is AgentChannelHistoryQuery {
  return typeof value === "object" && value !== null && Object.values(value).every(entry => entry === undefined
    || typeof entry === "string"
    || (Array.isArray(entry) && entry.every(item => typeof item === "string")))
}

function channelHistoryInvocationText(record: { observations: readonly { name: string, attributes?: Record<string, unknown> }[] }): string | undefined {
  const finish = record.observations.findLast(observation => observation.name === "agent.invocation.finish")
  return typeof finish?.attributes?.["result.text"] === "string" ? finish.attributes["result.text"] : undefined
}

function channelHistoryInvocationDeliveries(
  record: { observations: readonly { name: string, attributes?: Record<string, unknown> }[] },
): Array<{ channel: string, text: string }> {
  return record.observations.flatMap(observation => {
    if (observation.name !== "agent.channel.delivery.effect" || observation.attributes?.["channel.effect.kind"] !== "reply") return []
    const text = observation.attributes?.["channel.effect.content"]
    if (typeof text !== "string" || !text) return []
    const channel = typeof observation.attributes?.["channel.effect.channel"] === "string"
      ? observation.attributes["channel.effect.channel"]
      : "unknown"
    return [{ channel, text }]
  })
}

interface ChannelHistoryInvocationEntry {
  thread?: string
  invocation: Record<string, unknown>
}

async function channelHistoryInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  channel: string,
  history: AgentChannelHistory,
  keys: ReadonlySet<string>,
  agentName?: string,
): Promise<Map<string, ChannelHistoryInvocationEntry[]>> {
  const result = new Map<string, ChannelHistoryInvocationEntry[]>()
  if (!agent.invocations || !keys.size) return result
  let cursor: string | undefined
  do {
    const page = await agent.invocations.list({ ...(agentName ? { agentName } : {}), ...(cursor ? { cursor } : {}), limit: 1000 })
    for (const summary of page.invocations) {
      if (summary.channelId !== channel) continue
      const annotatedKey = summary.annotations?.["vitehub.channel.key"]
      // A declared key remains authoritative. Only legacy records use the recovery hook.
      if (annotatedKey !== undefined ? typeof annotatedKey !== "string" || !keys.has(annotatedKey) : !history.invocationItem) continue
      const record = await agent.invocations.get(summary.id)
      if (!record) continue
      let key = annotatedKey
      let thread = summary.annotations?.["vitehub.channel.thread"]
      if (annotatedKey === undefined && history.invocationItem) {
        try {
          const item = await history.invocationItem(record)
          if (item === undefined) continue
          key = history.key(item)
          thread = history.thread?.(item)
        }
        catch { continue }
      }
      if (typeof key !== "string" || !key.trim() || !keys.has(key)) continue
      const start = record.observations.find(observation => observation.name === "agent.invocation.start")
      const dryRun = start?.attributes?.["input.hasDryRun"] === true
      const label = typeof record.annotations?.triggeredBy === "string" && record.annotations.triggeredBy.trim() ? record.annotations.triggeredBy : null
      const entries = result.get(key) || []
      entries.push({
        ...(typeof thread === "string" && thread.trim() ? { thread } : {}),
        invocation: {
          id: record.id,
          status: record.status,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          dryRun,
          label,
          deliveries: channelHistoryInvocationDeliveries(record),
          ...(channelHistoryInvocationText(record) !== undefined ? { text: channelHistoryInvocationText(record) } : {}),
        },
      })
      result.set(key, entries)
    }
    cursor = page.cursor
  } while (cursor)
  return result
}

async function createCollectionChannelHistoryResponse(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  channelId: string,
  history: AgentChannelHistory,
  request: Request,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => undefined)
  if (!isRuntimeRecord(body) || (body.cursor !== undefined && (typeof body.cursor !== "string" || !body.cursor)) || (body.threadId !== undefined && (typeof body.threadId !== "string" || !body.threadId.trim())) || (body.invocations !== undefined && typeof body.invocations !== "boolean") || (body.query !== undefined && !channelHistoryQuery(body.query))) {
    return createBadRequest("Channel history export request is invalid.")
  }
  const rawQuery = body.query || {}
  let query: object
  try {
    query = await history.collection.parseQuery(rawQuery)
  }
  catch (error) {
    return createJsonErrorResponse(400, error instanceof Error ? error.message : "Channel history query is invalid.")
  }
  if (body.threadId && !history.thread) return createJsonErrorResponse(400, "Channel history export does not support --thread for this Channel.")
  const threadId = typeof body.threadId === "string" ? body.threadId.trim() : undefined
  const items: Array<Record<string, unknown>> = []
  let page: { items: unknown[], nextCursor: string | null }
  try {
    page = await history.collection.page({ ...(typeof body.cursor === "string" ? { cursor: body.cursor } : {}), query, signal: request.signal })
  }
  catch (error) {
    return createJsonErrorResponse(400, error instanceof Error ? error.message : "Channel history export failed.")
  }
  for (const item of page.items) {
    let key = ""
    let thread: string | undefined
    try {
      const value = history.key(item)
      if (typeof value === "string") key = value
    }
    catch {}
    if (history.thread) {
      try {
        const value = history.thread(item)
        if (typeof value === "string") thread = value
      }
      catch {}
    }
    if (threadId && thread !== threadId) continue
    items.push({ key, ...(thread !== undefined ? { thread } : {}), item })
  }
  if (body.invocations === true) {
    const keys = new Set(items.flatMap(item => typeof item.key === "string" && item.key ? [item.key] : []))
    const joined = await channelHistoryInvocations(agent, channelId, history, keys, routeAgentInvocationName(agent, context.agentIdentity))
    for (const item of items) {
      item.invocations = (typeof item.key === "string" ? joined.get(item.key) || [] : [])
        .filter(entry => entry.thread === undefined || item.thread === undefined || entry.thread === item.thread)
        .map(entry => entry.invocation)
    }
  }
  const responseBody = {
    agent: context.agentIdentity?.name || "agent",
    channel: channelId,
    exportedAt: new Date().toISOString(),
    query: rawQuery,
    items,
    nextCursor: page.nextCursor,
  }
  const serialized = JSON.stringify(responseBody)
  if (boundedUtf8ByteLength(serialized, channelHistoryArchiveMaxBytes) === undefined) {
    return createJsonErrorResponse(400, "Channel history archive exceeds the 35 MiB response limit.")
  }
  return new Response(serialized, { headers: { "cache-control": "no-store", "content-type": "application/json" } })
}

export interface AgentChannelRetention {
  /** True when the Channel keeps transcripts in durable Agent State, so history outlives the provider window. */
  durable: boolean
  /** The provider thread cache keeps this many messages per thread. */
  maxMessages: number
  transcripts: boolean
  /** The provider thread cache keeps messages this long, in milliseconds. */
  ttlMs: number
}

export interface AgentChannelInfo {
  /** `false` for a Channel with its own history collection, which has no per-thread conversation. */
  conversations: boolean
  id: string
  /** The origin that the Channel's Invocations record, for a chat Channel the name of its adapter. */
  origin: string
  provider: string
  retention: AgentChannelRetention
  /** True when the Channel runs on the simulated chat of `agent.channels.simulate`, not on its provider. */
  simulated: boolean
  /** The path of the chat page of a simulated Channel, which is its webhook route. Only when the Channel is simulated. */
  simulator?: string
}

/** A thread that the Invocation journal knows. */
export interface AgentChannelThread {
  /** The ids of the people who started its Invocations. Read only when asked for. */
  invokerIds: string[]
  invocationCount: number
  labels: string[]
  lastActivity: string
  thread: string
  title?: string
}

export interface AgentChannelConversation {
  agent: string
  channel: string
  messages: ChannelConversationMessage[]
  /** The ids of the people in the thread: the authors, the transcript keys, and the starters of its Invocations. */
  participants: string[]
  provider: string
  retention: AgentChannelRetention
  /** True when the Channel runs on the simulated chat of `agent.channels.simulate`, not on its provider. */
  simulated: boolean
  threadId: string
  /** True when the transcript limit cut the oldest messages. */
  truncated: boolean
}

/** The most transcript entries that the reader takes for one person. */
const channelTranscriptReadLimit = 500

function channelRetention(chatOptions: AgentChatOptions | undefined, state: StateAdapter): AgentChannelRetention {
  const configuredHistory = isRuntimeRecord(chatOptions?.threadHistory) ? chatOptions.threadHistory : {}
  const transcripts = effectiveTranscripts(chatOptions, state) !== undefined
  return {
    durable: transcripts && isDurableAgentState(state),
    maxMessages: typeof configuredHistory.maxMessages === "number" ? configuredHistory.maxMessages : 100,
    transcripts,
    ttlMs: typeof configuredHistory.ttlMs === "number" ? configuredHistory.ttlMs : 7 * 24 * 60 * 60 * 1000,
  }
}

type JournalObservations = { observations: readonly { name: string, attributes?: Record<string, unknown> }[] }

/** The text of the message that started an Invocation, without the header line that ViteHub adds for the model. */
function channelInvocationPrompt(record: JournalObservations): string | undefined {
  const start = record.observations.find(observation => observation.name === "agent.invocation.start")
  const messages = start?.attributes?.["input.messages"]
  if (!Array.isArray(messages)) return undefined
  const last = messages.findLast(message => isRuntimeRecord(message) && message.role === "user")
  if (!isRuntimeRecord(last) || !Array.isArray(last.parts)) return undefined
  const body = last.parts.flatMap(part => isRuntimeRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n")
  return stripChannelModelHeader(body).trim() || undefined
}

async function* channelJournalSummaries(agent: AgentInput<ViteAgentRouteRuntimeContext>, context: ViteAgentRouteRuntimeContext) {
  if (!agent.invocations) return
  const agentName = routeAgentInvocationName(agent, context.agentIdentity)
  let cursor: string | undefined
  do {
    const page = await agent.invocations.list({ ...(agentName ? { agentName } : {}), ...(cursor ? { cursor } : {}), limit: 1000 })
    for (const summary of page.invocations) yield summary
    cursor = page.cursor
  } while (cursor)
}

/**
 * The Invocations of one thread. A journal that cannot be read gives none: a conversation is read without it, and the
 * signed `channels history` route never fails because of it.
 */
async function channelConversationInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  origin: string,
  threadId: string,
): Promise<{ invocations: ChannelConversationInvocation[], readable: boolean }> {
  const invocations: ChannelConversationInvocation[] = []
  if (!agent.invocations) return { invocations, readable: true }
  try {
    for await (const summary of channelJournalSummaries(agent, context)) {
      // A chat Invocation records the adapter name of its Channel as its origin.
      if (summary.origin !== origin || summary.threadId !== threadId) continue
      const record = await agent.invocations.get(summary.id)
      if (!record) continue
      const start = record.observations.find(observation => observation.name === "agent.invocation.start")
      const source = start?.attributes?.["channel.delivery.source.id"]
      const invoker = start?.attributes?.["agent.invoker.id"]
      // Native effects (including Chat finish traces without a Channel name) target this Invocation's thread.
      // Independently configured channelDelivery() destinations have no `supported` evidence, even with the same name.
      const delivered = record.observations.filter(observation => observation.name === "agent.channel.delivery.effect"
        && observation.attributes?.["channel.effect.kind"] === "reply"
        && (observation.attributes["channel.effect.channel"] === undefined || observation.attributes["channel.effect.channel"] === origin)
        && observation.attributes["channel.effect.supported"] === true
        && observation.attributes["channel.effect.skipped"] === undefined
        && observation.attributes["error.message"] === undefined)
      const deliveries = channelHistoryInvocationDeliveries({ observations: delivered }).map(delivery => delivery.text)
      const finished = channelHistoryInvocationText(record)
      const prompt = channelInvocationPrompt(record)
      // The result text is only a reply when the Invocation delivered one to the thread.
      const replies = deliveries.length ? deliveries : record.status === "completed" && finished && delivered.length > 0 ? [finished] : []
      invocations.push({
        createdAt: record.createdAt,
        id: record.id,
        ...(typeof invoker === "string" && invoker ? { invokerId: invoker } : {}),
        ...(prompt ? { prompt } : {}),
        replies,
        ...(typeof source === "string" && source ? { sourceMessageId: source } : {}),
        status: record.status,
        ...(record.title ? { title: record.title } : {}),
        updatedAt: record.updatedAt,
      })
    }
  }
  catch {
    return { invocations: [], readable: false }
  }
  return { invocations, readable: true }
}

/** The threads that the journal knows for a Channel, one row each. Throws when the journal cannot be read. */
async function channelJournalThreads(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  origin: string,
  withInvokers: boolean,
): Promise<AgentChannelThread[]> {
  const threads = new Map<string, AgentChannelThread & { titleAt?: string }>()
  for await (const summary of channelJournalSummaries(agent, context)) {
    if (summary.origin !== origin || !summary.threadId) continue
    const thread = threads.get(summary.threadId) ?? { invokerIds: [], invocationCount: 0, labels: [], lastActivity: summary.updatedAt, thread: summary.threadId }
    thread.invocationCount += 1
    if (summary.updatedAt > thread.lastActivity) thread.lastActivity = summary.updatedAt
    const label = summary.annotations?.triggeredBy
    if (typeof label === "string" && label.trim() && !thread.labels.includes(label.trim())) thread.labels.push(label.trim())
    if (summary.title && (!thread.titleAt || summary.createdAt > thread.titleAt)) {
      thread.title = summary.title
      thread.titleAt = summary.createdAt
    }
    if (withInvokers) {
      const record = await agent.invocations?.get(summary.id)
      const invoker = record?.observations.find(observation => observation.name === "agent.invocation.start")?.attributes?.["agent.invoker.id"]
      if (typeof invoker === "string" && invoker && !thread.invokerIds.includes(invoker)) thread.invokerIds.push(invoker)
    }
    threads.set(summary.threadId, thread)
  }
  return [...threads.values()].map(({ titleAt: _titleAt, ...thread }) => thread)
}

function channelTranscriptEntry(value: unknown): ChannelTranscriptEntry | undefined {
  if (!isRuntimeRecord(value) || typeof value.id !== "string" || typeof value.text !== "string" || typeof value.timestamp !== "number") return undefined
  const role = value.role === "assistant" || value.role === "system" ? value.role : "user"
  return {
    id: value.id,
    ...(typeof value.platform === "string" ? { platform: value.platform } : {}),
    ...(typeof value.platformMessageId === "string" ? { platformMessageId: value.platformMessageId } : {}),
    role,
    text: value.text,
    threadId: typeof value.threadId === "string" ? value.threadId : "",
    timestamp: value.timestamp,
    ...(typeof value.userKey === "string" ? { userKey: value.userKey } : {}),
  }
}

type UserHistory = { list: (query: Record<string, unknown>) => Promise<unknown[]> }

/**
 * Read one thread of a chat Channel as a stitched conversation: the provider messages (with attachment data within
 * `attachmentBytes`), the durable transcripts of the people in the thread, and the Invocations that answered.
 *
 * With `requireKnown`, the thread must be one that the Channel knows: an Invocation of the Agent and Channel started in
 * it, or a transcript holds it. Any other thread is refused before the provider is asked, so the bot token cannot be
 * used to read a chat that the Agent never joined.
 */
async function readChannelConversation(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  options: AgentChannelWebhookRouteOptions,
  input: { attachmentBytes: number, requireKnown: boolean, signal: AbortSignal, threadId: string },
): Promise<AgentChannelConversation> {
  const baseChatOptions = getAgentChatOptions(agent)
  const adapters = await resolveChatAdapters(baseChatOptions, context)
  const adapterName = resolveChatAdapterName(adapters, registration)
  const adapter = adapterName ? adapters[adapterName] : undefined
  if (!adapter) throw agentDiagnostics.AGENT_CHANNELS_ADAPTER_MISSING()
  const chatOptions = getChannelChatOptions(agent, registration.channelId, baseChatOptions)
  const state = await resolveChatState(chatOptions, context, registration, options)
  try {
    await state.state.connect()
  }
  catch (error) {
    throw agentDiagnostics.AGENT_CHANNELS_HOST_UNAVAILABLE({ detail: error instanceof Error ? error.message : String(error), read: "state", cause: error })
  }
  const chat = await createChannelChat(agent, context, registration, adapterName!, adapter, chatOptions, options, undefined, state)
  const retention = channelRetention(chatOptions, state.state)
  // SAFETY: Chat SDK exposes the history API on every instance; its `user` member throws when transcripts are off.
  const userHistory = (): UserHistory | undefined => retention.transcripts ? (chat as unknown as { history?: { user?: UserHistory } }).history?.user : undefined
  const identity = chatOptions?.identity
  const telegram = adapter.name === "telegram" || registration.provider === "telegram"
  // In a Telegram direct message the chat is the person, so their transcript is found without the provider window.
  const directKeys = (): string[] => {
    const chatPart = input.threadId.split(":")[1]
    return !identity && telegram && chatPart && adapter.isDM?.(input.threadId) !== false ? [`${adapterName}:${chatPart}`] : []
  }
  const keys = new Set<string>(directKeys())
  if (retention.transcripts) {
    try {
      const participants = await state.state.getList<unknown>(channelTranscriptParticipantsKey(state.titleKeyPrefix, input.threadId))
      for (const key of participants) if (typeof key === "string" && key) keys.add(key)
    }
    catch (error) {
      throw agentDiagnostics.AGENT_CHANNELS_HOST_UNAVAILABLE({ detail: error instanceof Error ? error.message : String(error), read: "participants", cause: error })
    }
  }
  const readTranscripts = async (keys: Iterable<string>, limit: number) => {
    const entries: ChannelTranscriptEntry[] = []
    let truncated = false
    const history = userHistory()
    if (!history) return { entries, truncated }
    for (const userKey of keys) {
      let listed: unknown[]
      try {
        listed = await history.list({ limit, threadId: input.threadId, userKey })
      }
      catch (error) {
        throw agentDiagnostics.AGENT_CHANNELS_HOST_UNAVAILABLE({ detail: error instanceof Error ? error.message : String(error), read: "transcripts", cause: error })
      }
      if (listed.length >= limit) truncated = true
      for (const entry of listed) {
        const parsed = channelTranscriptEntry(entry)
        if (parsed) {
          const key = parsed.userKey ?? userKey
          // The default identity is `${adapterName}:${author.userId}`. Custom resolvers establish no such equivalence.
          const userId = !identity && key.startsWith(`${adapterName}:`) ? key.slice(adapterName!.length + 1) : undefined
          entries.push({ ...parsed, ...(userId ? { userId } : {}), userKey: key })
        }
      }
    }
    return { entries, truncated }
  }
  const origin = chatRegistrationOrigin(registration)
  const journal = await channelConversationInvocations(agent, context, origin, input.threadId)
  if (input.requireKnown && !journal.invocations.length) {
    let admitted = adapter.isDM?.(input.threadId) === true
    if (!admitted && retention.transcripts) {
      try {
        admitted = await state.state.get(channelTranscriptAdmissionKey(state.titleKeyPrefix, input.threadId)) === true
      }
      catch (error) {
        throw agentDiagnostics.AGENT_CHANNELS_HOST_UNAVAILABLE({ detail: error instanceof Error ? error.message : String(error), read: "admission", cause: error })
      }
    }
    const known = admitted && (await readTranscripts(keys, 1)).entries.length > 0
    if (!known) throw agentDiagnostics.AGENT_CHANNELS_THREAD_UNKNOWN({ thread: JSON.stringify(input.threadId) })
  }
  const messages: Record<string, unknown>[] = []
  const chatMessages: ChatSdkMessage[] = []
  const attachmentBudget = { remaining: input.attachmentBytes }
  let archiveBytes = 0
  let completed = false
  let iterator: AsyncIterator<ChatSdkMessage> | undefined
  try {
    const historyIterator = chat.thread(input.threadId).allMessages[Symbol.asyncIterator]()
    iterator = historyIterator
    while (true) {
      const next = await boundedChannelHistoryOperation(() => historyIterator.next(), input.signal)
      if (!next || typeof next !== "object" || !("done" in next)) throw agentDiagnostics.AGENT_R0837({ message: "Channel history provider returned an invalid result." })
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      const result = next as IteratorResult<ChatSdkMessage>
      if (result.done) {
        completed = true
        break
      }
      const message = result.value
      const archivedMessage = await channelHistoryMessage(message, adapter, attachmentBudget, input.signal)
      const messageBytes = boundedJsonByteLength(archivedMessage, channelHistoryArchiveMaxBytes - archiveBytes)
      if (messageBytes === undefined) throw agentDiagnostics.AGENT_CHANNELS_EXPORT_TOO_LARGE({ archive: "history" })
      archiveBytes += messageBytes
      messages.push(archivedMessage)
      chatMessages.push(message)
      if (input.signal.aborted) break
    }
  } finally {
    if (!completed && iterator?.return) {
      try {
        await boundedChannelHistoryOperation(() => iterator!.return!(), AbortSignal.timeout(30_000))
      } catch {}
    }
  }
  if (retention.transcripts) {
    for (const message of chatMessages) {
      const author: unknown = message.author
      if (!isRuntimeRecord(author) || author.isBot === true || author.isMe === true) continue
      try {
        const key = identity ? await identity({ adapter: adapterName!, author: author as never, message: message as never }) : typeof author.userId === "string" ? `${adapterName}:${author.userId}` : null
        if (typeof key === "string" && key) keys.add(key)
      }
      catch {}
    }
  }
  const transcripts = await readTranscripts(keys, channelTranscriptReadLimit)
  const stitched = stitchChannelConversation({ invocations: journal.invocations, provider: messages, threadId: input.threadId, transcripts: transcripts.entries })
  const participants = new Set<string>([...channelConversationPeople(stitched), ...journal.invocations.flatMap(invocation => invocation.invokerId ? [invocation.invokerId] : [])])
  // The durable index locates transcripts; only retained entries establish their owners' access.
  for (const entry of transcripts.entries) {
    if (entry.userKey) participants.add(entry.userKey)
    if (entry.userId) participants.add(entry.userId)
  }
  return {
    agent: context.agentIdentity?.name || "agent",
    channel: registration.channelId || registration.id || registration.provider,
    messages: stitched,
    participants: [...participants],
    provider: registration.provider,
    retention,
    simulated: isSimulatedChatAdapter(adapter),
    threadId: input.threadId,
    truncated: transcripts.truncated,
  }
}

async function createChannelHistoryResponse(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  options: AgentChannelWebhookRouteOptions,
  request: Request,
): Promise<Response> {
  const channelId = registration.channelId || registration.id || registration.provider
  const channel = agentChannelOptions(agent)[channelId]
  if (channel?.history) return createCollectionChannelHistoryResponse(agent, context, channelId, channel.history, request)
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const body = (await request.json().catch(() => undefined)) as { threadId?: unknown } | undefined
  if (!body || typeof body.threadId !== "string" || !body.threadId.trim()) {
    return createBadRequest("Channel history export requires threadId.")
  }
  let conversation: AgentChannelConversation
  try {
    // The caller holds the webhook secret, so the thread need not be one that the journal knows.
    conversation = await readChannelConversation(agent, context, registration, options, {
      attachmentBytes: channelHistoryAttachmentMaxBytes,
      requireKnown: false,
      signal: request.signal,
      threadId: body.threadId.trim(),
    })
  } catch (error) {
    if (isRuntimeDiagnostic(error) && error.code === "AGENT_CHANNELS_ADAPTER_MISSING") return createJsonErrorResponse(500, error.message)
    return createJsonErrorResponse(400, error instanceof Error ? error.message : "Channel history export failed.")
  }
  const serialized = JSON.stringify(channelConversationArchive(conversation))
  if (boundedUtf8ByteLength(serialized, channelHistoryArchiveMaxBytes) === undefined) {
    return createJsonErrorResponse(400, "Channel history archive exceeds the 35 MiB response limit.")
  }
  return new Response(serialized, { headers: { "content-type": "application/json" } })
}

async function createChatWebhookHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  adapterName: string,
  adapter: Adapter,
  options: AgentChatOptions | undefined,
  handlerOptions: AgentChannelWebhookRouteOptions,
  maximumInvocationDeadline?: number,
  state?: { state: StateAdapter; titleKeyPrefix: string },
  resolveDelivery?: () => Promise<AgentChannelDeliveryTracker>,
  beforeEnqueue?: (enqueue: boolean) => Promise<string | undefined>,
): Promise<(request: Request, webhookOptions: WebhookOptions) => Promise<Response>> {
  const chat = await createChannelChat(
    agent,
    context,
    registration,
    adapterName,
    adapter,
    options,
    handlerOptions,
    maximumInvocationDeadline,
    state,
    resolveDelivery,
    beforeEnqueue,
  )
  const handler = chat.webhooks[adapterName]
  if (!handler) {
    throw agentDiagnostics.AGENT_R0839({ message: `[vitehub] Chat adapter "${adapterName}" did not expose a webhook handler.` })
  }
  return handler
}

export type AgentChannelChatRouteBody = {
  id?: string
  invoker?: unknown
  invokerProfileId?: unknown
  messageId?: string
  meta?: unknown
  messages?: unknown
  run?: unknown
  session?: unknown
  submissionId?: string
  timeout?: unknown
  trigger?: string
  triggerHistory?: AgentChatMessageTriggerInput["triggerHistory"]
  user?: unknown
}

function createHttpChatRunMetadata(
  agentName: string,
  body: AgentChannelChatRouteBody,
  messages: UIMessage[],
  options: Pick<AgentChannelChatRouteHandlerOptions, "channelId" | "origin"> = {},
): AgentRunMetadata {
  const chatId = optionalBodyString(body.id, "id") || "default"
  const messageId = optionalBodyString(body.messageId, "messageId") || messages.at(-1)?.id || randomToken()
  const channelId = options.channelId || `http:${agentName}`
  const origin = options.origin || "http"
  return {
    channelId,
    messageId,
    origin,
    runId: globalThis.crypto?.randomUUID?.() || `${origin}-run-${randomToken()}`,
    threadId: `${channelId}:${chatId}`,
  }
}

function parseAgentChannelChatRouteBody(raw: string): { body: AgentChannelChatRouteBody; rawBody: string } {
  if (!raw.trim()) throw createRouteBodyError("Missing agent chat payload.")
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRuntimeRecord(parsed) || Array.isArray(parsed)) throw createRouteBodyError("Agent chat payload must be a JSON object.")
    // SAFETY: every named field is optional and consumers validate the string fields before use.
    const body = parsed as AgentChannelChatRouteBody
    return { body, rawBody: raw }
  } catch (error) {
    if (error instanceof Error && "statusCode" in error) throw error
    throw createRouteBodyError("Malformed agent chat payload.")
  }
}

function optionalBodyRecord(value: unknown, label: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (!isRuntimeRecord(value)) throw createRouteBodyError(`${label} must be an object when provided.`)
  return { ...value }
}

function optionalBodyString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw createRouteBodyError(`${label} must be a string when provided.`)
  const trimmed = value.trim()
  return trimmed || undefined
}

function requireChatSubmissionId(value: unknown): string {
  const id = optionalBodyString(value, "submissionId")
  if (!id) throw withHttpStatus(agentDiagnostics.AGENT_RESUMABLE_CHAT_SUBMISSION_ID_MISSING(), 400)
  if (!/^[!-~]+$/.test(id)) throw createRouteBodyError("submissionId must contain only visible ASCII characters without spaces.")
  return id
}

function validateAgentChannelChatRouteBody(body: AgentChannelChatRouteBody): AgentChannelChatRouteBody & { messages: UIMessage[] } {
  optionalBodyString(body.id, "id")
  optionalBodyString(body.messageId, "messageId")
  optionalBodyString(body.trigger, "trigger")
  if (!Array.isArray(body.messages)) {
    throw createRouteBodyError("Agent chat payload requires a messages array.")
  }
  if (!body.messages.length) {
    throw createRouteBodyError("Agent chat payload requires at least one message.")
  }
  for (const [index, message] of body.messages.entries()) {
    if (!isRuntimeRecord(message) || Array.isArray(message)) {
      throw createRouteBodyError(`Agent chat payload message ${index + 1} must be an object.`)
    }
    if (message.role !== "user" && message.role !== "assistant") {
      throw createRouteBodyError(`Agent chat payload message ${index + 1} role must be "user" or "assistant".`)
    }
  }
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  return body as AgentChannelChatRouteBody & { messages: UIMessage[] }
}

async function parseAgentChannelChatRouteAdmissionBody<TBody extends AgentChannelChatRouteBody>(
  body: AgentChannelChatRouteBody,
  schema: AgentChannelChatRouteStandardSchemaV1<TBody> | undefined,
): Promise<TBody> {
  const validatedBody = validateAgentChannelChatRouteBody(body)
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  if (!schema) return validatedBody as TBody
  try {
    return await parseStandardSchema(schema, validatedBody, "agent chat route body")
  } catch (error) {
    throw createRouteBodyError(error instanceof Error ? error.message : "Invalid agent chat route body.")
  }
}

function agentChannelChatRouteInput(
  body: AgentChannelChatRouteBody,
  agentName: string,
  allowTrustedInput = false,
  options: Pick<AgentChannelChatRouteHandlerOptions, "channelId" | "origin"> = {},
): AgentChatMessageTriggerInput {
  const { messages } = validateAgentChannelChatRouteBody(body)
  if (
    !allowTrustedInput &&
    ("invoker" in body || "invokerProfileId" in body || "meta" in body || "run" in body || "session" in body || "timeout" in body || "user" in body)
  ) {
    throw createRouteBodyError("Agent chat route identity must be derived server-side with defineAgent({ invoker }).")
  }
  return {
    messages,
    run: createHttpChatRunMetadata(agentName, body, messages, options),
    ...(body.triggerHistory !== undefined ? { triggerHistory: body.triggerHistory } : {}),
  }
}

function trustAgentChannelChatRouteInput(
  body: AgentChannelChatRouteBody,
  options: AgentChannelChatRouteInputOptions | undefined,
): AgentChannelChatRouteInputPatch | undefined {
  if (!options?.trust?.length) return undefined
  const patch: AgentChannelChatRouteInputPatch = {}
  for (const field of options.trust) {
    if (field === "meta" && body.meta !== undefined) patch.meta = optionalBodyRecord(body.meta, "meta")
    else if (field === "session" && body.session !== undefined)
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      patch.session = optionalBodyRecord(body.session, "session") as AgentChatMessageTriggerInput["session"]
    else if (field === "timeout" && typeof body.timeout === "number" && Number.isFinite(body.timeout) && body.timeout > 0) patch.timeout = body.timeout
    else if (field === "user" && body.user !== undefined) patch.user = optionalBodyRecord(body.user, "user")
  }
  return Object.keys(patch).length ? patch : undefined
}

function mergeAgentChannelChatRouteInput(
  input: AgentChatMessageTriggerInput,
  patch: AgentChannelChatRouteInputPatch | undefined | void,
): AgentChatMessageTriggerInput {
  if (patch === undefined) return input
  if (!isRuntimeRecord(patch)) throw createRouteBodyError("Agent chat route input mapper must return an object.")
  const { run, session, ...rest } = patch
  return {
    ...input,
    ...rest,
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    ...(run ? { run: { ...input.run, ...run } as AgentRunMetadata } : {}),
    ...(session ? { session: { ...input.session, ...session } } : {}),
  }
}

/** The `errorText` of an AI SDK UI message `error` part. */
function uiMessageErrorText(part: unknown): string | undefined {
  if (!isRuntimeRecord(part) || part.type !== "error") return
  return typeof part.errorText === "string" ? part.errorText : "Agent stream failed."
}

async function toAgentChatFetchResponse(result: unknown, delivery: AgentChannelDeliveryTracker, runId?: string): Promise<Response> {
  const response = result instanceof Response || isResponseLike(result) ? result : undefined
  if (response && !isUIMessageStreamResponse(response)) return await observeChannelDeliveryResponse(response, delivery, runId)
  // Encode the parts again. The encoder ends a failed stream with an error frame and `[DONE]`, so the response ends.
  const headers = new Headers(response?.headers)
  headers.delete("content-encoding")
  headers.delete("content-length")
  const parts = response ? uiMessageStreamFromResponse(response) : readableStreamFromResult(result)
  return createAgentUIMessageStreamResponse({
    headers,
    status: response?.status,
    statusText: response?.statusText,
    stream: observeChannelDeliveryStream(parts, delivery, channelDeliveryTerminalType(response ?? { ok: true, status: 200 }), runId, uiMessageErrorText),
  })
}

function withAgentChatInvocationId(response: Response, invocationId: string): Response {
  const headers = new Headers(response.headers)
  headers.set(agentChatInvocationIdHeader, invocationId)
  headers.delete("content-length")
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  })
}

function agentChatSessionBoundaryKey(invokerId: string, sessionId: string, manualId: string): string {
  return `invoker:${encodeURIComponent(invokerId)}:session:${encodeURIComponent(sessionId)}:manual:${encodeURIComponent(manualId)}:boundary`
}
function agentChatFetchErrorResponse(error: unknown): Response {
  const response = toHttpErrorResponse(error)
  if (response) return response
  return toHttpErrorResponse(error, isAgentTypeDiagnostic(error) ? 400 : 500)!
}

function cancelChatRunWithClient(request: Request): { signal: AbortSignal, track(response: Response): Response } {
  const run = new AbortController()
  let settled = false
  const cancel = (reason: unknown) => {
    if (settled) return
    settled = true
    request.signal.removeEventListener("abort", onRequestAbort)
    run.abort(reason ?? new DOMException("The web chat client stopped reading the reply.", "AbortError"))
  }
  const onRequestAbort = () => cancel(request.signal.reason)
  if (request.signal.aborted) onRequestAbort()
  else request.signal.addEventListener("abort", onRequestAbort, { once: true })
  const finish = () => {
    settled = true
    request.signal.removeEventListener("abort", onRequestAbort)
  }
  return {
    signal: run.signal,
    track(response) {
      if (!response.body) {
        finish()
        return response
      }
      const reader = response.body.getReader()
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read()
            if (!chunk.done) return controller.enqueue(chunk.value)
            finish()
            controller.close()
          }
          catch (error) {
            finish()
            controller.error(error)
          }
        },
        async cancel(reason) {
          cancel(reason)
          await reader.cancel(reason).catch(() => undefined)
        },
      }), {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText,
      })
    },
  }
}

export function createChannelChatRouteHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  options: AgentChannelChatRouteHandlerOptions = {},
): AgentChannelChatRouteHandler {
  const routeOptions = resolveAgentChannelChatRouteHandlerOptions(agent, options)
  const processResumable = routeOptions.resumable?.scope === "process"
  const resumableCustody = routeOptions.resumable
    ? createResumableChatCustody<AgentChannelChatRouteResumableContext>(routeOptions.resumable, {
        journal: () => isRuntimeRecord(agent) ? agent.invocations : undefined,
      })
    : undefined
  const respond = async (request: Request, handlerOptions: AgentChannelChatRouteRequestOptions = {}): Promise<Response> => {
    if (request.method !== "POST" && (!resumableCustody || (request.method !== "GET" && request.method !== "DELETE"))) {
      return createJsonErrorResponse(405, "Agent chat route only accepts POST requests.")
    }

    let delivery: AgentChannelDeliveryTracker | undefined
    let resumableClaim: ResumableChatClaim | undefined
    try {
      if (request.method !== "POST") {
        const searchParams = new URL(request.url).searchParams
        const id = optionalBodyString(searchParams.get("id") || undefined, "id")
        if (!id) throw createRouteBodyError("Resumable agent chat requires an id query parameter.")
        const submissionId = optionalBodyString(searchParams.get("submissionId") || undefined, "submissionId")
        const body = { id, ...(submissionId ? { submissionId } : {}) }
        const agentIdentity = routeAgentIdentity(handlerOptions)
        const agentName = agentIdentity?.name || "agent"
        const auth = await routeOptions.admission?.authenticate?.({
          agentName,
          body,
          event: handlerOptions.event,
          rawBody: "",
          request,
        })
        if (auth === false) throw createRouteError(401, "Agent chat route request was not admitted.")
        const session = await resumableCustody!.session(
          {
            agentName,
            // SAFETY: false is rejected immediately above.
            auth: auth as never,
            body,
            event: handlerOptions.event,
            rawBody: "",
            request,
          },
          {
            agentName,
            channelId: routeOptions.channelId || "http",
            chatId: id,
          },
        )
        if (request.method === "DELETE") {
          await session.stop(requireChatSubmissionId(submissionId))
          return new Response(null, { status: 204 })
        }
        return await session.latest() || new Response(null, { status: 204 })
      }
      const captured = await captureAgentInboundBody(request, handlerOptions.maxBodyBytes ?? routeOptions.maxBodyBytes)
      request = captured.request
      const parsed = parseAgentChannelChatRouteBody(captured.text)
      const agentIdentity = routeAgentIdentity(handlerOptions)
      const agentName = agentIdentity?.name || "agent"
      const auth = await routeOptions.admission?.authenticate?.({
        agentName,
        body: parsed.body,
        event: handlerOptions.event,
        rawBody: parsed.rawBody,
        request,
      })
      if (auth === false) throw createRouteError(401, "Agent chat route request was not admitted.")
      const body = await parseAgentChannelChatRouteAdmissionBody(parsed.body, routeOptions.admission?.body)
      const submissionId = resumableCustody
        ? requireChatSubmissionId(request.headers.get(agentChatSubmissionIdHeader) ?? parsed.body.submissionId)
        : undefined
      let context = createRuntimeContext(
        createRuntimeRequest(request, captured.bytes),
        undefined,
        await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
        handlerOptions.cloudflare,
        handlerOptions.runtime,
        handlerOptions.capabilities,
        agentIdentity,
      )
      const trustInput = Boolean(routeOptions.admission?.authenticate && routeOptions.input?.trust?.length)
      const baseInput = agentChannelChatRouteInput(
        body,
        agentName,
        Boolean(trustInput || routeOptions.admission?.context || routeOptions.mapInput),
        routeOptions,
      )
      const trustedInput = mergeAgentChannelChatRouteInput(baseInput, trustInput ? trustAgentChannelChatRouteInput(body, routeOptions.input) : undefined)
      const resumableMessageId = trustedInput.run?.messageId
      const currentMessage = structuredClone(chatMessageHookArgs(baseInput.messages.at(-1)))
      const inputContext = {
        agentName,
        // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
        auth: auth as never,
        body,
        event: handlerOptions.event,
        input: trustedInput,
        rawBody: parsed.rawBody,
        request,
      }
      const resumableSession = resumableCustody
        ? await resumableCustody.session(inputContext, {
            agentName,
            channelId: routeOptions.channelId || "http",
            chatId: optionalBodyString(body.id, "id") || "default",
          })
        : undefined
      if (processResumable && resumableSession && submissionId) {
        const claim = await resumableSession.claim(submissionId)
        if (claim.kind === "existing") return await claim.response
        resumableClaim = claim
      }
      const admittedInput = mergeAgentChannelChatRouteInput(trustedInput, await routeOptions.admission?.context?.(inputContext))
      let triggerInput = mergeAgentChannelChatRouteInput(admittedInput, await routeOptions.mapInput?.({ ...inputContext, input: admittedInput }))
      if (processResumable) resumableClaim?.signal?.throwIfAborted()
      triggerInput = { ...triggerInput, currentMessage }
      const runCancellation = resumableSession ? undefined : cancelChatRunWithClient(request)
      if (runCancellation) {
        triggerInput = {
          ...triggerInput,
          abortSignal: triggerInput.abortSignal ? AbortSignal.any([triggerInput.abortSignal, runCancellation.signal]) : runCancellation.signal,
        }
      }
      if (resumableSession && submissionId && !resumableClaim) {
        const claim = await resumableSession.claim(submissionId)
        if (claim.kind === "existing") return await claim.response
        resumableClaim = claim
      }
      if (resumableClaim?.signal) {
        triggerInput = {
          ...triggerInput,
          abortSignal: triggerInput.abortSignal ? AbortSignal.any([triggerInput.abortSignal, resumableClaim.signal]) : resumableClaim.signal,
        }
      }
      const chatOptions = getChannelChatOptions(agent, routeOptions.channelId, getAgentChatOptions(agent)) || {}
      let invokerInput: AgentRunInput
      try {
        invokerInput = await withParsedAgentMessageMeta(
          // SAFETY: generated chat routes provide the runtime config represented by ViteAgentRouteRuntimeConfig.
          agent as AgentDefinition<ViteAgentRouteRuntimeConfig> | undefined,
          createChatMessageTriggerInput(chatOptions, triggerInput).input,
          triggerInput.run,
        )
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("[vitehub] Invalid agent channel metadata:")) {
          throw createRouteBodyError(error.message)
        }
        throw error
      }
      const invoker = await resolveAgentInvoker(
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        (agent as AgentDefinition<ViteAgentRouteRuntimeConfig> | undefined)?.invoker,
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        context,
        createAgentInvocationContextStore(invokerInput.context),
        invokerInput,
        triggerInput.run,
      )
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      triggerInput = withAgentInvokerRunAnnotation(withResolvedAgentInvokerInput({
        ...triggerInput,
        context: invokerInput.context,
        invoker,
        ...(typeof invokerInput.context?.channel === "object" && invokerInput.context?.channel !== null && typeof invokerInput.context.channel.meta === "object" && invokerInput.context.channel.meta !== null
          ? { meta: invokerInput.context.channel.meta }
          : {}),
      } as never, invoker) as AgentChatMessageTriggerInput, invoker)
      const sessionId = triggerInput.run?.threadId ?? triggerInput.run?.runId
      let selectedSessionId = resolveChatSessionId(triggerInput.messages, chatOptions.sessions, triggerInput.session)
      const registration = {
        channelId: routeOptions.channelId || "http",
        id: routeOptions.channelId || "http",
        provider: routeOptions.origin || "http",
      }
      const { state } = await resolveChatState(chatOptions, context, registration, handlerOptions)
      await state.connect()
      delivery = await openAgentChannelDelivery(state, {
        agentName,
        channelId: registration.channelId,
        provider: registration.provider,
        scope: `chat:${agentName}:${registration.provider}:${encodeURIComponent(invoker.id)}:${sessionId || "default"}`,
        sourceId: agentChannelDeliverySourceValue(body.messageId) || agentChannelDeliverySourceValue(triggerInput.run?.messageId) || randomToken(),
      })
      context = withAgentChannelDelivery(context, delivery)
      const sessionOptions = chatOptions.sessions
      let approvalTtlMs = resolveAgentChatApprovalTtl()
      const manualSessions =
        sessionOptions === true ||
        Boolean(
          sessionOptions &&
          (sessionOptions.strategy === "manual" || sessionOptions.strategy === "hybrid" || (!sessionOptions.strategy && !sessionOptions.idleTimeoutMs)),
        )
      if (sessionId && manualSessions) {
        const manualId = resolveChatSessionBaseId(triggerInput.messages, chatOptions.sessions, triggerInput.session) || "default"
        const boundaryKey = agentChatSessionBoundaryKey(invoker.id, sessionId, manualId)
        approvalTtlMs = resolveAgentChatApprovalTtl(
          sessionOptions && sessionOptions !== true && sessionOptions.strategy === "hybrid" ? sessionOptions.idleTimeoutMs : undefined,
        )
        if (triggerInput.session?.action === "new") {
          selectedSessionId = `${manualId}:manual:${randomToken()}`
        } else {
          selectedSessionId = (await state.get<string>(boundaryKey)) || selectedSessionId
        }
        if (selectedSessionId) await state.set(boundaryKey, selectedSessionId, approvalTtlMs)
      }
      const approvalSessionId = sessionId && selectedSessionId ? `${sessionId}:chat-session:${selectedSessionId}` : sessionId
      if (approvalSessionId) {
        triggerInput = {
          ...triggerInput,
          context: {
            ...triggerInput.context,
            "chat.sessionId": approvalSessionId,
          },
        }
      }
      const approvalCustody = approvalSessionId
        ? createAgentChatApprovalCustody({
            authenticated: invoker.kind !== "anonymous",
            invokerId: invoker.id,
            sessionId: approvalSessionId,
            state,
            ttlMs: approvalTtlMs,
          })
        : undefined
      if (approvalCustody) {
        const authorized = await approvalCustody.authorize(triggerInput.messages)
        // The grant rides on this request's runtime context, not on the Invocation context that hooks can write.
        context = withAgentChatApprovalGrant(context, authorized.grant)
        triggerInput = { ...triggerInput, messages: authorized.messages }
      }
      await recordChannelDeliveryEvidence(delivery, {
        type: "accepted",
        runId: triggerInput.run?.runId,
      })
      await recordChannelDeliveryEvidence(delivery, {
        type: "invocation.started",
        runId: triggerInput.run?.runId,
      })
      if (processResumable) resumableClaim?.signal?.throwIfAborted()
      let result = await runWithRuntimeCloudflareEnv(
        context,
        async () =>
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          await streamAgentTrigger(agent as never, context as never, "chat.message", triggerInput, {
            output: "ui-message-stream",
          }),
      )
      if (approvalCustody) result = approvalCustody.observe(result)
      let response = await toAgentChatFetchResponse(result, delivery, triggerInput.run?.runId)
      if (triggerInput.run?.runId) {
        response = withAgentChatInvocationId(response, await agentInvocationId(triggerInput.run.runId, agentName))
      }
      if (!resumableClaim) return runCancellation ? runCancellation.track(response) : response
      return await resumableClaim.complete(response, {
        messageId: resumableMessageId,
        submissionId,
        runId: triggerInput.run?.runId,
        waitUntil: promise => context.waitUntil(promise),
      })
    } catch (error) {
      await resumableClaim?.fail(error)
      if (delivery) {
        await settleChannelDeliveryInvocation(delivery, "failed", "failed", {
          error: channelDeliveryError(error),
        })
      }
      if (processResumable && resumableClaim?.signal?.aborted) return new Response(null, { status: 204 })
      return agentChatFetchErrorResponse(error)
    }
  }
  // A plain Fetch host sends only the Response of the route, so the route adds the headers that code prepared through
  // the Standard Context of the request, such as the cookie deletions of `authenticated()`.
  const handler: AgentChannelChatRouteHandler = async (request, handlerOptions = {}) => sendPreparedResponse(request, await respond(request, handlerOptions))
  handler.deliveries = async (request, handlerOptions = {}) => {
    const context = createRuntimeContext(
      request,
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    const agentName = context.agentIdentity?.name || "agent"
    const registration = {
      channelId: routeOptions.channelId || "http",
      id: routeOptions.channelId || "http",
      provider: routeOptions.origin || "http",
    }
    const chatOptions = getChannelChatOptions(agent, routeOptions.channelId, getAgentChatOptions(agent)) || {}
    const { state } = await resolveChatState(chatOptions, context, registration, handlerOptions)
    await state.connect()
    return await withDeliveryInvocationIds(
      await readAgentChannelDeliveries(state, handlerOptions.limit, `chat:${agentName}:${registration.provider}:`),
      routeAgentInvocationName(agent, context.agentIdentity),
    )
  }
  return handler
}

async function recoverInterruptedWebhookAgentInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  before: number,
  queues: { owns: (scope: string) => boolean, state: AgentWebhookQueueStateAdapter }[],
  options: { waitForBlocked?: boolean, canRecover?: () => boolean, discoveredJournalNames?: readonly string[] } = {},
): Promise<void> {
  if (options.canRecover?.() === false || !isRuntimeRecord(agent) || !agent.invocations) return
  const agentName = firstString(agent.name, context.agentIdentity?.name)
  if (!agentName) return
  const workflowRoute = await hasActiveWorkflowRuntime(agent, context)
  const { discoveredJournalNames, ...recoveryOptions } = options
  if (workflowRoute && !discoveredJournalNames) return
  const discovered = discoveredJournalNames && new Set(discoveredJournalNames)
  const resumed = new Set<string>()
  for (const { owns, state } of queues) {
    if (options.canRecover?.() === false) return
    for (const scope of await state.webhookDeliveryScopes()) {
      if (options.canRecover?.() === false) return
      if (!discovered && !owns(scope)) continue
      for (const delivery of await state.webhookDeliveries(scope)) {
        if (options.canRecover?.() === false) return
        const run = delivery.invocation?.run
        if (isRuntimeRecord(run) && typeof run.runId === "string" && run.runId) {
          const deliveryAgentName = delivery.invocation?.agentName
          resumed.add(await agentInvocationId(run.runId, deliveryAgentName || agentName))
          if (discovered && !deliveryAgentName) resumed.add(await agentInvocationId(run.runId, undefined))
        }
      }
    }
  }
  // SAFETY: Agent Definitions own this field; recovery validates it through the journal boundary.
  await recoverInterruptedAgentInvocations(agent.invocations as AgentInvocations, {
    ...recoveryOptions,
    before,
    recover: invocation => {
      if (invocation.executionMode === "workflow" || invocation.workflow || resumed.has(invocation.id)) return false
      if (invocation.agentName === agentName) return !workflowRoute || invocation.executionMode === "inline"
      return Boolean(discovered && invocation.executionMode === "inline" && (!invocation.agentName || !discovered.has(invocation.agentName)))
    },
  })
}

/** The queue row and Console delivery of an accepted trigger invocation that runs later through the webhook queue. */
async function queuedTriggerDelivery(options: {
  agentName: string
  body: string
  /** The Agent that the Console lists the delivery under. */
  deliveryAgentName: string
  invocation: ResolvedAgentTriggerInvocation<ViteAgentRouteRuntimeConfig>
  order?: NonNullable<AgentWebhookQueueDelivery["invocation"]>["order"]
  ownership: Parameters<typeof persistedWebhookRequest>[5] & { deliveryId: string }
  registration: AgentWebhookRegistrationDefinition & { channelId?: string }
  requestUrl: string
  sourceId: string
  triggerName: string
  webhookId: string
  webhookState: { keyPrefix: string, state: StateAdapter }
}): Promise<{ channelDelivery: AgentChannelDeliveryTracker, delivery: AgentWebhookQueueDelivery }> {
  const { invocation, ownership, webhookState } = options
  const triggerDefinition = invocation.trigger as typeof invocation.trigger & {
    prepare?: unknown
    tasks?: Record<string, { prepare?: unknown }>
  }
  const taskDefinition = invocation.task === undefined ? undefined : triggerDefinition.tasks?.[invocation.task]
  const persistedInvocation = {
    ...persistedWebhookInvocation({
      ...(invocation.agent ? { agent: invocation.agent } : {}),
      input: invocation.input,
      run: invocation.run,
      ...(invocation.task !== undefined ? { task: invocation.task } : {}),
      ...((triggerDefinition.prepare || taskDefinition?.prepare) ? { requiresPrepare: true as const } : {}),
    }),
    trigger: options.triggerName,
    ...(options.order ? { order: options.order } : {}),
  }
  if (!isJsonSafe(persistedInvocation)) {
    throw agentDiagnostics.AGENT_QUEUED_INPUT_NOT_JSON({ triggerId: invocation.trigger.id })
  }
  const channelDelivery = await openAgentChannelDelivery(webhookState.state, {
    agentName: options.deliveryAgentName,
    channelId: options.registration.channelId,
    provider: options.registration.provider,
    scope: webhookState.keyPrefix,
    sourceId: options.sourceId,
  })
  const delivery = persistedWebhookRequest(
    ownership.deliveryId,
    channelDelivery.delivery.id,
    new Request(options.requestUrl, { body: options.body, headers: { "content-type": "application/json" }, method: "POST" }),
    options.body,
    options.webhookId,
    { ...ownership, concurrencyLimit: positiveWebhookConcurrencyLimit(ownership.concurrencyLimit)! },
    webhookState.keyPrefix,
    options.agentName,
    persistedInvocation,
  )
  return { channelDelivery, delivery }
}

/**
 * The trigger that declares `task` in a Channel, and the webhook registration whose queue scope runs it: the trigger's
 * own registration, else the first registration of the Channel, as for a queued dispatch item.
 */
async function channelTaskTarget(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  handlerOptions: AgentChannelWebhookRouteOptions,
  channel: string,
  task: string,
  triggerName: string | undefined,
) {
  // SAFETY: The owning Agent runtime boundary creates these values with the asserted route contract.
  const triggers = await resolveAgentTriggers(agent as never, context as never)
  const declaring = Object.values(triggers).filter(trigger =>
    trigger.channelId === channel
    && (triggerName === undefined || trigger.id === `${channel}.${triggerName}`)
    && trigger.tasks !== undefined && Object.hasOwn(trigger.tasks, task))
  if (declaring.length !== 1) {
    throw declaring.length
      ? agentDiagnostics.AGENT_CHANNEL_TASK_TRIGGER_AMBIGUOUS({ channel, task, triggers: declaring.map(trigger => trigger.id).join(", ") })
      : agentDiagnostics.AGENT_CHANNEL_TASK_UNDECLARED({ channel, task, ...(triggerName === undefined ? {} : { trigger: triggerName }) })
  }
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const trigger = declaring[0] as ResolvedAgentTriggerDefinition<ViteAgentRouteRuntimeConfig>
  const registrations = (await agentWebhookRegistrations(agent, context)).filter(match => match.registration.channelId === channel)
  const match = registrations.find(candidate => candidate.trigger.id === trigger.id) ?? registrations[0]
  if (!match) throw agentDiagnostics.AGENT_CHANNEL_WEBHOOK_MISSING({ channel, target: "task", name: task })
  const webhookState = await resolveAgentWebhookState(context, match.registration, handlerOptions)
  if (!webhookState || !hasAgentWebhookQueue(webhookState.state)) {
    throw agentDiagnostics.AGENT_CHANNEL_STATE_QUEUE_UNSUPPORTED({ channel, action: "queue tasks" })
  }
  return { registration: match.registration, trigger, webhookState: { keyPrefix: webhookState.keyPrefix, state: webhookState.state } }
}

/** Acknowledge durable replacement/cancellation evidence only after the Channel journal settles. */
async function settleSupersededChannelDeliveries(state: AgentWebhookQueueStateAdapter, scope: string, fallback: AgentWebhookQueueDelivery[] = []): Promise<void> {
  const pending = await state.pendingWebhookDeliverySettlements?.(scope) ?? fallback
  for (const delivery of pending) {
    if (!delivery.channelDeliveryId) continue
    const channelDelivery = await resumeAgentChannelDelivery(state, delivery.channelDeliveryId)
    try {
      await channelDelivery?.event({ type: "superseded" })
      await state.completeWebhookDeliverySettlement?.(scope, delivery.deliveryId)
    }
    finally {
      if (channelDelivery) detachAgentChannelDelivery(channelDelivery)
    }
  }
}

/** The `enqueueChannelTask()` and `cancelChannelTask()` operations of one Agent's webhook queue. */
function createChannelTaskQueue(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  handlerOptions: AgentChannelWebhookRouteOptions,
  webhookQueue: AgentWebhookQueue<AgentChannelWebhookRouteOptions>,
): ChannelTaskQueue {
  const agentName = routeAgentIdentity(handlerOptions)?.name || "agent"
  const withContext = async <T>(run: (context: ViteAgentRouteRuntimeContext) => Promise<T>): Promise<T> => {
    const context = createRuntimeContext(
      new Request("http://vitehub.local/_vitehub/channel-task"),
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    return await runWithRuntimeCloudflareEnv(context, () => run(context))
  }
  return {
    agentName,
    enqueue: (channel, task, input, options) => withContext(async (context) => {
      const { registration, trigger, webhookState } = await channelTaskTarget(agent, context, handlerOptions, channel, task, options.trigger)
      const deliveryId = `task:${task}:${globalThis.crypto.randomUUID()}`
      const runId = `${channel}:${deliveryId}`
      const invocation = resolveAgentTriggerInvocationResult({
        input,
        run: { channelId: channel, ...options.run, runId },
        task,
        webhook: { concurrencyGroup: `task:${task}`, concurrencyLimit: 1, deliveryId },
      }, trigger)
      if (isResolvedAgentTriggerHandledInvocation(invocation)) throw agentDiagnostics.AGENT_CHANNEL_TASK_HANDLED({ task })
      // The registration path routes the queued row back to this Channel when it runs.
      const requestUrl = new URL(webhookRegistrationPaths(registration)[0] ?? "/_vitehub/channel-task", "http://vitehub.local").href
      const { channelDelivery, delivery } = await queuedTriggerDelivery({
        agentName,
        body: JSON.stringify(input.data ?? null),
        deliveryAgentName: context.agentIdentity?.name || agentName,
        invocation,
        ownership: { concurrencyGroup: `task:${task}`, concurrencyLimit: 1, deliveryId },
        registration,
        requestUrl,
        sourceId: `task:${deliveryId}`,
        triggerName: trigger.id.slice(channel.length + 1),
        webhookId: registration.id || registration.provider,
        webhookState,
      })
      const queued = await webhookQueue.admit(
        { backendId: await resolveWebhookStateBackendId(webhookState.state), options: handlerOptions, scope: webhookState.keyPrefix, state: webhookState.state },
        {
          ...delivery,
          availableAt: options.notBefore,
          ...(options.key === undefined ? {} : { debounceKey: channelTaskDebounceKey(trigger.id, task, options.key) }),
        },
        async (item) => {
          const admitted = await webhookState.state.enqueueWebhookDelivery(item, { absoluteAvailableAt: options.absoluteStart })
          // The queue drain retries a failed journal write from its durable settlement marker.
          await settleSupersededChannelDeliveries(webhookState.state, webhookState.keyPrefix).catch(() => undefined)
          return admitted
        },
      )
      if (queued) detachAgentChannelDelivery(channelDelivery)
      await recordChannelDeliveryEvidence(channelDelivery, { type: queued ? "queued" : "duplicate", runId })
      return { deliveryId, notBefore: options.notBefore, runId }
    }),
    trigger: (channel, triggerName, input) => withContext(async (context) => {
      // SAFETY: The owning Agent runtime boundary creates these values with the asserted route contract.
      const triggers = await resolveAgentTriggers(agent as never, context as never)
      const handlerEvent = !Object.hasOwn(triggers, `${channel}.${triggerName}`) && Object.hasOwn(triggers, `${channel}.${channelHandlerTriggerName}`)
        && Object.hasOwn(triggers[`${channel}.${channelHandlerTriggerName}`]!.tasks ?? {}, triggerName)
      const triggerId = `${channel}.${handlerEvent ? channelHandlerTriggerName : triggerName}`
      const trigger = triggers[triggerId]
      if (!trigger) throw agentDiagnostics.AGENT_CHANNEL_TRIGGER_UNKNOWN({ channel, trigger: triggerName })
      const registrations = (await agentWebhookRegistrations(agent, context)).filter(match => match.registration.channelId === channel)
      const match = registrations.find(candidate => candidate.trigger.id === triggerId) ?? registrations[0]
      if (!match) throw agentDiagnostics.AGENT_CHANNEL_WEBHOOK_MISSING({ channel, target: "trigger", name: triggerName })
      const webhookState = await resolveAgentWebhookState(context, match.registration, handlerOptions)
      if (!webhookState || !hasAgentWebhookQueue(webhookState.state)) {
        throw agentDiagnostics.AGENT_CHANNEL_STATE_QUEUE_UNSUPPORTED({ channel, action: "queue triggers" })
      }
      const queueState = { keyPrefix: webhookState.keyPrefix, state: webhookState.state }
      // The trigger gets the same State and queue as on its webhook route, so its dispatch(), pull(), and
      // channelState.transaction() work, and its result is admitted like a webhook delivery.
      const request = context.request!
      const admit = createQueuedChannelDispatch(agent, request, match.registration, match.registration.id || match.registration.provider, queueState, handlerOptions, webhookQueue)
      bindAgentChannelTriggerState(request, channel, { keyPrefix: `${webhookState.keyPrefix}channel-state:`, state: webhookState.state })
      bindAgentChannelWebhookState(request, channel)
      bindAgentChannelTriggerQueue(request, channel, admit)
      // A trigger that receives webhooks reads the body as `payload`, as from its route.
      const receivesWebhooks = trigger.webhooks === undefined || trigger.webhooks.length > 0
      const body = JSON.stringify(input ?? null)
      const triggerInput = handlerEvent || receivesWebhooks
        ? { body, payload: input, request: { headers: {}, method: "POST", url: request.url }, ...(handlerEvent ? { event: triggerName } : {}) }
        : input
      const key = globalThis.crypto.randomUUID()
      const result = await admit(createExecutionContext(context as never) as never, [{ input: triggerInput, key }], { queue: true, rawBody: new TextEncoder().encode(body), trigger: triggerId.slice(channel.length + 1) })
      const item = result.items[0]
      return { deliveryId: item?.status === "queued" ? item.id : item?.id ?? key, queued: item?.status === "queued" }
    }),
    cancel: (channel, task, options) => withContext(async (context) => {
      const { trigger, webhookState } = await channelTaskTarget(agent, context, handlerOptions, channel, task, options.trigger)
      if (!webhookState.state.cancelWebhookDeliveries) {
        throw agentDiagnostics.AGENT_CHANNEL_STATE_QUEUE_UNSUPPORTED({ channel, action: "cancel queued tasks" })
      }
      const cancelled = await webhookState.state.cancelWebhookDeliveries(webhookState.keyPrefix, channelTaskDebounceKey(trigger.id, task, options.key))
      await settleSupersededChannelDeliveries(webhookState.state, webhookState.keyPrefix, cancelled).catch(() => undefined)
      return cancelled.length
    }),
  }
}

/**
 * `dispatch(items, { trigger, queue: true })`: each item goes through the trigger's `invoke` and is admitted to the
 * webhook queue like its own webhook delivery, with the same ownership and debounce. The item's `order` version and
 * its `channelState.transaction()` writes commit with its admission, or when the trigger answers below 400 without a
 * delivery. Items are admitted in order. The first item that cannot be admitted throws, and later items are not admitted.
 */
function createQueuedChannelDispatch(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  request: Request,
  registration: AgentWebhookRegistrationDefinition & { channelId?: string },
  webhookId: string,
  webhookState: { keyPrefix: string, state: AgentWebhookQueueStateAdapter },
  handlerOptions: AgentChannelWebhookRouteOptions,
  webhookQueue: AgentWebhookQueue<AgentChannelWebhookRouteOptions>,
): AgentChannelQueuedDispatch {
  return async (context, items, options) => {
    const channelId = registration.channelId!
    const triggerName = options?.trigger
    const definition = agentChannelOptions(agent)[channelId]
    if (typeof triggerName !== "string" || !definition?.triggers || !Object.hasOwn(definition.triggers, triggerName)) {
      throw agentDiagnostics.AGENT_DISPATCH_TRIGGER_UNKNOWN({ channel: channelId, trigger: String(triggerName) })
    }
    if (!Array.isArray(items)) throw agentDiagnostics.AGENT_DISPATCH_ITEMS_INVALID({ channelId })
    const triggerId = `${channelId}.${triggerName}`
    const agentName = routeAgentIdentity(handlerOptions)?.name || "agent"
    const queue: AgentWebhookQueueRegistration<AgentChannelWebhookRouteOptions> = {
      backendId: await resolveWebhookStateBackendId(webhookState.state),
      options: handlerOptions,
      scope: webhookState.keyPrefix,
      state: webhookState.state,
    }
    const result: ReplayChannelResult = { failed: 0, items: [], nextCursor: null, processed: 0, skipped: 0 }
    for (const item of items) {
      if (typeof item?.key !== "string" || !item.key.trim()) {
        throw agentDiagnostics.AGENT_DISPATCH_ITEM_KEY_MISSING({ channelId })
      }
      const { order } = item
      if (order !== undefined && (!isRuntimeRecord(order) || typeof order.key !== "string" || !order.key.trim() || typeof order.version !== "number" || !Number.isFinite(order.version))) {
        throw agentDiagnostics.AGENT_DISPATCH_ITEM_ORDER_INVALID({ channelId, key: item.key })
      }
      const commit = createAgentChannelStateCommit(webhookState.state)
      try {
        let admitted: unknown
        if (order) {
          const orderKey = `${webhookState.keyPrefix}order:${triggerId}:${order.key}`
          commit.locks.push(await acquireChannelStateLock(webhookState.state, `${orderKey}:transaction`))
          admitted = await webhookState.state.get<unknown>(orderKey)
          if (typeof admitted === "number" && order.version <= admitted) {
            result.items.push({ id: item.key, key: item.key, reason: "stale", status: "skipped" })
            result.skipped += 1
            continue
          }
          commit.mutations.push({ key: orderKey, type: "set", value: order.version })
        }
        const invocation = await resolveAgentTriggerInvocationWithResolvedContext(
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          agent as never,
          // SAFETY: The trigger that called dispatch() supplies its resolved runtime context.
          context as never,
          triggerId,
          item.input,
          { channelStateCommit: commit, rawBody: options?.rawBody, verifyWebhook: false },
        )
        if (isResolvedAgentTriggerHandledInvocation(invocation)) {
          await invocation.response.body?.cancel()
          if (invocation.response.status >= 400) {
            throw agentDiagnostics.AGENT_DISPATCH_ITEM_REJECTED({ triggerId, key: item.key, status: invocation.response.status })
          }
          await settleAgentChannelStateCommit(commit)
          result.items.push({ id: item.key, key: item.key, reason: "handled", status: "skipped" })
          result.skipped += 1
          continue
        }
        const ownership = invocation.webhook
        if (
          !ownership
          || !ownership.deliveryId?.trim()
          || ownership.concurrencyLimit === undefined
          || ownership.busy === "steer"
          || ownership.rehydrate
          || (ownership.concurrencyKey !== undefined && !ownership.concurrencyKey.trim())
        ) {
          throw agentDiagnostics.AGENT_DISPATCH_QUEUE_OWNERSHIP_INVALID({ triggerId })
        }
        const { channelDelivery, delivery } = await queuedTriggerDelivery({
          agentName,
          body: JSON.stringify(item.input ?? null),
          deliveryAgentName: context.agentIdentity?.name || agentName,
          invocation,
          // A terminal failure restores the previous version, so the item can be dispatched again.
          ...(order ? { order: { key: `${webhookState.keyPrefix}order:${triggerId}:${order.key}`, version: order.version, ...(typeof admitted === "number" ? { previous: admitted } : {}) } } : {}),
          ownership: { ...ownership, deliveryId: ownership.deliveryId, concurrencyLimit: ownership.concurrencyLimit },
          registration,
          requestUrl: request.url,
          sourceId: `dispatch:${ownership.deliveryId}`,
          triggerName,
          webhookId,
          webhookState,
        })
        const queued = await admitAgentChannelStateCommit(commit, webhookQueue, queue, delivery)
        if (queued) detachAgentChannelDelivery(channelDelivery)
        await recordChannelDeliveryEvidence(channelDelivery, { type: queued ? "queued" : "duplicate", runId: invocation.run?.runId })
        result.items.push(queued
          ? { id: ownership.deliveryId, key: item.key, status: "queued" }
          : { id: ownership.deliveryId, key: item.key, reason: "duplicate", status: "skipped" })
        if (queued) result.processed += 1
        else result.skipped += 1
      }
      finally {
        await releaseAgentChannelStateCommit(commit)
      }
    }
    return result
  }
}

/** The Channels of the Agent that run on the simulated chat, in definition order. */
function simulatedChannels(agent: unknown): Array<{ id: string, kind: string }> {
  if (!isRuntimeRecord(agent) || !isRuntimeRecord(agent.channels)) return []
  return Object.entries(agent.channels).flatMap(([id, channel]) =>
    isRuntimeRecord(channel) && typeof channel.kind === "string" && isChannelSimulated(channel.kind) ? [{ id, kind: channel.kind }] : [])
}

/**
 * A browser GET on the webhook route of a simulated chat Channel opens a chat page in the look of its platform. The page
 * POSTs to the same route, so opening the webhook URL is the way to chat with the Agent as that Channel.
 */
async function simulatedChannelPageResponse(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  request: Request,
  webhook: string | undefined,
  options: AgentChannelWebhookRouteOptions,
): Promise<Response | undefined> {
  const channels = agentChannelOptions(agent)
  if (!Object.values(channels).some(channel => isChannelSimulated(channel.kind))) return undefined
  const context = createRuntimeContext(
    request,
    undefined,
    await resolveRuntimeWaitUntil(options.waitUntil),
    options.cloudflare,
    options.runtime,
    options.capabilities,
    routeAgentIdentity(options),
  )
  const webhookId = webhook ?? fallbackWebhookFromRequest(request)
  const match = await runWithRuntimeCloudflareEnv(context, () => findAgentWebhookRegistration(agent, context, request, webhookId))
  const channelId = match?.registration.channelId
  const channel = channelId ? channels[channelId] : undefined
  if (!match || !channelId || !isRuntimeRecord(channel) || typeof channel.kind !== "string" || !isChannelSimulated(channel.kind)) return undefined
  const { isSimulatorPlatform, renderSimulatorPage } = await import("@vite-hub/channels/simulator")
  const platform = channel.kind
  if (!isSimulatorPlatform(platform)) return undefined
  const route = new URL(request.url).pathname
  // The other Channels share the route and differ in the webhook selector. Declared paths and aliases need not share
  // that shape, so they link only themselves.
  const segments = route.split("/")
  const selector = match.registration.id || match.registration.provider
  const index = webhookRegistrationPathMatches(request, match.registration) ? -1 : segments.lastIndexOf(encodeURIComponent(selector))
  const registrations = index < 0 ? [] : await runWithRuntimeCloudflareEnv(context, () => agentWebhookRegistrations(agent, context))
  const links = index < 0
    ? []
    : simulatedChannels(agent).flatMap(channel => {
        const registration = registrations.find(match => match.registration.channelId === channel.id)?.registration
        if (!registration || !isSimulatorPlatform(channel.kind)) return []
        const href = [...segments.slice(0, index), encodeURIComponent(registration.id || registration.provider), ...segments.slice(index + 1)].join("/")
        return [{ current: channel.id === channelId, href, name: channel.id === channel.kind ? undefined : channel.id, platform: channel.kind }]
      })
  const page = renderSimulatorPage({ agent: routeAgentIdentity(options)?.name || "agent", links, platform, route, user: simulatedChatUserId })
  return new Response(page, { headers: { "cache-control": "no-store", "content-type": "text/html; charset=utf-8" } })
}

export function createChannelWebhookRouteHandler(agent: AgentInput<ViteAgentRouteRuntimeContext>): AgentChannelWebhookRouteHandler {
  const activeInvocationScope: WebhookActiveInvocationScope = { owner: "webhook" }
  const webhookQueue = createAgentWebhookQueue<AgentChannelWebhookRouteOptions>({
    // The return type breaks the inference cycle through `webhookQueue`, which the callback passes on.
    execute: async ({ backendId, delivery, lifecycleSignal, options, state }): Promise<number | undefined> =>
      await executeQueuedWebhookDelivery(agent, state, activeInvocationScope, backendId, delivery, options, lifecycleSignal, webhookQueue),
    settleSuperseded: async ({ scope, state }) => await settleSupersededChannelDeliveries(state, scope),
    resolveBackendId: resolveWebhookStateBackendId,
    resolveWaitUntil: async options => await resolveRuntimeWaitUntil(options.waitUntil),
    retryMs: defaultWebhookQueueRetryMs,
  })
  const registerQueue = (backendId: string, scope: string, state: AgentWebhookQueueStateAdapter, options: AgentChannelWebhookRouteOptions) =>
    webhookQueue.register({ backendId, options, scope, state })

  const handler: AgentChannelWebhookRouteHandler = async (request, webhook, handlerOptions = {}) => {
    const webhookStartedAt = Date.now()
    // A replayed inbox request keeps its first arrival time for signature timestamps and retention.
    const webhookReceivedAt = (handlerOptions as AgentChannelWebhookRouteOptions & { [webhookInboxReceivedAt]?: number })[webhookInboxReceivedAt] ?? webhookStartedAt
    if (request.method === "GET") {
      const page = await simulatedChannelPageResponse(agent, request, webhook, handlerOptions)
      if (page) return page
    }
    if (request.method !== "HEAD" && request.method !== "POST") {
      return createJsonErrorResponse(405, "Agent webhook route only accepts HEAD and POST requests.")
    }

    let rawBody = ""
    let rawBodyBytes: Uint8Array = new Uint8Array()
    if (request.method === "POST") {
      try {
        const captured = await captureAgentInboundBody(request, handlerOptions.maxBodyBytes)
        request = captured.request
        rawBody = captured.text
        rawBodyBytes = captured.bytes
      }
      catch (error) {
        const response = toHttpErrorResponse(error)
        if (response) return response
        throw error
      }
    }

    const webhookId = webhook === undefined ? fallbackWebhookFromRequest(request) : webhook
    if (webhookId === undefined) {
      return createBadRequest("Agent webhook route requires a webhook id.")
    }

    const waitUntil = await resolveRuntimeWaitUntil(handlerOptions.waitUntil)
    let context = createRuntimeContext(
      request,
      undefined,
      waitUntil,
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    // Cloudflare cancels waitUntil after 30 seconds, so the final two seconds stay available for cleanup and fallback delivery.
    const maximumInvocationDeadline =
      context.runtime === "cloudflare-agents" && handlerOptions.waitUntil ? webhookStartedAt + cloudflareChatInvocationTimeoutMs : undefined
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const match = await findAgentWebhookRegistration(agent, context, request, webhookId)
      if (!match) {
        return createJsonErrorResponse(404, "Unknown ViteHub agent webhook.")
      }

      const { registration, trigger } = match
      if (request.method === "HEAD") {
        return new Response(null, {
          headers: {
            "cache-control": "no-store",
            [agentChannelSyncProviderHeader]: registration.provider,
          },
          status: 204,
        })
      }
      if (request.headers.get(agentChannelHistoryHeader) === "1") {
        const secret = await resolveWebhookSecret(registration.secret, context)
        const secretHeader = webhookSecretHeader(registration)
        if (!secretHeader || secret === false || (!secret && registration.signature !== "bearer")) {
          return createJsonErrorResponse(403, "Channel history export requires a configured webhook secret.")
        }
        try {
          await verifyAgentWebhookRequest([registration], request, context, {
            rawBody: rawBodyBytes,
            requireSecretHeader: true,
          })
        } catch (error) {
          const response = toHttpErrorResponse(error)
          if (response) return response
          throw error
        }
        return await createChannelHistoryResponse(agent, context, registration, handlerOptions, request)
      }
      if (await matchedWebhookRegistrationRequiresVerification(registration, context, trigger.id !== "chat.message")) {
        try {
          await verifyAgentWebhookRequest([registration], request, context, {
            rawBody: rawBodyBytes,
            receivedAt: webhookReceivedAt,
            requireSecretHeader: true,
          })
        } catch (error) {
          const response = toHttpErrorResponse(error)
          if (response) return response
          throw error
        }
      }
      const webhookDeliveryState = await resolveAgentWebhookState(context, registration, handlerOptions)
      const chatOptions = getChannelChatOptions(agent, registration.channelId, getAgentChatOptions(agent))
      const workflowCustody = await hasActiveWorkflowRuntime(agent, context)
      const chatDeliveryState =
        trigger.id === "chat.message" || workflowCustody || !webhookDeliveryState
          ? {
              ...(await resolveChatState(chatOptions, context, registration, handlerOptions)),
              workflowCustodySupported: stateResolverSupportsWorkflowCustody(chatOptions?.state ?? handlerOptions.state),
            }
          : undefined
      const deliveryState =
        (trigger.id === "chat.message" ? undefined : workflowCustody ? undefined : webhookDeliveryState) ||
        (chatDeliveryState ? { keyPrefix: chatDeliveryState.titleKeyPrefix, state: chatDeliveryState.state } : undefined)
      if (!deliveryState) throw invariantError("chatDeliveryState is set whenever webhookDeliveryState is not used, so the Agent Channel delivery state resolves")
      const channelState = webhookDeliveryState || deliveryState
      if (registration.durableState && (!isDurableAgentState(deliveryState.state) || !isDurableAgentState(channelState.state))) {
        return createJsonErrorResponse(503, "This Channel requires durable State. Configure persistent SQLite/libSQL storage or Cloudflare Durable Objects.")
      }
      await deliveryState.state.connect()
      const webhookPayload = parseWebhookPayload(rawBody)
      const messageIdentity = agentChannelDeliveryMessageIdentity(registration.provider, webhookPayload)
      const payloadFingerprints = await agentChannelDeliveryPayloadFingerprints(webhookPayload)
      let channelDeliveryPromise: Promise<AgentChannelDeliveryTracker> | undefined
      const resolveChannelDelivery = async () => {
        channelDeliveryPromise ??= (async () => {
          const input = {
            agentName: context.agentIdentity?.name || "agent",
            channelId: registration.channelId,
            provider: registration.provider,
            scope: deliveryState.keyPrefix || `channel:${context.agentIdentity?.name || "agent"}:${chatRegistrationOrigin(registration)}`,
            sourceId: await webhookDeliverySourceId(request, registration.provider, webhookPayload),
          }
          if (isUntrackedChannelWebhook(registration)) return untrackedAgentChannelDelivery(input)
          const delivery = await openAgentChannelDelivery(deliveryState.state, input)
          if (messageIdentity) {
            await bindAgentChannelDeliveryMessage(
              deliveryState.state,
              delivery,
              chatRegistrationOrigin(registration),
              messageIdentity.threadId,
              messageIdentity.messageId,
            ).catch((error) => logChannelDeliveryAliasFailure(delivery, "message", error))
          }
          await bindAgentChannelDeliveryPayload(deliveryState.state, delivery, chatRegistrationOrigin(registration), payloadFingerprints).catch((error) =>
            logChannelDeliveryAliasFailure(delivery, "payload", error),
          )
          return delivery
        })()
        return await channelDeliveryPromise
      }

      const admitWebhook = async (): Promise<Response> => {
        const channelDelivery = await resolveChannelDelivery()
        context = withAgentChannelDelivery(context, channelDelivery)
        if (registration.channelId) {
          bindAgentChannelTriggerState(request, registration.channelId, {
            keyPrefix: `${channelState.keyPrefix}channel-state:`,
            state: channelState.state,
          })
          if (webhookDeliveryState) bindAgentChannelWebhookState(request, registration.channelId)
          if (webhookDeliveryState && hasAgentWebhookQueue(webhookDeliveryState.state)) {
            bindAgentChannelTriggerQueue(
              request,
              registration.channelId,
              createQueuedChannelDispatch(agent, request, registration, webhookId, { keyPrefix: webhookDeliveryState.keyPrefix, state: webhookDeliveryState.state }, handlerOptions, webhookQueue),
            )
          }
        }
        // `channelState.transaction()` writes in `invoke` commit with this delivery's admission, or when it is accepted without one.
        const stateCommit = registration.channelId ? createAgentChannelStateCommit(channelState.state) : undefined
        let stateCommitDeferred = false
        try {
          const input = createAgentWebhookTriggerInput(request, registration, rawBody)
          const invocation = await resolveAgentTriggerInvocationWithResolvedContext(
            // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
            agent as never,
            // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
            createExecutionContext(context as never) as never,
            trigger.id,
            input,
            {
              rawBody: rawBodyBytes,
              receivedAt: webhookReceivedAt,
              ...(stateCommit ? { channelStateCommit: stateCommit } : {}),
            },
          )
          if (isResolvedAgentTriggerHandledInvocation(invocation)) {
            if (invocation.response.status < 400) await settleAgentChannelStateCommit(stateCommit)
            await recordChannelDeliveryEvidence(channelDelivery, { type: "accepted" })
            if (!waitUntil) await context.flushWaitUntil?.()
            return await observeHandledChannelDeliveryResponse(invocation.response, channelDelivery)
          }
          if (invocation.webhook?.response !== undefined && !isResponse(invocation.webhook.response)) {
            return await terminalChannelDeliveryResponse(
              channelDelivery,
              createJsonErrorResponse(500, "Webhook response must be a Response."),
            )
          }
          if (invocation.webhook?.busy === "steer" && (invocation.webhook.concurrencyKey === undefined || invocation.webhook.concurrencyLimit === undefined)) {
            return await terminalChannelDeliveryResponse(
              channelDelivery,
              createJsonErrorResponse(500, 'Webhook busy: "steer" requires concurrencyKey and concurrencyLimit.'),
            )
          }
          if (invocation.webhook?.busy === "steer" && invocation.task !== undefined) {
            return await terminalChannelDeliveryResponse(
              channelDelivery,
              createJsonErrorResponse(500, 'Webhook busy: "steer" sends input to a running Invocation. It does not run a task.'),
            )
          }
          if (
            (invocation.webhook?.concurrencyKey !== undefined || invocation.webhook?.concurrencyLimit !== undefined) &&
            (await hasActiveWorkflowRuntime(agent, context))
          ) {
            return await terminalChannelDeliveryResponse(
              channelDelivery,
              createJsonErrorResponse(503, "Webhook concurrency ownership requires inline Agent execution."),
            )
          }
          const webhookState = invocation.webhook ? webhookDeliveryState : undefined
          if (invocation.webhook && !webhookState) {
            return await terminalChannelDeliveryResponse(
              channelDelivery,
              createJsonErrorResponse(503, "Durable Agent state is required for webhook delivery ownership."),
            )
          }
          if (invocation.webhook?.concurrencyLimit !== undefined && webhookState) {
            const { concurrencyKey, deliveryId } = invocation.webhook
            if (!deliveryId?.trim()) {
              return await terminalChannelDeliveryResponse(
                channelDelivery,
                createJsonErrorResponse(500, "Webhook delivery ownership requires a non-empty deliveryId."),
              )
            }
            if (concurrencyKey !== undefined && !concurrencyKey.trim()) {
              return await terminalChannelDeliveryResponse(
                channelDelivery,
                createJsonErrorResponse(500, "Webhook delivery ownership requires a non-empty concurrencyKey when configured."),
              )
            }
            const concurrencyLimit = positiveWebhookConcurrencyLimit(invocation.webhook.concurrencyLimit)!
            if (!hasAgentWebhookQueue(webhookState.state)) {
              return await terminalChannelDeliveryResponse(
                channelDelivery,
                createJsonErrorResponse(503, "Persistent webhook concurrency requires a queue-capable Agent state provider."),
              )
            }
            const backendId = await resolveWebhookStateBackendId(webhookState.state)
            const persistedInvocation = {
              ...persistedWebhookInvocation({
                ...(invocation.agent ? { agent: invocation.agent } : {}),
                input: invocation.input,
                run: invocation.run,
                ...(invocation.task !== undefined ? { task: invocation.task } : {}),
                ...(invocation.trigger.prepare ? { requiresPrepare: true as const } : {}),
              }, Boolean(invocation.webhook.rehydrate)),
              ...(channelWebhookEventTarget(invocation.trigger.definition) ? { trigger: invocation.trigger.name } : {}),
            }
            const persistable = isJsonSafe(persistedInvocation)
            // A task or `prepare` runs from the stored input, so the queue never calls `invoke` again.
            if (!persistable && (invocation.task !== undefined || invocation.trigger.prepare)) {
              return await terminalChannelDeliveryResponse(
                channelDelivery,
                createJsonErrorResponse(500, `Trigger "${invocation.trigger.id}" uses prepare or a task, so its queued input and run metadata must be JSON-serializable.`),
              )
            }
            const delivery = persistedWebhookRequest(
              deliveryId,
              channelDelivery.delivery.id,
              request,
              rawBody,
              webhookId,
              { ...invocation.webhook, concurrencyLimit },
              webhookState.keyPrefix,
              routeAgentIdentity(handlerOptions)?.name || "agent",
              persistable ? persistedInvocation : undefined,
              Boolean(invocation.webhook.rehydrate),
            )
            if (invocation.webhook.busy === "steer") {
              const webhookQueueState = webhookState.state
              const outcome = await steerQueuedWebhookDelivery(
                webhookQueueState,
                activeInvocationScope,
                backendId,
                delivery,
                invocation.input,
                waitUntil,
                async (reserved) => {
                  if (reserved) {
                    // The existing delivery remains queued; this invocation was
                    // not admitted, so discard its staged Channel State.
                    await releaseAgentChannelStateCommit(stateCommit)
                    return Response.json({
                      accepted: true,
                      duplicate: false,
                      ok: true,
                      queued: true,
                    })
                  }
                  const queued = await admitAgentChannelStateCommit(stateCommit, webhookQueue, {
                    backendId,
                    options: handlerOptions,
                    scope: webhookState.keyPrefix,
                    state: webhookQueueState,
                  }, delivery)
                  return Response.json({ accepted: queued, duplicate: !queued, ok: true, queued })
                },
                async () => {
                  await settleAgentChannelStateCommit(stateCommit)
                },
              )
              if (outcome) {
                // A steered delivery is only committed after the active invocation
                // completes successfully. If it fails, release the staged decision
                // so the retry can re-evaluate it.
                if (outcome.settlement) {
                  // The settlement owns the staged commit after this route returns.
                  stateCommitDeferred = true
                  context.waitUntil(
                    outcome.settlement.then(async completed => {
                      if (!completed) await releaseAgentChannelStateCommit(stateCommit)
                    }),
                  )
                } else if (outcome.response.ok && !outcome.invalidState && !outcome.duplicate) {
                  await settleAgentChannelStateCommit(stateCommit)
                } else if (outcome.invalidState || outcome.duplicate) {
                  await releaseAgentChannelStateCommit(stateCommit)
                }
                if (outcome.queued) registerQueue(backendId, webhookState.keyPrefix, webhookQueueState, handlerOptions)
                if (outcome.settlement) {
                  await recordChannelDeliveryEvidence(channelDelivery, {
                    type: "queued",
                    runId: invocation.run?.runId,
                  })
                  context.waitUntil(
                    outcome.settlement.then(async (completed) => {
                      await recordChannelDeliveryEvidence(
                        channelDelivery,
                        completed ? { type: "completed", runId: invocation.run?.runId } : { type: "retrying", runId: invocation.run?.runId },
                      )
                    }),
                  )
                } else
                  await recordChannelDeliveryEvidence(channelDelivery, {
                    type: outcome.invalidState ? "failed" : outcome.queued ? "queued" : outcome.response.ok ? "completed" : "rejected",
                    runId: invocation.run?.runId,
                  })
                if (outcome.queued || outcome.settlement) detachAgentChannelDelivery(channelDelivery)
                // A steered, queued or duplicate delivery gets `webhook.response`; busy and failed answers keep theirs.
                const webhookResponse = !outcome.invalidState && outcome.response.ok
                  ? cloneWebhookResponse(invocation.webhook.response)
                  : undefined
                return webhookResponse ?? outcome.response
              }
            }
            const queued = await admitAgentChannelStateCommit(stateCommit, webhookQueue, {
              backendId,
              options: handlerOptions,
              scope: webhookState.keyPrefix,
              state: webhookState.state,
            }, delivery)
            if (queued) detachAgentChannelDelivery(channelDelivery)
            await recordChannelDeliveryEvidence(channelDelivery, {
              type: queued ? "queued" : "duplicate",
              runId: invocation.run?.runId,
            })
            return webhookReceipt(invocation.webhook, { accepted: queued, duplicate: !queued, ok: true, queued })
          }
          let webhookLock: Lock | null = null
          let deliveryClaimKey: string | undefined
          let concurrencyTtlMs = defaultWebhookConcurrencyTtlMs
          if (invocation.webhook && webhookState) {
            const { concurrencyKey, deliveryId } = invocation.webhook
            if (!deliveryId?.trim()) {
              return await terminalChannelDeliveryResponse(
                channelDelivery,
                createJsonErrorResponse(500, "Webhook delivery ownership requires a non-empty deliveryId."),
              )
            }
            if (concurrencyKey !== undefined && !concurrencyKey.trim()) {
              return await terminalChannelDeliveryResponse(
                channelDelivery,
                createJsonErrorResponse(500, "Webhook delivery ownership requires a non-empty concurrencyKey when configured."),
              )
            }
            concurrencyTtlMs = positiveWebhookDuration(invocation.webhook.concurrencyTtlMs, defaultWebhookConcurrencyTtlMs, "concurrencyTtlMs")
            deliveryClaimKey = webhookOwnershipKey(webhookState.keyPrefix, "delivery", deliveryId)
            if ((await webhookState.state.get(deliveryClaimKey)) === true) {
              await releaseAgentChannelStateCommit(stateCommit)
              await channelDelivery.event({ type: "duplicate", runId: invocation.run?.runId })
              return webhookReceipt(invocation.webhook, { accepted: false, duplicate: true, ok: true })
            }
            if (concurrencyKey !== undefined) {
              webhookLock = await webhookState.state.acquireLock(webhookOwnershipKey(webhookState.keyPrefix, "lease", concurrencyKey), concurrencyTtlMs)
              if (!webhookLock) {
                return await terminalChannelDeliveryResponse(channelDelivery, Response.json({ accepted: false, busy: true, ok: true }, { status: 503 }))
              }
            }
            let claimed: boolean
            try {
              claimed = await webhookState.state.setIfNotExists(deliveryClaimKey, true)
            } catch (error) {
              if (webhookLock) await webhookState.state.releaseLock(webhookLock)
              throw error
            }
            if (!claimed) {
              if (webhookLock) await webhookState.state.releaseLock(webhookLock)
              await releaseAgentChannelStateCommit(stateCommit)
              await channelDelivery.event({ type: "duplicate", runId: invocation.run?.runId })
              return webhookReceipt(invocation.webhook, { accepted: false, duplicate: true, ok: true })
            }
          }
          // Without the webhook queue, `prepare` and a task run before the webhook is answered.
          // A handled answer, such as `ignored()`, is the webhook response.
          let prepared: Awaited<ReturnType<typeof prepareAgentTriggerInvocation<ViteAgentRouteRuntimeConfig>>>
          try {
            prepared = await prepareAgentTriggerInvocation(invocation, routeAgentInvocationName(agent, routeAgentIdentity(handlerOptions)))
          } catch (error) {
            if (webhookLock && webhookState) await webhookState.state.releaseLock(webhookLock)
            if (deliveryClaimKey && webhookState) await webhookState.state.delete(deliveryClaimKey)
            throw error
          }
          if (isResolvedAgentTriggerHandledInvocation(prepared)) {
            if (webhookLock && webhookState) await webhookState.state.releaseLock(webhookLock)
            // A 5xx answer lets the provider retry the delivery.
            if (prepared.response.status >= 500 && deliveryClaimKey && webhookState) await webhookState.state.delete(deliveryClaimKey)
            if (prepared.response.status < 400) await settleAgentChannelStateCommit(stateCommit)
            await recordChannelDeliveryEvidence(channelDelivery, { type: "accepted" })
            if (!waitUntil) await context.flushWaitUntil?.()
            return await observeHandledChannelDeliveryResponse(prepared.response, channelDelivery)
          }
          const executionAgent: AgentInput<ViteAgentRouteRuntimeContext> = prepared.agent ?? agent
          const runInput = prepared.input
          const deliveryRunContext = withAgentChannelDelivery(
            createRuntimeContext(
              request,
              invocation.run,
              waitUntil,
              handlerOptions.cloudflare,
              handlerOptions.runtime,
              handlerOptions.capabilities,
              prepared.agent ? taskAgentIdentity(prepared.agent) : routeAgentIdentity(handlerOptions),
            ),
            channelDelivery,
          )
          const runContext = deliveryClaimKey
            ? { ...deliveryRunContext, [queuedAgentInvocation]: { reopenFailed: true, retryPending: false } }
            : deliveryRunContext
          await recordChannelDeliveryEvidence(channelDelivery, {
            type: "accepted",
            runId: invocation.run?.runId,
          })
          await recordChannelDeliveryEvidence(channelDelivery, {
            type: "invocation.started",
            runId: invocation.run?.runId,
          })
          const ownershipAbort = webhookLock ? new AbortController() : undefined
          let stopHeartbeat: (() => void) | undefined
          if (webhookLock && webhookState && ownershipAbort) {
            stopHeartbeat = startWebhookLockHeartbeat(webhookState.state, webhookLock, concurrencyTtlMs, () => {
              ownershipAbort.abort(agentDiagnostics.AGENT_R0843({ message: "[vitehub] Webhook concurrency ownership was lost during Agent execution." }))
            })
          }
          let dispatch!: (accepted: boolean) => void
          const dispatchGate = new Promise<boolean>((resolve) => {
            dispatch = resolve
          })
          const task = dispatchGate.then(async (accepted) => {
            if (!accepted) return
            let ran = false
            try {
              let durableHandoff = false
              await runWithRuntimeCloudflareEnv(runContext, async () => {
                try {
                  const result = await runAgentWithContext(
                    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                    executionAgent as never,
                    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                    runContext as never,
                    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                    {
                      ...runInput,
                      context: {
                        ...runInput.context,
                        [agentChannelDeliveryWorkflowContextKey]: {
                          channelId: registration.channelId,
                          deliveryId: channelDelivery.delivery.id,
                          provider: registration.provider,
                          state: workflowCustody ? "chat" : webhookDeliveryState ? "webhook" : "chat",
                          ...(registration.stateScope === undefined ? {} : { stateScope: registration.stateScope }),
                        },
                      },
                      ...(ownershipAbort
                        ? {
                            abortSignal: runInput.abortSignal
                              ? AbortSignal.any([runInput.abortSignal, ownershipAbort.signal])
                              : ownershipAbort.signal,
                          }
                        : {}),
                    } as never,
                  )
                  if (!isWorkflowRun(result) || result.status === "completed") {
                    ran = true
                    await runContext.flushWaitUntil?.()
                  } else if (result.status === "queued" || result.status === "running") {
                    ran = true
                    durableHandoff = true
                    await recordChannelDeliveryEvidence(channelDelivery, {
                      type: "queued",
                      runId: invocation.run?.runId,
                    })
                    detachAgentChannelDelivery(channelDelivery)
                  } else {
                    throw agentDiagnostics.AGENT_R0844({ message: typeof result.error?.message === "string" ? result.error.message : `Agent Workflow returned ${result.status}.` })
                  }
                } finally {
                  stopHeartbeat?.()
                  if (webhookLock && webhookState) {
                    await webhookState.state.releaseLock(webhookLock)
                  }
                }
              })
              if (durableHandoff) return
              await settleAgentChannelStateCommit(stateCommit)
              await settleChannelDeliveryInvocation(channelDelivery, "completed", "completed", {
                runId: invocation.run?.runId,
              })
            } catch (error) {
              await releaseAgentChannelStateCommit(stateCommit)
              if (!ran && deliveryClaimKey && webhookState) await webhookState.state.delete(deliveryClaimKey)
              await settleChannelDeliveryInvocation(channelDelivery, "failed", "failed", {
                error: channelDeliveryError(error),
                runId: invocation.run?.runId,
              })
              throw error
            }
          })
          try {
            stateCommitDeferred = true
            context.waitUntil(task)
            dispatch(true)
          } catch (error) {
            stateCommitDeferred = false
            await releaseAgentChannelStateCommit(stateCommit)
            dispatch(false)
            stopHeartbeat?.()
            if (webhookLock && webhookState) await webhookState.state.releaseLock(webhookLock)
            if (deliveryClaimKey && webhookState) await webhookState.state.delete(deliveryClaimKey)
            throw error
          }
          return webhookReceipt(invocation.webhook, { accepted: true, ok: true })
        } catch (error) {
          await channelDelivery.event({ error: channelDeliveryError(error), type: "failed" })
          const response = toHttpErrorResponse(error)
          if (response) return response
          throw error
        } finally {
          if (!stateCommitDeferred) await releaseAgentChannelStateCommit(stateCommit)
        }
      }
      if (trigger.id !== "chat.message") {
        // With durable webhook State, the verified request is stored first, so a slow admission
        // can be answered with 202 and a stopped process leaves the request for the next one.
        const ackTimeoutMs = webhookDeliveryState && isDurableAgentState(webhookDeliveryState.state)
          ? resolveWebhookAckTimeoutMs(registration.ackTimeoutMs)
          : undefined
        if (!webhookDeliveryState || ackTimeoutMs === undefined) return await admitWebhook()
        const inboxFields = {
          agentName: context.agentIdentity?.name || "agent",
          ...(registration.channelId ? { channelId: registration.channelId } : {}),
          deliveryScope: webhookDeliveryState.keyPrefix,
          provider: registration.provider,
        }
        let inbox: WebhookInbox
        try {
          inbox = await openWebhookInbox(webhookDeliveryState, {
            priorAttempts: (handlerOptions as AgentChannelWebhookRouteOptions & { [webhookInboxPriorAttempts]?: number })[webhookInboxPriorAttempts],
            id: await webhookInboxId(request, rawBodyBytes),
            receivedAt: new Date(webhookReceivedAt).toISOString(),
            request: { body: rawBody, headers: requestHeaders(request), method: request.method, url: request.url },
            webhookId,
          }, webhookStartedAt + ackTimeoutMs)
        }
        catch (error) {
          // Without a stored request, the route waits for admission as before.
          console.error(JSON.stringify({ scope: "vitehub.channel.delivery", event: "inbox.open.failed", ...inboxFields, error: channelDeliveryError(error) }))
          return await admitWebhook()
        }
        if (inbox.duplicate) {
          // The first request has not stored its copy, and may never. The provider has to send it again.
          if (!inbox.stored) {
            return Response.json({ accepted: false, duplicate: true, ok: false }, { headers: { "cache-control": "no-store", "retry-after": "1", "x-vitehub-webhook-duplicate": "1" }, status: 503 })
          }
          return Response.json({ accepted: true, deferred: true, ok: true }, { headers: { "cache-control": "no-store", "x-vitehub-webhook-duplicate": "1" }, status: 202 })
        }
        return await acknowledgeWebhookAdmission(admitWebhook(), inbox, webhookStartedAt + ackTimeoutMs, inboxFields, waitUntil)
      }

      const webhookDeadlineAbort = maximumInvocationDeadline === undefined ? undefined : new AbortController()
      const chatWebhookTask = (async () => {
        const baseChatOptions = getAgentChatOptions(agent)
        const adapters = await resolveChatAdapters(baseChatOptions, context)
        webhookDeadlineAbort?.signal.throwIfAborted()
        const adapterName = resolveChatAdapterName(adapters, registration)
        const adapter = adapterName ? adapters[adapterName] : undefined
        if (!adapter) {
          return await terminalChannelDeliveryResponse(
            await resolveChannelDelivery(),
            createJsonErrorResponse(500, `Agent chat webhook "${webhookId}" does not have a matching chat adapter.`),
          )
        }

        try {
          const chatOptions = getChannelChatOptions(agent, registration.channelId, baseChatOptions)
          const burst = chatSteerBurst(chatOptions) !== undefined
          const queued = ["serial", "queue"].includes(chatOptions?.concurrency ?? "")
          const storeQueuedDelivery = adapter.name === "telegram"
          let queuedForBurst = false
          const handler = await createChatWebhookHandler(
            agent,
            context,
            registration,
            adapterName!,
            adapter,
            chatOptions,
            handlerOptions,
            maximumInvocationDeadline,
            chatDeliveryState,
            resolveChannelDelivery,
            burst || (queued && storeQueuedDelivery) ? async (enqueue) => {
              const delivery = await resolveChannelDelivery()
              if (enqueue) queuedForBurst = burst
              return storeQueuedDelivery ? delivery.delivery.id : undefined
            } : undefined,
          )
          webhookDeadlineAbort?.signal.throwIfAborted()
          const chatTasks: Promise<unknown>[] = []
          const response = await handler(request, {
            propagateHandlerErrors: true,
            waitUntil: (task) => {
              chatTasks.push(task)
              context.waitUntil(task.catch(() => undefined))
            },
          })
          if (response.status === 401 || response.status === 403) return response
          const channelDelivery = await resolveChannelDelivery()
          if (!channelDelivery.claimed && !channelDelivery.duplicate) {
            const ignored =
              (queued || burst) &&
              response.ok &&
              (await response
                .clone()
                .json()
                .then((body) => isRuntimeRecord(body) && body.ignored === true)
                .catch(() => false))
            if (!response.ok) {
              await recordChannelDeliveryEvidence(channelDelivery, { status: response.status, type: response.status >= 500 ? "failed" : "rejected" })
            } else if (ignored) {
              // Chat answered that it ignored the webhook, so no message handler runs.
              await recordChannelDeliveryEvidence(channelDelivery, { reason: "unhandled", status: response.status, type: "rejected" })
            } else if (queued) {
              // Chat SDK may evict or expire queued entries without exposing
              // their identity. Record transport acceptance until a drain
              // claims this delivery instead of promising durable queue custody.
              await recordChannelDeliveryEvidence(channelDelivery, { type: "accepted" })
              context.waitUntil(settleUnclaimedChatDelivery(channelDelivery, chatTasks, () => true))
            } else {
              // The answer only acknowledges the webhook. Chat handles the message after it, so the outcome comes later.
              await recordChannelDeliveryEvidence(channelDelivery, { status: response.status, type: "acknowledged" })
              context.waitUntil(settleUnclaimedChatDelivery(channelDelivery, chatTasks, () => queuedForBurst))
            }
          }
          if (chatOptions?.stream === false && hasExplicitNonStreamingMessages(agent, registration.channelId)) {
            await context.flushWaitUntil?.()
          }
          return response
        } catch (error) {
          const response = toHttpErrorResponse(error)
          if (response?.status === 401 || response?.status === 403) return response
          const channelDelivery = await resolveChannelDelivery()
          // A handler that claimed the delivery recorded its own outcome. The error can come from another message of the batch.
          if (!channelDelivery.duplicate && !channelDelivery.claimed) await channelDelivery.event({ error: channelDeliveryError(error), type: "failed" })
          if (response) return response
          throw error
        }
      })()
      return await enforceChatInvocationTimeout(
        chatWebhookTask,
        maximumInvocationDeadline === undefined ? undefined : Math.max(0, maximumInvocationDeadline - Date.now()),
        webhookDeadlineAbort,
      )
    })
  }
  handler.declaredPathMatcher = createDeclaredWebhookPathMatcher(agent)
  handler.channelIds = async (request, handlerOptions = {}) => {
    const context = createRuntimeContext(
      request,
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    return await runWithRuntimeCloudflareEnv(context, async () => (await agentWebhookRegistrations(agent, context))
      .map(({ registration }) => registration.channelId || registration.id || registration.provider))
  }
  handler.channels = async (request, handlerOptions = {}, channel) => {
    const context = createRuntimeContext(
      request,
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const channels = new Map<string, AgentChannelInfo>()
      const simulatedIds = new Set(simulatedChannels(agent).map(channel => channel.id))
      const agentName = routeAgentIdentity(handlerOptions)?.name
      for (const { registration, trigger } of await agentWebhookRegistrations(agent, context)) {
        const id = registration.channelId || registration.id || registration.provider
        if ((channel !== undefined && channel !== id) || channels.has(id)) continue
        const chatOptions = getChannelChatOptions(agent, registration.channelId, getAgentChatOptions(agent))
        const state = await resolveChatState(chatOptions, context, registration, handlerOptions)
        const custom = Boolean(agentChannelOptions(agent)[id]?.history)
        const simulated = simulatedIds.has(id)
        // The page posts to this registration's route; a Channel key need not select a registration.
        const simulator = simulated && agentName ? resolveAgentRoutePath(defaultAgentWebhookRoute, { agent: agentName, webhook: registration.id || registration.provider }) : undefined
        channels.set(id, {
          conversations: !custom && trigger.id === "chat.message",
          id,
          origin: chatRegistrationOrigin(registration),
          provider: registration.provider,
          retention: channelRetention(chatOptions, state.state),
          simulated,
          ...(simulator ? { simulator } : {}),
        })
      }
      return [...channels.values()]
    })
  }
  const channelContext = async (request: Request, handlerOptions: AgentChannelWebhookRouteOptions, runtimeContext?: AgentRuntimeContext) => createRuntimeContext(
    request,
    undefined,
    await resolveRuntimeWaitUntil(runtimeContext?.waitUntil ?? handlerOptions.waitUntil),
    handlerOptions.cloudflare,
    handlerOptions.runtime,
    handlerOptions.capabilities,
    routeAgentIdentity(handlerOptions),
    runtimeContext,
  )
  const channelRegistration = async (context: ViteAgentRouteRuntimeContext, channel: string) => {
    const match = (await agentWebhookRegistrations(agent, context)).find(({ registration }) => (registration.channelId || registration.id || registration.provider) === channel)
    if (!match) throw agentDiagnostics.AGENT_CHANNELS_NOT_FOUND({ channel: JSON.stringify(channel), problem: "unknown" })
    if (agentChannelOptions(agent)[channel]?.history) throw agentDiagnostics.AGENT_CHANNELS_NO_CONVERSATIONS({ channel: JSON.stringify(channel) })
    return match.registration
  }
  handler.conversation = async (request, input, handlerOptions = {}) => {
    const context = await channelContext(request, handlerOptions)
    return await runWithRuntimeCloudflareEnv(context, async () => await readChannelConversation(agent, context, await channelRegistration(context, input.channel), handlerOptions, {
      attachmentBytes: Math.max(0, Math.min(input.attachmentBytes ?? 0, channelHistoryAttachmentMaxBytes)),
      requireKnown: true,
      signal: input.signal ?? request.signal,
      threadId: input.threadId,
    }))
  }
  handler.threads = async (request, input, handlerOptions = {}) => {
    const context = await channelContext(request, handlerOptions)
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const registration = await channelRegistration(context, input.channel)
      const origin = chatRegistrationOrigin(registration)
      return await channelJournalThreads(agent, context, origin, input.invokers === true)
    })
  }
  handler.channelState = async (request, channel, handlerOptions = {}) => {
    const context = await channelContext(request, handlerOptions)
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const match = (await agentWebhookRegistrations(agent, context)).find(({ registration }) => registration.channelId === channel)
      if (!match) throw agentDiagnostics.AGENT_CHANNELS_NOT_FOUND({ channel: JSON.stringify(channel), problem: "unknown" })
      // The same choice as a webhook delivery: the webhook State, else the chat State.
      let scope = await resolveAgentWebhookState(context, match.registration, handlerOptions)
      if (!scope) {
        const { state, titleKeyPrefix } = await resolveChatState(getChannelChatOptions(agent, channel, getAgentChatOptions(agent)), context, match.registration, handlerOptions)
        scope = { keyPrefix: titleKeyPrefix, state }
      }
      await scope.state.connect()
      return { keyPrefix: `${scope.keyPrefix}channel-state:`, state: scope.state }
    })
  }
  handler.channelStatus = async (request, channel, handlerOptions = {}) => {
    const definition = Object.hasOwn(agentChannelOptions(agent), channel) ? agentChannelOptions(agent)[channel] : undefined
    const status = definition && getAgentChannelStatusDefinition(definition)
    return status ? await status.read(await handler.channelState(request, channel, handlerOptions)) : undefined
  }
  handler.poll = async (request, channel, handlerOptions = {}) => {
    const channelIds = Object.entries(agentChannelOptions(agent)).flatMap(([id, candidate]) => candidate === channel ? [id] : [])
    if (!channelIds.length) return []
    const context = await channelContext(request, handlerOptions, handlerOptions.runtimeContext)
    try {
      await runWithRuntimeCloudflareEnv(context, async () => {
        const registrations = await agentWebhookRegistrations(agent, context)
        for (const channelId of channelIds) {
          const registration = registrations.find(({ registration }) => registration.channelId === channelId)?.registration
          if (!registration) throw invariantError(`each Channel of the Agent, such as ${JSON.stringify(channelId)}, has a webhook registration`)
          // The same State and key prefix as the webhook route, so a poll and a push share the cursor and its lock.
          const webhookState = await resolveAgentWebhookState(context, registration, handlerOptions)
          const channelState = webhookState ?? await (async () => {
            const chatState = await resolveChatState(getChannelChatOptions(agent, channelId, getAgentChatOptions(agent)), context, registration, handlerOptions)
            return { keyPrefix: chatState.titleKeyPrefix, state: chatState.state }
          })()
          if (registration.durableState && !isDurableAgentState(channelState.state)) {
            throw agentDiagnostics.AGENT_CHANNELS_HOST_UNAVAILABLE({ read: "durable" })
          }
          await channelState.state.connect()
          bindAgentChannelTriggerState(context.request, channelId, { keyPrefix: `${channelState.keyPrefix}channel-state:`, state: channelState.state })
          const trigger = (await resolveAgentTriggers(agent as never, context as never))[`${channelId}.poll`]
          if (!trigger) throw invariantError(`a Channel that pollGmailChannel() accepts, such as ${JSON.stringify(channelId)}, has a poll trigger`)
          await trigger.invoke(undefined)
        }
      })
    }
    finally {
      await context.flushWaitUntil?.()
    }
    return channelIds
  }
  handler.deliveries = async (request, webhook, handlerOptions = {}) => {
    const context = createRuntimeContext(
      request,
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const webhookId = webhook ?? fallbackWebhookFromRequest(request)
      const matches = handlerOptions.channelId !== undefined
        ? (await agentWebhookRegistrations(agent, context)).filter(({ registration }) => (registration.channelId || registration.id || registration.provider) === handlerOptions.channelId)
        : [await findAgentWebhookRegistration(agent, context, request, webhookId)].filter(match => match !== undefined)
      const sources = new Map<StateAdapter, Set<string>>()
      const addSource = (state: StateAdapter, scope: string) => {
        const scopes = sources.get(state) ?? new Set<string>()
        scopes.add(scope)
        sources.set(state, scopes)
      }
      for (const { registration } of matches) {
        const chatOptions = getChannelChatOptions(agent, registration.channelId, getAgentChatOptions(agent))
        const webhookState = await resolveAgentWebhookState(context, registration, handlerOptions)
        if (webhookState) addSource(webhookState.state, webhookState.keyPrefix)
        const chatState = await resolveChatState(chatOptions, context, registration, handlerOptions)
        const workflowChatState = await resolveChatState(chatOptions, context, registration, {})
        const fallbackScope = `channel:${context.agentIdentity?.name || "agent"}:${chatRegistrationOrigin(registration)}`
        addSource(chatState.state, chatState.titleKeyPrefix || fallbackScope)
        addSource(workflowChatState.state, workflowChatState.titleKeyPrefix || fallbackScope)
      }
      const inspections = (await Promise.all([...sources].map(async ([state, scopes]) => {
        await state.connect()
        return (await Promise.all([...scopes].map(scope => readAgentChannelDeliveries(state, handlerOptions.limit, scope)))).flat()
      }))).flat()
      return await withDeliveryInvocationIds(
        [...new Map(inspections.map((delivery) => [delivery.id, delivery])).values()]
          .sort((left, right) => right.receivedAt.localeCompare(left.receivedAt))
          .slice(0, handlerOptions.limit ?? 100),
        routeAgentInvocationName(agent, context.agentIdentity),
      )
    })
  }
  handler.warm = async (handlerOptions = {}) => {
    const context = createRuntimeContext(
      new Request("http://vitehub.local/_vitehub/warm"),
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    await runWithRuntimeCloudflareEnv(context, async () => {
      const connectedStates = new Set<StateAdapter>()
      for (const { registration, trigger } of await agentWebhookRegistrations(agent, context)) {
        await matchedWebhookRegistrationRequiresVerification(registration, context, trigger.id !== "chat.message")
        const webhookState = await resolveAgentWebhookState(context, registration, handlerOptions)
        if (webhookState) {
          await webhookState.state.connect()
          connectedStates.add(webhookState.state)
          if (hasAgentWebhookQueue(webhookState.state)) await resolveWebhookStateBackendId(webhookState.state)
        }
        const chatOptions = getChannelChatOptions(agent, registration.channelId, getAgentChatOptions(agent))
        const chatState = await resolveChatState(chatOptions, context, registration, handlerOptions)
        if (!connectedStates.has(chatState.state)) {
          await chatState.state.connect()
          connectedStates.add(chatState.state)
        }
        const workflowChatState = await resolveChatState(chatOptions, context, registration, {})
        if (!connectedStates.has(workflowChatState.state)) {
          await workflowChatState.state.connect()
          connectedStates.add(workflowChatState.state)
        }
      }
    })
  }
  handler.resume = ({ discoveredJournalNames, recoverInterruptedBefore, recoverySweep, ...handlerOptions }: AgentChannelWebhookResumeOptions = {}) => {
    const createQueueContext = async () => createRuntimeContext(
      new Request("http://vitehub.local/_vitehub/webhook-queue"),
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    let sweep: AgentRecoverySweep | undefined
    let stopped = false
    function startSweep(context: ViteAgentRouteRuntimeContext, queues: Parameters<typeof recoverInterruptedWebhookAgentInvocations>[3]) {
      const agentName = firstString(isRuntimeRecord(agent) ? agent.name : undefined, context.agentIdentity?.name)
      if (!recoverySweep || !agentName || sweep || stopped) return
      sweep = startAgentRecoverySweep({
        ...recoverySweep,
        agentName,
        sweep: canRecover => recoverInterruptedWebhookAgentInvocations(agent, context, Date.now() - agentRecoverySweepGraceMs, queues, { waitForBlocked: false, canRecover, discoveredJournalNames }),
      })
    }
    if (recoverySweep?.withoutQueue) {
      const ready = createQueueContext().then(context => startSweep(context, []))
        .catch(error => console.error("[vitehub] Interrupted Agent invocation recovery failed.", error))
      return async () => {
        stopped = true
        await ready
        await sweep?.stop()
      }
    }
    const agentScopePrefix = `webhook:${webhookScopeComponent(routeAgentIdentity(handlerOptions)?.name || "agent")}:`
    let recoveryBefore = recoverInterruptedBefore
    let inboxReplayBefore = recoverInterruptedBefore
    const unregisterChannelTasks = registerChannelTaskQueue(Object.keys(agentChannelOptions(agent)), createChannelTaskQueue(agent, handlerOptions, webhookQueue))
    const stopQueue = webhookQueue.resume(async (registrar) => {
      const context = await createQueueContext()
      const trackedStates = new Set<StateAdapter>()
      const sharedState = handlerOptions.webhookState && !stateResolverOwnsScope(handlerOptions.webhookState)
      if (sharedState && typeof handlerOptions.webhookState !== "function") {
        // SAFETY: Non-resolver webhook state is the state adapter itself.
        const state = handlerOptions.webhookState as StateAdapter
        await state.connect()
        trackedStates.add(state)
      }
      const registrations: AgentWebhookQueueRegistration<AgentChannelWebhookRouteOptions>[] = []
      const inboxes: { keyPrefix: string; state: StateAdapter }[] = []
      for (const { registration } of await agentWebhookRegistrations(agent, context)) {
        const webhookState = await resolveAgentWebhookState(context, registration, handlerOptions)
        if (sharedState && webhookState) trackedStates.add(webhookState.state)
        if (webhookState && isDurableAgentState(webhookState.state)) inboxes.push(webhookState)
        if (webhookState && hasAgentWebhookQueue(webhookState.state)) {
          registrations.push({
            backendId: await resolveWebhookStateBackendId(webhookState.state),
            options: handlerOptions,
            scope: webhookState.keyPrefix,
            state: webhookState.state,
          })
        }
      }
      const recoveryQueues = [
        ...[...trackedStates].filter(hasAgentWebhookQueue).map(state => ({ owns: (scope: string) => scope.startsWith(agentScopePrefix), state })),
        ...registrations.map(({ scope, state }) => ({ owns: (candidate: string) => candidate === scope, state })),
      ]
      if (recoveryBefore !== undefined) {
        // Recover before the queue claims work, so recovery cannot race a resumed delivery.
        await recoverInterruptedWebhookAgentInvocations(agent, context, recoveryBefore, recoveryQueues, { discoveredJournalNames })
          .catch(error => console.error("[vitehub] Interrupted Agent invocation recovery failed.", error))
        resumeInterruptedChatInvocations(agent, context, handlerOptions, recoveryBefore)
          .catch(error => console.error("[vitehub] Interrupted chat invocation resume failed.", error))
        recoveryBefore = undefined
      }
      startSweep(context, recoveryQueues)
      for (const state of trackedStates) registrar.track(state, handlerOptions, agentScopePrefix)
      for (const registration of registrations) await registrar.register(registration)
      if (inboxReplayBefore !== undefined) {
        // Requests that an earlier process stored but did not finish admitting go through the route again.
        void replayWebhookInbox(inboxes, inboxReplayBefore, async (request, webhookId, priorAttempts, receivedAt) => await handler(request, webhookId, { ...handlerOptions, [webhookInboxPriorAttempts]: priorAttempts, [webhookInboxReceivedAt]: receivedAt } as AgentChannelWebhookRouteOptions))
          .catch(error => console.error("[vitehub] Webhook inbox replay failed.", error))
        inboxReplayBefore = undefined
      }
    }, { scopePrefix: agentScopePrefix })
    return async () => {
      stopped = true
      unregisterChannelTasks()
      await sweep?.stop()
      // Admissions answered with 202 get the same grace as active queue deliveries.
      await Promise.all([stopQueue(), drainDeferredWebhookAdmissions({ timeoutMs: webhookQueueStopGraceMs() })])
    }
  }
  return handler
}

const telegramPollingChats = new WeakMap<object, Map<string, Promise<Chat>>>()

async function startChannelChat(chat: Chat): Promise<void> {
  const initialize = Reflect.get(chat, "initialize")
  if (typeof initialize !== "function") {
    throw agentDiagnostics.AGENT_R0845({ message: "[vitehub] The installed Chat SDK does not support starting listener-based Channels." })
  }
  await Reflect.apply(initialize, chat, [])
}

export function createTelegramPollingRouteHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
): (request: Request, options?: AgentTelegramPollingRouteOptions) => Promise<Response> {
  return async (request, handlerOptions = {}) => {
    if (request.method !== "GET") {
      return createJsonErrorResponse(405, "Telegram polling route only accepts GET requests.")
    }

    const context = createRuntimeContext(
      request,
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const channels = isRuntimeRecord(agent.channels) ? agent.channels : {}
      const entries = Object.entries(channels).filter(
        (entry): entry is [string, AgentChannelDefinition] =>
          isRuntimeRecord(entry[1]) &&
          entry[1].kind === "telegram" &&
          entry[1].listener?.kind === "telegram-polling" &&
          entry[1].messages !== false &&
          entry[1].adapter !== undefined,
      )
      if (entries.length === 0) {
        return createJsonErrorResponse(500, "Telegram polling route requires a polling Telegram Channel.")
      }

      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      let chats = telegramPollingChats.get(agent as object)
      if (!chats) {
        chats = new Map()
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        telegramPollingChats.set(agent as object, chats)
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      }
      const chatOptions = getAgentChatOptions(agent)
      await Promise.all(
        entries.map(async ([channelId, channel]) => {
          let chat = chats!.get(channelId)
          if (!chat) {
            chat = (async () => {
              logChannelListener("started", "telegram", channelId)
              try {
                const adapter = await resolveMaybe(channel.adapter, context)
                if (!adapter) {
                  throw agentDiagnostics.AGENT_R0846({ message: `[vitehub] Telegram polling Channel "${channelId}" did not resolve a chat adapter.` })
                }
                const registration = {
                  adapter: channelId,
                  channelId,
                  id: channelId,
                  provider: "telegram",
                }
                const instance = await createChannelChat(
                  agent,
                  context,
                  registration,
                  channelId,
                  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
                  adapter as Adapter,
                  getChannelChatOptions(agent, channelId, chatOptions),
                  handlerOptions,
                )
                await startChannelChat(instance)
                logChannelListener("completed", "telegram", channelId)
                return instance
              } catch (error) {
                logChannelListener("failed", "telegram", channelId, {
                  error: channelDeliveryError(error),
                })
                throw error
              }
            })()
            chats!.set(channelId, chat)
            chat.catch(() => chats!.delete(channelId))
          }
          await chat
        }),
      )
      return Response.json({ ok: true, polling: entries.length })
    })
  }
}

export function createDiscordGatewayHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
): (request: Request, options: AgentDiscordGatewayRouteOptions) => Promise<Response | null> {
  return async (request, handlerOptions) => {
    if (request.method !== "GET") {
      return createJsonErrorResponse(405, "Discord Gateway route only accepts GET requests.")
    }

    const context = createRuntimeContext(
      request,
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const chatOptions = getAgentChatOptions(agent)
      const adapters = await resolveChatAdapters(chatOptions, context)
      const discordAdapters = resolveDiscordAdapters(adapters)
      const entries = discordAdapters.filter(([, adapter]) => !isSimulatedChatAdapter(adapter))
      if (entries.length === 0 && discordAdapters.length > 0) return null
      if (entries.length === 0) {
        return createJsonErrorResponse(500, "Discord Gateway route requires a Discord chat adapter.")
      }

      const chats: Chat[] = []
      try {
        const responsePromises: Array<Promise<Response>> = []
        for (const [adapterName, adapter] of entries) {
          const startGatewayListener: unknown = Reflect.get(adapter, "startGatewayListener")
          if (typeof startGatewayListener !== "function") {
            return createJsonErrorResponse(500, `Discord chat adapter "${adapterName}" does not expose startGatewayListener().`)
          }

          const registration = (await resolveDiscordWebhookRegistration(agent, context, adapters, adapterName)) || {
            adapter: adapterName,
            channelId: adapterName,
            id: adapterName,
            provider: "discord",
          }
          const chat = await createChannelChat(
            agent,
            context,
            registration,
            adapterName,
            adapter,
            getChannelChatOptions(agent, registration.channelId, chatOptions),
            handlerOptions,
          )
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          await (chat as { initialize?: () => Promise<void> }).initialize?.()
          chats.push(chat)
          const webhookId = registration.id || adapterName
          const webhookUrl = typeof handlerOptions.webhookUrl === "function" ? handlerOptions.webhookUrl(webhookId) : handlerOptions.webhookUrl

          logChannelListener("started", "discord", adapterName)
          responsePromises.push(
            startGatewayListener
              .call(adapter, { waitUntil: context.waitUntil }, handlerOptions.durationMs, handlerOptions.abortSignal, webhookUrl)
              .then((response: Response) => {
                logChannelListener(response.ok ? "completed" : "failed", "discord", adapterName, {
                  status: response.status,
                })
                return response
              })
              .catch((error: unknown) => {
                logChannelListener("failed", "discord", adapterName, {
                  error: channelDeliveryError(error),
                })
                throw error
              }),
          )
        }

        const responses = await Promise.all(responsePromises)
        if (!handlerOptions.webhookUrl) await context.flushWaitUntil?.()
        if (responses.length === 1) return responses[0]!
        const failed = responses.find((response) => !response.ok)
        if (failed) return failed
        return Response.json({ gateways: responses.length, ok: true })
      } finally {
        if (!handlerOptions.webhookUrl) {
          await Promise.allSettled(chats.map((chat) => chat.shutdown()))
        }
      }
    })
  }
}
