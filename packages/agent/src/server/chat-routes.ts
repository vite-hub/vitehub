/*
 * Chat routes: lazy-loaded entry point for Chat SDK webhooks, Channel history/conversations, interrupted chat
 * recovery, Discord Gateway, Telegram polling, and durable steer Workflow ownership.
 *
 * This module owns:
 * - inbound `chat.message` webhook handling and Channel history/conversation reads.
 * - interrupted inline chat step saving and startup/sweep recovery.
 * - Discord Gateway and Telegram polling route handlers.
 *
 * Callers rely on these invariants:
 * - This module is dynamically imported only when a Chat SDK webhook, history/conversation read, Discord/Telegram
 *   listener, interrupted chat recovery, or durable steer Workflow ownership actually runs.
 * - Non-chat webhooks (Gmail, Forge, HTTP) never load this module or the `chat` SDK.
 *
 * This module does not handle non-chat webhooks, webhook queues, or the web chat HTTP route.
 */
import { invariantError } from "@vite-hub/internal/invariant"
import type { Adapter, Chat, Message as ChatSdkMessage, StateAdapter, WebhookOptions } from "chat"
import { isRuntimeDiagnostic } from "@vite-hub/runtime"

import { isSimulatedChatAdapter } from "../internal/channel-simulation.ts"
import { agentInvocationId, isAgentInvocations, type AgentInvocationStep } from "../invocations.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { resolveAgentTriggers } from "../trigger-runtime.ts"
import { toHttpErrorResponse } from "../http-error.ts"
import { agentChannelOptions } from "../internal/agent-definition-options.ts"
import { channelConversationArchive, channelConversationPeople, stitchChannelConversation, type ChannelTranscriptEntry } from "../internal/channel-conversation.ts"
import { detachAgentChannelDelivery, type AgentChannelDeliveryTracker, type setAgentChannelDeliveryWorkflowOwnershipResolver } from "../internal/channel-delivery.ts"
import type { AgentChannelDefinition, AgentChatOptions, AgentInput, AgentRuntimeContext, AgentWaitUntil, AgentWebhookRegistrationDefinition } from "../types.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { agentRecoverySweepGraceMs, reportAgentRecoveryFailure } from "./recovery-sweep.ts"
import {
  agentWebhookRegistrations,
  createRuntimeContext,
  resolveRuntimeWaitUntil,
  routeAgentIdentity,
  runWithRuntimeCloudflareEnv,
  type AgentChannelWebhookRouteOptions,
  type ViteAgentRouteRuntimeConfig,
  type ViteAgentRouteRuntimeContext,
} from "./route-runtime.ts"
import {
  channelRetention,
  createBadRequest,
  createJsonErrorResponse,
  firstString,
  randomToken,
  resolveMaybe,
} from "./route-support.ts"
import { channelDeliveryError, recordChannelDeliveryEvidence } from "./channel-delivery-evidence.ts"
import { getAgentChatOptions, getChannelChatOptions, resolveChatAdapterName, resolveChatState } from "./chat-state.ts"
import { channelTranscriptAdmissionKey, channelTranscriptParticipantsKey } from "./chat-transcripts.ts"
import {
  boundedChannelHistoryOperation,
  boundedJsonByteLength,
  boundedUtf8ByteLength,
  channelConversationInvocations,
  channelHistoryArchiveMaxBytes,
  channelHistoryAttachmentMaxBytes,
  channelHistoryMessage,
  channelJournalThreads,
  channelTranscriptEntry,
  channelTranscriptReadLimit,
  createCollectionChannelHistoryResponse,
  type AgentChannelConversation,
} from "./channel-history.ts"
import { cloudflareChatInvocationTimeoutMs, enforceChatInvocationTimeout } from "./chat-delivery.ts"
import { hasActiveWorkflowRuntime, resolveChatAdapters } from "./webhook-queue.ts"
import {
  drainInlineChatInvocations,
  interruptedChatIndexKey,
  interruptedChatStepsKey,
  isInterruptedChatRecord,
  resumeInterruptedChatInvocation,
  updateInterruptedChatIndex,
  type InterruptedChatRecord,
} from "./interrupted-chat.ts"
import { chatSteerBurst, createChannelChat } from "./chat-sdk-runtime.ts"
import { createDurableSteerWorkflowOwnershipResolver } from "./chat-durable-steer.ts"
import type { AgentDiscordGatewayRouteOptions, AgentTelegramPollingRouteOptions } from "./routes.ts"

