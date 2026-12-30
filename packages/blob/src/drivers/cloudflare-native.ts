import { byteRangeBounds } from "../internal/byte-range.ts"
import { readBlobBytes } from "../internal/bounded-read.ts"
import { getActiveCloudflareBinding } from "../runtime/state.ts"
import { cloudflareBindingCapabilities, r2SignContext } from "./cloudflare-runtime.ts"

import { AwsClient } from "aws4fetch"

import type { BlobDriverAdapter, BlobDriverByteRange, BlobDriverMultipartUpload, BlobDriverStreamOptions, BlobListOptions, BlobListResult, BlobMultipartPart, BlobObject, BlobPutBody, BlobPutOptions, BlobSignedRequest, BlobDriverSignOptions, ResolvedCloudflareR2BlobStoreConfig, ResolvedFsBlobStoreConfig } from "../types.ts"
import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { bareETag } from "../internal/etag.ts"
import isBlob from "../internal/is-blob.ts"
import { orderedMultipartParts } from "../internal/multipart-parts.ts"
import { fromProviderListCursor, toProviderListCursor, unconsumedListCursor } from "../internal/provider-list-cursor.ts"
import { assertValidPathname } from "../internal/pathname.ts"

interface R2ObjectLike {
  arrayBuffer?: () => Promise<ArrayBuffer>
  body?: ReadableStream
  customMetadata?: Record<string, string>
  httpEtag?: string
  httpMetadata?: R2HttpMetadataLike
  key: string
  size?: number
  uploaded?: Date
}

interface R2MultipartUploadLike {
  key: string
  uploadId: string
  abort(): Promise<void>
  complete(parts: BlobMultipartPart[]): Promise<R2ObjectLike>
  uploadPart(partNumber: number, value: BlobPutBody): Promise<BlobMultipartPart>
}

interface R2HttpMetadataLike {
  cacheControl?: string
  contentType?: string
}

interface R2PutOptionsLike {
  customMetadata?: Record<string, string>
  httpMetadata?: R2HttpMetadataLike
}

type R2PutCondition = { etagDoesNotMatch: "*" } | { etagMatches: string }

interface R2BucketLike {
  createMultipartUpload(key: string, options?: R2PutOptionsLike): Promise<R2MultipartUploadLike>
  delete(keys: string | string[]): Promise<void>
  get(key: string, options?: { onlyIf?: { etagMatches: string }, range?: BlobDriverByteRange }): Promise<R2ObjectLike | null>
  head(key: string): Promise<R2ObjectLike | null>
  list(options?: { cursor?: string, delimiter?: string, include?: string[], limit?: number, prefix?: string }): Promise<{ cursor?: string, delimitedPrefixes?: string[], objects: R2ObjectLike[], truncated?: boolean }>
  put(key: string, value: BlobPutBody, options?: R2PutOptionsLike): Promise<R2ObjectLike>
  put(key: string, value: BlobPutBody, options: R2PutOptionsLike & { onlyIf: R2PutCondition }): Promise<R2ObjectLike | null>
  resumeMultipartUpload(key: string, uploadId: string): R2MultipartUploadLike
}

function toDriverMultipartUpload(upload: R2MultipartUploadLike): BlobDriverMultipartUpload {
  return {
    pathname: upload.key,
    uploadId: upload.uploadId,
    abort: () => upload.abort(),
    complete: async parts => mapObject(await upload.complete(orderedMultipartParts(parts))),
    async uploadPart(partNumber, body) {
      const part = await upload.uploadPart(partNumber, body)
      return { etag: part.etag, partNumber: part.partNumber }
    },
  }
}

export function getOptionalBucket(options: ResolvedCloudflareR2BlobStoreConfig): R2BucketLike | undefined {
  if (options.remote) return undefined
  // SAFETY: Cloudflare installs configured R2 buckets as globals; Object.hasOwn excludes inherited values before accessing that binding.
  return getActiveCloudflareBinding<R2BucketLike>(options.binding)
    || (Object.hasOwn(globalThis, options.binding) ? (globalThis as Record<string, unknown>)[options.binding] as R2BucketLike | undefined : undefined)
}

function isWorkerd(): boolean {
  return typeof Reflect.get(globalThis, "WebSocketPair") === "function" || globalThis.navigator?.userAgent === "Cloudflare-Workers"
}

