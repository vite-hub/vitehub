/**
 * Contract: defines the internal `Codec` and `CodecRegistry` interfaces and builds Web codecs
 * on `CompressionStream` for every encoding the runtime supports.
 * `CompressionStream` accepts no compression level and exposes no per-chunk flush, so every Web
 * codec sets `canFlush: false`. Callers must not stream-compress live bodies with a `canFlush: false`
 * codec because chunks would be withheld until the stream ends. Does not import `node:*`.
 */
import type { Encoding } from "./types.ts"

/** Internal symbol attaching a runtime-native weak ETag hasher to a `CodecRegistry`. */
export const BODY_TAG: unique symbol = Symbol("vitehub.compress.bodyTag")

/** Computes a weak ETag for settled identity bytes. */
export type BodyTagger = (bytes: Uint8Array<ArrayBuffer>) => string | Promise<string>

/** Per-stream options for `Codec.stream`. */
export interface CodecStreamOptions {
  /** Whether to flush buffered encoder bytes when the source pauses. Defaults to `true`. */
  flush?: boolean
}

/** Writes one content encoding, either in one shot or as a transform stream. */
export interface Codec {
  /** Whether `stream()` flushes chunks for live streaming bodies. */
  readonly canFlush: boolean
  encode(bytes: Uint8Array<ArrayBuffer>, level?: number): Promise<Uint8Array<ArrayBuffer>>
  stream(level?: number, options?: CodecStreamOptions): {
    readable: ReadableStream<Uint8Array>
    writable: WritableStream<Uint8Array<ArrayBuffer>>
  }
}

/** Codecs available in the current runtime. Unsupported encodings are omitted. */
export type CodecRegistry = Partial<Record<Encoding, Codec>> & {
  [BODY_TAG]?: BodyTagger
}

const DIRECT_WRITE_LIMIT = 16 * 1024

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
        if (bytes.byteLength > DIRECT_WRITE_LIMIT) {
          const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream(format))
          return new Uint8Array(await new Response(stream).arrayBuffer())
        }
        const { readable, writable } = new CompressionStream(format)
        const writer = writable.getWriter()
        const [compressed] = await Promise.all([
          new Response(readable).arrayBuffer(),
          writer.write(bytes),
          writer.close(),
        ])
        return new Uint8Array(compressed)
      },
    }
  }
  return codecs
}
