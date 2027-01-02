import { literal, object, parse, string } from "valibot"

import { toArray } from "@vite-hub/internal/arrays"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { vitehubOwnedPrefix } from "@vite-hub/internal/owned-paths"
import { logFailure } from "@vite-hub/internal/runtime/request-log"

import { blobError, blobResult } from "./errors.ts"
import { createUploadHandler, handleBlobMultipartUpload, handleBlobUpload, validateMultipartParts } from "./upload.ts"

export { handleBlobMultipartUpload, handleBlobUpload }
export { createLazyBlobMedia } from "./media/lazy.ts"
export { blobStoreMode, readonlyBlobStorage } from "./readonly.ts"

import { parseDuration } from "@vite-hub/runtime"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { byteRangeBounds } from "./internal/byte-range.ts"
import type { Result } from "@vite-hub/runtime"

import type { BlobCapabilities } from "./capabilities.ts"
import type { BlobDeletePrefixOptions, BlobDeletePrefixResult, BlobDriverAdapter, BlobDriverMultipartUpload, BlobDriverPutCondition, BlobDriverStream, BlobErrorCode, BlobGetOptions, BlobListOptions, BlobMultipartUpload, BlobObject, BlobPutOptions, BlobServeResponseOptions, BlobSignOptions, BlobStorage } from "./types.ts"
import type { BlobImagesOptions, BlobImageTransformer } from "./media/types.ts"
import { blobErrorDiagnostics, blobErrors } from "./error-diagnostics.ts"
import { blobDriverCapabilities } from "./internal/driver-capabilities.ts"
import { downloadDisposition, isActiveContentType } from "./internal/active-content.ts"
import { checkBlobReadSize, readBlobBytes } from "./internal/bounded-read.ts"
import { matchesETag, parseByteRange, selectByteRange } from "./internal/serve-request.ts"
import { canonicalVariantKey, edgeCacheKey, keepInEdgeCache, matchEdgeCache } from "./internal/edge-cache.ts"
import isBlob from "./internal/is-blob.ts"
import { fitsDerivedStreamHeader, readDerivedHeader, readDerivedStreamHeader } from "./internal/derived-header.ts"
import { withHostPathnameLimits } from "./internal/host-limits.ts"
import { emitBlobUpload } from "./internal/upload-event.ts"
import { assertValidPathname, checkBlobPath, checkPathname, decodePathname, isInternalPath, isReservedPath, pathnameIssue, resolvedParts } from "./internal/pathname.ts"
import { blobSizeToBytes } from "./internal/size.ts"
import { createBlobMedia, type BlobPrepareDerivedInput, type MediaVariantPlan } from "./media/records.ts"
import { resolveBlobImages } from "./media/transformers.ts"

const maxPartNumber = 10_000

const blobStorageHealthChecks = new WeakMap<BlobStorage, () => Promise<void>>()

export function registerBlobStorageHealthCheck(storage: BlobStorage, check: () => Promise<void>): void {
  blobStorageHealthChecks.set(storage, check)
}

export async function checkBlobStorageHealth(storage: BlobStorage): Promise<void> {
  const check = blobStorageHealthChecks.get(storage)
  if (check) return check()
  const [error] = await storage.head("vitehub-health-check")
  if (error) throw error
}

export async function checkBlobDriverHealth(driver: BlobDriverAdapter<unknown>): Promise<void> {
  if (driver.checkHealth) await driver.checkHealth()
  else if (driver.name === "s3") await driver.list({ limit: 1 })
  else await driver.head("vitehub-health-check")
}

/** Give a driver's multipart upload the `[error, value]` result contract. */
export function toBlobMultipartUpload(upload: BlobDriverMultipartUpload, store: string): BlobMultipartUpload {
  return {
    pathname: upload.pathname,
    uploadId: upload.uploadId,
    abort: () => blobResult("multipart", store, () => upload.abort()),
    complete: (parts, options) => {
      validateMultipartParts(parts)
      return blobResult("multipart", store, () => upload.complete(parts)).then(async (result) => {
        if (!result[0] && options?.events !== false) await emitBlobUpload(store, result[1])
        return result
      })
    },
    uploadPart(partNumber, body) {
      if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > maxPartNumber) {
        return Promise.resolve([blobErrors.BLOB_MULTIPART_PART_NUMBER_INVALID({ partNumber: String(partNumber) }), undefined])
      }
      return blobResult("multipart", store, () => upload.uploadPart(partNumber, body))
    },
  }
}

function unsupported(capabilities: BlobCapabilities, operation: keyof BlobCapabilities): Result<never, BlobErrorCode> {
  return [unsupportedOperation("BLOB", capabilities, operation), undefined]
}

function unsupportedPutOption(capabilities: BlobCapabilities, options: BlobPutOptions): Result<never, BlobErrorCode> | undefined {
  if (options.metadata && Object.keys(options.metadata).length && !capabilities.metadata) return unsupported(capabilities, "metadata")
  if (options.cacheControl && !capabilities.cacheControl) return unsupported(capabilities, "cacheControl")
}

function missingSignCapability(capabilities: BlobCapabilities, options: BlobSignOptions): keyof BlobCapabilities | undefined {
  if (options.method === "GET") return capabilities.signGet ? undefined : "signGet"
  if (options.contentLength !== undefined && !capabilities.signContentLength) return "signContentLength"
  if (options.createOnly && !capabilities.signCreateOnly) return "signCreateOnly"
  if (options.maxSize !== undefined && !capabilities.signMaxSize) return "signMaxSize"
  return capabilities.signPut ? undefined : "signPut"
}

