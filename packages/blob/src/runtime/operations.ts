import * as v from "valibot"
import { isVitehubOwnedPath } from "@vite-hub/internal/owned-paths"
import { redactInspectionText, redactInspectionValue } from "@vite-hub/internal/inspect"
import { blob } from "@vite-hub/blob"
import { getBlobRuntimeConfig } from "@vite-hub/blob/runtime/state"

import { blobErrorDiagnostics, blobErrors } from "../error-diagnostics.ts"
import { blobError } from "../errors.ts"

import {
  blobDevDefaultListLimit,
  blobDevMaximumListLimit,
  blobDevMaximumUploadBytes,
} from "../results.ts"

import type { Result } from "@vite-hub/runtime"

import type { BlobErrorCode, BlobObject, BlobStorage, ResolvedBlobModuleOptions, ResolvedBlobStoreConfig } from "../types.ts"
import type { MediaRecord, MediaVariantEntry } from "../media/types.ts"

/** Store names and drivers that the Blob configuration of this runtime defines. `default` is first. */
export interface BlobDevStore {
  driver: ResolvedBlobStoreConfig["driver"]
  name: string
}

/**
 * Blob metadata that the CLI prints. It matches the Console Blob page: the object URL is not included, because a
 * signed URL can carry credentials. Metadata values under secret names are redacted.
 */
export interface BlobDevObject {
  cacheControl?: string
  contentType?: string
  etag?: string
  metadata: Record<string, unknown>
  pathname: string
  size?: number
  uploadedAt: string
  /** `true` when the storage returned a URL for the object. */
  urlAvailable?: true
}

export interface BlobDevListResult {
  /** `null` on the last page. Otherwise pass it as `--cursor` to read the next page. */
  cursor: string | null
  /** With `folded`: the folders directly under `prefix`, without a trailing slash. */
  folders: string[]
  items: BlobDevObject[]
  limit: number
  prefix: string
  store: string
  stores: string[]
}

export interface BlobDevHeadResult {
  object: BlobDevObject
  store: string
}

/** One downloaded file. The bytes travel as base64 in the JSON result. */
export interface BlobDevGetResult {
  contentType?: string
  /** The file, as base64. */
  data: string
  pathname: string
  size: number
  store: string
}

export interface BlobDevPutResult {
  /**
   * Whether the metadata read immediately before the write found no blob.
   * This is best-effort: eventually consistent providers and concurrent writers can make it stale.
   */
  created: boolean
  object: BlobDevObject
  store: string
}

export interface BlobDevDeleteResult {
  /**
   * Whether the metadata read immediately before the delete found a blob.
   * This is best-effort: eventually consistent providers and concurrent writers can make it stale.
   */
  deleted: boolean
  pathname: string
  store: string
}

export interface BlobDevMediaResult {
  record: MediaRecord
  store: string
}

export interface BlobDevVariantsResult {
  pathname: string
  store: string
  variants: MediaVariantEntry[]
}

/** The input of a `blob.*` operation, after the schema checked it. */
export interface BlobOperationInput {
  contentType?: string
  cursor?: string
  /** `put`: the file as base64. */
  data?: string
  /** `list`: group the pathnames under `prefix` into folders. */
  folded?: boolean
  limit?: number
  /** `put`: `false` refuses to replace a blob that exists. Default: replace. */
  overwrite?: boolean
  pathname?: string
  pathnames?: string[]
  prefix?: string
  /** `list`: also show the objects that ViteHub keeps for itself. */
  showVitehub?: boolean
  /** Store name. Defaults to `default`. */
  store?: string
}

const blobOperationStatus = new Map<string, number>([
  ["BLOB_CONFLICT", 409],
  ["BLOB_DISABLED", 409],
  ["BLOB_DOWNLOAD_TOO_LARGE", 413],
  ["BLOB_EXISTS", 409],
  ["BLOB_INVALID_CURSOR", 400],
  ["BLOB_INVALID_INPUT", 400],
  ["BLOB_NOT_FOUND", 404],
  ["BLOB_OPERATION_FAILED", 502],
  ["BLOB_PATHNAME_TOO_LONG", 400],
  ["BLOB_RESERVED_PATH", 403],
  ["BLOB_STORE_ACCESS_MISMATCH", 502],
  ["BLOB_STORE_NOT_FOUND", 404],
  ["BLOB_UPLOAD_TOO_LARGE", 413],
])

const maximumPathnameLength = 1_024
const base64Pattern = /^[A-Za-z0-9+/]*={0,2}$/
const maximumListPages = 10

function resolvedStores(config: false | ResolvedBlobModuleOptions): BlobDevStore[] {
  if (!config) return []
  const stores = Object.entries(config.stores ?? { default: config.store })
    .map(([name, store]) => ({ driver: store.driver, name }))
  return [
    ...stores.filter(store => store.name === "default"),
    ...stores.filter(store => store.name !== "default").sort((left, right) => left.name.localeCompare(right.name)),
  ]
}