export { channelHistoryAttachmentMaxBytes, channelJournalThreads, drainInlineChatInvocations }

export const agentChannelDeliveryWorkflowOwnershipResolver: Parameters<typeof setAgentChannelDeliveryWorkflowOwnershipResolver>[0] = createDurableSteerWorkflowOwnershipResolver(createChannelChat)

function resolveRouteAgentTriggers(agent: AgentInput<ViteAgentRouteRuntimeContext>, context: ViteAgentRouteRuntimeContext) {
  // SAFETY: ViteAgentRouteRuntimeContext extends AgentRuntimeContext<ViteAgentRouteRuntimeConfig>.
  return resolveAgentTriggers<ViteAgentRouteRuntimeConfig>(agent as AgentInput<AgentRuntimeContext<ViteAgentRouteRuntimeConfig>>, context)
}

function hasExplicitNonStreamingMessages(agent: unknown, channelId?: string): boolean {
  if (!isRuntimeRecord(agent)) return false
  if (isRuntimeRecord(agent.messages) && agent.messages.stream === false) return true
  if (!isRuntimeRecord(agent.channels)) return true
  if (channelId) {
    const channel = Object.hasOwn(agent.channels, channelId) ? agent.channels[channelId] : undefined
    return isRuntimeRecord(channel) && isRuntimeRecord(channel.messages) && channel.messages.stream === false
  }
  const channels = Object.values(agent.channels)
  if (!channels.some((channel) => isRuntimeRecord(channel) && channel.adapter && channel.messages !== false)) return true
  return channels.some((channel) => isRuntimeRecord(channel) && isRuntimeRecord(channel.messages) && channel.messages.stream === false)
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

function logChannelListener(event: string, provider: string, listenerId: string, extra: Record<string, unknown> = {}): void {
  console.info(JSON.stringify({ scope: "vitehub.channel.listener", event, provider, listenerId, ...extra }))
}

function resolveDiscordAdapters(adapters: Record<string, Adapter>): [string, Adapter][] {
  return Object.entries(adapters).filter(([name, adapter]) => name === "discord" || ("name" in adapter && adapter.name === "discord"))
}

async function resolveDiscordWebhookRegistration(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  adapters: Record<string, Adapter>,
  adapterName: string,
): Promise<AgentWebhookRegistrationDefinition | undefined> {
  const triggers = await resolveRouteAgentTriggers(agent, context)
  const matches = Object.values(triggers).flatMap((trigger) =>
    (trigger.webhooks || []).filter((registration) => registration.provider === "discord" && resolveChatAdapterName(adapters, registration) === adapterName),
  )
  return matches.length === 1 ? matches[0] : undefined
}

export async function saveInterruptedChatSteps(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  handlerOptions: AgentChannelWebhookRouteOptions,
  id: string,
  steps: AgentInvocationStep[],
): Promise<void> {
  if (!isRuntimeRecord(agent)) return
  const agentName = firstString(agent.name, context.agentIdentity?.name)
  if (!agentName) return
  for (const { registration } of await agentWebhookRegistrations(agent, context)) {
    const options = getChannelChatOptions(agent, registration.channelId, getAgentChatOptions(agent))
    const { state, titleKeyPrefix } = await resolveChatState(options, context, registration, handlerOptions)
    await state.connect()
    const records = await state.get<Record<string, InterruptedChatRecord>>(interruptedChatIndexKey(titleKeyPrefix))
    for (const record of Object.values(records ?? {})) {
      if (record.agentName !== agentName || record.channelId !== registration.channelId || await agentInvocationId(record.runId, agentName) !== id) continue
      await updateInterruptedChatIndex(state, titleKeyPrefix, (current, mutations) => {
        const existing = Object.hasOwn(current, record.runId) ? current[record.runId] : undefined
        if (!existing || existing.recoveryToken || existing.startedAt !== record.startedAt) return
        mutations.push({ type: "set", key: interruptedChatStepsKey(titleKeyPrefix, record.runId), value: steps })
        const { steps: _steps, ...saved } = existing
        current[record.runId] = { ...saved, hasSteps: true }
      })
      return
    }
  }
}

export async function resumeInterruptedChatInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  handlerOptions: AgentChannelWebhookRouteOptions,
  interrupted: (invocations: unknown, agentName: string, record: InterruptedChatRecord) => Promise<boolean>,
  revisit?: (record: InterruptedChatRecord, delay: number) => void,
): Promise<void> {
  if (!isRuntimeRecord(agent) || await hasActiveWorkflowRuntime(agent, context)) return
  const agentName = firstString(agent.name, context.agentIdentity?.name)
  if (!agentName) return
  const baseChatOptions = getAgentChatOptions(agent)
  let adapterRecord: Record<string, Adapter> | undefined
  let adapters: Map<string, Adapter> | undefined
  for (const { registration } of await agentWebhookRegistrations(agent, context)) {
    adapterRecord ??= await resolveChatAdapters(baseChatOptions, context)
    adapters ??= new Map(Object.entries(adapterRecord))
    const adapterName = resolveChatAdapterName(adapterRecord, registration)
    const adapter = adapterName ? adapters.get(adapterName) : undefined
    if (!adapterName || !adapter) continue
    const chatOptions = getChannelChatOptions(agent, registration.channelId, baseChatOptions)
    const state = await resolveChatState(chatOptions, context, registration, handlerOptions)
    await state.state.connect()
    const records: InterruptedChatRecord[] = []
    const current = await state.state.get<Record<string, InterruptedChatRecord>>(interruptedChatIndexKey(state.titleKeyPrefix))
    if (isRuntimeRecord(current)) {
      for (const record of Object.values(current)) {
        if (!isRuntimeRecord(record) || record.agentName !== agentName || record.channelId !== registration.channelId) continue
        if (!await interrupted(agent.invocations, agentName, record)) continue
        records.push(record)
      }
    }
    if (!records.length) continue
    const chat = await createChannelChat(agent, context, registration, adapterName, adapter, chatOptions, handlerOptions, undefined, state)
    await chat.initialize()
    await Promise.all(records.map(async (record) => {
      const recoveryToken = randomToken()
      let claimed = false
      let steps: readonly AgentInvocationStep[] | undefined
      await updateInterruptedChatIndex(state.state, state.titleKeyPrefix, async (current) => {
        const existing = Object.hasOwn(current, record.runId) ? current[record.runId] : undefined
        if (!existing || existing.recoveryToken !== record.recoveryToken || existing.startedAt !== record.startedAt) return
        const remaining = Date.parse(existing.startedAt) + agentRecoverySweepGraceMs - Date.now()
        if (existing.recoveryToken && remaining > 0) {
          revisit?.(existing, remaining)
          return
        }
        steps = existing.steps
        if (existing.hasSteps) {
          const saved = await state.state.get<AgentInvocationStep[]>(interruptedChatStepsKey(state.titleKeyPrefix, record.runId))
          if (!Array.isArray(saved)) throw invariantError("An interrupted chat with saved steps requires its step log.")
          steps = saved
        }
        record.steps = existing.steps
        record.hasSteps = existing.hasSteps
        current[record.runId] = { ...existing, recoveryToken, startedAt: new Date().toISOString() }
        claimed = true
      }).catch((error) => {
        claimed = false
        reportAgentRecoveryFailure("[vitehub] Interrupted chat invocation could not be claimed.", error)
      })
      if (!claimed) return
      const accepted = await resumeInterruptedChatInvocation({
        adapter, agent, agentName, chat, chatOptions, record: { ...record, steps }, waitUntil: context.waitUntil,
        async renew() {
          let owned = false
          await updateInterruptedChatIndex(state.state, state.titleKeyPrefix, (current) => {
            const existing = Object.hasOwn(current, record.runId) ? current[record.runId] : undefined
            if (existing?.recoveryToken !== recoveryToken) return
            current[record.runId] = { ...existing, startedAt: new Date().toISOString() }
            owned = true
          })
          return owned
        },
        async persistNotice(messageId) {
          record.recoveryNoticeId = messageId
          await updateInterruptedChatIndex(state.state, state.titleKeyPrefix, (current) => {
            const existing = Object.hasOwn(current, record.runId) ? current[record.runId] : undefined
            if (existing?.recoveryToken !== recoveryToken) throw agentDiagnostics.AGENT_CHAT_RECOVERY_INDEX_CONFLICT({ step: "owner" })
            current[record.runId] = { ...existing, recoveryNoticeId: messageId }
          })
        },
      })
        .catch(error => reportAgentRecoveryFailure("[vitehub] Interrupted chat invocation could not be resumed.", error))
      await updateInterruptedChatIndex(state.state, state.titleKeyPrefix, (current) => {
        const existing = Object.hasOwn(current, record.runId) ? current[record.runId] : undefined
        if (existing?.recoveryToken !== recoveryToken) return
        if (accepted) delete current[record.runId]
        else current[record.runId] = record
      })
    }))
  }
}

export async function resumeStaleInterruptedChatInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  handlerOptions: AgentChannelWebhookRouteOptions,
  failed: ReadonlySet<string>,
): Promise<void> {
  await resumeInterruptedChatInvocations(agent, context, handlerOptions, async (invocations, name, record) => {
    const id = await agentInvocationId(record.runId, name)
    if (failed.has(id)) return true
    if (record.recoveryToken) return await isInterruptedChatRecord(invocations, name, record, Date.now() - agentRecoverySweepGraceMs)
    if (!isAgentInvocations(invocations)) return false
    try {
      const prior = await invocations.getSummary(id)
      return prior?.status === "failed" && prior.error?.code === "AGENT_HOST_INTERRUPTED"
    }
    catch (error) {
      reportAgentRecoveryFailure("[vitehub] Interrupted chat invocation summary lookup failed.", error)
      return false
    }
  })
}

export async function resumeStartupInterruptedChatInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  handlerOptions: AgentChannelWebhookRouteOptions,
  before: number,
  pending?: InterruptedChatRecord,
  revisit?: (record: InterruptedChatRecord, delay: number) => void,
): Promise<void> {
  await resumeInterruptedChatInvocations(agent, context, handlerOptions, async (invocations, name, record) => {
    if (pending && (!record.recoveryToken || record.runId !== pending.runId || record.channelId !== pending.channelId)) return false
    return await isInterruptedChatRecord(invocations, name, record, pending ? Date.now() : before)
  }, revisit)
}

