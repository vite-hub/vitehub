import { acquireLockWith, releaseLockWith, requireAtomicAgentStateLock, type AgentStateCacheMutation, type AtomicAgentStateLockAdapter } from "./state-lock.ts"
import * as v from "valibot"

import { isRuntimeDiagnostic } from "@vite-hub/runtime"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { acquireChannelStateLock } from "./channel-state.ts"
import { redactCredentialText } from "./credential-redaction.ts"
import type { agentEnvIdentity } from "./env-identity.ts"
import { decodeText } from "./windows-1252.ts"
import { isRuntimeRecord } from "./runtime-type.ts"

import type { AgentConnectionClient } from "../capabilities/connection.ts"
import type { ReplayChannelResult } from "../channel-replay.ts"
import type { AgentCallbackContext, AgentChannelHistoryCollection, AgentChannelHistoryQuery, AgentChannelStateBinding, AgentHostIdentity } from "../types.ts"
import type { AgentChannelSkippedMessage, AgentChannelStatus } from "./channel-status.ts"
import type { AgentChannelSyncPlan, AgentChannelSyncProvider } from "./channel-sync.ts"

const gmailApiBaseUrl = "https://gmail.googleapis.com/gmail/v1/users/me/"
type GmailConnectionHistoryFactory = (context: AgentCallbackContext & { [agentEnvIdentity]: AgentHostIdentity }) => AgentChannelHistoryCollection<GmailMessage>
export const gmailConnectionHistory: WeakMap<AgentChannelHistoryCollection, GmailConnectionHistoryFactory> = new WeakMap()
const googleTokenUrl = "https://oauth2.googleapis.com/token"
const googleCertsUrl = "https://www.googleapis.com/oauth2/v3/certs"
const googleIssuers = new Set(["https://accounts.google.com", "accounts.google.com"])
const requestTimeoutMs = 30_000
const clockSkewMs = 60_000
const labelCacheMs = 5 * 60_000
const syncLockTtlMs = 60_000
const syncDeadlineMs = 4 * 60_000
const stuckSyncMs = syncDeadlineMs + 60_000
const watchRenewalMarginMs = 24 * 60 * 60_000
const messageFetchConcurrency = 5
export const gmailDefaultBodyLimit = 10_000
export const gmailDefaultMaxAttempts = 5
const maxSkippedMessages = 100
const failingAfterSyncs = 2
const maxErrorLength = 500
const gmailWatchLabelIds: readonly string[] = ["INBOX"]

/**
 * One Gmail REST request. `path` is relative to `https://gmail.googleapis.com/gmail/v1/users/me/`.
 * Query values have the Gmail API types: a repeated parameter is an array and a flag is a boolean.
 */
export interface GmailRequest {
  body?: Record<string, unknown>
  method: "GET" | "PATCH" | "POST"
  path: string
  query?: Record<string, boolean | number | readonly string[] | string | undefined>
}

/**
 * Sends one Gmail API request and returns the parsed JSON response body.
 * Throw an error with a numeric `status` property when Gmail answers with an HTTP error.
 */
export type GmailClient = (request: GmailRequest) => Promise<unknown>

function gmailRequestError(request: string, status: number, reason?: string) {
  return Object.assign(agentDiagnostics.AGENT_GMAIL_REQUEST_FAILED({ reason, request, status }), { status })
}

function gmailOAuthRefreshError(cause: unknown) {
  if (isRuntimeDiagnostic(cause) && cause.code === "AGENT_GMAIL_OAUTH_REFRESH_FAILED") return cause
  const status = gmailErrorStatus(cause) ?? 0
  return Object.assign(agentDiagnostics.AGENT_GMAIL_OAUTH_REFRESH_FAILED({ cause, detail: cause instanceof Error ? cause.message : String(cause), status }), { status })
}

/** Gmail and Pub/Sub settings. Each value comes from Server Env `gmail` or its environment variable. */
export interface GmailSettings {
  clientId?: string
  clientSecret?: string
  pubsubAudience?: string
  pubsubServiceAccount?: string
  pubsubSubscription?: string
  pubsubTopic?: string
  refreshToken?: string
}

/** Environment variable for each Gmail setting when Server Env does not declare it. */
export const gmailEnvNames: Readonly<Record<keyof GmailSettings, string>> = {
  clientId: "GMAIL_CLIENT_ID",
  clientSecret: "GMAIL_CLIENT_SECRET",
  pubsubAudience: "GMAIL_PUBSUB_AUDIENCE",
  pubsubServiceAccount: "GMAIL_PUBSUB_SERVICE_ACCOUNT",
  pubsubSubscription: "GMAIL_PUBSUB_SUBSCRIPTION",
  pubsubTopic: "GMAIL_PUBSUB_TOPIC",
  refreshToken: "GMAIL_REFRESH_TOKEN",
}

function settingValue(value: unknown): string | undefined {
  const raw = isRuntimeRecord(value) && typeof value.unseal === "function" ? value.unseal() : value
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined
}

/** Reads Gmail settings from a Server Env `gmail` namespace, then from the environment variables. */
export function gmailSettings(namespace: Record<string, unknown>, env: (name: string) => unknown): GmailSettings {
  const settings: GmailSettings = {}
  for (const [key, name] of Object.entries(gmailEnvNames)) {
    const value = settingValue(namespace[key]) ?? settingValue(env(name))
    if (value) Object.assign(settings, { [key]: value })
  }
  return settings
}

interface GmailApiPart {
  body?: { attachmentId?: string, data?: string, size?: number }
  filename?: string
  headers?: { name: string, value: string }[]
  mimeType?: string
  parts?: GmailApiPart[]
}

const partSchema: v.GenericSchema<GmailApiPart> = v.object({
  body: v.optional(v.object({ attachmentId: v.optional(v.string()), data: v.optional(v.string()), size: v.optional(v.number()) })),
  filename: v.optional(v.string()),
  headers: v.optional(v.array(v.object({ name: v.string(), value: v.string() }))),
  mimeType: v.optional(v.string()),
  parts: v.optional(v.array(v.lazy(() => partSchema))),
})

const apiMessageSchema = v.object({
  id: v.string(),
  internalDate: v.optional(v.string()),
  labelIds: v.optional(v.array(v.string())),
  payload: v.optional(partSchema),
  snippet: v.optional(v.string()),
  threadId: v.string(),
})

const historyListSchema = v.object({
  history: v.optional(v.array(v.object({
    messagesAdded: v.optional(v.array(v.object({ message: v.object({ id: v.string(), labelIds: v.optional(v.array(v.string())) }) }))),
  }))),
  historyId: v.string(),
  nextPageToken: v.optional(v.string()),
})

const messageListSchema = v.object({
  messages: v.optional(v.array(v.object({ id: v.string() }))),
  nextPageToken: v.optional(v.string()),
})

const labelColorSchema = v.object({ backgroundColor: v.string(), textColor: v.string() })

const labelSchema = v.object({
  color: v.optional(labelColorSchema),
  id: v.string(),
  labelListVisibility: v.optional(v.string()),
  messageListVisibility: v.optional(v.string()),
  name: v.string(),
  type: v.optional(v.string()),
})

const labelListSchema = v.object({ labels: v.optional(v.array(labelSchema)) })
const profileSchema = v.object({ emailAddress: v.string(), historyId: v.string() })
const watchSchema = v.object({ expiration: v.string(), historyId: v.string() })
const threadSchema = v.object({ id: v.string(), messages: v.optional(v.array(apiMessageSchema)) })
const tokenSchema = v.object({ access_token: v.string(), expires_in: v.optional(v.number()) })

type GmailApiLabel = v.InferOutput<typeof labelSchema>

/** Gmail label color. Both values must come from Gmail's label palette, `gmailLabelPalette`. */
export interface GmailLabelColor {
  backgroundColor: string
  textColor: string
}

/** Colors that Gmail accepts for label text and background. Gmail rejects other values with HTTP 400. */
export const gmailLabelPalette: readonly string[] = [
  "#000000", "#434343", "#666666", "#999999", "#cccccc", "#efefef", "#f3f3f3", "#ffffff",
  "#fb4c2f", "#ffad47", "#fad165", "#16a766", "#43d692", "#4a86e8", "#a479e2", "#f691b3",
  "#f6c5be", "#ffe6c7", "#fef1d1", "#b9e4d0", "#c6f3de", "#c9daf8", "#e4d7f5", "#fcdee8",
  "#efa093", "#ffd6a2", "#fce8b3", "#89d3b2", "#a0eac9", "#a4c2f4", "#d0bcf1", "#fbc8d9",
  "#e66550", "#ffbc6b", "#fcda83", "#44b984", "#68dfa9", "#6d9eeb", "#b694e8", "#f7a7c0",
  "#cc3a21", "#eaa041", "#f2c960", "#149e60", "#3dc789", "#3c78d8", "#8e63ce", "#e07798",
  "#ac2b16", "#cf8933", "#d5ae49", "#0b804b", "#2a9c68", "#285bac", "#653e9b", "#b65775",
  "#822111", "#a46a21", "#aa8831", "#076239", "#1a764d", "#1c4587", "#41236d", "#83334c",
  "#464646", "#e7e7e7", "#0d3472", "#b6cff5", "#0d3b44", "#98d7e4", "#3d188e", "#e3d7ff",
  "#711a36", "#fbd3e0", "#8a1c0a", "#f2b2a8", "#7a2e0b", "#ffc8af", "#7a4706", "#ffdeb5",
  "#594c05", "#fbe983", "#684e07", "#fdedc1", "#0b4f30", "#b3efd3", "#04502e", "#a2dcc1",
  "#c2c2c2", "#4986e7", "#2da2bb", "#b99aff", "#994a64", "#f691b2", "#ff7537", "#ffad46",
  "#662e37", "#ebdbde", "#cca6ac", "#094228", "#42d692", "#16a765",
]

