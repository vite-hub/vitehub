/*
 * Channel history: the bounded export of a Channel's history and the parts that the conversation reader uses.
 *
 * This module owns:
 * - the signed history export for a Channel that declares a history collection, with an optional Invocation join.
 * - the message and attachment records of an export, with attachment data as base64.
 * - the threads and the Invocations that the Invocation journal knows for a Channel.
 * - the retention of a Channel: thread history limits and whether transcripts are kept and durable.
 * - the public `AgentChannelRetention`, `AgentChannelInfo`, `AgentChannelThread` and `AgentChannelConversation` types.
 *
 * Callers rely on these invariants:
 * - One attachment is at most 25 MiB, and all attachments share one byte budget. An attachment that does not fit,
 *   that cannot be read, or that takes more than 30 seconds is marked `unavailable` with its URL. It does not fail
 *   the export.
 * - An archive larger than 35 MiB is refused with status 400. A size check stops as soon as the limit is passed.
 * - An invalid request or query gets status 400 before a collection page is read.
 * - A journal that cannot be read gives no Invocations to a conversation. `channelJournalThreads` throws instead.
 * - Transcripts are kept only with a durable State or an explicit `transcripts` config. `false` turns them off.
 *
 * This module does not read a thread from the chat provider, check the caller, or resolve the Chat State. The routes
 * module does that and then uses these parts.
 */
import { isDurableAgentState } from "../internal/state-lock.ts"
import type { Adapter, Attachment, Message as ChatSdkMessage, StateAdapter, TranscriptsConfig } from "chat"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { attachmentStringBytes, isAttachmentBlob, isUint8ArrayValue } from "../messages.ts"
import type { ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import type { AgentChannelHistory, AgentChannelHistoryQuery, AgentChatOptions, AgentHostIdentity, AgentInput } from "../types.ts"
import { type ChannelConversationInvocation, type ChannelConversationMessage, type ChannelTranscriptEntry, stripChannelModelHeader } from "../internal/channel-conversation.ts"
import { isoDate, objectWithoutUndefined } from "./chat-messages.ts"

export function createJsonErrorResponse(status: number, message: string): Response {
  return Response.json(
    {
      error: true,
      status,
      statusText: message,
      message,
    },
    { status },
  )
}

export function createBadRequest(message: string): Response {
  return createJsonErrorResponse(400, message)
}

/**
 * The transcripts of a chat Channel. ViteHub keeps every inbound and outbound message in Chat SDK's transcript store
 * when the State is durable, `false` turns it off, and a config sets the limits. Without a durable State and without a
 * config, nothing is kept.
 */
export function effectiveTranscripts(options: AgentChatOptions | undefined, state: StateAdapter): TranscriptsConfig | undefined {
  const configured = options?.transcripts
  if (configured === false) return undefined
  if (configured) return configured
  return isDurableAgentState(state) ? {} : undefined
}

/** The name that identifies this Agent's Invocations. It matches the name of the Invocation journal. */
export function routeAgentInvocationName(agent: AgentInput<ViteAgentRouteRuntimeContext>, identity: AgentHostIdentity | undefined): string | undefined {
  return (isRuntimeRecord(agent) && typeof agent.name === "string" && agent.name) || identity?.name
}

function historyBytesToBase64(data: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < data.length; offset += 0x8000) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

export const channelHistoryAttachmentMaxBytes: number = 25 * 1024 * 1024
export const channelHistoryArchiveMaxBytes: number = 35 * 1024 * 1024

function channelHistoryAttachmentBytes(value: unknown): Uint8Array | undefined {
  let bytes: Uint8Array
  const prototype = Object.getPrototypeOf(Uint8Array.prototype)
  if (isUint8ArrayValue(value)) {
    // Native accessors read the typed-array slots, ignoring shadowing own properties.
    bytes = new Uint8Array(
      Object.getOwnPropertyDescriptor(prototype, "buffer")!.get!.call(value),
      Object.getOwnPropertyDescriptor(prototype, "byteOffset")!.get!.call(value),
      Object.getOwnPropertyDescriptor(prototype, "byteLength")!.get!.call(value),
    )
  } else {
    try {
      // The native getter checks the ArrayBuffer brand across JavaScript realms.
      Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!.call(value)
      // SAFETY: The native getter above accepts only genuine ArrayBuffer values.
      bytes = new Uint8Array(value as ArrayBuffer)
    } catch {
      return undefined
    }
  }
  return bytes.byteLength <= channelHistoryAttachmentMaxBytes ? bytes : undefined
}

export async function boundedChannelHistoryOperation(operation: () => unknown | Promise<unknown>, signal: AbortSignal): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const abort = () => settle(reject, signal.reason)
    const timeout = setTimeout(() => settle(reject, new DOMException("Attachment read timed out.", "TimeoutError")), 30_000)
    const settle = (callback: (value: unknown) => void, value: unknown) => {
      clearTimeout(timeout)
      signal.removeEventListener("abort", abort)
      callback(value)
    }
    if (signal.aborted) {
      settle(reject, signal.reason)
      return
    }
    signal.addEventListener("abort", abort, { once: true })
    Promise.resolve()
      .then(operation)
      .then(
        (value) => settle(resolve, value),
        (error) => settle(reject, error),
      )
  })
}

