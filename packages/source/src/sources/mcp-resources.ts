import { mcpDiscoveryFetch } from "@vite-hub/internal/mcp-discovery"
import { abortable } from "@vite-hub/internal/abort"
import { mapWithLimit } from "@vite-hub/internal/concurrency"

import { mcpResourcesSourceCapabilities } from "../capabilities.ts"
import { sourceError } from "../core/errors.ts"
import { normalizeSafeSourcePath } from "../core/path.ts"
import { createMcpResourceClient } from "./mcp-resource-client.ts"
import { createPathMatcher } from "./path.ts"

import type { FileSource, SourceCacheOptions, SourceContent, SourceContext } from "../core/types.ts"
import type { SSEClientTransportOptions } from "@modelcontextprotocol/sdk/client/sse.js"
import type { AnnotationsSchema, BlobResourceContentsSchema, ResourceContentsSchema } from "@modelcontextprotocol/sdk/types.js"
import type { StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import { sourceErrorDiagnostics } from "../error-diagnostics.ts"
import { isObject, isRecord } from "@vite-hub/internal/object"

export interface McpResourcesRequestOptions {
  maxTotalTimeout?: number
  onprogress?: (progress: { message?: string, progress: number, total?: number }) => void
  onresumptiontoken?: (token: string) => void
  relatedRequestId?: number | string
  relatedTask?: { taskId: string }
  resetTimeoutOnProgress?: boolean
  resumptionToken?: string
  signal?: AbortSignal
  task?: { pollInterval?: number, ttl?: number }
  timeout?: number
}

export interface McpResourceDescriptor {
  _meta?: Record<string, unknown>
  annotations?: {
    audience?: Array<"assistant" | "user">
    lastModified?: string
    priority?: number
  }
  description?: string
  icons?: Array<{
    mimeType?: string
    sizes?: string[]
    src: string
    theme?: "dark" | "light"
  }>
  mimeType?: string
  name: string
  size?: number
  title?: string
  uri: string
}

export type McpResourceContent =
  | { _meta?: Record<string, unknown>, blob: string, mimeType?: string, uri: string }
  | { _meta?: Record<string, unknown>, mimeType?: string, text: string, uri: string }

type McpResourcesMessage =
  | { id: number | string, jsonrpc: "2.0", method: string, params?: { [key: string]: unknown, _meta?: Record<string, unknown> } }
  | { id?: never, jsonrpc: "2.0", method: string, params?: { [key: string]: unknown, _meta?: Record<string, unknown> } }
  | { id: number | string, jsonrpc: "2.0", method?: never, result: { [key: string]: unknown, _meta?: Record<string, unknown> } }
  | { error: { code: number, data?: unknown, message: string }, id: number | string, jsonrpc: "2.0", method?: never }

export interface McpResourcesTransport {
  close(): Promise<void>
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: McpResourcesMessage) => void
  send(message: McpResourcesMessage): Promise<void>
  start(): Promise<void>
}

export interface McpResourcesClient {
  close?: () => void | Promise<void>
  getServerVersion?: () => { name: string, version: string } | undefined
  listResources: (
    params?: { cursor?: string },
    options?: McpResourcesRequestOptions,
  ) => Promise<{ nextCursor?: string, resources: McpResourceDescriptor[] }>
  readResource: (
    params: { uri: string },
    options?: McpResourcesRequestOptions,
  ) => Promise<{ contents: McpResourceContent[] }>
  serverInfo?: unknown
}

export type McpResourcesTransportConfig =
  | McpResourcesTransport
  | {
    authProvider?: unknown
    fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>
    reconnectionOptions?: {
      initialReconnectionDelay: number
      maxReconnectionDelay: number
      maxRetries: number
      reconnectionDelayGrowFactor: number
    }
    requestInit?: RequestInit
    sessionId?: string
    type?: "http"
    url: string | URL
  }
  | {
    authProvider?: unknown
    eventSourceInit?: unknown
    fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>
    requestInit?: RequestInit
    type: "sse"
    url: string | URL
  }

export interface McpResourcesClientConfig {
  transport: McpResourcesTransportConfig
}

export type McpResourcesServer =
  | McpResourcesClient
  | McpResourcesClientConfig
  | ((ctx: SourceContext) => McpResourcesClient | McpResourcesClientConfig | Promise<McpResourcesClient | McpResourcesClientConfig>)

