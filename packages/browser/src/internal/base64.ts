type Base64Uint8Array = Uint8Array & { toBase64?(): string }
type Base64Uint8ArrayConstructor = Uint8ArrayConstructor & {
  fromBase64?(data: string): Uint8Array<ArrayBuffer>
}

const uint8ArrayWithBase64: Base64Uint8ArrayConstructor = Uint8Array

function decodeBase64WithAtob(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Encodes bytes as standard padded Base64, preferring native V8/Buffer fast paths. */
export function encodeBase64(bytes: Uint8Array): string {
  const native: Base64Uint8Array = bytes
  if (typeof native.toBase64 === "function") return native.toBase64()
  if (typeof globalThis.Buffer === "function") {
    return globalThis.Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")
  }
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

/**
 * Decodes standard Base64 into an unpooled `Uint8Array<ArrayBuffer>`, preferring native V8/Buffer fast paths while
 * preserving `atob()` validation and `InvalidCharacterError` semantics.
 */
export function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
  if (typeof uint8ArrayWithBase64.fromBase64 === "function") {
    try {
      return uint8ArrayWithBase64.fromBase64(data)
    }
    catch {
      return decodeBase64WithAtob(data)
    }
  }
  if (typeof globalThis.Buffer === "function") {
    const length = data.length
    if (length === 0) return new Uint8Array(0)
    const pad = data.charCodeAt(length - 1) === 61 ? (length > 1 && data.charCodeAt(length - 2) === 61 ? 2 : 1) : 0
    if ((pad === 0 ? length % 4 !== 1 : length % 4 === 0 && length >= 4)
      && globalThis.Buffer.byteLength(data, "utf8") === length
      && !data.includes("-")
      && !data.includes("_")) {
      const buffer = globalThis.Buffer.from(data, "base64")
      if (buffer.byteLength === Math.floor(((length - pad) * 3) / 4)) {
        if (buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength && buffer.buffer instanceof ArrayBuffer) {
          return new Uint8Array(buffer.buffer)
        }
        return new Uint8Array(buffer)
      }
    }
  }
  return decodeBase64WithAtob(data)
}