function channelHistoryStringByteLength(value: string, mediaType: string): number | undefined {
  const dataUrl = /^data:([^,]*?),(.*)$/is.exec(value)
  const encoded = dataUrl?.[2] ?? value
  const base64 = dataUrl ? dataUrl[1]!.split(";").some((parameter) => parameter.toLowerCase() === "base64") : !isTextAttachmentDataMediaType(mediaType)
  if (base64) {
    let length = 0
    let padding = 0
    for (const character of encoded) {
      if (/\s/.test(character)) continue
      length++
      padding = character === "=" ? padding + 1 : 0
    }
    return Math.max(0, Math.floor((length * 3) / 4) - Math.min(padding, 2))
  }
  let bytes = 0
  for (let index = 0; index < encoded.length; ) {
    if (dataUrl && encoded[index] === "%") {
      if (!/^[\da-f]{2}$/i.test(encoded.slice(index + 1, index + 3))) return
      bytes++
      index += 3
      continue
    }
    const codePoint = encoded.codePointAt(index)!
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    index += codePoint > 0xffff ? 2 : 1
  }
  return bytes
}

function isTextAttachmentDataMediaType(mediaType: string): boolean {
  const normalized = mediaType.split(";", 1)[0]!.trim().toLowerCase()
  return (
    normalized.startsWith("text/") ||
    normalized === "application/json" ||
    normalized === "application/xml" ||
    normalized.endsWith("+json") ||
    normalized.endsWith("+xml")
  )
}

