import { createClient, operationRpcPath } from "@vite-hub/internal/operation-rpc"
import { Diagnostic } from "nostics"

import { consoleRpcHeader } from "../rpc"
import { consoleProject, projectFetch, projectUrl } from "./project"

import { consoleDiagnostic, consoleDiagnosticAction, consoleStatusDiagnosticCode, isConsoleDiagnosticCode, type ConsoleDiagnosticData } from "../diagnostics"
import { consoleBootErrorDiagnostics } from "../../../console-client-diagnostics.ts"

import type { Failure, OperationRegistry } from "@vite-hub/internal/operations"

const consoleApiMarker = "/_vitehub/api/"

function decodeConsoleId(value: string): string {
  try {
    return decodeURIComponent(value)
  }
  catch {
    throw new ConsoleRequestError(400, "Malformed invocation id.")
  }
}

/** The diagnostic fields of a failed Console response. All are optional because the body is untrusted. */
export interface ConsoleErrorFields {
  code?: string
  docs?: string
  fix?: string
  message?: string
}

/**
 * A failed Console or management response. `code` is the server code, or the Console code of the status when the
 * response has none. `fix` and `docs` come from the server, or from the Console catalog for a Console code.
 */
export class ConsoleRequestError extends Diagnostic {
  readonly status: number
  /** Stable failure code of an owner action, such as `CONTENT_INVALID` or `WORKSPACE_CONFLICT`. */
  readonly failureCode?: string
  /** JSON details of an owner action failure, such as per-field issues. */
  readonly details?: Record<string, unknown>

  /**
   * `fields` is the diagnostic body, or only its message. `failure` carries the code and JSON details of an owner
   * action failure, which forms read to show field issues and conflicts.
   */
  constructor(status: number, fields: ConsoleErrorFields | string = {}, failure: { code?: string, details?: Record<string, unknown> } = {}) {
    const body: ConsoleErrorFields = fields instanceof Object ? fields : { message: fields }
    const code = body.code || failure.code || consoleStatusDiagnosticCode(status)
    const known = isConsoleDiagnosticCode(code) ? consoleDiagnostic(code, body.message) : undefined
    super({
      code,
      docs: body.docs || known?.docs,
      fix: body.fix || known?.fix,
      why: body.message?.trim() || known?.message || `Console request failed with status ${status}.`,
    }, ConsoleRequestError)
    this.name = "ConsoleRequestError"
    this.status = status
    if (failure.code !== undefined) this.failureCode = failure.code
    if (failure.details !== undefined) this.details = failure.details
  }
}

/** Whether the project refused a Console request with `401`, such as a signature that it does not accept. */
export function isConsoleSignInRequired(error: unknown): boolean {
  return error instanceof ConsoleRequestError && error.status === 401
}

const textField = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.slice(0, 1_000) : undefined

/** Read the diagnostic fields of an untrusted error body. Accepts `{ code, message }` and `{ error: { code, message } }`. */
export function consoleErrorFields(value: unknown): ConsoleErrorFields {
  const body = record(value)
  const authRefusal = record(body?.data)?.code
  if (body?.code === undefined && (authRefusal === "SIGNED_OUT" || authRefusal === "FORBIDDEN")) return {}
  const nested = record(body?.failure) ?? record(body?.error)
  const source = nested ?? body
  const docs = textField(source?.docs)
  return {
    code: textField(source?.code),
    docs: docs?.startsWith("https://") ? docs : undefined,
    fix: textField(source?.fix),
    message: textField(source?.why) ?? textField(source?.message),
  }
}

function consoleFailureFields(value: unknown): { code?: string, details?: Record<string, unknown> } {
  const envelope = record(value)
  const body = record(envelope?.failure) ?? envelope
  return {
    code: typeof body?.code === "string" ? body.code : undefined,
    details: record(body?.details),
  }
}

