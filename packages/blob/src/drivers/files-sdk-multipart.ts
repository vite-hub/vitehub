import { isPlainObject } from "@vite-hub/internal/object"

import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { orderedMultipartParts } from "../internal/multipart-parts.ts"

import type { BlobDriverAdapter, BlobDriverMultipartUpload, BlobMultipartOptions, BlobObject, ResolvedBlobStoreConfig } from "../types.ts"
import type { Adapter, PartsResumableDriver, ResumableUploadSession } from "files-sdk"

const s3MinPartSize = 5 * 1024 * 1024

type AzureState = Pick<BlobMultipartOptions, "cacheControl" | "contentType" | "metadata">

function encodeState(state: AzureState): string {
  const binary = Array.from(new TextEncoder().encode(JSON.stringify(state)), byte => String.fromCharCode(byte)).join("")
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

function decodeState(uploadId: string): AzureState {
  const unknown = () => blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: "The multipart upload is unknown to the provider." })
  try {
    const normalized = uploadId.replaceAll("-", "+").replaceAll("_", "/")
    const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="))
    const parsed: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0))))
    if (!isPlainObject(parsed)) throw unknown()
    return parsed
  }
  catch {
    throw unknown()
  }
}

function bucketOf(options: ResolvedBlobStoreConfig): string {
  if ("bucket" in options && options.bucket) return options.bucket
  if ("bucketName" in options && options.bucketName) return options.bucketName
  throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: "The multipart upload is unknown to the provider." })
}

function resumable(adapter: Adapter, pathname: string, options: BlobMultipartOptions): PartsResumableDriver {
  const driver = adapter.resumableUpload?.(pathname, { cacheControl: options.cacheControl, metadata: options.metadata })
  if (driver?.mode !== "parts") throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: "The multipart upload is unknown to the provider." })
  return driver
}

function session(options: ResolvedBlobStoreConfig, pathname: string, uploadId: string, state: AzureState): ResumableUploadSession {
  if (options.driver === "azure") {
    return { blob: pathname, blockSize: 8 * 1024 * 1024, container: options.container, contentType: state.contentType ?? "application/octet-stream", provider: "azure" }
  }
  return { bucket: bucketOf(options), key: pathname, partSize: s3MinPartSize, provider: "s3", uploadId }
}

function upload(pathname: string, uploadId: string, driver: PartsResumableDriver, head: (pathname: string) => Promise<BlobObject | null>): BlobDriverMultipartUpload {
  return {
    pathname,
    uploadId,
    abort: () => driver.discard(),
    async complete(parts) {
      await driver.complete(orderedMultipartParts(parts).map(part => ({ etag: part.etag, partNumber: part.partNumber, size: 0 })))
      const object = await head(pathname)
      if (!object) throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: "The multipart upload is unknown to the provider." })
      return object
    },
    async uploadPart(partNumber, body) {
      // SAFETY: Blob put bodies stream bytes, which is what a Response body reads.
      const data = new Uint8Array(await new Response(body as ReadableStream<Uint8Array>).arrayBuffer())
      const part = await driver.uploadPart({ data, partNumber })
      return { etag: part.etag ?? "", partNumber }
    },
  }
}

/** Multipart uploads on the S3 family and Azure, through the part driver of files-sdk. */
export function createFilesSdkMultipart(options: ResolvedBlobStoreConfig, adapter: () => Promise<Adapter>, head: (pathname: string) => Promise<BlobObject | null>): Pick<BlobDriverAdapter<unknown>, "createMultipartUpload" | "resumeMultipartUpload"> {
  const isAzure = options.driver === "azure"
  return {
    async createMultipartUpload(pathname, multipartOptions) {
      const driver = resumable(await adapter(), pathname, multipartOptions)
      const created = await driver.begin({ contentType: multipartOptions.contentType ?? "application/octet-stream", total: 0 })
      const uploadId = isAzure ? encodeState(multipartOptions) : created.provider === "s3" ? created.uploadId : ""
      return upload(pathname, uploadId, driver, head)
    },
    async resumeMultipartUpload(pathname, uploadId) {
      const state = isAzure ? decodeState(uploadId) : {}
      const driver = resumable(await adapter(), pathname, state)
      driver.adopt(session(options, pathname, uploadId, state))
      return upload(pathname, uploadId, driver, head)
    },
  }
}
