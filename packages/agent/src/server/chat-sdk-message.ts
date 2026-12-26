/*
 * Chat SDK message execution: admits, authorizes, steers, and executes one Chat SDK message inline or durably.
 *
 * This module owns:
 * - bot/filter/access admission and invoker resolution for one Chat SDK message.
 * - inline steer coordination, wrap-up timers, thread observation, and inline/streaming reply execution.
 * - dispatching buffered durable messages to `runDurableChatDelivery`.
 *
 * Callers rely on these invariants:
 * - Bot authors are rejected unless `allowBots: true`.
 * - A Channel with authority capabilities and no chat access resolver refuses all authors and warns once.
 * - Inline steer holds a per-scope owner lock renewed by a heartbeat and settles steered deliveries with the active turn.
 *
 * This module does not construct the `Chat` instance or manage Chat SDK thread lock tracking.
 */
import type { Message as ChatSdkMessage, MessageContext, StateAdapter, Thread } from "chat"

import { resolveAgentTriggerInvocation } from "../index.ts"
import { runAgentInline, streamAgentInline } from "../internal/agent-run.ts"
import { formatChannelCitationText } from "../internal/channel-citations.ts"
import { channelAuthorityCapabilityIds, getAccessCapabilityOptions } from "../capabilities/access.ts"
import { getInputCommandTarget, invokesInputCommand } from "../capabilities/input-commands.ts"
import { assertChatDeliveryOptions, type AgentChatMessageTriggerInput } from "../chat-trigger.ts"
import { createChatMessageTriggerInput, derivedChatTriggerInvoker, markDerivedChatTriggerInvoker, uiMessagesToAgentMessages, type UIMessageLike } from "../chat-message-input.ts"
import { baseAgentCapabilitiesResolver } from "../capability-runtime.ts"
import { createAgentInvocationContextStore } from "../invocation-context.ts"
import { withAgentInvocationResponseOwner } from "../internal/agent-invocation-response-owner.ts"
import { inlineChatTurn } from "../internal/inline-chat-step-log.ts"
import { sameInlineInvoker } from "../internal/inline-invoker.ts"
import { agentInvocationId, runInvocationReference, type AgentInvocations } from "../invocations.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { finalChannelOutputContextKey } from "../internal/final-channel-output.ts"
import { resolveAgentInvoker, withResolvedAgentInvokerInput } from "../invoker.ts"
import { isResolvedAgentTriggerHandledInvocation } from "../trigger-runtime.ts"
import { messageChannelStateContextKey } from "../internal/channels.ts"
import { acceptChannelFormAnswer } from "../internal/channel-forms.ts"
import { chatMessageHeaderPartType, stripEchoedChatMessageMetadata } from "../internal/chat-message-header.ts"
import { chatFinalReplyContextKey, chatFinishPrimaryReplyTrace, type ChatFinalReplyMode } from "../internal/chat-finish-delivery.ts"
import { withParsedAgentMessageMeta } from "../internal/message-meta.ts"
import { agentInvocationInputSupport, sendAgentInvocationInput, sendAgentInvocationInputResult } from "../internal/agent-invocation-control.ts"
import {
  agentChannelDeliverySourceValue,
  agentChannelDeliveryTracker,
  openAgentChannelDelivery,
  withAgentChannelDelivery,
  type AgentChannelDeliveryTracker,
} from "../internal/channel-delivery.ts"
import type {
  AgentChatOptions,
  AgentChatWrapUpOptions,
  AgentDefinition,
  AgentInput,
  AgentInvocationReference,
  AgentInvoker,
  AgentMessageDeliveryKind,
  AgentRunInput,
  AgentRunMetadata,
  AgentRuntimeContext,
  AgentToolStepItem,
  AgentWaitUntil,
  AgentWebhookRegistrationDefinition,
} from "../types.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import type { ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import { firstString, randomToken, routeAgentInvocationName, withAgentInvokerRunAnnotation } from "./route-support.ts"
import { channelDeliveryError, recordChannelDeliveryEvidence, settleChannelDeliveryInvocation } from "./channel-delivery-evidence.ts"
import { chatRegistrationOrigin, getAgentCapabilities } from "./chat-state.ts"
import { channelTranscriptAdmissionKey } from "./chat-transcripts.ts"
import {
  accessChatInput,
  chatAuthorizationUiMessage,
  chatFinalDelivery,
  chatPartType,
  chatSteeringUiMessage,
  chatTriggerMessages,
  createChatTriggerInput,
  scopeCurrentChatUiMessage,
} from "./chat-messages.ts"
import {
  collectAgentOutput,
  createChatFinishExtension,
  createManualDeliveryProgressUpdater,
  deleteManualDeliveryPlaceholder,
  deliverPrimaryChatReply,
  enforceChatInvocationTimeout,
  flushChatFinishExtensionMessages,
  postChatErrorFallback,
  postChatMessage,
  postChatReply,
  postChatStream,
  postDiscordSplitContent,
  settleChatFinishDeliveryCallbacks,
  skipChatFinishExtensionMessages,
  startChatTypingRefresh,
  streamAgentOutputToChatReplies,
  streamAgentOutputToChatText,
  withChatFinishExtension,
  type AgentChatQueuedFinishExtension,
  type ChatTypingRefresh,
  type ManualChatDeliveryState,
} from "./chat-delivery.ts"
import { hasActiveWorkflowRuntime, resolveWebhookStateBackendId, startWebhookLockHeartbeat } from "./webhook-queue.ts"
import { hostRestartedError, interruptedChatRetryAttempt, registerInlineChatInvocation, type InlineChatInvocation } from "./interrupted-chat.ts"
import { runDurableChatDelivery } from "./chat-durable-delivery.ts"
import type { createChannelChat } from "./chat-sdk-runtime.ts"