export interface McpResourcesSourceOptions<TKey extends string = string> {
  cache?: false | SourceCacheOptions
  ignore?: string | readonly string[]
  include?: string | string[]
  path?: (resource: McpResourceDescriptor) => TKey | string | undefined
  request?: McpResourcesRequestOptions
  server: McpResourcesServer
}

interface ResourceEntry<TKey extends string = string> {
  contents?: McpResourceContent[]
  key: TKey
  resource: McpResourceDescriptor
}

const mcpInterruptedMessage = "[vitehub] MCP Resource Source operation was interrupted."

function isMcpResourcesClient(value: unknown): value is McpResourcesClient {
  return isObject(value) && hasDeclaredFunction(value, "listResources") && hasDeclaredFunction(value, "readResource")
}

function isMcpResourcesClientConfig(value: unknown): value is McpResourcesClientConfig {
  return isObject(value)
    && hasDeclaredProperty(value, "transport")
    && (isMcpTransport(Reflect.get(value, "transport")) || isMcpTransportConfig(Reflect.get(value, "transport")))
}

function isMcpTransport(value: unknown): value is McpResourcesTransport {
  return isObject(value)
    && hasDeclaredFunction(value, "close")
    && hasDeclaredFunction(value, "send")
    && hasDeclaredFunction(value, "start")
}

function isMcpTransportConfig(value: unknown): value is Exclude<McpResourcesTransportConfig, McpResourcesTransport> {
  return isObject(value)
    && Object.hasOwn(value, "url")
    && (!Reflect.has(value, "type") || (Object.hasOwn(value, "type") && (Reflect.get(value, "type") === "http" || Reflect.get(value, "type") === "sse")))
}

function hasDeclaredProperty(value: unknown, key: PropertyKey): value is object {
  if (!isObject(value)) return false
  if (Object.hasOwn(value, key)) return true
  let prototype = Object.getPrototypeOf(value)
  while (prototype && prototype !== Object.prototype) {
    if (Object.hasOwn(prototype, key)) {
      const constructor = Object.hasOwn(prototype, "constructor") ? prototype.constructor : undefined
      return typeof constructor === "function"
        && constructor.prototype === prototype
        && /^class\b/.test(Function.prototype.toString.call(constructor))
    }
    prototype = Object.getPrototypeOf(prototype)
  }
  return false
}

function hasDeclaredFunction(value: unknown, key: PropertyKey): boolean {
  return hasDeclaredProperty(value, key) && typeof Reflect.get(value, key) === "function"
}

async function createMcpTransport(config: McpResourcesTransportConfig): Promise<Transport> {
  // SAFETY: isMcpTransport verifies the SDK transport methods before this private boundary.
  if (isMcpTransport(config)) return config as Transport
  const { type = "http", url, ...options } = config
  if (type === "sse") {
    const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js")
    return new SSEClientTransport(new URL(url), options as SSEClientTransportOptions)
  }
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
  if (!("sessionId" in options) || options.sessionId === undefined) options.fetch = mcpDiscoveryFetch(options.fetch).fetch
  return new StreamableHTTPClientTransport(new URL(url), options as StreamableHTTPClientTransportOptions)
}

async function createMcpClient(config: McpResourcesClientConfig) {
  const [client, transport] = await Promise.all([
    createMcpResourceClient(),
    createMcpTransport(config.transport),
  ])
  return { client, transport }
}

async function resolveMcpServer(server: McpResourcesServer, ctx: SourceContext) {
  const resolved = typeof server === "function" ? await server(ctx) : server
  if (isMcpResourcesClient(resolved) || isMcpResourcesClientConfig(resolved)) return resolved
  throw sourceErrorDiagnostics.SOURCE_R0021({ message: "[vitehub] mcpResources({ server }) must resolve to an MCP client or MCP client config." })
}

function withRequestSignal(request: McpResourcesRequestOptions | undefined, signal: AbortSignal) {
  return {
    ...request,
    signal: request?.signal && request.signal !== signal
      ? AbortSignal.any([request.signal, signal])
      : signal,
  }
}

function combinedMcpSignal(ctx: SourceContext | undefined, request: McpResourcesRequestOptions | undefined) {
  return ctx?.signal && request?.signal
    ? AbortSignal.any([ctx.signal, request.signal])
    : ctx?.signal ?? request?.signal
}

