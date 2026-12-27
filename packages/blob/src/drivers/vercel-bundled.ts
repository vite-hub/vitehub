import { BlobError, BlobNotFoundError, BlobPreconditionFailedError, completeMultipartUpload, copy, createMultipartUpload, del, get, head, list, put, uploadPart } from "@vercel/blob"

import { isPlainObject } from "@vite-hub/internal/object"
import { readVercelOidcTokenFile } from "@vite-hub/internal/runtime/vercel-oidc"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import type { BlobDriverAdapter, BlobDriverMultipartUpload, BlobDriverPutCondition, BlobDriverSignOptions, BlobDriverStreamOptions, BlobObject, BlobPutBody, BlobPutOptions, BlobSignedRequest, ResolvedVercelBlobStoreConfig } from "../types.ts"
import { vercelCapabilities } from "../capabilities.ts"
import { blobErrorDiagnostics, blobErrors } from "../error-diagnostics.ts"
import { checkBlobReadSize, readBlobBytes } from "../internal/bounded-read.ts"
import { byteRangeBounds } from "../internal/byte-range.ts"
import { readBlobDownloadTimeout } from "../internal/download-timeout.ts"
import isBlob from "../internal/is-blob.ts"
import { orderedMultipartParts } from "../internal/multipart-parts.ts"
import { fromProviderListCursor, toProviderListCursor, unconsumedListCursor } from "../internal/provider-list-cursor.ts"
import { blobSizeToBytes } from "../internal/size.ts"

interface VercelMultipartState {
  contentType?: string
  key: string
  uploadId: string
}

const multipartStateEncoding = "v1."

function base64(bytes: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

function encodeMultipartState(state: VercelMultipartState): string {
  const bytes = new TextEncoder().encode(JSON.stringify(state))
  return multipartStateEncoding + base64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

function decodeMultipartState(uploadId: string): VercelMultipartState {
  try {
    const isUtf8 = uploadId.startsWith(multipartStateEncoding)
    const encoded = (isUtf8 ? uploadId.slice(multipartStateEncoding.length) : uploadId).replaceAll("-", "+").replaceAll("_", "/")
    const binary = atob(encoded + "=".repeat((4 - encoded.length % 4) % 4))
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
    const parseState = (value: unknown): VercelMultipartState | undefined => {
      if (!isPlainObject(value)) return undefined
      const { contentType, key, uploadId: id } = value
      if (typeof key === "string" && typeof id === "string" && (contentType === undefined || typeof contentType === "string")) {
        return { contentType, key, uploadId: id }
      }
      return undefined
    }
    const state = parseState(JSON.parse(isUtf8 ? new TextDecoder().decode(bytes) : binary))
    if (state) return state
  }
  catch {
    // Invalid or corrupted upload tokens fall through to the unknown upload error below.
  }
  throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: "Unknown Vercel Blob multipart upload." })
}

function toBlobObject(blob: {
  contentType?: string | null
  etag?: string
  pathname?: string
  size?: number | null
  uploadedAt?: Date
  url?: string
}, fallbackPathname?: string): BlobObject & { size: number } {
  return {
    contentType: blob.contentType ?? undefined,
    etag: blob.etag || undefined,
    metadata: {},
    pathname: blob.pathname ?? fallbackPathname ?? "",
    size: blob.size ?? 0,
    uploadedAt: blob.uploadedAt ?? new Date(0),
    url: blob.url,
  }
}

async function ignoreNotFound<T, TFallback>(run: () => Promise<T>, fallback: TFallback): Promise<T | TFallback> {
  try {
    return await run()
  }
  catch (error) {
    if (error instanceof BlobNotFoundError) return fallback
    throw error
  }
}

function isHttpUrl(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://")
}

function resolveBlobAccess(url: string, fallback: "private" | "public") {
  if (!isHttpUrl(url)) return fallback
  try {
    const hostname = new URL(url).hostname
    if (hostname.endsWith(".private.blob.vercel-storage.com")) return "private"
    if (hostname.endsWith(".public.blob.vercel-storage.com")) return "public"
  }
  catch {
    // Unparseable URLs fall back to the caller-supplied access mode.
  }
  return fallback
}

