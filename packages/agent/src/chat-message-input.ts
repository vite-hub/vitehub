import * as v from "valibot"
import { createMessage, isAttachmentData, isAttachmentPart } from "./messages.ts"
import { normalizeAgentInvoker } from "./invoker.ts"
import { chatMessageHeaderPartType } from "./internal/chat-message-header.ts"
import { chatOmittedAttachments, type ChatOmittedAttachment } from "./internal/input-attachments.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"

import type {
  AgentChatAgentHookArgs,
  AgentChatMessageHookArgs,
  AgentChatOptions,
  AgentChatSessionOptions,
  AgentChatTriggerHistory,
  AgentInvoker,
  AgentRunInput,
  AgentRunMetadata,
  AgentRuntimeConfig,
} from "./types.ts"
import type { AttachmentData, AttachmentPart, Message, MessagePart } from "./messages.ts"
import { agentDiagnostics } from "./runtime-diagnostics.ts"

const retainedQueueMetadataSchema = v.object({
  chat: v.object({ skippedCount: v.pipe(v.number(), v.safeInteger(), v.minValue(1)) }),
})

export type UIMessageLike = {
  createdAt?: Date | string
  id?: string
  metadata?: unknown
  parts?: Array<{ text?: string, type?: string } | Record<string, unknown>>
  role?: string
}

export interface AgentChatMessageTriggerInput {
  abortSignal?: AbortSignal
  context?: AgentRunInput["context"]
  /** Original inbound message, captured by generated routes before input mapping. */
  currentMessage?: AgentChatMessageHookArgs
  invoker?: AgentInvoker
  invokerProfileId?: string
  meta?: Record<string, unknown>
  messages: UIMessageLike[]
  run?: AgentRunMetadata
  session?: {
    action?: "continue" | "new" | "switch"
    id?: string
  }
  timeout?: number
  triggerHistory?: AgentChatTriggerHistory
  user?: Record<string, unknown>
}

export interface ChatMessageTriggerInputResult<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  currentMessage: AgentChatMessageHookArgs
  hookArgs: AgentChatAgentHookArgs<TRuntimeConfig>
  input: AgentRunInput
  selectedMessages: UIMessageLike[]
}

const derivedChatInvokers = new WeakMap<object, AgentInvoker>()

export function markDerivedChatTriggerInvoker(invoker: unknown, source?: AgentInvoker): void {
  // SAFETY: Agent Invokers are object records, and this branch rejects every non-object runtime value.
  if (typeof invoker === "object" && invoker !== null) derivedChatInvokers.set(invoker, source || invoker as AgentInvoker)
}

export function derivedChatTriggerInvoker(invoker: unknown): AgentInvoker | undefined {
  return invoker !== null && Object(invoker) === invoker ? derivedChatInvokers.get(Object(invoker)) : undefined
}

function uiMessageText(message: UIMessageLike): string {
  const parts = Array.isArray(message.parts) ? message.parts : []
  return parts
    .filter((part): part is { text: string } => typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string")
    .map(part => part.text)
    .join("")
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0)
}

function chatIdentity(user: Record<string, unknown> | undefined, run: AgentRunMetadata | undefined): string | undefined {
  const identity = firstString(user?.id, user?.sub, user?.email, user?.username)?.trim()
  if (!identity) return
  return run?.origin ? `${run.origin}:${identity}` : identity
}

export function resolveChatTriggerInvoker(triggerInput: AgentChatMessageTriggerInput | undefined): AgentInvoker | undefined {
  const userMeta = chatTriggerUserMeta(triggerInput?.user)
  const meta = Object.keys(userMeta).length || triggerInput?.meta
    ? { ...userMeta, ...triggerInput?.meta }
    : undefined
  const invokerId = chatIdentity(triggerInput?.user, triggerInput?.run)
  return triggerInput?.invoker
    ? normalizeAgentInvoker(triggerInput.invoker, "chat.message input.invoker")
    : invokerId
      ? normalizeAgentInvoker({
          id: invokerId,
          kind: "chat",
          ...(meta ? { meta } : {}),
        }, "chat.message input.user")
      : undefined
}

