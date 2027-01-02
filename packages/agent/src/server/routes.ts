/*
 * Owns the Agent HTTP webhook route and coordinates runtime, state, queue, and delivery.
 * Chat SDK webhook execution, Channel history, conversation reads, Discord Gateway, Telegram polling,
 * durable steer, interrupted chat recovery, and the HTTP chat route live in lazy-loaded modules.
 */
import { isChannelSimulated, simulatedChatUserId } from "../internal/channel-simulation.ts"
import { agentRecoverySweepGraceMs, reportAgentRecoveryFailure, startAgentRecoverySweep, type AgentRecoverySweep } from "./recovery-sweep.ts"
import { agentWebhookRouteStartedAt } from "../process-host.ts"
import { isDurableAgentState } from "../internal/state-lock.ts"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { invariantError } from "@vite-hub/internal/invariant"
import { createExecutionContext, detectHost, isRuntimeDiagnostic } from "@vite-hub/runtime"
import { createRuntimeWaitUntilController } from "@vite-hub/runtime/internal/context"
import type { LeaseStore } from "@vite-hub/runtime"
import type { Lock, StateAdapter } from "chat"

import { runAgentWithContext } from "../internal/agent-run.ts"
import { isResponse } from "../internal/response.ts"
import { agentInvocationId, queuedAgentInvocation, recoverInterruptedAgentInvocations } from "../invocations.ts"
import { resolveFallbackAgentInvocations } from "../invocations/app.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { agentChannelHistoryHeader } from "../internal/channel-history.ts"
import { channelSyncProviderHeader } from "@vite-hub/channels/server/internal"
import { getAgentChannelStatusDefinition, type AgentChannelStatus } from "../internal/channel-status.ts"
import {
  bindAgentChannelTriggerState,
  isResolvedAgentTriggerHandledInvocation,
  prepareAgentTriggerInvocation,
  resolveAgentTriggerInvocation as resolveAgentTriggerInvocationWithResolvedContext,
  resolveAgentTriggerInvocationResult,
  resolveAgentTriggers,
  taskAgentIdentity,
  verifyAgentWebhookRequest,
  webhookSecretHeader,
} from "../trigger-runtime.ts"
import { resolveInboundWebhookSecrets } from "@vite-hub/webhooks/verify"
import { admitAgentChannelStateCommit, createAgentChannelStateCommit, releaseAgentChannelStateCommit, settleAgentChannelStateCommit } from "../internal/channel-state.ts"
import { toHttpErrorResponse } from "../http-error.ts"
import { isWorkflowRun } from "../http-response.ts"
import { defaultAgentWebhookRoute, resolveAgentRoutePath } from "../internal/routes.ts"
import { createWebhookQueue, hasWebhookQueue, webhookQueueStopGraceMs, acknowledgeWebhookAdmission, openWebhookInbox, replayWebhookInbox, resolveWebhookAckTimeoutMs, webhookDeliveryHeader, webhookInboxId } from "@vite-hub/channels/server/internal"
import type { WebhookInbox, WebhookQueue, WebhookQueueDelivery, WebhookQueueRegistration } from "@vite-hub/channels/server/internal"
import { drainDeferredWebhookAdmissions } from "@vite-hub/channels/server"
import { channelTaskDebounceKey, registerChannelTaskQueue, type ChannelTaskQueue } from "../channel-tasks.ts"
import { agentChannelOptions } from "../internal/agent-definition-options.ts"
import { bindAgentChannelTriggerQueue, bindAgentChannelWebhookState, channelHandlerTriggerName } from "../internal/channel-delivery-handlers.ts"
import { captureAgentInboundBody } from "./request-body.ts"
import { channelWebhookEventTarget } from "../internal/channel-webhook-events.ts"
import {
  agentWebhookRegistrations,
  createDeclaredWebhookPathMatcher,
  createRuntimeContext,
  resolveRuntimeWaitUntil,
  routeAgentIdentity,
  runWithRuntimeCloudflareEnv,
  webhookRegistrationPaths,
  type AgentChannelWebhookRouteOptions,
  type AgentRouteRuntimeOptions,
  type ViteAgentRouteRuntimeConfig,
  type ViteAgentRouteRuntimeContext,
} from "./route-runtime.ts"
import {
  agentChannelDeliveryWorkflowStateResolver,
  createChannelChatRouteHandler,
  createDiscordGatewayHandler,
  createTelegramPollingRouteHandler,
  drainInlineChatInvocations,
} from "./route-handlers.ts"
import { loadAgentChatRoutes } from "./chat-routes-loader.ts"
import type { AgentChannelConversation, AgentChannelInfo, AgentChannelThread } from "./channel-history.ts"
import {
  agentChannelDeliveryMessageIdentity,
  agentChannelDeliveryPayloadFingerprints,
  agentChannelDeliverySourceId,
  agentChannelDeliveryWorkflowContextKey,
  bindAgentChannelDeliveryMessage,
  bindAgentChannelDeliveryPayload,
  detachAgentChannelDelivery,
  isUntrackedChannelWebhook,
  openAgentChannelDelivery,
  readAgentChannelDeliveries,
  resumeAgentChannelDelivery,
  setAgentChannelDeliveryWorkflowOwnershipResolver,
  setAgentChannelDeliveryWorkflowResolver,
  untrackedAgentChannelDelivery,
  withAgentChannelDelivery,
  type AgentChannelDeliveryTracker,
  type AgentChannelDeliveryWorkflowBinding,
} from "../internal/channel-delivery.ts"
import type {
  AgentCallbackContext,
  AgentChannelDefinition,
  AgentChannelDeliveryInspection,
  AgentChannelStateBinding,
  AgentChatStateResolver,
  AgentInput,
  AgentRunInput,
  AgentRuntimeContext,
  AgentWebhookRegistrationDefinition,
  ResolvedAgentTriggerDefinition,
} from "../types.ts"
import {
  channelRetention,
  createBadRequest,
  createJsonErrorResponse,
  firstString,
  parseWebhookPayload,
  randomToken,
  requestHeaders,
  routeAgentInvocationName,
} from "./route-support.ts"
import { channelDeliveryError, handledResponseReason, recordChannelDeliveryEvidence, settleChannelDeliveryInvocation, withDeliveryInvocationIds } from "./channel-delivery-evidence.ts"
import { chatRegistrationOrigin, findAgentWebhookRegistration, findAgentWebhookRegistrationMatch, getAgentChatOptions, getChannelChatOptions, resolveChatState, stateResolverOwnsScope, webhookRegistrationPathMatches } from "./chat-state.ts"
import {
  cloneWebhookResponse,
  createAgentWebhookTriggerInput,
  createQueuedChannelDispatch,
  defaultWebhookConcurrencyTtlMs,
  defaultWebhookQueueRetryMs,
  executeQueuedWebhookDelivery,
  hasActiveWorkflowRuntime,
  isJsonSafe,
  persistedWebhookInvocation,
  persistedWebhookRequest,
  positiveWebhookConcurrencyLimit,
  positiveWebhookDuration,
  queuedTriggerDelivery,
  resolveAgentWebhookState,
  resolveWebhookStateBackendId,
  startWebhookLockHeartbeat,
  steerQueuedWebhookDelivery,
  webhookOwnershipKey,
  webhookReceipt,
  webhookScopeComponent,
  type AgentWebhookQueueState,
  type WebhookActiveInvocationScope,
} from "./webhook-queue.ts"
import type { AgentInvocations, AgentInvocationStep } from "../invocations.ts"
import type { InterruptedChatRecord } from "./interrupted-chat.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"

