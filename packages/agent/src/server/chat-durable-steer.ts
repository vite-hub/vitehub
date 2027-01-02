/*
 * Chat durable steer ownership: resumes and settles durable steered Agent Workflow deliveries for Chat Channels.
 *
 * This module owns:
 * - the Workflow ownership resolver for steered Chat Channel deliveries (`agentChannelDeliveryWorkflowOwnershipResolver`).
 * - the error fallback poster for failed durable steered deliveries (`postDurableSteerErrorFallback`).
 *
 * Callers rely on these invariants:
 * - A delivery with no `binding.steer` returns `undefined` immediately without touching Chat State.
 * - Execution ownership holds both the execution lock and the thread lock, renewed by heartbeats, before claiming
 *   or settling the pending entry.
 * - A lost lock hands off recovery through the `:handoff` lock so queued entries are restored or failed once.
 *
 * This module does not admit inbound chat webhooks or construct the Chat SDK instance itself.
 */
import type { Adapter, Lock, Message as ChatSdkMessage, StateAdapter } from "chat"

import { startAgentInvocation } from "../index.ts"
import { runAgentWithContext } from "../internal/agent-run.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { runInvocationReference } from "../invocations.ts"
import { resolveInputAgentInvoker, withResolvedAgentInvokerInput } from "../invoker.ts"
import { requireAtomicAgentStateQueue } from "../internal/state-queue.ts"
import { isAmbiguousAgentWorkflowStartFailure } from "../internal/workflow-start.ts"
import { registerAgentWorkflowRetry } from "../internal/workflow-retry.ts"
import { loadConfiguredAgentWorkflowCapabilities } from "../internal/workflow-runtime-loaders.ts"
import { hasParsedAgentMessageMeta, restoreParsedAgentMessageMeta } from "../internal/message-meta.ts"
import {
  agentChannelDeliveryWorkflowContextKey,
  resumeAgentChannelDelivery,
  setAgentChannelDeliveryWorkflowOwnershipResolver,
} from "../internal/channel-delivery.ts"
import type { AgentChatMessageTriggerInput } from "../chat-trigger.ts"
import type { AgentDefinition, AgentInput, AgentRunInput, AgentRuntimeContext, AgentWebhookRegistrationDefinition } from "../types.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import type { ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import { agentChannelDeliveryWorkflowStateResolver } from "./route-handlers.ts"
import { routeAgentInvocationName } from "./route-support.ts"
import { getAgentChatOptions, getChannelChatOptions, getChannelDriverKind, resolveChatAdapterName, resolveChatState } from "./chat-state.ts"
import { transcriptRecorders, recordTranscriptsOfThread } from "./chat-transcripts.ts"
import { optionalHistoryAttachments, restoreChatAttachments } from "./chat-attachment-references.ts"
import { postChatErrorFallback } from "./chat-delivery.ts"
import { resolveChatAdapters, startWebhookLockHeartbeat } from "./webhook-queue.ts"
import {
  acknowledgeDurableSteerPending,
  acquireRequiredStateLock,
  claimDurableSteerPending,
  durableSteerMergedDeliveryIds,
  durableSteerPendingQueue,
  failDurableSteerQueue,
  peekDurableSteerEntry,
  recordDurableSteerTerminalFailure,
  replaceDurableSteerQueueHead,
  restoreDurableSteerQueue,
  restoreDurableSteerRuntimeContext,
  type DurableSteerErrorDelivery,
  type DurableSteerQueueEntry,
  type DurableSteerQueueMessage,
} from "./durable-steer.ts"
import type { createChannelChat } from "./chat-sdk-runtime.ts"

type CreateChannelChatFn = typeof createChannelChat

function asRouteAgent(agent: unknown): AgentInput<ViteAgentRouteRuntimeContext> {
  // SAFETY: Workflow ownership hooks receive the AgentInput registered for this route boundary.
  return agent as AgentInput<ViteAgentRouteRuntimeContext>
}

function asRouteContext(context: unknown): ViteAgentRouteRuntimeContext {
  // SAFETY: Workflow ownership hooks receive the ViteAgentRouteRuntimeContext created by this route.
  return context as ViteAgentRouteRuntimeContext
}

function asAgentDefinition(agent: unknown): AgentDefinition | undefined {
  // SAFETY: Route discovery narrows this runtime value to an Agent Definition before steer recovery starts.
  return agent as AgentDefinition | undefined
}

