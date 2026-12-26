/*
 * Chat durable delivery: hands a buffered Chat SDK message off to a durable Agent Workflow with optional steer queuing.
 *
 * This module owns:
 * - the durable Workflow handoff for a buffered Chat message, including steer lock acquisition, coalescing,
 *   pending-queue recovery, startup retries, and terminal failure settlement.
 *
 * Callers rely on these invariants:
 * - Requires reconstructable State (`workflowCustodySupported !== false`) before starting Workflow custody.
 * - Returns `{ durableHandoff: true }` whenever Workflow custody or the durable steer queue accepted the delivery.
 * - Releases steer locks and restores reclaimed queue entries if Workflow startup fails before handoff.
 *
 * This module does not admit inbound chat messages, run inline chat turns, or construct Chat SDK instances.
 */
import type { Lock, Message as ChatSdkMessage, StateAdapter, Thread } from "chat"

import { portableAgentWorkflowInput } from "../index.ts"
import { runAgentWithContext } from "../internal/agent-run.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { finalChannelOutputContextKey, requireAgentWorkflowContextKey } from "../internal/final-channel-output.ts"
import { hasResolvedAgentInvokerInput, resolveInputAgentInvoker, withResolvedAgentInvokerInput } from "../invoker.ts"
import { chatFinalReplyContextKey } from "../internal/chat-finish-delivery.ts"
import type { ChatFinalReplyMode } from "../internal/chat-finish-delivery.ts"
import { requireAtomicAgentStateQueue } from "../internal/state-queue.ts"
import { isAmbiguousAgentWorkflowStartFailure } from "../internal/workflow-start.ts"
import { registerAgentWorkflowRetry } from "../internal/workflow-retry.ts"
import { loadConfiguredAgentWorkflowCapabilities } from "../internal/workflow-runtime-loaders.ts"
import { portableWorkflowCapabilityMask } from "../internal/workflow-portability.ts"
import { parsedAgentMessageMetaState, restoreParsedAgentMessageMeta } from "../internal/message-meta.ts"
import { agentChannelDeliveryWorkflowContextKey, detachAgentChannelDelivery } from "../internal/channel-delivery.ts"
import type { AgentChannelDeliveryTracker } from "../internal/channel-delivery.ts"
import type { AgentChatOptions, AgentInput, AgentInvoker, AgentRunInput, AgentRunMetadata, AgentRuntimeContext, AgentWaitUntil, AgentWebhookRegistrationDefinition } from "../types.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import type { ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import { recordChannelDeliveryEvidence } from "./channel-delivery-evidence.ts"
import { chatRegistrationOrigin } from "./chat-state.ts"
import { startChatTypingRefresh, type ChatTypingRefresh } from "./chat-delivery.ts"
import { startWebhookLockHeartbeat } from "./webhook-queue.ts"
import {
  acknowledgeDurableSteerPending,
  acquireRequiredStateLock,
  durableSteerDeliveryIds,
  durableSteerInvokerKey,
  durableSteerMergedDeliveryIds,
  durableSteerPendingQueue,
  durableSteerRecoveryStartMaximumAttempts,
  enqueueDurableSteerEntry,
  failDurableSteerQueue,
  mergeDurableSteerErrorDeliveries,
  mergeDurableSteerInput,
  peekDurableSteerEntry,
  recordDurableSteerTerminalFailure,
  replaceDurableSteerQueueHead,
  restoreDurableSteerQueue,
  type DurableSteerErrorDelivery,
  type DurableSteerQueueEntry,
  type DurableSteerQueueMessage,
} from "./durable-steer.ts"
import { postDurableSteerErrorFallback } from "./chat-durable-steer.ts"
import type { createChannelChat } from "./chat-sdk-runtime.ts"

function runRouteAgentWithContext(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  input: AgentRunInput,
) {
  // SAFETY: ViteAgentRouteRuntimeContext extends AgentRuntimeContext<ViteAgentRouteRuntimeConfig>.
  return runAgentWithContext<ViteAgentRouteRuntimeConfig>(agent as AgentInput<AgentRuntimeContext<ViteAgentRouteRuntimeConfig>>, context, input)
}

export interface RunDurableChatDeliveryParams {
  agent: AgentInput<ViteAgentRouteRuntimeContext>
  batchDeliveryIds: string[]
  context: ViteAgentRouteRuntimeContext
  createChat: typeof createChannelChat
  delivery: AgentChannelDeliveryTracker
  durableSteerScope?: string
  invoker: AgentInvoker
  manualDelivery: boolean
  maximumInvocationDeadline?: number
  message: ChatSdkMessage
  options: AgentChatOptions | undefined
  registration: AgentWebhookRegistrationDefinition
  resolvedInvocationInput: AgentRunInput
  run: AgentRunMetadata | undefined
  runContext: ViteAgentRouteRuntimeContext
  state: { keyPrefix: string; state: StateAdapter; workflowCustodySupported?: boolean; reconciliationWaitUntil?: AgentWaitUntil }
  thread: Thread
  takeTyping: () => ChatTypingRefresh | undefined
}

