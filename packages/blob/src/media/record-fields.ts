import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { isMediaScreens } from "./screens.ts"
import { isMediaCropName, isMediaFocalPoint, parseAspectRatio } from "./variant.ts"

import type { BlobObject, BlobPutBody } from "../types.ts"
import type { MediaCrop, MediaCropReplacement, MediaRecord, MediaUpdate } from "./types.ts"
import type { MediaFocalPoint } from "./variant.ts"

export function invalidMediaArgument(message: string): Error {
  return blobErrorDiagnostics.BLOB_MEDIA_ARGUMENT_INVALID({ message })
}

export function isString(value: unknown): value is string {
  return typeof value === "string"
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

export async function toBytes(body: BlobPutBody): Promise<Uint8Array<ArrayBuffer>> {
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

export function reducedAspect(width: number, height: number): string {
  const divisor = gcd(width, height)
  return `${width / divisor}:${height / divisor}`
}

export function baseName(pathname: string): string {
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

export function assertFocal(focal: unknown, label: string): void {
  if (focal !== undefined && focal !== null && !isMediaFocalPoint(focal)) {
    throw invalidMediaArgument(`${label} must be { x, y } with each value from 0 to 1.`)
  }
}

export function assertCropInput(name: string, crop: unknown): void {
  if (!isMediaCropName(name)) throw invalidMediaArgument(`Crop name "${name}" must use letters, digits, "_" or "-", start with a letter or digit, and have at most 64 characters.`)
  if (crop === null) return
  if (!isRecord(crop) || !isString(crop.aspect) || !parseAspectRatio(crop.aspect)) {
    throw invalidMediaArgument(`Crop "${name}" needs an aspect such as "4:5" or "16:9".`)
  }
  assertFocal(crop.focal, `Crop "${name}" focal`)
}

export function assertUpdate(patch: MediaUpdate): void {
  if (!isRecord(patch)) throw invalidMediaArgument("Media update must be an object.")
  for (const key of ["alt", "caption"] as const) {
    if (patch[key] !== undefined && patch[key] !== null && !isString(patch[key])) throw invalidMediaArgument(`Media ${key} must be a string or null.`)
  }
  if (patch.screens != null && !isMediaScreens(patch.screens)) throw invalidMediaArgument("Use 1 to 8 named screens with distinct widths from 1 to 10000.")
  if (patch.quality != null && (!isNumber(patch.quality) || !Number.isInteger(patch.quality) || patch.quality < 1 || patch.quality > 100)) throw invalidMediaArgument("Use a quality from 1 to 100.")
  assertFocal(patch.focal, "Media focal")
  if (patch.crops !== undefined) {
    if (!isRecord(patch.crops)) throw invalidMediaArgument("Media crops must be an object of named crops.")
    for (const [name, crop] of Object.entries(patch.crops)) assertCropInput(name, crop)
  }
}

export function isFresh(record: MediaRecord, object: BlobObject): boolean {
  if (record.hash === undefined || record.contentType !== (object.contentType ?? record.contentType)) return false
  return Boolean(object.etag && record.etag === object.etag)
}

export function editorialFields(record: MediaRecord | undefined): Pick<MediaRecord, "alt" | "caption" | "crops" | "focal" | "screens" | "quality"> {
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

export function withEditorialFields(record: MediaRecord, latest: MediaRecord): MediaRecord {
  const { alt: _alt, caption: _caption, crops: _crops, focal: _focal, screens: _screens, quality: _quality, ...analysis } = record
  return { ...analysis, ...editorialFields(latest) }
}

export function objectRecord(object: BlobObject, previous: MediaRecord | undefined): MediaRecord {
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

export function applyCropPatch(crops: Record<string, MediaCrop> | undefined, patch: NonNullable<MediaUpdate["crops"]>): { crops: Record<string, MediaCrop> | undefined, removed: MediaCropReplacement[] } {
  const next = { ...crops }
  const removed: MediaCropReplacement[] = []
  for (const [name, crop] of Object.entries(patch)) {
    const existing = Object.hasOwn(next, name) ? next[name] : undefined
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