function stripResumptionOptions(request: McpResourcesRequestOptions): McpResourcesRequestOptions {
  const next = { ...request }
  delete next.resumptionToken
  delete next.onresumptiontoken
  return next
}

function createDeferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason?: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, reject, resolve }
}

function toEntryMap<TKey extends string>(entries: ResourceEntry<TKey>[]): Map<TKey, ResourceEntry<TKey>> {
  const map = new Map<TKey, ResourceEntry<TKey>>()
  for (const entry of entries) map.set(entry.key, entry)
  return map
}

async function withMcpClient<T>(
  server: McpResourcesServer,
  ctx: SourceContext,
  request: McpResourcesRequestOptions | undefined,
  callback: (client: McpResourcesClient, request: McpResourcesRequestOptions) => Promise<T>,
) {
  const signal = combinedMcpSignal(ctx, request)
  const requestSignal = signal ?? new AbortController().signal
  const resolved = await abortable(signal, mcpInterruptedMessage, () => resolveMcpServer(server, { ...ctx, signal }))
  if (isMcpResourcesClient(resolved)) {
    return await abortable(signal, mcpInterruptedMessage, () => callback(resolved, withRequestSignal(request, requestSignal)))
  }
  const { client, transport } = await createMcpClient(resolved)
  let result: T
  try {
    await abortable(signal, mcpInterruptedMessage, () => client.connect(transport, { signal: requestSignal }))
    result = await abortable(signal, mcpInterruptedMessage, () => callback(client, withRequestSignal(request, requestSignal)))
  }
  catch (error) {
    try {
      await client.close?.()
    }
    catch (closeError) {
      throw new AggregateError([error, closeError], "[vitehub] MCP Resource Source operation failed for multiple reasons.")
    }
    throw error
  }
  await client.close?.()
  return result
}

const mimeTypeExtensions = new Map<string, string>([
  ["application/json", "json"],
  ["text/markdown", "md"],
  ["text/plain", "txt"],
  ["text/html", "html"],
  ["application/xml", "xml"],
  ["text/xml", "xml"],
  ["application/octet-stream", "bin"],
])

function extensionForMimeType(mimeType: string | undefined) {
  return mimeType ? mimeTypeExtensions.get(mimeType) : undefined
}

function normalizePathSegment(input: string) {
  return input
    .normalize("NFKD")
    .replace(/\\/g, "/")
    .replace(/[^\w./-]+/g, "-")
    .replace(/\/+/g, "/")
    .replace(/(^|\/)\.+(?=\/|$)/g, "")
    .replace(/^-+|-+$/g, "")
}

function defaultResourcePath(resource: McpResourceDescriptor) {
  let path = ""
  try {
    const url = new URL(resource.uri)
    const protocol = url.protocol.replace(/:$/, "")
    const host = url.hostname || url.host
    const pathname = decodeURIComponent(url.pathname).replace(/^\/+/, "")
    path = [host, pathname || resource.name || protocol].filter(Boolean).join("/")
  }
  catch {
    path = resource.name || resource.uri
  }

  let normalized = normalizePathSegment(path)
  if (!normalized) normalized = normalizePathSegment(resource.name || resource.uri)
  const extension = extensionForMimeType(resource.mimeType)
  if (extension && !normalized.split("/").at(-1)?.includes(".")) {
    normalized = `${normalized}.${extension}`
  }
  return normalizeSafeSourcePath(normalized)
}

function resourcePathNeedsContentMimeType(resource: McpResourceDescriptor, options: McpResourcesSourceOptions) {
  if (options.path || resource.mimeType) return false
  const path = defaultResourcePath(resource)
  return !path.split("/").at(-1)?.includes(".")
}

function resourceWithContentMimeType(resource: McpResourceDescriptor, contents: McpResourceContent[]) {
  if (resource.mimeType) return resource
  const content = contents.find(item => item.uri === resource.uri) || contents[0]
  const mimeType = contents.length > 1 ? "application/json" : content?.mimeType
  return mimeType ? { ...resource, mimeType } : resource
}