const defaultChatInvocationTimeoutMs = 28_000
const chatWrapUpBeforeMs = 120_000
const chatWrapUpMinimumTimeoutMs = 300_000
const chatWrapUpFirstRetryMs = 50
const chatWrapUpMaximumRetryMs = 5_000

function asRuntimeConfigAgent(agent: AgentInput<ViteAgentRouteRuntimeContext>): AgentInput<AgentRuntimeContext<ViteAgentRouteRuntimeConfig>> {
  // SAFETY: ViteAgentRouteRuntimeContext extends AgentRuntimeContext<ViteAgentRouteRuntimeConfig>.
  return agent as AgentInput<AgentRuntimeContext<ViteAgentRouteRuntimeConfig>>
}

function streamRouteAgentInline(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  input: AgentRunInput,
  options: { output: "events" },
) {
  return streamAgentInline<ViteAgentRouteRuntimeConfig>(asRuntimeConfigAgent(agent), context, input, options)
}

type ChatSteerOutcome = "accepted" | "deferred" | "failed"

function chatSteerOutcome(result: "accepted" | "invalid-state" | "unavailable" | "unsupported", reason: string = result): { outcome: ChatSteerOutcome, reason?: string } {
  if (result === "accepted") return { outcome: "accepted" }
  return { outcome: result === "invalid-state" ? "failed" : "deferred", reason }
}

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