/**
 * The `ConsoleRequestError` of a failed whocalls call. An error `answer` gives its status and fields, also when a Console
 * route refused the call before an operation ran and answered `{ ok: false, code, message }`, which has no `failure`.
 */
export async function consoleFailureError(failure: Failure, answer: Response | undefined): Promise<ConsoleRequestError> {
  if (answer && !answer.ok) return await consoleResponseError(answer)
  return new ConsoleRequestError(failure.status ?? 502, consoleErrorFields(failure), consoleFailureFields(failure))
}

/** Read a failed response into a `ConsoleRequestError`. A short plain-text body, such as one from host middleware, becomes the why. */
export async function consoleResponseError(response: Response, fallback: ConsoleErrorFields = {}): Promise<ConsoleRequestError> {
  const text = await response.text().catch(() => "")
  let fields: ConsoleErrorFields = {}
  let failure: ReturnType<typeof consoleFailureFields> = {}
  try {
    const body: unknown = JSON.parse(text)
    fields = consoleErrorFields(body)
    failure = consoleFailureFields(body)
  }
  catch {
    const plain = response.headers.get("content-type")?.startsWith("text/plain") ? text.trim() : ""
    if (plain && plain.length <= 300) fields = { message: plain }
  }
  return new ConsoleRequestError(response.ok ? 502 : response.status, {
    code: fields.code ?? fallback.code,
    docs: fields.docs ?? fallback.docs,
    fix: fields.fix ?? fallback.fix,
    message: fields.message ?? fallback.message,
  }, failure)
}

interface ConsoleRoute {
  booleans?: Record<string, string>
  lists?: string[]
  numbers?: string[]
  operation: string
  strings?: string[]
}