function resourceKey<TKey extends string>(
  resource: McpResourceDescriptor,
  options: McpResourcesSourceOptions<TKey>,
  resolved = options.path?.(resource) ?? defaultResourcePath(resource),
) {
  return normalizeSafeSourcePath(resolved) as TKey
}

function isIgnoredBeforeContentRead(
  resource: McpResourceDescriptor,
  candidate: string,
  options: Pick<McpResourcesSourceOptions, "ignore" | "path">,
  matchesIgnore: (path: string) => boolean,
) {
  if (!options.ignore) return false
  if (options.path || resource.mimeType || candidate.split("/").at(-1)?.includes(".")) {
    return matchesIgnore(candidate)
  }
  const patterns = Array.isArray(options.ignore) ? options.ignore : [options.ignore]
  return candidate.length > 0 && patterns.some(pattern => pattern === "**" || pattern === "**/*")
}

type McpRecord = Record<PropertyKey, unknown>

function isMcpString(value: unknown): value is string {
  return typeof value === "string"
}

function isDenseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) return false
  }
  return true
}

function isOwnMcpString(value: McpRecord, key: PropertyKey): boolean {
  return Object.hasOwn(value, key) && isMcpString(Reflect.get(value, key))
}

function hasOptionalMcpString(value: McpRecord, key: PropertyKey): boolean {
  return hasOptionalMcpField(value, key, isMcpString)
}

function hasOptionalMcpField(value: McpRecord, key: PropertyKey, validate: (field: unknown) => boolean): boolean {
  if (!Reflect.has(value, key)) return true
  if (!Object.hasOwn(value, key)) return false
  const field = Reflect.get(value, key)
  return field === undefined || validate(field)
}

function isMcpNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

interface McpSchemas {
  AnnotationsSchema: typeof AnnotationsSchema
  BlobResourceContentsSchema: typeof BlobResourceContentsSchema
  ResourceContentsSchema: typeof ResourceContentsSchema
}

let mcpSchemas: Promise<McpSchemas> | undefined
function loadMcpSchemas(): Promise<McpSchemas> {
  return mcpSchemas ??= import("@modelcontextprotocol/sdk/types.js")
}

function isMcpMetadata(value: unknown, schemas: McpSchemas): boolean {
  return schemas.ResourceContentsSchema.shape._meta.safeParse(value).success
}

function isMcpArrayOf(value: unknown, validate: (entry: unknown) => boolean): boolean {
  return isDenseArray(value) && value.every(validate)
}

function isResourceAnnotations(value: unknown, schemas: McpSchemas): boolean {
  return isRecord(value)
    && hasOptionalMcpField(value, "audience", audience => isMcpArrayOf(audience, role => role === "assistant" || role === "user"))
    && hasOptionalMcpString(value, "lastModified")
    && hasOptionalMcpField(value, "priority", isMcpNumber)
    && schemas.AnnotationsSchema.safeParse(value).success
}

function isResourceIcon(value: unknown): boolean {
  return isRecord(value)
    && isOwnMcpString(value, "src")
    && hasOptionalMcpString(value, "mimeType")
    && hasOptionalMcpField(value, "sizes", sizes => isMcpArrayOf(sizes, isMcpString))
    && hasOptionalMcpField(value, "theme", theme => theme === "dark" || theme === "light")
}

function isResourceDescriptor(value: unknown, schemas: McpSchemas): value is McpResourceDescriptor {
  return isRecord(value)
    && isOwnMcpString(value, "name")
    && isOwnMcpString(value, "uri")
    && hasOptionalMcpString(value, "mimeType")
    && hasOptionalMcpString(value, "title")
    && hasOptionalMcpString(value, "description")
    && hasOptionalMcpField(value, "size", isMcpNumber)
    && hasOptionalMcpField(value, "_meta", meta => isMcpMetadata(meta, schemas))
    && hasOptionalMcpField(value, "annotations", annotations => isResourceAnnotations(annotations, schemas))
    && hasOptionalMcpField(value, "icons", icons => isMcpArrayOf(icons, isResourceIcon))
}

