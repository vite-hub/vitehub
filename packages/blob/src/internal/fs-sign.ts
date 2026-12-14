import { deriveViteHubSecret, readViteHubSecret, viteHubSecretMinimumLength } from "@vite-hub/internal/secret"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import type { BlobSignedRequest, BlobDriverSignOptions } from "../types.ts"
import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { normalizeDownloadName } from "./active-content.ts"
import { blobSignedRoute } from "./signed-route.ts"
import { blobSizeToBytes } from "./size.ts"

/** The `deriveSecret()` purpose of the key that signs the links of `fs` stores. */
export const blobSignPurpose = "vitehub:blob:sign"
export const completeUploadEvent = Symbol.for("vitehub.blob.completeUploadEvent")

/** What a link binds. The URL carries each part, and the signature covers all of them. */
export interface SignedFsLink {
  completeUpload: boolean
  /** The exact body size of a `PUT`, or `""`. */
  contentLength: string
  contentType: string
  /** The file name of a `GET` that downloads, or `""`. */
  download: string
  expires: string
  maxSize: string
  method: string
  /** The pathname as `sign()` checked it. */
  pathname: string
  store: string
}

/** A request that matches its link. `path` is the pathname as the URL encodes it, which `serve()` and `put()` read. */
export interface VerifiedFsRequest {
  completeUpload: boolean
  contentLength?: number
  contentType?: string
  download?: string
  maxSize?: number
  method: "GET" | "PUT"
  path: string
  store: string
}

const encoder = new TextEncoder()
type HmacKey = ReturnType<typeof globalThis.crypto.subtle.importKey>

const signingKeys = new Map<string, { key: HmacKey, root: string }>()

/**
 * The HMAC key for one `purpose`, derived from the root secret. `feature` names what needs it in the error.
 * Every instance derives the same key from the root secret, so a value that one instance signs verifies on another.
 * A key per process would break signed values after a restart and between instances.
 */
export function blobHmacKey(purpose: string, feature: string): HmacKey {
  const env = { ...globalThis.process?.env, ...getViteHubTestMode()?.env }
  const root = readViteHubSecret(env)
  if (!root) {
    const missing = `${feature} need VITEHUB_SECRET in the runtime environment.`
    throw blobErrorDiagnostics.BLOB_SECRET_MISSING({
      message: env.NUXT_APP_SECRET ? `${missing} NUXT_APP_SECRET is set, but ViteHub does not read it.` : missing,
    })
  }
  if (root.length < viteHubSecretMinimumLength) {
    throw blobErrorDiagnostics.BLOB_SECRET_MISSING({ message: `${feature} need a VITEHUB_SECRET of at least ${viteHubSecretMinimumLength} characters.` })
  }
  const cached = signingKeys.get(purpose)
  if (cached?.root === root) return cached.key
  const key = deriveViteHubSecret(root, purpose).then(secret => globalThis.crypto.subtle.importKey(
    "raw", encoder.encode(secret), { hash: "SHA-256", name: "HMAC" }, false, ["sign", "verify"],
  ))
  signingKeys.set(purpose, { key, root })
  return key
}

function hmacKey(): HmacKey {
  return blobHmacKey(blobSignPurpose, "The links of `fs` stores")
}

function payload(link: SignedFsLink): Uint8Array<ArrayBuffer> {
  return encoder.encode(JSON.stringify([link.completeUpload ? "v3" : "v2", link.method, link.store, link.pathname, link.expires, link.contentType, link.maxSize, link.contentLength, link.download]))
}

export function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("")
}

function decode(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment)
  }
  catch {
    return undefined
  }
}

/**
 * Signs a link to the signed route for one object of an `fs` store, as a provider signs its own URL. Expects a
 * pathname that `sign()` checked. A `PUT` link binds its content type, its largest body, and its exact size. A `GET` link
 * binds the file name of a download.
 */
export async function signFsRequest(store: string, pathname: string, options: BlobDriverSignOptions, urlBaseUrl = ""): Promise<BlobSignedRequest> {
  const contentType = options.method === "PUT" ? options.contentType ?? "" : ""
  const maxSize = options.method === "PUT" && options.maxSize !== undefined ? blobSizeToBytes(options.maxSize) : undefined
  const download = options.method === "GET" && options.download !== undefined && options.download !== false
    ? normalizeDownloadName(options.download === true ? pathname : options.download)
    : ""
  const link: SignedFsLink = {
    completeUpload: options.method === "PUT" && completeUploadEvent in options && options[completeUploadEvent] === true,
    contentLength: options.method === "PUT" && options.contentLength !== undefined ? String(options.contentLength) : "",
    contentType,
    download,
    expires: String(Math.floor(Date.now() / 1000) + options.expiresIn),
    maxSize: maxSize === undefined ? "" : String(maxSize),
    method: options.method,
    pathname,
    store,
  }
  const query = new URLSearchParams({ expires: link.expires })
  if (link.completeUpload) query.set("complete-upload", "1")
  if (link.contentType) query.set("content-type", link.contentType)
  if (link.maxSize) query.set("max-size", link.maxSize)
  if (link.contentLength) query.set("content-length", link.contentLength)
  if (link.download) query.set("download", link.download)
  query.set("signature", hex(await globalThis.crypto.subtle.sign("HMAC", await hmacKey(), payload(link))))
  const path = [store, ...pathname.split("/")].map(encodeURIComponent).join("/")
  return {
    headers: contentType ? { "Content-Type": contentType } : {},
    method: options.method,
    url: `${urlBaseUrl.replace(/\/+$/, "")}${blobSignedRoute}/${path}?${query}`,
  }
}

