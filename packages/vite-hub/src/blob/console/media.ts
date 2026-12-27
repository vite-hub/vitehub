import { consoleAccessAllows, consoleAccessWrites, type ConsoleAccess } from "../../console/runtime/server/access.ts"
import { getConsoleBlob } from "../../console/runtime/server/blob.ts"
import { consoleActionError, consoleDocumentActionContext, loadConsoleDocumentActions, runConsoleDocumentAction, type ConsoleMediaAccess } from "../../console/runtime/server/documents.ts"
import { consoleRequestError } from "../../console/runtime/server/request.ts"
import { getConsoleSections } from "../../console/runtime/server/sections.ts"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import type { BlobErrorCode, BlobStorage } from "@vite-hub/blob"
import type { MediaFocalPoint, MediaRecord, MediaUpdate } from "@vite-hub/blob/media"
import type { Result } from "@vite-hub/runtime"

/** The media actions that one Console request may call. */
export const consoleMediaActionNames = ["createFolder", "get", "info", "list", "move", "moveFolder", "remove", "removeCropReplacement", "removeFolder", "update", "usage"] as const

export type ConsoleMediaActionName = (typeof consoleMediaActionNames)[number]

import { maximumConsoleMediaRequestBytes, maximumConsoleMediaUploadBytes, maximumConsoleMediaUploadFiles } from "../../console/runtime/server/limits.ts"
export { maximumConsoleMediaRequestBytes, maximumConsoleMediaUploadBytes, maximumConsoleMediaUploadFiles }

const listLimit = 200
const collisionListLimit = 1_000
const bulkConcurrency = 10
const searchScanLimit = 5_000
const searchResultLimit = 60
const maximumBulk = 100
const hiddenRootFolders = new Set(["vitehub"])

export type ConsoleMediaType = "image" | "video" | "audio" | "document" | "other"

/** One file as the media library shows it. It mirrors `MediaRecord` without the provider ETag and hash. */
export interface ConsoleMediaFile extends Omit<MediaRecord, "etag" | "hash"> {
  /** File name without the folder. */
  name: string
}

/** What the library and the picker need before they list anything. */
export interface ConsoleMediaInfo {
  access: ConsoleMediaAccess
  /** The served URL that a pathname is appended to, such as `/_vitehub/blob/`, or null when the store is not served. */
  served: string | null
  store: string
}

/** One folder level of the media library. */
export interface ConsoleMediaListing {
  access: ConsoleMediaAccess
  /** The listed folder without slashes at either end, or `""` for the root. */
  folder: string
  /** Child folders, as paths without a trailing slash. Empty while searching. */
  folders: string[]
  items: ConsoleMediaFile[]
  /** More files follow. Pass `cursor` to read them. */
  cursor?: string
  hasMore: boolean
  /** The served URL that a pathname is appended to, such as `/_vitehub/blob/`, or null when the store is not served. */
  served: string | null
  store: string
  /** True when a search stopped after scanning its limit of files. */
  truncated?: boolean
}

interface MediaContext {
  access: ConsoleMediaAccess
  served: string | null
  storage: BlobStorage
  store: string
}

function failure(status: 400 | 403 | 404 | 409 | 413 | 422, code: string, message: string): Error {
  return consoleActionError({ code, message, status })
}

function text(value: unknown, name: string): string {
  if (String(value) !== value || !value.trim()) throw failure(400, "MEDIA_INPUT", `${name} must be a non-empty string.`)
  return value
}

function optionalText(value: unknown, name: string): string | undefined {
  return value === undefined || value === null || value === "" ? undefined : text(value, name)
}

function textList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || !value.length) throw failure(400, "MEDIA_INPUT", `${name} must be a non-empty list.`)
  if (value.length > maximumBulk) throw failure(400, "MEDIA_INPUT", `${name} must list at most ${maximumBulk} entries.`)
  return [...new Set(value.map(entry => text(entry, name)))]
}

function folderPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
}

