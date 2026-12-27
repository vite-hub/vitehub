/*
 * Chat messages: converts Chat SDK messages into the UI messages that a chat trigger sends to the Driver.
 *
 * This module owns:
 * - the parts of one message: text, image and file attachments, text attachments read as text, and reply context.
 * - the selection of trigger messages: the current message, the queued messages, and thread history.
 * - the header part that gives the model the time, the sender and the attachments of each user message.
 * - the trigger input and the access input for one Chat SDK message.
 *
 * Callers rely on these invariants:
 * - A text attachment larger than 8 MiB is left out. For the current and queued messages it is refused with a
 *   diagnostic instead.
 * - The current and queued messages keep every attachment. History keeps only the newest `triggerHistory.maxImages`
 *   images within `triggerHistory.maxAgeMs`, and the header names each attachment that it left out and why.
 * - Only a UI message made here gets a header. A message from an earlier selection keeps its header and is not
 *   decorated again.
 * - The selection holds each message ID once, and a later copy replaces an earlier one. With steer concurrency or
 *   `historyThroughCurrent`, the selection ends at the current message.
 * - A history read that fails gives fewer messages. It does not fail the trigger.
 * - The current message always has an ID in the trigger input.
 *
 * This module does not post or deliver messages, read the webhook queue, start Invocations, or decide access.
 */
import type { Adapter, Attachment, Message as ChatSdkMessage, MessageContext, Thread } from "chat"
import type { AgentChatMessageTriggerInput } from "../chat-trigger.ts"
import { chatTriggerHistoryImages, chatTriggerHistoryLimit, resolveChatTriggerHistory, type UIMessageLike } from "../chat-message-input.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { type AttachmentPart, isArrayBufferValue, isAttachmentBlob, isAttachmentData, isAttachmentPart, isUint8ArrayValue, type MessagePart } from "../messages.ts"
import { chatMessageHeaderPartType, formatChatHeaderTime, formatChatMessageHeader, formatChatReplyLine, isChatReplyPartType, isValidChatHeaderTimeZone } from "../internal/chat-message-header.ts"
import type { ChatOmittedAttachment } from "../internal/input-attachments.ts"
import type { AgentChatMessage, AgentChatOptions } from "../types.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"

export function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0)
}

export function objectWithoutUndefined<T extends Record<string, unknown>>(value: T): T {
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}

export function chatFinalDelivery(options: AgentChatOptions | undefined): "new-message" | "placeholder" | undefined {
  if (options?.final?.delivery === "placeholder" || options?.finalDelivery === "placeholder") return "placeholder"
  if (options?.final?.delivery === "new-message" || options?.finalDelivery === "new-message") return "new-message"
}

export function isoDate(value: unknown): string | undefined {
  return value instanceof Date ? value.toISOString() : undefined
}

function chatMessageAuthorEmail(message: ChatSdkMessage): string | undefined {
  return firstString(
    // SAFETY: Chat SDK message authors expose provider-specific email aliases at runtime.
    (message.author as { email?: unknown, mail?: unknown, userPrincipalName?: unknown }).email,
    // SAFETY: Chat SDK message authors may populate mail on directory-backed adapters.
    (message.author as { mail?: unknown }).mail,
    // SAFETY: Chat SDK message authors may populate userPrincipalName on Teams adapters.
    (message.author as { userPrincipalName?: unknown }).userPrincipalName,
  )
}

const chatTextAttachmentMaxBytes = 8 * 1024 * 1024
const textAttachmentExtensions = new Set(["csv", "json", "log", "md", "txt", "yaml", "yml"])
const textAttachmentMimeTypes = new Set(["application/json", "application/x-yaml", "application/yaml", "text/csv"])
const chatTextAttachmentOversizeMessage = `[vitehub] Chat text attachment exceeds ${chatTextAttachmentMaxBytes} bytes.`
const imageAttachmentMimeTypes: Record<string, string> = {
  avif: "image/avif",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
}

interface ChatMessagePartOptions {
  includeReplyAttachmentInput?: boolean
  rehydrateAttachment?: (attachment: Attachment) => Attachment
  rejectOversizedTextAttachments?: boolean
}