const consoleRoutes: Record<string, ConsoleRoute> = {
  "agents": { operation: "agents.list" },
  "blob": { booleans: { folded: "true", showVitehub: "true" }, numbers: ["limit"], operation: "blob.list", strings: ["cursor", "prefix", "store"] },
  "channels": { operation: "channels.list" },
  "channels/conversation": { numbers: ["limit"], operation: "channels.conversation", strings: ["agent", "channel", "cursor", "thread"] },
  "channels/deliveries": { numbers: ["limit"], operation: "channels.deliveries", strings: ["agent", "channel"] },
  "channels/export": { booleans: { media: "true" }, operation: "conversations.export", strings: ["agent", "channel", "format", "thread"] },
  "channels/threads": { numbers: ["limit"], operation: "channels.threads", strings: ["agent", "channel", "cursor"] },
  "database": { numbers: ["limit", "offset"], operation: "databases.browse", strings: ["database", "direction", "search", "sort", "table"] },
  "definitions": { operation: "definitions.list", strings: ["section", "tenant"] },
  "env": { operation: "env.get" },
  "invocation-capabilities": { operation: "invocations.capabilities", strings: ["agent"] },
  "invocations-usage": { operation: "invocations.usage", strings: ["agent", "cursor", "search", "status", "window"] },
  "invocations": { lists: ["id"], numbers: ["limit"], operation: "invocations.list", strings: ["agent", "capability", "cursor", "triggeredBy"] },
  "sections": { operation: "sections.list" },
  "search": { numbers: ["limit"], operation: "search.query", strings: ["cursor", "search"] },
  "skills": { operation: "skills.inspect", strings: ["agent", "path"] },
  "status": { operation: "status.get", strings: ["agent"] },
  "logs": { operation: "logs.list", numbers: ["limit"], strings: ["text", "level", "service", "cursor", "after"] },
  "usage": { operation: "usage.get", strings: ["agent", "cursor", "search", "status", "window"] },
  "workspace-files": { operation: "workspaces.files", strings: ["cursor", "name", "path", "ref", "revision"] },
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function inputFromQuery(route: ConsoleRoute, query: Record<string, string | string[]>): Record<string, unknown> {
  const input: Record<string, unknown> = {}
  for (const key of route.strings ?? []) {
    const value = first(query[key])
    if (value !== undefined) input[key] = value
  }
  for (const key of route.numbers ?? []) {
    const value = first(query[key])
    if (value !== undefined) input[key] = value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value
  }
  for (const key of route.lists ?? []) {
    const value = query[key]
    if (value !== undefined) input[key] = Array.isArray(value) ? value : [value]
  }
  for (const [key, on] of Object.entries(route.booleans ?? {})) {
    const value = first(query[key])
    if (value !== undefined) input[key] = value === on
  }
  return input
}

/** The named operation and typed input of one Console route call. */
export function consoleOperationCall(path: string, call: { body?: unknown, method: "GET" | "POST", query: Record<string, string | string[]> }): { input: Record<string, unknown>, operation: string } {
  const url = new URL(path, "http://vitehub.local")
  const marker = url.pathname.lastIndexOf(consoleApiMarker)
  const route = marker === -1 ? "" : url.pathname.slice(marker + consoleApiMarker.length)
  const body = record(call.body) ?? {}
  const agentInvocationMatch = /^agents\/([^/]+)\/invocations$/.exec(route)
  if (agentInvocationMatch) {
    return { input: { ...body, agent: agentInvocationMatch[1]!, ...(first(call.query.agentRoute) === "encoded" ? { agentRoute: "encoded" } : {}) }, operation: "agents.invoke" }
  }
  const workspaceMatch = /^invocations\/([^/]+)\/workspace$/.exec(route)
  if (workspaceMatch) {
    const input: Record<string, unknown> = { id: decodeConsoleId(workspaceMatch[1]!) }
    for (const key of ["cursor", "path", "ref", "revision"]) if (first(call.query[key]) !== undefined) input[key] = first(call.query[key])
    if (first(call.query.history) !== undefined) input.history = first(call.query.history) === "1"
    return { input, operation: "invocations.workspace" }
  }
  if (route.startsWith("invocations/")) {
    const id = decodeConsoleId(route.slice("invocations/".length))
    if (call.method === "POST") {
      if (body.action !== "cancel" && body.action !== "delete") throw new ConsoleRequestError(400, "Unsupported invocation action.")
      return { input: { id }, operation: `invocations.${body.action}` }
    }
    const input: Record<string, unknown> = { id }
    const count = first(call.query.observationCount)
    if (count !== undefined) input.observationCount = count.trim() !== "" && Number.isFinite(Number(count)) ? Number(count) : count
    if (first(call.query.observationCursor) !== undefined) input.observationCursor = first(call.query.observationCursor)
    if (first(call.query.summaryCursor) !== undefined) input.summaryCursor = first(call.query.summaryCursor)
    return { input, operation: "invocations.get" }
  }
  if (route === "documents" || route === "media") {
    const tenant = route === "documents" ? first(call.query.tenant) : undefined
    return { input: { action: first(call.query.action), ...(call.body === undefined ? {} : { body: call.body }), section: first(call.query.section), ...(tenant ? { tenant } : {}) }, operation: `${route}.action` }
  }
  if (route === "kv") {
    if (call.method === "POST") {
      const { action, ...input } = body
      if (action === "set" || action === "delete") return { input, operation: `kv.${action}` }
      return { input: { ...input, preview: true }, operation: "kv.get" }
    }
    return { input: inputFromQuery({ numbers: ["limit"], operation: "kv.list", strings: ["cursor", "prefix", "store"] }, call.query), operation: "kv.list" }
  }
  if (route === "blob" && call.method === "POST") {
    const { action, ...input } = body
    if (action === "put" || action === "delete" || action === "get") return { input, operation: `blob.${action}` }
    throw new ConsoleRequestError(400, "Unsupported Blob action.")
  }
  if (route === "rate-limit" && call.method === "POST") {
    const { action, ...input } = body
    if (action === "peek" || action === "reset") return { input, operation: `rate-limit.${action}` }
    throw new ConsoleRequestError(400, "Unsupported Rate Limit action.")
  }
  if (route === "workflow") {
    const { action, ...input } = body
    if (action !== "start" && action !== "get" && action !== "cancel" && action !== "pause" && action !== "resume" && action !== "restart" && action !== "send-event") throw new ConsoleRequestError(400, "Unsupported Workflow action.")
    return { input, operation: `workflow.${action}` }
  }
  if (route === "schedule-run") return { input: body, operation: "schedule.run" }
  const known = Object.hasOwn(consoleRoutes, route) ? consoleRoutes[route] : undefined
  if (!known) throw new ConsoleRequestError(404, "Console operation not found.")
  return { input: inputFromQuery(known, call.query), operation: known.operation }
}

/** A fetch failure known to originate at the network boundary: `CONSOLE_UNAVAILABLE` with the message and cause of the fetch error. */
export function consoleNetworkError(cause: unknown): Diagnostic<ConsoleDiagnosticData> {
  return Object.assign(consoleDiagnostic("CONSOLE_UNAVAILABLE", cause instanceof Error ? cause.message : "Console network request failed."), { cause })
}

export function isRetryableConsoleRequestError(error: unknown): boolean {
  if (!(error instanceof ConsoleRequestError)) return error instanceof Error && Reflect.get(error, "code") === "CONSOLE_UNAVAILABLE"
  const transientStatus = error.status === 408 || error.status === 429 || error.status === 500 || (error.status >= 502 && error.status <= 504)
  if (isConsoleDiagnosticCode(error.code)) return transientStatus && consoleDiagnosticAction(error.code) === "retry"
  return transientStatus
}

const maxRpcEtagEntries = 128

const readOnlyOperationSuffixes = [
  ".list",
  ".get",
  ".browse",
  ".query",
  ".funnel",
  ".inspect",
  ".peek",
  ".usage",
  ".capabilities",
  ".conversation",
  ".deliveries",
  ".threads",
  ".files",
  ".workspace",
  ".export",
  ".status",
  ".search",
  ".count",
  ".read",
  ".preview",
  ".history",
  ".diff",
] as const

const readOnlyActionNames = new Set([
  "diff",
  "get",
  "history",
  "inspect",
  "list",
  "preview",
  "read",
  "search",
])

interface ConsoleRpcCacheEntry {
  etag: string
  value: unknown
}

const rpcEtagCache = new Map<string, ConsoleRpcCacheEntry>()

/** Clear cached ETag responses for Console RPC read calls. */
export function clearConsoleRpcCache(): void {
  rpcEtagCache.clear()
}

function isReadOnlyConsoleOperation(operation: string, input: Record<string, unknown>): boolean {
  if (operation === "documents.action" || operation === "media.action") {
    return typeof input.action === "string" && readOnlyActionNames.has(input.action)
  }
  return operation === "sections.viewer" || readOnlyOperationSuffixes.some(suffix => operation.endsWith(suffix))
}

function normalizeCacheInput(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value !== "object") return value
  if (seen.has(value)) throw new TypeError("Circular input")
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map(item => normalizeCacheInput(item, seen))
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, normalizeCacheInput(entry, seen)]),
    )
  }
  finally {
    seen.delete(value)
  }
}