function mediaPath(value: unknown, name: string): string {
  const raw = folderPath(text(value, name))
  const segments: string[] = []
  for (const segment of raw.split("/")) {
    if (!segment || segment === ".") continue
    if (segment === "..") {
      if (!segments.length) throw failure(400, "MEDIA_INPUT", `${name} must be a canonical media pathname.`)
      segments.pop()
    }
    else segments.push(segment)
  }
  const path = segments.join("/")
  if (!path) {
    throw failure(400, "MEDIA_INPUT", `${name} must be a canonical media pathname.`)
  }
  if (isReservedPath(path) || isHiddenFolder(path)) throw failure(400, "MEDIA_INPUT", `${name} is reserved for ViteHub.`)
  return path
}

function baseName(pathname: string): string {
  return pathname.slice(pathname.lastIndexOf("/") + 1)
}

function parentFolder(pathname: string): string {
  const index = pathname.lastIndexOf("/")
  return index === -1 ? "" : pathname.slice(0, index)
}

/**
 * A file or folder name that works in a URL and in Markdown without escaping: ASCII letters, digits, `.`, `_`, and `-`.
 * `Launch Day (final).PNG` becomes `launch-day-final.png`.
 */
export function consoleMediaName(value: string): string {
  const name = value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
  return name.replace(/-+\./g, ".")
}

function fileName(value: string): string {
  const name = consoleMediaName(baseName(value.replace(/\\/g, "/")))
  if (!name || name === ".keep") throw failure(400, "MEDIA_INPUT", "Name the file with letters or digits.")
  return name
}

function joinPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name
}

export function consoleMediaType(contentType: string): ConsoleMediaType {
  const type = contentType.split(";")[0]!.trim().toLowerCase()
  if (type.startsWith("image/")) return "image"
  if (type.startsWith("video/")) return "video"
  if (type.startsWith("audio/")) return "audio"
  if (type === "application/pdf" || type.startsWith("text/") || /(?:msword|officedocument|opendocument|rtf|epub)/.test(type)) return "document"
  return "other"
}

function mediaFile(record: MediaRecord): ConsoleMediaFile {
  const { etag: _etag, hash: _hash, ...file } = record
  return { ...file, name: baseName(record.pathname) }
}

function isHiddenFolder(folder: string): boolean {
  const root = folderPath(folder).split("/")[0] ?? ""
  return hiddenRootFolders.has(root.toLowerCase())
}

function isReservedPath(pathname: string): boolean {
  const root = pathname.split("/", 1)[0]!.toLowerCase()
  return root === "_vitehub" || hiddenRootFolders.has(root)
}

function unwrap<T>(result: Result<T, BlobErrorCode>): T {
  const [error, value] = result
  if (!error) return value
  if (error.code === "BLOB_NOT_FOUND") throw failure(404, error.code, error.message)
  if (error.code === "BLOB_CONFLICT") throw failure(409, error.code, error.message)
  throw error
}

const invalidMediaRequestCodes = new Set(["BLOB_IMAGE_INPUT_UNSUPPORTED", "BLOB_MEDIA_ARGUMENT_INVALID", "BLOB_PATHNAME_INVALID", "BLOB_RESERVED_PATH"])

async function blobCall<T>(call: () => Promise<Result<T, BlobErrorCode>>): Promise<T> {
  try {
    return unwrap(await call())
  }
  catch (error) {
    const code: unknown = Reflect.get(Object(error), "code")
    if (String(code) === code && invalidMediaRequestCodes.has(code)) throw failure(400, code, error instanceof Error ? error.message : "Invalid media request.")
    throw error
  }
}

