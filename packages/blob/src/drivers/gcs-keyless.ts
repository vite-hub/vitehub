import { googleWorkloadIdentityToken } from "@vite-hub/internal/runtime/oidc-exchange"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import * as v from "valibot"

import { gcsBindingCapabilities, gcsWorkloadIdentityCapabilities } from "../internal/capability-variants.ts"
import { bodyBlob, exchangeFailed, federatedFetch, isPublicUrlRequest, loadFilesSdk, publicObjectUrl, statusError, vercelOidcToken } from "./keyless.ts"

import type { Adapter, AdapterUploadOptions, Body, ConditionalUploadResult, FileInfo } from "files-sdk"
import type { GcsBlobStoreConfig } from "../types.ts"
import type { SendRequest } from "./keyless.ts"

const STORAGE = "https://storage.googleapis.com"
const DEFAULT_CONTENT_TYPE = "application/octet-stream"

const gcsObjectSchema = v.object({
  contentType: v.optional(v.string()),
  generation: v.string(),
  metadata: v.optional(v.record(v.string(), v.string())),
  name: v.string(),
  size: v.string(),
  updated: v.optional(v.string()),
})
const gcsObjectPageSchema = v.object({
  items: v.optional(v.array(gcsObjectSchema)),
  nextPageToken: v.optional(v.string()),
  prefixes: v.optional(v.array(v.string())),
})
const gcsRewriteSchema = v.object({ done: v.boolean(), rewriteToken: v.optional(v.string()) })

interface CallOptions {
  body?: Blob
  headers?: Record<string, string>
  query?: Record<string, string | undefined>
  signal?: AbortSignal
}

function fileInfo(object: v.InferOutput<typeof gcsObjectSchema>): FileInfo & { etag: string } {
  const lastModified = object.updated ? Date.parse(object.updated) : Number.NaN
  return {
    contentType: object.contentType || DEFAULT_CONTENT_TYPE,
    etag: object.generation,
    key: object.name,
    size: Number(object.size),
    ...(Number.isNaN(lastModified) ? {} : { lastModified }),
    ...(object.metadata ? { metadata: object.metadata } : {}),
  }
}

/**
 * The GCS adapter of a store with a `binding` or a `workloadIdentityProvider`, or `undefined` for a store with a
 * stored key. It uses the Cloud Storage JSON API, which takes the OAuth token of the binding or the exchange, and
 * keeps the generation of an object as its ETag.
 */