function isResourceContent(value: unknown, schemas: McpSchemas): value is McpResourceContent {
  if (!isRecord(value)
    || !isOwnMcpString(value, "uri")
    || !hasOptionalMcpString(value, "mimeType")
    || !hasOptionalMcpField(value, "_meta", meta => isMcpMetadata(meta, schemas))) return false
  const hasTextKey = Object.hasOwn(value, "text")
  const hasBlobKey = Object.hasOwn(value, "blob")
  const hasText = hasTextKey && isMcpString(Reflect.get(value, "text"))
  const hasBlob = hasBlobKey && schemas.BlobResourceContentsSchema.safeParse(value).success
  return hasText !== hasBlob && (!hasTextKey || hasText) && (!hasBlobKey || hasBlob)
}

function invalidMcpResponse(method: "listResources" | "readResource"): Error {
  return sourceError(`[vitehub] mcpResources server returned an invalid ${method} response.`)
}

function parseResourceListPage(value: unknown, schemas: McpSchemas): { nextCursor?: string, resources: McpResourceDescriptor[] } {
  if (!isRecord(value) || !Object.hasOwn(value, "resources") || (Reflect.has(value, "nextCursor") && !Object.hasOwn(value, "nextCursor"))) {
    throw invalidMcpResponse("listResources")
  }
  const resources = Reflect.get(value, "resources")
  const nextCursor = Object.hasOwn(value, "nextCursor") ? Reflect.get(value, "nextCursor") : undefined
  if (!isDenseArray(resources) || resources.some(resource => !isResourceDescriptor(resource, schemas)) || (nextCursor !== undefined && !isMcpString(nextCursor))) {
    throw invalidMcpResponse("listResources")
  }
  // SAFETY: Every resource field declared by McpResourceDescriptor has passed validation.
  return { nextCursor, resources: resources as McpResourceDescriptor[] }
}

function parseResourceContents(value: unknown, schemas: McpSchemas): McpResourceContent[] {
  if (!isRecord(value) || !Object.hasOwn(value, "contents")) {
    throw invalidMcpResponse("readResource")
  }
  const contents = Reflect.get(value, "contents")
  if (!isDenseArray(contents) || contents.some(content => !isResourceContent(content, schemas))) {
    throw invalidMcpResponse("readResource")
  }
  // SAFETY: Every content entry is an object with the string URI required by the MCP response contract.
  return contents as McpResourceContent[]
}

async function listAllResources(client: McpResourcesClient, firstRequest: McpResourcesRequestOptions, request: McpResourcesRequestOptions) {
  const resources: McpResourceDescriptor[] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  do {
    if (cursor !== undefined) {
      if (seenCursors.has(cursor)) {
        throw sourceError("[vitehub] mcpResources server returned the same pagination cursor twice.")
      }
      seenCursors.add(cursor)
    }
    const pageRequest = cursor === undefined ? firstRequest : request
    const response = await client.listResources(cursor === undefined ? undefined : { cursor }, pageRequest)
    const page = parseResourceListPage(response, await loadMcpSchemas())
    for (const resource of page.resources) resources.push(resource)
    cursor = page.nextCursor
  } while (cursor !== undefined)
  return resources
}

async function readResourceContents(
  client: McpResourcesClient,
  resource: McpResourceDescriptor,
  request: McpResourcesRequestOptions | undefined,
) {
  const response = await client.readResource({ uri: resource.uri }, request)
  return parseResourceContents(response, await loadMcpSchemas())
}

const mcpResourceReadConcurrency = 8

async function createEntries<TKey extends string>(
  resources: McpResourceDescriptor[],
  options: McpResourcesSourceOptions<TKey>,
  client?: McpResourcesClient,
) {
  const entries: ResourceEntry<TKey>[] = []
  const seen = new Map<string, string>()
  const matchesInclude = createPathMatcher(options.include)
  const matchesIgnore = options.ignore ? createPathMatcher(options.ignore) : () => false
  const candidates: Array<{
    candidate: TKey
    contents?: McpResourceContent[]
    needsContent: boolean
    resource: McpResourceDescriptor
  }> = []
  const toRead: Array<(typeof candidates)[number]> = []
  for (const resource of resources) {
    const candidate = resourceKey(resource, options)
    if (isIgnoredBeforeContentRead(resource, candidate, options, matchesIgnore)) continue
    const item = {
      candidate,
      needsContent: Boolean(client && resourcePathNeedsContentMimeType(resource, options)),
      resource,
    }
    candidates.push(item)
    if (item.needsContent) toRead.push(item)
  }
  if (client && toRead.length) {
    await mapWithLimit(toRead, mcpResourceReadConcurrency, async (item) => {
      options.request?.signal?.throwIfAborted()
      const contents = await readResourceContents(client, item.resource, options.request)
      if (!contents.length) {
        throw sourceError(`[vitehub] mcpResources could not read resource ${JSON.stringify(item.resource.uri)}.`)
      }
      item.contents = contents
      item.resource = resourceWithContentMimeType(item.resource, contents)
    })
  }
  for (const item of candidates) {
    const key = resourceKey(item.resource, options, options.path ? item.candidate : undefined)
    if (!matchesInclude(key) || matchesIgnore(key)) continue
    const existingUri = seen.get(key)
    if (seen.has(key)) {
      throw sourceError(`[vitehub] mcpResources produced duplicate path ${JSON.stringify(key)} for ${JSON.stringify(existingUri)} and ${JSON.stringify(item.resource.uri)}.`)
    }
    seen.set(key, item.resource.uri)
    entries.push({ contents: item.contents, key, resource: item.resource })
  }
  return entries
}

