/*
 * Webhook queue: runs the webhook deliveries that the durable webhook queue stores.
 *
 * This module owns:
 * - the trigger input of a webhook request, and the stored request and Invocation of a delivery.
 * - the Webhook State of a registration and the ownership, steer, and concurrency keys in it.
 * - the execution of a leased delivery: steer, debounce, retry, failure notice, and the lease heartbeats.
 * - the queued dispatch of trigger items and the queue row of an accepted trigger Invocation.
 * - the chat adapters of an Agent and the check for an active Workflow runtime.
 *
 * Callers rely on these invariants:
 * - A delivery runs at most 3 leases. After that, the failure is delivered once and the delivery is not retried.
 * - A delivery has 15 minutes to run unless its input or the chat options set a `timeout`.
 * - A debounced delivery that a later delivery with the same key replaces is completed as `superseded`.
 * - A delivery that is being steered is retried later, and its attempts do not increase.
 * - Only JSON-safe Invocation input is stored. A queued dispatch admits items in order and stops at the first item
 *   that it cannot admit.
 * - A delivery that times out keeps its concurrency fence until its startup returns a controller. After that, the
 *   late Invocation is reconciled for at most 60 seconds, and then the fence is released.
 *
 * This module does not verify webhook signatures, handle the webhook HTTP route, or post chat messages.
 */
import { releaseReconcileRun } from "../internal/github-reconcile-branch.ts"
import { createExecutionContext } from "@vite-hub/runtime"
import { startAgentInvocation } from "../index.ts"
import { awaitAgentInvocationResult } from "../agent-invocation.ts"
import type { AgentInvocationController } from "../agent-invocation.ts"
import { toAgentPublicError } from "../agent-error.ts"
import { channelDeliveryFinishEffectsContextKey } from "../capability-runtime.ts"
import { agentInvocationId, bindAgentInvocations, queuedAgentInvocation, runInvocationReference } from "../invocations.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { isAgentInvocationCancellationError } from "../internal/invocation-cancellation.ts"
import { hasOnlyPortableAgentWorkflowCapabilities } from "../internal/final-channel-output.ts"
import { bindAgentChannelTriggerState, agentTriggerTask, isResolvedAgentTriggerHandledInvocation, prepareAgentTriggerInvocation, resolveAgentTriggerInvocation as resolveAgentTriggerInvocationWithResolvedContext, resolveAgentTriggers, resolveAgentTriggerInvocationResult, taskAgentIdentity, withRehydratedBodyDeliveryId } from "../trigger-runtime.ts"
import { acquireChannelStateLock, admitAgentChannelStateCommit, createAgentChannelStateCommit, releaseAgentChannelStateCommit, settleAgentChannelStateCommit } from "../internal/channel-state.ts"
import type { ReplayChannelResult } from "../channel-replay.ts"
import type { ResolvedAgentTriggerInvocation } from "../trigger-runtime.ts"
import { isWorkflowRun } from "../http-response.ts"
import { loadInstalledAgentWorkflowRuntimeStateModule } from "../internal/workflow-runtime-loaders.ts"
import { hasAgentWebhookQueue } from "../internal/webhook-queue.ts"
import { agentChannelOptions } from "../internal/agent-definition-options.ts"
import { bindAgentChannelTriggerQueue } from "../internal/channel-delivery-handlers.ts"
import type { AgentChannelQueuedDispatch } from "../internal/channel-delivery-handlers.ts"
import { activeAgentInvocation, registerActiveAgentInvocation } from "../internal/agent-invocation-control.ts"
import { createRuntimeContext, resolveRuntimeWaitUntil, routeAgentIdentity, runWithRuntimeCloudflareEnv } from "./route-runtime.ts"
import type { ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext, AgentChannelWebhookRouteOptions } from "./route-runtime.ts"
import { routeAgentInvocationName } from "./channel-history.ts"
import { detachAgentChannelDelivery, openAgentChannelDelivery, resumeAgentChannelDelivery, withAgentChannelDelivery } from "../internal/channel-delivery.ts"
import type { AgentChatOptions, AgentInput, AgentRunInput, AgentRunMetadata, AgentWaitUntil, AgentWebhookRegistrationDefinition, MaybeResolvable, ResolvedAgentTriggerDefinition } from "../types.ts"
import type { Adapter, Lock, StateAdapter } from "chat"
import type { AgentWebhookQueue, AgentWebhookQueueDelivery, AgentWebhookQueueLease, AgentWebhookQueueRegistration, AgentWebhookQueueStateAdapter } from "../internal/webhook-queue.ts"
import type { AgentInvocations } from "../invocations.ts"
import type { AgentChannelDeliveryTracker } from "../internal/channel-delivery.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { resolveMaybe, parseWebhookPayload, requestHeaders } from "./route-support.ts"
import { channelDeliveryError, recordChannelDeliveryEvidence, settleChannelDeliveryInvocation, handledResponseReason } from "./channel-delivery-evidence.ts"
import { getAgentChatOptions, findAgentWebhookRegistration, chatRegistrationOrigin } from "./chat-state.ts"