export function getCloudflareDevFallback(options: ResolvedCloudflareR2BlobStoreConfig): ResolvedFsBlobStoreConfig | undefined {
  if (!options.localFallback || getOptionalBucket(options)) return undefined
  if (isWorkerd()) {
    throw blobErrorDiagnostics.BLOB_R2_BINDING_MISSING({ message: `R2 binding "${options.binding}" not found in the dev runner. Add a local R2 binding or use the Node dev runner for the filesystem fallback.` })
  }
  return options.localFallback
}

function getBucket(options: ResolvedCloudflareR2BlobStoreConfig): R2BucketLike {
  const binding = getOptionalBucket(options)
  if (!binding) {
    throw blobErrorDiagnostics.BLOB_R2_BINDING_MISSING({ message: `R2 binding "${options.binding}" not found` })
  }

  return binding
}

function mapObject(object: R2ObjectLike): BlobObject {
  return {
    cacheControl: object.httpMetadata?.cacheControl,
    contentType: object.httpMetadata?.contentType,
    etag: object.httpEtag,
    metadata: object.customMetadata || {},
    pathname: object.key,
    size: object.size,
    uploadedAt: object.uploaded || new Date(),
  }
}

async function readArrayBuffer(object: R2ObjectLike): Promise<ArrayBuffer> {
  if (typeof object.arrayBuffer === "function") {
    return await object.arrayBuffer()
  }
  if (object.body) {
    return await new Response(object.body).arrayBuffer()
  }
  return new ArrayBuffer(0)
}

function encodePathname(pathname: string): string {
  return assertValidPathname(pathname).split("/").map(encodeURIComponent).join("/")
}

const maxCachedAwsClients = 64
const awsClients = new Map<string, AwsClient>()

function getAwsClient(accessKeyId: string, secretAccessKey: string): AwsClient {
  const key = `${accessKeyId}\0${secretAccessKey}`
  const existing = awsClients.get(key)
  if (existing) {
    awsClients.delete(key)
    awsClients.set(key, existing)
    return existing
  }
  const client = new AwsClient({ accessKeyId, region: "auto", secretAccessKey, service: "s3" })
  if (awsClients.size >= maxCachedAwsClients) {
    const oldest = awsClients.keys().next().value
    if (oldest !== undefined) awsClients.delete(oldest)
  }
  awsClients.set(key, client)
  return client
}

async function signRequest(options: ResolvedCloudflareR2BlobStoreConfig, pathname: string, signOptions: BlobDriverSignOptions): Promise<BlobSignedRequest> {
  const { accessKeyId, bucket, disposition, endpoint, headers, secretAccessKey } = r2SignContext(options, pathname, signOptions)
  const url = new URL(`${endpoint}/${encodeURIComponent(bucket)}/${encodePathname(pathname)}`)
  url.searchParams.set("X-Amz-Expires", String(signOptions.expiresIn))
  if (disposition) url.searchParams.set("response-content-disposition", disposition)
  const client = getAwsClient(accessKeyId, secretAccessKey)
  const signed = await client.sign(url, {
    headers: signOptions.method === "PUT" && signOptions.contentLength !== undefined
      ? { ...headers, "Content-Length": String(signOptions.contentLength) }
      : headers,
    method: signOptions.method,
    aws: { allHeaders: true, signQuery: true },
  })
  return {
    headers,
    method: signOptions.method,
    url: signed.url.toString(),
  }
}

const r2MaximumListLimit = 1000
const r2MaximumDeleteBatch = 1000

function assertListPageCursor(result: { cursor?: string, truncated?: boolean }) {
  if (typeof result.truncated !== "boolean" || (result.truncated && !result.cursor) || (!result.truncated && result.cursor)) {
    throw blobErrorDiagnostics.BLOB_R2_LIST_PAGE_INVALID({ message: "Cloudflare R2 returned an invalid list page: `truncated` must be a boolean, and `cursor` is present only when `truncated` is true." })
  }
}

type FixedLengthStreamCtor = new (expectedLength: number) => TransformStream<unknown, Uint8Array>

function parseContentLength(value: string | undefined): number | undefined {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined
  const length = Number(value)
  return Number.isSafeInteger(length) ? length : undefined
}

function chunkBytes(value: unknown): Uint8Array | undefined {
  return ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : undefined
}