async function channelHistoryAttachment(
  attachment: Attachment,
  adapter: Adapter,
  budget: { remaining: number },
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const unavailable = (resolved: Attachment = attachment) =>
    objectWithoutUndefined({
      fetchMetadata: resolved.fetchMetadata,
      height: resolved.height,
      mimeType: resolved.mimeType,
      name: resolved.name,
      size: resolved.size,
      type: resolved.type,
      unavailable: true,
      url: resolved.url,
      width: resolved.width,
    })
  if (budget.remaining <= 0) return unavailable()
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const rehydrate = (adapter as Adapter & { rehydrateAttachment?: (attachment: Attachment) => Attachment }).rehydrateAttachment
  let resolved = attachment
  try {
    if (rehydrate && !attachment.fetchData) resolved = rehydrate.call(adapter, attachment)
  } catch {
    return unavailable()
  }
  const maxBytes = Math.min(channelHistoryAttachmentMaxBytes, budget.remaining)
  let data: unknown = typeof resolved.size === "number" && resolved.size > maxBytes ? undefined : resolved.data
  if (isAttachmentBlob(data)) {
    const blob = isAttachmentBlob(data) ? data : undefined
    if (blob && blob.size <= maxBytes) {
      try {
        // SAFETY: The helper binds the native arrayBuffer method to a branded Blob.
        data = new Uint8Array(await boundedChannelHistoryOperation(() => blob.arrayBuffer(), signal) as ArrayBuffer)
      } catch {
        data = undefined
      }
    } else data = undefined
  }
  const boundedLazySize = typeof resolved.size === "number" && Number.isFinite(resolved.size) && resolved.size >= 0 && resolved.size <= maxBytes
  if (!data && resolved.fetchData && boundedLazySize) {
    try {
      data = await boundedChannelHistoryOperation(() => resolved.fetchData!(), signal)
    } catch {}
  }
  if (isAttachmentBlob(data)) {
    const blob = isAttachmentBlob(data) ? data : undefined
    if (blob && blob.size <= maxBytes) {
      try {
        // SAFETY: The helper binds the native arrayBuffer method to a branded Blob.
        data = new Uint8Array(await boundedChannelHistoryOperation(() => blob.arrayBuffer(), signal) as ArrayBuffer)
      } catch {
        data = undefined
      }
    } else data = undefined
  }
  let bytes: Uint8Array | undefined
  try {
    if (typeof data === "string") {
      const mediaType = resolved.mimeType || "application/octet-stream"
      const byteLength = channelHistoryStringByteLength(data, mediaType)
      bytes = byteLength !== undefined && byteLength <= maxBytes ? attachmentStringBytes(data, mediaType) : undefined
    } else bytes = channelHistoryAttachmentBytes(data)
  } catch {}
  const boundedBytes = bytes && bytes.byteLength <= maxBytes ? bytes : undefined
  if (boundedBytes) budget.remaining -= boundedBytes.byteLength
  return objectWithoutUndefined({
    data: boundedBytes ? historyBytesToBase64(boundedBytes) : undefined,
    fetchMetadata: resolved.fetchMetadata,
    height: resolved.height,
    mimeType: resolved.mimeType,
    name: resolved.name,
    size: resolved.size,
    type: resolved.type,
    unavailable: !boundedBytes || undefined,
    url: boundedBytes ? undefined : resolved.url,
    width: resolved.width,
  })
}

export function boundedJsonByteLength(value: unknown, maxBytes: number, seen: Set<object> = new Set<object>()): number | undefined {
  if (value === null) return 4
  if (typeof value === "boolean") return value ? 4 : 5
  if (typeof value === "number") return Number.isFinite(value) ? String(value).length : 4
  if (typeof value === "string") {
    let bytes = 2
    for (let index = 0; index < value.length; ) {
      const codePoint = value.codePointAt(index)!
      bytes +=
        codePoint === 0x22 || codePoint === 0x5c
          ? 2
          : codePoint >= 0xd800 && codePoint <= 0xdfff
            ? 6
            : codePoint <= 0x1f
              ? 6
              : codePoint <= 0x7f
                ? 1
                : codePoint <= 0x7ff
                  ? 2
                  : codePoint <= 0xffff
                    ? 3
                    : 4
      if (bytes > maxBytes) return
      index += codePoint > 0xffff ? 2 : 1
    }
    return bytes
  }
  if (typeof value !== "object" || value === null || seen.has(value)) return
  seen.add(value)
  let bytes = Array.isArray(value) ? 2 : 2
  const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item] as const) : Object.entries(value)
  for (let index = 0; index < entries.length; index++) {
    const [key, item] = entries[index]!
    const itemBytes = boundedJsonByteLength(item, maxBytes - bytes, seen)
    if (itemBytes === undefined) return
    bytes += itemBytes + (index ? 1 : 0)
    if (!Array.isArray(value)) {
      const keyBytes = boundedJsonByteLength(key, maxBytes - bytes, seen)
      if (keyBytes === undefined) return
      bytes += keyBytes + 1
    }
    if (bytes > maxBytes) return
  }
  seen.delete(value)
  return bytes
}

export function boundedUtf8ByteLength(value: string, maxBytes: number): number | undefined {
  let bytes = 0
  for (let index = 0; index < value.length; ) {
    const codePoint = value.codePointAt(index)!
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (bytes > maxBytes) return
    index += codePoint > 0xffff ? 2 : 1
  }
  return bytes
}

