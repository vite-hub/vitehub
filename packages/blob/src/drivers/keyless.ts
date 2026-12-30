import { readEnv } from "@vite-hub/internal/env"
import { readVercelRuntimeOidcToken } from "@vite-hub/internal/runtime/vercel-oidc"

import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"
import { getActiveCloudflareBinding } from "../runtime/state.ts"

import type { Body, FilesError } from "files-sdk"

interface FederatedCredentialBinding {
  fetch: (request: Request) => Promise<Response>
}

export type SendRequest = (request: Request) => Promise<Response>

export async function loadFilesSdk(driver: "azure" | "gcs" | "s3"): Promise<typeof import("files-sdk")> {
  return await importOptionalPeer(() => import("files-sdk"), "files-sdk", driver)
}

export function federatedFetch(binding: string): SendRequest {
  return async (request) => {
    const credentials = getActiveCloudflareBinding<FederatedCredentialBinding>(binding)
    if (!credentials) throw blobErrorDiagnostics.BLOB_FEDERATED_BINDING_MISSING({ message: `The Worker env has no \`${binding}\` binding.` })
    return await credentials.fetch(request)
  }
}

export async function vercelOidcToken(): Promise<string> {
  const token = await readVercelRuntimeOidcToken() ?? readEnv(globalThis.process?.env ?? {}, "VERCEL_OIDC_TOKEN")
  if (!token) throw blobErrorDiagnostics.BLOB_OIDC_TOKEN_MISSING({ message: "The store exchanges the Vercel OIDC token, and this request has none." })
  return token
}

export function exchangeFailed(message: string): Error {
  return blobErrorDiagnostics.BLOB_OIDC_EXCHANGE_FAILED({ message })
}

export function statusError(Files: typeof import("files-sdk"), provider: string, status: number, cause?: unknown): FilesError {
  const code = status === 404 ? "NotFound" : status === 409 || status === 412 ? "Conflict" : status === 401 || status === 403 ? "Unauthorized" : "Provider"
  return new Files.FilesError(code, `${provider} answered HTTP ${status}.`, cause)
}

export function publicObjectUrl(base: string, key: string): string {
  return `${base.replace(/\/+$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`
}

export function isPublicUrlRequest(base: string | undefined, options?: { expiresIn?: number, responseContentDisposition?: string, responseContentType?: string }): base is string {
  return Boolean(base) && options?.expiresIn === undefined && !options?.responseContentDisposition && !options?.responseContentType
}

export async function bodyBlob(body: Body): Promise<Blob> {
  if (body instanceof ReadableStream) return await new Response(body).blob()
  if (ArrayBuffer.isView(body)) return new Blob([new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice()])
  return new Blob([body])
}