function rpcCacheKey(targetUrl: string, operation: string, input: Record<string, unknown>): string | undefined {
  try {
    return `${targetUrl}\0${operation}\0${JSON.stringify(normalizeCacheInput(input, new Set()))}`
  }
  catch {
    return undefined
  }
}

function cloneCachedOutput(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(cloneCachedOutput)
  if (Object.hasOwn(value, "__proto__")) return structuredClone(value)
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) return structuredClone(value)
  const copy: Record<string, unknown> = {}
  for (const key in value) {
    if (Object.hasOwn(value, key)) copy[key] = cloneCachedOutput(Reflect.get(value, key))
  }
  return copy
}

function readRpcCache(key: string): ConsoleRpcCacheEntry | undefined {
  const entry = rpcEtagCache.get(key)
  if (!entry) return undefined
  rpcEtagCache.delete(key)
  rpcEtagCache.set(key, entry)
  return entry
}

function writeRpcCache(key: string, entry: ConsoleRpcCacheEntry): void {
  rpcEtagCache.delete(key)
  rpcEtagCache.set(key, entry)
  while (rpcEtagCache.size > maxRpcEtagEntries) {
    const oldest = rpcEtagCache.keys().next().value
    if (oldest === undefined) break
    rpcEtagCache.delete(oldest)
  }
}

