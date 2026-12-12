/**
 * Contract: Node.js entry of `@vite-hub/compress`. Exports `createCompressor` backed by
 * `node:zlib` codecs, `etagMatches`, and the public types.
 */
import { createZlibCodecs } from "./codecs.node.ts"
import { createCompressorInternal } from "./compressor.ts"
import type { Compressor, CompressorOptions } from "./types.ts"

export { matches as etagMatches } from "./etag.ts"
export type * from "./types.ts"

/** Creates a response compressor and ETag validator backed by `node:zlib`. */
export function createCompressor(options: CompressorOptions = {}): Compressor {
  const internal = createCompressorInternal(createZlibCodecs(), options)
  return { respond: (request, response) => internal.respond(request, response) }
}