const gmailLabelPaletteSet = new Set(gmailLabelPalette)

export interface GmailLabelSettings {
  color?: GmailLabelColor
  /** What the label means. The Channel adds it to the Agent instructions; Gmail does not store it. */
  description?: string
  /** How the label appears in Gmail's label list (the sidebar). Defaults to `labelShow`. */
  labelListVisibility?: "labelShow" | "labelShowIfUnread" | "labelHide"
  /** Whether Gmail shows the label on messages in the message list. Defaults to `show`. */
  messageListVisibility?: "show" | "hide"
}

const labelListVisibilities = new Set(["labelShow", "labelShowIfUnread", "labelHide"])
const messageListVisibilities = new Set(["show", "hide"])

/**
 * Checks one declared label against Gmail's rules and returns it with lowercase colors, as Gmail reports them.
 * Returns an error message for an invalid label.
 */
export function normalizeGmailLabelSettings(name: string, settings: GmailLabelSettings): GmailLabelSettings | string {
  const { color, labelListVisibility, messageListVisibility } = settings
  if (labelListVisibility !== undefined && !labelListVisibilities.has(labelListVisibility)) {
    return `label "${name}" labelListVisibility must be "labelShow", "labelShowIfUnread", or "labelHide".`
  }
  if (messageListVisibility !== undefined && !messageListVisibilities.has(messageListVisibility)) {
    return `label "${name}" messageListVisibility must be "show" or "hide".`
  }
  if (color === undefined) return settings
  if (!isRuntimeRecord(color)) return `label "${name}" color must be { textColor, backgroundColor }.`
  const normalized: GmailLabelColor = { backgroundColor: "", textColor: "" }
  for (const key of ["textColor", "backgroundColor"] as const) {
    const value = color[key]
    const lower = typeof value === "string" ? value.toLowerCase() : undefined
    if (!lower || !gmailLabelPaletteSet.has(lower)) {
      return `label "${name}" color ${key} ${JSON.stringify(value)} is not in Gmail's label palette. Use a value from gmailLabelPalette, such as "#4a86e8". See https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels#color.`
    }
    normalized[key] = lower
  }
  return { ...settings, color: normalized }
}

/** One Gmail message: the `received` trigger input, the history item, and `event.message.data`. */
export interface GmailMessage {
  attachments: { attachmentId?: string, filename: string, mimeType: string, size: number }[]
  /** Plain-text body, decoded and capped at the Channel's `bodyLimit`. HTML-only mail is converted to text. */
  body: string
  cc: string[]
  /** ISO 8601 time when Gmail received the message. */
  date: string
  from: string
  /** Message headers by lowercase name. The first value wins; transport headers are omitted. */
  headers: Record<string, string>
  id: string
  labelIds: string[]
  snippet: string
  subject: string
  threadId: string
  to: string[]
}

export const gmailMessageSchema: v.GenericSchema<GmailMessage> = v.object({
  attachments: v.array(v.object({
    attachmentId: v.optional(v.string()),
    filename: v.string(),
    mimeType: v.string(),
    size: v.number(),
  })),
  body: v.string(),
  cc: v.array(v.string()),
  date: v.string(),
  from: v.string(),
  headers: v.record(v.string(), v.string()),
  id: v.string(),
  labelIds: v.array(v.string()),
  snippet: v.string(),
  subject: v.string(),
  threadId: v.string(),
  to: v.array(v.string()),
})

function gmailErrorStatus(error: unknown): number | undefined {
  return isRuntimeRecord(error) && typeof error.status === "number" ? error.status : undefined
}

function withTimeout(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(requestTimeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function responseJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  }
  catch {
    return undefined
  }
}

function googleErrorMessage(body: unknown): string | undefined {
  if (!isRuntimeRecord(body)) return
  if (typeof body.error_description === "string") return body.error_description
  if (typeof body.error === "string") return body.error
  if (isRuntimeRecord(body.error) && typeof body.error.message === "string") return body.error.message
}

export interface GmailOAuthCredentials {
  clientId: string
  clientSecret: string
  refreshToken: string
}

const accessTokens = new Map<string, { expiresAt: number, token: Promise<string> }>()
const oauthClients = new Map<string, GmailClient>()

async function refreshAccessToken(credentials: GmailOAuthCredentials, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(googleTokenUrl, {
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      grant_type: "refresh_token",
      refresh_token: credentials.refreshToken,
    }),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
    signal: withTimeout(),
  })
  const body = await responseJson(response)
  const parsed = v.safeParse(tokenSchema, body)
  if (!response.ok || !parsed.success) {
    const reason = googleErrorMessage(body)
    throw Object.assign(agentDiagnostics.AGENT_GMAIL_OAUTH_REFRESH_FAILED({ detail: reason, status: response.status }), { status: response.status })
  }
  return parsed.output.access_token
}

function accessToken(credentials: GmailOAuthCredentials, fetchImpl: typeof fetch, cacheKey: string, refresh: boolean): Promise<string> {
  const cached = accessTokens.get(cacheKey)
  if (cached && !refresh && cached.expiresAt > Date.now()) return cached.token
  const token = refreshAccessToken(credentials, fetchImpl).catch((error: unknown) => { throw gmailOAuthRefreshError(error) })
  accessTokens.set(cacheKey, { expiresAt: Date.now() + 59 * 60_000, token })
  token.catch(() => {
    if (accessTokens.get(cacheKey)?.token === token) accessTokens.delete(cacheKey)
  })
  return token
}

function requestUrl(request: GmailRequest): string {
  const url = new URL(request.path.replace(/^\/+/, ""), gmailApiBaseUrl)
  for (const [name, value] of Object.entries(request.query || {})) {
    if (value === undefined) continue
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") url.searchParams.append(name, String(value))
    else for (const item of value) url.searchParams.append(name, item)
  }
  return url.toString()
}

/**
 * Gmail client that authenticates with a Google OAuth refresh token and calls Gmail REST over `fetch`.
 * It runs on Node.js, Cloudflare Workers, and Vercel.
 */
export function createGmailOAuthClient(credentials: GmailOAuthCredentials, fetchImpl: typeof fetch = globalThis.fetch): GmailClient {
  const cacheKey = JSON.stringify([credentials.clientId, credentials.clientSecret, credentials.refreshToken])
  const reuse = fetchImpl === globalThis.fetch ? oauthClients.get(cacheKey) : undefined
  if (reuse) return reuse
  const client: GmailClient = async (request) => {
    const send = async (refresh: boolean) => await fetchImpl(requestUrl(request), {
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
      headers: {
        authorization: `Bearer ${await accessToken(credentials, fetchImpl, cacheKey, refresh)}`,
        ...(request.body ? { "content-type": "application/json" } : {}),
      },
      method: request.method,
      signal: withTimeout(),
    })
    let response = await send(false)
    if (response.status === 401) response = await send(true)
    const body = await responseJson(response)
    if (!response.ok) {
      const reason = googleErrorMessage(body)
      throw gmailRequestError(`Gmail ${request.method} ${request.path.split("?")[0]}`, response.status, reason)
    }
    return body
  }
  if (fetchImpl === globalThis.fetch) oauthClients.set(cacheKey, client)
  return client
}

/** Resolves the Gmail client from Channel options or the OAuth settings. */
export function gmailClientFromSettings(settings: GmailSettings, fetchImpl?: typeof fetch): GmailClient {
  const { clientId, clientSecret, refreshToken } = settings
  if (!clientId || !clientSecret || !refreshToken) {
    const missing = (["clientId", "clientSecret", "refreshToken"] as const).filter(key => !settings[key]).map(key => gmailEnvNames[key])
    throw agentDiagnostics.AGENT_R0937({ message: `[vitehub] The Gmail Channel needs Google OAuth credentials. Set ${missing.join(", ")}, declare them in Server Env gmail, or pass gmail({ connection }) or gmail({ client }).` })
  }
  return createGmailOAuthClient({ clientId, clientSecret, refreshToken }, fetchImpl)
}