function joinUrl(base: string, route: string): string {
  const head = base.replace(/\/+$/, "")
  const tail = route.replace(/^\/+|\/+$/g, "")
  return `${head}/${tail}/`.replace(/^\/\//, "/")
}

async function mediaStore(): Promise<{ served: string | null, storage: BlobStorage, store: string }> {
  const inspection = getConsoleBlob()
  const { getBlobRuntimeConfig } = await import("@vite-hub/blob/runtime/state")
  const config = await getBlobRuntimeConfig().catch(() => false as const)
  const serve = config ? config.serve : undefined
  const store = serve && inspection.stores.includes(serve.store) ? serve.store : "default"
  const storage = store === "default" ? inspection.storage : inspection.storage.store(store)
  return { served: serve ? joinUrl(serve.publicBaseUrl || "/", serve.route) : null, storage, store }
}

async function mediaContext(section: string, access: ConsoleAccess): Promise<MediaContext & { section: string }> {
  if (!consoleAccessAllows(access, section)) throw consoleRequestError(403, "This Console access does not include this section.")
  if (!getConsoleSections().includes("blob")) throw consoleRequestError(404, "The media library needs Blob. Enable Blob in the ViteHub config.")
  const actions = await loadConsoleDocumentActions(section)
  const context = await consoleDocumentActionContext(access)
  const granted = await runConsoleDocumentAction(() => actions.mediaAccess(context))
  const writable = consoleAccessWrites(access, section)
  const mediaAccess: ConsoleMediaAccess = { manage: writable && granted.manage === true, read: granted.read === true, write: writable && granted.write === true }
  if (!mediaAccess.read) throw failure(403, "MEDIA_FORBIDDEN", "You cannot open the media library.")
  return { ...await mediaStore(), access: mediaAccess, section }
}

function requireAccess(context: MediaContext, level: "manage" | "write"): void {
  if (context.access[level]) return
  throw failure(403, "MEDIA_FORBIDDEN", level === "write"
    ? "You cannot change media. Ask for write access to a collection."
    : "Moving and deleting media changes published documents. Ask for publish access.")
}

function focalPoint(value: unknown, name: string): MediaFocalPoint | null | undefined {
  if (value === undefined || value === null) return value
  if (!isRecord(value) || Number(value.x) !== value.x || Number(value.y) !== value.y) throw failure(400, "MEDIA_INPUT", `${name} must be { x, y }.`)
  return { x: value.x, y: value.y }
}

interface PrefixCacheEntry {
  existing: Set<string>
  truncated: boolean
}

interface UploadPathCache {
  occupied: Set<string>
  prefixes: Map<string, PrefixCacheEntry>
}

function createUploadPathCache(): UploadPathCache {
  return { occupied: new Set(), prefixes: new Map() }
}

function markUploadedPath(cache: UploadPathCache, pathname: string): void {
  cache.occupied.add(pathname)
  for (const [prefix, entry] of cache.prefixes) {
    if (pathname.startsWith(prefix)) entry.existing.add(pathname)
  }
}

async function freePathname(storage: BlobStorage, folder: string, name: string, cache: UploadPathCache): Promise<string> {
  const baseCandidate = joinPath(folder, name)
  if (!cache.occupied.has(baseCandidate)) {
    if (!unwrap(await storage.head(baseCandidate))) return baseCandidate
    cache.occupied.add(baseCandidate)
  }
  const dot = name.lastIndexOf(".")
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ""
  const prefix = joinPath(folder, `${stem}-`)
  let entry = cache.prefixes.get(prefix)
  if (!entry) {
    const page = unwrap(await storage.list({ folded: true, limit: collisionListLimit, prefix }))
    const existing = new Set<string>()
    for (const item of page.items) existing.add(item.pathname)
    for (const pathname of cache.occupied) {
      if (pathname.startsWith(prefix)) existing.add(pathname)
    }
    entry = { existing, truncated: page.cursor !== null }
    cache.prefixes.set(prefix, entry)
  }
  for (let attempt = 2; attempt < 1_000; attempt++) {
    const candidate = joinPath(folder, `${stem}-${attempt}${extension}`)
    if (entry.existing.has(candidate)) continue
    if (!entry.truncated || !unwrap(await storage.head(candidate))) return candidate
    entry.existing.add(candidate)
  }
  throw failure(409, "BLOB_CONFLICT", `Too many files named ${name} in this folder.`)
}

const uploadLocks = new WeakMap<object, Map<string, Promise<void>>>()
async function withUploadLock<T>(storage: BlobStorage, folder: string, task: () => Promise<T>): Promise<T> {
  let locks = uploadLocks.get(storage)
  if (!locks) uploadLocks.set(storage, locks = new Map())
  const previous = locks.get(folder) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => { release = resolve })
  locks.set(folder, current)
  await previous
  try { return await task() }
  finally { release(); if (locks.get(folder) === current) locks.delete(folder) }
}

