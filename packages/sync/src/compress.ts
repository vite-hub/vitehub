/**
 * Compresses JSON Sync responses above 1 KiB according to `Accept-Encoding`.
 * Uses Node's built-in `node:zlib` (Brotli quality 4 in text mode, or gzip) when available,
 * and falls back to Web-standard `CompressionStream("gzip")` where available.
 * Cloudflare Workers handle compression at the HTTP boundary, since Nitro/H3 can rebuild a Response
 * and drop the Workers-specific `encodeBody` option.
 */

import { jsonReplacer } from "./canonical.ts"

export type ContentEncoding = "br" | "gzip"

const compressionThreshold = 1024
const brotliQuality = 4
const textEncoder = new TextEncoder()

interface NodeZlib {
  brotliCompress: (
    input: Uint8Array,
    options: { params: Record<number, number> },
    callback: (error: Error | null, result: Uint8Array) => void,
  ) => void
  gzip: (
    input: Uint8Array,
    callback: (error: Error | null, result: Uint8Array) => void,
  ) => void
  constants: {
    BROTLI_PARAM_QUALITY: number
    BROTLI_PARAM_MODE: number
    BROTLI_MODE_TEXT: number
  }
}

let cachedZlib: NodeZlib | null | undefined
let cachedGzipStream: boolean | undefined

function isNodeZlib(value: unknown): value is NodeZlib {
  if (!value || typeof value !== "object") return false
  const constants: unknown = Reflect.get(value, "constants")
  if (!constants || typeof constants !== "object") return false
  return typeof Reflect.get(value, "brotliCompress") === "function"
    && typeof Reflect.get(value, "gzip") === "function"
    && typeof Reflect.get(constants, "BROTLI_PARAM_QUALITY") === "number"
    && typeof Reflect.get(constants, "BROTLI_PARAM_MODE") === "number"
    && typeof Reflect.get(constants, "BROTLI_MODE_TEXT") === "number"
}

function nodeZlib(): NodeZlib | null {
  if (cachedZlib !== undefined) return cachedZlib
  if (typeof process === "undefined") return cachedZlib = null
  const getBuiltin: unknown = Reflect.get(process, "getBuiltinModule")
  if (typeof getBuiltin !== "function") return cachedZlib = null
  try {
    const loaded: unknown = Reflect.apply(getBuiltin, process, ["node:zlib"])
    return cachedZlib = isNodeZlib(loaded) ? loaded : null
  }
  catch {
    return cachedZlib = null
  }
}

function canGzipStream(): boolean {
  if (cachedGzipStream !== undefined) return cachedGzipStream
  if (typeof CompressionStream !== "function") return cachedGzipStream = false
  try {
    new CompressionStream("gzip")
    return cachedGzipStream = true
  }
  catch {
    return cachedGzipStream = false
  }
}

function supportsEncoding(encoding: ContentEncoding): boolean {
  if (encoding === "br") return nodeZlib() !== null
  return nodeZlib() !== null || canGzipStream()
}

function parseAcceptEncoding(header: string): Map<string, number> {
  const weights = new Map<string, number>()
  for (const entry of header.split(",")) {
    const [rawName, ...params] = entry.split(";")
    const name = rawName?.trim().toLowerCase()
    if (!name) continue
    let q = 1
    for (const param of params) {
      const [key, value] = param.split("=")
      if (key?.trim().toLowerCase() !== "q") continue
      const parsed = Number(value?.trim())
      q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0
    }
    const previous = weights.get(name)
    if (previous === undefined || q > previous) weights.set(name, q)
  }
  return weights
}

/** Picks the best supported content encoding for an `Accept-Encoding` header, preferring `br` over `gzip`. */
export function negotiateEncoding(header: string | null): ContentEncoding | undefined {
  if (!header) return undefined
  const weights = parseAcceptEncoding(header)
  const wildcard = weights.get("*") ?? 0
  let best: ContentEncoding | undefined
  let bestQ = 0
  for (const encoding of ["br", "gzip"] as const) {
    const q = weights.has(encoding) ? weights.get(encoding)! : wildcard
    if (q > bestQ && supportsEncoding(encoding)) {
      best = encoding
      bestQ = q
    }
  }
  return best
}

function compressWithZlib(zlib: NodeZlib, bytes: Uint8Array<ArrayBuffer>, encoding: ContentEncoding): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const done = (error: Error | null, result: Uint8Array) => {
      if (error) reject(error)
      else resolve(new Uint8Array(result))
    }
    if (encoding === "br") {
      zlib.brotliCompress(bytes, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality,
          [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        },
      }, done)
      return
    }
    zlib.gzip(bytes, done)
  })
}

async function compressWithStream(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Response(bytes).body!.pipeThrough(new CompressionStream("gzip"))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function compressBytes(bytes: Uint8Array<ArrayBuffer>, encoding: ContentEncoding): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const zlib = nodeZlib()
  if (zlib) return await compressWithZlib(zlib, bytes, encoding)
  if (encoding === "gzip" && canGzipStream()) return await compressWithStream(bytes)
  return undefined
}

/** Builds a JSON response and compresses payloads above 1 KiB when `Accept-Encoding` allows `br` or `gzip`. */
export async function compressedJsonResponse(
  request: Request,
  status: number,
  body: unknown,
  baseHeaders: Readonly<Record<string, string>>,
  extra?: Readonly<Record<string, string>>,
): Promise<Response> {
  const text = JSON.stringify(body, jsonReplacer)
  const responseHeaders: Record<string, string> = { ...baseHeaders, ...extra }
  if (text.length * 3 <= compressionThreshold) {
    return new Response(text, { status, headers: responseHeaders })
  }
  const bytes = textEncoder.encode(text)
  if (bytes.byteLength <= compressionThreshold) {
    return new Response(bytes, { status, headers: responseHeaders })
  }
  responseHeaders.vary = "Accept-Encoding"
  if (globalThis.navigator?.userAgent === "Cloudflare-Workers") {
    return new Response(bytes, { status, headers: responseHeaders })
  }
  const encoding = negotiateEncoding(request.headers.get("accept-encoding"))
  if (!encoding) {
    return new Response(bytes, { status, headers: responseHeaders })
  }
  try {
    const compressed = await compressBytes(bytes, encoding)
    if (!compressed || compressed.byteLength >= bytes.byteLength) {
      return new Response(bytes, { status, headers: responseHeaders })
    }
    responseHeaders["content-encoding"] = encoding
    return new Response(compressed, { status, headers: responseHeaders })
  }
  catch {
    return new Response(bytes, { status, headers: responseHeaders })
  }
}