function decodeBase64(value: string) {
  const normalized = value.replace(/[\t\n\f\r ]/g, "")
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1 || /=[A-Za-z0-9+/]/.test(normalized)) {
    throw sourceError("[vitehub] MCP resource returned invalid base64 content.")
  }
  if (globalThis.Buffer) return new Uint8Array(globalThis.Buffer.from(normalized, "base64"))
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function contentToSourceContent(content: McpResourceContent): SourceContent {
  if (Object.hasOwn(content, "text") && "text" in content && typeof content.text === "string") return content.text
  if (Object.hasOwn(content, "blob") && "blob" in content && typeof content.blob === "string") return decodeBase64(content.blob)
  return ""
}

function createResourceItem<TKey extends string>(
  key: TKey,
  resource: McpResourceDescriptor,
  contents: McpResourceContent[],
) {
  const content = contents.find(item => item.uri === resource.uri) || contents[0]
  if (!content) {
    throw sourceError(`[vitehub] mcpResources could not read resource ${JSON.stringify(resource.uri)}.`)
  }
  const multipleContents = contents.length > 1
  const metadata: Record<string, unknown> = {
    name: resource.name,
    serverResourceCount: contents.length,
    uri: resource.uri,
  }
  if (resource.description !== undefined) metadata.description = resource.description
  if (resource.size !== undefined) metadata.size = resource.size
  if (resource.title !== undefined) metadata.title = resource.title
  return {
    key,
    path: key,
    content: multipleContents ? JSON.stringify(contents, null, 2) : contentToSourceContent(content),
    mediaType: multipleContents ? "application/json" : content.mimeType || resource.mimeType,
    metadata,
  }
}