async function list(context: MediaContext, input: Record<string, unknown>): Promise<ConsoleMediaListing> {
  const rawFolder = folderPath(optionalText(input.folder, "folder") ?? "")
  if (rawFolder && isReservedPath(rawFolder)) {
    return { access: context.access, folder: rawFolder, folders: [], hasMore: false, items: [], served: context.served, store: context.store }
  }
  const folder = rawFolder ? mediaPath(rawFolder, "folder") : ""
  const search = optionalText(input.search, "search")?.trim().toLowerCase()
  const type = optionalText(input.type, "type")
  if (type && !["image", "video", "audio", "document", "other"].includes(type)) throw failure(400, "MEDIA_INPUT", "type must be image, video, audio, document, or other.")
  const cursor = optionalText(input.cursor, "cursor")
  const prefix = folder ? `${folder}/` : ""
  const matches = (file: ConsoleMediaFile) => (!type || consoleMediaType(file.contentType) === type) && (!search || file.name.toLowerCase().includes(search))
  const base = { access: context.access, folder, served: context.served, store: context.store }
  if (search) {
    const found: string[] = []
    let scanned = 0
    let next: string | undefined
    do {
      const page = await blobCall(() => context.storage.list({ folded: false, limit: 1_000, prefix, ...(next ? { cursor: next } : {}) }))
      scanned += page.items.length
      for (const object of page.items) {
        const name = baseName(object.pathname)
        if (name === ".keep" || isReservedPath(object.pathname) || !name.toLowerCase().includes(search)) continue
        if (type && consoleMediaType(object.contentType ?? "") !== type) continue
        found.push(object.pathname)
      }
      next = page.cursor ?? undefined
    } while (next && scanned < searchScanLimit && found.length < searchResultLimit)
    const records = await Promise.all(found.slice(0, searchResultLimit).map(pathname => blobCall(() => context.storage.media.get(pathname))))
    const items = records.flatMap(record => record ? [mediaFile(record)] : [])
    return { ...base, folders: [], hasMore: false, items, ...(next ? { truncated: true } : {}) }
  }
  const page = await blobCall(() => context.storage.media.list({ folded: true, limit: listLimit, prefix, ...(cursor ? { cursor } : {}) }))
  const folders = page.folders.map(entry => folderPath(entry)).filter(entry => !(folder === "" && isHiddenFolder(entry))).sort((left, right) => left.localeCompare(right))
  const listing: ConsoleMediaListing = {
    ...base,
    folders: cursor ? [] : folders,
    hasMore: page.cursor !== null,
    items: page.items.map(mediaFile).filter(matches),
  }
  if (page.cursor) listing.cursor = page.cursor
  return listing
}

async function get(context: MediaContext, input: Record<string, unknown>): Promise<ConsoleMediaFile> {
  const record = await blobCall(() => context.storage.media.get(mediaPath(input.pathname, "pathname")))
  if (!record) throw failure(404, "BLOB_NOT_FOUND", "This file no longer exists.")
  return mediaFile(record)
}

async function update(context: MediaContext, input: Record<string, unknown>): Promise<ConsoleMediaFile> {
  requireAccess(context, "write")
  const pathname = mediaPath(input.pathname, "pathname")
  const patch: MediaUpdate = {}
  for (const key of ["alt", "caption"] as const) {
    const value = input[key]
    if (value === undefined) continue
    if (value !== null && String(value) !== value) throw failure(400, "MEDIA_INPUT", `${key} must be a string or null.`)
    patch[key] = value === null || !value.trim() ? null : value
  }
  if (input.screens !== undefined) {
    const { isMediaScreens } = await import("@vite-hub/blob/media")
    if (input.screens !== null && !isMediaScreens(input.screens)) throw failure(400, "MEDIA_INPUT", "Use 1 to 8 named screens with distinct widths from 1 to 10000.")
    patch.screens = input.screens
  }
  if (input.quality !== undefined) {
    if (input.quality !== null && typeof input.quality !== "number") throw failure(400, "MEDIA_INPUT", "Use a quality from 1 to 100.")
    patch.quality = input.quality
  }
  const focal = focalPoint(input.focal, "focal")
  if (focal !== undefined) patch.focal = focal
  if (input.crops !== undefined) {
    if (!isRecord(input.crops)) throw failure(400, "MEDIA_INPUT", "crops must be an object of named crops.")
    const crops: NonNullable<MediaUpdate["crops"]> = {}
    for (const [name, crop] of Object.entries(input.crops)) {
      if (crop === null) {
        crops[name] = null
        continue
      }
      if (!isRecord(crop)) throw failure(400, "MEDIA_INPUT", `Crop ${name} must be { aspect, focal? }.`)
      const cropFocal = focalPoint(crop.focal, `Crop ${name} focal`)
      crops[name] = cropFocal === undefined ? { aspect: text(crop.aspect, "aspect") } : { aspect: text(crop.aspect, "aspect"), focal: cropFocal }
    }
    patch.crops = crops
  }
  return mediaFile(await blobCall(() => context.storage.media.update(pathname, patch)))
}