function checkRequestPathname(pathname: string, options?: { prefix?: boolean }): Result<string, BlobErrorCode> {
  return checkPathname(decodePathname(pathname), options)
}

function normalizePathname(pathname: string, options?: { prefix?: boolean }): string {
  return assertValidPathname(decodePathname(pathname), options)
}

function checkWritablePath(pathname: string, operation: string): Result<string, BlobErrorCode> {
  return isReservedPath(pathname)
    ? [blobErrors.BLOB_RESERVED_PATH({ operation, pathname }), undefined]
    : [undefined, pathname]
}

function checkWritableRequestPath(pathname: string, operation: string): Result<string, BlobErrorCode> {
  const [error, path] = checkRequestPathname(pathname)
  return error ? [error, undefined] : checkWritablePath(path, operation)
}

function checkWritableBlobPath(pathname: string, options: { addRandomSuffix?: boolean, prefix?: string }, operation: string): Result<string, BlobErrorCode> {
  const [decodeError, decoded] = checkRequestPathname(pathname)
  if (decodeError) return [decodeError, undefined]
  const [pathError, path] = checkBlobPath(decoded, options)
  return pathError ? [pathError, undefined] : checkWritablePath(path, operation)
}

function putAccessError(options: object) {
  return Object.hasOwn(options, "access") ? blobErrors.BLOB_PUT_ACCESS_INVALID() : undefined
}

function blobErrorResponse(request: Request, options: BlobServeResponseOptions, status: 400 | 404 | 405, error: string, allow?: string): Response {
  const headers = new Headers()
  for (const [name, value] of new Headers(options.headers)) {
    if (name.startsWith("access-control-")) headers.set(name, value)
  }
  if (allow) headers.set("Allow", allow)
  const response = Response.json({ error }, { headers, status })
  return request.method === "HEAD" ? new Response(null, { headers: response.headers, status }) : response
}

async function sha256Hex(data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", data)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}

function hashCacheKey(value: unknown): Promise<string> {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(value)))
}

async function hashBlob(body: Blob): Promise<string> {
  return sha256Hex(await body.arrayBuffer())
}

const deleteBatchSize = 100
const derivedRootPrefix = `${vitehubOwnedPrefix}derived/`

async function derivedCachePrefix(pathname: string): Promise<string> {
  return `${derivedRootPrefix}${await hashCacheKey(pathname)}/`
}

function parseDerivedMetadata(text: string, fingerprint: string): { fingerprint: string, type: string } | undefined {
  try {
    return parse(object({ fingerprint: literal(fingerprint), type: string() }), JSON.parse(text))
  }
  catch {
    return undefined
  }
}

async function readDerived(cache: Blob | null, fingerprint: string): Promise<Blob | null> {
  if (!cache) return null
  const header = await readDerivedHeader(cache)
  if (!header) return null
  const metadata = parseDerivedMetadata(header.text, fingerprint)
  return metadata ? cache.slice(header.bodyOffset, cache.size, metadata.type) : null
}

async function readDerivedStream(read: BlobDriverStream, fingerprint: string): Promise<{ body: ReadableStream<Uint8Array>, size: number, type: string } | null> {
  const header = await readDerivedStreamHeader(read.body)
  if (!header) return null
  const metadata = parseDerivedMetadata(header.text, fingerprint)
  const size = read.object.size - header.bodyOffset
  if (!metadata || !Number.isSafeInteger(size) || size < 0) {
    await header.body.cancel()
    return null
  }
  return { body: header.body, size, type: metadata.type }
}

