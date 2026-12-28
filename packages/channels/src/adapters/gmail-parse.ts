/**
 * Single-pass validation and extraction for Gmail REST API message, thread, and history payloads.
 *
 * Callers rely on two invariants:
 * - Every field accessed on a returned payload has been type-checked without deep-cloning headers or MIME parts.
 * - Payload inspection walks a message's MIME tree once, keeping attachments from all parts while excluding
 *   attachment subtrees from body selection and preserving full semantic headers alongside 1,000-character display caps.
 *
 * This module does not make HTTP requests or decode message bodies.
 */
import { isRecord } from "@vite-hub/internal/object"

import { isAttachmentPart } from "./gmail-body.ts"
import type { GmailApiPart } from "./gmail-body.ts"

export interface GmailApiMessage {
  id: string
  internalDate?: string
  labelIds?: string[]
  payload?: GmailApiPart
  snippet?: string
  threadId: string
}

export interface GmailApiHistoryPage {
  history?: { messagesAdded?: { message: { id: string, labelIds?: string[] } }[] }[]
  historyId: string
  nextPageToken?: string
}

export interface GmailApiThread {
  id: string
  messages?: GmailApiMessage[]
}

export interface GmailPayloadAttachment {
  attachmentId?: string
  filename: string
  mimeType: string
  size: number
}

const omittedHeaders = new Set([
  "arc-authentication-results",
  "arc-message-signature",
  "arc-seal",
  "authentication-results",
  "dkim-signature",
  "received",
  "received-spf",
  "x-gm-message-state",
  "x-google-dkim-signature",
  "x-google-smtp-source",
  "x-received",
])

function validateStringArray(value: unknown, path: string): string | undefined {
  if (!Array.isArray(value)) return `Invalid type at ${path}: Expected Array`
  for (let index = 0; index < value.length; index++) {
    if (typeof value[index] !== "string") return `Invalid type at ${path}.${index}: Expected string`
  }
  return undefined
}

function validateApiPart(value: unknown, path: string): string | undefined {
  if (!isRecord(value)) return `Invalid type at ${path}: Expected Object`
  const { body, filename, headers, mimeType, parts } = value
  if (body !== undefined) {
    if (!isRecord(body)) return `Invalid type at ${path}.body: Expected Object`
    if (body.attachmentId !== undefined && typeof body.attachmentId !== "string") return `Invalid type at ${path}.body.attachmentId: Expected string`
    if (body.data !== undefined && typeof body.data !== "string") return `Invalid type at ${path}.body.data: Expected string`
    if (body.size !== undefined && (typeof body.size !== "number" || Number.isNaN(body.size))) return `Invalid type at ${path}.body.size: Expected number`
  }
  if (filename !== undefined && typeof filename !== "string") return `Invalid type at ${path}.filename: Expected string`
  if (mimeType !== undefined && typeof mimeType !== "string") return `Invalid type at ${path}.mimeType: Expected string`
  if (headers !== undefined) {
    if (!Array.isArray(headers)) return `Invalid type at ${path}.headers: Expected Array`
    for (let index = 0; index < headers.length; index++) {
      const header = headers[index]
      if (!isRecord(header) || typeof header.name !== "string" || typeof header.value !== "string") {
        return `Invalid type at ${path}.headers.${index}: Expected header object`
      }
    }
  }
  if (parts !== undefined) {
    if (!Array.isArray(parts)) return `Invalid type at ${path}.parts: Expected Array`
    for (let index = 0; index < parts.length; index++) {
      const issue = validateApiPart(parts[index], `${path}.parts.${index}`)
      if (issue !== undefined) return issue
    }
  }
  return undefined
}

export type GmailParseResult<T> = { ok: true, value: T } | { issue: string, ok: false }

function validateApiMessage(value: unknown, path: string): string | undefined {
  if (!isRecord(value)) return `Invalid type at ${path}: Expected Object`
  if (typeof value.id !== "string") return `Invalid type at ${path}.id: Expected string`
  if (typeof value.threadId !== "string") return `Invalid type at ${path}.threadId: Expected string`
  if (value.internalDate !== undefined && typeof value.internalDate !== "string") return `Invalid type at ${path}.internalDate: Expected string`
  if (value.snippet !== undefined && typeof value.snippet !== "string") return `Invalid type at ${path}.snippet: Expected string`
  if (value.labelIds !== undefined) {
    const issue = validateStringArray(value.labelIds, `${path}.labelIds`)
    if (issue !== undefined) return issue
  }
  if (value.payload !== undefined) {
    const issue = validateApiPart(value.payload, `${path}.payload`)
    if (issue !== undefined) return issue
  }
  return undefined
}

export function parseApiMessage(value: unknown): GmailParseResult<GmailApiMessage> {
  const issue = validateApiMessage(value, "message")
  if (issue !== undefined) return { issue, ok: false }
  // SAFETY: validateApiMessage checked every GmailApiMessage property and nested MIME part on value.
  return { ok: true, value: value as GmailApiMessage }
}

function validateApiThread(value: unknown): string | undefined {
  if (!isRecord(value)) return "Invalid type: Expected Object"
  if (typeof value.id !== "string") return "Invalid type at id: Expected string"
  if (value.messages !== undefined) {
    if (!Array.isArray(value.messages)) return "Invalid type at messages: Expected Array"
    for (let index = 0; index < value.messages.length; index++) {
      const issue = validateApiMessage(value.messages[index], `messages.${index}`)
      if (issue !== undefined) return issue
    }
  }
  return undefined
}

