import { isRecord } from "@vite-hub/internal/object"

export { inlineChannelArchiveMedia, materializeChannelArchive } from "@vite-hub/internal/channel-archive"
export type { ChannelArchiveMedia } from "@vite-hub/internal/channel-archive"

/**
 * One conversation of a Channel thread, stitched from three sources: the provider messages (the thread cache or the
 * provider's own history), the durable transcripts of the people in it, and the Invocations that answered. The result is
 * the message list of the `channels history` archive (`schemaVersion: 1`) with three added fields on each message:
 * `role`, `source`, and `invocationId`.
 */

export type ChannelConversationRole = "assistant" | "system" | "user"
export type ChannelConversationSource = "invocation" | "provider" | "transcript"

/** A message of the archive. Provider messages keep every field that Chat SDK gave them. */
export interface ChannelConversationMessage extends Record<string, unknown> {
  attachments: Record<string, unknown>[]
  id: string
  /** The Invocation that this message started or answered. */
  invocationId?: string
  role: ChannelConversationRole
  source: ChannelConversationSource
  text: string
  threadId: string
}

/** The part of a Chat SDK transcript entry that the stitching reads. */
export interface ChannelTranscriptEntry {
  id: string
  platform?: string
  platformMessageId?: string
  role: ChannelConversationRole
  text: string
  threadId: string
  timestamp: number
  /** A provider id established by the configured identity contract, never an arbitrary userKey suffix. */
  userId?: string
  userKey?: string
}

/** The part of an Invocation record that the stitching reads. */
export interface ChannelConversationInvocation {
  createdAt: string
  id: string
  /** The id of the person who sent the message that started it. */
  invokerId?: string
  /** The text of the message that started it, when the journal keeps content. */
  prompt?: string
  /** The texts that the Invocation sent to the thread, in order, when the journal keeps content. */
  replies: readonly string[]
  /** The provider id of the message that started it. The Channel delivery records it. */
  sourceMessageId?: string
  status: string
  title?: string
  updatedAt: string
}

export interface ChannelConversationInput {
  invocations: readonly ChannelConversationInvocation[]
  provider: readonly Record<string, unknown>[]
  threadId: string
  transcripts: readonly ChannelTranscriptEntry[]
}

const replyWindowBeforeMs = 5_000
const replyWindowAfterMs = 60_000
const unlabeledMatchMs = 60_000
const sourceRank: Record<ChannelConversationSource, number> = { provider: 0, transcript: 1, invocation: 2 }
const roleRank: Record<ChannelConversationRole, number> = { assistant: 1, system: 0, user: 0 }

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

function normalized(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

/** The time of a message in milliseconds, or undefined when the message has none. */
export function channelMessageTime(message: Record<string, unknown>): number | undefined {
  const metadata = isRecord(message.metadata) ? message.metadata : undefined
  const value = metadata?.dateSent ?? message.at ?? message.createdAt
  const time = typeof value === "string" || typeof value === "number" ? new Date(value).getTime() : Number.NaN
  return Number.isFinite(time) ? time : undefined
}

function authorOf(message: Record<string, unknown>): Record<string, unknown> {
  return isRecord(message.author) ? message.author : {}
}

function providerRole(message: Record<string, unknown>): ChannelConversationRole {
  return authorOf(message).isMe === true ? "assistant" : "user"
}

function withTime(message: ChannelConversationMessage, time: number | undefined): ChannelConversationMessage {
  if (time === undefined) return message
  const metadata = isRecord(message.metadata) ? message.metadata : {}
  return { ...message, metadata: { ...metadata, dateSent: new Date(time).toISOString() } }
}

function providerDeleted(message: Record<string, unknown>): boolean {
  return message.deleted === true || (isRecord(message.metadata) && message.metadata.deleted === true)
}

interface Entry {
  message: ChannelConversationMessage
  normalizedText: string
  order: number
  tieOrder: string
  time: number | undefined
}

function messageTieOrder(message: ChannelConversationMessage): string {
  return `${roleRank[message.role]}:${sourceRank[message.source]}:${message.id}`
}

function createEntry(message: ChannelConversationMessage, order: number, time: number | undefined): Entry {
  return {
    message,
    normalizedText: normalized(message.text),
    order,
    tieOrder: messageTieOrder(message),
    time,
  }
}

function compareEntries(left: Entry, right: Entry): number {
  return (left.time ?? Number.POSITIVE_INFINITY) - (right.time ?? Number.POSITIVE_INFINITY)
    || (left.tieOrder < right.tieOrder ? -1 : left.tieOrder > right.tieOrder ? 1 : left.order - right.order)
}

function similar(left: string, right: string): boolean {
  if (left === right) return true
  return Math.min(left.length, right.length) >= 8 && (left.includes(right) || right.includes(left))
}

function rightmostTimedEntryIndex(entries: readonly Entry[], maxTime: number): number {
  let low = 0
  let high = entries.length - 1
  let result = -1
  while (low <= high) {
    const mid = (low + high) >>> 1
    const time = entries[mid]!.time
    if (time !== undefined && time <= maxTime) {
      result = mid
      low = mid + 1
    }
    else {
      high = mid - 1
    }
  }
  return result
}

function leftmostTimedEntryIndex(entries: readonly Entry[], minTime: number): number {
  let low = 0
  let high = entries.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const time = entries[mid]!.time
    if (time !== undefined && time < minTime) low = mid + 1
    else high = mid
  }
  return low
}