function githubInstallationId(payload: unknown): number | undefined {
  if (!payload || typeof payload !== "object") return
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const installation = (payload as { installation?: unknown }).installation
  if (!installation || typeof installation !== "object") return
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const id = (installation as { id?: unknown }).id
  return typeof id === "number" ? id : undefined
}

export function createAgentWebhookTriggerInput(request: Request, registration: AgentWebhookRegistrationDefinition, body = ""): Record<string, unknown> {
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

export const defaultWebhookConcurrencyTtlMs = 30_000

export function webhookScopeComponent(value: string): string {
  return encodeURIComponent(value)
}

const webhookStateBackendIds = new WeakMap<StateAdapter, Promise<string>>()

export function resolveWebhookStateBackendId(state: StateAdapter): Promise<string> {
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

export async function resolveAgentWebhookState(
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

export function webhookOwnershipKey(prefix: string, kind: "delivery" | "lease" | "steer" | "steer-lock" | "steer-send-lock", value: string): string {
  return `${prefix}${kind}:${value}`
}

function webhookConcurrencyFenceKey(concurrencyKey: string): string {
  return `webhook-fence:${concurrencyKey}`
}

export const defaultWebhookQueueRetryMs = 1_000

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

export function positiveWebhookConcurrencyLimit(value: number | undefined): number | undefined {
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
export function cloneWebhookResponse(response: Response | undefined): Response | undefined {
  if (!response) return
  try {
    return response.clone()
  }
  catch {
    return
  }
}

export function webhookReceipt(ownership: { response?: Response } | undefined, receipt: Record<string, unknown>): Response {
  return cloneWebhookResponse(ownership?.response) ?? Response.json(receipt)
}

export function persistedWebhookRequest(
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

export function isJsonSafe(value: unknown, seen = new Set<object>()): boolean {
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

export function persistedWebhookInvocation(invocation: { agent?: AgentInput; input: AgentRunInput; run?: unknown; task?: string; requiresPrepare?: boolean }, rehydrate = false): { agentName?: string; input: Record<string, unknown>; run?: unknown; task?: string; requiresPrepare?: true } {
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

export interface WebhookActiveInvocationScope {
  owner: "webhook"
}

export async function steerQueuedWebhookDelivery(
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

export function positiveWebhookDuration(value: number | undefined, fallback: number, name: string): number {
  const duration = value ?? fallback
  if (!Number.isFinite(duration) || duration <= 0) {
    throw agentDiagnostics.AGENT_R0776({ message: `[vitehub] Webhook delivery ownership ${name} must be a positive finite number.` })
  }
  return duration
}

export async function hasActiveWorkflowRuntime(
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

export function startWebhookLockHeartbeat(state: StateAdapter, lock: Lock, ttlMs: number, onLost: () => void): () => void {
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

export async function executeQueuedWebhookDelivery(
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

export async function resolveChatAdapters(options: AgentChatOptions | undefined, context: ViteAgentRouteRuntimeContext): Promise<Record<string, Adapter>> {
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

/** The queue row and Console delivery of an accepted trigger invocation that runs later through the webhook queue. */
export async function queuedTriggerDelivery(options: {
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
 * `dispatch(items, { trigger, queue: true })`: each item goes through the trigger's `invoke` and is admitted to the
 * webhook queue like its own webhook delivery, with the same ownership and debounce. The item's `order` version and
 * its `channelState.transaction()` writes commit with its admission, or when the trigger answers below 400 without a
 * delivery. Items are admitted in order. The first item that cannot be admitted throws, and later items are not admitted.
 */
export function createQueuedChannelDispatch(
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