export function chatTriggerUserMeta(user: Record<string, unknown> | undefined): Record<string, unknown> {
  const userMeta: Record<string, unknown> = {}
  for (const key of ["id", "sub", "email", "username", "name", "customer"]) {
    const value = firstString(user?.[key])?.trim()
    if (value) userMeta[key] = value
  }
  return userMeta
}

function uiToolName(part: Record<string, unknown>): string {
  if (part.type === "dynamic-tool") {
    return firstString(part.toolName, part.name) || "tool"
  }
  return typeof part.type === "string" && part.type.startsWith("tool-")
    ? part.type.slice("tool-".length)
    : firstString(part.toolName, part.name) || "tool"
}

function uiToolId(part: Record<string, unknown>, name: string, index: number): string {
  return firstString(part.toolCallId, part.id) || `${name}-${index + 1}`
}

function uiAttachmentPartToAgentPart(part: Record<string, unknown>): MessagePart[] {
  const mediaType = typeof part.mediaType === "string" && part.mediaType ? part.mediaType : undefined
  const inputType = isAttachmentPart(part) ? part.type : undefined
  const type = mediaType?.startsWith("audio/")
    ? "audio"
    : mediaType?.startsWith("image/")
      ? "image"
      : inputType
  if (!type || !mediaType) return []

  const id = firstString(part.id)
  const url = typeof part.url === "string" && part.url ? part.url : undefined
  const data = isAttachmentData(part.data)
    ? part.data
    : url?.startsWith("data:") ? url : undefined
  const fetchData = typeof part.fetchData === "function"
    ? part.fetchData as () => AttachmentData | Promise<AttachmentData>
    : undefined
  const name = firstString(part.name, part.filename)
  if (!data && !fetchData && !url) return []
  const attachment = {
    ...(data ? { data } : {}),
    ...(fetchData ? { fetchData } : {}),
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...(typeof part.size === "number" && Number.isFinite(part.size) ? { size: part.size } : {}),
    ...(typeof part.fetchMetadata === "object" && part.fetchMetadata !== null ? { fetchMetadata: part.fetchMetadata as Record<string, string> } : {}),
    mediaType,
    type,
    ...(url && !data ? { url } : {}),
  } satisfies AttachmentPart
  return [attachment]
}

function uiMessagePartsToAgentParts(message: UIMessageLike): Array<MessagePart | string> {
  const parts = Array.isArray(message.parts) ? message.parts : []
  const converted = parts.map((part, index): Array<MessagePart | string> => {
    if (!part || typeof part !== "object") return []
    const record = part as Record<string, unknown>
    if (record.type === "text" && typeof record.text === "string") return [record.text]
    if ((record.type === "data" || (typeof record.type === "string" && record.type.startsWith("data-"))) && "data" in record) {
      return [{
        data: record.data,
        ...(typeof record.id === "string" ? { id: record.id } : {}),
        type: record.type as "data" | `data-${string}`,
      }]
    }
    if (record.type === "audio" || record.type === "file" || record.type === "image") {
      return uiAttachmentPartToAgentPart(record)
    }
    if (record.type === "dynamic-tool" || (typeof record.type === "string" && record.type.startsWith("tool-"))) {
      const state = typeof record.state === "string" ? record.state : undefined
      const approval = typeof record.approval === "object" && record.approval !== null
        ? record.approval as Record<string, unknown>
        : undefined
      if ((state === "approval-requested" || state === "approval-responded") && typeof approval?.id === "string") {
        const name = uiToolName(record)
        const toolCallId = uiToolId(record, name, index)
        const call = {
          id: toolCallId,
          input: record.input,
          name,
          state: "proposed",
          type: "tool-call",
        } satisfies MessagePart
        const request = {
          id: approval.id,
          input: record.input,
          name,
          toolCallId,
          type: "approval-request",
        } satisfies MessagePart
        if (state === "approval-requested") return [call, request]
        if (typeof approval.approved !== "boolean") return []
        return [
          call,
          request,
          {
            approved: approval.approved,
            id: approval.id,
            ...(typeof approval.reason === "string" ? { reason: approval.reason } : {}),
            type: "approval-decision",
          },
        ]
      }
      const deniedToolCallText = state === "output-denied" ? (typeof approval?.reason === "string" ? approval.reason : "Tool call execution denied.") : undefined
      const errorText = typeof record.errorText === "string" ? record.errorText : deniedToolCallText
      const hasToolError = errorText !== undefined
      const hasToolOutput = state === "output-available" || state === "output-denied" || state === "output-error" || record.output !== undefined || hasToolError
      if (!hasToolOutput) {
        return []
      }
      const name = uiToolName(record)
      const id = uiToolId(record, name, index)
      const call = {
        id,
        input: record.input,
        name,
        state: state === "input-available" || hasToolOutput ? "proposed" : "running",
        type: "tool-call",
      } satisfies MessagePart
      return [
        call,
        {
          id,
          name,
          state: hasToolError ? "failed" : "completed",
          type: "tool-result",
          ...(hasToolError ? { error: errorText } : {}),
          ...(record.output !== undefined ? { output: record.output } : {}),
        },
      ]
    }
    return []
  })
  const ordered: Array<MessagePart | string> = []
  let stepAnswers: MessagePart[] = []
  for (const [index, agentParts] of converted.entries()) {
    if (isRuntimeRecord(parts[index]) && parts[index].type === "step-start") {
      ordered.push(...stepAnswers)
      stepAnswers = []
    }
    for (const part of agentParts) {
      const answersApproval = typeof part !== "string" && (part.type === "approval-decision" || (part.type === "tool-result" && stepAnswers.length > 0))
      if (answersApproval) stepAnswers.push(part)
      else ordered.push(part)
    }
  }
  return [...ordered, ...stepAnswers]
}