/**
 * Stitch the sources into one list in time order, without a message twice.
 *
 * - A transcript entry is the same message as a provider message with its platform id. A later entry with the same id
 *   replaces an earlier one, since an edit appends again. An entry without an id is the same message as any other
 *   message with the same role and text within a minute, and each message absorbs at most one such entry.
 * - A message that the provider reports as deleted is dropped, with its transcript copies.
 * - An Invocation names its trigger by platform id, or the last message from a person before it starts. Recorded reply
 *   text matches deliveries across overlapping Invocations first. Identical overlapping replies stay unlinked when
 *   their provenance is ambiguous; remaining replies up to the next person use the trigger's `invocationId`.
 * - When the journal kept content, an Invocation also adds the prompt, and each reply that no message of its window
 *   already holds.
 */
export function stitchChannelConversation(input: ChannelConversationInput): ChannelConversationMessage[] {
  const providerById = new Map<string, Entry>()
  const deleted = new Set<string>()
  let order = 0
  for (const raw of input.provider) {
    const id = text(raw.id)
    if (!id || deleted.has(id)) continue
    if (providerDeleted(raw)) {
      deleted.add(id)
      providerById.delete(id)
      continue
    }
    if (providerById.has(id)) continue
    providerById.set(id, createEntry({
      ...raw,
      attachments: Array.isArray(raw.attachments) ? raw.attachments.filter(isRecord) : [],
      id,
      role: providerRole(raw),
      source: "provider",
      text: typeof raw.text === "string" ? raw.text : "",
      threadId: text(raw.threadId) ?? input.threadId,
    }, order++, channelMessageTime(raw)))
  }
  const list: Entry[] = [...providerById.values()]
  const labeled = new Map<string, ChannelTranscriptEntry>()
  const unlabeled: ChannelTranscriptEntry[] = []
  for (const entry of input.transcripts) {
    if (!entry.platformMessageId) unlabeled.push(entry)
    else if (!providerById.has(entry.platformMessageId) && !deleted.has(entry.platformMessageId)) labeled.set(entry.platformMessageId, entry)
  }
  const transcriptEntry = (entry: ChannelTranscriptEntry, id: string): Entry => {
    const author = entry.role === "assistant"
      ? { isBot: true, isMe: true }
      : entry.userKey ? { userId: entry.userId ?? entry.userKey, userKey: entry.userKey } : {}
    return createEntry(
      withTime({ attachments: [], author, id, role: entry.role, source: "transcript", text: entry.text, threadId: entry.threadId || input.threadId }, entry.timestamp),
      order++,
      entry.timestamp,
    )
  }
  for (const [id, entry] of labeled) list.push(transcriptEntry(entry, id))
  if (unlabeled.length) {
    const unmatchedTimes = new Map<string, number[]>()
    for (const { message, normalizedText, time } of list) {
      if (time === undefined) continue
      const id = `${message.role}:${normalizedText}`
      const matches = unmatchedTimes.get(id)
      if (matches) matches.push(time)
      else unmatchedTimes.set(id, [time])
    }
    for (const entry of unlabeled) {
      const matches = unmatchedTimes.get(`${entry.role}:${normalized(entry.text)}`)
      if (matches) {
        const index = matches.findIndex(time => Math.abs(time - entry.timestamp) <= unlabeledMatchMs)
        if (index !== -1) {
          matches.splice(index, 1)
          continue
        }
      }
      list.push(transcriptEntry(entry, `transcript:${entry.id}`))
    }
  }
  list.sort(compareEntries)
  const mark = (entry: Entry, invocationId: string) => {
    if (!entry.message.invocationId) entry.message = { ...entry.message, invocationId }
  }
  const createSynthesized = (invocation: ChannelConversationInvocation, role: "assistant" | "user", body: string, at: number, suffix: string): Entry => createEntry(
    withTime({
      attachments: [],
      author: role === "assistant" ? { isBot: true, isMe: true } : {},
      id: `invocation:${invocation.id}:${suffix}`,
      invocationId: invocation.id,
      role,
      source: "invocation",
      text: body,
      threadId: input.threadId,
    }, at),
    order++,
    at,
  )
  const userById = new Map<string, Entry>()
  const timedUsers: Entry[] = []
  for (const entry of list) {
    if (entry.message.role !== "user") continue
    if (!userById.has(entry.message.id)) userById.set(entry.message.id, entry)
    if (entry.time !== undefined) timedUsers.push(entry)
  }
  const insertSynthesized = (entries: Entry[]) => {
    if (!entries.length) return
    if (entries.length > 1) {
      for (const entry of entries) list.push(entry)
      list.sort(compareEntries)
      return
    }
    const entry = entries[0]!
    let low = 0
    let high = list.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (compareEntries(list[middle]!, entry) <= 0) low = middle + 1
      else high = middle
    }
    list.splice(low, 0, entry)
  }
  const synthesizedPrompts: Entry[] = []
  const pending = [...input.invocations].sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()).map((invocation) => {
    const created = new Date(invocation.createdAt).getTime()
    const updated = new Date(invocation.updatedAt).getTime()
    let triggerEntry = invocation.sourceMessageId ? userById.get(invocation.sourceMessageId) : undefined
    if (!triggerEntry && !invocation.sourceMessageId && Number.isFinite(created)) {
      const upper = rightmostTimedEntryIndex(timedUsers, created + 2_000)
      for (let index = upper; index >= 0; index--) {
        const candidate = timedUsers[index]!
        if (!candidate.message.invocationId) {
          triggerEntry = candidate
          break
        }
      }
    }
    if (!triggerEntry && invocation.prompt) {
      triggerEntry = createSynthesized(invocation, "user", invocation.prompt, Number.isFinite(created) ? created : 0, "input")
      synthesizedPrompts.push(triggerEntry)
      if (!userById.has(triggerEntry.message.id)) userById.set(triggerEntry.message.id, triggerEntry)
    }
    if (triggerEntry) mark(triggerEntry, invocation.id)
    return { created, invocation, triggerEntry, updated }
  })
  insertSynthesized(synthesizedPrompts)
  const entryPositions = new Map<Entry, number>()
  for (let position = 0; position < list.length; position++) entryPositions.set(list[position]!, position)
  interface ReplyCandidate {
    body: string
    created: number
    invocation: ChannelConversationInvocation
    position: number
    reply: string
    triggerEntry: Entry | undefined
    triggerPosition: number
    updated: number
  }
  const replies: ReplyCandidate[] = []
  const repliesByBody = new Map<string, ReplyCandidate[]>()
  const repliesByInvocation = new Map<ChannelConversationInvocation, ReplyCandidate[]>()
  for (const item of pending) {
    const triggerPosition = item.triggerEntry ? (entryPositions.get(item.triggerEntry) ?? -1) : -1
    let group: ReplyCandidate[] | undefined
    for (let position = 0; position < item.invocation.replies.length; position++) {
      const reply = item.invocation.replies[position]!
      const body = normalized(reply)
      if (!body) continue
      const candidate: ReplyCandidate = { ...item, body, position, reply, triggerPosition }
      replies.push(candidate)
      if (!group) {
        group = []
        repliesByInvocation.set(item.invocation, group)
      }
      group.push(candidate)
      const byBody = repliesByBody.get(body)
      if (byBody) byBody.push(candidate)
      else repliesByBody.set(body, [candidate])
    }
  }
  const allCreatedFinite = pending.every(item => Number.isFinite(item.created))
  const matchedReplies = new Set<ReplyCandidate>()
  const ambiguousReplies = new Set<ReplyCandidate>()
  const matchedEntries = new Set<Entry>()
  const ambiguousEntries = new Set<Entry>()
  if (replies.length) {
    const starts = new Map<ReplyCandidate[], number>()
    for (const exact of [true, false]) {
      for (let position = 0; position < list.length; position++) {
        const entry = list[position]!
        if (entry.message.role !== "assistant" || entry.message.invocationId || matchedEntries.has(entry) || ambiguousEntries.has(entry)) continue
        const body = entry.normalizedText
        const sourceReplies = exact ? repliesByBody.get(body) : replies
        if (!sourceReplies?.length) continue
        const candidates: ReplyCandidate[] = []
        // Timed entries arrive in order. Only discard an expired prefix, since runs can finish out of order.
        let start = 0
        if (entry.time !== undefined && sourceReplies.length > 1) {
          start = starts.get(sourceReplies) ?? 0
          while (start < sourceReplies.length && sourceReplies[start]!.updated + replyWindowAfterMs < entry.time) start++
          starts.set(sourceReplies, start)
        }
        for (let index = start; index < sourceReplies.length; index++) {
          const item = sourceReplies[index]!
          if (allCreatedFinite && entry.time !== undefined && item.created - replyWindowBeforeMs > entry.time) break
          if (position <= item.triggerPosition) continue
          if (entry.time !== undefined && !(entry.time >= item.created - replyWindowBeforeMs && entry.time <= item.updated + replyWindowAfterMs)) continue
          if (exact || similar(body, item.body)) candidates.push(item)
        }
        if (!candidates.length) continue
        const owners = new Set<string>()
        for (const item of candidates) owners.add(item.invocation.id)
        if (owners.size > 1) {
          ambiguousEntries.add(entry)
          if (exact) for (const item of candidates) ambiguousReplies.add(item)
          continue
        }
        const available = candidates.find(item => !matchedReplies.has(item))
        if (!available) continue
        matchedReplies.add(available)
        matchedEntries.add(entry)
        if (owners.size === 1) mark(entry, available.invocation.id)
      }
    }
  }
  const unmatchedAssistantByInvocation = new Map<string, string[]>()
  for (const entry of list) {
    const { invocationId, role } = entry.message
    if (role !== "assistant" || !invocationId || matchedEntries.has(entry)) continue
    const held = unmatchedAssistantByInvocation.get(invocationId)
    if (held) held.push(entry.normalizedText)
    else unmatchedAssistantByInvocation.set(invocationId, [entry.normalizedText])
  }
  const synthesizedReplies: Entry[] = []
  for (const { created, invocation, triggerEntry, updated } of pending) {
    const window: Entry[] = []
    if (triggerEntry) {
      const trigger = entryPositions.get(triggerEntry)!
      for (let position = trigger + 1; position < list.length && list[position]!.message.role !== "user"; position++) {
        const entry = list[position]!
        if (entry.message.role === "assistant" && !entry.message.invocationId && !matchedEntries.has(entry) && !ambiguousEntries.has(entry)) window.push(entry)
      }
    }
    else if (Number.isFinite(created) && Number.isFinite(updated)) {
      const start = leftmostTimedEntryIndex(list, created - replyWindowBeforeMs)
      const endTime = updated + replyWindowAfterMs
      for (let position = start; position < list.length; position++) {
        const entry = list[position]!
        if (entry.time === undefined || entry.time > endTime) break
        if (entry.message.role === "assistant" && !entry.message.invocationId && !matchedEntries.has(entry) && !ambiguousEntries.has(entry)) window.push(entry)
      }
    }
    let existingHeld = unmatchedAssistantByInvocation.get(invocation.id)
    for (const entry of window) {
      mark(entry, invocation.id)
      if (!existingHeld) {
        existingHeld = []
        unmatchedAssistantByInvocation.set(invocation.id, existingHeld)
      }
      existingHeld.push(entry.normalizedText)
    }
    const invocationReplies = repliesByInvocation.get(invocation)
    if (!invocationReplies?.length) continue
    const held = existingHeld ? existingHeld.slice() : []
    for (const item of invocationReplies) {
      if (matchedReplies.has(item) || ambiguousReplies.has(item)) continue
      const index = held.findIndex(candidate => similar(candidate, item.body))
      if (index !== -1) {
        held.splice(index, 1)
        continue
      }
      const synthesized = createSynthesized(invocation, "assistant", item.reply, Number.isFinite(updated) ? updated : created, String(item.position).padStart(10, "0"))
      synthesizedReplies.push(synthesized)
      if (!existingHeld) {
        existingHeld = []
        unmatchedAssistantByInvocation.set(invocation.id, existingHeld)
      }
      existingHeld.push(synthesized.normalizedText)
    }
  }
  insertSynthesized(synthesizedReplies)
  return list.map(entry => entry.message)
}