async function removeCropReplacement(context: MediaContext, input: Record<string, unknown>): Promise<ConsoleMediaFile> {
  requireAccess(context, "write")
  return mediaFile(await blobCall(() => context.storage.media.replaceCrop(mediaPath(input.pathname, "pathname"), text(input.crop, "crop"), null)))
}

interface BulkFailure {
  message: string
  pathname: string
}

function bulkFailure(pathname: string, error: unknown): BulkFailure {
  return { message: error instanceof Error ? error.message : "The change failed.", pathname }
}

function areMovesDisjoint(moves: readonly { from: string, to: string }[]): boolean {
  const seen = new Set<string>()
  for (const { from, to } of moves) {
    if (seen.has(from) || seen.has(to)) return false
    seen.add(from)
    seen.add(to)
  }
  return true
}

async function move(context: MediaContext, input: Record<string, unknown>): Promise<{ failed: BulkFailure[], moved: ConsoleMediaFile[] }> {
  requireAccess(context, "manage")
  if (!Array.isArray(input.moves) || !input.moves.length || input.moves.length > maximumBulk) {
    throw failure(400, "MEDIA_INPUT", `move() requires { moves: [{ from, to }] } with 1 to ${maximumBulk} entries.`)
  }
  const moves = input.moves.map((entry: unknown) => {
    if (!isRecord(entry)) throw failure(400, "MEDIA_INPUT", "Each move must be { from, to }.")
    const from = mediaPath(entry.from, "from")
    const target = text(entry.to, "to")
    const to = joinPath(folderPath(parentFolder(target)), fileName(target))
    return { from, to: mediaPath(to, "to") }
  })
  const limit = areMovesDisjoint(moves) ? bulkConcurrency : 1
  const outcomes = await mapWithLimit(moves, limit, async ({ from, to }) => {
    try {
      return { file: mediaFile(await blobCall(() => context.storage.media.move(from, to))), ok: true as const }
    }
    catch (error) {
      return { failure: bulkFailure(from, error), ok: false as const }
    }
  })
  const moved: ConsoleMediaFile[] = []
  const failed: BulkFailure[] = []
  for (const outcome of outcomes) {
    if (outcome.ok) moved.push(outcome.file)
    else failed.push(outcome.failure)
  }
  return { failed, moved }
}

async function remove(context: MediaContext, input: Record<string, unknown>): Promise<{ failed: BulkFailure[], removed: string[] }> {
  requireAccess(context, "manage")
  const pathnames = textList(input.pathnames, "pathnames").map(raw => mediaPath(raw, "pathname"))
  const limit = new Set(pathnames).size === pathnames.length ? bulkConcurrency : 1
  const outcomes = await mapWithLimit(pathnames, limit, async (pathname) => {
    try {
      await blobCall(() => context.storage.media.remove(pathname))
      return { ok: true as const, pathname }
    }
    catch (error) {
      return { failure: bulkFailure(pathname, error), ok: false as const }
    }
  })
  const removed: string[] = []
  const failed: BulkFailure[] = []
  for (const outcome of outcomes) {
    if (outcome.ok) removed.push(outcome.pathname)
    else failed.push(outcome.failure)
  }
  return { failed, removed }
}

