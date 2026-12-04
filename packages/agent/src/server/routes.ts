/*
 * Owns the Agent HTTP routes and coordinates runtime, state, and delivery.
 * Chat message conversion, channel history, chat delivery, chat state, transcripts, delivery evidence, the webhook
 * queue, durable steer, interrupted chat recovery, and the HTTP chat route live in separate modules.
 */
import { formatChannelCitationText } from "../internal/channel-citations.ts"
import { isChannelSimulated, isSimulatedChatAdapter, simulatedChatUserId } from "../internal/channel-simulation.ts"
import { agentRecoverySweepGraceMs, startAgentRecoverySweep, type AgentRecoverySweep } from "./recovery-sweep.ts"
import { isDurableAgentState } from "../internal/state-lock.ts"
import { invariantError } from "@vite-hub/internal/invariant"
import { createExecutionContext, isRuntimeDiagnostic } from "@vite-hub/runtime"
import type { LeaseStore } from "@vite-hub/runtime"
import { Chat, ThreadImpl } from "chat"

import {
  portableAgentWorkflowInput,
  resolveAgentTriggerInvocation,
  startAgentInvocation,
} from "../index.ts"
import { runAgentInline, runAgentWithContext, streamAgentInline } from "../internal/agent-run.ts"
import { channelAuthorityCapabilityIds, getAccessCapabilityOptions } from "../capabilities/access.ts"
import { assertChatDeliveryOptions } from "../chat-trigger.ts"
import { createChatMessageTriggerInput, derivedChatTriggerInvoker, markDerivedChatTriggerInvoker, uiMessagesToAgentMessages } from "../chat-message-input.ts"
import { baseAgentCapabilitiesResolver } from "../capability-runtime.ts"
import { createAgentInvocationContextStore } from "../invocation-context.ts"
import { withAgentInvocationResponseOwner } from "../internal/agent-invocation-response-owner.ts"
import { sameInlineInvoker } from "../internal/inline-invoker.ts"
import { isResponse } from "../internal/response.ts"
import { agentInvocationId, queuedAgentInvocation, recoverInterruptedAgentInvocations, runInvocationReference } from "../invocations.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { finalChannelOutputContextKey, requireAgentWorkflowContextKey } from "../internal/final-channel-output.ts"
import { agentChannelHistoryHeader } from "../internal/channel-history.ts"
import { agentChannelSyncProviderHeader } from "../internal/channel-sync.ts"
import { getAgentChannelStatusDefinition } from "../internal/channel-status.ts"
import type { AgentChannelStatus } from "../internal/channel-status.ts"
import { hasResolvedAgentInvokerInput, resolveInputAgentInvoker, resolveAgentInvoker, withResolvedAgentInvokerInput } from "../invoker.ts"
import { bindAgentChannelTriggerState, isResolvedAgentTriggerHandledInvocation, prepareAgentTriggerInvocation, resolveAgentTriggerInvocation as resolveAgentTriggerInvocationWithResolvedContext, resolveAgentTriggers, resolveAgentTriggerInvocationResult, taskAgentIdentity, verifyAgentWebhookRequest, webhookSecretHeader } from "../trigger-runtime.ts"
import { serverVariable } from "../internal/server-variable.ts"
import { admitAgentChannelStateCommit, createAgentChannelStateCommit, releaseAgentChannelStateCommit, settleAgentChannelStateCommit } from "../internal/channel-state.ts"
import { toHttpErrorResponse } from "../http-error.ts"
import { isWorkflowRun } from "../http-response.ts"
import { messageChannelStateContextKey } from "../internal/channels.ts"
import { acceptChannelFormAnswer, channelFormsOf, registerChannelForms } from "../internal/channel-forms.ts"
import { chatMessageHeaderPartType, stripEchoedChatMessageMetadata } from "../internal/chat-message-header.ts"
import { chatFinalReplyContextKey, chatFinishPrimaryReplyTrace } from "../internal/chat-finish-delivery.ts"
import type { ChatFinalReplyMode } from "../internal/chat-finish-delivery.ts"
import { defaultAgentWebhookRoute, resolveAgentRoutePath } from "../internal/routes.ts"
import { requireAtomicAgentStateQueue } from "../internal/state-queue.ts"
import { isAmbiguousAgentWorkflowStartFailure } from "../internal/workflow-start.ts"
import { registerAgentWorkflowRetry } from "../internal/workflow-retry.ts"
import { loadConfiguredAgentWorkflowCapabilities } from "../internal/workflow-runtime-loaders.ts"
import { portableWorkflowCapabilityMask } from "../internal/workflow-portability.ts"
import { hasParsedAgentMessageMeta, parsedAgentMessageMetaState, restoreParsedAgentMessageMeta, withParsedAgentMessageMeta } from "../internal/message-meta.ts"
import { createAgentWebhookQueue, hasAgentWebhookQueue, webhookQueueStopGraceMs } from "../internal/webhook-queue.ts"
import { channelTaskDebounceKey, registerChannelTaskQueue } from "../channel-tasks.ts"
import { agentChannelOptions } from "../internal/agent-definition-options.ts"
import { bindAgentChannelTriggerQueue, bindAgentChannelWebhookState, channelHandlerTriggerName } from "../internal/channel-delivery-handlers.ts"
import type { ChannelTaskQueue } from "../channel-tasks.ts"
import { agentInvocationInputSupport, sendAgentInvocationInput, sendAgentInvocationInputResult } from "../internal/agent-invocation-control.ts"
import { captureAgentInboundBody } from "./request-body.ts"
import { channelWebhookEventTarget } from "../internal/channel-webhook-events.ts"
import { agentWebhookRegistrations, createDeclaredWebhookPathMatcher, createRuntimeContext, resolveRuntimeWaitUntil, routeAgentIdentity, runWithRuntimeCloudflareEnv, webhookRegistrationPaths } from "./route-runtime.ts"
import type { AgentRouteRuntimeOptions, ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext, AgentChannelWebhookRouteOptions } from "./route-runtime.ts"
import { agentChannelDeliveryWorkflowStateResolver } from "./route-handlers.ts"
import { accessChatInput, chatAuthorizationUiMessage, chatFinalDelivery, chatPartType, chatSteeringUiMessage, chatThreadHistoryCache, chatTriggerMessages, createChatTriggerInput, firstString, objectWithoutUndefined, scopeCurrentChatUiMessage } from "./chat-messages.ts"
import {
  boundedChannelHistoryOperation,
  boundedJsonByteLength,
  boundedUtf8ByteLength,
  channelConversationInvocations,
  channelHistoryArchiveMaxBytes,
  channelHistoryAttachmentMaxBytes,
  channelHistoryMessage,
  channelJournalThreads,
  channelRetention,
  channelTranscriptEntry,
  channelTranscriptReadLimit,
  createBadRequest,
  createCollectionChannelHistoryResponse,
  createJsonErrorResponse,
  effectiveTranscripts,
  routeAgentInvocationName,
} from "./channel-history.ts"
import type { AgentChannelConversation, AgentChannelInfo, AgentChannelThread, UserHistory } from "./channel-history.ts"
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
import type { AgentChatStateResolver, AgentChannelDefinition, AgentChannelStateBinding, AgentChannelDeliveryInspection, AgentChatOptions, AgentChatWrapUpOptions, AgentDefinition, AgentInput, AgentInvocationReference, AgentInvoker, AgentMessageDeliveryKind, AgentRunInput, AgentRunMetadata, AgentToolStepItem, AgentRuntimeContext, AgentWaitUntil, AgentWebhookRegistrationDefinition, MaybePromise, ResolvedAgentTriggerDefinition } from "../types.ts"
import { resolveMaybe, parseWebhookPayload, requestHeaders, randomToken } from "./route-support.ts"
import { channelDeliveryError, recordChannelDeliveryEvidence, settleChannelDeliveryInvocation, handledResponseReason, withDeliveryInvocationIds } from "./channel-delivery-evidence.ts"
import { getAgentCapabilities, getAgentChatOptions, getChannelChatOptions, webhookRegistrationPathMatches, findAgentWebhookRegistration, resolveChatAdapterName, chatRegistrationOrigin, stateResolverOwnsScope, resolveChatState } from "./chat-state.ts"
import { channelTranscriptParticipantsKey, channelTranscriptAdmissionKey, createTranscriptRecorder, transcriptRecorders, recordTranscriptsOfThread } from "./chat-transcripts.ts"
import { type AgentChatQueuedFinishExtension, collectAgentOutput, createManualDeliveryProgressUpdater, startChatTypingRefresh, streamAgentOutputToChatText, streamAgentOutputToChatReplies, postDiscordSplitContent, postChatStream, postChatReply, postChatMessage, deleteManualDeliveryPlaceholder, type ManualChatDeliveryState, cloudflareChatInvocationTimeoutMs, postChatErrorFallback, createChatFinishExtension, settleChatFinishDeliveryCallbacks, deliverPrimaryChatReply, flushChatFinishExtensionMessages, skipChatFinishExtensionMessages, withChatFinishExtension, withAgentInvokerRunAnnotation, type ChatTypingRefresh, enforceChatInvocationTimeout } from "./chat-delivery.ts"
import { createAgentWebhookTriggerInput, defaultWebhookConcurrencyTtlMs, webhookScopeComponent, resolveWebhookStateBackendId, resolveAgentWebhookState, webhookOwnershipKey, defaultWebhookQueueRetryMs, positiveWebhookConcurrencyLimit, cloneWebhookResponse, webhookReceipt, persistedWebhookRequest, isJsonSafe, persistedWebhookInvocation, type WebhookActiveInvocationScope, steerQueuedWebhookDelivery, positiveWebhookDuration, hasActiveWorkflowRuntime, startWebhookLockHeartbeat, executeQueuedWebhookDelivery, resolveChatAdapters, queuedTriggerDelivery, createQueuedChannelDispatch } from "./webhook-queue.ts"

