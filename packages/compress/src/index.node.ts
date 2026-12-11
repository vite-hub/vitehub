/**
 * Contract: the Node.js entry of `@vite-hub/compress`. `createCompressor` returns a `Compressor` that picks an encoding
 * from the request and compresses the response. This is a stub that returns the response unchanged; the core replaces it.
 */
import type { Compressor, CompressorOptions } from "./types.ts"

export type * from "./types.ts"

export function createCompressor(_options: CompressorOptions = {}): Compressor {
  return { respond: async (_request, response) => response }
}