export function uiMessagesToAgentMessages(messages: UIMessageLike[]): Message[] {
  return messages.map((message, index) => {
    const role = message.role === "assistant" || message.role === "system" || message.role === "tool" || message.role === "user"
      ? message.role
      : "user"
    return createMessage({
      createdAt: message.createdAt,
      id: message.id || `ui-${index}`,
      metadata: typeof message.metadata === "object" && message.metadata !== null ? message.metadata as Record<string, unknown> : undefined,
      parts: uiMessagePartsToAgentParts(message),
      role,
    })
  })
}

function metadataRecord(message: UIMessageLike | undefined): Record<string, unknown> | undefined {
  return typeof message?.metadata === "object" && message.metadata !== null
    ? message.metadata as Record<string, unknown>
    : undefined
}

function nestedSessionId(metadata: Record<string, unknown> | undefined): string | undefined {
  const chat = metadata?.chat as Record<string, unknown> | undefined
  const session = typeof metadata?.session === "object" && metadata.session !== null ? metadata.session as Record<string, unknown> : undefined
  return firstString(
    metadata?.sessionId,
    metadata?.chatSessionId,
    chat?.sessionId,
    session?.id,
  )
}

function uiMessageSessionId(message: UIMessageLike, metadataKey?: string): string | undefined {
  const metadata = metadataRecord(message)
  return firstString(
    metadataKey ? metadata?.[metadataKey] : undefined,
    nestedSessionId(metadata),
  )
}

function dateTime(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime()
  try {
    return Date.prototype.getTime.call(value)
  }
  catch {
    return undefined
  }
}

function uiMessageTime(message: UIMessageLike): number | undefined {
  const metadata = metadataRecord(message)
  const raw = message.createdAt || metadata?.createdAt || metadata?.updatedAt
  const time = dateTime(raw) ?? (typeof raw === "string" ? Date.parse(raw) : undefined)
  return typeof time === "number" && Number.isFinite(time) ? time : undefined
}

function normalizeSessionOptions(sessions: AgentChatOptions["sessions"]): AgentChatSessionOptions | undefined {
  if (!sessions) return undefined
  return sessions === true ? { strategy: "manual" } : sessions
}