/** The time of the last message and the people in a stitched conversation. */
export function summarizeChannelConversation(messages: readonly ChannelConversationMessage[]): { lastMessageAt?: string, participants: string[] } {
  const participants: string[] = []
  let last: number | undefined
  for (const message of messages) {
    const time = channelMessageTime(message)
    if (time !== undefined && (last === undefined || time > last)) last = time
    if (message.role !== "user") continue
    const name = channelAuthorName(message)
    if (name && !participants.includes(name)) participants.push(name)
  }
  return { ...(last !== undefined ? { lastMessageAt: new Date(last).toISOString() } : {}), participants }
}

/** The name to show for the author of a message. */
export function channelAuthorName(message: Record<string, unknown>): string | undefined {
  const author = authorOf(message)
  if (author.isMe === true) return "Agent"
  return text(author.fullName) ?? text(author.userName) ?? text(author.name) ?? text(author.userId)
}

/** The identifiers of the people in a conversation: the user id and the transcript key of each author. */
export function channelConversationPeople(messages: readonly ChannelConversationMessage[]): string[] {
  const people = new Set<string>()
  for (const message of messages) {
    if (message.role !== "user") continue
    const author = authorOf(message)
    for (const value of [author.userId, author.userKey]) if (text(value)) people.add(String(value))
  }
  return [...people]
}