function sliceByteStream(stream: ReadableStream<Uint8Array>, start: number, end: number): ReadableStream<Uint8Array> {
  const reader = stream.getReader()
  let offset = 0
  let finished = false
  const finish = async (cancelReason?: unknown) => {
    if (finished) return
    finished = true
    try {
      await reader.cancel(cancelReason)
    }
    finally {
      reader.releaseLock()
    }
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (offset <= end) {
          const { done, value } = await reader.read()
          if (done) {
            finished = true
            reader.releaseLock()
            controller.close()
            return
          }
          if (value.byteLength === 0) continue
          const chunkStart = offset
          const chunkEnd = offset + value.byteLength
          offset = chunkEnd
          if (chunkEnd <= start) continue
          const sliceStart = Math.max(0, start - chunkStart)
          const sliceEnd = Math.min(value.byteLength, end - chunkStart + 1)
          controller.enqueue(sliceStart === 0 && sliceEnd === value.byteLength ? value : value.subarray(sliceStart, sliceEnd))
          if (offset > end) {
            await finish()
            controller.close()
          }
          return
        }
        await finish()
        controller.close()
      }
      catch (error) {
        if (!finished) {
          finished = true
          reader.releaseLock()
        }
        throw error
      }
    },
    cancel(reason) {
      return finish(reason)
    },
  }, { highWaterMark: 0 })
}

type HmacKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>

const vercelBlobApiVersion = "12"
const maxCachedHmacKeys = 64
const vercelTextEncoder = new TextEncoder()
const vercelHmacKeys = new Map<string, Promise<HmacKey>>()

function getVercelHmacKey(readWriteToken: string): Promise<HmacKey> {
  const existing = vercelHmacKeys.get(readWriteToken)
  if (existing) {
    vercelHmacKeys.delete(readWriteToken)
    vercelHmacKeys.set(readWriteToken, existing)
    return existing
  }
  const keyPromise = globalThis.crypto.subtle.importKey("raw", vercelTextEncoder.encode(readWriteToken), { hash: "SHA-256", name: "HMAC" }, false, ["sign"])
    .catch((error: unknown) => {
      if (vercelHmacKeys.get(readWriteToken) === keyPromise) vercelHmacKeys.delete(readWriteToken)
      throw error
    })
  if (vercelHmacKeys.size >= maxCachedHmacKeys) {
    const oldest = vercelHmacKeys.keys().next().value
    if (oldest !== undefined) vercelHmacKeys.delete(oldest)
  }
  vercelHmacKeys.set(readWriteToken, keyPromise)
  return keyPromise
}

