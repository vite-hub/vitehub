import { isRuntimeDiagnostic } from "./diagnostics.ts"
import { isNativeError, isRuntimeArrayBuffer, isRuntimeObject } from "./internal/runtime-type.ts"
import { runtimeErrorDiagnostics } from "./error-diagnostics.ts"
import { getViteHubErrorShape } from "./errors.ts"

/** A JSON-safe representation of a web Response for durable boundaries. */
export interface SerializedResponse {
  readonly body: {
    readonly data: string
    readonly encoding: "base64"
    readonly mediaType: string
    readonly isNull?: boolean
  }
  /** Header entries are kept as pairs so repeated headers are preserved. */
  readonly headers: readonly (readonly [string, string])[]
  readonly status: number
  readonly statusText: string
  readonly url?: string
  readonly type?: "error" | "opaque" | "opaqueredirect"
}

interface BlobMethods {
  readonly body: () => ReadableStream
  readonly type: string
}

function prototypeGetter(constructor: { prototype: object }, key: string): (() => unknown) | undefined {
  return Object.getOwnPropertyDescriptor(constructor.prototype, key)?.get
}

function prototypeMethod(constructor: { prototype: object }, key: string): CallableFunction | undefined {
  const value: unknown = Object.getOwnPropertyDescriptor(constructor.prototype, key)?.value
  return typeof value === "function" ? value : undefined
}

const blobTypeGetter = /* @__PURE__ */ prototypeGetter(Blob, "type")
const blobStreamMethod = /* @__PURE__ */ prototypeMethod(Blob, "stream")

function streamBody(read: () => ReadableStream): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const cleanup = async (reason?: unknown, cancel = false) => {
    const current = reader
    reader = undefined
    if (!current) return
    try {
      if (cancel) await current.cancel(reason)
    }
    finally {
      current.releaseLock()
    }
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      reader ??= read().getReader()
      try {
        const chunk = await reader.read()
        if (chunk.done) {
          await cleanup()
          controller.close()
        }
        else controller.enqueue(chunk.value)
      }
      catch (error) {
        await cleanup(error, true)
        throw error
      }
    },
    async cancel(reason) {
      await cleanup(reason, true)
    },
  })
}

function getBlobMethods(value: unknown): BlobMethods | undefined {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined
  try {
    if (typeof blobTypeGetter !== "function" || typeof blobStreamMethod !== "function") return undefined
    const type = String(Reflect.apply(blobTypeGetter, value, []))
    const body = () => streamBody(() => Reflect.apply(blobStreamMethod!, value, []) as ReadableStream)
    return { type, body }
  }
  catch {
    return undefined
  }
}

const jsonHeaders = { "content-type": "application/json; charset=utf-8" }

function hasWebBody(response: Response): boolean {
  const body: unknown = response.body
  return body === null || body instanceof ReadableStream || Object.prototype.toString.call(body) === "[object ReadableStream]"
}

function isAsyncIterable(value: unknown): value is AsyncIterable<Uint8Array | string> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === "function"
}

function webBodyFromIterable(body: AsyncIterable<Uint8Array | string>): ReadableStream<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]()
  const encoder = new TextEncoder()
  return new ReadableStream({
    async pull(controller) {
      const chunk = await iterator.next()
      if (chunk.done) controller.close()
      else controller.enqueue(typeof chunk.value === "string" ? encoder.encode(chunk.value) : chunk.value)
    },
    async cancel(reason) {
      if ("destroy" in body && typeof body.destroy === "function") body.destroy()
      await iterator.return?.(reason)
    },
  }, { highWaterMark: 0 })
}

function normalizedForeignBody(response: Response): ReadableStream<Uint8Array> | null {
  if (response.status === 204 || response.status === 205 || response.status === 304) return null
  const body: unknown = response.body
  if (isAsyncIterable(body)) return webBodyFromIterable(body)
  if (body == null || typeof response.arrayBuffer !== "function") return null
  return webBodyFromIterable({
    async *[Symbol.asyncIterator]() {
      yield new Uint8Array(await response.arrayBuffer())
    },
  })
}