function startRouteAgentInvocation(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  input: AgentRunInput,
) {
  // SAFETY: ViteAgentRouteRuntimeContext extends AgentRuntimeContext<ViteAgentRouteRuntimeConfig>.
  return startAgentInvocation<ViteAgentRouteRuntimeConfig>(agent as AgentInput<AgentRuntimeContext<ViteAgentRouteRuntimeConfig>>, context, input)
}

function runRouteAgentWithContext(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  input: AgentRunInput,
) {
  // SAFETY: Route agents accept AgentRuntimeContext<ViteAgentRouteRuntimeConfig> when invoked with workflow context.
  return runAgentWithContext<ViteAgentRouteRuntimeConfig>(agent as AgentInput<AgentRuntimeContext<ViteAgentRouteRuntimeConfig>>, context, input)
}

export async function postDurableSteerErrorFallback(
  createChat: CreateChannelChatFn,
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
  const adapter: Adapter | undefined = adapterName && Object.hasOwn(adapters, adapterName) ? adapters[adapterName] : undefined
  if (!adapterName || !adapter) {
    throw agentDiagnostics.AGENT_R0805({ message: "[vitehub] Durable steered Channel error delivery could not resolve its configured Chat adapter." })
  }
  const chat = await createChat(agent, deliveryContext, registration, adapterName, adapter, options, {}, undefined, {
    state: state.state,
    titleKeyPrefix: state.keyPrefix,
  })
  const recorder = transcriptRecorders.get(chat)
  const thread = chat.thread(delivery.message.threadId)
  await verifyOwnership?.()
  const delivered = await postChatErrorFallback(
    error,
    recorder ? recordTranscriptsOfThread(thread, recorder, delivery.message.userKey ?? null) : thread,
    // SAFETY: Durable steer error deliveries persist the subset of ChatSdkMessage read by postChatErrorFallback.
    delivery.message as ChatSdkMessage,
    options,
    // SAFETY: Durable steer error deliveries persist the chat trigger input captured on admission.
    restoreChatAttachments(delivery.input, async () => adapter) as AgentChatMessageTriggerInput,
    delivery.run,
    [],
    undefined,
    maximumInvocationDeadline,
    await invocation,
  )
  if (!delivered) throw agentDiagnostics.AGENT_R0806({ message: "[vitehub] Durable steered Channel error fallback was not delivered before its deadline." })
}

