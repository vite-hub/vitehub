/*
 * Chat SDK runtime: constructs Chat SDK instances, tracks thread locks, and dispatches inbound message batches.
 *
 * This module owns:
 * - Chat SDK configuration, thread lock tracking, mention claims, and `onMention` Channel handlers.
 * - Batch/serial/coalesced message dispatch into `handleChatSdkMessage`.
 * - Creating the `Chat` instance wired to ViteHub delivery evidence, transcripts, and forms.
 *
 * Callers rely on these invariants:
 * - Simulated adapters disable durable Workflow handoff.
 * - Serial and coalesced runs refresh the Chat SDK thread lock while processing queued messages.
 *
 * This module does not handle HTTP webhook routing, Channel history exports, Discord Gateway, or Telegram polling.
 */
import { loadChatSdk } from "./chat-sdk.ts"
import type { Adapter, Chat, ChatConfig, Lock, Message as ChatSdkMessage, MessageContext, QueueEntry, StateAdapter, Thread } from "chat"
import type { ChannelHandler } from "@vite-hub/channels"
import type { ChatMention } from "@vite-hub/channels/adapters"

import { formatChannelCitationText } from "../internal/channel-citations.ts"
import { isSimulatedChatAdapter } from "../internal/channel-simulation.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { chatChannelHandler, runChannelHandler } from "../internal/chat-channel-handlers.ts"
import { channelFormsOf, registerChannelForms } from "../internal/channel-forms.ts"
import {
  agentChannelDeliveryPayloadFingerprints,
  agentChannelDeliverySourceValue,
  agentChannelDeliveryTracker,
  openAgentChannelDelivery,
  resumeAgentChannelDelivery,
  resumeAgentChannelDeliveryMessage,
  resumeAgentChannelDeliveryPayload,
  withAgentChannelDelivery,
  type AgentChannelDeliveryTracker,
} from "../internal/channel-delivery.ts"
import type {
  AgentChatOptions,
  AgentInput,
  AgentMessageDeliveryKind,
  AgentWaitUntil,
  AgentWebhookRegistrationDefinition,
  MaybePromise,
} from "../types.ts"
import { resolveRuntimeWaitUntil, type AgentChannelWebhookRouteOptions, type ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import { effectiveTranscripts, randomToken } from "./route-support.ts"
import { channelDeliveryError, recordChannelDeliveryEvidence, settleChannelDeliveryInvocation } from "./channel-delivery-evidence.ts"
import { chatRegistrationOrigin, getAgentCapabilities, resolveChatState } from "./chat-state.ts"
import { createTranscriptRecorder, recordTranscriptsOfThread, transcriptRecorders } from "./chat-transcripts.ts"
import { chatThreadHistoryCache, objectWithoutUndefined } from "./chat-messages.ts"
import { admitChatSdkMessage, handleChatSdkMessage, observeChatThread, type ChatSdkMessageAdmission } from "./chat-sdk-message.ts"

const chatMessageMentionRetentionMs = 30 * 24 * 60 * 60 * 1000

function chatSdkOption<K extends keyof AgentChatOptions>(
  options: AgentChatOptions | undefined,
  key: K,
): AgentChatOptions[K] | undefined {
  return options?.[key]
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
  // SAFETY: AgentChatOptions.lockScope accepts both Chat SDK lockScope values and custom scope resolvers at runtime.
  const configuredScope = chatSdkOption(options, "lockScope") as ChatConfig["lockScope"] | undefined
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

export function chatSteerBurst(options: AgentChatOptions | undefined): number | undefined {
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
  const concurrency = chatSdkOption(options, "concurrency")
  const debounceMs = chatSteerBurst(options)
  // SAFETY: Stripping undefined fields from ChatConfig options preserves a valid ChatConfig object.
  return objectWithoutUndefined({
    adapters: { [adapterName]: adapter },
    concurrency: debounceMs !== undefined
      ? { debounceMs, strategy: "burst" }
      : concurrency === "parallel" || concurrency === "steer" ? "concurrent" : concurrency === "serial" ? "queue" : concurrency,
    dedupeTtlMs: chatSdkOption(options, "dedupeTtlMs"),
    fallbackStreamingPlaceholderText,
    identity,
    lockScope: chatSdkOption(options, "lockScope"),
    logger: chatSdkOption(options, "logger"),
    messageHistory: chatSdkOption(options, "messageHistory"),
    state,
    streamingUpdateIntervalMs: options?.loading?.intervalMs ?? chatSdkOption(options, "streamingUpdateIntervalMs"),
    threadHistory: chatSdkOption(options, "threadHistory"),
    transcripts: options?.transcripts,
    userName: options?.userName || "vitehub",
  }) as ChatConfig
}

type AgentMessageDeliveryKindResolver = (message: ChatSdkMessage) => MaybePromise<AgentMessageDeliveryKind | undefined>

async function createChatSdkMessageThread(
  chat: Chat,
  adapter: Adapter,
  state: StateAdapter,
  source: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
): Promise<Thread> {
  const configuredPlaceholderText = options?.loading?.text ?? options?.fallbackStreamingPlaceholderText
  const fallbackStreamingPlaceholderText = typeof configuredPlaceholderText === "string"
    ? formatChannelCitationText(configuredPlaceholderText)
    : configuredPlaceholderText === null
      ? null
      : undefined
  const recorder = transcriptRecorders.get(chat)
  const { ThreadImpl } = await loadChatSdk()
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
    streamingUpdateIntervalMs: options?.loading?.intervalMs ?? chatSdkOption(options, "streamingUpdateIntervalMs"),
    // SAFETY: chatThreadHistoryCache returns the private Chat SDK thread history adapter expected by ThreadImpl.
    threadHistory: chatThreadHistoryCache(source) as Extract<ConstructorParameters<typeof ThreadImpl>[0], { adapter: Adapter }>["threadHistory"],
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
  const serial = chatSdkOption(options, "concurrency") === "serial"
  const durableSteerScope = chatSdkOption(options, "concurrency") === "steer" ? await chatSdkLockKey(adapter, thread.id, options) : undefined
  const burst = chatSteerBurst(options) !== undefined
  const coalesced = chatSdkOption(options, "concurrency") === "queue" || burst
  const mention = chatChannelHandler(agent, registration.channelId, "mention")
  const individualMessages = serial || coalesced || (mention !== undefined && !!messageContext?.skipped.length)
  const accepted: Array<{ message: ChatSdkMessage; thread: Thread; delivery: AgentChannelDeliveryTracker; kind: AgentMessageDeliveryKind; admission: ChatSdkMessageAdmission }> = []
  const messages = individualMessages ? [...(messageContext?.skipped ?? []), message] : [message]
  const requestDelivery = agentChannelDeliveryTracker(context)
  if (requestDelivery && !individualMessages) requestDelivery.claimed = true
  const stopRefreshingLock = individualMessages ? lockTracker.refresh(await chatSdkLockKey(adapter, thread.id, options)) : () => undefined

  try {
    for (const queuedMessage of messages) {
      let claimedDelivery: AgentChannelDeliveryTracker | undefined
      try {
        const queuedThread = individualMessages ? await createChatSdkMessageThread(chat, thread.adapter, state.state, thread, queuedMessage, options) : thread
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
                    }, { waitUntil: context.waitUntil })
                  : undefined)
              : undefined)
          : undefined
        if (requestDelivery && queuedDelivery?.delivery.id === requestDelivery.delivery.id) requestDelivery.claimed = true
        const delivery = queuedDelivery || (!queuedDeliveryId && queuedMessage === message && (!individualMessages || !requestDelivery?.claimed) ? requestDelivery : undefined)
        if (delivery) delivery.claimed = true
        claimedDelivery = delivery
        if (mention && (queuedThread.isDM || queuedMessage.isMention === true)) {
          await runChatMention(mention, registration.channelId ?? adapter.name, queuedThread, queuedMessage, delivery, state).catch(error => {
            chat.getLogger().error("Chat mention handler failed", { error, messageId: queuedMessage.id })
          })
          continue
        }
        const deliveryKind = individualMessages ? await serialMessageDeliveryKind(queuedThread, queuedMessage, options) : await resolveDeliveryKind(queuedMessage)
        if (!deliveryKind) {
          const rejected = delivery || await openAgentChannelDelivery(state.state, {
            agentName: context.agentIdentity?.name || "agent",
            channelId: registration.channelId,
            provider: chatRegistrationOrigin(registration),
            scope: `${state.keyPrefix}${queuedThread.id}`,
            sourceId: queuedMessageId || randomToken(),
          }, { waitUntil: context.waitUntil }).catch(() => undefined)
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
          }, { waitUntil: context.waitUntil })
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
          createChannelChat,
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
        createChannelChat,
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

export async function createChannelChat(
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
  if (isSimulatedChatAdapter(adapter)) options = { ...options, durable: false }
  const resolvedState = providedState || (await resolveChatState(options, context, registration, handlerOptions))
  const lockTracker = createChatLockTracker(resolvedState.state, beforeEnqueue)
  const transcripts = effectiveTranscripts(options, resolvedState.state)
  if (options && options.transcripts !== transcripts) options = { ...options, transcripts }
  else if (!options && transcripts) options = { transcripts }
  const recorder = transcripts ? createTranscriptRecorder(resolvedState.state, resolvedState.titleKeyPrefix) : undefined
  const { Chat } = await loadChatSdk()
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
  const mention = chatChannelHandler(agent, registration.channelId, "mention")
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
    if (!mention && chatSdkOption(options, "concurrency") !== "serial") {
      await thread.subscribe().catch(() => undefined)
    }
    await handleChatSdkMessages(
      agent,
      messageRuntimeContext,
      registration,
      thread,
      message,
      mention ? queuedMessage => serialMessageDeliveryKind(thread, queuedMessage, options) : () => "mention",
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
    await chat.processMessage(adapter, chatThread.id, message, { deduplicate: false })
  })
  chat.onNewMessage(async (thread, message, messageContext) => handleChatSdkMessages(
    agent, await deliveryContext(), registration, thread, message, () => undefined,
    options, state, adapter, chat, lockTracker, messageContext, maximumInvocationDeadline,
  ))

  return chat
}

