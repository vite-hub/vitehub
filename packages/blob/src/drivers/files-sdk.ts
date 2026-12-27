import { toArray } from "@vite-hub/internal/arrays"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { gcsCapabilities, minioCapabilities } from "../capabilities.ts"
import { azureStoreCapabilities, azureUnsignedCapabilities, cloudflareHttpCapabilities, gcsBindingCapabilities, gcsUnsignedCapabilities, gcsWorkloadIdentityCapabilities, s3BindingCapabilities, s3RoleCapabilities } from "../internal/capability-variants.ts"
import { s3StoreCapabilities } from "../internal/driver-capabilities.ts"
import { byteRangeBounds } from "../internal/byte-range.ts"
import { KEYLESS_AZURE_MAX_EXPIRES_IN, KEYLESS_S3_MAX_EXPIRES_IN } from "../internal/keyless-store.ts"
import { checkBlobReadSize, readBlobBytes } from "../internal/bounded-read.ts"
import { createFilesSdkMultipart } from "./files-sdk-multipart.ts"
import { downloadDisposition } from "../internal/active-content.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"
import { bareETag } from "../internal/etag.ts"
import isBlob from "../internal/is-blob.ts"
import { fromProviderListCursor, toProviderListCursor, unconsumedListCursor } from "../internal/provider-list-cursor.ts"

import type { BlobCapabilities } from "../capabilities.ts"
import type { BlobDriverAdapter, BlobDriverStreamOptions, BlobDriverSignOptions, BlobListOptions, BlobListResult, BlobObject, BlobPutBody, BlobPutOptions, BlobSignedRequest, ResolvedBlobStoreConfig } from "../types.ts"
import type { Adapter, FileInfo, Files, ListOptions, ListResult, UploadCondition } from "files-sdk"

type FilesCtor = typeof import("files-sdk").Files
type FilesInstance = Files<Adapter>

async function loadFiles(): Promise<FilesCtor> {
  return (await importOptionalPeer(() => import("files-sdk"), "files-sdk", "files")).Files
}

function isNotFound(error: unknown): boolean {
  const value = error as { code?: unknown, message?: unknown }
  // provider-message-match: files-sdk sets the NotFound code for some providers only. The others say it in text.
  return value?.code === "NotFound" || /not found|object not found/i.test(String(value?.message || ""))
}

function mapFileInfo(file: FileInfo): BlobObject {
  return {
    contentType: file.contentType,
    etag: file.etag,
    metadata: file.metadata || {},
    pathname: file.key,
    size: file.size,
    uploadedAt: file.lastModified ? new Date(file.lastModified) : new Date(),
  }
}

function mapUploadResult(result: FileInfo, fallback: BlobPutOptions): BlobObject {
  return {
    ...mapFileInfo(result),
    cacheControl: fallback.cacheControl,
    contentType: result.contentType || fallback.contentType,
    metadata: fallback.metadata || {},
  }
}

async function nullIfNotFound<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run()
  }
  catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

function filesSdkCapabilities(options: ResolvedBlobStoreConfig): BlobCapabilities {
  switch (options.driver) {
    case "azure": return azureStoreCapabilities(options)
    case "gcs": return options.binding ? gcsBindingCapabilities : options.workloadIdentityProvider ? gcsWorkloadIdentityCapabilities : gcsCapabilities
    case "minio": return minioCapabilities
    case "s3": return options.binding ? s3BindingCapabilities : options.roleArn ? s3RoleCapabilities : s3StoreCapabilities(options.endpoint)
    default: return cloudflareHttpCapabilities
  }
}

async function signRequest(client: FilesInstance, capabilities: BlobCapabilities, pathname: string, signOptions: BlobDriverSignOptions): Promise<BlobSignedRequest> {
  const { signedUpload, signedUrl } = client.capabilities
  if (signOptions.method === "GET") {
    if (!signedUrl.supported || signedUrl.expiry !== "exact") throw unsupportedOperation("BLOB", capabilities, "signGet", "The provider has no expiring read URL.")
    const disposition = downloadDisposition(pathname, signOptions.download)
    if (disposition && !signedUrl.disposition) throw unsupportedOperation("BLOB", capabilities, "signGet", "The provider cannot bind `download` to a read URL.")
    return { headers: {}, method: "GET", url: await client.url(pathname, { expiresIn: signOptions.expiresIn, ...(disposition ? { responseContentDisposition: disposition } : {}) }) }
  }
  if (!signedUpload.supported) throw unsupportedOperation("BLOB", capabilities, "signPut", "The provider has no signed upload URL.")
  if (signOptions.contentType && !signedUpload.contentType) throw unsupportedOperation("BLOB", capabilities, "signPut", "The provider cannot bind `contentType` to a signed upload.")
  const upload = await client.signedUploadUrl(pathname, { contentType: signOptions.contentType, expiresIn: signOptions.expiresIn })
  if (upload.method !== "PUT") throw unsupportedOperation("BLOB", capabilities, "signPut", "The provider signs uploads as a POST form.")
  return { headers: upload.headers ?? {}, method: "PUT", url: upload.url }
}