const modelHeader = /^\[[A-Z][a-z]{2} \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} (?:[+-]\d{2}:\d{2}|Z|UTC)(?: · [^\]\n]*)*\]\n?/

/** The text of a user message without the model header. */
export function stripChannelModelHeader(value: string): string {
  return value.replace(modelHeader, "")
}

/** A page of items that follow a cursor, in a stable order. */
export interface ChannelCursor {
  /** The sort time of the last item of the previous page, in milliseconds. */
  t: number
  /** Its id. */
  i: string
  /** The complete same-time ordering for message cursors. Older cursors omit it. */
  o?: string
}

export function encodeChannelCursor(cursor: ChannelCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor))
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** Read a cursor. Returns undefined for a value that is not one. */
export function decodeChannelCursor(value: string): ChannelCursor | undefined {
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"))
    let json = binary
    try {
      json = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, character => character.charCodeAt(0)))
    }
    catch { /* Older cursors encoded JSON directly as Latin-1. */ }
    const parsed: unknown = JSON.parse(json)
    return isRecord(parsed) && typeof parsed.t === "number" && Number.isFinite(parsed.t) && typeof parsed.i === "string" && (parsed.o === undefined || typeof parsed.o === "string") ? { i: parsed.i, ...(typeof parsed.o === "string" ? { o: parsed.o } : {}), t: parsed.t } : undefined
  }
  catch {
    return undefined
  }
}

