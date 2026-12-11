/**
 * Contract: builds `node:zlib` codecs for Node.js, Bun, and Deno.
 * Default compression levels are `{ zstd: 3, br: 4, gzip: 6 }`. Every codec sets `canFlush: true`
 * and flushes after every transformed chunk so live streaming bodies reach the client immediately.
 * Output bytes are copied out of Node's shared `Buffer` slab into owned `Uint8Array` instances.
 */
import * as zlib from "node:zlib"
import type { Codec, CodecRegistry } from "./codecs.ts"
import type { Encoding } from "./types.ts"

const { constants } = zlib

/** Default compression levels used by `node:zlib` codecs. */
export const DEFAULT_LEVELS: Readonly<Record<Encoding, number>> = { zstd: 3, br: 4, gzip: 6 }

type ZlibCompressor = zlib.Gzip | zlib.BrotliCompress | zlib.ZstdCompress
type Callback = (error: Error | null, result: Uint8Array) => void

/** Creates codecs backed by `node:zlib`, including zstd when the runtime provides it. */
export function createZlibCodecs(): CodecRegistry {
  const codecs: CodecRegistry = {
    br: codec(
      (bytes, level, done) =>
        zlib.brotliCompress(
          bytes,
          {
            params: {
              [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
              [constants.BROTLI_PARAM_QUALITY]: level,
              [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength,
            },
          },
          done,
        ),
      level => zlib.createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: level } }),
      DEFAULT_LEVELS.br,
      constants.BROTLI_OPERATION_FLUSH,
    ),
    gzip: codec(
      (bytes, level, done) => zlib.gzip(bytes, { level }, done),
      level => zlib.createGzip({ level }),
      DEFAULT_LEVELS.gzip,
      constants.Z_SYNC_FLUSH,
    ),
  }
  if (typeof zlib.zstdCompress === "function" && typeof zlib.createZstdCompress === "function") {
    codecs.zstd = codec(
      (bytes, level, done) =>
        zlib.zstdCompress(bytes, { params: { [constants.ZSTD_c_compressionLevel]: level } }, done),
      level =>
        zlib.createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: level } }),
      DEFAULT_LEVELS.zstd,
      constants.ZSTD_e_flush,
    )
  }
  return codecs
}

function codec(
  compress: (bytes: Uint8Array, level: number, done: Callback) => void,
  create: (level: number) => ZlibCompressor,
  fallback: number,
  flush: number,
): Codec {
  return {
    canFlush: true,
    encode: (bytes, level = fallback) =>
      new Promise((resolve, reject) => {
        compress(bytes, level, (error, result) =>
          error ? reject(error) : resolve(new Uint8Array(result)))
      }),
    stream: (level = fallback) => {
      const compressor = create(level)
      return new TransformStream({
        start(controller) {
          compressor.on("data", (chunk: Uint8Array) => controller.enqueue(new Uint8Array(chunk)))
          compressor.on("error", error => controller.error(error))
        },
        transform: chunk =>
          new Promise<void>((resolve, reject) => {
            const onError = (error: Error) => reject(error)
            compressor.once("error", onError)
            compressor.write(chunk)
            compressor.flush(flush, () => {
              compressor.off("error", onError)
              resolve()
            })
          }),
        flush: () =>
          new Promise<void>((resolve, reject) => {
            const onError = (error: Error) => reject(error)
            compressor.once("error", onError)
            compressor.once("end", () => {
              compressor.off("error", onError)
              resolve()
            })
            compressor.end()
          }),
        cancel: () => {
          compressor.destroy()
        },
      })
    },
  }
}
