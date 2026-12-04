import { kvErrorDiagnostics } from "../error-diagnostics.ts"

const unsupported = () => kvErrorDiagnostics.KV_VALUE_UNSUPPORTED()

export function isUint8Array(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]"
}

export function kvValueType(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (isUint8Array(value)) return "bytes"
  return typeof value
}

function encodeBase64(bytes: Uint8Array): string {
  const encoded: string[] = []
  for (let offset = 0; offset < bytes.byteLength; offset += 12_288) {
    encoded.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 12_288))))
  }
  return encoded.join("")
}

function inspectValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "bigint") return value.toString()
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value
  if ((typeof value !== "object" && typeof value !== "function") || seen.has(value)) {
    throw unsupported()
  }
  seen.add(value)
  try {
    const keys = Object.keys(value)
    const hidden = Object.getOwnPropertyNames(value).length - keys.length - (Array.isArray(value) ? 1 : 0)
    if (hidden !== 0 || Object.getOwnPropertySymbols(value).length) throw unsupported()
    if (Array.isArray(value)) {
      if (keys.length !== value.length || keys.some((key, index) => key !== String(index))) throw unsupported()
      return value.map(item => inspectValue(item, seen))
    }
    const prototype: unknown = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw unsupported()
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inspectValue(item, seen)]))
  }
  finally { seen.delete(value) }
}

/** Encodes a stored value as JSON data or Base64 bytes for inspection. */
export function inspectKVValue(value: unknown): { encoding?: "base64", type: string, value: unknown } | undefined {
  try {
    if (isUint8Array(value)) return { encoding: "base64", type: "bytes", value: encodeBase64(value) }
    return { type: kvValueType(value), value: inspectValue(value) }
  }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "KV_VALUE_UNSUPPORTED") return
    throw error
  }
}