export async function runDurableChatDelivery(params: RunDurableChatDeliveryParams): Promise<{ durableHandoff: boolean }> {
  const {
    agent,
    batchDeliveryIds,
    context,
    createChat,
    delivery,
    durableSteerScope,
    invoker,
    manualDelivery,
    maximumInvocationDeadline,
    message,
    options,
    registration,
    resolvedInvocationInput,
    run,
    runContext,
    state,
    thread,
  } = params
  let durableHandoff = false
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
    state: "chat" as const,
  }
  const workflowContext = {
    ...resolvedInvocationInput.context,
    [agentChannelDeliveryWorkflowContextKey]: workflowBinding,
    [finalChannelOutputContextKey]: true,
    [requireAgentWorkflowContextKey]: true,
  }
  if (!manualDelivery) Object.assign(workflowContext, { [chatFinalReplyContextKey]: "pending" satisfies ChatFinalReplyMode })
  // SAFETY: Adding workflow context keys and invoker metadata preserves AgentRunInput.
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
      const previous = await peekDurableSteerEntry(state.state, steerQueue)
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
        if (!(await replaceDurableSteerQueueHead(state.state, steerQueue, previous, [queued]))) {
          throw agentDiagnostics.AGENT_R0822({ message: "[vitehub] Durable steered Channel delivery queue changed while its matching invocation was being coalesced." })
        }
      } else {
        await enqueueDurableSteerEntry(state.state, steerQueue, queued)
      }
      durableHandoff = true
      detachAgentChannelDelivery(delivery)
      await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
      if (steerHandoffLock) await state.state.releaseLock(steerHandoffLock).catch(() => undefined)
      return { durableHandoff }
    }
    if (steerLock && steerQueue) {
      const pendingQueue = durableSteerPendingQueue(steerQueue)
      const pending = await peekDurableSteerEntry(state.state, pendingQueue)
      if (pending?.message?.input) {
        await restoreDurableSteerQueue(state.state, steerQueue, pending.message)
        if (!(await acknowledgeDurableSteerPending(state.state, pendingQueue, pending))) {
          throw agentDiagnostics.AGENT_R0823({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during recovery." })
        }
      }
      const previous = await peekDurableSteerEntry(state.state, steerQueue)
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
        await enqueueDurableSteerEntry(state.state, steerQueue, {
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
        })
        reclaimingDeliveryQueued = true
        reclaimedMessage = previous.message
        reclaimedEntry = previous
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
  const durableTyping = params.takeTyping() || startChatTypingRefresh(thread, context)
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
          // SAFETY: workflowSteer.deliveryIds is populated from string delivery IDs on the steer binding.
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
      await enqueueDurableSteerEntry(state.state, durableSteerPendingQueue(steerQueue), steerPending, 1)
      steerPendingPersisted = true
      if (reclaimedEntry && !(await replaceDurableSteerQueueHead(state.state, steerQueue, reclaimedEntry, []))) {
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
    await runRouteAgentWithContext(agent, workflowRunContext, workflowStartInput)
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
                let replacedRecoveryPending = false
                let recoveryReplacementFailed = false
                try {
                  replacedRecoveryPending = await replaceDurableSteerQueueHead(state.state, pendingQueue, expectedRecoveryPending, [recoveryPending], 1)
                } catch {
                  recoveryReplacementFailed = true
                }
                if (!replacedRecoveryPending) {
                  try {
                    const currentPending = await peekDurableSteerEntry(state.state, pendingQueue)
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
                  const recoveryStartInput = workflowInputHasParsedMessageMeta
                    ? restoreParsedAgentMessageMeta(agent, recoveryInput, workflowRun, workflowInputHasParsedMessageMeta)
                    : recoveryInput
                  await runRouteAgentWithContext(agent, workflowRunContext, recoveryStartInput)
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
          return { durableHandoff }
        }
      }
      if (recoveredScopeOwnership) {
        steerStartOwnershipLost = false
        try {
          const recoveredWorkflowInput = workflowInputHasParsedMessageMeta
            ? restoreParsedAgentMessageMeta(agent, workflowInput, workflowRun, workflowInputHasParsedMessageMeta)
            : workflowInput
          await runRouteAgentWithContext(agent, workflowRunContext, recoveredWorkflowInput)
          durableHandoff = true
        } catch (retryError) {
          if (isAmbiguousAgentWorkflowStartFailure(retryError)) {
            durableHandoff = true
          }
        }
        if (durableHandoff) {
          await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
          detachAgentChannelDelivery(delivery)
          return { durableHandoff }
        }
      }
    }
    if (steerLock && steerQueue && steerPending && steerPendingPersisted && steerStartOwnershipLost) {
      durableHandoff = true
      await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
      detachAgentChannelDelivery(delivery)
      return { durableHandoff }
    }
    if (steerLock && steerQueue && steerPending && isAmbiguousAgentWorkflowStartFailure(error)) {
      durableHandoff = true
      await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
      detachAgentChannelDelivery(delivery)
      return { durableHandoff }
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
              async (deliveryItem, failure) =>
                await postDurableSteerErrorFallback(
                  createChat,
                  agent,
                  context,
                  registration,
                  state,
                  deliveryItem,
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
              const settlementRetryInput = workflowInputHasParsedMessageMeta
                ? restoreParsedAgentMessageMeta(agent, workflowInput, workflowRun, workflowInputHasParsedMessageMeta)
                : workflowInput
              await runRouteAgentWithContext(agent, workflowRunContext, settlementRetryInput)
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
            return { durableHandoff }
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
              const settlementRetryInput = workflowInputHasParsedMessageMeta
                ? restoreParsedAgentMessageMeta(agent, workflowInput, workflowRun, workflowInputHasParsedMessageMeta)
                : workflowInput
              await runRouteAgentWithContext(agent, workflowRunContext, settlementRetryInput)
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
            return { durableHandoff }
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
      return { durableHandoff }
    }
    throw error
  } finally {
    for (const stop of stopSteerStartHeartbeats) stop()
    if (steerHandoffLock) await state.state.releaseLock(steerHandoffLock).catch(() => undefined)
  }
  await recordChannelDeliveryEvidence(delivery, { type: "queued", runId: run?.runId })
  detachAgentChannelDelivery(delivery)
  return { durableHandoff }
}