export async function readChannelConversation(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  options: AgentChannelWebhookRouteOptions,
  input: { attachmentBytes: number, requireKnown: boolean, signal: AbortSignal, threadId: string },
): Promise<AgentChannelConversation> {
  const baseChatOptions = getAgentChatOptions(agent)
  const adapters = await resolveChatAdapters(baseChatOptions, context)
  const adapterName = resolveChatAdapterName(adapters, registration)
  const adapter = adapterName && Object.hasOwn(adapters, adapterName) ? adapters[adapterName] : undefined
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
  const userHistory = () => retention.transcripts ? chat.history.user : undefined
  const identity = chatOptions?.identity
  const telegram = adapter.name === "telegram" || registration.provider === "telegram"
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
  const cachedRawTranscripts = new Map<string, unknown[]>()
  const readTranscripts = async (userKeys: Iterable<string>, limit: number) => {
    const entries: ChannelTranscriptEntry[] = []
    let truncated = false
    const history = userHistory()
    if (!history) return { entries, truncated }
    const keyList = [...userKeys]
    if (!keyList.length) return { entries, truncated }
    const results = Array.from<unknown[]>({ length: keyList.length })
    // SAFETY: Optional batch list reader is feature-detected on the runtime state adapter.
    const batchState = state.state as StateAdapter & { getLists?(keys: readonly string[]): Promise<unknown[][]> }
    if (typeof batchState.getLists === "function") {
      const missingKeys: string[] = []
      const missingIndexes: number[] = []
      for (let index = 0; index < keyList.length; index++) {
        const userKey = keyList[index]!
        const cached = cachedRawTranscripts.get(userKey)
        if (cached !== undefined) results[index] = cached
        else {
          missingKeys.push(userKey)
          missingIndexes.push(index)
        }
      }
      if (missingKeys.length) {
        let fetched: unknown[][]
        try {
          fetched = await batchState.getLists(missingKeys.map(userKey => `transcripts:user:${userKey}`))
        }
        catch (error) {
          throw agentDiagnostics.AGENT_CHANNELS_HOST_UNAVAILABLE({ detail: error instanceof Error ? error.message : String(error), read: "transcripts", cause: error })
        }
        for (let index = 0; index < missingKeys.length; index++) {
          const userKey = missingKeys[index]!
          const raw = Array.isArray(fetched[index]) ? fetched[index]! : []
          const filtered = raw.filter(entry => isRuntimeRecord(entry) && entry.__chatSdkTombstone !== true && entry.threadId === input.threadId)
          cachedRawTranscripts.set(userKey, filtered)
          results[missingIndexes[index]!] = filtered
        }
      }
      for (let index = 0; index < keyList.length; index++) {
        const filtered = results[index]!
        if (filtered.length > limit) results[index] = filtered.slice(filtered.length - limit)
      }
    }
    else {
      let nextIndex = 0
      const workerCount = Math.min(8, keyList.length)
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < keyList.length) {
          const index = nextIndex++
          const userKey = keyList[index]!
          const cached = cachedRawTranscripts.get(userKey)
          if (cached !== undefined) {
            results[index] = cached.length > limit ? cached.slice(cached.length - limit) : cached
            continue
          }
          try {
            const listed = await history.list({ limit, threadId: input.threadId, userKey })
            if (listed.length < limit) cachedRawTranscripts.set(userKey, listed)
            results[index] = listed
          }
          catch (error) {
            throw agentDiagnostics.AGENT_CHANNELS_HOST_UNAVAILABLE({ detail: error instanceof Error ? error.message : String(error), read: "transcripts", cause: error })
          }
        }
      }))
    }
    for (let index = 0; index < keyList.length; index++) {
      const userKey = keyList[index]!
      const listed = results[index]!
      if (listed.length >= limit) truncated = true
      for (const entry of listed) {
        const parsed = channelTranscriptEntry(entry)
        if (parsed) {
          const key = parsed.userKey ?? userKey
          const userId = !identity && key.startsWith(`${adapterName}:`) ? key.slice(adapterName!.length + 1) : undefined
          entries.push({ ...parsed, ...(userId ? { userId } : {}), userKey: key })
        }
      }
    }
    return { entries, truncated }
  }
  const origin = registration.channelId || registration.provider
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
      // SAFETY: historyIterator yields ChatSdkMessage iterator results once validated for the done property.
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
      } catch {
        // Best-effort iterator cleanup after channel history scan.
      }
    }
  }
  if (retention.transcripts) {
    for (const message of chatMessages) {
      const author: unknown = message.author
      if (!isRuntimeRecord(author) || author.isBot === true || author.isMe === true) continue
      try {
        const key = identity ? await identity({ adapter: adapterName!, author: message.author, message }) : typeof author.userId === "string" ? `${adapterName}:${author.userId}` : null
        if (typeof key === "string" && key) keys.add(key)
      }
      catch {
        console.warn("[vitehub] Could not resolve a Channel transcript participant.")
      }
    }
  }
  const transcripts = await readTranscripts(keys, channelTranscriptReadLimit)
  const stitched = stitchChannelConversation({ invocations: journal.invocations, provider: messages, threadId: input.threadId, transcripts: transcripts.entries })
  const participants = new Set<string>([...channelConversationPeople(stitched), ...journal.invocations.flatMap(invocation => invocation.invokerId ? [invocation.invokerId] : [])])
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

