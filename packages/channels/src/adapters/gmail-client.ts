import { isRecord } from "@vite-hub/internal/object"
import { isRuntimeDiagnostic } from "@vite-hub/runtime"
import * as v from "valibot"

import { channelErrors } from "../error-diagnostics.ts"
import { encodeGmailBatchRequest, gmailBatchFullChunkSize, gmailBatchLightChunkSize, gmailBatchUrl, isGmailQuotaError, parseGmailBatchResponse, type GmailBatchExecutor, type GmailBatchPartResponse } from "./gmail-batch.ts"
import { bodyTextFromPart } from "./gmail-body.ts"
import { inspectPayload, parseApiMessage, parseApiThread, parseHistoryList, readMessageHeaders } from "./gmail-parse.ts"
import type { ChannelSyncPlan, ChannelSyncProvider } from "../sync/definition.ts"
import type { GmailApiMessage, GmailParseResult } from "./gmail-parse.ts"

export { readGmailPush, verifyGoogleOidcToken } from "./gmail-oidc.ts"
export type { GmailPushResult, GoogleOidcExpectation } from "./gmail-oidc.ts"

const gmailApiBaseUrl = "https://gmail.googleapis.com/gmail/v1/users/me/"
const googleTokenUrl = "https://oauth2.googleapis.com/token"
const requestTimeoutMs = 30_000
const labelCacheMs = 5 * 60_000
const messageFetchConcurrency = 5
export const gmailDefaultBodyLimit = 10_000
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

/** The `fetch` of a Connection client that holds the Google grant. */
export interface GmailConnectionFetch {
  fetch: (input: string, init: { body?: string, headers?: Record<string, string>, method: string, signal: AbortSignal }) => Promise<Response>
}

/** Whether `error` is a failed Gmail request through a Connection. */
export function isGmailConnectionError(error: unknown): boolean {
  return channelErrors.CHANNEL_GMAIL_CONNECTION_FAILED.is(error)
}

function gmailRequestError(request: string, status: number, reason?: string) {
  return Object.assign(channelErrors.CHANNEL_GMAIL_REQUEST_FAILED({ reason, request, status }), { status })
}