export { createChannelChatRouteHandler, createDiscordGatewayHandler, createTelegramPollingRouteHandler, drainInlineChatInvocations }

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
  recoverOnRequest?: boolean
  recoverInterruptedBefore?: number
  discoveredJournalNames?: readonly string[]
  recoverSharedJournal?: boolean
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

async function matchedWebhookRegistrationRequiresVerification(
  registration: AgentWebhookRegistrationDefinition,
  context: ViteAgentRouteRuntimeContext,
  requireConfiguredSecret: boolean,
): Promise<boolean> {
  const secret = registration.secret === undefined ? undefined : await resolveInboundWebhookSecrets<AgentCallbackContext>(registration.secret, context)
  if (registration.signature && typeof registration.signature === "object" && "verify" in registration.signature) return true
  if (registration.secret !== undefined) return secret !== false
  if (registration.signature === "bearer") return true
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

async function terminalChannelDeliveryResponse(
  delivery: AgentChannelDeliveryTracker,
  response: Response,
): Promise<Response> {
  const body: unknown = response.status >= 500 ? await response.clone().json().catch(() => undefined) : undefined
  const error = isRuntimeRecord(body) && typeof body.message === "string" ? body.message : undefined
  await recordChannelDeliveryEvidence(delivery, { ...(error ? { error } : {}), type: error ? "failed" : "rejected" })
  return response
}

async function observeHandledChannelDeliveryResponse(response: Response, delivery: AgentChannelDeliveryTracker): Promise<Response> {
  const terminalType = response.ok ? "completed" : response.status >= 500 ? "failed" : "rejected"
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

function asRouteAgent(agent: unknown): AgentInput<ViteAgentRouteRuntimeContext> {
  // SAFETY: Workflow and route hooks receive the AgentInput registered for this route boundary.
  return agent as AgentInput<ViteAgentRouteRuntimeContext>
}

function asRouteContext(context: unknown): ViteAgentRouteRuntimeContext {
  // SAFETY: Workflow and route hooks receive the ViteAgentRouteRuntimeContext created by this route.
  return context as ViteAgentRouteRuntimeContext
}

function asRuntimeConfigAgent(agent: AgentInput<ViteAgentRouteRuntimeContext>): AgentInput<AgentRuntimeContext<ViteAgentRouteRuntimeConfig>> {
  // SAFETY: ViteAgentRouteRuntimeContext extends AgentRuntimeContext<ViteAgentRouteRuntimeConfig>.
  return agent as AgentInput<AgentRuntimeContext<ViteAgentRouteRuntimeConfig>>
}

function resolveRouteAgentTriggers(agent: AgentInput<ViteAgentRouteRuntimeContext>, context: ViteAgentRouteRuntimeContext) {
  return resolveAgentTriggers<ViteAgentRouteRuntimeConfig>(asRuntimeConfigAgent(agent), context)
}

function runRouteAgentWithContext(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  input: AgentRunInput,
) {
  return runAgentWithContext<ViteAgentRouteRuntimeConfig>(asRuntimeConfigAgent(agent), context, input)
}

function fallbackWebhookFromRequest(request: Request): string | undefined {
  return new URL(request.url).pathname.split("/").filter(Boolean).at(-1) || undefined
}

function stateResolverSupportsWorkflowCustody(state: unknown): boolean {
  // SAFETY: State resolver functions and records may carry an internal workflowCustody marker flag.
  return (typeof state === "function" || isRuntimeRecord(state)) && (state as { workflowCustody?: unknown }).workflowCustody === true
}

function hasChatPlatforms(agent: unknown): boolean {
  return getAgentChatOptions(agent)?.platforms !== undefined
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
  await resolveWorkflowAgentChannelDelivery(asRouteAgent(agent), asRouteContext(context), binding)

export const agentChannelDeliveryWorkflowOwnershipResolver: Parameters<typeof setAgentChannelDeliveryWorkflowOwnershipResolver>[0] = async (agent, context, binding, options) => {
  if (!binding.steer) return
  return await (await loadAgentChatRoutes()).agentChannelDeliveryWorkflowOwnershipResolver(agent, context, binding, options)
}

setAgentChannelDeliveryWorkflowResolver(agentChannelDeliveryWorkflowResolver)
setAgentChannelDeliveryWorkflowOwnershipResolver(agentChannelDeliveryWorkflowOwnershipResolver)

async function recoverInterruptedWebhookAgentInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  before: number,
  queues: { owns: (scope: string) => boolean, state: AgentWebhookQueueState }[],
  options: { waitForBlocked?: boolean, canRecover?: () => boolean, onFailed?: (invocation: { id: string }) => void, discoveredJournalNames?: readonly string[], interruptedSteps?: (id: string, steps: AgentInvocationStep[]) => Promise<void>, recoverSharedJournal?: boolean } = {},
): Promise<void> {
  if (options.canRecover?.() === false || !isRuntimeRecord(agent)) return
  const { discoveredJournalNames, recoverSharedJournal, ...recoveryOptions } = options
  // SAFETY: Agent Definitions own this field; recovery validates it through the journal boundary.
  const journal = recoverSharedJournal ? resolveFallbackAgentInvocations() : agent.invocations as AgentInvocations | false | undefined
  if (!journal) return
  const agentName = firstString(agent.name, context.agentIdentity?.name)
  if (!agentName) return
  const workflowRoute = !recoverSharedJournal && await hasActiveWorkflowRuntime(agent, context)
  if (workflowRoute && !discoveredJournalNames) return
  const discovered = discoveredJournalNames && new Set(discoveredJournalNames)
  const resumed = new Set<string>()
  for (const { owns, state } of queues) {
    if (options.canRecover?.() === false) return
    const scopes = (await state.webhookDeliveryScopes()).filter(scope => discovered || owns(scope))
    let nextIndex = 0
    const workerCount = Math.min(8, scopes.length)
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (nextIndex < scopes.length) {
        if (options.canRecover?.() === false) return
        const scope = scopes[nextIndex++]!
        const deliveries = await state.webhookDeliveries(scope)
        if (options.canRecover?.() === false) return
        for (const delivery of deliveries) {
          if (options.canRecover?.() === false) return
          const run = delivery.invocation?.run
          if (isRuntimeRecord(run) && typeof run.runId === "string" && run.runId) {
            const deliveryAgentName = delivery.invocation?.agentName
            resumed.add(await agentInvocationId(run.runId, deliveryAgentName || agentName))
            if (discovered && !deliveryAgentName) resumed.add(await agentInvocationId(run.runId, undefined))
          }
        }
      }
    }))
    if (options.canRecover?.() === false) return
  }
  await recoverInterruptedAgentInvocations(journal, {
    ...recoveryOptions,
    failureCode: "AGENT_HOST_INTERRUPTED",
    before,
    recover: invocation => {
      if (invocation.annotations?.["vitehub.sharedChat"] === true || invocation.executionMode === "workflow" || invocation.workflow || resumed.has(invocation.id)) return false
      if (!recoverSharedJournal && invocation.agentName === agentName) return !workflowRoute || invocation.executionMode === "inline"
      return Boolean(discovered && invocation.executionMode === "inline" && (!invocation.agentName || !discovered.has(invocation.agentName)))
    },
  }).catch((error: unknown) => {
    if (!recoverSharedJournal || !isRuntimeDiagnostic(error) || error.code !== "AGENT_INVOCATION_POSTGRES_TABLES_MISSING") throw error
  })
}

