/**
 * Contract: Web and edge entry of `@vite-hub/compress`. Exports `createCompressor` backed by
 * Web `CompressionStream` codecs and re-exports the public types. Does not import `node:*`.
 */
import { createWebCodecs } from "./codecs.ts"
import { createCompressorInternal } from "./compressor.ts"
import type { Compressor, CompressorOptions } from "./types.ts"

export { notModified } from "./revalidate.ts"
export type * from "./types.ts"

/** Creates a response compressor and ETag validator backed by Web `CompressionStream`. */
export function createCompressor(options: CompressorOptions = {}): Compressor {
  let compressor: Compressor | undefined
  const resolve = () => compressor ??= createCompressorInternal(createWebCodecs(), options)
  return {
    respond: (request, response) => resolve().respond(request, response),
    respondWithDecision: (request, response) => resolve().respondWithDecision(request, response),
  }
}