export async function channelHistoryMessage(
  message: ChatSdkMessage,
  adapter: Adapter,
  budget: { remaining: number },
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const attachments: Record<string, unknown>[] = []
  for (const attachment of message.attachments) {
    attachments.push(await channelHistoryAttachment(attachment, adapter, budget, signal))
  }
  return objectWithoutUndefined({
    attachments,
    author: message.author,
    deleted: isRuntimeRecord(message) && message.deleted === true ? true : undefined,
    formatted: message.formatted,
    id: message.id,
    isMention: message.isMention,
    links: message.links,
    metadata: objectWithoutUndefined({
      dateSent: message.metadata.dateSent.toISOString(),
      deleted: isRuntimeRecord(message.metadata) && message.metadata.deleted === true ? true : undefined,
      edited: message.metadata.edited,
      editedAt: isoDate(message.metadata.editedAt),
    }),
    replyTo: message.replyTo ? await channelHistoryMessage(message.replyTo, adapter, budget, signal) : undefined,
    text: message.text,
    threadId: message.threadId,
  })
}

function channelHistoryQuery(value: unknown): value is AgentChannelHistoryQuery {
  return typeof value === "object" && value !== null && Object.values(value).every(entry => entry === undefined
    || typeof entry === "string"
    || (Array.isArray(entry) && entry.every(item => typeof item === "string")))
}

function channelHistoryInvocationText(record: { observations: readonly { name: string, attributes?: Record<string, unknown> }[] }): string | undefined {
  const finish = record.observations.findLast(observation => observation.name === "agent.invocation.finish")
  return typeof finish?.attributes?.["result.text"] === "string" ? finish.attributes["result.text"] : undefined
}

function channelHistoryInvocationDeliveries(
  record: { observations: readonly { name: string, attributes?: Record<string, unknown> }[] },
): Array<{ channel: string, text: string }> {
  return record.observations.flatMap(observation => {
    if (observation.name !== "agent.channel.delivery.effect" || observation.attributes?.["channel.effect.kind"] !== "reply") return []
    const text = observation.attributes?.["channel.effect.content"]
    if (typeof text !== "string" || !text) return []
    const channel = typeof observation.attributes?.["channel.effect.channel"] === "string"
      ? observation.attributes["channel.effect.channel"]
      : "unknown"
    return [{ channel, text }]
  })
}

interface ChannelHistoryInvocationEntry {
  thread?: string
  invocation: Record<string, unknown>
}

async function channelHistoryInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  channel: string,
  history: AgentChannelHistory,
  keys: ReadonlySet<string>,
  agentName?: string,
): Promise<Map<string, ChannelHistoryInvocationEntry[]>> {
  const result = new Map<string, ChannelHistoryInvocationEntry[]>()
  if (!agent.invocations || !keys.size) return result
  let cursor: string | undefined
  do {
    const page = await agent.invocations.list({ ...(agentName ? { agentName } : {}), ...(cursor ? { cursor } : {}), limit: 1000 })
    for (const summary of page.invocations) {
      if (summary.channelId !== channel) continue
      const annotatedKey = summary.annotations?.["vitehub.channel.key"]
      // A declared key remains authoritative. Only legacy records use the recovery hook.
      if (annotatedKey !== undefined ? typeof annotatedKey !== "string" || !keys.has(annotatedKey) : !history.invocationItem) continue
      const record = await agent.invocations.get(summary.id)
      if (!record) continue
      let key = annotatedKey
      let thread = summary.annotations?.["vitehub.channel.thread"]
      if (annotatedKey === undefined && history.invocationItem) {
        try {
          const item = await history.invocationItem(record)
          if (item === undefined) continue
          key = history.key(item)
          thread = history.thread?.(item)
        }
        catch { continue }
      }
      if (typeof key !== "string" || !key.trim() || !keys.has(key)) continue
      const start = record.observations.find(observation => observation.name === "agent.invocation.start")
      const dryRun = start?.attributes?.["input.hasDryRun"] === true
      const label = typeof record.annotations?.triggeredBy === "string" && record.annotations.triggeredBy.trim() ? record.annotations.triggeredBy : null
      const entries = result.get(key) || []
      entries.push({
        ...(typeof thread === "string" && thread.trim() ? { thread } : {}),
        invocation: {
          id: record.id,
          status: record.status,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          dryRun,
          label,
          deliveries: channelHistoryInvocationDeliveries(record),
          ...(channelHistoryInvocationText(record) !== undefined ? { text: channelHistoryInvocationText(record) } : {}),
        },
      })
      result.set(key, entries)
    }
    cursor = page.cursor
  } while (cursor)
  return result
}

