/**
 * Contract: single source of truth for `@vite-hub/compress` default settings.
 * Imported by option normalization, the core compressor, and `node:zlib` codecs.
 * Holds immutable constants only and does not import `node:*`.
 */
import type { Encoding } from "./types.ts"

/** Default encoding preference order when `encodings` is omitted. */
export const DEFAULT_ENCODINGS: readonly Encoding[] = ["zstd", "br", "gzip"]

/** Default minimum response size in bytes before compression runs. */
export const DEFAULT_THRESHOLD = 1024

/** Default maximum response size in bytes buffered for one-shot compression and ETag hashing. */
export const DEFAULT_MAX_BUFFER = 1_048_576

/** Default compression levels used by `node:zlib` codecs. */
export const DEFAULT_LEVELS: Readonly<Record<Encoding, number>> = { zstd: 3, br: 4, gzip: 6 }