const connectionErrorStatus: Readonly<Record<string, number>> = {
  CONNECTIONS_APPROVAL_REQUIRED: 403,
  CONNECTIONS_DENIED: 403,
  CONNECTIONS_NEEDS_RECONNECT: 401,
  CONNECTIONS_NOT_CONNECTED: 401,
  CONNECTIONS_ORIGIN_NOT_ALLOWED: 403,
}

const connectionErrorSchema = v.object({ code: v.pipe(v.string(), v.startsWith("CONNECTIONS_")), message: v.string() })

/**
 * Gmail client that calls Gmail REST through a Connection, which holds the Google grant and checks the access of the
 * Agent. A Connection error becomes `AGENT_GMAIL_CONNECTION_FAILED` with the HTTP status it stands for, and a Gmail error
 * answer becomes `AGENT_GMAIL_REQUEST_FAILED`, as with the OAuth client.
 */
export function createGmailConnectionClient(connection: Pick<AgentConnectionClient, "fetch">, name: string): GmailClient {
  return async (request) => {
    const label = `Gmail ${request.method} ${request.path.split("?")[0]}`
    let response: Response
    try {
      response = await connection.fetch(requestUrl(request), {
        ...(request.body ? { body: JSON.stringify(request.body), headers: { "content-type": "application/json" } } : {}),
        method: request.method,
        signal: withTimeout(),
      })
    }
    catch (error) {
      const parsed = v.safeParse(connectionErrorSchema, error)
      if (!parsed.success) throw error
      const status = connectionErrorStatus[parsed.output.code] ?? 503
      throw Object.assign(agentDiagnostics.AGENT_GMAIL_CONNECTION_FAILED({ cause: error, connection: name, detail: parsed.output.message, request: label }), { status })
    }
    const body = await responseJson(response)
    if (!response.ok) throw gmailRequestError(label, response.status, googleErrorMessage(body))
    return body
  }
}

async function gmailRequest<TSchema extends v.GenericSchema>(client: GmailClient, schema: TSchema, request: GmailRequest): Promise<v.InferOutput<TSchema>> {
  const body = await client(request)
  const parsed = v.safeParse(schema, body)
  if (!parsed.success) {
    throw agentDiagnostics.AGENT_R0938({ message: `[vitehub] Gmail ${request.method} ${request.path} returned an unexpected response: ${v.summarize(parsed.issues)}` })
  }
  return parsed.output
}

function decodeBase64UrlBytes(data: string): Uint8Array {
  const base64 = data.replaceAll("-", "+").replaceAll("_", "/")
  const binary = atob(base64.padEnd(base64.length + (4 - base64.length % 4) % 4, "="))
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

function decodeBase64Url(data: string): string {
  return new TextDecoder().decode(decodeBase64UrlBytes(data))
}

function flattenParts(part: GmailApiPart | undefined, excludeAttachments = false, parts: GmailApiPart[] = []): GmailApiPart[] {
  if (!part) return parts
  const disposition = part.headers?.find(header => header.name.toLowerCase() === "content-disposition")?.value
  if (excludeAttachments && (part.filename || /^\s*attachment(?:\s*;|\s*$)/i.test(disposition ?? ""))) return parts
  parts.push(part)
  for (const child of part.parts || []) flattenParts(child, excludeAttachments, parts)
  return parts
}

const htmlEntities: Record<string, string> = { amp: "&", gt: ">", lt: "<", nbsp: " ", quot: "\"", "#39": "'" }

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|gt|lt|nbsp|quot|#39);/g, (_match, entity: string) => htmlEntities[entity] ?? " ")
}

function messageBodyPart(parts: GmailApiPart[]): GmailApiPart | undefined {
  const candidates = parts.filter(part => !part.filename && (part.body?.data || part.body?.attachmentId))
  return candidates.find(part => part.mimeType === "text/plain") ?? candidates.find(part => part.mimeType === "text/html")
}

const latin1Charsets = new Set(["iso-8859-1", "iso_8859-1", "iso_8859-1:1987", "iso-ir-100", "latin1", "l1", "ibm819", "cp819", "csisolatin1"])
const unsupportedMimeCharsets = new Set(["iso-2022-kr"])

function decodeMimeBody(data: string, charset: string | undefined): string {
  const bytes = decodeBase64UrlBytes(data)
  const normalizedCharset = charset?.trim().toLowerCase()
  if (normalizedCharset && unsupportedMimeCharsets.has(normalizedCharset)) return new TextDecoder().decode(bytes)
  if (normalizedCharset && latin1Charsets.has(normalizedCharset)) {
    let text = ""
    for (let start = 0; start < bytes.length; start += 8192) text += String.fromCharCode(...bytes.subarray(start, start + 8192))
    return text
  }
  let decoder = new TextDecoder()
  try {
    if (charset) decoder = new TextDecoder(charset)
  }
  catch {
    // Untrusted MIME labels outside this host's Encoding Standard support keep UTF-8 replacement decoding.
  }
  return decodeText(decoder, bytes)
}

function bodyText(parts: GmailApiPart[], limit: number): string {
  const part = messageBodyPart(parts)
  const data = part?.body?.data
  const contentType = part?.headers?.find(header => header.name.toLowerCase() === "content-type")?.value
  const charset = contentType?.match(/;\s*charset\s*=\s*(?:"([^"\r\n]+)"|([^;\s]+))/i)
  const decoded = data ? decodeMimeBody(data, charset?.[1] || charset?.[2]) : ""
  return (part?.mimeType === "text/html" ? htmlToText(decoded) : decoded)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, limit)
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

function headerMap(parts: GmailApiPart[]): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const { name, value } of parts[0]?.headers || []) {
    const key = name.toLowerCase()
    if (omittedHeaders.has(key) || Object.hasOwn(headers, key)) continue
    headers[key] = value
  }
  return headers
}

/** Splits an address list header at commas outside quotes, comments, and angle brackets. */
export function splitAddresses(value: string | undefined): string[] {
  if (!value) return []
  const addresses: string[] = []
  let current = ""
  let quoted = false
  let escaped = false
  let comments = 0
  let angle = 0
  for (const character of value) {
    if ((quoted || comments > 0) && escaped) {
      current += character
      escaped = false
      continue
    }
    if ((quoted || comments > 0) && character === "\\") {
      current += character
      escaped = true
      continue
    }
    if (!quoted && character === "(") {
      comments++
      current += character
      continue
    }
    if (comments > 0) {
      if (character === ")") comments--
      current += character
      continue
    }
    if (character === "\"") quoted = !quoted
    else if (!quoted && character === "<") angle += 1
    else if (!quoted && character === ">") angle = Math.max(0, angle - 1)
    if (character === "," && !quoted && angle === 0) {
      if (current.trim()) addresses.push(current.trim())
      current = ""
      continue
    }
    current += character
  }
  if (current.trim()) addresses.push(current.trim())
  return addresses
}

function messageDate(internalDate: string | undefined, header: string | undefined): string {
  const received = internalDate ? new Date(Number(internalDate)) : undefined
  if (received && !Number.isNaN(received.getTime())) return received.toISOString()
  const sent = header ? new Date(header) : undefined
  return sent && !Number.isNaN(sent.getTime()) ? sent.toISOString() : ""
}

async function toGmailMessage(client: GmailClient, message: v.InferOutput<typeof apiMessageSchema>, bodyLimit: number): Promise<GmailMessage> {
  const parts = flattenParts(message.payload)
  const bodyParts = flattenParts(message.payload, true)
  const part = messageBodyPart(bodyParts)
  if (!part?.body?.data && part?.body?.attachmentId) {
    const attachment = await gmailRequest(client, v.object({ data: v.string() }), { method: "GET", path: `messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(part.body.attachmentId)}` })
    part.body.data = attachment.data
  }
  const rawHeaders = headerMap(parts)
  const headers = Object.fromEntries(Object.entries(rawHeaders).map(([name, value]) => [name, value.slice(0, 1_000)]))
  return {
    attachments: parts.flatMap(part => part.filename
      ? [{ attachmentId: part.body?.attachmentId, filename: part.filename, mimeType: part.mimeType || "application/octet-stream", size: part.body?.size ?? 0 }]
      : []),
    body: bodyText(bodyParts, bodyLimit),
    cc: splitAddresses(rawHeaders.cc),
    date: messageDate(message.internalDate, headers.date),
    from: rawHeaders.from ?? "",
    headers,
    id: message.id,
    labelIds: message.labelIds || [],
    snippet: message.snippet ?? "",
    subject: rawHeaders.subject ?? "",
    threadId: message.threadId,
    to: splitAddresses(rawHeaders.to),
  }
}

/** Reads one message. Returns `undefined` when Gmail no longer has it. */
export async function getGmailMessage(client: GmailClient, id: string, bodyLimit: number): Promise<GmailMessage | undefined> {
  let message: v.InferOutput<typeof apiMessageSchema>
  try {
    message = await gmailRequest(client, apiMessageSchema, { method: "GET", path: `messages/${encodeURIComponent(id)}`, query: { format: "full" } })
  }
  catch (error) {
    if (gmailErrorStatus(error) === 404) return undefined
    throw error
  }
  return await toGmailMessage(client, message, bodyLimit)
}