export function resolveChatSessionId(
  messages: UIMessageLike[],
  sessions: AgentChatOptions["sessions"],
  triggerSession?: AgentChatMessageTriggerInput["session"],
): string | undefined {
  const options = normalizeSessionOptions(sessions)
  if (!options) return triggerSession?.id
  const strategy = options.strategy || (options.idleTimeoutMs ? "idle-timeout" : "manual")
  const manualId = triggerSession?.id || uiMessageSessionId(messages.at(-1) || {}, options.metadataKey)
  if (manualId && triggerSession?.action !== "new" && strategy === "manual") return manualId
  if (strategy === "manual") {
    const first = selectManualSession(messages, options, triggerSession)[0]
    const boundary = first?.id || uiMessageTime(first || {})?.toString()
    return boundary ? `${manualId ? `${manualId}:` : ""}manual:${boundary}` : manualId
  }
  const selected = strategy === "idle-timeout"
    ? selectIdleSession(messages, options)
    : selectIdleSession(selectManualSession(messages, options, triggerSession), options)
  const first = selected[0]
  const boundary = first?.id || uiMessageTime(first || {})?.toString()
  if (manualId && selected.length === messages.length) return manualId
  return boundary ? `${manualId ? `${manualId}:` : ""}idle:${boundary}` : manualId
}

export function resolveChatSessionBaseId(
  messages: UIMessageLike[],
  sessions: AgentChatOptions["sessions"],
  triggerSession?: AgentChatMessageTriggerInput["session"],
): string | undefined {
  const options = normalizeSessionOptions(sessions)
  return triggerSession?.id || (options ? uiMessageSessionId(messages.at(-1) || {}, options.metadataKey) : undefined)
}

function selectManualSession(messages: UIMessageLike[], sessions: AgentChatSessionOptions, triggerSession?: AgentChatMessageTriggerInput["session"]): UIMessageLike[] {
  if (triggerSession?.action === "new") return messages.slice(-1)
  const selectedId = triggerSession?.id || uiMessageSessionId(messages.at(-1) || {}, sessions.metadataKey)
  if (!selectedId) return messages
  const filtered = messages.filter(message => uiMessageSessionId(message, sessions.metadataKey) === selectedId)
  return filtered.length ? filtered : messages
}

function selectIdleSession(messages: UIMessageLike[], sessions: AgentChatSessionOptions): UIMessageLike[] {
  const timeout = sessions.idleTimeoutMs
  if (!timeout || timeout <= 0 || messages.length < 2) return messages
  for (let index = messages.length - 1; index > 0; index--) {
    const current = uiMessageTime(messages[index]!)
    const previous = uiMessageTime(messages[index - 1]!)
    if (current !== undefined && previous !== undefined && current - previous > timeout) {
      return messages.slice(index)
    }
  }
  return messages
}

function selectChatSession(messages: UIMessageLike[], sessions: AgentChatOptions["sessions"], triggerSession?: AgentChatMessageTriggerInput["session"]): UIMessageLike[] {
  const options = normalizeSessionOptions(sessions)
  if (!options) return messages
  const strategy = options.strategy || (options.idleTimeoutMs ? "idle-timeout" : "manual")
  if (strategy === "manual") return selectManualSession(messages, options, triggerSession)
  if (strategy === "idle-timeout") return selectIdleSession(messages, options)
  return selectIdleSession(selectManualSession(messages, options, triggerSession), options)
}

function normalizedMaxMessages(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.floor(value))
    : undefined
}

function normalizedMaxAgeMs(value: unknown): number | undefined {
  const numericValue = Object.prototype.toString.call(value) === "[object Number]" ? Number(value) : undefined
  return numericValue !== undefined && Number.isFinite(numericValue) && numericValue >= 0
    ? numericValue
    : undefined
}

export function resolveChatTriggerHistory(
  options: Pick<AgentChatOptions, "triggerHistory"> | undefined,
  triggerHistory?: AgentChatTriggerHistory,
): AgentChatTriggerHistory | undefined {
  if (triggerHistory !== undefined) return triggerHistory
  return options?.triggerHistory
}