function reject(status: 403 | 405 | 413, diagnostic: ReturnType<typeof blobErrorDiagnostics["BLOB_SIGNED_LINK_INVALID" | "BLOB_SIGNED_LINK_EXPIRED" | "BLOB_SIGNED_BODY_TOO_LARGE"]>, headers?: Record<string, string>): Response {
  return Response.json({ code: diagnostic.code, error: diagnostic.message, fix: diagnostic.fix }, { headers, status })
}

/**
 * Checks a request to the signed route. `path` is the raw path after the route: the store, then the pathname. Returns
 * the request to run, or the `Response` that rejects it. Web Crypto compares the signature in constant time.
 */
export async function verifyFsRequest(request: Request, path: string): Promise<VerifiedFsRequest | Response> {
  const method = request.method
  if (method !== "GET" && method !== "PUT") {
    return reject(405, blobErrorDiagnostics.BLOB_SIGNED_LINK_INVALID({ message: `A signed Blob link accepts GET or PUT, not ${method}.` }), { Allow: "GET, PUT" })
  }
  const query = new URL(request.url).searchParams
  const separator = path.indexOf("/")
  const store = separator > 0 ? decode(path.slice(0, separator)) : undefined
  const pathname = separator > 0 ? decode(path.slice(separator + 1)) : undefined
  const link: SignedFsLink = {
    completeUpload: query.get("complete-upload") === "1",
    contentLength: query.get("content-length") ?? "",
    contentType: query.get("content-type") ?? "",
    download: query.get("download") ?? "",
    expires: query.get("expires") ?? "",
    maxSize: query.get("max-size") ?? "",
    method,
    pathname: pathname ?? "",
    store: store ?? "",
  }
  const signature = query.get("signature") ?? ""
  const valid = store !== undefined && pathname !== undefined
    && /^\d+$/.test(link.expires) && /^\d*$/.test(link.maxSize) && /^\d*$/.test(link.contentLength) && /^[\da-f]{64}$/.test(signature)
    && await globalThis.crypto.subtle.verify("HMAC", await hmacKey(), Uint8Array.from(signature.match(/../g)!, byte => Number.parseInt(byte, 16)), payload(link))
  if (!valid) {
    return reject(403, blobErrorDiagnostics.BLOB_SIGNED_LINK_INVALID({ message: "The signature of the Blob link does not match this request. A link works only for its method, store, pathname, and bound headers." }))
  }
  if (Number(link.expires) * 1000 <= Date.now()) {
    return reject(403, blobErrorDiagnostics.BLOB_SIGNED_LINK_EXPIRED({ message: `The signed Blob link expired at ${new Date(Number(link.expires) * 1000).toISOString()}.` }))
  }
  const contentType = request.headers.get("content-type") ?? undefined
  if (link.contentType && contentType !== link.contentType) {
    return reject(403, blobErrorDiagnostics.BLOB_SIGNED_LINK_INVALID({ message: `The signed Blob link binds \`Content-Type: ${link.contentType}\`. Send that header unchanged.` }))
  }
  const contentLength = link.contentLength ? Number(link.contentLength) : undefined
  const declared = request.headers.get("content-length")
  if (contentLength !== undefined && declared !== null && Number(declared) !== contentLength) return rejectSize(contentLength)
  const maxSize = link.maxSize ? Number(link.maxSize) : undefined
  if (maxSize !== undefined && Number(declared ?? 0) > maxSize) return rejectTooLarge(maxSize)
  return {
    completeUpload: link.completeUpload,
    contentLength,
    contentType,
    ...(link.download ? { download: link.download } : {}),
    maxSize,
    method,
    path: path.slice(separator + 1),
    store: link.store,
  }
}

/** The `Response` for a body whose size is not the `contentLength` of its link. */
export function rejectSize(contentLength: number): Response {
  return reject(403, blobErrorDiagnostics.BLOB_SIGNED_LINK_INVALID({ message: `The signed Blob link binds \`Content-Length: ${contentLength}\`. Send a body of exactly ${contentLength} bytes.` }))
}

/** The `Response` for a body that grew past the `maxSize` of its link while it streamed. */
export function rejectTooLarge(maxSize: number): Response {
  return reject(413, blobErrorDiagnostics.BLOB_SIGNED_BODY_TOO_LARGE({ message: `The body is larger than the ${maxSize} bytes that the signed Blob link accepts.` }))
}