export async function createCollectionChannelHistoryResponse(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  channelId: string,
  history: AgentChannelHistory,
  request: Request,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => undefined)
  if (!isRuntimeRecord(body) || (body.cursor !== undefined && (typeof body.cursor !== "string" || !body.cursor)) || (body.threadId !== undefined && (typeof body.threadId !== "string" || !body.threadId.trim())) || (body.invocations !== undefined && typeof body.invocations !== "boolean") || (body.query !== undefined && !channelHistoryQuery(body.query))) {
    return createBadRequest("Channel history export request is invalid.")
  }
  const rawQuery = body.query || {}
  let query: object
  try {
    query = await history.collection.parseQuery(rawQuery)
  }
  catch (error) {
    return createJsonErrorResponse(400, error instanceof Error ? error.message : "Channel history query is invalid.")
  }
  if (body.threadId && !history.thread) return createJsonErrorResponse(400, "Channel history export does not support --thread for this Channel.")
  const threadId = typeof body.threadId === "string" ? body.threadId.trim() : undefined
  const items: Array<Record<string, unknown>> = []
  let page: { items: unknown[], nextCursor: string | null }
  try {
    page = await history.collection.page({ ...(typeof body.cursor === "string" ? { cursor: body.cursor } : {}), query, signal: request.signal })
  }
  catch (error) {
    return createJsonErrorResponse(400, error instanceof Error ? error.message : "Channel history export failed.")
  }
  for (const item of page.items) {
    let key = ""
    let thread: string | undefined
    try {
      const value = history.key(item)
      if (typeof value === "string") key = value
    }
    catch {}
    if (history.thread) {
      try {
        const value = history.thread(item)
        if (typeof value === "string") thread = value
      }
      catch {}
    }
    if (threadId && thread !== threadId) continue
    items.push({ key, ...(thread !== undefined ? { thread } : {}), item })
  }
  if (body.invocations === true) {
    const keys = new Set(items.flatMap(item => typeof item.key === "string" && item.key ? [item.key] : []))
    const joined = await channelHistoryInvocations(agent, channelId, history, keys, routeAgentInvocationName(agent, context.agentIdentity))
    for (const item of items) {
      item.invocations = (typeof item.key === "string" ? joined.get(item.key) || [] : [])
        .filter(entry => entry.thread === undefined || item.thread === undefined || entry.thread === item.thread)
        .map(entry => entry.invocation)
    }
  }
  const responseBody = {
    agent: context.agentIdentity?.name || "agent",
    channel: channelId,
    exportedAt: new Date().toISOString(),
    query: rawQuery,
    items,
    nextCursor: page.nextCursor,
  }
  const serialized = JSON.stringify(responseBody)
  if (boundedUtf8ByteLength(serialized, channelHistoryArchiveMaxBytes) === undefined) {
    return createJsonErrorResponse(400, "Channel history archive exceeds the 35 MiB response limit.")
  }
  return new Response(serialized, { headers: { "cache-control": "no-store", "content-type": "application/json" } })
}

export interface AgentChannelRetention {
  /** True when the Channel keeps transcripts in durable Agent State, so history outlives the provider window. */
  durable: boolean
  /** The provider thread cache keeps this many messages per thread. */
  maxMessages: number
  transcripts: boolean
  /** The provider thread cache keeps messages this long, in milliseconds. */
  ttlMs: number
}