/**
 * The items after the cursor of an ordered list. The cursor names the last item of the previous page by id, so a page
 * stays stable when new items arrive or the provider window slides. When that item is gone, the page starts at the first
 * item that sorts after its complete key (`after`).
 */
export function pageAfterChannelCursor<T>(items: readonly T[], cursor: ChannelCursor | undefined, key: (item: T) => ChannelCursor, after: (item: T, cursor: ChannelCursor) => boolean): T[] {
  if (!cursor) return [...items]
  const index = items.findIndex(item => key(item).i === cursor.i)
  if (index !== -1) return items.slice(index + 1)
  const next = items.findIndex(item => after(item, cursor))
  return next === -1 ? [] : items.slice(next)
}

/** The cursor of a message: its time (the end of the list for a message without one) and id. */
export function channelMessageCursor(message: ChannelConversationMessage): ChannelCursor {
  return { i: message.id, o: messageTieOrder(message), t: channelMessageTime(message) ?? Number.MAX_SAFE_INTEGER }
}

function iso(value: unknown): string {
  const time = typeof value === "string" || typeof value === "number" ? new Date(value) : undefined
  return time && Number.isFinite(time.getTime()) ? time.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC") : "unknown time"
}

/** Escape text that goes into a heading, a list item, or the text of a link, so it cannot start Markdown of its own. */
export function escapeChannelMarkdown(value: string): string {
  return value.replace(/\s+/g, " ").trim().replace(/[\\`*_{}[\]()#+!|<>~&]/g, "\\$&")
}

function linkTarget(value: string | undefined): string | undefined {
  if (!value) return undefined
  if (/^media\/[A-Za-z0-9._-]+$/.test(value)) return value
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:" ? url.href.replace(/[()<>\s]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`) : undefined
  }
  catch {
    return undefined
  }
}

