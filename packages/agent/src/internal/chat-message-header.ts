export const chatMessageHeaderPartType = "data-chat-message-header"

/** Reply lines and the user message context. Unlike the header, they also stay on assistant messages. */
export function isChatReplyPartType(type: string): boolean {
  return type.startsWith("data-chat-reply-") || type === "data-chat-user-message-context"
}

/** The chat context that ViteHub adds to a message for the model: its header and its reply context. */
export function isChatContextPartType(type: string): boolean {
  return type === chatMessageHeaderPartType || isChatReplyPartType(type)
}

/**
 * The text that the model reads for a chat context part: `data.modelText`, or the data as JSON when the
 * Channel set no model text. Returns `undefined` when the part is not chat context.
 */
export function chatContextModelText(part: { data?: unknown, type: string }): string | undefined {
  if (!isChatContextPartType(part.type)) return undefined
  const data = part.data
  return typeof data === "object" && data !== null && "modelText" in data && typeof data.modelText === "string"
    ? data.modelText
    : JSON.stringify(data)
}

const separator = " · "
const replyLinePrefix = "↪ replying to "
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const headerTimeFormatters = new Map<string, Intl.DateTimeFormat | null>()
const maxHeaderTimeFormatters = 64

function getHeaderTimeFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const cached = headerTimeFormatters.get(timeZone)
  if (cached !== undefined) return cached
  let formatter: Intl.DateTimeFormat | null
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      second: "2-digit",
      timeZone,
      timeZoneName: "longOffset",
      weekday: "short",
      year: "numeric",
    })
  }
  catch {
    formatter = null
  }
  if (headerTimeFormatters.size >= maxHeaderTimeFormatters) {
    const oldest = headerTimeFormatters.keys().next().value
    if (oldest !== undefined) headerTimeFormatters.delete(oldest)
  }
  headerTimeFormatters.set(timeZone, formatter)
  return formatter
}

export function isValidChatHeaderTimeZone(timeZone: string): boolean {
  return getHeaderTimeFormatter(timeZone) !== null
}

export function formatChatHeaderTime(time: number, timeZone: string, short = false): string {
  const formatter = getHeaderTimeFormatter(timeZone)
  if (!formatter) new Intl.DateTimeFormat("en-US", { timeZone })
  let weekday = ""
  let year = ""
  let month = ""
  let day = ""
  let hour = ""
  let minute = ""
  let second = ""
  let timeZoneName = ""
  for (const part of formatter!.formatToParts(time)) {
    switch (part.type) {
      case "weekday": weekday = part.value; break
      case "year": year = part.value; break
      case "month": month = part.value; break
      case "day": day = part.value; break
      case "hour": hour = part.value; break
      case "minute": minute = part.value; break
      case "second": second = part.value; break
      case "timeZoneName": timeZoneName = part.value; break
    }
  }
  if (short) return `${weekday} ${hour}:${minute}`
  const offset = timeZoneName === "GMT" ? "+00:00" : timeZoneName.replace("GMT", "")
  return `${weekday} ${year}-${month}-${day} ${hour}:${minute}:${second} ${offset}`
}

/** `[Tue 2026-11-03 13:05:22 +01:00 · msg 812 · photo AgADxyz]`, or `""` without fields. */
export function formatChatMessageHeader(fields: Array<string | undefined>): string {
  const header = fields.filter(Boolean).join(separator)
  return header ? `[${header}]` : ""
}

/** `↪ replying to your msg 109315 (Tue 18:07): "quote" · photo attached below` */
export function formatChatReplyLine(reply: { author: string, media: string[], messageId: string, quote?: string, time?: string }): string {
  const line = `${replyLinePrefix}${reply.author} msg ${reply.messageId}${reply.time ? ` (${reply.time})` : ""}${reply.quote ? `: ${reply.quote}` : ""}`
  return [line, ...reply.media].join(separator)
}

const timePattern = String.raw`(?:${weekdays.join("|")}) \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}`
const headerPattern = new RegExp(String.raw`^\[(?:${timePattern}|msg [^\s\]]+)(?:${separator}[^\]\n]*)?\][ \t]*`)
const replyQuotePattern = String.raw`(?:: (?:"[^"\n]*"|\(shown above\)))?`
const replyMediaPattern = String.raw`(?:${separator}(?:photo|voice|video|file)(?: [^\s"]+)? (?:attached below|\(not shown\)))*`
const replyLinePattern = new RegExp(String.raw`^${replyLinePrefix}(?:your|bot|[^"\n]+?'s) msg [^\s:"]+(?: \((?:${weekdays.join("|")}) \d{2}:\d{2}\))?${replyQuotePattern}${replyMediaPattern}[ \t]*(?=[^"]*$)`)

function echoedMetadataEnd(text: string, final: boolean): number | "partial-line" | undefined {
  let start = 0
  let removed = false
  while (start < text.length) {
    const newline = text.indexOf("\n", start)
    const line = newline === -1 ? text.slice(start) : text.slice(start, newline)
    const next = newline === -1 ? text.length : newline + 1
    if (newline === -1 && !final && (line.startsWith("[") || line.startsWith("↪"))) return "partial-line"
    if (!line.trim()) {
      start = next
      continue
    }
    const metadata = headerPattern.exec(line) ?? replyLinePattern.exec(line)
    if (metadata) {
      removed = true
      if (line.slice(metadata[0].length).trim()) return start + metadata[0].length
      start = next
      continue
    }
    return removed ? start : 0
  }
  if (!final) return undefined
  return removed ? text.length : 0
}

/**
 * Remove header and reply lines that the model copied at the start of its answer.
 * Call it with each chunk of a stream, then with `final` once the stream ends.
 */
export function createChatMetadataEchoFilter(): (chunk: string, final?: boolean) => string {
  let pending: string | undefined = ""
  let waitingForNewline = false
  return (chunk, final = false) => {
    if (pending === undefined) return chunk
    pending += chunk
    if (waitingForNewline && !final && !chunk.includes("\n")) return ""
    const end = echoedMetadataEnd(pending, final)
    waitingForNewline = end === "partial-line"
    if (typeof end !== "number") return ""
    const text = pending.slice(end)
    pending = undefined
    return text
  }
}

export function stripEchoedChatMessageMetadata(text: string): string {
  return createChatMetadataEchoFilter()(text, true)
}

/** True when ViteHub gave the model message headers, so its answer can echo them. */
export function hasChatMessageHeaders(messages: ReadonlyArray<{ parts?: ReadonlyArray<{ type?: unknown }> }> | undefined): boolean {
  return !!messages?.some(message => Array.isArray(message.parts) && message.parts.some(part => part.type === chatMessageHeaderPartType))
}