export function chatTriggerHistoryLimit(triggerHistory: AgentChatTriggerHistory | undefined): number | undefined {
  if (triggerHistory === "none") return
  if (!triggerHistory || triggerHistory.source !== "thread") return
  if (
    Object.prototype.hasOwnProperty.call(triggerHistory, "maxAgeMs") &&
    triggerHistory.maxAgeMs !== undefined &&
    normalizedMaxAgeMs(triggerHistory.maxAgeMs) === undefined
  ) return
  return normalizedMaxMessages(triggerHistory.maxMessages)
}

const providerDriverHistoryImages = 4

/**
 * Codex and Claude Code read images, so a thread window sends them the newest history images unless `maxImages` is set.
 * Other Drivers keep 0: ViteHub cannot tell whether their model reads images.
 */
export function withDriverTriggerHistoryDefaults<TOptions extends Pick<AgentChatOptions, "triggerHistory">>(options: TOptions | undefined, driverKind: unknown): TOptions | undefined {
  const triggerHistory = options?.triggerHistory
  if (driverKind !== "provider" || !options || !triggerHistory || triggerHistory === "none" || triggerHistory.maxImages !== undefined) return options
  return { ...options, triggerHistory: { ...triggerHistory, maxImages: providerDriverHistoryImages } }
}

/** Returns how many recent history images to send again, and how old they may be. */
export function chatTriggerHistoryImages(triggerHistory: AgentChatTriggerHistory | undefined): { maxAgeMs: number, maxImages: number } {
  if (!chatTriggerHistoryLimit(triggerHistory) || !triggerHistory || triggerHistory === "none") return { maxAgeMs: Infinity, maxImages: 0 }
  const maxImages = typeof triggerHistory.maxImages === "number" && Number.isFinite(triggerHistory.maxImages) ? Math.max(0, Math.floor(triggerHistory.maxImages)) : 0
  return { maxAgeMs: normalizedMaxAgeMs(triggerHistory.maxAgeMs) ?? Infinity, maxImages }
}

function selectRecentChatHistory(messages: UIMessageLike[], triggerHistory: Exclude<AgentChatTriggerHistory, "none">): UIMessageLike[] {
  const maxAgeMs = normalizedMaxAgeMs(triggerHistory.maxAgeMs)
  if (maxAgeMs === undefined || messages.length < 2) return messages
  const latestTime = uiMessageTime(messages.at(-1)!)
  if (latestTime === undefined) return messages.slice(-1)
  for (let index = messages.length - 2; index >= 0; index--) {
    const messageTime = uiMessageTime(messages[index]!)
    if (messageTime === undefined || latestTime - messageTime > maxAgeMs) return messages.slice(index + 1)
  }
  return messages
}

function selectChatHistory(messages: UIMessageLike[], triggerHistory: AgentChatTriggerHistory | undefined, sessions?: AgentChatOptions["sessions"], triggerSession?: AgentChatMessageTriggerInput["session"]) {
  const sessionMessages = selectChatSession(messages, sessions, triggerSession)
  const limit = chatTriggerHistoryLimit(triggerHistory)
  if (!limit || !triggerHistory || triggerHistory === "none") return { ageDropped: [], selected: sessionMessages.slice(-1) }
  const recent = selectRecentChatHistory(sessionMessages, triggerHistory)
  return { ageDropped: sessionMessages.slice(0, sessionMessages.length - recent.length), selected: recent.slice(-limit) }
}

function carryAgeOmissions(messages: Message[], ageDropped: UIMessageLike[], selected: UIMessageLike[]): Message[] {
  const expired: ChatOmittedAttachment[] = []
  let selectedSet: Set<UIMessageLike> | undefined
  for (const message of ageDropped) {
    for (const part of message.parts ?? []) {
      if (part?.type !== chatMessageHeaderPartType || !("data" in part)) continue
      for (const item of chatOmittedAttachments(part.data)) {
        if (item.reason !== "max-age") continue
        selectedSet ??= new Set(selected)
        if (!selectedSet.has(message)) expired.push({ ...item, messageId: message.id })
      }
    }
  }
  if (!expired.length) return messages
  const current = messages.at(-1)
  if (!current || current.role !== "user") return messages
  return [...messages.slice(0, -1), {
    ...current,
    parts: current.parts.map(part => part.type === chatMessageHeaderPartType && isRuntimeRecord(part.data)
      ? { ...part, data: { ...part.data, omittedAttachments: [...chatOmittedAttachments(part.data), ...expired] } }
      : part),
  }]
}