/** Returns the Blob stores of this runtime. The operations accept only these store names. */
export async function listBlobDevStores(): Promise<BlobDevStore[]> {
  return resolvedStores(await getBlobRuntimeConfig())
}

function redactedMetadata(value: Record<string, string>): Record<string, unknown> {
  const redacted = redactInspectionValue({ ...value })
  return v.is(v.record(v.string(), v.unknown()), redacted) ? { ...redacted } : {}
}

/** Converts one Blob object to the metadata that the CLI and the Console show. */
export function serializeBlobDevObject(object: BlobObject): BlobDevObject {
  return {
    metadata: redactedMetadata(object.metadata),
    pathname: object.pathname,
    uploadedAt: object.uploadedAt.toISOString(),
    ...(object.cacheControl ? { cacheControl: object.cacheControl } : {}),
    ...(object.contentType ? { contentType: object.contentType } : {}),
    ...(object.etag ? { etag: object.etag } : {}),
    ...(object.size !== undefined ? { size: object.size } : {}),
    ...(object.url ? { urlAvailable: true as const } : {}),
  }
}

function notFound(pathname: string, store: string) {
  return blobError("BLOB_NOT_FOUND", "get", store, { detail: `Blob ${pathname} was not found in store ${store}.` })
}

function unwrap<TResult>(result: Result<TResult, BlobErrorCode>): TResult {
  const [error, value] = result
  if (error) throw error
  return value
}

async function headOrUndefined(storage: BlobStorage, pathname: string): Promise<BlobObject | undefined> {
  return unwrap(await storage.head(pathname)) ?? undefined
}

function selectStore(stores: readonly BlobDevStore[], name = "default"): { name: string, storage: BlobStorage } {
  if (stores.length === 0) {
    throw blobErrorDiagnostics.BLOB_DISABLED()
  }
  if (!stores.some(entry => entry.name === name)) {
    throw blobErrorDiagnostics.BLOB_STORE_NOT_FOUND({ name, stores: stores.map(entry => entry.name).join(", ") })
  }
  return { name, storage: name === "default" ? blob : blob.store(name) }
}

function requirePathname(operation: string, input: BlobOperationInput): string {
  if (!input.pathname) throw blobErrorDiagnostics.BLOB_INVALID_INPUT({ operation, problem: "pathname" })
  if (input.pathname.length > maximumPathnameLength) throw blobErrorDiagnostics.BLOB_INVALID_INPUT({ problem: "pathname-length" })
  return input.pathname
}

function requireWritablePath(operation: string, pathname: string): void {
  try { pathname = decodeURIComponent(pathname) }
  catch { /* Storage also keeps the original pathname when decoding fails. */ }
  if (!isVitehubOwnedPath(pathname)) return
  throw blobErrors.BLOB_RESERVED_PATH({ operation, pathname })
}

function decodeUpload(data: string | undefined): Uint8Array {
  if (data === undefined) throw blobErrorDiagnostics.BLOB_INVALID_INPUT({ problem: "data" })
  if (data.length % 4 !== 0 || !base64Pattern.test(data)) throw blobErrorDiagnostics.BLOB_INVALID_INPUT({ problem: "base64" })
  const size = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0)
  if (size > blobDevMaximumUploadBytes) {
    throw blobErrorDiagnostics.BLOB_UPLOAD_TOO_LARGE({ limit: blobDevMaximumUploadBytes, size })
  }
  return Uint8Array.from(atob(data), character => character.charCodeAt(0))
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let index = 0; index < bytes.byteLength; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

/**
 * Runs one `blob.*` operation against the Blob stores of this runtime. The Nitro runtime owns the stores and their
 * bindings, so this runs where the app does.
 */
export async function runBlobOperation(operation: BlobDevOperation, input: BlobOperationInput, stores?: readonly BlobDevStore[]): Promise<unknown> {
  try {
    return await runOperation(operation, input, stores)
  }
  catch (error) {
    const code: unknown = Reflect.get(Object(error), "code")
    const status = typeof code === "string" ? blobOperationStatus.get(code) : undefined
    if (!status || !(error instanceof Error)) throw error
    const cause = error.cause instanceof Error ? ` ${error.cause.message}` : ""
    Object.defineProperty(error, "status", { configurable: true, enumerable: true, value: status, writable: true })
    throw Object.assign(error, { statusMessage: redactInspectionText(`${error.message}${cause}`) })
  }
}

type BlobDevOperation = "list" | "head" | "get" | "put" | "delete" | "media" | "variants"

