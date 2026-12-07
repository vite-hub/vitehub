import { BlobError, BlobNotFoundError, BlobPreconditionFailedError, completeMultipartUpload, copy, createMultipartUpload, del, get, head, list, put, uploadPart } from "@vercel/blob"

import { isPlainObject } from "@vite-hub/internal/object"
import { readVercelOidcTokenFile } from "@vite-hub/internal/runtime/vercel-oidc"

import type { BlobDriverAdapter, BlobDriverMultipartUpload, BlobDriverPutCondition, BlobDriverSignOptions, BlobObject, BlobPutBody, BlobPutOptions, BlobSignedRequest, ResolvedVercelBlobStoreConfig } from "../types.ts"
import { blobErrorDiagnostics, blobErrors } from "../error-diagnostics.ts"
import isBlob from "../internal/is-blob.ts"
import { fromProviderListCursor, toProviderListCursor, unconsumedListCursor } from "../internal/provider-list-cursor.ts"
import { blobSizeToBytes } from "../internal/size.ts"

interface VercelMultipartState {
  contentType?: string
  key: string
  uploadId: string
}

const multipartStateEncoding = "v1."

function encodeMultipartState(state: VercelMultipartState): string {
  const bytes = new TextEncoder().encode(JSON.stringify(state))
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return multipartStateEncoding + btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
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
  catch {}
  throw blobErrorDiagnostics.BLOB_R0032({ message: "Unknown Vercel Blob multipart upload." })
}

function toBlobObject(blob: {
  contentType?: string
  etag?: string
  pathname: string
  size: number
  uploadedAt: Date
  url?: string
}): BlobObject {
  return {
    contentType: blob.contentType,
    customMetadata: {},
    httpEtag: blob.etag,
    httpMetadata: blob.contentType ? { contentType: blob.contentType } : {},
    pathname: blob.pathname,
    size: blob.size,
    uploadedAt: blob.uploadedAt,
    url: blob.url,
  }
}

function isMissingBlobError(error: unknown) {
  return error instanceof BlobNotFoundError
}

function resolveBlobAccess(url: string, fallback: "private" | "public") {
  try {
    const hostname = new URL(url).hostname
    if (hostname.endsWith(".private.blob.vercel-storage.com")) return "private"
    if (hostname.endsWith(".public.blob.vercel-storage.com")) return "public"
  }
  catch {}
  return fallback
}

const vercelBlobApiVersion = "12"

function base64(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

async function vercelClientToken(readWriteToken: string, payload: Record<string, unknown>): Promise<string> {
  const storeId = readWriteToken.split("_")[3]
  if (!storeId) {
    throw blobErrorDiagnostics.BLOB_R0025({ message: "Blob driver \"vercel\" cannot sign: the read-write token has no store ID. Use the BLOB_READ_WRITE_TOKEN of the store." })
  }
  const encoder = new TextEncoder()
  const body = base64(encoder.encode(JSON.stringify(payload)))
  const key = await globalThis.crypto.subtle.importKey("raw", encoder.encode(readWriteToken), { hash: "SHA-256", name: "HMAC" }, false, ["sign"])
  const signature = Array.from(new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(body))), byte => byte.toString(16).padStart(2, "0")).join("")
  return `vercel_blob_client_${storeId}_${base64(encoder.encode(`${signature}.${body}`))}`
}

