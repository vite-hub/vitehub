/**
 * Media sidecar records, named crops, folders, and variant planning for `blob.media`.
 * Keeps record JSON under `_vitehub/media/records/` and delegates content-hash tracking to `hash-index.ts`.
 */
import { eventRequest } from "../internal/event-request.ts"
import { createError } from "nitro/h3"

import { ensureBlob } from "../ensure.ts"
import { blobError, isBlobResultError } from "../errors.ts"
import { blobErrorDiagnostics, blobErrors } from "../error-diagnostics.ts"
import { readDerivedHeader } from "../internal/derived-header.ts"
import { isReservedPath } from "../internal/pathname.ts"
import { averageImageColor } from "./color.ts"
import { createMediaHashIndex, mediaConcurrency, runBounded } from "./hash-index.ts"
import { defaultMediaScreens, isMediaScreens, screenVariants } from "./screens.ts"
import { probeImage } from "./probe.ts"
import { selectImageTransformer } from "./transformers.ts"
import { isMediaCropName, isMediaFocalPoint, parseAspectRatio, resolveImageGeometry } from "./variant.ts"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"
import { logFailure } from "@vite-hub/internal/runtime/request-log"

import type { ResolvedBlobImages } from "./transformers.ts"
import type { MediaCrop, MediaCropReplacement, MediaRecord, MediaUpdate, MediaVariantEntry } from "./types.ts"
import type { BlobImageVariant, MediaFocalPoint } from "./variant.ts"
import type { Result } from "@vite-hub/runtime"

import type {
  BlobDriverAdapter,
  BlobDriverReadOptions,
  BlobDriverPutCondition,
  BlobErrorCode,
  BlobListResult,
  BlobMedia,
  BlobMediaListResult,
  BlobMediaPutOptions,
  BlobObject,
  BlobPutBody,
  BlobServeResponseOptions,
  BlobStorage,
} from "../types.ts"

/** Reserved prefix of media records. A record for `posts/cover.jpg` lives at `_vitehub/media/records/posts/cover.jpg.json`. */
export const mediaRecordsPrefix = "_vitehub/media/records/"
/** Reserved prefix of crop replacement files. */
export const mediaCropsPrefix = "_vitehub/media/crops/"
/** Reserved prefix of the content-hash index used for deduplication. */
export const mediaHashesPrefix = "_vitehub/media/hashes/"
/** Empty object that keeps an otherwise empty folder visible. */
export const mediaFolderMarker = ".keep"

const maxMediaListPages = 10
const transformableTypes = new Set(["image/avif", "image/jpeg", "image/png", "image/webp"])
const formatExtensions = new Map([["avif", ".avif"], ["gif", ".gif"], ["jpeg", ".jpg"], ["png", ".png"], ["svg", ".svg"], ["webp", ".webp"]])

export interface BlobMediaContext {
  clearDerived(pathname: string): Promise<void>
  derivedPrefix(pathname: string): Promise<string>
  driver: BlobDriverAdapter<unknown>
  images: ResolvedBlobImages | undefined
  normalizePathname(pathname: string): string
  storage: Pick<BlobStorage, "copy" | "delete" | "list" | "put" | "serve">
  store: string
  url?: (pathname: string) => string | undefined | Promise<string | undefined>
}

/** A planned image variant: the pathname to read and the transform that the derived cache stores. */
export interface MediaVariantPlan {
  fallbackOnPhotonRejection: boolean
  /** Metadata of `source` that the plan already read. */
  object?: BlobObject
  /** Bytes of `source` that the plan already read when building a missing or stale media record. */
  sourceBody?: Blob
  sourceHash?: string
  source: string
  transform?: NonNullable<BlobServeResponseOptions["transform"]>
}

export interface InternalBlobMedia extends BlobMedia {
  planVariant(pathname: string, variant: BlobImageVariant): Promise<MediaVariantPlan | undefined>
}

function invalid(message: string): Error {
  return blobErrorDiagnostics.BLOB_MEDIA_ARGUMENT_INVALID({ message })
}

function isString(value: unknown): value is string {
  return typeof value === "string"
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

async function toBytes(body: BlobPutBody): Promise<Uint8Array<ArrayBuffer>> {
  if (isString(body)) return new TextEncoder().encode(body)
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice()
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer())
  // SAFETY: Blob put bodies stream bytes, which is what a Response body reads.
  return new Uint8Array(await new Response(body as ReadableStream<Uint8Array>).arrayBuffer())
}

function gcd(left: number, right: number): number {
  return right ? gcd(right, left % right) : left
}

function reducedAspect(width: number, height: number): string {
  const divisor = gcd(width, height)
  return `${width / divisor}:${height / divisor}`
}

function baseName(pathname: string): string {
  return pathname.slice(pathname.lastIndexOf("/") + 1)
}

function sanitizeFocal(value: unknown): MediaFocalPoint | undefined {
  return isMediaFocalPoint(value) ? { x: value.x, y: value.y } : undefined
}

function sanitizeReplacement(value: unknown): MediaCropReplacement | undefined {
  if (!isRecord(value) || !isString(value.pathname) || !isString(value.contentType) || !isString(value.hash) || !isNumber(value.size)) return undefined
  const replacement: MediaCropReplacement = { contentType: value.contentType, hash: value.hash, pathname: value.pathname, size: value.size }
  if (isNumber(value.width)) replacement.width = value.width
  if (isNumber(value.height)) replacement.height = value.height
  return replacement
}