async function getGmailInboxMessage(client: GmailClient, id: string, bodyLimit: number): Promise<GmailMessage | undefined> {
  let metadata: { labelIds?: string[] }
  try {
    metadata = await gmailRequest(client, v.object({ labelIds: v.optional(v.array(v.string())) }), {
      method: "GET", path: `messages/${encodeURIComponent(id)}`, query: { format: "minimal" },
    })
  }
  catch (error) {
    if (gmailErrorStatus(error) === 404) return undefined
    throw error
  }
  return metadata.labelIds?.includes("INBOX") ? await getGmailMessage(client, id, bodyLimit) : undefined
}

async function getGmailMessages(client: GmailClient, ids: readonly string[], bodyLimit: number): Promise<GmailMessage[]> {
  const messages: (GmailMessage | undefined)[] = []
  for (let start = 0; start < ids.length; start += messageFetchConcurrency) {
    messages.push(...await Promise.all(ids.slice(start, start + messageFetchConcurrency).map(id => getGmailMessage(client, id, bodyLimit))))
  }
  return messages.filter(message => message !== undefined)
}

export async function getGmailThread(client: GmailClient, threadId: string, bodyLimit: number): Promise<GmailMessage[]> {
  const thread = await gmailRequest(client, threadSchema, { method: "GET", path: `threads/${encodeURIComponent(threadId)}`, query: { format: "full" } })
  const messages = thread.messages || []
  const result: GmailMessage[] = []
  for (let start = 0; start < messages.length; start += messageFetchConcurrency) {
    result.push(...await Promise.all(messages.slice(start, start + messageFetchConcurrency).map(message => toGmailMessage(client, message, bodyLimit))))
  }
  return result
}

/** Formats a message as the default Invocation prompt. */
export function gmailMessagePrompt(message: GmailMessage): string {
  const lines = [
    `From: ${message.from}`,
    `To: ${message.to.join(", ")}`,
    ...(message.cc.length ? [`Cc: ${message.cc.join(", ")}`] : []),
    `Subject: ${message.subject}`,
    ...(message.date ? [`Date: ${message.date}`] : []),
    ...(message.labelIds.length ? [`Labels: ${message.labelIds.join(", ")}`] : []),
    ...(message.attachments.length
      ? [`Attachments: ${message.attachments.map(attachment => `${attachment.filename} (${attachment.mimeType}, ${attachment.size} bytes)`).join(", ")}`]
      : []),
  ]
  return `${lines.join("\n")}\n\n${message.body || message.snippet}`
}

const labelCaches = new WeakMap<GmailClient, { fetchedAt: number, labels: GmailApiLabel[] }>()

async function listLabels(client: GmailClient, refresh = false): Promise<GmailApiLabel[]> {
  const cached = labelCaches.get(client)
  if (cached && !refresh && Date.now() - cached.fetchedAt < labelCacheMs) return cached.labels
  const labels = (await gmailRequest(client, labelListSchema, { method: "GET", path: "labels" })).labels || []
  labelCaches.set(client, { fetchedAt: Date.now(), labels })
  return labels
}

function labelBody(name: string, settings: GmailLabelSettings | undefined) {
  return {
    ...(settings?.color ? { color: settings.color } : {}),
    labelListVisibility: settings?.labelListVisibility ?? "labelShow",
    messageListVisibility: settings?.messageListVisibility ?? "show",
    name,
  }
}

async function createLabel(client: GmailClient, name: string, settings: GmailLabelSettings | undefined): Promise<GmailApiLabel> {
  try {
    const label = await gmailRequest(client, labelSchema, { body: labelBody(name, settings), method: "POST", path: "labels" })
    labelCaches.delete(client)
    return label
  }
  catch (error) {
    if (gmailErrorStatus(error) !== 409) throw error
    const existing = (await listLabels(client, true)).find(label => label.name === name)
    if (!existing) throw error
    return existing
  }
}

async function gmailLabelIds(client: GmailClient, names: readonly string[], declared: Record<string, GmailLabelSettings>): Promise<string[]> {
  const ids: string[] = []
  for (const name of names) {
    const find = (labels: GmailApiLabel[]) => labels.find(label => label.name === name) ?? labels.find(label => label.id === name)
    let label = find(await listLabels(client))
    label ??= find(await listLabels(client, true))
    if (!label && Object.hasOwn(declared, name)) label = await createLabel(client, name, declared[name])
    if (!label) {
      throw agentDiagnostics.AGENT_GMAIL_LABEL_MISSING({ name })
    }
    ids.push(label.id)
  }
  return ids
}

export interface GmailModifyInput {
  addLabels?: readonly string[]
  removeLabels?: readonly string[]
}

const gmailModifyLabelLimit = 100

export async function modifyGmailMessage(client: GmailClient, id: string, input: GmailModifyInput, declared: Record<string, GmailLabelSettings>): Promise<void> {
  const [addLabelIds, removeLabelIds] = await Promise.all([
    gmailLabelIds(client, input.addLabels || [], declared),
    gmailLabelIds(client, input.removeLabels || [], declared),
  ])
  for (let start = 0; start < Math.max(addLabelIds.length, removeLabelIds.length); start += gmailModifyLabelLimit) {
    const body = { addLabelIds: addLabelIds.slice(start, start + gmailModifyLabelLimit), removeLabelIds: removeLabelIds.slice(start, start + gmailModifyLabelLimit) }
    await client({ body, method: "POST", path: `messages/${encodeURIComponent(id)}/modify` })
  }
}

export async function trashGmailMessage(client: GmailClient, id: string): Promise<void> {
  await client({ method: "POST", path: `messages/${encodeURIComponent(id)}/trash` })
}

const jwkSchema = v.object({ e: v.string(), kid: v.string(), kty: v.literal("RSA"), n: v.string() })
const jwksSchema = v.object({ keys: v.array(v.looseObject({ kid: v.optional(v.string()), kty: v.optional(v.string()) })) })
const jwtHeaderSchema = v.object({ alg: v.string(), kid: v.optional(v.string()) })
const oidcClaimsSchema = v.object({
  aud: v.union([v.string(), v.array(v.string())]),
  email: v.optional(v.string()),
  email_verified: v.optional(v.boolean()),
  exp: v.number(),
  iat: v.optional(v.number()),
  iss: v.string(),
})

type GoogleJwk = v.InferOutput<typeof jwkSchema>

const googleKeyCaches = new WeakMap<typeof fetch, { expiresAt: number, fetchedAt: number, keys: GoogleJwk[] }>()

async function googleKeys(fetchImpl: typeof fetch, refresh: boolean): Promise<GoogleJwk[]> {
  const cached = googleKeyCaches.get(fetchImpl)
  if (cached && (refresh ? Date.now() - cached.fetchedAt < 60_000 : cached.expiresAt > Date.now())) return cached.keys
  const response = await fetchImpl(googleCertsUrl, { signal: withTimeout() })
  const body = await responseJson(response)
  const parsed = v.safeParse(jwksSchema, body)
  if (!response.ok || !parsed.success) throw Object.assign(agentDiagnostics.AGENT_GMAIL_CERTIFICATES_FAILED({ status: response.status }), { status: response.status })
  const keys = parsed.output.keys.flatMap((key) => {
    const jwk = v.safeParse(jwkSchema, key)
    return jwk.success ? [jwk.output] : []
  })
  const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("cache-control") || "")?.[1] || 3600)
  googleKeyCaches.set(fetchImpl, { expiresAt: Date.now() + maxAge * 1000, fetchedAt: Date.now(), keys })
  return keys
}

function jsonSegment(segment: string): unknown {
  try {
    return JSON.parse(decodeBase64Url(segment))
  }
  catch {
    return undefined
  }
}