export function chatMessageHookArgs(message: UIMessageLike | undefined): AgentChatMessageHookArgs {
  const metadata = metadataRecord(message)
  return {
    ...(message?.id !== undefined ? { id: message.id } : {}),
    ...(metadata ? { metadata } : {}),
    text: message ? uiMessageText(message) : "",
  }
}

function createChatTriggerHookArgs<TRuntimeConfig extends AgentRuntimeConfig>(
  _options: AgentChatOptions<TRuntimeConfig>,
  messages: UIMessageLike[],
  run: AgentRunMetadata | undefined,
  session: AgentChatMessageTriggerInput["session"] | undefined,
): AgentChatAgentHookArgs<TRuntimeConfig> {
  return {
    history: uiMessagesToAgentMessages(messages),
    message: chatMessageHookArgs(messages.at(-1)),
    run,
    session,
    thread: {
      post: async () => undefined,
    },
  }
}

export function createChatMessageTriggerInput<TRuntimeConfig extends AgentRuntimeConfig>(
  options: AgentChatOptions<TRuntimeConfig>,
  triggerInput: AgentChatMessageTriggerInput | undefined,
): ChatMessageTriggerInputResult<TRuntimeConfig> {
  const messages = Array.isArray(triggerInput?.messages) ? triggerInput.messages : []
  if (!messages.length) {
    throw agentDiagnostics.AGENT_R0375({ message: "[vitehub] chat.message trigger requires at least one UI message." })
  }
  const triggerHistory = resolveChatTriggerHistory(options, triggerInput?.triggerHistory)
  const { ageDropped, selected } = selectChatHistory(messages, triggerHistory, options.sessions, triggerInput?.session)
  let selectedMessages = selected
  if (options.concurrency === "queue" || options.concurrency === "steer") {
    const metadata = v.safeParse(retainedQueueMetadataSchema, messages.at(-1)?.metadata)
    if (metadata.success) {
      const retained = messages.slice(-Math.min(messages.length, metadata.output.chat.skippedCount + 1))
      selectedMessages = [...selectedMessages.filter(message => !retained.includes(message)), ...retained]
    }
  }
  const transportSessionId = triggerInput?.run?.threadId ?? triggerInput?.run?.runId
  const selectedSessionId = resolveChatSessionId(messages, options.sessions, triggerInput?.session)
  const providerSessionId = triggerInput?.context?.["chat.sessionId"] || (transportSessionId && selectedSessionId
    ? `${transportSessionId}:chat-session:${selectedSessionId}`
    : transportSessionId)
  const hookArgs = createChatTriggerHookArgs(options, selectedMessages, triggerInput?.run, triggerInput?.session)
  const invoker = resolveChatTriggerInvoker(triggerInput)
  if (!triggerInput?.invoker) markDerivedChatTriggerInvoker(invoker)
  return {
    currentMessage: triggerInput?.currentMessage ?? chatMessageHookArgs(messages.at(-1)),
    hookArgs,
    input: {
      abortSignal: triggerInput?.abortSignal,
      context: {
        ...triggerInput?.context,
        ...(providerSessionId ? { "chat.sessionId": providerSessionId } : {}),
        ...(invoker ? { invoker } : {}),
        ...(triggerInput?.invokerProfileId ? { invokerProfileId: triggerInput.invokerProfileId } : {}),
        channel: {
          message: hookArgs.message,
          run: triggerInput?.run,
          session: triggerInput?.session,
          meta: triggerInput?.meta,
          user: triggerInput?.user,
        },
        chat: {
          message: hookArgs.message,
          session: triggerInput?.session,
          meta: triggerInput?.meta,
          user: triggerInput?.user,
        },
      },
      messages: carryAgeOmissions(uiMessagesToAgentMessages(selectedMessages), ageDropped, selectedMessages),
      timeout: triggerInput?.timeout,
    },
    selectedMessages,
  }
}