async function runOperation(operation: BlobDevOperation, input: BlobOperationInput, stores?: readonly BlobDevStore[]): Promise<unknown> {
  const available = stores ?? await listBlobDevStores()
  const selected = selectStore(available, input.store)
  switch (operation) {
    case "list": {
      const limit = input.limit ?? blobDevDefaultListLimit
      if (limit > blobDevMaximumListLimit) throw blobErrorDiagnostics.BLOB_INVALID_INPUT({ limit: blobDevMaximumListLimit, problem: "limit" })
      if ((input.prefix?.length ?? 0) > maximumPathnameLength) throw blobErrorDiagnostics.BLOB_INVALID_INPUT({ problem: "prefix-length" })
      const prefix = input.prefix ?? ""
      const folded = input.folded === true
      const visible = (pathname: string) => input.showVitehub === true || !isVitehubOwnedPath(pathname)
      const listOptions = (cursor: string | undefined, size: number) => ({ ...(cursor ? { cursor } : {}), ...(folded ? { folded } : {}), limit: size, prefix })
      let page = unwrap(await selected.storage.list(listOptions(input.cursor, limit)))
      const items = page.items.filter(object => visible(object.pathname))
      const folders = new Set(page.folders.filter(visible))
      for (let pages = 1; input.showVitehub !== true && items.length + folders.size < limit && page.cursor && pages < maximumListPages; pages++) {
        page = unwrap(await selected.storage.list(listOptions(page.cursor, limit - items.length - folders.size)))
        items.push(...page.items.filter(object => visible(object.pathname)))
        for (const folder of page.folders) if (visible(folder)) folders.add(folder)
      }
      const result: BlobDevListResult = {
        cursor: page.cursor,
        folders: folded ? [...folders].map(folder => folder.replace(/\/+$/, "")).sort() : [],
        items: items.map(serializeBlobDevObject),
        limit,
        prefix,
        store: selected.name,
        stores: available.map(store => store.name),
      }
      return result
    }
    case "head": {
      const pathname = requirePathname(operation, input)
      const object = await headOrUndefined(selected.storage, pathname)
      if (!object) throw notFound(pathname, selected.name)
      const result: BlobDevHeadResult = { object: serializeBlobDevObject(object), store: selected.name }
      return result
    }
    case "get": {
      const pathname = requirePathname(operation, input)
      const [error, file] = await selected.storage.get(pathname, { maxBytes: blobDevMaximumUploadBytes })
      if (error) {
        if (error.code === "BLOB_READ_TOO_LARGE") {
          throw blobErrorDiagnostics.BLOB_DOWNLOAD_TOO_LARGE({ cause: error, limit: blobDevMaximumUploadBytes, pathname })
        }
        throw error
      }
      if (!file) throw notFound(pathname, selected.name)
      if (file.size > blobDevMaximumUploadBytes) {
        throw blobErrorDiagnostics.BLOB_DOWNLOAD_TOO_LARGE({ limit: blobDevMaximumUploadBytes, pathname, size: file.size })
      }
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (bytes.byteLength > blobDevMaximumUploadBytes) {
        throw blobErrorDiagnostics.BLOB_DOWNLOAD_TOO_LARGE({ limit: blobDevMaximumUploadBytes, pathname, size: bytes.byteLength })
      }
      const result: BlobDevGetResult = { data: encodeBase64(bytes), pathname, size: bytes.byteLength, store: selected.name }
      if (file.type) result.contentType = file.type
      return result
    }
    case "put": {
      const pathname = requirePathname(operation, input)
      requireWritablePath(operation, pathname)
      const bytes = decodeUpload(input.data)
      const existed = await headOrUndefined(selected.storage, pathname)
      if (existed && input.overwrite === false) throw blobErrorDiagnostics.BLOB_EXISTS({ pathname, store: selected.name })
      const object = unwrap(await selected.storage.put(pathname, bytes, {
        ...(input.contentType ? { contentType: input.contentType } : {}),
        ...(input.overwrite === false ? { overwrite: false } : {}),
      }))
      const result: BlobDevPutResult = { created: !existed, object: serializeBlobDevObject(object), store: selected.name }
      return result
    }
    case "media": {
      const pathname = requirePathname(operation, input)
      const record = unwrap(await selected.storage.media.get(pathname))
      if (!record) throw notFound(pathname, selected.name)
      const result: BlobDevMediaResult = { record, store: selected.name }
      return result
    }
    case "variants": {
      const pathname = requirePathname(operation, input)
      if (!await headOrUndefined(selected.storage, pathname)) throw notFound(pathname, selected.name)
      const result: BlobDevVariantsResult = { pathname, store: selected.name, variants: unwrap(await selected.storage.media.variants(pathname)) }
      return result
    }
    case "delete": {
      if (input.pathnames) {
        const pathnames = input.pathnames.map(pathname => requirePathname(operation, { pathname }))
        for (const pathname of pathnames) requireWritablePath(operation, pathname)
        unwrap(await selected.storage.delete(pathnames))
        return { processed: pathnames.length, pathnames, store: selected.name }
      }
      const pathname = requirePathname(operation, input)
      requireWritablePath(operation, pathname)
      const existed = await headOrUndefined(selected.storage, pathname)
      unwrap(await selected.storage.delete(pathname))
      const result: BlobDevDeleteResult = { deleted: Boolean(existed), pathname, store: selected.name }
      return result
    }
  }
}