async function signVercelUpload(options: ResolvedVercelBlobStoreConfig, pathname: string, signOptions: BlobDriverSignOptions): Promise<BlobSignedRequest> {
  if (signOptions.method === "GET") {
    throw blobErrorDiagnostics.BLOB_R0025({ message: "Blob driver \"vercel\" cannot sign a GET request. Serve the object through `blob.serve()`." })
  }
  const token = options.token || globalThis.process?.env?.BLOB_READ_WRITE_TOKEN
  if (!token) {
    throw blobErrorDiagnostics.BLOB_R0025({ message: "Blob driver \"vercel\" signs uploads with a read-write token. Set BLOB_READ_WRITE_TOKEN: a store that only uses Vercel OIDC cannot sign." })
  }
  if (signOptions.contentLength !== undefined) {
    throw blobErrorDiagnostics.BLOB_R0025({ message: "Blob driver \"vercel\" cannot bind an exact `contentLength` to a signed upload. Bind the largest size with `maxSize`." })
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
  /** The store token, or in a Vercel Daemon the OIDC token of `VERCEL_OIDC_TOKEN_FILE`, which `@vercel/blob` does not read. */
  async function auth(): Promise<{ token?: string, oidcToken?: string }> {
    if (options.token) return { token: options.token }
    const oidcToken = await readVercelOidcTokenFile()
    return oidcToken ? { oidcToken } : {}
  }

  async function read(pathname: string) {
    const abortSignal = options.downloadTimeoutMs && options.downloadTimeoutMs > 0
      ? AbortSignal.timeout(options.downloadTimeoutMs)
      : undefined
    try {
      const credentials = await auth()
      const metadata = await head(pathname, { ...credentials, abortSignal })
      const result = await get(metadata.url, {
        ...credentials,
        abortSignal,
        access: resolveBlobAccess(metadata.url, options.access),
      })
      return result ? new Response(result.stream, { headers: result.blob.contentType ? { "content-type": result.blob.contentType } : undefined }) : null
    }
    catch (error) {
      if (isMissingBlobError(error)) return null
      throw error
    }
  }

  function multipartUpload(pathname: string, state: VercelMultipartState): BlobDriverMultipartUpload {
    const partOptions = async () => ({ ...await auth(), access: options.access, key: state.key, uploadId: state.uploadId })
    return {
      pathname,
      uploadId: encodeMultipartState(state),
      async abort() {},
      async complete(parts) {
        const result = await completeMultipartUpload(pathname, parts, { ...await partOptions(), contentType: state.contentType })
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
    if (putOptions.customMetadata && Object.keys(putOptions.customMetadata).length > 0) {
      throw blobErrorDiagnostics.BLOB_R0011({ message: "The Vercel Blob driver does not support custom metadata" })
    }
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
    let httpEtag = (result as typeof result & { etag?: string }).etag
    if (!size) {
      const metadata = await head(result.url, await auth())
      size = metadata.size
      uploadedAt = metadata.uploadedAt
      httpEtag ||= metadata.etag
    }
    const contentType = result.contentType || putOptions.contentType
    const httpMetadata: Record<string, string> = {}
    if (contentType) httpMetadata.contentType = contentType
    return {
      contentType,
      customMetadata: {},
      httpEtag,
      httpMetadata,
      pathname: result.pathname,
      size,
      uploadedAt,
      url: result.url,
    }
  }

  return {
    name: options.driver,
    options,
    async createMultipartUpload(pathname, multipartOptions) {
      if (multipartOptions.customMetadata && Object.keys(multipartOptions.customMetadata).length > 0) {
        throw blobErrorDiagnostics.BLOB_R0011({ message: "The Vercel Blob driver does not support custom metadata" })
      }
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
    async copy(from, to) {
      try {
        const source = await head(from, await auth())
        const result = await copy(source.url, to, {
          ...await auth(),
          access: options.access,
          addRandomSuffix: false,
          allowOverwrite: options.allowOverwrite ?? true,
          contentType: source.contentType,
        })
        return toBlobObject(await head(result.url, await auth()))
      }
      catch (error) {
        if (isMissingBlobError(error)) return null
        throw error
      }
    },
    async delete(pathnames) {
      await del(pathnames, await auth())
    },
    async get(pathname) {
      return await (await read(pathname))?.blob() || null
    },
    async getArrayBuffer(pathname) {
      return await (await read(pathname))?.arrayBuffer() || null
    },
    async head(pathname) {
      try {
        return toBlobObject(await head(pathname, await auth()))
      }
      catch (error) {
        if (isMissingBlobError(error)) return null
        throw error
      }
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
        blobs: empty ? [] : result.blobs.map(toBlobObject),
        cursor: heldBlob ? unconsumedListCursor(cursor) : fromProviderListCursor(result.cursor),
        ...(folded && "folders" in result ? { folders: result.folders } : {}),
        hasMore: heldBlob || result.hasMore,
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
