/*
 * Durable steer: the State queue of chat messages that steer a running Agent Workflow.
 *
 * This module owns:
 * - the queue entry, its steer message, and the error deliveries that the entry carries.
 * - the claim and the acknowledgement of the pending entry, and the restore of the queue after a failed start.
 * - the merge of a newer steer input into an older one.
 * - the error fallback progress of an entry, and the terminal failure of an entry or of the full queue.
 *
 * Callers rely on these invariants:
 * - Only the owner token and the claim ID that wrote the pending entry can claim it again. An owner can also claim
 *   its own entry after it recorded a terminal failure.
 * - Each queue write replaces the head only when the head did not change. When the head changed, the write throws.
 * - An error delivery is marked `reserved` before its post and `delivered` after it. Recovery posts a `reserved`
 *   delivery again, so a fallback post is at least once.
 * - A restore merges a newer entry only when both entries are unsettled and have the same invoker.
 * - `acquireRequiredStateLock` tries again every 10 ms until it gets the lock or the signal aborts.
 *
 * This module does not post chat messages. The caller gives the post as a function. It does not start Invocations.
 */
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { resolveInputAgentInvoker } from "../invoker.ts"
import { requireAtomicAgentStateQueue } from "../internal/state-queue.ts"
import { loadConfiguredAgentWorkflowCapabilities } from "../internal/workflow-runtime-loaders.ts"
import type { ParsedAgentMessageMetaState } from "../internal/message-meta.ts"
import type { ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import { agentChannelDeliveryWorkflowContextKey, resumeAgentChannelDelivery } from "../internal/channel-delivery.ts"
import type { AgentRunInput, AgentRunMetadata } from "../types.ts"
import { serializeErrorForLog } from "./route-support.ts"
import { channelDeliveryError } from "./channel-delivery-evidence.ts"
import type { Lock, StateAdapter } from "chat"
import { agentDiagnostics } from "../agent-diagnostics.ts"

export async function acquireRequiredStateLock(state: StateAdapter, key: string, ttlMs: number, abortSignal?: AbortSignal): Promise<Lock> {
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

export function mergeDurableSteerInput(previous: AgentRunInput | undefined, current: AgentRunInput): AgentRunInput {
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

export interface DurableSteerQueueMessage {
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

export interface DurableSteerErrorDelivery {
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

export interface DurableSteerQueueEntry {
  enqueuedAt?: number
  expiresAt?: number
  message?: DurableSteerQueueMessage
}

export async function restoreDurableSteerRuntimeContext(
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

export const durableSteerQueueMaximum = Number.MAX_SAFE_INTEGER

const durableSteerFallbackProgressWriteAttempts = 2

export const durableSteerRecoveryStartMaximumAttempts = 4

export function durableSteerPendingQueue(queue: string): string {
  return `${queue}:pending`
}

export async function claimDurableSteerPending(state: StateAdapter, queue: string, ownerToken: string, claimId: string): Promise<DurableSteerQueueEntry | null> {
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const pending = (await requireAtomicAgentStateQueue(state).queuePeek(queue)) as DurableSteerQueueEntry | null
  const ownedTerminalFailure =
    pending?.message?.ownerToken === ownerToken && pending.message.settlementStatus === "failed" && pending.message.settlementError !== undefined
  return !pending || (pending.message?.ownerToken === ownerToken && (pending.message.claimId === claimId || ownedTerminalFailure)) ? pending : null
}

export async function acknowledgeDurableSteerPending(state: StateAdapter, queue: string, pending: DurableSteerQueueEntry): Promise<boolean> {
  // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
  return await requireAtomicAgentStateQueue(state).queueReplaceHead(queue, pending as never, [], durableSteerQueueMaximum)
}

export function durableSteerInvokerKey(message: DurableSteerQueueMessage | undefined): string {
  return message?.invokerKey ?? JSON.stringify(resolveInputAgentInvoker(message?.input?.context) ?? null)
}

export function durableSteerDeliveryIds(message: DurableSteerQueueMessage | undefined): string[] {
  const deliveryId = durableSteerPrimaryDeliveryId(message?.input)
  return [...new Set([...(message?.deliveryIds ?? []), ...(deliveryId ? [deliveryId] : [])])]
}

function durableSteerPrimaryDeliveryId(input: AgentRunInput | undefined): string | undefined {
  const binding = input?.context?.[agentChannelDeliveryWorkflowContextKey]
  return isRuntimeRecord(binding) && typeof binding.deliveryId === "string" ? binding.deliveryId : undefined
}

export function durableSteerMergedDeliveryIds(message: DurableSteerQueueMessage | undefined, primaryDeliveryId: unknown): string[] {
  return [...new Set(message?.deliveryIds ?? [])].filter((deliveryId) => deliveryId !== primaryDeliveryId)
}

export function mergeDurableSteerErrorDeliveries(...deliveries: Array<DurableSteerErrorDelivery[] | undefined>): DurableSteerErrorDelivery[] {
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

export async function recordDurableSteerTerminalFailure(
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

export async function failDurableSteerQueue(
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

export async function restoreDurableSteerQueue(state: StateAdapter, queue: string, previous: DurableSteerQueueMessage): Promise<void> {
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