export function parseApiThread(value: unknown): GmailParseResult<GmailApiThread> {
  const issue = validateApiThread(value)
  if (issue !== undefined) return { issue, ok: false }
  // SAFETY: validateApiThread checked id and every GmailApiMessage entry on value.
  return { ok: true, value: value as GmailApiThread }
}

function validateHistoryList(value: unknown): string | undefined {
  if (!isRecord(value)) return "Invalid type: Expected Object"
  if (typeof value.historyId !== "string") return "Invalid type at historyId: Expected string"
  if (value.nextPageToken !== undefined && typeof value.nextPageToken !== "string") return "Invalid type at nextPageToken: Expected string"
  if (value.history !== undefined) {
    if (!Array.isArray(value.history)) return "Invalid type at history: Expected Array"
    for (let index = 0; index < value.history.length; index++) {
      const entry = value.history[index]
      if (!isRecord(entry)) return `Invalid type at history.${index}: Expected Object`
      if (entry.messagesAdded === undefined) continue
      if (!Array.isArray(entry.messagesAdded)) return `Invalid type at history.${index}.messagesAdded: Expected Array`
      for (let addedIndex = 0; addedIndex < entry.messagesAdded.length; addedIndex++) {
        const added = entry.messagesAdded[addedIndex]
        if (!isRecord(added) || !isRecord(added.message) || typeof added.message.id !== "string") {
          return `Invalid type at history.${index}.messagesAdded.${addedIndex}: Expected message`
        }
        if (added.message.labelIds !== undefined) {
          const issue = validateStringArray(added.message.labelIds, `history.${index}.messagesAdded.${addedIndex}.message.labelIds`)
          if (issue !== undefined) return issue
        }
      }
    }
  }
  return undefined
}

export function parseHistoryList(value: unknown): GmailParseResult<GmailApiHistoryPage> {
  const issue = validateHistoryList(value)
  if (issue !== undefined) return { issue, ok: false }
  // SAFETY: validateHistoryList checked historyId, nextPageToken, and every messagesAdded entry on value.
  return { ok: true, value: value as GmailApiHistoryPage }
}

export type GmailAuthentication = Partial<Record<"dkim" | "dmarc" | "spf", string>>

const authenticationMethods = ["dkim", "dmarc", "spf"] as const

/**
 * Reads the results of Gmail's own Authentication-Results header, the first one in the message.
 * Gmail adds it at the top, so any header the sender wrote sits below it and is ignored.
 * A header that does not name `mx.google.com` as its server is not trusted. When a method appears
 * more than once the last result wins, because sender-controlled text can only appear before it.
 */
export function readAuthentication(payload: GmailApiPart | undefined): GmailAuthentication | undefined {
  const first = payload?.headers?.find(entry => entry.name.toLowerCase() === "authentication-results")
  if (!first) return undefined
  const [server, ...segments] = first.value.split(";")
  if (server!.trim().split(/\s+/)[0]!.toLowerCase() !== "mx.google.com") return undefined
  const result: GmailAuthentication = {}
  for (const segment of segments) {
    const match = /^\s*(dkim|dmarc|spf)=([a-z]+)/i.exec(segment)
    if (match) result[match[1]!.toLowerCase() as typeof authenticationMethods[number]] = match[2]!.toLowerCase()
  }
  return Object.keys(result).length ? result : undefined
}

export function readMessageHeaders(payload: GmailApiPart | undefined): {
  cc: string | undefined
  date: string | undefined
  from: string
  headers: Record<string, string>
  subject: string
  to: string | undefined
} {
  const headers: Record<string, string> = {}
  let from = ""
  let to: string | undefined
  let cc: string | undefined
  let subject = ""
  let date: string | undefined
  const raw = payload?.headers
  if (raw) {
    for (let index = 0; index < raw.length; index++) {
      const entry = raw[index]!
      const key = entry.name.toLowerCase()
      if (omittedHeaders.has(key) || Object.hasOwn(headers, key)) continue
      const value = entry.value
      const bounded = value.length > 1_000 ? value.slice(0, 1_000) : value
      headers[key] = bounded
      if (key === "from") from = value
      else if (key === "to") to = value
      else if (key === "cc") cc = value
      else if (key === "subject") subject = value
      else if (key === "date") date = bounded
    }
  }
  return { cc, date, from, headers, subject, to }
}

export function inspectPayload(payload: GmailApiPart | undefined): {
  attachments: GmailPayloadAttachment[]
  bodyPart: GmailApiPart | undefined
  calendar: boolean
} {
  const attachments: GmailPayloadAttachment[] = []
  let calendar = false
  let plainPart: GmailApiPart | undefined
  let htmlPart: GmailApiPart | undefined
  const visit = (part: GmailApiPart, insideAttachment: boolean) => {
    if (part.mimeType === "text/calendar" || part.mimeType === "application/ics" || part.filename?.toLowerCase().endsWith(".ics")) calendar = true
    if (part.filename) {
      attachments.push({
        attachmentId: part.body?.attachmentId,
        filename: part.filename,
        mimeType: part.mimeType || "application/octet-stream",
        size: part.body?.size ?? 0,
      })
    }
    const inAttachment = insideAttachment || isAttachmentPart(part)
    if (!inAttachment && (part.body?.data || part.body?.attachmentId)) {
      if (!plainPart && part.mimeType === "text/plain") plainPart = part
      else if (!htmlPart && part.mimeType === "text/html") htmlPart = part
    }
    const children = part.parts
    if (children) {
      for (let index = 0; index < children.length; index++) visit(children[index]!, inAttachment)
    }
  }
  if (payload) visit(payload, false)
  return { attachments, bodyPart: plainPart ?? htmlPart, calendar }
}
