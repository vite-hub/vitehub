/**
 * Contract: core HTTP response compression and ETag validation engine for `@vite-hub/compress`.
 * Negotiates `Accept-Encoding`, maintains `Vary`, generates weak ETags, answers `If-None-Match` with 304,
 * and compresses settled or streamable responses.
 * When `encodings` is empty (`[]`), negotiation, `Vary: Accept-Encoding`, 406, and compression are skipped
 * while weak ETag generation and 304 validation still run (for edge hosts that own compression).
 * Live bodies are stream-compressed only when the selected codec sets `canFlush: true`; codecs with
 * `canFlush: false` (such as Web `CompressionStream`) serve live bodies as identity rather than withholding chunks.
 * Codec failures fall back to identity bytes so `respond()` never throws on compression errors.
 * Does not import `node:*`.
 */
import type { Codec, CodecRegistry } from "./codecs.ts"
import { DEFAULT_ENCODINGS, DEFAULT_MAX_BUFFER, DEFAULT_THRESHOLD } from "./defaults.ts"
import { bodyTag, matches, weaken } from "./etag.ts"
import { negotiate } from "./negotiate.ts"
import type { CompressPolicy, Compressor, CompressorOptions, Encoding } from "./types.ts"

/** Decision recorded by `respondWithDecision` for dev `Server-Timing` observability. */
export type CompressDecision =
  | Encoding
  | "identity:threshold"
  | "identity:type"
  | "identity:no-transform"
  | "identity:incompressible"
  | "identity:negotiated"
  | "identity:live"
  | "identity:host"
  | "identity:dev"
  | "identity:off"
  | "not-modified"
  | "not-acceptable"
  | "passthrough"

/** Result of `respondWithDecision`, pairing the final response with its decision and elapsed time. */
export interface CompressResult {
  response: Response
  decision: CompressDecision
  durationMs: number
}

/** Internal options extending public `CompressorOptions` with buffer, level, and decision-label tuning. */
export interface InternalCompressorOptions extends CompressorOptions {
  compressor?: CompressPolicy["compressor"]
  dev?: boolean
  level?: Partial<Record<Encoding, number>>
  maxBuffer?: number
}

/** Internal compressor interface exposing `respondWithDecision` for runtime instrumentation. */
export interface InternalCompressor extends Compressor {
  respondWithDecision(request: Request, response: Response): Promise<CompressResult>
}

const DEFAULT_ETAG = true

const MEDIA = new Set([
  "application/json",
  "application/javascript",
  "application/ecmascript",
  "application/x-javascript",
  "application/xml",
  "application/ndjson",
  "application/x-ndjson",
  "application/wasm",
  "image/svg+xml",
])

type Chunk = Uint8Array<ArrayBuffer>
type ResponseBody = ConstructorParameters<typeof Response>[0]

type SettledBody =
  | { kind: "buffered", bytes: Chunk }
  | { kind: "oversized", stream: ReadableStream<Chunk> }
  | { kind: "live", stream: ReadableStream<Chunk> }

const BYTE_HEADERS = ["accept-ranges", "content-digest", "repr-digest", "digest", "content-md5"]
const REPRESENTATION_HEADERS = [
  "content-type",
  "content-length",
  "content-encoding",
  "content-language",
  "content-range",
  "content-md5",
  "content-digest",
  "repr-digest",
  "digest",
  "transfer-encoding",
  "accept-ranges",
]

