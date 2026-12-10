import { toArray } from "@vite-hub/internal/arrays"
import { isPlainObject } from "@vite-hub/internal/object"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { gcsCapabilities, minioCapabilities } from "../capabilities.ts"
import { azureStoreCapabilities, azureUnsignedCapabilities, cloudflareHttpCapabilities, gcsUnsignedCapabilities } from "../internal/capability-variants.ts"
import { s3StoreCapabilities } from "../internal/driver-capabilities.ts"
import { byteRangeBounds } from "../internal/byte-range.ts"
import { checkBlobReadSize, readBlobBytes } from "../internal/bounded-read.ts"
import { createFilesSdkMultipart } from "./files-sdk-multipart.ts"
import { downloadDisposition } from "../internal/active-content.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"
import { blobErrorDiagnostics, blobErrors } from "../error-diagnostics.ts"
import { bareETag } from "../internal/etag.ts"
import isBlob from "../internal/is-blob.ts"
import { fromProviderListCursor, toProviderListCursor, unconsumedListCursor } from "../internal/provider-list-cursor.ts"

import type { BlobCapabilities } from "../capabilities.ts"
import type { BlobDriverAdapter, BlobDriverStreamOptions, BlobDriverSignOptions, BlobListOptions, BlobListResult, BlobObject, BlobPutBody, BlobPutOptions, BlobSignedRequest, ResolvedBlobStoreConfig } from "../types.ts"
import type { Adapter, FileInfo, Files, ListOptions, ListResult, UploadCondition } from "files-sdk"

type FilesCtor = typeof import("files-sdk").Files
type FilesInstance = Files<Adapter>
type FoldedCursor = { index: number, providerCursor?: string, providerCursorHistory?: string[] }

async function loadFiles(): Promise<FilesCtor> {
  return (await importOptionalPeer(() => import("files-sdk"), "files-sdk", "files")).Files
}

function isNotFound(error: unknown): boolean {
  const value = error as { code?: unknown, message?: unknown }
  // provider-message-match: files-sdk sets the NotFound code for some providers only. The others say it in text.
  return value?.code === "NotFound" || /not found|object not found/i.test(String(value?.message || ""))
}

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value)
  const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join("")
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

function encodeFoldedCursor(value: FoldedCursor) {
  return encodeBase64Url(JSON.stringify(value))
}

function isNumber(value: unknown): value is number {
  return Number(value) === value
}

function isString(value: unknown): value is string {
  return String(value) === value
}

function decodeFoldedCursor(cursor: string | null | undefined): FoldedCursor {
  if (!cursor) return { index: 0 }
  if (!/^[A-Za-z0-9_-]*$/.test(cursor) || cursor.length % 4 === 1) throw blobErrors.BLOB_INVALID_CURSOR()
  let decoded: string
  try {
    const normalized = cursor.replaceAll("-", "+").replaceAll("_", "/")
    const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="))
    decoded = new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)))
  }
  catch {
    throw blobErrors.BLOB_INVALID_CURSOR()
  }
  if (encodeBase64Url(decoded) !== cursor) throw blobErrors.BLOB_INVALID_CURSOR()
  let parsed: unknown
  try {
    parsed = JSON.parse(decoded)
  }
  catch {
    throw blobErrors.BLOB_INVALID_CURSOR()
  }
  if (!isPlainObject(parsed)) throw blobErrors.BLOB_INVALID_CURSOR()
  const { index, providerCursor, providerCursorHistory } = parsed
  if (
    !isNumber(index)
    || !Number.isInteger(index)
    || index < 0
    || (providerCursor !== undefined && !isString(providerCursor))
    || (providerCursorHistory !== undefined && (!Array.isArray(providerCursorHistory) || !providerCursorHistory.every(isString)))
  ) {
    throw blobErrors.BLOB_INVALID_CURSOR()
  }
  return {
    index,
    providerCursor,
    providerCursorHistory,
  }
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
  const contentType = result.contentType || fallback.contentType
  return {
    contentType,
    cacheControl: fallback.cacheControl,
    etag: result.etag,
    metadata: fallback.metadata || {},
    pathname: result.key,
    size: result.size,
    uploadedAt: result.lastModified ? new Date(result.lastModified) : new Date(),
  }
}