async function runChatMention(
  handler: ChannelHandler,
  channel: string,
  thread: Thread,
  message: ChatSdkMessage,
  delivery: AgentChannelDeliveryTracker | undefined,
  state: { keyPrefix: string, state: StateAdapter },
): Promise<void> {
  const data: ChatMention = {
    author: { id: message.author.userId, isBot: message.author.isBot === true, name: message.author.userName },
    direct: thread.isDM,
    id: message.id,
    text: message.text,
    thread: thread.id,
  }
  const { loadChannelDefinition, useChannel } = await import("@vite-hub/channels/server")
  if ((await loadChannelDefinition(channel))?.on?.mention !== handler) {
    const key = `${state.keyPrefix}on:mention:${channel}:${thread.id}:${message.id}`
    if (!await state.state.setIfNotExists(key, true, chatMessageMentionRetentionMs)) {
      if (delivery) await recordChannelDeliveryEvidence(delivery, { type: "duplicate" })
      return
    }
    try {
      await runChannelHandler(handler, channel, { name: "mention", id: message.id, data })
    }
    catch (error) {
      await state.state.delete(key)
      if (delivery) await recordChannelDeliveryEvidence(delivery, { error: channelDeliveryError(error), type: "failed" })
      throw error
    }
    if (delivery) await recordChannelDeliveryEvidence(delivery, { type: "completed" })
    return
  }
  const [error, result] = await useChannel(channel).receive({ name: "mention", id: message.id, data })
  if (error) {
    if (delivery) await recordChannelDeliveryEvidence(delivery, { error: channelDeliveryError(error), type: "failed" })
    throw error
  }
  if (delivery) await recordChannelDeliveryEvidence(delivery, { type: result.status === "duplicate" ? "duplicate" : "completed" })
}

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