/** Creates an internal compressor backed by the given runtime `codecs`. */
export function createCompressorInternal(
  codecs: CodecRegistry,
  options: InternalCompressorOptions = {},
): InternalCompressor {
  const {
    compressor,
    dev = false,
    encodings = DEFAULT_ENCODINGS,
    level = {},
    threshold = DEFAULT_THRESHOLD,
    maxBuffer = DEFAULT_MAX_BUFFER,
    etag = DEFAULT_ETAG,
  } = options
  const codingSkipped = encodings.length === 0
  const skipDecision: CompressDecision = dev
    ? "identity:dev"
    : compressor === "off"
      ? "identity:off"
      : "identity:host"
  const offered = encodings.filter(encoding => codecs[encoding] !== undefined)

  async function respondWithDecision(request: Request, response: Response): Promise<CompressResult> {
    const start = performance.now()
    const finish = (res: Response, decision: CompressDecision): CompressResult => ({
      response: res,
      decision,
      durationMs: performance.now() - start,
    })

    if (untransformable(response)) return finish(response, "passthrough")
    const contentType = mediaType(response.headers.get("content-type"))
    if (contentType === "text/event-stream") return finish(response, "identity:type")
    const typeCompressible = compressible(contentType)

    const { status } = response
    const headers = new Headers(response.headers)
    const head = request.method === "HEAD"

    const reply = (body: ResponseBody): Response =>
      new Response(body, { status, statusText: response.statusText, headers })

    const replyEncoded = (body: ResponseBody): Response => {
      // SAFETY: workerd reads encodeBody: "manual" on ResponseInit so it does not double-encode bodies that already carry Content-Encoding.
      const init = { status, statusText: response.statusText, headers, encodeBody: "manual" } as ResponseInit
      return new Response(body, init)
    }

    let encoding: Encoding | undefined
    let identityRefused = false
    let noTransform = false

    if (!codingSkipped && typeCompressible) {
      vary(headers)
      noTransform = /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(headers.get("cache-control") ?? "")
      const accept = clientAcceptEncoding(request)
      const negotiation = negotiate(accept, noTransform ? [] : offered)
      identityRefused = negotiation.identityRefused
      if (!head && status >= 200 && status < 300 && identityRefused && !negotiation.encoding) {
        void response.body?.cancel().catch(() => {})
        return finish(
          new Response(null, { status: 406, headers: { vary: headers.get("vary") ?? "" } }),
          "not-acceptable",
        )
      }
      encoding = head ? undefined : negotiation.encoding
    }

    if (etag) {
      const existing = notModified(request, status, headers, encoding)
      if (existing) {
        void response.body?.cancel().catch(() => {})
        return finish(existing, "not-modified")
      }
    }

    const noStore = /(?:^|,)\s*no-store\s*(?:,|$)/i.test(headers.get("cache-control") ?? "")
    const tagged = etag && request.method === "GET" && status === 200 && !noStore && !headers.has("etag")
    const candidateCodec = encoding ? codecs[encoding] : undefined
    const selected = encoding && candidateCodec ? { encoding, codec: candidateCodec } : undefined

    const identityDecision = (): CompressDecision =>
      !typeCompressible
        ? "identity:type"
        : codingSkipped
          ? skipDecision
          : noTransform
            ? "identity:no-transform"
            : "identity:negotiated"

    if (!selected && !tagged) {
      if (!typeCompressible) return finish(response, "identity:type")
      if (codingSkipped) return finish(response, skipDecision)
      const decision: CompressDecision = head ? "passthrough" : identityDecision()
      return finish(reply(response.body), decision)
    }

    const settled = await settle(response, maxBuffer)
    if (settled.kind !== "buffered") {
      if (!selected) {
        return finish(reply(settled.stream), identityDecision())
      }
      if (settled.kind === "live" && !selected.codec.canFlush) {
        return finish(reply(settled.stream), "identity:live")
      }
      let transform: ReturnType<Codec["stream"]>
      try {
        transform = selected.codec.stream(level[selected.encoding])
      }
      catch {
        return finish(reply(settled.stream), "passthrough")
      }
      encoded(headers, selected.encoding)
      headers.delete("content-length")
      return finish(replyEncoded(settled.stream.pipeThrough(transform)), selected.encoding)
    }

    const { bytes } = settled
    if (tagged) {
      headers.set("etag", await bodyTag(bytes))
      const generated = notModified(request, status, headers, undefined)
      if (generated) return finish(generated, "not-modified")
    }
    headers.delete("transfer-encoding")
    headers.set("content-length", String(bytes.byteLength))

    if (!selected) {
      return finish(reply(bytes), identityDecision())
    }
    if (!identityRefused && bytes.byteLength < threshold) {
      return finish(reply(bytes), "identity:threshold")
    }

    let compressed: Chunk
    try {
      compressed = await selected.codec.encode(bytes, level[selected.encoding])
    }
    catch {
      return finish(reply(bytes), "passthrough")
    }

    if (!identityRefused && compressed.byteLength >= bytes.byteLength) {
      return finish(reply(bytes), "identity:incompressible")
    }
    encoded(headers, selected.encoding)
    headers.set("content-length", String(compressed.byteLength))
    return finish(replyEncoded(compressed), selected.encoding)
  }

  return {
    respondWithDecision,
    async respond(request, response) {
      const { response: result } = await respondWithDecision(request, response)
      return result
    },
  }
}