export async function createChannelHistoryResponse(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  options: AgentChannelWebhookRouteOptions,
  request: Request,
): Promise<Response> {
  const channelId = registration.channelId || registration.id || registration.provider
  const channelOptions = agentChannelOptions(agent)
  const channel = Object.hasOwn(channelOptions, channelId) ? channelOptions[channelId] : undefined
  if (channel?.history) return createCollectionChannelHistoryResponse(agent, context, channelId, channel.history, request)
  // SAFETY: Parsed JSON request body is validated for a string threadId on the next line.
  const body = (await request.json().catch(() => undefined)) as { threadId?: unknown } | undefined
  if (!body || typeof body.threadId !== "string" || !body.threadId.trim()) {
    return createBadRequest("Channel history export requires threadId.")
  }
  let conversation: AgentChannelConversation
  try {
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
  state?: { state: StateAdapter; titleKeyPrefix: string; workflowCustodySupported?: boolean },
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
  const handler = Object.hasOwn(chat.webhooks, adapterName) ? chat.webhooks[adapterName] : undefined
  if (!handler) {
    throw agentDiagnostics.AGENT_R0839({ message: `[vitehub] Chat adapter "${adapterName}" did not expose a webhook handler.` })
  }
  return handler
}

export async function handleChatWebhookRequest(params: {
  agent: AgentInput<ViteAgentRouteRuntimeContext>
  baseChatOptions: AgentChatOptions | undefined
  chatDeliveryState?: { state: StateAdapter; titleKeyPrefix: string; workflowCustodySupported?: boolean }
  chatOptions: AgentChatOptions | undefined
  context: ViteAgentRouteRuntimeContext
  handlerOptions: AgentChannelWebhookRouteOptions
  pendingWaitUntil?: AgentWaitUntil
  registration: AgentWebhookRegistrationDefinition
  request: Request
  resolveChannelDelivery: () => Promise<AgentChannelDeliveryTracker>
  webhookId: string
  webhookStartedAt: number
}): Promise<Response> {
  const {
    agent,
    baseChatOptions,
    chatDeliveryState,
    chatOptions,
    context,
    handlerOptions,
    pendingWaitUntil,
    registration,
    request,
    resolveChannelDelivery,
    webhookId,
    webhookStartedAt,
  } = params
  const maximumInvocationDeadline =
    context.runtime === "cloudflare-agents" && handlerOptions.waitUntil ? webhookStartedAt + cloudflareChatInvocationTimeoutMs : undefined
  const webhookDeadlineAbort = maximumInvocationDeadline === undefined ? undefined : new AbortController()
  const chatWebhookTask = (async () => {
    const adapters = await resolveChatAdapters(baseChatOptions, context)
    webhookDeadlineAbort?.signal.throwIfAborted()
    const adapterName = resolveChatAdapterName(adapters, registration)
    const adapter = adapterName && Object.hasOwn(adapters, adapterName) ? adapters[adapterName] : undefined
    if (!adapter) {
      return await terminalChannelDeliveryResponse(
        await resolveChannelDelivery(),
        createJsonErrorResponse(500, `Agent chat webhook "${webhookId}" does not have a matching chat adapter.`),
      )
    }

    try {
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
        pendingWaitUntil ? { ...handlerOptions, waitUntil: pendingWaitUntil } : handlerOptions,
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
          await recordChannelDeliveryEvidence(channelDelivery, { reason: "unhandled", status: response.status, type: "rejected" })
        } else if (queued) {
          await recordChannelDeliveryEvidence(channelDelivery, { type: "accepted" })
          context.waitUntil(settleUnclaimedChatDelivery(channelDelivery, chatTasks, () => true))
        } else {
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

      // SAFETY: AgentInput is an object or function used as a WeakMap key for polling chat instances.
      const pollingKey = agent as object
      let chats = telegramPollingChats.get(pollingKey)
      if (!chats) {
        chats = new Map()
        telegramPollingChats.set(pollingKey, chats)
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
                  // SAFETY: Telegram polling channels resolve to a Chat SDK Adapter instance.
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
          // SAFETY: Chat instances expose an optional initialize() hook on adapters that need gateway startup.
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