function filesSdkCapabilities(options: ResolvedBlobStoreConfig): BlobCapabilities {
  switch (options.driver) {
    case "azure": return azureStoreCapabilities(options)
    case "gcs": return gcsCapabilities
    case "minio": return minioCapabilities
    case "s3": return s3StoreCapabilities(options.endpoint)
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
    async get(pathname) {
      try {
        return await (await files()).download(pathname).then(file => file.blob())
      }
      catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async getArrayBuffer(pathname) {
      try {
        return await (await files()).download(pathname).then(file => file.arrayBuffer())
      }
      catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async getBounded(pathname, maxBytes) {
      try {
        const client = await files()
        checkBlobReadSize(pathname, maxBytes, (await client.head(pathname)).size)
        const file = await client.download(pathname, { as: "stream" })
        const bytes = await readBlobBytes(pathname, maxBytes, file.stream(), file.size)
        return new Blob([bytes], { type: file.type })
      }
      catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async getStream(pathname, { etag, range }: BlobDriverStreamOptions = {}) {
      const client = await files()
      try {
        const object = mapFileInfo(await client.head(pathname))
        if (etag && object.etag !== etag) return false
        const size = object.size ?? 0
        const bounds = range ? byteRangeBounds(range, size) : size > 0 ? { start: 0, end: size - 1 } : undefined
        if (!bounds) return { body: new Blob([]).stream(), object: { ...object, size } }
        const file = await client.download(pathname, range ? { range: bounds } : {})
        return { body: file.stream(), object: { ...object, size } }
      }
      catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async head(pathname) {
      try {
        return mapFileInfo(await (await files()).head(pathname))
      }
      catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async list(listOptions: BlobListOptions = {}): Promise<BlobListResult> {
      if (listOptions.folded) {
        const client = await files()
        if (client.capabilities.delimiter !== false) {
          const prefix = listOptions.prefix || ""
          const providerPrefix = prefix && !prefix.endsWith("/") ? prefix.slice(0, prefix.lastIndexOf("/") + 1) : listOptions.prefix
          const limit = listOptions.limit ?? 1000
          const result = await listPage(client, {
            cursor: toProviderListCursor(listOptions.cursor),
            delimiter: "/",
            limit: Math.max(limit, 1),
            prefix: providerPrefix,
          })
          const items = result.items.filter(item => item.key.startsWith(prefix))
          const heldBlob = limit === 0 && items.length > 0
          return {
            cursor: heldBlob ? unconsumedListCursor(listOptions.cursor) : fromProviderListCursor(result.cursor),
            folders: (result.prefixes ?? []).filter(folder => folder.startsWith(prefix)).sort(),
            items: limit === 0 ? [] : items.map(mapFileInfo),
          }
        }

        const prefix = listOptions.prefix || ""
        const limit = listOptions.limit ?? 1000
        const initialCursor = decodeFoldedCursor(listOptions.cursor)
        const folders = new Set<string>()
        const objects: BlobObject[] = []
        let providerCursor = initialCursor.providerCursor
        const seenProviderCursors = new Set<string>(initialCursor.providerCursorHistory)
        if (providerCursor) seenProviderCursors.add(providerCursor)
        let start = initialCursor.index
        let nextCursor: string | null = null

        if (limit === 0) {
          const result = await listPage(client, { cursor: providerCursor, limit: 1000, prefix: listOptions.prefix })
          if (start > 0 && start >= result.items.length) throw blobErrors.BLOB_INVALID_CURSOR()
          let heldBlob = false
          for (const item of result.items.slice(start)) {
            const remainder = item.key.slice(prefix.length)
            const firstSlash = remainder.indexOf("/")
            if (firstSlash === -1) heldBlob = true
            else folders.add(item.key.slice(0, prefix.length + firstSlash + 1))
          }
          if (result.cursor && seenProviderCursors.has(result.cursor)) {
            throw blobErrorDiagnostics.BLOB_LIST_CURSOR_REPEATED({ message: "Blob provider listing returned a repeated pagination cursor." })
          }
          nextCursor = heldBlob
            ? listOptions.cursor ?? encodeFoldedCursor({ index: 0 })
            : result.cursor ? encodeFoldedCursor({ index: 0, providerCursor: result.cursor, providerCursorHistory: [...seenProviderCursors] }) : null
        }

        while (limit > 0 && objects.length < limit) {
          const result = await listPage(client, {
            cursor: providerCursor,
            limit: 1000,
            prefix: listOptions.prefix,
          })

          if (start > 0 && start >= result.items.length) {
            throw blobErrors.BLOB_INVALID_CURSOR()
          }

          let consumed = start
          for (const item of result.items.slice(start)) {
            consumed += 1
            const remainder = item.key.slice(prefix.length)
            const firstSlash = remainder.indexOf("/")
            if (firstSlash !== -1) {
              folders.add(item.key.slice(0, prefix.length + firstSlash + 1))
              continue
            }
            objects.push(mapFileInfo(item))
            if (objects.length >= limit) break
          }

          if (result.cursor && seenProviderCursors.has(result.cursor)) {
            throw blobErrorDiagnostics.BLOB_LIST_CURSOR_REPEATED({ message: "Blob provider listing returned a repeated pagination cursor." })
          }
          if (objects.length >= limit) {
            nextCursor = consumed < result.items.length
              ? encodeFoldedCursor({ index: consumed, providerCursor, providerCursorHistory: [...seenProviderCursors] })
              : result.cursor ? encodeFoldedCursor({ index: 0, providerCursor: result.cursor, providerCursorHistory: [...seenProviderCursors] }) : null
            break
          }
          if (consumed < result.items.length) {
            nextCursor = encodeFoldedCursor({ index: consumed, providerCursor, providerCursorHistory: [...seenProviderCursors] })
            break
          }
          if (!result.cursor) {
            nextCursor = null
            break
          }
          seenProviderCursors.add(result.cursor)
          providerCursor = result.cursor
          start = 0
        }

        return {
          cursor: nextCursor,
          folders: [...folders].sort(),
          items: objects,
        }
      }

      const limit = listOptions.limit ?? 1000
      const result = await listPage(await files(), {
        cursor: toProviderListCursor(listOptions.cursor),
        limit: Math.max(limit, 1),
        prefix: listOptions.prefix,
      })
      const heldBlob = limit === 0 && result.items.length > 0

      return {
        cursor: heldBlob ? unconsumedListCursor(listOptions.cursor) : fromProviderListCursor(result.cursor),
        folders: [],
        items: limit === 0 ? [] : result.items.map(mapFileInfo),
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