function base64UrlBytes(segment: string): Uint8Array<ArrayBuffer> {
  const base64 = segment.replaceAll("-", "+").replaceAll("_", "/")
  const binary = atob(base64.padEnd(base64.length + (4 - base64.length % 4) % 4, "="))
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

export interface GoogleOidcExpectation {
  audience: string
  fetch: typeof fetch
  serviceAccount: string
}

/**
 * Verifies the Google-signed OIDC token that Pub/Sub sends with a push request:
 * RS256 signature, issuer, audience, expiry, and the verified service account email.
 * Returns the reason when the token is not accepted.
 */
export async function verifyGoogleOidcToken(token: string, expected: GoogleOidcExpectation): Promise<string | undefined> {
  const [headerSegment, claimsSegment, signatureSegment, extra] = token.split(".")
  if (!headerSegment || !claimsSegment || !signatureSegment || extra !== undefined) return "malformed token"
  const header = v.safeParse(jwtHeaderSchema, jsonSegment(headerSegment))
  const claims = v.safeParse(oidcClaimsSchema, jsonSegment(claimsSegment))
  if (!header.success || !claims.success) return "malformed token"
  if (header.output.alg !== "RS256" || !header.output.kid) return "unsupported token algorithm"
  const kid = header.output.kid
  let key = (await googleKeys(expected.fetch, false)).find(candidate => candidate.kid === kid)
  key ??= (await googleKeys(expected.fetch, true)).find(candidate => candidate.kid === kid)
  if (!key) return "unknown signing key"
  let signature: Uint8Array<ArrayBuffer>
  try {
    signature = base64UrlBytes(signatureSegment)
  }
  catch {
    return "malformed token"
  }
  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    { alg: "RS256", e: key.e, ext: true, kty: "RSA", n: key.n },
    { hash: "SHA-256", name: "RSASSA-PKCS1-v1_5" },
    false,
    ["verify"],
  )
  const signed = new TextEncoder().encode(`${headerSegment}.${claimsSegment}`)
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, signed)) return "invalid signature"
  const { aud, email, email_verified: emailVerified, exp, iat, iss } = claims.output
  const now = Date.now()
  if (!googleIssuers.has(iss)) return "unexpected issuer"
  if (!(Array.isArray(aud) ? aud.includes(expected.audience) : aud === expected.audience)) return "unexpected audience"
  if (exp * 1000 <= now - clockSkewMs) return "expired token"
  if (iat !== undefined && iat * 1000 > now + clockSkewMs) return "token issued in the future"
  if (email !== expected.serviceAccount || emailVerified !== true) return "unexpected service account"
}

const pushInputSchema = v.object({
  payload: v.optional(v.unknown()),
  request: v.object({ headers: v.record(v.string(), v.string()) }),
})
const pushBodySchema = v.object({
  message: v.object({ data: v.string() }),
  subscription: v.string(),
})
const notificationSchema = v.object({
  emailAddress: v.string(),
  historyId: v.pipe(v.union([v.string(), v.number()]), v.transform(String), v.regex(/^\d+$/)),
})

export type GmailPushResult =
  | { emailAddress: string, historyId: string, ok: true }
  | { ok: false, reason: string, status: 400 | 401 | 503 }

/** Authenticates a Pub/Sub push request and reads the Gmail notification from it. */
export async function readGmailPush(input: unknown, settings: GmailSettings, fetchImpl: typeof fetch): Promise<GmailPushResult> {
  const { pubsubAudience: audience, pubsubServiceAccount: serviceAccount, pubsubSubscription: subscription } = settings
  if (!audience || !serviceAccount || !subscription) {
    return { ok: false, reason: `Gmail push needs ${gmailEnvNames.pubsubAudience}, ${gmailEnvNames.pubsubServiceAccount}, and ${gmailEnvNames.pubsubSubscription}.`, status: 503 }
  }
  const parsed = v.safeParse(pushInputSchema, input)
  if (!parsed.success) return { ok: false, reason: "Invalid Pub/Sub push request.", status: 400 }
  const token = /^Bearer (\S+)$/i.exec(parsed.output.request.headers.authorization || "")?.[1]
  if (!token) return { ok: false, reason: "Missing Pub/Sub OIDC token.", status: 401 }
  const rejected = await verifyGoogleOidcToken(token, { audience, fetch: fetchImpl, serviceAccount })
  if (rejected) return { ok: false, reason: `Invalid Pub/Sub OIDC token: ${rejected}.`, status: 401 }
  const body = v.safeParse(pushBodySchema, parsed.output.payload)
  if (!body.success || body.output.subscription !== subscription) return { ok: false, reason: "Unexpected Pub/Sub subscription.", status: 400 }
  let notification: unknown
  try {
    notification = JSON.parse(decodeBase64Url(body.output.message.data))
  }
  catch {
    return { ok: false, reason: "Invalid Gmail notification.", status: 400 }
  }
  const parsedNotification = v.safeParse(notificationSchema, notification)
  if (!parsedNotification.success) return { ok: false, reason: "Invalid Gmail notification.", status: 400 }
  return { emailAddress: parsedNotification.output.emailAddress, historyId: parsedNotification.output.historyId, ok: true }
}

function log(event: string, details: Record<string, unknown>): void {
  console.info(JSON.stringify({ event, scope: "vitehub.channel.gmail", ...details }))
}

async function listGmailMessageIds(
  client: GmailClient,
  options: { includeSpamTrash?: boolean, labelIds?: readonly string[], limit: number, pageToken?: string, query?: string },
): Promise<{ ids: string[], nextPageToken?: string }> {
  const page = await gmailRequest(client, messageListSchema, {
    method: "GET",
    path: "messages",
    query: { includeSpamTrash: options.includeSpamTrash || undefined, labelIds: options.labelIds, maxResults: options.limit, pageToken: options.pageToken, q: options.query },
  })
  return { ids: (page.messages || []).map(message => message.id), ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}) }
}

export interface GmailMailboxSync {
  bodyLimit: number
  client: GmailClient
  /**
   * The last cursor that this process read or wrote, by State key prefix and mailbox. A push that it already covers
   * costs no State request. The sync updates it.
   */
  cursors?: Map<string, string>
  /**
   * The time budget of this call in milliseconds. Defaults to 4 minutes. Between pages and messages, a sync past it saves
   * its checkpoint and returns `{ finished: false }`.
   */
  deadlineMs?: number
  /** Starts one Invocation per message with a stable Invocation ID. */
  dispatch: (messages: GmailMessage[]) => Promise<ReplayChannelResult>
  /**
   * The lowercase address of the credentials' mailbox. A stored cursor of another mailbox counts as no cursor, because
   * history IDs of two mailboxes cannot be compared.
   */
  mailbox?: string
  /** Sync attempts for one message before the Channel skips it. Defaults to `gmailDefaultMaxAttempts`. */
  maxAttempts?: number
  /**
   * The history ID of the push notification, or a function that reads the current one for a poll.
   * The cursor starts there when none is stored. A push that is not newer than the stored cursor reads nothing.
   */
  notificationHistoryId: string | (() => Promise<string>)
  state: AgentChannelStateBinding
  /** Reject on mailbox contention or after saving the retry checkpoint when message Invocations fail. */
  throwOnDispatchFailure?: boolean
  /** Pub/Sub topic of the watch. The sync renews the watch when it expires within a day. */
  topic?: string
}

export async function gmailMailboxAddress(client: GmailClient): Promise<string> {
  return (await gmailRequest(client, profileSchema, { method: "GET", path: "profile" })).emailAddress
}

/** The address and current history ID of the mailbox. */
export async function gmailMailboxProfile(client: GmailClient): Promise<{ emailAddress: string, historyId: string }> {
  return await gmailRequest(client, profileSchema, { method: "GET", path: "profile" })
}

/** The current history ID of the mailbox. A poll starts the cursor at it, like the first push. */
export async function gmailMailboxHistoryId(client: GmailClient): Promise<string> {
  return (await gmailRequest(client, profileSchema, { method: "GET", path: "profile" })).historyId
}

interface GmailSyncProgress {
  historyId: string
  mode: "history" | "recovery"
  query?: string
  pageToken?: string
  nextPageToken?: string
  pageLoaded: boolean
  done: boolean
  pendingIds: string[]
  retryIds: string[]
  attempts?: Record<string, { attempts: number, error: string }>
}

interface GmailSyncHealth {
  error: string
  failingSince: string
  failures: number
}

interface GmailMailboxRecord {
  historyId?: string
  mailbox?: string
  health?: GmailSyncHealth
  progress?: GmailSyncProgress
  syncedAt?: string
  syncStartedAt?: string
  watchExpiresAt?: string
}

function finishedRecord(record: GmailMailboxRecord): GmailMailboxRecord {
  const { syncStartedAt: _syncStartedAt, ...finished } = record
  return finished
}

function mailboxKeys(keyPrefix: string) {
  return {
    legacyCursor: `${keyPrefix}history-id`,
    legacyProgress: `${keyPrefix}sync-progress`,
    lock: `${keyPrefix}sync`,
    mailbox: `${keyPrefix}mailbox`,
    pending: `${keyPrefix}sync-pending`,
    seen: `${keyPrefix}sync-seen-ids`,
    skipped: `${keyPrefix}sync-skipped`,
  }
}

type GmailMailboxKeys = ReturnType<typeof mailboxKeys>

function mailboxState(binding: AgentChannelStateBinding): AtomicAgentStateLockAdapter {
  const atomic = requireAtomicAgentStateLock(binding.state)
  return requireAtomicAgentStateLock(atomic.forCacheLocks?.() ?? atomic)
}

async function readMailboxRecord(
  state: AtomicAgentStateLockAdapter,
  keys: GmailMailboxKeys,
  mailbox: string | undefined,
  stored?: { record: GmailMailboxRecord | null },
): Promise<{ legacy: boolean, record: GmailMailboxRecord }> {
  const record = stored ? stored.record : await state.get<GmailMailboxRecord>(keys.mailbox)
  if (record) return { legacy: false, record: mailbox && record.mailbox && record.mailbox !== mailbox ? {} : record }
  const historyId = await state.get<string>(keys.legacyCursor)
  if (!historyId) return { legacy: false, record: {} }
  const legacyProgress = await state.get<GmailSyncProgress & { startHistoryId?: string }>(keys.legacyProgress)
  if (legacyProgress?.startHistoryId !== historyId) return { legacy: true, record: { historyId } }
  const { startHistoryId: _startHistoryId, ...progress } = legacyProgress
  return { legacy: true, record: { historyId, progress } }
}

