/**
 * Contract: synchronous URL-safe deflate-raw state encoder and decoder with a streaming
 * decompression byte cap. Uses no Node builtins, no Buffer, and no Vue runtime.
 */
import { deflateSync, Inflate } from "fflate"

import { compressErrors } from "./errors.ts"

const VERSION_TAG = "1"
const DEFAULT_MAX_BYTES = 1_048_576
const INFLATE_SLICE_BYTES = 512
const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
const BASE64URL_DECODE = new Int8Array(128).fill(-1)

for (let index = 0; index < BASE64URL_ALPHABET.length; index++) {
  BASE64URL_DECODE[BASE64URL_ALPHABET.charCodeAt(index)] = index
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder("utf-8", { fatal: true })

function charToSextet(code: number): number {
  return code < 128 ? (BASE64URL_DECODE[code] ?? -1) : -1
}

function encodeBase64Url(bytes: Uint8Array): string {
  const length = bytes.byteLength
  let output = ""
  let index = 0
  while (index + 2 < length) {
    const triple = ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0)
    output
      += BASE64URL_ALPHABET.charAt((triple >>> 18) & 63)
      + BASE64URL_ALPHABET.charAt((triple >>> 12) & 63)
      + BASE64URL_ALPHABET.charAt((triple >>> 6) & 63)
      + BASE64URL_ALPHABET.charAt(triple & 63)
    index += 3
  }
  const remaining = length - index
  if (remaining === 1) {
    const single = bytes[index] ?? 0
    output += BASE64URL_ALPHABET.charAt(single >>> 2) + BASE64URL_ALPHABET.charAt((single & 3) << 4)
  }
  else if (remaining === 2) {
    const pair = ((bytes[index] ?? 0) << 8) | (bytes[index + 1] ?? 0)
    output
      += BASE64URL_ALPHABET.charAt((pair >>> 10) & 63)
      + BASE64URL_ALPHABET.charAt((pair >>> 4) & 63)
      + BASE64URL_ALPHABET.charAt((pair & 15) << 2)
  }
  return output
}

function decodeBase64Url(text: string): Uint8Array | undefined {
  const length = text.length
  const remainder = length % 4
  if (length === 0 || remainder === 1) return undefined
  const byteLength = ((length >>> 2) * 3) + (remainder === 0 ? 0 : remainder - 1)
  const output = new Uint8Array(byteLength)
  let read = 0
  let write = 0
  const fullGroups = length - remainder
  while (read < fullGroups) {
    const c0 = charToSextet(text.charCodeAt(read))
    const c1 = charToSextet(text.charCodeAt(read + 1))
    const c2 = charToSextet(text.charCodeAt(read + 2))
    const c3 = charToSextet(text.charCodeAt(read + 3))
    if ((c0 | c1 | c2 | c3) < 0) return undefined
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3
    output[write] = (triple >>> 16) & 255
    output[write + 1] = (triple >>> 8) & 255
    output[write + 2] = triple & 255
    read += 4
    write += 3
  }
  if (remainder === 2) {
    const c0 = charToSextet(text.charCodeAt(read))
    const c1 = charToSextet(text.charCodeAt(read + 1))
    if ((c0 | c1) < 0 || (c1 & 15) !== 0) return undefined
    output[write] = (c0 << 2) | (c1 >>> 4)
  }
  else if (remainder === 3) {
    const c0 = charToSextet(text.charCodeAt(read))
    const c1 = charToSextet(text.charCodeAt(read + 1))
    const c2 = charToSextet(text.charCodeAt(read + 2))
    if ((c0 | c1 | c2) < 0 || (c2 & 3) !== 0) return undefined
    output[write] = (c0 << 2) | (c1 >>> 4)
    output[write + 1] = ((c1 & 15) << 4) | (c2 >>> 2)
  }
  return output
}

function inflateCapped(compressed: Uint8Array, maxBytes: number): Uint8Array | undefined {
  if (Number.isNaN(maxBytes) || maxBytes < 0) return undefined
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  let exceeded = false
  let finished = false
  const inflate = new Inflate((chunk, final) => {
    totalBytes += chunk.byteLength
    if (totalBytes > maxBytes) {
      exceeded = true
      return
    }
    if (chunk.byteLength > 0) chunks.push(chunk)
    if (final) finished = true
  })
  try {
    for (let offset = 0; offset < compressed.byteLength; offset += INFLATE_SLICE_BYTES) {
      const end = Math.min(offset + INFLATE_SLICE_BYTES, compressed.byteLength)
      inflate.push(compressed.subarray(offset, end), end === compressed.byteLength)
      if (exceeded) return undefined
    }
  }
  catch {
    return undefined
  }
  if (!finished || exceeded) return undefined
  if (chunks.length === 1) return chunks[0]
  const output = new Uint8Array(totalBytes)
  let position = 0
  for (const chunk of chunks) {
    output.set(chunk, position)
    position += chunk.byteLength
  }
  return output
}

/** Encodes a JSON value into a versioned base64url compressed string. */
export function encodeUrlState(value: unknown): string {
  let json: string | undefined
  try {
    json = JSON.stringify(value)
  }
  catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw compressErrors.COMPRESS_URL_STATE_UNSERIALIZABLE({ reason })
  }
  if (json === undefined) {
    throw compressErrors.COMPRESS_URL_STATE_UNSERIALIZABLE({ reason: "value is not JSON-serializable" })
  }
  const compressed = deflateSync(textEncoder.encode(json))
  return `${VERSION_TAG}${encodeBase64Url(compressed)}`
}

/** Decodes a versioned base64url compressed string back to a JSON value, or `undefined`. */
export function decodeUrlState(text: string | null | undefined, options?: { maxBytes?: number }): unknown {
  if (typeof text !== "string" || !text.startsWith(VERSION_TAG)) return undefined
  const compressed = decodeBase64Url(text.slice(VERSION_TAG.length))
  if (!compressed) return undefined
  const inflated = inflateCapped(compressed, options?.maxBytes ?? DEFAULT_MAX_BYTES)
  if (!inflated) return undefined
  try {
    return JSON.parse(textDecoder.decode(inflated))
  }
  catch {
    return undefined
  }
}