async function channelTaskTarget(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  handlerOptions: AgentChannelWebhookRouteOptions,
  channel: string,
  task: string,
  triggerName: string | undefined,
) {
  const triggers = await resolveRouteAgentTriggers(agent, context)
  const declaring = Object.values(triggers).filter(trigger =>
    trigger.channelId === channel
    && (triggerName === undefined || trigger.id === `${channel}.${triggerName}`)
    && trigger.tasks !== undefined && Object.hasOwn(trigger.tasks, task))
  if (declaring.length !== 1) {
    throw declaring.length
      ? agentDiagnostics.AGENT_CHANNEL_TASK_TRIGGER_AMBIGUOUS({ channel, task, triggers: declaring.map(trigger => trigger.id).join(", ") })
      : agentDiagnostics.AGENT_CHANNEL_TASK_UNDECLARED({ channel, task, ...(triggerName === undefined ? {} : { trigger: triggerName }) })
  }
  // SAFETY: Exactly one declaring trigger matched above and came from this route's resolved triggers.
  const trigger = declaring[0] as ResolvedAgentTriggerDefinition<ViteAgentRouteRuntimeConfig>
  const registrations = (await agentWebhookRegistrations(agent, context)).filter(match => match.registration.channelId === channel)
  const match = registrations.find(candidate => candidate.trigger.id === trigger.id) ?? registrations[0]
  if (!match) throw agentDiagnostics.AGENT_CHANNEL_WEBHOOK_MISSING({ channel, target: "task", name: task })
  const webhookState = await resolveAgentWebhookState(context, match.registration, handlerOptions)
  if (!webhookState || !hasWebhookQueue(webhookState.state)) {
    throw agentDiagnostics.AGENT_CHANNEL_STATE_QUEUE_UNSUPPORTED({ channel, action: "queue tasks" })
  }
  return { registration: match.registration, trigger, webhookState: { keyPrefix: webhookState.keyPrefix, state: webhookState.state } }
}