function clientAcceptEncoding(request: Request): string | null {
  const cf: unknown = "cf" in request ? Reflect.get(request, "cf") : undefined
  if (cf && typeof cf === "object") {
    const value: unknown = Reflect.get(cf, "clientAcceptEncoding")
    if (typeof value === "string") return value
  }
  return request.headers.get("accept-encoding")
}

function untransformable(response: Response): boolean {
  const { status, headers } = response
  return (
    status < 200
    || status === 204
    || status === 205
    || status === 206
    || status === 304
    || headers.has("content-range")
    || headers.has("content-encoding")
    || response.bodyUsed
  )
}

function mediaType(contentType: string | null): string {
  return contentType?.split(";")[0]?.trim().toLowerCase() ?? ""
}

function compressible(type: string): boolean {
  if (type.startsWith("text/")) return type !== "text/event-stream"
  return MEDIA.has(type) || /\+(?:json|xml)$/.test(type)
}

function vary(headers: Headers): void {
  const value = headers.get("vary")
  if (!value) {
    headers.set("vary", "Accept-Encoding")
    return
  }
  const names = value.split(",").map(name => name.trim().toLowerCase())
  if (!names.includes("*") && !names.includes("accept-encoding")) {
    headers.set("vary", `${value}, Accept-Encoding`)
  }
}

function encoded(headers: Headers, encoding: Encoding): void {
  headers.set("content-encoding", encoding)
  const tag = headers.get("etag")
  if (tag) headers.set("etag", weaken(tag))
  for (const name of BYTE_HEADERS) headers.delete(name)
}

function notModified(
  request: Request,
  status: number,
  headers: Headers,
  encoding: Encoding | undefined,
): Response | undefined {
  const tag = headers.get("etag")
  const condition = request.headers.get("if-none-match")
  const safe = request.method === "GET" || request.method === "HEAD"
  if (!safe || status !== 200 || !condition) return
  const wildcard = condition.trim() === "*"
  if (!wildcard && (!tag || !matches(condition, tag))) return
  const kept = new Headers(headers)
  for (const name of REPRESENTATION_HEADERS) kept.delete(name)
  if (tag && encoding) kept.set("etag", weaken(tag))
  return new Response(null, { status: 304, headers: kept })
}

async function settle(response: Response, maxBuffer: number): Promise<SettledBody> {
  const body: ReadableStream<Chunk> | null = response.body
  if (!body) return { kind: "buffered", bytes: new Uint8Array(0) }
  const header = response.headers.get("content-length") ?? ""
  const declared = /^\d+$/.test(header)
  if (declared && Number(header) > maxBuffer) return { kind: "oversized", stream: body }
  const reader = body.getReader()
  const chunks: Chunk[] = []
  let size = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), 0)
  })
  try {
    for (;;) {
      const read = reader.read()
      const result = await Promise.race([read, late])
      if (!result) return { kind: "live", stream: replay(chunks, reader, read) }
      if (result.done) return { kind: "buffered", bytes: concat(chunks, size) }
      chunks.push(result.value)
      size += result.value.byteLength
      if (size > maxBuffer) return { kind: "oversized", stream: replay(chunks, reader) }
    }
  }
  finally {
    clearTimeout(timer)
  }
}

function replay(
  chunks: Chunk[],
  reader: ReadableStreamDefaultReader<Chunk>,
  pending?: ReturnType<typeof reader.read>,
): ReadableStream<Chunk> {
  return new ReadableStream({
    async pull(controller) {
      const chunk = chunks.shift()
      if (chunk) {
        controller.enqueue(chunk)
        return
      }
      const next = pending ?? reader.read()
      pending = undefined
      const result = await next
      if (result.done) controller.close()
      else controller.enqueue(result.value)
    },
    cancel: reason => reader.cancel(reason),
  })
}

function concat(chunks: Chunk[], size: number): Chunk {
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