export interface AgentChannelInfo {
  /** `false` for a Channel with its own history collection, which has no per-thread conversation. */
  conversations: boolean
  id: string
  /** The origin that the Channel's Invocations record, for a chat Channel the name of its adapter. */
  origin: string
  provider: string
  retention: AgentChannelRetention
  /** True when the Channel runs on the simulated chat of `agent.channels.simulate`, not on its provider. */
  simulated: boolean
  /** The path of the chat page of a simulated Channel, which is its webhook route. Only when the Channel is simulated. */
  simulator?: string
}

/** A thread that the Invocation journal knows. */
export interface AgentChannelThread {
  /** The ids of the people who started its Invocations. Read only when asked for. */
  invokerIds: string[]
  invocationCount: number
  labels: string[]
  lastActivity: string
  thread: string
  title?: string
}

export interface AgentChannelConversation {
  agent: string
  channel: string
  messages: ChannelConversationMessage[]
  /** The ids of the people in the thread: the authors, the transcript keys, and the starters of its Invocations. */
  participants: string[]
  provider: string
  retention: AgentChannelRetention
  /** True when the Channel runs on the simulated chat of `agent.channels.simulate`, not on its provider. */
  simulated: boolean
  threadId: string
  /** True when the transcript limit cut the oldest messages. */
  truncated: boolean
}

/** The most transcript entries that the reader takes for one person. */
export const channelTranscriptReadLimit = 500

export function channelRetention(chatOptions: AgentChatOptions | undefined, state: StateAdapter): AgentChannelRetention {
  const configuredHistory = isRuntimeRecord(chatOptions?.threadHistory) ? chatOptions.threadHistory : {}
  const transcripts = effectiveTranscripts(chatOptions, state) !== undefined
  return {
    durable: transcripts && isDurableAgentState(state),
    maxMessages: typeof configuredHistory.maxMessages === "number" ? configuredHistory.maxMessages : 100,
    transcripts,
    ttlMs: typeof configuredHistory.ttlMs === "number" ? configuredHistory.ttlMs : 7 * 24 * 60 * 60 * 1000,
  }
}

type JournalObservations = { observations: readonly { name: string, attributes?: Record<string, unknown> }[] }