async function listPage(client: FilesInstance, listOptions: ListOptions): Promise<ListResult> {
  try {
    return await client.list(listOptions)
  }
  catch (error) {
    // provider-message-match: files-sdk drops the Node file system code. Only the message keeps ENOTDIR.
    if (error instanceof Error && /ENOTDIR/.test(error.message)) {
      throw Object.assign(error, { code: "ENOTDIR" })
    }
    throw error
  }
}

async function getUploadUrl(client: FilesInstance, pathname: string): Promise<string | undefined> {
  try {
    return await client.url(pathname)
  }
  catch {
    return undefined
  }
}

export function createFilesSdkDriver<TOptions extends ResolvedBlobStoreConfig>(
  options: TOptions,
  createAdapter: (options: TOptions) => Adapter | Promise<Adapter>,
  FilesConstructor?: FilesCtor,
): BlobDriverAdapter<TOptions> {
  let filesPromise: Promise<FilesInstance> | undefined
  let adapterPromise: Promise<Adapter> | undefined
  let capabilities = filesSdkCapabilities(options)

  async function createFiles() {
    const Files = FilesConstructor ?? await loadFiles()
    adapterPromise = Promise.resolve(createAdapter(options))
    const client = new Files({ adapter: await adapterPromise })
    if (options.driver === "azure") {
      const { signedUpload, signedUrl } = client.capabilities
      if (!signedUpload.supported && (!signedUrl.supported || signedUrl.expiry !== "exact")) capabilities = azureUnsignedCapabilities
    }
    return client
  }

  async function adapter() {
    await files()
    return await adapterPromise!
  }

  async function files() {
    filesPromise ||= createFiles().catch((error: unknown) => {
      filesPromise = undefined
      throw error
    })
    return await filesPromise
  }

  async function upload(client: FilesInstance, pathname: string, body: BlobPutBody, putOptions: BlobPutOptions, condition?: UploadCondition): Promise<BlobObject> {
    const contentType = putOptions.contentType || (isBlob(body) ? body.type : undefined)
    const uploadOptions = {
      cacheControl: putOptions.cacheControl,
      contentLength: putOptions.contentLength,
      contentType,
      metadata: putOptions.metadata,
    }
    const result = condition
      ? await client.upload(pathname, body as never, { cacheControl: putOptions.cacheControl, condition, contentType, metadata: putOptions.metadata })
      : await client.upload(pathname, body as never, uploadOptions)
    return {
      ...mapUploadResult(result, putOptions),
      pathname: result.key,
      contentType: result.contentType || contentType,
      url: await getUploadUrl(client, result.key),
    }
  }

  const driver: BlobDriverAdapter<TOptions> = {
    name: options.driver,
    options,
    get capabilities() { return capabilities },
    ...(capabilities.multipart ? createFilesSdkMultipart(options, adapter, pathname => driver.head(pathname)) : {}),
    async delete(pathnames) {
      const client = await files()
      await Promise.all(toArray(pathnames).map(async pathname => {
        try {
          await client.delete(pathname)
        }
        catch (error) {
          if (!isNotFound(error)) throw error
        }
      }))
    },
    get: pathname => nullIfNotFound(async () => (await (await files()).download(pathname)).blob()),
    getArrayBuffer: pathname => nullIfNotFound(async () => (await (await files()).download(pathname)).arrayBuffer()),
    getBounded: (pathname, maxBytes) => nullIfNotFound(async () => {
      const client = await files()
      checkBlobReadSize(pathname, maxBytes, (await client.head(pathname)).size)
      const file = await client.download(pathname, { as: "stream" })
      const bytes = await readBlobBytes(pathname, maxBytes, file.stream(), file.size)
      return new Blob([bytes], { type: file.type })
    }),
    async getStream(pathname, { etag, range }: BlobDriverStreamOptions = {}) {
      const client = await files()
      return nullIfNotFound(async () => {
        const downloadHasMetadata = !(options.driver === "gcs" && (options.binding || options.workloadIdentityProvider))
        if (!range && downloadHasMetadata) {
          for (let attempt = 0; attempt < 3; attempt++) {
            const file = await client.download(pathname, { as: "stream" })
            if (file.size > 0 && file.etag !== undefined && file.contentType !== undefined) {
              const object = { ...mapFileInfo(file), pathname: file.key || pathname, size: file.size }
              if (etag && object.etag !== etag) {
                await file.stream().cancel()
                return false
              }
              return { body: file.stream(), object }
            }
            const stream = file.stream()
            try {
              const object = mapFileInfo(await client.head(pathname))
              if (file.etag !== undefined && object.etag !== undefined && file.etag !== object.etag) {
                await stream.cancel()
                continue
              }
              if (etag && object.etag !== etag) {
                await stream.cancel()
                return false
              }
              return { body: stream, object: { ...object, size: file.size || object.size || 0 } }
            }
            catch (error) {
              await stream.cancel().catch(() => undefined)
              throw error
            }
          }
          throw blobErrorDiagnostics.BLOB_OBJECT_CHANGED_DURING_READ({ step: "contents" })
        }
        const object = mapFileInfo(await client.head(pathname))
        if (etag && object.etag !== etag) return false
        const size = object.size ?? 0
        const bounds = range ? byteRangeBounds(range, size) : size > 0 ? { start: 0, end: size - 1 } : undefined
        if (!bounds) return { body: new Blob([]).stream(), object: { ...object, size } }
        const file = await client.download(pathname, { as: "stream", ...(range ? { range: bounds } : {}) })
        return { body: file.stream(), object: { ...object, size: range ? size : file.size || size } }
      })
    },
    head: pathname => nullIfNotFound(async () => mapFileInfo(await (await files()).head(pathname))),
    async list({ cursor, folded, limit = 1000, prefix }: BlobListOptions = {}): Promise<BlobListResult> {
      const providerPrefix = folded && prefix && !prefix.endsWith("/") ? prefix.slice(0, prefix.lastIndexOf("/") + 1) : prefix
      const result = await listPage(await files(), {
        cursor: toProviderListCursor(cursor),
        ...(folded ? { delimiter: "/" } : {}),
        limit: Math.max(limit, 1),
        prefix: providerPrefix,
      })
      const items = folded && prefix ? result.items.filter(item => item.key.startsWith(prefix)) : result.items
      const heldBlob = limit === 0 && items.length > 0
      return {
        cursor: heldBlob ? unconsumedListCursor(cursor) : fromProviderListCursor(result.cursor),
        folders: folded ? (result.prefixes ?? []).filter(folder => folder.startsWith(prefix ?? "")).sort() : [],
        items: limit === 0 ? [] : items.map(mapFileInfo),
      }
    },
    async copy(from, to) {
      try {
        await (await files()).copy(from, to)
      }
      catch (error) {
        if (isNotFound(error) || !await driver.head(from)) return null
        throw error
      }
      return await driver.head(to)
    },
    async put(pathname: string, body: BlobPutBody, putOptions: BlobPutOptions = {}) {
      return await upload(await files(), pathname, body, putOptions)
    },
    async putIf(pathname, body, putOptions, condition) {
      const client = await files()
      const flag = condition.type === "create" ? "createOnly" : "ifMatch"
      if (!client.capabilities.conditional[condition.type]) throw unsupportedOperation("BLOB", capabilities, flag, "The provider cannot run this conditional write.")
      try {
        const bytes = body instanceof ReadableStream ? await new Response(body as ReadableStream<Uint8Array>).arrayBuffer() : body
        return await upload(client, pathname, bytes, putOptions, condition.type === "create" ? condition : { etag: bareETag(condition.etag), type: "replace" })
      }
      catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        const cause = (error as { cause?: { name?: string, Code?: string } } | null)?.cause
        const providerCode = cause?.name ?? cause?.Code
        const missingTarget = code === "NotFound" && (!providerCode || providerCode === "NoSuchKey" || providerCode === "NotFound")
        if (code === "Conflict" || (condition.type === "replace" && missingTarget)) return null
        if (code === "Unsupported") throw Object.assign(unsupportedOperation("BLOB", capabilities, flag, "The provider rejected this conditional write."), { cause: error })
        throw error
      }
    },
    url: async pathname => await getUploadUrl(await files(), pathname),
    async sign(pathname, signOptions) {
      if (options.driver === "azure" && (options.managedIdentity || options.tenantId) && signOptions.expiresIn > KEYLESS_AZURE_MAX_EXPIRES_IN) {
        throw unsupportedOperation("BLOB", capabilities, signOptions.method === "GET" ? "signGet" : "signPut", `An Azure identity signs a URL for at most ${KEYLESS_AZURE_MAX_EXPIRES_IN} seconds. Pass a smaller \`expiresIn\`.`)
      }
      if (options.driver === "s3" && options.roleArn && signOptions.expiresIn > KEYLESS_S3_MAX_EXPIRES_IN) {
        throw unsupportedOperation("BLOB", capabilities, signOptions.method === "GET" ? "signGet" : "signPut", `Temporary AWS credentials sign a URL for at most ${KEYLESS_S3_MAX_EXPIRES_IN} seconds. Pass a smaller \`expiresIn\`.`)
      }
      const client = await files()
      try {
        return await signRequest(client, capabilities, pathname, signOptions)
      }
      catch (error) {
        if (options.driver !== "gcs" || !(error instanceof Error) || error.message !== "Cannot sign data without `client_email`.") throw error
        capabilities = gcsUnsignedCapabilities
        throw unsupportedOperation("BLOB", capabilities, signOptions.method === "GET" ? "signGet" : "signPut")
      }
    },
  }
  return driver
}