function cursorCacheKey(keyPrefix: string, mailbox: string | undefined): string {
  return `${keyPrefix}\n${mailbox ?? ""}`
}

/**
 * Whether this process already synced the mailbox past `historyId`. The cache holds only cursors of mailboxes that a sync
 * verified, so this needs no Gmail or State request.
 */
export function isGmailNotificationCovered(cursors: ReadonlyMap<string, string>, binding: AgentChannelStateBinding, mailbox: string, historyId: string): boolean {
  const known = cursors.get(cursorCacheKey(binding.keyPrefix, mailbox))
  return known !== undefined && !isNewerHistoryId(historyId, known)
}

function isNewerHistoryId(historyId: string, cursor: string): boolean {
  return BigInt(historyId) > BigInt(cursor)
}

function failureText(error: unknown): string {
  return redactCredentialText(error instanceof Error ? error.message : String(error)).slice(0, maxErrorLength)
}

function isMessageFailure(error: unknown): boolean {
  if (isRuntimeDiagnostic(error) && (error.code === "AGENT_GMAIL_OAUTH_REFRESH_FAILED" || error.code === "AGENT_GMAIL_CONNECTION_FAILED")) return false
  const status = gmailErrorStatus(error)
  return status !== 401 && status !== 403 && status !== 429
}

async function updateSkippedMessages(
  state: AtomicAgentStateLockAdapter,
  keyPrefix: string,
  update: (skipped: AgentChannelSkippedMessage[]) => AgentChannelSkippedMessage[],
): Promise<void> {
  const key = mailboxKeys(keyPrefix).skipped
  const lock = await acquireChannelStateLock(state, `${key}:lock`)
  try {
    const current = await state.get<AgentChannelSkippedMessage[]>(key) ?? []
    const next = update(current)
    if (next === current) return
    const mutation: AgentStateCacheMutation = next.length ? { key, type: "set", value: next } : { key, type: "delete" }
    if (!await state.mutateWithLock(lock, [mutation])) throw agentDiagnostics.AGENT_GMAIL_LOCK_LOST({ lock: "skipped messages" })
  }
  finally {
    await state.releaseLock(lock)
  }
}

/** Sync health, retried messages, and skipped messages of a Gmail Channel. */
export async function readGmailChannelStatus(binding: AgentChannelStateBinding): Promise<AgentChannelStatus> {
  const state = mailboxState(binding)
  const keys = mailboxKeys(binding.keyPrefix)
  const [record, skipped] = await Promise.all([
    state.get<GmailMailboxRecord>(keys.mailbox),
    state.get<AgentChannelSkippedMessage[]>(keys.skipped),
  ])
  const health = record?.health
  const stuckSince = record?.syncStartedAt && Date.now() - Date.parse(record.syncStartedAt) > stuckSyncMs ? record.syncStartedAt : undefined
  return {
    ...(stuckSince
      ? { error: `A sync started at ${stuckSince} and did not finish.`, failingSince: stuckSince }
      : health ? { error: health.error, failingSince: health.failingSince } : {}),
    failures: health?.failures ?? 0,
    retrying: Object.entries(record?.progress?.attempts ?? {}).map(([id, attempt]) => ({ id, ...attempt })),
    skipped: skipped ?? [],
    status: stuckSince || (health?.failures ?? 0) >= failingAfterSyncs ? "failing" : "ok",
    ...(record?.syncedAt ? { syncedAt: record.syncedAt } : {}),
  }
}

/** Removes messages from the skipped list, for example after a replay. */
export async function clearGmailSkippedMessages(binding: AgentChannelStateBinding, ids: readonly string[]): Promise<void> {
  const remove = new Set(ids)
  await updateSkippedMessages(mailboxState(binding), binding.keyPrefix, skipped =>
    skipped.some(message => remove.has(message.id)) ? skipped.filter(message => !remove.has(message.id)) : skipped)
}

interface MailboxLease {
  assertOwner: () => void
  keys: GmailMailboxKeys
  pastDeadline: () => boolean
  record: GmailMailboxRecord
  state: AtomicAgentStateLockAdapter
  write: (record: GmailMailboxRecord, mutations?: readonly AgentStateCacheMutation[]) => Promise<void>
  finish: (record: GmailMailboxRecord, mutations?: readonly AgentStateCacheMutation[]) => void
}

type MailboxSyncOutcome = "advanced" | "current" | "resumed" | "retrying" | "stopped"

async function syncMailboxOnce(sync: GmailMailboxSync, lease: MailboxLease, notification: string | undefined): Promise<MailboxSyncOutcome> {
  const { client } = sync
  const { keys, state } = lease
  const maxAttempts = sync.maxAttempts ?? gmailDefaultMaxAttempts
  const record = lease.record
  const cursor = record.historyId
  if (notification !== undefined && cursor && !isNewerHistoryId(notification, cursor)) return "current"
  if (!record.syncStartedAt) await lease.write({ ...record, syncStartedAt: new Date().toISOString() })
  if (!cursor) {
    const historyId = typeof sync.notificationHistoryId === "string" ? sync.notificationHistoryId : await sync.notificationHistoryId()
    await lease.write({ ...finishedRecord(lease.record), historyId, progress: undefined }, [{ key: keys.seen, type: "delete" }])
    log("cursor.initialized", { historyId })
    return "advanced"
  }
  const resumable = record.progress !== undefined
  let progress: GmailSyncProgress = record.progress ?? {
    historyId: cursor, mode: "history", pageLoaded: false, done: false, pendingIds: [], retryIds: [],
  }
  const seen = new Set(resumable ? await state.get<string[]>(keys.seen) ?? [] : [])
  let seenStored = resumable
  const save = async (next: GmailSyncProgress, saveSeen = false): Promise<void> => {
    await lease.write({ ...lease.record, progress: next }, saveSeen || !seenStored ? [{ key: keys.seen, type: "set", value: [...seen] }] : [])
    seenStored = true
    progress = next
  }
  const stop = async (): Promise<MailboxSyncOutcome> => {
    await lease.write({ ...finishedRecord(lease.record), progress }, seenStored ? [] : [{ key: keys.seen, type: "set", value: [...seen] }])
    log("sync.stopped", { pendingIds: progress.pendingIds.length })
    return "stopped"
  }
  let restartedPageToken = false
  const restartExpiredPageToken = async (error: unknown): Promise<boolean> => {
    if (gmailErrorStatus(error) !== 400 || !progress.pageToken || restartedPageToken) return false
    restartedPageToken = true
    await save({ ...progress, pageToken: undefined, nextPageToken: undefined })
    return true
  }

  const settle = async (id: string, failure: string | undefined, dispatched: boolean): Promise<boolean> => {
    const { [id]: previous, ...attempts } = progress.attempts ?? {}
    const count = (previous?.attempts ?? 0) + 1
    const retry = failure !== undefined && count < maxAttempts
    if (failure !== undefined && !retry) {
      lease.assertOwner()
      const skippedAt = new Date().toISOString()
      await updateSkippedMessages(state, sync.state.keyPrefix, skipped =>
        [{ attempts: count, error: failure, id, skippedAt }, ...skipped.filter(message => message.id !== id)].slice(0, maxSkippedMessages))
      log("message.skipped", { attempts: count, error: failure, id })
    }
    const pending = retry && !dispatched
    await save({
      ...progress,
      attempts: retry ? { ...attempts, [id]: { attempts: count, error: failure } } : attempts,
      pendingIds: pending ? progress.pendingIds : progress.pendingIds.filter(pendingId => pendingId !== id),
      retryIds: retry && dispatched ? [...new Set([...progress.retryIds, id])] : retry ? progress.retryIds : progress.retryIds.filter(retryId => retryId !== id),
    })
    return retry
  }
  const dispatchMessageIds = async (ids: readonly string[], retrying = false): Promise<boolean> => {
    for (let start = 0; start < ids.length; start += messageFetchConcurrency) {
      if (lease.pastDeadline()) return false
      lease.assertOwner()
      const batch = ids.slice(start, start + messageFetchConcurrency)
      const fetched = await Promise.allSettled(batch.map(id => retrying
        ? getGmailMessage(client, id, sync.bodyLimit)
        : getGmailInboxMessage(client, id, sync.bodyLimit)))
      for (const [index, id] of batch.entries()) {
        const result = fetched[index]!
        if (result.status === "rejected") {
          if (!isMessageFailure(result.reason)) throw result.reason
          if (await settle(id, failureText(result.reason), false)) throw result.reason
          continue
        }
        const message = result.value
        let failure: string | undefined
        if (message && (retrying || message.labelIds.includes("INBOX"))) {
          if (lease.pastDeadline()) return false
          lease.assertOwner()
          const dispatched = await sync.dispatch([message])
          if (dispatched.failed > 0 || dispatched.items.some(item => item.reason === "existing" && item.invocationStatus === "failed")) failure = "The Invocation failed."
        }
        await settle(id, failure, true)
      }
    }
    return true
  }
  if (!await dispatchMessageIds(progress.retryIds, true)) return await stop()
  while (!progress.done) {
    if (!progress.pageLoaded) {
      if (lease.pastDeadline()) return await stop()
      lease.assertOwner()
      let ids: string[]
      let nextPageToken: string | undefined
      let historyId = progress.historyId
      if (progress.mode === "history") {
        const page = await gmailRequest(client, historyListSchema, {
          method: "GET", path: "history",
          query: { historyTypes: ["messageAdded"], pageToken: progress.pageToken, startHistoryId: cursor },
        }).catch(async (error: unknown) => {
          if (await restartExpiredPageToken(error)) return null
          if (gmailErrorStatus(error) !== 404) throw error
          return undefined
        })
        if (page === null) continue
        if (!page) {
          const profile = await gmailRequest(client, profileSchema, { method: "GET", path: "profile" })
          await save({
            ...progress, mode: "recovery", historyId: profile.historyId,
            query: `after:${Math.floor((Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000)}`,
            pageToken: undefined, nextPageToken: undefined,
          })
          continue
        }
        ids = (page.history || []).flatMap(entry => (entry.messagesAdded || []).map(({ message }) => message.id))
        nextPageToken = page.nextPageToken
        historyId = page.historyId
      } else {
        const page = await listGmailMessageIds(client, {
          includeSpamTrash: true, limit: 100, query: progress.query, pageToken: progress.pageToken,
        }).catch(async (error: unknown) => {
          if (await restartExpiredPageToken(error)) return undefined
          throw error
        })
        if (!page) continue
        ids = page.ids
        nextPageToken = page.nextPageToken
      }
      const pendingIds = ids.filter(id => {
        if (seen.has(id)) return false
        seen.add(id)
        return true
      })
      const loaded = { ...progress, historyId, nextPageToken, pendingIds, pageLoaded: true }
      if (pendingIds.length) await save(loaded, true)
      else progress = loaded
    }
    if (!await dispatchMessageIds(progress.pendingIds)) return await stop()
    const next = { ...progress, pageToken: progress.nextPageToken, nextPageToken: undefined, pageLoaded: false, done: !progress.nextPageToken }
    if (next.done && !next.retryIds.length) progress = next
    else await save(next)
  }
  if (progress.retryIds.length) {
    if (sync.throwOnDispatchFailure) throw agentDiagnostics.AGENT_GMAIL_DISPATCH_FAILED({ count: progress.retryIds.length })
    return "retrying"
  }
  if (progress.mode === "recovery") log("history.expired", { historyId: cursor, recovered: seen.size })
  lease.finish(
    { historyId: progress.historyId, syncedAt: new Date().toISOString(), ...(lease.record.watchExpiresAt ? { watchExpiresAt: lease.record.watchExpiresAt } : {}) },
    seenStored ? [{ key: keys.seen, type: "delete" }] : [],
  )
  return resumable ? "resumed" : "advanced"
}