export async function createKeylessGcsAdapter(options: GcsBlobStoreConfig): Promise<Adapter | undefined> {
  const { binding, bucket, publicBaseUrl, serviceAccount, workloadIdentityProvider } = options
  let send: SendRequest
  if (binding) {
    send = federatedFetch(binding)
  }
  else if (workloadIdentityProvider) {
    const source = googleWorkloadIdentityToken({ fail: exchangeFailed, serviceAccount, token: vercelOidcToken, workloadIdentityProvider })
    send = async (request) => {
      const { accessToken } = await source()
      request.headers.set("authorization", `Bearer ${accessToken}`)
      return await fetch(request)
    }
  }
  else {
    return undefined
  }
  const Files = await loadFilesSdk("gcs")
  const capabilities = binding ? gcsBindingCapabilities : gcsWorkloadIdentityCapabilities
  const bucketPath = `/storage/v1/b/${encodeURIComponent(bucket)}/o`
  const objectPath = (key: string) => `${bucketPath}/${encodeURIComponent(key)}`

  async function call(method: string, path: string, { body, headers, query = {}, signal }: CallOptions = {}): Promise<Response> {
    const url = new URL(path, STORAGE)
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, value)
    }
    const response = await send(new Request(url, { body, headers, method, signal }))
    if (response.ok) return response
    await response.body?.cancel()
    throw statusError(Files, "Google Cloud Storage", response.status)
  }

  async function put(key: string, body: Body, uploadOptions: AdapterUploadOptions = {}, generation?: string): Promise<ConditionalUploadResult> {
    const data = await bodyBlob(body)
    const contentType = uploadOptions.contentType || (body instanceof Blob && body.type) || DEFAULT_CONTENT_TYPE
    const resource = {
      contentType,
      name: key,
      ...(uploadOptions.cacheControl ? { cacheControl: uploadOptions.cacheControl } : {}),
      ...(uploadOptions.metadata ? { metadata: uploadOptions.metadata } : {}),
    }
    const boundary = `vitehub-${crypto.randomUUID()}`
    const multipart = new Blob([
      `--${boundary}\r\ncontent-type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(resource)}\r\n`,
      `--${boundary}\r\ncontent-type: ${contentType}\r\n\r\n`,
      data,
      `\r\n--${boundary}--\r\n`,
    ])
    const response = await call("POST", `/upload${bucketPath}`, {
      body: multipart,
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      query: { ifGenerationMatch: generation, uploadType: "multipart" },
      signal: uploadOptions.signal,
    })
    return fileInfo(v.parse(gcsObjectSchema, await response.json()))
  }

  async function head(key: string, signal?: AbortSignal): Promise<FileInfo> {
    return fileInfo(v.parse(gcsObjectSchema, await (await call("GET", objectPath(key), { signal })).json()))
  }

  return {
    capabilities: {
      cacheControl: true,
      delimiter: "any",
      metadata: true,
      publicUrl: Boolean(publicBaseUrl),
      rangeRead: true,
      serverSideCopy: true,
      signedUpload: { supported: false },
      signedUrl: { supported: false },
    },
    conditional: {
      create: (key, body, uploadOptions) => put(key, body, uploadOptions, "0"),
      replace: (key, body, etag, uploadOptions) => put(key, body, uploadOptions, etag),
    },
    async copy(from, to, copyOptions) {
      let rewriteToken: string | undefined
      do {
        const response = await call("POST", `${objectPath(from)}/rewriteTo/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(to)}`, { query: { rewriteToken }, signal: copyOptions?.signal })
        const rewrite = v.parse(gcsRewriteSchema, await response.json())
        rewriteToken = rewrite.done ? undefined : rewrite.rewriteToken
      } while (rewriteToken)
    },
    async delete(key, deleteOptions) {
      await (await call("DELETE", objectPath(key), { signal: deleteOptions?.signal })).body?.cancel()
    },
    async download(key, downloadOptions) {
      const range = downloadOptions?.range
      const response = await call("GET", objectPath(key), {
        headers: range ? { range: `bytes=${range.start}-${range.end ?? ""}` } : undefined,
        query: { alt: "media" },
        signal: downloadOptions?.signal,
      })
      const generation = response.headers.get("x-goog-generation")
      const meta = {
        contentType: response.headers.get("content-type") || DEFAULT_CONTENT_TYPE,
        key,
        size: Number(response.headers.get("content-length") ?? 0),
        ...(generation ? { etag: generation } : {}),
      }
      const stream = response.body
      if (downloadOptions?.as === "stream" && stream) return Files.createStoredFile(meta, { factory: () => stream, kind: "stream" })
      const bytes = new Uint8Array(await response.arrayBuffer())
      return Files.createStoredFile({ ...meta, size: bytes.byteLength }, { data: bytes, kind: "buffer" })
    },
    async exists(key, existsOptions) {
      try {
        await head(key, existsOptions?.signal)
        return true
      }
      catch (error) {
        if (error instanceof Files.FilesError && error.code === "NotFound") return false
        throw error
      }
    },
    head: async (key, headOptions) => await head(key, headOptions?.signal),
    async list(listOptions) {
      const response = await call("GET", bucketPath, {
        query: {
          delimiter: listOptions?.delimiter,
          maxResults: listOptions?.limit === undefined ? undefined : String(listOptions.limit),
          pageToken: listOptions?.cursor,
          prefix: listOptions?.prefix || undefined,
        },
        signal: listOptions?.signal,
      })
      const page = v.parse(gcsObjectPageSchema, await response.json())
      return {
        cursor: page.nextPageToken,
        items: (page.items ?? []).map(fileInfo),
        ...(page.prefixes?.length ? { prefixes: page.prefixes } : {}),
      }
    },
    name: "gcs",
    raw: undefined,
    async signedUploadUrl() {
      throw unsupportedOperation("BLOB", capabilities, "signPut")
    },
    upload: async (key, body, uploadOptions) => await put(key, body, uploadOptions),
    async url(key, urlOptions) {
      if (isPublicUrlRequest(publicBaseUrl, urlOptions)) return publicObjectUrl(publicBaseUrl, key)
      throw unsupportedOperation("BLOB", capabilities, "signGet")
    },
  }
}