async function ignoreCleanup(promise: Promise<unknown> | undefined): Promise<void> {
  try {
    await promise
  }
  catch {
    // Cleanup errors do not matter after the write settles or fails.
  }
}

async function copyStream(reader: ReadableStreamDefaultReader<unknown>, expected: number, writable?: WritableStream<unknown>, snapshotChunks = false): Promise<void> {
  const writer = writable?.getWriter()
  try {
    let seen = 0
    let tail: Uint8Array | undefined
    for (let item = await reader.read(); !item.done; item = await reader.read()) {
      const bytes = chunkBytes(item.value)
      if (!bytes) throw blobErrorDiagnostics.BLOB_PUT_STREAM_INVALID({ problem: "chunk" })
      if (bytes.byteLength === 0) continue
      const next = seen + bytes.byteLength
      if (next > expected) throw blobErrorDiagnostics.BLOB_PUT_STREAM_INVALID({ expected, problem: "length" })
      const chunk = snapshotChunks ? bytes.slice() : bytes
      if (next === expected) {
        if (chunk.byteLength > 1) await writer?.write(chunk.subarray(0, chunk.byteLength - 1))
        tail = chunk.slice(chunk.byteLength - 1)
      }
      else {
        await writer?.write(chunk)
      }
      seen = next
    }
    if (seen !== expected) throw blobErrorDiagnostics.BLOB_PUT_STREAM_INVALID({ expected, problem: "length" })
    if (tail) await writer?.write(tail)
    await writer?.close()
  }
  catch (error) {
    await ignoreCleanup(writer?.abort(error))
    void ignoreCleanup(reader.cancel(error))
    if (!writer) throw error
  }
  finally {
    reader.releaseLock()
    writer?.releaseLock()
  }
}

async function withKnownLength<T>(body: BlobPutBody, putOptions: BlobPutOptions, run: (value: BlobPutBody) => Promise<T>): Promise<T> {
  if (!(body instanceof ReadableStream)) return await run(body)
  const length = parseContentLength(putOptions.contentLength)
  if (length === undefined) return await run(body)
  const reader = body.getReader()
  if (length === 0) {
    await copyStream(reader, 0)
    return await run(new Uint8Array(0))
  }
  const ctor: unknown = Reflect.get(globalThis, "FixedLengthStream")
  // SAFETY: workerd exposes FixedLengthStream as a TransformStream constructor taking the byte length.
  const fixed = typeof ctor === "function" ? new (ctor as FixedLengthStreamCtor)(length) : undefined
  const stream = fixed ?? new TransformStream<unknown, Uint8Array>()
  void copyStream(reader, length, stream.writable, !fixed)
  try {
    if (fixed) return await run(fixed.readable)
    return await run(await new Response(stream.readable).arrayBuffer())
  }
  finally {
    void ignoreCleanup(reader.cancel())
    void ignoreCleanup(stream.readable.cancel())
  }
}