export interface GmailMailboxSyncResult {
  /**
   * `false` when another sync held the mailbox, or when the sync used its time budget and work remains:
   * a checkpoint, newer history, or a pending notification.
   */
  finished: boolean
}

/**
 * Reads new Inbox messages since the stored history cursor and dispatches them.
 * One process holds the mailbox lock. A notification that arrives during a sync marks it pending,
 * and the lock holder runs once more, so overlapping notifications never read the same history twice.
 */
export async function syncGmailMailbox(sync: GmailMailboxSync): Promise<GmailMailboxSyncResult> {
  const deadline = Date.now() + (sync.deadlineMs ?? syncDeadlineMs)
  const pastDeadline = () => Date.now() >= deadline
  const keyPrefix = sync.state.keyPrefix
  const state = mailboxState(sync.state)
  const keys = mailboxKeys(keyPrefix)
  const notification = typeof sync.notificationHistoryId === "string" ? sync.notificationHistoryId : undefined
  const cacheKey = cursorCacheKey(keyPrefix, sync.mailbox)
  if (notification !== undefined) {
    let known = sync.cursors?.get(cacheKey)
    if (known === undefined) {
      known = (await readMailboxRecord(state, keys, sync.mailbox)).record.historyId
      if (known) sync.cursors?.set(cacheKey, known)
    }
    if (known && !isNewerHistoryId(notification, known)) return { finished: true }
  }
  const acquire = async (clear: boolean) => {
    const { lock, values } = await acquireLockWith(state, keys.lock, syncLockTtlMs, clear ? [{ key: keys.pending, type: "delete" }] : [], [keys.mailbox])
    // SAFETY: Only this sync writes the mailbox key, always with a GmailMailboxRecord.
    return lock ? { lock, stored: { record: (values[0] ?? null) as GmailMailboxRecord | null } } : undefined
  }
  let acquired = await acquire(false)
  let clearPending = false
  if (!acquired) {
    await state.set(keys.pending, true)
    acquired = await acquire(true)
    if (!acquired) {
      if (sync.throwOnDispatchFailure) throw agentDiagnostics.AGENT_GMAIL_SYNC_BUSY()
      return { finished: false }
    }
    clearPending = true
  }
  let unfinished = false
  const failures: unknown[] = []
  let watchFailure: unknown
  for (let first = true; ; first = false) {
    const { lock: heldLock, stored } = acquired
    const previousFailures = failures.length
    let outcome: MailboxSyncOutcome | undefined
    let ownershipLost = false
    const lost = () => {
      ownershipLost = true
      return agentDiagnostics.AGENT_GMAIL_LOCK_LOST({ lock: "mailbox" })
    }
    let legacy = false
    let finishing: { record: GmailMailboxRecord, mutations: readonly AgentStateCacheMutation[] } | undefined
    const recordWrite = (next: GmailMailboxRecord, mutations: readonly AgentStateCacheMutation[]) => {
      const record: GmailMailboxRecord = { ...next, ...(sync.mailbox ? { mailbox: sync.mailbox } : {}) }
      const compatibility: AgentStateCacheMutation[] = [
        ...(legacy ? [{ key: keys.legacyProgress, type: "delete" as const }] : []),
        ...(record.historyId ? [{ key: keys.legacyCursor, type: "set" as const, value: record.historyId }] : []),
      ]
      return { mutations: [{ key: keys.mailbox, type: "set" as const, value: record }, ...compatibility, ...mutations], record }
    }
    const written = (record: GmailMailboxRecord) => {
      legacy = false
      lease.record = record
      if (record.historyId) sync.cursors?.set(cacheKey, record.historyId)
    }
    const lease: MailboxLease = {
      assertOwner: () => { if (ownershipLost) throw lost() },
      keys,
      pastDeadline,
      record: {},
      state,
      write: async (next, mutations = []) => {
        const write = recordWrite(next, [...finishing?.mutations ?? [], ...mutations])
        if (ownershipLost || !await state.mutateWithLock(heldLock, write.mutations)) throw lost()
        finishing = undefined
        written(write.record)
      },
      finish: (next, mutations = []) => {
        finishing = { record: next, mutations: [...finishing?.mutations ?? [], ...mutations] }
        lease.record = next
      },
    }
    let renewalTask = Promise.resolve()
    const timer = setInterval(() => {
      if (pastDeadline()) return
      renewalTask = renewalTask.then(async () => {
        if (ownershipLost || !await state.extendLock(heldLock, syncLockTtlMs)) ownershipLost = true
      }).catch(() => { ownershipLost = true })
    }, syncLockTtlMs / 3)
    let recordRead = false
    let pendingMark: unknown = null
    try {
      const read = await readMailboxRecord(state, keys, sync.mailbox, stored)
      legacy = read.legacy
      lease.record = read.record
      recordRead = true
      if (legacy) await lease.write(lease.record)
      do {
        outcome = await syncMailboxOnce(sync, lease, first && !clearPending ? notification : undefined)
      } while (outcome === "resumed" && !pastDeadline())
      if (outcome === "stopped" || outcome === "resumed") unfinished = true
      if (outcome !== "stopped" && sync.topic && (!lease.record.watchExpiresAt || Date.parse(lease.record.watchExpiresAt) - Date.now() <= watchRenewalMarginMs)) {
        if (finishing) await lease.write(lease.record)
        try {
          const watch = await startGmailWatch(sync.client, sync.topic)
          await lease.write({ ...lease.record, watchExpiresAt: watch.expiration })
          log("watch.renewed", { expiration: watch.expiration })
        }
        catch (error) {
          watchFailure = error
        }
      }
    }
    catch (error) {
      failures.push(error)
    }
    finally {
      const failure = failures.length > previousFailures ? failureText(failures.at(-1)) : outcome === "retrying" ? "Messages failed and will be retried on the next sync." : undefined
      if (failure !== undefined) {
        await (async () => {
          if (!recordRead) {
            const read = await readMailboxRecord(state, keys, sync.mailbox, stored)
            legacy = read.legacy
            lease.record = read.record
          }
          const current = lease.record.health
          await lease.write({ ...finishedRecord(lease.record), health: { error: failure, failingSince: current?.failingSince ?? new Date().toISOString(), failures: (current?.failures ?? 0) + 1 } })
        })().catch((error: unknown) => log("health.failed", { error: failureText(error) }))
      }
      clearInterval(timer)
      await renewalTask
      const final = finishing && !ownershipLost ? recordWrite(finishing.record, finishing.mutations) : undefined
      const released = await releaseLockWith(state, heldLock, final?.mutations ?? [], [keys.pending])
      if (final && released.committed) written(final.record)
      else if (finishing) failures.push(lost())
      pendingMark = released.values[0] ?? null
    }
    if (pendingMark === null) break
    if (pastDeadline()) {
      unfinished = true
      break
    }
    acquired = await acquire(true)
    if (!acquired) break
    clearPending = true
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, "Gmail mailbox synchronization failed while draining pending notifications.")
  if (watchFailure !== undefined) throw watchFailure
  return { finished: !unfinished }
}