const knownContentTypes = new Map<string, string>([
  [".avif", "image/avif"],
  [".css", "text/css; charset=utf-8"],
  [".csv", "text/csv; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".mp3", "audio/mpeg"],
  [".mp4", "video/mp4"],
  [".pdf", "application/pdf"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".vtt", "text/vtt; charset=utf-8"],
  [".wav", "audio/wav"],
  [".webm", "video/webm"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
])

function guessContentType(pathname: string): string {
  const filename = pathname.split("/").pop() || ""
  const dotIndex = filename.lastIndexOf(".")
  const extension = dotIndex > 0 ? filename.slice(dotIndex).toLowerCase() : ""
  return knownContentTypes.get(extension) ?? "application/octet-stream"
}

function notModified(headers: Headers): Response {
  for (const name of ["content-length", "content-type", "content-encoding", "transfer-encoding"]) headers.delete(name)
  headers.set("X-Content-Type-Options", "nosniff")
  return new Response(null, { headers, status: 304 })
}

/** Options of `createBlobStorage()`. The runtime fills them from the `blob` configuration. */
export interface BlobStorageOptions {
  /** Image variants. A transformer object plugs in another image service. `false` disables transforms but keeps explicit crop replacements. */
  images?: BlobImagesOptions | BlobImageTransformer | false
  /** Served URL of a pathname, added to media records. */
  url?: (pathname: string) => string | undefined | Promise<string | undefined>
}

function warnRemoteStore(options: { bucketName?: unknown, driver?: unknown, remote?: unknown } | undefined, store: string): void {
  if (options?.remote !== true) return
  const bucket = typeof options.bucketName === "string" && options.bucketName ? ` ${options.bucketName}` : ""
  const target = options.driver === "vercel"
    ? "Vercel Blob store"
    : options.driver === "cloudflare" ? `R2 bucket${bucket}` : `\`${String(options.driver)}\` store`
  console.warn(`[vitehub] Blob store "${store}" is remote: \`vite dev\` uses the real ${target}. Writes change real data.`)
}

export function createBlobStorage(hostDriver: BlobDriverAdapter<any>, store: string = hostDriver.name, options: BlobStorageOptions = {}): BlobStorage {
  warnRemoteStore(hostDriver.options, store)
  const driver = withHostPathnameLimits(hostDriver)
  const pendingTransforms = new Map<string, Promise<Blob | undefined | false>>()
  const canonical = (pathname: string) => driver.canonicalPathname?.(pathname) ?? pathname
  function logCacheFailure(op: string, message: string, error: unknown, fallback: () => void, request?: Request) {
    logFailure({ field: "blob", fields: { op, store, driver: hostDriver.name }, message, error, ...(request ? { request } : {}) }, fallback)
  }
  async function listPrefixPaths(prefix: string, include?: (pathname: string) => boolean): Promise<string[]> {
    const paths: string[] = []
    let cursor: string | undefined
    do {
      const page = await driver.list({ prefix, cursor })
      for (const object of page.items) {
        if (!include || include(object.pathname)) paths.push(object.pathname)
      }
      cursor = page.cursor ?? undefined
    } while (cursor)
    return paths
  }
  async function readVisiblePath<T>(pathname: string, op: "get" | "head", load: (normalizedPath: string) => Promise<T | null>): Promise<Result<T | null, BlobErrorCode>> {
    const [pathError, normalizedPathname] = checkRequestPathname(pathname)
    if (pathError) return [pathError, undefined]
    if (isInternalPath(normalizedPathname)) return [undefined, null]
    return blobResult(op, store, () => load(normalizedPathname))
  }
  async function mayHaveDerivedObjects(): Promise<boolean> {
    try {
      const page = await driver.list({ prefix: derivedRootPrefix, limit: 1 })
      return page.items.length > 0 || Boolean(page.cursor)
    }
    catch (error) {
      logCacheFailure("derived-cache-cleanup", "Blob derived cache cleanup failed", error, () => console.error("[vitehub/blob] Derived cache cleanup failed", error))
      return true
    }
  }
  async function clearDerived(pathname: string) {
    try {
      const paths = await listPrefixPaths(await derivedCachePrefix(canonical(pathname)))
      if (paths.length) await driver.delete(paths)
    }
    catch (error) {
      logCacheFailure("derived-cache-cleanup", "Blob derived cache cleanup failed", error, () => console.error("[vitehub/blob] Derived cache cleanup failed", error))
    }
  }
  async function deletePrefix(options: BlobDeletePrefixOptions): Promise<Result<BlobDeletePrefixResult, BlobErrorCode>> {
    const [prefixError, normalizedPrefix = ""] = typeof options.prefix === "string" ? checkRequestPathname(options.prefix, { prefix: true }) : [undefined, ""]
    if (prefixError) return [prefixError, undefined]
    if (!normalizedPrefix) return [blobErrors.BLOB_DELETE_PREFIX_EMPTY(), undefined]
    const reservedPrefix = resolvedParts(normalizedPrefix).length > 1 && isReservedPath(normalizedPrefix)
    return blobResult("delete", store, async () => {
      const paths = await listPrefixPaths(normalizedPrefix, path => !isInternalPath(path) && (reservedPrefix || !isReservedPath(path)))
      if (!paths.length) return { deleted: 0 }
      const checkDerived = paths.length === 1 || await mayHaveDerivedObjects()
      for (let index = 0; index < paths.length; index += deleteBatchSize) {
        const batch = paths.slice(index, index + deleteBatchSize)
        await driver.delete(batch)
        if (checkDerived) await mapWithLimit(batch, 16, clearDerived)
      }
      return { deleted: paths.length }
    })
  }
  function deleteObjects(pathnames: string | string[]): Promise<Result<void, BlobErrorCode>>
  function deleteObjects(options: BlobDeletePrefixOptions): Promise<Result<BlobDeletePrefixResult, BlobErrorCode>>
  async function deleteObjects(target: string | string[] | BlobDeletePrefixOptions): Promise<Result<void | BlobDeletePrefixResult, BlobErrorCode>> {
    if (typeof target === "object" && !Array.isArray(target)) return deletePrefix(target)
    const normalizedPathnames: string[] = []
    for (const value of toArray(target)) {
      const [pathError, normalized] = checkRequestPathname(value)
      if (pathError) return [pathError, undefined]
      normalizedPathnames.push(normalized)
    }
    return blobResult("delete", store, async () => {
      await driver.delete(normalizedPathnames)
      if (!normalizedPathnames.length) return
      if (normalizedPathnames.length === 1 || await mayHaveDerivedObjects()) {
        await mapWithLimit(normalizedPathnames, 16, clearDerived)
      }
    })
  }
  async function sourceMatches(pathname: string, meta: BlobObject, version: string | undefined) {
    const current = await driver.head(pathname, { fresh: true })
    if (!current || current.contentType !== meta.contentType) return false
    if (meta.etag) return current.etag === meta.etag
    const body = await driver.get(pathname, { fresh: true })
    return Boolean(body && await hashBlob(body) === version)
  }
  async function writeDerivative(pathname: string, key: string, hadCached: boolean, fingerprint: string, transformKey: string, derived: Blob) {
    if (hadCached) await driver.delete([key])
    await driver.put(key, new Blob([
      JSON.stringify({ fingerprint, key: transformKey, type: derived.type }), "\n", derived,
    ]), {
      contentType: "application/octet-stream",
    })
    if (!await driver.head(pathname, { fresh: true })) await driver.delete([key])
  }
  async function prepareDerived({ body, fresh, meta, pathname, sourceHash, transform }: BlobPrepareDerivedInput): Promise<void> {
    const sourcePath = canonical(pathname)
    const sourceVersion = meta.etag ?? await hashBlob(body)
    if (!meta.etag && sourceHash && sourceVersion !== sourceHash) return
    const fingerprint = await hashCacheKey([sourcePath, sourceVersion, meta.contentType, transform.key])
    const etag = `"${fingerprint}"`
    const cachePath = `${await derivedCachePrefix(sourcePath)}${await hashCacheKey(transform.key)}`
    let hadCached = false
    if (!fresh) {
      if (driver.getStream && fitsDerivedStreamHeader(transform.key, etag)) {
        const read = await driver.getStream(cachePath)
        if (read) {
          hadCached = true
          const cached = await readDerivedStream(read, etag)
          if (cached) {
            await cached.body.cancel()
            return
          }
        }
      }
      else {
        const cached = await driver.get(cachePath)
        hadCached = Boolean(cached)
        if (await readDerived(cached, etag)) return
      }
    }
    const derived = await transform.run(body)
    if (await sourceMatches(pathname, meta, sourceVersion)) {
      await writeDerivative(pathname, cachePath, hadCached, etag, transform.key, derived)
    }
  }
  const resolvedImages = resolveBlobImages(options.images)
  const media = createBlobMedia({
    clearDerived,
    derivedPrefix: derivedCachePrefix,
    driver,
    images: resolvedImages,
    normalizePathname: pathname => normalizePathname(pathname, { prefix: true }),
    prepareDerived,
    storage: {
      serve: (request, path, options) => storage.serve(request, path, options),
      copy: (from, to, copyOptions) => storage.copy(from, to, copyOptions),
      delete: deleteObjects,
      list: listOptions => storage.list(listOptions),
      put: (pathname, body, putOptions) => storage.put(pathname, body, putOptions),
    },
    store,
    ...(options.url ? { url: options.url } : {}),
  })
  async function copyByReading(from: string, to: string) {
    const object = await driver.head(from)
    const body = object && await driver.get(from)
    if (!object || !body) return null
    const metadata = Object.keys(object.metadata).length ? { metadata: object.metadata } : {}
    return driver.put(to, body, {
      ...(object.cacheControl ? { cacheControl: object.cacheControl } : {}),
      ...(object.contentType ? { contentType: object.contentType } : {}),
      ...metadata,
    })
  }
  const storage: BlobStorage = {
    get capabilities() {
      return blobDriverCapabilities(driver)
    },
    media,
    async copy(from, to, options = {}) {
      const [sourceError, source] = checkRequestPathname(from)
      if (sourceError) return [sourceError, undefined]
      const [targetError, target] = checkWritableBlobPath(to, {}, "copy")
      if (targetError) return [targetError, undefined]
      const [error, copied] = await blobResult("copy", store, async (): Promise<BlobObject | "conflict" | null> => {
        if (canonical(source) === canonical(target)) return driver.head(source)
        if (!options.overwrite && await driver.head(target)) return "conflict"
        return driver.copy ? driver.copy(source, target) : copyByReading(source, target)
      })
      if (error) return [error, undefined]
      if (copied === "conflict") {
        return [blobError("BLOB_CONFLICT", "copy", store, { detail: `Blob ${target} already exists in the "${store}" store. Pass { overwrite: true } to replace it.` }), undefined]
      }
      if (!copied) return [blobError("BLOB_NOT_FOUND", "copy", store, { detail: `Blob ${source} was not found in the "${store}" store.` }), undefined]
      return [undefined, copied]
    },
    async createMultipartUpload(pathname, options = {}) {
      const capabilities = blobDriverCapabilities(driver)
      if (!capabilities.multipart || !driver.createMultipartUpload) return unsupported(capabilities, "multipart")
      const unsupportedOption = unsupportedPutOption(capabilities, options)
      if (unsupportedOption) return unsupportedOption
      const accessError = putAccessError(options)
      if (accessError) return [accessError, undefined]
      const [pathError, normalizedPath] = checkWritableBlobPath(pathname, options, "multipart")
      if (pathError) return [pathError, undefined]
      const contentType = options.contentType || guessContentType(normalizedPath)
      return blobResult("multipart", store, async () => toBlobMultipartUpload(
        await driver.createMultipartUpload!(normalizedPath, { ...options, contentType }),
        store,
      ))
    },
    handleMultipartUpload: (event, options) => handleBlobMultipartUpload(storage, event, options, store),
    handleUpload: createUploadHandler((event, options) => handleBlobUpload(storage, event, options, store)),
    async resumeMultipartUpload(pathname, uploadId) {
      const capabilities = blobDriverCapabilities(driver)
      if (!capabilities.multipart || !driver.resumeMultipartUpload) return unsupported(capabilities, "multipart")
      const [pathError, normalizedPath] = checkWritableRequestPath(pathname, "multipart")
      if (pathError) return [pathError, undefined]
      return blobResult("multipart", store, async () => toBlobMultipartUpload(
        await driver.resumeMultipartUpload!(normalizedPath, uploadId),
        store,
      ))
    },
    delete: deleteObjects,
    async get(pathname: string, { maxBytes }: BlobGetOptions = {}) {
      if (maxBytes !== undefined && !(Number.isSafeInteger(maxBytes) && maxBytes >= 0)) {
        const [pathError] = checkRequestPathname(pathname)
        return [pathError ?? blobErrors.BLOB_READ_LIMIT_INVALID({ maxBytes: String(maxBytes) }), undefined]
      }
      return readVisiblePath(pathname, "get", async (normalizedPathname) => {
        if (maxBytes === undefined) return driver.get(normalizedPathname)
        if (driver.getBounded) return driver.getBounded(normalizedPathname, maxBytes)
        if (driver.getStream) {
          const read = await driver.getStream(normalizedPathname)
          if (!read) return null
          const bytes = await readBlobBytes(normalizedPathname, maxBytes, read.body, read.object.size)
          return new Blob([bytes], { type: read.object.contentType ?? "" })
        }
        const object = await driver.head(normalizedPathname)
        if (!object) return null
        checkBlobReadSize(normalizedPathname, maxBytes, object.size)
        const file = await driver.get(normalizedPathname)
        checkBlobReadSize(normalizedPathname, maxBytes, file?.size)
        return file
      })
    },
    stream(pathname, options = {}) {
      return readVisiblePath(pathname, "get", async (normalizedPathname) => {
        if (driver.getStream) return await driver.getStream(normalizedPathname, { range: options.range }) || null
        const object = await driver.head(normalizedPathname)
        const body = object && await driver.get(normalizedPathname)
        if (!object || !body) return null
        const bounds = options.range ? byteRangeBounds(options.range, body.size) : { start: 0, end: body.size - 1 }
        return { body: (bounds ? body.slice(bounds.start, bounds.end + 1) : new Blob([])).stream(), object: { ...object, size: body.size } }
      })
    },
    url: pathname => readVisiblePath(pathname, "get", async normalizedPathname => await driver.url?.(normalizedPathname) ?? await options.url?.(normalizedPathname) ?? null),
    head: pathname => readVisiblePath(pathname, "head", normalizedPathname => driver.head(normalizedPathname)),
    async list(options: BlobListOptions = {}) {
      if (options.limit !== undefined && !(Number.isSafeInteger(options.limit) && options.limit >= 0))
        return [blobErrors.BLOB_LIST_LIMIT_INVALID({ limit: String(options.limit) }), undefined]
      const [prefixError, normalizedPrefix] = options.prefix ? checkRequestPathname(options.prefix, { prefix: true }) : [undefined, options.prefix]
      if (prefixError) return [prefixError, undefined]
      return blobResult("list", store, () => driver.list({
        ...options,
        prefix: normalizedPrefix,
      }))
    },
    async put(pathname, body, options = {}) {
      const accessError = putAccessError(options)
      if (accessError) return [accessError, undefined]
      const { ifMatch, overwrite, events, ...putOptions } = options
      const condition: BlobDriverPutCondition | undefined = overwrite === false
        ? { type: "create" }
        : ifMatch === undefined ? undefined : { etag: ifMatch, type: "replace" }
      const capabilities = blobDriverCapabilities(driver)
      if (condition?.type === "create" && (!capabilities.createOnly || !driver.putIf)) return unsupported(capabilities, "createOnly")
      if (condition?.type === "replace" && (!capabilities.ifMatch || !driver.putIf)) return unsupported(capabilities, "ifMatch")
      const unsupportedOption = unsupportedPutOption(capabilities, putOptions)
      if (unsupportedOption) return unsupportedOption
      const [pathError, normalizedPath] = checkWritableBlobPath(pathname, putOptions, "put")
      if (pathError) return [pathError, undefined]
      const contentType = putOptions.contentType || (isBlob(body) ? body.type : undefined) || guessContentType(normalizedPath)
      const [error, object] = await blobResult("put", store, async () => condition
        ? driver.putIf!(normalizedPath, body, { ...putOptions, contentType }, condition)
        : driver.put(normalizedPath, body, { ...putOptions, contentType }))
      if (error) return [error, undefined]
      if (!object) {
        return [blobError("BLOB_CONFLICT", "put", store, {
          detail: condition?.type === "create"
            ? `Blob ${normalizedPath} already exists in the "${store}" store, and the put() had \`overwrite: false\`.`
            : `Blob ${normalizedPath} in the "${store}" store does not have the \`ifMatch\` ETag of the put(). Another writer changed or deleted it.`,
        }), undefined]
      }
      if (events !== false) await emitBlobUpload(store, object, error => logCacheFailure("put", "Blob stored an object but could not save its upload event.", error, () => console.warn("[vitehub] Blob stored an object but could not save its upload event.")))
      return [undefined, object]
    },
    async sign(pathname, options) {
      const expiresIn = typeof options.expiresIn === "string" ? parseDuration(options.expiresIn) / 1000 : options.expiresIn
      if (!Number.isInteger(expiresIn) || expiresIn <= 0) return [blobErrors.BLOB_SIGN_EXPIRES_IN_INVALID(), undefined]
      if (options.method === "PUT" && options.maxSize !== undefined && blobSizeToBytes(options.maxSize) === undefined) {
        return [blobErrors.BLOB_SIGN_MAX_SIZE_INVALID({ maxSize: JSON.stringify(options.maxSize) }), undefined]
      }
      if (options.method === "PUT" && options.contentLength !== undefined && !(Number.isSafeInteger(options.contentLength) && options.contentLength >= 0)) {
        return [blobErrors.BLOB_SIGN_CONTENT_LENGTH_INVALID(), undefined]
      }
      const capabilities = blobDriverCapabilities(driver)
      const missing = missingSignCapability(capabilities, options)
      if (missing) return unsupported(capabilities, missing)
      if (!driver.sign) return unsupported(capabilities, options.method === "GET" ? "signGet" : "signPut")
      const [pathError, normalizedPathname] = options.method === "PUT" ? checkWritableRequestPath(pathname, "sign") : checkRequestPathname(pathname)
      if (pathError) return [pathError, undefined]
      return blobResult("sign", store, () => driver.sign!(normalizedPathname, { ...options, expiresIn }, { store }))
    },
    async serve(hostRequest, pathname, options = {}) {
      // SAFETY: A host passes its own web Request. BlobServeRequest is narrower only to accept another declaration of that type.
      const request = hostRequest as Request
      if (request.method !== "GET" && request.method !== "HEAD") {
        return blobErrorResponse(request, options, 405, `Blob serve() answers GET and HEAD, not ${request.method}.`, "GET, HEAD")
      }
      const { edgeCache } = options
      if (edgeCache && (!Number.isSafeInteger(edgeCache.maxAge) || edgeCache.maxAge <= 0)) {
        throw blobErrorDiagnostics.BLOB_EDGE_CACHE_MAX_AGE_INVALID({ message: "`edgeCache.maxAge` must be a positive integer." })
      }
      const decodedPath = decodePathname(pathname)
      const issue = pathnameIssue(decodedPath)
      if (issue) return blobErrorResponse(request, options, 400, `Invalid Blob pathname: it ${issue}.`)
      if (isReservedPath(decodedPath)) return blobErrorResponse(request, options, 404, "Blob not found.")
      const edge = edgeCache && !options.transform
        ? {
            key: edgeCacheKey(
              request,
              store,
              canonical(decodedPath),
              options.variant ? canonicalVariantKey(options.variant, resolvedImages) : undefined,
            ),
            maxAge: edgeCache.maxAge,
          }
        : undefined
      const kept = edge && await matchEdgeCache(request, edge.key, !options.variant)
      if (kept) return keptResponse(kept, options, decodedPath)
      const [error, response] = await serveRequest(request, decodedPath, options)
      if (!error) return edge ? keepInEdgeCache(request, edge.key, response, edge.maxAge) : response
      if (error.code === "BLOB_NOT_FOUND") return blobErrorResponse(request, options, 404, "Blob not found.")
      if (error.code === "BLOB_PATHNAME_TOO_LONG") return blobErrorResponse(request, options, 400, error.message)
      throw error
    },
    store() {
      throw blobErrorDiagnostics.BLOB_STORE_HANDLE_NESTED({ message: "Named Blob stores are only available from the @vite-hub/blob runtime export." })
    },
  }
  async function serveRequest(request: Request, normalizedPath: string, options: BlobServeResponseOptions, attempt = 0): Promise<Result<Response, BlobErrorCode>> {
    if (options.variant && !options.transform) {
      const [error, plan] = await blobResult("serve", store, () => media.planVariant(normalizedPath, options.variant!))
      if (error) return [error, undefined]
      if (plan) {
        const result = await serveObject(request, plan.source, { ...options, transform: plan.transform }, plan, () => serveRequest(request, normalizedPath, options, attempt + 1), attempt)
        const cause = result[0]?.cause
        if (!(plan.fallbackOnPhotonRejection && cause instanceof Error && "code" in cause && cause.code === "BLOB_IMAGE_INPUT_UNSUPPORTED")) return result
      }
    }
    return serveObject(request, normalizedPath, options)
  }
  function responseHeaders(options: BlobServeResponseOptions, normalizedPath: string): Headers {
    const headers = new Headers(options.headers)
    headers.set("Cache-Control", options.cacheControl ?? headers.get("Cache-Control") ?? "private, no-cache")
    const disposition = downloadDisposition(normalizedPath, options.download)
    if (disposition) headers.set("Content-Disposition", disposition)
    return headers
  }
  function keptResponse(kept: Response, options: BlobServeResponseOptions, normalizedPath: string): Response {
    const headers = responseHeaders(options, normalizedPath)
    const etag = kept.headers.get("etag")
    if (etag) headers.set("ETag", etag)
    const contentType = kept.headers.get("content-type") ?? undefined
    sandboxActiveContent(headers, options, contentType)
    if (kept.status === 304) return notModified(headers)
    for (const name of ["content-length", "content-range"]) {
      const value = kept.headers.get(name)
      if (value !== null) headers.set(name, value)
    }
    if (!options.variant || kept.headers.get("accept-ranges") === "bytes") headers.set("Accept-Ranges", "bytes")
    if (contentType) headers.set("Content-Type", contentType)
    headers.set("X-Content-Type-Options", "nosniff")
    return new Response(kept.body, { headers, status: kept.status })
  }
  function sandboxActiveContent(headers: Headers, options: BlobServeResponseOptions, contentType?: string) {
    if (contentType !== undefined && !isActiveContentType(contentType)) return
    const policy = new Headers(options.headers).get("Content-Security-Policy")
    headers.set("Content-Security-Policy", policy ? `${policy}, sandbox` : "sandbox")
  }
  async function serveObject(request: Request, normalizedPath: string, options: BlobServeResponseOptions, plan?: MediaVariantPlan, replan?: () => Promise<Result<Response, BlobErrorCode>>, start = 0): Promise<Result<Response, BlobErrorCode>> {
    for (let attempt = start; attempt < 3; attempt++) {
      const [error, payload] = await blobResult("serve", store, async () => {
        if (!options.transform && driver.getStream && request.method === "GET") {
          const requested = parseByteRange(request.headers.get("range"))
          let read = await driver.getStream(normalizedPath, { range: requested })
          if (read === false) return false
          if (!read) {
            await clearDerived(normalizedPath)
            return
          }
          const { object } = read
          const contentType = object.contentType || guessContentType(normalizedPath)
          const etag = object.etag ? `"${await hashCacheKey([object.etag, object.contentType])}"` : undefined
          const headers = responseHeaders(options, normalizedPath)
          if (etag) headers.set("ETag", etag)
          sandboxActiveContent(headers, options, contentType)
          if (matchesETag(request.headers.get("if-none-match"), etag)) {
            await read.body.cancel()
            return notModified(headers)
          }
          const range = selectByteRange(request, etag, object.size)
          if (requested && !range) {
            await read.body.cancel()
            read = await driver.getStream(normalizedPath, { etag: object.etag })
            if (read === false) return false
            if (!read) return
            if (read.object.etag !== object.etag || read.object.contentType !== object.contentType) {
              await read.body.cancel()
              return false
            }
          }
          headers.set("Accept-Ranges", "bytes")
          headers.set("Content-Type", contentType)
          headers.set("X-Content-Type-Options", "nosniff")
          if (range === "unsatisfiable") {
            await read.body.cancel()
            headers.set("Content-Range", `bytes */${object.size}`)
            headers.set("Content-Length", "0")
            return new Response(null, { headers, status: 416 })
          }
          if (range) {
            headers.set("Content-Range", `bytes ${range.start}-${range.end}/${object.size}`)
            headers.set("Content-Length", String(range.end - range.start + 1))
            return new Response(read.body, { headers, status: 206 })
          }
          headers.set("Content-Length", String(read.object.size))
          return new Response(read.body, { headers })
        }

        const planned = attempt === start ? plan : undefined
        const meta = planned?.object ?? await driver.head(normalizedPath)
        if (!meta) {
          await clearDerived(normalizedPath)
          return
        }

        let etag = meta.etag ? `"${await hashCacheKey([meta.etag, meta.contentType])}"` : undefined
        let sourceVersion = meta.etag
        let cachePath: string | undefined
        let originalBody: Blob | null | undefined = planned?.sourceBody
        if (options.transform) {
          const sourcePath = canonical(normalizedPath)
          if (!sourceVersion) {
            if (originalBody && planned?.sourceHash) {
              sourceVersion = planned.sourceHash
            }
            else {
              originalBody = await driver.get(normalizedPath)
              if (!originalBody) return
              sourceVersion = await hashBlob(originalBody)
              if (planned?.sourceHash && planned.sourceHash !== sourceVersion) return false
            }
          }
          const fingerprint = await hashCacheKey([
            sourcePath, sourceVersion, meta.contentType, options.transform.key,
          ])
          etag = `"${fingerprint}"`
          cachePath = `${await derivedCachePrefix(sourcePath)}${await hashCacheKey(options.transform.key)}`
        }

        async function plannedSourceChanged() {
          if (!planned?.sourceBody) return false
          if (meta?.etag) {
            const snapshot = await driver.head(normalizedPath, { fresh: true })
            return snapshot?.etag !== meta.etag || snapshot?.contentType !== meta.contentType
          }
          const current = await driver.get(normalizedPath)
          return !current || await hashBlob(current) !== sourceVersion
        }

        const headers = responseHeaders(options, normalizedPath)
        if (etag) headers.set("ETag", etag)
        if (!options.transform) sandboxActiveContent(headers, options, meta.contentType || guessContentType(normalizedPath))
        if (["GET", "HEAD"].includes(request.method) && matchesETag(request.headers.get("if-none-match"), etag)) {
          if (await plannedSourceChanged()) return false
          if (options.transform) sandboxActiveContent(headers, options)
          return notModified(headers)
        }

        if (request.method === "HEAD" && !options.transform && meta.contentType
          && meta.size !== undefined && Number.isSafeInteger(meta.size) && meta.size >= 0) {
          headers.set("Accept-Ranges", "bytes")
          headers.set("Content-Length", String(meta.size))
          headers.set("Content-Type", meta.contentType)
          headers.set("X-Content-Type-Options", "nosniff")
          return new Response(null, { headers })
        }

        let hadCached = false
        let body: Blob | null = null
        const getStream = driver.getStream
        if (cachePath && getStream && options.transform && fitsDerivedStreamHeader(options.transform.key, etag!)) {
          const cachedStream = await (async () => {
            try {
              const read = await getStream.call(driver, cachePath)
              if (!read) return null
              hadCached = true
              return await readDerivedStream(read, etag!)
            }
            catch (error) {
              logCacheFailure("transform-cache-read", "Blob transform cache read failed", error, () => console.error("[vitehub/blob] Transform cache read failed", error), request)
              return null
            }
          })()
          if (cachedStream) {
            try {
              if (await plannedSourceChanged()) {
                await cachedStream.body.cancel()
                return false
              }
              const contentType = cachedStream.type || "application/octet-stream"
              headers.set("X-Content-Type-Options", "nosniff")
              headers.set("Content-Length", String(cachedStream.size))
              headers.set("Content-Type", contentType)
              sandboxActiveContent(headers, options, contentType)
            }
            catch (error) {
              await cachedStream.body.cancel()
              throw error
            }
            if (request.method === "HEAD") {
              await cachedStream.body.cancel()
              return new Response(null, { headers })
            }
            return new Response(cachedStream.body, { headers })
          }
        }
        else if (cachePath) {
          const cached = await driver.get(cachePath).catch((error) => {
            logCacheFailure("transform-cache-read", "Blob transform cache read failed", error, () => console.error("[vitehub/blob] Transform cache read failed", error), request)
            return null
          })
          hadCached = Boolean(cached)
          body = await readDerived(cached, etag!)
        }
        else {
          body = await driver.get(normalizedPath)
        }
        const transform = options.transform
        if (body && transform && await plannedSourceChanged()) return false
        if (body && !transform) {
          const snapshot = await driver.head(normalizedPath)
          if (!snapshot) return
          if (snapshot.etag !== meta.etag || snapshot.contentType !== meta.contentType) return false
        }
        if (!body && cachePath && transform) {
          const key = cachePath
          const pendingKey = `${key}:${etag}`
          let pending = pendingTransforms.get(pendingKey)
          if (!pending) {
            const waitUntil = getStandardContext(request).waitUntil
            let persistence: Promise<void> | undefined
            const release = () => { pendingTransforms.delete(pendingKey) }
            pending = (async () => {
              let original: Blob | null | undefined = originalBody
              if (original) {
                if (!planned?.sourceBody) {
                  const snapshot = await driver.head(normalizedPath)
                  if (!snapshot) return
                  if (snapshot.etag !== meta.etag || snapshot.contentType !== meta.contentType) return false as const
                }
              }
              else if (driver.getStream && meta.etag) {
                const read = await driver.getStream(normalizedPath, { etag: meta.etag })
                if (read === false) return false as const
                if (!read) return
                if (read.object.etag !== meta.etag || read.object.contentType !== meta.contentType) {
                  await read.body.cancel()
                  return false as const
                }
                original = new Blob([await new Response(read.body).arrayBuffer()], { type: read.object.contentType || "" })
              }
              else {
                original = await driver.get(normalizedPath)
                if (!original) return
                const snapshot = await driver.head(normalizedPath)
                if (!snapshot) return
                if (snapshot.etag !== meta.etag || snapshot.contentType !== meta.contentType) return false as const
              }
              const derived = await transform.run(original)
              const writeDerived = async () => {
                try {
                  await writeDerivative(normalizedPath, key, hadCached, etag!, transform.key, derived)
                }
                catch (error) {
                  logCacheFailure("transform-cache-write", "Blob transform cache write failed", error, () => console.error("[vitehub/blob] Transform cache write failed", error), request)
                }
              }
              const checkCurrentVersion = () => sourceMatches(normalizedPath, meta, sourceVersion)
              if (waitUntil && !planned?.sourceBody) {
                persistence = (async () => {
                  if (await checkCurrentVersion()) await writeDerived()
                })().catch((error) => {
                  logCacheFailure("transform-cache-write", "Blob transform cache write failed", error, () => console.error("[vitehub/blob] Transform cache write failed", error), request)
                })
                waitUntil(persistence)
                return derived
              }
              const matches = await checkCurrentVersion()
              if (planned?.sourceBody && !matches) return false as const
              if (matches) {
                if (waitUntil) {
                  persistence = writeDerived()
                  waitUntil(persistence)
                }
                else await writeDerived()
              }
              return derived
            })().finally(() => {
              if (persistence) void persistence.then(release, release)
              else release()
            })
            pendingTransforms.set(pendingKey, pending)
          }
          const transformed = await pending
          if (transformed === false) return false
          body = transformed ?? null
        }
        if (!body) return
        let status = 200
        if (!transform) {
          headers.set("Accept-Ranges", "bytes")
          const range = selectByteRange(request, etag, body.size)
          if (range === "unsatisfiable") {
            headers.set("Content-Range", `bytes */${body.size}`)
            body = new Blob([])
            status = 416
          }
          else if (range) {
            headers.set("Content-Range", `bytes ${range.start}-${range.end}/${body.size}`)
            body = body.slice(range.start, range.end + 1, body.type)
            status = 206
          }
        }
        const contentType = transform
          ? body.type || "application/octet-stream"
          : meta.contentType || body.type || guessContentType(normalizedPath)
        headers.set("X-Content-Type-Options", "nosniff")
        headers.set("Content-Length", String(body.size))
        headers.set("Content-Type", contentType)
        sandboxActiveContent(headers, options, contentType)
        return new Response(request.method === "HEAD" ? null : body.stream(), { headers, status })
      })
      if (error) return [error, undefined]
      if (payload === false) {
        if (replan && attempt < 2) return replan()
        continue
      }
      return payload === undefined
        ? [blobError("BLOB_NOT_FOUND", "serve", store), undefined]
        : [undefined, payload]
    }
    return blobResult("serve", store, async () => {
      throw blobErrorDiagnostics.BLOB_OBJECT_CHANGED_DURING_READ({ step: "response" })
    })
  }
  return storage
}
