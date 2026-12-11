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

export interface Compressor {
  respond(request: Request, response: Response): Promise<Response>
}

export interface CompressPolicy {
  compressor: "server" | "host" | "off"
  encodings: Encoding[]
  etag: boolean
  exclude: string[]
  threshold: number
}

export interface CompressInstallOptions extends CompressPolicy {
  dev?: boolean
}
