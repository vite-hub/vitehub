/**
 * Contract: Node.js entry of `@vite-hub/compress`. Exports `createCompressor` backed by
 * `node:zlib` codecs and re-exports the public types.
 */
import { createZlibCodecs } from "./codecs.node.ts"
import { createCompressorInternal } from "./compressor.ts"
import type { Compressor, CompressorOptions } from "./types.ts"

export { notModified } from "./revalidate.ts"
export type * from "./types.ts"

/** Creates a response compressor and ETag validator backed by `node:zlib`. */
export function createCompressor(options: CompressorOptions = {}): Compressor {
  return createCompressorInternal(createZlibCodecs(), options)
}
