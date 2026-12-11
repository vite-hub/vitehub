/**
 * Contract: validates and normalizes `CompressOption` values from `vitehub()` or `hubCompress()`.
 * Callers rely on receiving either `null` (compression disabled) or a complete `NormalizedCompressOptions`
 * with deduplicated valid encodings, non-negative integer threshold, and `"/"`-prefixed excludes.
 * Invalid values throw `COMPRESS_OPTION_INVALID`. This module does not resolve host-specific policies.
 */

import { isPlainRecord } from "@vite-hub/internal/object"

import { compressErrors } from "./errors.ts"

import type { CompressMode, CompressOption, Encoding } from "./types.ts"

const VALID_MODES: ReadonlySet<string> = new Set<CompressMode>(["auto", "always", "off"])
const VALID_ENCODINGS: ReadonlySet<string> = new Set<Encoding>(["zstd", "br", "gzip"])
const VALID_OPTION_KEYS: ReadonlySet<string> = new Set(["encodings", "etag", "exclude", "mode", "static", "threshold"])

/** Default encoding preference order when `encodings` is omitted. */
export const defaultCompressEncodings: readonly Encoding[] = ["zstd", "br", "gzip"]

/** Default minimum response size in bytes before compression runs. */
export const defaultCompressThreshold = 1024

/** Validated and fully populated compression options. */
export interface NormalizedCompressOptions {
  mode: CompressMode
  etag: boolean
  encodings: Encoding[]
  threshold: number
  exclude: string[]
  static: boolean
}

function isCompressMode(value: unknown): value is CompressMode {
  return typeof value === "string" && VALID_MODES.has(value)
}

function isEncoding(value: unknown): value is Encoding {
  return typeof value === "string" && VALID_ENCODINGS.has(value)
}

function normalizeMode(value: unknown): CompressMode {
  if (value === undefined) return "auto"
  if (!isCompressMode(value)) {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: '"auto", "always", or "off"',
      option: "mode",
      value,
    })
  }
  return value
}

function normalizeBoolean(option: "etag" | "static", value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value !== "boolean") {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: "a boolean",
      option,
      value,
    })
  }
  return value
}

function normalizeEncodings(value: unknown): Encoding[] {
  if (value === undefined) return [...defaultCompressEncodings]
  if (!Array.isArray(value)) {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: 'a non-empty array of "zstd", "br", and "gzip"',
      option: "encodings",
      value,
    })
  }
  if (value.length === 0) {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: 'at least one of "zstd", "br", or "gzip" (use mode: "off" to turn compression off)',
      option: "encodings",
      value,
    })
  }
  const seen = new Set<Encoding>()
  const result: Encoding[] = []
  for (const item of value) {
    if (!isEncoding(item)) {
      throw compressErrors.COMPRESS_OPTION_INVALID({
        expected: 'an array containing only "zstd", "br", and "gzip"',
        option: "encodings",
        value,
      })
    }
    if (!seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

function normalizeThreshold(value: unknown): number {
  if (value === undefined) return defaultCompressThreshold
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: "a non-negative whole number",
      option: "threshold",
      value,
    })
  }
  return value === 0 ? 0 : value
}

function normalizeExclude(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: 'an array of path prefixes starting with "/"',
      option: "exclude",
      value,
    })
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== "string" || !item.startsWith("/")) {
      throw compressErrors.COMPRESS_OPTION_INVALID({
        expected: 'an array of path prefixes starting with "/"',
        option: "exclude",
        value,
      })
    }
    if (!seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

/**
 * Validates and normalizes `CompressOption`.
 * Returns `null` when compression is disabled (`false` or `undefined`), or a normalized options object.
 */
export function normalizeCompressOptions(options: CompressOption | undefined): NormalizedCompressOptions | null {
  if (options === undefined || options === false) return null
  if (options === true) {
    return {
      encodings: [...defaultCompressEncodings],
      etag: true,
      exclude: [],
      mode: "auto",
      static: true,
      threshold: defaultCompressThreshold,
    }
  }
  if (!isPlainRecord(options)) {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: "a boolean or an options object",
      option: "compress",
      value: options,
    })
  }
  for (const key of Object.keys(options)) {
    if (!VALID_OPTION_KEYS.has(key)) {
      throw compressErrors.COMPRESS_OPTION_INVALID({
        expected: 'one of "mode", "etag", "encodings", "threshold", "exclude", or "static"',
        option: key,
        value: options[key],
      })
    }
  }
  return {
    encodings: normalizeEncodings(Object.hasOwn(options, "encodings") ? options.encodings : undefined),
    etag: normalizeBoolean("etag", Object.hasOwn(options, "etag") ? options.etag : undefined),
    exclude: normalizeExclude(Object.hasOwn(options, "exclude") ? options.exclude : undefined),
    mode: normalizeMode(Object.hasOwn(options, "mode") ? options.mode : undefined),
    static: normalizeBoolean("static", Object.hasOwn(options, "static") ? options.static : undefined),
    threshold: normalizeThreshold(Object.hasOwn(options, "threshold") ? options.threshold : undefined),
  }
}