async function createFolder(context: MediaContext, input: Record<string, unknown>): Promise<{ path: string }> {
  requireAccess(context, "write")
  const rawParent = folderPath(optionalText(input.parent, "parent") ?? "")
  const parent = rawParent ? mediaPath(rawParent, "parent") : ""
  const rawName = text(input.name, "name")
  mediaPath(joinPath(parent, rawName), "name")
  const name = consoleMediaName(rawName)
  if (!name) throw failure(400, "MEDIA_INPUT", "Name the folder with letters or digits.")
  const path = joinPath(parent, name)
  if (isReservedPath(path) || isHiddenFolder(path)) throw failure(400, "MEDIA_INPUT", `${name} is reserved for ViteHub.`)
  await blobCall(() => context.storage.media.createFolder(path))
  return { path }
}

async function moveFolder(context: MediaContext, input: Record<string, unknown>): Promise<{ moved: number, path: string }> {
  requireAccess(context, "manage")
  const from = mediaPath(input.from, "from")
  const segments = folderPath(text(input.to, "to")).split("/")
  const name = consoleMediaName(segments.pop() ?? "")
  if (!name) throw failure(400, "MEDIA_INPUT", "Name the folder with letters or digits.")
  const path = mediaPath(joinPath(segments.join("/"), name), "to")
  if (isReservedPath(path)) throw failure(400, "MEDIA_INPUT", `${name} is reserved for ViteHub.`)
  const result = await blobCall(() => context.storage.media.moveFolder(from, path))
  return { ...result, path }
}

async function removeFolder(context: MediaContext, input: Record<string, unknown>): Promise<{ removed: number }> {
  requireAccess(context, "manage")
  return await blobCall(() => context.storage.media.removeFolder(mediaPath(input.path, "path"), { force: input.force === true }))
}

async function usage(section: string, access: ConsoleAccess, input: Record<string, unknown>): Promise<unknown> {
  const actions = await loadConsoleDocumentActions(section)
  const context = await consoleDocumentActionContext(access)
  return await runConsoleDocumentAction(() => actions.references({ pathnames: textList(input.pathnames, "pathnames") }, context))
}

function isActionName(value: unknown): value is ConsoleMediaActionName {
  return consoleMediaActionNames.some(name => name === value)
}

/** Runs one media library action for a section that the access includes. */
export async function runConsoleMediaAction(section: string, action: unknown, input: unknown, access: ConsoleAccess): Promise<unknown> {
  if (!isActionName(action)) throw consoleRequestError(400, "A valid media action is required.")
  const body = isRecord(input) ? input : {}
  const context = await mediaContext(section, access)
  switch (action) {
    case "info": return { access: context.access, served: context.served, store: context.store } satisfies ConsoleMediaInfo
    case "list": return await list(context, body)
    case "get": return await get(context, body)
    case "update": return await update(context, body)
    case "removeCropReplacement": return await removeCropReplacement(context, body)
    case "move": return await move(context, body)
    case "remove": return await remove(context, body)
    case "createFolder": return await createFolder(context, body)
    case "moveFolder": return await moveFolder(context, body)
    case "removeFolder": return await removeFolder(context, body)
    case "usage": return await usage(section, access, body)
  }
}

const invalidBase64 = () => failure(400, "MEDIA_INPUT", "The file data is not valid base64.")
const tooLarge = () => failure(413, "MEDIA_TOO_LARGE", `Files must be smaller than ${maximumConsoleMediaUploadBytes / 1024 / 1024} MB.`)
const base64Pattern = /^[A-Za-z0-9+/]*={0,2}$/
const base64Uint8Array: Uint8ArrayConstructor & { fromBase64?(input: string): Uint8Array<ArrayBuffer> } = Uint8Array

function base64ExpectedBytes(data: string): number {
  if (data.length % 4 !== 0) throw invalidBase64()
  return data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0)
}

function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
  const expected = base64ExpectedBytes(data)
  if (expected > maximumConsoleMediaUploadBytes) {
    if (!base64Pattern.test(data)) throw invalidBase64()
    throw tooLarge()
  }
  if (typeof Buffer === "function") {
    if (Buffer.byteLength(data, "utf8") !== data.length || data.includes("-") || data.includes("_")) throw invalidBase64()
    const bytes = Buffer.from(data, "base64")
    if (bytes.length !== expected) throw invalidBase64()
    return bytes
  }
  if (!base64Pattern.test(data)) throw invalidBase64()
  if (base64Uint8Array.fromBase64) return base64Uint8Array.fromBase64(data)
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function uploadedFile({ contentType, data, filename }: ConsoleMediaFileInput): File {
  const bytes = decodeBase64(data)
  return new File([bytes], filename, contentType ? { type: contentType } : {})
}