export function mcpResources<const TKey extends string = string>(options: McpResourcesSourceOptions<TKey>): FileSource<TKey> {
  if (!options || typeof options !== "object" || !hasDeclaredProperty(options, "server") || !options.server) {
    throw sourceErrorDiagnostics.SOURCE_R0022({ message: "[vitehub] mcpResources({ server }) requires an MCP server." })
  }

  const entryMaps = new WeakMap<SourceContext, Promise<Map<TKey, ResourceEntry<TKey>>>>()

  function cacheEntryMap(ctx: SourceContext, promise: Promise<Map<TKey, ResourceEntry<TKey>>>) {
    entryMaps.set(ctx, promise)
    promise.catch(() => {
      if (entryMaps.get(ctx) === promise) entryMaps.delete(ctx)
    })
  }

  async function awaitCachedEntryMap(ctx: SourceContext, cached: Promise<Map<TKey, ResourceEntry<TKey>>>) {
    const signal = combinedMcpSignal(ctx, options.request)
    signal?.throwIfAborted()
    return signal ? await abortable(signal, mcpInterruptedMessage, () => cached) : await cached
  }

  async function withFreshEntries<T>(
    ctx: SourceContext,
    run: (entries: Map<TKey, ResourceEntry<TKey>>, client: McpResourcesClient, request: McpResourcesRequestOptions) => Promise<T> | T,
  ): Promise<T> {
    const cacheable = isObject(ctx)
    const deferred = cacheable ? createDeferred<Map<TKey, ResourceEntry<TKey>>>() : undefined
    let settled = false
    if (cacheable && deferred) cacheEntryMap(ctx, deferred.promise)
    try {
      return await withMcpClient(options.server, ctx ?? { rootDir: "" }, options.request, async (client, firstRequest) => {
        const request = stripResumptionOptions(firstRequest)
        const entries = toEntryMap(await createEntries(await listAllResources(client, firstRequest, request), { ...options, request }, client))
        if (deferred) {
          settled = true
          deferred.resolve(entries)
        }
        return await run(entries, client, request)
      })
    }
    catch (error) {
      if (deferred && !settled) {
        settled = true
        deferred.reject(error)
      }
      throw error
    }
  }

  async function getEntryMap(ctx: SourceContext): Promise<Map<TKey, ResourceEntry<TKey>>> {
    const cached = isObject(ctx) ? entryMaps.get(ctx) : undefined
    if (cached) return await awaitCachedEntryMap(ctx, cached)
    return await withFreshEntries(ctx, entries => entries)
  }

  async function readEntryItem(client: McpResourcesClient, request: McpResourcesRequestOptions, entry: ResourceEntry<TKey>) {
    const contents = entry.contents ?? await readResourceContents(client, entry.resource, request)
    return createResourceItem(entry.key, entry.resource, contents)
  }

  const getKeys = async (ctx: SourceContext) => [...(await getEntryMap(ctx)).keys()]

  return {
    cache: options.cache,
    fingerprint: {
      ignore: options.ignore,
      include: options.include,
      server: typeof options.server === "function"
        ? "[function]"
        : isMcpResourcesClient(options.server)
          ? { client: true, serverInfo: options.server.serverInfo }
          : options.server,
    },
    name: "mcpResources",
    capabilities: mcpResourcesSourceCapabilities,
    getKeys,
    async hasKey(key, ctx) {
      if (this && this.getKeys !== getKeys) return (await this.getKeys(ctx)).some(candidate => candidate === key)
      const entries = await getEntryMap(ctx)
      // SAFETY: Map.has checks membership for any string key at runtime and returns false for keys outside TKey.
      return entries.has(key as TKey)
    },
    getItems: async (ctx) => {
      const cached = isObject(ctx) ? entryMaps.get(ctx) : undefined
      if (!cached) {
        return await withFreshEntries(ctx, (entries, client, request) =>
          mapWithLimit([...entries.values()], mcpResourceReadConcurrency, entry => readEntryItem(client, request, entry)),
        )
      }
      const entries = [...(await awaitCachedEntryMap(ctx, cached)).values()]
      if (entries.every((entry): entry is ResourceEntry<TKey> & { contents: McpResourceContent[] } => Boolean(entry.contents))) {
        return entries.map(entry => createResourceItem(entry.key, entry.resource, entry.contents))
      }
      return await withMcpClient(options.server, ctx, options.request, (client, firstRequest) => {
        const request = stripResumptionOptions(firstRequest)
        return mapWithLimit(entries, mcpResourceReadConcurrency, entry => readEntryItem(client, request, entry))
      })
    },
    getMeta: async (key, ctx) => {
      const entry = (await getEntryMap(ctx)).get(key)
      if (!entry) return
      return {
        description: entry.resource.description,
        mimeType: entry.resource.mimeType,
        name: entry.resource.name,
        size: entry.resource.size,
        title: entry.resource.title,
        uri: entry.resource.uri,
      }
    },
    getItem: async (key, ctx) => {
      const cached = isObject(ctx) ? entryMaps.get(ctx) : undefined
      if (!cached) {
        return await withFreshEntries(ctx, async (entries, client, request) => {
          const entry = entries.get(key)
          if (!entry) {
            throw sourceError(`[vitehub] mcpResources could not find ${JSON.stringify(key)}.`)
          }
          return await readEntryItem(client, request, entry)
        })
      }
      const entry = (await awaitCachedEntryMap(ctx, cached)).get(key)
      if (!entry) {
        throw sourceError(`[vitehub] mcpResources could not find ${JSON.stringify(key)}.`)
      }
      if (entry.contents) {
        return createResourceItem(entry.key, entry.resource, entry.contents)
      }
      return await withMcpClient(options.server, ctx, options.request, (client, firstRequest) =>
        readEntryItem(client, stripResumptionOptions(firstRequest), entry),
      )
    },
  }
}