async function startGmailWatch(client: GmailClient, topic: string): Promise<{ expiration: string, historyId: string }> {
  const watch = await gmailRequest(client, watchSchema, {
    body: { labelFilterBehavior: "include", labelIds: gmailWatchLabelIds, topicName: topic },
    method: "POST",
    path: "watch",
  })
  return { expiration: new Date(Number(watch.expiration)).toISOString(), historyId: watch.historyId }
}

const historyQuerySchema = v.object({
  ids: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
  labelIds: v.optional(v.array(v.string())),
  query: v.optional(v.string(), "in:inbox"),
})

type GmailHistoryQuery = v.InferOutput<typeof historyQuerySchema>

/** Past Gmail messages from `messages.list`. The cursor is Gmail's `nextPageToken`. */
export function gmailHistoryCollection(
  resolveClient: () => Promise<GmailClient>,
  bodyLimit: number,
): AgentChannelHistoryCollection<GmailMessage> {
  return {
    async page(options) {
      const query = v.parse(historyQuerySchema, options.query)
      const client = await resolveClient()
      if (query.ids) {
        const ids = [...new Set(query.ids)]
        let start = options.cursor === undefined ? 0 : Number(options.cursor)
        if (options.cursor !== undefined && !(Number.isSafeInteger(start) && start > 0 && start < ids.length)) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Invalid Gmail history cursor." })
        while (true) {
          const end = Math.min(ids.length, start + Math.min(Math.max(options.limit ?? 50, 1), 100))
          const items = await getGmailMessages(client, ids.slice(start, end), bodyLimit)
          if (items.length || end === ids.length) return { items, nextCursor: end < ids.length ? String(end) : null }
          start = end
        }
      }
      let cursor = options.cursor
      while (true) {
        let page: { ids: string[], nextPageToken?: string }
        try {
          page = await listGmailMessageIds(client, {
            labelIds: query.labelIds,
            limit: Math.min(Math.max(options.limit ?? 50, 1), 100),
            ...(cursor ? { pageToken: cursor } : {}),
            query: query.query,
          })
        }
        catch (error) {
          if (cursor && gmailErrorStatus(error) === 400) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Invalid Gmail history cursor." })
          throw error
        }
        const items = await getGmailMessages(client, page.ids, bodyLimit)
        if (items.length || !page.nextPageToken) return { items, nextCursor: page.nextPageToken ?? null }
        cursor = page.nextPageToken
      }
    },
    async parseQuery(input: AgentChannelHistoryQuery): Promise<GmailHistoryQuery> {
      const { ids, labelIds } = input
      return v.parse(historyQuerySchema, {
        ...input,
        ...(typeof ids === "string" ? { ids: [ids] } : {}),
        ...(typeof labelIds === "string" ? { labelIds: [labelIds] } : {}),
      })
    },
    querySchema: historyQuerySchema,
  }
}

function labelNeedsUpdate(label: GmailApiLabel, settings: GmailLabelSettings): boolean {
  const colorChanged = settings.color !== undefined
    && (label.color?.textColor.toLowerCase() !== settings.color.textColor || label.color?.backgroundColor.toLowerCase() !== settings.color.backgroundColor)
  return colorChanged
    || (label.labelListVisibility ?? "labelShow") !== (settings.labelListVisibility ?? "labelShow")
    || (label.messageListVisibility ?? "show") !== (settings.messageListVisibility ?? "show")
}

function unmanagedVisibleLabels(labels: readonly GmailApiLabel[], declared: Record<string, GmailLabelSettings>): GmailApiLabel[] {
  const names = Object.keys(declared)
  return labels.filter(label => label.type === "user"
    && !Object.hasOwn(declared, label.name)
    && label.labelListVisibility !== "labelHide"
    && !names.some(name => name.startsWith(`${label.name}/`)))
}

async function planLabels(client: GmailClient, declared: Record<string, GmailLabelSettings>, hideUnmanaged: boolean) {
  const labels = await listLabels(client, true)
  const create: string[] = []
  const update: { id: string, name: string }[] = []
  const current: Record<string, unknown> = Object.create(null)
  for (const [name, settings] of Object.entries(declared)) {
    let label = labels.find(candidate => candidate.name === name)
    if (!label) {
      create.push(name)
      continue
    }
    if (settings.color) label = await gmailRequest(client, labelSchema, { method: "GET", path: `labels/${encodeURIComponent(label.id)}` })
    current[name] = {
      ...(label.color ? { color: label.color } : {}),
      id: label.id,
      ...(label.labelListVisibility ? { labelListVisibility: label.labelListVisibility } : {}),
      ...(label.messageListVisibility ? { messageListVisibility: label.messageListVisibility } : {}),
    }
    if (labelNeedsUpdate(label, settings)) update.push({ id: label.id, name })
  }
  const hide = hideUnmanaged ? unmanagedVisibleLabels(labels, declared).map(label => ({ id: label.id, name: label.name })) : []
  return { create, current, hide, update }
}

export interface GmailSyncProviderOptions {
  client: (fetchImpl: typeof fetch) => GmailClient
  /** Hide user labels that `labels` does not declare from Gmail's label list. Messages keep them. */
  hideUnmanagedLabels?: boolean
  labels: Record<string, GmailLabelSettings>
  /** Gmail mailbox identity, shared even when separate credentials access the account. */
  resourceKey: string
  topic?: string
}

/**
 * Plans and applies Gmail account resources: managed labels and the push watch.
 * Gmail cannot report the current watch, so every plan with a topic renews it.
 */
export function createGmailChannelSyncProvider(options: GmailSyncProviderOptions): AgentChannelSyncProvider {
  const hideUnmanaged = options.hideUnmanagedLabels === true
  return {
    resourceKey: options.resourceKey,
    async apply(_plan, fetchImpl) {
      const client = options.client(fetchImpl)
      const { create, hide, update } = await planLabels(client, options.labels, hideUnmanaged)
      for (const name of create) await createLabel(client, name, options.labels[name])
      for (const { id, name } of update) {
        await client({ body: labelBody(name, options.labels[name]), method: "PATCH", path: `labels/${encodeURIComponent(id)}` })
      }
      for (const { id } of hide) {
        await client({ body: { labelListVisibility: "labelHide" }, method: "PATCH", path: `labels/${encodeURIComponent(id)}` })
      }
      labelCaches.delete(client)
      const watch = options.topic ? await startGmailWatch(client, options.topic) : undefined
      return {
        labels: { created: create, updated: update.map(label => label.name), ...(hideUnmanaged ? { hidden: hide.map(label => label.name) } : {}) },
        ...(watch ? { watch } : {}),
      }
    },
    mode: "account",
    async plan({ fetch: fetchImpl }): Promise<AgentChannelSyncPlan> {
      const { create, current, hide, update } = await planLabels(options.client(fetchImpl), options.labels, hideUnmanaged)
      const changes = [
        ...create.map(name => `Create label "${name}"`),
        ...update.map(label => `Update label "${label.name}"`),
        ...hide.map(label => `Hide unmanaged label "${label.name}" from the label list`),
        ...(options.topic ? [`Start or renew the Gmail watch on ${options.topic}`] : []),
      ]
      return {
        action: changes.length ? "update" : "none",
        changes,
        current: { labels: current },
        desired: {
          labels: options.labels,
          ...(hideUnmanaged ? { unmanagedLabels: "labelHide" } : {}),
          ...(options.topic ? { watch: { labelIds: gmailWatchLabelIds, topicName: options.topic } } : {}),
        },
        ...(options.topic ? { unverifiable: ["watch"] } : {}),
      }
    },
  }
}