// Chat adapters can acknowledge a message and leave their typing placeholder
// visible forever when a Driver or a source provider stalls. Keep the existing
// 28-second delivery budget as the default even when an Agent does not specify
// an explicit timeout.
const defaultChatInvocationTimeoutMs = 28_000
import type { Adapter, ChatConfig, Lock, Message as ChatSdkMessage, MessageContext, QueueEntry, StateAdapter, Thread, WebhookOptions } from "chat"
import type { AgentWebhookQueue, AgentWebhookQueueDelivery, AgentWebhookQueueRegistration, AgentWebhookQueueStateAdapter } from "../internal/webhook-queue.ts"
import type { AgentInvocations } from "../invocations.ts"
import type { AgentChannelDeliveryTracker, AgentChannelDeliveryWorkflowBinding } from "../internal/channel-delivery.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { channelConversationArchive, channelConversationPeople, stitchChannelConversation, type ChannelTranscriptEntry } from "../internal/channel-conversation.ts"
import { acquireRequiredStateLock, mergeDurableSteerInput, type DurableSteerQueueMessage, type DurableSteerErrorDelivery, type DurableSteerQueueEntry, restoreDurableSteerRuntimeContext, durableSteerQueueMaximum, durableSteerRecoveryStartMaximumAttempts, durableSteerPendingQueue, claimDurableSteerPending, acknowledgeDurableSteerPending, durableSteerInvokerKey, durableSteerDeliveryIds, durableSteerMergedDeliveryIds, mergeDurableSteerErrorDeliveries, recordDurableSteerTerminalFailure, failDurableSteerQueue, restoreDurableSteerQueue } from "./durable-steer.ts"
import { type InlineChatInvocation, type InterruptedChatRecord, hostRestartedError, interruptedChatIndexKey, updateInterruptedChatIndex, interruptedChatRetryAttempt, registerInlineChatInvocation, resumeInterruptedChatInvocation, isInterruptedChatRecord } from "./interrupted-chat.ts"
export { createChannelChatRouteHandler } from "./chat-http-route.ts"
export { drainInlineChatInvocations } from "./interrupted-chat.ts"

const webhookInboxPriorAttempts = Symbol("webhookInboxPriorAttempts")
const webhookInboxReceivedAt = Symbol("webhookInboxReceivedAt")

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

function webhookDeliverySourceId(request: Request, provider: string, payload: unknown): string {
  const header = webhookDeliveryHeader(request)
  if (header) return header
  const source = agentChannelDeliverySourceId(provider, payload)
  if (source) return source
  return randomToken()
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

function fallbackWebhookFromRequest(request: Request): string | undefined {
  return new URL(request.url).pathname.split("/").filter(Boolean).at(-1) || undefined
}

function stateResolverSupportsWorkflowCustody(state: unknown): boolean {
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  return (typeof state === "function" || isRuntimeRecord(state)) && (state as { workflowCustody?: unknown }).workflowCustody === true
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