function copyForeignResponse(response: Response): Response {
  return new Response(normalizedForeignBody(response), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

/**
 * Normalize a primitive value into the native Web Response contract.
 * A Response whose body is not a Web stream, such as a `node-fetch` Response, is copied into a native Response.
 * An error answers with `{ code, why, fix }` and never with its `stack`, `cause`, or `data`:
 * - A ResultError or other Nostics diagnostic answers its `status`, or 500, so a route can `return toResponse(error)`.
 * - A `ViteHubError` answers its `status`, or 500, with its `code` and its message as `why`.
 * - Any other `Error` answers 500 with `RUNTIME_HIDDEN_ERROR`, because its message can hold server details.
 */
export function toResponse(value: unknown): Response {
  if (isResponse(value)) return hasWebBody(value) ? value : copyForeignResponse(value)
  if (isNativeError(value)) return errorResponse(value)
  if (value === undefined) return new Response(null, { status: 204 })
  if (typeof value === "string" || value instanceof Blob || isRuntimeArrayBuffer(value) || ArrayBuffer.isView(value)) {
    // SAFETY: The guards admit only strings, Blob, ArrayBuffer, and views accepted by Response.
    return new Response(value as ConstructorParameters<typeof Response>[0])
  }
  const blobMethods = getBlobMethods(value)
  if (blobMethods) {
    return new Response(blobMethods.body(), blobMethods.type ? { headers: { "content-type": blobMethods.type } } : undefined)
  }
  return new Response(JSON.stringify(value), { headers: jsonHeaders })
}

function errorHeaders(extra: unknown): Headers {
  const headers = new Headers(jsonHeaders)
  if (!extra || typeof extra !== "object") return headers
  function copy(value: unknown, name: unknown) {
    if (typeof name === "string" && typeof value === "string" && name.toLowerCase() !== "content-type") headers.set(name, value)
  }
  if ("get" in extra && typeof extra.get === "function" && "forEach" in extra && typeof extra.forEach === "function") extra.forEach(copy)
  else for (const [name, value] of Object.entries(extra)) copy(value, name)
  return headers
}

function errorResponse(error: Error): Response {
  let body: { code: string, why: string, fix: string | undefined } | undefined
  let status: unknown
  let headers: unknown
  if (isRuntimeDiagnostic(error)) {
    try {
      body = { code: error.code, why: error.why, fix: error.fix }
      status = Reflect.get(error, "status")
      headers = Reflect.get(error, "headers")
    }
    catch {
      body = undefined
    }
  }
  else {
    const shape = getViteHubErrorShape(error)
    if (shape) {
      body = { code: shape.code, why: shape.message, fix: undefined }
      try {
        status = Reflect.get(error, "status")
        headers = Reflect.get(error, "headers")
      }
      catch {
        status = 500
      }
    }
  }
  if (!body || typeof body.code !== "string" || typeof body.why !== "string" || (body.fix !== undefined && typeof body.fix !== "string")) {
    const hidden = runtimeErrorDiagnostics.RUNTIME_HIDDEN_ERROR()
    body = { code: hidden.code, why: hidden.why, fix: hidden.fix }
    status = 500
    headers = undefined
  }
  return new Response(JSON.stringify(body), {
    headers: errorHeaders(headers),
    status: typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500,
  })
}

/**
 * Return whether `value` is a Response of this runtime, of another realm, or of another Fetch implementation such as
 * `undici` or Happy DOM. A value from another realm fails `instanceof`, so the check also accepts the `Response` tag.
 */
export function isResponse(value: unknown): value is Response {
  return value instanceof Response || Object.prototype.toString.call(value) === "[object Response]"
}

/**
 * Return whether `value` is a Request of this runtime, of another realm, or of another Fetch implementation such as
 * `undici` or Happy DOM. A value from another realm fails `instanceof`, so the check also accepts the `Request` tag.
 */
export function isRequest(value: unknown): value is Request {
  return value instanceof Request || Object.prototype.toString.call(value) === "[object Request]"
}

/** Convert a native Response into a JSON-safe record. The body is fully buffered. */
export async function serializeResponse(response: Response): Promise<SerializedResponse> {
  const isNull = response.body === null
  const bytes = new Uint8Array(await response.arrayBuffer())
  return {
    body: {
      data: bytesToBase64(bytes),
      isNull,
      encoding: "base64",
      mediaType: response.headers.get("content-type") || "application/octet-stream",
    },
    headers: Array.from(response.headers, ([name, value]) => [name, value] as const),
    status: response.status,
    statusText: response.statusText,
    ...(response.type === "opaqueredirect" ? { url: response.url } : {}),
    ...((response.type === "error" || response.type === "opaque" || response.type === "opaqueredirect") ? { type: response.type } : {}),
  }
}

/** Reconstruct a native Response from a durable response record. */
export function deserializeResponse(value: SerializedResponse): Response {
  const response = tryDeserializeResponse(value)
  if (!response) throw runtimeErrorDiagnostics.RUNTIME_SERIALIZED_RESPONSE_INVALID()
  return response
}

export function tryDeserializeResponse(value: unknown): Response | undefined {
  if (!hasSerializedResponseShape(value)) return undefined
  if (value.type !== undefined) return createStatusZeroResponse(value.type, value.url)
  const body = value.body.isNull || [204, 205, 304].includes(value.status) ? null : base64ToBytes(value.body.data)
  return restoreResponse(value, body)
}

export function isSerializedResponse(value: unknown): value is SerializedResponse {
  return hasSerializedResponseShape(value) && (value.type !== undefined || restoreResponse(value, null) !== undefined)
}

function hasSerializedResponseShape(value: unknown): value is SerializedResponse {
  if (!isRuntimeObject(value)) return false
  // SAFETY: isRuntimeObject establishes an object record for property inspection.
  const record = value as Record<string, unknown>
  if (!isRuntimeObject(record.body)) return false
  // SAFETY: isRuntimeObject guarantees record.body is a non-null object for serialized body inspection.
  const body = record.body as Record<string, unknown>
  if (typeof body.data !== "string" || body.encoding !== "base64" || typeof body.mediaType !== "string") return false
  if (body.isNull !== undefined && typeof body.isNull !== "boolean") return false
  if (body.isNull === true && body.data !== "") return false
  if (record.url !== undefined && typeof record.url !== "string") return false
  if (record.type !== undefined && record.type !== "error" && record.type !== "opaque" && record.type !== "opaqueredirect") return false
  if (record.type !== undefined) {
    if (record.type !== "opaqueredirect" && record.url !== undefined) return false
    return record.status === 0 && record.statusText === "" && Array.isArray(record.headers)
      && record.headers.length === 0 && body.isNull === true && body.data === ""
  }
  if (record.url !== undefined) return false
  if (typeof record.status !== "number" || !Number.isInteger(record.status) || record.status < 200 || record.status > 599) return false
  if (typeof record.statusText !== "string" || !isSerializedHeaderEntries(record.headers)) return false
  if ([204, 205, 304].includes(record.status) && (/[^\t\n\f\r ]/.test(body.data) || body.isNull === false)) return false
  return isBase64(body.data)
}

function restoreResponse(value: SerializedResponse, body: Uint8Array<ArrayBuffer> | null): Response | undefined {
  try {
    return new Response(body, {
      headers: value.headers.map(([name, headerValue]): [string, string] => [name, headerValue]),
      status: value.status,
      statusText: value.statusText,
    })
  }
  catch {
    return undefined
  }
}

function isSerializedHeaderEntry(value: unknown): value is readonly [string, string] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string"
}

function isSerializedHeaderEntries(value: unknown): value is readonly (readonly [string, string])[] {
  if (!Array.isArray(value)) return false
  for (let index = 0; index < value.length; index++) {
    if (!isSerializedHeaderEntry(value[index])) return false
  }
  return true
}

function isBase64(value: string): boolean {
  const compact = value.replace(/[\t\n\f\r ]/g, "")
  const unpadded = compact.length % 4 === 0 ? compact.replace(/={1,2}$/, "") : compact
  return unpadded.length % 4 !== 1 && !/[^A-Za-z0-9+/]/.test(unpadded)
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (typeof Buffer !== "undefined") return Buffer.from(value, "base64")
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function createStatusZeroResponse(type: NonNullable<SerializedResponse["type"]>, url = ""): Response {
  const response = Response.error()
  if (type !== "error") {
    Object.defineProperties(response, {
      type: { value: type, enumerable: true },
      url: { value: type === "opaqueredirect" ? url : "", enumerable: true },
      clone: { value: () => createStatusZeroResponse(type, url) },
    })
  }
  return response
}
