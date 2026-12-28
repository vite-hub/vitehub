import { isVitehubOwnedPath } from "@vite-hub/internal/owned-paths"

import { ConsoleRequestError, requestConsole } from "./request"
import { consoleMediaType } from "./media-library"
import { consoleClientErrorDiagnostics } from "../../../console-client-diagnostics.ts"

import type { ConsoleMediaAccess, ConsoleMediaClient, ConsoleMediaFile, ConsoleMediaListing } from "./media-library"

/** One Blob object as the Console Blob route returns it. */
export interface ConsoleBlobObject {
  cacheControl?: string
  contentType?: string
  etag?: string
  metadata: Record<string, string>
  pathname: string
  size?: number
  uploadedAt: string
  urlAvailable?: true
}

export interface ConsoleBlobPage {
  cursor: string | null
  folders: string[]
  items: ConsoleBlobObject[]
  limit: number
  prefix: string
  store: string
  stores: string[]
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return String(value) === value ? value : undefined
}

function stringRecord(value: unknown): Record<string, string> {
  const source = record(value)
  if (!source || Object.values(source).some(entry => text(entry) === undefined)) {
    throw consoleClientErrorDiagnostics.VITE_HUB_R0095({ message: "The Console returned invalid Blob metadata." })
  }
  return Object.fromEntries(Object.entries(source).map(([key, entry]) => [key, String(entry)]))
}

function parseBlob(value: unknown): ConsoleBlobObject {
  const source = record(value)
  const pathname = text(source?.pathname)
  const uploadedAt = text(source?.uploadedAt)
  if (!source || pathname === undefined || uploadedAt === undefined) {
    throw consoleClientErrorDiagnostics.VITE_HUB_R0096({ message: "The Console returned an invalid Blob object." })
  }
  const object: ConsoleBlobObject = {
    metadata: stringRecord(source.metadata),
    pathname,
    uploadedAt,
  }
  const contentType = text(source.contentType)
  if (contentType) object.contentType = contentType
  const etag = text(source.etag)
  if (etag) object.etag = etag
  const cacheControl = text(source.cacheControl)
  if (cacheControl) object.cacheControl = cacheControl
  if (Number.isFinite(source.size)) object.size = Number(source.size)
  if (source.urlAvailable === true) object.urlAvailable = true
  return object
}

/** Validates a page of the Console Blob route. */
export function parseConsoleBlobPage(value: unknown): ConsoleBlobPage {
  const source = record(value)
  if (!source || !Array.isArray(source.items) || !Array.isArray(source.stores)) {
    throw consoleClientErrorDiagnostics.VITE_HUB_R0097({ message: "The Console returned an invalid Blob page." })
  }
  return {
    cursor: text(source.cursor) || null,
    folders: Array.isArray(source.folders) ? source.folders.flatMap(folder => text(folder) ?? []) : [],
    items: source.items.map(parseBlob),
    limit: Number.isInteger(source.limit) ? Number(source.limit) : 100,
    prefix: text(source.prefix) ?? "",
    store: text(source.store) ?? "default",
    stores: source.stores.flatMap(store => text(store) ?? []),
  }
}

const extensionTypes: Record<string, string> = {
  avif: "image/avif", gif: "image/gif", jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", svg: "image/svg+xml", webp: "image/webp",
  m4a: "audio/mp4", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav",
  mov: "video/quicktime", mp4: "video/mp4", webm: "video/webm",
  csv: "text/csv", html: "text/html", md: "text/markdown", pdf: "application/pdf", txt: "text/plain",
}

function displayType(object: ConsoleBlobObject): string {
  if (object.contentType) return object.contentType
  const extension = /\.([a-z0-9]{1,5})$/i.exec(object.pathname)?.[1]?.toLowerCase()
  return (extension && extensionTypes[extension]) || "application/octet-stream"
}

/** A Blob object as a media file. A size the store did not record is `NaN`, which `consoleBytes()` shows as Unknown. */
export function consoleBlobMediaFile(object: ConsoleBlobObject): ConsoleMediaFile {
  return {
    contentType: displayType(object),
    createdAt: object.uploadedAt,
    name: object.pathname.slice(object.pathname.lastIndexOf("/") + 1) || object.pathname,
    pathname: object.pathname,
    size: object.size ?? Number.NaN,
    updatedAt: object.uploadedAt,
  }
}

const writableAccess: ConsoleMediaAccess = { manage: true, read: true, write: true }
const readOnlyAccess: ConsoleMediaAccess = { manage: false, read: true, write: false }

const maximumUploadBytes = 8 * 1024 * 1024
const deleteBatchSize = 100
const deleteFallbackConcurrency = 8