function imageAttachmentMediaType(attachment: Attachment): string | undefined {
  if (isAttachmentBlob(attachment.data) && attachment.data.type.startsWith("image/")) return attachment.data.type
  for (const path of [attachment.name, attachment.url]) {
    const extension = path?.split(/[?#]/)[0]?.split(".").pop()?.toLowerCase()
    if (extension && imageAttachmentMimeTypes[extension]) return imageAttachmentMimeTypes[extension]
  }
}

function isTextAttachment(attachment: Attachment): boolean {
  if (attachment.type !== "file") return false
  const mimeType = typeof attachment.mimeType === "string" ? attachment.mimeType.split(";")[0]?.trim().toLowerCase() : undefined
  if (mimeType?.startsWith("text/") || (mimeType && textAttachmentMimeTypes.has(mimeType)) || mimeType?.endsWith("+json") || mimeType?.endsWith("+yaml")) {
    return true
  }
  const extension = attachment.name?.split(".").pop()?.toLowerCase()
  return !!extension && textAttachmentExtensions.has(extension)
}

function checkedTextAttachmentBytes(value: unknown, options: ChatMessagePartOptions = {}): Uint8Array | undefined {
  const bytes = isArrayBufferValue(value) ? new Uint8Array(value) : isUint8ArrayValue(value) ? value : undefined
  if (!bytes) return
  if (bytes.byteLength > chatTextAttachmentMaxBytes) {
    if (!options.rejectOversizedTextAttachments) return
    throw agentDiagnostics.AGENT_R0814({ message: chatTextAttachmentOversizeMessage })
  }
  return bytes
}

function isTextAttachmentOversizeError(error: unknown): boolean {
  if (error instanceof Error) return error.message === chatTextAttachmentOversizeMessage
  if (typeof error !== "object" || error === null) return false
  // SAFETY: Runtime object validation establishes the record shape before reading its optional diagnostic message.
  const message = (error as { message?: unknown }).message
  return typeof message === "string" && message === chatTextAttachmentOversizeMessage
}

async function textAttachmentBytes(attachment: Attachment, options: ChatMessagePartOptions = {}): Promise<Uint8Array | undefined> {
  if (typeof attachment.size === "number" && attachment.size > chatTextAttachmentMaxBytes) {
    if (!options.rejectOversizedTextAttachments) return
    throw agentDiagnostics.AGENT_R0815({ message: chatTextAttachmentOversizeMessage })
  }
  if (typeof attachment.fetchData === "function") {
    let data: unknown
    try {
      data = await attachment.fetchData()
    } catch {
      return undefined
    }
    if (isAttachmentBlob(data) && data.size > chatTextAttachmentMaxBytes) {
      if (!options.rejectOversizedTextAttachments) return
      throw agentDiagnostics.AGENT_R0814({ message: chatTextAttachmentOversizeMessage })
    }
    try {
      if (isAttachmentBlob(data)) return checkedTextAttachmentBytes(new Uint8Array(await data.arrayBuffer()), options)
      return checkedTextAttachmentBytes(data, options)
    } catch (error) {
      if (isTextAttachmentOversizeError(error)) throw error
      return undefined
    }
  }
  if (isAttachmentBlob(attachment.data)) {
    if (attachment.data.size > chatTextAttachmentMaxBytes) {
      if (!options.rejectOversizedTextAttachments) return
      throw agentDiagnostics.AGENT_R0814({ message: chatTextAttachmentOversizeMessage })
    }
    return checkedTextAttachmentBytes(new Uint8Array(await attachment.data.arrayBuffer()), options)
  }
  return checkedTextAttachmentBytes(attachment.data, options)
}

async function textPartFromAttachment(
  attachment: Attachment,
  index: number,
  options: ChatMessagePartOptions = {},
): Promise<MessagePart | undefined> {
  if (!isTextAttachment(attachment)) return undefined
  const bytes = await textAttachmentBytes(attachment, options)
  if (!bytes?.byteLength) return undefined
  const name = attachment.name || `attachment-${index + 1}`
  return {
    id: `attachment-${index + 1}`,
    text: `\n\nText attachment (${name}):\n\n${new TextDecoder().decode(bytes).trimEnd()}`,
    type: "text",
  }
}

function attachmentPartFromAttachment(attachment: Attachment, index: number): AttachmentPart | undefined {
  const declaredMediaType = typeof attachment.mimeType === "string" && attachment.mimeType ? attachment.mimeType : undefined
  const type =
    declaredMediaType?.startsWith("audio/") || (attachment.type === "audio" && !declaredMediaType)
      ? "audio"
      : declaredMediaType?.startsWith("image/") || (attachment.type === "image" && !declaredMediaType)
        ? "image"
        : "file"
  const mediaType = declaredMediaType ?? (type === "image" ? imageAttachmentMediaType(attachment) : undefined)
  const data = isAttachmentData(attachment.data) ? attachment.data : undefined
  const fetchData = typeof attachment.fetchData === "function"
    ? async () => {
        try {
          const value = await attachment.fetchData?.()
          const resolved = isAttachmentData(value) ? value : undefined
          if (!resolved) {
            throw agentDiagnostics.AGENT_R0816({ message: "[vitehub] Chat attachment fetchData() did not return supported attachment data." })
          }
          return resolved
        } catch (cause) {
          if (cause instanceof Error && cause.message.startsWith("[vitehub] Chat attachment fetchData()")) throw cause
          throw agentDiagnostics.AGENT_R0817({ message: "[vitehub] Chat attachment fetchData() failed.", cause })
        }
      }
    : undefined
  const url = typeof attachment.url === "string" && attachment.url ? attachment.url : undefined
  if (!data && !fetchData && !url) return undefined
  const part = objectWithoutUndefined({
    data,
    fetchData,
    fetchMetadata: attachment.fetchMetadata,
    id: `attachment-${index + 1}`,
    mediaType: mediaType ?? (type === "audio" ? "audio/ogg" : type === "image" ? "image/jpeg" : "application/octet-stream"),
    name: attachment.name,
    size: attachment.size,
    type,
    url,
  })
  // SAFETY: Every normalized field above satisfies AttachmentPart.
  return part as AttachmentPart
}

function chatAttachmentReference(part: AttachmentPart): Record<string, unknown> {
  return objectWithoutUndefined({
    id: part.id,
    mediaType: part.mediaType,
    name: part.name,
    size: part.size,
    type: part.type,
  })
}

function replyAttachmentInputPart(part: AttachmentPart, index: number): AttachmentPart | undefined {
  if (!part.data && !part.fetchData) return
  const { fetchMetadata: _fetchMetadata, url: _url, ...input } = part
  return { ...input, id: `reply-input-attachment-${index + 1}` }
}

function attachmentFallbackLabel(attachment: Attachment): string {
  if (typeof attachment.type === "string" && attachment.type) return attachment.type
  if (typeof attachment.mimeType === "string" && attachment.mimeType) return attachment.mimeType
  return "file"
}

function attachmentFallbackText(attachments: Attachment[]): string {
  if (!attachments.length) return ""
  const labels = attachments.map(attachmentFallbackLabel)
  if (labels.length === 1) {
    const article = /^[aeiou]/i.test(labels[0] ?? "") ? "an" : "a"
    return `Sent ${article} ${labels[0]} attachment.`
  }
  const counts = new Map<string, number>()
  for (const label of labels) {
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const summary = [...counts.entries()].map(([label, count]) => `${count} ${label}${count === 1 ? "" : "s"}`).join(", ")
  return `Sent attachments: ${summary}.`
}

async function chatMessageParts(message: ChatSdkMessage, options: ChatMessagePartOptions = {}): Promise<MessagePart[]> {
  const parts: MessagePart[] = []
  if (message.text) {
    parts.push({ id: "text-0", text: message.text, type: "text" })
  }
  const attachmentParts = await Promise.all(message.attachments.map(async (source, index) => {
    const attachment = options.rehydrateAttachment ? options.rehydrateAttachment(source) : source
    return await textPartFromAttachment(attachment, index, options) ?? attachmentPartFromAttachment(attachment, index)
  }))
  for (const part of attachmentParts) {
    if (part) parts.push(part)
  }
  if (!parts.length) {
    const text = attachmentFallbackText(message.attachments)
    if (text) parts.push({ id: "text-0", text, type: "text" })
  }
  return parts
}

async function chatMessagePartsWithReply(message: ChatSdkMessage, options: ChatMessagePartOptions = {}): Promise<MessagePart[]> {
  const parts = await chatMessageParts(message, options)
  if (!parts.length || !message.replyTo) return parts
  const replyContext = chatReplyMetadata(message)!
  delete replyContext.text
  const replyParts: MessagePart[] = []
  if (message.replyTo.text) {
    replyParts.push({
      data: { text: message.replyTo.text },
      id: "reply-text-0",
      type: "data-chat-reply-text",
    })
  }
  for (const [index, source] of message.replyTo.attachments.entries()) {
    const part = attachmentPartFromAttachment(source, index)
    if (!part) continue
    const input = options.includeReplyAttachmentInput ? replyAttachmentInputPart(part, index) : undefined
    replyParts.push({
      data: {
        attachment: chatAttachmentReference(part),
        availability: input ? "included" : "reference-only",
      },
      id: `reply-${part.id || index + 1}`,
      type: "data-chat-reply-attachment",
    })
    if (input) replyParts.push(input)
  }
  return [
    {
      data: { ...replyContext, kind: "reply_to_message" },
      id: "reply-context",
      type: "data-chat-reply-context",
    },
    ...replyParts,
    {
      data: { kind: "user_message", messageId: message.id },
      id: "user-message-context",
      type: "data-chat-user-message-context",
    },
    ...parts,
  ]
}

function chatReplyMetadata(message: ChatSdkMessage): Record<string, unknown> | undefined {
  const replyTo = message.replyTo
  if (!replyTo) return
  return objectWithoutUndefined({
    attachmentCount: replyTo.attachments.length,
    author: objectWithoutUndefined({
      fullName: replyTo.author.fullName,
      isBot: replyTo.author.isBot,
      isMe: replyTo.author.isMe,
      userId: replyTo.author.userId,
      userName: replyTo.author.userName,
    }),
    dateSent: isoDate(replyTo.metadata.dateSent),
    messageId: replyTo.id,
    text: replyTo.text,
  })
}

function chatMessageMetadata(thread: Thread, message: ChatSdkMessage, messageContext?: MessageContext): Record<string, unknown> | undefined {
  const platformChannelId = thread.adapter.channelIdFromThreadId(message.threadId)
  return objectWithoutUndefined({
    chat: objectWithoutUndefined({
      edited: message.metadata.edited,
      editedAt: isoDate(message.metadata.editedAt),
      isMention: message.isMention,
      messageId: message.id,
      replyTo: chatReplyMetadata(message),
      platform: objectWithoutUndefined({
        channelId: platformChannelId,
        threadId: message.threadId,
      }),
      skippedCount: messageContext?.skipped.length,
      threadId: message.threadId,
      totalSinceLastHandler: messageContext?.totalSinceLastHandler,
    }),
  })
}

async function chatSdkMessageToUiMessage(
  message: ChatSdkMessage,
  metadata?: Record<string, unknown>,
  options?: ChatMessagePartOptions,
): Promise<UIMessageLike> {
  const uiMessage: UIMessageLike = {
    createdAt: isoDate(message.metadata.dateSent),
    id: message.id,
    ...(metadata ? { metadata } : {}),
    parts: await chatMessagePartsWithReply(message, options),
    role: message.author.isMe ? "assistant" : "user",
  }
  chatUiMessageSources.set(uiMessage, message)
  return uiMessage
}

const chatUiMessageSources = new WeakMap<UIMessageLike, ChatSdkMessage>()
const chatReplyQuoteMaxLength = 280

function chatHistoryPartOptions(thread: Thread, options: AgentChatOptions | undefined): ChatMessagePartOptions {
  if (!chatTriggerHistoryImages(resolveChatTriggerHistory(options)).maxImages) return {}
  // SAFETY: Chat SDK adapters may implement this optional method. The Adapter type does not declare it.
  const adapter = thread.adapter as Adapter & { rehydrateAttachment?: (attachment: Attachment) => Attachment }
  const rehydrate = adapter.rehydrateAttachment
  if (typeof rehydrate !== "function") return {}
  return {
    rehydrateAttachment(attachment) {
      const image = attachment.type === "image" || (typeof attachment.mimeType === "string" && attachment.mimeType.startsWith("image/"))
      if (!image || attachment.fetchData || attachment.data) return attachment
      try {
        return rehydrate.call(adapter, attachment)
      } catch {
        return attachment
      }
    },
  }
}

function chatMessageTime(value: unknown): number | undefined {
  const time = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? time : undefined
}

function chatHeaderTimeZone(options: AgentChatOptions | undefined): string {
  const timeZone = typeof options?.timeZone === "string" && options.timeZone ? options.timeZone : "UTC"
  return isValidChatHeaderTimeZone(timeZone) ? timeZone : "UTC"
}

function chatHeaderMessageId(id: unknown): string | undefined {
  return typeof id === "string" && id ? id.split(":").pop() : undefined
}

function chatHeaderName(value: unknown): string {
  return String(value ?? "").replace(/[[\]]/g, "").replace(/\s+/g, " ").trim()
}

function chatHeaderAttachmentLabel(attachment: Attachment): string {
  const mediaType = typeof attachment.mimeType === "string" ? attachment.mimeType : ""
  const label = attachment.type === "image" || mediaType.startsWith("image/")
    ? "photo"
    : attachment.type === "audio" || mediaType.startsWith("audio/")
      ? "voice"
      : attachment.type === "video" || mediaType.startsWith("video/") ? "video" : "file"
  const uniqueId = attachment.fetchMetadata?.fileUniqueId
  return typeof uniqueId === "string" && uniqueId ? `${label} ${uniqueId}` : label
}

function chatHeaderQuote(text: string): string {
  const quote = text.replace(/\s+/g, " ").trim()
  return quote.length > chatReplyQuoteMaxLength ? `${quote.slice(0, chatReplyQuoteMaxLength - 1)}…` : quote
}

type UIMessageLikePart = NonNullable<UIMessageLike["parts"]>[number]

export function chatPartType(part: UIMessageLikePart): string | undefined {
  return typeof part.type === "string" ? part.type : undefined
}

function chatPartId(part: UIMessageLikePart): string | undefined {
  return "id" in part && typeof part.id === "string" ? part.id : undefined
}

function isChatReplyModelPart(part: UIMessageLikePart): boolean {
  const type = chatPartType(part)
  return !!type && isChatReplyPartType(type)
}

function chatReplyLine(replyTo: ChatSdkMessage, timeZone: string, keptIds: Set<string>, shownIds: Set<string>): string {
  const author = replyTo.author.isMe
    ? "your"
    : replyTo.author.isBot === true ? "bot" : `${chatHeaderName(replyTo.author.fullName || replyTo.author.userName || "user")}'s`
  const time = chatMessageTime(replyTo.metadata.dateSent)
  const quote = shownIds.has(replyTo.id) ? "(shown above)" : replyTo.text ? `"${chatHeaderQuote(replyTo.text)}"` : ""
  const media = replyTo.attachments.map((attachment, index) =>
    `${chatHeaderAttachmentLabel(attachment)}${keptIds.has(`reply-input-attachment-${index + 1}`) ? " attached below" : " (not shown)"}`)
  return formatChatReplyLine({
    author,
    media,
    messageId: chatHeaderMessageId(replyTo.id) ?? "unknown",
    quote,
    time: time === undefined ? undefined : formatChatHeaderTime(time, timeZone, true),
  })
}

/**
 * Steering input reaches a run that has not seen this message's history window, so its reply
 * line quotes the message it answers instead of pointing to it as shown above.
 */
export function chatSteeringUiMessage(uiMessage: UIMessageLike, message: ChatSdkMessage, options: AgentChatOptions | undefined): UIMessageLike {
  if (!message.replyTo || !Array.isArray(uiMessage.parts)) return uiMessage
  const keptIds = new Set(uiMessage.parts.map(chatPartId).filter((id) => typeof id === "string"))
  const replyLine = chatReplyLine(message.replyTo, chatHeaderTimeZone(options), keptIds, new Set())
  return {
    ...uiMessage,
    parts: uiMessage.parts.map(part => chatPartType(part) === "data-chat-reply-context"
      ? { ...part, data: { ...("data" in part && isRuntimeRecord(part.data) ? part.data : {}), modelText: replyLine } }
      : part),
  }
}

function decorateChatTriggerMessages(
  thread: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
  messageContext: MessageContext | undefined,
  messages: UIMessageLike[],
): UIMessageLike[] {
  const timeZone = chatHeaderTimeZone(options)
  const { maxAgeMs, maxImages } = chatTriggerHistoryImages(resolveChatTriggerHistory(options))
  const currentTime = chatMessageTime(message.metadata.dateSent) ?? Date.now()
  const isRecent = (time: number | undefined) => time !== undefined && currentTime - time <= maxAgeMs
  const retainedIds = new Set([message.id, ...(messageContext?.skipped ?? []).map(item => item.id)].filter(Boolean))
  const retainedMessages = new Set([message, ...(messageContext?.skipped ?? [])])
  const shownIds = new Set(messages.filter(item => isRecent(chatMessageTime(item.createdAt))).map(item => item.id).filter((id) => typeof id === "string"))
  let remainingImages = maxImages
  const decorated = messages.slice().reverse().map((uiMessage): UIMessageLike => {
    if (!Array.isArray(uiMessage.parts)) return uiMessage
    if (uiMessage.role !== "user") return { ...uiMessage, parts: uiMessage.parts.filter(part => !isChatReplyModelPart(part)) }
    const source = chatUiMessageSources.get(uiMessage)
    const retained = (!!uiMessage.id && retainedIds.has(uiMessage.id)) || (!!source && retainedMessages.has(source))
    if (!source) {
      if (!retained) remainingImages -= uiMessage.parts.filter(part => isAttachmentPart(part) && part.type === "image").length
      return uiMessage
    }
    const parts = uiMessage.parts.filter(part => chatPartType(part) !== chatMessageHeaderPartType)
    if (!parts.length) return uiMessage
    const time = chatMessageTime(uiMessage.createdAt)
    const omittedAttachments: ChatOmittedAttachment[] = []
    const kept = parts.filter((part) => {
      if (retained || !isAttachmentPart(part) || chatPartId(part)?.startsWith("reply-input-")) return true
      const reason = part.type !== "image" ? "not-image" : !isRecent(time) ? "max-age" : remainingImages <= 0 ? "max-images" : undefined
      if (reason) {
        omittedAttachments.push({ ...(part.id ? { id: part.id } : {}), mediaType: part.mediaType, ...(part.name ? { name: part.name } : {}), reason })
        return false
      }
      remainingImages--
      return true
    })
    const keptIds = new Set(kept.map(chatPartId).filter((id) => typeof id === "string"))
    const media = source.attachments.map((attachment, index) => {
      const label = chatHeaderAttachmentLabel(attachment)
      return keptIds.has(`attachment-${index + 1}`) ? label : `${label} (not shown)`
    })
    const messageId = chatHeaderMessageId(uiMessage.id)
    const sender = thread.isDM
      ? undefined
      : `from ${chatHeaderName(source.author.fullName || source.author.userName || "unknown")} (id ${chatHeaderName(source.author.userId)})`
    const header = formatChatMessageHeader([
      time === undefined ? undefined : formatChatHeaderTime(time, timeZone),
      messageId ? `msg ${messageId}` : undefined,
      sender,
      ...media,
      source.metadata.edited ? "edited" : undefined,
    ])
    const replyLine = source.replyTo ? chatReplyLine(source.replyTo, timeZone, keptIds, shownIds) : undefined
    return {
      ...uiMessage,
      parts: [
        { data: { modelText: header, ...(omittedAttachments.length ? { omittedAttachments } : {}) }, id: "message-header", type: chatMessageHeaderPartType },
        ...kept.map(part => isChatReplyModelPart(part)
          ? { ...part, data: { ...("data" in part && isRuntimeRecord(part.data) ? part.data : {}), modelText: part.type === "data-chat-reply-context" && replyLine ? replyLine : "" } }
          : part),
      ],
    }
  })
  return decorated.reverse()
}

export function chatAuthorizationUiMessage(thread: Thread, message: ChatSdkMessage, messageContext?: MessageContext): UIMessageLike {
  const metadata = chatMessageMetadata(thread, message, messageContext)
  return {
    createdAt: isoDate(message.metadata.dateSent),
    id: message.id,
    ...(metadata ? { metadata } : {}),
    parts: message.text ? [{ id: "text-0", text: message.text, type: "text" }] : [],
    role: message.author.isMe ? "assistant" : "user",
  }
}

interface ChatThreadHistoryCache {
  getMessages(threadId: string, limit?: number): Promise<ChatSdkMessage[]>
}

export function chatThreadHistoryCache(thread: Thread): ChatThreadHistoryCache | undefined {
  // SAFETY: Chat SDK attaches the optional thread history cache under _threadHistory.
  const history = (thread as { _threadHistory?: unknown })._threadHistory
  if (!history || typeof history !== "object") return
  if (!("getMessages" in history) || typeof history.getMessages !== "function") return
  // SAFETY: Checking getMessages confirms this cache object implements ChatThreadHistoryCache.
  return history as ChatThreadHistoryCache
}

async function durableChatThreadMessages(thread: Thread, limit: number): Promise<ChatSdkMessage[]> {
  try {
    return (await chatThreadHistoryCache(thread)?.getMessages(thread.id, limit)) ?? []
  } catch {
    return []
  }
}

export async function chatTriggerMessages(
  thread: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
  messageContext?: MessageContext,
  historyThroughCurrent = false,
  previousMessages?: UIMessageLike[],
): Promise<UIMessageLike[]> {
  const messages = await selectChatTriggerMessages(thread, message, options, messageContext, historyThroughCurrent, previousMessages)
  return decorateChatTriggerMessages(thread, message, options, messageContext, messages)
}

async function selectChatTriggerMessages(
  thread: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
  messageContext?: MessageContext,
  historyThroughCurrent = false,
  previousMessages?: UIMessageLike[],
): Promise<UIMessageLike[]> {
  const current = await chatSdkMessageToUiMessage(message, chatMessageMetadata(thread, message, messageContext), {
    includeReplyAttachmentInput: true,
    rejectOversizedTextAttachments: true,
  })
  const queued = options?.concurrency === "queue" || options?.concurrency === "steer"
    ? await Promise.all((messageContext?.skipped ?? []).map(item => chatSdkMessageToUiMessage(item, undefined, {
        includeReplyAttachmentInput: true,
        rejectOversizedTextAttachments: true,
      })))
    : []
  const retained = [...queued, current]
  const limit = chatTriggerHistoryLimit(resolveChatTriggerHistory(options))
  if (!limit) return retained
  const history = chatHistoryPartOptions(thread, options)

  const durablePromise = durableChatThreadMessages(thread, limit)
  const fetchedRawNewestFirst: ChatSdkMessage[] = []
  const boundHistory = historyThroughCurrent || options?.concurrency === "steer"
  const unindexedRawNewestFirst: ChatSdkMessage[] = []
  let reachedCurrent = !boundHistory || !message.id
  const currentTime = chatMessageTime(message.metadata.dateSent)
  const maxUnindexedScan = Math.max(limit * 2, 50)
  const clockSkewGraceMs = 5 * 60_000
  let hitScanLimit = false
  let scannedBeforeCurrent = 0
  let olderBeforeCurrent = 0
  try {
    for await (const item of thread.messages) {
      if (!reachedCurrent) {
        if (item.id !== message.id) {
          scannedBeforeCurrent++
          if (!historyThroughCurrent && unindexedRawNewestFirst.length < limit) {
            unindexedRawNewestFirst.push(item)
          }
          const itemTime = chatMessageTime(item.metadata.dateSent)
          if (currentTime !== undefined && itemTime !== undefined && itemTime < currentTime - clockSkewGraceMs) {
            olderBeforeCurrent++
          }
          if (scannedBeforeCurrent >= maxUnindexedScan) {
            hitScanLimit = true
            break
          }
          if (historyThroughCurrent ? olderBeforeCurrent >= Math.min(limit, 5) : unindexedRawNewestFirst.length >= limit && olderBeforeCurrent > 0) {
            break
          }
          continue
        }
        reachedCurrent = true
      }
      fetchedRawNewestFirst.push(item)
      if (fetchedRawNewestFirst.length >= limit) break
    }
  } catch {
    console.warn("[vitehub] Could not read the full Channel thread history. Using the available messages.")
  }
  if (!reachedCurrent && !historyThroughCurrent) {
    for (const item of unindexedRawNewestFirst) {
      const time = chatMessageTime(item.metadata.dateSent)
      if (!hitScanLimit || (currentTime !== undefined && time !== undefined && time < currentTime)) fetchedRawNewestFirst.push(item)
    }
  }

  let durable = await durablePromise
  if (boundHistory && message.id) {
    const currentIndex = durable.findIndex(item => item.id === message.id)
    durable = currentIndex >= 0 ? durable.slice(0, currentIndex + 1) : []
  }

  const dedupedRaw: ChatSdkMessage[] = []
  const rawIndexById = new Map<string, number>()
  for (const item of [...durable, ...fetchedRawNewestFirst.slice().reverse()]) {
    if (!item.id) {
      dedupedRaw.push(item)
      continue
    }
    const existing = rawIndexById.get(item.id)
    if (existing === undefined) {
      rawIndexById.set(item.id, dedupedRaw.length)
      dedupedRaw.push(item)
    } else {
      dedupedRaw[existing] = item
    }
  }

  let selectedRaw: ChatSdkMessage[] | undefined = dedupedRaw
  let messages: UIMessageLike[] = []
  const currentRawIndex = current.id ? dedupedRaw.findIndex(item => item.id === current.id) : -1
  if (historyThroughCurrent && current.id) {
    if (currentRawIndex >= 0) {
      selectedRaw = dedupedRaw.slice(0, currentRawIndex + 1)
    } else {
      selectedRaw = undefined
      const previousIndex = previousMessages?.findIndex(item => item.id === current.id) ?? -1
      messages = previousMessages && previousIndex >= 0 ? previousMessages.slice(0, previousIndex + 1) : [current]
    }
  } else if (current.id && currentRawIndex >= 0 && boundHistory) {
    selectedRaw = dedupedRaw.slice(0, currentRawIndex + 1)
  }

  if (selectedRaw) {
    const needsAppendCurrent = !(historyThroughCurrent && current.id) && (!current.id || currentRawIndex < 0)
    const sliceCount = needsAppendCurrent ? Math.max(0, limit - 1) : limit
    const windowedRaw = sliceCount ? selectedRaw.slice(-sliceCount) : []
    const retainedById = new Map<string, UIMessageLike>()
    for (const item of retained) {
      if (item.id) retainedById.set(item.id, item)
    }
    const converted = await Promise.all(windowedRaw.map(item =>
      (item.id ? retainedById.get(item.id) : undefined) ?? chatSdkMessageToUiMessage(item, undefined, history),
    ))
    messages = needsAppendCurrent ? [...converted, current] : converted
  }

  if (!queued.length) return messages.slice(-limit)
  const retainedIds = new Set(retained.map(item => item.id))
  return [...messages.slice(-limit).filter(item => !retainedIds.has(item.id)), ...retained]
}

export function createChatTriggerInput(
  provider: string,
  thread: Thread,
  message: ChatSdkMessage,
  messages: UIMessageLike[],
  messageContext?: MessageContext,
  channelId?: string,
  deliveryId?: string,
): AgentChatMessageTriggerInput {
  const platformChannelId = thread.adapter.channelIdFromThreadId(message.threadId)
  const runId = `${provider}:${message.id || deliveryId}`
  const user = objectWithoutUndefined({
    id: message.author.userId,
    isBot: message.author.isBot,
    isMe: message.author.isMe,
    name: message.author.fullName,
    username: message.author.userName,
  })
  const email = chatMessageAuthorEmail(message)
  return {
    ...(email ? { meta: { email } } : {}),
    messages: scopeCurrentChatUiMessage(messages, message.id, runId),
    run: {
      channelId: channelId || platformChannelId,
      messageId: message.id,
      origin: provider,
      runId,
      threadId: message.threadId,
    },
    user,
  }
}

export function scopeCurrentChatUiMessage(messages: UIMessageLike[], messageId: string | undefined, scope: string): UIMessageLike[] {
  const currentIndex = messageId ? messages.findIndex((message) => message.id === messageId) : messages.length - 1
  const current = messages[currentIndex]
  if (!current || current.id) return messages
  return messages.map((message, index) => (index === currentIndex ? { ...message, id: `${scope}:ui-${index}` } : message))
}

export function accessChatInput(thread: Thread, message: ChatSdkMessage, messageContext?: MessageContext): Record<string, unknown> {
  return {
    message: objectWithoutUndefined({
      attachmentCount: message.attachments.length,
      id: message.id,
      isMention: message.isMention,
      text: message.text,
      threadId: message.threadId,
    }),
    queue: objectWithoutUndefined({
      skippedCount: messageContext?.skipped.length,
      totalSinceLastHandler: messageContext?.totalSinceLastHandler,
    }),
    thread: {
      id: thread.id,
      isDM: thread.isDM,
    },
  }
}

export function isTextChatMessage(message: AgentChatMessage): message is { text: string } {
  return typeof message === "object" && message !== null && "text" in message && typeof message.text === "string"
}