export function createDriver(options: ResolvedCloudflareR2BlobStoreConfig): BlobDriverAdapter<ResolvedCloudflareR2BlobStoreConfig> {
  const putOptionsOf = (body: BlobPutBody, putOptions: BlobPutOptions): R2PutOptionsLike => ({
    customMetadata: putOptions.metadata,
    httpMetadata: {
      cacheControl: putOptions.cacheControl,
      contentType: putOptions.contentType || (isBlob(body) ? body.type : undefined),
    },
  })
  return {
    name: "cloudflare",
    options,
    get capabilities() { return cloudflareBindingCapabilities(options) },
    async createMultipartUpload(pathname, multipartOptions) {
      return toDriverMultipartUpload(await getBucket(options).createMultipartUpload(pathname, {
        customMetadata: multipartOptions.metadata,
        httpMetadata: { cacheControl: multipartOptions.cacheControl, contentType: multipartOptions.contentType },
      }))
    },
    async resumeMultipartUpload(pathname, uploadId) {
      return toDriverMultipartUpload(getBucket(options).resumeMultipartUpload(pathname, uploadId))
    },
    async copy(from, to) {
      const bucket = getBucket(options)
      const source = await bucket.get(from)
      if (!source) return null
      const stream = isWorkerd() ? source.body : undefined
      return mapObject(await bucket.put(to, stream ?? await readArrayBuffer(source), {
        customMetadata: source.customMetadata,
        httpMetadata: source.httpMetadata,
      }))
    },
    async delete(pathnames) {
      const bucket = getBucket(options)
      const keys = Array.isArray(pathnames) ? pathnames : [pathnames]
      if (!keys.length) return
      if (keys.length <= r2MaximumDeleteBatch) {
        await bucket.delete(keys.length === 1 ? keys[0]! : keys)
        return
      }
      const batches = Math.ceil(keys.length / r2MaximumDeleteBatch)
      await Promise.all(Array.from({ length: batches }, async (_, index) => {
        const start = index * r2MaximumDeleteBatch
        await bucket.delete(keys.slice(start, start + r2MaximumDeleteBatch))
      }))
    },
    async get(pathname) {
      const object = await getBucket(options).get(pathname)
      if (!object) return null
      const bytes = await readArrayBuffer(object)
      return new Blob([bytes], { type: object.httpMetadata?.contentType || "" })
    },
    async getArrayBuffer(pathname) {
      const object = await getBucket(options).get(pathname)
      return object ? await readArrayBuffer(object) : null
    },
    async getBounded(pathname, maxBytes) {
      const object = await getBucket(options).get(pathname)
      if (!object?.body) return null
      const bytes = await readBlobBytes(pathname, maxBytes, object.body, object.size)
      return new Blob([bytes], { type: object.httpMetadata?.contentType ?? "" })
    },
    async getStream(pathname, { etag, range }: BlobDriverStreamOptions = {}) {
      const onlyIf = etag ? { etagMatches: etag.replace(/^"|"$/g, "") } : undefined
      let object: R2ObjectLike | null
      try {
        object = await getBucket(options).get(pathname, { onlyIf, range })
      }
      catch (error) {
        if (!range || !(error instanceof Error)) throw error
        // provider-message-match: R2 reports range errors in the message. Miniflare reports code 0 for a bounded read at EOF.
        const rejected = error.message.includes("(10039)")
        const boundedOffset = "offset" in range && range.length !== undefined ? range.offset : undefined
        if (!rejected && (boundedOffset === undefined || error.message !== "get: Unspecified error (0)")) throw error
        object = await getBucket(options).head(pathname)
        if (!rejected && object?.size !== boundedOffset) throw error
        if (!object) return null
        if ((etag && object.httpEtag !== etag) || byteRangeBounds(range, object.size ?? 0)) return false
        return { body: new Blob([]).stream(), object: { ...mapObject(object), size: object.size ?? 0 } }
      }
      if (!object) return null
      if (!object.body) return false
      return { body: object.body, object: { ...mapObject(object), size: object.size ?? 0 } }
    },
    async head(pathname) {
      const object = await getBucket(options).head(pathname)
      return object ? mapObject(object) : null
    },
    async list(listOptions: BlobListOptions = {}): Promise<BlobListResult> {
      const { cursor, limit = r2MaximumListLimit } = listOptions
      const result = await getBucket(options).list({
        cursor: toProviderListCursor(cursor),
        delimiter: listOptions.folded ? "/" : undefined,
        include: ["customMetadata", "httpMetadata"],
        limit: Math.min(Math.max(limit, 1), r2MaximumListLimit),
        prefix: listOptions.prefix,
      })
      assertListPageCursor(result)
      const heldBlob = limit === 0 && result.objects.length > 0
      return {
        cursor: heldBlob ? unconsumedListCursor(cursor) : fromProviderListCursor(result.cursor),
        folders: listOptions.folded ? result.delimitedPrefixes?.sort() ?? [] : [],
        items: limit === 0 ? [] : result.objects.map(mapObject),
      }
    },
    async put(pathname: string, body: BlobPutBody, putOptions: BlobPutOptions = {}) {
      const bucket = getBucket(options)
      const r2Options = putOptionsOf(body, putOptions)
      return mapObject(await withKnownLength(body, putOptions, value => bucket.put(pathname, value, r2Options)))
    },
    async putIf(pathname, body, putOptions, condition) {
      const bucket = getBucket(options)
      const r2Options = {
        ...putOptionsOf(body, putOptions),
        onlyIf: condition.type === "create" ? { etagDoesNotMatch: "*" } : { etagMatches: bareETag(condition.etag) },
      }
      const object = await withKnownLength(body, putOptions, value => bucket.put(pathname, value, r2Options))
      return object ? mapObject(object) : null
    },
    sign: (pathname, signOptions) => signRequest(options, pathname, signOptions),
  }
}