function sanitizeCrops(value: unknown): Record<string, MediaCrop> | undefined {
  if (!isRecord(value)) return undefined
  const crops: Record<string, MediaCrop> = {}
  for (const [name, crop] of Object.entries(value)) {
    if (!isMediaCropName(name) || !isRecord(crop) || !isString(crop.aspect) || !parseAspectRatio(crop.aspect)) continue
    const next: MediaCrop = { aspect: crop.aspect }
    const focal = sanitizeFocal(crop.focal)
    const replacement = sanitizeReplacement(crop.replacement)
    if (focal) next.focal = focal
    if (replacement) next.replacement = replacement
    crops[name] = next
  }
  return Object.keys(crops).length ? crops : undefined
}

/** Reads a stored record and drops fields that do not have the expected shape. */
export function sanitizeMediaRecord(value: unknown): MediaRecord | undefined {
  if (!isRecord(value) || !isString(value.pathname) || !isString(value.contentType) || !isNumber(value.size)) return undefined
  const now = new Date(0).toISOString()
  const record: MediaRecord = {
    contentType: value.contentType,
    createdAt: isString(value.createdAt) ? value.createdAt : now,
    pathname: value.pathname,
    size: value.size,
    updatedAt: isString(value.updatedAt) ? value.updatedAt : now,
  }
  for (const key of ["alt", "caption", "color", "etag", "hash"] as const) {
    const field = value[key]
    if (isString(field)) record[key] = field
  }
  if (isNumber(value.width)) record.width = value.width
  if (isNumber(value.height)) record.height = value.height
  if (isMediaScreens(value.screens)) record.screens = value.screens
  if (isNumber(value.quality) && Number.isInteger(value.quality) && value.quality >= 1 && value.quality <= 100) record.quality = value.quality
  const focal = sanitizeFocal(value.focal)
  const crops = sanitizeCrops(value.crops)
  if (focal) record.focal = focal
  if (crops) record.crops = crops
  return record
}

function assertFocal(focal: unknown, label: string): void {
  if (focal !== undefined && focal !== null && !isMediaFocalPoint(focal)) {
    throw invalid(`${label} must be { x, y } with each value from 0 to 1.`)
  }
}

function assertCropInput(name: string, crop: unknown): void {
  if (!isMediaCropName(name)) throw invalid(`Crop name "${name}" must use letters, digits, "_" or "-", start with a letter or digit, and have at most 64 characters.`)
  if (crop === null) return
  if (!isRecord(crop) || !isString(crop.aspect) || !parseAspectRatio(crop.aspect)) {
    throw invalid(`Crop "${name}" needs an aspect such as "4:5" or "16:9".`)
  }
  assertFocal(crop.focal, `Crop "${name}" focal`)
}

function assertUpdate(patch: MediaUpdate): void {
  if (!isRecord(patch)) throw invalid("Media update must be an object.")
  for (const key of ["alt", "caption"] as const) {
    if (patch[key] !== undefined && patch[key] !== null && !isString(patch[key])) throw invalid(`Media ${key} must be a string or null.`)
  }
  if (patch.screens != null && !isMediaScreens(patch.screens)) throw invalid("Use 1 to 8 named screens with distinct widths from 1 to 10000.")
  if (patch.quality != null && (!isNumber(patch.quality) || !Number.isInteger(patch.quality) || patch.quality < 1 || patch.quality > 100)) throw invalid("Use a quality from 1 to 100.")
  assertFocal(patch.focal, "Media focal")
  if (patch.crops !== undefined) {
    if (!isRecord(patch.crops)) throw invalid("Media crops must be an object of named crops.")
    for (const [name, crop] of Object.entries(patch.crops)) assertCropInput(name, crop)
  }
}

function isFresh(record: MediaRecord, object: BlobObject): boolean {
  if (record.hash === undefined || record.contentType !== (object.contentType ?? record.contentType)) return false
  return Boolean(object.etag && record.etag === object.etag)
}

function editorialFields(record: MediaRecord | undefined): Pick<MediaRecord, "alt" | "caption" | "crops" | "focal" | "screens" | "quality"> {
  if (!record) return {}
  return {
    ...(record.screens ? { screens: record.screens } : {}),
    ...(record.quality ? { quality: record.quality } : {}),
    ...(record.alt !== undefined ? { alt: record.alt } : {}),
    ...(record.caption !== undefined ? { caption: record.caption } : {}),
    ...(record.crops ? { crops: record.crops } : {}),
    ...(record.focal ? { focal: record.focal } : {}),
  }
}

function withEditorialFields(record: MediaRecord, latest: MediaRecord): MediaRecord {
  const { alt: _alt, caption: _caption, crops: _crops, focal: _focal, screens: _screens, quality: _quality, ...analysis } = record
  return { ...analysis, ...editorialFields(latest) }
}

function objectRecord(object: BlobObject, previous: MediaRecord | undefined): MediaRecord {
  const createdAt = previous?.createdAt ?? object.uploadedAt.toISOString()
  return {
    ...editorialFields(previous),
    contentType: object.contentType ?? previous?.contentType ?? "application/octet-stream",
    createdAt,
    pathname: object.pathname,
    size: object.size ?? previous?.size ?? 0,
    updatedAt: previous?.updatedAt ?? createdAt,
  }
}

