import { awsWebIdentityCredentials } from "@vite-hub/internal/runtime/oidc-exchange"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { s3BindingCapabilities, s3RoleCapabilities } from "../internal/capability-variants.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"
import { bodyBlob, exchangeFailed, federatedFetch, isPublicUrlRequest, loadFilesSdk, publicObjectUrl, statusError, vercelOidcToken } from "./keyless.ts"

import type { AwsCredentials, CredentialSource } from "@vite-hub/internal/runtime/oidc-exchange"
import type { Adapter, AdapterUploadOptions, Body, ConditionalUploadResult } from "files-sdk"
import type { S3FetchAdapter } from "files-sdk/s3-fetch"
import type { S3BlobStoreConfig } from "../types.ts"
import type { SendRequest } from "./keyless.ts"

const SESSION_SECONDS = 3600
const DEFAULT_URL_EXPIRES_IN = 900
const PLACEHOLDER_KEY = "vitehub-federated-binding"

/** The S3 adapter of a store with a `binding` or a `roleArn`, or `undefined` for a store with a stored key. */
export async function createKeylessS3Adapter(options: S3BlobStoreConfig): Promise<Adapter | undefined> {
  const { binding, region, roleArn } = options
  if (binding) return await keylessS3Adapter(options, federatedFetch(binding))
  if (roleArn) {
    return await keylessS3Adapter(options, request => fetch(request), awsWebIdentityCredentials({ durationSeconds: SESSION_SECONDS, fail: exchangeFailed, region, roleArn, token: vercelOidcToken }))
  }
  return undefined
}

async function keylessS3Adapter(options: S3BlobStoreConfig, send: SendRequest, credentials?: CredentialSource<AwsCredentials>): Promise<Adapter> {
  const { bucket, publicBaseUrl, region } = options
  const [{ s3Fetch }, Files] = await Promise.all([
    importOptionalPeer(() => import("files-sdk/s3-fetch"), "files-sdk/s3-fetch", "s3", "files-sdk"),
    loadFilesSdk("s3"),
  ])
  const host = `s3.${region}.amazonaws.com`
  const forcePathStyle = bucket.includes(".")
  const bucketUrl = forcePathStyle ? `https://${host}/${bucket}` : `https://${bucket}.${host}`
  const base = { bucket, endpoint: `https://${host}`, fetch: send, forcePathStyle, publicBaseUrl, region }
  const capabilities = credentials ? s3RoleCapabilities : s3BindingCapabilities
  const defaultUrlExpiresIn = options.defaultUrlExpiresIn ?? DEFAULT_URL_EXPIRES_IN
  let client: (minLifetime?: number) => Promise<S3FetchAdapter>
  if (credentials) {
    let current: { adapter: S3FetchAdapter, credentials: AwsCredentials } | undefined
    client = async (minLifetime) => {
      const fresh = await credentials(minLifetime)
      if (current?.credentials !== fresh) {
        const { accessKeyId, secretAccessKey, sessionToken } = fresh
        current = { adapter: s3Fetch({ ...base, accessKeyId, defaultUrlExpiresIn, secretAccessKey, sessionToken }), credentials: fresh }
      }
      return current.adapter
    }
  }
  else {
    const adapter = s3Fetch({ ...base, accessKeyId: PLACEHOLDER_KEY, secretAccessKey: PLACEHOLDER_KEY })
    client = async () => adapter
  }

  async function signed<T>(operation: "signGet" | "signPut", expiresIn: number, run: (adapter: S3FetchAdapter) => Promise<T>): Promise<T> {
    if (!credentials) throw unsupportedOperation("BLOB", capabilities, operation)
    return await run(await client(expiresIn))
  }

  async function conditionalPut(key: string, body: Body, condition: Record<string, string>, uploadOptions: AdapterUploadOptions = {}): Promise<ConditionalUploadResult> {
    const adapter = await client()
    const data = new Uint8Array(await (await bodyBlob(body)).arrayBuffer())
    const contentType = uploadOptions.contentType || (body instanceof Blob && body.type) || "application/octet-stream"
    const headers: Record<string, string> = { ...condition, "content-type": contentType }
    if (uploadOptions.cacheControl) headers["cache-control"] = uploadOptions.cacheControl
    for (const [name, value] of Object.entries(uploadOptions.metadata ?? {})) headers[`x-amz-meta-${name}`] = value
    const url = `${bucketUrl}/${key.split("/").map(encodeURIComponent).join("/")}`
    const response = await send(await adapter.raw.sign(url, { body: data, headers, method: "PUT", signal: uploadOptions.signal }))
    await response.body?.cancel()
    if (!response.ok) throw statusError(Files, "S3", response.status)
    return { contentType, etag: (response.headers.get("etag") ?? "").replaceAll("\"", ""), key, size: data.byteLength }
  }

  return {
    capabilities: {
      cacheControl: true,
      delimiter: "any",
      metadata: true,
      publicUrl: Boolean(publicBaseUrl),
      rangeRead: true,
      serverSideCopy: true,
      signedUpload: !credentials ? { supported: false } : { contentType: true, maxSize: false, supported: true },
      signedUrl: !credentials ? { supported: false } : { contentType: true, disposition: true, expiry: "exact", supported: true },
    },
    conditional: {
      create: (key, body, uploadOptions) => conditionalPut(key, body, { "if-none-match": "*" }, uploadOptions),
      replace: (key, body, etag, uploadOptions) => conditionalPut(key, body, { "if-match": `"${etag}"` }, uploadOptions),
    },
    copy: async (from, to, copyOptions) => await (await client()).copy(from, to, copyOptions),
    delete: async (key, deleteOptions) => await (await client()).delete(key, deleteOptions),
    download: async (key, downloadOptions) => await (await client()).download(key, downloadOptions),
    exists: async (key, existsOptions) => await (await client()).exists(key, existsOptions),
    head: async (key, headOptions) => await (await client()).head(key, headOptions),
    list: async listOptions => await (await client()).list(listOptions),
    name: "s3",
    raw: undefined,
    signedUploadUrl: async (key, signOptions) => await signed("signPut", signOptions.expiresIn, adapter => adapter.signedUploadUrl(key, signOptions)),
    upload: async (key, body, uploadOptions) => await (await client()).upload(key, body, uploadOptions),
    async url(key, urlOptions) {
      if (isPublicUrlRequest(publicBaseUrl, urlOptions)) return publicObjectUrl(publicBaseUrl, key)
      const expiresIn = urlOptions?.expiresIn ?? defaultUrlExpiresIn
      return await signed("signGet", expiresIn, adapter => adapter.url(key, { ...urlOptions, expiresIn }))
    },
  }
}
