import { getDeployStore, getStore } from "@vite-hub/netlify-blobs-runtime"
import { toArray } from "@vite-hub/internal/arrays"
import { isPlainObject } from "@vite-hub/internal/object"

import type { BlobDriverAdapter, BlobObject, BlobPutBody, BlobPutOptions, NetlifyBlobsStoreConfig } from "../types.ts"
import { netlifyBlobsCapabilities } from "../capabilities.ts"
import { blobErrorDiagnostics, blobErrors } from "../error-diagnostics.ts"
import { readBlobBytes } from "../internal/bounded-read.ts"
import isBlob from "../internal/is-blob.ts"

type StoredMetadata = {
  __contentType?: string
  __lastModified?: number
  __size?: number
  __user?: Record<string, string>
  contentType?: string
  customMetadata?: Record<string, string>
  size?: number
  uploadedAt?: string
  [key: string]: unknown
}

type FoldedCursor = {
  directoriesConsumed: boolean
  index: number
  providerCursor?: string
}

type NetlifyListPage = {
  blobs?: NetlifyListBlob[]
  directories?: string[]
  next_cursor?: string
}

type NetlifyListBlob = {
  etag: string
  key: string
  last_modified?: string
  lastModified?: string
  size?: number
  uploaded_at?: string
  uploadedAt?: string
}

type NetlifyEnvironmentContext = {
  apiURL?: string
  deployID?: string
  edgeURL?: string
  primaryRegion?: string
  siteID?: string
  token?: string
  uncachedEdgeURL?: string
}

const MAX_FETCH_RETRIES = 5
const MIN_RETRY_DELAY = 1_000
const RATE_LIMIT_HEADER = "X-RateLimit-Reset"
function isNumber(value: unknown): value is number {
  return Number(value) === value
}

function isBoolean(value: unknown): value is boolean {
  return Boolean(value) === value
}

function isString(value: unknown): value is string {
  return String(value) === value
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isPlainObject(value)
    && Object.values(value).every(isString)
}

function isValidDateString(value: unknown): value is string {
  return isString(value) && !Number.isNaN(Date.parse(value))
}

function metadataEnvelope(metadata: StoredMetadata): "files-sdk" | "legacy" | undefined {
  if (
    isString(metadata.__contentType)
    && isNumber(metadata.__lastModified)
    && Number.isFinite(metadata.__lastModified)
    && isNumber(metadata.__size)
    && Number.isFinite(metadata.__size)
    && metadata.__size >= 0
  ) return "files-sdk"
  if (
    isString(metadata.contentType)
    && isNumber(metadata.size)
    && Number.isFinite(metadata.size)
    && metadata.size >= 0
    && isValidDateString(metadata.uploadedAt)
  ) return "legacy"
  return undefined
}

function rawCustomMetadata(metadata: StoredMetadata, envelope = metadataEnvelope(metadata)): Record<string, string> {
  const reservedFields = envelope === "files-sdk"
    ? new Set(["__contentType", "__lastModified", "__size", "__user"])
    : envelope === "legacy"
      ? new Set(["contentType", "customMetadata", "size", "uploadedAt"])
      : new Set<string>()
  return Object.fromEntries(Object.entries(metadata).flatMap(([key, value]): [string, string][] =>
    !reservedFields.has(key) && isString(value) ? [[key, value]] : [],
  ))
}

function decodeBase64(value: string) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/")
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="))
  return new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)))
}

function encodeBase64(value: string) {
  const binary = Array.from(new TextEncoder().encode(value), byte => String.fromCharCode(byte)).join("")
  return btoa(binary)
}