/** The result of one upload: the stored file, and whether the store already held the same bytes elsewhere. */
export interface ConsoleMediaUpload {
  /** The store already held these bytes, so `file` is the existing copy, possibly in another folder. */
  duplicate: boolean
  file: ConsoleMediaFile
}

/** One file of a `media.upload` call: its name and type, and its bytes as base64. */
export interface ConsoleMediaFileInput {
  /** Alt text for a new file. A file that the store already held keeps its own alt text. */
  alt?: string
  contentType?: string
  data: string
  filename: string
}

/** The input of `media.upload`: new files for the library of a section, in `folder` or at the root. */
export interface ConsoleMediaUploadInput {
  files: readonly ConsoleMediaFileInput[]
  folder?: string
  section: string
}

/** The input of `media.crop`: the replacement image of one crop of a file, such as a portrait version for phones. */
export interface ConsoleMediaCropInput {
  contentType?: string
  crop: string
  data: string
  filename: string
  pathname: string
  section: string
}

/**
 * Stores the files of one `media.upload` call, in order. It checks every file, and their total size against
 * `maximumConsoleMediaUploadBytes`, before it stores any. A storage error stops the call, and the files stored before
 * it stay. A repeated call reuses them, because the store matches files by content.
 */
export async function uploadConsoleMedia(input: ConsoleMediaUploadInput, access: ConsoleAccess): Promise<{ uploads: ConsoleMediaUpload[] }> {
  const context = await mediaContext(input.section, access)
  requireAccess(context, "write")
  const { files } = input
  if (!files.length || files.length > maximumConsoleMediaUploadFiles) throw failure(400, "MEDIA_INPUT", `Send 1 to ${maximumConsoleMediaUploadFiles} files in one call.`)
  let total = 0
  for (const file of files) {
    const size = base64ExpectedBytes(file.data)
    if (size > maximumConsoleMediaUploadBytes) {
      if (!base64Pattern.test(file.data)) throw invalidBase64()
      throw tooLarge()
    }
    total += size
  }
  if (total > maximumConsoleMediaUploadBytes) {
    for (const file of files) {
      if (!base64Pattern.test(file.data)) throw invalidBase64()
    }
    throw failure(413, "MEDIA_TOO_LARGE", `The files of one call must total less than ${maximumConsoleMediaUploadBytes / 1024 / 1024} MB. Send them in more calls.`)
  }
  const rawFolder = folderPath(input.folder ?? "")
  const folder = rawFolder ? mediaPath(rawFolder, "folder") : ""
  const entries = files.map((entry) => {
    const name = fileName(entry.filename || "file")
    if (isReservedPath(joinPath(folder, name))) throw failure(400, "MEDIA_INPUT", "The filename is reserved for ViteHub.")
    return { entry, file: uploadedFile(entry), name }
  })
  return await withUploadLock(context.storage, folder, async () => {
    const cache = createUploadPathCache()
    const uploads: ConsoleMediaUpload[] = []
    for (const { entry, file, name } of entries) {
      const target = await freePathname(context.storage, folder, name, cache)
      const record = await blobCall(() => context.storage.media.put(target, file, {
        ...(entry.alt?.trim() ? { alt: entry.alt } : {}),
        ...(file.type ? { contentType: file.type } : {}),
        dedupe: true,
      }))
      markUploadedPath(cache, record.pathname)
      uploads.push({ duplicate: record.pathname !== target, file: mediaFile(record) })
    }
    return { uploads }
  })
}

/** Stores the replacement image of one crop of a file. */
export async function replaceConsoleMediaCrop(input: ConsoleMediaCropInput, access: ConsoleAccess): Promise<ConsoleMediaFile> {
  const context = await mediaContext(input.section, access)
  requireAccess(context, "write")
  const file = uploadedFile(input)
  return mediaFile(await blobCall(() => context.storage.media.replaceCrop(mediaPath(input.pathname, "pathname"), input.crop, file)))
}