export async function requestConsole(
  path: string,
  options: {
    body?: unknown
    force?: boolean
    method?: "GET" | "POST"
    /** Let the request finish after the page unloads, such as a release sent on `pagehide`. */
    keepalive?: boolean
    query?: Record<string, unknown>
    signal?: AbortSignal
  } = {},
): Promise<unknown> {
  const url = new URL(path, "http://vitehub.local")
  const query: Record<string, string | string[]> = {}
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key)
    query[key] = values.length === 1 ? values[0]! : values
  }
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value === undefined) continue
    query[key] = Array.isArray(value) ? value.map(String) : String(value)
  }
  const call = consoleOperationCall(path, { body: options.body, method: options.method ?? "GET", query })
  return requestConsoleOperation(call.operation, call.input, options)
}

/** Call one named operation over the Console RPC of the project. With `account`, the call goes to `path` on the Console server itself. */
export async function requestConsoleOperation(
  operation: string,
  input: Record<string, unknown>,
  options: { account?: boolean, force?: boolean, keepalive?: boolean, path?: string, signal?: AbortSignal } = {},
): Promise<unknown> {
  const project = consoleProject()
  const rpcPath = options.path ?? operationRpcPath
  const readOnly = isReadOnlyConsoleOperation(operation, input)
  if (!readOnly) rpcEtagCache.clear()
  const cacheKey = readOnly ? rpcCacheKey(options.account ? rpcPath : projectUrl(rpcPath), operation, input) : undefined
  if (options.force && cacheKey) rpcEtagCache.delete(cacheKey)
  const cached = cacheKey && !options.force ? readRpcCache(cacheKey) : undefined
  let answer: Response | undefined
  let responseStatus: number | undefined
  let responseEtag: string | null = null
  let cacheHit: { value: unknown } | undefined
  const client = createClient<OperationRegistry>({
    baseUrl: rpcPath,
    fetch: async (url, init) => {
      if (consoleProject() !== project) throw new DOMException("The selected project changed.", "AbortError")
      const headers = { "content-type": "application/json", [consoleRpcHeader]: "1", ...(cached ? { "if-none-match": cached.etag } : {}) }
      let response: Response
      try {
        const request = { ...init, cache: "no-store", headers, ...(options.keepalive ? { keepalive: true } : {}) } as const
        response = options.account ? await fetch(url, { ...request, credentials: "same-origin" }) : await projectFetch(String(url), request)
      }
      catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error
        throw consoleNetworkError(error)
      }
      if (consoleProject() !== project) throw new DOMException("The selected project changed.", "AbortError")
      responseStatus = response.status
      responseEtag = response.headers.get("etag")
      if (response.status === 304 && cached && cacheKey) {
        writeRpcCache(cacheKey, { etag: responseEtag ?? cached.etag, value: cached.value })
        cacheHit = { value: cached.value }
        return new Response(`{"changed":"no","durationMs":0,"ok":true,"operation":${JSON.stringify(operation)},"output":null}`, {
          headers: { "content-type": "application/json" },
          status: 200,
        })
      }
      if (!response.ok) answer = response.clone()
      return response
    },
  })
  const result = await client.call(operation, input, options.signal ? { signal: options.signal } : {})
  if (cacheHit) return cloneCachedOutput(cacheHit.value)
  if (result.ok) {
    if (readOnly && cacheKey && responseStatus !== 304) {
      if (responseEtag) writeRpcCache(cacheKey, { etag: responseEtag, value: cloneCachedOutput(result.output) })
      else rpcEtagCache.delete(cacheKey)
    }
    return result.output
  }
  throw await consoleFailureError(result.failure, answer)
}