function isBatchUnsupportedError(error: unknown): boolean {
  return error instanceof ConsoleRequestError
    && (error.code === "WHOCALLS_INVALID_INPUT" || error.failureCode === "WHOCALLS_INVALID_INPUT")
}

function isBatchAbortError(error: unknown): boolean {
  return error instanceof ConsoleRequestError
    && (error.status === 401
      || error.code === "WHOCALLS_NOT_ALLOWED"
      || (error.status === 403 && error.code !== "BLOB_RESERVED_PATH")
      || error.code === "CONSOLE_ACCESS_DENIED"
      || error.code === "BLOB_STORE_NOT_FOUND"
      || error.code === "BLOB_DISABLED")
}

function unsupportedError(): Promise<never> {
  return Promise.reject(new ConsoleRequestError(405, "A Blob Store has no folders to create or move. Delete the object and upload it again."))
}

function base64(bytes: Uint8Array): string {
  let binary = ""
  for (let index = 0; index < bytes.byteLength; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

export interface ConsoleBlobMediaOptions {
  /** The access may only read the Blob section, so the page offers no upload or delete. */
  readOnly?: boolean
  /** Called with every page, for the store list. */
  onPage?: (page: ConsoleBlobPage) => void
  /** List objects under `_vitehub/`, which ViteHub writes for itself. */
  showVitehub?: boolean
  store: string
}

/** A media client for one Blob Store. `object()` returns the raw metadata of a listed object. */
export interface ConsoleBlobMediaClient extends ConsoleMediaClient {
  object(pathname: string): ConsoleBlobObject | undefined
}

/**
 * Lists one Blob Store through the Console Blob route. Folders come from a folded listing.
 * Search matches the start of pathnames in the open folder, since Blob providers list by prefix.
 */
export function createConsoleBlobMediaClient(base: string, options: ConsoleBlobMediaOptions): ConsoleBlobMediaClient {
  const objects = new Map<string, ConsoleBlobObject>()
  const blobAccess = options.readOnly ? readOnlyAccess : writableAccess
  let batchDeleteSupported = true

  async function removeIndividually(
    batch: readonly string[],
    removed: string[],
    failed: Array<{ message: string, pathname: string }>,
  ): Promise<string | undefined> {
    let abortMessage: string | undefined
    const outcomes = Array.from<{ message: string, ok: false } | { ok: true }>({ length: batch.length })
    let nextIndex = 0
    const workerCount = Math.min(deleteFallbackConcurrency, batch.length)
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (abortMessage === undefined && nextIndex < batch.length) {
        const index = nextIndex++
        const pathname = batch[index]!
        try {
          await requestConsole(base, { body: { action: "delete", pathname, store: options.store }, method: "POST" })
          objects.delete(pathname)
          outcomes[index] = { ok: true }
        }
        catch (error) {
          const message = error instanceof Error ? error.message : "The object could not be deleted."
          if (isBatchAbortError(error)) abortMessage ??= message
          outcomes[index] = { message, ok: false }
        }
      }
    }))
    for (let index = 0; index < nextIndex; index++) {
      const pathname = batch[index]!
      const outcome = outcomes[index]!
      if (outcome.ok) removed.push(pathname)
      else failed.push({ message: outcome.message, pathname })
    }
    if (abortMessage !== undefined) {
      for (const pathname of batch.slice(nextIndex)) failed.push({ message: abortMessage, pathname })
    }
    return abortMessage
  }

  async function page(query: { cursor?: string, folded: boolean, limit?: number, prefix: string }, signal?: AbortSignal): Promise<ConsoleBlobPage> {
    const request: Parameters<typeof requestConsole>[1] = {
      query: {
        cursor: query.cursor,
        folded: query.folded || undefined,
        limit: query.limit,
        prefix: query.prefix || undefined,
        showVitehub: options.showVitehub || undefined,
        store: options.store,
      },
    }
    if (signal) request.signal = signal
    const result = parseConsoleBlobPage(await requestConsole(base, request))
    for (const object of result.items) objects.set(object.pathname, object)
    options.onPage?.(result)
    return result
  }

  return {
    capabilities: { folders: false, move: false },
    async list(query = {}, signal) {
      const folder = query.folder ?? ""
      const search = query.search ?? ""
      const listing = await page({
        ...(query.cursor ? { cursor: query.cursor } : {}),
        folded: !search,
        prefix: `${folder ? `${folder}/` : ""}${search}`,
      }, signal)
      const items = listing.items.filter(object => !object.pathname.endsWith("/")).map(consoleBlobMediaFile)
      const result: ConsoleMediaListing = {
        access: blobAccess,
        folder,
        folders: listing.folders,
        hasMore: listing.cursor !== null,
        items: query.type ? items.filter(item => consoleMediaType(item.contentType) === query.type) : items,
        served: null,
        store: listing.store,
      }
      if (listing.cursor) result.cursor = listing.cursor
      return result
    },
    async get(pathname) {
      const known = objects.get(pathname)
      if (known) return consoleBlobMediaFile(known)
      const listing = await page({ folded: false, limit: 10, prefix: pathname })
      const object = listing.items.find(entry => entry.pathname === pathname)
      if (!object) throw new ConsoleRequestError(404, `No object ${pathname} in store ${options.store}.`)
      return consoleBlobMediaFile(object)
    },
    info: async () => ({ access: blobAccess, served: null, store: options.store }),
    object: pathname => objects.get(pathname),
    usage: async () => ({}),
    createFolder: unsupportedError,
    isProtected: isVitehubOwnedPath,
    move: unsupportedError,
    moveFolder: unsupportedError,
    async remove(pathnames) {
      const removed: string[] = []
      const failed: Array<{ message: string, pathname: string }> = []
      const deletable: string[] = []
      for (const pathname of pathnames) {
        if (isVitehubOwnedPath(pathname)) {
          failed.push({ message: "ViteHub keeps this file for itself, so it cannot be deleted here.", pathname })
          continue
        }
        deletable.push(pathname)
      }
      if (deletable.length === 0) return { failed, removed }
      if (deletable.length === 1 || !batchDeleteSupported) {
        await removeIndividually(deletable, removed, failed)
        return { failed, removed }
      }
      for (let start = 0; start < deletable.length; start += deleteBatchSize) {
        const chunk = deletable.slice(start, start + deleteBatchSize)
        if (!batchDeleteSupported || chunk.length === 1) {
          await removeIndividually(deletable.slice(start), removed, failed)
          break
        }
        try {
          await requestConsole(base, { body: { action: "delete", pathnames: chunk, store: options.store }, method: "POST" })
          for (const pathname of chunk) {
            objects.delete(pathname)
            removed.push(pathname)
          }
        }
        catch (error) {
          const unsupported = isBatchUnsupportedError(error)
          const rejectedPath = error instanceof ConsoleRequestError
            && (error.code === "BLOB_INVALID_INPUT" || error.code === "BLOB_RESERVED_PATH" || error.code === "BLOB_PATHNAME_INVALID" || error.code === "BLOB_PATHNAME_TOO_LONG")
          if (isBatchAbortError(error) || (!unsupported && !rejectedPath)) {
            const message = error instanceof Error ? error.message : "The object could not be deleted."
            for (const pathname of deletable.slice(start)) failed.push({ message, pathname })
            break
          }
          if (unsupported) batchDeleteSupported = false
          const message = await removeIndividually(chunk, removed, failed)
          if (message !== undefined) {
            for (const pathname of deletable.slice(start + chunk.length)) failed.push({ message, pathname })
            break
          }
        }
      }
      return { failed, removed }
    },
    removeCropReplacement: unsupportedError,
    removeFolder: unsupportedError,
    update: unsupportedError,
    async upload(file, uploadOptions = {}) {
      if (file.size > maximumUploadBytes) throw new ConsoleRequestError(413, `${file.name} is larger than 8 MiB. Upload larger files from the application or with the tools of your provider.`)
      const pathname = `${uploadOptions.folder ? `${uploadOptions.folder}/` : ""}${file.name}`
      if (isVitehubOwnedPath(pathname)) throw new ConsoleRequestError(403, "ViteHub keeps the paths under _vitehub/ for itself. Upload to another folder.")
      const data = base64(new Uint8Array(await file.arrayBuffer()))
      const send = (overwrite: boolean) => {
        const request: Parameters<typeof requestConsole>[1] = {
          body: { action: "put", contentType: file.type || undefined, data, overwrite, pathname, store: options.store },
          method: "POST",
        }
        if (uploadOptions.signal) request.signal = uploadOptions.signal
        return requestConsole(base, request)
      }
      let response: unknown
      try {
        response = await send(false)
      }
      catch (error) {
        if (!(error instanceof ConsoleRequestError) || error.failureCode !== "BLOB_EXISTS") throw error
        if (!await uploadOptions.confirmReplace?.(pathname)) throw new ConsoleRequestError(409, `${pathname} already exists, so it was not replaced.`)
        response = await send(true)
      }
      const result = record(response)
      const object = parseBlob(record(result?.object))
      objects.set(object.pathname, object)
      uploadOptions.onProgress?.(1)
      return { duplicate: false, file: consoleBlobMediaFile(object) }
    },
  }
}