export function createDurableSteerWorkflowOwnershipResolver(
  createChat: CreateChannelChatFn,
): Parameters<typeof setAgentChannelDeliveryWorkflowOwnershipResolver>[0] {
  return async (agent, context, binding, options) => {
    if (!binding.steer) return
    const routeAgent = asRouteAgent(agent)
    const routeContext = asRouteContext(context)
    const agentDefinition = asAgentDefinition(agent)
    const registration = {
      channelId: binding.channelId,
      id: binding.channelId,
      provider: binding.provider,
    }
    const handlerOptions = (await agentChannelDeliveryWorkflowStateResolver()?.(routeContext, binding)) || {}
    const resolved = await resolveChatState(
      getChannelChatOptions(routeAgent, binding.channelId, getAgentChatOptions(routeAgent)),
      routeContext,
      registration,
      handlerOptions,
    )
    await resolved.state.connect()
    requireAtomicAgentStateQueue(resolved.state)
    const { claimId, lock: originalLock, pendingQueue: ownedPendingQueue, queue, ttlMs } = binding.steer
    let lock = originalLock
    const executionTtlMs = ttlMs
    const executionKey = `${ownedPendingQueue}:execution:${claimId}`
    if (options?.ownerEnded) await resolved.state.forceReleaseLock(executionKey)
    const executionLock = await acquireRequiredStateLock(resolved.state, executionKey, executionTtlMs)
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
      const extended = await resolved.state.extendLock(lock, ttlMs)
      if (!extended && options?.ownerEnded) {
        if (!(await claimDurableSteerPending(resolved.state, ownedPendingQueue, originalLock.token, claimId))) {
          throw agentDiagnostics.AGENT_R0798({ message: "[vitehub] The ended turn no longer owns the pending delivery." })
        }
        const replacement = await resolved.state.acquireLock(lock.threadId, ttlMs)
        if (!replacement) throw agentDiagnostics.AGENT_R0790({ message: "[vitehub] The ended turn could not acquire the chat lock." })
        lock = replacement
      } else if (!extended) {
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
                    createChat,
                    routeAgent,
                    routeContext,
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
            const restored = await peekDurableSteerEntry(resolved.state, queue)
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
              if (!(await replaceDurableSteerQueueHead(resolved.state, ownedPendingQueue, pending, [recoveredPending], 1))) {
                stopRecoveredHeartbeat()
                await resolved.state.releaseLock(recoveredLock).catch(() => undefined)
                throw agentDiagnostics.AGENT_R0791({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during recovery." })
              }
              if (!(await replaceDurableSteerQueueHead(resolved.state, queue, restored, []))) {
                stopRecoveredHeartbeat()
                await acknowledgeDurableSteerPending(resolved.state, ownedPendingQueue, recoveredPending)
                await resolved.state.releaseLock(recoveredLock).catch(() => undefined)
                throw agentDiagnostics.AGENT_R0792({ message: "[vitehub] Durable steered Channel delivery queue changed while restored ownership was being claimed." })
              }
              let recoveredWorkflowInput = recoveredInput
              if (restored.message.parsedMessageMeta !== undefined) {
                recoveredWorkflowInput = restoreParsedAgentMessageMeta(
                  agentDefinition,
                  recoveredWorkflowInput,
                  restored.message.run,
                  restored.message.parsedMessageMeta,
                )
              }
              const recoveredDerivedInvokerNeedsResolution = restored.message.parsedMessageMeta?.derivedInvoker
                && !hasParsedAgentMessageMeta(agentDefinition, recoveredWorkflowInput, restored.message.run)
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
                await startRouteAgentInvocation(
                  routeAgent,
                  await restoreDurableSteerRuntimeContext(routeContext, restoredMessage),
                  recoveredWorkflowInput,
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
                      await startRouteAgentInvocation(
                        routeAgent,
                        await restoreDurableSteerRuntimeContext(routeContext, restoredMessage),
                        recoveredWorkflowInput,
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
                  if (!(await replaceDurableSteerQueueHead(resolved.state, ownedPendingQueue, recoveredPending, [pending], 1))) {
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
      if (extended) lock.expiresAt = ownerExtensionStartedAt + ttlMs
      pending = await claimDurableSteerPending(resolved.state, ownedPendingQueue, originalLock.token, claimId)
      if (!pending?.message?.input) {
        throw agentDiagnostics.AGENT_R0799({ message: "[vitehub] Durable steered Channel delivery could not claim its persisted Agent Workflow input." })
      }
    } catch (error) {
      if (lock !== originalLock) await resolved.state.releaseLock(lock).catch(() => undefined)
      stopExecutionHeartbeat()
      await resolved.state.releaseLock(executionLock).catch(() => undefined)
      throw error
    }
    // SAFETY: The guard above verified pending.message.input is defined before claiming ownership.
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
      if (!(await replaceDurableSteerQueueHead(resolved.state, ownedPendingQueue, claimedPending, [settlementPending], 1))) {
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
                createChat,
                routeAgent,
                routeContext,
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
        const deliveryIds = new Set<string>()
        if (options?.ownerEnded) deliveryIds.add(binding.deliveryId)
        for (const id of binding.steer?.deliveryIds ?? []) deliveryIds.add(id)
        for (const deliveryId of deliveryIds) {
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
          if (!(await replaceDurableSteerQueueHead(resolved.state, ownedPendingQueue, activePending, [settledPending], 1))) {
            loseOwnership()
            return
          }
          activePending = settledPending
        }
        queued = await peekDurableSteerEntry(resolved.state, queue)
        if (!queued?.message?.input) {
          await resolved.state.releaseLock(lock)
          ownerReleased = true
          if (!(await acknowledgeDurableSteerPending(resolved.state, ownedPendingQueue, activePending))) return
          return
        }
        pendingQueue = durableSteerPendingQueue(queue)
        successorClaimId = crypto.randomUUID()
        let queuedInput = queued.message.input
        if (queued.message.parsedMessageMeta !== undefined) queuedInput = restoreParsedAgentMessageMeta(agentDefinition, queuedInput, queued.message.run, queued.message.parsedMessageMeta)
        const queuedDerivedInvokerNeedsResolution = queued.message.parsedMessageMeta?.derivedInvoker
          && !hasParsedAgentMessageMeta(agentDefinition, queuedInput, queued.message.run)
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
                lock,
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
        if (!(await replaceDurableSteerQueueHead(resolved.state, pendingQueue, activePending, [successorPending], 1))) {
          throw agentDiagnostics.AGENT_R0801({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during successor handoff." })
        }
        pendingPersisted = true
        if (!(await replaceDurableSteerQueueHead(resolved.state, queue, queued, []))) {
          throw agentDiagnostics.AGENT_R0802({ message: "[vitehub] Durable steered Channel delivery queue changed while its successor was being claimed." })
        }
        queuedAcknowledged = true
        successorStartAttempted = true
        await runRouteAgentWithContext(
          routeAgent,
          await restoreDurableSteerRuntimeContext(routeContext, queued.message),
          successorInput,
        )
      } catch (error) {
        if (ownerReleased) return
        if (successorStartAttempted && isAmbiguousAgentWorkflowStartFailure(error) && successorInput && queued?.message) {
          let retryInput = successorInput
          if (queued.message.parsedMessageMeta !== undefined) retryInput = restoreParsedAgentMessageMeta(agentDefinition, retryInput, queued.message.run, queued.message.parsedMessageMeta)
          const retryDerivedInvokerNeedsResolution = queued.message.parsedMessageMeta?.derivedInvoker
            && !hasParsedAgentMessageMeta(agentDefinition, retryInput, queued.message.run)
          if (queued.message.resolvedInvoker && !retryDerivedInvokerNeedsResolution) {
            const retryInvoker = resolveInputAgentInvoker(retryInput.context)
            if (retryInvoker) retryInput = withResolvedAgentInvokerInput(retryInput, retryInvoker)
          }
          const retryMessage = queued.message
          registerAgentWorkflowRetry(
            context,
            new Promise<void>((resolve) => setTimeout(resolve, 10))
              .then(async () =>
                await startRouteAgentInvocation(
                  routeAgent,
                  await restoreDurableSteerRuntimeContext(routeContext, retryMessage),
                  retryInput,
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
                  createChat,
                  routeAgent,
                  routeContext,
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
            if (successorPending.message.parsedMessageMeta !== undefined) retryInput = restoreParsedAgentMessageMeta(agentDefinition, retryInput, successorPending.message.run, successorPending.message.parsedMessageMeta)
            const retryDerivedInvokerNeedsResolution = successorPending.message.parsedMessageMeta?.derivedInvoker
              && !hasParsedAgentMessageMeta(agentDefinition, retryInput, successorPending.message.run)
            if (successorPending.message.resolvedInvoker && !retryDerivedInvokerNeedsResolution) {
              const retryInvoker = resolveInputAgentInvoker(retryInput.context)
              if (retryInvoker) retryInput = withResolvedAgentInvokerInput(retryInput, retryInvoker)
            }
            try {
              await startRouteAgentInvocation(
                routeAgent,
                await restoreDurableSteerRuntimeContext(routeContext, successorPending.message),
                retryInput,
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
          if (!(await replaceDurableSteerQueueHead(resolved.state, pendingQueue, successorPending, [activePending], 1))) {
            throw agentDiagnostics.AGENT_R0804({ message: "[vitehub] Durable steered Channel delivery pending ownership changed during settlement retry." })
          }
        }
        if (queuedAcknowledged && queued?.message?.input) {
          await restoreDurableSteerQueue(resolved.state, queue, queued.message)
        }
        if (options?.ownerEnded) {
          if (lock !== originalLock) await resolved.state.releaseLock(lock).catch(() => undefined)
          throw error
        }
        let retryInput = claimedPending.message.input
        if (claimedPending.message.parsedMessageMeta !== undefined) retryInput = restoreParsedAgentMessageMeta(agentDefinition, retryInput, claimedPending.message.run, claimedPending.message.parsedMessageMeta)
        const retryDerivedInvokerNeedsResolution = claimedPending.message.parsedMessageMeta?.derivedInvoker
          && !hasParsedAgentMessageMeta(agentDefinition, retryInput, claimedPending.message.run)
        if (claimedPending.message.resolvedInvoker && !retryDerivedInvokerNeedsResolution) {
          const retryInvoker = resolveInputAgentInvoker(retryInput.context)
          if (retryInvoker) retryInput = withResolvedAgentInvokerInput(retryInput, retryInvoker)
        }
        try {
          await startRouteAgentInvocation(
            routeAgent,
            await restoreDurableSteerRuntimeContext(routeContext, claimedPending.message),
            retryInput,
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
      restoreInput: (input) => {
        const restored = restoreChatAttachments(input, async () => {
          const adapters = await resolveChatAdapters(getAgentChatOptions(routeAgent), routeContext)
          const name = resolveChatAdapterName(adapters, registration)
          return name === undefined ? undefined : adapters[name]
        })
        const driverKind = getChannelDriverKind(routeAgent, binding.channelId)
        return driverKind === "run" || driverKind === "ask" ? optionalHistoryAttachments(restored, claimedPending.message.run?.messageId) : restored
      },
      retrySettlementFailures: true,
      settlementError: claimedPending.message.settlementError,
      settlementStatus: claimedPending.message.settlementStatus,
      verify,
      settle,
    }
  }
}