async function settleSupersededChannelDeliveries(state: AgentWebhookQueueState, scope: string, fallback: WebhookQueueDelivery[] = []): Promise<void> {
  const pending = (await state.pendingWebhookDeliverySettlements?.(scope) ?? fallback).filter(delivery => Boolean(delivery.channelDeliveryId))
  await mapWithLimit(pending, 8, async (delivery) => {
    const channelDelivery = await resumeAgentChannelDelivery(state, delivery.channelDeliveryId!)
    try {
      await channelDelivery?.event({ type: "superseded" })
      await state.completeWebhookDeliverySettlement?.(scope, delivery.deliveryId)
    }
    finally {
      if (channelDelivery) detachAgentChannelDelivery(channelDelivery)
    }
  })
}

function createChannelTaskQueue(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  handlerOptions: AgentChannelWebhookRouteOptions,
  webhookQueue: WebhookQueue<AgentChannelWebhookRouteOptions, StateAdapter>,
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
          await settleSupersededChannelDeliveries(webhookState.state, webhookState.keyPrefix).catch(() => undefined)
          return admitted
        },
      )
      if (queued) detachAgentChannelDelivery(channelDelivery)
      await recordChannelDeliveryEvidence(channelDelivery, { type: queued ? "queued" : "duplicate", runId })
      return { deliveryId, notBefore: options.notBefore, runId }
    }),
    trigger: (channel, triggerName, input) => withContext(async (context) => {
      const triggers = await resolveRouteAgentTriggers(agent, context)
      const handlerEvent = !Object.hasOwn(triggers, `${channel}.${triggerName}`) && Object.hasOwn(triggers, `${channel}.${channelHandlerTriggerName}`)
        && Object.hasOwn(triggers[`${channel}.${channelHandlerTriggerName}`]!.tasks ?? {}, triggerName)
      const triggerId = `${channel}.${handlerEvent ? channelHandlerTriggerName : triggerName}`
      const trigger = Object.hasOwn(triggers, triggerId) ? triggers[triggerId] : undefined
      if (!trigger) throw agentDiagnostics.AGENT_CHANNEL_TRIGGER_UNKNOWN({ channel, trigger: triggerName })
      const registrations = (await agentWebhookRegistrations(agent, context)).filter(match => match.registration.channelId === channel)
      const match = registrations.find(candidate => candidate.trigger.id === triggerId) ?? registrations[0]
      if (!match) throw agentDiagnostics.AGENT_CHANNEL_WEBHOOK_MISSING({ channel, target: "trigger", name: triggerName })
      const webhookState = await resolveAgentWebhookState(context, match.registration, handlerOptions)
      if (!webhookState || !hasWebhookQueue(webhookState.state)) {
        throw agentDiagnostics.AGENT_CHANNEL_STATE_QUEUE_UNSUPPORTED({ channel, action: "queue triggers" })
      }
      const queueState = { keyPrefix: webhookState.keyPrefix, state: webhookState.state }
      const request = context.request!
      const admit = createQueuedChannelDispatch(agent, request, match.registration, match.registration.id || match.registration.provider, queueState, handlerOptions, webhookQueue)
      bindAgentChannelTriggerState(request, channel, { keyPrefix: `${webhookState.keyPrefix}channel-state:`, state: webhookState.state })
      bindAgentChannelWebhookState(request, channel)
      bindAgentChannelTriggerQueue(request, channel, admit)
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

function simulatedChannels(agent: unknown): Array<{ id: string, kind: string }> {
  if (!isRuntimeRecord(agent) || !isRuntimeRecord(agent.channels)) return []
  return Object.entries(agent.channels).flatMap(([id, channel]) =>
    isRuntimeRecord(channel) && typeof channel.kind === "string" && isChannelSimulated(channel.kind) ? [{ id, kind: channel.kind }] : [])
}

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
  const channel = channelId && Object.hasOwn(channels, channelId) ? channels[channelId] : undefined
  if (!match || !channelId || !isRuntimeRecord(channel) || typeof channel.kind !== "string" || !isChannelSimulated(channel.kind)) return undefined
  const { isSimulatorPlatform, renderSimulatorPage } = await import("@vite-hub/channels/simulator")
  const platform = channel.kind
  if (!isSimulatorPlatform(platform)) return undefined
  const route = new URL(request.url).pathname
  const segments = route.split("/")
  const selector = match.registration.id || match.registration.provider
  const index = webhookRegistrationPathMatches(request, match.registration) ? -1 : segments.lastIndexOf(encodeURIComponent(selector))
  const registrations = index < 0 ? [] : await runWithRuntimeCloudflareEnv(context, () => agentWebhookRegistrations(agent, context))
  const links = index < 0
    ? []
    : simulatedChannels(agent).flatMap(simulatedChannel => {
        const registration = registrations.find(entry => entry.registration.channelId === simulatedChannel.id)?.registration
        if (!registration || !isSimulatorPlatform(simulatedChannel.kind)) return []
        const href = [...segments.slice(0, index), encodeURIComponent(registration.id || registration.provider), ...segments.slice(index + 1)].join("/")
        return [{ current: simulatedChannel.id === channelId, href, name: simulatedChannel.id === simulatedChannel.kind ? undefined : simulatedChannel.id, platform: simulatedChannel.kind }]
      })
  const page = renderSimulatorPage({ agent: routeAgentIdentity(options)?.name || "agent", links, platform, route, user: simulatedChatUserId })
  return new Response(page, { headers: { "cache-control": "no-store", "content-type": "text/html; charset=utf-8" } })
}

export function createChannelWebhookRouteHandler(agent: AgentInput<ViteAgentRouteRuntimeContext>): AgentChannelWebhookRouteHandler {
  let recoverOnWebhook: ((waitUntil: ViteAgentRouteRuntimeContext["waitUntil"]) => void) | undefined
  const activeInvocationScope: WebhookActiveInvocationScope = { owner: "webhook" }
  const webhookQueue = createWebhookQueue<AgentChannelWebhookRouteOptions, StateAdapter>({
    execute: async ({ backendId, delivery, lifecycleSignal, options, state }): Promise<number | undefined> =>
      await executeQueuedWebhookDelivery(agent, state, activeInvocationScope, backendId, delivery, options, lifecycleSignal, webhookQueue),
    settleSuperseded: async ({ scope, state }) => await settleSupersededChannelDeliveries(state, scope),
    resolveBackendId: resolveWebhookStateBackendId,
    resolveWaitUntil: async options => await resolveRuntimeWaitUntil(options.waitUntil),
    retryMs: defaultWebhookQueueRetryMs,
  })
  const registerQueue = (backendId: string, scope: string, state: AgentWebhookQueueState, options: AgentChannelWebhookRouteOptions) =>
    webhookQueue.register({ backendId, options, scope, state })

  const handler: AgentChannelWebhookRouteHandler = async (request, webhook, handlerOptions = {}) => {
    const routeStartedAt = performance.now()
    const webhookStartedAt = Date.now()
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

    const hostWaitUntil = await resolveRuntimeWaitUntil(handlerOptions.waitUntil)
    const pending = !hostWaitUntil && detectHost() === "aws-lambda" ? createRuntimeWaitUntilController() : undefined
    const waitUntil = hostWaitUntil ?? pending?.waitUntil
    let context = createRuntimeContext(
      request,
      undefined,
      waitUntil,
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    recoverOnWebhook?.(context.waitUntil)
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const match = findAgentWebhookRegistrationMatch(agent, request, webhookId)
      if (!match) {
        return createJsonErrorResponse(404, "Unknown ViteHub agent webhook.")
      }

      const { registration, trigger } = match
      if (request.method === "HEAD") {
        return new Response(null, {
          headers: {
            "cache-control": "no-store",
            [channelSyncProviderHeader]: registration.provider,
          },
          status: 204,
        })
      }
      if (request.headers.get(agentChannelHistoryHeader) === "1") {
        const secret = await resolveInboundWebhookSecrets<AgentCallbackContext>(registration.secret, context)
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
        const chatRoutes = await loadAgentChatRoutes()
        return await chatRoutes.createChannelHistoryResponse(agent, context, registration, handlerOptions, request)
      }
      const webhookVerified = await matchedWebhookRegistrationRequiresVerification(registration, context, trigger.id !== "chat.message")
      if (webhookVerified) {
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
      const workflowCustody = await hasActiveWorkflowRuntime(agent, context)
      const needsChatDeliveryState = trigger.id === "chat.message" || workflowCustody || !webhookDeliveryState
      const baseChatOptions = needsChatDeliveryState ? getAgentChatOptions(agent) : undefined
      const chatOptions = needsChatDeliveryState ? getChannelChatOptions(agent, registration.channelId, baseChatOptions) : undefined
      const chatDeliveryState = needsChatDeliveryState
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
      const untracked = isUntrackedChannelWebhook(registration)
      if (!untracked) await deliveryState.state.connect()
      const webhookPayload = untracked ? undefined : parseWebhookPayload(rawBody)
      const messageIdentity = untracked ? undefined : agentChannelDeliveryMessageIdentity(registration.provider, webhookPayload)
      const payloadFingerprints = untracked || trigger.id !== "chat.message" ? [] : await agentChannelDeliveryPayloadFingerprints(webhookPayload)
      let channelDeliveryPromise: Promise<AgentChannelDeliveryTracker> | undefined
      const resolveChannelDelivery = async () => {
        channelDeliveryPromise ??= (async () => {
          const input = {
            agentName: context.agentIdentity?.name || "agent",
            channelId: registration.channelId,
            provider: registration.provider,
            scope: deliveryState.keyPrefix || `channel:${context.agentIdentity?.name || "agent"}:${chatRegistrationOrigin(registration)}`,
            sourceId: webhookDeliverySourceId(request, registration.provider, webhookPayload),
          }
          if (untracked) return untrackedAgentChannelDelivery(input)
          const delivery = await openAgentChannelDelivery(deliveryState.state, input, { waitUntil: context.waitUntil })
          if (messageIdentity) {
            await bindAgentChannelDeliveryMessage(
              deliveryState.state,
              delivery,
              chatRegistrationOrigin(registration),
              messageIdentity.threadId,
              messageIdentity.messageId,
            ).catch((error) => logChannelDeliveryAliasFailure(delivery, "message", error))
          }
          if (payloadFingerprints.length) {
            await bindAgentChannelDeliveryPayload(deliveryState.state, delivery, chatRegistrationOrigin(registration), payloadFingerprints).catch((error) =>
              logChannelDeliveryAliasFailure(delivery, "payload", error),
            )
          }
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
          if (webhookDeliveryState && hasWebhookQueue(webhookDeliveryState.state)) {
            bindAgentChannelTriggerQueue(
              request,
              registration.channelId,
              createQueuedChannelDispatch(agent, request, registration, webhookId, { keyPrefix: webhookDeliveryState.keyPrefix, state: webhookDeliveryState.state }, handlerOptions, webhookQueue),
            )
          }
        }
        const stateCommit = registration.channelId ? createAgentChannelStateCommit(channelState.state) : undefined
        let stateCommitDeferred = false
        try {
          const input = createAgentWebhookTriggerInput(request, registration, rawBody, untracked ? undefined : { value: webhookPayload })
          Object.defineProperty(input, agentWebhookRouteStartedAt, { value: routeStartedAt })
          const invocation = await resolveAgentTriggerInvocationWithResolvedContext(
            // SAFETY: Webhook trigger invocation resolution erases the route agent generic boundary.
            agent as never,
            // SAFETY: createExecutionContext produces the resolved runtime context expected by trigger resolution.
            createExecutionContext(context as never) as never,
            trigger.id,
            input,
            {
              rawBody: rawBodyBytes,
              receivedAt: webhookReceivedAt,
              ...(webhookVerified ? { verifyWebhook: false } : {}),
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
            if (!hasWebhookQueue(webhookState.state)) {
              return await terminalChannelDeliveryResponse(
                channelDelivery,
                createJsonErrorResponse(503, "Persistent webhook concurrency requires an Agent State with a webhook queue: SQLite, libSQL, or Postgres."),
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
                if (outcome.settlement) {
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
                  const result = await runRouteAgentWithContext(
                    executionAgent,
                    runContext,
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
                    },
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
          console.error(JSON.stringify({ scope: "vitehub.channel.delivery", event: "inbox.open.failed", ...inboxFields, error: channelDeliveryError(error) }))
          return await admitWebhook()
        }
        if (inbox.duplicate) {
          if (!inbox.stored) {
            return Response.json({ accepted: false, duplicate: true, ok: false }, { headers: { "cache-control": "no-store", "retry-after": "1", "x-vitehub-webhook-duplicate": "1" }, status: 503 })
          }
          return Response.json({ accepted: true, deferred: true, ok: true }, { headers: { "cache-control": "no-store", "x-vitehub-webhook-duplicate": "1" }, status: 202 })
        }
        return await acknowledgeWebhookAdmission(admitWebhook(), inbox, webhookStartedAt + ackTimeoutMs, inboxFields, waitUntil)
      }

      const chatRoutes = await loadAgentChatRoutes()
      return await chatRoutes.handleChatWebhookRequest({
        agent,
        baseChatOptions,
        chatDeliveryState,
        chatOptions,
        context,
        handlerOptions,
        pendingWaitUntil: pending ? waitUntil : undefined,
        registration,
        request,
        resolveChannelDelivery,
        webhookId,
        webhookStartedAt,
      })
    }).finally(async () => {
      if (!pending) return
      await pending.flushWaitUntil().catch(error => reportAgentRecoveryFailure("[vitehub] Background webhook work failed.", error))
      await webhookQueue.idle()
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
      const simulatedIds = new Set(simulatedChannels(agent).map(simulatedChannel => simulatedChannel.id))
      const agentName = routeAgentIdentity(handlerOptions)?.name
      for (const { registration, trigger } of await agentWebhookRegistrations(agent, context)) {
        const id = registration.channelId || registration.id || registration.provider
        if ((channel !== undefined && channel !== id) || channels.has(id)) continue
        const chatOptions = getChannelChatOptions(agent, registration.channelId, getAgentChatOptions(agent))
        const state = await resolveChatState(chatOptions, context, registration, handlerOptions)
        const custom = Boolean(agentChannelOptions(agent)[id]?.history)
        const simulated = simulatedIds.has(id)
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
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const registration = await channelRegistration(context, input.channel)
      const chatRoutes = await loadAgentChatRoutes()
      return await chatRoutes.readChannelConversation(agent, context, registration, handlerOptions, {
        attachmentBytes: Math.max(0, Math.min(input.attachmentBytes ?? 0, chatRoutes.channelHistoryAttachmentMaxBytes)),
        requireKnown: true,
        signal: input.signal ?? request.signal,
        threadId: input.threadId,
      })
    })
  }
  handler.threads = async (request, input, handlerOptions = {}) => {
    const context = await channelContext(request, handlerOptions)
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const registration = await channelRegistration(context, input.channel)
      const origin = chatRegistrationOrigin(registration)
      const chatRoutes = await loadAgentChatRoutes()
      return await chatRoutes.channelJournalThreads(agent, context, origin, input.invokers === true)
    })
  }
  handler.channelState = async (request, channel, handlerOptions = {}) => {
    const context = await channelContext(request, handlerOptions)
    return await runWithRuntimeCloudflareEnv(context, async () => {
      const match = (await agentWebhookRegistrations(agent, context)).find(({ registration }) => registration.channelId === channel)
      if (!match) throw agentDiagnostics.AGENT_CHANNELS_NOT_FOUND({ channel: JSON.stringify(channel), problem: "unknown" })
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
          const trigger = (await resolveRouteAgentTriggers(agent, context))[`${channelId}.poll`]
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
          if (hasWebhookQueue(webhookState.state)) await resolveWebhookStateBackendId(webhookState.state)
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
  handler.resume = ({ discoveredJournalNames, recoverOnRequest, recoverInterruptedBefore, recoverSharedJournal, recoverySweep, ...handlerOptions }: AgentChannelWebhookResumeOptions = {}) => {
    const createQueueContext = async () => createRuntimeContext(
      new Request("http://vitehub.local/_vitehub/webhook-queue"),
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    const pendingRecoveries = new Set<ReturnType<typeof setTimeout>>()
    let sweep: AgentRecoverySweep | undefined
    let stopped = false
    let installedRecheck: typeof recoverOnWebhook
    const chatEnabled = hasChatPlatforms(agent)
    async function recoverStale(context: ViteAgentRouteRuntimeContext, queues: Parameters<typeof recoverInterruptedWebhookAgentInvocations>[3], resumesChat: boolean, canRecover: () => boolean) {
      const failed = new Set<string>()
      const interruptedSteps = resumesChat && chatEnabled
        ? async (id: string, steps: AgentInvocationStep[]) => await (await loadAgentChatRoutes()).saveInterruptedChatSteps(agent, context, handlerOptions, id, steps)
        : undefined
      try {
        await recoverInterruptedWebhookAgentInvocations(agent, context, Date.now() - agentRecoverySweepGraceMs, queues, { waitForBlocked: false, canRecover, onFailed: invocation => failed.add(invocation.id), discoveredJournalNames, interruptedSteps, recoverSharedJournal })
      }
      finally {
        if (resumesChat && chatEnabled && canRecover()) {
          const retry = loadAgentChatRoutes()
            .then(chatRoutes => chatRoutes.resumeStaleInterruptedChatInvocations(agent, context, handlerOptions, failed))
            .catch(error => reportAgentRecoveryFailure("[vitehub] Interrupted chat invocation resume failed.", error))
          context.waitUntil?.(retry)
        }
      }
    }
    function startSweep(context: ViteAgentRouteRuntimeContext, queues: Parameters<typeof recoverInterruptedWebhookAgentInvocations>[3], resumesChat: boolean) {
      const agentName = firstString(isRuntimeRecord(agent) ? agent.name : undefined, context.agentIdentity?.name)
      if (!recoverySweep || !agentName || sweep || stopped) return
      sweep = startAgentRecoverySweep({
        ...recoverySweep,
        agentName,
        sweep: canRecover => recoverStale(context, queues, resumesChat, canRecover),
      })
    }
    if (recoverySweep?.withoutQueue) {
      const ready = createQueueContext().then(context => startSweep(context, [], false))
        .catch(error => reportAgentRecoveryFailure("[vitehub] Interrupted Agent invocation recovery failed.", error))
      return async () => {
        stopped = true
        await ready
        await sweep?.stop()
      }
    }
    const agentScopePrefix = `webhook:${webhookScopeComponent(routeAgentIdentity(handlerOptions)?.name || "agent")}:`
    let coldStart = recoverOnRequest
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
      const registrations: WebhookQueueRegistration<AgentChannelWebhookRouteOptions, StateAdapter>[] = []
      const inboxes: { keyPrefix: string; state: StateAdapter }[] = []
      for (const { registration } of await agentWebhookRegistrations(agent, context)) {
        const webhookState = await resolveAgentWebhookState(context, registration, handlerOptions)
        if (sharedState && webhookState) trackedStates.add(webhookState.state)
        if (webhookState && isDurableAgentState(webhookState.state)) inboxes.push(webhookState)
        if (webhookState && hasWebhookQueue(webhookState.state)) {
          registrations.push({
            backendId: await resolveWebhookStateBackendId(webhookState.state),
            options: handlerOptions,
            scope: webhookState.keyPrefix,
            state: webhookState.state,
          })
        }
      }
      const recoveryQueues = [
        ...[...trackedStates].filter(hasWebhookQueue).map(state => ({ owns: (scope: string) => scope.startsWith(agentScopePrefix), state })),
        ...registrations.map(({ scope, state }) => ({ owns: (candidate: string) => candidate === scope, state })),
      ]
      if (recoveryBefore !== undefined) {
        const interruptedSteps = chatEnabled
          ? async (id: string, steps: AgentInvocationStep[]) => await (await loadAgentChatRoutes()).saveInterruptedChatSteps(agent, context, handlerOptions, id, steps)
          : undefined
        const before = recoveryBefore
        await recoverInterruptedWebhookAgentInvocations(agent, context, recoveryBefore, recoveryQueues, { discoveredJournalNames, interruptedSteps, recoverSharedJournal })
          .catch(error => reportAgentRecoveryFailure("[vitehub] Interrupted Agent invocation recovery failed.", error))
        if (chatEnabled) {
          const resume = (pending?: InterruptedChatRecord) => {
            if (stopped) return
            loadAgentChatRoutes()
              .then(chatRoutes => chatRoutes.resumeStartupInterruptedChatInvocations(agent, context, handlerOptions, before, pending, (record, delay) => {
                if (stopped || recoverySweep) return
                const timer = setTimeout(() => {
                  pendingRecoveries.delete(timer)
                  resume(record)
                }, delay)
                timer.unref?.()
                pendingRecoveries.add(timer)
              }))
              .catch(error => reportAgentRecoveryFailure("[vitehub] Interrupted chat invocation resume failed.", error))
          }
          resume()
        }
        recoveryBefore = undefined
      }
      if (coldStart) {
        coldStart = false
        let nextCheck = Date.now() + agentRecoverySweepGraceMs
        recoverOnWebhook = installedRecheck = waitUntil => {
          if (stopped || Date.now() < nextCheck) return
          nextCheck = Date.now() + agentRecoverySweepGraceMs
          const check = recoverStale({ ...context, waitUntil }, recoveryQueues, true, () => !stopped)
            .catch(error => reportAgentRecoveryFailure("[vitehub] Webhook recovery failed.", error))
          waitUntil(check)
        }
        const recovery = recoverStale(context, recoveryQueues, true, () => !stopped)
          .catch(error => reportAgentRecoveryFailure("[vitehub] Cold start recovery failed.", error))
        context.waitUntil?.(recovery)
        await recovery
      }
      startSweep(context, recoveryQueues, true)
      for (const state of trackedStates) registrar.track(state, handlerOptions, agentScopePrefix)
      for (const registration of registrations) await registrar.register(registration)
      if (inboxReplayBefore !== undefined) {
        void replayWebhookInbox(inboxes, inboxReplayBefore, async (request, webhookId, priorAttempts, receivedAt) => await handler(request, webhookId, { ...handlerOptions, [webhookInboxPriorAttempts]: priorAttempts, [webhookInboxReceivedAt]: receivedAt } as AgentChannelWebhookRouteOptions))
          .catch(error => reportAgentRecoveryFailure("[vitehub] Webhook inbox replay failed.", error))
        inboxReplayBefore = undefined
      }
    }, { scopePrefix: agentScopePrefix })
    return async () => {
      stopped = true
      if (recoverOnWebhook === installedRecheck) recoverOnWebhook = undefined
      for (const timer of pendingRecoveries) clearTimeout(timer)
      pendingRecoveries.clear()
      unregisterChannelTasks()
      await sweep?.stop()
      await Promise.all([stopQueue(), drainDeferredWebhookAdmissions({ timeoutMs: webhookQueueStopGraceMs() })])
    }
  }
  return handler
}