function attachmentLabel(attachment: Record<string, unknown>): string {
  const name = escapeChannelMarkdown(text(attachment.name) ?? text(attachment.file) ?? text(attachment.type) ?? "attachment")
  const target = linkTarget(text(attachment.file)) ?? linkTarget(text(attachment.url))
  const detail = attachment.unavailable === true && !text(attachment.file) ? " (not included)" : ""
  return target ? `[${name}](${target})${detail}` : `${name}${detail}`
}

function fenceFor(body: string): string {
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map(run => run.length))
  return "`".repeat(Math.max(3, longest + 1))
}

/**
 * Render a stitched conversation as Markdown: a title, then one block for each message with the author and time in the
 * heading, the text in a fenced block, and a list of attachments with links to their files. Names are escaped and the
 * text is fenced, so a message cannot add headings, links, or HTML to the document.
 */
export function renderChannelConversationMarkdown(input: {
  agent: string
  channel: string
  exportedAt: string
  messages: readonly Record<string, unknown>[]
  provider?: string
  retention?: { durable?: boolean, maxMessages?: number, ttlMs?: number }
  threadId: string
  truncated?: boolean
}): string {
  const lines = [
    `# Conversation ${escapeChannelMarkdown(input.threadId)}`,
    "",
    `- Agent: ${escapeChannelMarkdown(input.agent)}`,
    `- Channel: ${escapeChannelMarkdown(input.channel)}${input.provider ? ` (${escapeChannelMarkdown(input.provider)})` : ""}`,
    `- Messages: ${input.messages.length}`,
    `- Exported: ${iso(input.exportedAt)}`,
  ]
  if (input.retention && input.retention.durable === false) {
    lines.push(`- Warning: transcripts are not durable. The provider keeps ${input.retention.maxMessages ?? 100} messages for ${Math.round((input.retention.ttlMs ?? 604_800_000) / 86_400_000)} days, so older messages may be missing.`)
  }
  if (input.truncated) lines.push("- Warning: the transcript was cut at its read limit, so the oldest messages of a long conversation may be missing.")
  lines.push("")
  for (const message of input.messages) {
    const role = text(message.role) ?? "user"
    const author = channelAuthorName(message) ?? (role === "assistant" ? "Agent" : "Unknown")
    const time = channelMessageTime(message)
    lines.push(`### ${escapeChannelMarkdown(author)} · ${iso(time)}`)
    const body = typeof message.text === "string" ? message.text.trimEnd() : ""
    if (body) {
      const fence = fenceFor(body)
      lines.push("", `${fence}text`, body, fence)
    }
    const attachments = Array.isArray(message.attachments) ? message.attachments.filter(isRecord) : []
    if (attachments.length) lines.push("", ...attachments.map(attachment => `- Attachment: ${attachmentLabel(attachment)}`))
    const invocation = text(message.invocationId)
    if (invocation) lines.push("", `_Invocation ${escapeChannelMarkdown(invocation)}_`)
    lines.push("")
  }
  return `${lines.join("\n").trimEnd()}\n`
}

/** The archive of a conversation: `schemaVersion: 1`, the messages, and how long the provider keeps them. */
export function channelConversationArchive(conversation: {
  agent: string
  channel: string
  messages: readonly ChannelConversationMessage[]
  provider: string
  retention: { durable: boolean, maxMessages: number, ttlMs: number }
  threadId: string
  truncated?: boolean
}, exportedAt: string = new Date().toISOString()): Record<string, unknown> & { messages: readonly ChannelConversationMessage[] } {
  return {
    agent: conversation.agent,
    channel: conversation.channel,
    exportedAt,
    messages: conversation.messages,
    provider: conversation.provider,
    retention: {
      durable: conversation.retention.durable,
      maxMessages: conversation.retention.maxMessages,
      ttlMs: conversation.retention.ttlMs,
    },
    schemaVersion: 1,
    threadId: conversation.threadId,
    ...(conversation.truncated ? { truncated: true } : {}),
  }
}
