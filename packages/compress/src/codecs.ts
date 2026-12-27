/**
 * Contract: defines the internal `Codec` and `CodecRegistry` interfaces and builds Web codecs
 * on `CompressionStream` for every encoding the runtime supports.
 * `CompressionStream` accepts no compression level and exposes no per-chunk flush, so every Web
 * codec sets `canFlush: false`. Callers must not stream-compress live bodies with a `canFlush: false`
 * codec because chunks would be withheld until the stream ends. Does not import `node:*`.
 */
import type { Encoding } from "./types.ts"

/** Options controlling how a codec transforms a stream. */
export interface CodecStreamOptions {
  /** Whether to flush each written chunk immediately for live streaming bodies. Defaults to `true`. */
  flush?: boolean
}

/** Writes one content encoding, either in one shot or as a transform stream. */
export interface Codec {
  /** Whether `stream()` flushes each written chunk immediately for live streaming bodies. */
  readonly canFlush: boolean
  encode(bytes: Uint8Array<ArrayBuffer>, level?: number): Promise<Uint8Array<ArrayBuffer>>
  stream(level?: number, options?: CodecStreamOptions): {
    readable: ReadableStream<Uint8Array>
    writable: WritableStream<Uint8Array<ArrayBuffer>>
  }
}

/** Codecs available in the current runtime. Unsupported encodings are omitted. */
export type CodecRegistry = Partial<Record<Encoding, Codec>>

type Format = ConstructorParameters<typeof CompressionStream>[0]

const FORMATS: readonly (readonly [Encoding, string])[] = [
  ["zstd", "zstd"],
  ["br", "brotli"],
  ["gzip", "gzip"],
]

/** Creates codecs backed by `CompressionStream` for every encoding the runtime can construct. */
export function createWebCodecs(): CodecRegistry {
  const codecs: CodecRegistry = {}
  for (const [encoding, name] of FORMATS) {
    // SAFETY: CompressionFormat in lib.dom omits runtime-supported formats such as brotli and zstd; new CompressionStream probes support before registration.
    const format = name as Format
    try {
      new CompressionStream(format)
    }
    catch {
      continue
    }
    codecs[encoding] = {
      canFlush: false,
      stream: () => new CompressionStream(format),
      encode: async (bytes) => {
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream(format))
        return new Uint8Array(await new Response(stream).arrayBuffer())
      },
    }
  }
  return codecs
}