function gmailOAuthRefreshError(cause: unknown) {
  if (isRuntimeDiagnostic(cause) && cause.code === "CHANNEL_GMAIL_OAUTH_REFRESH_FAILED") return cause
  const status = gmailErrorStatus(cause) ?? 0
  return Object.assign(channelErrors.CHANNEL_GMAIL_OAUTH_REFRESH_FAILED({ cause, detail: cause instanceof Error ? cause.message : String(cause), status }), { status })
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
  const raw = isRecord(value) && typeof value.unseal === "function" ? value.unseal() : value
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

const gmailMessageFields = "id,threadId,labelIds,snippet,internalDate,payload"
const gmailThreadFields = "id,messages(id,threadId,labelIds,snippet,internalDate,payload)"
const gmailHistoryFields = "history(messagesAdded(message(id,labelIds))),historyId,nextPageToken"
const gmailHistoryMaxResults = 500

const attachmentDataSchema = v.object({ data: v.string() })
const minimalMessageSchema = v.object({ labelIds: v.optional(v.array(v.string())) })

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
const tokenSchema = v.object({ access_token: v.string(), expires_in: v.optional(v.number()) })

type GmailApiLabel = v.InferOutput<typeof labelSchema>

/** Gmail label color. Both values must come from Gmail's label palette, `gmailLabelPalette`. */
export interface GmailLabelColor {
  backgroundColor: string
  textColor: string
}

/** Colors that Gmail accepts for label text and background. Gmail rejects other values with HTTP 400. */
export const gmailLabelPalette: readonly string[] = [
  "#000000", "#434343", "#666666", "#999999", "#cccccc", "#efefef", "#f3f3f3", "#ffffff", "#fb4c2f", "#ffad47", "#fad165", "#16a766", "#43d692", "#4a86e8", "#a479e2", "#f691b3", "#f6c5be", "#ffe6c7", "#fef1d1", "#b9e4d0", "#c6f3de", "#c9daf8", "#e4d7f5", "#fcdee8", "#efa093", "#ffd6a2",
  "#fce8b3", "#89d3b2", "#a0eac9", "#a4c2f4", "#d0bcf1", "#fbc8d9", "#e66550", "#ffbc6b", "#fcda83", "#44b984", "#68dfa9", "#6d9eeb", "#b694e8", "#f7a7c0", "#cc3a21", "#eaa041", "#f2c960", "#149e60", "#3dc789", "#3c78d8", "#8e63ce", "#e07798", "#ac2b16", "#cf8933", "#d5ae49", "#0b804b",
  "#2a9c68", "#285bac", "#653e9b", "#b65775", "#822111", "#a46a21", "#aa8831", "#076239", "#1a764d", "#1c4587", "#41236d", "#83334c", "#464646", "#e7e7e7", "#0d3472", "#b6cff5", "#0d3b44", "#98d7e4", "#3d188e", "#e3d7ff", "#711a36", "#fbd3e0", "#8a1c0a", "#f2b2a8", "#7a2e0b", "#ffc8af",
  "#7a4706", "#ffdeb5", "#594c05", "#fbe983", "#684e07", "#fdedc1", "#0b4f30", "#b3efd3", "#04502e", "#a2dcc1", "#c2c2c2", "#4986e7", "#2da2bb", "#b99aff", "#994a64", "#f691b2", "#ff7537", "#ffad46", "#662e37", "#ebdbde", "#cca6ac", "#094228", "#42d692", "#16a765",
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
  if (!isRecord(color)) return `label "${name}" color must be { textColor, backgroundColor }.`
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

export function gmailErrorStatus(error: unknown): number | undefined {
  return isRecord(error) && typeof error.status === "number" ? error.status : undefined
}

function withTimeout(): AbortSignal {
  return AbortSignal.timeout(requestTimeoutMs)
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
  if (!isRecord(body)) return
  if (typeof body.error_description === "string") return body.error_description
  if (typeof body.error === "string") return body.error
  if (isRecord(body.error) && typeof body.error.message === "string") return body.error.message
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
    throw Object.assign(channelErrors.CHANNEL_GMAIL_OAUTH_REFRESH_FAILED({ detail: reason, status: response.status }), { status: response.status })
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

const batchFallbackHttpStatuses = new Set([404, 405, 501])
const batchFallbackConnectionCodes = new Set(["CONNECTIONS_APPROVAL_REQUIRED", "CONNECTIONS_DENIED", "CONNECTIONS_ORIGIN_NOT_ALLOWED"])
const clientBatchExecutors = new WeakMap<GmailClient, GmailBatchExecutor>()

async function parseBatchHttpResponse(response: Response, expectedCount: number): Promise<{ fallback: true } | { fallback: false, parts: GmailBatchPartResponse[] }> {
  if (!response.ok) {
    if (batchFallbackHttpStatuses.has(response.status)) return { fallback: true }
    const body = await responseJson(response)
    if (response.status === 403 && !isGmailQuotaError(body)) return { fallback: true }
    throw gmailRequestError("Gmail POST batch", response.status, googleErrorMessage(body))
  }
  const text = await response.text()
  const parts = parseGmailBatchResponse(text, response.headers.get("content-type"), expectedCount)
  if (!parts) {
    throw channelErrors.CHANNEL_GMAIL_RESPONSE_INVALID({ issues: "Invalid multipart batch response", request: "POST batch" })
  }
  return { fallback: false, parts }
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
  clientBatchExecutors.set(client, async (requests) => {
    const encoded = encodeGmailBatchRequest(requests, requestUrl)
    const send = async (refresh: boolean) => await fetchImpl(gmailBatchUrl, {
      body: encoded.body,
      headers: {
        authorization: `Bearer ${await accessToken(credentials, fetchImpl, cacheKey, refresh)}`,
        "content-type": encoded.contentType,
      },
      method: "POST",
      signal: withTimeout(),
    })
    const response = await send(false)
    if (response.status !== 401) {
      const batch = await parseBatchHttpResponse(response, requests.length)
      if (batch.fallback || !batch.parts.some(part => part.status === 401)) return batch
    }
    return await parseBatchHttpResponse(await send(true), requests.length)
  })
  if (fetchImpl === globalThis.fetch) oauthClients.set(cacheKey, client)
  return client
}

/** Resolves the Gmail client from Channel options or the OAuth settings. */
export function gmailClientFromSettings(settings: GmailSettings, fetchImpl?: typeof fetch): GmailClient {
  const { clientId, clientSecret, refreshToken } = settings
  if (!clientId || !clientSecret || !refreshToken) {
    const missing = (["clientId", "clientSecret", "refreshToken"] as const).filter(key => !settings[key]).map(key => gmailEnvNames[key])
    throw channelErrors.CHANNEL_GMAIL_CREDENTIALS_MISSING({ missing: missing.join(", ") })
  }
  return createGmailOAuthClient({ clientId, clientSecret, refreshToken }, fetchImpl)
}

const connectionErrorStatus: ReadonlyMap<string, number> = new Map([
  ["CONNECTIONS_APPROVAL_REQUIRED", 403],
  ["CONNECTIONS_DENIED", 403],
  ["CONNECTIONS_NEEDS_RECONNECT", 401],
  ["CONNECTIONS_NOT_CONNECTED", 401],
  ["CONNECTIONS_ORIGIN_NOT_ALLOWED", 403],
])

const connectionErrorSchema = v.object({ code: v.pipe(v.string(), v.startsWith("CONNECTIONS_")), message: v.string() })

const clientLabelCacheKeys = new WeakMap<GmailClient, object>()

function labelCacheKey(client: GmailClient): object {
  return clientLabelCacheKeys.get(client) ?? client
}

/**
 * Gmail client that calls Gmail REST through a Connection, which holds the Google grant and checks the access of the
 * Agent. A Connection error becomes `CHANNEL_GMAIL_CONNECTION_FAILED` with the HTTP status it stands for, and a Gmail error
 * answer becomes `CHANNEL_GMAIL_REQUEST_FAILED`, as with the OAuth client.
 */
export function createGmailConnectionClient(connection: GmailConnectionFetch, name: string, options?: { labelCacheKey?: object }): GmailClient {
  const send = async (request: GmailRequest) => {
    const label = `Gmail ${request.method} ${request.path.split("?")[0]}`
    try {
      return await connection.fetch(requestUrl(request), {
        ...(request.body ? { body: JSON.stringify(request.body), headers: { "content-type": "application/json" } } : {}),
        method: request.method,
        signal: withTimeout(),
      })
    }
    catch (error) {
      const parsed = v.safeParse(connectionErrorSchema, error)
      if (!parsed.success) throw error
      const status = connectionErrorStatus.get(parsed.output.code) ?? 503
      throw Object.assign(channelErrors.CHANNEL_GMAIL_CONNECTION_FAILED({ cause: error, connection: name, detail: parsed.output.message, request: label }), { status })
    }
  }
  const client: GmailClient = async (request) => {
    const response = await send(request)
    const label = `Gmail ${request.method} ${request.path.split("?")[0]}`
    const body = await responseJson(response)
    if (!response.ok) throw gmailRequestError(label, response.status, googleErrorMessage(body))
    return body
  }
  if (options?.labelCacheKey) clientLabelCacheKeys.set(client, options.labelCacheKey)
  clientBatchExecutors.set(client, async (requests) => {
    const encoded = encodeGmailBatchRequest(requests, requestUrl)
    let response: Response
    try {
      response = await connection.fetch(gmailBatchUrl, {
        body: encoded.body,
        headers: { "content-type": encoded.contentType },
        method: "POST",
        signal: withTimeout(),
      })
    }
    catch (error) {
      const parsed = v.safeParse(connectionErrorSchema, error)
      if (!parsed.success) throw error
      if (batchFallbackConnectionCodes.has(parsed.output.code)) return { fallback: true }
      const status = connectionErrorStatus.get(parsed.output.code) ?? 503
      throw Object.assign(channelErrors.CHANNEL_GMAIL_CONNECTION_FAILED({ cause: error, connection: name, detail: parsed.output.message, request: "Gmail POST batch" }), { status })
    }
    const batch = await parseBatchHttpResponse(response, requests.length)
    if (batch.fallback) return batch
    const unauthorized = batch.parts.flatMap((part, index) => part.status === 401 ? [index] : [])
    await mapInBatches(unauthorized, async (index) => {
      const retry = await send(requests[index]!)
      batch.parts[index] = { body: await responseJson(retry), ok: retry.ok, status: retry.status }
    })
    return batch
  })
  return client
}

async function gmailRequest<TSchema extends v.GenericSchema>(client: GmailClient, schema: TSchema, request: GmailRequest): Promise<v.InferOutput<TSchema>> {
  const body = await client(request)
  const parsed = v.safeParse(schema, body)
  if (!parsed.success) {
    throw channelErrors.CHANNEL_GMAIL_RESPONSE_INVALID({ issues: v.summarize(parsed.issues), request: `${request.method} ${request.path}` })
  }
  return parsed.output
}

async function gmailParsedRequest<T>(client: GmailClient, parse: (value: unknown) => GmailParseResult<T>, request: GmailRequest): Promise<T> {
  const body = await client(request)
  const parsed = parse(body)
  if (!parsed.ok) {
    throw channelErrors.CHANNEL_GMAIL_RESPONSE_INVALID({ issues: parsed.issue, request: `${request.method} ${request.path}` })
  }
  return parsed.value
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

async function toGmailMessage(client: GmailClient, message: GmailApiMessage, bodyLimit: number): Promise<GmailMessage> {
  const { attachments, bodyPart } = inspectPayload(message.payload)
  let bodyData = bodyPart?.body?.data
  if (!bodyData && bodyPart?.body?.attachmentId) {
    const attachment = await gmailRequest(client, attachmentDataSchema, { method: "GET", path: `messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(bodyPart.body.attachmentId)}` })
    bodyData = attachment.data
  }
  const { cc, date, from, headers, subject, to } = readMessageHeaders(message.payload)
  return {
    attachments,
    body: bodyTextFromPart(bodyPart, bodyData, bodyLimit),
    cc: splitAddresses(cc),
    date: messageDate(message.internalDate, date),
    from,
    headers,
    id: message.id,
    labelIds: message.labelIds ? message.labelIds.slice() : [],
    snippet: message.snippet ?? "",
    subject,
    threadId: message.threadId,
    to: splitAddresses(to),
  }
}

async function optionalGmailRequest<TSchema extends v.GenericSchema>(client: GmailClient, schema: TSchema, request: GmailRequest): Promise<v.InferOutput<TSchema> | undefined> {
  try {
    return await gmailRequest(client, schema, request)
  }
  catch (error) {
    if (gmailErrorStatus(error) === 404) return undefined
    throw error
  }
}

async function optionalGmailParsedRequest<T>(client: GmailClient, parse: (value: unknown) => GmailParseResult<T>, request: GmailRequest): Promise<T | undefined> {
  try {
    return await gmailParsedRequest(client, parse, request)
  }
  catch (error) {
    if (gmailErrorStatus(error) === 404) return undefined
    throw error
  }
}

async function mapInBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const result: R[] = []
  for (let start = 0; start < items.length; start += messageFetchConcurrency) {
    result.push(...await Promise.all(items.slice(start, start + messageFetchConcurrency).map(run)))
  }
  return result
}

/** Reads one message. Returns `undefined` when Gmail no longer has it. */
export async function getGmailMessage(client: GmailClient, id: string, bodyLimit: number): Promise<GmailMessage | undefined> {
  const message = await optionalGmailParsedRequest(client, parseApiMessage, {
    method: "GET",
    path: `messages/${encodeURIComponent(id)}`,
    query: { fields: gmailMessageFields, format: "full" },
  })
  return message ? await toGmailMessage(client, message, bodyLimit) : undefined
}

export async function getGmailInboxMessage(client: GmailClient, id: string, bodyLimit: number): Promise<GmailMessage | undefined> {
  const metadata = await optionalGmailRequest(client, minimalMessageSchema, {
    method: "GET",
    path: `messages/${encodeURIComponent(id)}`,
    query: { fields: "labelIds", format: "minimal" },
  })
  return metadata?.labelIds?.includes("INBOX") ? await getGmailMessage(client, id, bodyLimit) : undefined
}

async function settledCall<T>(run: () => Promise<T>): Promise<PromiseSettledResult<T>> {
  try { return { status: "fulfilled", value: await run() } }
  catch (reason) { return { reason, status: "rejected" } }
}

async function runGmailBatchSettled<TItem, TResult>(
  client: GmailClient,
  items: readonly TItem[],
  chunkSize: number,
  buildRequest: (item: TItem) => GmailRequest,
  fetchOne: (item: TItem) => Promise<TResult>,
  handleParts: (parts: readonly GmailBatchPartResponse[], requests: readonly GmailRequest[], chunk: readonly TItem[]) => Promise<Array<PromiseSettledResult<TResult>>>,
): Promise<Array<PromiseSettledResult<TResult>>> {
  if (!items.length) return []
  const runOne = (item: TItem) => settledCall(() => fetchOne(item))
  const executor = clientBatchExecutors.get(client)
  if (!executor || items.length === 1) return await mapInBatches(items, runOne)
  const settled: Array<PromiseSettledResult<TResult>> = []
  for (let start = 0; start < items.length; start += chunkSize) {
    const chunk = items.slice(start, start + chunkSize)
    if (chunk.length === 1) { settled.push(await runOne(chunk[0]!)); continue }
    const requests = chunk.map(buildRequest)
    const batch = await executor(requests)
    if (batch.fallback) { settled.push(...await mapInBatches(items.slice(start), runOne)); break }
    settled.push(...await handleParts(batch.parts, requests, chunk))
  }
  return settled
}

function batchPartFailure(part: GmailBatchPartResponse, req: GmailRequest): PromiseSettledResult<undefined> {
  return part.status === 404
    ? { status: "fulfilled", value: undefined }
    : { reason: gmailRequestError(`Gmail ${req.method} ${req.path.split("?")[0]}`, part.status, googleErrorMessage(part.body)), status: "rejected" }
}

export async function getGmailMessageLabelsSettled(client: GmailClient, ids: readonly string[]): Promise<Array<PromiseSettledResult<string[] | undefined>>> {
  const toRequest = (id: string): GmailRequest => ({ method: "GET", path: `messages/${encodeURIComponent(id)}`, query: { fields: "labelIds", format: "minimal" } })
  return await runGmailBatchSettled(
    client, ids, gmailBatchLightChunkSize, toRequest,
    async id => {
      const metadata = await optionalGmailRequest(client, minimalMessageSchema, toRequest(id))
      return metadata ? (metadata.labelIds ?? []) : undefined
    },
    async (parts, requests) => parts.map((part, index) => {
      const req = requests[index]!
      if (!part.ok) return batchPartFailure(part, req)
      const parsed = v.safeParse(minimalMessageSchema, part.body)
      return parsed.success
        ? { status: "fulfilled", value: parsed.output.labelIds ?? [] }
        : { reason: channelErrors.CHANNEL_GMAIL_RESPONSE_INVALID({ issues: v.summarize(parsed.issues), request: `${req.method} ${req.path}` }), status: "rejected" }
    }),
  )
}

export async function getGmailMessagesSettled(client: GmailClient, ids: readonly string[], bodyLimit: number): Promise<Array<PromiseSettledResult<GmailMessage | undefined>>> {
  return await runGmailBatchSettled(
    client, ids, gmailBatchFullChunkSize,
    id => ({ method: "GET", path: `messages/${encodeURIComponent(id)}`, query: { fields: gmailMessageFields, format: "full" } }),
    id => getGmailMessage(client, id, bodyLimit),
    async (parts, requests) => {
      const slots = Array.from<PromiseSettledResult<GmailMessage | undefined> | undefined>({ length: parts.length })
      const toConvert: { index: number, message: GmailApiMessage }[] = []
      for (let index = 0; index < parts.length; index++) {
        const part = parts[index]!
        const req = requests[index]!
        if (!part.ok) { slots[index] = batchPartFailure(part, req); continue }
        const parsed = parseApiMessage(part.body)
        if (!parsed.ok) { slots[index] = { reason: channelErrors.CHANNEL_GMAIL_RESPONSE_INVALID({ issues: parsed.issue, request: `${req.method} ${req.path}` }), status: "rejected" }; continue }
        toConvert.push({ index, message: parsed.value })
      }
      const converted = await mapInBatches(toConvert, async ({ index, message }) => ({ index, result: await settledCall(() => toGmailMessage(client, message, bodyLimit)) }))
      for (const { index, result } of converted) slots[index] = result
      return slots.map(slot => slot!)
    },
  )
}

export async function getGmailMessages(client: GmailClient, ids: readonly string[], bodyLimit: number): Promise<GmailMessage[]> {
  const messages: GmailMessage[] = []
  for (let start = 0; start < ids.length; start += gmailBatchFullChunkSize) {
    for (const entry of await getGmailMessagesSettled(client, ids.slice(start, start + gmailBatchFullChunkSize), bodyLimit)) {
      if (entry.status === "rejected") throw entry.reason
      if (entry.value) messages.push(entry.value)
    }
  }
  return messages
}

export async function getGmailThread(client: GmailClient, threadId: string, bodyLimit: number): Promise<GmailMessage[]> {
  const thread = await gmailParsedRequest(client, parseApiThread, {
    method: "GET",
    path: `threads/${encodeURIComponent(threadId)}`,
    query: { fields: gmailThreadFields, format: "full" },
  })
  return await mapInBatches(thread.messages || [], message => toGmailMessage(client, message, bodyLimit))
}

const labelCaches = new WeakMap<object, { fetchedAt: number, labels: GmailApiLabel[] }>()
const labelFetches = new WeakMap<object, Promise<GmailApiLabel[]>>()
const gmailSystemLabelIds = new Set([
  "INBOX", "UNREAD", "STARRED", "TRASH", "SPAM", "SENT", "DRAFT", "IMPORTANT", "CHAT",
  "CATEGORY_PERSONAL", "CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS",
])

async function listLabels(client: GmailClient, refresh = false): Promise<GmailApiLabel[]> {
  const cacheKey = labelCacheKey(client)
  const cached = labelCaches.get(cacheKey)
  if (cached && !refresh && Date.now() - cached.fetchedAt < labelCacheMs) return cached.labels
  if (!refresh) {
    const pending = labelFetches.get(cacheKey)
    if (pending) return await pending
  }
  const fetchPromise = (async () => {
    const labels = (await gmailRequest(client, labelListSchema, { method: "GET", path: "labels" })).labels || []
    labelCaches.set(cacheKey, { fetchedAt: Date.now(), labels })
    return labels
  })()
  labelFetches.set(cacheKey, fetchPromise)
  try {
    return await fetchPromise
  }
  finally {
    if (labelFetches.get(cacheKey) === fetchPromise) labelFetches.delete(cacheKey)
  }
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
    const cacheKey = labelCacheKey(client)
    labelCaches.delete(cacheKey)
    labelFetches.delete(cacheKey)
    return label
  }
  catch (error) {
    if (gmailErrorStatus(error) !== 409) throw error
    const existing = (await listLabels(client, true)).find(label => label.name === name)
    if (!existing) throw error
    return existing
  }
}

async function gmailLabelIds(client: GmailClient, names: readonly string[], declared: Record<string, GmailLabelSettings>, skipMissing = false): Promise<string[]> {
  const ids: string[] = []
  let refreshed = false
  for (const name of names) {
    if (gmailSystemLabelIds.has(name)) {
      ids.push(name)
      continue
    }
    const find = (labels: GmailApiLabel[]) => labels.find(label => label.name === name) ?? labels.find(label => label.id === name)
    let label = find(await listLabels(client))
    if (!label && !refreshed) {
      refreshed = true
      label = find(await listLabels(client, true))
    }
    if (!label && skipMissing) continue
    if (!label && Object.hasOwn(declared, name)) label = await createLabel(client, name, declared[name])
    if (!label) {
      throw channelErrors.CHANNEL_GMAIL_LABEL_MISSING({ name })
    }
    ids.push(label.id)
  }
  return ids
}

export interface GmailModifyInput {
  /** Skip changes already reflected in this message snapshot. */
  currentLabelIds?: readonly string[]
  addLabels?: readonly string[]
  removeLabels?: readonly string[]
}

const gmailModifyLabelLimit = 100

export async function modifyGmailMessage(client: GmailClient, id: string, input: GmailModifyInput, declared: Record<string, GmailLabelSettings>): Promise<void> {
  const [add, remove] = await Promise.all([
    gmailLabelIds(client, input.addLabels || [], declared),
    gmailLabelIds(client, input.removeLabels || [], declared, input.currentLabelIds !== undefined),
  ])
  const current = input.currentLabelIds && new Set(input.currentLabelIds)
  const addLabelIds = current ? add.filter(id => !current.has(id)) : add
  const removeLabelIds = current ? remove.filter(id => current.has(id)) : remove
  for (let start = 0; start < Math.max(addLabelIds.length, removeLabelIds.length); start += gmailModifyLabelLimit) {
    const body = { addLabelIds: addLabelIds.slice(start, start + gmailModifyLabelLimit), removeLabelIds: removeLabelIds.slice(start, start + gmailModifyLabelLimit) }
    await client({ body, method: "POST", path: `messages/${encodeURIComponent(id)}/modify` })
  }
}

export async function trashGmailMessage(client: GmailClient, id: string): Promise<void> {
  await client({ method: "POST", path: `messages/${encodeURIComponent(id)}/trash` })
}

export async function listGmailMessageIds(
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

/** One page of `messageAdded` history since `startHistoryId`. `inboxIds` are the added messages whose history entry already lists `INBOX`. */
export async function listGmailHistory(client: GmailClient, options: { pageToken?: string, startHistoryId?: string }): Promise<{ historyId: string, ids: string[], inboxIds: string[], nextPageToken?: string }> {
  const page = await gmailParsedRequest(client, parseHistoryList, {
    method: "GET",
    path: "history",
    query: {
      fields: gmailHistoryFields,
      historyTypes: ["messageAdded"],
      maxResults: gmailHistoryMaxResults,
      pageToken: options.pageToken,
      startHistoryId: options.startHistoryId,
    },
  })
  const ids: string[] = []
  const inboxIds: string[] = []
  const history = page.history
  if (history) {
    for (let index = 0; index < history.length; index++) {
      const added = history[index]!.messagesAdded
      if (!added) continue
      for (let addedIndex = 0; addedIndex < added.length; addedIndex++) {
        const { message } = added[addedIndex]!
        ids.push(message.id)
        if (message.labelIds?.includes("INBOX")) inboxIds.push(message.id)
      }
    }
  }
  return {
    historyId: page.historyId,
    ids,
    inboxIds,
    ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}),
  }
}

export async function gmailMailboxAddress(client: GmailClient): Promise<string> {
  return (await gmailMailboxProfile(client)).emailAddress
}

/** The address and current history ID of the mailbox. */
export async function gmailMailboxProfile(client: GmailClient): Promise<{ emailAddress: string, historyId: string }> {
  return await gmailRequest(client, profileSchema, { method: "GET", path: "profile" })
}

/** The current history ID of the mailbox. A poll starts the cursor at it, like the first push. */
export async function gmailMailboxHistoryId(client: GmailClient): Promise<string> {
  return (await gmailMailboxProfile(client)).historyId
}

export async function startGmailWatch(client: GmailClient, topic: string): Promise<{ expiration: string, historyId: string }> {
  const watch = await gmailRequest(client, watchSchema, {
    body: { labelFilterBehavior: "include", labelIds: gmailWatchLabelIds, topicName: topic },
    method: "POST",
    path: "watch",
  })
  return { expiration: new Date(Number(watch.expiration)).toISOString(), historyId: watch.historyId }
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

async function fetchDetailedLabels(client: GmailClient, coloredEntries: readonly { id: string, name: string }[]): Promise<Array<readonly [string, GmailApiLabel]>> {
  const results = await runGmailBatchSettled(
    client, coloredEntries, gmailBatchLightChunkSize,
    ({ id }) => ({ method: "GET", path: `labels/${encodeURIComponent(id)}` }),
    async ({ id, name }) => [name, await gmailRequest(client, labelSchema, { method: "GET", path: `labels/${encodeURIComponent(id)}` })] as const,
    async (parts, requests, chunk) => parts.map((part, index) => {
      const req = requests[index]!
      if (!part.ok) return { reason: gmailRequestError(`Gmail ${req.method} ${req.path.split("?")[0]}`, part.status, googleErrorMessage(part.body)), status: "rejected" }
      const parsed = v.safeParse(labelSchema, part.body)
      return parsed.success
        ? { status: "fulfilled", value: [chunk[index]!.name, parsed.output] as const }
        : { reason: channelErrors.CHANNEL_GMAIL_RESPONSE_INVALID({ issues: v.summarize(parsed.issues), request: `${req.method} ${req.path}` }), status: "rejected" }
    }),
  )
  return results.map((result) => {
    if (result.status === "rejected") throw result.reason
    return result.value
  })
}

async function planLabels(client: GmailClient, declared: Record<string, GmailLabelSettings>, hideUnmanaged: boolean) {
  const labels = await listLabels(client, true)
  const labelsByName = new Map(labels.map(label => [label.name, label]))
  const entries = Object.entries(declared)
  const coloredEntries: { id: string, name: string }[] = []
  for (const [name, settings] of entries) {
    const label = labelsByName.get(name)
    if (label && settings.color) coloredEntries.push({ id: label.id, name })
  }
  const fetchedColored = await fetchDetailedLabels(client, coloredEntries)
  const detailedByName = new Map(fetchedColored)
  const create: string[] = []
  const update: { id: string, name: string }[] = []
  const current: Record<string, unknown> = Object.create(null)
  for (const [name, settings] of entries) {
    const label = detailedByName.get(name) ?? labelsByName.get(name)
    if (!label) {
      create.push(name)
      continue
    }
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
export function createGmailChannelSyncProvider(options: GmailSyncProviderOptions): ChannelSyncProvider {
  const hideUnmanaged = options.hideUnmanagedLabels === true
  const plannedLabels = new WeakMap<ChannelSyncPlan, { create: string[], hide: { id: string, name: string }[], update: { id: string, name: string }[] }>()
  return {
    resourceKey: options.resourceKey,
    async apply(plan, fetchImpl) {
      const client = options.client(fetchImpl)
      const cached = plannedLabels.get(plan)
      if (cached) plannedLabels.delete(plan)
      const { create, hide, update } = cached ?? await planLabels(client, options.labels, hideUnmanaged)
      const settings = new Map(Object.entries(options.labels))
      for (const name of create) await createLabel(client, name, settings.get(name))
      for (const { id, name } of update) {
        await client({ body: labelBody(name, settings.get(name)), method: "PATCH", path: `labels/${encodeURIComponent(id)}` })
      }
      for (const { id } of hide) {
        await client({ body: { labelListVisibility: "labelHide" }, method: "PATCH", path: `labels/${encodeURIComponent(id)}` })
      }
      const cacheKey = labelCacheKey(client)
      labelCaches.delete(cacheKey)
      labelFetches.delete(cacheKey)
      const watch = options.topic ? await startGmailWatch(client, options.topic) : undefined
      return {
        labels: { created: create, updated: update.map(label => label.name), ...(hideUnmanaged ? { hidden: hide.map(label => label.name) } : {}) },
        ...(watch ? { watch } : {}),
      }
    },
    mode: "account",
    async plan({ fetch: fetchImpl }): Promise<ChannelSyncPlan> {
      const { create, current, hide, update } = await planLabels(options.client(fetchImpl), options.labels, hideUnmanaged)
      const changes = [
        ...create.map(name => `Create label "${name}"`),
        ...update.map(label => `Update label "${label.name}"`),
        ...hide.map(label => `Hide unmanaged label "${label.name}" from the label list`),
        ...(options.topic ? [`Start or renew the Gmail watch on ${options.topic}`] : []),
      ]
      const plan: ChannelSyncPlan = {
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
      plannedLabels.set(plan, { create, hide, update })
      return plan
    },
  }
}