/** The text of the message that started an Invocation, without the header line that ViteHub adds for the model. */
function channelInvocationPrompt(record: JournalObservations): string | undefined {
  const start = record.observations.find(observation => observation.name === "agent.invocation.start")
  const messages = start?.attributes?.["input.messages"]
  if (!Array.isArray(messages)) return undefined
  const last = messages.findLast(message => isRuntimeRecord(message) && message.role === "user")
  if (!isRuntimeRecord(last) || !Array.isArray(last.parts)) return undefined
  const body = last.parts.flatMap(part => isRuntimeRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n")
  return stripChannelModelHeader(body).trim() || undefined
}

async function* channelJournalSummaries(agent: AgentInput<ViteAgentRouteRuntimeContext>, context: ViteAgentRouteRuntimeContext) {
  if (!agent.invocations) return
  const agentName = routeAgentInvocationName(agent, context.agentIdentity)
  let cursor: string | undefined
  do {
    const page = await agent.invocations.list({ ...(agentName ? { agentName } : {}), ...(cursor ? { cursor } : {}), limit: 1000 })
    for (const summary of page.invocations) yield summary
    cursor = page.cursor
  } while (cursor)
}

/**
 * The Invocations of one thread. A journal that cannot be read gives none: a conversation is read without it, and the
 * signed `channels history` route never fails because of it.
 */
export async function channelConversationInvocations(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  origin: string,
  threadId: string,
): Promise<{ invocations: ChannelConversationInvocation[], readable: boolean }> {
  const invocations: ChannelConversationInvocation[] = []
  if (!agent.invocations) return { invocations, readable: true }
  try {
    for await (const summary of channelJournalSummaries(agent, context)) {
      // A chat Invocation records the adapter name of its Channel as its origin.
      if (summary.origin !== origin || summary.threadId !== threadId) continue
      const record = await agent.invocations.get(summary.id)
      if (!record) continue
      const start = record.observations.find(observation => observation.name === "agent.invocation.start")
      const source = start?.attributes?.["channel.delivery.source.id"]
      const invoker = start?.attributes?.["agent.invoker.id"]
      // Native effects (including Chat finish traces without a Channel name) target this Invocation's thread.
      // Independently configured channelDelivery() destinations have no `supported` evidence, even with the same name.
      const delivered = record.observations.filter(observation => observation.name === "agent.channel.delivery.effect"
        && observation.attributes?.["channel.effect.kind"] === "reply"
        && (observation.attributes["channel.effect.channel"] === undefined || observation.attributes["channel.effect.channel"] === origin)
        && observation.attributes["channel.effect.supported"] === true
        && observation.attributes["channel.effect.skipped"] === undefined
        && observation.attributes["error.message"] === undefined)
      const deliveries = channelHistoryInvocationDeliveries({ observations: delivered }).map(delivery => delivery.text)
      const finished = channelHistoryInvocationText(record)
      const prompt = channelInvocationPrompt(record)
      // The result text is only a reply when the Invocation delivered one to the thread.
      const replies = deliveries.length ? deliveries : record.status === "completed" && finished && delivered.length > 0 ? [finished] : []
      invocations.push({
        createdAt: record.createdAt,
        id: record.id,
        ...(typeof invoker === "string" && invoker ? { invokerId: invoker } : {}),
        ...(prompt ? { prompt } : {}),
        replies,
        ...(typeof source === "string" && source ? { sourceMessageId: source } : {}),
        status: record.status,
        ...(record.title ? { title: record.title } : {}),
        updatedAt: record.updatedAt,
      })
    }
  }
  catch {
    return { invocations: [], readable: false }
  }
  return { invocations, readable: true }
}

/** The threads that the journal knows for a Channel, one row each. Throws when the journal cannot be read. */
export async function channelJournalThreads(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  origin: string,
  withInvokers: boolean,
): Promise<AgentChannelThread[]> {
  const threads = new Map<string, AgentChannelThread & { titleAt?: string }>()
  for await (const summary of channelJournalSummaries(agent, context)) {
    if (summary.origin !== origin || !summary.threadId) continue
    const thread = threads.get(summary.threadId) ?? { invokerIds: [], invocationCount: 0, labels: [], lastActivity: summary.updatedAt, thread: summary.threadId }
    thread.invocationCount += 1
    if (summary.updatedAt > thread.lastActivity) thread.lastActivity = summary.updatedAt
    const label = summary.annotations?.triggeredBy
    if (typeof label === "string" && label.trim() && !thread.labels.includes(label.trim())) thread.labels.push(label.trim())
    if (summary.title && (!thread.titleAt || summary.createdAt > thread.titleAt)) {
      thread.title = summary.title
      thread.titleAt = summary.createdAt
    }
    if (withInvokers) {
      const record = await agent.invocations?.get(summary.id)
      const invoker = record?.observations.find(observation => observation.name === "agent.invocation.start")?.attributes?.["agent.invoker.id"]
      if (typeof invoker === "string" && invoker && !thread.invokerIds.includes(invoker)) thread.invokerIds.push(invoker)
    }
    threads.set(summary.threadId, thread)
  }
  return [...threads.values()].map(({ titleAt: _titleAt, ...thread }) => thread)
}

export function channelTranscriptEntry(value: unknown): ChannelTranscriptEntry | undefined {
  if (!isRuntimeRecord(value) || typeof value.id !== "string" || typeof value.text !== "string" || typeof value.timestamp !== "number") return undefined
  const role = value.role === "assistant" || value.role === "system" ? value.role : "user"
  return {
    id: value.id,
    ...(typeof value.platform === "string" ? { platform: value.platform } : {}),
    ...(typeof value.platformMessageId === "string" ? { platformMessageId: value.platformMessageId } : {}),
    role,
    text: value.text,
    threadId: typeof value.threadId === "string" ? value.threadId : "",
    timestamp: value.timestamp,
    ...(typeof value.userKey === "string" ? { userKey: value.userKey } : {}),
  }
}

export type UserHistory = { list: (query: Record<string, unknown>) => Promise<unknown[]> }