async function vercelClientToken(readWriteToken: string, payload: Record<string, unknown>): Promise<string> {
  const storeId = readWriteToken.split("_")[3]
  if (!storeId) {
    throw unsupportedOperation("BLOB", vercelCapabilities, "signPut", "The read-write token has no store ID. Use the BLOB_READ_WRITE_TOKEN of the store.")
  }
  const body = base64(vercelTextEncoder.encode(JSON.stringify(payload)))
  const key = await getVercelHmacKey(readWriteToken)
  const signature = Array.from(new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", key, vercelTextEncoder.encode(body))), byte => byte.toString(16).padStart(2, "0")).join("")
  return `vercel_blob_client_${storeId}_${base64(vercelTextEncoder.encode(`${signature}.${body}`))}`
}

async function signVercelUpload(options: ResolvedVercelBlobStoreConfig, pathname: string, signOptions: BlobDriverSignOptions): Promise<BlobSignedRequest> {
  if (signOptions.method === "GET") throw unsupportedOperation("BLOB", vercelCapabilities, "signGet")
  const token = options.token || globalThis.process?.env?.BLOB_READ_WRITE_TOKEN
  if (!token) {
    throw unsupportedOperation("BLOB", vercelCapabilities, "signPut")
  }
  const allowOverwrite = !signOptions.createOnly && (options.allowOverwrite ?? true)
  const clientToken = await vercelClientToken(token, {
    addRandomSuffix: false,
    allowedContentTypes: signOptions.contentType ? [signOptions.contentType] : undefined,
    allowOverwrite,
    maximumSizeInBytes: signOptions.maxSize === undefined ? undefined : blobSizeToBytes(signOptions.maxSize),
    pathname,
    validUntil: Date.now() + signOptions.expiresIn * 1000,
  })
  const apiUrl = globalThis.process?.env?.VERCEL_BLOB_API_URL || "https://vercel.com/api/blob"
  const headers: Record<string, string> = {
    "authorization": `Bearer ${clientToken}`,
    "x-add-random-suffix": "0",
    "x-allow-overwrite": allowOverwrite ? "1" : "0",
    "x-api-version": vercelBlobApiVersion,
    "x-vercel-blob-access": options.access,
  }
  if (signOptions.contentType) {
    headers["Content-Type"] = signOptions.contentType
    headers["x-content-type"] = signOptions.contentType
  }
  return { headers, method: "PUT", url: `${apiUrl}/?${new URLSearchParams({ pathname })}` }
}

export function createBundledVercelBlobDriver(options: ResolvedVercelBlobStoreConfig): BlobDriverAdapter<ResolvedVercelBlobStoreConfig> {
  const downloadTimeoutMs = options.downloadTimeout === undefined ? 0 : readBlobDownloadTimeout(options.downloadTimeout)

  /** The store token, or in a Vercel Daemon the OIDC token of `VERCEL_OIDC_TOKEN_FILE`, which `@vercel/blob` does not read. */
  async function auth(): Promise<{ token?: string, oidcToken?: string }> {
    if (options.token) return { token: options.token }
    const oidcToken = await readVercelOidcTokenFile()
    return oidcToken ? { oidcToken } : {}
  }

  function canDirectGetPathname(pathname: string, fresh: boolean): boolean {
    if (fresh && options.access === "public") return false
    if (/[?#]/.test(pathname)) return false
    if (globalThis.process?.env?.VERCEL_BLOB_API_URL || globalThis.process?.env?.NEXT_PUBLIC_VERCEL_BLOB_API_URL) return false
    return true
  }

  function download(source: string, credentials: Awaited<ReturnType<typeof auth>>, abortSignal: AbortSignal | undefined, fresh: boolean) {
    const access = resolveBlobAccess(source, options.access)
    let url = source
    if (fresh && access === "public") {
      const uncached = new URL(url)
      uncached.searchParams.set("vitehubCacheBust", crypto.randomUUID())
      url = uncached.href
    }
    return get(url, {
      ...credentials,
      abortSignal,
      access,
      ...(fresh ? { useCache: false, headers: { "cache-control": "no-cache, no-store" } } : {}),
    })
  }

  function openRead(pathname: string, maxBytes?: number, fresh = false) {
    const abortSignal = downloadTimeoutMs > 0 ? AbortSignal.timeout(downloadTimeoutMs) : undefined
    return ignoreNotFound(async () => {
      const credentials = await auth()
      if (canDirectGetPathname(pathname, fresh)) {
        const result = await download(pathname, credentials, abortSignal, fresh)
        if (!result) return null
        if (maxBytes !== undefined) checkBlobReadSize(pathname, maxBytes, result.blob.size ?? undefined, result.stream ?? undefined)
        return result
      }
      const metadata = await head(pathname, { ...credentials, abortSignal })
      if (maxBytes !== undefined) checkBlobReadSize(pathname, maxBytes, metadata.size)
      return await download(metadata.url, credentials, abortSignal, fresh)
    }, null)
  }

  async function read(pathname: string, fresh?: boolean) {
    const result = await openRead(pathname, undefined, fresh)
    return result ? new Response(result.stream, { headers: result.blob.contentType ? { "content-type": result.blob.contentType } : undefined }) : null
  }

  function multipartUpload(pathname: string, state: VercelMultipartState): BlobDriverMultipartUpload {
    const partOptions = async () => ({ ...await auth(), access: options.access, key: state.key, uploadId: state.uploadId })
    return {
      pathname,
      uploadId: encodeMultipartState(state),
      async abort() {},
      async complete(parts) {
        const result = await completeMultipartUpload(pathname, orderedMultipartParts(parts), { ...await partOptions(), contentType: state.contentType })
        return toBlobObject(await head(result.url, await auth()))
      },
      async uploadPart(partNumber, body) {
        // SAFETY: The multipart protocol passes a Blob-compatible body to the Vercel SDK.
        const part = await uploadPart(pathname, body as Parameters<typeof uploadPart>[1], { ...await partOptions(), partNumber })
        return { etag: part.etag, partNumber: part.partNumber }
      },
    }
  }

  function nameAccessMismatch(error: unknown): unknown {
    if (!(error instanceof BlobError)) return error
    const { message } = error
    // provider-message-match: Vercel Blob reports an access mismatch as a plain BlobError with only a message.
    if (!/Cannot use (public|private) access on a (public|private) store/i.test(message)) return error
    return blobErrors.BLOB_STORE_ACCESS_MISMATCH({ access: options.access, cause: error, detail: message.replace(/^Vercel Blob:\s*/, "") })
  }

  async function write(pathname: string, body: BlobPutBody, putOptions: BlobPutOptions, condition?: BlobDriverPutCondition): Promise<BlobObject> {
    const result = await put(pathname, body as Parameters<typeof put>[1], {
      ...await auth(),
      access: options.access,
      addRandomSuffix: false,
      contentType: putOptions.contentType,
      ...(condition?.type === "create"
        ? { allowOverwrite: false }
        : condition ? { allowOverwrite: true, ifMatch: condition.etag } : { allowOverwrite: options.allowOverwrite ?? true }),
    }).catch((error: unknown) => { throw nameAccessMismatch(error) })
    let size = typeof body === "string"
      ? new TextEncoder().encode(body).byteLength
      : isBlob(body)
        ? body.size
        : body instanceof ArrayBuffer || ArrayBuffer.isView(body)
          ? body.byteLength
          : Number(putOptions.contentLength) || 0
    let uploadedAt = new Date()
    let etag = "etag" in result && typeof result.etag === "string" ? result.etag : undefined
    if (!size) {
      const metadata = await head(result.url, await auth())
      size = metadata.size
      uploadedAt = metadata.uploadedAt
      etag ||= metadata.etag
    }
    const contentType = result.contentType || putOptions.contentType
    return {
      contentType,
      etag,
      metadata: {},
      pathname: result.pathname,
      size,
      uploadedAt,
      url: result.url,
    }
  }

  return {
    name: options.driver,
    options,
    capabilities: vercelCapabilities,
    async createMultipartUpload(pathname, multipartOptions) {
      const created = await createMultipartUpload(pathname, {
        ...await auth(),
        access: options.access,
        addRandomSuffix: false,
        allowOverwrite: options.allowOverwrite ?? true,
        contentType: multipartOptions.contentType,
      }).catch((error: unknown) => { throw nameAccessMismatch(error) })
      return multipartUpload(pathname, { contentType: multipartOptions.contentType, key: created.key, uploadId: created.uploadId })
    },
    async resumeMultipartUpload(pathname, uploadId) {
      return multipartUpload(pathname, decodeMultipartState(uploadId))
    },
    copy(from, to) {
      return ignoreNotFound(async () => {
        const credentials = await auth()
        const source = await head(from, credentials)
        const result = await copy(source.url, to, {
          ...credentials,
          access: options.access,
          addRandomSuffix: false,
          allowOverwrite: options.allowOverwrite ?? true,
          contentType: source.contentType,
        })
        return toBlobObject(await head(result.url, credentials))
      }, null)
    },
    async delete(pathnames) {
      await del(pathnames, await auth())
    },
    async get(pathname, readOptions) {
      return await (await read(pathname, readOptions?.fresh))?.blob() || null
    },
    async getArrayBuffer(pathname, readOptions) {
      return await (await read(pathname, readOptions?.fresh))?.arrayBuffer() || null
    },
    async getBounded(pathname, maxBytes) {
      const result = await openRead(pathname, maxBytes)
      if (!result) return null
      if (!result.stream) return new Blob([])
      const bytes = await readBlobBytes(pathname, maxBytes, result.stream, result.blob.size ?? undefined)
      return new Blob([bytes], { type: result.blob.contentType ?? "" })
    },
    async getStream(pathname, { etag, range }: BlobDriverStreamOptions = {}) {
      const abortSignal = downloadTimeoutMs > 0 ? AbortSignal.timeout(downloadTimeoutMs) : undefined
      return ignoreNotFound(async () => {
        const credentials = await auth()
        if (canDirectGetPathname(pathname, true)) {
          const result = await download(pathname, credentials, abortSignal, true)
          if (!result) return null
          const object = toBlobObject(result.blob, pathname)
          if (etag && object.etag !== etag) {
            await result.stream?.cancel()
            return false
          }
          if (object.size > 0 || result.headers?.has("content-length")) {
            const bounds = range ? byteRangeBounds(range, object.size) : object.size > 0 ? { start: 0, end: object.size - 1 } : undefined
            if (!bounds) {
              await result.stream?.cancel()
              return { body: new Blob([]).stream(), object }
            }
            if (!result.stream) return { body: new Blob([]).stream(), object }
            const body = range ? sliceByteStream(result.stream, bounds.start, bounds.end) : result.stream
            return { body, object }
          }
          await result.stream?.cancel()
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          const metadata = await head(pathname, { ...credentials, abortSignal })
          const object = toBlobObject(metadata, pathname)
          if (etag && object.etag !== etag) return false
          const bounds = range ? byteRangeBounds(range, object.size) : object.size > 0 ? { start: 0, end: object.size - 1 } : undefined
          if (!bounds) return { body: new Blob([]).stream(), object }
          const result = await download(metadata.url, credentials, abortSignal, true)
          if (!result) return null
          if (!result.stream) return { body: new Blob([]).stream(), object }
          if (result.blob.etag && metadata.etag && result.blob.etag !== metadata.etag) {
            await result.stream.cancel()
            if (etag && attempt === 2) return false
            continue
          }
          const body = range ? sliceByteStream(result.stream, bounds.start, bounds.end) : result.stream
          return { body, object }
        }
        throw blobErrorDiagnostics.BLOB_OBJECT_CHANGED_DURING_READ({ step: "contents" })
      }, null)
    },
    head: pathname => ignoreNotFound(async () => toBlobObject(await head(pathname, await auth())), null),
    async url(pathname) {
      if (options.access !== "public") return undefined
      return ignoreNotFound(async () => (await head(pathname, await auth())).url, undefined)
    },
    async list(listOptions = {}) {
      const { folded, cursor, limit } = listOptions
      const empty = limit === 0
      const result = await list<"folded" | undefined>({
        ...await auth(),
        cursor: toProviderListCursor(cursor),
        limit: empty ? 1 : limit,
        ...(folded ? { mode: "folded" } : {}),
        prefix: listOptions.prefix,
      })
      const heldBlob = empty && result.blobs.length > 0
      return {
        cursor: heldBlob ? unconsumedListCursor(cursor) : result.hasMore ? fromProviderListCursor(result.cursor) : null,
        folders: folded && "folders" in result ? result.folders : [],
        items: empty ? [] : result.blobs.map(blob => toBlobObject(blob)),
      }
    },
    put: (pathname, body, putOptions = {}) => write(pathname, body, putOptions),
    async putIf(pathname, body, putOptions, condition) {
      try {
        return await write(pathname, body, putOptions, condition)
      }
      catch (error) {
        // provider-message-match: Vercel Blob reports a refused overwrite as a plain BlobError with only a message.
        if (error instanceof BlobPreconditionFailedError || (condition.type === "create" && error instanceof BlobError && /already exists/i.test(error.message))) return null
        throw error
      }
    },
    sign: (pathname, signOptions) => signVercelUpload(options, pathname, signOptions),
  }
}

export { createBundledVercelBlobDriver as createDriver }
