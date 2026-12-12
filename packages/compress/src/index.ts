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
  let internal: ReturnType<typeof createCompressorInternal> | undefined
  return {
    respond(request, response) {
      internal ??= createCompressorInternal(createWebCodecs(), options)
      return internal.respond(request, response)
    },
  }
}