function applyCropPatch(crops: Record<string, MediaCrop> | undefined, patch: NonNullable<MediaUpdate["crops"]>): { crops: Record<string, MediaCrop> | undefined, removed: MediaCropReplacement[] } {
  const next = { ...crops }
  const removed: MediaCropReplacement[] = []
  for (const [name, crop] of Object.entries(patch)) {
    const existing = next[name]
    if (crop === null) {
      if (existing?.replacement) removed.push(existing.replacement)
      delete next[name]
      continue
    }
    const merged: MediaCrop = { aspect: crop.aspect }
    const focal = crop.focal === undefined ? existing?.focal : crop.focal ?? undefined
    if (focal) merged.focal = { x: focal.x, y: focal.y }
    if (existing?.replacement) merged.replacement = existing.replacement
    next[name] = merged
  }
  return { crops: Object.keys(next).length ? next : undefined, removed }
}

export function createBlobMedia(context: BlobMediaContext): InternalBlobMedia {
  const { driver, images, store } = context
  const canonical = (pathname: string) => driver.canonicalPathname?.(pathname) ?? pathname
  const recordPath = (pathname: string) => `${mediaRecordsPrefix}${canonical(pathname)}.json`
  const hashPath = (hash: string) => `${mediaHashesPrefix}${hash}.json`

  async function run<TResult>(operation: () => Promise<TResult>): Promise<Result<TResult, BlobErrorCode>> {
    try {
      return [undefined, await operation()]
    }
    catch (cause) {
      if (isBlobResultError(cause)) return [cause, undefined]
      if (cause instanceof Error && "code" in cause && cause.code === "BLOB_MEDIA_ARGUMENT_INVALID") throw cause
      return [blobError("BLOB_OPERATION_FAILED", "media", store, { cause }), undefined]
    }
  }

  function unwrap<TResult>(result: Result<TResult, BlobErrorCode>): TResult {
    const [error, value] = result
    if (error) throw error
    return value
  }

  async function responsiveRecord(record: MediaRecord): Promise<MediaRecord> {
    const result = { ...record }
    delete result.quality
    if (!transformableTypes.has(record.contentType)) return result
    result.screens = { ...(record.screens ?? images?.screens ?? defaultMediaScreens) }
    if (!images?.onUpload) return result
    const transformer = await selectImageTransformer(images, "variant")
    if (!transformer) return result
    result.optimizedScreens = Object.keys(result.screens).filter(name =>
      transformer.supportsInput?.(record.crops?.[name]?.replacement ?? record) !== false)
    if (result.optimizedScreens.length && !transformer.losslessWebp) result.quality = record.quality ?? images.quality
    return result
  }

  async function withUrl(record: MediaRecord): Promise<MediaRecord> {
    const url = await context.url?.(record.pathname)
    const result = await responsiveRecord(record)
    if (url) result.url = url
    return result
  }

  async function readJson(pathname: string, options?: BlobDriverReadOptions): Promise<unknown> {
    const body = await driver.get(pathname, options)
    if (!body) return undefined
    try {
      return JSON.parse(await body.text())
    }
    catch {
      return undefined
    }
  }

  async function writeJson(pathname: string, value: unknown): Promise<void> {
    const body = JSON.stringify(value, null, 2)
    try {
      await driver.put(pathname, body, { contentType: "application/json" })
    }
    catch (error) {
      if (!await driver.head(pathname)) throw error
      const status = isRecord(error) ? error.status : undefined
      const code = isRecord(error) ? error.code : undefined
      // provider-message-match: Vercel Blob reports a refused overwrite as a plain BlobError with only a message.
      const exists = error instanceof Error && /already exists/i.test(error.message)
      if (!exists && status !== 409 && status !== 412 && code !== "BLOB_CONFLICT" && code !== "PRECONDITION_FAILED" && code !== "CONFLICT") throw error
      await driver.delete([pathname])
      await driver.put(pathname, body, { contentType: "application/json" })
    }
  }

  async function readRecord(pathname: string, options?: BlobDriverReadOptions): Promise<MediaRecord | undefined> {
    const record = sanitizeMediaRecord(await readJson(recordPath(pathname), options))
    return record && canonical(record.pathname) === canonical(pathname) ? record : undefined
  }

  async function writeRecord(record: MediaRecord): Promise<void> {
    const { url: _url, ...stored } = record
    await writeJson(recordPath(record.pathname), stored)
  }

  async function saveAnalysis(record: MediaRecord, mode: "create" | "color" | MediaRecord): Promise<MediaRecord | null> {
    const path = recordPath(record.pathname)
    async function indexSavedRecord() {
      if (mode === "color") return record
      if (record.hash) await hashIndex.add(record.hash, record.pathname)
      if (mode !== "create" && mode.hash && mode.hash !== record.hash) await hashIndex.remove(mode.hash, record.pathname)
      return record
    }
    try {
      let condition: BlobDriverPutCondition
      if (mode === "create" && driver.putIf && driver.capabilities?.createOnly !== false) {
        condition = { type: "create" }
      }
      else if (mode !== "create") {
        const head = driver.putIf && driver.capabilities?.ifMatch !== false ? await driver.head(path, { fresh: true }) : undefined
        const latest = await readRecord(record.pathname, { fresh: true })
        if (!latest) return mode === "color" ? null : record
        if (mode === "color") {
          if (latest.etag !== record.etag || latest.hash !== record.hash) return null
          if (latest.color || !record.color) return latest
          record = { ...latest, color: record.color }
        }
        else if (JSON.stringify(latest) !== JSON.stringify(mode)) {
          return latest.etag === record.etag && latest.hash === record.hash ? latest : withEditorialFields(record, latest)
        }
        if (!driver.putIf || !head?.etag) {
          if (mode === "color") return record
          await writeRecord(record)
          return await indexSavedRecord()
        }
        condition = { type: "replace", etag: head.etag }
      }
      else {
        const latest = await readRecord(record.pathname, { fresh: true })
        if (latest) {
          return latest.etag === record.etag && latest.hash === record.hash ? latest : withEditorialFields(record, latest)
        }
        await writeRecord(record)
        return await indexSavedRecord()
      }
      const { url: _url, ...stored } = record
      const saved = await driver.putIf(path, JSON.stringify(stored, null, 2), { contentType: "application/json" }, condition)
      if (!saved) {
        const existing = mode === "create" && driver.capabilities?.ifMatch !== false
          ? await driver.head(path, { fresh: true })
          : undefined
        const winner = await readRecord(record.pathname, { fresh: true })
        if (winner && winner.etag === record.etag && winner.hash === record.hash) return { ...winner, color: winner.color ?? record.color }
        if (mode === "color") return null
        if (winner) return withEditorialFields(record, winner)
        if (!existing?.etag) return record
        const repaired = await driver.putIf(path, JSON.stringify(stored, null, 2), { contentType: "application/json" }, { type: "replace", etag: existing.etag })
        if (!repaired) return record
      }
      return await indexSavedRecord()
    }
    catch (error) {
      logFailure({ field: "blob", fields: { op: "media-record-write", store, driver: driver.name }, message: "Blob media record write failed", error }, () => console.error("[vitehub/blob] Media record write failed", error))
      if (mode === "color") return null
    }
    return record
  }

  async function colorTransformer(input: Pick<MediaRecord, "contentType" | "size" | "width" | "height">) {
    if (!images || !input.width || !input.height) return undefined
    const type = input.contentType.split(";")[0]!.trim().toLowerCase()
    if (!transformableTypes.has(type) && type !== "image/gif") return undefined
    const transformer = await selectImageTransformer(images, "color").catch(() => undefined)
    return transformer && transformer.supportsInput?.({ ...input, contentType: type }) !== false ? { transformer, type } : undefined
  }

  async function analyze(bytes: Uint8Array<ArrayBuffer>, contentType: string | undefined, includeColor = true) {
    const probe = probeImage(bytes)
    const hash = await sha256(bytes)
    let color: string | undefined
    if (includeColor && probe) {
      const selected = await colorTransformer({ contentType: contentType || probe.contentType, height: probe.height, size: bytes.byteLength, width: probe.width })
      if (selected) color = await averageImageColor(selected.transformer, new Blob([bytes], { type: selected.type }))
    }
    return { color, hash, probe }
  }

  function probed(record: MediaRecord, object: BlobObject, analysis: Awaited<ReturnType<typeof analyze>>): MediaRecord {
    const next: MediaRecord = { ...record, hash: analysis.hash }
    delete next.width
    delete next.height
    delete next.color
    if (object.etag) next.etag = object.etag
    else delete next.etag
    if (analysis.probe) {
      next.width = analysis.probe.width
      next.height = analysis.probe.height
    }
    if (analysis.color) next.color = analysis.color
    return next
  }

  async function readSource(pathname: string, variant: boolean, options?: BlobDriverReadOptions) {
    const [head, record] = await Promise.allSettled([driver.head(pathname, options), readRecord(pathname, options)])
    if (head.status === "rejected") throw head.reason
    const object = head.value
    if (!object) return null
    if (variant) {
      const type = object.contentType?.split(";")[0]!.trim().toLowerCase()
      if (!type || !transformableTypes.has(type)) return null
    }
    if (record.status === "rejected") throw record.reason
    const retry = record.value
      ? !isFresh(record.value, object)
      : !driver.putIf || driver.capabilities?.createOnly === false || driver.name === "netlify-blobs" || driver.name === "vercel"
    const stored = !options?.fresh && retry
      ? await readRecord(pathname, { ...options, fresh: true })
      : record.value
    return { object, stored }
  }

  /** Returns the record for an object, reading the object again when the stored record is missing or stale. */
  async function load(pathname: string, options?: BlobDriverReadOptions): Promise<MediaRecord | null> {
    const source = await readSource(pathname, false, options)
    return source ? (await currentRecord(pathname, source.object, source.stored, options))?.record ?? null : null
  }

  async function currentRecord(
    pathname: string,
    object: BlobObject,
    stored: MediaRecord | undefined,
    options?: BlobDriverReadOptions,
    { color: includeColor = true }: { color?: boolean } = {},
  ): Promise<{ bytes?: ArrayBuffer, record: MediaRecord } | null> {
    if (stored && isFresh(stored, object)) {
      if (!includeColor || stored.color !== undefined) return { record: stored }
      const selected = await colorTransformer(stored)
      if (!selected) return { record: stored }
      const bytes = await driver.getArrayBuffer(pathname, options)
      if (!bytes) return null
      if (await sha256(new Uint8Array(bytes)) === stored.hash) {
        const color = await averageImageColor(selected.transformer, new Blob([bytes], { type: selected.type }))
        const saved = await saveAnalysis({ ...stored, color }, "color")
        if (saved) return { record: saved }
      }
      if (options?.fresh) throw blobError("BLOB_CONFLICT", "media", store, { detail: `Blob ${pathname} changed during color analysis.` })
      const latest = await load(pathname, { ...options, fresh: true })
      return latest ? { record: latest } : null
    }
    const bytes = await driver.getArrayBuffer(pathname, options)
    if (!bytes) return null
    const eagerColor = includeColor || !driver.putIf || driver.capabilities?.ifMatch === false
    const record = probed(objectRecord(object, stored), object, await analyze(new Uint8Array(bytes), object.contentType, eagerColor))
    return { bytes, record: await saveAnalysis(record, stored ?? "create") ?? record }
  }

  async function requireRecord(pathname: string, options?: BlobDriverReadOptions): Promise<MediaRecord> {
    const record = await load(pathname, options)
    if (!record) throw blobError("BLOB_NOT_FOUND", "media", store, { detail: `Blob ${pathname} was not found in store ${store}.` })
    return record
  }

  const hashIndex = createMediaHashIndex({
    canonical,
    driver,
    hashPath,
    listRecordPage: async cursor => unwrap(await context.storage.list({ prefix: mediaRecordsPrefix, cursor })),
    readJson,
    sanitizeRecord: sanitizeMediaRecord,
    writeJson,
  })

  async function findByHash(hash: string): Promise<MediaRecord | undefined> {
    const options = { fresh: true }
    const candidates = await hashIndex.candidates(hash, options)
    for (const pathname of candidates ?? []) {
      const record = await load(pathname, options)
      if (record?.hash === hash) return record
    }
    for (const pathname of await hashIndex.legacyCandidates(hash)) {
      if (candidates?.includes(pathname)) continue
      const record = await load(pathname, options)
      if (record?.hash !== hash) continue
      await hashIndex.add(hash, pathname, true)
      return record
    }
    return undefined
  }

  async function* otherRecords(excluding?: string) {
    for await (const object of listObjects(mediaRecordsPrefix)) {
      const record = sanitizeMediaRecord(await readJson(object.pathname))
      if (record && (!excluding || canonical(record.pathname) !== canonical(excluding))) yield record
    }
  }

  async function cropOwnerPrefix(pathname: string): Promise<string> {
    const owner = await sha256(new TextEncoder().encode(canonical(pathname)))
    return `${mediaCropsPrefix}${owner.slice(0, 32)}/`
  }

  async function removeReplacement(replacement: MediaCropReplacement, excluding?: string): Promise<void> {
    const path = canonical(replacement.pathname)
    const owned = excluding !== undefined && path.startsWith(canonical(await cropOwnerPrefix(excluding)))
    if (!owned) {
      for await (const record of otherRecords(excluding)) {
        if (Object.values(record.crops ?? {}).some(crop => crop.replacement && canonical(crop.replacement.pathname) === path)) return
      }
    }
    await driver.delete([replacement.pathname])
    await context.clearDerived(replacement.pathname)
  }

  async function cropPath(pathname: string, name: string, hash: string, format: string): Promise<string> {
    return `${await cropOwnerPrefix(pathname)}${name}.${hash.slice(0, 12)}${formatExtensions.get(format) ?? ""}`
  }

  async function copyObject(from: string, to: string): Promise<BlobObject> {
    return unwrap(await context.storage.copy(from, to, { overwrite: true }))
  }

  async function removeMedia(pathname: string): Promise<void> {
    const record = await readRecord(pathname, { fresh: true })
    unwrap(await context.storage.delete(pathname))
    for (const crop of Object.values(record?.crops ?? {})) {
      if (crop.replacement) await removeReplacement(crop.replacement, pathname)
    }
    await driver.delete([recordPath(pathname)])
    if (record?.hash) await hashIndex.remove(record.hash, pathname)
  }

  async function moveMedia(from: string, to: string, overwrite: boolean): Promise<MediaRecord> {
    const object = await driver.head(from)
    if (!object) throw blobError("BLOB_NOT_FOUND", "media", store, { detail: `Blob ${from} was not found in store ${store}.` })
    if (canonical(from) === canonical(to)) return await requireRecord(from)
    if (!overwrite && await driver.head(to)) throw blobError("BLOB_CONFLICT", "media", store, { detail: `Blob ${to} already exists in store ${store}.` })
    const destination = overwrite ? await readRecord(to, { fresh: true }) : undefined
    const record = await requireRecord(from, { fresh: true })
    const moved = await copyObject(from, to)
    let crops: Record<string, MediaCrop> | undefined
    for (const [name, crop] of Object.entries(record.crops ?? {})) {
      crops ||= {}
      if (!crop.replacement) {
        crops[name] = crop
        continue
      }
      const path = await cropPath(moved.pathname, name, crop.replacement.hash, probeFormat(crop.replacement.contentType))
      const body = await driver.get(crop.replacement.pathname)
      if (body) {
        await driver.put(path, body, { contentType: crop.replacement.contentType })
        crops[name] = { ...crop, replacement: { ...crop.replacement, pathname: path } }
      }
      else {
        crops[name] = { aspect: crop.aspect, ...(crop.focal ? { focal: crop.focal } : {}) }
      }
    }
    const next: MediaRecord = { ...record, pathname: moved.pathname, size: moved.size ?? record.size, updatedAt: new Date().toISOString() }
    if (moved.etag) next.etag = moved.etag
    else delete next.etag
    if (crops) next.crops = crops
    await context.clearDerived(moved.pathname)
    await writeRecord(next)
    if (next.hash) await hashIndex.move(next.hash, from, next.pathname)
    if (destination?.hash && destination.hash !== next.hash) await hashIndex.remove(destination.hash, to)
    for (const crop of Object.values(destination?.crops ?? {})) {
      if (crop.replacement) await removeReplacement(crop.replacement)
    }
    unwrap(await context.storage.delete(from))
    for (const crop of Object.values(record.crops ?? {})) {
      if (crop.replacement) await removeReplacement(crop.replacement, from)
    }
    await driver.delete([recordPath(from)])
    return next
  }

  function probeFormat(contentType: string): string {
    return contentType.split(";")[0]!.trim().toLowerCase().replace(/^image\//, "").replace("svg+xml", "svg")
  }

  function normalizeTarget(pathname: string): string {
    let decoded: string
    try { decoded = decodeURIComponent(pathname) }
    catch { throw invalid("Media pathname is not valid URL encoding.") }
    if (decoded.split(/[\\/]/).some(part => part === "." || part === ".." || [...part].some(char => char < " " || char === "\u007f"))) {
      throw invalid("Media pathname contains invalid path segments.")
    }
    const normalized = context.normalizePathname(pathname)
    if (!normalized || normalized.endsWith("/")) throw invalid("Media pathname must name a file, not a folder.")
    if (isReservedPath(normalized)) throw blobErrors.BLOB_RESERVED_PATH({ operation: "media", pathname: normalized })
    return normalized
  }

  function normalizeFolder(path: string): string {
    const folder = context.normalizePathname(path).replace(/\/+$/, "")
    if (!folder) throw invalid("Media folder must not be the store root.")
    if (isReservedPath(folder)) throw blobErrors.BLOB_RESERVED_PATH({ operation: "media", pathname: folder })
    return folder
  }

  async function* listObjects(prefix: string): AsyncGenerator<BlobObject> {
    let cursor: string | null = null
    do {
      const page: BlobListResult = unwrap(await context.storage.list({ prefix, cursor }))
      yield* page.items
      cursor = page.cursor
    } while (cursor)
  }

  async function snapshotFolderPaths(folder: string): Promise<string[]> {
    const paths: string[] = []
    for await (const object of listObjects(`${folder}/`)) paths.push(object.pathname)
    return paths
  }

  async function putMedia(pathname: string, body: BlobPutBody, options: BlobMediaPutOptions = {}): Promise<MediaRecord> {
    const { alt, caption, crops, dedupe, focal, ...putOptions } = options
    assertFocal(focal, "Media focal")
    for (const [name, crop] of Object.entries(crops ?? {})) assertCropInput(name, crop)
    const bytes = await toBytes(body)
    const blobType = body instanceof Blob && body.type ? body.type : undefined
    const analysis = await analyze(bytes, putOptions.contentType ?? blobType)
    if (dedupe) {
      const existing = await findByHash(analysis.hash)
      if (existing) return existing
    }
    const contentType = putOptions.contentType ?? blobType ?? analysis.probe?.contentType
    const object = unwrap(await context.storage.put(pathname, bytes, { ...putOptions, ...(contentType ? { contentType } : {}) }))
    const previous = await readRecord(object.pathname, { fresh: true })
    const now = new Date().toISOString()
    const record = probed({ ...objectRecord(object, previous), updatedAt: now }, object, analysis)
    if (!previous) record.createdAt = now
    if (alt !== undefined) record.alt = alt
    if (caption !== undefined) record.caption = caption
    if (focal) record.focal = { x: focal.x, y: focal.y }
    const appliedCrops = crops ? applyCropPatch(record.crops, crops) : undefined
    if (appliedCrops) record.crops = appliedCrops.crops
    if (previous) await context.clearDerived(object.pathname)
    await writeRecord(record)
    await hashIndex.add(analysis.hash, record.pathname, Boolean(dedupe))
    for (const replacement of appliedCrops?.removed ?? []) await removeReplacement(replacement)
    if (previous?.hash && previous.hash !== analysis.hash) await hashIndex.remove(previous.hash, record.pathname)
    await prepareScreens(record)
    return record
  }

  async function prepareScreens(record: MediaRecord): Promise<void> {
    if (!images?.onUpload || !record.width || !transformableTypes.has(record.contentType)) return
    const request = new Request("https://vitehub.invalid/", { method: "HEAD" })
    try {
      for (const { variant } of screenVariants(await responsiveRecord(record))) {
        if (variant?.width) await context.storage.serve(request, record.pathname, { variant })
      }
    }
    catch (error) {
      logFailure({ field: "blob", fields: { op: "media-prepare", store, driver: driver.name }, message: "Blob image preparation failed", error }, () => console.error("[vitehub/blob] Image preparation failed", error))
    }
  }

  const media: InternalBlobMedia = {
    get: pathname => run(async () => {
      const record = await load(normalizeTarget(isString(pathname) ? pathname : pathname.pathname))
      return record && await withUrl(record)
    }),
    put: (pathname, body, options) => run(async () => withUrl(await putMedia(normalizeTarget(pathname), body, options))),
    async handleUpload(event, options = {}) {
      const formKey = options.formKey ?? "files"
      let form: FormData
      try {
        form = await eventRequest(event).formData()
      }
      catch {
        throw createError({ statusCode: 400, message: "Expected a multipart/form-data request body." })
      }
      const files = form.getAll(formKey).filter((value): value is File => value instanceof File)
      if (!files.length) throw createError({ statusCode: 400, message: `No files in form field "${formKey}".` })
      if (options.multiple === false && files.length > 1) throw createError({ statusCode: 400, message: `Form field "${formKey}" accepts one file.` })
      if (options.ensure) {
        for (const file of files) ensureBlob(file, options.ensure)
      }
      const folder = options.folder ? normalizeFolder(options.folder) : undefined
      return run(async () => {
        const records: MediaRecord[] = []
        for (const file of files) {
          const name = file.name.split(/[\\/]/).pop() || "file"
          const pathname = normalizeTarget(folder ? `${folder}/${name}` : name)
          records.push(await withUrl(await putMedia(pathname, file, { ...options.put, dedupe: options.dedupe ?? true })))
        }
        return records
      })
    },
    update: (pathname, patch) => run(async () => {
      assertUpdate(patch)
      const target = normalizeTarget(pathname)
      const record = await requireRecord(target)
      const next: MediaRecord = { ...record, updatedAt: new Date().toISOString() }
      for (const key of ["alt", "caption"] as const) {
        const value = patch[key]
        if (value === null) delete next[key]
        else if (value !== undefined) next[key] = value
      }
      if (patch.screens === null) delete next.screens
      else if (patch.screens) next.screens = patch.screens
      if (patch.quality === null) delete next.quality
      if (patch.focal === null) delete next.focal
      else if (patch.focal) next.focal = { x: patch.focal.x, y: patch.focal.y }
      let removed: MediaCropReplacement[] = []
      if (patch.crops) {
        const applied = applyCropPatch(record.crops, patch.crops)
        removed = applied.removed
        if (applied.crops) next.crops = applied.crops
        else delete next.crops
      }
      if (patch.quality != null) {
        if (!(await responsiveRecord(next)).quality) throw invalid("WebP quality requires blob.images.onUpload and a compatible encoder.")
        next.quality = patch.quality
      }
      await writeRecord(next)
      for (const replacement of removed) await removeReplacement(replacement)
      if (patch.focal !== undefined || patch.crops !== undefined || patch.screens !== undefined || patch.quality !== undefined) {
        await context.clearDerived(target)
        await prepareScreens(next)
      }
      return withUrl(next)
    }),
    replaceCrop: (pathname, name, body) => run(async () => {
      if (!isMediaCropName(name)) throw invalid(`Crop name "${name}" must use letters, digits, "_" or "-", start with a letter or digit, and have at most 64 characters.`)
      const target = normalizeTarget(pathname)
      const record = await requireRecord(target)
      const existing = record.crops?.[name]
      const next: MediaRecord = { ...record, crops: { ...record.crops }, updatedAt: new Date().toISOString() }
      if (body === null) {
        if (!existing) return withUrl(record)
        const { replacement, ...crop } = existing
        next.crops![name] = crop
        await writeRecord(next)
        if (replacement) await removeReplacement(replacement)
        if (Object.hasOwn(next.screens ?? images?.screens ?? defaultMediaScreens, name)) await prepareScreens(next)
        return withUrl(next)
      }
      const bytes = await toBytes(body)
      const probe = probeImage(bytes)
      if (!probe || !transformableTypes.has(probe.contentType)) throw invalid(`Crop "${name}" replacement must be a JPEG, PNG, WebP, or AVIF image.`)
      const hash = await sha256(bytes)
      const path = await cropPath(target, name, hash, probe.format)
      await driver.put(path, bytes, { contentType: probe.contentType })
      const replacement: MediaCropReplacement = { contentType: probe.contentType, hash, height: probe.height, pathname: path, size: bytes.byteLength, width: probe.width }
      next.crops![name] = { ...existing, aspect: existing?.aspect ?? reducedAspect(probe.width, probe.height), replacement }
      await writeRecord(next)
      if (existing?.replacement && existing.replacement.pathname !== path) await removeReplacement(existing.replacement)
      if (Object.hasOwn(next.screens ?? images?.screens ?? defaultMediaScreens, name)) await prepareScreens(next)
      return withUrl(next)
    }),
    list: (options = {}) => run(async () => {
      const limit = options.limit ?? 100
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw invalid("Media list `limit` must be an integer from 1 to 1000.")
      const prefix = options.prefix ? context.normalizePathname(options.prefix) : ""
      const folded = options.folded ?? true
      let cursor = options.cursor
      let objects: BlobObject[] = []
      let folders: string[] = []
      let nextCursor: string | null = null

      for (let pageCount = 0; pageCount < maxMediaListPages; pageCount++) {
        const page = unwrap(await context.storage.list({ folded, limit, prefix, ...(cursor ? { cursor } : {}) }))
        objects = page.items.filter(object => !isReservedPath(object.pathname) && baseName(object.pathname) !== mediaFolderMarker)
        folders = page.folders.filter(folder => !isReservedPath(folder))
        nextCursor = page.cursor
        if (objects.length > 0 || folders.length > 0 || !nextCursor || nextCursor === cursor || pageCount + 1 >= maxMediaListPages) break
        cursor = nextCursor
      }

      const items = await Promise.all(objects.map(async (object) => {
        const stored = await readRecord(object.pathname)
        return withUrl(stored && isFresh(stored, object) ? stored : objectRecord(object, stored))
      }))
      const result: BlobMediaListResult = {
        cursor: nextCursor === cursor ? null : nextCursor,
        folders,
        items,
      }
      return result
    }),
    move: (from, to, options = {}) => run(async () => withUrl(await moveMedia(normalizeTarget(from), normalizeTarget(to), options.overwrite ?? false))),
    remove: pathname => run(async () => {
      await removeMedia(normalizeTarget(pathname))
    }),
    createFolder: path => run(async () => {
      const folder = normalizeFolder(path)
      unwrap(await context.storage.put(`${folder}/${mediaFolderMarker}`, "", { contentType: "text/plain" }))
    }),
    removeFolder: (path, options = {}) => run(async () => {
      const folder = normalizeFolder(path)
      const paths = await snapshotFolderPaths(folder)
      const content = paths.filter(pathname => baseName(pathname) !== mediaFolderMarker)
      if (content.length && !options.force) throw blobError("BLOB_CONFLICT", "media", store, { detail: `Folder ${folder}/ in store ${store} is not empty. Pass { force: true } to remove ${content.length} objects.` })
      await runBounded(content, mediaConcurrency, removeMedia)
      const markers = paths.filter(pathname => baseName(pathname) === mediaFolderMarker)
      if (markers.length) unwrap(await context.storage.delete(markers))
      return { removed: content.length }
    }),
    moveFolder: (from, to) => run(async () => {
      const source = normalizeFolder(from)
      const target = normalizeFolder(to)
      if (canonical(target) === canonical(source) || canonical(target).startsWith(`${canonical(source)}/`)) throw invalid(`Cannot move folder ${source}/ into itself.`)
      const paths = await snapshotFolderPaths(source)
      if (!paths.length) throw blobError("BLOB_NOT_FOUND", "media", store, { detail: `Folder ${source}/ was not found in store ${store}.` })
      for await (const object of listObjects(`${target}/`)) {
        if (baseName(object.pathname) !== mediaFolderMarker) throw blobError("BLOB_CONFLICT", "media", store, { detail: `Folder ${target}/ in store ${store} is not empty.` })
      }
      let moved = 0
      for (const pathname of paths) {
        const destination = `${target}/${pathname.slice(source.length + 1)}`
        if (baseName(pathname) === mediaFolderMarker) {
          await copyObject(pathname, destination)
          unwrap(await context.storage.delete(pathname))
          continue
        }
        await moveMedia(pathname, destination, false)
        moved++
      }
      return { moved }
    }),
    variants: pathname => run(async () => {
      const target = normalizeTarget(pathname)
      const record = await readRecord(target)
      const sources = [target, ...Object.values(record?.crops ?? {}).flatMap(crop => crop.replacement ? [crop.replacement.pathname] : [])]
      const entries: MediaVariantEntry[] = []
      for (const source of sources) {
        const prefix = await context.derivedPrefix(canonical(source))
        for await (const object of listObjects(prefix)) {
          const entry: MediaVariantEntry = { cachePathname: object.pathname, size: object.size ?? 0, source }
          const body = await driver.get(object.pathname)
          if (body) {
            const header = await readDerivedHeader(body)
            try {
              if (header) {
                const metadata: unknown = JSON.parse(header.text)
                if (isRecord(metadata)) {
                  if (isString(metadata.key)) entry.key = metadata.key
                  if (isString(metadata.type)) entry.contentType = metadata.type
                }
                entry.size = body.size - header.bodyOffset
              }
            }
            catch {
              // A damaged cache entry still lists with its stored size.
            }
          }
          entries.push(entry)
        }
      }
      return entries
    }),
    async planVariant(pathname, variant) {
      if (!images && !variant.crop) return undefined
      const transformer = images && await selectImageTransformer(images, "variant")
      if (!transformer && !variant.crop) return undefined
      const input = await readSource(pathname, true)
      if (!input) return undefined
      const { object, stored } = input
      const current = transformer
        ? await currentRecord(pathname, object, stored, undefined, { color: false })
        : stored ? { record: stored } : null
      if (!current) return undefined
      const { bytes, record } = current
      const crop = variant.crop ? record.crops?.[variant.crop] : undefined
      const replacement = crop?.replacement
      if (replacement && variant.crop && replacement.pathname !== await cropPath(pathname, variant.crop, replacement.hash, probeFormat(replacement.contentType))) return undefined
      const source = replacement ?? record
      if (!images || !transformer || ((images.onUpload || replacement) && transformer.supportsInput?.(source) === false)) {
        return replacement ? { fallbackOnPhotonRejection: false, source: replacement.pathname } : undefined
      }
      if (!source.width || !source.height) return undefined
      const aspect = crop ? parseAspectRatio(crop.aspect) : undefined
      const geometry = resolveImageGeometry({
        ...(aspect ? { aspect } : {}),
        ...(!replacement && (crop?.focal ?? record.focal) ? { focal: crop?.focal ?? record.focal } : {}),
        sizes: images.sizes,
        source: { height: source.height, width: source.width },
        variant: aspect ? { ...variant, fit: "cover" } : variant,
      })
      const format = variant.format ?? (transformer.losslessWebp && probeFormat(source.contentType) === "jpeg" ? "jpeg" : "webp")
      const quality = format === "png" || (format === "webp" && transformer.losslessWebp) ? undefined : variant.quality ?? images.quality
      const operation = { ...geometry, format, ...(quality === undefined ? {} : { quality }) }
      const region = geometry.extract ? `region=${geometry.extract.left},${geometry.extract.top},${geometry.extract.width}x${geometry.extract.height};` : ""
      const origin = crop ? `crop:${variant.crop}${replacement ? `:${replacement.hash.slice(0, 12)}` : ""}` : "original"
      const key = `image:v1;src=${origin};${region}out=${geometry.width}x${geometry.height};fmt=${format};${quality === undefined ? "" : `q=${quality};`}engine=${transformer.name}`
      return {
        fallbackOnPhotonRejection: images.transformer === "auto" && transformer.name === "photon",
        ...(replacement ? {} : {
          object,
          ...(bytes ? { sourceBody: new Blob([bytes], { type: object.contentType ?? "" }) } : {}),
          sourceHash: record.hash,
        }),
        source: source.pathname,
        transform: { key, run: original => transformer.transform(original, operation) },
      }
    },
  }
  return media
}

export { isReservedPath as isReservedMediaPathname }
