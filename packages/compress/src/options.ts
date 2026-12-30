/**
 * Contract: validates and normalizes `CompressOption` values from `vitehub()` or `hubCompress()`.
 * Callers rely on receiving either `undefined` (compression disabled) or a complete `NormalizedCompressOptions`
 * with deduplicated valid encodings, non-negative integer threshold, and `"/"`-prefixed excludes.
 * Invalid values throw `COMPRESS_OPTION_INVALID`. This module does not resolve host-specific policies.
 */

import { isPlainRecord } from "@vite-hub/internal/object"

import { DEFAULT_ENCODINGS, DEFAULT_THRESHOLD } from "./defaults.ts"
import { compressErrors } from "./errors.ts"

import type { CompressMode, CompressOption, Encoding } from "./types.ts"

const VALID_MODES: ReadonlySet<string> = new Set<CompressMode>(["auto", "always", "off"])
const VALID_ENCODINGS: ReadonlySet<string> = new Set<Encoding>(["zstd", "br", "gzip"])
const VALID_OPTION_KEYS: ReadonlySet<string> = new Set(["encodings", "etag", "exclude", "mode", "static", "threshold"])

/** Validated and fully populated compression options. */
export interface NormalizedCompressOptions {
  mode: CompressMode
  etag: boolean
  encodings: Encoding[]
  threshold: number
  exclude: string[]
  static: boolean
}

function invalidOption(option: string, expected: string, value: unknown): never {
  throw compressErrors.COMPRESS_OPTION_INVALID({ expected, option, value })
}

function isCompressMode(value: unknown): value is CompressMode {
  return typeof value === "string" && VALID_MODES.has(value)
}

function isEncoding(value: unknown): value is Encoding {
  return typeof value === "string" && VALID_ENCODINGS.has(value)
}

function normalizeMode(value: unknown): CompressMode {
  if (value === undefined) return "auto"
  if (!isCompressMode(value)) invalidOption("mode", '"auto", "always", or "off"', value)
  return value
}

function normalizeBoolean(option: "etag" | "static", value: unknown): boolean {
  if (value === undefined) return option === "etag"
  if (typeof value !== "boolean") invalidOption(option, "a boolean", value)
  return value
}

function uniqueItems<T>(
  value: unknown[],
  option: string,
  expected: string,
  guard: (item: unknown) => item is T,
): T[] {
  const seen = new Set<T>()
  const result: T[] = []
  for (const item of value) {
    if (!guard(item)) invalidOption(option, expected, value)
    if (!seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

function normalizeEncodings(value: unknown): Encoding[] {
  if (value === undefined) return [...DEFAULT_ENCODINGS]
  if (!Array.isArray(value)) invalidOption("encodings", 'a non-empty array of "zstd", "br", and "gzip"', value)
  if (value.length === 0) invalidOption("encodings", 'at least one of "zstd", "br", or "gzip" (use mode: "off" to turn compression off)', value)
  return uniqueItems(value, "encodings", 'an array containing only "zstd", "br", and "gzip"', isEncoding)
}

function normalizeThreshold(value: unknown): number {
  if (value === undefined) return DEFAULT_THRESHOLD
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalidOption("threshold", "a non-negative whole number", value)
  return value === 0 ? 0 : value
}

function normalizeExclude(value: unknown): string[] {
  if (value === undefined) return []
  const expected = 'an array of path prefixes starting with "/"'
  if (!Array.isArray(value)) invalidOption("exclude", expected, value)
  return uniqueItems(value, "exclude", expected, (item): item is string => typeof item === "string" && item.startsWith("/"))
}

/**
 * Validates and normalizes `CompressOption`.
 * Returns `undefined` when compression is disabled (`false` or `undefined`), or a normalized options object.
 */
export function normalizeCompressOptions(options: CompressOption | undefined): NormalizedCompressOptions | undefined {
  if (options === undefined || options === false) return undefined
  if (options === true) {
    return { encodings: [...DEFAULT_ENCODINGS], etag: true, exclude: [], mode: "auto", static: false, threshold: DEFAULT_THRESHOLD }
  }
  if (!isPlainRecord(options)) invalidOption("compress", "a boolean or an options object", options)
  for (const key of Object.keys(options)) {
    if (!VALID_OPTION_KEYS.has(key)) invalidOption(key, 'one of "mode", "etag", "encodings", "threshold", "exclude", or "static"', options[key])
  }
  const own = (key: string) => Object.hasOwn(options, key) ? options[key] : undefined
  return {
    encodings: normalizeEncodings(own("encodings")),
    etag: normalizeBoolean("etag", own("etag")),
    exclude: normalizeExclude(own("exclude")),
    mode: normalizeMode(own("mode")),
    static: normalizeBoolean("static", own("static")),
    threshold: normalizeThreshold(own("threshold")),
  }
}