/**
 * Read usage that the app adds up from its journal at request time. An app that has no `invocations.usage` yet, or
 * again after a rollback, answers with `usage.get`. Each call asks the new operation first.
 */
export async function requestConsoleUsage(
  usagePath: string,
  options: { query?: Record<string, unknown>, signal?: AbortSignal } = {},
): Promise<unknown> {
  try {
    return await requestConsole(usagePath.replace(/\/usage$/, "/invocations-usage"), options)
  }
  catch (error) {
    if (!(error instanceof ConsoleRequestError) || error.status !== 404 || error.code !== "WHOCALLS_UNKNOWN_OPERATION") throw error
    return await requestConsole(usagePath, options)
  }
}

export function appendUniqueConsoleKeys(existing: string[], page: string[]): string[] {
  return [...new Set([...existing, ...page])]
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function assertConsolePage(page: Record<string, unknown>): void {
  const message = typeof page.error === "string" ? page.error : undefined
  const code = typeof page.errorCode === "string" ? page.errorCode : undefined
  if (!message && !code) return
  const error = consoleBootErrorDiagnostics.VITE_HUB_R0041({ message: message ?? `Console request failed with error code ${code}.` })
  if (code) Object.assign(error, { code })
  throw error
}

export async function loadConsoleKVPages(
  base: string,
  store: string,
  signal: AbortSignal,
  initial?: Record<string, unknown>,
  options: { limit?: number; maxKeys?: number; maxPages?: number; prefix?: string } = {},
): Promise<{ pages: Record<string, unknown>[]; truncated: boolean }> {
  const pages: Record<string, unknown>[] = []
  const cursors = new Set<string>()
  const maxPages = options.maxPages ?? Number.POSITIVE_INFINITY
  const maxKeys = options.maxKeys ?? Number.POSITIVE_INFINITY
  let totalKeys = 0
  let page = initial
  let hasMore = true
  const pageLimit = () => {
    const remaining = Number.isFinite(maxKeys) ? maxKeys - totalKeys : undefined
    if (options.limit !== undefined && remaining !== undefined) return Math.min(options.limit, remaining)
    return options.limit ?? remaining
  }
  while (hasMore && pages.length < maxPages && totalKeys < maxKeys) {
    page ??= record(
      await requestConsole(base, {
        query: { limit: pageLimit(), prefix: options.prefix, store },
        signal,
      }),
    )
    if (!page) break
    assertConsolePage(page)
    const keys = Array.isArray(page.keys) ? page.keys : undefined
    if (keys && Number.isFinite(maxKeys) && totalKeys + keys.length > maxKeys) {
      pages.push({ ...page, keys: keys.slice(0, Math.max(0, maxKeys - totalKeys)) })
      totalKeys = maxKeys
      hasMore = true
      break
    }
    pages.push(page)
    if (keys) totalKeys += keys.length
    const cursor = typeof page.cursor === "string" ? page.cursor : undefined
    if (cursor === undefined) {
      hasMore = false
      continue
    }
    if (cursors.has(cursor)) break
    cursors.add(cursor)
    if (pages.length >= maxPages || totalKeys >= maxKeys) break
    page = record(
      await requestConsole(base, {
        query: { cursor, limit: pageLimit(), prefix: options.prefix, store },
        signal,
      }),
    )
  }
  return { pages, truncated: hasMore }
}