export function observeChatThread(thread: Thread, delivery: AgentChannelDeliveryTracker): Thread {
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
    // SAFETY: Chat route agents conform to AgentDefinition<ViteAgentRouteRuntimeConfig> when defined.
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

export async function admitChatSdkMessage(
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

export type ChatSdkMessageAdmission = NonNullable<Awaited<ReturnType<typeof admitChatSdkMessage>>>

export async function handleChatSdkMessage(
  createChat: typeof createChannelChat,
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
    }, { waitUntil: context.waitUntil }))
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
      const commandTarget = getInputCommandTarget({ messages: uiMessagesToAgentMessages([currentMessage]) })
      const runsInputCommand = commandTarget && invokesInputCommand(getAgentCapabilities(agent, registration.channelId), commandTarget.text, registration.channelId)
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
        const steersActiveTurn = !runsInputCommand && (sameInlineInvoker(active.invoker, invoker) ||
          (options?.steerFromParticipants === true && active.threadId === thread.id && message.author.isBot !== true))
        if (active.runId && steersActiveTurn) {
          const [steerMessage] = uiMessagesToAgentMessages([chatSteeringUiMessage(currentMessage, message, options)])
          const activeRunId = active.runId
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
              await recordChannelDeliveryEvidence(delivery, { type: "invocation.started", runId: activeRunId })
              if (active.settleDelivery) await active.settleDelivery(delivery)
              else (active.steeredDeliveries ??= []).push(delivery)
            }
            return result
          })
          let steeringTimer: ReturnType<typeof setTimeout> | undefined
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
            const reconciliation = submission.then(async (result) => {
              if (result !== "unsupported" && result !== "unavailable") return
              const fallbacks = active.fallbacks ??= new Map<string, Promise<void>>()
              const deliveryId = delivery.delivery.id
              let fallback = fallbacks.get(deliveryId)
              if (!fallback) {
                fallback = (async () => {
                  await recordSteerDeferral(activeRunId, deferralReason ?? result)
                  try {
                    await waitForInlineChatTurn(active, maximumInvocationDeadline)
                  } catch (error) {
                    await recordChannelDeliveryEvidence(delivery, { error: channelDeliveryError(error), type: "failed" })
                    return
                  }
                  await handleChatSdkMessage(createChat, agent, context, registration, sourceThread, message, deliveryKind, options, state, simulated, messageContext, maximumInvocationDeadline, true, durableSteerScope)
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
          await recordSteerDeferral(activeRunId, deferralReason ?? outcome)
          if (outcome === "unsupported") await waitForInlineChatTurn(active, inlineWaitDeadline)
          else await pollInlineChatTurn(active, inlineWaitDeadline)
        } else {
          if (active.runId) await recordSteerDeferral(active.runId, runsInputCommand ? "input-command" : "not-invoker")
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
    const invocation = await resolveAgentTriggerInvocation<ViteAgentRouteRuntimeConfig>(asRuntimeConfigAgent(agent), context, "chat.message", input)
    if (isResolvedAgentTriggerHandledInvocation(invocation)) {
      await recordChannelDeliveryEvidence(delivery, { type: "accepted" })
      await recordChannelDeliveryEvidence(delivery, { type: "completed" })
      return
    }

    typing = streamsPhasedReplies || bufferedDelivery ? startChatTypingRefresh(thread, context) : undefined
    assertChatDeliveryOptions(options || {})
    run = invocation.run
    invocationReference = runInvocationReference(routeAgentInvocationName(agent, context.agentIdentity), run)
    if (inlineTurn) inlineTurn.runId = run?.runId
    await recordChannelDeliveryEvidence(delivery, { type: "accepted", runId: run?.runId })
    await recordChannelDeliveryEvidence(delivery, {
      type: "invocation.started",
      runId: run?.runId,
    })
    invocationStarted = true
    if (options?.transcripts) {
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
          (await hasActiveWorkflowRuntime(agent, runContext, true))))
    // SAFETY: Resolved chat trigger invocations provide normalized AgentRunInput payloads.
    const resolvedInvocationInput = invocation.input as AgentRunInput
    if (durableDelivery) {
      const outcome = await runDurableChatDelivery({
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
        takeTyping: () => {
          const handle = typing
          typing = undefined
          return handle
        },
      })
      durableHandoff = outcome.durableHandoff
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
    const inlineRunContext = { ...(run?.runId ? withAgentInvocationResponseOwner(runContext, run.runId) : runContext), [inlineChatTurn]: inlineRestartEntry }
    const configuredThinkingFallback = invocation.metadata?.thinkingFallback
    const thinkingFallback = typeof configuredThinkingFallback === "string" ? formatChannelCitationText(configuredThinkingFallback) : configuredThinkingFallback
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
      await enforceChatInvocationTimeout(
        (async () => {
          const result = bufferedDelivery
            ? await streamRouteAgentInline(agent, inlineRunContext, invocationInput, {
                output: "events",
              })
            : await runAgentInline<ViteAgentRouteRuntimeConfig>(asRuntimeConfigAgent(agent), inlineRunContext, invocationInput)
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
          const result = streamRouteAgentInline(agent, inlineRunContext, invocationInput, {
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
                  const deliveryTask = postChatStream(
                    thread,
                    response,
                    undefined,
                    context.waitUntil,
                    invocationDeadlineAbort?.signal,
                    maximumInvocationDeadline,
                  ).catch(() => discard())
                  commentaryDeliveries?.push(deliveryTask)
                  context.waitUntil(deliveryTask)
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
      if (inlineRestartEntry && !inlineRestartEntry.interrupted) await inlineRestartEntry.forget()
    }
    finally {
      inlineRestartEntry?.finish()
    }
    if (inlineTurn) {
      if (inlineKey && inlineChatTurns.get(inlineKey) === inlineTurn) inlineChatTurns.delete(inlineKey)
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
