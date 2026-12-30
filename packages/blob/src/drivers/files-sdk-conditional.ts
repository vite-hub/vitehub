import { isObject } from "@vite-hub/internal/object"

import { bareETag } from "../internal/etag.ts"
import { bodyBlob, loadFilesSdk, statusError } from "./keyless.ts"

import type { AdapterUploadOptions, Body, FileInfo } from "files-sdk"
import type { AzureAdapter } from "files-sdk/azure"
import type { GCSAdapter } from "files-sdk/gcs"

const DEFAULT_CONTENT_TYPE = "application/octet-stream"

async function readBody(body: Body, options: AdapterUploadOptions): Promise<{ contentType: string, data: Uint8Array }> {
  const blob = await bodyBlob(body)
  return { contentType: options.contentType || blob.type || DEFAULT_CONTENT_TYPE, data: new Uint8Array(await blob.arrayBuffer()) }
}

/**
 * Adds the conditional writes that files-sdk leaves out of its GCS adapter. Cloud Storage checks a generation, not an
 * ETag, so a replace reads the generation of the ETag first. A write between both calls changes the generation.
 */
export function withGcsConditions(adapter: GCSAdapter): GCSAdapter {
  const bucket = adapter.raw.bucket(adapter.bucket)

  async function run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    }
    catch (error) {
      if (!isObject(error) || typeof error.code !== "number") throw error
      throw statusError(await loadFilesSdk("gcs"), "Google Cloud Storage", error.code, error)
    }
  }

  async function readMetadata(key: string) {
    try {
      return (await bucket.file(key).getMetadata())[0]
    }
    catch (error) {
      // provider-message-match: Cloud Storage answers 404 for a missing object and for a missing bucket. Only the message differs.
      if (isObject(error) && error.code === 404 && !/^The specified bucket does not exist/i.test(String(error.message))) return undefined
      throw error
    }
  }

  async function write(key: string, body: Body, options: AdapterUploadOptions = {}, preconditionOpts: { ifGenerationMatch: number | string, ifMetagenerationMatch?: number | string }): Promise<FileInfo & { etag: string }> {
    const { contentType, data } = await readBody(body, options)
    const file = bucket.file(key)
    await file.save(data, { contentType, metadata: { cacheControl: options.cacheControl, metadata: options.metadata }, preconditionOpts, resumable: false })
    return { contentType, etag: file.metadata.etag ?? "", key, size: data.byteLength }
  }

  return {
    ...adapter,
    conditional: {
      create: async (key, body, options) => await run(() => write(key, body, options, { ifGenerationMatch: 0 })),
      replace: async (key, body, etag, options) => await run(async () => {
        const current = await readMetadata(key)
        if (current?.etag !== etag || current.generation === undefined) throw statusError(await loadFilesSdk("gcs"), "Google Cloud Storage", 412)
        return await write(key, body, options, { ifGenerationMatch: current.generation, ifMetagenerationMatch: current.metageneration })
      }),
    },
  }
}

/** Adds the conditional writes that files-sdk leaves out of its Azure adapter. */
export function withAzureConditions(adapter: AzureAdapter): AzureAdapter {
  const container = adapter.raw.getContainerClient(adapter.bucket)

  async function write(key: string, body: Body, options: AdapterUploadOptions = {}, conditions: { ifMatch: string } | { ifNoneMatch: string }): Promise<FileInfo & { etag: string }> {
    const { contentType, data } = await readBody(body, options)
    try {
      const { etag } = await container.getBlockBlobClient(key).uploadData(data, {
        abortSignal: options.signal,
        blobHTTPHeaders: { blobCacheControl: options.cacheControl, blobContentType: contentType },
        conditions,
        metadata: options.metadata,
      })
      return { contentType, etag: bareETag(etag ?? ""), key, size: data.byteLength }
    }
    catch (error) {
      if (!isObject(error) || typeof error.statusCode !== "number") throw error
      throw statusError(await loadFilesSdk("azure"), "Azure Blob Storage", error.statusCode, error)
    }
  }

  return {
    ...adapter,
    conditional: {
      create: (key, body, options) => write(key, body, options, { ifNoneMatch: "*" }),
      replace: (key, body, etag, options) => write(key, body, options, { ifMatch: `"${etag}"` }),
    },
  }
}