function encodeBase64Url(value: string) {
  return encodeBase64(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

function readProperty(value: unknown, key: string) {
  return value === Object(value) && !Array.isArray(value)
    ? Reflect.get(Object(value), key)
    : undefined
}

function decodeCursor(cursor: string | null | undefined): FoldedCursor {
  if (!cursor) return { directoriesConsumed: false, index: 0 }
  if (!/^[A-Za-z0-9_-]*$/.test(cursor) || cursor.length % 4 === 1) throw blobErrors.BLOB_INVALID_CURSOR()
  const decoded = decodeBase64(cursor)
  if (encodeBase64Url(decoded) !== cursor) throw blobErrors.BLOB_INVALID_CURSOR()
  let parsed: unknown
  try {
    parsed = JSON.parse(decoded)
  }
  catch {
    throw blobErrors.BLOB_INVALID_CURSOR()
  }
  const directoriesConsumed = readProperty(parsed, "directoriesConsumed")
  const index = readProperty(parsed, "index")
  const providerCursor = readProperty(parsed, "providerCursor")
  if (
    !isBoolean(directoriesConsumed)
    || !isNumber(index)
    || !Number.isInteger(index)
    || index < 0
    || (providerCursor !== undefined && !isString(providerCursor))
  ) {
    throw blobErrors.BLOB_INVALID_CURSOR()
  }
  return {
    directoriesConsumed,
    index,
    providerCursor,
  }
}

function getEnvironmentContext(): NetlifyEnvironmentContext {
  const runtime = globalThis as typeof globalThis & {
    Deno?: { env?: { get?: (name: string) => string | undefined } }
    Netlify?: { env?: { get?: (name: string) => string | undefined } }
    process?: { env?: Record<string, string | undefined> }
  }
  const encoded = globalThis.netlifyBlobsContext
    || runtime.Netlify?.env?.get?.("NETLIFY_BLOBS_CONTEXT")
    || runtime.Deno?.env?.get?.("NETLIFY_BLOBS_CONTEXT")
    || runtime.process?.env?.NETLIFY_BLOBS_CONTEXT
  if (!isString(encoded) || !encoded) return {}
  try {
    const parsed: unknown = JSON.parse(decodeBase64(encoded))
    const context: NetlifyEnvironmentContext = {}
    for (const key of ["apiURL", "deployID", "edgeURL", "primaryRegion", "siteID", "token", "uncachedEdgeURL"] as const) {
      const value = readProperty(parsed, key)
      if (isString(value)) context[key] = value
    }
    return context
  }
  catch {
    return {}
  }
}

function getRetryDelay(response?: Response) {
  const reset = response?.headers.get(RATE_LIMIT_HEADER)
  if (!reset) return typeof process === "object" && process?.env?.NODE_ENV === "test" ? 1 : 5_000
  return Math.max(Number(reset) * 1_000 - Date.now(), MIN_RETRY_DELAY)
}

async function fetchWithRetry(url: URL, options: RequestInit, attemptsLeft = MAX_FETCH_RETRIES): Promise<Response> {
  while (true) {
    let response: Response
    try {
      response = await fetch(url, options)
    }
    catch (error) {
      if (attemptsLeft === 0) throw error
      attemptsLeft--
      await new Promise(resolve => setTimeout(resolve, getRetryDelay()))
      continue
    }
    if (attemptsLeft === 0 || (response.status !== 429 && response.status < 500)) return response
    attemptsLeft--
    await response.body?.cancel()
    await new Promise(resolve => setTimeout(resolve, getRetryDelay(response)))
  }
}

interface ResolvedNetlifyConnection {
  context: NetlifyEnvironmentContext
  siteID: string
  token: string
}

function resolveNetlifyConnection(options: NetlifyBlobsStoreConfig): ResolvedNetlifyConnection {
  const hasExplicitCredentials = Boolean(options.siteID && options.token)
  const context = options.deployScoped || !hasExplicitCredentials ? getEnvironmentContext() : {}
  const siteID = options.siteID ?? context.siteID
  const token = options.token ?? context.token
  if (!siteID || !token) {
    throw blobErrorDiagnostics.BLOB_NETLIFY_CONTEXT_MISSING({ message: "The environment has not been configured to use Netlify Blobs. Supply siteID and token when creating the store." })
  }
  return { context, siteID, token }
}

function createListPageFetcher(options: NetlifyBlobsStoreConfig, connection: ResolvedNetlifyConnection) {
  const { context, siteID, token } = connection
  const storeName = options.deployScoped
    ? `deploy:${context.deployID}${options.name ? `:${options.name}` : ""}`
    : `site:${options.name}`
  const edgeURL = context.edgeURL
    ? options.consistency === "strong" ? context.uncachedEdgeURL : context.edgeURL
    : undefined
  if (options.consistency === "strong" && context.edgeURL && !edgeURL) {
    throw blobErrorDiagnostics.BLOB_NETLIFY_STRONG_CONSISTENCY_UNAVAILABLE({ message: "Netlify Blobs strong consistency requires an uncached edge URL." })
  }

  return async (parameters: Record<string, string>) => {
    const region = options.deployScoped && edgeURL ? context.primaryRegion : undefined
    if (options.deployScoped && !context.deployID) {
      throw blobErrorDiagnostics.BLOB_NETLIFY_DEPLOY_ID_MISSING({ message: "The environment has not been configured with a Netlify deploy ID." })
    }
    if (options.deployScoped && edgeURL && !region) {
      throw blobErrorDiagnostics.BLOB_NETLIFY_DEPLOY_REGION_MISSING({ message: "Netlify Blobs deploy stores require a primary region when using the edge endpoint." })
    }
    const storePath = `${region ? `region:${region}/` : ""}${siteID}/${storeName}`
    const url = edgeURL
      ? new URL(edgeURL)
      : new URL(`/api/v1/blobs/${storePath}`, context.apiURL ?? "https://api.netlify.com")
    if (edgeURL) url.pathname = `${url.pathname.replace(/\/+$/, "")}/${storePath}`
    for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value)
    if (options.deployScoped && !edgeURL) url.searchParams.set("region", "auto")
    return await fetchWithRetry(url, { headers: { authorization: `Bearer ${token}` } })
  }
}

async function listPage(fetchPage: (parameters: Record<string, string>) => Promise<Response>, options: { cursor?: string, directories?: boolean, prefix?: string }) {
  const parameters: Record<string, string> = {}
  if (options.cursor) parameters.cursor = options.cursor
  if (options.directories) parameters.directories = "true"
  if (options.prefix) parameters.prefix = options.prefix
  const response = await fetchPage(parameters)
  if (response.status === 204 || response.status === 404) {
    await response.body?.cancel()
    return { blobs: [], directories: [] } satisfies NetlifyListPage
  }
  if (response.status !== 200) {
    await response.body?.cancel()
    throw blobErrorDiagnostics.BLOB_NETLIFY_LIST_RESPONSE_INVALID({ message: `Netlify Blobs list failed with status ${response.status}.` })
  }
  const body: unknown = await response.json()
  if (!isPlainObject(body)) {
    throw blobErrorDiagnostics.BLOB_NETLIFY_LIST_RESPONSE_INVALID({ message: "Netlify Blobs list returned an invalid response." })
  }
  const blobs = Object.hasOwn(body, "blobs") ? readProperty(body, "blobs") : []
  const directories = Object.hasOwn(body, "directories") ? readProperty(body, "directories") : []
  const nextCursor = readProperty(body, "next_cursor")
  if (
    !Array.isArray(blobs)
    || !Array.isArray(directories)
    || (nextCursor !== undefined && !isString(nextCursor))
  ) {
    throw blobErrorDiagnostics.BLOB_NETLIFY_LIST_RESPONSE_INVALID({ message: "Netlify Blobs list returned an invalid response." })
  }
  const normalizedBlobs: NetlifyListBlob[] = []
  for (const value of blobs) {
    const etag = readProperty(value, "etag")
    const key = readProperty(value, "key")
    if (!isString(etag) || !isString(key)) {
      throw blobErrorDiagnostics.BLOB_NETLIFY_LIST_RESPONSE_INVALID({ message: "Netlify Blobs list returned an invalid response." })
    }
    const blob: NetlifyListBlob = { etag, key }
    const size = readProperty(value, "size")
    if (size !== undefined && (!isNumber(size) || !Number.isFinite(size) || size < 0)) {
      throw blobErrorDiagnostics.BLOB_NETLIFY_LIST_RESPONSE_INVALID({ message: "Netlify Blobs list returned an invalid response." })
    }
    if (isNumber(size)) blob.size = size
    for (const field of ["last_modified", "lastModified", "uploaded_at", "uploadedAt"] as const) {
      const timestamp = readProperty(value, field)
      if (timestamp !== undefined && !isString(timestamp)) {
        throw blobErrorDiagnostics.BLOB_NETLIFY_LIST_RESPONSE_INVALID({ message: "Netlify Blobs list returned an invalid response." })
      }
      if (isString(timestamp)) blob[field] = timestamp
    }
    normalizedBlobs.push(blob)
  }
  if (!directories.every(isString)) {
    throw blobErrorDiagnostics.BLOB_NETLIFY_LIST_RESPONSE_INVALID({ message: "Netlify Blobs list returned an invalid response." })
  }
  return {
    blobs: normalizedBlobs,
    directories,
    next_cursor: isString(nextCursor) ? nextCursor : undefined,
  }
}

function encodeCursor(cursor: FoldedCursor) {
  return encodeBase64Url(JSON.stringify(cursor))
}

function createStore(options: NetlifyBlobsStoreConfig, connection: ResolvedNetlifyConnection) {
  const { context, siteID, token } = connection
  const clientOptions = {
    apiURL: context.apiURL,
    consistency: options.consistency,
    edgeURL: context.edgeURL,
    siteID,
    token,
    uncachedEdgeURL: context.uncachedEdgeURL,
  }
  if (!options.deployScoped) return getStore({ ...clientOptions, name: options.name })

  const previousContext = globalThis.netlifyBlobsContext
  globalThis.netlifyBlobsContext = encodeBase64(JSON.stringify({ ...context, siteID, token }))
  try {
    return getDeployStore({ ...clientOptions, name: options.name })
  }
  finally {
    globalThis.netlifyBlobsContext = previousContext
  }
}

function toBlobObject(
  pathname: string,
  etag: string | undefined,
  metadata: StoredMetadata = {},
): BlobObject {
  const envelope = metadataEnvelope(metadata)
  const contentType = envelope === "files-sdk"
    ? metadata.__contentType
    : envelope === "legacy" ? metadata.contentType : undefined
  let customMetadata = rawCustomMetadata(metadata, envelope)
  if (isStringRecord(metadata.customMetadata)) customMetadata = { ...customMetadata, ...metadata.customMetadata }
  if (isStringRecord(metadata.__user)) customMetadata = { ...customMetadata, ...metadata.__user }
  const metadataSize = envelope === "files-sdk"
    ? metadata.__size
    : envelope === "legacy" ? metadata.size : undefined
  const uploadedAt = envelope === "files-sdk"
    ? new Date(metadata.__lastModified!)
    : envelope === "legacy" ? new Date(metadata.uploadedAt!) : new Date(0)
  return {
    contentType,
    etag,
    metadata: customMetadata,
    pathname,
    ...(metadataSize === undefined ? {} : { size: metadataSize }),
    uploadedAt,
  }
}

function listedBlobObject(listed: NetlifyListBlob): BlobObject {
  const uploadedAt = listed.uploaded_at ?? listed.uploadedAt ?? listed.last_modified ?? listed.lastModified
  return {
    contentType: undefined,
    etag: listed.etag,
    metadata: {},
    pathname: listed.key,
    ...(listed.size === undefined ? {} : { size: listed.size }),
    uploadedAt: uploadedAt ? new Date(uploadedAt) : new Date(0),
  }
}

async function normalizeBody(body: BlobPutBody) {
  if (body instanceof ReadableStream) return await new Response(body as never).arrayBuffer()
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice().buffer
  return body
}

export function createDriver(options: NetlifyBlobsStoreConfig): BlobDriverAdapter<NetlifyBlobsStoreConfig> {
  const connection = resolveNetlifyConnection(options)
  const store = createStore(options, connection)
  const fetchListPage = createListPageFetcher(options, connection)
  type Condition = { onlyIfMatch: string } | { onlyIfNew: true }
  function write(pathname: string, body: BlobPutBody, putOptions: BlobPutOptions): Promise<BlobObject>
  function write(pathname: string, body: BlobPutBody, putOptions: BlobPutOptions, condition: Condition): Promise<BlobObject | null>
  async function write(pathname: string, body: BlobPutBody, putOptions: BlobPutOptions, condition?: Condition): Promise<BlobObject | null> {
    const normalizedBody = await normalizeBody(body)
    const contentType = putOptions.contentType
      || (isBlob(normalizedBody) ? normalizedBody.type : undefined)
      || "application/octet-stream"
    const size = typeof normalizedBody === "string"
      ? new TextEncoder().encode(normalizedBody).byteLength
      : isBlob(normalizedBody)
        ? normalizedBody.size
        : normalizedBody.byteLength
    const uploadedAt = new Date()
    const metadata: StoredMetadata = {
      __contentType: contentType,
      __lastModified: uploadedAt.getTime(),
      __size: size,
      __user: putOptions.metadata,
    }
    const result = await store.set(pathname, normalizedBody, { metadata, ...condition })
    return condition && !result.modified ? null : toBlobObject(pathname, result.etag, metadata)
  }

  return {
    name: options.driver,
    options,
    capabilities: netlifyBlobsCapabilities,
    async delete(pathnames) {
      await Promise.all(toArray(pathnames).map(pathname => store.delete(pathname)))
    },
    async get(pathname) {
      const result = await store.getWithMetadata(pathname, { consistency: options.consistency, type: "blob" })
      if (!result) return null
      const metadata = result.metadata as StoredMetadata
      const envelope = metadataEnvelope(metadata)
      const contentType = envelope === "files-sdk"
        ? metadata.__contentType
        : envelope === "legacy" ? metadata.contentType : undefined
      return new Blob([result.data], { type: contentType ?? result.data.type })
    },
    async getArrayBuffer(pathname) {
      const result = await store.getWithMetadata(pathname, { consistency: options.consistency, type: "arrayBuffer" })
      return result?.data || null
    },
    async getBounded(pathname, maxBytes) {
      const result = await store.getWithMetadata(pathname, { consistency: options.consistency, type: "stream" })
      if (!result) return null
      const { contentType, size } = toBlobObject(pathname, result.etag, result.metadata as StoredMetadata)
      const bytes = await readBlobBytes(pathname, maxBytes, result.data, size)
      return new Blob([bytes], { type: contentType ?? "" })
    },
    async head(pathname) {
      const result = await store.getMetadata(pathname, { consistency: options.consistency })
      return result ? toBlobObject(pathname, result.etag, result.metadata as StoredMetadata) : null
    },
    async list(listOptions = {}) {
      const cursor = decodeCursor(listOptions.cursor)
      const limit = listOptions.limit ?? 1000
      const selected: NetlifyListBlob[] = []
      const folders = new Set<string>()
      let hasMore = false
      let nextCursor: FoldedCursor | undefined
      let providerCursor = cursor.providerCursor
      const seenProviderCursors = new Set<string>(providerCursor ? [providerCursor] : [])
      let startIndex = cursor.index
      let directoriesConsumed = cursor.directoriesConsumed
      while (true) {
        const pageCursor = providerCursor
        const page = await listPage(fetchListPage, {
          cursor: pageCursor,
          directories: listOptions.folded,
          prefix: listOptions.prefix,
        })
        const blobs = page.blobs ?? []
        if (startIndex > 0 && startIndex >= blobs.length) {
          throw blobErrors.BLOB_INVALID_CURSOR()
        }
        const consumeDirectories = !directoriesConsumed && (blobs.length === 0 || selected.length < limit || limit === 0)
        if (consumeDirectories) {
          for (const directory of page.directories ?? []) folders.add(directory)
          directoriesConsumed = limit > 0
        }
        for (let blobIndex = startIndex; blobIndex < blobs.length; blobIndex++) {
          if (selected.length === limit) {
            hasMore = true
            nextCursor = { directoriesConsumed, index: blobIndex, providerCursor: pageCursor }
            break
          }
          selected.push(blobs[blobIndex]!)
        }
        if (hasMore) break
        if (!page.next_cursor) break
        if (seenProviderCursors.has(page.next_cursor)) {
          throw blobErrorDiagnostics.BLOB_LIST_CURSOR_REPEATED({ message: "Netlify Blobs listing returned a repeated pagination cursor." })
        }
        seenProviderCursors.add(page.next_cursor)
        providerCursor = page.next_cursor
        startIndex = 0
        directoriesConsumed = false
      }
      return {
        cursor: hasMore && nextCursor ? encodeCursor(nextCursor) : null,
        folders: listOptions.folded ? [...folders] : [],
        items: selected.map(listedBlobObject),
      }
    },
    put: (pathname, body, putOptions = {}) => write(pathname, body, putOptions),
    putIf: (pathname, body, putOptions, condition) => write(pathname, body, putOptions, condition.type === "create" ? { onlyIfNew: true } : { onlyIfMatch: condition.etag }),
  }
}
