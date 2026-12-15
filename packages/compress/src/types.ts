/**
 * Contract: the public types of `@vite-hub/compress`. This file holds types only and has no runtime code.
 * `CompressOptions` is what an app writes, `CompressPolicy` is what the build resolves from it, and `Compressor`
 * is the object that turns one response into a compressed one.
 */

export type Encoding = "zstd" | "br" | "gzip"
export type CompressMode = "auto" | "always" | "off"

export interface CompressOptions {
  mode?: CompressMode
  etag?: boolean
  encodings?: Encoding[]
  threshold?: number
  exclude?: string[]
  static?: boolean
}

export type CompressOption = boolean | CompressOptions

export interface CompressorOptions {
  encodings?: Encoding[]
  threshold?: number
  etag?: boolean
}

/** The selected encoding or the reason the compressor did not encode the response. */
export type CompressDecision =
  | Encoding
  | "identity:threshold"
  | "identity:type"
  | "identity:no-transform"
  | "identity:incompressible"
  | "identity:negotiated"
  | "identity:live"
  | "identity:error"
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
  /** Time to produce the response, excluding delivery of the stream. */
  durationMs: number
}

export interface Compressor {
  respond(request: Request, response: Response): Promise<Response>
  /** Returns the same response as `respond`, with the decision and elapsed time from that call. */
  respondWithDecision(request: Request, response: Response): Promise<CompressResult>
}

export interface CompressPolicy {
  compressor: "server" | "host" | "off"
  encodings: Encoding[]
  etag: boolean
  exclude: string[]
  threshold: number
}
