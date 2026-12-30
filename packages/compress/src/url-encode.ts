/*
 * Internal JSON-to-URL-state encoder shared by `url.ts` and `vue.ts` so callers that already
 * serialized state to JSON avoid calling `JSON.stringify()` a second time.
 * Uses no Node builtins, no Buffer, and no Vue runtime.
 */
import { deflateRaw } from "./deflate-raw.ts"

export const URL_STATE_VERSION_TAG = "1"

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
const textEncoder = new TextEncoder()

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

export function encodeUrlStateJson(json: string): string {
  const compressed = deflateRaw(textEncoder.encode(json))
  return `${URL_STATE_VERSION_TAG}${encodeBase64Url(compressed)}`
}
